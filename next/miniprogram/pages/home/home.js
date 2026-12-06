const a = require("../../api");
const PAGE_SIZE = 10;
const NAVIGATION_TIMEOUT_MS = 1000;
const SORT_KEYS = ["latest", "rating", "comments"];
const ALL_TOPICS = { id: "", title: "所有主题" };

function markSelected(tags, selectedTags) {
  return tags.map(tag => ({ ...tag, selected: selectedTags.includes(tag.name) }));
}

Page({
  data: {
    items: [],
    tags: [],
    reserveTagRow: false,
    tagError: "",
    topicOptions: [ALL_TOPICS],
    featuredTopic: null,
    memoryTopic: null,
    topicError: "",
    topicId: "",
    topicIndex: 0,
    filtersOpen: false,
    sortOptions: ["最新发布", "评分优先", "最多回应"],
    sortIndex: 0,
    q: "",
    appliedQuery: "",
    selectedTags: [],
    from: "",
    to: "",
    invalidDateRange: false,
    page: 1,
    total: 0,
    loading: false,
    feedUnverified: false,
    error: "",
  },
  onHide() {
    this.hidden = true;
    this.tagVersion = (this.tagVersion || 0) + 1;
    this.setData({
      feedUnverified: !!this.data.items.length,
      reserveTagRow: this.data.reserveTagRow || !!this.data.tags.length,
      tags: [],
    });
  },
  onShow() {
    const returning = this.hidden;
    this.hidden = false;
    if (this.lastVisit?.inDetail) {
      this.lastVisit.inDetail = false;
      this.lastVisit.openingUntil = 0;
      return Promise.all([this.refreshRankedFeed(this.lastVisit.scrollTop), this.loadTags()]);
    }
    if (returning && this.data.items.length && !this.data.invalidDateRange) {
      // 从其他标签页或后台回来，也刷新已读页，并纳入其间发布的新作品。
      return Promise.all([this.refreshRankedFeed(this.scrollTop, this.data.page, null), this.loadTopics(), this.loadTags()]);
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
  changeSort(e) {
    const sortIndex = Number(e.detail.value);
    if (SORT_KEYS[sortIndex]) return this.applyFilters({ sortIndex });
  },
  toggleFilters() {
    this.setData({ filtersOpen: !this.data.filtersOpen });
  },
  changeTopic(e) {
    const topicIndex = Number(e.detail.value);
    const topic = this.data.topicOptions[topicIndex];
    if (topic) return this.applyFilters({ topicIndex, topicId: topic.id });
  },
  chooseTopic() {
    const topic = this.data.featuredTopic;
    if (topic && topic.id === this.data.memoryTopic?.id) return this.openMemoryTopic();
    if (topic) return this.applyFilters({ topicIndex: 1, topicId: topic.id });
  },
  openMemoryTopic() {
    const topic = this.data.memoryTopic;
    if (topic && !this.openingMemory) {
      this.openingMemory = true;
      wx.navigateTo({ url: "/pages/topic/topic?id=" + topic.id, complete: () => { this.openingMemory = false; } });
    }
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
    if (key === "topicId") return this.applyFilters({ topicId: "", topicIndex: 0 });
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
      if (this.tagVersion === version && !this.hidden)
        this.setData({ tags: markSelected(tags, this.data.selectedTags), reserveTagRow: false });
    } catch (error) {
      if (this.tagVersion === version && !this.hidden)
        this.setData({ tags: [], reserveTagRow: false, tagError: error.message });
    }
  },
  async loadTopics() {
    const version = (this.topicVersion || 0) + 1;
    this.topicVersion = version;
    try {
      const topics = await a.request("/topics");
      if (this.topicVersion !== version) return;
      const topicOptions = [ALL_TOPICS, ...topics];
      const topicIndex = topicOptions.findIndex(topic => topic.id === this.data.topicId);
      this.setData({
        topicOptions, featuredTopic: topics[0] || null,
        memoryTopic: topics.find(t => t.title === "共同回忆") || null,
        topicIndex: Math.max(0, topicIndex), topicError: "",
      });
      if (topicIndex < 0) return this.applyFilters({ topicId: "" });
    } catch (error) {
      if (this.topicVersion === version) this.setData({ topicError: error.message });
    }
  },
  postsPath(page, snapshotMaxId = this.snapshotMaxId) {
    const { appliedQuery, from, to, selectedTags, topicId, sortIndex } = this.data;
    const query = [
      `page=${page}`, `pageSize=${PAGE_SIZE}`, `q=${encodeURIComponent(appliedQuery)}`,
      `from=${from}`, `to=${to}`, ...selectedTags.map(tag => "tag=" + encodeURIComponent(tag)),
      "topic=" + encodeURIComponent(topicId), "sort=" + SORT_KEYS[sortIndex], "includeOrder=1",
    ];
    if (!sortIndex && snapshotMaxId != null) query.push("snapshotMaxId=" + snapshotMaxId);
    return "/posts?" + query.join("&");
  },
  async load(page = 1) {
    const requestId = (this.requestId || 0) + 1;
    this.requestId = requestId;
    this.failedPage = null;
    this.failedRankedPage = null;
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
      return this.loadTags();
    }
    // 只保留本次列表读取期间收到的卡片更新，下次刷新仍以服务端列表为准。
    const updates = new Map();
    this.listUpdates = updates;
    this.setData({ invalidDateRange: false, loading: true, error: "" });
    const filtersReady = page === 1 ? Promise.all([this.loadTags(), this.loadTopics()]) : null;
    try {
      // 新的第一页建立本轮浏览范围，续页及补读只展示首屏时已经发布的内容。
      const b = await a.request(this.postsPath(page, page === 1 ? null : this.snapshotMaxId));
      if (requestId !== this.requestId) return;
      if (page > 1 && this.orderVersion !== b.orderVersion) {
        return this.refreshRankedFeed(this.scrollTop, page);
      }
      this.orderVersion = b.orderVersion;
      this.snapshotMaxId = b.snapshotMaxId;
      const previous = page > 1 ? this.data.items : [];
      const seen = new Set(previous.map((item) => item.id));
      const incoming = b.items.filter(item => !seen.has(item.id)).map(item => ({
        ...a.post(item), ...updates.get(item.id),
      }));
      this.setData({
        items: previous.concat(incoming),
        total: b.total,
        page,
        feedUnverified: !!this.hidden,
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
      await filtersReady;
    }
  },
  onPullDownRefresh() {
    return this.load();
  },
  onPageScroll(e) {
    this.scrollTop = e.scrollTop;
  },
  onFeedTouchMove() {
    this.touchVersion = (this.touchVersion || 0) + 1;
  },
  async readRankedPages(lastPage, version, snapshotMaxId) {
    let orderVersion;
    const items = [];
    for (let page = 1; page <= lastPage; page++) {
      const result = await a.request(this.postsPath(page, snapshotMaxId));
      if (version !== this.requestId) return;
      if (page === 1) {
        orderVersion = result.orderVersion;
        snapshotMaxId = result.snapshotMaxId;
      }
      else if (orderVersion !== result.orderVersion) return;
      items.push(...result.items.map(a.post));
      if (page === lastPage || page * PAGE_SIZE >= result.total) {
        return { orderVersion, items, total: result.total, page, snapshotMaxId };
      }
    }
  },
  async refreshRankedFeed(scrollTop = this.scrollTop, lastPage = this.data.page, snapshotMaxId = this.snapshotMaxId) {
    // 增删动态或评分、评论引起跨页移动时，原地替换已读范围，保留滚动位置。
    const version = ++this.requestId;
    const touchVersion = this.touchVersion;
    this.returnChecks?.clear();
    this.listUpdates = null;
    this.failedRankedPage = null;
    this.setData({ loading: true, error: "" });
    try {
      // 版本再次变化时丢弃临时结果，界面继续显示上一次完整的列表。
      for (let attempt = 0; attempt < 3; attempt++) {
        const batch = await this.readRankedPages(lastPage, version, snapshotMaxId);
        if (version !== this.requestId) return;
        if (!batch) continue;
        this.orderVersion = batch.orderVersion;
        this.snapshotMaxId = batch.snapshotMaxId;
        this.setData({ items: batch.items, total: batch.total, page: batch.page, feedUnverified: !!this.hidden }, () => {
          if (!Number.isFinite(scrollTop)) return;
          wx.nextTick(() => {
            if (version === this.requestId && !this.hidden && this.touchVersion === touchVersion) {
              wx.pageScrollTo({ scrollTop, duration: 0 });
            }
          });
        });
        return;
      }
      throw new Error("排序持续更新，请点击重试");
    } catch (error) {
      if (version === this.requestId) {
        this.failedRankedPage = lastPage;
        this.failedSnapshot = snapshotMaxId;
        this.failedScrollTop = touchVersion === this.touchVersion ? scrollTop : this.scrollTop;
        this.failedTouchVersion = this.touchVersion;
        this.setData({ error: error.message });
      }
    } finally {
      if (version === this.requestId) this.setData({ loading: false });
    }
  },
  retry() {
    if (this.failedRankedPage) {
      const position = this.touchVersion === this.failedTouchVersion ? this.failedScrollTop : this.scrollTop;
      return this.refreshRankedFeed(position, this.failedRankedPage, this.failedSnapshot);
    }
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
    if (!this.hidden && (this.data.sortIndex || this.data.feedUnverified))
      return this.refreshRankedFeed();
    if (!this.returnChecks) this.returnChecks = new Map();
    const check = { updates: null };
    this.returnChecks.set(id, check);
    try {
      const { appliedQuery, from, to, selectedTags, topicId } = this.data;
      const filtered = appliedQuery || from || to || selectedTags.length || topicId;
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
    return this.refreshRankedFeed(this.scrollTop, lastPage);
  },
  detail(e) {
    const now = Date.now();
    if (this.hidden || this.data.feedUnverified || now < (this.lastVisit?.openingUntil || 0)) return;
    const id = Number(e.currentTarget.dataset.id);
    // 转场中防连点。若系统忽略导航也未回调，首页仍能再次打开卡片。
    const visit = { id, inDetail: true, openingUntil: now + NAVIGATION_TIMEOUT_MS, scrollTop: this.scrollTop || 0 };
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
    return this.applyFilters({ selectedTags: [], from: "", to: "", q: "", appliedQuery: "", topicId: "", topicIndex: 0 });
  },
});
