const app = () => getApp();
let openingLogin = false;

function openLogin() {
  if (openingLogin || getCurrentPages().slice(-1)[0]?.route === "pages/auth/auth") return;
  openingLogin = true;
  wx.navigateTo({ url: "/pages/auth/auth", complete: () => { openingLogin = false; } });
}

function clearSession(token) {
  if (!token || token !== wx.getStorageSync("moment-token")) return false;
  wx.removeStorageSync("moment-token");
  wx.removeStorageSync("moment-user");
  app().globalData.user = null;
  app().globalData.edit = null;
  return true;
}

function responseError(url, statusCode, message, token) {
  const error = Object.assign(new Error(statusCode >= 500 ? "服务暂不可用，请稍后重试" : message || "请求失败"), { statusCode });
  if (statusCode === 401 && !url.startsWith("/auth/") && clearSession(token)) openLogin();
  return error;
}

function networkError(cause) {
  const timeout = /timeout/i.test(cause?.errMsg || "");
  return Object.assign(new Error(timeout ? "请求超时，请重试" : "连接失败，请检查服务地址与网络"), { transportFailure: true });
}

function request(url, method = "GET", data, handle) {
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync("moment-token") || "";
    const task = wx.request({
      url: app().globalData.api + "/api" + url,
      method,
      data,
      timeout: method === "POST" && /\/segments$/.test(url) ? 95000 : 15000,
      header: {
        Authorization: "Bearer " + token,
      },
      success: (r) => {
        if (r.statusCode >= 200 && r.statusCode < 300) resolve(r.data.data);
        else reject(responseError(url, r.statusCode, r.data?.message, token));
      },
      fail: cause => reject(networkError(cause)),
    });
    if (handle) handle.abort = () => task?.abort?.();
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
  openLogin();
  return false;
}
function media(m) {
  const base = app().globalData.api.replace(/\/+$/, "");
  // 数据库存储相对路径；跨模拟器/真机地址切换时丢弃草稿中的旧主机和旧令牌。
  let path = String(m.url || "");
  const upload = path.match(/(?:^|https?:\/\/[^/]+)(\/uploads\/[^?#]+)/);
  if (upload) path = upload[1] + "?token=" + encodeURIComponent(wx.getStorageSync("moment-token") || "");
  else if (/^https?:\/\//.test(path)) return { ...m, url: path };
  return { ...m, url: base + (path.startsWith("/") ? path : "/" + path) };
}
function post(p) {
  // 与 /posts 的日期筛选一致，使用北京时间自然日。
  const beijingTime = new Date(Date.parse(p.created_at) + 8 * 60 * 60 * 1000).toISOString();
  let unlockLabel = "";
  if (p.unlockAt) {
    const d = new Date(p.unlockAt);
    const pad = n => String(n).padStart(2, "0");
    unlockLabel = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  return {
    ...p, unlockLabel,
    date: beijingTime.slice(0, 10),
    publishedAt: beijingTime.slice(0, 16).replace("T", " "),
    media: p.media.map(media),
  };
}
function upload(file, token = wx.getStorageSync("moment-token") || "") {
  return new Promise((resolve, reject) =>
    wx.uploadFile({
      url: app().globalData.api + "/api/media",
      filePath: file,
      name: "file",
      header: { Authorization: "Bearer " + token },
      success: (r) => {
        try {
          const b = r.data ? JSON.parse(r.data) : {};
          r.statusCode === 200 ? resolve(b.data) : reject(responseError("/media", r.statusCode, b.message, token));
        } catch {
          reject(responseError("/media", r.statusCode, "上传响应异常", token));
        }
      },
      fail: cause => reject(networkError(cause)),
    }),
  );
}
module.exports = { request, report, login, post, media, upload, clearSession };
