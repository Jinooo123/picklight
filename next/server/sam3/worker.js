import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const python = fileURLToPath(new URL(process.platform === "win32"
  ? "../../.venv-sam3/Scripts/python.exe" : "../../.venv-sam3/bin/python", import.meta.url));
export const worker = fileURLToPath(new URL("./worker.py", import.meta.url));
export const backend = process.env.SAM3_BACKEND || (
  process.platform === "darwin" && process.arch === "arm64" ? "mlx" : "onnx"
);
if (!["mlx", "onnx"].includes(backend)) throw new Error("SAM3_BACKEND 仅支持 mlx 或 onnx");

// 只在服务启动时执行一次，缺依赖或权重时不向客户端宣告可用。
function checkInstallation(env) {
  if (!existsSync(python)) throw new Error("未找到 SAM 3 的 Python 环境");
  const check = spawnSync(python, ["-u", worker, "--check", backend], {
    env, windowsHide: true, encoding: "utf8", timeout: 30_000,
  });
  if (check.status !== 0) {
    const reason = check.error?.message || check.stderr?.trim().split(/\r?\n/).at(-1);
    throw new Error(reason || "SAM 3 离线检查失败");
  }
  const result = JSON.parse(check.stdout);
  if (result?.backend !== backend || result.ready !== true) throw new Error("SAM 3 模型尚未就绪");
}

// 单进程串行推理。使用私有管道，不向局域网开放模型端口。
export function createSegmenter() {
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", HF_HUB_OFFLINE: "1" };
  checkInstallation(env);
  let child, pending, idle;
  let retryAt = 0;
  const available = () => Date.now() >= retryAt;
  function releaseWhenIdle() {
    idle = setTimeout(stop, 10 * 60_000).unref();
  }
  function finish(err, data) {
    if (!pending) return;
    const { timer, resolve, reject, signal } = pending;
    pending = null;
    signal?.removeEventListener("abort", stop);
    clearTimeout(timer);
    if (err) reject(err);
    else resolve(data);
    if (child) releaseWhenIdle();
  }
  function stop() {
    clearTimeout(idle);
    const processToStop = child;
    child = null;
    processToStop?.kill();
    finish(new Error("SAM 3 推理中断"));
  }
  function failed(proc) {
    if (proc !== child) return;
    // 崩溃和推理超时都需短暂冷却。主动取消和空闲回收会先清除 child。
    retryAt = Date.now() + 60_000;
    console.warn("SAM 3 进程异常或超时，暂停新识别 60 秒。");
    stop();
  }
  function start() {
    const proc = spawn(python, ["-u", worker, backend], {
      windowsHide: true, stdio: ["pipe", "pipe", "inherit"],
      env,
    });
    child = proc;
    const onFailure = () => failed(proc);
    proc.once("error", onFailure);
    proc.once("exit", onFailure);
    proc.stdin.on("error", onFailure);
    createInterface({ input: proc.stdout }).on("line", line => {
      if (proc !== child || !pending) return;
      try {
        const response = JSON.parse(line);
        if (response.error && response.status === 422 && typeof response.message === "string")
          finish(Object.assign(new Error(response.message), { status: 422 }));
        else if (response.error) finish(new Error("SAM 3 未能处理媒体"));
        else finish(null, response);
      } catch { failed(proc); }
    });
  }
  process.once("exit", stop);
  if (env.SAM3_PREWARM === "1") {
    start();
    releaseWhenIdle();
  }
  function segment(command, signal) {
    signal?.throwIfAborted();
    if (!available()) throw new Error("SAM 3 正在恢复");
    if (pending) throw Object.assign(new Error("正在处理其他媒体，请稍后再试"), { status: 429 });
    const line = JSON.stringify(command) + "\n";
    clearTimeout(idle);
    if (!child) start();
    return new Promise((resolve, reject) => {
      // 仅允许持有本次任务的连接中止推理。旧进程的迟到事件由 proc 身份检查过滤。
      pending = { resolve, reject, signal, timer: setTimeout(failed, 90_000, child) };
      signal?.addEventListener("abort", stop, { once: true });
      child.stdin.write(line);
    });
  }
  segment.available = available;
  segment.close = () => {
    retryAt = Infinity;
    process.off("exit", stop);
    stop();
  };
  return segment;
}
