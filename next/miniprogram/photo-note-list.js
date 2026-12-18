// 留言正文不可修改，增量返回旧留言的可见 ID。恢复账号可能使已消失的旧 ID 重新出现。
export async function readPhotoNotes(request, base, previous = [], current = () => true) {
  const url = base + "/notes";
  if (!previous.length) return request(url);
  const delta = await request(url + "?after=" + previous[0].id);
  if (Array.isArray(delta)) return delta; // 兼容尚未升级的服务端。
  if (!current()) return [];
  const cached = new Map(previous.map(n => [n.id, n]));
  const result = [...delta.items];
  for (const { id, hasCutout } of delta.previous) {
    const note = cached.get(id);
    if (!note) return request(url);
    result.push(Boolean(hasCutout) === Boolean(note.hasCutout) ? note : { ...note, hasCutout: !!hasCutout });
  }
  return result;
}

// 全图编号沿用服务端的最新顺序。筛选和倒序只改变展示，不改变照片上的编号。
export function selectPhotoNotes(notes, { query = "", mine = false, userId = null, oldest = false } = {}) {
  const normalize = value => value.normalize("NFKC").toLowerCase();
  // 独立的 #正整数 指向原图编号。其他词仍匹配署名和正文。
  const words = [];
  let number;
  for (const token of normalize(query).match(/\S+/g) || []) {
    if (/^#0*[1-9]\d*$/.test(token)) {
      const requested = Number(token.slice(1));
      if (number !== undefined && requested !== number) return [];
      number = requested;
    } else {
      words.push(token);
    }
  }
  // 物体名属于整组，例如搜索“钟楼”也应显示在该选区下没有重复填写名称的回复。
  const names = words.length ? objectNames(notes) : null;
  const result = [];
  notes.forEach((note, index) => {
    if (number !== undefined && index + 1 !== number) return;
    if (mine && (!userId || note.user_id !== userId)) return;
    if (words.length) {
      const object = names.get(note.regionId);
      const text = normalize([note.author, note.body, note.subject, ...(note.subjectAliases || []),
        object?.label, ...(object?.aliases || [])].join(" "));
      if (!words.every(word => text.includes(word))) return;
    }
    result.push({ ...note, number: index + 1 });
  });
  return oldest ? result.reverse() : result;
}

// 同一选区可从不同位置进入。普通点选仍然只合并完全相同的坐标。
export function noteKey(note) {
  return note.regionId || `${note.x},${note.y}`;
}

// 以分割区域为组，同名的两个物体仍各自保留留言。名称和编号以全图为准，
// 搜索、只看我的和倒序只影响组内可见内容及组的显示顺序。
function objectNames(allNotes) {
  const objects = new Map();
  for (const note of allNotes) {
    const id = note.regionId;
    if (!id) continue;
    let info = objects.get(id);
    if (!info) {
      info = { first: note.id, named: Infinity };
      objects.set(id, info);
    }
    info.first = Math.min(info.first, note.id);
    if (note.subject && note.id < info.named) {
      info.named = note.id;
      info.name = note.subject;
      info.aliases = note.subjectAliases;
    }
    if (note.hasCutout) info.hasCutout = true;
  }
  Array.from(objects.values()).sort((a, b) => a.first - b.first).forEach((info, index) => {
    info.label = info.name || "物体 " + (index + 1);
  });
  return objects;
}

export function photoThreads(visibleNotes, allNotes = visibleNotes) {
  const objects = objectNames(allNotes);
  const groups = new Map();
  for (const note of visibleNotes) {
    const id = note.regionId || null;
    let group = groups.get(id);
    if (!group) {
      const info = objects.get(id);
      group = { key: id || "points", regionId: id, label: info?.label || "点选留言", subject: info?.name || "",
        hasCutout: !!info?.hasCutout, notes: [], count: 0, firstId: note.id };
      groups.set(id, group);
    }
    group.notes.push(note);
    group.count++;
  }
  const points = groups.get(null);
  groups.delete(null);
  const threads = Array.from(groups.values());
  if (points) threads.push(points);
  return threads;
}

// 只渲染当前页。折叠组只占一行，跨页时重复显示组头，组内计数和全图编号不变。
const pageSize = 24;
export function photoNotePage(sections, page, folded, focusId = 0) {
  let length = 0;
  const spans = [];
  for (const section of sections) {
    const count = section.notes.length > 1 && folded(section.key) ? 1 : section.notes.length;
    if (focusId) {
      const index = section.notes.findIndex(note => note.id === focusId);
      if (index >= 0) page = Math.floor((length + Math.min(index, count - 1)) / pageSize) + 1;
    }
    spans.push({ section, start: length, end: length + count });
    length += count;
  }
  const pages = Math.max(1, Math.ceil(length / pageSize));
  page = Math.max(1, Math.min(page, pages));
  const from = (page - 1) * pageSize, to = from + pageSize;
  const rows = [];
  for (const { section, start, end } of spans) {
    if (end <= from || start >= to || end === start) continue;
    const notes = section.notes.slice(Math.max(0, from - start), Math.min(to, end) - start);
    rows.push({ ...section, notes, firstId: notes[0].id });
  }
  return { rows, page, pages };
}

