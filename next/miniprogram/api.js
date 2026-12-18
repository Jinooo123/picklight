const app = () => getApp();
let openingLogin = false;
const sessionEndListeners = new Set();

function onSessionEnd(listener) {
  sessionEndListeners.add(listener);
  return () => sessionEndListeners.delete(listener);
}

function openLogin() {
  if (openingLogin || getCurrentPages().slice(-1)[0]?.route === "pages/auth/auth") return;
  openingLogin = true;
  wx.navigateTo({ url: "/pages/auth/auth", complete: () => { openingLogin = false; } });
}

function clearSession(token, expired = false) {
  if (!token || token !== wx.getStorageSync("moment-token")) return false;
  // 编辑器可能在另一个 tab 后台上传。先保存当前账号的草稿并终止任务，再清理身份。
  for (const listener of sessionEndListeners) {
    try { listener(token, expired); } catch { console.warn("未能完整保存编辑状态"); }
  }
  wx.removeStorageSync("moment-token");
  wx.removeStorageSync("moment-user");
  wx.removeStorageSync("moment-session-origin");
  app().globalData.user = null;
  app().globalData.edit = null;
  return true;
}

function expireSession(token) {
  if (clearSession(token, true)) openLogin();
}

function responseError(url, statusCode, message, token) {
  const error = Object.assign(new Error(statusCode >= 500 ? "服务暂不可用，请稍后重试" : message || "请求失败"), { statusCode });
  if (statusCode === 401 && !url.startsWith("/auth/")) expireSession(token);
  return error;
}

function networkError(cause) {
  const timeout = /timeout/i.test(cause?.errMsg || "");
  return Object.assign(new Error(timeout ? "请求超时，请重试" : "连接失败，请检查服务地址与网络"), { transportFailure: true });
}

function request(url, method = "GET", data, handle) {
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync("moment-token") || "";
    const origin = app().globalData.api;
    const task = wx.request({
      url: origin + "/api" + url,
      method,
      data,
      timeout: method === "POST" && /\/segments$/.test(url) ? 110000 : 15000,
      header: {
        Authorization: "Bearer " + token,
      },
      success: (r) => {
        if (origin !== app().globalData.api) return reject(new Error("服务地址已更改，请刷新后重试"));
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
function publicUrl(value) {
  const base = app().globalData.api.replace(/\/+$/, "");
  // 公开链接只保留缩略图规格。旧媒体记录可能还带有过期主机或会话参数。
  let path = String(value || "");
  const upload = path.match(/(?:^|https?:\/\/[^/]+)(\/uploads\/[^?#]+)/);
  if (upload) path = upload[1] + (/[?&]size=card(?:[&#]|$)/.test(path) ? "?size=card" : "");
  else if (/^https?:\/\//.test(path)) return path;
  return base + (path.startsWith("/") ? path : "/" + path);
}
function media(m) {
  return { ...m, url: publicUrl(m.url), ...(m.thumbnailUrl ? { thumbnailUrl: publicUrl(m.thumbnailUrl) } : {}) };
}
async function previewTicket(id) {
  const { url, expiresAt } = await request("/media/" + id + "/ticket", "POST");
  if (!url?.startsWith("/uploads/") || !Number.isFinite(Date.parse(expiresAt)))
    throw Error("附件预览暂不可用");
  return { url: app().globalData.api.replace(/\/+$/, "") + url, expiresAt: Date.parse(expiresAt) };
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
module.exports = { request, report, login, post, media, previewTicket, upload, clearSession, expireSession, onSessionEnd };
