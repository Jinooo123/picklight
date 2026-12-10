const api = require("../../api");

Page({
  data: { topic: null, items: [], nextCursor: null, loading: true, error: "" },
  onLoad(options) {
    this.topicId = Number(options.id);
    this.readVersion = 0;
  },
  onShow() {
    this.opening = false;
    return this.load(false);
  },
  onHide() {
    this.readVersion++;
    this.setData({ topic: null, items: [], nextCursor: null, loading: true, error: "" });
  },
  onUnload() {
    this.readVersion++;
  },
  async load(more) {
    const cursor = more ? this.data.nextCursor : null;
    if (more && (this.data.loading || !cursor)) return;
    const version = ++this.readVersion;
    this.setData({ ...(!more && { topic: null, items: [], nextCursor: null }), loading: true, error: "" });
    try {
      if (!Number.isSafeInteger(this.topicId) || this.topicId < 1) throw Error("话题不存在");
      const path = "/topics/" + this.topicId + "/posts";
      const result = await api.request(path + (cursor ? "?before=" + encodeURIComponent(cursor) : ""));
      if (version !== this.readVersion) return;
      const posts = result.items.map(api.post);
      this.setData({
        topic: result.topic,
        items: more ? this.data.items.concat(posts) : posts,
        nextCursor: result.nextCursor,
      });
    } catch (e) {
      if (version !== this.readVersion) return;
      this.retryMore = more;
      this.setData({ error: e.message });
    } finally {
      if (version === this.readVersion) this.setData({ loading: false });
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
    if (!this.data.topic || this.opening) return;
    this.opening = true;
    wx.navigateTo({ url: "/pages/topic-editor/topic-editor?topicId=" + this.topicId, fail: () => {
      this.opening = false;
      api.report(Error("打开失败，请重试"));
    } });
  },
});
