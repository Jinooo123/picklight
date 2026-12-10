const api = require("../../api");

Page({
  data: {
    contributing: false, topicTitle: "", title: "", description: "", body: "",
    photos: [], busy: false, choosing: false, saved: false, error: "",
  },
  onLoad(options) {
    this.ownerId = wx.getStorageSync("moment-user")?.id;
    this.topicId = Number(options.id);
    if (this.topicId) {
      const source = getCurrentPages().slice(-2)[0]?.data.topic;
      this.setData({
        contributing: true,
        topicTitle: source?.id === this.topicId ? source.title : "共同回忆",
      });
      wx.setNavigationBarTitle({ title: "添加回忆" });
    }
    this.requestId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  },
  onUnload() {
    this.closed = true;
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
  },
  async choose() {
    if (this.data.busy || this.data.choosing || this.data.photos.length >= 9) return;
    this.setData({ choosing: true });
    try {
      const result = await wx.chooseMedia({ count: 9 - this.data.photos.length, mediaType: ["image"] });
      const photos = result.tempFiles.map(file => ({ path: file.tempFilePath }));
      this.setData({ photos: this.data.photos.concat(photos) });
    } catch (e) {
      if (!String(e.errMsg).includes("cancel")) api.report(e);
    } finally {
      if (!this.closed) this.setData({ choosing: false });
    }
  },
  remove(e) {
    if (!this.data.busy) this.setData({ photos: this.data.photos.filter((_, i) => i !== Number(e.currentTarget.dataset.index)) });
  },
  checkOwner() {
    if (this.closed || this.ownerId !== wx.getStorageSync("moment-user")?.id)
      throw Error("账号已切换，请返回话题后重新打开");
  },
  async submit() {
    if (this.data.busy || this.data.choosing || this.data.saved || !api.login()) return;
    this.setData({ busy: true, error: "" });
    try {
      this.checkOwner();
      if (this.data.contributing) {
        const body = this.data.body.trim();
        if (!body && !this.data.photos.length) throw Error("请写下回忆或选择照片");
        for (const [i, photo] of this.data.photos.entries()) {
          if (photo.id) continue;
          this.checkOwner();
          const uploaded = await api.upload(photo.path);
          this.checkOwner();
          this.setData({ ["photos[" + i + "].id"]: uploaded.id });
        }
        this.checkOwner();
        await api.request("/posts", "POST", {
          title: this.data.topicTitle, body, tags: [], topicId: this.topicId,
          mediaIds: this.data.photos.map(photo => photo.id), requestId: this.requestId,
        });
      } else {
        const title = this.data.title.trim(), description = this.data.description.trim();
        if (!title || !description) throw Error("请填写话题名称和简介");
        await api.request("/topics", "POST", { title, description });
      }
      this.checkOwner();
      this.setData({ saved: true });
      wx.navigateBack();
    } catch (e) {
      if (!this.closed) this.setData({ error: e.message });
    } finally {
      if (!this.closed) this.setData({ busy: false });
    }
  },
});
