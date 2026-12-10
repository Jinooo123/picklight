import test from "node:test";
import assert from "node:assert/strict";
import { loadCommonJs } from "./load-commonjs.js";
const {
  DEFAULT_API_ORIGIN,
  STORAGE_KEY,
  getApiOrigin,
  normalizeApiOrigin,
} = loadCommonJs(new URL("../api-origin.js", import.meta.url));

test("API 地址默认使用本机模拟器端口", () => {
  assert.equal(getApiOrigin({ getStorageSync: () => "" }), DEFAULT_API_ORIGIN);
  assert.equal(STORAGE_KEY, "moment-api-origin");
});

test("API 地址支持局域网 IPv4 并移除末尾斜杠", () => {
  assert.equal(normalizeApiOrigin(" http://192.168.1.20:8088/ "), "http://192.168.1.20:8088");
  assert.equal(normalizeApiOrigin("javascript:alert(1)"), DEFAULT_API_ORIGIN);
});
