const a = require("../../api");
const closedPasswordForm = { passwordOpen: false, oldPassword: "", password: "" };
Page({
  data: {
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
    this.hidden = false;
    const token = wx.getStorageSync("moment-token") || "";
    const user = token ? wx.getStorageSync("moment-user") || null : null;
    if (token !== this.sessionToken || user?.id !== this.data.user?.id)
      this.setData({ items: [], total: 0, page: 0, loading: false, error: "", ...closedPasswordForm, changingPassword: false });
    this.sessionToken = token;
    this.setData({ user });
    if (user) return this.load();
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
    this.setData({ ...(!more && { items: [], total: 0, page: 0 }), loading: true, error: "" });
    try {
      const p = more ? this.data.page + 1 : 1;
      const b = await a.request("/me/posts?page=" + p);
      if (this.readVersion !== version || wx.getStorageSync("moment-token") !== token) return;
      this.setData({
        items: more
          ? this.data.items.concat(b.items.map(a.post))
          : b.items.map(a.post),
        total: b.total,
        page: p,
        loading: false,
        error: "",
      });
    } catch (e) {
      if (this.readVersion === version && wx.getStorageSync("moment-token") === token)
        this.setData({ loading: false, error: e.message });
    }
  },
  retry() {
    return this.load(this.data.page > 0);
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
      wx.showToast({ title: "请重新登录", icon: "none" });
    } catch (e) {
      if (wx.getStorageSync("moment-token") === token && this.data.passwordOpen) a.report(e);
    } finally {
      if (wx.getStorageSync("moment-token") === token) this.setData({ changingPassword: false });
    }
  },
});
