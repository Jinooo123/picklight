const DEFAULT_API_ORIGIN = "http://127.0.0.1:8088";
const STORAGE_KEY = "moment-api-origin";

function normalizeApiOrigin(value) {
  const origin = String(value || "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^\s/]+(?::\d+)?$/i.test(origin)
    ? origin
    : DEFAULT_API_ORIGIN;
}

function getApiOrigin(storage = wx) {
  return normalizeApiOrigin(storage.getStorageSync(STORAGE_KEY));
}

module.exports = {
  DEFAULT_API_ORIGIN,
  STORAGE_KEY,
  normalizeApiOrigin,
  getApiOrigin,
};
