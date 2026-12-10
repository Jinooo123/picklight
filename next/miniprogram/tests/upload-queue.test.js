import test from "node:test";
import assert from "node:assert/strict";
import { loadCommonJs } from "./load-commonjs.js";
const {
  UploadQueue,
  IMAGE_LIMIT,
  VIDEO_LIMIT,
  validateFiles,
} = loadCommonJs(new URL("../upload-queue.js", import.meta.url));

function image(name, size = 1024) {
  return { tempFilePath: `/tmp/${name}`, fileType: "image", size };
}

function video(name, size = 1024) {
  return { tempFilePath: `/tmp/${name}`, fileType: "video", size };
}

function controlledQueue(concurrency = 3) {
  const calls = [];
  const queue = new UploadQueue({
    concurrency,
    getOrigin: () => "http://127.0.0.1:8088/",
    getToken: () => "token",
    uploadFile(options) {
      const call = {
        options,
        aborted: false,
        progress: null,
        abort() { this.aborted = true; },
        onProgressUpdate(callback) { this.progress = callback; },
        succeed(id, type = "image") {
          options.success({
            statusCode: 200,
            data: JSON.stringify({ data: { id, type, url: `/uploads/${id}` } }),
          });
        },
        fail(message = "uploadFile:fail") { options.fail({ errMsg: message }); },
      };
      calls.push(call);
      return call;
    },
  });
  return { queue, calls };
}

test("三图部分失败时只重试失败项，并按原选择顺序输出唯一媒体 ID", () => {
  const { queue, calls } = controlledQueue();
  const ids = queue.add([image("first.jpg"), image("second.png"), image("third.jpeg")]);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].options.name, "file");
  assert.equal(calls[0].options.url, "http://127.0.0.1:8088/api/media");
  assert.equal(calls[0].options.header.Authorization, "Bearer token");

  calls[0].progress({ progress: 45 });
  assert.equal(queue.snapshot()[0].progress, 45);
  calls[0].succeed(101);
  calls[1].fail();
  calls[2].succeed(103);
  assert.deepEqual(queue.snapshot().map((item) => item.status), ["uploaded", "failed", "uploaded"]);

  assert.equal(queue.retry(ids[1]), true);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].options.filePath, "/tmp/second.png");
  calls[3].succeed(102);

  assert.deepEqual(queue.mediaIds(), [101, 102, 103]);
  assert.equal(new Set(queue.mediaIds()).size, 3);
  assert.equal(calls.filter((call) => call.options.filePath === "/tmp/first.jpg").length, 1);
  assert.equal(calls.filter((call) => call.options.filePath === "/tmp/third.jpeg").length, 1);
  assert.deepEqual(queue.attachments(), [
    { id: 101, type: "image", url: "/uploads/101", localPath: "/tmp/first.jpg", status: "uploaded" },
    { id: 102, type: "image", url: "/uploads/102", localPath: "/tmp/second.png", status: "uploaded" },
    { id: 103, type: "image", url: "/uploads/103", localPath: "/tmp/third.jpeg", status: "uploaded" },
  ]);
});

test("单文件取消调用 UploadTask.abort", () => {
  const { queue, calls } = controlledQueue();
  const [id] = queue.add([image("cancel.jpg")]);
  assert.equal(queue.cancel(id), true);
  assert.equal(calls[0].aborted, true);
  assert.equal(queue.snapshot()[0].status, "cancelled");
});

test("并发占满时可以移除待上传文件", () => {
  const { queue, calls } = controlledQueue(1);
  const ids = queue.add([image("active.jpg"), image("pending.jpg")]);
  assert.equal(calls.length, 1);
  assert.equal(queue.remove(ids[1]), true);
  calls[0].succeed(1);
  assert.equal(calls.length, 1);
  assert.deepEqual(queue.mediaIds(), [1]);
  assert.equal(queue.snapshot().length, 1);
});

test("重复点击重试只会创建一个新上传任务", () => {
  const { queue, calls } = controlledQueue();
  const [id] = queue.add([image("retry.jpg")]);
  calls[0].fail();
  assert.equal(queue.retry(id), true);
  assert.equal(queue.retry(id), false);
  assert.equal(calls.length, 2);
});

test("取消后的迟到成功和进度回调不能覆盖取消状态", () => {
  const { queue, calls } = controlledQueue();
  const [id] = queue.add([image("late.jpg")]);
  queue.cancel(id);
  calls[0].progress({ progress: 100 });
  calls[0].succeed(999);
  assert.equal(queue.snapshot()[0].status, "cancelled");
  assert.equal(queue.snapshot()[0].progress, 0);
  assert.deepEqual(queue.mediaIds(), []);
});

test("上传任务遵守并发上限", () => {
  const { queue, calls } = controlledQueue(2);
  queue.add([image("1.jpg"), image("2.jpg"), image("3.jpg"), image("4.jpg")]);
  assert.equal(calls.length, 2);
  calls[0].succeed(1);
  assert.equal(calls.length, 3);
  calls[1].succeed(2);
  assert.equal(calls.length, 4);
  calls[2].succeed(3);
  calls[3].succeed(4);
  assert.deepEqual(queue.mediaIds(), [1, 2, 3, 4]);
});

