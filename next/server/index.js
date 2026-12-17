import { createApp } from "./app.js";

let segmenter = null;
if (process.argv.includes("--sam3")) {
  try {
    segmenter = (await import("./sam3/worker.js")).createSegmenter();
  } catch (error) {
    console.warn("SAM 3 未启用，普通留言和已发布的选区仍可使用。", error.message);
    console.warn("请检查 SAM3_BACKEND，运行 npm run sam3:setup 后重启。");
  }
}
const { app } = createApp({ seed: true, segmenter });
const port = Number(process.env.PORT || 8088);
const server = app.listen(port, process.env.HOST || "127.0.0.1", () => {
  console.log(`片刻 API / Web: http://127.0.0.1:${server.address().port}`);
  if (segmenter) console.log(process.env.SAM3_PREWARM === "1"
    ? "SAM 3 离线检查通过，正在后台加载本地模型。"
    : "SAM 3 离线检查通过，首次识别时加载本地模型。");
});
if (segmenter) server.once("close", segmenter.close);
