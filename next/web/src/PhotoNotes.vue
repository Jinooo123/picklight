<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { ArrowLeft, ArrowUpDown, Check, ChevronLeft, ChevronRight, Eye, EyeOff, ImageOff, Layers, MapPin, MessageCirclePlus, Search, Trash2 } from "lucide-vue-next";
import { groupPhotoNotes, selectPhotoNotes, photoThreads, noteKey, regionDraft, canRepick, readCandidates, segmentError, segmentPrompt, cycleMarker,
  readLayers, retainLayers, hitRegion, resolveRegion, optionalLayerData, relatedRegions, focusTransform, promptPoints, refinePoints,
  followSegmentQueue, photoNotePage, readPhotoNotes } from "../../miniprogram/photo-note-list.js";

const props = defineProps({
  postId: { type: Number, required: true },
  photo: { type: Object, required: true },
  src: { type: String, required: true },
  title: { type: String, required: true },
  photoNumber: Number,
  photoCount: Number,
  returnToComment: Boolean,
  checkingOrigin: Boolean,
  focusRequest: Object,
  user: Object,
  session: String,
  version: Number,
  request: { type: Function, required: true },
  needLogin: { type: Function, required: true },
  onChange: { type: Function, required: true },
});
const emit = defineEmits(["close", "unavailable", "memory"]);
const image = ref(null), target = ref(null), pickButton = ref(null), entry = ref(null), heading = ref(null);
const reading = ref(null), stage = ref(null);
const cueId = ref(null);
let cueTimer;
const ratio = ref(0), imageFailed = ref(false), imageAttempt = ref(0);
const draft = defineModel("draft", { default: null });
const viewState = defineModel("viewState", { type: Object, required: true });
const notes = shallowRef([]);
let pendingPin = !draft.value && viewState.value.handledFocus !== props.focusRequest ? props.focusRequest?.noteId : null;
if (pendingPin) viewState.value.selectedId = pendingPin;
const searchInput = ref(null);
const filtering = computed(() => !!viewState.value.query.trim() || viewState.value.mine);
const visibleNotes = computed(() => {
  const { query, mine, oldest } = viewState.value;
  return selectPhotoNotes(notes.value, { query, mine, oldest, userId: props.user?.id });
});
// 物体组按选区区分。普通点选只在列表中合并展示，照片上仍按精确坐标定位。
const threads = computed(() => photoThreads(visibleNotes.value, notes.value));
const objects = computed(() => {
  const all = filtering.value ? photoThreads(notes.value) : threads.value;
  return new Map(all.filter(t => t.regionId).map(t => [t.regionId, t]));
});
const grouped = computed(() => objects.value.size > 0 && !viewState.value.byTime);
const sections = computed(() => grouped.value ? threads.value : [{ key: "all", notes: visibleNotes.value }]);
const orderedNotes = computed(() => grouped.value ? threads.value.flatMap(t => t.notes) : visibleNotes.value);
const selectedIndex = computed(() => orderedNotes.value.findIndex(note => note.id === viewState.value.selectedId));
const selectedNote = computed(() => orderedNotes.value[selectedIndex.value]);
const selectedObject = computed(() => objects.value.get(selectedNote.value?.regionId));
const memorySubject = computed(() => selectedNote.value?.subject || selectedObject.value?.subject);
const draftObject = computed(() => objects.value.get(draft.value?.regionId));
const folded = ref(new Set());
const listHeading = ref(null), page = ref(1);
const isFolded = key => folded.value.has(key);
const list = computed(() => photoNotePage(sections.value, page.value, isFolded));
function revealRow(id) {
  page.value = photoNotePage(sections.value, page.value, isFolded, id).page;
}
function toggleThread({ key, firstId }) {
  if (folded.value.has(key)) folded.value.delete(key);
  else folded.value.add(key);
  revealRow(firstId);
}
async function changePage(step) {
  page.value = list.value.page + step;
  await nextTick();
  listHeading.value?.focus({ preventScroll: true });
  listHeading.value?.scrollIntoView({ block: "start" });
}
watch([() => viewState.value.byTime, () => viewState.value.oldest, () => viewState.value.query, () => viewState.value.mine], () => {
  page.value = 1;
});
watch([sections, selectedIndex], () => {
  if (selectedNote.value) revealRow(selectedNote.value.id);
  else page.value = list.value.page;
}, { flush: "post" });
const layers = shallowRef(new Map());
const markerGroups = computed(() => groupPhotoNotes(visibleNotes.value, layers.value));
const related = computed(() => relatedRegions(visibleNotes.value, layers.value, selectedNote.value, objects.value));
const focus = ref(false), hovered = ref(null), refining = ref(null), correctionCursor = ref(null);
const historyItems = ref(null), timelineError = ref("");
let hoverTimer, timelineVersion = 0;
const activeLayer = computed(() => layers.value.get(selectedNote.value?.regionId));
watch(activeLayer, layer => { if (!layer) focus.value = false; });
const hoverGroup = computed(() => markerGroups.value.find(g => g.key === hovered.value));
const correctionPoints = computed(() => promptPoints(draft.value));

function clearHover() { clearTimeout(hoverTimer); hovered.value = null; }
function hoverPhoto(e) {
  if (e.pointerType !== "mouse" || e.buttons || picking.value || draft.value || focus.value || !layers.value.size) return;
  const hit = hitRegion(markerGroups.value, layers.value, place(e));
  clearTimeout(hoverTimer);
  if (!hit) hovered.value = null;
  else if (hovered.value !== hit.key) hoverTimer = setTimeout(() => { hovered.value = hit.key; }, 75);
}
async function memories() {
  if (!memorySubject.value) return;
  if (historyItems.value) { historyItems.value = null; return; }
  const version = ++timelineVersion;
  timelineError.value = "";
  try {
    const result = await props.request("/region-memories?subject=" + encodeURIComponent(memorySubject.value));
    if (alive && version === timelineVersion) historyItems.value = result;
  } catch (e) {
    if (alive && version === timelineVersion) timelineError.value = e.message;
  }
}
watch([() => selectedNote.value?.id, memorySubject], () => {
  ++timelineVersion;
  historyItems.value = null;
  timelineError.value = "";
  focus.value = false;
  clearHover();
});
const selectedGroup = computed(() => {
  const note = selectedNote.value;
  return note && markerGroups.value.find(group => group.key === noteKey(note));
});
const savedMessage = "留言已保存。";
const filteredHitMessage = "未找到匹配的区域留言，请清除筛选后重试，或长按照片选点。";
const picking = ref(null), status = ref(pendingPin && props.focusRequest?.saved ? savedMessage : "");
const draftLength = computed(() => Array.from((draft.value?.body || "").trim().normalize("NFKC")).length);
const fixedDraft = computed(() => draft.value?.unconfirmed || draft.value?.conflict);
const loading = ref(true), submitting = ref(false), deleting = ref(false), error = ref(""), readError = ref("");
const saving = computed(() => submitting.value || deleting.value);
const frameStyle = computed(() => ({
  width: ratio.value ? `min(100%, ${60 * ratio.value}vh)` : undefined,
  transform: focusTransform(focus.value && activeLayer.value),
}));
let alive = true, readVersion = 0, hitVersion = 0, timer, press, suppressClick = false;
// 可见性复核会卸载组件，候选列表只随当前照片的内存草稿保留。
const candidates = computed(() => draft.value?.candidates || []);
const candidateIndex = computed(() => draft.value?.candidateIndex || 0);
const quickPick = computed(() => props.photo.canSegment && canRepick(draft.value));
const hasChoices = computed(() => candidates.value.length > 1 && candidates.value.some(c => c.cutout));
function candidateLabel(candidate, index) {
  const group = objects.value.get(candidate.regionId);
  const name = group ? `${group.label}，已有 ${group.count} 条留言` : candidate.matched;
  return `轮廓 ${index + 1}` + (name ? " · " + name : "");
}
const segmenting = ref(false), segmentMessage = ref(""), queueAhead = ref(0);
let segmentRequest;
const photoPath = computed(() => `/posts/${props.postId}/media/${props.photo.id}`);
const overlay = computed(() => {
  if (picking.value || !ratio.value || imageFailed.value) return "";
  const note = draft.value || hoverGroup.value?.notes[0] || (focus.value || selectedNote.value?.id === cueId.value || viewState.value.markersVisible
    ? selectedNote.value : null);
  return note?.regionId ? note.preview || `/api${photoPath.value}/regions/${note.regionId}` : "";
});
const overlayState = ref("loading");
watch(overlay, () => { overlayState.value = "loading"; });
function overlaySettled(event) {
  if (!alive || event.currentTarget.getAttribute("src") !== overlay.value) return;
  overlayState.value = event.type === "load" ? "ready" : "failed";
  if (cueId.value) scheduleCueEnd();
}

