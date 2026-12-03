import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = path => readFileSync(new URL("../miniprogram/" + path, import.meta.url), "utf8");
const post = count => ({ id: 7, average: 4, myScore: 4, commentCount: count, created_at: "2026-12-02T00:00:00Z", media: [] });
const comments = (ids, total, page = 1) => ({ items: ids.map(id => ({ id })), page, pageSize: 2, total });
const ok = data => ({ statusCode: 200, data: { data } });
const failure = (statusCode, message) => ({ statusCode, data: { message } });

// 执行小程序页面和请求适配器，测试显式控制各个 HTTP 响应的到达顺序。
function openDetail(respond) {
  const events = [];
  const notices = [];
  const storage = new Map([["moment-token", "test-token"]]);
  const wx = {
    async request(options) {
      const { pathname, search } = new URL(options.url);
      const response = await respond(options.method, pathname.slice("/api".length) + search, options);
      if (response) options.success(response);
      else options.fail();
    },
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    navigateTo() {},
    showModal: async () => ({ confirm: true }),
    showToast: options => notices.push(options.title),
  };
  const module = { exports: {} };
  vm.runInNewContext(source("api.js"), { module, wx, getApp: () => ({ globalData: { api: "http://localhost" } }) });
  let detail;
  vm.runInNewContext(source("pages/detail/detail.js"), {
    require: () => module.exports, wx, Page: page => { detail = page; },
  });
  detail.setData = patch => Object.assign(detail.data, patch);
  detail.getOpenerEventChannel = () => ({ emit: (name, data) => events.push({ name, ...data }) });
  return { detail, events, storage, notices };
}

test("离开详情后，在途的旧摘要和旧 404 均不再回传给首页", async () => {
  for (const late of [ok(post(0)), failure(404, "内容不存在或已下架")]) {
    const pending = Promise.withResolvers();
    const calls = [];
    const { detail, events } = openDetail((method, url) => {
      calls.push(url);
      return pending.promise;
    });
    const opening = detail.onLoad({ id: "7" });
    detail.onUnload();
    pending.resolve(late);
    await opening;
    assert.deepEqual(calls, ["/posts/7"]);
    assert.deepEqual(events, []);
    assert.equal(detail.data.post, null);
  }
});

test("离开详情前提交的评分得到确认后仍回传写入结果", async () => {
  const putStarted = Promise.withResolvers();
  const written = Promise.withResolvers();
  const { detail, events } = openDetail((method, url) => {
    if (method === "PUT") {
      putStarted.resolve();
      return written.promise;
    }
    return url === "/posts/7" ? ok(post(0)) : ok(comments([], 0));
  });
  await detail.onLoad({ id: "7" });
  const rate = detail.rate({ currentTarget: { dataset: { n: 5 } } });
  await putStarted.promise;
  detail.onUnload();
  written.resolve(ok({ ...post(0), average: 5, ratingCount: 1, myScore: 5 }));
  await rate;
  assert.deepEqual(events.at(-1), { name: "engagementChanged", id: 7, average: 5 });
});

test("评分写入立即更新页面和首页，旧详情读取无法覆盖评分，新的读取仍可刷新均分", async () => {
  const slowRead = Promise.withResolvers();
  const ratings = { average: 4.5, ratingCount: 2, myScore: 5 };
  let nextRead = ok(post(0));
  let postReads = 0;
  const { detail, events } = openDetail((method, url) => {
    if (method === "PUT") return ok({ ...post(0), ...ratings });
    if (url === "/posts/7") {
      postReads++;
      return nextRead;
    }
    return ok(comments([90], 1));
  });
  await detail.onLoad({ id: "7" });
  nextRead = slowRead.promise;
  const oldRefresh = detail.load();
  nextRead = null; // 任何额外的详情请求此时都会断网。
  await detail.rate({ currentTarget: { dataset: { n: 5 } } });
  assert.equal(postReads, 2);
  for (const [key, value] of Object.entries(ratings)) assert.equal(detail.data.post[key], value);
  assert.equal(events.at(-1).average, 4.5);
  slowRead.resolve(ok({ ...post(1), ratingCount: 1 }));
  await oldRefresh;
  assert.equal(detail.data.post.average, 4.5);
  assert.equal(detail.data.post.ratingCount, 2);
  assert.equal(detail.data.score, 5);
  assert.equal(detail.data.post.commentCount, 1);
  assert.deepEqual(events.at(-1), { name: "engagementChanged", id: 7, average: 4.5, commentCount: 1 });

  nextRead = ok({ ...post(1), ...ratings, average: 4, ratingCount: 3 });
  await detail.load();
  assert.equal(detail.data.post.average, 4);
  assert.equal(detail.data.post.ratingCount, 3);
});

