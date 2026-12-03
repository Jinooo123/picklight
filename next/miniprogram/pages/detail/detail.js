const a = require("../../api");
const { readCommentWindow } = require("../../comment-pages");
const pendingRatings = new Map();
function nextRatingSequence() {
  const previous = wx.getStorageSync("moment-rating-sequence");
  const sequence = Math.max(Date.now(), Number.isSafeInteger(previous) ? previous + 1 : 1);
  wx.setStorageSync("moment-rating-sequence", sequence);
  return sequence;
}

async function saveRating(id, rating, token) {
  const write = () => a.request("/posts/" + id + "/rating", "PUT", rating);
  try {
    return await write();
  } catch (error) {
    if (!error.transportFailure || wx.getStorageSync("moment-token") !== token) throw error;
  }
  // 没收到 HTTP 响应，首笔仍可能入库。只在原会话按原序号重试一次。
  try {
    return await write();
  } catch (error) {
    error.ratingUnconfirmed = true;
    throw error;
  }
}

Page({
  data: {
    post: null,
    comments: [],
    userId: null,
    role: "",
    body: "",
    score: 0,
    error: "",
    unavailable: false,
    page: 1,
    total: 0,
    busy: false,
  },
  onLoad(o) {
    this.id = o.id;
    return this.load();
  },
  onUnload() {
    this.unloaded = true;
    // 返回首页会重新读取当前卡片，离开前发出的读取结果已经过期。
    this.readVersion = (this.readVersion || 0) + 1;
  },
  onHide() {
    this.refreshOnShow = true;
    this.readVersion = (this.readVersion || 0) + 1;
  },
  onShow() {
    this.syncSession();
    if (this.refreshOnShow) {
      this.refreshOnShow = false;
      this.hasMoreComments = false;
      this.setData({ post: null, score: 0, comments: [], total: 0, page: 1 });
      return this.load();
    }
  },
  syncSession() {
    const token = wx.getStorageSync("moment-token") || "";
    const user = token && wx.getStorageSync("moment-user");
    const userId = user ? user.id : null;
    const switchedAccount = this.data.userId !== null && this.data.userId !== userId;
    const changes = { userId, role: user ? user.role : "" };
    if (switchedAccount) {
      changes.body = "";
      changes.score = 0;
      this.commentRequestId = null;
      this.draftRevision = (this.draftRevision || 0) + 1;
      this.savedRating = null;
    }
    if (this.sessionToken !== token) changes.busy = false;
    this.sessionToken = token;
    this.setData(changes);
    return switchedAccount;
  },
  currentSession(token) {
    return !this.unloaded && token === wx.getStorageSync("moment-token");
  },
  canInteract() {
    const switched = this.syncSession();
    return a.login() && !switched && !this.data.busy;
  },
  notifyHome(name, details) {
    this.getOpenerEventChannel?.()?.emit?.(name, details);
  },
  goHome() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: "/pages/home/home" });
  },
  previewImage(e) {
    const urls = (this.data.post?.media || []).filter(item => item.type === "image").map(item => item.url);
    const current = e.currentTarget.dataset.url;
    if (urls.includes(current)) wx.previewImage({ current, urls });
  },
  showPost(post) {
    this.setData({ post, score: post.myScore });
    const { id, average, commentCount } = post;
    this.notifyHome("engagementChanged", { id, average, commentCount });
  },
  handleUnavailable(error) {
    if (error.statusCode !== 404) return false;
    this.readVersion = (this.readVersion || 0) + 1;
    this.readingComments = false;
    this.hasMoreComments = false;
    this.setData({ post: null, comments: [], total: 0, page: 1, score: 0, unavailable: true, error: error.message });
    this.notifyHome("postUnavailable", { id: Number(this.id) });
    return true;
  },
  async load() {
    const version = (this.readVersion || 0) + 1;
    const savedRating = this.savedRating;
    this.readVersion = version;
    this.readingComments = true;
    if (this.data.error) this.setData({ error: "", unavailable: false });
    try {
      const p = await a.request("/posts/" + this.id);
      if (this.readVersion !== version) return;
      const post = a.post(p);
      // 此次 GET 发出后确认的评分比返回的评分快照更新。
      if (this.savedRating !== savedRating) Object.assign(post, this.savedRating);
      this.showPost(post);
      await this.readComments(1, version);
    } catch (e) {
      if (this.readVersion === version && !this.handleUnavailable(e)) this.setData({ error: e.message });
    } finally {
      if (this.readVersion === version) this.readingComments = false;
    }
  },
  async readComments(page, version) {
    const result = await readCommentWindow(
      a.request, this.id, page, this.data.comments, this.commentOrderVersion,
      () => this.readVersion === version,
    );
    if (!result || this.readVersion !== version) return;
    this.commentOrderVersion = result.orderVersion;
    this.hasMoreComments = result.hasMore;
    this.setData({ comments: result.items, total: result.total, page: result.page, error: "" });
  },
  async onReachBottom() {
    if (this.readingComments || !this.hasMoreComments || this.data.error) return;
    const version = this.readVersion;
    this.readingComments = true;
    try {
      await this.readComments(this.data.page + 1, version);
    } catch (e) {
      if (this.readVersion === version && !this.handleUnavailable(e)) a.report(e);
    } finally {
      if (this.readVersion === version) this.readingComments = false;
    }
  },
  input(e) {
    if (e.detail.value === this.data.body) return;
    this.draftRevision = (this.draftRevision || 0) + 1;
    this.commentRequestId = null;
    this.setData({ body: e.detail.value });
  },
  async rate(e) {
    if (!this.canInteract()) return;
    const token = wx.getStorageSync("moment-token");
    const key = token + "/" + this.id;
    let sequence;
    this.setData({ busy: true });
    try {
      const n = Number(e.currentTarget.dataset.n);
      const answer = await wx.showModal({
        title: "确认评分",
        content: "给这条片刻打 " + n + " 星？",
        confirmText: "提交评分",
        cancelText: "取消",
      });
      if (!answer.confirm || this.unloaded || wx.getStorageSync("moment-token") !== token) return;
      sequence = nextRatingSequence();
      pendingRatings.set(key, sequence);
      const readVersion = this.readVersion;
      const { average, ratingCount, myScore } = await saveRating(this.id, { score: n, sequence }, token);
      if (wx.getStorageSync("moment-token") !== token) return;
      const update = { id: Number(this.id), average };
      if (this.unloaded || pendingRatings.get(key) !== sequence) {
        // 较晚的评分也可能没有成功，已确认的旧写入仍需让首页重读。
        this.notifyHome("engagementChanged", update);
        return;
      }
      if (!this.data.post && !this.readingComments) return;
      if (this.refreshOnShow) return;
      wx.showToast({ title: "评分已保存" });
      if (this.readVersion !== readVersion) {
        // 提交期间详情发生过刷新，两份快照的到达顺序不能代表数据库写入顺序。
        await this.load();
        return;
      }
      this.savedRating = { average, ratingCount, myScore };
      if (this.data.post)
        this.setData({ post: { ...this.data.post, ...this.savedRating }, score: myScore });
      this.notifyHome("engagementChanged", update);
    } catch (e) {
      const session = wx.getStorageSync("moment-token");
      if (session !== token) {
        if (!session && e.statusCode === 401 && !this.unloaded) a.report(e);
        return;
      }
      if (e.ratingUnconfirmed && e.statusCode !== 404) {
        a.report(new Error("评分未确认，请刷新查看或重新评分"));
        if (this.unloaded) this.notifyHome("ratingUnconfirmed", { id: Number(this.id) });
        else if (!this.refreshOnShow) await this.load();
        return;
      }
      if (sequence !== undefined && pendingRatings.get(key) !== sequence) return;
      if (!this.handleUnavailable(e) && !this.unloaded) a.report(e);
    } finally {
      if (pendingRatings.get(key) === sequence) pendingRatings.delete(key);
      if (this.currentSession(token)) this.setData({ busy: false });
    }
  },
  async send() {
    if (!this.canInteract()) return;
    const token = this.sessionToken;
    const draftRevision = this.draftRevision;
    const body = this.data.body.trim();
    if (!body || Array.from(body.normalize("NFKC")).length > 500) {
      a.report(new Error("请填写 1-500 字内容"));
      return;
    }
    this.setData({ busy: true });
    try {
      // 未收到成功响应时，保留草稿与标识供下次重试。
      if (!this.commentRequestId)
        this.commentRequestId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
      await a.request("/posts/" + this.id + "/comments", "POST", { body, requestId: this.commentRequestId });
      if (!this.currentSession(token)) {
        this.notifyHome("engagementChanged", { id: Number(this.id) });
        return;
      }
      if (this.draftRevision === draftRevision) {
        this.commentRequestId = null;
        this.setData({ body: "" });
      }
      await this.load();
    } catch (e) {
      if (this.currentSession(token) && !this.handleUnavailable(e)) a.report(e);
    } finally {
      if (this.currentSession(token)) this.setData({ busy: false });
    }
  },
  async remove(e) {
    if (!this.canInteract()) return;
    const token = this.sessionToken;
    try {
      await a.request("/comments/" + e.currentTarget.dataset.id, "DELETE");
      if (this.currentSession(token)) await this.load();
      else this.notifyHome("engagementChanged", { id: Number(this.id) });
    } catch (e) {
      if (this.currentSession(token)) a.report(e);
    }
  },
});