function resetSegment() {
  refining.value = null;
  segmentRequest?.abort();
  segmentRequest = null;
  segmenting.value = false;
  segmentMessage.value = "";
}
function chooseRegion(index, choices = candidates.value, points = null) {
  // 删除其他留言不应丢弃已经返回的识别结果。
  if (!draft.value || submitting.value || fixedDraft.value) return;
  const previous = draft.value;
  refining.value = null;
  const next = regionDraft(previous, choices[index]);
  // 用户在等待时就可以给物体命名。切换候选只更新自动带出的名称。
  const subject = previous.subjectEdited ? previous.subject :
    objects.value.get(next.regionId)?.subject || previous.concept?.trim() || "";
  draft.value = { ...next, body: previous.body, requestId: null, subject, subjectEdited: previous.subjectEdited,
    ...(index >= 0 ? { candidates: choices, candidateIndex: index, concept: previous.concept,
      points: points || previous.points, previous: points ? previous : previous.previous } : {}) };
  segmentMessage.value = "";
  error.value = "";
  if (index < 0) resetSegment();
}
function undoRefinement() {
  const note = draft.value;
  if (!note?.previous || segmenting.value || saving.value || fixedDraft.value) return;
  resetSegment();
  draft.value = { ...note.previous, body: note.body, requestId: null,
    ...(note.subjectEdited ? { subject: note.subject, subjectEdited: true } : {}) };
  error.value = "";
}
function toggleCorrection(label) {
  refining.value = refining.value === label ? null : label;
  correctionCursor.value = null;
  segmentMessage.value = "";
  if (refining.value !== null) {
    target.value?.scrollIntoView({ block: "nearest" });
    target.value?.focus({ preventScroll: true });
  }
}
async function segment(points = null) {
  const note = draft.value;
  if (!note || saving.value || fixedDraft.value || segmenting.value) return;
  // 识别意图随草稿跨组件重建保留。选中轮廓或明确选择仅点选时才解除。
  if (!note.regionId) note.needsRegion = true;
  const request = segmentRequest = new AbortController();
  queueAhead.value = 0;
  const path = photoPath.value + "/segments";
  const progress = followSegmentQueue(
    id => props.request(path + "/" + id, { signal: request.signal }),
    ahead => { queueAhead.value = ahead; },
  );
  request.signal.addEventListener("abort", progress.stop, { once: true });
  refining.value = null;
  segmenting.value = true;
  segmentMessage.value = "";
  error.value = "";
  try {
    const result = await props.request(path, {
      method: "POST", signal: request.signal,
      body: { ...segmentPrompt(note, note.concept, points), requestId: progress.requestId },
    });
    if (request.signal.aborted || draft.value !== note) return;
    const choices = readCandidates(result);
    if (choices.length) {
      const index = note.expired ? choices.findIndex(c => c.regionId === note.regionId) : 0;
      chooseRegion(Math.max(0, index), choices, points);
      if (note.expired) segmentMessage.value = "已重新识别，请确认轮廓后再保存。";
    } else if (points || note.points?.length) segmentMessage.value = "没有同时满足所有点的区域，已保留上次选区。";
    else segmentMessage.value = "未找到对应物体，请换个名称再试，或选择「仅点选」。";
  } catch (e) {
    if (request.signal.aborted || draft.value !== note) return;
    if (e.status === 404) emit("unavailable", props.postId);
    else segmentMessage.value = segmentError(e, !!note.regionId);
  } finally {
    request.abort();
    if (segmentRequest === request) {
      segmentRequest = null;
      segmenting.value = false;
    }
  }
}

onMounted(() => {
  load();
  if (!pendingPin) heading.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
  alive = false;
  clearHover();
  resetSegment();
  cancelPress();
  clearCue();
});
// 同一次更新可能同时变更会话、定位和版本，只发起一次刷新。
watch([() => props.session, () => props.focusRequest, () => props.version], ([session, request], [oldSession, oldRequest]) => {
  if (session === oldSession && request === oldRequest) return load();
  // 同一张照片内重新定位不会重建组件，终止上一份草稿的纠偏和手势。
  resetSegment();
  abortPress();
  clearHover();
  clearCue();
  focus.value = false;
  picking.value = null;
  if (session !== oldSession) {
    notes.value = [];
    layers.value = new Map();
    folded.value.clear();
    draft.value = null;
    viewState.value.markersVisible = false;
  }
  const pin = request !== oldRequest ? request : null;
  viewState.value.selectedId = pendingPin = pin?.noteId ?? null;
  error.value = "";
  status.value = pin?.saved ? savedMessage : "";
  load();
});
watch([() => viewState.value.query, () => viewState.value.mine], () => {
  clearHover();
  folded.value.clear();
  if (status.value === filteredHitMessage) status.value = "";
  if (!selectedNote.value && notes.value.some(note => note.id === viewState.value.selectedId))
    viewState.value.selectedId = pendingPin = null;
});

function clearCue() {
  clearTimeout(cueTimer);
  cueId.value = null;
}
function scheduleCueEnd(delay = 1500) {
  clearTimeout(cueTimer);
  cueTimer = setTimeout(clearCue, delay);
}
function indicateLocation(id) {
  folded.value.delete(selectedNote.value?.regionId || "points");
  revealRow(id);
  clearCue();
  if (viewState.value.markersVisible) return;
  cueId.value = id;
  // 网络图片先显示坐标，加载或失败后再计时。无回调的请求也不会一直遮住原图。
  nextTick(() => {
    if (alive && cueId.value === id)
      scheduleCueEnd(overlay.value && overlayState.value === "loading" ? 15000 : 1500);
  });
}
function clearFilters() {
  viewState.value.query = "";
  viewState.value.mine = false;
}

