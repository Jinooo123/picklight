const api = require("../../api");

Page({
  data: { title: "", description: "", busy: false, saved: false, redirecting: false, error: "" },
  onLoad(options) {
    this.ownerId = wx.getStorageSync("moment-user")?.id;
    if (options.id === undefined) return;
    // 旧版投稿链接与普通话题入口共用一个投稿编辑器。
    this.topicId = Number(options.id);
    this.setData({ redirecting: true });
    this.openContribution();
  },
  openContribution() {
    if (!Number.isSafeInteger(this.topicId) || this.topicId < 1) {
      this.setData({ error: "话题不存在" });
      return;
    }
    this.setData({ error: "" });
    wx.redirectTo({
      url: "/pages/topic-editor/topic-editor?topicId=" + this.topicId,
      fail: () => this.setData({ error: "无法打开投稿页，请重试" }),
    });
  },
  onUnload() {
    this.closed = true;
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
  },
  async submit() {
    if (this.data.redirecting || this.data.busy || this.data.saved || !api.login()) return;
    this.setData({ busy: true, error: "" });
    try {
      if (this.ownerId !== wx.getStorageSync("moment-user")?.id) throw Error("账号已切换，请返回话题后重新打开");
      const title = this.data.title.trim(), description = this.data.description.trim();
      if (!title || !description) throw Error("请填写话题名称和简介");
      await api.request("/topics", "POST", { title, description });
      if (this.closed || this.ownerId !== wx.getStorageSync("moment-user")?.id) return;
      this.setData({ saved: true });
      wx.navigateBack();
    } catch (e) {
      if (!this.closed) this.setData({ error: e.message });
    } finally {
      if (!this.closed) this.setData({ busy: false });
    }
  },
});
