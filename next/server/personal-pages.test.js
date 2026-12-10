import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.js";
import vm from "node:vm";
import { randomBytes } from "node:crypto";

// Exercise the same page lifecycle and event handlers used by WXML, with isolated device storage.
function device() {
  const storage = new Map();
  const app = { globalData: {} };
  const h = { online: true, confirm: true, requests: [], navigation: [], files: new Set() };
  const wx = {
    getStorageSync: k => structuredClone(storage.get(k)),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    getFileSystemManager: () => ({ accessSync: p => { if (!h.files.has(p)) throw Error("ENOENT"); } }),
    switchTab: o => h.navigation.push(o.url), navigateTo: o => h.navigation.push(o.url),
    pageScrollTo: o => { h.scroll = o.scrollTop; }, showToast() {},
    redirectTo: o => h.navigation.push(o.url),
    getRandomValues: async ({ length }) => ({ randomValues: Uint8Array.from(randomBytes(length)).buffer }),
    showModal: async () => ({ confirm: h.confirm }),
  };
  const api = {
    login: () => !!wx.getStorageSync("moment-token"), report() {}, post: p => p,
    media: m => ({ ...m, url: "http://localhost" + m.url + "?token=current" }),
    async request(url, method, data) {
      h.requests.push({ url, method, data });
      if (!h.online) throw Error("断网");
      if (url === "/topics") return [{ id: 12, title: "运动会" }];
      if (url.startsWith("/me/posts")) {
        const p = Number(new URL(url, "http://localhost").searchParams.get("page"));
        return { items: h.posts.slice((p-1)*10, p*10), total: h.posts.length };
      }
      if (url.startsWith("/posts/") && !method) {
        return { id: 17, user_id: 1, title: "照片", body: "记下今天", tags: [], media: [], topic_id: 12 };
      }
      if (method === "DELETE") h.posts = h.posts.filter(p => url !== "/posts/" + p.id);
      return { user: { id: 3 }, token: "new-account" };
    },
  };
  function run(file, context) {
    vm.runInNewContext(readFileSync(new URL("../miniprogram/" + file, import.meta.url), "utf8"),
      { wx, getApp: () => app, getCurrentPages: () => [], ...context });
  }
  const module = { exports: {} };
  run("drafts.js", { module });
  h.box = module.exports;
  const queueModule = { exports: {} };
  run("upload-queue.js", { module: queueModule });
  const mediaModule = { exports: {} };
  run("editor-media.js", { module: mediaModule });
  const editorModule = { exports: {} };
  run("pages/editor/form.js", { module: editorModule, require: path => {
    if (path.endsWith("drafts")) return h.box;
    if (path.endsWith("upload-queue")) return queueModule.exports;
    if (path.endsWith("editor-media")) return mediaModule.exports;
    return api;
  } });
  h.page = name => {
    let page;
    run("pages/" + name + "/" + name + ".js", {
      require: path => path.endsWith("/form") ? editorModule.exports : api,
      Page: p => { page = p; },
    });
    page.setData = (v, callback) => { Object.assign(page.data, v); callback?.(); };
    return page;
  };
  h.account = id => { wx.setStorageSync("moment-user", { id }); wx.setStorageSync("moment-token", "session-" + id); };
  h.api = api;
  h.app = app;
  h.wx = wx;
  return h;
}
const event = (dataset, value) => ({ currentTarget: { dataset }, detail: { value } });
const type = (page, key, value) => page.input(event({ key }, value));

test("两篇草稿跨重启、账号隔离、断网保留和单篇清理", async () => {
  const h = device();
  h.account(1);
  let p = h.page("editor");
  await p.onShow();
  type(p, "title", "接力赛");
  type(p, "body", "最后一棒");
  type(p, "tags", "运动会");
  p.topic(event({}, 1));
  p.restoreMediaAttachments([{ id: 9, type: "image", url: "http://localhost/uploads/photo?token=secret", status: "uploaded" }]);
  p.onHide();
  const first = p.data.activeKey;
  p.newDraft();
  type(p, "body", "第二篇文字");
  const second = p.data.activeKey;
  p.onUnload();
  assert.ok(!JSON.stringify(h.box.list(1)).includes("token="));
  p = h.page("editor");
  h.account(2);
  await p.onShow();
  assert.equal(p.data.drafts.length, 0);
  h.account(1);
  await p.onShow();
  assert.equal(p.data.drafts.length, 2);
  p.restore(event({ key: first }));
  assert.equal(p.data.topicId, 12);
  assert.equal(p.data.tags, "运动会");
  assert.equal(p.data.media[0].id, 9);
  h.online = false;
  await p.save();
  assert.match(p.data.error, /断网/);
  assert.equal(h.box.list(1).length, 2);
  h.online = true;
  await p.save();
  assert.equal(h.box.list(1).length, 1);
  assert.equal(h.box.list(1)[0].key, second);
  assert.deepEqual(Array.from(h.requests.at(-1).data.mediaIds), [9]);
  h.confirm = false;
  await p.deleteDraft(event({ key: second }));
  assert.equal(h.box.list(1).length, 1);
  h.confirm = true;
  await p.deleteDraft(event({ key: second }));
  assert.equal(h.box.list(1).length, 0);
});

