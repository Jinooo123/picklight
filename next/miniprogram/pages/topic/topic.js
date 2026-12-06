const api = require("../../api");

Page({
  data: { topic: null, items: [], total: 0, page: 0, loading: true, error: "" },

  onLoad(options) {
    this.topicId = Number(options.id);
    this.readVersion = 0;
  },
  onShow() {
    this.opening = false;
    return this.load();
  },
  onHide() {
    this.readVersion++;
    this.setData({ items: [], total: 0, page: 0, loading: true, error: "" });
  },
  onUnload() {
    this.readVersion++;
  },
  onPullDownRefresh() {
    return this.load();
  },
  onReachBottom() {
    if (!this.data.loading && !this.data.error && this.data.items.length < this.data.total)
      return this.load(this.data.page + 1);
  },
  retry() {
    return this.load(this.failedPage || 1);
  },
  async load(page = 1) {
    const version = ++this.readVersion;
    this.setData({ ...(page === 1 && { items: [], total: 0, page: 0 }), loading: true, error: "" });
    try {
      if (!Number.isSafeInteger(this.topicId) || this.topicId < 1) throw Error("话题不存在");
      const params = "topic=" + this.topicId + "&pageSize=10&includeOrder=1&page=" + page;
      const snapshot = page > 1 ? "&snapshotMaxId=" + this.snapshotMaxId : "";
      const [topics, listing] = await Promise.all([
        page === 1 ? api.request("/topics") : [this.data.topic],
        api.request("/posts?" + params + snapshot),
      ]);
      if (version !== this.readVersion) return;
      const topic = topics.find(item => item.id === this.topicId);
      if (!topic) {
        this.setData({ topic: null, items: [], total: 0 });
        throw Error("话题不存在");
      }
      if (page > 1 && listing.orderVersion !== this.orderVersion) return this.load();
      this.snapshotMaxId = listing.snapshotMaxId;
      this.orderVersion = listing.orderVersion;
      const items = listing.items.map(api.post);
      this.setData({ topic, items: page === 1 ? items : this.data.items.concat(items), total: listing.total, page });
    } catch (error) {
      if (version !== this.readVersion) return;
      this.failedPage = page;
      this.setData({ error: error.message });
    } finally {
      if (version === this.readVersion) {
        this.setData({ loading: false });
        wx.stopPullDownRefresh();
      }
    }
  },
  open(url) {
    if (this.opening) return;
    this.opening = true;
    wx.navigateTo({ url, fail: () => {
      this.opening = false;
      api.report(new Error("打开失败，请重试"));
    } });
  },
  addMemory() {
    if (this.data.topic) this.open("/pages/topic-editor/topic-editor?topicId=" + this.topicId);
  },
  detail(e) {
    this.open("/pages/detail/detail?id=" + e.currentTarget.dataset.id);
  },
});
