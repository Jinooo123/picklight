const a = require("../../api");
const closedPasswordForm = { passwordOpen: false, oldPassword: "", password: "" };
Page({
  data: {
    serviceOrigin: "", serviceError: "",
    user: null,
    items: [],
    page: 0,
    total: 0,
    loading: false,
    error: "",
    ...closedPasswordForm,
    changingPassword: false,
  },
  async onShow() {
    this.setData({ serviceOrigin: getApp().globalData.api || "http://127.0.0.1:8088" });
    this.hidden = false;
    const token = wx.getStorageSync("moment-token") || "";
    const user = token ? wx.getStorageSync("moment-user") || null : null;
    if (token !== this.sessionToken || user?.id !== this.data.user?.id) {
      this.windowPage = 1;
      this.scrollTop = 0;
      this.setData({ items: [], total: 0, page: 0, loading: false, error: "", ...closedPasswordForm, changingPassword: false });
    }
    this.sessionToken = token;
    this.setData({ user });
    if (user) return this.load();
  },
  serviceInput(e) { this.setData({ serviceOrigin: e.detail.value }); },
  async configureService() {
    const origin = this.data.serviceOrigin.trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?$/.test(origin)) {
      this.setData({ serviceError: "请填写服务根地址，例如 http://192.168.1.20:8088" }); return;
    }
    if (origin === getApp().globalData.api) return;
    const token = wx.getStorageSync("moment-token");
    const previous = getApp().globalData.api;
    const answer = await wx.showModal({ title: "切换服务", content: "切换后会停止当前上传并退出登录。原服务的草稿会保留，切回后用原账号登录即可查看。" });
    if (!answer.confirm || this.hidden || previous !== getApp().globalData.api || token !== wx.getStorageSync("moment-token")) return;
    a.clearSession(token);
    wx.setStorageSync("moment-api-origin", origin);
    getApp().globalData.api = origin;
    this.setData({ serviceError: "" });
    await this.onShow();
    wx.showToast({ title: "服务地址已更新" });
  },
  onHide() {
    this.hidden = true;
    this.readVersion = (this.readVersion || 0) + 1;
    this.setData({ ...closedPasswordForm, items: [], total: 0, page: 0, loading: true, error: "" });
  },
  onUnload() {
    this.hidden = true;
    this.readVersion = (this.readVersion || 0) + 1;
  },
  async load(more = false) {
    if (typeof more !== "boolean") more = false;
    const token = wx.getStorageSync("moment-token");
    if (this.hidden || !token || token !== this.sessionToken) return;
    const version = (this.readVersion || 0) + 1;
    this.readVersion = version;
    this.setData({ loading: true, error: "" });
    const lastPage = more ? this.data.page + 1 : (this.windowPage || 1);
    const scrollTop = this.scrollTop || 0;
    const items = new Map(more ? this.data.items.map(item => [item.id, item]) : []);
    let total = 0;
    let page = more ? lastPage : 1;
    try {
      while (true) {
        const batch = await a.request("/me/posts?page=" + page);
        if (this.readVersion !== version || wx.getStorageSync("moment-token") !== token) return;
        total = batch.total;
        for (const post of batch.items) items.set(post.id, a.post(post));
        if (page >= lastPage || !batch.items.length || items.size >= total) break;
        page++;
      }
      this.windowPage = page;
      this.setData({ items: [...items.values()], total, page, loading: false, error: "" }, () => {
        if (!more && scrollTop && !this.hidden && this.readVersion === version) {
          wx.pageScrollTo({ scrollTop, duration: 0 });
        }
      });
    } catch (e) {
      if (this.readVersion === version && wx.getStorageSync("moment-token") === token) {
        this.failedMore = more;
        this.setData({ loading: false, error: e.message });
      }
    }
  },
  retry() {
    return this.load(this.failedMore);
  },
  onPageScroll(e) {
    if (!this.hidden && !this.data.loading) this.scrollTop = e.scrollTop;
  },
  detail(e) {
    const item = this.data.items.find(post => post.id === Number(e.currentTarget.dataset.id));
    if (!item) return;
    if (item.status === "HIDDEN") return a.report(new Error("作品已下架，详情暂不可查看"));
    wx.navigateTo({ url: "/pages/detail/detail?id=" + item.id });
  },
  onReachBottom() {
    if (!this.data.loading && !this.data.error && this.data.items.length < this.data.total) return this.load(true);
  },
  login() {
    a.login();
  },
  edit(e) {
    if (!wx.getStorageSync("moment-token") || this.openingEditor) return;
    const state = getApp().globalData;
    const edit = { id: Number(e.currentTarget.dataset.id) };
    state.edit = edit;
    this.openingEditor = true;
    wx.switchTab({
      url: "/pages/editor/editor",
      fail: () => {
        if (state.edit === edit) state.edit = null;
        a.report(new Error("打开编辑页失败，请重试"));
      },
      complete: () => { this.openingEditor = false; },
    });
  },
  async remove(e) {
    const token = wx.getStorageSync("moment-token");
    const id = e.currentTarget.dataset.id;
    const r = await wx.showModal({
      title: "删除片刻",
      content: "确定删除？内容将不再公开展示。",
    });
    if (!r.confirm || !token || token !== wx.getStorageSync("moment-token")) return;
    try {
      await a.request("/posts/" + id, "DELETE");
      if (token === wx.getStorageSync("moment-token")) return this.load();
    } catch (e) {
      a.report(e);
    }
  },
  async logout() {
    const token = wx.getStorageSync("moment-token");
    try {
      await a.request("/auth/logout", "POST");
    } catch (e) {
      if (e.statusCode !== 401) a.report(e);
    }
    if (a.clearSession(token)) this.onShow();
  },
  toggle() {
    if (!this.data.changingPassword)
      this.setData({ ...closedPasswordForm, passwordOpen: !this.data.passwordOpen });
  },
  input(e) {
    if (this.data.passwordOpen && !this.data.changingPassword)
      this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
  },
  async changePassword() {
    const token = wx.getStorageSync("moment-token");
    const { passwordOpen, changingPassword, oldPassword, password } = this.data;
    if (!passwordOpen || changingPassword || !token || token !== this.sessionToken) return;
    if (!oldPassword || password.length < 8 || password.length > 64) {
      a.report(new Error("请填写原密码和 8-64 位新密码"));
      return;
    }
    this.setData({ changingPassword: true });
    try {
      await a.request("/me/password", "PUT", { oldPassword, password });
      if (!a.clearSession(token)) return;
      this.onShow();
      wx.showToast({ title: "请用新密码重新登录", icon: "none" });
      a.login();
    } catch (e) {
      if (wx.getStorageSync("moment-token") === token && this.data.passwordOpen) a.report(e);
    } finally {
      if (wx.getStorageSync("moment-token") === token) this.setData({ changingPassword: false });
    }
  },
});
