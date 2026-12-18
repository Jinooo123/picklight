const a = require("../../api");
const box = require("../../drafts");
const { UploadQueue } = require("../../upload-queue");
const { prepareMediaSubmission } = require("../../editor-media");
const STATUS_TEXT = { pending: "等待上传", uploading: "上传中", uploaded: "上传成功", failed: "上传失败", cancelled: "已取消", missing: "本地文件已失效" };
const NO_TOPIC = { id: null, title: "自由记录" };
function emptyDraft() {
  return {
    capsule: false,
    unlockDate: "",
    unlockTime: "",
    title: "",
    body: "",
    tags: "",
    topics: [NO_TOPIC],
    topicId: null,
    topicIndex: 0,
    media: [],
    previewError: false,
    busy: false,
    uploading: false,
    failedCount: 0, canAddImage: true, canAddVideo: true, mediaLimit: 9,
    error: "",
    id: null,
    version: null,
    editConflict: false,
    checkingEdit: false,
    editCheckError: "",
    published: false,
    canDiscardSubmission: false,
    activeKey: "",
    boxOpen: false,
  };
}

function restoreMedia(media) {
  if (media.id) return box.attachment(media);
  try {
    wx.getFileSystemManager().accessSync(media.localPath);
    return { ...media, previewKey: media.localPath, url: media.localPath,
      status: ["failed", "cancelled"].includes(media.status) ? media.status : "pending" };
  } catch {
    return { ...media, previewKey: media.localPath, url: "", status: "missing" };
  }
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

module.exports = function editor(topicForm = false) {
  return {
    data: { ...emptyDraft(), topicForm, topicTitle: "", drafts: [] },
    createQueue() {
      const draft = this.draft;
      const queue = new UploadQueue({
        onUnauthorized: a.expireSession,
        onChange: (items, progressOnly) => {
          if (this.mediaQueue === queue && this.currentDraft(draft)) {
            this.applyMedia(items);
            // 草稿只记录附件和状态，不需要每次进度回调都同步写入本地存储。
            if (!progressOnly && !this.restoringQueue) this.persist();
          }
        },
      });
      return queue;
    },
    ensureQueue() {
      if (!this.mediaQueue) this.replaceQueue();
      return this.mediaQueue;
    },
    replaceQueue(attachments = []) {
      const previous = this.mediaQueue;
      const previousPreviews = this.previews;
      this.previews = new Map();
      const queue = this.createQueue();
      this.mediaQueue = queue;
      this.restoringQueue = true;
      try {
        const normalized = attachments.map(item => {
          const clean = box.attachment(item);
          const restored = restoreMedia(clean);
          if (!restored.id && ["pending", "uploading"].includes(restored.status))
            return { ...restored, status: "failed", error: "上传已中断，请重试" };
          return restored;
        });
        if (normalized.length) queue.restore(normalized);
        this.applyMedia(queue.snapshot());
      } catch (error) {
        queue.dispose();
        this.mediaQueue = previous;
        this.previews = previousPreviews;
        throw error;
      } finally {
        this.restoringQueue = false;
      }
      previous?.dispose();
      return queue;
    },
    restoreMediaAttachments(items) { return this.replaceQueue(items).attachments(); },
    async loadPreview(id) {
      const draft = this.draft;
      const previews = this.previews;
      if (!a.previewTicket || this.data.checkingEdit || !this.currentDraft(draft) || previews.get(id)?.pending) return;
      const preview = { pending: true };
      previews.set(id, preview);
      try {
        Object.assign(preview, await a.previewTicket(id));
      } catch (error) {
        preview.error = error.statusCode === 404 ? "附件已失效，请移除后重新选择" : error.message || "预览失败，请重试";
      }
      preview.pending = false;
      if (this.currentDraft(draft) && this.previews === previews && previews.get(id) === preview)
        this.applyMedia(this.mediaQueue.snapshot());
    },
    retryPreview(e) {
      const id = Number(e.currentTarget.dataset.id);
      if (this.data.media.some(m => m.id === id)) this.loadPreview(id);
    },
    refreshPreviews() {
      return Promise.all(this.data.media.filter(m => {
        if (!m.id) return false;
        const preview = this.previews.get(m.id);
        return !preview || preview.expiresAt <= Date.now() + 15_000;
      }).map(m => this.loadPreview(m.id)));
    },
    applyMedia(items) {
      const media = items.map((item, index) => {
        const preview = this.previews.get(item.id);
        if (item.id && !preview) this.loadPreview(item.id);
        const previewUrl = item.id ? preview?.url || "" : item.status === "missing" ? "" : item.localPath;
        return { ...item, previewUrl, previewFailure: preview?.error || "", previewKey: item.clientId, position: index + 1,
          statusText: item.status === "uploading" && item.progress === 100 ? "正在确认文件" : STATUS_TEXT[item.status] || item.status };
      });
      const types = new Set(media.map(item => item.type));
      this.setData({ media, uploading: media.some(item => ["pending", "uploading"].includes(item.status)),
        previewError: this.data.previewError && media[0]?.previewUrl === this.data.media[0]?.previewUrl,
        failedCount: media.filter(item => item.status === "failed").length,
        canAddImage: !types.has("video") && media.length < 9, canAddVideo: !media.length,
        mediaLimit: types.has("video") ? 1 : 9 });
    },
    onLoad(options) {
      if (topicForm) {
        this.fixedTopicId = Number(options?.topicId);
        this.enteringTopicForm = true;
      }
    },
    onRouteDone() {
      if (!this.enteringTopicForm) return;
      this.enteringTopicForm = false;
      // 进场动画结束后再返回，避免微信接受 navigateBack 却仍停留在表单。
      if (this.data.published) this.returnToTopic();
    },
    endSession(token, expired) {
      if (this.draft?.token !== token) return;
      this.persist();
      this.resumeDraft = expired && this.data.activeKey
        ? { scope: this.draft.scope, key: this.data.activeKey } : null;
      this.mediaQueue?.dispose();
      this.previews?.clear();
      this.draft = null;
      this.setData({ ...emptyDraft(), drafts: [], topicTitle: "" });
    },
    syncSession() {
      if (!this.stopSessionListener && a.onSessionEnd)
        this.stopSessionListener = a.onSessionEnd((token, expired) => this.endSession(token, expired));
      const token = wx.getStorageSync("moment-token") || "";
      const userId = token && wx.getStorageSync("moment-user")?.id;
      const scope = box.storageKey(userId);
      const origin = getApp().globalData.api;
      if (!this.draft || this.draft.token !== token || this.draft.scope !== scope || this.draft.origin !== origin) {
        const sameUser = !!userId && origin === this.draft?.origin && scope === this.draft?.scope;
        const guestForm = this.draft && this.draft.origin === origin && !this.draft.token && userId
          ? { title: this.data.title, body: this.data.body, tags: this.data.tags, topicId: this.data.topicId,
            ...capsuleFields(this.data) } : {};
        this.draft = { token, userId, scope, origin, createAttempt: sameUser ? this.draft.createAttempt : null };
        if (sameUser) {
          this.setData({
            media: this.data.media.map(m => m.id ? restoreMedia(m) : m),
            busy: false, uploading: false, error: "",
          });
        } else {
          this.loadEditContent = false;
          this.setData({ ...emptyDraft(), ...guestForm, topicTitle: "" });
          if (guestForm.title || guestForm.body || guestForm.tags || guestForm.capsule) this.persist();
        }
        this.refreshBox();
        const resume = this.resumeDraft;
        if (token) this.resumeDraft = null;
        const saved = resume && scope === resume.scope && !this.data.activeKey &&
          this.availableDrafts().find(record => record.key === resume.key);
        if (saved) this.openRecord(saved);
        else this.replaceQueue(this.data.media);
      }
      return this.draft;
    },
    currentDraft(draft) {
      return !this.unloaded && !!draft && this.draft === draft && draft.origin === getApp().globalData.api &&
        draft.token === (wx.getStorageSync("moment-token") || "");
    },
    onUnload() {
      this.persist();
      this.unloaded = true;
      this.stopSessionListener?.();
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
        const fields = this.loadEditContent ? {
          title: post.title, body: post.body, tags: post.tags.join("，"), version: post.version ?? null,
          media: post.media.map(restoreMedia), topicId: post.topic_id,
        } : { editConflict: Number.isSafeInteger(post.version) && this.data.version !== post.version };
        this.loadEditContent = false;
        this.setData({ ...fields, checkingEdit: false });
        if (fields.media) this.replaceQueue(fields.media);
        if (fields.editConflict) this.persist();
        return true;
      } catch (error) {
        if (!current()) return false;
        if ([401, 403, 404].includes(error.statusCode)) this.discardEdit(error.message);
        else this.setData({ editCheckError: error.message });
        return false;
      }
    },
    async reloadLatest() {
      if (!this.data.editConflict || this.data.busy || this.data.uploading || !this.persist()) return;
      // 旧稿留在草稿箱。新表单只从服务端读取，不能给旧字段直接换上新版本号。
      this.showForm({ id: this.data.id, checkingEdit: true });
      this.loadEditContent = true;
      await this.onShow();
    },
    discardEdit(message) {
      this.loadEditContent = false;
      this.draft = { ...this.draft, createAttempt: null };
      this.setData({ ...emptyDraft(), error: message });
      this.replaceQueue();
      this.refreshBox();
    },
    availableDrafts() {
      const drafts = box.list(this.draft?.userId);
      return topicForm
        ? drafts.filter(item => !item.id && item.topicId === this.fixedTopicId)
        : drafts;
    },
    refreshBox() {
      this.setData({ drafts: this.availableDrafts().map(item => ({
        key: item.key, label: (item.editConflict ? "旧版草稿 · " : "") + (item.title || item.body.slice(0, 25) || "未命名草稿"),
      })) });
    },
    persist() {
      if (!this.draft?.userId || !this.currentDraft(this.draft) || this.data.checkingEdit || this.data.published)
        return true;
      const form = this.data;
      if (!form.activeKey && !(form.title || form.body || form.tags || form.media.length ||
        form.capsule || (!topicForm && form.topicId))) return true;
      const key = form.activeKey || box.newKey();
      try {
        box.save(this.draft.userId, key, form, this.draft.createAttempt);
        this.setData({ activeKey: key });
        this.refreshBox();
        return true;
      } catch {
        this.setData({ error: "本机草稿未保存，请检查剩余存储空间后重试" });
        return false;
      }
    },
    showForm(fields = {}, record = null) {
      const { topics, topicTitle } = this.data;
      const topicId = topicForm ? this.fixedTopicId : (fields.topicId ?? null);
      this.loadEditContent = false;
      // 切换表单后，旧表单的请求回包不能改写当前内容。
      this.draft = { ...this.draft, createAttempt: record?.createAttempt ?? null };
      this.setData({
        ...emptyDraft(), ...fields, topics, topicTitle, topicId,
        topicIndex: Math.max(0, topics.findIndex(topic => topic.id === topicId)),
        activeKey: record?.key || "",
        canDiscardSubmission: !!record?.createAttempt,
      });
      this.replaceQueue(fields.media || []);
    },
    openRecord(record) {
      const media = record.media.map(restoreMedia);
      this.showForm({
        ...capsuleFields(record), id: record.id, version: record.version ?? null, title: record.title, body: record.body,
        tags: record.tags, topicId: record.topicId, media, checkingEdit: !!record.id,
        error: media.some(m => m.status === "missing") ? "本地附件已失效，请移除后重新选择图片或视频" : "",
      }, record);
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
      this.openRecord(record);
      if (record.id && await this.verifyEdit(this.draft)) void this.refreshPreviews();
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
        const saved = this.availableDrafts().find(item => item.id === edit.id && !item.editConflict);
        if (saved) {
          this.openRecord(saved);
        } else {
          this.showForm({ id: edit.id, checkingEdit: true });
          this.loadEditContent = true;
        }
      }
      const draft = this.draft;
      if (this.data.id && !(await this.verifyEdit(draft))) return;
      void this.refreshPreviews();
      try {
        const options = await a.request("/topics");
        const topics = [NO_TOPIC, ...options];
        if (!this.currentDraft(draft)) return;
        const topicId = topicForm ? this.fixedTopicId : this.data.topicId;
        const index = topics.findIndex(t => t.id === topicId);
        if (topicForm && index < 0) {
          this.setData({ topicTitle: "", topicId: null });
          throw new Error("话题不存在");
        }
        this.setData({ topics, topicId, topicIndex: Math.max(0, index), topicTitle: topics[index]?.title || "" });
      } catch (e) {
        if (this.currentDraft(draft)) this.setData({ error: e.message });
      }
    },
    input(e) {
      if (this.data.busy || this.data.published) return;
      this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
      this.persist();
    },
    setCapsule(e) {
      if (this.data.busy) return;
      const capsule = e.detail.value;
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const pad = n => String(n).padStart(2, "0");
      this.setData({
        capsule,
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
    choose() { return this.chooseImages(); },
    async chooseFiles(mediaType, sourceType) {
      const draft = this.syncSession();
      if (!a.login() || this.data.busy || this.data.published) return;
      const queue = this.ensureQueue();
      try {
        const selection = await wx.chooseMedia({
          count: mediaType === "image" ? Math.max(1, 9 - this.data.media.length) : 1,
          mediaType: [mediaType], sourceType: mediaType === "video" ? ["album", "camera"] : [sourceType],
        });
        if (!this.currentDraft(draft) || this.mediaQueue !== queue || this.data.busy || this.data.published) return;
        queue.add(selection.tempFiles);
        this.setData({ error: "" });
      } catch (error) {
        if (this.currentDraft(draft) && !String(error.errMsg || "").includes("cancel")) {
          this.setData({ error: error.message || "附件上传失败" });
        }
      }
    },
    async previewImage(e) {
      const draft = this.draft;
      const key = e.currentTarget.dataset.clientId;
      await this.refreshPreviews();
      if (!this.currentDraft(draft)) return;
      const images = this.data.media.filter(item => item.type === "image" && item.previewUrl);
      const current = images.find(item => item.clientId === key);
      if (current) wx.previewImage({ current: current.previewUrl, urls: images.map(item => item.previewUrl) });
    },
    videoError(e) {
      const video = this.data.media[0];
      if (!video || e.currentTarget.dataset.src !== video.previewUrl) return;
      if (this.previews.get(video.id)?.expiresAt <= Date.now()) this.loadPreview(video.id);
      else this.setData({ previewError: true });
    },
    cancelUpload(e) { if (!this.data.busy) this.ensureQueue().cancel(e.currentTarget.dataset.clientId); },
    retryUpload(e) { if (!this.data.busy) this.ensureQueue().retry(e.currentTarget.dataset.clientId); },
    retryFailed() { if (!this.data.busy) this.ensureQueue().retryFailed(); },
    removeMedia(e) { if (!this.data.busy) this.ensureQueue().remove(e.currentTarget.dataset.clientId); },
    remove(e) {
      const item = this.data.media[Number(e.currentTarget.dataset.index)];
      if (item) this.removeMedia({ currentTarget: { dataset: { clientId: item.clientId } } });
    },
    async discardSubmission() {
      const draft = this.draft;
      if (!draft?.createAttempt || this.data.id || this.data.busy || this.data.uploading || this.data.published) return;
      let answer;
      try {
        answer = await wx.showModal({
          title: "另写一条投稿？",
          content: "将清空本次表单。已经发布的作品会保留。",
          confirmText: "另写一条",
          cancelText: "保留草稿",
        });
      } catch {
        return;
      }
      if (!answer.confirm || !this.currentDraft(draft) || !draft.createAttempt || this.data.busy || this.data.uploading) return;
      if (this.data.activeKey) box.remove(draft.userId, this.data.activeKey);
      this.showForm();
      this.refreshBox();
    },
    async save() {
      const draft = this.syncSession();
      if (!a.login() || this.data.busy || this.data.published || this.data.checkingEdit || this.data.editConflict) return;
      const prepared = prepareMediaSubmission(this.ensureQueue());
      if (!prepared.ok) { this.setData({ error: prepared.message }); a.report(Error(prepared.message)); return; }
      if (topicForm && (!this.data.topicTitle || this.data.topicId !== this.fixedTopicId)) {
        this.setData({ error: "请先重新加载话题" });
        return;
      }
      if (!this.persist()) return;
      this.setData({ busy: true, error: "" });
      try {
        if (!this.currentDraft(draft)) return;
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
          title: topicForm && !this.data.title.trim() ? this.data.topicTitle : this.data.title,
          body: this.data.body,
          tags: this.data.tags.split(/[,，\s]+/).filter(Boolean),
          topicId: this.data.topicId,
          ...(unlockAt ? { unlockAt } : {}),
          mediaIds: prepared.mediaIds,
        };
        if (editing) {
          await a.request("/posts/" + this.data.id, "PUT", { ...body, version: this.data.version });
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
            ...body, requestId: draft.createAttempt.id, requestRevision: draft.createAttempt.revision ?? 1,
          });
        }
        if (!this.currentDraft(draft)) return;
        if (this.data.activeKey) box.remove(draft.userId, this.data.activeKey);
        draft.createAttempt = null;
        this.refreshBox();
        if (topicForm) {
          this.setData({ published: true, canDiscardSubmission: false, activeKey: "" });
          wx.showToast({ title: "回忆已添加" });
          if (!this.enteringTopicForm) this.returnToTopic();
          return;
        }
        this.showForm();
        wx.showToast({ title: "片刻已保存" });
        wx.switchTab({ url: editing ? "/pages/me/me" : "/pages/home/home" });
      } catch (e) {
        if (this.currentDraft(draft) && this.data.id && e.statusCode === 409) {
          this.setData({ editConflict: true, error: "" });
          this.persist();
        } else if (this.currentDraft(draft))
          this.setData({ error: e.message || "发布失败，请重试", canDiscardSubmission: !!draft.createAttempt });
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
