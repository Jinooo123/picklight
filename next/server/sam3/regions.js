import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";

const concepts = new Map(Object.entries({
  天空: "sky", 晚霞: "sunset sky", 钟楼: "clock tower", 表盘: "clock", 钟面: "clock",
  人: "person", 人物: "person", 猫: "cat", 小猫: "cat", 狗: "dog", 树: "tree",
  花: "flower", 樱花: "cherry blossom", 樱花树: "cherry blossom tree", 建筑: "building", 草坪: "grass", 云: "cloud",
  书架: "bookshelf", 书: "book", 窗户: "window", 操场: "running track", 跑道: "running track",
  塔楼: "tower", 树木: "tree", 草地: "grass", 猫咪: "cat", 教学楼: "school building",
  白云: "cloud", 自行车: "bicycle", 路灯: "street light", 湖面: "lake", 图书馆: "library",
  时钟: "clock", 钟塔: "clock tower", 夕阳: "sunset sky", 小狗: "dog", 单车: "bicycle",
  花朵: "flower", 校园: "campus", 篮球: "basketball", 建筑物: "building", 书本: "book",
  手表: "watch", 腕表: "watch", 手环: "smart bracelet", 智能手环: "smart bracelet",
  "fitness tracker": "smart bracelet",
  手机: "cell phone", 智能手机: "cell phone", 相机: "camera", 照相机: "camera",
  镜头: "camera lens", 相机镜头: "camera lens", 眼镜盒: "glasses case", 眼镜: "glasses",
  墨镜: "sunglasses", 太阳镜: "sunglasses", 太阳眼镜: "sunglasses",
  笔记本: "notebook", 记事本: "notebook", 手账: "notebook", 笔: "pen", 圆珠笔: "pen",
  钱包: "wallet", 卡包: "card holder", 盆栽: "potted plant", 花盆: "plant pot",
  背包: "backpack", 耳机: "headphones", 钥匙: "keys", 水杯: "cup", 水瓶: "water bottle",
}));
const names = new Map();
for (const [name, word] of concepts) {
  if (!names.has(word)) names.set(word, [word]);
  names.get(word).push(name);
}
export function subjectTerms(value) {
  const name = value.normalize("NFKC").trim();
  return names.get(concepts.get(name.toLowerCase()) || name.toLowerCase()) || [name];
}
const alternatives = new Map([
  ["cherry blossom", ["cherry blossom tree", "pink flowers"]],
  ["cherry blossom tree", ["flowering tree"]],
  ["flower", ["flowers", "blossoms"]],
  ["clock tower", ["tower"]], ["sunset sky", ["sky"]],
  ["school building", ["building"]], ["running track", ["track"]],
  // 泛指运动追踪设备时模型会把传统腕表也排在前面，先查更具体的手环。
  ["smart bracelet", ["fitness tracker"]],
]);
const normalized = v => Number.isFinite(v) && v >= 0 && v <= 1;

function unpack(geometry) {
  const mask = inflateSync(geometry, { maxOutputLength: 4 + 1440 * 1440 / 8 });
  const w = mask.readUInt16BE(0), h = mask.readUInt16BE(2);
  if (!w || !h || w > 1440 || h > 1440 || mask.length !== 4 + Math.ceil(w * h / 8))
    throw new Error("无效的选区掩码");
  return mask;
}

function contains(mask, { x, y, label = 1 }) {
  const w = mask.readUInt16BE(0), h = mask.readUInt16BE(2);
  const bit = Math.min(h - 1, Math.floor(y * h)) * w + Math.min(w - 1, Math.floor(x * w));
  return ((mask[4 + (bit >> 3)] >> (7 - bit % 8)) & 1) === label;
}

function sameGeometry(a, b) {
  return b && (Buffer.compare(a, b) === 0 || unpack(a).equals(unpack(b)));
}

const regionHash = (media, data) => createHash("sha256").update(media + "/").update(data).digest("hex");

