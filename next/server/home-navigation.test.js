import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const homeSource = readFileSync(new URL("../miniprogram/pages/home/home.js", import.meta.url), "utf8");
const homeMarkup = readFileSync(new URL("../miniprogram/pages/home/home.wxml", import.meta.url), "utf8");
const tapCard = id => ({ currentTarget: { dataset: { id } } });

function homeFixture() {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1 }));
  const requests = [];
  const navigations = [];
  const errors = [];
  const wx = {
    navigateTo: options => navigations.push(options),
    stopPullDownRefresh() {},
  };
  const api = {
    async request(path) {
      if (path === "/tags") return [];
      const query = new URL(path, "https://example.test").searchParams;
      const number = Number(query.get("page"));
      requests.push(number);
      return { items: rows.slice((number - 1) * 10, number * 10), total: rows.length };
    },
    post: item => item,
    report: error => errors.push(error),
  };
  let home;
  vm.runInNewContext(homeSource, { require: () => api, Page: page => { home = page; }, wx });
  home.setData = patch => Object.assign(home.data, patch);
  return { home, api, rows, requests, navigations, errors };
}

test("首页第三页断网后点击重试会补上第三页并保留前两页", async () => {
  const { home, api, requests } = homeFixture();
  await home.onShow();
  await home.onReachBottom();
  const request = api.request;
  api.request = async path => {
    await request(path);
    throw Error("网络中断");
  };
  await home.onReachBottom();
  assert.equal(home.data.items.length, 20);
  assert.equal(home.data.page, 2);
  assert.equal(home.data.error, "网络中断");

  api.request = request;
  assert.match(homeMarkup, /wx:if="{{error}}" bindtap="retry"/);
  await home.retry({ type: "tap" });
  assert.deepEqual(requests, [1, 2, 3, 3]);
  assert.equal(home.data.page, 3);
  assert.equal(home.data.error, "");
  assert.equal(new Set(home.data.items.map(item => item.id)).size, 30);
});

test("详情连点只发起一次导航，导航失败后允许再点，返回保留第二页", async () => {
  const { home, requests, navigations, errors } = homeFixture();
  await home.onShow();
  await home.onReachBottom();
  home.detail(tapCard(18));
  home.detail(tapCard(19));
  assert.equal(navigations.length, 1);
  navigations[0].fail(Error("无法打开详情"));
  assert.equal(errors.length, 1);
  home.detail(tapCard(19));
  home.detail(tapCard(20));
  assert.equal(navigations.length, 2);
  assert.equal(navigations[1].url, "/pages/detail/detail?id=19");
  await home.onShow();
  assert.deepEqual(requests, [1, 2]);
  assert.equal(home.data.items.length, 20);
  home.detail(tapCard(15));
  assert.equal(navigations.length, 3);
});

test("已打开的动态下架时立即移除卡片，补页可重试，旧响应不会将它重新插入", async () => {
  const { home, api, requests, rows, navigations } = homeFixture();
  await home.onShow();
  await home.onReachBottom();
  const request = api.request;
  const pending = Promise.withResolvers();
  api.request = async path => {
    const snapshot = await request(path);
    await pending.promise;
    return snapshot;
  };
  const stale = home.onPullDownRefresh();
  home.detail(tapCard(4));
  rows.splice(3, 1);
  api.request = async path => {
    await request(path);
    throw Error("网络中断");
  };
  await navigations[0].events.postUnavailable({ id: "4" });
  await home.onShow();
  assert.equal(home.data.total, 29);
  assert.equal(home.data.items.some(item => item.id === 4), false);
  assert.equal(home.data.items.length, 19);
  assert.equal(home.data.page, 2);
  assert.equal(home.data.error, "网络中断");
  pending.resolve();
  await stale;
  assert.equal(home.data.page, 2);
  assert.equal(home.data.items.some(item => item.id === 4), false);

  api.request = request;
  await home.retry();
  assert.equal(home.data.items.at(-1).id, 21);
  await home.onReachBottom();
  assert.deepEqual(requests, [1, 2, 1, 2, 2, 3]);
  assert.deepEqual(Array.from(home.data.items, item => item.id), rows.map(item => item.id));
});
