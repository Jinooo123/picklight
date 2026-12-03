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
  const wx = {
    async request(options) {
      const { pathname, search } = new URL(options.url);
      const response = await respond(options.method, pathname.slice("/api".length) + search);
      if (response) options.success(response);
      else options.fail();
    },
    getStorageSync: () => "test-token",
    showToast() {},
  };
  const module = { exports: {} };
  vm.runInNewContext(source("api.js"), { module, wx, getApp: () => ({ globalData: { api: "http://localhost" } }) });
  let detail;
  vm.runInNewContext(source("pages/detail/detail.js"), {
    require: () => module.exports, wx, Page: page => { detail = page; },
  });
  detail.setData = patch => Object.assign(detail.data, patch);
  detail.getOpenerEventChannel = () => ({ emit: (name, data) => events.push({ name, ...data }) });
  return { detail, events };
}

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
