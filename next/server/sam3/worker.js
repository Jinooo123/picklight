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

// 限制等候人数和总耗时，避免堆积到超过客户端的 110 秒超时。
const maxWaiting = 3;
const busy = () => Object.assign(new Error("识别队列繁忙，请稍后再试"), { status: 429 });

// 单进程串行推理。使用私有管道，不向局域网开放模型端口。
export function createSegmenter() {
  const env = { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", HF_HUB_OFFLINE: "1" };
  checkInstallation(env);
  let child, pending, idle;
  const waiting = [];
  let retryAt = 0;
  const available = () => Date.now() >= retryAt;
  function releaseWhenIdle() {
    idle = setTimeout(stop, 10 * 60_000).unref();
  }
  function settle(job, err, data) {
    clearTimeout(job.timer);
    job.signal?.removeEventListener("abort", job.cancel);
    if (err) job.reject(err);
    else job.resolve(data);
  }
  function finish(err, data) {
    // 每条命令只对应一行输出。必须先消费已取消任务的结果，才能安全派发下一项。
    settle(pending, err, data);
    pending = null;
    if (waiting.length) dispatch(waiting.shift());
    else releaseWhenIdle();
  }
  function stop() {
    clearTimeout(idle);
    const processToStop = child;
    child = null;
    processToStop?.kill();
    const error = new Error("SAM 3 推理中断");
    if (pending) settle(pending, error);
    pending = null;
    for (const job of waiting.splice(0)) settle(job, error);
  }
  function failed(proc) {
    if (proc !== child) return;
    // 崩溃和推理超时都需短暂冷却。空闲回收会先清除 child。
    retryAt = Date.now() + 60_000;
    console.warn("SAM 3 进程异常或超时，暂停新识别 60 秒。");
    stop();
  }
  function dispatch(job) {
    clearTimeout(idle);
    clearTimeout(job.timer);
    pending = job;
    try {
      if (!child) start();
      job.timer = setTimeout(failed, 90_000, child);
      child.stdin.write(job.line);
    } catch {
      failed(child);
    }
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
  function segment(command, signal, { userId, requestId } = {}) {
    signal?.throwIfAborted();
    if (!available()) throw new Error("SAM 3 正在恢复");
    if (waiting.length >= maxWaiting) throw busy();
    const line = JSON.stringify(command) + "\n";
    return new Promise((resolve, reject) => {
      const job = { line, resolve, reject, signal, userId, requestId };
      job.cancel = () => {
        // 进行中的原生推理不可抢占。立即停止等待，保留进程、缓存和故障超时。
        if (pending === job) return reject(signal.reason);
        const index = waiting.indexOf(job);
        if (index >= 0) settle(waiting.splice(index, 1)[0], signal.reason);
      };
      signal?.addEventListener("abort", job.cancel, { once: true });
      if (!pending) return dispatch(job);
      waiting.push(job);
      job.timer = setTimeout(() => {
        const index = waiting.indexOf(job);
        if (index >= 0) settle(waiting.splice(index, 1)[0], busy());
      }, 15_000);
    });
  }
  // 任务标识仅在对应用户的排队期间有效，不向其他账号暴露进度。
  segment.position = (userId, requestId) => {
    if (!userId || !requestId) return null;
    const current = job => job?.userId === userId && job.requestId === requestId && !job.signal?.aborted;
    if (current(pending)) return 0;
    const index = waiting.findIndex(current);
    return index < 0 ? null : index + 1;
  };
  segment.available = available;
  segment.close = () => {
    retryAt = Infinity;
    process.off("exit", stop);
    stop();
  };
  return segment;
}