function readFailed(e) {
  notes.value = [];
  layers.value = new Map();
  if ([401, 403, 404].includes(e.status)) emit("unavailable", props.postId);
  else readError.value = e.message;
}
async function loadLayers(version, result) {
  try {
    const rows = await props.request(photoPath.value + "/layers").catch(optionalLayerData);
    if (alive && readVersion === version && rows) layers.value = readLayers(rows, result, layers.value);
  } catch (e) {
    if (alive && readVersion === version) readFailed(e);
  }
}
async function load() {
  const version = ++readVersion;
  ++hitVersion;
  loading.value = true;
  readError.value = "";
  try {
    const result = await readPhotoNotes(props.request, photoPath.value, notes.value, () => alive && readVersion === version);
    if (!alive || readVersion !== version) return;
    notes.value = result;
    const retained = retainLayers(layers.value, result);
    layers.value = retained.layers;
    if (retained.needsLoad) loadLayers(version, result);
    if (!result.some(n => n.id === viewState.value.selectedId)) {
      if (pendingPin) {
        status.value = "这条留言已不在照片上。";
        heading.value?.focus();
      }
      viewState.value.selectedId = null;
      pendingPin = null;
    } else await focusPendingPin();
  } catch (e) {
    if (!alive || readVersion !== version) return;
    readFailed(e);
  } finally {
    if (alive && readVersion === version) loading.value = false;
  }
}
function place(event) {
  if (!ratio.value || imageFailed.value) return;
  const box = image.value.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const x = (event.clientX - box.left) / box.width;
  const y = (event.clientY - box.top) / box.height;
  if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y };
}
async function compose(point, source = "pick") {
  if (!point || saving.value || fixedDraft.value) return;
  const action = ++hitVersion;
  if (!(await props.needLogin()) || !alive || action !== hitVersion || saving.value || fixedDraft.value) return;
  if (source === "reply" && draft.value) return;
  clearCue();
  resetSegment();
  clearHover();
  focus.value = false;
  const { x, y, regionId } = point;
  const previous = draft.value;
  const needsRegion = source === "pick" && props.photo.canSegment;
  draft.value = { x, y, regionId, body: previous?.body || "", requestId: null,
    needsRegion,
    subject: previous?.subjectEdited ? previous.subject : objects.value.get(regionId)?.subject || point.subject || "",
    subjectEdited: previous?.subjectEdited };
  picking.value = null;
  status.value = "";
  pendingPin = null;
  viewState.value.selectedId = null;
  error.value = "";
  // v-model 的父组件回写完成后再发起推理，接话和移动到已有留言不重复识别。
  await nextTick();
  if (!alive || action !== hitVersion || !draft.value) return;
  if (needsRegion) {
    // 让原图和候选同屏，避免自动聚焦正文时遮住刚点击的物体。
    stage.value?.scrollIntoView?.({ block: "start" });
    segment();
  } else entry.value?.focus();
}
async function startPicking() {
  const action = ++hitVersion;
  if (saving.value || fixedDraft.value || !ratio.value || imageFailed.value || !(await props.needLogin()) || !alive || action !== hitVersion) return;
  clearCue();
  if (segmenting.value) resetSegment();
  clearHover();
  refining.value = null;
  focus.value = false;
  picking.value = draft.value ? { x: draft.value.x, y: draft.value.y } : { x: .5, y: .5 };
  pendingPin = null;
  status.value = "";
  await nextTick();
  target.value?.focus();
}
async function cancelPicking() {
  ++hitVersion;
  picking.value = null;
  await nextTick();
  (draft.value ? entry.value : pickButton.value)?.focus();
}
async function discardDraft() {
  if (draft.value?.unconfirmed && !window.confirm("放弃本次确认并清空草稿？已经发出的留言会保留。")) return;
  ++hitVersion;
  resetSegment();
  draft.value = null;
  error.value = "";
  await nextTick();
  pickButton.value?.focus();
}
function moveCursor(e) {
  const correcting = refining.value !== null;
  const point = correcting ? correctionCursor.value || draft.value : picking.value;
  if (!point || e.altKey || e.metaKey || e.ctrlKey) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (correcting) refining.value = null;
    else cancelPicking();
    return;
  }
  const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const direction = moves[e.key];
  if (!direction) return;
  e.preventDefault();
  const step = e.shiftKey ? .1 : .01;
  const within = n => Math.max(0, Math.min(1, n));
  const cursor = correcting ? correctionCursor : picking;
  cursor.value = { x: within(point.x + direction[0] * step), y: within(point.y + direction[1] * step) };
}
function cancelPress() { clearTimeout(timer); press = null; }
function finishPress() {
  if (!press) return;
  const { point } = press;
  const current = place(press);
  cancelPress();
  // 按住期间可能重新排版。只有触点仍对应同一处照片时，才接受本次手势。
  if (current && current.x === point.x && current.y === point.y) return point;
  suppressClick = true;
}
function startPress(e) {
  if (!e.isPrimary || e.button !== 0) return;
  cancelPress();
  suppressClick = false;
  if (refining.value !== null || segmenting.value || (draft.value && !picking.value)) return;
  const point = place(e);
  if (!point) return;
  press = { clientX: e.clientX, clientY: e.clientY, point };
  timer = setTimeout(() => {
    const heldPoint = finishPress();
    suppressClick = true;
    if (heldPoint) compose(heldPoint);
  }, 500);
}
function abortPress() {
  if (press) suppressClick = true;
  cancelPress();
}
function movePress(e) {
  if (press && Math.hypot(press.clientX - e.clientX, press.clientY - e.clientY) > 8) abortPress();
}
async function clickPhoto(e) {
  if ((e.detail !== 0 && suppressClick) || segmenting.value) return;
  if (e.detail === 0 && refining.value === null) return picking.value ? compose(picking.value) : startPicking();
  const version = ++hitVersion;
  const point = e.detail === 0 ? correctionCursor.value : place(e);
  if (!point) return;
  clearHover();
  if (refining.value !== null && draft.value)
    return segment(refinePoints(draft.value, point, refining.value));
  if (draft.value && !picking.value) {
    if (quickPick.value) return compose(point);
    return;
  }
  if (!picking.value && (loading.value || readError.value)) return;
  const filtered = visibleNotes.value.length !== notes.value.length && notes.value.some(n => n.regionId);
  if (!picking.value && (markerGroups.value.length || filtered)) {
    const visible = visibleNotes.value, selected = selectedNote.value, session = props.session;
    const current = () => alive && version === hitVersion && session === props.session &&
      visible === visibleNotes.value && selected === selectedNote.value && !picking.value && !draft.value;
    try {
      const hit = await resolveRegion(markerGroups.value, layers.value, point, path => props.request(photoPath.value + path), filtered);
      if (!current()) return;
      if (hit) return locate(hit.notes[0].id);
      if (hit === null) {
        status.value = filtered ? filteredHitMessage
          : "暂时无法确定该区域，请从列表阅读留言，或长按照片选点。";
        return;
      }
    } catch {
      if (current()) emit("unavailable", props.postId);
      return;
    }
  }
  compose(point);
}
function position(point) { return { left: 100 * point.x + "%", top: 100 * point.y + "%" }; }
async function imageLoaded(event) {
  const { naturalWidth, naturalHeight } = event.target;
  ratio.value = naturalWidth / naturalHeight;
  imageFailed.value = false;
  await focusPendingPin();
}
async function focusPendingPin() {
  if (!pendingPin) return;
  const note = notes.value.find(note => note.id === pendingPin);
  if (!note) return;
  if (!selectedNote.value) {
    if (viewState.value.mine && note.user_id !== props.user?.id) viewState.value.mine = false;
    if (!visibleNotes.value.some(item => item.id === note.id)) viewState.value.query = "";
  }
  if (!ratio.value || imageFailed.value) return;
  if (pendingPin === props.focusRequest?.noteId) viewState.value.handledFocus = props.focusRequest;
  pendingPin = null;
  indicateLocation(note.id);
  await nextTick();
  if (!alive || selectedNote.value?.id !== note.id) return;
  if (viewState.value.markersVisible) {
    document.getElementById("photo-note-pin-" + note.id)?.focus();
  } else if (stage.value) {
    stage.value.focus({ preventScroll: true });
    stage.value.querySelector(".region-overlay, .location-cue")?.scrollIntoView({ block: "nearest" });
  }
}
function markerNote(group) {
  return group === selectedGroup.value ? selectedNote.value : group.notes[0];
}
function openMarker(group, event) {
  if (event.detail > 0) {
    // 热区重叠时按屏幕上的距离选点；键盘激活始终使用当前聚焦的按钮。
    const box = image.value.getBoundingClientRect();
    const distance = point => Math.hypot(event.clientX - box.left - point.x * box.width,
      event.clientY - box.top - point.y * box.height);
    let nearest = distance(group);
    for (const candidate of markerGroups.value) {
      const gap = distance(candidate);
      if (gap < nearest) { group = candidate; nearest = gap; }
    }
    const key = draft.value ? noteKey(draft.value) : selectedGroup.value?.key;
    group = cycleMarker(markerGroups.value, group, key, box);
  }
  const note = markerNote(group);
  if (draft.value || group.notes.length === 1) return locate(note.id, true);
  return readGroupMember(note);
}
async function readGroupMember(note) {
  viewState.value.selectedId = note.id;
  indicateLocation(note.id);
  pendingPin = null;
  status.value = "";
  await nextTick();
  document.getElementById("photo-note-member-" + note.id)?.focus();
}
function moveAmongMembers(event) {
  const members = selectedGroup.value?.notes;
  if (!members?.length || event.altKey || event.ctrlKey || event.metaKey) return;
  const last = members.length - 1;
  const index = members.findIndex(note => note.id === viewState.value.selectedId);
  let next;
  switch (event.key) {
    case "ArrowLeft": next = index > 0 ? index - 1 : last; break;
    case "ArrowRight": next = index < last ? index + 1 : 0; break;
    case "Home": next = 0; break;
    case "End": next = last; break;
    default: return;
  }
  event.preventDefault();
  readGroupMember(members[next]);
}
async function locate(id, fromPin = false) {
  if (draft.value) {
    const note = visibleNotes.value.find(item => item.id === id);
    if (!note || saving.value || fixedDraft.value || !ratio.value || imageFailed.value) return;
    if (!window.confirm(`将草稿移到第 ${note.number} 条留言的${note.regionId ? "区域" : "位置"}？已输入的文字会保留。`)) return;
    return compose(note, "move");
  }
  ++hitVersion;
  picking.value = null;
  status.value = "";
  viewState.value.selectedId = id;
  pendingPin = fromPin ? null : id;
  if (!fromPin) return focusPendingPin();
  folded.value.delete(selectedNote.value?.regionId || "points");
  revealRow(id);
  await nextTick();
  reading.value?.focus({ preventScroll: true });
  reading.value?.scrollIntoView({ block: "nearest" });
}
function toggleMarkers() {
  pendingPin = null;
  clearCue();
  viewState.value.markersVisible = !viewState.value.markersVisible;
}
function stepNote(step) {
  const count = orderedNotes.value.length;
  if (!count) return;
  const index = selectedIndex.value;
  const next = index < 0 ? (step > 0 ? 0 : count - 1) : (index + step + count) % count;
  viewState.value.selectedId = orderedNotes.value[next].id;
  indicateLocation(viewState.value.selectedId);
  pendingPin = null;
  status.value = "";
}
async function save() {
  const note = draft.value;
  if (!note || note.conflict || note.expired || note.needsRegion || saving.value || segmenting.value) return;
  const body = note.body.trim();
  if (!body || draftLength.value > 500) {
    error.value = "请填写 1–500 字留言"; return;
  }
  const session = props.session;
  if (!(await props.needLogin()) || !alive || draft.value !== note || session !== props.session || note.needsRegion || saving.value || segmenting.value) return;
  resetSegment();
  submitting.value = true;
  error.value = "";
  try {
    note.requestId ??= crypto.getRandomValues(new Uint32Array(4)).join("-");
    // 可见性复核可能重建组件。回执到达前，同一草稿在新组件中也只能按原样确认。
    note.unconfirmed = true;
    const saved = await props.request(`/posts/${props.postId}/comments`, {
      method: "POST", body: { mediaId: props.photo.id, x: note.x, y: note.y, regionId: note.regionId,
        subject: note.regionId ? note.subject?.trim() : undefined, body, requestId: note.requestId },
    });
    if (!Number.isSafeInteger(saved?.id) || saved.id < 1) return;
    // 即使复核期间组件被重建，也交由仍持有该草稿的作品和照片处理回执。
    props.onChange({ postId: props.postId, mediaId: props.photo.id, session, draft: note, noteId: saved.id });
  } catch (e) {
    if (!alive || props.session !== session || draft.value !== note) return;
    note.unconfirmed = !!e.transportFailure || e.status == null || e.status >= 500;
    if (e.status === 422 && note.regionId) note.expired = true;
    if (e.status === 409) note.conflict = e.message;
    if (e.status === 404) emit("unavailable", props.postId);
    else error.value = e.message;
  } finally {
    if (alive) submitting.value = false;
  }
}
async function remove(note) {
  if (saving.value) return;
  const change = { postId: props.postId, mediaId: props.photo.id, session: props.session };
  deleting.value = true;
  error.value = "";
  try {
    await props.request("/comments/" + note.id, { method: "DELETE" });
    props.onChange(change);
    if (!alive || props.session !== change.session) return;
    ++readVersion;
    loading.value = false;
    notes.value = notes.value.filter(n => n.id !== note.id);
    if (viewState.value.selectedId === note.id) viewState.value.selectedId = null;
    status.value = "留言已删除。";
    await nextTick();
    if (!document.activeElement || document.activeElement === document.body) pickButton.value?.focus();
  } catch (e) {
    if (e.status === 404) props.onChange(change);
    else if (alive && props.session === change.session) error.value = e.message;
  } finally {
    if (alive) deleting.value = false;
  }
}
</script>

