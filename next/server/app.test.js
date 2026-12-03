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
  assert.equal((await req("/posts?id=" + p.id + "&tag=校园")).data.items[0].id, p.id);
  assert.equal((await req("/posts?id=" + p.id + "&tag=不存在")).data.total, 0);
  assert.equal((await req("/posts?id=invalid")).status, 400);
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
test("统计表写入失败时，登录、发布、评分与评论仍返回已提交的业务结果", async (t) => {
  const { req, signup, db } = await fixture(t);
  const author = await signup("author");
  const log = t.mock.method(console, "error", () => {});
  db.exec(`CREATE TRIGGER reject_event BEFORE INSERT ON events
    BEGIN SELECT RAISE(ABORT, 'event unavailable'); END`);
  const reader = await signup("reader");
  assert.equal((await req("/me", "GET", null, reader.token)).data.id, reader.user.id);
  const published = await req("/posts", "POST", post, author.token);
  assert.equal(published.status, 200);
  const route = "/posts/" + published.data.id;
  assert.equal((await req(route + "/rating", "PUT", { score: 5 }, reader.token)).status, 200);
  assert.equal((await req(route + "/comments", "POST", { body: "一次回应" }, reader.token)).status, 200);
  const stored = (await req(route, "GET", null, reader.token)).data;
  assert.deepEqual([stored.myScore, stored.ratingCount, stored.commentCount], [5, 1, 1]);

  const failures = log.mock.calls.map(call => call.arguments[1]);
  assert.deepEqual(failures.map(f => f.action), ["LOGIN", "POST_CREATE", "RATING_UPSERT", "COMMENT_CREATE"]);
  assert.equal(new Set(failures.map(f => f.eventId)).size, 4);
  assert.ok(failures.every(f => f.eventId && f.code && Number.isInteger(f.sqliteCode)));
  assert.equal(db.prepare("SELECT count(*) AS n FROM events").get().n, 1);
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

function nativePage(name, api, wx, app) {
  let page;
  const file = new URL(`../miniprogram/pages/${name}/${name}.js`, import.meta.url);
  vm.runInNewContext(readFileSync(file, "utf8"), {
    require: () => api, getApp: () => app, wx, Page: definition => { page = definition; },
  });
  page.setData = patch => {
    for (const [key, value] of Object.entries(patch)) {
      const card = /^items\[(\d+)\]\.(\w+)$/.exec(key);
      if (card) page.data.items[Number(card[1])][card[2]] = value;
      else page.data[key] = value;
    }
  };
  return page;
}

function nativeHome(base, u) {
  const store = { "moment-token": u.token, "moment-user": u.user };
  const listRequests = [];
  const wx = {
    getStorageSync: (k) => store[k],
    setStorageSync: (k, v) => { store[k] = v; },
    removeStorageSync: (k) => delete store[k],
    stopPullDownRefresh() {},
    request(o) {
      const url = new URL(o.url);
      if (url.pathname === "/api/posts" && !url.searchParams.has("id")) listRequests.push(o.url);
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
  const api = module.exports;
  return { page: nativePage("home", api, wx, app), api, app, listRequests, wx };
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
    const pageConfig = new URL("../miniprogram/" + route + ".json", import.meta.url);
    assert.doesNotThrow(() => JSON.parse(readFileSync(pageConfig, "utf8")), route);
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

  const detail = nativePage("detail", api, wx);
  detail.id = last.id;
  detail.getOpenerEventChannel = () => ({ emit: (name, data) => navigation.events[name](data) });
  detail.input({ detail: { value: "今日份校园记录" } });
  await detail.send();
  assert.equal(detail.data.total, 1);
  assert.equal(home.data.items[10].commentCount, 1);
  await home.onShow();
  assert.equal(listRequests.length, before);
  assert.equal(home.data.page, 2);
  assert.equal(home.data.items[10].id, last.id);
  assert.deepEqual(Array.from(home.data.selectedTags), ["校园"]);
  await home.onPullDownRefresh();
  assert.equal(home.data.page, 1);
  assert.equal(home.data.items.length, 10);
});

test("详情切回前台显示作者的新内容，作者删除后收起正文和互动入口", async (t) => {
  const { base, signup, req } = await fixture(t);
  const author = await signup("author");
  const { data: item } = await req("/posts", "POST", post, author.token);
  const { api, wx, app } = nativeHome(base, {});
  const detail = nativePage("detail", api, wx, app);
  await detail.onLoad({ id: String(item.id) });
  await detail.onShow();
  assert.equal(detail.data.post.title, post.title);
  detail.input({ detail: { value: "未提交的回应" } });

  const path = "/posts/" + item.id;
  detail.onHide();
  assert.equal((await req(path, "PUT", { ...post, title: "作者的新标题" }, author.token)).status, 200);
  await detail.onShow();
  assert.equal(detail.data.post.title, "作者的新标题");
  detail.onHide();
  assert.equal((await req(path, "DELETE", null, author.token)).status, 200);
  await detail.onShow();
  assert.equal(detail.data.post, null);
  assert.match(detail.data.error, /不存在|下架/);
  assert.equal(detail.data.body, "未提交的回应");
});

test("游客登录回到第二页的详情，评分取消零写入，非法评论在发送前拦截", async (t) => {
  const { base, signup, req } = await fixture(t);
  const author = await signup("author");
  const reader = await signup("reader");
  for (let i = 0; i < 12; i++) {
    await req("/posts", "POST", { ...post, title: "校园 " + i }, author.token);
  }
  const { page: home, api, app, wx, listRequests } = nativeHome(base, {});
  const detail = nativePage("detail", api, wx, app);
  const auth = nativePage("auth", api, wx, app);
  const routes = ["home"];
  let detailEvents;
  wx.navigateTo = ({ url, events }) => {
    routes.push(url);
    if (url === "/pages/auth/auth") detail.onHide();
    if (events) detailEvents = events;
  };
  wx.navigateBack = () => { routes.pop(); };
  detail.getOpenerEventChannel = () => ({ emit: (name, data) => detailEvents[name](data) });
  const calls = [];
  const notices = [];
  wx.showToast = ({ title }) => notices.push(title);
  const request = wx.request;
  wx.request = options => {
    calls.push(options.method + " " + new URL(options.url).pathname);
    request(options);
  };
  await home.tag({ currentTarget: { dataset: { tag: "校园" } } });
  await home.onReachBottom();
  const card = home.data.items[11];
  home.detail({ currentTarget: { dataset: { id: card.id } } });
  const detailRoute = "/pages/detail/detail?id=" + card.id;
  assert.equal(routes.at(-1), detailRoute);
  await detail.onLoad({ id: String(card.id) });
  await detail.onShow();
  const star = n => detail.rate({ currentTarget: { dataset: { n } } });
  await star(3);
  assert.equal(routes.at(-1), "/pages/auth/auth");
  wx.navigateBack();
  await detail.onShow();
  assert.equal(routes.at(-1), detailRoute);
  await detail.send();
  assert.equal(routes.at(-1), "/pages/auth/auth");
  assert.equal(calls.filter(call => /^(PUT|POST) /.test(call)).length, 0);
  auth.setData({ username: "reader", password: "TestPass123" });
  await auth.submit();
  await detail.onShow();
  assert.equal(routes.at(-1), detailRoute);
  assert.equal(detail.data.userId, reader.user.id);

  let modalCount = 0;
  let confirm;
  wx.showModal = () => {
    modalCount++;
    return new Promise(resolve => { confirm = value => resolve({ confirm: value }); });
  };
  const writes = (method, endpoint) => calls.filter(call => call === method + " /api/posts/" + card.id + endpoint).length;
  const canceled = star(3);
  await star(4);
  confirm(false);
  await canceled;
  assert.equal(writes("PUT", "/rating"), 0);
  for (const score of [1, 5]) {
    const pending = star(score);
    await star(score);
    confirm(true);
    await pending;
    assert.equal(detail.data.post.average, score);
    assert.equal(detail.data.post.ratingCount, 1);
    assert.equal(card.average, score);
  }
  assert.equal(modalCount, 3);
  assert.equal(writes("PUT", "/rating"), 2);

  for (const body of ["", "  ", "字".repeat(501), "𠮷".repeat(501), "㍿".repeat(126)]) {
    detail.input({ detail: { value: body } });
    await detail.send();
    assert.equal(notices.at(-1), "请填写 1-500 字内容");
    assert.equal(detail.data.body, body);
    assert.equal((await req("/posts/" + card.id + "/comments", "POST", { body }, reader.token)).status, 400);
  }
  assert.equal(writes("POST", "/comments"), 0);
  const validBodies = ["好", "界".repeat(500), "界".repeat(499) + "𠮷", "㍿".repeat(125)];
  for (const body of validBodies) {
    detail.input({ detail: { value: body } });
    await detail.send();
    assert.equal(detail.data.comments[0].body, body.normalize("NFKC"));
  }
  assert.equal(writes("POST", "/comments"), validBodies.length);
  assert.equal(home.data.items.find(item => item.id === card.id).commentCount, validBodies.length);
  const countBeforeBack = listRequests.length;
  wx.navigateBack();
  await home.onShow();
  assert.equal(routes.at(-1), "home");
  assert.deepEqual([home.data.page, home.data.items.length], [2, 12]);
  assert.equal(listRequests.length, countBeforeBack);

  home.detail({ currentTarget: { dataset: { id: card.id } } });
  await detail.onLoad({ id: String(card.id) });
  assert.equal((await req("/posts/" + card.id, "DELETE", undefined, author.token)).status, 200);
  // 作者删除时读者仍停在详情；直接返回，没有详情刷新可以预先通知首页。
  wx.navigateBack();
  await home.onShow();
  assert.equal(home.data.items.some(item => item.id === card.id), false);
  assert.equal(home.data.total, 11);
  assert.equal(home.data.page, 2);
});

test("迟到的首页刷新不能覆盖已确认的评分和评论，返回时断网仍保留互动结果", async (t) => {
  const { base, signup, req } = await fixture(t);
  const author = await signup("author");
  const { data: item } = await req("/posts", "POST", post, author.token);
  const { page: home, api, app, wx } = nativeHome(base, await signup("reader"));
  let navigation;
  wx.navigateTo = options => { navigation = options; };
  wx.showModal = async () => ({ confirm: true });
  wx.showToast = () => {};
  const detail = nativePage("detail", api, wx, app);
  detail.getOpenerEventChannel = () => ({ emit: (name, data) => navigation.events[name](data) });
  await home.onShow();

  const tagsRequested = Promise.withResolvers();
  const releaseTags = Promise.withResolvers();
  const detailPath = "/posts/" + item.id;
  let offline = false;
  const request = api.request;
  api.request = async (path, method, data) => {
    if (offline) throw Error("连接失败");
    const response = await request(path, method, data);
    if (path === "/tags") {
      tagsRequested.resolve();
      await releaseTags.promise;
    }
    if (method === "PUT" && path === detailPath + "/rating") offline = true;
    return response;
  };
  const refresh = home.onPullDownRefresh();
  await tagsRequested.promise;
  try {
    home.detail({ currentTarget: { dataset: { id: item.id } } });
    await detail.onLoad({ id: String(item.id) });
    detail.input({ detail: { value: "页面刷新期间发表的评论" } });
    await detail.send();
    await detail.rate({ currentTarget: { dataset: { n: 5 } } });
    assert.equal(detail.data.post.average, 5);
    assert.equal(detail.data.post.ratingCount, 1);
  } finally {
    releaseTags.resolve();
    await refresh;
  }

  const summary = () => [home.data.items[0].average, home.data.items[0].commentCount];
  assert.deepEqual(summary(), [5, 1]);
  await home.onShow();
  assert.deepEqual(summary(), [5, 1]);
  const stored = (await req(detailPath)).data;
  assert.deepEqual([stored.average, stored.ratingCount, stored.commentCount], [5, 1, 1]);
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

test("跨详情重新评分，先确认的请求晚到时保留最新分数", async t => {
  const { base, signup, req, db } = await fixture(t);
  const author = await signup("author");
  const reader = await signup("reader");
  const { data: item } = await req("/posts", "POST", post, author.token);
  const { api, wx } = nativeHome(base, reader);
  wx.showToast = () => {};
  wx.showModal = async () => ({ confirm: true });
  const path = "/posts/" + item.id;
  const sent = Promise.withResolvers(), release = Promise.withResolvers();
  const request = api.request;
  const sequences = [];
  api.request = async (url, method, data) => {
    if (method === "PUT") {
      sequences.push(data.sequence);
      if (data.score === 1) {
        sent.resolve();
        await release.promise;
      }
    }
    return request(url, method, data);
  };
  const open = async () => {
    const detail = nativePage("detail", api, wx);
    await detail.onLoad({ id: item.id });
    return detail;
  };
  const tap = n => ({ currentTarget: { dataset: { n } } });
  const first = await open();
  const late = first.rate(tap(1));
  await sent.promise;
  first.onUnload();
  try {
    const second = await open();
    await second.rate(tap(5));
    assert.equal(second.data.post.myScore, 5);
    assert.ok(sequences[1] > sequences[0]);
  } finally {
    release.resolve();
    await late;
  }
  const saved = (await req(path, "GET", undefined, reader.token)).data;
  assert.deepEqual([saved.myScore, saved.average, saved.ratingCount], [5, 5, 1]);
  assert.equal(db.prepare("SELECT count(*) n FROM events WHERE action='RATING_UPSERT'").get().n, 1);
  const legacy = await req(path + "/rating", "PUT", { score: 3 }, reader.token);
  assert.equal(legacy.data.myScore, 3);
  const repeated = await req(path + "/rating", "PUT", { score: 5, sequence: sequences[1] }, reader.token);
  assert.equal(repeated.data.myScore, 3);
});

test("评分已入库而响应丢失时，自动重试保留另一读者的均分且只记一次写入", async t => {
  const { base, signup, req, db } = await fixture(t);
  const author = await signup("author"), reader = await signup("reader"), other = await signup("other");
  const { data: item } = await req("/posts", "POST", post, author.token);
  const { api, wx } = nativeHome(base, reader);
  const detail = nativePage("detail", api, wx);
  wx.showModal = async () => ({ confirm: true });
  wx.showToast = () => {};
  await detail.onLoad({ id: item.id });

  const request = wx.request;
  const sent = [];
  wx.request = options => {
    if (options.method !== "PUT") return request(options);
    sent.push(options.data.sequence);
    if (sent.length > 1) return request(options);
    request({ ...options, success: async () => {
      await req("/posts/" + item.id + "/rating", "PUT", { score: 1 }, other.token);
      options.fail();
    } });
  };
  await detail.rate({ currentTarget: { dataset: { n: 5 } } });
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.deepEqual([detail.data.score, detail.data.post.average, detail.data.post.ratingCount], [5, 3, 2]);
  assert.equal(db.prepare("SELECT count(*) n FROM events WHERE action='RATING_UPSERT'").get().n, 2);
});

test("评论回包丢失后重试只发布一次，主动新写同文仍可发布", async t => {
  const { base, signup, req, db } = await fixture(t);
  const author = await signup("author");
  const reader = await signup("reader");
  const { data: item } = await req("/posts", "POST", post, author.token);
  const url = "/posts/" + item.id + "/comments";
  const { api, wx } = nativeHome(base, reader);
  wx.showToast = () => {};
  const detail = nativePage("detail", api, wx);
  await detail.onLoad({ id: item.id });
  const request = api.request;
  const keys = [];
  api.request = async (path, method, data) => {
    const result = await request(path, method, data);
    if (path === url && method === "POST") {
      keys.push(data.requestId);
      if (keys.length === 1) throw Error("已写入，回包丢失");
    }
    return result;
  };
  const compose = () => detail.input({ detail: { value: "同意" } });
  compose();
  await detail.send();
  assert.equal(detail.data.body, "同意");
  await detail.send();
  assert.equal(detail.data.body, "");
  assert.equal(detail.data.total, 1);
  compose();
  await detail.send();
  assert.equal(detail.data.total, 2);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);
  assert.equal((await req(url, "POST", { body: "不同", requestId: keys[0] }, reader.token)).status, 409);
  assert.equal(db.prepare("SELECT count(*) n FROM events WHERE action='COMMENT_CREATE'").get().n, 2);
  const oldest = detail.data.comments.at(-1);
  await req("/comments/" + oldest.id, "DELETE", undefined, reader.token);
  await req(url, "POST", { body: "同意", requestId: keys[0] }, reader.token);
  assert.equal((await req(url)).data.total, 1);
});
