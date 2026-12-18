import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const retention = 30 * 86400_000;
// 仅处理服务上传的随机文件名。系统样图、仍在使用的媒体和未知来源的旧文件均保留。
const eligible = `post_id IS NULL AND detached_at IS NOT NULL AND detached_at <= ?`;

export async function cleanupMedia(directory, { apply = false, time = Date.now() } = {}) {
  const filename = path.join(directory, "moment.sqlite");
  if (!existsSync(filename)) return 0;
  const db = new DatabaseSync(filename, { readOnly: !apply });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const columns = new Set(db.prepare("PRAGMA table_info(media)").all().map(row => row.name));
    if (!columns.has("detached_at") || !columns.has("retired_at"))
      throw new Error("请先启动新版服务完成数据库升级，再清理附件。");
    const cutoff = new Date(time - retention).toISOString();
    const files = db.prepare("SELECT id, url FROM media WHERE " + eligible).all(cutoff)
      .filter(row => /^\/uploads\/[a-f0-9]{32}\.(jpg|png|mp4)$/.test(row.url));
    if (!apply) return files.length;
    const stamp = new Date(time).toISOString();
    // 先标记不可再绑定，避免与作品保存、草稿续期并发。文件移除失败时允许下次重试。
    const retire = db.prepare("UPDATE media SET retired_at=? WHERE id=? AND " + eligible);
    const done = db.prepare("UPDATE media SET detached_at=NULL WHERE id=? AND retired_at=?");
    let count = 0;
    for (const { id, url } of files) {
      if (!retire.run(stamp, id, cutoff).changes) continue;
      const name = path.basename(url);
      await rm(path.join(directory, "uploads", name), { force: true });
      await rm(path.join(directory, "thumbnails", name + ".webp"), { force: true });
      // 留下媒体 ID，避免旧草稿错误地关联到复用这个 ID 的新文件。
      done.run(id, stamp);
      count++;
    }
    return count;
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const apply = process.argv.length === 3 && process.argv[2] === "--apply";
  try {
    const count = await cleanupMedia(fileURLToPath(new URL("../data/", import.meta.url)), { apply });
    console.log(apply ? `已清理 ${count} 个过期附件。` : `有 ${count} 个未绑定附件超过 30 天未续期。本次只预览，不会删除文件。`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
