import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { python, worker, backend } from "./worker.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const env = { ...process.env, PYTHONUTF8: "1" };
function run(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

// MLX 的依赖标记会跳过 Rosetta 下的 x86 Python。建环境前先检查实际解释器架构。
function compatible(cmd, args, existing = false) {
  const checks = [
    "struct.calcsize('P') == 8",
    existing && backend === "onnx" ? "sys.version_info >= (3, 11)" : "sys.version_info[:2] == (3, 13)",
  ];
  if (backend === "mlx") checks.push("sys.platform == 'darwin'", "platform.machine() == 'arm64'");
  const check = `import platform, struct, sys; sys.exit(not (${checks.join(" and ")}))`;
  return spawnSync(cmd, [...args, "-I", "-c", check], {
    env, windowsHide: true, stdio: "ignore", timeout: 10_000,
  }).status === 0;
}

const required = backend === "mlx" ? "Mac 原生 arm64 Python 3.13" : "64 位 Python 3.13";
if (existsSync(python)) {
  if (!compatible(python, [], true))
    throw new Error(`现有 .venv-sam3 与 ${backend} 不兼容，请使用 ${required} 重建该虚拟环境`);
} else {
  const choices = process.env.SAM3_PYTHON ? [[process.env.SAM3_PYTHON]] : [
    ...(process.platform === "win32" ? [["py", "-3.13"]] : []),
    ["python3.13"], ["python3"], ["python"],
    [path.join(homedir(), "miniconda3", process.platform === "win32" ? "python.exe" : "bin/python")],
  ];
  const runtime = choices.find(([cmd, ...args]) => compatible(cmd, args));
  if (!runtime) throw new Error(`需要 ${required}，可用 SAM3_PYTHON 指定解释器的完整路径`);
  run(runtime[0], [...runtime.slice(1), "-m", "venv", ".venv-sam3"]);
}
console.log("准备 SAM 3 模型及依赖，首次下载约 4 GB，后续使用本机缓存。", backend);
run(python, ["-m", "pip", "install", "--only-binary=:all:", "-r", "server/sam3/requirements-" + backend + ".txt"]);
run(python, ["-u", worker, "--prepare", backend]);