test("慢速首屏与点击重试期间显示加载提示，404 后迟到的评分响应不恢复动态", async () => {
  const pendingRead = Promise.withResolvers();
  const savedRating = Promise.withResolvers();
  const putStarted = Promise.withResolvers();
  let nextRead = pendingRead.promise;
  const { detail, events } = openDetail((method, url) => {
    if (method === "PUT") {
      putStarted.resolve();
      return savedRating.promise;
    }
    return url === "/posts/7" ? nextRead : ok(comments([], 0));
  });
  assert.match(source("pages/detail/detail.wxml"), /wx:if="{{!post && !error}}"[^>]*>正在加载详情/);
  const first = detail.onLoad({ id: "7" });
  assert.equal(detail.data.post, null);
  assert.equal(detail.data.error, "");
  pendingRead.resolve(null);
  await first;
  assert.match(detail.data.error, /连接失败/);
  nextRead = ok(post(0));
  const retry = detail.load();
  assert.equal(detail.data.post, null);
  assert.equal(detail.data.error, "");
  await retry;
  assert.equal(detail.data.post.id, 7);

  const rate = detail.rate({ currentTarget: { dataset: { n: 5 } } });
  await putStarted.promise;
  nextRead = failure(404, "内容不存在或已下架");
  await detail.load();
  savedRating.resolve(ok({ ...post(0), average: 5, myScore: 5, ratingCount: 1 }));
  await rate;
  assert.equal(detail.data.post, null);
  assert.equal(events.at(-1).name, "postUnavailable");
});

test("评论请求期间重新输入同文仍保留草稿，没有再编辑的草稿正常清空", async () => {
  const savedComment = Promise.withResolvers();
  let response = savedComment.promise;
  const { detail } = openDetail((method, url) => {
    if (method === "POST") return response;
    return url === "/posts/7" ? ok(post(1)) : ok(comments([1], 1));
  });
  await detail.onLoad({ id: "7" });
  const input = value => detail.input({ detail: { value } });
  input("同意");
  const send = detail.send();
  input("");
  input("同");
  input("同意");
  savedComment.resolve(ok(null));
  await send;
  assert.equal(detail.data.body, "同意");
  response = ok(null);
  await detail.send();
  assert.equal(detail.data.body, "");
});

test("评论写入后详情断网，重试取到最新摘要即回填首页", async () => {
  let count = 0;
  let failNextPostRead = false;
  let failNextCommentsRead = false;
  const { detail, events } = openDetail((method, url) => {
    if (method === "POST") {
      count++;
      failNextPostRead = true;
      return ok(null);
    }
    if (url === "/posts/7") {
      if (!failNextPostRead) return ok(post(count));
      failNextPostRead = false;
      return null;
    }
    if (failNextCommentsRead) {
      failNextCommentsRead = false;
      return failure(503, "评论服务暂不可用");
    }
    return ok(comments(count ? [1] : [], count));
  });
  await detail.onLoad({ id: "7" });
  detail.input({ detail: { value: "一条评论" } });
  await detail.send();
  assert.match(detail.data.error, /连接失败/);
  assert.deepEqual(events.map(e => e.commentCount), [0]);
  failNextCommentsRead = true;
  await detail.load({ type: "tap" });
  assert.equal(detail.data.error, "评论服务暂不可用");
  assert.deepEqual(events.at(-1), { name: "engagementChanged", id: 7, average: 4, commentCount: 1 });
  await detail.load({ type: "tap" });
  assert.equal(detail.data.total, 1);
  assert.equal(detail.data.error, "");
});

test("仅动态不可见时清除详情缓存并通知首页移除，网络失败或单条评论不存在保留动态", async () => {
  let postResponse = ok(post(1));
  const { detail, events } = openDetail((method, url) => {
    if (method === "DELETE") return failure(404, "评论不存在");
    if (url === "/posts/7") return postResponse;
    return ok(comments([90], 1));
  });
  await detail.onLoad({ id: "7" });
  await detail.remove({ currentTarget: { dataset: { id: 90 } } });
  postResponse = failure(503, "暂时不可用");
  await detail.load();
  assert.equal(detail.data.post.id, 7);
  assert.equal(events.some(e => e.name === "postUnavailable"), false);
  postResponse = failure(404, "内容不存在或已下架");
  await detail.load();
  assert.equal(detail.data.post, null);
  assert.equal(detail.data.comments.length, 0);
  assert.equal(detail.data.total, 0);
  assert.equal(detail.data.error, "内容不存在或已下架");
  assert.deepEqual(events.at(-1), { name: "postUnavailable", id: 7 });
});

