const a = require("../../api");
const box = require("../../drafts");
const { UploadQueue } = require("../../upload-queue");
const { buildPostPayload } = require("../../editor-media");

const NO_TOPIC = { id: null, title: "自由记录" };
const MISSING_MEDIA_MESSAGE = "本地附件已失效，请移除后重新选择图片或视频";
const STATUS_TEXT = {
  pending: "等待上传",
  uploading: "上传中",
  uploaded: "上传成功",
  failed: "上传失败",
  cancelled: "已取消",
};

function storedMediaUrl(url) {
  const value = String(url || "");
  const index = value.indexOf("/uploads/");
  return index >= 0 ? value.slice(index).split("?")[0] : value;
}

function emptyDraft() {
  return {
    capsule: false, unlockDate: "", unlockTime: "",
    title: "", body: "", tags: "", topics: [NO_TOPIC], topicId: null, topicIndex: 0,
    media: [], failedCount: 0, hasActiveUploads: false,
    canAddImage: true, canAddVideo: true, mediaLimit: 9,
    busy: false, uploading: false, error: "", id: null,
    checkingEdit: false, editCheckError: "", published: false,
    canDiscardSubmission: false, activeKey: "", boxOpen: false,
  };
}

function capsuleFields(record) {
  if (record.capsule !== undefined) {
    const { capsule, unlockDate, unlockTime } = record;
    return { capsule, unlockDate, unlockTime };
  }
  const date = new Date(record.opensAt || 0);
  if (!record.opensAt || !Number.isFinite(date.getTime())) return {};
  const pad = n => String(n).padStart(2, "0");
  return {
    capsule: true,
    unlockDate: [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-"),
    unlockTime: pad(date.getHours()) + ":" + pad(date.getMinutes()),
  };
}

function restoredAttachment(media) {
  if (Number.isInteger(media.id) && media.id > 0) {
    return { ...media, url: storedMediaUrl(media.url), status: "uploaded" };
  }
  try {
    if (!media.localPath) throw Error("missing");
    wx.getFileSystemManager().accessSync(media.localPath);
    const status = ["pending", "uploading", "failed", "cancelled"].includes(media.status)
      ? media.status : "pending";
    return {
      ...media, id: null, url: "", status,
      error: status === "failed" ? "上次上传失败，请重试" : "",
      retryable: true,
    };
  } catch {
    return {
      ...media, id: null, url: "", status: "failed",
      error: MISSING_MEDIA_MESSAGE, retryable: false,
    };
  }
}

module.exports = function editor(topicForm = false) {
  return {
    data: { ...emptyDraft(), topicForm, topicTitle: "", drafts: [] },

    onLoad(options) {
      if (topicForm) {
        this.fixedTopicId = Number(options?.topicId);
        this.enteringTopicForm = true;
      }
    },
    onRouteDone() {
      if (!this.enteringTopicForm) return;
      this.enteringTopicForm = false;
      if (this.data.published) this.returnToTopic();
    },

    createQueue() {
      const queue = new UploadQueue({
        concurrency: 3,
        getToken: () => this.draft?.token || "",
        onChange: items => {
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
      const wasSuppressed = this.suppressMediaPersist;
      this.mediaQueue = queue;
      this.suppressMediaPersist = true;
      try {
        if (attachments.length) queue.restore(attachments.map(restoredAttachment), options);
        else this.applyMedia([]);
      } catch (error) {
        queue.dispose();
        this.mediaQueue = previous;
        throw error;
      } finally {
        this.suppressMediaPersist = wasSuppressed;
      }
      previous?.dispose();
      this.mediaSignature = JSON.stringify(queue.attachments());
      return queue;
    },
    applyMedia(items) {
      const media = items.map((item, index) => ({
        ...item,
        position: index + 1,
        previewUrl: item.url ? a.media({ ...item, url: storedMediaUrl(item.url) }).url : item.localPath,
        statusText: STATUS_TEXT[item.status] || item.status,
      }));
      const types = new Set(media.map(item => item.type));
      const uploading = media.some(item => item.status === "pending" || item.status === "uploading");
      this.setData({
        media,
        failedCount: media.filter(item => item.status === "failed").length,
        hasActiveUploads: uploading,
        uploading,
        canAddImage: !types.has("video") && media.length < 9,
        canAddVideo: media.length === 0,
        mediaLimit: types.has("video") ? 1 : 9,
      });
      if (this.suppressMediaPersist || !this.mediaQueue) return;
      const signature = JSON.stringify(this.mediaQueue.attachments());
      if (signature !== this.mediaSignature) {
        this.mediaSignature = signature;
        this.persist();
      }
    },
    getMediaAttachments() { return this.ensureQueue().attachments(); },
    getMediaSnapshot() { return this.ensureQueue().snapshot(); },
    restoreMediaAttachments(attachments, options = {}) {
      return this.replaceQueue(attachments || [], options).attachments();
    },

    syncSession() {
      const token = wx.getStorageSync("moment-token") || "";
      if (!this.draft || this.draft.token !== token) {
        const userId = token && wx.getStorageSync("moment-user")?.id;
        const sameUser = !!userId && userId === this.draft?.userId;
        const guestForm = this.draft && !this.draft.token && userId
          ? { title: this.data.title, body: this.data.body, tags: this.data.tags } : {};
        this.draft = { token, userId, createAttempt: sameUser ? this.draft.createAttempt : null };
        if (sameUser) {
          this.ensureQueue();
          this.setData({ busy: false, error: "" });
        } else {
          this.loadEditContent = false;
          const topics = this.data.topics || [NO_TOPIC];
          this.suppressMediaPersist = true;
          this.replaceQueue([]);
          this.setData({ ...emptyDraft(), topics, ...guestForm });
          this.suppressMediaPersist = false;
          if (guestForm.title || guestForm.body || guestForm.tags) this.persist();
        }
        this.refreshBox();
      }
      this.ensureQueue();
      return this.draft;
    },
    currentDraft(draft) {
      return !this.unloaded && this.draft === draft && draft.token === wx.getStorageSync("moment-token");
    },
    onUnload() {
      this.persist();
      this.unloaded = true;
      this.mediaQueue?.dispose();
    },
    onHide() {
      this.persist();
      if (!this.data.id) return;
      this.editCheckVersion = (this.editCheckVersion || 0) + 1;
      this.setData({ checkingEdit: true, editCheckError: "" });
    },

    async verifyEdit(draft) {
      const id = this.data.id;
      const version = (this.editCheckVersion || 0) + 1;
      this.editCheckVersion = version;
      const current = () => this.editCheckVersion === version && this.data.id === id && this.currentDraft(draft);
      this.setData({ checkingEdit: true, editCheckError: "" });
      try {
        const post = await a.request("/posts/" + id);
        if (!current()) return false;
        if (post.sealed || post.user_id !== draft.userId) {
          this.discardEdit(post.sealed ? "时光胶囊开启后可编辑" : "无法编辑此片刻");
          return false;
        }
        if (this.loadEditContent) {
          this.loadEditContent = false;
          this.setData({
            title: post.title, body: post.body, tags: post.tags.join("，"),
            topicId: post.topic_id, checkingEdit: false,
          });
          this.restoreMediaAttachments(post.media, { autoUpload: false });
        } else {
          this.setData({ checkingEdit: false });
        }
        return true;
      } catch (error) {
        if (!current()) return false;
        if ([401, 403, 404].includes(error.statusCode)) this.discardEdit(error.message);
        else this.setData({ editCheckError: error.message });
        return false;
      }
    },
    discardEdit(message) {
      this.loadEditContent = false;
      this.draft = { ...this.draft, createAttempt: null };
      this.showForm({ error: message });
      this.refreshBox();
    },

    availableDrafts() {
      const drafts = box.list(this.draft?.userId);
      return topicForm ? drafts.filter(item => !item.id && item.topicId === this.fixedTopicId) : drafts;
    },
    refreshBox() {
      this.setData({ drafts: this.availableDrafts().map(item => ({
        key: item.key, label: item.title || item.body.slice(0, 25) || "未命名草稿",
      })) });
    },
    persist() {
      if (!this.draft?.userId || !this.currentDraft(this.draft) || this.data.checkingEdit || this.data.published)
        return true;
      const form = { ...this.data, media: this.mediaQueue ? this.mediaQueue.attachments() : [] };
      if (!form.activeKey && !(form.title || form.body || form.tags || form.media.length ||
        form.capsule || (!topicForm && form.topicId))) return true;
      const key = form.activeKey || box.newKey();
      try {
        box.save(this.draft.userId, key, form, this.draft.createAttempt);
        if (this.data.activeKey !== key) this.setData({ activeKey: key });
        this.refreshBox();
        return true;
      } catch {
        this.setData({ error: "本机草稿未保存，请检查剩余存储空间后重试" });
        return false;
      }
    },
    showForm(fields = {}, record = null, options = {}) {
      const { topics, topicTitle } = this.data;
      const { media = [], ...rest } = fields;
      const topicId = topicForm ? this.fixedTopicId : (rest.topicId ?? null);
      this.loadEditContent = false;
      this.draft = { ...this.draft, createAttempt: record?.createAttempt ?? null };
      this.suppressMediaPersist = true;
      this.setData({
        ...emptyDraft(), ...rest, topics, topicTitle, topicId,
        topicIndex: Math.max(0, topics.findIndex(topic => topic.id === topicId)),
        activeKey: record?.key || "", canDiscardSubmission: !!record?.createAttempt,
      });
      this.replaceQueue(media, { autoUpload: options.autoUpload !== false });
      this.suppressMediaPersist = false;
    },
    openRecord(record) {
      const media = record.media.map(restoredAttachment);
      this.showForm({
        ...capsuleFields(record), id: record.id, title: record.title, body: record.body,
        tags: record.tags, topicId: record.topicId, media, checkingEdit: !!record.id,
        error: media.some(item => item.retryable === false) ? MISSING_MEDIA_MESSAGE : "",
      }, record, { autoUpload: !record.id });
    },
    toggleBox() {
      this.syncSession();
      if (!a.login() || this.data.busy || this.data.uploading || this.data.published) return;
      this.setData({ boxOpen: !this.data.boxOpen });
    },
    newDraft() {
      if (!this.data.busy && !this.data.uploading && this.persist()) this.showForm();
    },
    async restore(e) {
      if (this.data.busy || this.data.uploading || !this.persist()) return;
      const record = this.availableDrafts().find(item => item.key === e.currentTarget.dataset.key);
      if (!record) return;
      try {
        this.openRecord(record);
        if (record.id) await this.verifyEdit(this.draft);
      } catch (error) {
        this.setData({ error: error.message || "草稿附件无法恢复" });
      }
    },
    async deleteDraft(e) {
      const draft = this.draft;
      const key = e.currentTarget.dataset.key;
      const answer = await wx.showModal({ title: "删除草稿", content: "确定删除这篇本机草稿？" });
      if (!answer.confirm || !this.currentDraft(draft) || this.data.busy || this.data.uploading) return;
      box.remove(draft.userId, key);
      if (key === this.data.activeKey) this.showForm();
      this.refreshBox();
    },

    async onShow() {
      this.syncSession();
      const state = getApp().globalData;
      const edit = topicForm ? null : state.edit;
      if (!topicForm) state.edit = null;
      if (topicForm && (!Number.isSafeInteger(this.fixedTopicId) || this.fixedTopicId < 1)) {
        this.setData({ error: "话题不存在" });
        return;
      }
      if (!topicForm && !this.draft.token) return;
      if (edit && this.persist()) {
        const saved = this.availableDrafts().find(item => item.id === edit.id);
        if (saved) this.openRecord(saved);
        else {
          this.showForm({ id: edit.id, checkingEdit: true }, null, { autoUpload: false });
          this.loadEditContent = true;
        }
      }
      const draft = this.draft;
      if (this.data.id && !(await this.verifyEdit(draft))) return;
      try {
        const options = await a.request("/topics");
        const topics = [NO_TOPIC, ...options];
        if (!this.currentDraft(draft)) return;
        const topicId = topicForm ? this.fixedTopicId : this.data.topicId;
        const index = topics.findIndex(topic => topic.id === topicId);
        if (topicForm && index < 0) {
          this.setData({ topicTitle: "", topicId: null });
          throw Error("话题不存在");
        }
        this.setData({ topics, topicId, topicIndex: Math.max(0, index), topicTitle: topics[index]?.title || "" });
      } catch (error) {
        if (this.currentDraft(draft)) this.setData({ error: error.message });
      }
    },

    input(e) {
      if (this.data.busy || this.data.published) return;
      this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
      this.persist();
    },
    setCapsule(e) {
      if (this.data.busy) return;
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const pad = n => String(n).padStart(2, "0");
      this.setData({
        capsule: e.detail.value,
        unlockDate: this.data.unlockDate || [tomorrow.getFullYear(), pad(tomorrow.getMonth() + 1), pad(tomorrow.getDate())].join("-"),
        unlockTime: this.data.unlockTime || "09:00",
      });
      this.persist();
    },
    topic(e) {
      if (topicForm || this.data.busy) return;
      const topicIndex = Number(e.detail.value);
      this.setData({ topicIndex, topicId: this.data.topics[topicIndex].id });
      this.persist();
    },

    chooseImages() { return this.chooseFiles("image", "album"); },
    takePhoto() { return this.chooseFiles("image", "camera"); },
    chooseVideo() { return this.chooseFiles("video", "album"); },
    async chooseFiles(mediaType, sourceType) {
      const draft = this.syncSession();
      if (!a.login() || this.data.busy || this.data.published) return;
      if (mediaType === "image" && !this.data.canAddImage)
        return a.report(Error("最多上传 9 张图片，且不能与视频混合"));
      if (mediaType === "video" && !this.data.canAddVideo)
        return a.report(Error("视频必须单独上传，每次只能选择 1 个"));
      const queue = this.ensureQueue();
      try {
        const result = await wx.chooseMedia({
          count: mediaType === "image" ? 9 - this.data.media.length : 1,
          mediaType: [mediaType], sourceType: [sourceType],
        });
        if (!this.currentDraft(draft) || this.mediaQueue !== queue) return;
        queue.add(result.tempFiles);
        this.setData({ error: "" });
      } catch (error) {
        if (this.currentDraft(draft) && !String(error.errMsg || "").includes("cancel")) {
          this.setData({ error: error.message || "附件选择失败" });
          a.report(error);
        }
      }
    },
    previewImage(e) {
      wx.previewImage({
        current: e.currentTarget.dataset.url,
        urls: this.data.media.filter(item => item.type === "image").map(item => item.previewUrl),
      });
    },
    cancelUpload(e) { this.ensureQueue().cancel(e.currentTarget.dataset.clientId); },
    removeMedia(e) {
      this.ensureQueue().remove(e.currentTarget.dataset.clientId);
      this.setData({ error: "" });
    },
    retryUpload(e) { this.ensureQueue().retry(e.currentTarget.dataset.clientId); },
    retryFailed() { this.ensureQueue().retryFailed(); },

    async discardSubmission() {
      const draft = this.draft;
      if (!draft?.createAttempt || this.data.id || this.data.busy || this.data.uploading || this.data.published) return;
      let answer;
      try {
        answer = await wx.showModal({
          title: "另写一条投稿？", content: "将清空本次表单。已经发布的作品会保留。",
          confirmText: "另写一条", cancelText: "保留草稿",
        });
      } catch { return; }
      if (!answer.confirm || !this.currentDraft(draft) || !draft.createAttempt || this.data.busy || this.data.uploading) return;
      if (this.data.activeKey) box.remove(draft.userId, this.data.activeKey);
      this.showForm();
      this.refreshBox();
    },

    async save() {
      const draft = this.syncSession();
      if (!a.login() || this.data.busy || this.data.published || this.data.checkingEdit) return;
      if (topicForm && (!this.data.topicTitle || this.data.topicId !== this.fixedTopicId)) {
        this.setData({ error: "请先重新加载话题" });
        return;
      }
      if (!this.persist()) return;
      const prepared = buildPostPayload(this.data, this.ensureQueue());
      if (!prepared.ok) {
        this.setData({ error: prepared.message });
        a.report(Error(prepared.message));
        return;
      }
      this.setData({ busy: true, error: "" });
      try {
        const editing = !!this.data.id;
        let unlockAt;
        if (this.data.capsule) {
          const [year, month, day] = this.data.unlockDate.split("-").map(Number);
          const [hour, minute] = this.data.unlockTime.split(":").map(Number);
          const opening = new Date(year, month - 1, day, hour, minute);
          if (!Number.isFinite(opening.getTime()) || opening.getDate() !== day || opening.getHours() !== hour)
            throw Error("请选择有效的本地开启时间");
          unlockAt = opening.toISOString();
        }
        const body = {
          ...prepared.payload,
          title: topicForm && !this.data.title.trim() ? this.data.topicTitle : this.data.title,
          ...(unlockAt ? { unlockAt } : {}),
        };
        if (editing) {
          await a.request("/posts/" + this.data.id, "PUT", body);
        } else {
          const signature = JSON.stringify(body);
          if (!draft.createAttempt) {
            const { randomValues } = await wx.getRandomValues({ length: 16 });
            if (!this.currentDraft(draft)) return;
            draft.createAttempt = { id: new Uint32Array(randomValues).join("-"), signature, revision: 1 };
          } else if (draft.createAttempt.signature !== signature) {
            draft.createAttempt.signature = signature;
            draft.createAttempt.revision = (draft.createAttempt.revision ?? 1) + 1;
          }
          if (!this.persist()) return;
          await a.request("/posts", "POST", {
            ...body, requestId: draft.createAttempt.id,
            requestRevision: draft.createAttempt.revision ?? 1,
          });
        }
        if (!this.currentDraft(draft)) return;
        if (this.data.activeKey) box.remove(draft.userId, this.data.activeKey);
        draft.createAttempt = null;
        this.refreshBox();
        if (topicForm) {
          this.setData({ published: true, canDiscardSubmission: false, activeKey: "" });
          this.replaceQueue([]);
          wx.showToast({ title: "回忆已添加" });
          if (!this.enteringTopicForm) this.returnToTopic();
          return;
        }
        this.showForm();
        wx.showToast({ title: "片刻已保存" });
        wx.switchTab({ url: editing ? "/pages/me/me" : "/pages/home/home" });
      } catch (error) {
        if (this.currentDraft(draft)) {
          this.setData({ error: error.message || "发布失败，请重试", canDiscardSubmission: !!draft.createAttempt });
          this.persist();
        }
      } finally {
        if (this.currentDraft(draft)) this.setData({ busy: false });
      }
    },
    returnToTopic() {
      const stack = getCurrentPages();
      if (stack[stack.length - 2]?.route === "pages/topic/topic") wx.navigateBack();
      else wx.redirectTo({ url: "/pages/topic/topic?id=" + this.fixedTopicId });
    },
  };
};
