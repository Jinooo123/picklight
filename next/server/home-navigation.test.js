import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const homeSource = readFileSync(new URL("../miniprogram/pages/home/home.js", import.meta.url), "utf8");
const homeMarkup = readFileSync(new URL("../miniprogram/pages/home/home.wxml", import.meta.url), "utf8");
const tapCard = id => ({ currentTarget: { dataset: { id } } });

function homeFixture(now = Date.now) {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, tags: ["校园"], average: 0, commentCount: 0 }));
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
      const matches = rows.filter(row => query.getAll("tag").every(tag => row.tags.includes(tag)));
      if (query.has("id")) {
        const id = Number(query.get("id"));
        detailRequests.push(id);
        const items = matches.filter(row => row.id === id);
        return { items, total: items.length };
      }
      const number = Number(query.get("page"));
      requests.push(number);
      return { items: matches.slice((number - 1) * 10, number * 10).map(row => ({ ...row })), total: matches.length };
    },
    post: item => item,
    report: error => errors.push(error),
  };
  let home;
  vm.runInNewContext(homeSource, { require: () => api, Page: page => { home = page; }, wx, Date: { now } });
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

test("标签请求单独失败时保留候选项并及时显示检索结果，重试只更新标签", async () => {
  const { home, api, rows, requests } = homeFixture();
  rows.slice(0, 3).forEach(row => row.tags.push("摄影"));
  const tags = [{ name: "摄影" }, { name: "校园" }];
  const request = api.request;
  let response = Promise.resolve(tags);
  api.request = path => path === "/tags" ? response : request(path);
  await home.onShow();

  const slowTags = Promise.withResolvers();
  response = slowTags.promise;
  const listReady = Promise.withResolvers();
  const setData = home.setData;
  home.setData = patch => {
    setData(patch);
    if (patch.loading === false) listReady.resolve();
  };
  const search = home.tag({ currentTarget: { dataset: { tag: "摄影" } } });
  await listReady.promise;
  assert.equal(home.data.total, 3);
  assert.equal(home.data.items.length, 3);
  slowTags.reject(Error("网络中断"));
  await search;
  assert.equal(home.data.error, "");
  assert.equal(home.data.tagError, "网络中断");
  assert.equal(home.data.items.length, 3);
  assert.equal(home.data.tags.find(tag => tag.name === "摄影").selected, true);
  assert.match(homeMarkup, /wx:if="{{tagError}}"[^>]+bindtap="loadTags"/);

  response = Promise.resolve([...tags, { name: "随笔" }]);
  await home.loadTags();
  assert.equal(home.data.tagError, "");
  assert.equal(home.data.tags.length, 3);
  assert.deepEqual(requests, [1, 1]);
});

