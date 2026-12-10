import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCommonJs } from "./load-commonjs.js";

const { UploadQueue } = loadCommonJs(new URL("../upload-queue.js", import.meta.url));
const { buildPostPayload } = loadCommonJs(new URL("../editor-media.js", import.meta.url));

class FakeQueue {
  constructor(options) { this.options = options; this.items = []; this.uploadStarts = 0; }
  snapshot() { return this.items.map(item => ({ ...item })); }
  attachments() {
    return this.items.map(item => ({
      id: item.id || null, type: item.type, url: item.url || "",
      localPath: item.localPath || "", status: item.status,
    }));
  }
  mediaIds() { return this.items.filter(item => item.status === "uploaded").map(item => item.id); }
  restore(items) {
    this.items = items.map((item, index) => ({
      clientId: "restored-" + index, progress: item.id ? 100 : 0,
      retryable: item.retryable !== false, ...item,
    }));
    this.options.onChange(this.snapshot());
  }
  add(files) {
    this.items.push(...files.map((file, index) => ({
      clientId: "added-" + index, id: null, type: file.fileType,
      localPath: file.tempFilePath, url: "", status: "uploading", progress: 0,
    })));
    this.options.onChange(this.snapshot());
  }
  cancel(id) { const item = this.items.find(value => value.clientId === id); if (!item) return false; item.status = "cancelled"; this.options.onChange(this.snapshot()); return true; }
  remove(id) { this.items = this.items.filter(item => item.clientId !== id); this.options.onChange(this.snapshot()); return true; }
  retry(id) { const item = this.items.find(value => value.clientId === id); if (!item || item.retryable === false) return false; item.status = "uploading"; this.options.onChange(this.snapshot()); return true; }
  retryFailed() { return 0; }
  dispose() {}
}

function loadEditor(options = {}) {
  const requests = [], reports = [], choices = [], records = options.records || [];
  const files = new Set(options.files || []);
  const store = { "moment-token": "token", "moment-user": { id: 7 } };
  const wx = {
    getStorageSync: key => store[key],
    getFileSystemManager: () => ({ accessSync(path) { if (!files.has(path)) throw Error("ENOENT"); } }),
    getRandomValues: async ({ length }) => ({ randomValues: new Uint8Array(length).buffer }),
    showToast() {}, switchTab() {}, previewImage() {},
    chooseMedia: async selection => {
      choices.push(selection);
      return { tempFiles: [{ tempFilePath: "/tmp/chosen.jpg", fileType: "image", size: 100 }] };
    },
  };
  const box = {
    list: () => records,
    newKey: () => "draft-key",
    save: (_userId, key, form, createAttempt) => {
      const record = { key, id: form.id, title: form.title, body: form.body, tags: form.tags,
        topicId: form.topicId, capsule: form.capsule, unlockDate: form.unlockDate,
        unlockTime: form.unlockTime, createAttempt, media: form.media.map(item => ({ ...item })) };
      const index = records.findIndex(item => item.key === key);
      if (index >= 0) records[index] = record; else records.unshift(record);
    },
    remove: (_userId, key) => { const index = records.findIndex(item => item.key === key); if (index >= 0) records.splice(index, 1); },
  };
  const api = {
    login: () => true,
    media: item => ({ ...item, url: "http://127.0.0.1:8088" + item.url }),
    report: error => reports.push(error.message),
    request: async (...args) => { requests.push(args); return {}; },
  };
  const source = readFileSync(new URL("../pages/editor/form.js", import.meta.url), "utf8");
  const module = { exports: {} };
  const factory = new Function("module", "require", "wx", "getApp", "getCurrentPages", source);
  factory(module, id => {
    if (id === "../../api") return api;
    if (id === "../../drafts") return box;
    if (id === "../../upload-queue") return { UploadQueue: FakeQueue };
    if (id === "../../editor-media") return { buildPostPayload };
    throw Error("unexpected require " + id);
  }, wx, () => ({ globalData: { edit: null } }), () => []);
  const page = module.exports();
  page.setData = function (values) { Object.assign(this.data, values); };
  page.syncSession();
  Object.assign(page.data, { title: "晚霞", body: "操场", tags: "校园", topicId: 2 });
  return { page, requests, reports, choices, records, api };
}

test("编辑页在上传中不会调用发布接口", async () => {
  const { page, requests, reports } = loadEditor();
  page.mediaQueue.items = [{ status: "uploading", id: null, type: "image", localPath: "/tmp/a.jpg" }];
  await page.save();
  assert.equal(requests.length, 0);
  assert.equal(page.data.error, "请等待上传完成");
  assert.deepEqual(reports, ["请等待上传完成"]);
});

test("编辑页存在失败附件时不会提交不完整动态", async () => {
  const { page, requests } = loadEditor();
  page.mediaQueue.items = [{ status: "failed", id: null, type: "image", localPath: "/tmp/a.jpg" }];
  await page.save();
  assert.equal(requests.length, 0);
  assert.match(page.data.error, /重试或移除/);
});

