const api = require("../../api");

Page({
  data: { topics: [], loading: true, error: "" },
  onShow() {
    return this.refresh();
  },
  async refresh() {
    const version = this.version = (this.version || 0) + 1;
    this.setData({ loading: true, error: "" });
    try {
      const topics = await api.request("/topics");
      if (this.version === version) this.setData({ topics: topics.slice().reverse() });
    } catch (e) {
      if (this.version === version) this.setData({ error: e.message });
    } finally {
      if (this.version === version) this.setData({ loading: false });
    }
  },
  async onPullDownRefresh() {
    try { await this.refresh(); } finally { wx.stopPullDownRefresh(); }
  },
  create() {
    if (api.login()) wx.navigateTo({ url: "/pages/topic-form/topic-form" });
  },
});
