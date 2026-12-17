import { installDemoPhotos } from "./demo-photos.js";
import { hasVideoData } from "./mp4.js";
import { createRegionStore, parsePrompt, subjectTerms } from "./sam3/regions.js";
import express from "express";
import multer from "multer";
import { DatabaseSync } from "node:sqlite";
import {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
  createHash,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
const compress = promisify(gzip);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicPostSQL = "p.status='PUBLISHED' AND u.status='ACTIVE'";
const hash = (p) => {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(p, salt, 64).toString("hex");
};
const verify = (p, h) => {
  const [s, v] = h.split(":");
  return timingSafeEqual(scryptSync(p, s, 64), Buffer.from(v, "hex"));
};
const digest = (t) => createHash("sha256").update(t).digest("hex");
const validRequestId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id);
function isoMediaFormat(buffer) {
  if (buffer.length < 16 || buffer.toString("latin1", 4, 8) !== "ftyp") return;
  let size = buffer.readUInt32BE(0) || buffer.length;
  let firstBrand = 8;
  if (size === 1) {
    if (buffer.length < 24) return;
    size = Number(buffer.readBigUInt64BE(8));
    firstBrand = 16;
  }
  if (size < firstBrand + 8 || size > buffer.length || size % 4 !== 0) return;
  let mp4 = false;
  for (let offset = firstBrand; offset < size; offset += 4) {
    if (offset === firstBrand + 4) continue; // minor_version 不是兼容品牌。
    const brand = buffer.toString("latin1", offset, offset + 4);
    if (/^(he[iv][cmsx]|mif[12]|msf1|avif|avis|miaf)$/.test(brand))
      return "image";
    if (/^(mp4[12]|isom|iso[2-9]|avc1|M4V )$/.test(brand)) mp4 = true;
  }
  if (mp4) return "mp4";
}

