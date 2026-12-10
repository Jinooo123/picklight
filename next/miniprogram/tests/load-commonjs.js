import { readFileSync } from "node:fs";

export function loadCommonJs(path, context = {}) {
  const source = readFileSync(path, "utf8");
  const module = { exports: {} };
  const keys = Object.keys(context);
  const factory = new Function("module", "exports", ...keys, source);
  factory(module, module.exports, ...keys.map(key => context[key]));
  return module.exports;
}

export function loadEditorForm({ wx, api, box, getApp, getCurrentPages = () => [], Queue }) {
  const context = { wx, getApp, getCurrentPages };
  const queue = Queue ? { UploadQueue: Queue } : loadCommonJs(new URL('../upload-queue.js', import.meta.url), context);
  const prepared = loadCommonJs(new URL('../editor-media.js', import.meta.url));
  return loadCommonJs(new URL('../pages/editor/form.js', import.meta.url), {
    ...context, require: name => ({ '../../api': api, '../../drafts': box,
      '../../upload-queue': queue, '../../editor-media': prepared })[name],
  });
}
