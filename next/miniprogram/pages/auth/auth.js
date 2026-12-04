const a = require("../../api");
Page({
  data: {
    register: false,
    username: "",
    nickname: "",
    password: "",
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
    this.setData({ register: !this.data.register, error: "" });
  },
  async submit() {
    if (this.unloaded || this.data.busy) return;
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
      wx.setStorageSync("moment-token", b.token);
      wx.setStorageSync("moment-user", b.user);
      getApp().globalData.user = b.user;
      wx.navigateBack();
    } catch (e) {
      if (!this.unloaded) this.setData({ error: e.message });
    } finally {
      if (!this.unloaded) this.setData({ busy: false });
    }
  },
});
