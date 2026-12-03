const a = require("../../api");
const PAGE_SIZE = 10;

function markSelected(tags, selectedTags) {
  return tags.map(tag => ({ ...tag, selected: selectedTags.includes(tag.name) }));
}

Page({
  data: {
    items: [],
    tags: [],
    q: "",
    appliedQuery: "",
    selectedTags: [],
    from: "",
    to: "",
    invalidDateRange: false,
    page: 1,
    total: 0,
    loading: false,
    error: "",
  },
  onShow() {
    if (this.returningFromDetail) {
      this.returningFromDetail = false;
      return;
    }
    return this.load();
  },
  input(e) {
    this.setData({ q: e.detail.value });
  },
  search(e) {
    const q = e?.detail?.value ?? this.data.q;
    return this.applyFilters({ q, appliedQuery: q.trim() });
  },
  date(e) {
    return this.applyFilters({ [e.currentTarget.dataset.key]: e.detail.value });
  },
  tag(e) {
    const tag = e.currentTarget.dataset.tag;
    const selected = this.data.selectedTags;
    return this.applyFilters({
      selectedTags: selected.includes(tag) ? selected.filter(t => t !== tag) : [...selected, tag],
    });
  },
  removeFilter(e) {
    const { key, tag } = e.currentTarget.dataset;
    if (key === "tag") {
      return this.applyFilters({ selectedTags: this.data.selectedTags.filter(t => t !== tag) });
    }
    if (key === "q") return this.applyFilters({ q: "", appliedQuery: "" });
    return this.applyFilters({ [key]: "" });
  },
  applyFilters(changes) {
    if (changes.selectedTags) changes.tags = markSelected(this.data.tags, changes.selectedTags);
    this.setData({ ...changes, items: [], total: 0, page: 1 });
    return this.load();
  },
  async load(more = false) {
    if (typeof more !== "boolean") more = false;
    const requestId = (this.requestId || 0) + 1;
    this.requestId = requestId;
    const { from, to } = this.data;
    if (from && to && from > to) {
      this.setData({
        invalidDateRange: true, loading: false, error: "",
        items: [], total: 0, page: 1,
      });
      wx.stopPullDownRefresh();
      return;
    }
    this.setData({ invalidDateRange: false, loading: true, error: "" });
    try {
      const p = more ? this.data.page + 1 : 1;
      const query = [
        `page=${p}`, `pageSize=${PAGE_SIZE}`, `q=${encodeURIComponent(this.data.appliedQuery)}`,
        `from=${from}`, `to=${to}`,
        ...this.data.selectedTags.map(t => `tag=${encodeURIComponent(t)}`),
      ];
      const b = await a.request("/posts?" + query.join("&"));
      if (requestId !== this.requestId) return;
      const tags = more ? this.data.tags : markSelected(await a.request("/tags"), this.data.selectedTags);
      if (requestId !== this.requestId) return;
      const previous = more ? this.data.items : [];
      const seen = new Set(previous.map((item) => item.id));
      this.setData({
        items: previous.concat(b.items.filter((item) => !seen.has(item.id)).map(a.post)),
        total: b.total,
        page: p,
        tags,
      });
    } catch (e) {
      if (requestId === this.requestId) this.setData({ error: e.message });
    } finally {
      if (requestId === this.requestId) {
        this.setData({ loading: false });
        wx.stopPullDownRefresh();
      }
    }
  },
  onPullDownRefresh() {
    return this.load();
  },
  onReachBottom() {
    if (!this.data.loading && this.data.page * PAGE_SIZE < this.data.total)
      return this.load(true);
  },
  detail(e) {
    this.returningFromDetail = true;
    wx.navigateTo({
      url: "/pages/detail/detail?id=" + e.currentTarget.dataset.id,
      events: {
        engagementChanged: ({ id, average, commentCount }) => {
          const index = this.data.items.findIndex(item => item.id === id);
          if (index < 0) return;
          this.setData({
            [`items[${index}].average`]: average,
            [`items[${index}].commentCount`]: commentCount,
          });
        },
      },
      fail: (error) => {
        this.returningFromDetail = false;
        a.report(error);
      },
    });
  },
  publish() {
    wx.switchTab({ url: "/pages/editor/editor" });
  },
  clear() {
    return this.applyFilters({ selectedTags: [], from: "", to: "", q: "", appliedQuery: "" });
  },
});
