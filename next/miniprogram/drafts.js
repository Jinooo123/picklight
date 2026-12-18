// 同一用户 ID 在不同服务、重建后的数据库中可能指向不同账号。
// 旧键缺少可核对的归属信息，保留原记录，不在新会话中自动加载。
function storageKey(userId) {
  const api = typeof getApp === "function" && getApp().globalData.api;
  const origin = (api || wx.getStorageSync("moment-api-origin") || "http://127.0.0.1:8088")
    .replace(/\/+$/, "").toLowerCase();
  const user = wx.getStorageSync("moment-user");
  const created = user?.id === userId ? user.createdAt || "" : "";
  return "moment-local-drafts:v2:" + encodeURIComponent(origin) + ":" + userId + ":" + created;
}

function list(userId) {
  if (!userId) return [];
  return wx.getStorageSync(storageKey(userId)) || [];
}

function attachment(m) {
  const { id, type, localPath, status } = m;
  const url = id ? (m.url || "").replace(/^.*?(\/uploads\/)/, "$1").split("?")[0] : "";
  return { id: id || null, type, url, localPath: localPath || "", status: id ? "uploaded" : status || "pending" };
}

function save(userId, key, form, createAttempt) {
  const record = {
    key, id: form.id, version: form.version, editConflict: form.editConflict,
    title: form.title, body: form.body, tags: form.tags,
    topicId: form.topicId, capsule: form.capsule,
    unlockDate: form.unlockDate, unlockTime: form.unlockTime, createAttempt,
    media: form.media.map(attachment),
  };
  const others = list(userId).filter(item => item.key !== key);
  wx.setStorageSync(storageKey(userId), [record, ...others]);
}

function remove(userId, key) {
  wx.setStorageSync(storageKey(userId), list(userId).filter(item => item.key !== key));
}

function newKey() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
}

module.exports = { list, save, remove, newKey, attachment, storageKey };