test("评论分页合并重复触底、忽略刷新前的响应，并在去重后按服务端页码停止", async () => {
  let firstIds = [5, 4];
  const waiting = [];
  const { detail } = openDetail((method, url) => {
    if (url === "/posts/7") return ok(post(4));
    if (url === "/posts/7/comments") return ok(comments(firstIds, 4));
    assert.equal(url, "/posts/7/comments?page=2");
    return new Promise(resolve => waiting.push(resolve));
  });
  await detail.onLoad({ id: "7" });
  const oldPage = detail.onReachBottom();
  await detail.onReachBottom();
  assert.equal(waiting.length, 1);
  firstIds = [7, 6];
  await detail.load();
  const newPage = detail.onReachBottom();
  waiting[0](ok(comments([3, 2], 4, 2)));
  await oldPage;
  await detail.onReachBottom();
  assert.equal(waiting.length, 2);
  assert.deepEqual(Array.from(detail.data.comments, c => c.id), [7, 6]);
  waiting[1](ok(comments([6, 5], 4, 2)));
  await newPage;
  await detail.onReachBottom();
  assert.equal(waiting.length, 2);
  assert.deepEqual(Array.from(detail.data.comments, c => c.id), [7, 6, 5]);
  assert.equal(detail.data.page, 2);
});

test("从登录页返回重新核对可见性，成功或取消时都移除已下架详情", async () => {
  for (const completed of [false, true]) {
    let response = ok(post(0));
    const { detail, storage, events } = openDetail((_method, url) =>
      url === "/posts/7" ? response : ok(comments([], 0)));
    storage.delete("moment-token");
    await detail.onLoad({ id: "7" });
    detail.onShow();
    await detail.rate({ currentTarget: { dataset: { n: 3 } } });
    detail.onHide();
    if (completed) {
      storage.set("moment-token", "new-token");
      storage.set("moment-user", { id: 9, role: "USER" });
    }
    response = failure(404, "内容不存在或已下架");
    await detail.onShow();
    assert.equal(detail.data.userId, completed ? 9 : null);
    assert.equal(detail.data.post, null);
    assert.equal(detail.data.error, "内容不存在或已下架");
    assert.equal(events.at(-1).name, "postUnavailable");
  }
});

test("切回前台重新核对详情，断网后保留草稿，延迟的旧分页不能恢复已下架的内容", async () => {
  let response = ok(post(3));
  let postReads = 0;
  const oldPage = Promise.withResolvers();
  const { detail, events } = openDetail((_method, url) => {
    if (url === "/posts/7") {
      postReads++;
      return response;
    }
    return url.endsWith("?page=2") ? oldPage.promise : ok(comments([3, 2], 3));
  });
  const opening = detail.onLoad({ id: "7" });
  await detail.onShow();
  await opening;
  assert.equal(postReads, 1);
  detail.input({ detail: { value: "先留着这个草稿" } });
  const paging = detail.onReachBottom();
  detail.onHide();
  response = null;
  const resume = detail.onShow();
  assert.equal(detail.data.post, null);
  assert.equal(detail.data.comments.length, 0);
  await resume;
  assert.match(detail.data.error, /连接失败/);
  assert.equal(detail.data.body, "先留着这个草稿");
  response = failure(404, "内容不存在或已下架");
  await detail.load();
  oldPage.resolve(ok(comments([1], 3, 2)));
  await paging;
  assert.equal(detail.data.post, null);
  assert.equal(detail.data.comments.length, 0);
  assert.equal(detail.data.body, "先留着这个草稿");
  assert.equal(detail.data.error, "内容不存在或已下架");
  assert.deepEqual(events.at(-1), { name: "postUnavailable", id: 7 });
});

test("再次进入并确认新评分后，旧评分的失败响应不能撤回卡片", async () => {
  const sent = Promise.withResolvers(), release = Promise.withResolvers();
  let writes = 0;
  const { detail: first, events } = openDetail((method, url) => {
    if (method === "PUT") {
      if (++writes === 1) {
        sent.resolve();
        return release.promise;
      }
      return ok({ ...post(1), average: 5, myScore: 5, ratingCount: 1 });
    }
    return url === "/posts/7" ? ok(post(1)) : ok(comments([90], 1));
  });
  // 微信会为同一路由创建新的 Page 实例，两次访问共用已加载的页面模块。
  const second = { ...first, data: { ...first.data } };
  second.setData = patch => Object.assign(second.data, patch);
  await first.onLoad({ id: "7" });
  const older = first.rate({ currentTarget: { dataset: { n: 1 } } });
  await sent.promise;
  first.onUnload();
  await second.onLoad({ id: "7" });
  await second.rate({ currentTarget: { dataset: { n: 5 } } });
  release.resolve(failure(404, "内容不存在或已下架"));
  await older;
  assert.equal(events.some(event => event.name === "postUnavailable"), false);
  assert.deepEqual(events.at(-1), { name: "engagementChanged", id: 7, average: 5 });
});

