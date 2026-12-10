const a = require("../../api");
const { UploadQueue } = require("../../upload-queue");
const { buildPostPayload } = require("../../editor-media");

const NO_TOPIC = { id: null, title: "自由记录" };
const STATUS_TEXT = {
  pending: "等待上传",
  uploading: "上传中",
  uploaded: "上传成功",
  failed: "上传失败",
  cancelled: "已取消",
};

function storedMediaUrl(url) {
  const value = String(url || "");
  const uploadPath = value.indexOf("/uploads/");
  return uploadPath >= 0 ? value.slice(uploadPath).split("?")[0] : value;
}

function emptyDraft() {
  return {
    title: "",
    body: "",
    tags: "",
    topics: [NO_TOPIC],
    topicId: null,
    topicIndex: 0,
    media: [],
    failedCount: 0,
    hasActiveUploads: false,
    canAddImage: true,
    canAddVideo: true,
    mediaLimit: 9,
    busy: false,
    error: "",
    id: null,
  };
}

Page({
  data: emptyDraft(),

  createQueue() {
    const queue = new UploadQueue({
      concurrency: 3,
      getToken: () => this.draft?.token || "",
      onChange: (items) => {
        if (!this.unloaded && this.mediaQueue === queue) this.applyMedia(items);
      },
    });
    return queue;
  },

  ensureQueue() {
    if (!this.mediaQueue) {
      this.mediaQueue = this.createQueue();
      this.applyMedia([]);
    }
    return this.mediaQueue;
  },

  replaceQueue(attachments = [], options = {}) {
    const previous = this.mediaQueue;
    const queue = this.createQueue();
    this.mediaQueue = queue;
    try {
      if (attachments.length) queue.restore(attachments, options);
      else this.applyMedia([]);
    } catch (error) {
      queue.dispose();
      this.mediaQueue = previous;
      throw error;
    }
    previous?.dispose();
    return queue;
  },

  applyMedia(items) {
    const media = items.map((item, index) => {
      const previewUrl = item.url ? a.media(item).url : item.localPath;
      return {
        ...item,
        position: index + 1,
        previewUrl,
        statusText: STATUS_TEXT[item.status] || item.status,
      };
    });
    const types = new Set(media.map((item) => item.type));
    this.setData({
      media,
      failedCount: media.filter((item) => item.status === "failed").length,
      hasActiveUploads: media.some((item) => item.status === "pending" || item.status === "uploading"),
      canAddImage: !types.has("video") && media.length < 9,
      canAddVideo: media.length === 0,
      mediaLimit: types.has("video") ? 1 : 9,
    });
  },

  getMediaAttachments() {
    return this.ensureQueue().attachments();
  },

  getMediaSnapshot() {
    return this.ensureQueue().snapshot();
  },

  restoreMediaAttachments(attachments, options = {}) {
    const normalized = (attachments || []).map((item) => ({
      ...item,
      url: storedMediaUrl(item.url),
    }));
    return this.replaceQueue(normalized, options).attachments();
  },

  syncSession() {
    const token = wx.getStorageSync("moment-token") || "";
    const userId = token && wx.getStorageSync("moment-user")?.id;
    if (!this.draft) {
      this.draft = { token, userId };
      this.ensureQueue();
    } else if (this.draft.token !== token) {
      const sameUser = userId && userId === this.draft.userId;
      const attachments = sameUser ? this.getMediaAttachments() : [];
      this.draft = { token, userId };
      this.replaceQueue(attachments);
      if (sameUser) {
        this.setData({ busy: false, error: "" });
      } else {
        const topics = this.data.topics;
        this.setData({ ...emptyDraft(), topics });
      }
    }
    return this.draft;
  },

  currentDraft(draft) {
    return !this.unloaded && this.draft === draft && draft.token === wx.getStorageSync("moment-token");
  },

  onUnload() {
    this.unloaded = true;
    this.mediaQueue?.dispose();
  },

  async onShow() {
    this.syncSession();
    const state = getApp().globalData;
    const edit = state.edit;
    state.edit = null;
    if (!this.draft.token) return;
    if (edit && edit.user_id === wx.getStorageSync("moment-user")?.id) {
      this.draft = { ...this.draft };
      this.setData({
        ...emptyDraft(),
        topics: this.data.topics,
        id: edit.id,
        title: edit.title,
        body: edit.body,
        tags: edit.tags.join("，"),
        topicId: edit.topic_id,
      });
      this.restoreMediaAttachments(edit.media.map((item) => ({
        id: item.id,
        type: item.type,
        url: storedMediaUrl(item.url),
        localPath: item.localPath || "",
        status: "uploaded",
      })));
    }
    const draft = this.draft;
    try {
      const options = await a.request("/topics");
      const topics = [NO_TOPIC, ...options];
      if (!this.currentDraft(draft)) return;
      this.setData({
        topics,
        topicIndex: Math.max(0, topics.findIndex((topic) => topic.id === this.data.topicId)),
      });
    } catch (error) {
      if (this.currentDraft(draft)) a.report(error);
    }
  },

  input(event) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value });
  },

  topic(event) {
    const topicIndex = Number(event.detail.value);
    this.setData({ topicIndex, topicId: this.data.topics[topicIndex].id });
  },

  chooseImages() {
    return this.chooseFiles("image", "album");
  },

  takePhoto() {
    return this.chooseFiles("image", "camera");
  },

  chooseVideo() {
    return this.chooseFiles("video", "album");
  },

  async chooseFiles(mediaType, sourceType) {
    const draft = this.syncSession();
    if (!a.login() || this.data.busy) return;
    if (mediaType === "image" && !this.data.canAddImage) {
      return a.report(Error("最多上传 9 张图片，且不能与视频混合"));
    }
    if (mediaType === "video" && !this.data.canAddVideo) {
      return a.report(Error("视频必须单独上传，每次只能选择 1 个"));
    }
    const queue = this.ensureQueue();
    try {
      const result = await wx.chooseMedia({
        count: mediaType === "image" ? 9 - this.data.media.length : 1,
        mediaType: [mediaType],
        sourceType: [sourceType],
      });
      if (!this.currentDraft(draft) || this.mediaQueue !== queue) return;
      queue.add(result.tempFiles);
      this.setData({ error: "" });
    } catch (error) {
      if (this.currentDraft(draft) && !String(error.errMsg || "").includes("cancel")) a.report(error);
    }
  },

  previewImage(event) {
    const current = event.currentTarget.dataset.url;
    wx.previewImage({
      current,
      urls: this.data.media.filter((item) => item.type === "image").map((item) => item.previewUrl),
    });
  },

  cancelUpload(event) {
    this.ensureQueue().cancel(event.currentTarget.dataset.clientId);
  },

  removeMedia(event) {
    this.ensureQueue().remove(event.currentTarget.dataset.clientId);
  },

  retryUpload(event) {
    this.ensureQueue().retry(event.currentTarget.dataset.clientId);
  },

  retryFailed() {
    this.ensureQueue().retryFailed();
  },

  async save() {
    const draft = this.syncSession();
    if (!a.login() || this.data.busy) return;
    const prepared = buildPostPayload(this.data, this.ensureQueue());
    if (!prepared.ok) {
      this.setData({ error: prepared.message });
      a.report(Error(prepared.message));
      return;
    }
    this.setData({ busy: true, error: "" });
    try {
      await a.request(
        "/posts" + (this.data.id ? "/" + this.data.id : ""),
        this.data.id ? "PUT" : "POST",
        prepared.payload,
      );
      if (!this.currentDraft(draft)) return;
      this.mediaQueue.clear();
      this.setData({
        title: "",
        body: "",
        tags: "",
        id: null,
        topicIndex: 0,
        topicId: null,
      });
      wx.showToast({ title: "片刻已保存" });
      wx.switchTab({ url: "/pages/home/home" });
    } catch (error) {
      if (this.currentDraft(draft)) this.setData({ error: error.message });
    } finally {
      if (this.currentDraft(draft)) this.setData({ busy: false });
    }
  },
});
