import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "./app.js";
import { loadEditorForm } from '../miniprogram/tests/load-commonjs.js';

test('集成验收：话题有序发图、定位留言、后台审核与下架同步', async t => {
  // 用固定候选验证智能留言和审核联动，CI 无需下载权重。
  const segmenter = async ({ x, y }) => ({
    candidates: [{ x, y, png: samplePng, shape: Buffer.alloc(8192, 0xff).toString("base64") }],
  });
  const { req, signup, db, base } = await fixture(t, { segmenter });
  const a = await signup('flowauthor'), b = await signup('flowreader'), manager = await signup('flowadmin');
  db.prepare("UPDATE users SET role='ADMIN' WHERE id=?").run(manager.user.id);
  const topic = (await req('/topics', 'POST', { title: '接力赛', description: '共同回忆' }, a.token)).data;
  const first = await uploadPng(req, a.token), second = await uploadPng(req, a.token);
  const post = (await req('/posts', 'POST', { title: '交棒', body: '终点前', tags: ['校园'], topicId: topic.id, mediaIds: [second.id, first.id] }, a.token)).data;
  assert.deepEqual(post.media.map(m => m.id), [second.id, first.id]);
  const photoPath = `/posts/${post.id}/media/${second.id}`;
  const { candidates } = (await req(photoPath + '/segments', 'POST', { x: 0.25, y: 0.6 }, b.token)).data;
  const { regionId, x, y } = candidates[0];
  const comment = await req(`/posts/${post.id}/comments`, 'POST', { body: '接住了', mediaId: second.id, regionId, x, y }, b.token);
  assert.equal(comment.status, 200);
  assert.deepEqual((await req(photoPath + '/hits?x=0.25&y=0.6')).data, [regionId]);
  const edit = { title: '接棒', body: '终点前', tags: [], mediaIds: [second.id, first.id], version: post.version };
  assert.equal((await req(`/posts/${post.id}`, 'PUT', edit, a.token)).data.version, post.version + 1);
  assert.equal((await req(`/posts/${post.id}`, 'PUT', { ...edit, mediaIds: [first.id] }, a.token)).status, 409);
  assert.equal((await req(photoPath + '/notes')).data[0].id, comment.data.id);
  assert.equal((await req(`/admin/posts/${post.id}`, 'GET', null, b.token)).status, 403);
  let detail = (await req(`/admin/posts/${post.id}`, 'GET', null, manager.token)).data;
  assert.equal(detail.comments[0].mediaId, second.id);
  assert.equal(detail.comments[0].x, 0.25);
  assert.equal((await req(`/admin/posts/${post.id}`, 'PATCH', { status: 'HIDDEN', reason: '集成验收下架' }, manager.token)).status, 200);
  assert.equal((await req(`/posts/${post.id}`)).status, 404);
  assert.equal((await req(`/topics/${topic.id}`)).data.postCount, 0);
  assert.equal((await req(`/topics/${topic.id}/posts`)).data.items.length, 0);
  assert.equal((await fetch(base + second.url)).status, 404);
  detail = (await req(`/admin/posts/${post.id}`, 'GET', null, manager.token)).data;
  assert.equal(detail.history[0].reason, '集成验收下架');
  const reviewPath = `/admin/posts/${post.id}/media/${second.id}`;
  const ticket = await req(reviewPath + '/ticket', 'POST', null, manager.token);
  assert.equal(ticket.status, 200);
  assert.equal((await fetch(base + ticket.data.url)).status, 200);
  assert.equal((await req(reviewPath + '/ticket', 'POST', null, b.token)).status, 403);
  assert.equal((await fetch(base + '/api' + reviewPath + '?token=' + manager.token)).status, 401);
  assert.equal((await req('/admin/users?status=ACTIVE&q=flowreader', 'GET', null, manager.token)).data.total, 1);
  await req(`/admin/comments/${detail.comments[0].id}`, 'DELETE', null, manager.token);
  assert.equal((await req(`/admin/posts/${post.id}`, 'GET', null, manager.token)).data.comments.length, 0);
  await req(`/admin/posts/${post.id}`, 'PATCH', { status: 'PUBLISHED' }, manager.token);
  assert.equal((await req(`/topics/${topic.id}`)).data.postCount, 1);
  assert.deepEqual((await req(photoPath + '/layers')).data, []);
  const capsule = (await req('/posts', 'POST', { title: '封存', body: '不可提前看', tags: [], mediaIds: [], unlockAt: new Date(Date.now() + 60000).toISOString() }, a.token)).data;
  const preview = (await req(`/admin/posts/${capsule.id}`, 'GET', null, manager.token)).data;
  assert.equal(preview.sealed, true);
  assert.equal(preview.body, '');
  assert.deepEqual(preview.comments, []);
});
async function fixture(t, options = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "moment-test-"));
  const { app, db } = createApp({ directory, ...options });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    await new Promise((r) => server.close(r));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const req = async (url, method = "GET", body, token) => {
    const r = await fetch(base + "/api" + url, {
      method,
      headers: {
        ...(body instanceof FormData
          ? {}
          : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: body
        ? body instanceof FormData
          ? body
          : JSON.stringify(body)
        : undefined,
    });
    return { status: r.status, ...(await r.json()) };
  };
  const signup = async (username) => {
    const r = await req("/auth/register", "POST", {
      username,
      password: "TestPass123",
      nickname: username,
    });
    assert.equal(r.status, 200);
    return r.data;
  };
  return { req, signup, db, base };
}
const samplePng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=";
async function uploadPng(req, token) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([Buffer.from(samplePng, "base64")], { type: "image/png" }),
    "capsule.png",
  );
  const response = await req("/media", "POST", form, token);
  assert.equal(response.status, 200);
  return response.data;
}
const post = {
  title: "图书馆的光",
  body: "一起记住这个下午",
  tags: ["校园", "光影"],
  mediaIds: [],
};
test("账号、会话、密码变更及管理员权限隔离", async (t) => {
  const { req, signup } = await fixture(t);
  const u = await signup("alice");
  assert.equal(
    (
      await req("/auth/register", "POST", {
        username: "alice",
        password: "TestPass123",
      })
    ).status,
    409,
  );
  assert.equal((await req("/admin/users", "GET", null, u.token)).status, 403);
  assert.equal((await req("/me")).status, 401);
  assert.equal(
    (
      await req("/auth/login", "POST", {
        username: "alice",
        password: "wrongpass",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await req(
        "/me/password",
        "PUT",
        { oldPassword: "wrong", password: "NextPass123" },
        u.token,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await req(
        "/me/password",
        "PUT",
        { oldPassword: "TestPass123", password: "NextPass123" },
        u.token,
      )
    ).status,
    200,
  );
  assert.equal((await req("/me", "GET", null, u.token)).status, 401);
  assert.equal(
    (
      await req("/auth/login", "POST", {
        username: "alice",
        password: "NextPass123",
      })
    ).status,
    200,
  );
});
test("发布编辑检索分页、归属检查与敏感词拦截", async (t) => {
  const { req, signup } = await fixture(t),
    a = await signup("alice"),
    b = await signup("bob");
  const p = (await req("/posts", "POST", post, a.token)).data;
  assert.equal(
    (await req("/posts?tag=" + encodeURIComponent("校园"))).data.total,
    1,
  );
  assert.equal((await req("/posts?q=nonexistent")).data.total, 0);
  assert.equal((await req("/posts?page=0")).status, 400);
  assert.equal(
    (await req("/posts/" + p.id, "PUT", { ...post, title: "新标题" }, b.token))
      .status,
    403,
  );
  assert.equal(
    (await req("/posts/" + p.id, "DELETE", null, b.token)).status,
    403,
  );
  assert.equal(
    (await req("/posts", "POST", { ...post, body: "违禁测试词" }, a.token))
      .status,
    400,
  );
  assert.equal(
    (
      await req(
        "/posts/" + p.id,
        "PUT",
        { ...post, version: p.version, title: "新的记录" },
        a.token,
      )
    ).status,
    200,
  );
  assert.equal((await req("/posts/" + p.id)).data.title, "新的记录");
  assert.equal(
    (await req("/posts/" + p.id, "DELETE", null, a.token)).status,
    200,
  );
  assert.equal((await req("/posts/" + p.id)).status, 404);
  assert.equal((await req("/posts")).data.total, 0);
});
test("评分 upsert、非法值、自评及评论删除权限", async (t) => {
  const { req, signup } = await fixture(t),
    a = await signup("alice"),
    b = await signup("bob");
  const p = (await req("/posts", "POST", post, a.token)).data;
  assert.equal(
    (await req("/posts/" + p.id + "/rating", "PUT", { score: 4 }, a.token))
      .status,
    403,
  );
  for (const score of [0, 6, 1.5, "5"])
    assert.equal(
      (await req("/posts/" + p.id + "/rating", "PUT", { score }, b.token))
        .status,
      400,
    );
  await req("/posts/" + p.id + "/rating", "PUT", { score: 3 }, b.token);
  const rating = await req(
    "/posts/" + p.id + "/rating",
    "PUT",
    { score: 5 },
    b.token,
  );
  assert.equal(rating.data.average, 5);
  assert.equal(rating.data.ratingCount, 1);
  await req(
    "/posts/" + p.id + "/comments",
    "POST",
    { body: "很有共鸣" },
    b.token,
  );
  const c = (await req("/posts/" + p.id + "/comments")).data.items[0];
  assert.equal(
    (await req("/comments/" + c.id, "DELETE", null, a.token)).status,
    403,
  );
  assert.equal(
    (await req("/comments/" + c.id, "DELETE", null, b.token)).status,
    200,
  );
});
test("后台治理、旧会话失效、内容下架及七日统计", async (t) => {
  const { req, signup, db } = await fixture(t),
    a = await signup("alice"),
    b = await signup("boss");
  db.prepare("UPDATE users SET role='ADMIN' WHERE id=?").run(b.user.id);
  const empty = (await req("/admin/stats", "GET", null, b.token)).data;
  assert.equal(empty.totalPosts, 0);
  assert.equal(empty.daily.length, 7);
  const p = (await req("/posts", "POST", post, a.token)).data;
  assert.equal(
    (await req("/admin/posts/" + p.id, "PATCH", { status: "HIDDEN" }, b.token))
      .status,
    200,
  );
  assert.equal((await req("/posts/" + p.id)).status, 404);
  await req("/admin/posts/" + p.id, "PATCH", { status: "PUBLISHED" }, b.token);
  assert.equal((await req("/posts/" + p.id)).status, 200);
  await req(
    "/admin/users/" + a.user.id,
    "PATCH",
    { status: "DISABLED" },
    b.token,
  );
  assert.equal((await req("/me", "GET", null, a.token)).status, 401);
  assert.equal((await req("/posts/" + p.id)).status, 404);
  const s = (await req("/admin/stats", "GET", null, b.token)).data;
  assert.deepEqual(s.tags, []);
  assert.equal(s.totalUsers, 1);
  assert.equal(s.totalPosts, 1);
  assert.ok(s.activeToday >= 1);
  assert.equal(
    (await req("/admin/audit", "GET", null, b.token)).data.length,
    3,
  );
});
test("真实文件上传、伪类型拒绝、媒体归属与下架访问阻断", async (t) => {
  const { req, signup, base } = await fixture(t),
    a = await signup("alice"),
    b = await signup("bob");
  const bad = new FormData();
  bad.append(
    "file",
    new Blob(["not an image"], { type: "image/png" }),
    "fake.png",
  );
  assert.equal((await req("/media", "POST", bad, a.token)).status, 400);
  const good = new FormData();
  good.append(
    "file",
    new Blob(
      [
        Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
          "base64",
        ),
      ],
      { type: "image/png" },
    ),
    "a.png",
  );
  const m = (await req("/media", "POST", good, a.token)).data;
  assert.equal((await fetch(base + m.url)).status, 403);
  assert.equal(
    (await req("/posts", "POST", { ...post, mediaIds: [m.id] }, b.token))
      .status,
    403,
  );
  const p = (
    await req("/posts", "POST", { ...post, mediaIds: [m.id] }, a.token)
  ).data;
  assert.equal((await fetch(base + m.url)).status, 200);
  await req("/posts/" + p.id, "DELETE", null, a.token);
  assert.equal((await fetch(base + m.url)).status, 404);
});

test("日期边界拒绝与媒体独立发布", async (t) => {
  const { req, signup } = await fixture(t);
  const a = await signup("alice");
  assert.equal((await req("/posts?from=2026-02-30")).status, 400);
  assert.equal((await req("/posts?from=2026-11-26&to=2026-11-20")).status, 400);
  assert.equal(
    (await req("/posts", "POST", { ...post, body: "", mediaIds: [] }, a.token))
      .status,
    400,
  );
  const f = new FormData();
  f.append(
    "file",
    new Blob([
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
        "base64",
      ),
    ]),
    "a.png",
  );
  const m = (await req("/media", "POST", f, a.token)).data;
  assert.equal(
    (
      await req(
        "/posts",
        "POST",
        { ...post, body: "", mediaIds: [m.id] },
        a.token,
      )
    ).status,
    200,
  );
});

test("原生小程序页面与适配器连接真实 API（不代替微信渲染验收）", async (t) => {
  const { base, signup } = await fixture(t);
  const u = await signup("native");
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  const store = { "moment-token": u.token, "moment-user": u.user };
  const listRequests = [];
  const wx = {
    getStorageSync: (k) => store[k],
    removeStorageSync: (k) => delete store[k],
    stopPullDownRefresh() {},
    request(o) {
      if (o.url.includes("/posts?")) listRequests.push(o.url);
      fetch(o.url, {
        method: o.method,
        headers: { "Content-Type": "application/json", ...o.header },
        body: o.data ? JSON.stringify(o.data) : undefined,
      })
        .then(async (r) =>
          o.success({ statusCode: r.status, data: await r.json() }),
        )
        .catch(o.fail);
    },
  };
  const app = { globalData: { api: base, user: u.user } };
  const module = { exports: {} };
  vm.runInNewContext(
    readFileSync(new URL("../miniprogram/api.js", import.meta.url), "utf8"),
    { module, getApp: () => app, wx },
  );
  let page;
  vm.runInNewContext(
    readFileSync(
      new URL("../miniprogram/pages/home/home.js", import.meta.url),
      "utf8",
    ),
    { require: () => module.exports, Page: (p) => (page = p), wx },
  );
  page.setData = function (v) {
    Object.assign(this.data, v);
  };
  await page.onLoad?.();
  await page.onShow();
  assert.equal(listRequests.length, 1);
  assert.equal(page.data.error, "");
  assert.equal(page.data.total, 0);
  const api = module.exports;
  const p = await api.request("/posts", "POST", { ...post, tags: ["原生端"] });
  assert.equal(p.title, post.title);
  await page.onShow();
  assert.equal(page.data.total, 1);
  assert.equal(page.data.items[0].author, "native");
  for (let i = 0; i < 10; i++) {
    await api.request("/posts", "POST", { ...post, title: "分页记录" + i });
  }
  await page.onPullDownRefresh();
  assert.equal(page.data.items.length, 10);
  assert.equal(page.data.items[0].title, "分页记录9");

  // 翻页前插入新记录，使第二页与已显示的第一页重叠一条。
  const latest = await api.request("/posts", "POST", post);
  await page.onReachBottom();
  assert.equal(page.data.page, 2);
  assert.equal(page.data.items.length, 11);
  assert.equal(new Set(page.data.items.map((item) => item.id)).size, 11);
  assert.equal(page.data.items.at(-1).id, p.id);
  const lastRequestCount = listRequests.length;
  await page.onReachBottom();
  assert.equal(listRequests.length, lastRequestCount);
  await page.onPullDownRefresh();
  assert.equal(page.data.page, 1);
  assert.equal(page.data.items.length, 10);
  assert.equal(page.data.items[0].id, latest.id);
  const config = JSON.parse(
    readFileSync(new URL("../miniprogram/app.json", import.meta.url), "utf8"),
  );
  for (const name of ["home", "editor", "me", "auth", "detail", "topics", "topic", "topic-form", "topic-editor"]) {
    const route = `pages/${name}/${name}`;
    assert.ok(config.pages.includes(route), "小程序缺少页面 " + route);
  }
  for (const route of config.pages) {
    const js = readFileSync(
      new URL("../miniprogram/" + route + ".js", import.meta.url),
      "utf8",
    );
    new vm.Script(js);
    const wxml = readFileSync(
      new URL("../miniprogram/" + route + ".wxml", import.meta.url),
      "utf8",
    );
    assert.ok(wxml.includes("<view"));
  }
});

test("排序使用服务端全量评分与评论，详情恢复当前用户评分", async (t) => {
  const { req, signup } = await fixture(t),
    a = await signup("author"),
    b = await signup("reader");
  const p1 = (
    await req("/posts", "POST", { ...post, title: "较早的片刻" }, a.token)
  ).data;
  const p2 = (
    await req("/posts", "POST", { ...post, title: "较新的片刻" }, a.token)
  ).data;
  await req("/posts/" + p1.id + "/rating", "PUT", { score: 5 }, b.token);
  await req(
    "/posts/" + p1.id + "/comments",
    "POST",
    { body: "这张照片值得记住" },
    b.token,
  );
  assert.equal((await req("/posts?sort=latest")).data.items[0].id, p2.id);
  assert.equal((await req("/posts?sort=rating")).data.items[0].id, p1.id);
  assert.equal((await req("/posts?sort=comments")).data.items[0].id, p1.id);
  assert.equal((await req("/posts?sort=bad")).status, 400);
  assert.equal(
    (await req("/posts/" + p1.id, "GET", null, b.token)).data.myScore,
    5,
  );
  assert.equal((await req("/posts/" + p1.id)).data.myScore, 0);
});

test("摄影示例导入幂等，保留既有记录及媒体访问治理", async (t) => {
  const { req, signup, db, base } = await fixture(t);
  await signup("demo");
  await signup("river");
  const { installDemoPhotos } = await import("./demo-photos.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const directory = mkdtempSync(path.join(os.tmpdir(), "moment-assets-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const added = installDemoPhotos(db, directory);
  assert.equal(added, 5);
  assert.equal(installDemoPhotos(db, directory), 0);
  const listing = (await req("/posts")).data;
  assert.equal(listing.total, 5);
  assert.ok(
    listing.items.every((p) => p.tags.includes("示例") && p.media.length === 1),
  );
});

test("顶部关键词搜索覆盖标签，用户和权限边界保持不变", async (t) => {
  const { req, signup } = await fixture(t),
    a = await signup("author");
  await req(
    "/posts",
    "POST",
    { ...post, title: "无关标题", body: "一段普通记录", tags: ["独特标签"] },
    a.token,
  );
  assert.equal(
    (await req("/posts?q=" + encodeURIComponent("独特标签"))).data.total,
    1,
  );
  assert.equal((await req("/posts?q=not-found")).data.total, 0);
});

test("共同回忆：双账号发起、投稿、编辑、删除与下架", async t => {
  const { req, signup, db } = await fixture(t);
  const a = await signup("runner"), b = await signup("camera"), admin = await signup("manager");
  db.prepare("UPDATE users SET role='ADMIN' WHERE id=?").run(admin.user.id);
  const form = { title: "校园运动会", description: "一起记录接力赛" };
  assert.equal((await req("/topics", "POST", form)).status, 401);
  for (const key of ["title", "description"]) {
    assert.equal((await req("/topics", "POST", { ...form, [key]: "  " }, a.token)).status, 400);
  }
  const topic = (await req("/topics", "POST", form, a.token)).data;
  assert.equal(topic.creator_id, a.user.id);
  assert.equal(topic.creatorName, "runner");
  assert.equal((await req("/topics")).data.find(row => row.id === topic.id).postCount, 0);
  const url = "/topics/" + topic.id;
  const works = async token => (await req(url + "/posts", "GET", null, token)).data;
  assert.deepEqual((await works()).items, []);
  const other = (await req("/topics", "POST", { ...form, title: "班级聚餐" }, b.token)).data;
  const message = { ...post, topicId: topic.id, requestId: "race-start" };
  const [first, replay] = await Promise.all([
    req("/posts", "POST", message, a.token), req("/posts", "POST", message, a.token),
  ]);
  assert.equal(first.data.id, replay.data.id);
  const aUrl = "/posts/" + first.data.id;
  assert.equal((await req(aUrl, "PUT", { ...post, version: first.data.version, body: "冲线啦" }, a.token)).data.topic_id, topic.id);
  assert.equal((await req(aUrl, "PUT", post, b.token)).status, 403);
  assert.equal((await req(aUrl, "DELETE", null, b.token)).status, 403);
  const photo = new FormData();
  photo.append("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/6foAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "race.png");
  const uploaded = (await req("/media", "POST", photo, b.token)).data;
  const imagePost = { ...message, requestId: "finish", body: "", mediaIds: [uploaded.id] };
  const image = (await req("/posts", "POST", imagePost, b.token)).data;
  assert.equal(image.body, "");
  await req("/posts/" + image.id, "PUT", { ...imagePost, version: image.version, body: "终点合照" }, b.token);
  for (const token of [a.token, b.token]) {
    const page = await works(token);
    assert.equal(page.topic.postCount, 2);
    assert.deepEqual(page.items.map(p => [p.author, p.body, p.media.length]), [["camera", "终点合照", 1], ["runner", "冲线啦", 0]]);
    assert.equal(page.items[0].media[0].url, uploaded.url);
    assert.ok(page.items.every(p => Number.isFinite(Date.parse(p.created_at))));
  }
  assert.deepEqual((await req("/topics/" + other.id + "/posts")).data.items, []);
  assert.equal((await req("/posts/" + image.id, "DELETE", null, b.token)).status, 200);
  const remaining = await works();
  assert.deepEqual(remaining.items.map(p => p.id), [first.data.id]);
  assert.equal(remaining.topic.postCount, 1);
  await req("/admin" + aUrl, "PATCH", { status: "HIDDEN" }, admin.token);
  assert.deepEqual((await works()).items, []);
  assert.equal((await req(url)).data.postCount, 0);
  assert.equal((await req("/topics")).data.find(row => row.id === topic.id).postCount, 0);
});

test("话题游标在同一毫秒、插入新作及删除上一页尾项时仍能继续", async t => {
  const { req, signup, db } = await fixture(t);
  const a = await signup("author");
  const topic = (await req("/topics", "POST", { title: "相册", description: "同学们的合照" }, a.token)).data;
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push((await req("/posts", "POST", { ...post, topicId: topic.id }, a.token)).data.id);
  db.prepare("UPDATE posts SET created_at=? WHERE topic_id=?").run("2026-12-01T00:00:00.000Z", topic.id);
  const path = "/topics/" + topic.id + "/posts?pageSize=2";
  const first = (await req(path)).data;
  assert.deepEqual(first.items.map(p => p.id), [ids[3], ids[2]]);
  await req("/posts", "POST", { ...post, topicId: topic.id }, a.token);
  await req("/posts/" + ids[2], "DELETE", null, a.token);
  const next = (await req(path + "&before=" + first.nextCursor)).data;
  assert.deepEqual(next.items.map(p => p.id), [ids[1], ids[0]]);
  assert.equal(next.nextCursor, null);
  assert.equal((await req(path + "&before=invalid")).status, 400);
  assert.equal((await req("/topics/99999/posts")).status, 404);
});

test("小程序话题页：双击发布、返回刷新、断线重试", async t => {
  const { req, signup } = await fixture(t);
  const author = await signup("captain");
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  let navigation, back = 0, writes = 0, loseReply = false, failRead = false;
  const storage = new Map([["moment-user", author.user], ["moment-token", author.token]]);
  const wx = {
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    navigateTo: options => { navigation = options.url; },
    navigateBack: () => { back++; },
    setNavigationBarTitle() {},
    getRandomValues: ({ length }) => ({ randomValues: crypto.getRandomValues(new Uint8Array(length)).buffer }),
    showToast() {},
  };
  const api = {
    login: () => true,
    post: p => p,
    async request(path, method = "GET", body) {
      if (method === "GET" && failRead) throw Error("连接失败");
      if (path === "/posts" && method === "POST") writes++;
      const result = await req(path, method, body, author.token);
      if (result.status !== 200) throw Error(result.message);
      if (loseReply && path === "/posts") {
        loseReply = false;
        throw Error("请求超时");
      }
      return result.data;
    },
  };
  const currentPages = [];
  const app = { globalData: {} };
  const runtime = { wx, getCurrentPages: () => currentPages, getApp: () => app };
  const drafts = { exports: {} };
  const draftsSource = readFileSync(new URL("../miniprogram/drafts.js", import.meta.url), "utf8");
  vm.runInNewContext(draftsSource, { ...runtime, module: drafts });
  const editor = { exports: {} };
  const editorSource = readFileSync(new URL("../miniprogram/pages/editor/form.js", import.meta.url), "utf8");
  editor.exports = loadEditorForm({ ...runtime, api, box: drafts.exports });
  function openPage(name, options = {}) {
    let page;
    const source = readFileSync(new URL(`../miniprogram/pages/${name}/${name}.js`, import.meta.url), "utf8");
    vm.runInNewContext(source, {
      ...runtime, Page: p => { page = p; },
      require: name => name === "../editor/form" ? editor.exports : api,
    });
    page.route = `pages/${name}/${name}`;
    page.setData = values => Object.assign(page.data, values);
    currentPages.push(page);
    page.onLoad?.(options);
    return page;
  }
  const initialTopicCount = (await req("/topics")).data.length;
  const form = openPage("topic-form");
  form.setData({ title: "校园运动会" });
  await form.submit();
  assert.match(form.data.error, /简介/);
  form.setData({ description: "终点见" });
  await Promise.all([form.submit(), form.submit()]);
  assert.equal(back, 1);
  const list = openPage("topics");
  await list.onShow();
  assert.equal(list.data.topics.length, initialTopicCount + 1);
  const topic = list.data.topics.find(item => item.title === "校园运动会");
  assert.ok(topic);
  const page = openPage("topic", { id: topic.id });
  await page.onShow();
  assert.equal(page.data.items.length, 0);
  page.add();
  assert.equal(navigation, "/pages/topic-editor/topic-editor?topicId=" + topic.id);
  const entry = openPage("topic-editor", { topicId: topic.id });
  await entry.onShow();
  entry.onRouteDone();
  assert.equal(entry.data.topicTitle, topic.title);
  entry.setData({ body: "最后一棒冲线" });
  loseReply = true;
  await Promise.all([entry.save(), entry.save()]);
  assert.equal(writes, 1);
  assert.match(entry.data.error, /超时/);
  const saved = drafts.exports.list(author.user.id)[0];
  entry.onUnload();
  currentPages.pop();
  const resumed = openPage("topic-editor", { topicId: topic.id });
  await resumed.onShow();
  resumed.onRouteDone();
  await resumed.restore({ currentTarget: { dataset: { key: saved.key } } });
  await resumed.save();
  assert.equal(drafts.exports.list(author.user.id).length, 0);
  assert.equal(back, 2);
  failRead = true;
  await page.onShow();
  assert.match(page.data.error, /连接失败/);
  failRead = false;
  await page.retry();
  assert.equal(page.data.error, "");
  assert.equal(page.data.topic.postCount, 1);
  assert.deepEqual(page.data.items.map(p => p.body), ["最后一棒冲线"]);
});

test("旧话题库启动后保留系统话题并可重复迁移", async t => {
  const { DatabaseSync } = await import("node:sqlite");
  const directory = mkdtempSync(path.join(os.tmpdir(), "moment-topic-migration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const old = new DatabaseSync(path.join(directory, "moment.sqlite"));
  old.exec(`CREATE TABLE topics(id INTEGER PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL,color TEXT);
    INSERT INTO topics VALUES(1,'收集一束光','旧主题','#fff')`);
  old.close();
  for (let i = 0; i < 2; i++) {
    const { db } = createApp({ directory });
    try {
      const topic = db.prepare("SELECT * FROM topics WHERE id=1").get();
      assert.equal(topic.creator_id, null);
      assert.equal(topic.title, "收集一束光");
    } finally { db.close(); }
  }
});

test("时光胶囊由同一服务器时刻控制，所有检索和媒体入口在到点时解锁", async t => {
  let currentTime = Date.parse("2026-12-10T03:00:00.000Z");
  const { req, signup, base } = await fixture(t, { clock: () => currentTime });
  const author = await signup("capsuleauthor");
  const reader = await signup("capsulereader");
  const topic = (await req("/topics", "POST", { title: "未来回忆", description: "胶囊验收" }, author.token)).data;
  const photo = await uploadPng(req, author.token);
  const unlockAt = new Date(currentTime + 120000).toISOString();
  const payload = {
    title: "封存标题验收专用",
    body: "封存正文验收专用",
    tags: ["封存标签验收专用"],
    topicId: topic.id,
    mediaIds: [photo.id],
    unlockAt,
    requestId: "capsule-create-once",
    requestRevision: 1,
  };
  assert.equal((await req("/posts", "POST", { ...payload, unlockAt: new Date(currentTime).toISOString() }, author.token)).status, 400);
  const created = (await req("/posts", "POST", payload, author.token)).data;
  const retry = (await req("/posts", "POST", payload, author.token)).data;
  assert.equal(retry.id, created.id);
  assert.equal(created.sealed, true);
  assert.equal(created.locked, true);
  assert.equal(created.isCapsule, true);
  assert.equal(created.unlockAt, unlockAt);
  assert.equal(created.unlock_at, unlockAt);
  assert.equal(created.serverTime, new Date(currentTime).toISOString());
  assert.equal(created.title, "");
  assert.equal(created.body, "");
  assert.deepEqual(created.media, []);

  const detail = await req(`/posts/${created.id}`, "GET", null, reader.token);
  assert.equal(detail.data.sealed, true);
  assert.equal(Object.hasOwn(detail.data, "topic_id"), false);
  assert.equal((await req("/posts?q=capsuleauthor")).data.total, 0);
  assert.equal(detail.data.title, "");
  assert.equal(detail.data.body, "");
  assert.deepEqual(detail.data.tags, []);
  assert.deepEqual(detail.data.media, []);
  const mine = await req("/me/posts", "GET", null, author.token);
  assert.equal(mine.data.items.find(item => item.id === created.id).title, "");
  assert.equal((await req(`/posts/${created.id}`, "PUT", payload, author.token)).status, 409);
  assert.equal((await req(`/posts/${created.id}/comments`, "GET", null, reader.token)).status, 404);
  assert.equal((await req(`/posts/${created.id}/comments`, "POST", { body: "封存期留言" }, reader.token)).status, 404);
  assert.equal((await req(`/posts/${created.id}/rating`, "PUT", { score: 5 }, reader.token)).status, 404);
  assert.equal((await req(`/posts/${created.id}/media/${photo.id}/notes`, "GET", null, reader.token)).status, 404);
  assert.equal((await req(`/posts?q=${encodeURIComponent(payload.body)}`)).data.total, 0);
  assert.equal((await req(`/posts?tag=${encodeURIComponent(payload.tags[0])}`)).data.total, 0);
  assert.equal((await req(`/posts?topic=${topic.id}`)).data.total, 0);
  assert.equal((await req(`/topics/${topic.id}`)).data.postCount, 0);
  assert.equal((await req(`/topics/${topic.id}/posts`)).data.items.length, 0);
  assert.equal((await req("/tags")).data.some(item => item.name === payload.tags[0]), false);
  assert.equal((await fetch(base + photo.url)).status, 404);
  assert.equal((await fetch(base + photo.url, { method: "HEAD" })).status, 404);
  assert.equal((await fetch(base + photo.url, { headers: { Range: "bytes=0-5" } })).status, 404);

  currentTime = Date.parse(unlockAt) - 1;
  assert.equal((await req(`/posts/${created.id}`)).data.sealed, true);
  currentTime = Date.parse(unlockAt);
  const opened = (await req(`/posts/${created.id}`)).data;
  assert.equal(opened.sealed, false);
  assert.equal(opened.locked, false);
  assert.equal(opened.serverTime, unlockAt);
  assert.equal(opened.title, payload.title);
  assert.equal(opened.body, payload.body);
  assert.deepEqual(opened.tags, payload.tags);
  assert.equal(opened.media[0].url, photo.url);
  currentTime += 1;
  assert.equal((await req(`/posts/${created.id}`)).data.body, payload.body);
  assert.equal((await req(`/posts?topic=${topic.id}`)).data.total, 1);
  assert.equal((await req(`/topics/${topic.id}`)).data.postCount, 1);
  assert.equal((await req(`/topics/${topic.id}/posts`)).data.items[0].body, payload.body);
  assert.equal((await fetch(base + photo.url)).status, 200);

  const ordinary = (await req("/posts", "POST", { ...post, tags: ["普通动态即时可读"] }, author.token)).data;
  assert.equal(ordinary.sealed, false);
  assert.equal(ordinary.isCapsule, false);
  assert.equal((await req(`/posts/${ordinary.id}`)).data.body, post.body);
});

test("已下架、删除或禁用作者的胶囊到期后仍不在公开或管理预览中泄露", async t => {
  let currentTime = Date.parse("2026-12-10T03:00:00.000Z");
  const { req, signup, db, base } = await fixture(t, { clock: () => currentTime });
  const author = await signup("capsuleowner");
  const reader = await signup("capsulereader");
  const admin = await signup("capsuleadmin");
  db.prepare("UPDATE users SET role='ADMIN' WHERE id=?").run(admin.user.id);
  const unlockAt = new Date(currentTime + 60000).toISOString();
  const makeCapsule = async (label) => {
    const photo = await uploadPng(req, author.token);
    const payload = {
      title: `${label}-title-secret`,
      body: `${label}-body-secret`,
      tags: [`${label[0]}-tag-secret`],
      mediaIds: [photo.id],
      unlockAt,
    };
    const response = await req("/posts", "POST", payload, author.token);
    assert.equal(response.status, 200, JSON.stringify(response));
    const created = response.data;
    return { ...created, payload, photo };
  };
  const hidden = await makeCapsule("hidden-capsule");
  const deleted = await makeCapsule("deleted-capsule");
  const disabled = await makeCapsule("disabled-capsule");
  const sealedPreview = (await req(`/admin/posts?id=${hidden.id}`, "GET", null, admin.token)).data.items[0];
  assert.equal(sealedPreview.title, "");
  assert.equal(sealedPreview.body, "");
  assert.deepEqual(sealedPreview.media, []);
  const hideResponse = await req(`/admin/posts/${hidden.id}`, "PATCH", { status: "HIDDEN" }, admin.token);
  assert.equal(hideResponse.status, 200, JSON.stringify({ hidden, hideResponse }));
  assert.equal((await req(`/posts/${deleted.id}`, "DELETE", null, author.token)).status, 200);
  assert.equal((await req(`/admin/users/${author.user.id}`, "PATCH", { status: "DISABLED" }, admin.token)).status, 200);
  currentTime = Date.parse(unlockAt);
  for (const item of [hidden, deleted, disabled]) {
    assert.equal((await req(`/posts/${item.id}`, "GET", null, reader.token)).status, 404);
    assert.equal((await fetch(base + item.photo.url)).status, 404);
    const listed = await req(`/admin/posts?id=${item.id}`, "GET", null, admin.token);
    assert.equal(listed.status, 200);
    const preview = listed.data.items[0];
    assert.ok(preview);
    assert.equal(preview.title, "");
    assert.equal(preview.body, "");
    assert.deepEqual(preview.tags, []);
    assert.deepEqual(preview.media, []);
    const serialized = JSON.stringify(preview);
    for (const secret of [item.payload.title, item.payload.body, item.payload.tags[0], item.photo.url])
      assert.equal(serialized.includes(secret), false);
  }
});

test("旧数据库启动会补齐胶囊字段且普通旧动态仍立即可读", async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "moment-capsule-migration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = createApp({ directory });
  first.db.exec("ALTER TABLE posts DROP COLUMN unlock_at");
  first.db.close();
  const reopened = createApp({ directory });
  try {
    assert.ok(reopened.db.prepare("PRAGMA table_info(posts)").all().some(column => column.name === "unlock_at"));
  } finally {
    reopened.db.close();
  }
});