test("编辑页上传完成后提交 mediaIds，纯文字也可发布", async () => {
  const withMedia = loadEditor();
  withMedia.page.mediaQueue.items = [41, 42, 43].map(id => ({ status: "uploaded", id, type: "image", url: "/uploads/a.jpg" }));
  await withMedia.page.save();
  assert.deepEqual(withMedia.requests[0][2].mediaIds, [41, 42, 43]);
  const textOnly = loadEditor();
  await textOnly.page.save();
  assert.deepEqual(textOnly.requests[0][2].mediaIds, []);
});

test("编辑页提供相册图片、相机照片和相册视频入口", async () => {
  const { page, choices } = loadEditor();
  await page.chooseImages();
  page.replaceQueue([]);
  await page.takePhoto();
  page.replaceQueue([]);
  await page.chooseVideo();
  assert.deepEqual(choices.map(item => [item.mediaType[0], item.sourceType[0]]), [
    ["image", "album"], ["image", "camera"], ["video", "album"],
  ]);
});

test("发布失败保留草稿文字和已上传附件，成功后才清理", async () => {
  const failed = loadEditor();
  failed.page.mediaQueue.items = [{ status: "uploaded", id: 51, type: "image", url: "/uploads/51.jpg" }];
  failed.api.request = async () => { throw Error("服务暂不可用"); };
  await failed.page.save();
  assert.equal(failed.page.data.title, "晚霞");
  assert.deepEqual(failed.page.mediaQueue.mediaIds(), [51]);
  assert.equal(failed.records.length, 1);
  const success = loadEditor();
  success.page.mediaQueue.items = [{ status: "uploaded", id: 52, type: "image", url: "/uploads/52.jpg" }];
  await success.page.save();
  assert.equal(success.records.length, 0);
  assert.deepEqual(success.page.mediaQueue.snapshot(), []);
});

test("编辑旧作品使用 PUT 并保留媒体 ID", async () => {
  const { page, requests } = loadEditor();
  page.data.id = 9;
  page.mediaQueue.items = [{ status: "uploaded", id: 61, type: "image", url: "/uploads/61.jpg" }];
  await page.save();
  assert.equal(requests[0][0], "/posts/9");
  assert.equal(requests[0][1], "PUT");
  assert.deepEqual(requests[0][2].mediaIds, [61]);
});

test("恢复草稿中的已上传附件不会重新上传且规范旧地址", () => {
  const record = { key: "one", title: "草稿", body: "正文", tags: "", topicId: null,
    media: [{ id: 71, type: "image", url: "http://192.168.1.2:8088/uploads/a.jpg?token=old", localPath: "", status: "uploaded" }] };
  const { page } = loadEditor({ records: [record] });
  page.openRecord(record);
  assert.deepEqual(page.mediaQueue.mediaIds(), [71]);
  assert.equal(page.getMediaAttachments()[0].url, "/uploads/a.jpg");
  assert.equal(page.mediaQueue.uploadStarts, 0);
});

test("失效临时文件恢复为不可重试失败项，移除后同步草稿", () => {
  const record = { key: "missing", title: "草稿", body: "正文", tags: "", topicId: null,
    media: [{ id: null, type: "image", url: "", localPath: "/tmp/gone.jpg", status: "pending" }] };
  const { page, records } = loadEditor({ records: [record] });
  page.openRecord(record);
  const item = page.mediaQueue.snapshot()[0];
  assert.equal(item.status, "failed");
  assert.equal(item.retryable, false);
  assert.match(page.data.error, /已失效/);
  page.removeMedia({ currentTarget: { dataset: { clientId: item.clientId } } });
  assert.deepEqual(records[0].media, []);
});

test("受控上传完成后不会自动发布，必须再次点击", async () => {
  const { page, requests, reports } = loadEditor({ files: ["/tmp/delayed.jpg"] });
  const uploads = [];
  const queue = new UploadQueue({
    getOrigin: () => "http://127.0.0.1:8088", getToken: () => "token",
    onChange: items => page.applyMedia(items),
    uploadFile(request) {
      const task = { abort() {}, onProgressUpdate(callback) { this.progress = callback; } };
      uploads.push({ request, task });
      return task;
    },
  });
  page.mediaQueue = queue;
  queue.add([{ tempFilePath: "/tmp/delayed.jpg", fileType: "image", size: 100 }]);
  await page.save();
  assert.equal(requests.length, 0);
  assert.equal(reports.at(-1), "请等待上传完成");
  uploads[0].request.success({ statusCode: 200, data: JSON.stringify({ data: { id: 81, type: "image", url: "/uploads/81.jpg" } }) });
  assert.equal(requests.length, 0);
  await page.save();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0][2].mediaIds, [81]);
});
