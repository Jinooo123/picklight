const { DEFAULT_API_ORIGIN, getApiOrigin } = require("./api-origin");

App({
  globalData: { api: DEFAULT_API_ORIGIN, user: null },
  onLaunch() {
    this.globalData.api = getApiOrigin();
    this.globalData.user = wx.getStorageSync("moment-user") || null;
  },
});
