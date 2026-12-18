import { computed, ref, watch, onBeforeUnmount } from "vue";

function editable(form) {
  const { id, version, title, body, tags, topicId, capsule, unlockLocal } = form;
  // 附件只记 ID 和类型。恢复后由当前会话重新申请预览。
  const media = form.media.map(({ id, type }) => ({ id, type }));
  return { id, version, title, body, tags, topicId, media, capsule, unlockLocal };
}

const draftId = () => crypto.getRandomValues(new Uint32Array(4)).join("-");

export function useEditorDraft({ editor, modal, pending, notice, newPostForm }) {
  const conflict = ref(false);
  const status = ref("");
  const saved = ref("");
  const content = computed(() => JSON.stringify(editable(editor.value)));
  const dirty = computed(() => modal.value === "editor" && content.value !== saved.value);
  const draftStatus = computed(() => dirty.value ? "有未保存的修改" : status.value);
  const drafts = ref([]);
  const draftsOpen = ref(false);
  const currentKey = ref("");
  let scope, original, sharedDraftSource, timer;
  const tabOnly = computed(() => editor.value.id && content.value !== JSON.stringify(original));

  function readDraft(key) {
    const tab = JSON.parse(sessionStorage.getItem(key) || "null");
    const source = tab ? tab.savedDraft ?? null : localStorage.getItem(key);
    const form = tab?.form || tab || JSON.parse(source);
    if (!form || !Array.isArray(form.media) || !form.media.every(m => Number.isSafeInteger(m?.id) && m.id > 0 &&
        ["image", "video"].includes(m.type)) || typeof form.title !== "string" || typeof form.body !== "string" ||
        typeof form.tags !== "string") return null;
    return { key, form, original: tab?.original, source, time: tab?.time || form.time || 0 };
  }

  // 每篇独立存放，普通发布与话题投稿各自有独立的列表。
  function refreshDrafts() {
    drafts.value = [];
    if (editor.value.id) return;
    const keys = new Set([...Object.keys(localStorage), ...Object.keys(sessionStorage)]);
    for (const key of keys) {
      if (key !== scope && !key.startsWith(scope + ":")) continue;
      try {
        const record = readDraft(key);
        if (!record || record.form.id) continue;
        const { form, time } = record;
        const title = form.title.trim() || form.body.trim().slice(0, 35) || "未命名草稿";
        drafts.value.push({ key, time, title, files: form.media.length, version: form.draftVersion });
      } catch {
        // 一篇损坏的旧草稿不影响读取其余记录。
      }
    }
    drafts.value.sort((a, b) => b.time - a.time);
  }

  function openForm(form, record = null) {
    clearTimeout(timer);
    draftsOpen.value = false;
    currentKey.value = record?.key || (form.id ? scope : scope + ":" + draftId());
    original = record?.original || editable(form);
    sharedDraftSource = record?.source ?? null;
    status.value = record ? "已恢复本机草稿" : "";
    conflict.value = !!(form.id && record && record.form.version !== form.version);
    editor.value = record ? { ...editable(record.form), createAttempt: record.form.createAttempt } : form;
    saved.value = content.value;
  }

  function startEditor(form, storageKey) {
    scope = storageKey;
    let record = null;
    try {
      if (form.id) {
        // 编辑已发布作品的修改只保留在当前标签页，始终先核验服务端最新状态。
        record = readDraft(scope);
        if (record?.form.id !== form.id) record = null;
      } else {
        editor.value = form;
        refreshDrafts();
        if (drafts.value.length) record = readDraft(drafts.value[0].key);
      }
    } catch {
      notice("本机草稿暂时无法读取");
    }
    openForm(form, record);
  }

  function switchDraft(key) {
    if (pending.value || (dirty.value && !saveDraft())) return;
    try {
      const record = key ? readDraft(key) : null;
      if (key && !record) {
        refreshDrafts();
        return notice("这篇草稿已在其他页面移除");
      }
      openForm(newPostForm(), record);
    } catch {
      notice("草稿暂时无法读取");
    }
  }

  function removeDraft(key) {
    if (pending.value || !confirm("删除这篇本机草稿？已发布的作品不受影响。")) return;
    try {
      if (key === currentKey.value) {
        clearDraft();
        openForm(newPostForm());
      } else {
        const record = readDraft(key);
        const shown = drafts.value.find(row => row.key === key);
        if (record && shown?.version === record.form.draftVersion && shown?.time === record.time)
          erase(key, record.source);
        else notice("这篇草稿已在其他页面更改，请核对后再操作");
      }
      refreshDrafts();
    } catch {
      notice("草稿删除失败，请重试");
    }
  }

  function storeTab() {
    const form = { ...editable(editor.value), createAttempt: editor.value.createAttempt };
    sessionStorage.setItem(currentKey.value, JSON.stringify({ form, time: Date.now(), original: form.id ? original : undefined, savedDraft: sharedDraftSource }));
  }

  function saveDraft(manual = false) {
    clearTimeout(timer);
    if (modal.value !== "editor") return true;
    const f = editor.value;
    try {
      if (f.id) {
        storeTab();
        status.value = "修改已暂存于此标签页";
      } else {
        // 其他标签页已修改时另存一篇，避免覆盖对方。
        const oldKey = currentKey.value;
        const fork = localStorage.getItem(oldKey) !== sharedDraftSource;
        const key = fork ? scope + ":" + draftId() : oldKey;
        const snapshot = JSON.stringify({ ...editable(f), createAttempt: f.createAttempt, draftVersion: draftId(), time: Date.now() });
        localStorage.setItem(key, snapshot);
        currentKey.value = key;
        sharedDraftSource = snapshot;
        sessionStorage.removeItem(oldKey);
        status.value = fork ? "已另存为新草稿" : "草稿已保存 " + new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
        refreshDrafts();
      }
      saved.value = content.value;
      if (manual) notice(status.value);
      return true;
    } catch {
      notice("草稿保存失败，请检查浏览器的存储权限与剩余空间");
      return false;
    }
  }

  watch([content, modal], () => {
    clearTimeout(timer);
    if (dirty.value) timer = setTimeout(() => { if (dirty.value) saveDraft(); }, 700);
  }, { flush: "sync" });

  onBeforeUnmount(() => clearTimeout(timer));

  function canLeaveEditor() {
    if (modal.value !== "editor") return true;
    if (pending.value && !confirm("离开将停止上传，未完成的文件需要重新选择。确定离开吗？")) return false;
    return !dirty.value || saveDraft() || confirm("草稿未能保存，确定放弃本次修改吗？");
  }

  function prepareSubmission() {
    clearTimeout(timer);
    try {
      // 回执丢失时，同一标签页刷新后仍沿用原请求标识和修订号。
      storeTab();
    } catch {
      notice("本机暂存失败。若未收到回执，请留在当前页面重试");
    }
  }

  function erase(key, source) {
    sessionStorage.removeItem(key);
    if (source && localStorage.getItem(key) === source) localStorage.removeItem(key);
  }

  function clearDraft() {
    clearTimeout(timer);
    try {
      erase(currentKey.value, sharedDraftSource);
      refreshDrafts();
    } catch {
      notice("无法清除本机草稿");
    }
    sharedDraftSource = null;
    saved.value = content.value;
    status.value = "";
    conflict.value = false;
  }

  function resolveConflict(latest, merge) {
    const local = editable(editor.value);
    const next = editable(latest);
    if (merge) {
      // 文字按字段三方合并。遇到双方都修改的同一字段时需手动核对。
      if (!original || JSON.stringify(local.media) !== JSON.stringify(original.media))
        return notice("本页也调整过附件，请先复制要保留的文字，再载入新版并核对附件");
      for (const field of ["title", "body", "tags", "topicId", "capsule", "unlockLocal"]) {
        if (local[field] === original[field]) continue;
        if (next[field] !== original[field] && next[field] !== local[field])
          return notice("同一处内容有不同的修改，请先复制要保留的文字，再载入新版");
        next[field] = local[field];
      }
    } else if (!confirm("这会放弃本页修改，重新载入最新内容。确定继续吗？")) return;
    clearDraft();
    openForm(latest);
    editor.value = next;
    notice(merge ? "已合并修改并保留最新附件，请核对后保存" : "已载入最新内容");
  }

  return {
    startEditor, saveDraft, draftStatus, canLeaveEditor, dirty, prepareSubmission, clearDraft, conflict, resolveConflict,
    drafts, draftsOpen, currentKey, switchDraft, removeDraft, tabOnly,
  };
}