export function regionDraft(draft, candidate) {
  const origin = draft.origin || { x: draft.x, y: draft.y };
  return { ...origin, origin, ...candidate };
}

// 空白的单点预览可以直接换物体。接话、按名称查找和手工纠偏都保留原选区。
export function canRepick(draft, fields = draft) {
  return !!draft?.preview && !draft.points?.length && !fields.body && !fields.subject && !fields.concept && !fields.expired;
}

// 两端都不能把残缺的候选当成用户主动选择的普通坐标。
export function readCandidates(result) {
  const rows = result?.candidates;
  if (!Array.isArray(rows) || rows.some(item => !item?.regionId ||
    ![item.x, item.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1)))
    throw new Error("无效的选区响应");
  return rows;
}

export function segmentError(error, hasRegion) {
  const status = error.status ?? error.statusCode;
  const reason = [400, 422, 429].includes(status) && error.message ? error.message : "识别暂不可用";
  return hasRegion ? reason : reason + "，请重新识别或选择「仅点选」。";
}

// 常见的缓存命中无需额外请求。只在等待时轮询，进度读取失败不打断实际推理。
export function followSegmentQueue(check, display) {
  const requestId = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  let stopped = false;
  let timer = setTimeout(refresh, 500);
  async function refresh() {
    let ahead;
    try { ahead = await check(requestId); }
    catch { ahead = null; }
    if (stopped) return;
    const queued = Number.isSafeInteger(ahead) && ahead > 0;
    display(queued ? ahead : 0);
    if (queued) timer = setTimeout(refresh, 1000);
  }
  return { requestId, stop() { stopped = true; clearTimeout(timer); } };
}

// 重新识别时沿用最后一次请求。用户改过的区域名称只用于保存，不影响识别条件。
export function segmentPrompt(draft, name, points) {
  if (points || draft.points?.length) return { points: points || draft.points };
  if (name?.trim()) return { concept: name.trim() };
  return { x: draft.x, y: draft.y };
}

export function groupPhotoNotes(notes, layers = new Map()) {
  const groups = new Map();
  for (const note of notes) {
    const key = noteKey(note);
    let group = groups.get(key);
    if (!group) {
      const layer = layers.get(key);
      group = { key, x: layer?.x ?? note.x, y: layer?.y ?? note.y, notes: [] };
      groups.set(key, group);
    }
    group.notes.push(note);
  }
  for (const group of groups.values()) {
    if (layers.has(group.key) || !group.notes[0].regionId) continue;
    const first = group.notes.reduce((a, b) => a.id < b.id ? a : b);
    group.x = first.x;
    group.y = first.y;
  }
  return Array.from(groups.values());
}

// 先以新留言核对可见性。只复用本图已落库且不可变的精确图层，旧版图层可能升级，仍需刷新。
export function retainLayers(previous, notes) {
  const layers = new Map();
  let needsLoad = false;
  for (const note of notes) {
    const id = note.regionId;
    if (!id || layers.has(id)) continue;
    const layer = previous.get(id);
    if (layer?.precise) {
      // 极小选区的定位取自留言，最先显示的留言可能已改变。
      layers.set(id, layer.area ? layer : { ...layer, x: note.x, y: note.y });
    } else needsLoad = true;
  }
  return { layers, needsLoad };
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const base64 = new Int16Array(128).fill(-1);
for (let i = 0; i < alphabet.length; i++) base64[alphabet.charCodeAt(i)] = i;

// 解码结果始终保留在逻辑层，不经 setData 传给视图。
export function readLayers(rows, notes = [], retained = new Map()) {
  const map = new Map();
  if (!Array.isArray(rows)) return map;
  for (const row of rows) {
    const { id, shape, precise } = row || {};
    if (precise && retained.has(id)) {
      map.set(id, retained.get(id));
      continue;
    }
    if (typeof shape !== "string" || shape.length !== 10924 || !shape.endsWith("=")) continue;
    const bits = new Uint8Array(8192);
    let value = 0, count = 0, offset = 0;
    for (let i = 0; i < shape.length && offset < bits.length; i++) {
      const digit = base64[shape.charCodeAt(i)];
      if (digit === undefined || digit < 0) break;
      value = (value << 6) | digit;
      count += 6;
      if (count >= 8) bits[offset++] = value >> (count -= 8);
    }
    if (offset !== bits.length) continue;
    let area = 0, sx = 0, sy = 0, left = 256, right = 0, top = 256, bottom = 0;
    for (let i = 0; i < 65536; i++) {
      const byte = bits[i >> 3];
      if (!byte) { i += 7; continue; } // 连续 8 格都是背景。
      if (!(byte & (128 >> (i & 7)))) continue;
      const x = i & 255, y = i >> 8;
      sx += x; sy += y; area++;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    if (!area) {
      // 细线等小目标缩小后可能没有任何前景格点，仍保留精确命中和定位能力。
      const anchor = notes.find(n => n.regionId === id);
      if (anchor && precise) map.set(id, { bits, area: 0, x: anchor.x, y: anchor.y, scale: 3, precise });
      continue;
    }
    // 凹形物体的重心可能落在背景上，取最接近重心的内部格点。
    let best = Infinity, center = 0;
    const cx = sx / area, cy = sy / area;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const i = y * 256 + x;
        if (!(bits[i >> 3] & (128 >> (i & 7)))) continue;
        const distance = (x - cx) ** 2 + (y - cy) ** 2;
        if (distance < best) { best = distance; center = i; }
      }
    }
    const scale = Math.min(3, Math.max(1.12, 210 / Math.max(right - left + 1, bottom - top + 1)));
    map.set(id, { bits, area, x: ((center & 255) + .5) / 256, y: ((center >> 8) + .5) / 256, scale, precise });
  }
  return map;
}

