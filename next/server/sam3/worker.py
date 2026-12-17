"""Local SAM 3 inference. Only the parent Node process writes to stdin."""

import base64
import json
import os
import struct
import sys
import traceback
import zlib
from functools import lru_cache
from io import BytesIO
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps


class MediaError(Exception):
    """An actionable problem with this input, safe to show to the user."""


class ModelLoadError(RuntimeError):
    """Fail the worker so the parent can temporarily disable inference."""


def cache_size(backend):
    value = os.environ.get("SAM3_CACHE_IMAGES", "3" if backend == "mlx" else "1")
    if value not in ("0", "1", "2", "3", "4"):
        raise ValueError("SAM3_CACHE_IMAGES 必须是 0–4 的整数")
    return int(value)


def check_installation(backend):
    """Check local assets without starting a model, downloading or decoding weights."""
    os.environ["HF_HUB_OFFLINE"] = "1"
    cache_size(backend)
    if backend == "mlx":
        from medmlx_core.weights import cached_weights
        from sam3_mlx.model_builder import default_bpe_path
        from sam3_mlx.model.sam3_image_processor import Sam3Processor  # noqa: F401

        if not Path(default_bpe_path()).is_file():
            raise RuntimeError("缺少 SAM 3 词表")
        for name in ("sam3", "sam3-interactive"):
            folder = cached_weights(name)
            if not folder:
                raise RuntimeError(f"缺少 {name} 的本地权重")
            # 完成标记不能保证文件未被截断。只读取张量目录以核对文件长度。
            path = folder / "model.safetensors"
            with path.open("rb") as file:
                size = int.from_bytes(file.read(8), "little")
                if not 0 < size <= 16 * 1024**2:
                    raise RuntimeError(f"{name} 权重文件头无效")
                header = json.loads(file.read(size))
            end = max(v["data_offsets"][1] for k, v in header.items() if k != "__metadata__")
            if not end or end + 8 + size != path.stat().st_size:
                raise RuntimeError(f"{name} 权重文件不完整")
    elif backend == "onnx":
        import onnxruntime
        from osam._models.sam3 import Sam3

        if "CPUExecutionProvider" not in onnxruntime.get_available_providers():
            raise RuntimeError("ONNX Runtime 不支持 CPU 推理")
        size = Sam3.get_size(device="cpu")
        if not size or size != Sam3.get_download_size(device="cpu"):
            raise RuntimeError("缺少 SAM 3 ONNX 权重或文件不完整")
    else:
        raise ValueError("未知 SAM 3 后端")


class AppleModel:
    def __init__(self):
        import mlx.core as mx
        from sam3_mlx import build_sam3_image_model
        from sam3_mlx.model.sam3_image_processor import Sam3Processor

        mx.set_cache_limit(256 * 1024**2)
        self.model = build_sam3_image_model(enable_inst_interactivity=True)
        self.processor = Sam3Processor(self.model, resolution=1008)

    def encode(self, image):
        return self.processor.set_image(image)

    def predict(self, features, points, concept):
        if concept:
            # The text processor updates its input. Don't keep a previous reader's prompt.
            state = dict(features, backbone_out=dict(features["backbone_out"]))
            result = self.processor.set_text_prompt(concept, state)
            masks = np.asarray(result["masks"][:, 0])
            scores = np.asarray(result["scores"])
        else:
            masks, scores, _ = self.model.predict_inst(
                features, point_coords=np.array([p[:2] for p in points]),
                point_labels=np.array([p[2] for p in points])
            )
        for index in np.argsort(-scores)[:5]:
            yield masks[index], float(scores[index])


