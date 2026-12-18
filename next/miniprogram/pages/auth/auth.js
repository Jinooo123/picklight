const a = require("../../api");
Page({
  data: {
    register: false,
    username: "",
    nickname: "",
    password: "",
    confirmPassword: "",
    error: "",
    busy: false,
  },
  input(e) {
    this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
  },
  onUnload() {
    this.unloaded = true;
  },
  toggle() {
    if (this.data.busy) return;
    this.setData({ register: !this.data.register, confirmPassword: "", error: "" });
  },
  async submit() {
    if (this.unloaded || this.data.busy) return;
    if (this.data.register && this.data.password !== this.data.confirmPassword) {
      this.setData({ error: "两次输入的密码不一致" });
      return;
    }
    this.setData({ busy: true, error: "" });
    try {
      const b = await a.request(
        "/auth/" + (this.data.register ? "register" : "login"),
        "POST",
        {
          username: this.data.username,
          nickname: this.data.nickname,
          password: this.data.password,
        },
      );
      // 离开登录页即取消这次登录，迟到的回包不能再写会话或退栈。
      if (this.unloaded) return;
      wx.setStorageSync("moment-session-origin", getApp().globalData.api || "http://127.0.0.1:8088");
      wx.setStorageSync("moment-user", b.user);
      wx.setStorageSync("moment-token", b.token);
      getApp().globalData.user = b.user;
      if (this.data.register) wx.switchTab({ url: "/pages/home/home" });
      else wx.navigateBack();
    } catch (e) {
      if (!this.unloaded) this.setData({ error: e.message });
    } finally {
      if (!this.unloaded) this.setData({ busy: false });
    }
  },
});
