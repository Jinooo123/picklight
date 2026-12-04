const a = require("../../api");
const closedPasswordForm = { passwordOpen: false, oldPassword: "", password: "" };
Page({
  data: {
    user: null,
    items: [],
    page: 1,
    total: 0,
    error: "",
    ...closedPasswordForm,
    changingPassword: false,
  },
  async onShow() {
    const user = wx.getStorageSync("moment-user") || null;
    const token = wx.getStorageSync("moment-token") || "";
    if (token !== this.sessionToken || user?.id !== this.data.user?.id)
      this.setData({ items: [], total: 0, page: 1, error: "", ...closedPasswordForm, changingPassword: false });
    this.sessionToken = token;
    this.setData({ user });
    if (user) return this.load();
  },
  onHide() {
    if (this.data.passwordOpen) this.setData(closedPasswordForm);
  },
  async load(more = false) {
    if (typeof more !== "boolean") more = false;
    const token = wx.getStorageSync("moment-token");
    const version = (this.readVersion || 0) + 1;
    this.readVersion = version;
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
        error: "",
      });
    } catch (e) {
      if (this.readVersion === version && wx.getStorageSync("moment-token") === token) this.setData({ error: e.message });
    }
  },
  onReachBottom() {
    if (this.data.items.length < this.data.total) this.load(true);
  },
  login() {
    a.login();
  },
  edit(e) {
    getApp().globalData.edit = this.data.items.find(
      (p) => p.id === Number(e.currentTarget.dataset.id),
    );
    wx.switchTab({ url: "/pages/editor/editor" });
  },
  async remove(e) {
    const r = await wx.showModal({
      title: "删除片刻",
      content: "确定删除？内容将不再公开展示。",
    });
    if (!r.confirm) return;
    try {
      await a.request("/posts/" + e.currentTarget.dataset.id, "DELETE");
      this.load();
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
