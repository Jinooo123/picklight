const app = () => getApp();
function request(url, method = "GET", data) {
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync("moment-token") || "";
    wx.request({
      url: app().globalData.api + "/api" + url,
      method,
      data,
      header: {
        Authorization: "Bearer " + token,
      },
      success: (r) => {
        if (r.statusCode >= 200 && r.statusCode < 300) resolve(r.data.data);
        else {
          // 凭据错误与会话过期独立；旧请求只能清掉自己携带的会话。
          if (
            r.statusCode === 401 && token && token === wx.getStorageSync("moment-token") &&
            url !== "/auth/login" && url !== "/auth/register"
          ) {
            wx.removeStorageSync("moment-token");
            wx.removeStorageSync("moment-user");
            app().globalData.user = null;
          }
          const error = new Error(r.data?.message || "请求失败");
          error.statusCode = r.statusCode;
          reject(error);
        }
      },
      fail: () => reject(Object.assign(Error("连接失败，请检查服务地址与网络"), { transportFailure: true })),
    });
  });
}
function report(e) {
  wx.showToast({
    title: e.message || "操作失败",
    icon: "none",
    duration: 2500,
  });
}
function login() {
  if (wx.getStorageSync("moment-token")) return true;
  wx.navigateTo({ url: "/pages/auth/auth" });
  return false;
}
function media(m) {
  return {
    ...m,
    url:
      app().globalData.api +
      m.url +
      (m.url.startsWith("/uploads/")
        ? "?token=" + wx.getStorageSync("moment-token")
        : ""),
  };
}
function post(p) {
  // 与 /posts 的日期筛选一致，使用北京时间自然日。
  const beijingTime = Date.parse(p.created_at) + 8 * 60 * 60 * 1000;
  return {
    ...p,
    date: new Date(beijingTime).toISOString().slice(0, 10),
    media: p.media.map(media),
  };
}
function upload(file) {
  return new Promise((resolve, reject) =>
    wx.uploadFile({
      url: app().globalData.api + "/api/media",
      filePath: file,
      name: "file",
      header: { Authorization: "Bearer " + wx.getStorageSync("moment-token") },
      success: (r) => {
        try {
          const b = JSON.parse(r.data);
          r.statusCode === 200 ? resolve(b.data) : reject(Error(b.message));
        } catch {
          reject(Error("上传响应异常"));
        }
      },
      fail: () => reject(Error("上传失败，请重试")),
    }),
  );
}
module.exports = { request, report, login, post, media, upload };
