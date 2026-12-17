const IMAGE_LIMIT = 10 * 1024 * 1024;
const VIDEO_LIMIT = 30 * 1024 * 1024;
const MAX_IMAGES = 9;
const STATUSES = Object.freeze({
  PENDING: "pending",
  UPLOADING: "uploading",
  UPLOADED: "uploaded",
  FAILED: "failed",
  CANCELLED: "cancelled",
});

function fileExtension(path) {
  const clean = String(path || "").split(/[?#]/)[0];
  const match = clean.match(/\.([^.\\/]+)$/);
  return match ? match[1].toLowerCase() : "";
}

function mediaType(file) {
  const declared = String(file.fileType || file.type || "").toLowerCase();
  const mime = String(file.mimeType || "").toLowerCase();
  const ext = fileExtension(file.tempFilePath || file.path || file.localPath);
  const mimeType = mime === "image/jpeg" || mime === "image/png"
    ? "image"
    : mime === "video/mp4" ? "video" : "";
  const extensionType = ["jpg", "jpeg", "png"].includes(ext)
    ? "image"
    : ext === "mp4" ? "video" : "";
  if (mime && !mimeType) throw new Error(declared === "video" ? "视频仅支持 MP4 格式" : "图片仅支持 JPEG、PNG 格式");
  if (ext && !extensionType) throw new Error(declared === "video" ? "视频仅支持 MP4 格式" : "图片仅支持 JPEG、PNG 格式");
  if (mimeType && extensionType && mimeType !== extensionType) throw new Error("文件类型与扩展名不一致");
  const detected = mimeType || extensionType;
  if (detected && (declared === "image" || declared === "video") && declared !== detected) {
    throw new Error("文件类型与选择类型不一致");
  }
  if (detected) return detected;
  if (declared === "image") throw new Error("图片仅支持 JPEG、PNG 格式");
  if (declared === "video") throw new Error("视频仅支持 MP4 格式");
  throw new Error("仅支持 JPEG、PNG 图片和 MP4 视频");
}

function validateFiles(files, existing = []) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const normalized = files.map((file) => {
    const localPath = file.tempFilePath || file.path || file.localPath;
    if (!localPath) throw new Error("文件路径无效");
    const type = mediaType(file);
    const size = Number(file.size);
    if (!Number.isFinite(size) || size < 0) throw new Error("无法读取文件大小");
    if (!size) throw new Error("所选文件为空，请重新选择");
    if (type === "image" && size > IMAGE_LIMIT) throw new Error("图片不能超过 10MB");
    if (type === "video" && size > VIDEO_LIMIT) throw new Error("视频不能超过 30MB");
    return { localPath, type, size };
  });
  const active = existing.filter((item) => !item.removed);
  const types = new Set(active.map((item) => item.type).concat(normalized.map((item) => item.type)));
  if (types.size > 1) throw new Error("图片和视频不能混合上传");
  const total = active.length + normalized.length;
  if (types.has("video") && total > 1) throw new Error("每次只能上传 1 个视频");
  if (types.has("image") && total > MAX_IMAGES) throw new Error("最多上传 9 张图片");
  return normalized;
}

function parseUploadResponse(response) {
  let body = response && response.data;
  if (typeof body === "string") {
    try {
      body = body ? JSON.parse(body) : {};
    } catch {
      throw new Error("上传响应异常");
    }
  }
  if (!Number.isInteger(response?.statusCode) || response.statusCode < 200 || response.statusCode >= 300) {
    throw new Error(body && body.message ? body.message : "上传失败");
  }
  const media = body && body.data;
  if (!Number.isSafeInteger(media?.id) || media.id < 1) throw new Error("上传响应缺少媒体 ID");
  return media;
}

class UploadQueue {
  constructor(options = {}) {
    this.concurrency = options.concurrency || 3;
    if (!Number.isInteger(this.concurrency) || this.concurrency < 1) {
      throw new Error("上传并发数必须是正整数");
    }
    this.uploadFile = options.uploadFile || ((request) => wx.uploadFile(request));
    this.getOrigin = options.getOrigin || (() => getApp().globalData.api);
    this.getToken = options.getToken || (() => wx.getStorageSync("moment-token") || "");
    this.origin = this.getOrigin();
    this.token = this.getToken();
    this.onUnauthorized = options.onUnauthorized || (() => {});
    this.onChange = options.onChange || (() => {});
    this.items = [];
    this.sequence = 0;
    this.clientSequence = 0;
    this.disposed = false;
  }

  snapshot() {
    return this.items
      .filter((item) => !item.removed)
      .sort((a, b) => a.order - b.order)
      .map(({ task, attempt, removed, ...item }) => ({ ...item }));
  }

  attachments() {
    return this.snapshot().map(({ clientId, order, progress, error, size, ...attachment }) => attachment);
  }

  mediaIds() {
    return this.items
      .filter((item) => !item.removed && item.status === STATUSES.UPLOADED)
      .sort((a, b) => a.order - b.order)
      .map((item) => item.id);
  }

  add(files) {
    if (this.disposed) throw new Error("上传队列已关闭");
    const normalized = validateFiles(files, this.items);
    const added = normalized.map((file) => ({
      clientId: `media-${++this.clientSequence}`,
      id: null,
      type: file.type,
      url: "",
      localPath: file.localPath,
      size: file.size,
      order: this.sequence++,
      progress: 0,
      status: STATUSES.PENDING,
      error: "",
      attempt: 0,
      task: null,
      removed: false,
    }));
    this.items.push(...added);
    this.changed();
    this.pump();
    return added.map((item) => item.clientId);
  }

  cancel(clientId) {
    const item = this.find(clientId);
    if (!item || item.status !== STATUSES.UPLOADING) return false;
    const task = item.task;
    item.attempt += 1;
    item.task = null;
    item.status = STATUSES.CANCELLED;
    item.error = "已取消";
    if (task && typeof task.abort === "function") task.abort();
    this.changed();
    this.pump();
    return true;
  }

  remove(clientId) {
    const item = this.find(clientId);
    if (!item) return false;
    const task = item.task;
    item.attempt += 1;
    item.task = null;
    item.removed = true;
    if (task && typeof task.abort === "function") task.abort();
    this.changed();
    this.pump();
    return true;
  }

  retry(clientId) {
    const item = this.find(clientId);
    if (!item || ![STATUSES.FAILED, STATUSES.CANCELLED].includes(item.status)) return false;
    item.attempt += 1;
    item.status = STATUSES.PENDING;
    item.progress = 0;
    item.error = "";
    this.changed();
    this.pump();
    return true;
  }

  retryFailed() {
    let count = 0;
    for (const item of this.items) {
      if (!item.removed && item.status === STATUSES.FAILED) {
        item.attempt += 1;
        item.status = STATUSES.PENDING;
        item.progress = 0;
        item.error = "";
        count += 1;
      }
    }
    if (count) {
      this.changed();
      this.pump();
    }
    return count;
  }

  restore(attachments, options = {}) {
    if (this.disposed) throw new Error("上传队列已关闭");
    if (this.items.some((item) => !item.removed)) throw new Error("恢复附件前请先清空队列");
    if (!Array.isArray(attachments)) throw new Error("附件数据无效");
    const restored = attachments.map((attachment, index) => {
      const type = attachment && attachment.type;
      if (type !== "image" && type !== "video") throw new Error("附件类型无效");
      const uploaded = Number.isInteger(attachment.id) && attachment.id > 0;
      if (!uploaded && !attachment.localPath) throw new Error("本地附件路径无效");
      let status = uploaded ? STATUSES.UPLOADED : attachment.status;
      let error = attachment.error || "";
      if (!uploaded && status === STATUSES.UPLOADING) {
        status = STATUSES.FAILED;
        error = "上传已中断，请重试";
      }
      if (!uploaded && ![STATUSES.PENDING, STATUSES.FAILED, STATUSES.CANCELLED, "missing"].includes(status)) {
        status = STATUSES.PENDING;
      }
      return {
        clientId: `media-${++this.clientSequence}`,
        id: uploaded ? attachment.id : null,
        type,
        url: attachment.url || "",
        localPath: attachment.localPath || "",
        size: Number.isFinite(Number(attachment.size)) ? Number(attachment.size) : null,
        order: this.sequence + index,
        progress: uploaded ? 100 : Number(attachment.progress) || 0,
        status,
        error,
        attempt: 0,
        task: null,
        removed: false,
      };
    });
    validateRestoredItems(restored);
    this.sequence += restored.length;
    this.items.push(...restored);
    this.changed();
    if (options.autoUpload) this.pump();
    return restored.map((item) => item.clientId);
  }

  clear() {
    const items = this.items;
    this.items = [];
    for (const item of items) {
      const task = item.task;
      item.attempt += 1;
      item.task = null;
      item.removed = true;
      if (task && typeof task.abort === "function") task.abort();
    }
    this.sequence = 0;
    this.changed();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.onChange = () => {};
    this.clear();
    this.token = "";
  }

  find(clientId) {
    return this.items.find((item) => item.clientId === clientId && !item.removed);
  }

  changed(progressOnly = false) {
    this.onChange(this.snapshot(), progressOnly);
  }

  pump() {
    if (this.disposed) return;
    let uploading = this.items.filter((item) => !item.removed && item.status === STATUSES.UPLOADING).length;
    for (const item of this.items) {
      if (this.disposed || uploading >= this.concurrency) break;
      if (!item.removed && item.status === STATUSES.PENDING) {
        uploading += 1;
        this.start(item);
      }
    }
  }

  current(item, attempt) {
    return !item.removed && item.attempt === attempt && item.status === STATUSES.UPLOADING;
  }

  start(item) {
    // 任务在等待期间可能发生登出或切换服务。永远不向新地址发送旧会话或文件。
    if (this.getOrigin() !== this.origin || this.getToken() !== this.token) return this.dispose();
    item.status = STATUSES.UPLOADING;
    item.progress = 0;
    item.error = "";
    const attempt = ++item.attempt;
    const settle = (status, error) => {
      if (!this.current(item, attempt)) return;
      item.task = null;
      item.status = status;
      item.error = error || "";
      this.changed();
      this.pump();
    };
    const request = {
      url: String(this.origin).replace(/\/+$/, "") + "/api/media",
      filePath: item.localPath,
      name: "file",
      header: { Authorization: "Bearer " + this.token },
      success: (response) => {
        if (!this.current(item, attempt)) return;
        if (response?.statusCode === 401) {
          // 先中止整个队列，避免普通失败分支继续发送下一个文件。
          const token = this.token;
          this.dispose();
          if (this.getOrigin() === this.origin && this.getToken() === token) this.onUnauthorized(token);
          return;
        }
        try {
          const media = parseUploadResponse(response);
          if (media.type !== item.type || typeof media.url !== "string" || !media.url.startsWith("/uploads/"))
            throw new Error("上传结果与所选文件不符，请重新选择");
          item.id = media.id;
          item.url = media.url;
          item.progress = 100;
          settle(STATUSES.UPLOADED);
        } catch (error) {
          settle(STATUSES.FAILED, error.message);
        }
      },
      fail: (cause) => {
        const message = cause && cause.errMsg && /timeout/i.test(cause.errMsg)
          ? "上传超时，请重试"
          : "上传失败，请重试";
        settle(STATUSES.FAILED, message);
      },
    };
    try {
      const task = this.uploadFile(request);
      if (this.current(item, attempt)) item.task = task;
      if (task && typeof task.onProgressUpdate === "function") {
        task.onProgressUpdate((event) => {
          if (!this.current(item, attempt)) return;
          const progress = Math.max(0, Math.min(100, Number(event.progress) || 0));
          if (item.progress === progress) return;
          item.progress = progress;
          this.changed(true);
        });
      }
    } catch (error) {
      settle(STATUSES.FAILED, error.message || "上传失败，请重试");
    }
    this.changed();
  }
}

function validateRestoredItems(items) {
  const types = new Set(items.map((item) => item.type));
  if (types.size > 1) throw new Error("图片和视频不能混合上传");
  if (types.has("video") && items.length > 1) throw new Error("每次只能上传 1 个视频");
  if (types.has("image") && items.length > MAX_IMAGES) throw new Error("最多上传 9 张图片");
  const uploadedIds = items.filter((item) => item.id).map((item) => item.id);
  if (new Set(uploadedIds).size !== uploadedIds.length) throw new Error("附件 ID 不能重复");
}

module.exports = {
  UploadQueue,
  STATUSES,
  IMAGE_LIMIT,
  VIDEO_LIMIT,
  MAX_IMAGES,
  validateFiles,
  parseUploadResponse,
};
