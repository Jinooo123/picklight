// 只在已知层级内读取 ISO BMFF box。每次读取都受当前父 box 的长度约束。
function* boxes(buffer) {
  for (let start = 0; start < buffer.length;) {
    let size = buffer.readUInt32BE(start) || buffer.length - start;
    const type = buffer.toString("latin1", start + 4, start + 8);
    let payload = start + 8;
    if (size === 1) {
      size = Number(buffer.readBigUInt64BE(payload));
      payload += 8;
    }
    const end = start + size;
    if (end < payload || end > buffer.length) throw new RangeError("无效的 MP4 数据长度");
    yield { type, start, payload, data: buffer.subarray(payload, end) };
    start = end;
  }
}

function child(buffer, name) {
  let found;
  for (const { type, data } of boxes(buffer)) {
    if (type === name) found = data;
  }
  return found;
}

// 普通 MP4 的第一帧位于第一块的开头。分片 MP4 在初始化段中可有空样本表。
function firstSample(table) {
  const sizes = child(table, "stsz");
  const compact = sizes ? null : child(table, "stz2");
  if (!sizes && !compact) return;
  const count = (sizes || compact).readUInt32BE(8);
  if (!count) return;
  let size;
  if (sizes) {
    size = sizes.readUInt32BE(4);
    if (!size) {
      if (12 + count * 4 > sizes.length) return;
      size = sizes.readUInt32BE(12);
    }
  } else {
    const bits = compact[7];
    if (![4, 8, 16].includes(bits) || 12 + Math.ceil(count * bits / 8) > compact.length) return;
    size = bits === 16 ? compact.readUInt16BE(12) : compact[12] >> (8 - bits);
  }
  const offsets = child(table, "stco");
  const chunks = offsets || child(table, "co64");
  if (!size || !chunks) return;
  const chunkCount = chunks.readUInt32BE(4);
  if (!chunkCount || 8 + chunkCount * (offsets ? 4 : 8) > chunks.length) return;
  const offset = offsets ? chunks.readUInt32BE(8) : Number(chunks.readBigUInt64BE(8));
  return { offset, size };
}

// 同一片段内可有多轨。trun 的位置可能依赖上一轨的结束位置，
// 样本大小则依次取 trun、tfhd、trex。音频数据只能用于推算位置。
function firstVideoRun(moof, videoTracks, defaults) {
  let end = moof.start;
  for (const { type, data } of boxes(moof.data)) {
    if (type !== "traf") continue;
    const head = child(data, "tfhd");
    if (!head) return;
    const flags = head.readUInt32BE(0), id = head.readUInt32BE(4);
    const base = flags & 1 ? Number(head.readBigUInt64BE(8)) : flags & 0x20000 ? moof.start : end;
    const sizeOffset = 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0) + (flags & 8 ? 4 : 0);
    const defaultSize = flags & 0x10 ? head.readUInt32BE(sizeOffset) : defaults.get(id) || 0;
    end = base;
    for (const run of boxes(data)) {
      if (run.type !== "trun") continue;
      const b = run.data, fields = b.readUInt32BE(0), count = b.readUInt32BE(4);
      const offset = fields & 1 ? base + b.readInt32BE(8) : end;
      const start = 8 + (fields & 1 ? 4 : 0) + (fields & 4 ? 4 : 0);
      const stride = [0x100, 0x200, 0x400, 0x800].filter(flag => fields & flag).length * 4;
      if (start + stride * count > b.length) return;
      let size = count * defaultSize;
      if (fields & 0x200) {
        size = 0;
        let pos = start + (fields & 0x100 ? 4 : 0);
        for (let i = 0; i < count; i++, pos += stride) size += b.readUInt32BE(pos);
      }
      if (size && videoTracks.has(id)) return { offset, size };
      end = offset + size;
    }
  }
}

// 视频轨声明和非空 mdat 可以同时存在于纯音频片段中。至少要能定位到
// 一段属于视频轨的非空样本数据。这里只检查封装，不解码或转码。
export function hasVideoData(buffer) {
  try {
    const movie = child(buffer, "moov");
    if (!movie) return false;
    const videoTracks = new Set(), defaults = new Map();
    let sample;
    for (const { type, data } of boxes(movie)) {
      if (type === "mvex") {
        for (const box of boxes(data)) {
          if (box.type === "trex") defaults.set(box.data.readUInt32BE(4), box.data.readUInt32BE(16));
        }
      }
      if (type !== "trak") continue;
      const header = child(data, "tkhd"), media = child(data, "mdia");
      if (!header || !media) continue;
      const handler = child(media, "hdlr");
      if (handler?.toString("latin1", 8, 12) !== "vide") continue;
      const id = header.readUInt32BE(header[0] === 1 ? 20 : 12);
      if (!id) continue;
      videoTracks.add(id);
      const info = child(media, "minf"), table = info && child(info, "stbl");
      if (table) sample ??= firstSample(table);
    }
    if (!videoTracks.size) return false;
    for (const box of boxes(buffer)) {
      if (box.type === "moof") sample ??= firstVideoRun(box, videoTracks, defaults);
      if (sample && box.type === "mdat" && sample.offset >= box.payload &&
          sample.offset + sample.size <= box.payload + box.data.length) return true;
    }
    return false;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}