test("校验图片和视频的类型与大小", () => {
  assert.throws(() => validateFiles([image("large.jpg", IMAGE_LIMIT + 1)]), /10MB/);
  assert.throws(() => validateFiles([video("large.mp4", VIDEO_LIMIT + 1)]), /30MB/);
  assert.throws(() => validateFiles([image("wrong.gif")]), /JPEG、PNG/);
  assert.throws(() => validateFiles([video("wrong.mov")]), /MP4/);
  assert.throws(() => validateFiles([{ ...video("fake.mp4"), mimeType: "image/png" }]), /不一致/);
  assert.throws(() => validateFiles([{ ...image("fake.jpg"), fileType: "video" }]), /不一致/);
  assert.doesNotThrow(() => validateFiles([
    { tempFilePath: "/tmp/no-extension", mimeType: "image/png", size: IMAGE_LIMIT },
  ]));
});

test("校验九图上限、单视频限制和图片视频混发", () => {
  assert.doesNotThrow(() => validateFiles(Array.from({ length: 9 }, (_, i) => image(`${i}.jpg`))));
  assert.throws(
    () => validateFiles(Array.from({ length: 10 }, (_, i) => image(`${i}.jpg`))),
    /9 张图片/,
  );
  assert.throws(() => validateFiles([video("a.mp4"), video("b.mp4")]), /1 个视频/);
  assert.throws(() => validateFiles([image("a.jpg"), video("b.mp4")]), /不能混合/);
});

test("成功文件不能取消或重试，也不会重复上传", () => {
  const { queue, calls } = controlledQueue();
  const [id] = queue.add([image("done.jpg")]);
  calls[0].succeed(7);
  assert.equal(queue.cancel(id), false);
  assert.equal(queue.retry(id), false);
  assert.equal(calls.length, 1);
  assert.deepEqual(queue.mediaIds(), [7]);
});

test("失败上传的迟到成功不能覆盖重试后的新结果", () => {
  const { queue, calls } = controlledQueue();
  const [id] = queue.add([image("generation.jpg")]);
  calls[0].fail();
  queue.retry(id);
  calls[0].succeed(88);
  assert.equal(queue.snapshot()[0].status, "uploading");
  calls[1].succeed(89);
  assert.deepEqual(queue.mediaIds(), [89]);
});

test("批量重试只重新上传失败文件", () => {
  const { queue, calls } = controlledQueue();
  queue.add([image("ok.jpg"), image("bad-a.jpg"), image("bad-b.jpg")]);
  calls[0].succeed(1);
  calls[1].fail();
  calls[2].fail();
  assert.equal(queue.retryFailed(), 2);
  assert.equal(calls.length, 5);
  assert.equal(calls.filter((call) => call.options.filePath === "/tmp/ok.jpg").length, 1);
});

test("移除上传中项目会中止任务且迟到回调无效", () => {
  const { queue, calls } = controlledQueue();
  const [id] = queue.add([image("remove-active.jpg")]);
  assert.equal(queue.remove(id), true);
  assert.equal(calls[0].aborted, true);
  calls[0].succeed(999);
  assert.equal(queue.snapshot().length, 0);
  assert.deepEqual(queue.mediaIds(), []);
});

test("恢复已上传附件保持顺序且不会再次上传", () => {
  const { queue, calls } = controlledQueue();
  queue.restore([
    { id: 31, type: "image", url: "/uploads/31", localPath: "/tmp/a.jpg", status: "uploaded" },
    { id: 32, type: "image", url: "/uploads/32", localPath: "/tmp/b.png", status: "uploaded" },
  ], { autoUpload: true });
  assert.equal(calls.length, 0);
  assert.deepEqual(queue.mediaIds(), [31, 32]);
  assert.deepEqual(queue.attachments().map((item) => item.status), ["uploaded", "uploaded"]);
});

test("恢复本地附件时中断的上传变为可重试失败状态", () => {
  const { queue, calls } = controlledQueue();
  const [id] = queue.restore([
    { id: null, type: "image", url: "", localPath: "/tmp/local.jpg", status: "uploading" },
  ]);
  assert.equal(queue.snapshot()[0].status, "failed");
  assert.match(queue.snapshot()[0].error, /中断/);
  assert.equal(queue.retry(id), true);
  assert.equal(calls.length, 1);
});

test("失效本地附件可恢复为不可重试失败项，草稿导出保持五字段契约", () => {
  const uploads = [];
  const queue = new UploadQueue({
    uploadFile(options) { uploads.push(options); return task(); },
  });
  queue.restore([{
    id: null,
    type: "image",
    url: "",
    localPath: "",
    status: "failed",
    error: "本地附件已失效，请移除后重新选择图片或视频",
    retryable: false,
  }], { autoUpload: true });

  const item = queue.snapshot()[0];
  assert.equal(item.status, "failed");
  assert.equal(item.retryable, false);
  assert.equal(queue.retry(item.clientId), false);
  assert.equal(queue.retryFailed(), 0);
  assert.equal(uploads.length, 0);
  assert.deepEqual(queue.attachments(), [{
    id: null,
    type: "image",
    url: "",
    localPath: "",
    status: "failed",
  }]);
});
