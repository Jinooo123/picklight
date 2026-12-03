import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const homeSource = readFileSync(new URL("../miniprogram/pages/home/home.js", import.meta.url), "utf8");
const homeMarkup = readFileSync(new URL("../miniprogram/pages/home/home.wxml", import.meta.url), "utf8");
const tapCard = id => ({ currentTarget: { dataset: { id } } });

function homeFixture() {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, average: 0, commentCount: 0 }));
  const requests = [];
  const detailRequests = [];
  const navigations = [];
  const errors = [];
  const wx = {
    navigateTo: options => navigations.push(options),
    stopPullDownRefresh() {},
  };
  const api = {
    async request(path) {
      if (path === "/tags") return [];
      if (path.startsWith("/posts/")) {
        const id = Number(path.slice("/posts/".length));
        detailRequests.push(id);
        const row = rows.find(item => item.id === id);
        if (!row) throw Object.assign(new Error("内容不存在"), { statusCode: 404 });
        return { ...row };
      }
      const query = new URL(path, "https://example.test").searchParams;
      const number = Number(query.get("page"));
      requests.push(number);
      return { items: rows.slice((number - 1) * 10, number * 10).map(row => ({ ...row })), total: rows.length };
    },
    post: item => item,
    report: error => errors.push(error),
  };
  let home;
  vm.runInNewContext(homeSource, { require: () => api, Page: page => { home = page; }, wx });
  home.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      const card = /^items\[(\d+)\]\.(\w+)$/.exec(key);
      if (card) home.data.items[Number(card[1])][card[2]] = value;
      else home.data[key] = value;
    }
  };
  return { home, api, rows, requests, detailRequests, navigations, errors };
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
  const { home, requests, detailRequests, navigations, errors } = homeFixture();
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
  assert.deepEqual(detailRequests, [19]);
  assert.deepEqual(requests, [1, 2]);
  assert.equal(home.data.items.length, 20);
  home.detail(tapCard(15));
  assert.equal(navigations.length, 3);
});

test("详情停留期间下架，返回时只核对打开的动态并补满第二页", async () => {
  const { home, rows, requests, detailRequests } = homeFixture();
  await home.tag({ currentTarget: { dataset: { tag: "校园" } } });
  await home.onReachBottom();
  home.detail(tapCard(18));
  rows.splice(17, 1);
  await home.onShow();
  assert.deepEqual(detailRequests, [18]);
  assert.deepEqual(requests, [1, 2, 2]);
  assert.equal(home.data.page, 2);
  assert.equal(home.data.total, 29);
  assert.deepEqual(Array.from(home.data.items, item => item.id), rows.slice(0, 20).map(item => item.id));
  assert.deepEqual(Array.from(home.data.selectedTags), ["校园"]);
});

test("已应用的互动更新优先于更早开始的列表刷新，断网返回仍保留卡片和最新计数", async () => {
  const { home, api, rows, navigations } = homeFixture();
  await home.onShow();
  const request = api.request;
  const reachedTags = Promise.withResolvers();
  const releaseTags = Promise.withResolvers();
  api.request = async path => {
    if (path === "/tags") {
      reachedTags.resolve();
      await releaseTags.promise;
    }
    if (path === "/posts/3") throw Error("网络中断");
    return request(path);
  };
  const refresh = home.onPullDownRefresh();
  await reachedTags.promise;
  home.detail(tapCard(3));
  const updated = { id: 3, average: 5, commentCount: 1 };
  navigations[0].events.engagementChanged(updated);
  await home.onShow();
  releaseTags.resolve();
  await refresh;
  assert.deepEqual({ ...home.data.items[2] }, updated);
  assert.equal(home.data.total, 30);
  assert.equal(home.data.error, "");
  rows[2].commentCount = 2;
  await home.onPullDownRefresh();
  assert.equal(home.data.items[2].commentCount, 2);
});

test("重复进入同一动态或切换筛选后，迟到的回跳校验不能删除新列表中的卡片", async () => {
  const { home, api } = homeFixture();
  await home.onShow();
  const checks = [];
  const request = api.request;
  api.request = path => {
    if (path !== "/posts/4") return request(path);
    const pending = Promise.withResolvers();
    checks.push(pending);
    return pending.promise;
  };
  home.detail(tapCard(4));
  const first = home.onShow();
  home.detail(tapCard(4));
  const second = home.onShow();
  const missing = Object.assign(new Error("内容不存在"), { statusCode: 404 });
  checks[0].reject(missing);
  await first;
  assert.equal(home.data.items[3].id, 4);
  await home.tag({ currentTarget: { dataset: { tag: "校园" } } });
  checks[1].reject(missing);
  await second;
  assert.equal(home.data.total, 30);
  assert.equal(home.data.items[3].id, 4);
});

test("回跳校验期间收到的互动结果优先于较早的成功响应", async () => {
  const { home, api, navigations } = homeFixture();
  await home.onShow();
  const pending = Promise.withResolvers();
  api.request = () => pending.promise;
  home.detail(tapCard(4));
  const checking = home.onShow();
  const latest = { id: 4, average: 5, commentCount: 1 };
  navigations[0].events.engagementChanged(latest);
  pending.resolve({ id: 4, average: 0, commentCount: 0 });
  await checking;
  assert.deepEqual({ ...home.data.items[3] }, latest);
});

test("同一动态再次打开后，旧详情的评分回包或下架事件会重新核对当前值", async () => {
  const { home, rows, navigations } = homeFixture();
  await home.onShow();
  home.detail(tapCard(4));
  const oldEvents = navigations[0].events;
  rows[3].average = 1;
  const slowRating = { ...rows[3] };
  await home.onShow();
  home.detail(tapCard(4));
  rows[3].average = 5;
  navigations[1].events.engagementChanged({ ...rows[3] });
  await home.onShow();

  const late = oldEvents.engagementChanged(slowRating);
  assert.equal(home.data.items[3].average, 5);
  await late;
  await oldEvents.postUnavailable({ id: 4 });
  assert.equal(home.data.items[3].id, 4);
  assert.equal(home.data.items[3].average, 5);
  assert.equal(home.data.total, 30);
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