test("返回时在原筛选条件下核对一条动态，保留改名卡片并补齐不再匹配的卡片", async () => {
  const { home, api, rows, requests, detailRequests } = homeFixture();
  const query = "校园 + %";
  await home.search({ detail: { value: query } });
  await home.tag({ currentTarget: { dataset: { tag: "校园" } } });
  await home.onReachBottom();
  const request = api.request;
  api.request = path => {
    const params = new URL(path, "https://example.test").searchParams;
    if (params.has("id")) {
      assert.equal(params.get("q"), query);
      assert.deepEqual(params.getAll("tag"), ["校园"]);
    }
    return request(path);
  };
  home.detail(tapCard(12));
  Object.assign(rows[11], { title: "校园新标题", body: "已更正", tags: ["校园", "随笔"] });
  await home.onShow();
  assert.equal(home.data.items[11].title, "校园新标题");
  assert.equal(home.data.items[11].body, "已更正");
  assert.deepEqual(home.data.items[11].tags, ["校园", "随笔"]);
  assert.equal(home.data.page, 2);
  assert.equal(requests.length, 3);

  home.detail(tapCard(12));
  rows[11].tags = ["随笔"];
  await home.onShow();
  assert.equal(home.data.items.some(row => row.id === 12), false);
  assert.equal(home.data.page, 2);
  assert.equal(home.data.total, 29);
  assert.equal(home.data.items.length, 20);
  assert.equal(home.data.items.at(-1).id, 21);
  assert.deepEqual(detailRequests, [12, 12]);
  assert.deepEqual(requests, [1, 1, 2, 2]);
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

test("导航未离开首页时可再次打开，真正离开后屏蔽连点直到返回", async () => {
  let time = 10_000;
  const { home, navigations, requests, detailRequests } = homeFixture(() => time);
  await home.onShow();
  await home.onReachBottom();

  home.detail(tapCard(14));
  navigations[0].complete(); // 系统结束 navigateTo，但首页没有隐藏。
  home.detail(tapCard(14));
  assert.equal(navigations.length, 2);
  navigations[0].complete(); // 前一次的迟到回调不得解除本次防连点。
  home.detail(tapCard(15));
  assert.equal(navigations.length, 2);

  time += 2000; // 第二次导航连 complete 都没收到，仍允许用户重试。
  home.detail(tapCard(14));
  assert.equal(navigations.length, 3);
  home.onHide();
  navigations[2].complete();
  time += 2000;
  home.detail(tapCard(15));
  assert.equal(navigations.length, 3);
  await home.onShow();
  assert.deepEqual(detailRequests, [14]);
  assert.deepEqual(requests, [1, 2]);
  assert.equal(home.data.page, 2);
  home.detail(tapCard(14));
  assert.equal(navigations.length, 4);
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
  const listRead = Promise.withResolvers();
  const releaseList = Promise.withResolvers();
  api.request = async path => {
    if (path === "/posts/3") throw Error("网络中断");
    const snapshot = await request(path);
    if (path.startsWith("/posts?")) {
      listRead.resolve();
      await releaseList.promise;
    }
    return snapshot;
  };
  const refresh = home.onPullDownRefresh();
  await listRead.promise;
  home.detail(tapCard(3));
  const updated = { id: 3, average: 5, commentCount: 1 };
  navigations[0].events.engagementChanged(updated);
  await home.onShow();
  releaseList.resolve();
  await refresh;
  assert.deepEqual({ ...home.data.items[2] }, { ...rows[2], ...updated });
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

test("返回后收到写入确认会重读当前卡片，忽略更早开始的回跳校验", async () => {
  const { home, api, rows, navigations } = homeFixture();
  await home.onShow();
  const oldRead = Promise.withResolvers();
  const request = api.request;
  home.detail(tapCard(4));
  api.request = () => oldRead.promise;
  const checking = home.onShow();

  Object.assign(rows[3], { title: "更新后的标题", average: 5, commentCount: 2 });
  api.request = request;
  await navigations[0].events.engagementChanged({ id: 4, average: 5, commentCount: 1 });
  oldRead.resolve({ id: 4, average: 0, commentCount: 0 });
  await checking;
  assert.deepEqual({ ...home.data.items[3] }, rows[3]);
});

test("两人评分后迟到的五星回包不能覆盖筛选首页已读到的三分", async () => {
  const { home, rows, requests, detailRequests, navigations } = homeFixture();
  await home.tag({ currentTarget: { dataset: { tag: "校园" } } });
  await home.onReachBottom();
  home.detail(tapCard(14));
  rows[13].average = 3; // 第一位读者评 5 星，第二位评 1 星。
  await home.onShow();
  assert.equal(home.data.items[13].average, 3);

  const late = navigations[0].events.engagementChanged({ id: 14, average: 5 });
  assert.equal(home.data.items[13].average, 3);
  await late;
  assert.equal(home.data.items[13].average, 3);
  assert.equal(home.data.page, 2);
  assert.deepEqual(requests, [1, 2]);
  assert.deepEqual(detailRequests, [14, 14]);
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