class CpuModel:
    def __init__(self, prepare):
        # osam pins the ONNX exports and verifies their SHA-256 before opening them.
        import onnxruntime
        from osam._models.sam3 import Sam3

        onnxruntime.set_default_logger_severity(3)
        if prepare:
            Sam3.pull(device="cpu", timeout=180)
        self.model = Sam3(device="cpu", auto_pull=False)

    def encode(self, image):
        return self.model.encode_image(image=np.asarray(image))

    def point_masks(self, features, points):
        # osam 的 decode 只返回最佳结果。单点保留多个层级供切换，
        # 多点纠偏则沿用 osam 0.12.2 的确定性选区输出。
        from osam._types import scale_points

        width, height = features.original_width, features.original_height
        coords = scale_points(points=np.array([p[:2] for p in points], dtype=np.float32),
                              scale=self.model.input_size / np.array([width, height]))
        decoder = self.model._inference_sessions["point_decoder"]
        outputs = (["iou_predictions", "low_res_masks"] if len(points) == 1
                   else ["single_iou_predictions", "single_low_res_masks"])
        scores, logits = decoder.run(outputs, {
            "image_embeddings": features.extra_features[3],
            "high_res_features1": features.extra_features[4],
            "high_res_features2": features.extra_features[5],
            "point_coords": coords[None],
            "point_labels": np.array([[p[2] for p in points]], dtype=np.float32),
            "mask_input": np.zeros((1, 1, 288, 288), dtype=np.float32),
            "has_mask_input": np.zeros(1, dtype=np.float32),
        })
        for index in np.argsort(-scores[0]):
            mask = cv2.resize(logits[0, index], (width, height), interpolation=cv2.INTER_LINEAR)
            yield mask > 0, float(scores[0, index])

    def predict(self, features, points, concept):
        from osam._types import Prompt

        if points:
            yield from self.point_masks(features, points)
            return
        prompt = Prompt(texts=[concept], max_annotations=5, score_threshold=0.5)
        # osam 返回解码器索引顺序，去重前先保留置信度最高的轮廓。
        items = self.model.decode(embedding=features, prompt=prompt)
        for item in sorted(items, key=lambda item: item.score, reverse=True):
            if item.mask is None:
                continue
            box = item.bounding_box
            mask = np.zeros((features.original_height, features.original_width), dtype=bool)
            mask[box.ymin:box.ymax + 1, box.xmin:box.xmax + 1] = item.mask
            yield mask, float(item.score)