test("新评分断网后，旧页面已提交成功的评分仍通知首页核对", async () => {
  const sent = Promise.withResolvers(), delayed = Promise.withResolvers();
  let writes = 0;
  const { detail: first, events } = openDetail((method, url) => {
    if (method !== "PUT") return url === "/posts/7" ? ok(post(0)) : ok(comments([], 0));
    if (++writes === 1) {
      sent.resolve();
      return delayed.promise;
    }
    return null;
  });
  const second = { ...first, data: { ...first.data } };
  second.setData = patch => Object.assign(second.data, patch);
  await first.onLoad({ id: "7" });
  const older = first.rate({ currentTarget: { dataset: { n: 1 } } });
  await sent.promise;
  first.onUnload();
  await second.onLoad({ id: "7" });
  await second.rate({ currentTarget: { dataset: { n: 5 } } });
  second.onUnload();

  const count = events.length;
  delayed.resolve(ok({ ...post(0), average: 1, myScore: 1, ratingCount: 1 }));
  await older;
  assert.deepEqual(events.slice(count), [{ name: "engagementChanged", id: 7, average: 1 }]);
});

test("详情回到前台后，迟到的旧评分响应不能盖过两位读者的最新均分", async () => {
  const sent = Promise.withResolvers(), delayed = Promise.withResolvers();
  let current = { ...post(0), average: 0, ratingCount: 0, myScore: 0 };
  const { detail, events } = openDetail((method, url) => {
    if (method === "PUT") {
      sent.resolve();
      return delayed.promise;
    }
    return url === "/posts/7" ? ok(current) : ok(comments([], 0));
  });
  await detail.onLoad({ id: "7" });
  detail.onShow();
  const pending = detail.rate({ currentTarget: { dataset: { n: 5 } } });
  await sent.promise;
  detail.onHide();
  current = { ...current, average: 3, ratingCount: 2, myScore: 5 };
  await detail.onShow();
  assert.equal(detail.data.post.average, 3);

  const count = events.length;
  delayed.resolve(ok({ ...current, average: 5, ratingCount: 1 }));
  await pending;
  assert.equal(detail.data.post.average, 3);
  assert.equal(detail.data.post.ratingCount, 2);
  assert.equal(detail.data.score, 5);
  assert.deepEqual(events.slice(count).map(event => event.average), [3]);
});

test("退出详情后首笔评分超时，原序号恢复写入，后续被 503 拒绝的评分不重试", async () => {
  const sent = Promise.withResolvers(), timeout = Promise.withResolvers();
  const writes = [];
  const { detail: first, events } = openDetail((method, url, { data, header }) => {
    if (method !== "PUT") return url === "/posts/7" ? ok(post(0)) : ok(comments([], 0));
    writes.push({ ...data, token: header.Authorization });
    if (writes.length === 1) {
      sent.resolve();
      return timeout.promise;
    }
    if (data.score === 5) return failure(503, "服务暂不可用");
    return ok({ average: 1, ratingCount: 1, myScore: 1 });
  });
  const second = { ...first, data: { ...first.data } };
  second.setData = patch => Object.assign(second.data, patch);
  await first.onLoad({ id: "7" });
  const older = first.rate({ currentTarget: { dataset: { n: 1 } } });
  await sent.promise;
  first.onUnload();
  await second.onLoad({ id: "7" });
  await second.rate({ currentTarget: { dataset: { n: 5 } } });
  second.onUnload();
  timeout.resolve(null);
  await older;

  assert.deepEqual(writes.map(write => write.score), [1, 5, 1]);
  assert.deepEqual(writes[0], writes[2]);
  assert.ok(writes[1].sequence > writes[0].sequence);
  assert.deepEqual(events.at(-1), { name: "engagementChanged", id: 7, average: 1 });
});

test("评分多次失联后提示手动同步，业务拒绝或换账号都不自动重发", async () => {
  for (const outcome of ["offline", "invalid", "server", "switch"]) {
    const writes = [];
    const { detail, storage, notices, events } = openDetail((method, url, { header }) => {
      if (method !== "PUT") return url === "/posts/7" ? ok(post(0)) : ok(comments([], 0));
      writes.push(header.Authorization);
      if (outcome === "switch") storage.set("moment-token", "second-token");
      if (outcome === "invalid") return failure(400, "评分无效");
      if (outcome === "server") return failure(503, "暂时不可用");
      detail.onUnload();
      return null;
    });
    await detail.onLoad({ id: "7" });
    await detail.rate({ currentTarget: { dataset: { n: 1 } } });
    assert.deepEqual(writes, Array(outcome === "offline" ? 2 : 1).fill("Bearer test-token"));
    assert.equal(notices.some(text => text.includes("刷新查看或重新评分")), outcome === "offline");
    assert.equal(events.some(e => e.name === "ratingUnconfirmed"), outcome === "offline");
  }
});
