const a = require("../../api");
const PAGE_SIZE = 10;
const NAVIGATION_TIMEOUT_MS = 1000;

function markSelected(tags, selectedTags) {
  return tags.map(tag => ({ ...tag, selected: selectedTags.includes(tag.name) }));
}

Page({
  data: {
    items: [],
    tags: [],
    tagError: "",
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
  onHide() {
    this.hidden = true;
  },
  onShow() {
    this.hidden = false;
    if (this.lastVisit?.inDetail) {
      this.lastVisit.inDetail = false;
      this.lastVisit.openingUntil = 0;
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
  async loadTags() {
    const version = (this.tagVersion || 0) + 1;
    this.tagVersion = version;
    this.setData({ tagError: "" });
    try {
      const tags = await a.request("/tags");
      if (this.tagVersion === version)
        this.setData({ tags: markSelected(tags, this.data.selectedTags) });
    } catch (error) {
      if (this.tagVersion === version) this.setData({ tagError: error.message });
    }
  },
  postsPath(page) {
    const { appliedQuery, from, to, selectedTags } = this.data;
    const query = [
      `page=${page}`, `pageSize=${PAGE_SIZE}`, `q=${encodeURIComponent(appliedQuery)}`,
      `from=${from}`, `to=${to}`, ...selectedTags.map(tag => "tag=" + encodeURIComponent(tag)),
    ];
    return "/posts?" + query.join("&");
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
    // 只保留本次列表读取期间收到的卡片更新，下次刷新仍以服务端列表为准。
    const updates = new Map();
    this.listUpdates = updates;
    this.setData({ invalidDateRange: false, loading: true, error: "" });
    const tagsReady = page === 1 ? this.loadTags() : null;
    try {
      const b = await a.request(this.postsPath(page));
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
      await tagsReady;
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
  updateCard({ id, ...changes }) {
    if (this.listUpdates) this.listUpdates.set(id, { ...this.listUpdates.get(id), ...changes });
    const index = this.data.items.findIndex(item => item.id === id);
    if (index < 0) return;
    const patch = {};
    for (const [key, value] of Object.entries(changes)) patch[`items[${index}].${key}`] = value;
    this.setData(patch);
  },
  async checkReturnedPost(id) {
    if (!this.data.items.some(item => item.id === id)) return;
    if (!this.returnChecks) this.returnChecks = new Map();
    const check = { updates: null };
    this.returnChecks.set(id, check);
    try {
      const { appliedQuery, from, to, selectedTags } = this.data;
      const filtered = appliedQuery || from || to || selectedTags.length;
      const post = filtered
        ? (await a.request(this.postsPath(1) + "&id=" + id)).items[0]
        : await a.request("/posts/" + id);
      if (this.returnChecks.get(id) !== check) return;
      if (post) return this.updateCard({ ...a.post(post), ...check.updates });
      if (check.updates) return this.checkReturnedPost(id);
      return this.removeUnavailable(id);
    } catch (error) {
      if (error.statusCode === 404 && this.returnChecks.get(id) === check) {
        if (check.updates) return this.checkReturnedPost(id);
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
    const now = Date.now();
    if (this.hidden || now < (this.lastVisit?.openingUntil || 0)) return;
    const id = Number(e.currentTarget.dataset.id);
    // 转场中防连点。若系统忽略导航也未回调，首页仍能再次打开卡片。
    const visit = { id, inDetail: true, openingUntil: now + NAVIGATION_TIMEOUT_MS };
    this.lastVisit = visit;
    this.returnChecks?.delete(id);
    wx.navigateTo({
      url: "/pages/detail/detail?id=" + id,
      events: {
        ratingUnconfirmed: () => this.checkReturnedPost(id),
        postUnavailable: () => {
          if (this.lastVisit !== visit) return this.checkReturnedPost(id);
          return this.removeUnavailable(id);
        },
        engagementChanged: post => {
          // 回到首页后，写入响应里的均分可能比首页已经读到的值更旧。
          if (this.lastVisit !== visit || !visit.inDetail) return this.checkReturnedPost(id);
          const check = this.returnChecks?.get(post.id);
          if (check) check.updates = { ...check.updates, ...post };
          this.updateCard(post);
        },
      },
      fail: (error) => {
        if (this.lastVisit === visit) this.lastVisit = null;
        a.report(error);
      },
      complete: () => { visit.openingUntil = 0; },
    });
  },
  publish() {
    wx.switchTab({ url: "/pages/editor/editor" });
  },
  clear() {
    return this.applyFilters({ selectedTags: [], from: "", to: "", q: "", appliedQuery: "" });
  },
});
