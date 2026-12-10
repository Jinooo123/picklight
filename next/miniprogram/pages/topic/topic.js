const api = require("../../api");

Page({
  data: { topic: null, items: [], nextCursor: null, loading: true, error: "" },
  onLoad(options) {
    this.topicId = Number(options.id);
  },
  onShow() {
    return this.load(false);
  },
  async load(more) {
    if (more && (this.data.loading || !this.data.nextCursor)) return;
    const version = this.version = (this.version || 0) + 1;
    const cursor = more ? this.data.nextCursor : null;
    this.setData({ loading: true, error: "" });
    try {
      const path = "/topics/" + this.topicId + "/posts";
      const result = await api.request(path + (cursor ? "?before=" + cursor : ""));
      if (this.version !== version) return;
      const posts = result.items.map(api.post);
      this.setData({
        topic: result.topic,
        items: more ? this.data.items.concat(posts) : posts,
        nextCursor: result.nextCursor,
      });
    } catch (e) {
      if (this.version === version) {
        this.retryMore = more;
        this.setData({ error: e.message });
      }
    } finally {
      if (this.version === version) this.setData({ loading: false });
    }
  },
  retry() {
    return this.load(this.retryMore);
  },
  onReachBottom() {
    if (!this.data.error) return this.load(true);
  },
  async onPullDownRefresh() {
    try { await this.load(false); } finally { wx.stopPullDownRefresh(); }
  },
  add() {
    if (api.login() && this.data.topic) {
      wx.navigateTo({ url: "/pages/topic-form/topic-form?id=" + this.topicId });
    }
  },
});