test("编辑草稿保留作品 ID、开启时间和失效附件，恢复后以 PUT 更新", async () => {
  const h = device(); h.account(1);
  const p = h.page("editor");
  h.app.globalData.edit = { id: 17 };
  await p.onShow();
  p.restoreMediaAttachments([{ localPath: "wxfile://absent", type: "image", status: "failed" }]);
  type(p, "tags", "新标签");
  const key = p.data.activeKey;
  p.newDraft(); await p.restore(event({ key }));
  assert.equal(p.data.id, 17);
  assert.match(p.data.error, /重新选择图片/);
  await p.save();
  assert.ok(!h.requests.some(r => r.method === "PUT"));
  p.removeMedia(event({ clientId: p.data.media[0].clientId }));
  await p.save();
  assert.equal(h.requests.at(-1).url, "/posts/17");
  assert.equal(h.requests.at(-1).method, "PUT");
  assert.equal(h.navigation.at(-1), "/pages/me/me");
});

test("话题草稿恢复时保留开启时间和请求编号，重试后返回话题", async () => {
  const h = device();
  h.account(1);
  let p = h.page("topic-editor");
  p.onLoad({ topicId: "12" });
  await p.onShow();
  type(p, "body", "一段共同回忆");
  p.setCapsule(event({}, true));
  type(p, "unlockDate", "2099-08-12");
  type(p, "unlockTime", "15:25");
  h.online = false;
  await p.save();
  const record = h.box.list(1)[0];
  assert.equal(record.topicId, 12);
  assert.ok(record.createAttempt.id);
  p.onUnload();
  p = h.page("topic-editor");
  p.onLoad({ topicId: "12" });
  h.online = true;
  await p.onShow();
  await p.restore(event({ key: record.key }));
  assert.equal(p.data.capsule, true);
  assert.equal(p.data.unlockDate, "2099-08-12");
  assert.equal(p.data.unlockTime, "15:25");
  await p.save();
  assert.equal(h.requests.at(-1).data.requestId, record.createAttempt.id);
  assert.equal(h.requests.at(-1).data.unlockAt, new Date(2099, 7, 12, 15, 25).toISOString());
  assert.equal(h.requests.at(-1).data.topicId, 12);
  assert.equal(h.box.list(1).length, 0);
  p.onRouteDone();
  assert.equal(h.navigation.at(-1), "/pages/topic/topic?id=12");
});

test("个人页回到已加载的第二页，编辑和删除后保持位置", async () => {
  const h = device(); h.account(1);
  h.posts = Array.from({ length: 13 }, (_, i) => ({ id: i+1, status: "PUBLISHED" }));
  const p = h.page("me");
  await p.onShow(); await p.load(true); p.onPageScroll({ scrollTop: 800 });
  p.detail(event({ id: 12 }));
  assert.equal(h.navigation.at(-1), "/pages/detail/detail?id=12");
  p.edit(event({ id: 12 }));
  assert.equal(h.app.globalData.edit.id, 12);
  p.onHide();
  h.posts[11] = { ...h.posts[11], title: "更新" };
  await p.onShow();
  assert.equal(p.data.items[11].title, "更新"); assert.equal(h.scroll, 800);
  h.confirm = false;
  await p.remove(event({ id: 12 })); assert.equal(h.posts.length, 13);
  h.confirm = true;
  await p.remove(event({ id: 12 })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.data.total, 12); assert.equal(p.data.page, 2);
  assert.ok(!p.data.items.some(item => item.id === 12));
});

test("注册确认密码拦截后可以修正并进入首页", async () => {
  const h = device(); const p = h.page("auth");
  p.toggle(); type(p, "password", "example-123"); type(p, "confirmPassword", "other");
  await p.submit(); assert.match(p.data.error, /不一致/); assert.equal(h.requests.length, 0);
  type(p, "confirmPassword", "example-123");
  await p.submit(); assert.equal(h.requests.at(-1).url, "/auth/register");
  assert.equal(h.wx.getStorageSync("moment-user").id, 3);
  assert.equal(h.navigation.at(-1), "/pages/home/home");
});

test("页面连接真实 HTTP 接口：注册、断网恢复、改标签、搜索和删除", async t => {
  const directory = mkdtempSync(join(tmpdir(), "moment-personal-"));
  const { app, db } = createApp({ directory });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const h = device();
  h.api.request = async (url, method = "GET", data) => {
    if (!h.online) throw Error("断网");
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + url, {
      method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + (h.wx.getStorageSync("moment-token") || "") },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.message);
    return result.data;
  };
  const auth = h.page("auth");
  auth.toggle();
  for (const [key, value] of Object.entries({ username: "campus_a", nickname: "同学A",
    password: "example-123", confirmPassword: "example-123" })) type(auth, key, value);
  await auth.submit();
  assert.ok(h.wx.getStorageSync("moment-user").id);
  const editor = h.page("editor");
  await editor.onShow();
  type(editor, "title", "操场合影"); type(editor, "body", "今天的接力赛");
  type(editor, "tags", "校园");
  h.online = false; await editor.save();
  assert.equal(editor.data.drafts.length, 1);
  h.online = true; await editor.save();
  assert.equal(editor.data.drafts.length, 0);
  const me = h.page("me"); await me.onShow();
  assert.equal(me.data.total, 1);
  const id = me.data.items[0].id;
  me.edit(event({ id })); await editor.onShow();
  type(editor, "tags", "接力赛"); await editor.save();
  const found = await h.api.request("/posts?tag=" + encodeURIComponent("接力赛"));
  assert.equal(found.total, 1); assert.equal(found.items[0].id, id);
  await me.onShow(); assert.deepEqual(me.data.items[0].tags, ["接力赛"]);
  await me.remove(event({ id })); assert.equal(me.data.total, 0);
  assert.equal((await h.api.request("/posts?tag=" + encodeURIComponent("接力赛"))).total, 0);
});
