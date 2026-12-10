import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCommonJs, loadEditorForm } from "./load-commonjs.js";
import { randomBytes } from 'node:crypto';

const { UploadQueue } = loadCommonJs(new URL("../upload-queue.js", import.meta.url));
const { buildPostPayload } = loadCommonJs(new URL("../editor-media.js", import.meta.url));

class FakeQueue {
  constructor(options) {
    this.options = options;
    this.items = [];
    this.ids = [];
  }
  snapshot() { return this.items; }
  attachments() { return this.items; }
  mediaIds() { return this.ids; }
  restore(items) { this.items = items; this.ids = items.map((item) => item.id).filter(Boolean); }
  add(files) { this.added = files; }
  cancel() { return true; }
  remove() { return true; }
  retry() { return true; }
  retryFailed() { return 0; }
  dispose() {}
  clear() { this.items = []; this.ids = []; this.options.onChange([]); }
}

function loadEditor() {
  const requests = [];
  const reports = [];
  const choices = [];
  const store = { "moment-token": "token", "moment-user": { id: 7 } };
  const wx = {
    getStorageSync: (key) => store[key],
    setStorageSync: (key, value) => { store[key] = value; },
    getFileSystemManager: () => ({ accessSync() {} }),
    getRandomValues: async ({ length }) => ({ randomValues: Uint8Array.from(randomBytes(length)).buffer }),
    showToast() {},
    switchTab() {},
    previewImage() {},
    chooseMedia: async (options) => {
      choices.push(options);
      return { tempFiles: [{ tempFilePath: "/tmp/chosen.jpg", fileType: "image", size: 100 }] };
    },
  };
  const api = {
    login: () => true,
    media: (item) => item,
    report: (error) => reports.push(error.message),
    request: async (...args) => { requests.push(args); return {}; },
  };
  let page;
  const getApp = () => ({ globalData: { edit: null } });
  const box = loadCommonJs(new URL('../drafts.js', import.meta.url), { wx });
  const factory = loadEditorForm({ wx, api, box, getApp, Queue: FakeQueue });
  page = factory();
  page.setData = function (values) { Object.assign(this.data, values); };
  page.syncSession();
  Object.assign(page.data, { title: "晚霞", body: "操场", tags: "校园", topicId: 2 });
  return { page, requests, reports, choices, api };
}

test("编辑页在上传中不会调用发布接口", async () => {
  const { page, requests, reports } = loadEditor();
  page.mediaQueue.items = [{ status: "uploading", id: null }];
  await page.save();
  assert.equal(requests.length, 0);
  assert.equal(page.data.error, "请等待上传完成");
  assert.deepEqual(reports, ["请等待上传完成"]);
});

test("编辑页存在失败附件时不会提交不完整动态", async () => {
  const { page, requests } = loadEditor();
  page.mediaQueue.items = [{ status: "failed", id: null }];
  await page.save();
  assert.equal(requests.length, 0);
  assert.match(page.data.error, /重试或移除/);
});

test("编辑页上传完成后向真实发布适配器提交有序 mediaIds", async () => {
  const { page, requests } = loadEditor();
  page.mediaQueue.items = [
    { status: "uploaded", id: 41 },
    { status: "uploaded", id: 42 },
    { status: "uploaded", id: 43 },
  ];
  page.mediaQueue.ids = [41, 42, 43];
  await page.save();
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], "/posts");
  assert.equal(requests[0][1], "POST");
  assert.deepEqual(requests[0][2].mediaIds, [41, 42, 43]);
});

test("编辑页允许纯文字发布", async () => {
  const { page, requests } = loadEditor();
  await page.save();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0][2].mediaIds, []);
});

test("编辑页提供相册图片、相机照片和相册视频三个选择入口", async () => {
  const { page, choices } = loadEditor();
  await page.chooseImages();
  await page.takePhoto();
  await page.chooseVideo();
  assert.deepEqual(choices.map((item) => [item.mediaType[0], item.sourceType[0]]), [
    ["image", "album"],
    ["image", "camera"],
    ["video", "album"],
  ]);
});

test("发布接口失败时保留文字和已上传附件", async () => {
  const { page, api } = loadEditor();
  page.mediaQueue.items = [{ status: "uploaded", id: 51 }];
  page.mediaQueue.ids = [51];
  api.request = async () => { throw Error("服务暂不可用"); };
  await page.save();
  assert.equal(page.data.title, "晚霞");
  assert.equal(page.data.body, "操场");
  assert.deepEqual(page.mediaQueue.ids, [51]);
  assert.equal(page.data.error, "服务暂不可用");
});

test("编辑旧作品继续使用 PUT 并保留媒体顺序", async () => {
  const { page, requests } = loadEditor();
  page.data.id = 9;
  page.mediaQueue.items = [{ status: "uploaded", id: 61 }];
  page.mediaQueue.ids = [61];
  await page.save();
  assert.equal(requests[0][0], "/posts/9");
  assert.equal(requests[0][1], "PUT");
  assert.deepEqual(requests[0][2].mediaIds, [61]);
});

test("草稿恢复会把旧地址规范为可随 API 地址切换的上传路径", () => {
  const { page } = loadEditor();
  page.restoreMediaAttachments([
    { id: 71, type: "image", url: "http://192.168.1.2:8088/uploads/a.jpg?token=old", localPath: "", status: "uploaded" },
  ]);
  assert.equal(page.mediaQueue.items[0].url, "/uploads/a.jpg");
  assert.deepEqual(page.mediaQueue.ids, [71]);
});

test("受控上传未完成时发布立即拦截，完成后不会自动发布", async () => {
  const { page, requests, reports } = loadEditor();
  const uploads = [];
  const queue = new UploadQueue({
    getOrigin: () => "http://127.0.0.1:8088",
    getToken: () => "token",
    onChange: (items) => page.applyMedia(items),
    uploadFile(options) {
      const task = {
        abort() {},
        onProgressUpdate(callback) { this.progress = callback; },
      };
      uploads.push({ options, task });
      return task;
    },
  });
  page.mediaQueue.dispose();
  page.mediaQueue = queue;
  queue.add([{ tempFilePath: "/tmp/delayed.jpg", fileType: "image", size: 100 }]);

  await page.save();
  assert.equal(requests.length, 0);
  assert.equal(reports.at(-1), "请等待上传完成");

  uploads[0].options.success({
    statusCode: 200,
    data: JSON.stringify({ data: { id: 81, type: "image", url: "/uploads/81.jpg" } }),
  });
  assert.equal(queue.snapshot()[0].status, "uploaded");
  assert.equal(requests.length, 0, "上传完成不能触发自动发布");

  await page.save();
  assert.equal(requests.length, 1, "必须再次点击发布才发送请求");
  assert.deepEqual(requests[0][2].mediaIds, [81]);
});
