const a = require("../../api");
const NO_TOPIC = { id: null, title: "自由记录" };
function emptyDraft() {
  return {
    title: "",
    body: "",
    tags: "",
    topics: [NO_TOPIC],
    topicId: null,
    topicIndex: 0,
    media: [],
    busy: false,
    uploading: false,
    error: "",
    id: null,
  };
}

Page({
  data: emptyDraft(),
  syncSession() {
    const token = wx.getStorageSync("moment-token") || "";
    if (!this.draft || this.draft.token !== token) {
      const userId = token && wx.getStorageSync("moment-user")?.id;
      if (this.draft?.token) {
        if (userId && userId === this.draft.userId) {
          this.setData({ media: this.data.media.map(a.media), busy: false, uploading: false, error: "" });
        } else {
          this.setData(emptyDraft());
        }
      }
      this.draft = { token, userId };
    }
    return this.draft;
  },
  currentDraft(draft) {
    return !this.unloaded && this.draft === draft && draft.token === wx.getStorageSync("moment-token");
  },
  onUnload() {
    this.unloaded = true;
  },
  async onShow() {
    this.syncSession();
    const state = getApp().globalData;
    const edit = state.edit;
    state.edit = null;
    if (!this.draft.token) return;
    if (edit && edit.user_id === wx.getStorageSync("moment-user")?.id) {
      // 新打开的编辑表单也不能接收上一份草稿的上传或保存回包。
      this.draft = { ...this.draft };
      this.setData({
        ...emptyDraft(),
        id: edit.id,
        title: edit.title,
        body: edit.body,
        tags: edit.tags.join("，"),
        media: edit.media,
        topicId: edit.topic_id,
      });
    }
    const draft = this.draft;
    try {
      const options = await a.request("/topics");
      const topics = [NO_TOPIC, ...options];
      if (!this.currentDraft(draft)) return;
      this.setData({
        topics,
        topicIndex: Math.max(0, topics.findIndex(t => t.id === this.data.topicId)),
      });
    } catch (e) {
      if (this.currentDraft(draft)) a.report(e);
    }
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
  },
  topic(e) {
    const topicIndex = Number(e.detail.value);
    this.setData({ topicIndex, topicId: this.data.topics[topicIndex].id });
  },
  async choose() {
    const draft = this.syncSession();
    if (!a.login()) return;
    if (this.data.uploading || this.data.busy) return;
    this.setData({ uploading: true });
    try {
      const b = await wx.chooseMedia({
        count: Math.max(1, 9 - this.data.media.length),
        mediaType: ["image", "video"],
        sourceType: ["album", "camera"],
      });
      for (const f of b.tempFiles) {
        if (!this.currentDraft(draft)) return;
        if (this.data.media.length >= 9) throw Error("最多 9 个文件");
        const m = await a.upload(f.tempFilePath, draft.token);
        if (!this.currentDraft(draft)) return;
        this.setData({ media: this.data.media.concat(a.media(m)) });
      }
    } catch (e) {
      if (this.currentDraft(draft) && !String(e.errMsg || "").includes("cancel")) a.report(e);
    } finally {
      if (this.currentDraft(draft)) this.setData({ uploading: false });
    }
  },
  remove(e) {
    this.setData({
      media: this.data.media.filter(
        (_, i) => i !== Number(e.currentTarget.dataset.index),
      ),
    });
  },
  async save() {
    const draft = this.syncSession();
    if (!a.login() || this.data.busy || this.data.uploading) return;
    this.setData({ busy: true, error: "" });
    try {
      await a.request(
        "/posts" + (this.data.id ? "/" + this.data.id : ""),
        this.data.id ? "PUT" : "POST",
        {
          title: this.data.title,
          body: this.data.body,
          tags: this.data.tags.split(/[,，\s]+/).filter(Boolean),
          topicId: this.data.topicId,
          mediaIds: this.data.media.map((m) => m.id),
        },
      );
      if (!this.currentDraft(draft)) return;
      this.setData({
        title: "",
        body: "",
        tags: "",
        media: [],
        id: null,
        topicIndex: 0,
        topicId: null,
      });
      wx.showToast({ title: "片刻已保存" });
      wx.switchTab({ url: "/pages/home/home" });
    } catch (e) {
      if (this.currentDraft(draft)) this.setData({ error: e.message });
    } finally {
      if (this.currentDraft(draft)) this.setData({ busy: false });
    }
  },
});
