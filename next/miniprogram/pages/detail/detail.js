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
    photoId: 0,
    focusNoteId: 0,
    sourceNoteId: 0,
    returnedCommentId: 0,
    retrySource: false,
    galleryIndex: 0,
    photoNumbers: {},
  },
  onLoad(o) {
    this.id = o.id;
    if (o.memory && o.photo) this.memory = { media: Number(o.photo), note: Number(o.memory) };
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
    this.hasMoreComments = false;
    this.setData({ post: null, score: 0, comments: [], total: 0, page: 1 });
  },
  onShow() {
    this.syncSession();
    if (this.refreshOnShow) {
      this.refreshOnShow = false;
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
      changes.photoId = 0;
      changes.focusNoteId = 0;
      changes.sourceNoteId = 0;
      changes.returnedCommentId = 0;
      changes.retrySource = false;
      this.returnOrigin = 0;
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
    return !this.data.post?.sealed && a.login() && !switched && !this.data.busy;
  },
  notifyHome(name, details) {
    this.getOpenerEventChannel?.()?.emit?.(name, details);
  },
  goHome() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.switchTab({ url: "/pages/home/home" });
  },
  openPhoto(e) {
    const noteId = Number(e.currentTarget.dataset.noteId) || 0;
    const mediaId = Number(e.currentTarget.dataset.mediaId);
    if (noteId && !this.data.comments.some(comment => comment.id === noteId && comment.mediaId === mediaId)) return;
    this.showPhoto(mediaId, noteId, noteId);
  },
  galleryChange(e) {
    if (e.detail.source === "touch") this.selectGalleryIndex(e.detail.current);
  },
  chooseThumbnail(e) {
    this.selectGalleryIndex(Number(e.currentTarget.dataset.index));
  },
  selectGalleryIndex(index) {
    const photo = this.data.post?.media[index];
    if (photo && !this.data.photoId && index !== this.data.galleryIndex) {
      this.galleryMediaId = photo.id;
      this.setData({ galleryIndex: index });
    }
  },
  switchPhoto(e) {
    this.showPhoto(e.detail.mediaId, 0);
  },
  showPhoto(photoId, focusNoteId, sourceNoteId = this.data.sourceNoteId) {
    const number = this.data.photoNumbers[photoId];
    if (!this.data.post || !number) return;
    this.galleryMediaId = photoId;
    this.returnOrigin = 0;
    this.setData({ photoId, focusNoteId, sourceNoteId, returnedCommentId: 0, retrySource: false, galleryIndex: number - 1 });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },
  closePhoto() {
    const origin = this.data.sourceNoteId;
    this.returnOrigin = origin;
    this.setData({ photoId: 0, focusNoteId: 0, sourceNoteId: 0 }, () => {
      if (!origin || (this.returnOrigin === origin && this.data.comments.some(note => note.id === origin))) this.scrollToComment(origin);
    });
    if (origin) return this.load();
    if (!this.readingComments) return this.load("gallery");
  },
  scrollToComment(id) {
    if (this.unloaded || this.refreshOnShow || this.data.photoId || !this.data.post || this.data.post.sealed) return;
    if (id && this.data.returnedCommentId !== id) this.setData({ returnedCommentId: id });
    wx.pageScrollTo(id ? { selector: "#comment-" + id, duration: 0 } : { scrollTop: 0, duration: 0 });
  },
  sourceMissing(e) {
    const id = e.detail.id;
    if (!this.data.photoId || id !== this.data.sourceNoteId) return;
    this.clearMissingSource(id);
    return this.load();
  },
  clearMissingSource(id) {
    this.returnOrigin = 0;
    this.setData({ sourceNoteId: 0, focusNoteId: 0, returnedCommentId: 0, retrySource: false, comments: this.data.comments.filter(note => note.id !== id) });
    a.report(new Error("来源留言已删除或不可见"));
  },
  photoUnavailable() {
    this.returnOrigin = 0;
    this.setData({ photoId: 0, focusNoteId: 0, sourceNoteId: 0, retrySource: false, post: null, comments: [], total: 0 });
    a.report(new Error("该媒体已移除或作品不可见"));
    return this.load();
  },
  onResize() {
    this.selectComponent("#photo-notes")?.measure(true);
  },
  showPost(post) {
    const photoNumbers = {};
    post.media.forEach((item, index) => {
      if (item.type === "image") photoNumbers[item.id] = index + 1;
    });
    const missingPhoto = this.data.photoId && !photoNumbers[this.data.photoId];
    const galleryIndex = (photoNumbers[this.galleryMediaId] || 1) - 1;
    this.galleryMediaId = post.media[galleryIndex]?.id;
    this.setData({ post, photoNumbers, galleryIndex, score: post.myScore, ...(missingPhoto ? { photoId: 0, focusNoteId: 0, sourceNoteId: 0 } : {}) });
    const { id, average, commentCount } = post;
    this.notifyHome("engagementChanged", { id, average, commentCount });
  },
  handleUnavailable(error) {
    if (error.statusCode !== 404) return false;
    this.readVersion = (this.readVersion || 0) + 1;
    this.readingComments = false;
    this.hasMoreComments = false;
    this.returnOrigin = 0;
    this.setData({ post: null, comments: [], total: 0, page: 1, score: 0, unavailable: true, error: error.message, photoId: 0, focusNoteId: 0, sourceNoteId: 0, retrySource: false });
    this.notifyHome("postUnavailable", { id: Number(this.id) });
    return true;
  },
  async load(mode) {
    if (this.refreshOnShow || this.unloaded) return;
    const version = (this.readVersion || 0) + 1;
    const savedRating = this.savedRating;
    this.readVersion = version;
    this.readingComments = true;
    if (this.data.error && mode !== "gallery") this.setData({ error: "", unavailable: false });
    try {
      const p = await a.request("/posts/" + this.id);
      if (this.readVersion !== version) return;
      const post = a.post(p);
      // 此次 GET 发出后确认的评分比返回的评分快照更新。
      if (post.sealed) {
        this.savedRating = null;
        this.hasMoreComments = false;
        this.commentRequestId = null;
        this.returnOrigin = 0;
        this.setData({ post, photoId: 0, focusNoteId: 0, sourceNoteId: 0, retrySource: false, score: 0, body: "", comments: [], page: 1, total: 0 });
        return;
      }
      if (this.savedRating !== savedRating) Object.assign(post, this.savedRating);
      this.showPost(post);
      if (this.memory) {
        this.showPhoto(this.memory.media, this.memory.note, 0);
        this.memory = null;
      }
      if (mode !== "gallery") await this.readComments(1, version, this.data.sourceNoteId || this.returnOrigin);
    } catch (e) {
      if (this.readVersion === version && !this.handleUnavailable(e) && mode !== "gallery") this.setData({ error: e.message });
    } finally {
      if (this.readVersion === version) this.readingComments = false;
    }
  },
  async readComments(page, version, sourceId) {
    const result = await readCommentWindow(
      a.request, this.id, page, this.data.comments, this.commentOrderVersion,
      () => this.readVersion === version, sourceId,
    );
    if (!result || this.readVersion !== version) return;
    this.commentOrderVersion = result.orderVersion;
    this.hasMoreComments = result.hasMore;
    const returning = !!sourceId && this.returnOrigin === sourceId;
    const tracking = returning || (!!sourceId && this.data.sourceNoteId === sourceId);
    const found = tracking && result.items.some(note => note.id === sourceId);
    const missing = tracking && !found && !result.sourceSearchIncomplete;
    this.setData({ comments: result.items, total: result.total, page: result.page, error: "",
      retrySource: returning && !!result.sourceSearchIncomplete }, () => {
      if (found && returning && this.returnOrigin === sourceId && this.readVersion === version) {
        this.returnOrigin = 0;
        this.scrollToComment(sourceId);
      }
    });
    if (missing) this.clearMissingSource(sourceId);
  },
  async onReachBottom() {
    if (this.data.photoId || this.readingComments || !this.hasMoreComments || this.data.error) return;
    if (this.data.retrySource && this.returnOrigin) return this.load();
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
