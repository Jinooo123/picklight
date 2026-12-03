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
    if (this.lastVisit?.inDetail) {
      this.lastVisit.inDetail = false;
      return this.checkReturnedPost(this.lastVisit.id);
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
  async load(page = 1) {
    const requestId = (this.requestId || 0) + 1;
    this.requestId = requestId;
    this.failedPage = null;
    if (page === 1) {
      this.returnChecks?.clear();
      if (!this.lastVisit?.inDetail) this.lastVisit = null;
    }
    const { from, to } = this.data;
    if (from && to && from > to) {
      this.listUpdates = null;
      this.setData({
        invalidDateRange: true, loading: false, error: "",
        items: [], total: 0, page: 1,
      });
      wx.stopPullDownRefresh();
      return;
    }
    // 只保留本次列表读取期间收到的互动更新，下次刷新仍以服务端列表为准。
    const updates = new Map();
    this.listUpdates = updates;
    this.setData({ invalidDateRange: false, loading: true, error: "" });
    try {
      const query = [
        `page=${page}`, `pageSize=${PAGE_SIZE}`, `q=${encodeURIComponent(this.data.appliedQuery)}`,
        `from=${from}`, `to=${to}`,
        ...this.data.selectedTags.map(t => `tag=${encodeURIComponent(t)}`),
      ];
      const b = await a.request("/posts?" + query.join("&"));
      if (requestId !== this.requestId) return;
      const tags = page > 1 ? this.data.tags : markSelected(await a.request("/tags"), this.data.selectedTags);
      if (requestId !== this.requestId) return;
      const previous = page > 1 ? this.data.items : [];
      const seen = new Set(previous.map((item) => item.id));
      const incoming = b.items.filter(item => !seen.has(item.id)).map(item => ({
        ...a.post(item), ...updates.get(item.id),
      }));
      this.setData({
        items: previous.concat(incoming),
        total: b.total,
        page,
        tags,
      });
    } catch (e) {
      if (requestId === this.requestId) {
        this.failedPage = page;
        this.setData({ error: e.message });
      }
    } finally {
      if (requestId === this.requestId) {
        this.listUpdates = null;
        this.setData({ loading: false });
        wx.stopPullDownRefresh();
      }
    }
  },
  onPullDownRefresh() {
    return this.load();
  },
  retry() {
    if (this.failedPage) return this.load(this.failedPage);
  },
  onReachBottom() {
    if (this.data.loading || this.data.error) return;
    if (this.data.page * PAGE_SIZE < this.data.total)
      return this.load(this.data.page + 1);
  },
  updateEngagement({ id, average, commentCount }) {
    this.listUpdates?.set(id, { average, commentCount });
    const index = this.data.items.findIndex(item => item.id === id);
    if (index < 0) return;
    this.setData({
      [`items[${index}].average`]: average,
      [`items[${index}].commentCount`]: commentCount,
    });
  },
  async checkReturnedPost(id) {
    if (!this.data.items.some(item => item.id === id)) return;
    if (!this.returnChecks) this.returnChecks = new Map();
    const check = { receivedUpdate: false };
    this.returnChecks.set(id, check);
    try {
      const post = await a.request("/posts/" + id);
      if (this.returnChecks.get(id) === check && !check.receivedUpdate) this.updateEngagement(post);
    } catch (error) {
      if (error.statusCode === 404 && this.returnChecks.get(id) === check) {
        if (check.receivedUpdate) return this.checkReturnedPost(id);
        return this.removeUnavailable(id);
      }
    } finally {
      if (this.returnChecks.get(id) === check) this.returnChecks.delete(id);
    }
  },
  removeUnavailable(id) {
    this.returnChecks?.delete(Number(id));
    const items = this.data.items.filter(item => String(item.id) !== String(id));
    if (items.length === this.data.items.length) return;
    const total = this.data.total - 1;
    const lastPage = Math.max(1, Math.min(this.data.page, Math.ceil(total / PAGE_SIZE)));
    this.setData({ items, total, page: lastPage });
    // 下架会让后续记录向前移动；重读已加载的最后一页，补上越过分页边界的记录。
    return this.load(lastPage);
  },
  detail(e) {
    if (this.lastVisit?.inDetail) return;
    const id = Number(e.currentTarget.dataset.id);
    const visit = { id, inDetail: true };
    this.lastVisit = visit;
    this.returnChecks?.delete(id);
    wx.navigateTo({
      url: "/pages/detail/detail?id=" + id,
      events: {
        postUnavailable: () => {
          if (this.lastVisit !== visit) return this.checkReturnedPost(id);
          return this.removeUnavailable(id);
        },
        engagementChanged: post => {
          // 旧详情页的写入可能已由更新的访问覆盖，重新读取当前值。
          if (this.lastVisit !== visit) return this.checkReturnedPost(id);
          const check = this.returnChecks?.get(post.id);
          if (check) check.receivedUpdate = true;
          this.updateEngagement(post);
        },
      },
      fail: (error) => {
        if (this.lastVisit === visit) this.lastVisit = null;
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
