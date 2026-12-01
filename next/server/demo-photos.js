import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const assetRoot = fileURLToPath(
  new URL("../web/public/images/", import.meta.url),
);
// 仅添加带“示例”标签的独立演示记录，不修改用户已有内容。
export function installDemoPhotos(db, uploads) {
  const demo = db
    .prepare("SELECT id FROM users WHERE username='demo' AND role='USER'")
    .get();
  const river = db
    .prepare("SELECT id FROM users WHERE username='river' AND role='USER'")
    .get();
  if (!demo || !river) return 0;
  const samples = [
    [
      "campus-sunset.png",
      "校园的晚霞，又温柔了一次",
      "晚课结束后停下脚步，天空替今天写下了一个温柔的句号。",
      ["校园", "日落"],
      demo.id,
    ],
    [
      "library-afternoon.png",
      "期末周，也有安静的光",
      "把待办事项放在一边，先收藏这一刻的阳光。",
      ["学习", "日常"],
      river.id,
    ],
    [
      "campus-blossom.png",
      "春日校园，花开的时候",
      "花树下的人来来往往，今天的风把校园吹成了粉色。",
      ["校园", "花开"],
      demo.id,
    ],
    [
      "campus-track.png",
      "操场的傍晚，慢慢走就好",
      "和朋友绕着跑道走了一圈，聊完今天，也聊了聊以后。",
      ["运动", "校园"],
      river.id,
    ],
    [
      "campus-cat.png",
      "校园里的猫，又睡了一个下午",
      "今天遇见的最会享受生活的同学，正在窗边认真晒太阳。",
      ["日常", "萌宠"],
      demo.id,
    ],
  ];
  mkdirSync(uploads, { recursive: true });
  let count = 0;
  for (const [file, title, body, tags, owner] of samples) {
    if (!existsSync(path.join(assetRoot, file))) continue;
    if (
      db
        .prepare("SELECT id FROM posts WHERE user_id=? AND title=?")
        .get(owner, title)
    )
      continue;
    const name = "demo-" + file;
    copyFileSync(path.join(assetRoot, file), path.join(uploads, name));
    const at = new Date(Date.now() - count * 3600000).toISOString();
    db.exec("BEGIN");
    try {
      const id = Number(
        db
          .prepare(
            "INSERT INTO posts(user_id,title,body,tags,created_at,updated_at) VALUES(?,?,?,?,?,?)",
          )
          .run(owner, title, body, JSON.stringify([...tags, "示例"]), at, at)
          .lastInsertRowid,
      );
      db.prepare(
        "INSERT INTO media(user_id,post_id,url,type) VALUES(?,?,?,?)",
      ).run(owner, id, "/uploads/" + name, "image");
      db.exec("COMMIT");
      count++;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  return count;
}