<template>
  <section class="photo-notes" aria-label="照片留言">
    <header><h2 ref="heading" tabindex="-1">照片留言 <small v-if="photoCount > 1">{{ photoNumber }} / {{ photoCount }}</small></h2>
      <button class="subtle" type="button" :disabled="checkingOrigin" @click="emit('close')"><ArrowLeft :size="15" /> {{ checkingOrigin ? "正在定位评论…" : returnToComment ? "返回评论" : "返回照片" }}</button>
    </header>
    <div class="photo-viewer">
      <div ref="stage" class="note-stage" tabindex="-1" role="group"
        :aria-label="selectedNote ? '照片中第 ' + selectedNote.number + ' 号留言的位置' : title">
        <div v-show="!imageFailed" class="note-frame" :style="frameStyle">
          <button ref="target" type="button" class="note-target" aria-label="选择照片上的留言位置"
            aria-describedby="photo-note-instructions" :disabled="!ratio || imageFailed" @keydown="moveCursor"
            @pointerdown="startPress" @pointermove="movePress($event); hoverPhoto($event)" @pointerup="finishPress"
            @pointerleave="abortPress(); clearHover()" @pointercancel="abortPress" @contextmenu.prevent @click="clickPhoto">
            <img :key="imageAttempt" ref="image" :src="src" :alt="title" draggable="false"
              @load="imageLoaded"
              @error="imageFailed = true; ratio = 0; picking = null" />
          </button>
          <template v-if="ratio && !imageFailed">
            <img v-if="overlay" :key="overlay" class="region-overlay" :src="overlay" alt="" draggable="false"
              :style="{ visibility: overlayState === 'ready' ? 'visible' : 'hidden' }"
              @load="overlaySettled" @error="overlaySettled" />
            <template v-if="refining !== null || correctionPoints.length > 1 && !picking">
              <span v-for="(point, i) in correctionPoints" :key="i" class="correction" :class="{ exclude: !point.label }" :style="position(point)">{{ point.label ? '+' : '−' }}</span>
              <span v-if="refining !== null && correctionCursor" class="pin-ring draft-ring" :style="position(correctionCursor)"></span>
            </template>
            <template v-if="viewState.markersVisible && refining === null && !focus">
              <button v-for="group in markerGroups" :id="'photo-note-pin-' + markerNote(group).id" :key="group.key"
                type="button" class="note-pin" :class="{ chosen: selectedGroup === group, 'pin-inactive': picking }"
                :tabindex="picking ? -1 : 0" :style="position(group)"
                :aria-label="group.notes.length > 1 ? '查看同一位置的 ' + group.notes.length + ' 条留言' : '阅读' + group.notes[0].author + '的留言：' + group.notes[0].body"
                :aria-pressed="selectedGroup === group" @click="openMarker(group, $event)">
                <span class="pin-ring" aria-hidden="true"></span>
              </button>
            </template>
            <span v-else-if="selectedNote && (selectedNote.id === cueId || focus) && !picking && (!overlay || overlayState !== 'ready')"
              class="pin-ring location-cue" :style="position(selectedNote)" aria-hidden="true"></span>
            <span v-if="refining === null && (picking || draft) && (!overlay || overlayState !== 'ready')" class="pin-ring draft-ring" :style="position(picking || draft)" aria-hidden="true"></span>
          </template>
        </div>
        <span v-if="hoverGroup || refining !== null" class="layer-tip">
          {{ refining !== null ? (refining ? "点击照片加入区域" : "点击照片排除区域") : (objects.get(hoverGroup.key)?.label || "选中区域") + " · " + hoverGroup.notes.length + " 条留言" }}
        </span>
        <div v-if="imageFailed" class="image-recovery" role="alert">
          <ImageOff :size="26" aria-hidden="true" />
          <span>照片加载失败。</span>
          <button type="button" @click="imageAttempt++">重新加载照片</button>
        </div>
      </div>
      <div class="note-tools">
        <button ref="pickButton" class="secondary" type="button" :disabled="saving || fixedDraft || !ratio || imageFailed"
          @click="picking ? cancelPicking() : startPicking()">
          <MapPin :size="16" />{{ picking ? "取消选点" : draft ? "重新选点" : "选点留言" }}
        </button>
        <div v-if="visibleNotes.length && !imageFailed" class="marker-bar">
          <button v-if="activeLayer && !draft && !picking" class="marker-toggle" type="button" :aria-pressed="focus"
            @click="clearHover(); focus = !focus">{{ focus ? '还原视野' : '聚焦区域' }}</button>
          <button v-if="!focus" class="marker-toggle" type="button" :aria-pressed="viewState.markersVisible" @click="toggleMarkers">
            <component :is="viewState.markersVisible ? Eye : EyeOff" :size="17" /><span>{{ viewState.markersVisible ? '隐藏标记' : '显示标记' }}</span>
          </button>
          <div v-if="!picking && !draft" class="note-pager">
            <button type="button" aria-label="上一条照片留言" @click="stepNote(-1)" :disabled="visibleNotes.length === 1 && !!selectedNote"><ChevronLeft :size="18" /></button>
            <span>{{ selectedNote ? '第 ' + (selectedIndex + 1) + ' / ' + visibleNotes.length + ' 条' : visibleNotes.length + ' 条留言' }}</span>
            <button type="button" aria-label="下一条照片留言" @click="stepNote(1)" :disabled="visibleNotes.length === 1 && !!selectedNote"><ChevronRight :size="18" /></button>
          </div>
        </div>
      </div>
    </div>
    <p v-if="status" class="hint" :class="{ 'note-saved': status === savedMessage }" role="status"><Check v-if="status === savedMessage" :size="16" aria-hidden="true" />{{ status }}</p>
    <p v-if="overlay && overlayState === 'failed'" class="hint" role="status">轮廓加载失败，仍可查看留言。</p>
    <p v-if="!imageFailed" id="photo-note-instructions" class="hint">
      <template v-if="picking">{{ photo.canSegment ? '点击物体自动识别轮廓' : '点击照片选定位置' }}，或用方向键移动，按回车确认、Esc 取消。</template>
      <template v-else-if="fixedDraft">请先处理当前留言。</template>
      <template v-else-if="refining !== null">点照片{{ refining ? "加选" : "排除" }}，或用方向键移动、回车确认。按 Esc 取消。</template>
      <template v-else-if="segmenting">可以先写留言，识别完成后再确认轮廓。</template>
      <template v-else-if="quickPick">可直接点照片里的其他物体。{{ hasChoices ? '点下方小图切换轮廓。' : '保存后按物体分组。' }}</template>
      <template v-else-if="hasChoices && !draft.expired">点击缩略图切换轮廓。保存后，留言会归到选中的物体下。</template>
      <template v-else-if="draft?.regionId && !draft.expired && !draftObject">确认轮廓后保存，这个物体的留言会单独分组。</template>
      <template v-else-if="draft">{{ visibleNotes.length ? "选中其他留言并确认后，可将草稿移到该位置。" : "可重新选点，已输入的文字会保留。" }}</template>
      <template v-else-if="viewState.markersVisible">点击圆环阅读留言，重复点击可切换重叠区域。</template>
      <template v-else-if="objects.size">点物体看同组留言。长按照片{{ photo.canSegment ? '识别新物体' : '在新位置留言' }}。</template>
      <template v-else-if="photo.canSegment">点一下照片里的物体，自动识别轮廓。同一物体的留言会归在一起。</template>
      <template v-else>点击或长按照片留言。点下方的留言可查看位置。</template>
    </p>
    <div v-if="selectedNote && !picking && !draft" ref="reading" class="selected-note" role="group" tabindex="-1" :aria-label="'第 ' + selectedNote.number + ' 号照片留言'">
      <div class="selected-copy" aria-live="polite" aria-atomic="true">
        <div class="note-byline"><span class="note-number">{{ selectedNote.number }}</span><strong>{{ selectedNote.author }}</strong>
          <span v-if="selectedObject" class="object-label">{{ selectedObject.label }}</span>
        </div>
        <p :key="selectedNote.id">{{ selectedNote.body }}</p>
      </div>
      <button v-if="!draft" class="same-point" type="button" :disabled="saving || !ratio || imageFailed"
        @click="compose(selectedNote, 'reply')"><MapPin :size="15" />{{ selectedNote.regionId ? "在此区域留言" : "在此留言" }}</button>
      <div v-if="selectedGroup?.notes.length > 1" class="same-point-notes">
        <span>{{ selectedNote.regionId ? "同一区域" : "同一位置" }} · {{ selectedGroup.notes.length }} 条</span>
        <div class="same-point-members" role="toolbar" aria-label="切换同一位置的留言"
          aria-description="用左右方向键切换，Home 和 End 可跳到首条和末条。" @keydown="moveAmongMembers">
          <button v-for="member in selectedGroup.notes" :id="'photo-note-member-' + member.id" :key="member.id"
            type="button" :aria-pressed="member.id === selectedNote.id" :tabindex="member.id === selectedNote.id ? 0 : -1"
            :aria-label="'阅读 ' + member.number + ' 号留言，' + member.author" @click="readGroupMember(member)">#{{ member.number }}</button>
        </div>
      </div>
    </div>
    <div v-if="selectedNote && !draft && !picking && (related.length || memorySubject)" class="layer-links">
      <button v-for="r in related" :key="r.id" @click="locate(r.id)">{{ r.label }}</button>
      <button v-if="memorySubject" @click="memories" :aria-expanded="!!historyItems">{{ historyItems ? '收起' : '同主题回忆' }} · {{ memorySubject }}</button>
      <small v-if="timelineError" role="alert">{{ timelineError }}</small>
      <button class="memory" v-for="item in historyItems" :key="item.noteId"
        @click="item.mediaId === photo.id ? locate(item.noteId) : emit('memory',item)">
        {{ item.date }} · {{ item.title }} · {{ item.total }} 条
      </button>
    </div>
    <p v-if="picking" class="hint" role="status">
      横向 {{ Math.round(picking.x * 100) }}%，纵向 {{ Math.round(picking.y * 100) }}%。按住 Shift 可加快移动。
    </p>
    <form v-if="draft && !picking && (!imageFailed || fixedDraft)" class="note-compose" @submit.prevent="save">
      <div v-if="(photo.canSegment || draft.regionId || draft.needsRegion) && !fixedDraft" class="region-controls">
        <template v-if="segmenting">
          <span class="queue-status" role="status">{{ queueAhead ? '排队中，前方还有 ' + queueAhead + ' 个任务' : '正在识别物体' }}，可先写留言…</span>
          <button type="button" @click="draft.regionId ? resetSegment() : chooseRegion(-1)">{{ draft.regionId ? '取消识别' : '仅点选' }}</button>
        </template>
        <template v-else-if="draft.regionId">
          <div v-if="!draft.expired && hasChoices" class="region-options" role="radiogroup" aria-label="选择物体轮廓">
            <label v-for="(candidate, i) in candidates" :key="candidate.regionId" :title="candidateLabel(candidate, i)">
              <input type="radio" name="photo-region" :aria-label="candidateLabel(candidate, i)" :checked="i === candidateIndex"
                :disabled="saving" @change="chooseRegion(i)" />
              <span>
                <img v-if="candidate.cutout" :src="candidate.cutout" alt="" draggable="false" @error="$event.currentTarget.hidden = true" />
                <b aria-hidden="true">{{ i + 1 }}</b>
                <Check v-if="i === candidateIndex" :size="15" :stroke-width="3" aria-hidden="true" />
              </span>
            </label>
          </div>
          <span v-if="draft.expired" role="status">选区已失效</span>
          <span v-else class="region-status" role="status">
            <img v-if="candidates.length === 1 && draft.cutout" :key="draft.regionId" :src="draft.cutout"
              alt="" draggable="false" @error="$event.currentTarget.hidden = true" />
            已选物体{{ candidates.length > 1 ? ' ' + (candidateIndex + 1) + ' / ' + candidates.length : '' }}
          </span>
          <button v-if="draft.expired && photo.canSegment" type="button" :disabled="saving" @click="segment()">按原条件重新识别</button>
          <button v-if="!draft.expired && candidates.length > 1 && !hasChoices" type="button" :disabled="saving" @click="chooseRegion((candidateIndex + 1) % candidates.length)">换一个</button>
          <button type="button" :disabled="saving" @click="chooseRegion(-1)">仅点选</button>
          <div class="layer-links" v-if="photo.canSegment && !draft.expired">
            <button v-for="label in [1,0]" :key="label" type="button" :aria-pressed="label === refining"
              :disabled="saving || correctionPoints.length >= 8" @click="toggleCorrection(label)">{{ label ? '＋ 加选' : '− 排除' }}</button>
            <button type="button" :disabled="saving || !draft.previous" @click="undoRefinement">撤销</button>
            <small>{{ correctionPoints.length }} / 8 点</small>
            <small v-if="draft.matched && draft.matched !== draft.concept?.trim()">识别结果 · {{ draft.matched }}</small>
          </div>
        </template>
        <template v-else-if="photo.canSegment">
          <input v-model="draft.concept" type="text" maxlength="31" :disabled="saving" aria-label="要识别的物体名称"
            placeholder="可填名称，如手表、相机" @keydown.enter.prevent="!$event.isComposing && segment()" />
          <button type="button" :disabled="saving" @click="segment()">{{ draft.concept?.trim() ? "按名称查找" : draft.needsRegion ? "重新识别" : "识别物体" }}</button>
        </template>
        <button v-if="draft.needsRegion && !segmenting" type="button" :disabled="saving" @click="chooseRegion(-1)">仅点选</button>
        <input v-if="segmenting || draft.regionId || draft.needsRegion && draft.subjectEdited" v-model="draft.subject" class="subject" aria-label="物体名称" maxlength="31" :disabled="saving"
          @input="draft.subjectEdited = true; draft.requestId = null" @keydown.enter.prevent placeholder="物体名称（选填，如手表、钟楼）" />
      </div>
      <p v-if="segmentMessage" class="hint" role="status">{{ segmentMessage }}</p>
      <p v-else-if="draft.needsRegion && !segmenting" class="hint" role="status">{{ photo.canSegment ? "识别已中断，请重新识别或选择「仅点选」。" : "识别暂不可用，选择「仅点选」可保留坐标和正文。" }}</p>
      <label>
        {{ draftObject ? '在「' + draftObject.label + '」留言 · 已有 ' + draftObject.count + ' 条'
          : draft.regionId || draft.needsRegion ? '给这个物体留言' : '在选中位置留言' }}
        <textarea ref="entry" v-model="draft.body" :readonly="saving || fixedDraft" @input="draft.requestId = null" rows="2" aria-describedby="note-length" />
      </label>
      <p v-if="draft.unconfirmed && !saving" class="hint" role="status">发送结果待确认。重新确认会核对原留言。</p>
      <p v-if="draft.conflict && !error" class="error" role="alert">{{ draft.conflict }}</p>
      <div class="compose-actions"><small id="note-length" :class="{ error: draftLength > 500 }">{{ draftLength }} / 500 字</small>
      <button class="secondary" type="button" :disabled="saving" @click="discardDraft">{{ fixedDraft ? "放弃这次留言" : "取消" }}</button>
      <button v-if="!draft.conflict" class="primary" :disabled="saving || segmenting || draft.needsRegion || draft.expired || !draftLength || draftLength > 500">{{ submitting ? "保存中…" : draft.unconfirmed ? "重新确认" : "保存留言" }}</button></div>
    </form>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="readError" class="error" role="alert">留言加载失败。{{ readError }} <button class="subtle" type="button" @click="load">重试</button></p>
    <p v-if="loading" class="hint" role="status">正在加载留言…</p>
    <p v-else-if="!notes.length && !readError" class="hint">这张照片还没有留言。</p>
    <div v-if="notes.length" class="list-heading">
      <h3 ref="listHeading" tabindex="-1" class="list-title">留言 <small>{{ notes.length }} 条{{ objects.size ? ' · ' + objects.size + ' 个物体' : '' }}</small></h3>
      <div v-if="objects.size" class="list-mode" role="group" aria-label="留言展示方式">
        <button type="button" :aria-pressed="grouped" @click="viewState.byTime = false">按物体</button>
        <button type="button" :aria-pressed="!grouped" @click="viewState.byTime = true">按时间</button>
      </div>
    </div>
    <div v-if="notes.length" class="note-filters" role="group" aria-label="筛选照片留言">
      <label class="note-search"><Search :size="16" aria-hidden="true" /><input ref="searchInput" v-model="viewState.query" type="search"
        aria-label="搜索作者、物体或留言" aria-description="也可输入 #编号 精确查找" placeholder="#编号、作者、物体或留言" /></label>
      <button v-if="user" type="button" :aria-pressed="viewState.mine" class="mine-filter" @click="viewState.mine = !viewState.mine">只看我的</button>
      <button type="button" class="sort-notes" @click="viewState.oldest = !viewState.oldest"><ArrowUpDown :size="15" aria-hidden="true" />
        {{ viewState.oldest ? '最早在前' : '最新在前' }}</button>
    </div>
    <div v-if="notes.length && filtering" class="filter-result">
      <span role="status">{{ visibleNotes.length ? '找到 ' + visibleNotes.length + ' 条留言' : '没有符合条件的留言' }}</span>
      <button class="subtle" type="button" @click="clearFilters(); searchInput?.focus()">清除筛选</button>
    </div>
    <div v-if="visibleNotes.length">
      <div v-if="list.pages > 1" class="list-pages">
        <button type="button" :disabled="list.page === 1" @click="changePage(-1)">上一页</button>
        <span role="status">{{ list.page }} / {{ list.pages }}</span>
        <button type="button" :disabled="list.page === list.pages" @click="changePage(1)">下一页</button>
      </div>
      <section v-for="thread in list.rows" :key="thread.key"
        :class="{ thread: grouped, active: grouped && !!thread.regionId && selectedNote?.regionId === thread.regionId }">
        <div v-if="grouped" class="thread-bar">
          <template v-if="thread.regionId">
            <button type="button" class="thread-title" :aria-label="'定位到' + thread.label + '，' + thread.count + ' 条留言'"
              :disabled="saving || fixedDraft" @click="locate(thread.firstId)">
              <span class="thread-thumb" aria-hidden="true">
                <img v-if="thread.hasCutout" alt="" loading="lazy" :src="'/api' + photoPath + '/regions/' + thread.regionId + '/cutout'"
                  @error="$event.currentTarget.hidden = true" />
                <Layers :size="18" />
              </span>
              <span><strong>{{ thread.label }}</strong><small>{{ thread.count }} 条留言</small></span>
            </button>
            <button v-if="!draft && !picking" class="thread-reply" type="button" :disabled="saving || !ratio || imageFailed"
              :aria-label="'在' + thread.label + '留言'" @click="compose(thread.notes[0], 'reply')">
              <MessageCirclePlus :size="15" />在此留言
            </button>
          </template>
          <template v-else>
            <MapPin :size="16" /><strong>{{ thread.label }}</strong><small>{{ thread.count }} 条</small>
          </template>
          <button v-if="thread.count > 1" type="button" class="thread-fold" :aria-expanded="!folded.has(thread.key)"
            :aria-label="(folded.has(thread.key) ? '展开' : '收起') + thread.label + '的留言'" @click="toggleThread(thread)">
            <ChevronRight :size="17" />
          </button>
        </div>
        <ul v-if="!grouped || thread.count === 1 || !folded.has(thread.key)" :aria-label="thread.label || '本张照片的留言'">
          <li v-for="note in thread.notes" :key="note.id" :class="{ chosen: note.id === viewState.selectedId }">
            <button :id="'photo-note-row-' + note.id" class="note-row" :aria-current="note.id === viewState.selectedId ? 'true' : undefined" @click="locate(note.id)">
              <span class="note-number">{{ note.number }}</span>
              <span class="row-copy">
                <strong>{{ note.author }}<span v-if="!grouped && note.regionId" class="object-label">{{ objects.get(note.regionId)?.label }}</span></strong>
                <span>{{ note.body }}</span>
              </span>
            </button>
            <button v-if="user && (user.id === note.user_id || user.role === 'ADMIN')" class="danger"
              aria-label="删除照片留言" :aria-describedby="'photo-note-row-' + note.id" :disabled="saving" @click="remove(note)"><Trash2 :size="16" /></button>
          </li>
        </ul>
      </section>
      <div v-if="list.pages > 1" class="list-pages">
        <button type="button" :disabled="list.page === 1" @click="changePage(-1)">上一页</button>
        <span>{{ list.page }} / {{ list.pages }}</span>
        <button type="button" :disabled="list.page === list.pages" @click="changePage(1)">下一页</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.photo-notes {
  --ink: #1c302e;
  --paper: #faf7f1;
  --accent: #a6492e;
  --muted: #616b63;
  --line: #dcdad1;
  container-type: inline-size;
  color: var(--ink);
}
.photo-notes header, .photo-notes h2, .note-tools, .marker-bar, .note-pager,
.note-filters, .filter-result, .compose-actions, .photo-notes li { display: flex; align-items: center; }
.photo-notes header { justify-content: space-between; flex-wrap: wrap; gap: 6px 14px; margin-bottom: 13px; }
.photo-notes h2 {
  align-items: baseline;
  gap: 12px;
  margin: 0;
  font: 650 clamp(22px, 4.6cqi, 30px)/1.4 "Songti SC", "Noto Serif CJK SC", SimSun, serif;
  letter-spacing: .04em;
}
.photo-notes h2 small { font: 500 12px/1.3 ui-monospace, monospace; letter-spacing: 0; white-space: nowrap; color: var(--muted); }
.photo-notes header .subtle {
  display: inline-flex; align-items: center; gap: 5px; min-height: 36px;
  padding: 0 11px; color: var(--ink); border: 1px solid var(--line); border-radius: 20px;
}
.photo-notes :is(button, textarea):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.photo-viewer { overflow: hidden; border-radius: 15px; background: var(--ink); }
.note-stage {
  overflow: hidden;
  display: flex; align-items: center; justify-content: center; position: relative;
  min-height: clamp(158px, 42cqi, 340px); background: #182422;
}
.note-frame {
  transform-origin: top left;
  position: relative; min-width: 0; max-width: 100%;
  /* 留出边缘标记的点击空间；定位始终以实际照片为基准。 */
  margin: 22px;
}
.image-recovery {
  display: grid; justify-items: center; gap: 9px;
  padding: 18px; color: #f7f4ea; font-size: .9rem;
}
.image-recovery button { min-height: 38px; padding: 0 14px; border: 1px solid #779086; border-radius: 7px; color: #fff; }
.note-target {
  display: block; width: 100%; padding: 0; border: 0; line-height: 0;
  background: none; cursor: crosshair; user-select: none; -webkit-touch-callout: none;
}
.photo-notes .note-target:focus-visible { outline: 3px solid #ffcfad; outline-offset: -3px; }
.note-target img { display: block; width: 100%; height: auto; }
.region-overlay { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.region-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.region-controls input { flex: 1 1 9rem; min-width: 0; border: 1px solid var(--line); border-radius: 8px; padding: 9px; font: inherit; }
.region-controls .subject { flex-basis: 100%; }
.region-controls > span { margin-right: auto; font-size: .9rem; white-space: nowrap; }
.region-controls > .queue-status { flex: 1 1 12rem; white-space: normal; line-height: 1.5; }
.region-controls button { color: #803923; background: #f6e8d9; padding: 0 12px; border-radius: 8px; min-height: 40px; white-space: nowrap; }
.region-status { display: flex; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
.region-status img, .region-options span {
  width: 44px; height: 44px; padding: 3px; background: #fffdf7; border: 1px solid var(--line); border-radius: 9px; object-fit: contain;
}
.region-options { display: flex; flex-wrap: wrap; gap: 6px; width: 100%; }
@container (min-width: 540px) {
  .region-options { width: auto; }
}
.region-options label { position: relative; }
.region-options input {
  position: absolute; inset: 0; z-index: 1; opacity: 0; cursor: pointer; width: 100%; height: 100%; margin: 0; padding: 0;
}
.region-options span {
  display: grid; place-items: center; width: clamp(40px, calc((100cqi - 60px) / 5), 54px); height: auto; aspect-ratio: 1;
}
.region-options img { width: 100%; height: 100%; min-height: 0; object-fit: contain; }
.region-options img:not([hidden]) + b { display: none; }
.region-options input:hover + span { border-color: #87a89a; }
.region-options input:checked + span { background: #e7f0e9; border-color: #225347; box-shadow: inset 0 0 0 1px #225347; }
.region-options input:focus-visible + span { outline: 2px solid var(--accent); outline-offset: 1px; }
.region-options svg { position: absolute; right: 0; bottom: 0; padding: 2px; color: white; background: #225347; border-radius: 7px 0 8px 0; }
.layer-tip { position: absolute; bottom: 9px; left: 12px; max-width: 92%; padding: 4px 10px; color: white; background: #102a26e6; border-radius: 6px; font-size: .84rem; pointer-events: none; overflow-wrap: anywhere; }
.correction { position: absolute; transform: translate(-50%, -50%); pointer-events: none; color: white; background: #16654f; border: 2px solid white; border-radius: 50%; width: 20px; height: 20px; text-align: center; line-height: 16px; z-index: 2; }
.correction.exclude { background: #a43a21; }
.layer-links { width: 100%; display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin: 6px 0; }
.layer-links button { min-height: 36px; padding: 6px 10px; border: 1px solid #becfc5; background: #eff4ed; color: #254c40; border-radius: 9px; font-size: .86rem; overflow-wrap: anywhere; }
.layer-links button[aria-pressed=true] { color: #fff; background: #225347; border-color: #225347; }
.layer-links small { white-space: nowrap; }
.layer-links small + small { white-space: normal; overflow-wrap: anywhere; }
.layer-links .memory { width: 100%; text-align: left; background: transparent; }
@media (prefers-reduced-motion: no-preference) {
  .note-frame { transition: transform 320ms cubic-bezier(.22,.68,.26,1); }
  .region-overlay { animation: reveal-selection 200ms ease-out; }
}
@keyframes reveal-selection { from { opacity: 0 } to { opacity: 1 } }
.note-pin, .location-cue, .draft-ring { position: absolute; transform: translate(-50%, -50%); }
.note-pin {
  display: grid; place-items: center; width: 44px; height: 44px; padding: 0;
  border: 0; background: transparent; border-radius: 50%;
}
.pin-ring {
  box-sizing: border-box; width: 13px; height: 13px; border: 2px solid #fff9ee;
  border-radius: 50%; box-shadow: 0 0 0 1px #26342ee6; pointer-events: none;
}
.note-pin.chosen, .note-pin:focus-visible { z-index: 1; }
.note-pin.chosen .pin-ring, .location-cue, .draft-ring {
  width: 19px; height: 19px; border-color: #ffd6a8;
}
.photo-notes .note-pin:focus-visible { outline: none; }
.note-pin:focus-visible .pin-ring { outline: 2px dashed white; outline-offset: 4px; }
.location-cue, .draft-ring { z-index: 2; pointer-events: none; }
.draft-ring { border-style: dashed; }
.note-pin.pin-inactive { pointer-events: none; }
.note-tools { flex-wrap: wrap; gap: 5px 8px; padding: 8px 10px; border-top: 1px solid #ffffff26; }
.note-tools .secondary, .marker-toggle, .note-pager button, .same-point {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 38px; white-space: nowrap;
}
.note-tools .secondary {
  flex: none; padding: 0 14px; border: 0; border-radius: 8px;
  background: #f7eee1; color: var(--ink); font-size: .9rem; font-weight: 650;
}
.note-tools .secondary svg { color: var(--accent); }
.marker-bar { flex: 1 1 auto; flex-wrap: wrap; gap: 4px; }
.marker-toggle, .note-pager button { background: transparent; border: 0; border-radius: 6px; color: #eeeae0; }
.marker-toggle { padding: 0 8px; font-size: .85rem; }
.note-pager { margin-left: auto; color: #e0e6de; }
.note-pager span { text-align: center; font: 500 12px/1.25 system-ui; font-variant-numeric: tabular-nums; white-space: nowrap; }
.note-pager button { min-width: 36px; padding: 0; }
.note-tools button:focus-visible { outline-color: #ffcfad; }
.hint, .error { margin: 10px 0; font-size: .86rem; line-height: 1.55; }
.hint { color: var(--muted); }
.note-saved {
  display: flex; align-items: center; gap: 7px; width: fit-content; padding: 4px 10px;
  border: 1px solid #c4d8c8; border-radius: 20px; color: #335d45; background: #edf5ec;
}
.error { color: #a4342b; }
.selected-note, .note-compose {
  margin: 15px 0; padding: 16px; border: 1px solid #e0cdb8; border-radius: 12px; background: var(--paper);
}
.selected-note {
  display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; scroll-margin-block: 12px;
  border-left: 3px solid var(--accent); background: #fbf2e8;
}
.selected-note:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.note-byline { display: flex; align-items: center; flex-wrap: wrap; gap: 9px; }
.object-label { font-size: .81rem; font-weight: 500; color: #356753; overflow-wrap: anywhere; }
.note-row .object-label { margin-left: 8px; }
.note-number {
  display: inline-grid; place-items: center; flex-shrink: 0; min-width: 26px; height: 26px; padding: 0 4px;
  border: 1px solid #d3d7cc; border-radius: 30px; background: #f6f6ef; color: var(--ink);
  font: 650 12px/1 ui-monospace, monospace; white-space: nowrap;
}
.chosen .note-number, .selected-note .note-number { background: var(--accent); color: white; border-color: var(--accent); }
.selected-copy { overflow-wrap: anywhere; }
.selected-copy strong, .note-row strong { font-weight: 650; font-size: .85rem; }
.selected-copy p {
  margin: 5px 0 0; font: 500 1.07rem/1.65 "Songti SC", "Noto Serif CJK SC", SimSun, serif;
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.same-point { justify-self: start; min-height: 34px; padding: 0 9px; border: 1px solid #d6b49b; border-radius: 7px; background: transparent; color: #864127; font-size: .82rem; }
.same-point-notes { min-width: 0; padding-top: 9px; border-top: 1px solid #e4d4c2; }
.same-point-notes > span { color: var(--muted); font-size: .82rem; }
.same-point-members { display: flex; gap: 6px; padding: 5px 4px; overflow-x: auto; }
.same-point-members button {
  flex: none; min-width: 38px; min-height: 36px; padding: 0 9px; border-radius: 7px; border: 1px solid #d6b49b;
  color: #783c24; background: #fffaf4; font: 650 .83rem/1 ui-monospace, monospace;
}
.same-point-members button[aria-pressed="true"] { background: var(--accent); color: white; border-color: var(--accent); }
.note-compose > label { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; font-weight: 650; font-size: .95rem; overflow-wrap: anywhere; }
.note-compose textarea {
  width: 100%; min-height: 5em; padding: 10px 12px; border: 1px solid #c9c9b9;
  border-radius: 8px; background: #fffdfa; font-family: inherit; font-size: 1rem; font-weight: 400; line-height: 1.55;
}
.compose-actions { flex-wrap: wrap; justify-content: flex-end; gap: 7px; margin-top: 10px; }
.compose-actions small { margin-right: auto; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.compose-actions small.error { color: #a4342b; }
.compose-actions button { min-height: 38px; padding: 0 12px; border-radius: 7px; }
.compose-actions .primary { border-color: var(--accent); color: #fff; background: var(--accent); }
.list-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 7px; margin: 21px 0 10px; }
.list-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 9px; margin: 0; font-size: 1.05rem; font-weight: 650; scroll-margin-top: 90px; }
.list-title small, .thread-bar small { font: 500 12px/1.4 system-ui; font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
.list-mode { display: flex; padding: 3px; border-radius: 9px; background: #edeee6; }
.list-mode button { min-height: 32px; padding: 0 12px; font-size: .85rem; border-radius: 7px; }
.list-mode [aria-pressed="true"] { color: #fffaf1; background: var(--ink); }
.note-filters { flex-wrap: wrap; gap: 6px; }
.note-search {
  display: flex; align-items: center; gap: 7px; flex: 1 1 10rem; min-width: 0; padding: 0 10px;
  border: 1px solid var(--line); border-radius: 8px; background: #fffdfa; color: var(--muted);
}
.note-search svg { flex-shrink: 0; }
.note-search input { flex: 1; min-width: 0; width: 100%; min-height: 38px; padding: 0; border: 0; background: transparent; color: var(--ink); box-shadow: none; }
.note-search:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }
.note-filters button { display: inline-flex; align-items: center; gap: 4px; min-height: 38px; padding: 0 10px; border-radius: 8px; color: var(--ink); font-size: .85rem; }
.mine-filter { border: 1px solid var(--line); background: transparent; }
.mine-filter[aria-pressed="true"] { background: var(--ink); border-color: var(--ink); color: #fff; }
.sort-notes { border: 1px solid transparent; background: #edeee6; }
.filter-result { justify-content: space-between; gap: 8px; margin-top: 6px; color: var(--muted); font-size: .85rem; }
.filter-result button { min-height: 32px; padding: 0 4px; color: var(--accent); }
.photo-notes ul { padding: 0; margin: 12px 0 0; list-style: none; }
.list-pages { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin: 10px 0; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; font-size: .85rem; }
.list-pages button { padding: 0 14px; min-height: 38px; color: var(--ink); background: #edeee6; border-radius: 12px; }
.list-pages button:disabled { opacity: .5; }
.thread { margin: 14px 0; border: 1px solid var(--line); border-radius: 12px; }
.thread.active { border-color: #8ca999; }
.thread-bar, .thread-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
.thread-bar { padding: 9px 10px; border-radius: 11px 11px 0 0; background: #f2f3ed; }
.thread-bar:only-child { border-radius: 11px; }
.thread.active .thread-bar { background: #e6efe6; }
.thread-bar strong { display: block; font-size: .95rem; overflow-wrap: anywhere; }
.thread-title { flex: 1; justify-content: flex-start; text-align: left; padding: 0; color: var(--ink); }
.thread-thumb {
  flex: none; display: grid; place-items: center; width: 43px; height: 43px; padding: 3px;
  color: #3f6453; background: #fffdf7; border: 1px solid #dce0d6; border-radius: 9px;
}
.thread-thumb img { width: 35px; height: 35px; object-fit: contain; }
.thread-thumb img:not([hidden]) + svg { display: none; }
.thread-reply { flex: none; gap: 6px; min-height: 36px; color: #29533f; font-size: .85rem; white-space: nowrap; }
.thread-fold { flex: none; margin-left: auto; width: 36px; height: 36px; color: #42594b; }
.thread-fold[aria-expanded="true"] svg { transform: rotate(90deg); }
.thread ul { margin: 0; padding: 0 6px; }
.thread li:first-child { border-top: 0; }
.photo-notes li { gap: 8px; padding: 3px 6px; border-top: 1px solid var(--line); }
.photo-notes li.chosen { border-radius: 6px; background: #f7eee3; }
.note-row { flex: 1; min-width: 0; display: flex; align-items: flex-start; justify-content: flex-start; gap: 12px; padding: 9px 5px; border-radius: 6px; background: transparent; color: var(--ink); text-align: left; }
.row-copy { min-width: 0; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.note-row strong { display: block; margin-bottom: 2px; }
.photo-notes li .danger { flex: none; align-self: flex-start; min-width: 40px; min-height: 40px; border-radius: 7px; color: var(--accent); }
@media (prefers-reduced-motion: no-preference) {
  .location-cue { animation: locate-ring 180ms ease-out; }
  @keyframes locate-ring { from { opacity: .5; transform: translate(-50%, -50%) scale(1.3); } }
  .selected-copy p, .note-compose, .note-saved { animation: note-appear 190ms ease-out; }
  @keyframes note-appear {
    from { opacity: .45; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }
}
@media (hover: hover) {
  .marker-bar button:enabled:hover { background: #ffffff17; }
  .note-row:hover { background: #1c302e08; }
  .same-point:enabled:hover { background: #f3e2d2; }
}
@container (max-width: 430px) {
  .thread-bar, .thread-title { gap: 5px; }
  .thread-title > span:last-child { min-width: 0; }
  .thread-title strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .thread-reply { padding: 0 4px; }
  .thread-reply svg { display: none; }
  .note-search { flex-basis: 100%; }
  .marker-toggle { padding: 0 5px; }
  .note-tools { padding: 6px 8px; gap: 4px; }
  .note-tools .secondary { padding: 0 10px; }
  .note-pager button { min-width: 32px; }
  .selected-note { padding: 12px; }
}
</style>
