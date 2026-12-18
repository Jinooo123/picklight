const { DEFAULT_API_ORIGIN, getApiOrigin } = require("./api-origin");

App({
  globalData: { api: DEFAULT_API_ORIGIN, user: null },
  onLaunch() {
    this.globalData.api = getApiOrigin();
    // 设置页之外也可能改变服务地址。无法确认来源的旧登录需重新验证。
    const loggedIn = !!wx.getStorageSync("moment-token");
    if (loggedIn && wx.getStorageSync("moment-session-origin") !== this.globalData.api) {
      wx.removeStorageSync("moment-token");
      wx.removeStorageSync("moment-user");
      wx.removeStorageSync("moment-session-origin");
      return;
    }
    this.globalData.user = loggedIn ? wx.getStorageSync("moment-user") || null : null;
  },
});
