// Run with node --test next/web/test/interaction.test.js. CHROME_BIN overrides the browser path.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import vue from "@vitejs/plugin-vue";
import { build } from "vite";
import { createApp } from "../../server/app.js";

test("桌面登录取消与跨标签页评分", { timeout: 60_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "moment-web-test-"));
  const { app, db } = createApp({ directory });
  let server, browser, exited, timeout;
  t.after(async () => {
    clearTimeout(timeout);
    if (browser) {
      browser.kill();
      await exited;
    }
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const dist = join(directory, "dist");
  await build({
    root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
    plugins: [vue()], logLevel: "error", build: { outDir: dist, emptyOutDir: true },
  });

  const result = Promise.withResolvers();
  const site = express();
  site.get("/__check", (_req, res) =>
    res.sendFile(fileURLToPath(new URL("./interaction.html", import.meta.url))),
  );
  site.post("/__result", express.json(), (req, res) => { res.sendStatus(200); result.resolve(req.body); });
  site.use(express.static(dist), app);
  server = site.listen(0, "127.0.0.1");
  await once(server, "listening");

  const executable = process.env.CHROME_BIN || ({
    darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  }[process.platform] || "google-chrome");
  browser = spawn(executable, [
    "--headless=new", "--disable-popup-blocking", "--disable-background-timer-throttling",
    "--no-first-run", "--user-data-dir=" + join(directory, "profile"),
    "http://127.0.0.1:" + server.address().port + "/__check",
  ], { stdio: "ignore" });
  exited = new Promise(resolve => browser.once("close", resolve));
  browser.once("error", error => result.reject(error));
  browser.once("exit", code => result.reject(new Error("Chrome 提前退出，退出码 " + code)));
  timeout = setTimeout(() => result.reject(new Error("浏览器验收超时")), 40_000);
  const report = await result.promise;
  assert.equal(report.error, undefined, report.error);
  assert.equal(report.passed, true);
});
