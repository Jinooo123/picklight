import { readFileSync } from "node:fs";

export function loadCommonJs(path) {
  const source = readFileSync(path, "utf8");
  const module = { exports: {} };
  const factory = new Function("module", "exports", source);
  factory(module, module.exports);
  return module.exports;
}