def overlay(mask):
    """Transparent overlay, separate from the original photo. Preserve holes."""
    thickness = max(1, round(max(mask.shape) / 480))
    boundary = cv2.morphologyEx(mask, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
    rim = cv2.dilate(boundary, np.ones((thickness, thickness), np.uint8))
    shadow = cv2.dilate(rim, np.ones((3, 3), np.uint8))
    rgba = np.array([(12, 20, 24, 67), (255, 236, 188, 12),
                     (53, 36, 23, 145), (255, 245, 222, 248)], dtype=np.uint8)
    indices = (mask > 0).astype(np.uint8)
    indices[shadow > 0] = 2
    indices[rim > 0] = 3
    # 小图保留原有 PNG 编码，便于继续匹配没有精确掩码的历史图层。
    # 将每个 BGRA 像素当作一个四字节值查表，避免逐通道拷贝。
    colors = np.ascontiguousarray(rgba[:, [2, 1, 0, 3]]).view(np.uint32).ravel()
    bgra = colors[indices].view(np.uint8).reshape(*mask.shape, 4)
    ok, png = cv2.imencode(".png", bgra, [cv2.IMWRITE_PNG_COMPRESSION, 3])
    limit = 128 * 1024
    if ok and png.size <= limit:
        return base64.b64encode(png).decode("ascii")

    # 预览只有四种颜色。先无损转成 2 位索引色，仍超限时只缩小预览，
    # 640² 的 2 位像素即便不压缩也仅需 100 KiB。命中检测保留完整掩码。
    image = Image.fromarray(indices)
    image.putpalette(rgba[:, :3].tobytes())
    while True:
        buf = BytesIO()
        image.save(buf, "PNG", bits=2, transparency=rgba[:, 3].tobytes())
        if buf.tell() <= limit:
            return base64.b64encode(buf.getvalue()).decode("ascii")
        if max(image.size) <= 640:
            raise MediaError("轮廓过于复杂，请重新选区或改用点选留言")
        image.thumbnail((640, 640), Image.Resampling.NEAREST)


def object_thumbnail(image, mask):
    """Small transparent subject for the conversation heading, never baked into the photo."""
    x, y, w, h = cv2.boundingRect(mask)
    tile = Image.new("RGBA", (w, h))
    alpha = Image.fromarray(mask[y:y + h, x:x + w] * 255)
    tile.paste(image.crop((x, y, x + w, y + h)), (0, 0), alpha)
    tile.thumbnail((96, 96), Image.Resampling.LANCZOS)
    buf = BytesIO()
    tile.save(buf, format="PNG", compress_level=3)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def clean_islands(mask, pixels):
    """Discard only sparse noise that would stretch a subject's outline and thumbnail."""
    area = cv2.countNonZero(mask)
    if area <= 500:
        return mask
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
    if count <= 2:
        return mask
    # 保留所有明确点中的部分。被遮挡的物体可能分成数段，不能只留最大连通块。
    sizes = stats[:, cv2.CC_STAT_AREA]
    keep = sizes >= area * 0.002
    keep[0] = False
    for x, y, label in pixels:
        if label:
            keep[labels[y, x]] = True
    removed = sizes[1:][~keep[1:]].sum()
    if not removed or removed > area * 0.01:
        return mask
    return keep.astype(np.uint8)[labels]


def object_choice(masks, scores, point):
    """A single tap on a tiny detail often scores above its enclosing object."""
    first = masks[0]
    area = cv2.countNonZero(first)
    if area > first.size * 0.02:
        return 0
    # 只提升包含原细节的连贯轮廓。不能为找整体把相邻物件或大片背景一起选中。
    best, largest = 0, area * 1.5
    for index, mask in enumerate(masks[1:], 1):
        size = cv2.countNonZero(mask)
        if size <= largest or size > mask.size * 0.25:
            continue
        # 商标、刻度等极小局部容易得到虚高分。其他情况下尊重明显的置信度差距。
        if area > first.size * 0.001 and scores[0] - scores[index] > 0.4:
            continue
        if cv2.countNonZero(first & mask) < area * 0.95:
            continue
        connected = cv2.floodFill(mask.copy(), None, point, 2, flags=8)[0]
        if connected >= size * 0.9:
            best, largest = index, size
    return best


def read_photo(path):
    large = "照片分辨率过高，请缩小至 4000 万像素以内或改用点选留言"
    try:
        with Image.open(path, formats=["JPEG", "PNG"]) as original:
            # 先让 JPEG 解码器按较低分辨率读取手机大图，避免先解码整张再缩图。
            pixels = original.width * original.height
            if original.format == "JPEG" and 40_000_000 < pixels <= 80_000_000:
                original.draft("RGB", (1440, 1440))
            if original.width * original.height > 40_000_000:
                raise MediaError(large)
            image = ImageOps.exif_transpose(original)
            if "A" in image.getbands() or "transparency" in image.info:
                # 在缩放前展开调色板和透明色，缩略图沿用原始透明度。
                image = image.convert("RGBA")
                image.thumbnail((1440, 1440))
                return image
            image.thumbnail((1440, 1440))
            return image.convert("RGB")
    except Image.DecompressionBombError as exc:
        raise MediaError(large) from exc
    except (OSError, ValueError, SyntaxError) as exc:
        raise MediaError("照片无法解码，请使用有效的 JPEG 或 PNG 照片") from exc


class Segmenter:
    def __init__(self, model=None, *, backend=None):
        self.model = model
        self.backend = backend or ("mlx" if isinstance(model, AppleModel) else "onnx")
        limit = cache_size(self.backend)

        # 复用特征和缩放后的图像，避免为每个物体缩略图重复解码原图。
        @lru_cache(maxsize=limit)
        def encode(path, mtime_ns, size):
            image = read_photo(path)
            # 模型只接收 RGB。先合成到中性底色，透明处隐藏的颜色不参与推理。
            source = image
            if image.mode == "RGBA":
                source = Image.new("RGB", image.size, (240, 240, 240))
                source.paste(image, mask=image.getchannel("A"))
            return self.load_model().encode(source), image

        self.encode = encode

    def load_model(self, prepare=False):
        # 默认等到媒体解码和时长检查通过后才加载权重。
        if self.model is None:
            try:
                self.model = AppleModel() if self.backend == "mlx" else CpuModel(prepare)
            except Exception as exc:
                raise ModelLoadError("SAM 3 模型加载失败") from exc
        return self.model

    def run(self, filename, x=None, y=None, concept=None, points=None, alternatives=None):
        path = Path(filename)
        stat = path.stat()
        features, image = self.encode(path, stat.st_mtime_ns, stat.st_size)
        width, height = image.size
        if not concept and not points:
            points = [dict(x=x, y=y, label=1)]
        if points:
            x, y = points[0]["x"], points[0]["y"]
        pixels = [(min(int(p["x"] * width), width - 1), min(int(p["y"] * height), height - 1),
                   p["label"]) for p in (points or [])]
        for word in [concept, *(alternatives or [])]:
            candidates = self.candidates(features, image, pixels, word, x, y)
            if candidates:
                return candidates
        return []

    def valid_masks(self, features, pixels, concept=None, visible=None):
        for raw, score in self.model.predict(features, pixels, concept):
            mask = np.array(raw, dtype=np.uint8)
            if visible is not None:
                mask &= visible
            if not np.isfinite(score) or not mask.any() or mask.all():
                continue
            if any(mask[py, px] != label for px, py, label in pixels):
                continue
            yield clean_islands(mask, pixels), score

    def refine_object(self, features, pixels, masks, index, visible=None):
        # 低分整体往往只识别出表带、封面等的部分纹理。在细节以外找一个内部点，
        # 复用图像特征再解码一次，不改用户锚点，也不占用手动纠偏次数。
        original = masks[index]
        interior = original.copy()
        area = cv2.countNonZero(original)
        for part in masks:
            if cv2.countNonZero(part) < area:
                interior[part > 0] = 0
        distance = cv2.distanceTransform(interior, cv2.DIST_L2, 3)
        _, radius, _, (x, y) = cv2.minMaxLoc(distance)
        if radius < 2:
            return None
        for mask, score in self.valid_masks(features, [*pixels, (x, y, 1)], visible=visible):
            if score < 0.5:
                continue
            # 只接受保留原轮廓且没有大幅扩张的结果，避免把近邻物品一起圈进来。
            common = cv2.countNonZero(mask & original)
            if common >= area * 0.95 and common >= cv2.countNonZero(mask | original) * 0.7:
                return mask, score
        return None

    def candidates(self, features, image, pixels, concept, x, y):
        width, height = image.size
        accepted, scores = [], []
        visible = np.asarray(image.getchannel("A")) > 0 if image.mode == "RGBA" else None
        for mask, score in self.valid_masks(features, pixels, concept, visible):
            # Keep nested objects but skip nearly identical proposals (IoU > 0.92).
            if any(np.count_nonzero(prev ^ mask) < 0.08 * np.count_nonzero(prev | mask)
                   for prev in accepted):
                continue
            accepted.append(mask)
            scores.append(score)
        # 加选、排除和名称搜索有明确意图，保持模型原有顺序。细节选项始终可切回。
        if len(pixels) == 1 and len(accepted) > 1:
            preferred = object_choice(accepted, scores, pixels[0][:2])
            if preferred:
                if scores[preferred] < 0.5:
                    refined = self.refine_object(features, pixels, accepted, preferred, visible)
                    if refined:
                        accepted[preferred], scores[preferred] = refined
                accepted.insert(0, accepted.pop(preferred))
                scores.insert(0, scores.pop(preferred))
        candidates = []
        for mask, score in zip(accepted, scores):
            png = overlay(mask)
            if concept:
                # The center of a bounding box may fall outside a concave object.
                distance = cv2.distanceTransform(np.pad(mask, 1), cv2.DIST_L2, 3)
                iy, ix = np.unravel_index(distance.argmax(), distance.shape)
                x, y = (ix - 0.5) / width, (iy - 0.5) / height
            # 8 KiB 的二值缩略图用于比较选区和双端命中测试，不带描边或原图内容。
            small = cv2.resize(mask, (256, 256), interpolation=cv2.INTER_AREA)
            shape = base64.b64encode(np.packbits(small)).decode("ascii")
            # 保留原分辨率的二值结果，复用区域时精确验证边界上的正负点。
            bits = struct.pack(">HH", width, height) + np.packbits(mask).tobytes()
            geometry = base64.b64encode(zlib.compress(bits, 3)).decode("ascii")
            candidates.append(dict(x=x, y=y, png=png, shape=shape, geometry=geometry, cutout=object_thumbnail(image, mask),
                                   matched=concept, score=round(score, 3)))
        return candidates


def main():
    prepare = "--prepare" in sys.argv
    backend = sys.argv[-1]
    if "--check" in sys.argv:
        try:
            check_installation(backend)
        except Exception as exc:
            sys.exit(f"SAM 3 离线检查失败：{exc}")
        print(json.dumps({"backend": backend, "ready": True}))
        return
    segmenter = Segmenter(backend=backend)
    if prepare or os.environ.get("SAM3_PREWARM") == "1":
        segmenter.load_model(prepare)
    if prepare:
        sample = Path(__file__).resolve().parents[2] / "web/public/images/campus-sunset.png"
        points = segmenter.run(sample, x=0.757, y=0.577)
        clocks = segmenter.run(sample, concept="clock")
        if not points or not clocks:
            raise RuntimeError("SAM 3 did not detect the tower or clock in campus-sunset.png")
        if len(points) < 2 or len(clocks) < 2:
            print("Only one match for a sample prompt. Check multi-mask support.", file=sys.stderr)
        print(f"SAM 3 ready: {backend}, point candidates={len(points)}, clocks={len(clocks)}")
        return
    for line in sys.stdin:
        try:
            command = json.loads(line)
            result = {"backend": backend, "candidates": segmenter.run(**command)}
            print(json.dumps(result, allow_nan=False), flush=True)
        except MediaError as exc:
            print(json.dumps({"error": True, "status": 422, "message": str(exc)}), flush=True)
        except ModelLoadError:
            raise
        except Exception:
            traceback.print_exc(file=sys.stderr)
            print('{"error":true}', flush=True)


if __name__ == "__main__":
    main()
