const a = require("../../api");
const box = require("../../drafts");
const NO_TOPIC = { id: null, title: "自由记录" };

function emptyForm() {
  return { id: null, title: "", body: "", tags: "", topicId: null, opensAt: null, media: [] };
}

function restoreMedia(m) {
  if (m.id) return { ...a.media(m), previewKey: "id-" + m.id };
  try {
    wx.getFileSystemManager().accessSync(m.localPath);
    return { ...m, previewKey: m.localPath, url: m.localPath, status: m.status === "failed" ? "failed" : "pending" };
  } catch {
    return { ...m, previewKey: m.localPath, url: "", status: "missing" };
  }
}

Page({
  data: {
    ...emptyForm(), topics: [NO_TOPIC], topicIndex: 0, busy: false, uploading: false,
    error: "", drafts: [], boxOpen: false, activeKey: "",
  },
  syncSession() {
    const token = wx.getStorageSync("moment-token") || "";
    if (!this.session || this.session.token !== token) {
      const userId = token && wx.getStorageSync("moment-user")?.id;
      // A guest may have typed before tapping “log in”. Preserve that form on first login.
      const guestForm = this.session && !this.session.token && userId
        ? { title: this.data.title, body: this.data.body, tags: this.data.tags } : {};
      this.session = { token, userId };
      this.setData({ ...emptyForm(), ...guestForm, drafts: [], topics: [NO_TOPIC], topicIndex: 0,
        activeKey: "", busy: false, uploading: false, error: "", boxOpen: false });
      this.refreshBox();
      if (guestForm.title || guestForm.body || guestForm.tags) this.persist();
    }
    return this.session;
  },
  current(session) {
    return !this.unloaded && session === this.session && session.token === wx.getStorageSync("moment-token");
  },
  refreshBox() {
    const drafts = box.list(this.session.userId).map(item => ({
      key: item.key, label: item.title || item.body.slice(0, 25) || "未命名草稿",
    }));
    this.setData({ drafts });
  },
  persist() {
    if (!this.session?.userId || !this.current(this.session)) return true;
    const f = this.data;
    if (!f.activeKey && !(f.id || f.title || f.body || f.tags || f.topicId || f.opensAt || f.media.length)) return true;
    const key = f.activeKey || box.newKey();
    try {
      box.save(this.session.userId, key, f);
      this.setData({ activeKey: key });
      this.refreshBox();
      return true;
    } catch {
      this.setData({ error: "本机草稿未保存，请检查剩余存储空间后重试" });
      return false;
    }
  },
  onHide() { this.persist(); },
  onUnload() { this.persist(); this.unloaded = true; },
  showForm(form, key = "") {
    // 切换草稿后，前一篇的异步回包不能改写当前表单。
    this.session = { ...this.session };
    const topicIndex = this.data.topics.findIndex(t => t.id === form.topicId);
    this.setData({ ...form, activeKey: key, topicIndex: Math.max(0, topicIndex),
      boxOpen: false, busy: false, uploading: false, error: "" });
  },
  openRecord(record) {
    const media = record.media.map(restoreMedia);
    this.showForm({ ...emptyForm(), id: record.id, title: record.title, body: record.body,
      tags: record.tags, topicId: record.topicId, opensAt: record.opensAt, media }, record.key);
    if (media.some(m => m.status === "missing"))
      this.setData({ error: "本地附件已失效，请移除后重新选择图片或视频" });
  },
  async onShow() {
    this.syncSession();
    const state = getApp().globalData;
    const edit = state.edit;
    state.edit = null;
    if (!this.session.userId) return;
    if (edit && edit.user_id === this.session.userId && this.persist()) {
      const previous = box.list(this.session.userId).find(d => d.id === edit.id);
      if (previous) this.openRecord(previous);
      else this.showForm({ ...emptyForm(), id: edit.id, title: edit.title, body: edit.body,
        tags: edit.tags.join("，"), media: edit.media.map(m => ({ ...m, previewKey: "id-" + m.id })), topicId: edit.topic_id, opensAt: edit.opens_at || null });
    }
    const session = this.session;
    try {
      const topics = [NO_TOPIC, ...await a.request("/topics")];
      if (this.current(session)) this.setData({ topics, topicIndex: Math.max(0, topics.findIndex(t => t.id === this.data.topicId)) });
    } catch (e) {
      if (this.current(session)) a.report(e);
    }
  },
  toggleBox() {
    if (!a.login() || this.data.busy || this.data.uploading) return;
    this.syncSession();
    this.setData({ boxOpen: !this.data.boxOpen });
  },
  newDraft() {
    if (!this.data.busy && !this.data.uploading && this.persist()) this.showForm(emptyForm());
  },
  restore(e) {
    if (this.data.busy || this.data.uploading || !this.persist()) return;
    const record = box.list(this.session.userId).find(d => d.key === e.currentTarget.dataset.key);
    if (record) this.openRecord(record);
  },
  async deleteDraft(e) {
    const session = this.session;
    const key = e.currentTarget.dataset.key;
    const answer = await wx.showModal({ title: "删除草稿", content: "确定删除这篇本机草稿？" });
    if (!answer.confirm || !this.current(session)) return;
    box.remove(session.userId, key);
    if (key === this.data.activeKey) this.showForm(emptyForm());
    this.refreshBox();
  },
  input(e) {
    if (this.data.busy) return;
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
    this.persist();
  },
  topic(e) {
    const topicIndex = Number(e.detail.value);
    this.setData({ topicIndex, topicId: this.data.topics[topicIndex].id });
    this.persist();
  },
  async uploadPending(session) {
    for (let i = 0; i < this.data.media.length; i++) {
      const item = this.data.media[i];
      if (item.id) continue;
      if (item.status === "missing") throw Error("本地附件已失效，请移除后重新选择图片或视频");
      let uploaded;
      try {
        uploaded = await a.upload(item.localPath, session.token);
      } catch (e) {
        if (this.current(session)) {
          const media = this.data.media.slice();
          media[i] = { ...item, status: "failed" };
          this.setData({ media });
          this.persist();
        }
        throw e;
      }
      if (!this.current(session)) return;
      const media = this.data.media.slice();
      media[i] = { ...a.media(uploaded), previewKey: "id-" + uploaded.id };
      this.setData({ media });
      this.persist();
    }
  },
  async choose() {
    const session = this.syncSession();
    if (!a.login() || this.data.uploading || this.data.busy) return;
    this.setData({ uploading: true });
    try {
      const b = await wx.chooseMedia({ count: Math.max(1, 9 - this.data.media.length),
        mediaType: ["image", "video"], sourceType: ["album", "camera"] });
      if (!this.current(session)) return;
      const selected = b.tempFiles.map(f => ({ type: f.fileType, localPath: f.tempFilePath, previewKey: f.tempFilePath, url: f.tempFilePath, status: "pending" }));
      this.setData({ media: this.data.media.concat(selected) });
      if (this.persist()) await this.uploadPending(session);
    } catch (e) {
      if (this.current(session) && !String(e.errMsg || "").includes("cancel")) this.setData({ error: e.message || "附件上传失败" });
    } finally {
      if (this.current(session)) this.setData({ uploading: false });
    }
  },
  remove(e) {
    if (this.data.uploading || this.data.busy) return;
    this.setData({ media: this.data.media.filter((_, i) => i !== Number(e.currentTarget.dataset.index)), error: "" });
    this.persist();
  },
  async save() {
    const session = this.syncSession();
    if (!a.login() || this.data.busy || this.data.uploading || !this.persist()) return;
    this.setData({ busy: true, error: "" });
    try {
      await this.uploadPending(session);
      if (!this.current(session)) return;
      const f = this.data;
      const editing = !!f.id;
      await a.request(editing ? "/posts/" + f.id : "/posts", editing ? "PUT" : "POST", {
        title: f.title, body: f.body, tags: f.tags.split(/[,，\s]+/).filter(Boolean),
        topicId: f.topicId, mediaIds: f.media.map(m => m.id), ...(f.opensAt ? { opensAt: f.opensAt } : {}),
      });
      if (!this.current(session)) return;
      box.remove(session.userId, f.activeKey);
      this.showForm(emptyForm());
      this.refreshBox();
      wx.showToast({ title: "片刻已保存" });
      wx.switchTab({ url: editing ? "/pages/me/me" : "/pages/home/home" });
    } catch (e) {
      if (this.current(session)) this.setData({ error: e.message });
    } finally {
      if (this.current(session)) this.setData({ busy: false });
    }
  },
});