// 在固定尺寸的掩码上比较交并比。极小物体保留精确匹配，以免错合并相邻细节。
const bitCount = new Uint8Array(256);
for (let i = 1; i < 256; i++) bitCount[i] = bitCount[i >> 1] + (i & 1);
function area(shape) {
  let cells = 0;
  for (let i = 0; i < shape.length; i++) cells += bitCount[shape[i]];
  return cells;
}
// 细表带、镜腿等可能在缩略图中消失，细长的笔也容易被像素取整放大差异。
// 缩略图只用于初筛，最终用原始掩码决定是否为同一物体。
function maskOverlap(a, b) {
  let common = 0, left = 0, right = 0;
  for (let i = 4; i < a.length; i++) {
    common += bitCount[a[i] & b[i]];
    left += bitCount[a[i]];
    right += bitCount[b[i]];
  }
  return { iou: common / (left + right - common), coverage: common / Math.max(left, right) };
}
function closestRegion(shape, mask, known, points, maskOf, suggest) {
  const cells = area(shape);
  const coarseLimit = suggest ? 0.60 : 0.86;
  let best, highest = 0;
  for (const item of known.values()) {
    if (!item.precise || item.shape?.length !== shape.length) continue;
    // 旧版 ID 取自 PNG。即使换了描边或编码，也能认回完全相同的小目标。
    let other;
    if (shape.equals(item.shape)) {
      other = maskOf(item);
      if (mask.equals(other)) return item;
    }
    // 即使较小选区完全落在较大选区内，交并比也不可能超过两者面积之比。
    // 一轮最多五个候选，已知区域的面积只算一次。
    const size = item.cells ??= area(item.shape);
    const smaller = Math.min(cells, size);
    if (smaller < 24 || smaller / Math.max(cells, size) <= coarseLimit) continue;
    let overlap = 0;
    for (let i = 0; i < shape.length; i++) overlap += bitCount[shape[i] & item.shape[i]];
    const union = cells + size - overlap;
    const coarse = overlap / union;
    if (overlap >= 24 && coarse > coarseLimit) {
      other ??= maskOf(item);
      if (mask.readUInt32BE(0) !== other.readUInt32BE(0)) continue;
      if (!points.every(point => contains(other, point))) continue;
      const { iou, coverage } = maskOverlap(mask, other);
      // 边缘轻微漂移时要求两份轮廓相互覆盖。小目标与显式纠偏保留较严的判定。
      const same = (coarse > 0.90 && iou > 0.94) ||
        (points.length === 1 && smaller >= 128 && coarse > 0.86 && iou > 0.90 && coverage > 0.94);
      if (same && iou > highest) {
        best = item;
        highest = iou;
      }
      // 整体与细节可能同时命中。仅将相近的已公开选区作为额外选项，保留新轮廓。
      if (suggest && !same && iou > 0.65) suggest(item, iou);
    }
  }
  return best;
}

export function parsePrompt(body) {
  const { x, y, concept, points } = body ?? {};
  if (points !== undefined) {
    if (x !== undefined || y !== undefined || concept !== undefined || !Array.isArray(points) ||
        !points.length || points.length > 8 || points[0]?.label !== 1 ||
        points.some(p => !normalized(p?.x) || !normalized(p.y) || ![0, 1].includes(p.label)))
      throw Object.assign(new Error("请从一个保留点开始，最多选择 8 个有效的加选或排除点"), { status: 400 });
    return { points: points.map(({ x, y, label }) => ({ x, y, label })) };
  }
  if (concept === undefined && normalized(x) && normalized(y)) return { x, y };
  if (x === undefined && y === undefined && typeof concept === "string") {
    const name = concept.normalize("NFKC").trim();
    if (concepts.has(name.toLowerCase()) || alternatives.has(name.toLowerCase())) {
      const word = concepts.get(name.toLowerCase()) || name.toLowerCase();
      return { concept: word, ...(alternatives.has(word) ? { alternatives: alternatives.get(word) } : {}) };
    }
    if (/^[a-zA-Z][a-zA-Z0-9 -]{0,30}$/.test(name)) return { concept: name };
  }
  throw Object.assign(new Error("请选择照片上的位置，或输入常用名称（如天空、钟面、猫）或英文短语"), { status: 400 });
}

