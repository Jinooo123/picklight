const a = require("../../api");
Page({
  data: {
    post: null,
    comments: [],
    userId: null,
    role: "",
    body: "",
    score: 0,
    error: "",
    page: 1,
    total: 0,
    busy: false,
  },
  onLoad(o) {
    this.id = o.id;
    return this.load();
  },
  onShow() {
    const u = wx.getStorageSync("moment-user");
    this.setData({ userId: u ? u.id : null, role: u ? u.role : "" });
  },
  notifyHome(name, details) {
    this.getOpenerEventChannel?.()?.emit?.(name, details);
  },
  handleUnavailable(error) {
    if (error.statusCode !== 404) return false;
    this.readVersion = (this.readVersion || 0) + 1;
    this.readingComments = false;
    this.hasMoreComments = false;
    this.setData({ post: null, comments: [], total: 0, page: 1, score: 0, error: error.message });
    this.notifyHome("postUnavailable", { id: Number(this.id) });
    return true;
  },
  async load() {
    const version = (this.readVersion || 0) + 1;
    this.readVersion = version;
    this.readingComments = true;
    try {
      const p = await a.request("/posts/" + this.id);
      if (this.readVersion !== version) return;
      this.setData({ post: a.post(p), score: p.myScore });
      const { id, average, commentCount } = p;
      this.notifyHome("engagementChanged", { id, average, commentCount });
      const c = await a.request("/posts/" + this.id + "/comments");
      if (this.readVersion !== version) return;
      this.hasMoreComments = c.page * c.pageSize < c.total;
      this.setData({
        comments: c.items,
        total: c.total,
        page: c.page,
        error: "",
      });
    } catch (e) {
      if (this.readVersion === version && !this.handleUnavailable(e)) this.setData({ error: e.message });
    } finally {
      if (this.readVersion === version) this.readingComments = false;
    }
  },
  async onReachBottom() {
    if (this.readingComments || !this.hasMoreComments || this.data.error) return;
    const version = this.readVersion;
    this.readingComments = true;
    try {
      const c = await a.request("/posts/" + this.id + "/comments?page=" + (this.data.page + 1));
      if (this.readVersion !== version) return;
      const seen = new Set(this.data.comments.map(comment => comment.id));
      this.hasMoreComments = c.page * c.pageSize < c.total;
      this.setData({
        comments: this.data.comments.concat(c.items.filter(comment => !seen.has(comment.id))),
        page: c.page,
        total: c.total,
      });
    } catch (e) {
      if (this.readVersion === version && !this.handleUnavailable(e)) a.report(e);
    } finally {
      if (this.readVersion === version) this.readingComments = false;
    }
  },
  input(e) {
    this.setData({ body: e.detail.value });
  },
  async rate(e) {
    if (!a.login() || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const n = Number(e.currentTarget.dataset.n);
      const answer = await wx.showModal({
        title: "确认评分",
        content: "给这条片刻打 " + n + " 星？",
        confirmText: "提交评分",
        cancelText: "取消",
      });
      if (!answer.confirm) return;
      await a.request("/posts/" + this.id + "/rating", "PUT", { score: n });
      this.setData({ score: n });
      await this.load();
      wx.showToast({ title: "评分已保存" });
    } catch (e) {
      if (!this.handleUnavailable(e)) a.report(e);
    } finally {
      this.setData({ busy: false });
    }
  },
  async send() {
    if (!a.login() || this.data.busy) return;
    const draft = this.data.body;
    const body = draft.trim();
    if (!body || body.length > 500) {
      a.report(new Error("请填写 1-500 字内容"));
      return;
    }
    this.setData({ busy: true });
    try {
      await a.request("/posts/" + this.id + "/comments", "POST", { body });
      if (this.data.body === draft) this.setData({ body: "" });
      await this.load();
    } catch (e) {
      if (!this.handleUnavailable(e)) a.report(e);
    } finally {
      this.setData({ busy: false });
    }
  },
  async remove(e) {
    try {
      await a.request("/comments/" + e.currentTarget.dataset.id, "DELETE");
      await this.load();
    } catch (e) {
      a.report(e);
    }
  },
});
