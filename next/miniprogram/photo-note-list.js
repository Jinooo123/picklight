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
  const result = [];
  notes.forEach((note, index) => {
    if (number !== undefined && index + 1 !== number) return;
    if (mine && (!userId || note.user_id !== userId)) return;
    if (words.length) {
      const text = normalize(note.author + " " + note.body);
      if (!words.every(word => text.includes(word))) return;
    }
    result.push({ ...note, number: index + 1 });
  });
  return oldest ? result.reverse() : result;
}

// 仅合并坐标完全相同的留言。保留当前排序，首条就是该标记默认打开的留言。
export function groupPhotoNotes(notes) {
  const groups = new Map();
  for (const note of notes) {
    const key = `${note.x},${note.y}`;
    let group = groups.get(key);
    if (!group) {
      group = { x: note.x, y: note.y, notes: [] };
      groups.set(key, group);
    }
    group.notes.push(note);
  }
  return Array.from(groups.values());
}