export function createRegionStore(db, now) {
  // 确认留言时才保存图层及物体小图。取消、换图或超时都不向数据库写入草稿。
  const previews = new Map();
  const key = (user, post, media, region, x, y) => [user, post, media, region, x, y].join("/");
  const visible = column => db.prepare(`SELECT r.${column} AS png FROM photo_regions r
    JOIN comment_photo_anchors a ON a.region_id=r.id AND a.media_id=r.media_id
    JOIN visible_comments c ON c.id=a.comment_id
    WHERE r.media_id=? AND r.id=? AND c.post_id=? LIMIT 1`);
  const overlay = visible("overlay"), thumbnail = visible("cutout");
  const reusable = db.prepare(`SELECT 1 FROM comment_photo_anchors a
    JOIN visible_comments c ON c.id=a.comment_id
    WHERE a.media_id=? AND a.region_id=? AND c.post_id=? AND a.x=? AND a.y=? LIMIT 1`);
  const published = columns => db.prepare(`SELECT ${columns} FROM photo_regions WHERE id IN (
    SELECT a.region_id FROM comment_photo_anchors a
    JOIN visible_comments c ON c.id=a.comment_id JOIN media m ON m.id=a.media_id AND m.post_id=c.post_id
    WHERE a.media_id=? AND a.region_id IS NOT NULL)`);
  const layers = published("id,shape,geometry IS NOT NULL AS precise");
  const hits = published("id,geometry IS NOT NULL AS precise,CASE WHEN geometry IS NULL THEN shape END AS shape");
  const image = db.prepare("SELECT overlay,geometry,cutout FROM photo_regions WHERE id=? AND media_id=?");
  const stored = db.prepare("SELECT geometry FROM photo_regions WHERE id=?");
  const owner = db.prepare("SELECT post_id FROM media WHERE id=?");
  const anchors = db.prepare("SELECT x,y FROM comment_photo_anchors WHERE media_id=? AND region_id=?");
  const persist = db.prepare(`INSERT INTO photo_regions(id,media_id,overlay,shape,geometry,cutout) VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET shape=coalesce(excluded.shape,photo_regions.shape),
      geometry=coalesce(photo_regions.geometry,excluded.geometry),cutout=coalesce(photo_regions.cutout,excluded.cutout)
    WHERE (photo_regions.geometry IS NULL AND excluded.geometry IS NOT NULL)
       OR (photo_regions.cutout IS NULL AND excluded.cutout IS NOT NULL)`);
  // 仅缓存已落库且不可变的掩码，不缓存可见性或预览。256 项最多约 64 MiB。
  const maskLimit = 256, masks = new Map();
  function maskOf(item, retain = true) {
    if (!retain || item.bytes || db.isTransaction) return unpack(item.geometry ?? stored.get(item.id).geometry);
    let mask = masks.get(item.id);
    if (mask) masks.delete(item.id);
    else {
      mask = unpack(item.geometry ?? stored.get(item.id).geometry);
      if (masks.size >= maskLimit) masks.delete(masks.keys().next().value);
    }
    masks.set(item.id, mask);
    return mask;
  }
  return {
    layers(media) {
      return layers.all(media).filter(r => r.shape?.length === 8192)
        .map(r => ({ id: r.id, shape: Buffer.from(r.shape).toString("base64"), precise: !!r.precise }));
    },
    hits(media, point) {
      // 只返回仍可见且覆盖触点的区域。旧版没有精确掩码时沿用缩略图。
      const bit = Math.min(255, Math.floor(point.y * 256)) * 256 + Math.min(255, Math.floor(point.x * 256));
      // 超出容量的尾部图层只查一次，避免按顺序扫描时挤掉下一次查询需要的全部掩码。
      let count = 0;
      return hits.all(media).filter(r => r.precise
        ? contains(maskOf(r, count++ < maskLimit), point)
        : r.shape?.length === 8192 && (r.shape[bit >> 3] & (128 >> (bit % 8))))
        .map(r => r.id);
    },
    preview(user, media, candidates, prompts, post = owner.get(media)?.post_id) {
      const time = now();
      // 先比较缩略图，确定复用对象后再读原始掩码和预览图。
      const known = new Map(layers.all(media).map(row => [row.id, row]));
      const pending = new Map();
      for (const [k, item] of previews) {
        if (item.expires <= time) previews.delete(k);
        else if (item.user === user && item.post === post && item.media === media && !known.get(item.id)?.precise)
          pending.set(item.id, item);
      }
      const choices = new Map();
      let suggested, bestScore = 0;
      function suggest(region, score) {
        if (score > bestScore) {
          suggested = region;
          bestScore = score;
        }
      }
      for (const { x, y, png, shape: encoded, geometry: packed, matched, cutout } of candidates.slice(0, 5)) {
        let bytes = Buffer.from(png, "base64");
        let tile = cutout ? Buffer.from(cutout, "base64") : null;
        if (tile && (tile.length < 8 || tile.length > 65536 || tile.readUInt32BE(0) !== 0x89504e47)) tile = null;
        let shape = encoded ? Buffer.from(encoded, "base64") : null;
        let geometry = packed ? Buffer.from(packed, "base64") : null;
        if (!normalized(x) || !normalized(y) || bytes.length < 4 || bytes.length > 131072 ||
            (shape && shape.length !== 8192) ||
            bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("无效的选区");
        const points = [{ x, y }, ...(prompts ?? [])];
        const mask = geometry && unpack(geometry);
        if (mask && !points.every(point => contains(mask, point))) continue;
        // 描边会覆盖细小缺口。以原始宽高和位图标识选区，压缩级别和 PNG 配色均不影响 ID。
        let regionId = regionHash(media, mask || bytes);
        let match = known.get(regionId);
        if (mask && !match) {
          const legacy = known.get(regionHash(media, bytes));
          // 缺少掩码的历史图层只能按原 PNG 认回，且不能丢掉已有留言的锚点。
          if (legacy && !legacy.precise && anchors.all(media, legacy.id).every(p => contains(mask, p)))
            regionId = legacy.id;
          else if (legacy?.precise && mask.equals(maskOf(legacy))) match = legacy;
          else if (shape) match = closestRegion(shape, mask, known, points, maskOf,
            !prompts && !matched ? suggest : undefined);
        }
        // 另一位用户可能刚发布了同一物体。优先加入公开分组，不让旧草稿抢占匹配。
        if (!match && !known.has(regionId)) {
          match = pending.get(regionId);
          if (!match && mask && shape) match = closestRegion(shape, mask, pending, points, maskOf);
        }
        if (match) {
          if (match.precise) {
            const previous = maskOf(match);
            if (!points.every(point => contains(previous, point))) continue;
            // 相似轮廓复用已有选区时，不能将新轮廓的缩略图写入旧选区。
            if (!mask?.equals(previous)) tile = match.tile ?? null;
          }
          // 同一选区预览与落库使用同一张图。点击坐标和确认权限仍属于本次请求。
          regionId = match.id;
          const saved = match.bytes ? match : image.get(match.id, media);
          bytes = match.bytes ?? Buffer.from(saved.overlay);
          if (saved.cutout) tile = Buffer.from(saved.cutout);
          else if (match.tile) tile = match.tile;
          geometry = saved.geometry;
          shape = match.shape;
        }
        if (!choices.has(regionId))
          choices.set(regionId, { id: regionId, x, y, matched, bytes, tile, shape, geometry, points });
      }
      const ordered = [...choices.values()];
      // 单点优先让用户接续已有讨论，但不能挤掉已识别的更精确分组。
      if (suggested && ordered.length && !ordered.some(c => known.has(c.id))) {
        const { x, y } = ordered[0];
        const saved = image.get(suggested.id, media);
        ordered.unshift({ id: suggested.id, x, y, bytes: Buffer.from(saved.overlay),
          tile: saved.cutout && Buffer.from(saved.cutout), shape: suggested.shape,
          geometry: saved.geometry, points: [{ x, y }] });
      }
      return ordered.slice(0, 5).map(({ id: regionId, x, y, matched, bytes, tile, shape, geometry, points }) => {
        const k = key(user, post, media, regionId, x, y);
        previews.delete(k);
        previews.set(k, { id: regionId, user, post, media, bytes, tile, shape, geometry, points, precise: !!geometry, expires: time + 15 * 60_000 });
        if (previews.size > 96) previews.delete(previews.keys().next().value);
        return { x, y, regionId, ...(matched ? { matched } : {}),
          ...(tile ? { cutout: "data:image/png;base64," + tile.toString("base64") } : {}),
          preview: "data:image/png;base64," + bytes.toString("base64") };
      });
    },
    confirm(user, post, media, region, x, y) {
      const item = previews.get(key(user, post, media, region, x, y));
      if (item && item.expires > now()) {
        // 两人可能同时为同一历史 PNG 补充不同的掩码，先提交者确定精度。
        const previous = stored.get(region)?.geometry;
        if (previous && !sameGeometry(previous, item.geometry))
          throw Object.assign(new Error("选区已更新，请重新识别或改用点选留言"), { status: 422 });
        // 预览后又有相近选区发布时，让用户按原条件确认，不能静默改写请求的区域 ID。
        if (item.geometry && item.shape) {
          // 最后一条留言删除后几何数据依然存在，只有当前公开的分组可以直接接话。
          const active = layers.all(media);
          if (!active.some(r => r.id === region && r.precise) &&
              closestRegion(item.shape, unpack(item.geometry), active, item.points, maskOf))
            throw Object.assign(new Error("这个物体已有新留言，请重新识别后加入对应分组"), { status: 422 });
        }
        persist.run(region, media, item.bytes, item.shape, item.geometry, item.tile);
      } else if (!reusable.get(media, region, post, x, y)) {
        throw Object.assign(new Error("选区已失效，请重新识别或改用点选留言"), { status: 422 });
      }
    },
    overlay(post, media, region, cutout = false) {
      return (cutout ? thumbnail : overlay).get(media, region, post)?.png;
    },
  };
}