export function createApp({
  directory = path.join(root, "data"),
  seed = false,
  clock = () => Date.now(),
  segmenter = null,
} = {}) {
  mkdirSync(directory, { recursive: true });
  const uploads = path.join(directory, "uploads");
  mkdirSync(uploads, { recursive: true });
  const db = new DatabaseSync(path.join(directory, "moment.sqlite"));
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(readFileSync(path.join(root, "server/schema.sql"), "utf8"));
  const one = (q, ...p) => db.prepare(q).get(...p),
    all = (q, ...p) => db.prepare(q).all(...p),
    run = (q, ...p) => db.prepare(q).run(...p);
  const clockMs = () => {
    const value = Number(clock());
    if (!Number.isFinite(value)) throw new TypeError("clock must return a finite timestamp");
    return value;
  };
  const now = () => new Date(clockMs()).toISOString();
  const isSealed = (post, asOf = now()) => post.unlock_at != null && post.unlock_at > asOf;
  const openedPostSQL = (asOf = now()) =>
    `(p.unlock_at IS NULL OR p.unlock_at <= '${asOf.replaceAll("'", "''")}')`;
  transaction("BEGIN IMMEDIATE", () => {
    const regionFields = new Set(all("PRAGMA table_info(photo_regions)").map(column => column.name));
    for (const field of ["shape", "geometry", "cutout"]) {
      if (!regionFields.has(field)) db.exec(`ALTER TABLE photo_regions ADD COLUMN ${field} BLOB`);
    }
    if (!all("PRAGMA table_info(comment_photo_anchors)").some(column => column.name === "subject"))
      db.exec("ALTER TABLE comment_photo_anchors ADD COLUMN subject TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS anchors_subject ON comment_photo_anchors(subject COLLATE NOCASE) WHERE subject IS NOT NULL");
    if (!all("PRAGMA table_info(comment_photo_anchors)").some(column => column.name === "region_id"))
      db.exec("ALTER TABLE comment_photo_anchors ADD COLUMN region_id TEXT REFERENCES photo_regions(id)");
    if (!all("PRAGMA table_info(media)").some(column => column.name === "position")) {
      db.exec("ALTER TABLE media ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
      db.exec("UPDATE media SET position=(SELECT count(*) FROM media prior WHERE prior.post_id=media.post_id AND prior.id<media.id) WHERE post_id IS NOT NULL");
    }
    if (!all("PRAGMA table_info(audit)").some(column => column.name === "reason"))
      db.exec("ALTER TABLE audit ADD COLUMN reason TEXT NOT NULL DEFAULT ''");
    if (!all("PRAGMA table_info(topics)").some(column => column.name === "creator_id"))
      db.exec("ALTER TABLE topics ADD COLUMN creator_id INTEGER REFERENCES users(id)");
    if (!all("PRAGMA table_info(posts)").some(column => column.name === "unlock_at"))
      db.exec("ALTER TABLE posts ADD COLUMN unlock_at TEXT");
    if (!all("PRAGMA table_info(post_requests)").some(column => column.name === "revision")) {
      // 旧协议仅支持原样确认，没有记录可安全覆盖详情编辑的修订号。
      db.exec("ALTER TABLE post_requests ADD COLUMN revision INTEGER");
    }
  });
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    if (req.path.startsWith("/api/") || req.path.startsWith("/uploads/"))
      res.set("Cache-Control", "private, no-store");
    next();
  });
  const fail = (status, message) => {
    throw Object.assign(new Error(message), { status });
  };
  const success = data => ({ code: 0, message: "成功", data });
  const ok = (res, data) => res.json(success(data));
  // 图层掩码含有大量重复数据。保留原 JSON 协议，按客户端能力异步压缩。
  async function sendLayers(req, res, data) {
    res.vary("Accept-Encoding");
    if (!data.length || req.acceptsEncodings("gzip", "identity") !== "gzip")
      return ok(res, data);
    const json = JSON.stringify(success(data));
    res.type("json");
    if (Buffer.byteLength(json) < 4096) return res.send(json);
    const encoded = await compress(json, { level: 3 });
    if (!res.destroyed) res.set("Content-Encoding", "gzip").send(encoded);
  }
  const words = () =>
    readFileSync(path.join(root, "server/blocked-words.txt"), "utf8")
      .split(/\r?\n/)
      .filter((x) => x && !x.startsWith("#"));
  function text(value, max = 2000, { countCodePoints = false } = {}) {
    const raw = typeof value === "string" ? value.trim() : "";
    const v = raw.normalize("NFKC");
    const length = countCodePoints ? Array.from(v).length : raw.length;
    if (!length || length > max)
      fail(400, `请填写 1-${max} 字内容`);
    if (words().some((w) => v.toLowerCase().includes(w.toLowerCase())))
      fail(400, "内容含有不适宜词语，请调整后重试");
    return v;
  }
  function credentials(b) {
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(b.username || ""))
      fail(400, "账号须为 3-20 位字母、数字或下划线");
    if (
      typeof b.password !== "string" ||
      b.password.length < 8 ||
      b.password.length > 64
    )
      fail(400, "密码须为 8-64 位");
  }
  const safe = (u) => ({
    id: u.id,
    username: u.username,
    nickname: u.nickname,
    role: u.role,
    status: u.status,
    createdAt: u.created_at,
  });
  function sessionUser(req) {
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    return one(
      "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>?",
      digest(token),
      now(),
    );
  }
  function auth(req, res, next) {
    req.user = sessionUser(req);
    if (!req.user || req.user.status !== "ACTIVE")
      return next(Object.assign(new Error("请重新登录"), { status: 401 }));
    next();
  }
  function admin(req, res, next) {
    if (req.user.role !== "ADMIN")
      return next(Object.assign(new Error("仅管理员可操作"), { status: 403 }));
    next();
  }
  function event(u, action) {
    if (u.role !== "USER") return;
    try {
      run(
        "INSERT INTO events(user_id,action,created_at) VALUES(?,?,?)",
        u.id,
        action,
        now(),
      );
    } catch (error) {
      // 统计在主业务提交后执行，此处只记录排障信息。
      console.error("统计事件写入失败", {
        eventId: randomUUID(),
        action,
        code: error.code,
        sqliteCode: error.errcode,
      });
    }
  }
  function session(u) {
    const token = randomBytes(32).toString("hex");
    run(
      "INSERT INTO sessions VALUES(?,?,?)",
      digest(token),
      u.id,
      new Date(clockMs() + 7 * 86400000).toISOString(),
    );
    event(u, "LOGIN");
    return { token, user: safe(u) };
  }
  function visible(id) {
    const p = one(
      `SELECT p.* FROM posts p JOIN users u ON u.id=p.user_id WHERE p.id=? AND ${publicPostSQL}`,
      id,
    );
    if (!p) fail(404, "内容不存在或已下架");
    return p;
  }
  function readablePost(id) {
    const post = visible(id);
    if (isSealed(post)) fail(404, "时光胶囊尚未开启");
    return post;
  }
  function mapped(p, viewer, asOf = now()) {
    const a = one("SELECT nickname,status FROM users WHERE id=?", p.user_id);
    const { id, user_id, topic_id, status, created_at, updated_at, unlock_at: unlockAt } = p;
    const sealed = isSealed(p, asOf);
    const capsule = { unlockAt, unlock_at: unlockAt, isCapsule: Boolean(unlockAt), sealed, locked: sealed, serverTime: asOf };
    const card = { id, user_id, topic_id, status, created_at, updated_at, author: a.nickname, ...capsule };
    const unavailableCapsule = Boolean(unlockAt) && (status !== "PUBLISHED" || a.status !== "ACTIVE");
    if (sealed || unavailableCapsule)
      return { ...card, title: "", body: "", tags: [], media: [], average: 0, ratingCount: 0, commentCount: 0, myScore: 0 };
    const r = one(
      "SELECT coalesce(round(avg(score),1),0) average,count(*) count FROM visible_ratings WHERE post_id=?",
      p.id,
    );
    return {
      ...card,
      title: p.title,
      body: p.body,
      tags: JSON.parse(p.tags),
      media: all(
        "SELECT id,url,type FROM media WHERE post_id=? ORDER BY position,id",
        p.id,
      ),
      average: r.average,
      ratingCount: r.count,
      commentCount: one(
        "SELECT count(*) n FROM visible_comments WHERE post_id=?",
        p.id,
      ).n,
      myScore: viewer
        ? one(
            "SELECT score FROM visible_ratings WHERE post_id=? AND user_id=?",
            p.id,
            viewer,
          )?.score || 0
        : 0,
    };
  }
  const page = (req) => {
    const p = Number(req.query.page || 1),
      s = Number(req.query.pageSize || 12);
    if (
      !Number.isInteger(p) ||
      p < 1 ||
      !Number.isInteger(s) ||
      s < 1 ||
      s > 50
    )
      fail(400, "分页参数错误");
    return [p, s];
  };
  function listing(req, isAdmin = false, mine = false) {
    const [p, s] = page(req),
      asOf = now(),
      opened = openedPostSQL(asOf),
      where = [],
      params = [];
    if (!isAdmin) {
      where.push(
        mine ? "p.status!='DELETED'" : publicPostSQL,
      );
    }
    if (mine) {
      where.push("p.user_id=?");
      params.push(req.user.id);
    }
    if (req.query.id !== undefined) {
      const id = Number(req.query.id);
      if (typeof req.query.id !== "string" || !Number.isSafeInteger(id) || id < 1)
        fail(400, "动态 ID 无效");
      where.push("p.id=?");
      params.push(id);
    }
    if (req.query.q) {
      const terms = subjectTerms(String(req.query.q));
      where.push(
        `(u.nickname LIKE ? OR (${opened} AND (p.title LIKE ? OR p.body LIKE ? OR EXISTS(SELECT 1 FROM json_each(p.tags) WHERE value LIKE ?)
          OR EXISTS (SELECT 1 FROM visible_comments c JOIN comment_photo_anchors a ON a.comment_id=c.id
                     JOIN media m ON m.id=a.media_id AND m.post_id=c.post_id
                     WHERE c.post_id=p.id AND (a.subject LIKE ? OR a.subject COLLATE NOCASE IN (${terms.map(() => "?").join(",")}))))))`,
      );
      params.push(...Array(5).fill("%" + req.query.q + "%"), ...terms);
    }
    if (req.query.tag) {
      const tags = [].concat(req.query.tag).filter(Boolean);
      // A post matches when every requested tag is present in its stored tags.
      if (tags.length) {
        where.push(opened, "NOT EXISTS (SELECT value FROM json_each(?) EXCEPT SELECT value FROM json_each(p.tags))");
        params.push(JSON.stringify(tags));
      }
    }
    if (req.query.topic) {
      where.push("p.topic_id=?", opened);
      params.push(String(req.query.topic));
    }
    if (req.query.from && req.query.to && req.query.from > req.query.to)
      fail(400, "开始日期不能晚于结束日期");
    for (const [key, op] of [
      ["from", ">="],
      ["to", "<="],
    ])
      if (req.query[key]) {
        const value = req.query[key];
        const parsed = new Date(value + "T00:00:00Z");
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
          Number.isNaN(parsed.getTime()) ||
          parsed.toISOString().slice(0, 10) !== value
        )
          fail(400, "日期格式错误");
        where.push(`date(p.created_at,'+8 hours') ${op} ?`);
        params.push(req.query[key]);
      }
    if (isAdmin && req.query.status) {
      where.push("p.status=?");
      params.push(String(req.query.status));
    }
    const orders = {
      latest: "p.created_at DESC,p.id DESC",
      rating:
        `CASE WHEN ${opened} THEN (SELECT coalesce(avg(score),0) FROM visible_ratings WHERE post_id=p.id) ELSE 0 END DESC,p.created_at DESC,p.id DESC`,
      comments:
        `CASE WHEN ${opened} THEN (SELECT count(*) FROM visible_comments WHERE post_id=p.id) ELSE 0 END DESC,p.created_at DESC,p.id DESC`,
    };
    const sort = String(req.query.sort || "latest");
    if (!Object.hasOwn(orders, sort)) fail(400, "排序方式错误");
    const withOrder = !mine && !isAdmin && req.query.includeOrder === "1";
    let snapshotMaxId;
    if (withOrder && sort === "latest" && req.query.snapshotMaxId !== undefined) {
      const bound = req.query.snapshotMaxId;
      snapshotMaxId = Number(bound);
      if (typeof bound !== "string" || !/^\d+$/.test(bound) || !Number.isSafeInteger(snapshotMaxId))
        fail(400, "分页快照上限无效");
      where.push("p.id <= ?");
      params.push(snapshotMaxId);
    }
    const base =
      " FROM posts p JOIN users u ON u.id=p.user_id" +
      (where.length ? " WHERE " + where.join(" AND ") : "");
    if (withOrder) {
      // 用同一次读取的排序生成当前页和版本。翻页时只需传递摘要。
      return transaction("BEGIN", () => {
        const ids = all("SELECT p.id" + base + " ORDER BY " + orders[sort], ...params).map(row => row.id);
        const pageIds = ids.slice((p - 1) * s, p * s);
        const rows = all(
          "SELECT p.* FROM json_each(?) positions JOIN posts p ON p.id=positions.value ORDER BY positions.key",
          JSON.stringify(pageIds),
        );
        const result = { items: rows.map(row => mapped(row, req.user?.id, asOf)), page: p, pageSize: s,
          total: ids.length, orderVersion: digest(ids.join(",")) };
        if (sort === "latest") result.snapshotMaxId = snapshotMaxId ?? ids.reduce((max, id) => Math.max(max, id), 0);
        return result;
      });
    }
    return {
      items: all(
        "SELECT p.*" + base + " ORDER BY " + orders[sort] + " LIMIT ? OFFSET ?",
        ...params,
        s,
        (p - 1) * s,
      ).map((x) => mapped(x, req.user?.id, asOf)),
      page: p,
      pageSize: s,
      total: one("SELECT count(*) n" + base, ...params).n,
    };
  }
  const attempts = new Map();
  function limit(req, res, next) {
    const k = req.ip,
      t = Date.now();
    let v = attempts.get(k);
    if (!v || t - v.at > 600000) {
      v = { at: t, n: 0 };
      attempts.set(k, v);
    }
    if (++v.n > 40)
      return res
        .status(429)
        .json({ code: 429, message: "操作过于频繁，请稍后重试", data: null });
    next();
  }
  app.get("/api/health", (req, res) => ok(res, { status: "UP", name: "片刻" }));
  app.post("/api/auth/register", limit, (req, res) => {
    credentials(req.body);
    const nickname = text(req.body.nickname || req.body.username, 20);
    if (one("SELECT id FROM users WHERE username=?", req.body.username))
      fail(409, "账号已存在");
    const id = Number(
      run(
        "INSERT INTO users(username,nickname,password,created_at) VALUES(?,?,?,?)",
        req.body.username,
        nickname,
        hash(req.body.password),
        now(),
      ).lastInsertRowid,
    );
    ok(res, session(one("SELECT * FROM users WHERE id=?", id)));
  });
  app.post("/api/auth/login", limit, (req, res) => {
    credentials(req.body);
    const u = one("SELECT * FROM users WHERE username=?", req.body.username);
    if (!u || !verify(req.body.password, u.password) || u.status !== "ACTIVE")
      fail(401, "账号、密码错误或账号不可用");
    ok(res, session(u));
  });
  app.post("/api/auth/logout", auth, (req, res) => {
    run(
      "DELETE FROM sessions WHERE token=?",
      digest(req.headers.authorization.replace(/^Bearer /, "")),
    );
    ok(res, null);
  });
  app.get("/api/me", auth, (req, res) => ok(res, safe(req.user)));
  app.put("/api/me/password", auth, (req, res) => {
    credentials({ username: req.user.username, password: req.body.password });
    if (!verify(req.body.oldPassword || "", req.user.password))
      fail(400, "原密码错误");
    run(
      "UPDATE users SET password=? WHERE id=?",
      hash(req.body.password),
      req.user.id,
    );
    run("DELETE FROM sessions WHERE user_id=?", req.user.id);
    ok(res, null);
  });
  app.get("/api/me/posts", auth, (req, res) =>
    ok(res, listing(req, false, true)),
  );
  const publicTopicPosts = (asOf) => `FROM posts p JOIN users u ON u.id=p.user_id
    WHERE ${publicPostSQL} AND ${openedPostSQL(asOf)}`;
  const topicSelect = (asOf) => `SELECT t.*, creator.nickname AS creatorName,
    (SELECT count(*) ${publicTopicPosts(asOf)} AND p.topic_id=t.id) AS postCount
    FROM topics t LEFT JOIN users creator ON creator.id=t.creator_id`;
  function getTopic(id, asOf = now()) {
    const topic = one(topicSelect(asOf) + " WHERE t.id=?", id);
    if (!topic) fail(404, "话题不存在");
    return topic;
  }
  app.get("/api/topics", (req, res) => {
    const asOf = now();
    ok(res, all(topicSelect(asOf) + " ORDER BY t.id"));
  });
  app.post("/api/topics", auth, (req, res) => {
    const title = text(req.body?.title, 60);
    const description = text(req.body?.description, 300);
    const created = run("INSERT INTO topics(title,description,creator_id) VALUES(?,?,?)",
      title, description, req.user.id);
    ok(res, getTopic(Number(created.lastInsertRowid)));
  });
  app.get("/api/topics/:id", (req, res) => ok(res, getTopic(req.params.id)));
  app.get("/api/topics/:id/posts", (req, res) => {
    const asOf = now();
    const topic = getTopic(req.params.id, asOf);
    const [, size] = page(req);
    let boundary = "";
    const params = [topic.id];
    if (req.query.before !== undefined) {
      const parts = String(req.query.before).split("~");
      const [time, id] = parts;
      if (parts.length !== 2 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(time)
        || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
        fail(400, "翻页位置无效");
      boundary = " AND (p.created_at,p.id) < (?,?)";
      params.push(time, Number(id));
    }
    const rows = all(`SELECT p.* ${publicTopicPosts(asOf)} AND p.topic_id=? ${boundary}
      ORDER BY p.created_at DESC,p.id DESC LIMIT ?`, ...params, size + 1);
    const items = rows.slice(0, size).map(row => mapped(row, undefined, asOf));
    const last = items.at(-1);
    ok(res, { topic, items, nextCursor: rows.length > size ? last.created_at + "~" + last.id : null });
  });
  app.get("/api/tags", (req, res) => {
    const asOf = now();
    ok(
      res,
      all(
        `SELECT j.value name,count(*) count FROM posts p JOIN users u ON u.id=p.user_id,json_each(p.tags) j WHERE ${publicPostSQL} AND ${openedPostSQL(asOf)} GROUP BY j.value ORDER BY count DESC LIMIT 20`,
      ),
    );
  });
  app.get("/api/posts", (req, res) => ok(res, listing(req)));
  const canInfer = () => !!segmenter && segmenter.available?.() !== false;
  app.get("/api/posts/:id", (req, res) => {
    const token = String(req.headers.authorization || "").replace(
      /^Bearer /,
      "",
    );
    const viewer = one(
      "SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.status='ACTIVE'",
      digest(token),
      now(),
    );
    const detail = transaction("BEGIN", () => {
      const post = mapped(visible(req.params.id), viewer?.id);
      const photos = post.media.filter(item => item.type === "image");
      if (photos.length) {
        const counts = all(
          `SELECT a.media_id, count(*) AS total FROM visible_comments c
           JOIN comment_photo_anchors a ON a.comment_id=c.id
           WHERE c.post_id=? GROUP BY a.media_id`, post.id,
        );
        const byMedia = new Map(counts.map(row => [row.media_id, row.total]));
        for (const photo of photos) {
          photo.noteCount = byMedia.get(photo.id) ?? 0;
          if (canInfer()) photo.canSegment = true;
        }
      }
      return post;
    });
    ok(res, detail);
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 30 * 1024 * 1024, files: 1 },
  });
  app.post("/api/media", auth, upload.single("file"), (req, res) => {
    const f = req.file;
    if (!f) fail(400, "请选择文件");
    const b = f.buffer;
    let ext, type;
    if (
      b.length > 8 &&
      b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ) {
      ext = "png";
      type = "image";
    } else if (b[0] === 255 && b[1] === 216 && b[2] === 255) {
      ext = "jpg";
      type = "image";
    } else {
      const format = isoMediaFormat(b);
      if (format === "image") fail(400, "暂不支持 HEIC、HEIF 或 AVIF 照片，请转为 JPEG 或 PNG 后再上传");
      if (format !== "mp4") fail(400, "仅支持 JPEG、PNG 图片和 MP4 视频");
      if (!hasVideoData(b)) fail(400, "视频不完整或没有画面，请重新选择可播放的 MP4 视频");
      ext = format;
      type = "video";
    }
    if (type === "image" && b.length > 10 * 1024 * 1024)
      fail(400, "图片不能超过 10MB");
    const name = randomBytes(16).toString("hex") + "." + ext;
    writeFileSync(path.join(uploads, name), b);
    const url = "/uploads/" + name;
    const id = Number(
      run(
        "INSERT INTO media(user_id,url,type) VALUES(?,?,?)",
        req.user.id,
        url,
        type,
      ).lastInsertRowid,
    );
    ok(res, { id, url, type });
  });
  app.get("/uploads/:name", (req, res) => {
    const m = one(
      "SELECT m.*,p.status post_status,p.unlock_at,u.status user_status FROM media m LEFT JOIN posts p ON p.id=m.post_id LEFT JOIN users u ON u.id=p.user_id WHERE m.url=?",
      "/uploads/" + req.params.name,
    );
    if (!m) fail(404, "文件不存在");
    if (m.post_id) {
      if (m.post_status !== "PUBLISHED" || m.user_status !== "ACTIVE" || isSealed(m))
        fail(404, "文件不可见");
    } else {
      const t = String(req.query.token || "");
      const s = one(
        "SELECT user_id FROM sessions WHERE token=? AND expires_at>?",
        digest(t),
        now(),
      );
      if (s?.user_id !== m.user_id) fail(403, "无权访问此文件");
    }
    res.sendFile(path.join(uploads, req.params.name));
  });
  function unlockTime(value, previous = null) {
    if (value === undefined) return previous;
    if (value === null) return null;
    const isoWithZone = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
    const match = typeof value === "string" && isoWithZone.exec(value);
    if (!match) fail(400, "请填写带时区的有效开启时间");
    const time = Date.parse(value);
    // Date.parse 会把 2 月 30 日滚动到 3 月，按输入的日期单独校验。
    if (!Number.isFinite(time) || new Date(match[1]).toISOString().slice(0, 10) !== match[1])
      fail(400, "请填写带时区的有效开启时间");
    const iso = new Date(time).toISOString();
    if (iso.length !== 24 || (iso !== previous && time <= clockMs())) fail(400, "开启时间必须晚于当前时间");
    return iso;
  }
  function save(req, existing) {
    let id = existing?.id;
    if (existing && existing.user_id !== req.user.id) fail(403, "只能编辑自己的内容");
    if (existing && isSealed(existing)) fail(409, "时光胶囊开启后才能编辑");
    const unlockAt = unlockTime(req.body?.unlockAt, existing?.unlock_at);
    const b = req.body ?? {},
      title = text(b.title, 60),
      body = b.body ? text(b.body, 2000) : "";
    if (!Array.isArray(b.tags) || b.tags.length > 5) fail(400, "最多 5 个标签");
    const tags = [...new Set(b.tags.map((t) => text(t, 16)))];
    const media = b.mediaIds || [];
    if (
      !Array.isArray(media) ||
      media.length > 9 ||
      media.some((x) => !Number.isInteger(x)) ||
      new Set(media).size !== media.length
    )
      fail(400, "媒体参数错误");
    if (!body && !media.length) fail(400, "请添加文字或媒体");
    const files = media.map((mid) => {
      const m = one("SELECT * FROM media WHERE id=?", mid);
      if (!m || m.user_id !== req.user.id || (m.post_id && m.post_id !== id))
        fail(403, "媒体归属错误");
      return m;
    });
    if (files.some((x) => x.type === "video") && files.length !== 1)
      fail(400, "视频不能与其他媒体混发");
    const topicId = b.topicId === undefined ? existing?.topic_id : b.topicId;
    const topic = topicId == null || topicId === "" ? null : Number(topicId);
    if (topic !== null && (!Number.isSafeInteger(topic) || topic < 1 || !one("SELECT id FROM topics WHERE id=?", topic)))
      fail(400, "主题不存在");
    if (id) {
      run(
        "UPDATE posts SET title=?,body=?,tags=?,topic_id=?,unlock_at=?,updated_at=? WHERE id=?",
        title,
        body,
        JSON.stringify(tags),
        topic,
        unlockAt,
        now(),
        id,
      );
      // 只解绑移除的媒体。留言以图片 ID 定位，保留的图片及其留言仍属原作品。
      run(
        "UPDATE media SET post_id=NULL WHERE post_id=? AND id NOT IN (SELECT value FROM json_each(?))",
        id, JSON.stringify(media),
      );
    } else {
      const createdAt = now();
      id = Number(
        run(
          "INSERT INTO posts(user_id,title,body,tags,topic_id,unlock_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
          req.user.id,
          title,
          body,
          JSON.stringify(tags),
          topic,
          unlockAt,
          createdAt,
          createdAt,
        ).lastInsertRowid,
      );
    }
    files.forEach((m, position) => run("UPDATE media SET post_id=?,position=? WHERE id=?", id, position, m.id));
    return id;
  }
  app.post("/api/posts", auth, (req, res) => {
    const { requestId, requestRevision, title, body, tags, topicId, mediaIds, unlockAt } = req.body ?? {};
    if (requestId !== undefined && !validRequestId(requestId)) fail(400, "投稿请求标识无效");
    if (requestRevision !== undefined && (!requestId || !Number.isSafeInteger(requestRevision) || requestRevision < 1))
      fail(400, "投稿修订号必须与请求标识一起提供，且为正整数");
    const { post, created } = transaction("BEGIN IMMEDIATE", () => {
      let payloadHash;
      if (requestId !== undefined) {
        payloadHash = digest(JSON.stringify([title, body ?? "", tags, topicId ?? null, mediaIds ?? [], unlockAt ?? null]));
        const previous = one(
          "SELECT post_id,payload_hash,revision FROM post_requests WHERE user_id=? AND request_id=?",
          req.user.id, requestId,
        );
        if (previous) {
          let post = visible(previous.post_id);
          if (previous.revision !== null && requestRevision !== undefined && requestRevision < previous.revision)
            fail(409, "已收到更新的投稿，请查看已发布作品");
          const newer = previous.revision !== null && requestRevision !== undefined && requestRevision > previous.revision;
          // 旧版话题投稿只记录五个原始字段的摘要，不含开启时间。
          const samePayload = previous.payload_hash === payloadHash ||
            (unlockAt == null && previous.payload_hash === digest(JSON.stringify([title, body, tags, topicId, mediaIds])));
          if (!samePayload) {
            if (previous.revision === null) fail(409, "作品已另行编辑，请打开已发布作品确认修改");
            if (!newer) fail(409, "同一请求标识不能提交不同的作品");
            save(req, post);
            post = visible(post.id);
          }
          // 即使用户改回了首次提交的文字，也必须记录较新的修订号，阻止迟到的中间版本。
          if (newer)
            run("UPDATE post_requests SET payload_hash=?,revision=? WHERE user_id=? AND request_id=?",
              payloadHash, requestRevision, req.user.id, requestId);
          return { post: mapped(post, req.user.id), created: false };
        }
      }
      const id = save(req);
      if (requestId !== undefined)
        run(
          "INSERT INTO post_requests(user_id,request_id,payload_hash,post_id,revision) VALUES(?,?,?,?,?)",
          req.user.id, requestId, payloadHash, id, requestRevision ?? 1,
        );
      return { post: mapped(visible(id), req.user.id), created: true };
    });
    if (created) event(req.user, "POST_CREATE");
    ok(res, post);
  });
  app.put("/api/posts/:id", auth, (req, res) => {
    const id = transaction("BEGIN IMMEDIATE", () => {
      const id = save(req, visible(req.params.id));
      // 作品已从详情编辑过，旧发布表单还能确认原请求，但不能覆盖这次编辑。
      run("UPDATE post_requests SET revision=NULL WHERE user_id=? AND post_id=?", req.user.id, id);
      return id;
    });
    ok(res, mapped(visible(id), req.user.id));
  });
  app.delete("/api/posts/:id", auth, (req, res) => {
    const p = one("SELECT * FROM posts WHERE id=?", req.params.id);
    if (!p) fail(404, "内容不存在");
    if (p.user_id !== req.user.id) fail(403, "只能删除自己的内容");
    run("UPDATE posts SET status='DELETED' WHERE id=?", p.id);
    ok(res, null);
  });
  function transaction(begin, operation) {
    db.exec(begin);
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  app.put("/api/posts/:id/rating", auth, (req, res) => {
    const s = req.body.score;
    if (!Number.isInteger(s) || s < 1 || s > 5)
      fail(400, "分数须为 1-5 的整数");
    const { sequence } = req.body;
    if (sequence !== undefined && (!Number.isSafeInteger(sequence) || sequence < 1))
      fail(400, "评分序号必须为正整数");
    const postId = req.params.id;
    const changed = transaction("BEGIN IMMEDIATE", () => {
      const p = readablePost(postId);
      if (p.user_id === req.user.id) fail(403, "不能给自己的内容评分");
      if (sequence !== undefined) {
        const token = req.headers.authorization.replace(/^Bearer /, "");
        const result = run(
          `INSERT INTO rating_sequences(session_token,post_id,sequence) VALUES(?,?,?)
           ON CONFLICT(session_token,post_id) DO UPDATE SET sequence=excluded.sequence
           WHERE rating_sequences.sequence < excluded.sequence`,
          digest(token), p.id, sequence,
        );
        if (!result.changes) return false;
      }
      run(
        "INSERT INTO ratings(post_id,user_id,score) VALUES(?,?,?) ON CONFLICT(post_id,user_id) DO UPDATE SET score=excluded.score",
        p.id, req.user.id, s,
      );
      return true;
    });
    if (changed) event(req.user, "RATING_UPSERT");
    ok(res, mapped(visible(postId), req.user.id));
  });
  // 历史视频留言继续以普通评论显示。只给当前作品的照片返回定位信息。
  const publicComments = `
    SELECT c.id,c.body,c.user_id,c.author,c.created_at,
           a.media_id AS mediaId,a.x,a.y,a.region_id AS regionId,a.subject
    FROM visible_comments c
    LEFT JOIN comment_photo_anchors a ON a.comment_id=c.id AND EXISTS (
      SELECT 1 FROM media m WHERE m.id=a.media_id AND m.type='image' AND m.post_id=c.post_id)
    WHERE c.post_id=?`;
  function requirePhoto(postId, mediaId) {
    const file = one("SELECT id,url FROM media WHERE id=? AND post_id=? AND type='image'", mediaId, postId);
    if (!file) fail(404, "照片不存在或已移除");
    return file;
  }
  const regions = createRegionStore(db, clockMs);
  async function infer(req, res, file, prompt) {
    if (!canInfer()) fail(503, "智能选区暂不可用");
    let result;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once("close", cancel);
    try {
      // 推理不占用 SQLite 写事务。文件名只取自已验证的媒体记录。
      result = await segmenter({ filename: path.resolve(uploads, path.basename(file.url)), ...prompt }, controller.signal);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e.status === 429 || e.status === 422) throw e;
      fail(503, "智能选区暂不可用");
    } finally {
      res.off("close", cancel);
    }
    if (res.destroyed) return;
    const user = sessionUser(req);
    if (user?.id !== req.user.id || user.status !== "ACTIVE") fail(401, "请重新登录");
    readablePost(req.params.id);
    if (requirePhoto(req.params.id, file.id).url !== file.url) fail(404, "媒体已更换");
    return result;
  }
  app.post("/api/posts/:id/media/:mediaId/segments", auth, async (req, res) => {
    const post = readablePost(req.params.id);
    const photo = requirePhoto(req.params.id, req.params.mediaId);
    if (!/^\/uploads\/[\w.-]+\.(png|jpe?g)$/i.test(photo.url)) fail(422, "该照片暂不支持智能选区");
    const prompt = parsePrompt(req.body);
    const result = await infer(req, res, photo, prompt);
    if (result) ok(res, {
      backend: result.backend,
      candidates: regions.preview(req.user.id, photo.id, result.candidates, prompt.points, post.id),
    });
  });
  app.get("/api/posts/:id/media/:mediaId/layers", (req, res) => {
    readablePost(req.params.id);
    const photo = requirePhoto(req.params.id, req.params.mediaId);
    return sendLayers(req, res, regions.layers(photo.id));
  });
  app.get("/api/posts/:id/media/:mediaId/hits", (req, res) => {
    readablePost(req.params.id);
    const photo = requirePhoto(req.params.id, req.params.mediaId);
    const { x, y } = req.query;
    if (![x, y].every(v => typeof v === "string" && v.trim() && Number(v) >= 0 && Number(v) <= 1))
      fail(400, "请提供有效的照片坐标");
    ok(res, regions.hits(photo.id, { x: Number(x), y: Number(y) }));
  });
  app.get("/api/region-memories", (req, res) => {
    const terms = subjectTerms(text(req.query.subject, 31, { countCodePoints: true }));
    ok(res, all(`SELECT p.id AS postId,m.id AS mediaId,p.title,date(p.created_at,'+8 hours') AS date,
        a.region_id AS regionId, max(c.id) AS noteId,count(*) AS total
      FROM comment_photo_anchors a JOIN visible_comments c ON c.id=a.comment_id
      JOIN media m ON m.id=a.media_id AND m.post_id=c.post_id
      JOIN posts p ON p.id=c.post_id JOIN users u ON u.id=p.user_id
      WHERE a.subject COLLATE NOCASE IN (${terms.map(() => "?").join(",")}) AND ${publicPostSQL} AND ${openedPostSQL(now())}
      GROUP BY p.id,m.id,a.region_id ORDER BY p.created_at DESC,p.id DESC,noteId DESC LIMIT 30`, ...terms));
  });
  function regionImage(req, res, cutout) {
    const { id, mediaId, regionId } = req.params;
    readablePost(id);
    requirePhoto(id, mediaId);
    const png = regions.overlay(id, mediaId, regionId, cutout);
    if (!png) fail(404, "选区不存在");
    res.type("png").send(Buffer.from(png));
  }
  app.get("/api/posts/:id/media/:mediaId/regions/:regionId", (req, res) => regionImage(req, res, false));
  app.get("/api/posts/:id/media/:mediaId/regions/:regionId/cutout", (req, res) => regionImage(req, res, true));
  app.get("/api/posts/:id/media/:mediaId/notes", (req, res) => {
    const { id, mediaId } = req.params;
    const notes = transaction("BEGIN", () => {
      readablePost(id);
      requirePhoto(id, mediaId);
      return all(`SELECT c.id,c.body,c.user_id,c.author,c.created_at,
          a.media_id AS mediaId,a.x,a.y,a.region_id AS regionId,a.subject,r.cutout IS NOT NULL AS hasCutout
        FROM visible_comments c JOIN comment_photo_anchors a ON a.comment_id=c.id
        LEFT JOIN photo_regions r ON r.id=a.region_id AND r.media_id=a.media_id
        WHERE c.post_id=? AND a.media_id=? ORDER BY c.id DESC`, id, mediaId);
    });
    for (const note of notes) {
      if (note.hasCutout) note.hasCutout = true;
      else delete note.hasCutout;
      if (note.subject) note.subjectAliases = subjectTerms(note.subject);
    }
    ok(res, notes);
  });
  app.get("/api/posts/:id/comments", (req, res) => {
    const [requestedPage, pageSize] = page(req);
    const result = transaction("BEGIN", () => {
      readablePost(req.params.id);
      const { total, ids } = one(
        "SELECT count(*) total, group_concat(id ORDER BY id) ids FROM visible_comments WHERE post_id=?",
        req.params.id,
      );
      // 删除和恢复两个不同作者后，评论总数和最新 ID 都可能相同。
      const orderVersion = digest(ids ?? "");
      const reset = req.query.orderVersion !== undefined && req.query.orderVersion !== orderVersion;
      const actualPage = reset ? 1 : requestedPage;
      const items = all(
        publicComments + " ORDER BY c.id DESC LIMIT ? OFFSET ?",
        req.params.id, pageSize, (actualPage - 1) * pageSize,
      );
      return { items, page: actualPage, pageSize, total, orderVersion };
    });
    ok(res, result);
  });
  app.post("/api/posts/:id/comments", auth, (req, res) => {
    const { created, photoNoteId } = transaction("BEGIN IMMEDIATE", () => {
      const p = readablePost(req.params.id);
      const body = text(req.body?.body, 500, { countCodePoints: true });
      const { requestId, mediaId, x, y, regionId = null } = req.body;
      if (req.body.regionIds != null) fail(400, "一条留言只能选择一个物体，请提交单个选区");
      const subject = req.body.subject ? text(req.body.subject, 31, { countCodePoints: true }) : null;
      if (subject && !regionId) fail(400, "请先选择区域再添加物体名称");
      const hasAnchor = mediaId !== undefined || x !== undefined || y !== undefined;
      if (req.body.trackId != null) fail(400, "视频请直接发表评论");
      if (regionId !== null && (!hasAnchor || typeof regionId !== "string" || !/^[a-f0-9]{64}$/.test(regionId)))
        fail(400, "照片选区无效");
      if (hasAnchor) {
        if (!Number.isSafeInteger(mediaId) || mediaId < 1 ||
            ![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1))
          fail(400, "定位留言需要媒体 ID 和 0 到 1 之间的横纵坐标");
        requirePhoto(p.id, mediaId);
      }
      if (requestId !== undefined) {
        if (!validRequestId(requestId))
          fail(400, "评论请求标识无效");
        const existing = one(
          `SELECT c.id,c.body,c.status,a.media_id AS mediaId,a.x,a.y,a.region_id AS regionId,a.subject
           FROM comment_requests r JOIN comments c ON c.id=r.comment_id
           LEFT JOIN comment_photo_anchors a ON a.comment_id=c.id
           WHERE r.user_id=? AND r.post_id=? AND r.request_id=?`,
          req.user.id, p.id, requestId,
        );
        if (existing) {
          if (existing.body !== body || existing.subject !== subject || existing.mediaId !== (mediaId ?? null) || existing.regionId !== regionId ||
              existing.x !== (x ?? null) || existing.y !== (y ?? null))
            fail(409, "同一请求标识不能提交不同的评论");
          if (hasAnchor && existing.status !== "ACTIVE")
            fail(409, "这条留言已删除，请取消后重新留言");
          return { created: false, photoNoteId: hasAnchor ? existing.id : null };
        }
      }
      if (regionId) regions.confirm(req.user.id, p.id, mediaId, regionId, x, y);
      const comment = run(
        "INSERT INTO comments(post_id,user_id,body,created_at) VALUES(?,?,?,?)",
        p.id, req.user.id, body, now(),
      );
      if (hasAnchor)
        run(
          "INSERT INTO comment_photo_anchors(comment_id,media_id,x,y,region_id,subject) VALUES(?,?,?,?,?,?)",
          comment.lastInsertRowid, mediaId, x, y, regionId, subject,
        );
      if (requestId !== undefined)
        run(
          "INSERT INTO comment_requests(user_id,post_id,request_id,comment_id) VALUES(?,?,?,?)",
          req.user.id, p.id, requestId, comment.lastInsertRowid,
        );
      return { created: true, photoNoteId: hasAnchor ? Number(comment.lastInsertRowid) : null };
    });
    if (created) event(req.user, "COMMENT_CREATE");
    ok(res, photoNoteId === null ? null : { id: photoNoteId });
  });
  app.delete("/api/comments/:id", auth, (req, res) => {
    transaction("BEGIN IMMEDIATE", () => {
      const comment = one(
        "SELECT c.user_id,p.unlock_at FROM comments c JOIN posts p ON p.id=c.post_id WHERE c.id=?",
        req.params.id,
      );
      if (!comment || isSealed(comment)) fail(404, "评论不存在");
      if (comment.user_id !== req.user.id && req.user.role !== "ADMIN")
        fail(403, "无权删除评论");
      run("UPDATE comments SET status='DELETED' WHERE id=?", req.params.id);
    });
    ok(res, null);
  });
  // 媒体元素不能设置 Authorization；仅此受保护审核入口接受有效管理员会话。
  app.get("/api/admin/posts/:id/media/:mediaId", (req, res, next) => {
    if (!req.headers.authorization && typeof req.query.token === "string")
      req.headers.authorization = "Bearer " + req.query.token;
    next();
  }, auth, admin, (req, res) => {
    const post = one("SELECT * FROM posts WHERE id=?", req.params.id);
    if (!post) fail(404, "内容不存在");
    const media = mapped(post).media.find(item => String(item.id) === req.params.mediaId);
    if (!media) fail(404, "媒体不可见");
    res.sendFile(path.join(uploads, path.basename(media.url)), { acceptRanges: true, cacheControl: false });
  });
  app.use("/api/admin", auth, admin);
  app.get("/api/admin/users", (req, res) => {
    const [p, s] = page(req);
    const q = "%" + (req.query.q || "") + "%";
    const status = String(req.query.status || "");
    if (status && !["ACTIVE", "DISABLED", "DELETED"].includes(status)) fail(400, "状态错误");
    const clause = "(username LIKE ? OR nickname LIKE ?)" + (status ? " AND status=?" : "");
    const params = status ? [q, q, status] : [q, q];
    ok(res, {
      items: all(
        "SELECT * FROM users WHERE " + clause + " ORDER BY id DESC LIMIT ? OFFSET ?",
        ...params,
        s,
        (p - 1) * s,
      ).map(safe),
      total: one(
        "SELECT count(*) n FROM users WHERE " + clause,
        ...params,
      ).n,
      page: p,
      pageSize: s,
    });
  });
  const audit = (u, type, id, action, reason = "") =>
    run(
      "INSERT INTO audit(admin_id,target_type,target_id,action,created_at,reason) VALUES(?,?,?,?,?,?)",
      u.id,
      type,
      id,
      action,
      now(),
      reason,
    );
  app.patch("/api/admin/users/:id", (req, res) => {
    const u = one("SELECT * FROM users WHERE id=?", req.params.id);
    if (!u) fail(404, "用户不存在");
    if (u.role === "ADMIN") fail(403, "不能修改管理员");
    if (!["ACTIVE", "DISABLED", "DELETED"].includes(req.body.status))
      fail(400, "状态错误");
    run("UPDATE users SET status=? WHERE id=?", req.body.status, u.id);
    run("DELETE FROM sessions WHERE user_id=?", u.id);
    audit(req.user, "USER", u.id, req.body.status);
    ok(res, null);
  });
  app.get("/api/admin/posts", (req, res) => ok(res, listing(req, true)));
  app.get("/api/admin/posts/:id", (req, res) => {
    const post = one("SELECT * FROM posts WHERE id=?", req.params.id);
    if (!post) fail(404, "内容不存在");
    const result = mapped(post, req.user.id);
    const restricted = result.sealed || (result.isCapsule && (post.status !== "PUBLISHED" || !result.media.length && !result.body));
    const history = all("SELECT a.*,u.nickname admin FROM audit a JOIN users u ON u.id=a.admin_id WHERE a.target_type='POST' AND a.target_id=? ORDER BY a.id DESC", post.id);
    ok(res, { ...result, comments: restricted ? [] : all(publicComments + " ORDER BY c.id DESC", post.id), history });
  });
  app.delete("/api/admin/comments/:id", (req, res) => {
    const comment = one("SELECT * FROM comments WHERE id=? AND status='ACTIVE'", req.params.id);
    if (!comment) fail(404, "评论不存在");
    transaction("BEGIN IMMEDIATE", () => {
      run("UPDATE comments SET status='DELETED' WHERE id=?", comment.id);
      audit(req.user, "POST", comment.post_id, "DELETE_COMMENT", "删除评论 #" + comment.id);
    });
    ok(res, null);
  });
  app.patch("/api/admin/posts/:id", (req, res) => {
    if (!one("SELECT id FROM posts WHERE id=?", req.params.id))
      fail(404, "内容不存在");
    if (!["PUBLISHED", "HIDDEN", "DELETED"].includes(req.body.status))
      fail(400, "状态错误");
    const reason = req.body.status === "HIDDEN" ? text(req.body.reason ?? "管理员下架", 500) : req.body.reason ? text(req.body.reason, 500) : "";
    transaction("BEGIN IMMEDIATE", () => {
      run("UPDATE posts SET status=? WHERE id=?", req.body.status, req.params.id);
      audit(req.user, "POST", req.params.id, req.body.status, reason);
    });
    ok(res, null);
  });
  app.get("/api/admin/audit", (req, res) =>
    ok(
      res,
      all(
        "SELECT a.*,u.nickname admin FROM audit a JOIN users u ON u.id=a.admin_id ORDER BY a.id DESC LIMIT 100",
      ),
    ),
  );
  app.get("/api/admin/stats", (req, res) => {
    const daily = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date(clockMs() + 8 * 3600000 - i * 86400000)
        .toISOString()
        .slice(0, 10);
      daily.push({
        date,
        users: one(
          "SELECT count(*) n FROM users WHERE role='USER' AND date(created_at,'+8 hours')=?",
          date,
        ).n,
        posts: one(
          "SELECT count(*) n FROM posts WHERE date(created_at,'+8 hours')=?",
          date,
        ).n,
        active: one(
          "SELECT count(DISTINCT user_id) n FROM events WHERE date(created_at,'+8 hours')=?",
          date,
        ).n,
      });
    }
    const asOf = now();
    ok(res, {
      asOf,
      totalUsers: one("SELECT count(*) n FROM users WHERE role='USER'").n,
      totalPosts: one("SELECT count(*) n FROM posts").n,
      totalComments: one(
        `SELECT count(*) n FROM visible_comments c
         JOIN posts p ON p.id=c.post_id JOIN users u ON u.id=p.user_id
         WHERE ${publicPostSQL} AND ${openedPostSQL(asOf)}`,
      ).n,
      activeToday: daily.at(-1).active,
      daily,
      tags: all(
        `SELECT j.value name,count(*) count FROM posts p,json_each(p.tags) j WHERE p.status='PUBLISHED' AND ${openedPostSQL(asOf)} GROUP BY j.value ORDER BY count DESC LIMIT 8`,
      ),
    });
  });
  app.use("/api", (req, res) =>
    res.status(404).json({ code: 404, message: "接口不存在", data: null }),
  );
  app.use(express.static(path.join(root, "dist")));
  app.get("/{*path}", (req, res) =>
    res.sendFile(path.join(root, "dist/index.html")),
  );
  app.use((e, req, res, next) => {
    const status = e instanceof multer.MulterError ? 400 : e.status || 500;
    if (status === 500) console.error(e);
    res.status(status).json({
      code: status,
      message: e.code === "LIMIT_FILE_SIZE" ? "文件过大，视频不能超过 30MB，图片不能超过 10MB"
        : status === 500 ? "服务暂不可用" : e.message,
      data: null,
    });
  });
  if (seed && !one("SELECT id FROM users LIMIT 1")) {
    const password =
      process.env.DEMO_PASSWORD || randomBytes(9).toString("base64url");
    for (const [username, nickname, role] of [
      ["admin", "片刻管理员", "ADMIN"],
      ["demo", "林间来信", "USER"],
      ["river", "沿河散步", "USER"],
    ])
      run(
        "INSERT INTO users(username,nickname,password,role,created_at) VALUES(?,?,?,?,?)",
        username,
        nickname,
        hash(password),
        role,
        now(),
      );
    const featuredTopic = run(
      "INSERT INTO topics(title,description,color) VALUES(?,?,?)",
      "收集一束光",
      "窗边、树下、回家路上。记录光落下的地方。",
      "#d4edb7",
    );
    run(
      "INSERT INTO topics(title,description,color) VALUES(?,?,?)",
      "校园慢半拍",
      "把赶路的时间，分一点给路边的风景。",
      "#e9dcf8",
    );
    for (const [i, title, body, tags] of [
      [
        1,
        "风把秋天，翻到了这一页",
        "午后的图书馆很安静。合上书的时候，阳光刚好落在手边。",
        ["校园", "光影"],
      ],
      [
        2,
        "下课以后，去看一场日落",
        "没有特别的安排，绕着操场走了两圈。原来普通的一天，也可以有很好的结尾。",
        ["日落", "散步"],
      ],
      [
        3,
        "一些不用着急的时刻",
        "今天试着把耳机摘下来，听到了树叶、脚步，还有远处篮球落地的声音。",
        ["日常", "校园"],
      ],
    ]) {
      run(
        "INSERT INTO posts(user_id,title,body,tags,topic_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        i === 2 ? 3 : 2,
        title,
        body,
        JSON.stringify(tags),
        featuredTopic.lastInsertRowid,
        new Date(clockMs() - (i - 1) * 86400000).toISOString(),
        now(),
      );
    }
    installDemoPhotos(db, uploads);
    console.log(
      `首次演示账号 admin / demo / river，共用初始密码：${password}（仅本机显示，请自行保存）`,
    );
  }
  run(
    `INSERT INTO topics(title,description)
     SELECT '共同回忆','用照片和文字一起记录共同经历的时刻。'
     WHERE NOT EXISTS(SELECT 1 FROM topics WHERE title='共同回忆' AND creator_id IS NULL)`,
  );
  return { app, db };
}
