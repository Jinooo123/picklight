// Each account owns one local collection. Only file references are stored, never file bytes or session tokens.
function storageKey(userId) {
  return "moment-local-drafts:" + userId;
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
    key, id: form.id, title: form.title, body: form.body, tags: form.tags,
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

module.exports = { list, save, remove, newKey, attachment };
