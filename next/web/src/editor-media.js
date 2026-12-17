import { computed, onBeforeUnmount, ref, watch } from "vue";

// 先校验整批文件，避免拖入混合文件时已经上传了第一项。
function batchType(files, existing) {
  const types = new Set(existing.map(item => item.type));
  for (const file of files) {
    const mime = file.type.toLowerCase();
    const ext = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase();
    const video = mime.startsWith("video/") || ["mp4", "mov", "webm", "avi"].includes(ext);
    const type = video ? "video" : "image";
    if (!file.size) throw Error("所选文件为空，请重新选择");
    if (video) {
      if ((mime && mime !== "video/mp4") || (ext && ext !== "mp4")) throw Error("视频仅支持 MP4 格式");
      if (file.size > 30 * 1024 * 1024) throw Error("视频不能超过 30MB");
    } else {
      if ((!mime && !ext) || (mime && !["image/jpeg", "image/png"].includes(mime)) ||
          (ext && !["jpg", "jpeg", "png"].includes(ext))) throw Error("图片仅支持 JPEG、PNG 格式");
      if (file.size > 10 * 1024 * 1024) throw Error("图片不能超过 10MB");
    }
    types.add(type);
  }
  if (types.size > 1) throw Error("图片和视频不能混合上传");
  const total = existing.length + files.length;
  if (types.has("video") && total > 1) throw Error("每次只能上传 1 个视频");
  if (total > 9) throw Error("最多上传 9 张图片");
  return types.has("video") ? "video" : "image";
}

// 使用浏览器真实上传进度，沿用 api() 的身份校验、超时与错误处理。
export function sendForm(url, { method, headers, signal, body, onProgress }) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open(method, url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total) onProgress?.(Math.floor(100 * event.loaded / event.total));
    };
    xhr.onload = () => resolve({
      status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300,
      json: () => JSON.parse(xhr.responseText),
    });
    xhr.onerror = xhr.onabort = () => reject(Error("上传中断"));
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(body);
  });
}

export function useEditorMedia({ editor, modal, token, api, notice }) {
  const pending = ref(null);
  const video = computed(() => editor.value.media.find(item => item.type === "video"));
  const videoUrl = ref("");
  const previewError = ref(false);
  let request;

  function cancelUpload() {
    if (!request) return;
    request.abort();
    request = null;
    pending.value.message = "上传已取消";
  }
  function clearPending() {
    cancelUpload();
    pending.value = null;
    if (videoUrl.value) URL.revokeObjectURL(videoUrl.value);
    videoUrl.value = "";
    previewError.value = false;
  }
  watch([modal, editor, token], clearPending, { flush: "sync" });
  onBeforeUnmount(clearPending);

  function upload(event) {
    const files = Array.from(event.dataTransfer?.files ?? event.target.files);
    if (!event.dataTransfer) event.target.value = "";
    if (!files.length || !token.value || modal.value !== "editor") return;
    if (pending.value) return notice("请先完成或移除当前上传");
    try {
      const type = batchType(files, editor.value.media);
      if (type === "video") videoUrl.value = URL.createObjectURL(files[0]);
      pending.value = { files, type, index: 0, progress: 0, message: "" };
      return resumeUpload();
    } catch (error) {
      notice(error.message);
    }
  }
  async function resumeUpload() {
    const batch = pending.value;
    if (!batch || request) return;
    const current = request = new AbortController();
    batch.message = "";
    try {
      // 成功后才前移游标。重试沿用剩余文件和原顺序。
      for (; batch.index < batch.files.length; batch.index++) {
        const file = batch.files[batch.index];
        const body = new FormData();
        body.append("file", file);
        batch.progress = 0;
        const media = await api("/media", { method: "POST", body, signal: current.signal,
          onProgress: percent => { if (current === request) batch.progress = percent; } });
        if (current !== request) return;
        if (!Number.isSafeInteger(media?.id) || media.id < 1 || media.type !== batch.type ||
            typeof media.url !== "string" || !media.url.startsWith("/uploads/"))
          throw Error("上传结果与所选文件不符，请重新选择");
        editor.value.media.push(media);
      }
      pending.value = null;
    } catch (error) {
      if (current === request) batch.message = error.message;
    } finally {
      if (current === request) request = null;
    }
  }
  return { video, videoUrl, previewError, pending, upload, cancelUpload, clearPending, resumeUpload };
}
