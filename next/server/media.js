import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import sharp from "sharp";
import { hasVideoData } from "./mp4.js";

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

const ticketTTL = 10 * 60_000;
const key = () => randomBytes(24).toString("base64url");
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");

// 生成缩略图时实际解码，单看文件头无法发现截断。照片本身保持不变。
async function thumbnail(input) {
  return sharp(input, { failOn: "warning", limitInputPixels: 80_000_000 })
    .rotate().resize(480, 480, { fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80 }).toBuffer();
}

async function inspectFile(file, fail) {
  const b = await readFile(file.path);
  const png = b.subarray(0, 8).equals(pngSignature);
  if (png || (b[0] === 255 && b[1] === 216 && b[2] === 255)) {
    if (b.length > 10 * 1024 * 1024) fail(400, "图片不能超过 10MB");
    // 解码器可能在读完像素后就返回，额外检查 PNG 的 IEND 结束块。
    if (png && !b.subarray(-pngEnd.length).equals(pngEnd)) fail(400, "PNG 文件不完整，请重新选择图片");
    try {
      return { type: "image", ext: png ? "png" : "jpg", card: await thumbnail(b) };
    } catch {
      fail(400, "图片损坏或分辨率过高，请重新选择 8000 万像素以内的 JPEG 或 PNG");
    }
  }
  const format = isoMediaFormat(b);
  if (format === "image") fail(400, "暂不支持 HEIC、HEIF 或 AVIF 照片，请转为 JPEG 或 PNG 后再上传");
  if (format !== "mp4") fail(400, "仅支持 JPEG、PNG 图片和 MP4 视频");
  if (!hasVideoData(b)) fail(400, "视频不完整或没有画面，请重新选择可播放的 MP4 视频");
  return { type: "video", ext: "mp4" };
}

export function registerMedia(app, { directory, uploads, clockMs, auth, admin, sessionKey, sessionUser,
  one, run, mapped, isSealed, fail, ok }) {
  const cards = path.join(directory, "thumbnails");
  mkdirSync(cards, { recursive: true });
  const upload = multer({
    dest: path.join(directory, "incoming"),
    limits: { fileSize: 30 * 1024 * 1024, files: 1, fields: 4, fieldSize: 1024 },
  });
  app.post("/api/media", auth, upload.single("file"), async (req, res) => {
    if (!req.file) fail(400, "请选择文件");
    const temporary = req.file.path;
    let saved = false, original, preview;
    try {
      const { type, ext, card } = await inspectFile(req.file, fail);
      const name = randomBytes(16).toString("hex") + "." + ext;
      original = path.join(uploads, name);
      preview = path.join(cards, name + ".webp");
      await rename(temporary, original);
      if (card) await writeFile(preview, card);
      const user = sessionUser(req);
      if (user?.id !== req.user.id || user.status !== "ACTIVE") fail(401, "请重新登录");
      if (res.destroyed) return;
      const url = "/uploads/" + name;
      const result = run("INSERT INTO media(user_id,url,type,detached_at) VALUES(?,?,?,?)",
        user.id, url, type, new Date(clockMs()).toISOString());
      saved = true;
      ok(res, { id: Number(result.lastInsertRowid), url, type });
    } finally {
      if (!saved) await Promise.allSettled([temporary, original, preview].filter(Boolean)
        .map(file => rm(file, { force: true })));
    }
  });

  // 票据只对申请时的单个文件有效。视频分段可复用票据，每次读取仍复查会话和作品权限。
  const tickets = new Map();
  function issue(req, res, url) {
    const time = clockMs();
    const ticket = key();
    const until = time + ticketTTL;
    for (const [id, entry] of tickets) {
      if (entry.until > time && tickets.size < 4096) break;
      tickets.delete(id);
    }
    tickets.set(ticket, { url, until, session: sessionKey(req) });
    ok(res, { url: url + "?ticket=" + ticket, expiresAt: new Date(until).toISOString() });
  }
  function viewer(req, url) {
    if (req.headers.authorization) return sessionUser(req);
    const grant = tickets.get(req.query.ticket);
    if (!grant || grant.url !== url || grant.until <= clockMs()) return null;
    return sessionUser(req, grant.session);
  }
  function fileInfo(field, value) {
    const file = one(`SELECT m.*,p.status post_status,p.unlock_at,u.status user_status FROM media m
      LEFT JOIN posts p ON p.id=m.post_id LEFT JOIN users u ON u.id=p.user_id
      WHERE m.${field}=? AND m.retired_at IS NULL`, value);
    if (!file) fail(404, "文件不存在");
    if (file.post_id && (file.post_status !== "PUBLISHED" || file.user_status !== "ACTIVE" || isSealed(file)))
      fail(404, "文件不可见");
    return file;
  }
  app.post("/api/media/:id/ticket", auth, (req, res) => {
    const file = fileInfo("id", req.params.id);
    if (req.user.id !== file.user_id) fail(403, "无权访问此文件");
    if (!file.post_id) run("UPDATE media SET detached_at=? WHERE id=? AND post_id IS NULL",
      new Date(clockMs()).toISOString(), file.id);
    issue(req, res, file.url);
  });
  function readableFile(req) {
    const file = fileInfo("url", "/uploads/" + req.params.name);
    if (!file.post_id) {
      const user = viewer(req, file.url);
      if (user?.status !== "ACTIVE" || user.id !== file.user_id) fail(403, "无权访问此文件");
    }
    return file;
  }
  const pendingCards = new Map();
  async function ensureCard(original, card) {
    try {
      return await readFile(card);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    const bytes = await thumbnail(original);
    const tmp = card + "." + key();
    try {
      await writeFile(tmp, bytes);
      await rename(tmp, card);
    } finally {
      await rm(tmp, { force: true });
    }
    return bytes;
  }
  app.get("/uploads/:name", async (req, res) => {
    const file = readableFile(req);
    const original = path.join(uploads, path.basename(file.url));
    if (req.query.size === "card" && file.type === "image") {
      // 旧库和初始示例照片按需生成，不阻塞服务器启动。
      if (!pendingCards.has(original)) {
        const card = path.join(cards, path.basename(file.url) + ".webp");
        pendingCards.set(original, ensureCard(original, card).finally(() => pendingCards.delete(original)));
      }
      const bytes = await pendingCards.get(original).catch(() => null);
      readableFile(req);
      if (bytes) return res.type("webp").send(bytes);
    }
    res.sendFile(original, { cacheControl: false });
  });

  const review = "/api/admin/posts/:id/media/:mediaId";
  function reviewFile(req) {
    const post = one("SELECT * FROM posts WHERE id=?", req.params.id);
    if (!post) fail(404, "内容不存在");
    const item = mapped(post).media.find(m => String(m.id) === req.params.mediaId);
    if (!item) fail(404, "媒体不可见");
    return item;
  }
  app.post(review + "/ticket", auth, admin, (req, res) => {
    const file = reviewFile(req);
    issue(req, res, "/api/admin/posts/" + req.params.id + "/media/" + file.id);
  });
  app.get(review, (req, res, next) => {
    req.user = viewer(req, req.path);
    if (req.user?.status !== "ACTIVE") fail(401, "请重新登录或重新获取预览链接");
    next();
  }, admin, (req, res) => {
    res.sendFile(path.join(uploads, path.basename(reviewFile(req).url)), { cacheControl: false });
  });
}
