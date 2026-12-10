import test from "node:test";
import assert from "node:assert/strict";
import { loadCommonJs } from "./load-commonjs.js";

const { buildPostPayload, prepareMediaSubmission } = loadCommonJs(
  new URL("../editor-media.js", import.meta.url),
);

function queue(items, ids = []) {
  return { snapshot: () => items, mediaIds: () => ids };
}

const form = {
  title: "晚霞",
  body: "操场边的天空",
  tags: "校园，光影",
  topicId: 3,
};

test("上传中发布被明确拦截", () => {
  const result = prepareMediaSubmission(queue([{ status: "uploading", id: null }]));
  assert.equal(result.ok, false);
  assert.equal(result.message, "请等待上传完成");
});

test("失败附件发布被拦截并提示重试或移除", () => {
  const result = prepareMediaSubmission(queue([{ status: "failed", id: null }]));
  assert.equal(result.ok, false);
  assert.match(result.message, /重试或移除/);
});

test("上传成功后按队列顺序构造 mediaIds", () => {
  const result = buildPostPayload(
    form,
    queue([
      { status: "uploaded", id: 11 },
      { status: "uploaded", id: 12 },
      { status: "uploaded", id: 13 },
    ], [11, 12, 13]),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.payload, {
    title: "晚霞",
    body: "操场边的天空",
    tags: ["校园", "光影"],
    topicId: 3,
    mediaIds: [11, 12, 13],
  });
});

test("纯文字发布生成空 mediaIds", () => {
  const result = buildPostPayload(form, queue([], []));
  assert.equal(result.ok, true);
  assert.deepEqual(result.payload.mediaIds, []);
});

test("重复媒体 ID 会阻止发布", () => {
  const result = prepareMediaSubmission(queue([
    { status: "uploaded", id: 11 },
    { status: "uploaded", id: 11 },
  ], [11, 11]));
  assert.equal(result.ok, false);
  assert.match(result.message, /异常/);
});
