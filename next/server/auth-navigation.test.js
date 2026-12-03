import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = name => readFileSync(new URL("../miniprogram/" + name, import.meta.url), "utf8");
const session = { token: "new-token", user: { id: 8 } };
const success = { statusCode: 200, data: { data: session } };
const unauthorized = { statusCode: 401, data: { message: "请重新登录" } };

function fixture() {
  const storage = new Map();
  const app = { globalData: { api: "http://localhost", user: null } };
  const requests = [];
  const routes = ["home", "detail"];
  const wx = {
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    request: options => requests.push(options),
    navigateBack: () => routes.pop(),
  };
  const module = { exports: {} };
  vm.runInNewContext(source("api.js"), { module, wx, getApp: () => app });
  const api = module.exports;
  function openLogin() {
    let page;
    routes.push("auth");
    vm.runInNewContext(source("pages/auth/auth.js"), {
      Page: definition => { page = definition; }, require: () => api, getApp: () => app, wx,
    });
    page.setData = patch => Object.assign(page.data, patch);
    return page;
  }
  function cancel(page) {
    page.onUnload();
    wx.navigateBack();
  }
  return { storage, app, requests, routes, api, openLogin, cancel };
}

test("离开登录页后成功响应不写入会话，也不从详情再退一次", async () => {
  const { storage, app, requests, routes, openLogin, cancel } = fixture();
  const page = openLogin();
  const pending = page.submit();
  cancel(page);
  page.setData = () => assert.fail("不能更新已卸载的登录页");
  requests[0].success(success);
  await pending;
  assert.equal(storage.size, 0);
  assert.equal(app.globalData.user, null);
  assert.deepEqual(routes, ["home", "detail"]);
});

test("登录失败可重试，重复点击只提交一次，旧页的 401 不清新会话", async () => {
  const { storage, app, requests, routes, openLogin, cancel } = fixture();
  const oldPage = openLogin();
  const oldRequest = oldPage.submit();
  cancel(oldPage);
  const page = openLogin();
  const failure = page.submit();
  requests[1].success(unauthorized);
  await failure;
  assert.equal(page.data.error, "请重新登录");
  const retry = page.submit();
  await page.submit();
  assert.equal(requests.length, 3);
  requests[2].success(success);
  await retry;
  oldPage.setData = () => assert.fail("不能更新已卸载的登录页");
  requests[0].success(unauthorized);
  await oldRequest;
  assert.deepEqual(routes, ["home", "detail"]);
  assert.equal(storage.get("moment-token"), session.token);
  assert.equal(storage.get("moment-user"), session.user);
  assert.equal(app.globalData.user, session.user);
});

test("受保护请求的 401 只清理请求发出时的会话，登录凭据错误保留已有会话", async () => {
  const { storage, app, requests, api, openLogin } = fixture();
  storage.set("moment-token", "expired-token");
  const old = api.request("/me");
  assert.equal(requests[0].header.Authorization, "Bearer expired-token");
  const login = openLogin().submit();
  requests[1].success(success);
  await login;
  const badCredentials = api.request("/auth/login", "POST", {});
  requests[2].success(unauthorized);
  await assert.rejects(badCredentials, { statusCode: 401 });
  requests[0].success(unauthorized);
  await assert.rejects(old, { statusCode: 401 });
  assert.equal(storage.get("moment-token"), session.token);
  assert.equal(app.globalData.user, session.user);

  const current = api.request("/me");
  assert.equal(requests[3].header.Authorization, "Bearer " + session.token);
  requests[3].success(unauthorized);
  await assert.rejects(current, { statusCode: 401 });
  assert.equal(storage.size, 0);
  assert.equal(app.globalData.user, null);
});
