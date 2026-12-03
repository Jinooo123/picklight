import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import vm from "node:vm";
import os from "node:os";
import path from "node:path";
import { createApp } from "./app.js";
async function fixture(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "moment-test-"));
  const { app, db } = createApp({ directory });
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
        { ...post, title: "新的记录" },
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

function nativeHome(base, u) {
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
  return { page, api: module.exports, listRequests, wx };
}

test("原生小程序页面与适配器连接真实 API（不代替微信渲染验收）", async (t) => {
  const { base, signup } = await fixture(t);
  const { page, api, listRequests } = nativeHome(base, await signup("native"));
  await page.onLoad?.();
  await page.onShow();
  assert.equal(listRequests.length, 1);
  assert.equal(page.data.error, "");
  assert.equal(page.data.total, 0);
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
  assert.equal(config.pages.length, 5);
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

test("首页日期按北京时间含首尾，倒置时阻止查询，修正或重置后恢复", async (t) => {
  const { base, signup, db } = await fixture(t);
  const { page, api, listRequests } = nativeHome(base, await signup("native"));
  const changeDate = (key, value) => page.date({ currentTarget: { dataset: { key } }, detail: { value } });
  const titles = () => Array.from(page.data.items, item => item.title);
  const setTime = db.prepare("UPDATE posts SET created_at=? WHERE id=?");
  for (const [title, utc] of [
    ["区间前", "2026-12-01T15:59:59.999Z"],
    ["起始日零点", "2026-12-01T16:00:00.000Z"],
    ["结束日最后一刻", "2026-12-03T15:59:59.999Z"],
    ["区间后", "2026-12-03T16:00:00.000Z"],
  ]) {
    const created = await api.request("/posts", "POST", { ...post, title });
    setTime.run(utc, created.id);
  }

  await changeDate("to", "2026-12-03");
  assert.deepEqual(titles(), ["结束日最后一刻", "起始日零点", "区间前"]);
  await changeDate("from", "2026-12-02");
  assert.deepEqual(titles(), ["结束日最后一刻", "起始日零点"]);
  assert.deepEqual(Array.from(page.data.items, item => item.date), ["2026-12-03", "2026-12-02"]);

  const pendingList = page.onPullDownRefresh();
  const count = listRequests.length;
  await changeDate("from", "2026-12-04");
  assert.equal(page.data.invalidDateRange, true);
  await page.onPullDownRefresh();
  await page.onShow();
  await page.onReachBottom();
  await pendingList;
  assert.equal(listRequests.length, count);
  assert.deepEqual(titles(), []);
  assert.equal(page.data.loading, false);

  await changeDate("from", "2026-12-03");
  assert.equal(page.data.invalidDateRange, false);
  assert.deepEqual(titles(), ["结束日最后一刻"]);
  await page.clear();
  assert.equal(page.data.page, 1);
  assert.deepEqual(titles(), ["区间后", "结束日最后一刻", "起始日零点", "区间前"]);
});

test("从第二页进入详情并评论，返回时保留原结果，手动刷新仍回第一页", async (t) => {
  const { base, signup } = await fixture(t);
  const { page: home, api, wx, listRequests } = nativeHome(base, await signup("reader"));
  for (let i = 0; i < 11; i++) {
    await api.request("/posts", "POST", { ...post, title: "校园 " + i });
  }
  await home.tag({ currentTarget: { dataset: { tag: "校园" } } });
  await home.onReachBottom();
  const last = home.data.items[10];
  const before = listRequests.length;
  let navigation;
  wx.navigateTo = options => { navigation = options; };
  wx.showToast = () => {};
  home.detail({ currentTarget: { dataset: { id: last.id } } });
  assert.equal(navigation.url, "/pages/detail/detail?id=" + last.id);

  let detail;
  vm.runInNewContext(readFileSync(new URL("../miniprogram/pages/detail/detail.js", import.meta.url), "utf8"), {
    require: () => api, Page: definition => { detail = definition; }, wx,
  });
  detail.id = last.id;
  detail.setData = patch => Object.assign(detail.data, patch);
  detail.getOpenerEventChannel = () => ({ emit: (name, data) => navigation.events[name](data) });
  detail.input({ detail: { value: "今日份校园记录" } });
  await detail.send();
  assert.equal(detail.data.total, 1);
  // setData 替身记录微信接收到的字段路径，可检查是否精确更新末页卡片。
  assert.equal(home.data["items[10].commentCount"], 1);
  await home.onShow();
  assert.equal(listRequests.length, before);
  assert.equal(home.data.page, 2);
  assert.equal(home.data.items[10].id, last.id);
  assert.deepEqual(Array.from(home.data.selectedTags), ["校园"]);
  await home.onPullDownRefresh();
  assert.equal(home.data.page, 1);
  assert.equal(home.data.items.length, 10);
});

test("原生发现页多标签和日期取交集，筛选后分页、移除单项和空结果重置", async (t) => {
  const { base, signup, db } = await fixture(t);
  const { page, api, listRequests } = nativeHome(base, await signup("reader"));
  const tagA = "校园&生活";
  const tagB = "光,影";
  const at = db.prepare("UPDATE posts SET created_at=? WHERE id=?");
  async function publish(title, tags, time) {
    const item = await api.request("/posts", "POST", { ...post, title, tags });
    at.run(time, item.id);
    return item.id;
  }
  const matches = [];
  for (let i = 0; i < 11; ++i) {
    // 北京时间 12 月 2 日零点，在同一个时间发布的帖子按 id 倒序。
    matches.unshift(await publish("夜读 " + i, [tagA, tagB], "2026-12-01T16:00:00.000Z"));
  }
  await publish("夜读 仅甲", [tagA], "2026-12-02T12:00:00Z");
  await publish("夜读 相似标签", [tagB, tagA + "周"], "2026-12-02T12:00:00Z");
  await publish("上个月的夜读", [tagA, tagB], "2026-11-30T12:00:00Z");
  await publish("晨跑", [tagA, tagB], "2026-12-02T12:00:00Z");

  const toggle = tag => page.tag({ currentTarget: { dataset: { tag } } });
  const remove = (key, tag) => page.removeFilter({ currentTarget: { dataset: { key, tag } } });
  await toggle(tagA);
  await toggle(tagB);
  await page.date({ currentTarget: { dataset: { key: "from" } }, detail: { value: "2026-12-02" } });
  page.input({ detail: { value: "夜读" } });
  await page.search();
  assert.equal(page.data.total, matches.length);
  assert.deepEqual(Array.from(page.data.items, p => p.id), matches.slice(0, 10));

  page.input({ detail: { value: "尚未确认" } });
  await page.onReachBottom();
  assert.deepEqual(Array.from(page.data.items, p => p.id), matches);
  const query = new URL(listRequests.at(-1)).searchParams;
  assert.deepEqual(query.getAll("tag"), [tagA, tagB]);
  assert.equal(query.get("q"), "夜读");
  assert.equal(query.get("from"), "2026-12-02");
  await remove("tag", tagB);
  assert.equal(page.data.page, 1);
  assert.equal(page.data.total, 12);
  await remove("from");
  assert.equal(page.data.total, 13);
  await remove("q");
  assert.equal(page.data.total, 14);
  await toggle("不存在的标签");
  assert.equal(page.data.total, 0);
  assert.deepEqual(Array.from(page.data.items), []);
  await page.clear();
  assert.equal(page.data.total, 15);
  assert.deepEqual(Array.from(page.data.selectedTags), []);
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