export function hitRegion(groups, layers, point, hits = null) {
  if (!point || !(point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) return;
  const index = Math.min(255, Math.floor(point.y * 256)) * 256 + Math.min(255, Math.floor(point.x * 256));
  let best, area = Infinity;
  for (const group of groups) {
    const layer = layers.get(group.key);
    if (!layer || layer.area >= area) continue;
    const matches = hits ? hits.has(group.key) : (layer.bits[index >> 3] & (128 >> (index & 7))) ||
      group.notes?.some(n => Math.abs(n.x - point.x) < 1e-7 && Math.abs(n.y - point.y) < 1e-7);
    if (!matches) continue;
    area = layer.area;
    best = group;
  }
  return best;
}

// 权限或可见性变化必须交给详情页处理。网络失败仍可阅读已加载的留言。
export function optionalLayerData(error) {
  if ([401, 403, 404].includes(error.status ?? error.statusCode)) throw error;
  return null;
}

export async function resolveRegion(groups, layers, point, request, filtered = false) {
  // 图层索引慢于留言时也能点开物体。null 表示无法确认，避免把阅读误作新建。
  const missing = groups.some(g => g.notes[0].regionId && !layers.has(g.key));
  // 筛选可能隐藏了点中的物体。此时仍需核对命中，不能误当成空白位置新建留言。
  if (!filtered && !missing && !groups.some(g => layers.get(g.key)?.precise))
    return hitRegion(groups, layers, point);
  const ids = await request("/hits?x=" + point.x + "&y=" + point.y).catch(optionalLayerData);
  if (!Array.isArray(ids)) return hitRegion(groups, layers, point) || null;
  // 服务器已经确认此处没有物体，即使图层缩略图仍在下载也可直接选点。
  if (!ids.length) return;
  const hits = new Set(ids);
  // 缺少面积信息时只能确定单个命中项，重叠区域应交给用户从列表中选择。
  if (missing) {
    const matches = groups.filter(g => hits.has(g.key));
    if (matches.some(g => !layers.has(g.key))) return matches.length === 1 ? matches[0] : null;
  }
  return hitRegion(groups, layers, point, hits) || null;
}

export function relatedRegions(notes, layers, selected, objects = objectNames(notes)) {
  const active = layers?.get(selected?.regionId);
  if (!active) return [];
  const result = [];
  for (const group of groupPhotoNotes(notes, layers)) {
    const layer = layers.get(group.key);
    if (!layer || layer === active) continue;
    const inner = Math.min(active.area, layer.area);
    if (!inner || inner > .92 * Math.max(active.area, layer.area)) continue;
    let common = 0;
    for (let i = 0; i < layer.bits.length; i++) {
      let byte = layer.bits[i] & active.bits[i];
      while (byte) { common++; byte &= byte - 1; }
    }
    if (common < inner * .9) continue;
    const first = group.notes[0];
    result.push({ id: first.id, label: (layer.area > active.area ? "整体" : "细节") +
      " · " + (objects.get(group.key)?.label || first.subject || "选区") + " #" + first.number });
  }
  return result;
}

export function focusTransform(layer) {
  if (!layer) return "none";
  const shift = n => Math.max(1 - layer.scale, Math.min(0, .5 - n * layer.scale)) * 100;
  return `translate(${shift(layer.x)}%, ${shift(layer.y)}%) scale(${layer.scale})`;
}

export function promptPoints(draft) {
  return draft?.points || (draft?.regionId ? [{ x: draft.x, y: draft.y, label: 1 }] : []);
}

export function refinePoints(draft, point, label) {
  return [...promptPoints(draft), { x: point.x, y: point.y, label }];
}

// 多个分割层级可共用一个点。只在圆心相距 6 像素以内时轮换，列表仍按 ID 精确定位。
export function cycleMarker(groups, hit, selectedKey, bounds) {
  if (!selectedKey || !bounds) return hit;
  const stack = groups.filter(group => Math.hypot(
    (group.x - hit.x) * bounds.width, (group.y - hit.y) * bounds.height,
  ) <= 6);
  const index = stack.findIndex(group => group.key === selectedKey);
  return index < 0 ? hit : stack[(index + 1) % stack.length];
}
