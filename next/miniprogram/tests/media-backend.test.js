import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../server/app.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
  "base64",
);

async function backend(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "moment-media-order-"));
  const { app, db } = createApp({ directory });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const request = async (url, method = "GET", body, token) => {
    const response = await fetch(base + "/api" + url, {
      method,
      headers: {
        ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? body instanceof FormData ? body : JSON.stringify(body) : undefined,
    });
    return { status: response.status, ...(await response.json()) };
  };
  const registered = await request("/auth/register", "POST", {
    username: "media_order",
    password: "TestPass123",
    nickname: "媒体顺序",
  });
  assert.equal(registered.status, 200);
  return { request, token: registered.data.token, base };
}

async function upload(request, token, bytes, name, type = "image/png") {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), name);
  return request("/media", "POST", form, token);
}

test("真实后端三图失败重试后仍按选择顺序读取", {
  todo: "服务端当前按媒体 ID 排序；需增加并持久化帖子内 position",
}, async (t) => {
  const { request, token } = await backend(t);
  const first = await upload(request, token, PNG, "first.png");
  const failedSecond = await upload(request, token, Buffer.from("invalid"), "second.png");
  const third = await upload(request, token, PNG, "third.png");
  const retriedSecond = await upload(request, token, PNG, "second-retry.png");
  assert.equal(first.status, 200);
  assert.equal(failedSecond.status, 400);
  assert.equal(third.status, 200);
  assert.equal(retriedSecond.status, 200);

  const expected = [first.data.id, retriedSecond.data.id, third.data.id];
  const created = await request("/posts", "POST", {
    title: "三图顺序",
    body: "第二张失败后单独重试",
    tags: ["验收"],
    topicId: null,
    mediaIds: expected,
  }, token);
  assert.equal(created.status, 200);
  const read = await request(`/posts/${created.data.id}`, "GET", null, token);
  assert.equal(read.status, 200);
  const createdIds = created.data.media.map((item) => item.id);
  const readIds = read.data.media.map((item) => item.id);
  assert.equal(new Set(readIds).size, 3, "读取结果不能包含重复附件");
  assert.deepEqual({ createdIds, readIds }, { createdIds: expected, readIds: expected });
});

const mp4Fixture = process.env.MOMENT_MP4_FIXTURE;
test("真实后端上传、发布并读取有效 MP4", {
  skip: mp4Fixture ? false : "未提供 MOMENT_MP4_FIXTURE，仅在专项验收命令中启用",
}, async (t) => {
  const { request, token, base } = await backend(t);
  const bytes = readFileSync(mp4Fixture);
  assert.ok(bytes.length > 1024, "MP4 测试文件不应只是伪造的文件头");
  assert.equal(bytes.toString("ascii", 4, 8), "ftyp");
  const uploaded = await upload(request, token, bytes, "valid-video.mp4", "video/mp4");
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.data.type, "video");

  const created = await request("/posts", "POST", {
    title: "MP4 验收",
    body: "真实视频上传发布",
    tags: ["视频"],
    topicId: null,
    mediaIds: [uploaded.data.id],
  }, token);
  assert.equal(created.status, 200);
  assert.deepEqual(created.data.media.map((item) => item.id), [uploaded.data.id]);
  assert.equal(created.data.media[0].type, "video");

  const read = await request(`/posts/${created.data.id}`, "GET", null, token);
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.media.map((item) => item.id), [uploaded.data.id]);
  assert.equal(read.data.media[0].type, "video");
  const downloaded = await fetch(base + read.data.media[0].url);
  assert.equal(downloaded.status, 200);
  assert.equal((await downloaded.arrayBuffer()).byteLength, bytes.length);
});
