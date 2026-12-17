<script setup>
import {
  ref,
  shallowRef,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
} from "vue";
import { nextRatingSequence } from "./rating-sequence.js";
import { sendForm, useEditorMedia } from "./editor-media.js";
import { useEditorDraft } from "./editor-draft.js";
import TicketMedia from "./TicketMedia.vue";
import PhotoNotes from "./PhotoNotes.vue";
import AdminReview from "./AdminReview.vue";
import { readCommentWindow } from "../../miniprogram/comment-pages.js";
import {
  Aperture,
  BookOpen,
  Plus,
  Search,
  SlidersHorizontal,
  ArrowUpRight,
  Star,
  MessageCircle,
  X,
  ImagePlus,
  Film,
  LogOut,
  ShieldCheck,
  Trash2,
  CalendarDays,
  Settings,
  RefreshCw,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  PencilLine,
  Send,
  Check,
  Globe,
  UserRound,
  Quote,
  MoreHorizontal,
  Save,
  Play,
  UploadCloud,
} from "lucide-vue-next";
function topicIdInUrl() {
  return Number(/^#topic\/([1-9]\d*)$/.exec(location.hash)?.[1]) || null;
}
const topicPageId = ref(topicIdInUrl());
const user = ref(null),
  token = ref(localStorage.getItem("moment-token") || ""),
  view = ref(topicPageId.value ? "topic" : location.hash.startsWith("#admin") ? "admin" : "discover"),
  adminTab = ref("overview"),
  modal = ref(""),
  dialog = ref(""),
  authRequest = shallowRef(null),
  sessionCheck = shallowRef(null),
  busy = ref(false),
  loading = ref(false),
  feedLoading = ref(true),
  feedGrid = ref(null),
  pendingFeedHeight = ref(0),
  error = ref(""),
  toast = ref(""),
  posts = ref([]),
  topics = ref([]),
  tags = ref([]),
  total = ref(0),
  feedTotal = ref(0),
  page = ref(1),
  searchInput = ref(""),
  criteria = ref(emptyCriteria()),
  feedError = ref(""),
  optionsError = ref(""),
  adminLoadError = ref(""),
  filters = ref(false),
  selected = ref(null),
  comments = ref([]),
  nextCommentsPage = ref(null),
  readingComments = ref(false),
  commentsError = ref(""),
  comment = ref(""),
  score = ref(0),
  stats = ref(null),
  adminRows = ref([]),
  audit = ref([]),
  searchAdmin = ref("");
const authForm = ref({ username: "", password: "", nickname: "" }),
  register = ref(false),
  password = ref({ oldPassword: "", password: "" }),
  editor = ref({
    title: "",
    body: "",
    tags: "",
    topicId: "",
    media: [],
    id: null,
  });
const mediaIndex = ref(0),
  accountMenu = ref(false),
  ownerMenu = ref(false),
  hoverScore = ref(0),
  pendingScore = ref(0),
  fileInput = ref(null),
  sort = ref("latest");
const pageSize = 10;
const sharedTopic = computed(() => topics.value.find(topic => topic.title === "共同回忆" && topic.creator_id == null));
const pageTopic = computed(() => topics.value.find(topic => topic.id === topicPageId.value));
let feedRevision = 0;
let editorOpenRevision = 0;
let adminRevision = 0;
let optionsRevision = 0;
let publishAfterLogin = null;
let snapshotMaxId;
function emptyCriteria() {
  return { q: "", tags: [], topic: "", from: "", to: "" };
}
const invalidDateRange = computed(() => {
  const { from, to } = criteria.value;
  return Boolean(from && to && from > to);
});
const activeConditions = computed(() => {
  const { q, from, to, topic, tags } = criteria.value;
  const conditions = [];
  if (q) conditions.push({ field: "q", label: "关键词 " + q });
  if (from) conditions.push({ field: "from", label: "从 " + from });
  if (to) conditions.push({ field: "to", label: "至 " + to });
  if (topic) {
    const name = topics.value.find(t => String(t.id) === topic)?.title;
    conditions.push({ field: "topic", label: "主题 " + (name || topic) });
  }
  return conditions.concat(tags.map(value => ({ field: "tag", value, label: "# " + value })));
});
let commentAttempt;
let detailRevision = 0;
let activeDetailRead;
let commentsRevision = 0;
let commentOrderVersion;
let loadedCommentPage = 1;
let feedPosition = 0;
const categoryTags = computed(() => tags.value.map(t => t.name));
const activeMedia = computed(() => selected.value?.media[mediaIndex.value]);
const photoNumbers = computed(() => Object.fromEntries((selected.value?.media || []).filter(m => m.type === "image").map((m, i) => [m.id, i + 1])));
const photoViewer = ref(null);
const checkingCommentOrigin = shallowRef(null);
const returnedCommentId = ref(null);
const photoEntry = ref(null);
const photoDraft = ref(null);
const photoViewState = ref(null);
const hasUnsavedPhotoNote = computed(() => !!(photoDraft.value?.unconfirmed || photoDraft.value?.body?.trim()));
function warnOnPendingChanges(event) {
  event.preventDefault();
  event.returnValue = true;
}
watch([() => photoViewer.value?.mediaId, token, () => selected.value?.id], ([media, session, post], [previousMedia, previousSession, previousPost]) => {
  const sameAlbum = media && previousMedia && session === previousSession && post === previousPost;
  const markersVisible = Boolean(sameAlbum && photoViewState.value?.markersVisible);
  photoDraft.value = null;
  photoViewState.value = { query: "", mine: false, oldest: false, selectedId: null, markersVisible, handledFocus: null };
}, { flush: "sync", immediate: true });
const photoNotesVersion = ref(0);
const workspaceCheck = shallowRef(null);
watch([modal, editor], () => { workspaceCheck.value = null; }, { flush: "sync" });
watch(modal, () => { photoViewer.value = null; returnedCommentId.value = null; });
function canLeavePhoto() {
  if (!hasUnsavedPhotoNote.value) return true;
  return confirm(photoDraft.value?.unconfirmed
    ? "这条照片留言可能已经发送。离开后将无法在这里重新确认，仍要离开吗？"
    : "这条照片留言还未保存，确定放弃并离开吗？");
}
function openPhotoNotes(mediaId, noteId = null) {
  const index = selected.value.media.findIndex(m => m.type === "image" && m.id === mediaId);
  if (index < 0 || !canLeavePhoto()) return;
  // 从同一张照片的另一条评论进入时，草稿坐标也需要随这次导航清空。
  photoDraft.value = null;
  returnedCommentId.value = null;
  mediaIndex.value = index;
  photoViewer.value = { mediaId, noteId, originCommentId: noteId, originPage: noteId ? loadedCommentPage : 1 };
}
function chooseGalleryItem(index) {
  if (index === mediaIndex.value || !canLeavePhoto()) return;
  mediaIndex.value = index;
  if (photoViewer.value) {
    photoViewer.value = { ...photoViewer.value, mediaId: activeMedia.value.id, noteId: null, saved: false };
  }
}
async function closePhotoNotes() {
  const viewer = photoViewer.value;
  if (!viewer || checkingCommentOrigin.value === viewer || !canLeavePhoto()) return;
  const origin = viewer.originCommentId;
  if (origin) {
    checkingCommentOrigin.value = viewer;
    const result = await readComments();
    if (checkingCommentOrigin.value === viewer) checkingCommentOrigin.value = null;
    if (photoViewer.value !== viewer) return;
    if (!result || (result.sourceSearchIncomplete && !result.items.some(item => item.id === origin))) {
      notice(commentsError.value || "评论列表正在更新，请再试一次");
      return;
    }
  }
  photoViewer.value = null;
  await nextTick();
  if (modal.value !== "detail" || photoViewer.value) return;
  const commentLink = origin && document.getElementById("locate-photo-comment-" + origin);
  returnedCommentId.value = commentLink ? origin : null;
  (commentLink || photoEntry.value)?.focus();
  if (origin && !commentLink) notice("来源留言已移除");
  if (!document.hidden && !workspaceCheck.value && activeDetailRead !== detailRevision)
    void refreshDetail(selected.value.id, false, true);
}
function concealDetail() {
  workspaceCheck.value = { error: "" };
  ++detailRevision;
  ++commentsRevision;
  comments.value = [];
  nextCommentsPage.value = null;
  if (dialog.value === "rating") closeDialog();
}
async function resumePage() {
  const detailId = modal.value === "detail" && selected.value?.id;
  const form = modal.value === "editor" && editor.value.id && editor.value;
  if (detailId) concealDetail();
  else workspaceCheck.value = form ? { error: "" } : null;
  const check = workspaceCheck.value;
  // 详情和编辑页下方的列表也可能包含刚刚被封存的作品。
  if (view.value === "admin") {
    if (user.value?.role === "ADMIN" && ["overview", "posts"].includes(adminTab.value)) {
      ++adminRevision;
      stats.value = null;
      adminRows.value = [];
      total.value = 0;
      loading.value = true;
      if (!document.hidden) void loadAdmin();
    }
  } else if (view.value !== "mine" || user.value) {
    ++feedRevision;
    ++optionsRevision;
    if (feedGrid.value) pendingFeedHeight.value = feedGrid.value.offsetHeight;
    feedLoading.value = true;
    tags.value = [];
    if (!document.hidden) {
      void load(page.value === 1 && !modal.value);
      void loadFilterOptions();
    }
  }
  if (document.hidden || !check) return;
  if (detailId) return refreshDetail(detailId, true);
  try {
    const latest = await api("/posts/" + form.id);
    if (workspaceCheck.value !== check) return;
    if (!latest.sealed && latest.user_id === user.value?.id) {
      if (latest.version !== form.version) conflict.value = true;
      workspaceCheck.value = null;
      return;
    }
  } catch (e) {
    if (workspaceCheck.value !== check) return;
    if (e.status !== 404) {
      workspaceCheck.value = { error: e.message };
      return;
    }
  }
  if (dirty.value) saveDraft();
  closePage();
  notice("这条片刻当前无法编辑");
}
async function photoNoteChanged({ postId, mediaId, session, draft, noteId }) {
  if (token.value !== session) return;
  if (modal.value === "detail" && selected.value?.id === postId) {
    if (photoViewer.value?.mediaId === mediaId) {
      if (draft && photoDraft.value === draft) {
        photoDraft.value = null;
        photoViewer.value = { ...photoViewer.value, noteId, saved: true };
      } else {
        photoNotesVersion.value++;
      }
    }
    if (!document.hidden) await refreshDetail(postId, true);
  }
  if (view.value !== "admin") await load(false, { background: true });
}
async function photoUnavailable(id) {
  if (modal.value !== "detail" || selected.value?.id !== id) return;
  concealDetail();
  photoViewer.value = null;
  notice("媒体已移除或作品不可见");
  await refreshDetail(id, true);
}
const isWorkspace = computed(
  () => view.value === "admin" || ["editor", "detail"].includes(modal.value),
);
function feedScroll() {
  nextTick(() =>
    document
      .getElementById("moments-feed")
      ?.scrollIntoView({ behavior: "smooth", block: "start" }),
  );
}
function chooseTag(value) {
  const selected = criteria.value.tags;
  if (!value) criteria.value.tags = [];
  else if (selected.includes(value)) criteria.value.tags = selected.filter(tag => tag !== value);
  else criteria.value.tags = [...selected, value];
  load();
  feedScroll();
}
function clearCriteria() {
  searchInput.value = "";
  criteria.value = emptyCriteria();
}
function resetFilters() {
  clearCriteria();
  return load();
}
function removeCondition({ field, value }) {
  if (field === "tag") {
    criteria.value.tags = criteria.value.tags.filter(tag => tag !== value);
  } else {
    criteria.value[field] = "";
    if (field === "q") searchInput.value = "";
  }
  return load();
}
function submitSearch(discover = false) {
  if (discover) {
    if (!canLeaveWorkspace()) return;
    view.value = "discover";
    topicPageId.value = null;
    modal.value = "";
    if (location.hash) history.replaceState(history.state, "", location.pathname + location.search);
    feedScroll();
  }
  criteria.value.q = searchInput.value.trim();
  return load();
}
function discoverTag(value) {
  if (!canLeaveWorkspace()) return;
  modal.value = "";
  view.value = "discover";
  if (topicPageId.value) history.replaceState(history.state, "", location.pathname + location.search);
  topicPageId.value = null;
  if (!criteria.value.tags.includes(value)) criteria.value.tags.push(value);
  load();
  feedScroll();
}
function chooseTopic(t) {
  if (t.id === sharedTopic.value?.id) return navigate("topic", t.id);
  criteria.value.topic = String(t.id);
  load();
  feedScroll();
}
function closePage() {
  const returningToFeed = modal.value === "detail";
  const position = returningToFeed ? feedPosition : 0;
  if (dialog.value === "rating") closeDialog();
  modal.value = "";
  ownerMenu.value = false;
  nextTick(() => window.scrollTo({ top: position, behavior: "instant" }));
  if (returningToFeed) return load(false, { background: true });
}
function closeUnavailableDetail(id) {
  if (posts.value.some(post => post.id === id)) {
    posts.value = posts.value.filter(post => post.id !== id);
    feedTotal.value--;
  }
  if (modal.value === "detail") return closePage();
  return load(false, { background: true });
}
function draftKey(id = null) {
  // 浏览器已按服务来源隔离存储。同地址重建数据库后，数字 ID 和账号名仍可能被复用。
  // 旧版只有数字 ID 的草稿无法核实归属，原样保留，不自动读入新账号。
  const { id: userId, username, createdAt } = user.value;
  const account = ["moment-web-draft-v2", userId, username, encodeURIComponent(createdAt)].join("-");
  if (id) return account + "-edit-" + id;
  return account + (view.value === "topic" ? "-topic-" + topicPageId.value : "");
}
function newPostForm() {
  return {
    id: null,
    title: "",
    body: "",
    tags: "",
    topicId: view.value === "topic" ? topicPageId.value : criteria.value.topic || "",
    media: [],
    capsule: false,
    unlockLocal: "",
  };
}
function discardSubmission() {
  if (!confirm("放弃当前表单里的文字和附件，另写一条？如果上次投稿已发布，原作品会保留。")) return;
  clearDraft();
  switchDraft();
  error.value = "";
}
function trapFocus(e) {
  const items = [
    ...e.currentTarget.querySelectorAll("button,input,select,textarea,a[href]"),
  ].filter((x) => !x.disabled);
  const first = items[0],
    last = items.at(-1);
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first?.focus();
  }
}
function escapeKey(e) {
  if (e.key === "Escape" && !e.isComposing) {
    if (dialog.value) dismissDialog();
    accountMenu.value = false;
    ownerMenu.value = false;
  }
}
let dialogOpener = null;
watch(dialog, (value) => {
  document.body.style.overflow = value ? "hidden" : "";
  if (value) {
    const selector = value === "rating" ? ".rating-cancel" : ".dialog input";
    (document.querySelector(selector) || document.querySelector(".dialog .close"))?.focus();
  } else {
    // 登录成功后，用户菜单会替换原来的登录按钮。
    const accountButton = ".header-login, .account-trigger";
    const target = !dialogOpener?.isConnected && dialogOpener?.matches(accountButton)
      ? document.querySelector(accountButton) : dialogOpener;
    if (target?.isConnected) target.focus({ preventScroll: true });
    dialogOpener = null;
  }
}, { flush: "post" });
const { video, videoUrl, previewError, pending, upload, cancelUpload, clearPending, resumeUpload } =
  useEditorMedia({ editor, modal, token, api, notice });
const {
  startEditor, saveDraft, draftStatus, canLeaveEditor, dirty, prepareSubmission, clearDraft, conflict, resolveConflict,
  drafts, draftsOpen, currentKey, switchDraft, removeDraft, tabOnly,
} = useEditorDraft({ editor, modal, pending, notice, newPostForm });
const submitting = ref(false);
function canLeaveWorkspace() {
  if (submitting.value && modal.value === "editor") {
    notice("正在保存，请稍候");
    return false;
  }
  return canLeavePhoto() && canLeaveEditor();
}
watch(() => hasUnsavedPhotoNote.value || dirty.value || !!pending.value ||
  (modal.value === "editor" && (tabOnly.value || submitting.value)), (unsaved, _, onCleanup) => {
  if (!unsaved) return;
  window.addEventListener("beforeunload", warnOnPendingChanges);
  onCleanup(() => window.removeEventListener("beforeunload", warnOnPendingChanges));
});
function removeVideo() {
  if (video.value) editor.value.media.splice(editor.value.media.indexOf(video.value), 1);
  clearPending();
}
onMounted(() => window.addEventListener("keydown", escapeKey));
onBeforeUnmount(() => {
  clearTimeout(toastTimer);
  authRequest.value?.abort();
  window.removeEventListener("online", retrySession);
  window.removeEventListener("popstate", followHistory);
  document.removeEventListener("visibilitychange", resumePage);
  window.removeEventListener("keydown", escapeKey);
  document.body.style.overflow = "";
});
const activeNav = computed(() => {
  if (modal.value === "editor") return "editor";
  return view.value === "topic" ? "discover" : view.value;
});
const chartMax = computed(() =>
  Math.max(
    1,
    ...(stats.value?.daily || []).flatMap((d) => [d.users, d.posts, d.active]),
  ),
);
async function api(url, options = {}) {
  const requestToken = token.value;
  const form = options.body instanceof FormData;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, options.method === "POST" && /\/segments$/.test(url) ? 110000 : form ? 60000 : 15000);
  let r, b;
  try {
    const send = form ? sendForm : fetch;
    r = await send("/api" + url, {
      ...options,
      signal: controller.signal,
      headers: {
        ...(form ? {} : { "Content-Type": "application/json" }),
        ...(requestToken ? { Authorization: "Bearer " + requestToken } : {}),
        ...options.headers,
      },
      body: form ? options.body : JSON.stringify(options.body),
    });
    if (r.status < 500) b = await r.json();
  } catch (error) {
    if (options.signal?.aborted) throw error;
    let message = "连接失败，请检查服务地址与网络";
    if (controller.signal.aborted) message = "请求超时，请重试";
    else if (error instanceof SyntaxError) message = "服务响应异常，请稍后重试";
    throw Object.assign(new Error(message), { transportFailure: true });
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
  }
  if (r.status >= 500) throw Object.assign(new Error("服务暂不可用，请稍后重试"), { status: r.status });
  if (!r.ok) {
    if (r.status === 401 && requestToken && token.value === requestToken && !url.startsWith("/auth/") && !options.signal?.aborted) {
      forgetSession(requestToken);
      if (dialog.value !== "auth") open("auth");
    }
    throw Object.assign(new Error(b.message || "请求失败"), { status: r.status });
  }
  return b.data;
}
function forgetSession(previousToken) {
  if (previousToken !== token.value) return;
  publishAfterLogin = null;
  if (dirty.value) saveDraft();
  token.value = "";
  user.value = null;
  clearCredentialForms();
  if (localStorage.getItem("moment-token") === previousToken) localStorage.removeItem("moment-token");
  if (view.value === "mine") {
    ++feedRevision;
    posts.value = [];
    feedTotal.value = 0;
    feedLoading.value = false;
  }
  if (modal.value === "editor") closePage();
  pendingScore.value = 0;
  score.value = 0;
  comment.value = "";
  commentAttempt = null;
  stats.value = null;
  adminRows.value = [];
  audit.value = [];
}
let toastTimer;
function notice(message) {
  clearTimeout(toastTimer);
  toast.value = message;
  toastTimer = setTimeout(() => { toast.value = ""; }, 3500);
}
async function action(fn) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await fn();
  } catch (e) {
    error.value = e.message;
    notice(e.message);
  } finally {
    busy.value = false;
  }
}
function open(name) {
  error.value = "";
  if (["auth", "password", "about", "rating"].includes(name)) {
    const active = document.activeElement;
    if (!dialog.value && active?.closest(".moment-app")) {
      // 账号菜单打开弹窗后会收起，焦点应返回仍在页面上的菜单按钮。
      dialogOpener = active.closest(".account-dropdown") ? document.querySelector(".account-trigger") : active;
    }
    dialog.value = name;
  } else modal.value = name;
}
function closeDialog() {
  publishAfterLogin = null;
  if (dialog.value === "auth" || dialog.value === "password") clearCredentialForms();
  pendingScore.value = 0;
  authRequest.value?.abort();
  authRequest.value = null;
  dialog.value = "";
  error.value = "";
}
async function dismissDialog() {
  const id = dialog.value === "auth" && modal.value === "detail" && selected.value?.id;
  closeDialog();
  if (id) await refreshDetail(id, true);
}
function clearCredentialForms() {
  authForm.value = { username: "", password: "", nickname: "" };
  password.value = { oldPassword: "", password: "" };
  register.value = false;
}
async function verifySession({ quiet = false } = {}) {
  if (!token.value || user.value) return Boolean(user.value);
  if (sessionCheck.value) return sessionCheck.value;
  const previousToken = token.value;
  const check = api("/me").then(me => {
    if (token.value !== previousToken) return false;
    user.value = me;
    return true;
  }).catch(error => {
    if (!quiet && token.value === previousToken && error.status !== 401) notice(error.message);
    return false;
  });
  sessionCheck.value = check;
  try {
    return await check;
  } finally {
    if (sessionCheck.value === check) sessionCheck.value = null;
  }
}
async function retrySession() {
  if (!token.value || user.value) return;
  if (await verifySession() && view.value === "admin" && user.value?.role === "ADMIN") await loadAdmin();
}
async function needLogin() {
  if (user.value) return true;
  if (token.value) {
    const sourceView = view.value;
    const sourceModal = modal.value;
    return await verifySession() && view.value === sourceView && modal.value === sourceModal;
  }
  open("auth");
  return false;
}
async function load(reset = true, { background = false } = {}) {
  const revision = ++feedRevision;
  if (reset) {
    page.value = 1;
    snapshotMaxId = undefined;
  }
  if (invalidDateRange.value) {
    posts.value = [];
    feedTotal.value = 0;
    feedLoading.value = false;
    return;
  }
  const silent = background && !feedLoading.value && !feedError.value;
  if (!silent) feedLoading.value = true;
  feedError.value = "";
  try {
    const { q, topic, from, to, tags } = criteria.value;
    const params = new URLSearchParams({
      page: String(page.value),
      pageSize: String(pageSize),
      sort: sort.value,
      q, topic: view.value === "topic" ? String(topicPageId.value) : topic, from, to,
    });
    for (const tag of tags) params.append("tag", tag);
    // 与小程序共用最新发布快照，翻页期间的新作品留到下一轮刷新。
    const snapshot = view.value !== "mine" && sort.value === "latest";
    if (snapshot) {
      params.set("includeOrder", "1");
      if (snapshotMaxId != null) params.set("snapshotMaxId", String(snapshotMaxId));
    }
    const b = await api(
      (view.value === "mine" ? "/me/posts" : "/posts") + "?" + params,
    );
    if (revision !== feedRevision) return;
    snapshotMaxId = snapshot ? b.snapshotMaxId : undefined;
    const lastPage = Math.max(1, Math.ceil(b.total / pageSize));
    if (page.value > lastPage) {
      page.value = lastPage;
      return load(false, { background });
    }
    posts.value = b.items;
    feedTotal.value = b.total;
  } catch (e) {
    if (revision === feedRevision && !silent) feedError.value = e.message;
  } finally {
    if (revision === feedRevision) {
      feedLoading.value = false;
      pendingFeedHeight.value = 0;
    }
  }
}
function viewHash(v, topicId) {
  return v === "topic" ? "#topic/" + topicId : v === "admin" ? "#admin" : "";
}
let historyPosition = window.navigation?.currentEntry?.index ?? history.state?.momentPosition ?? 0;
history.replaceState({ ...history.state, momentPosition: historyPosition }, "");
async function followHistory(event) {
  const next = window.navigation?.currentEntry?.index ?? event.state?.momentPosition ?? historyPosition + 1;
  // 取消导航后回到原记录的 popstate 不应关闭详情或再次询问。
  if (next === historyPosition) return;
  if (!canLeaveWorkspace()) {
    history.go(historyPosition - next);
    return;
  }
  historyPosition = next;
  if (history.state?.momentPosition !== next)
    history.replaceState({ ...history.state, momentPosition: next }, "");
  const id = topicIdInUrl();
  await navigate(id ? "topic" : location.hash === "#admin" ? "admin" : "discover", id, false);
}
async function navigate(v, topicId = null, updateUrl = true) {
  if (updateUrl && !canLeaveWorkspace()) return;
  if (v === "mine" && !(await needLogin())) return;
  if (dialog.value) closeDialog();
  modal.value = "";
  accountMenu.value = false;
  ownerMenu.value = false;
  window.scrollTo({ top: 0, behavior: "instant" });
  view.value = v;
  topicPageId.value = v === "topic" ? topicId : null;
  const hash = viewHash(v, topicId);
  if (updateUrl && hash !== location.hash) {
    history.pushState({ momentPosition: ++historyPosition }, "", location.pathname + location.search + hash);
  }
  if (v === "topic") sort.value = "latest";
  page.value = 1;
  clearCriteria();
  if (v === "admin") {
    ++feedRevision;
    feedLoading.value = false;
    if (user.value?.role === "ADMIN") await loadAdmin();
  } else await load();
}
async function login() {
  if (dialog.value !== "auth" || authRequest.value) return;
  const request = new AbortController();
  authRequest.value = request;
  error.value = "";
  let session;
  try {
    session = await api("/auth/" + (register.value ? "register" : "login"), {
      method: "POST",
      body: authForm.value,
      signal: request.signal,
    });
  } catch (e) {
    if (!request.signal.aborted) error.value = e.message;
    return;
  } finally {
    if (authRequest.value === request) authRequest.value = null;
  }
  if (request.signal.aborted) return;
  token.value = session.token;
  user.value = session.user;
  localStorage.setItem("moment-token", session.token);
  const resumePublish = publishAfterLogin;
  closeDialog();
  notice("欢迎来到片刻");
  if (resumePublish && view.value === resumePublish.view && topicPageId.value === resumePublish.topic && !modal.value) {
    await publish();
  } else if (modal.value === "detail") {
    const detailReady = refreshDetail(selected.value.id, true);
    if (view.value === "mine") await load(false);
    await detailReady;
  } else if (view.value === "admin") {
    if (session.user.role === "ADMIN") await loadAdmin();
    else await navigate("discover");
  } else if (view.value === "mine") await load();
}
async function logout() {
  await action(async () => {
    if (!canLeaveWorkspace()) return;
    const previousToken = token.value;
    try {
      await api("/auth/logout", { method: "POST" });
    } catch (error) {
      if (error.status !== 401) throw error;
    }
    if (previousToken !== token.value) return;
    forgetSession(previousToken);
    await navigate("discover");
  });
}
function editForm(p) {
  return {
    id: p.id, version: p.version, title: p.title, body: p.body,
    tags: p.tags.join("，"), topicId: p.topic_id || "",
    media: p.media.map(({ id, type }) => ({ id, type })),
    capsule: false, unlockLocal: "",
  };
}
async function loadLatest(merge) {
  const form = editor.value;
  const session = token.value;
  await action(async () => {
    const latest = await api("/posts/" + form.id);
    if (form !== editor.value || token.value !== session || modal.value !== "editor") return;
    if (latest.sealed || latest.user_id !== user.value.id) throw Error("这条片刻当前无法编辑");
    resolveConflict(editForm(latest), merge);
  });
}
async function publish(p) {
  if (modal.value === "editor" || !canLeaveWorkspace()) return;
  const opening = ++editorOpenRevision;
  const from = { view: view.value, topic: topicPageId.value };
  if (!(await needLogin())) {
    if (!p && dialog.value === "auth") publishAfterLogin = from;
    return;
  }
  if (opening !== editorOpenRevision) return;
  if (p) {
    const item = p;
    const source = modal.value;
    const sourceView = view.value;
    const session = token.value;
    const sourceRevision = () => source === "detail" ? detailRevision : feedRevision;
    const revision = sourceRevision();
    const current = () => opening === editorOpenRevision && revision === sourceRevision() &&
      modal.value === source && view.value === sourceView && token.value === session &&
      (source === "detail" ? selected.value === item : posts.value.includes(item));
    try {
      p = await api("/posts/" + p.id);
    } catch (e) {
      if (current()) notice(e.message);
      return;
    }
    if (!current()) return;
    if (p.sealed) {
      if (source === "detail") { concealDetail(); await refreshDetail(p.id, true); }
      else await load(false);
      return notice("胶囊开启后可编辑");
    }
  }
  startEditor(p ? editForm(p) : newPostForm(), draftKey(p?.id));
  if (!p && view.value === "topic") editor.value.topicId = topicPageId.value;
  open("editor");
  window.scrollTo({ top: 0, behavior: "instant" });
}
async function save() {
  if (pending.value) return notice("请先完成或移除当前上传");
  if (conflict.value || busy.value) return;
  submitting.value = true;
  await action(async () => {
    const f = editor.value;
    const unlock = f.capsule ? new Date(f.unlockLocal) : null;
    if (unlock && !Number.isFinite(unlock.getTime())) throw Error("请选择胶囊开启时间");
    const body = {
      title: f.title,
      body: f.body,
      tags: f.tags.split(/[,，\s]+/).filter(Boolean),
      topicId: f.topicId || null,
      mediaIds: f.media.map((m) => m.id),
      ...(unlock && { unlockAt: unlock.toISOString() }),
    };
    if (f.id) {
      prepareSubmission();
      try {
        await api("/posts/" + f.id, { method: "PUT", body: { ...body, version: f.version } });
      } catch (e) {
        if (e.status === 409 && editor.value === f && modal.value === "editor") conflict.value = true;
        throw e;
      }
    } else {
      const signature = JSON.stringify(body);
      if (!f.createAttempt) {
        f.createAttempt = { id: crypto.getRandomValues(new Uint32Array(4)).join("-"), signature, revision: 1 };
      } else if (f.createAttempt.signature !== signature) {
        f.createAttempt.signature = signature;
        f.createAttempt.revision = (f.createAttempt.revision ?? 1) + 1;
      }
      prepareSubmission();
      await api("/posts", {
        method: "POST",
        body: { ...body, requestId: f.createAttempt.id, requestRevision: f.createAttempt.revision ?? 1 },
      });
    }
    if (editor.value !== f || modal.value !== "editor") return;
    clearDraft();
    modal.value = "";
    if (!f.id && view.value === "topic") sort.value = "latest";
    await load();
    notice(f.id ? "片刻已更新" : "你的片刻已发布");
    await loadFilterOptions();
  }).finally(() => { submitting.value = false; });
}
async function detail(p, memory = null) {
  if (memory && comment.value.trim() && !confirm("当前评论尚未发送，确定放弃并查看另一张照片吗？")) return;
  await action(async () => {
    const source = feedRevision;
    const session = token.value;
    const viewer = photoViewer.value;
    const current = () => source === feedRevision && session === token.value && !dialog.value &&
      (memory ? modal.value === "detail" && viewer === photoViewer.value && !photoDraft.value && !workspaceCheck.value : !modal.value);
    let post;
    try {
      post = await api("/posts/" + p.id);
    } catch (error) {
      if (!current()) return;
      if (error.status === 404 && !memory) await closeUnavailableDetail(p.id);
      throw error;
    }
    if (!current()) return;
    detailRevision++;
    if (!memory) feedPosition = window.scrollY;
    else {
      if (!post.media.some(m => m.id === memory.mediaId)) return notice("这张照片已不可查看");
      photoViewer.value = null;
      returnedCommentId.value = null;
    }
    selected.value = post;
    score.value = post.myScore || 0;
    hoverScore.value = 0;
    comments.value = [];
    nextCommentsPage.value = null;
    loadedCommentPage = 1;
    mediaIndex.value = 0;
    ownerMenu.value = false;
    commentAttempt = null;
    comment.value = "";
    open("detail");
    await nextTick();
    if (memory && selected.value?.id === post.id && modal.value === "detail") {
      openPhotoNotes(memory.mediaId);
      if (photoViewer.value) photoViewer.value.noteId = memory.noteId;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    await readComments();
  });
}
async function readComments(pageNumber) {
  if (selected.value?.sealed) return;
  const id = selected.value.id;
  const revision = ++commentsRevision;
  const session = token.value;
  const current = () => revision === commentsRevision && token.value === session &&
    modal.value === "detail" && selected.value?.id === id;
  commentsError.value = "";
  readingComments.value = true;
  const origin = !pageNumber && photoViewer.value?.originCommentId;
  const targetPage = pageNumber || (origin ? photoViewer.value.originPage : 1);
  try {
    const result = await readCommentWindow(api, id, targetPage, comments.value, commentOrderVersion, current, origin);
    if (!result || !current()) return;
    commentOrderVersion = result.orderVersion;
    comments.value = result.items;
    loadedCommentPage = result.page;
    selected.value.commentCount = result.total;
    nextCommentsPage.value = result.hasMore ? result.page + 1 : null;
    return result;
  } catch (e) {
    if (!current()) return;
    if (e.status === 404) {
      concealDetail();
      await refreshDetail(id);
    } else {
      commentsError.value = e.message;
      nextCommentsPage.value = pageNumber || 1;
    }
  } finally {
    if (revision === commentsRevision) readingComments.value = false;
  }
}
async function refreshDetail(id, reloadComments = false, background = false) {
  const revision = ++detailRevision;
  activeDetailRead = revision;
  const initialCommentsRevision = commentsRevision;
  const session = token.value;
  const isCurrent = () => revision === detailRevision && session === token.value &&
    modal.value === "detail" && selected.value?.id === id;
  try {
    const post = await api("/posts/" + id);
    if (isCurrent()) {
      if (post.sealed) {
        ++commentsRevision;
        comments.value = [];
        comment.value = "";
        commentAttempt = null;
        readingComments.value = false;
        nextCommentsPage.value = null;
        commentsError.value = "";
        if (dialog.value === "rating") closeDialog();
      } else if (initialCommentsRevision !== commentsRevision) post.commentCount = selected.value.commentCount;
      const previousMedia = activeMedia.value?.id;
      const currentIndex = post.media.findIndex(item => item.id === previousMedia);
      if (currentIndex < 0) photoViewer.value = null;
      mediaIndex.value = Math.max(0, currentIndex);
      selected.value = post;
      score.value = post.myScore || 0;
      workspaceCheck.value = null;
      if (reloadComments && initialCommentsRevision === commentsRevision) await readComments();
    }
  } catch (e) {
    if (!isCurrent()) return;
    if (e.status === 404) {
      await closeUnavailableDetail(id);
    } else if (workspaceCheck.value) {
      workspaceCheck.value = { error: e.message };
    }
    if (!background || e.status === 404) notice(e.message);
  } finally {
    if (activeDetailRead === revision) activeDetailRead = undefined;
  }
}
async function chooseRating(n) {
  const id = selected.value?.id;
  if (!(await needLogin()) || busy.value || modal.value !== "detail" ||
      selected.value?.id !== id || selected.value.user_id === user.value?.id) return;
  pendingScore.value = n;
  open("rating");
}
async function writeInteraction(id, path, options) {
  const session = token.value;
  try {
    return await api(path, options);
  } catch (error) {
    if (error.status === 404 && session === token.value &&
        modal.value === "detail" && selected.value?.id === id) {
      concealDetail();
      await refreshDetail(id, true);
    }
    throw error;
  }
}
async function saveRating(id, score, sequence, session) {
  const write = () => writeInteraction(id, "/posts/" + id + "/rating", {
    method: "PUT",
    body: { score, sequence },
  });
  try {
    return await write();
  } catch (error) {
    if (!error.transportFailure || token.value !== session) throw error;
  }
  // 两次尝试使用同一序号，首次响应丢失也只写一次。
  try {
    return await write();
  } catch (error) {
    if (token.value !== session || error.status === 404) throw error;
  }
  try {
    return await writeInteraction(id, "/posts/" + id);
  } catch (error) {
    if (token.value !== session || error.status === 404) throw error;
    throw new Error("评分结果未确认，请刷新详情或重新评分");
  }
}
async function rate() {
  if (dialog.value !== "rating" || !pendingScore.value) return;
  const n = pendingScore.value;
  const id = selected.value.id;
  const session = token.value;
  closeDialog();
  if (!(await needLogin()) || token.value !== session) return;
  await action(async () => {
    detailRevision++;
    const sequence = await nextRatingSequence();
    if (session !== token.value) return;
    const saved = await saveRating(id, n, sequence, session);
    if (session !== token.value) return;
    if (modal.value === "detail" && selected.value?.id === id) {
      selected.value.average = saved.average;
      selected.value.ratingCount = saved.ratingCount;
      score.value = saved.myScore || 0;
    }
    notice(saved.myScore === n ? "评分已保存" : "已刷新当前评分，如需修改请重新评分");
    if (view.value !== "admin") await load(false, { background: true });
    if (modal.value === "detail" && selected.value?.id === id) await refreshDetail(id);
  });
}
async function sendComment() {
  await action(async () => {
    const body = comment.value.trim();
    if (!body || Array.from(body.normalize("NFKC")).length > 500) throw Error("请填写 1-500 字内容");
    const id = selected.value.id;
    const session = token.value;
    if (!commentAttempt) commentAttempt = crypto.getRandomValues(new Uint32Array(4)).join("-");
    const requestId = commentAttempt;
    await writeInteraction(id, "/posts/" + id + "/comments", {
      method: "POST",
      body: { body, requestId },
    });
    if (modal.value === "detail" && selected.value?.id === id && token.value === session) {
      if (commentAttempt === requestId) {
        commentAttempt = null;
        comment.value = "";
      }
      await readComments();
    }
    if (view.value !== "admin") await load(false, { background: true });
  });
}
async function removeComment(c) {
  await action(async () => {
    const id = selected.value.id;
    const session = token.value;
    await writeInteraction(id, "/comments/" + c.id, { method: "DELETE" });
    if (modal.value === "detail" && selected.value?.id === id && token.value === session) {
      if (c.mediaId) photoNotesVersion.value++;
      comments.value = comments.value.filter(item => item.id !== c.id);
      if (c.mediaId) await refreshDetail(id, true);
      else await readComments();
    }
    if (view.value !== "admin") await load(false, { background: true });
  });
}
async function removePost(p) {
  if (!confirm("确定删除这个片刻？删除后将不再公开展示。")) return;
  await action(async () => {
    await api("/posts/" + p.id, { method: "DELETE" });
    modal.value = "";
    await load();
    notice("已删除");
  });
}
async function changePassword() {
  await action(async () => {
    if (!canLeaveWorkspace()) return;
    const previousToken = token.value;
    await api("/me/password", { method: "PUT", body: password.value });
    if (token.value !== previousToken) return;
    forgetSession(previousToken);
    open("auth");
    notice("密码已修改，请重新登录");
  });
}
async function loadAdmin() {
  const revision = ++adminRevision;
  const session = token.value;
  const tab = adminTab.value;
  const current = () => revision === adminRevision && session === token.value && tab === adminTab.value && view.value === "admin";
  loading.value = true;
  adminLoadError.value = "";
  try {
    if (tab === "overview" || tab === "audit") {
      const result = await api(tab === "overview" ? "/admin/stats" : "/admin/audit");
      if (current()) (tab === "overview" ? stats : audit).value = result;
    } else {
      const result = { items: [], total: 0 };
      if (current()) {
        adminRows.value = result.items;
        total.value = result.total;
      }
    }
  } catch (e) {
    if (current()) adminLoadError.value = e.message;
  } finally {
    if (revision === adminRevision) loading.value = false;
  }
}
async function moderate(row, status) {
  if (
    !confirm(
      `确认将${adminTab.value === "users" ? "用户" : "内容"}设为${status === "DELETED" ? "已删除" : status === "HIDDEN" ? "已下架" : status === "DISABLED" ? "已禁用" : "正常"}？`,
    )
  )
    return;
  await action(async () => {
    await api(
      "/admin/" +
        (adminTab.value === "users" ? "users" : "posts") +
        "/" +
        row.id,
      { method: "PATCH", body: { status } },
    );
    await loadAdmin();
    notice("操作已记录");
  });
}
const nicknameSegments = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("zh-CN", { granularity: "grapheme" })
  : null;
function avatarInitial(nickname) {
  if (nicknameSegments) return nicknameSegments.segment(nickname).containing(0)?.segment || "";
  return Array.from(nickname)[0] || "";
}
function date(s) {
  return new Date(s).toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "long",
    day: "numeric",
  });
}
function openingTime(s) {
  return new Date(s).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });
}
async function loadFilterOptions() {
  const revision = ++optionsRevision;
  optionsError.value = "";
  try {
    const [feedTopics, feedTags] = await Promise.all([api("/topics"), api("/tags")]);
    if (revision !== optionsRevision) return;
    topics.value = feedTopics;
    tags.value = feedTags;
  } catch (e) {
    if (revision === optionsRevision) optionsError.value = e.message;
  }
}
onMounted(async () => {
  window.addEventListener("popstate", followHistory);
  window.addEventListener("online", retrySession);
  document.addEventListener("visibilitychange", resumePage);
  await verifySession({ quiet: true });
  await Promise.all([
    loadFilterOptions(),
    view.value === "admin" && user.value?.role === "ADMIN" ? loadAdmin() : load(),
  ]);
  if (token.value && !user.value) await retrySession();
});
</script>
<template>
  <div
    class="moment-app"
    :inert="Boolean(dialog)"
    :class="{
      workspace: isWorkspace,
      reading: modal === 'detail',
      creating: modal === 'editor',
      discovering: view === 'discover' && !isWorkspace,
    }"
  >
    <header class="site-header">
      <div class="header-inner">
        <a class="wordmark" href="#" @click.prevent="navigate('discover')"
          ><span class="brand-symbol"
            ><Aperture :size="25" :stroke-width="1.8" /></span
          ><b>片刻 <span>MOMENT</span></b></a
        >
        <nav aria-label="主导航" class="main-nav">
          <button
            :class="{ active: activeNav === 'discover' }"
            :aria-current="activeNav === 'discover' ? 'true' : undefined"
            @click="navigate('discover')"
          >
            发现
          </button>
          <button :class="{ active: activeNav === 'editor' }" :aria-current="activeNav === 'editor' ? 'true' : undefined" @click="publish()">
            <PencilLine :size="17" />发布
          </button>
          <button
            :class="{ active: activeNav === 'mine' }"
            :aria-current="activeNav === 'mine' ? 'true' : undefined"
            @click="navigate('mine')"
          >
            我的回忆
          </button>
          <button
            v-if="user?.role === 'ADMIN'"
            :class="{ active: activeNav === 'admin' }"
            :aria-current="activeNav === 'admin' ? 'true' : undefined"
            @click="navigate('admin')"
          >
            管理工作台
          </button>
        </nav>
        <form class="header-search" @submit.prevent="submitSearch(true)">
          <Search :size="18" /><input
            v-model="searchInput"
            aria-label="搜索片刻"
            placeholder="搜索片刻、物体、作者或标签…"
          /><button aria-label="提交搜索" :disabled="invalidDateRange"><ArrowUpRight :size="17" /></button>
        </form>
        <div class="header-account" v-if="user">
          <button
            class="account-trigger"
            @click="accountMenu = !accountMenu"
            aria-label="用户菜单"
            :aria-expanded="accountMenu"
          >
            <span class="avatar">{{ avatarInitial(user.nickname) }}</span
            ><ChevronDown :size="14" />
          </button>
          <div class="account-dropdown" v-if="accountMenu">
            <b>{{ user.nickname }}</b
            ><small>@{{ user.username }}</small
            ><button
              @click="
                open('password');
                accountMenu = false;
              "
            >
              <Settings :size="16" />账号与安全</button
            ><button
              @click="
                logout();
                accountMenu = false;
              "
            >
              <LogOut :size="16" />退出登录
            </button>
          </div>
        </div>
        <button v-else-if="token" class="header-login" :disabled="!!sessionCheck" @click="retrySession">
          <RefreshCw :size="18" />{{ sessionCheck ? "正在验证登录" : "重试验证登录" }}
        </button>
        <button v-else class="header-login" @click="open('auth')">
          <UserRound :size="18" />登录 / 注册
        </button>
      </div>
    </header>
    <main>
      <template
        v-if="view !== 'admin' && !['editor', 'detail'].includes(modal)"
      >
        <section v-if="view === 'discover'" class="campus-hero">
          <img
            class="hero-photo"
            src="/images/campus-cover.webp"
            alt="晚霞下的校园钟塔与教学楼"
            fetchpriority="high"
          />
          <div class="hero-shade"></div>
          <div class="hero-inner">
            <h1><span>记录大学的</span><span>每一个片刻</span></h1>
            <p>用影像与文字，留住属于我们的青春日常</p>
            <div class="hero-actions">
              <button class="hero-cta" @click="publish()"><Camera :size="18" />发布片刻</button>
              <button class="hero-about" @click="open('about')">关于片刻 <ArrowUpRight :size="15" /></button>
            </div>
          </div>
        </section>
        <section v-else-if="view === 'topic'" class="personal-banner topic-banner">
          <div>
            <button class="subtle" @click="navigate('discover')"><ArrowLeft :size="16" /> 返回发现</button>
            <h1>{{ pageTopic?.title || (optionsError ? "话题加载失败" : feedLoading ? "正在加载话题…" : "话题作品") }}</h1>
            <p v-if="pageTopic">{{ pageTopic.description }}</p>
          </div>
          <button v-if="pageTopic" class="outline-light" @click="publish()"><Plus :size="19" />添加回忆</button>
        </section>
        <section v-else class="personal-banner">
          <div>
            <span class="eyebrow">MY MOMENT COLLECTION</span>
            <h1>把日子，慢慢收藏。</h1>
            <p>{{ user?.nickname }}，这里是属于你的校园记忆。</p>
          </div>
          <button class="outline-light" @click="publish()">
            <Plus :size="19" />记录新的片刻
          </button>
        </section>
        <div class="community-layout" :class="{ 'topic-feed': view === 'topic' }" id="moments-feed">
          <section class="feed-column">
            <div class="feed-toolbar">
              <div class="feed-title">
                <h2>{{ view === "topic" ? "话题作品" : view === "mine" ? "我的回忆" : "片刻广场" }}</h2>
                <span :aria-hidden="feedLoading || !!feedError || invalidDateRange">{{ feedTotal }} 个片刻</span>
              </div>
              <div class="feed-actions">
                <button v-if="view === 'discover' && sharedTopic" @click="navigate('topic', sharedTopic.id)">
                  {{ sharedTopic.title }} <ArrowUpRight :size="15" />
                </button>
                <button
                  v-if="view !== 'topic'"
                  :class="{ selected: filters }"
                  :aria-expanded="filters"
                  @click="filters = !filters"
                >
                  <SlidersHorizontal :size="16" />筛选</button
                ><label class="sort-select"
                  ><select
                    v-model="sort"
                    @change="load()"
                    aria-label="内容排序"
                  >
                    <option value="latest">最新发布</option>
                    <option value="rating">评分优先</option>
                    <option value="comments">最多回应</option></select
                  ><ChevronDown :size="14"
                /></label>
              </div>
            </div>
            <p v-if="optionsError" role="alert">
              标签和主题加载失败 <button class="subtle" @click="loadFilterOptions()">重新加载</button>
            </p>
            <div v-if="view !== 'topic'" class="category-tabs" role="group" aria-label="标签筛选，可多选">
              <button :class="{ active: !criteria.tags.length }" :aria-pressed="!criteria.tags.length" @click="chooseTag('')">
                全部</button
              ><button
                v-for="t in categoryTags"
                :key="t"
                :class="{ active: criteria.tags.includes(t) }"
                :aria-pressed="criteria.tags.includes(t)"
                @click="chooseTag(t)"
              >
                {{ t }}
              </button>
            </div>
            <form v-if="filters && view !== 'topic'" class="filter-panel" @submit.prevent="submitSearch()">
              <label
                >关键词<input
                  v-model="searchInput"
                  placeholder="标题、文字、物体或作者" /></label
              ><label>开始日期<input v-model="criteria.from" type="date" :aria-invalid="invalidDateRange" @change="load()" /></label
              ><label>结束日期<input v-model="criteria.to" type="date" :aria-invalid="invalidDateRange" @change="load()" /></label
              ><label
                >主题<select v-model="criteria.topic" @change="load()">
                  <option value="">所有主题</option>
                  <option v-for="t in topics" :key="t.id" :value="String(t.id)">
                    {{ t.title }}
                  </option>
                </select></label
              ><button class="primary" :disabled="invalidDateRange">应用筛选</button
              ><button class="subtle" type="button" @click="resetFilters()">重置</button>
            </form>
            <div v-if="activeConditions.length" class="active-query" role="group" aria-label="当前筛选">
              <button
                v-for="condition in activeConditions"
                :key="condition.field + ':' + (condition.value || '')"
                :aria-label="'移除' + condition.label"
                :title="condition.label"
                @click="removeCondition(condition)"
              >
                <span>{{ condition.label }}</span><X :size="14" />
              </button>
              <button class="clear-query" @click="resetFilters()">清空条件</button>
            </div>
            <div class="state" v-if="invalidDateRange" role="alert">
              <p class="error">开始日期不能晚于结束日期，请调整日期或重置筛选。</p>
            </div>
            <div class="state" v-else-if="feedLoading" :style="pendingFeedHeight ? { minHeight: pendingFeedHeight + 'px' } : null">
              <div class="feed-progress" role="status">
                <RefreshCw class="spin" :size="22" />
                <p>正在寻找那些值得记住的片刻…</p>
              </div>
            </div>
            <div class="state" v-else-if="feedError">
              <p class="error">{{ feedError }}</p>
              <button class="primary" @click="load(false)">重新加载</button>
            </div>
            <div class="state" v-else-if="!posts.length">
              <BookOpen :size="30" />
              <template v-if="activeConditions.length">
                <h3>没有符合条件的片刻</h3>
                <button class="primary" @click="resetFilters()">清空条件，查看全部</button>
              </template>
              <template v-else-if="view === 'topic'">
                <h3>{{ pageTopic ? "话题里还没有作品" : "未找到该话题" }}</h3>
              </template>
              <template v-else>
                <h3>故事还没开始</h3>
                <button class="primary" @click="publish()">记录一个片刻</button>
              </template>
            </div>
            <div class="photo-grid" ref="feedGrid" v-else>
              <article
                class="moment-card"
                v-for="p in posts"
                :key="p.id"
                :class="{ 'text-moment': !p.media.length }"
              >
                <button v-if="p.sealed" class="words-cover sealed-cover" :disabled="p.status === 'HIDDEN'" @click="detail(p)">
                  <CalendarDays :size="24" />
                  <h3>封存中的时光胶囊</h3>
                  <p><time :datetime="p.unlockAt">{{ openingTime(p.unlockAt) }}</time> 开启</p>
                </button>
                <button
                  class="photo-cover"
                  v-else-if="p.media.length"
                  :disabled="p.status === 'HIDDEN'"
                  @click="detail(p)"
                  :aria-label="'查看：' + p.title"
                >
                  <img
                    v-if="p.media[0].type === 'image'"
                    :src="p.media[0].thumbnailUrl || p.media[0].url"
                    :alt="p.title"
                    loading="lazy"
                  /><video
                    v-else
                    :src="p.media[0].url"
                    preload="metadata"
                    muted
                  /><span
                    v-if="p.media[0].type === 'video'"
                    class="video-marker"
                    ><Play :size="15" />视频</span
                  ><span v-else-if="p.media.length > 1" class="count-marker"
                    ><ImagePlus :size="13" />{{ p.media.length }}</span
                  >
                  <div class="cover-caption">
                    <h3>{{ p.title }}</h3>
                    <div>
                      <span>{{
                        p.tags
                          .slice(0, 2)
                          .map((t) => "# " + t)
                          .join("　")
                      }}</span
                      ><span class="cover-score"
                        ><Star :size="15" />{{ p.average || "—" }}</span
                      >
                    </div>
                  </div>
                </button>
                <button v-else class="words-cover" :disabled="p.status === 'HIDDEN'" @click="detail(p)">
                  <Quote :size="26" :stroke-width="1.4" />
                  <h3>{{ p.title }}</h3>
                  <p>{{ p.body }}</p>
                  <span class="words-label">文字片刻 / A NOTE TO REMEMBER</span>
                </button>
                <div class="moment-card-bottom">
                  <div class="card-author">
                    <span class="small-avatar">{{ avatarInitial(p.author) }}</span
                    ><span>{{ p.author }}</span>
                  </div>
                  <span>{{ date(p.created_at) }}</span
                  ><button
                    v-if="!p.sealed"
                    @click="detail(p)"
                    :disabled="p.status === 'HIDDEN'"
                    :aria-label="'查看 ' + p.commentCount + ' 条评论'"
                  >
                    <MessageCircle :size="14" />{{ p.commentCount }}
                  </button>
                </div>
                <div class="own-actions" v-if="view === 'mine'">
                  <span>{{ p.status === "HIDDEN" ? "已下架" : "已发布" }}</span>
                  <div>
                    <button v-if="!p.sealed && p.status === 'PUBLISHED'" @click="publish(p)">
                      <PencilLine :size="13" />编辑</button>
                    <button class="danger" @click="removePost(p)">
                      <Trash2 :size="13" />删除</button>
                  </div>
                </div>
              </article>
            </div>
            <div class="pagination" v-if="!invalidDateRange && !feedError && feedTotal > pageSize">
              <button
                :disabled="feedLoading || page === 1"
                @click="
                  page--;
                  load(false);
                  feedScroll();
                "
              >
                <ChevronLeft :size="16" />上一页</button
              ><span>{{ page }} / {{ Math.ceil(feedTotal / pageSize) }}</span
              ><button
                :disabled="feedLoading || page * pageSize >= feedTotal"
                @click="
                  page++;
                  load(false);
                  feedScroll();
                "
              >
                下一页<ChevronRight :size="16" />
              </button>
            </div>
          </section>
          <aside v-if="view !== 'topic'" class="community-sidebar">
            <section class="side-section">
              <div class="side-heading">
                <h2>本期主题</h2>
              </div>
              <button
                class="topic-photo"
                v-for="t in topics.slice(0, 1)"
                :key="t.id"
                @click="chooseTopic(t)"
              >
                <img src="/images/library-cover.webp" alt="" loading="lazy" />
                <div>
                  <h3>{{ t.title }}</h3>
                  <p>{{ t.description }}</p>
                  <span>一起记录 <ArrowUpRight :size="16" /></span>
                </div>
              </button>
            </section>
            <section class="side-section">
              <div class="side-heading">
                <h2>热门标签</h2>
                <span>{{ tags.length }} 个话题</span>
              </div>
              <div class="popular-tags">
                <button
                  v-for="t in tags.slice(0, 10)"
                  :key="t.name"
                  :aria-pressed="criteria.tags.includes(t.name)"
                  @click="chooseTag(t.name)"
                >
                  # {{ t.name }}<small>{{ t.count }}</small>
                </button>
                <p v-if="!tags.length" class="muted">
                  发布片刻，开启第一个话题。
                </p>
              </div>
            </section>
            <section class="side-section creator-note">
              <span class="eyebrow">LIFE, THROUGH YOUR LENS</span>
              <h2>生活的主角，<br />是正在记录的你。</h2>
              <p>不必等一个特别的日子。<br />此刻，就值得被记住。</p>
              <button class="outline-light" @click="publish()">
                <PencilLine :size="17" />写下你的片刻
              </button>
            </section>
            <div class="side-footer">
              <b>片刻 MOMENT</b><span>留住日常，慢慢回看。</span
              ><button @click="open('about')">关于片刻</button>
            </div>
          </aside>
        </div>
      </template>
      <section v-if="workspaceCheck" class="state" aria-live="polite">
        <p v-if="workspaceCheck.error" class="error">{{ workspaceCheck.error }}</p>
        <p v-else>正在确认作品是否可见…</p>
        <button v-if="workspaceCheck.error" class="primary" @click="resumePage">重新检查</button>
        <button class="secondary" @click="canLeaveWorkspace() && closePage()">返回列表</button>
      </section>
      <div v-if="modal === 'editor' && !workspaceCheck" class="editor-landscape">
        <div class="editor-layout">
          <section class="editor-card">
            <div class="editor-heading">
              <div>
                <button class="back-link" @click="canLeaveWorkspace() && closePage()">
                  <ArrowLeft :size="17" />返回
                </button>
                <h1>{{ editor.id ? "编辑片刻" : "发布片刻" }}</h1>
                <p>记录此刻的生活、心情与故事，让平凡的日常也值得被珍藏。</p>
              </div>
              <div class="draft-tools">
                <button v-if="!editor.id" class="subtle" :disabled="busy || !!pending"
                  :aria-expanded="draftsOpen" @click="draftsOpen = !draftsOpen">
                  <BookOpen :size="16" /> 本机草稿（{{ drafts.length }}）
                </button>
                <span v-if="draftStatus" class="draft-status" role="status">{{ draftStatus }}</span>
              </div>
            </div>
            <section v-if="draftsOpen && !editor.id" class="draft-library" aria-label="本机草稿箱" :inert="busy || !!pending">
              <header>
                <span>{{ view === 'topic' ? '当前话题的投稿草稿' : '保存在当前浏览器的草稿' }}</span>
                <button class="subtle" @click="switchDraft()"><Plus :size="15" />写另一篇</button>
              </header>
              <div v-for="row in drafts" :key="row.key" class="draft-item">
                <button :aria-pressed="row.key === currentKey" @click="switchDraft(row.key)">
                  <span>{{ row.title }}</span>
                  <small v-if="row.files">{{ row.files }} 个附件</small>
                  <small v-if="row.key === currentKey">正在编辑</small>
                </button>
                <button class="danger" :aria-label="'删除草稿 ' + row.title" @click="removeDraft(row.key)">
                  <Trash2 :size="15" />
                </button>
              </div>
            </section>
            <form @submit.prevent="save" :inert="busy" :aria-busy="busy">
              <div
                class="media-drop"
                @dragover.prevent
                @drop.prevent="upload"
              >
                <div v-if="video || videoUrl" class="video-preview">
                  <video v-if="videoUrl" :src="videoUrl" controls playsinline preload="metadata"
                    aria-label="预览视频" @error="previewError = true" @loadedmetadata="previewError = false" />
                  <TicketMedia v-else :api="api" :endpoint="'/media/' + video.id + '/ticket'" video label="预览视频" />
                  <p v-if="previewError" role="alert">无法预览视频，请检查文件或改用 H.264 编码的 MP4。</p>
                  <div class="upload-line" v-if="video">
                    <span><Film :size="16" /> MP4 视频 · 已上传</span>
                    <button type="button" @click="removeVideo"><Trash2 :size="15" />移除视频</button>
                  </div>
                </div>
                <div class="upload-previews">
                  <template v-for="(m, i) in editor.media" :key="m.id">
                    <div v-if="m.type === 'image'" class="upload-preview">
                      <TicketMedia :api="api" :endpoint="'/media/' + m.id + '/ticket'" label="已上传图片" />
                      <button type="button" :aria-label="'移除第 ' + (i + 1) + ' 张图片'" @click="editor.media.splice(i, 1)">
                        <X :size="15" />
                      </button>
                    </div>
                  </template>
                  <button
                    v-if="!video && !pending && editor.media.length < 9"
                    class="add-media"
                    type="button"
                    @click="fileInput.click()"
                  >
                    <UploadCloud :size="28" /><span>{{ editor.media.length ? "添加照片" : "添加照片 / 视频" }}</span>
                    <small>支持拖拽上传</small>
                  </button>
                </div>
                <div v-if="pending" class="upload-state">
                  <div class="upload-line">
                    <span class="upload-file">{{ pending.files[pending.index].name }}</span>
                    <small v-if="pending.files.length > 1">{{ pending.index + 1 }} / {{ pending.files.length }}</small>
                    <small>{{ pending.progress }}%</small>
                  </div>
                  <progress :value="pending.progress" max="100" aria-label="上传进度"></progress>
                  <div class="upload-line">
                    <span role="status">{{ pending.message || (pending.progress < 100 ? "正在上传…" : "正在确认文件…") }}</span>
                    <template v-if="pending.message">
                      <button type="button" @click="resumeUpload"><RefreshCw :size="15" />重试</button>
                      <button type="button" @click="clearPending">{{ pending.files.length - pending.index > 1 ? "移除剩余文件" : "移除" }}</button>
                    </template>
                    <button v-else type="button" @click="cancelUpload">取消上传</button>
                  </div>
                </div>
                <input
                  ref="fileInput"
                  hidden
                  type="file"
                  :accept="editor.media.length ? 'image/jpeg,image/png' : 'image/jpeg,image/png,video/mp4'"
                  :disabled="!!video || !!pending || editor.media.length >= 9"
                  multiple
                  aria-label="选择图片或视频"
                  @change="upload"
                />
                <p class="upload-hint">
                  JPEG / PNG ≤10MB，MP4 ≤30MB · 最多 9 张图片或 1 段视频
                </p>
              </div>
              <label class="form-field"
                >标题 <span class="required">*</span
                ><span class="input-counter"
                  ><input
                    v-model="editor.title"
                    maxlength="60"
                    required
                    placeholder="为这段片刻起一个标题…"
                  /><small>{{ editor.title.length }}/60</small></span
                ></label
              >
              <label class="form-field"
                >内容<span class="text-input-area">
                  <textarea
                    v-model="editor.body"
                    maxlength="2000"
                    rows="7"
                    placeholder="写下此刻的记录、感受或故事…"
                  /><small>{{ editor.body.length }}/2000</small></span
                ></label
              >
              <div class="form-row">
                <label class="form-field"
                  >标签<input
                    v-model="editor.tags"
                    placeholder="校园，日常，旅行（最多 5 个）" /></label
                ><label class="form-field"
                  >参与主题<select v-model="editor.topicId" :disabled="view === 'topic' && !editor.id">
                    <option value="">自由记录</option>
                    <option v-for="t in topics" :key="t.id" :value="t.id">
                      {{ t.title }}
                    </option>
                  </select></label
                >
              </div>
              <div class="capsule-fields">
                <label><input type="checkbox" v-model="editor.capsule" /> 存为时光胶囊</label>
                <label v-if="editor.capsule" class="form-field">开启时间（本地时间）
                  <input type="datetime-local" v-model="editor.unlockLocal" required />
                </label>
              </div>
              <div v-if="conflict" class="edit-conflict" role="alert">
                <p>其他设备已修改这篇作品。你的修改已保留，请先核对最新版本。</p>
                <p v-if="error">{{ error }}</p>
                <button type="button" class="secondary" :disabled="!!pending" @click="loadLatest(true)">合并修改并核对附件</button>
                <button type="button" class="subtle" :disabled="!!pending" @click="loadLatest(false)">放弃本页修改，载入新版</button>
              </div>
              <p v-else-if="error" role="alert" class="error">{{ error }}</p>
              <button
                v-if="editor.createAttempt && !busy"
                type="button"
                class="secondary"
                @click="discardSubmission"
              >放弃这次投稿，另写一条</button>
              <div class="editor-bottom">
                <span v-if="editor.capsule"><CalendarDays :size="18" />定时公开</span>
                <span v-else><Globe :size="18" />公开 <small>所有人可见</small></span>
                <div>
                  <button
                    v-if="!editor.id"
                    type="button"
                    class="secondary"
                    :disabled="busy || !!pending"
                    @click="saveDraft(true)"
                  >
                    <Save :size="16" />存为草稿</button
                  ><button class="primary" :disabled="busy || !!pending || conflict">
                    <Send :size="17" />{{
                      busy ? "保存中…" : editor.id ? "保存修改" : "发布"
                    }}
                  </button>
                </div>
              </div>
            </form>
          </section>
          <aside class="publish-sidebar">
            <section class="tips-card">
              <h2><PencilLine :size="20" />发布小贴士</h2>
              <p
                v-for="line in [
                  '一个让你想起此刻的标题',
                  '配上清晰的照片或视频',
                  '写下真实的感受与故事',
                  '添加合适的标签，方便被发现',
                ]"
                :key="line"
              >
                <Check :size="18" />{{ line }}
              </p>
            </section>
            <section class="photo-quote">
              <img
                src="/images/library-afternoon.png"
                alt="阳光落在图书馆窗边的书桌"
              />
              <div>用影像，<br />留住生活的片刻。</div>
            </section>
          </aside>
        </div>
      </div>
      <div class="detail-page" v-if="modal === 'detail' && selected && !workspaceCheck">
        <button class="back-link" @click="canLeaveWorkspace() && closePage()">
          <ArrowLeft :size="19" />{{ view === "topic" ? "返回话题" : view === "mine" ? "返回我的回忆" : "返回片刻广场" }}
        </button>
        <section class="sealed-detail" v-if="selected.sealed">
          <CalendarDays :size="30" />
          <h1>封存中的时光胶囊</h1>
          <p><time :datetime="selected.unlockAt">{{ openingTime(selected.unlockAt) }}</time> 开启</p>
          <button class="secondary" @click="refreshDetail(selected.id, true)">刷新开启状态</button>
          <button v-if="selected.user_id === user?.id" class="danger" @click="removePost(selected)">删除胶囊</button>
        </section>
        <div class="detail-layout" :class="{ 'text-detail': !selected.media.length }" v-else>
          <section v-if="selected.media.length" class="gallery-column">
            <PhotoNotes v-if="photoViewer && activeMedia?.type === 'image'" :key="activeMedia.id" v-model:draft="photoDraft" v-model:view-state="photoViewState"
              :post-id="selected.id" :photo="activeMedia" :src="activeMedia.url" :title="selected.title"
              :photo-number="mediaIndex + 1" :photo-count="selected.media.length"
              :return-to-comment="Boolean(photoViewer.originCommentId)" :checking-origin="checkingCommentOrigin === photoViewer"
              :focus-request="photoViewer.mediaId === activeMedia.id ? photoViewer : null" :user="user" :session="token"
              :version="photoNotesVersion" :request="api" :need-login="needLogin" :on-change="photoNoteChanged" @unavailable="photoUnavailable"
              @memory="item => detail({ id: item.postId }, item)" @close="closePhotoNotes" />
            <div class="main-media" v-else-if="activeMedia">
              <button ref="photoEntry" class="open-photo-notes"
                v-if="activeMedia.type === 'image'"
                aria-label="打开照片留言" :aria-description="activeMedia.noteCount != null ? activeMedia.noteCount + ' 条留言' : undefined" @click="openPhotoNotes(activeMedia.id)">
                <img :src="activeMedia.url" :alt="selected.title" />
                <span><MessageCircle :size="15" /> 照片留言{{ activeMedia.noteCount != null ? ' · ' + activeMedia.noteCount + ' 条' : '' }}</span>
              </button>
              <video v-else :src="activeMedia.url" controls playsinline preload="metadata" />
              <div v-if="selected.media.length > 1" class="gallery-controls">
                <button class="gallery-prev" aria-label="上一张图片"
                  @click="mediaIndex = (mediaIndex - 1 + selected.media.length) % selected.media.length">
                  <ChevronLeft :size="18" />
                </button>
                <span class="gallery-count">{{ mediaIndex + 1 }} / {{ selected.media.length }}</span>
                <button class="gallery-next" aria-label="下一张图片"
                  @click="mediaIndex = (mediaIndex + 1) % selected.media.length">
                  <ChevronRight :size="18" />
                </button>
              </div>
            </div>
            <div class="gallery-thumbs" v-if="selected.media.length > 1">
              <button
                v-for="(m, i) in selected.media"
                :key="m.id"
                :class="{ active: mediaIndex === i }"
                :aria-label="'查看第 ' + (i + 1) + ' 个媒体'"
                :aria-description="m.noteCount != null ? m.noteCount + ' 条照片留言' : undefined"
                :aria-pressed="mediaIndex === i"
                @click="chooseGalleryItem(i)"
              >
                <img
                  v-if="m.type === 'image'"
                  :src="m.url"
                  alt="缩略图"
                /><Film v-else />
                <span v-if="m.noteCount > 0" class="thumb-note-count" aria-hidden="true"><MessageCircle :size="12" />{{ m.noteCount }}</span>
              </button>
            </div>
          </section>
          <section class="story-column">
            <h1>{{ selected.title }}</h1>
            <div class="story-author">
              <span class="avatar">{{ avatarInitial(selected.author) }}</span>
              <div>
                <b>{{ selected.author }}</b
                ><small>{{
                  new Date(selected.created_at).toLocaleString("zh-CN", {
                    timeZone: "Asia/Shanghai",
                    year: "numeric",
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                }}</small>
              </div>
              <div class="owner-menu" v-if="selected.user_id === user?.id">
                <button
                  aria-label="内容管理菜单"
                  @click="ownerMenu = !ownerMenu"
                >
                  <MoreHorizontal />
                </button>
                <div v-if="ownerMenu">
                  <button @click="publish(selected)">
                    <PencilLine :size="17" />编辑</button
                  ><button class="danger" @click="removePost(selected)">
                    <Trash2 :size="17" />删除
                  </button>
                </div>
              </div>
            </div>
            <p v-if="selected.body" class="story-body" :class="{ 'reading-note': !selected.media.length }">{{ selected.body }}</p>
            <div v-if="selected.tags.length" class="story-tags">
              <button
                v-for="t in selected.tags"
                :key="t"
                @click="discoverTag(t)"
              >
                # {{ t }}
              </button>
            </div>
            <div class="rating-panel">
              <div class="rating-summary">
                <strong>{{ Number(selected.average).toFixed(1) }}</strong
                ><span
                  >/ 5<small>共 {{ selected.ratingCount }} 人评分</small></span
                >
              </div>
              <div>
                <div class="rating-stars" @mouseleave="hoverScore = 0">
                  <button
                    v-for="n in 5"
                    :key="n"
                    :aria-label="n + ' 分'"
                    :disabled="busy || selected.user_id === user?.id"
                    @mouseenter="hoverScore = n"
                    @focus="hoverScore = n"
                    @blur="hoverScore = 0"
                    @click="chooseRating(n)"
                  >
                    <Star
                      :size="28"
                      :fill="
                        n <= (pendingScore || hoverScore || (user && score)) ? 'currentColor' : 'none'
                      "
                    />
                  </button>
                </div>
                <small>{{
                  selected.user_id === user?.id
                    ? "自己的片刻不参与评分"
                    : token && !user ? "登录状态待验证"
                    : score
                      ? "你的评分：" + score + " 分"
                      : "点击星星为这个片刻评分"
                }}</small>
              </div>
            </div>
            <div class="comments-heading">
              <h2>
                评论 <span>({{ selected.commentCount }})</span>
              </h2>
            </div>
            <div class="comment-list">
              <div class="comment-row" v-for="c in comments" :key="c.id" :class="{ 'returned-comment': returnedCommentId === c.id }">
                <span class="small-avatar">{{ avatarInitial(c.author) }}</span>
                <div class="comment-copy">
                  <div>
                    <b>{{ c.author }}</b
                    ><span
                      v-if="c.user_id === selected.user_id"
                      class="author-badge"
                      >作者</span
                    ><small>{{ date(c.created_at) }}</small>
                  </div>
                  <p>{{ c.body }}</p>
                  <button v-if="photoNumbers[c.mediaId]" :id="'locate-photo-comment-' + c.id" type="button" class="subtle"
                    @click="openPhotoNotes(c.mediaId, c.id)">定位到照片<span v-if="selected.media.length > 1"> · 第 {{ photoNumbers[c.mediaId] }} 张</span></button>
                </div>
                <button
                  v-if="c.user_id === user?.id || user?.role === 'ADMIN'"
                  aria-label="删除评论"
                  class="danger"
                  :disabled="busy"
                  @click="removeComment(c)"
                >
                  <Trash2 :size="15" />
                </button>
              </div>
              <p v-if="!comments.length && !commentsError && !readingComments" class="no-comments">
                还没有评论。留下第一句真诚的回应吧。
              </p>
              <p v-if="commentsError" class="error" role="alert">{{ commentsError }}</p>
              <div v-if="readingComments || nextCommentsPage" class="comment-paging">
                <button class="secondary" :disabled="readingComments || busy"
                  @click="readComments(nextCommentsPage)">
                  {{ readingComments ? "正在加载评论…" : commentsError ? "重试加载评论" : "加载更多评论" }}
                </button>
              </div>
            </div>
            <form
              v-if="user"
              class="comment-compose"
              @submit.prevent="sendComment"
            >
              <input
                v-model="comment"
                @input="commentAttempt = null"
                required
                aria-label="评论内容"
                placeholder="写下你的评论…"
              /><button class="primary" :disabled="busy">发表评论</button>
            </form>
            <button v-else class="primary" @click="needLogin()">
              {{ token ? "验证登录后发表评论" : "登录后发表评论" }}
            </button>
          </section>
        </div>
      </div>

      <div
        class="admin-content"
        v-if="view === 'admin' && !['editor', 'detail'].includes(modal)"
      >
        <div class="heading">
          <div>
            <div class="eyebrow">MOMENT STUDIO</div>
            <h1>社区管理工作台</h1>
            <p>内容、用户与社区足迹，在这里清晰掌握。</p>
          </div>
          <ShieldCheck :size="38" />
        </div>
        <div v-if="user?.role !== 'ADMIN'" class="state">
          <ShieldCheck />
          <h3>管理员工作空间</h3>
          <p>{{ token && !user ? "登录状态待验证。" : "请使用管理员账号登录。" }}</p>
          <button v-if="token && !user" class="primary" :disabled="!!sessionCheck" @click="retrySession">验证登录</button>
          <button v-else class="primary" @click="open('auth')">管理员登录</button>
        </div>
        <template v-else>
          <div class="chips admin-tabs">
            <button
              v-for="[key, label] in [
                ['overview', '数据概览'],
                ['posts', '内容管理'],
                ['users', '用户管理'],
                ['audit', '操作记录'],
              ]"
              :class="{ selected: adminTab === key }"
              @click="
                adminTab = key;
                searchAdmin = '';
                loadAdmin();
              "
            >
              {{ label }}
            </button>
          </div>
          <p v-if="error" class="error">{{ error }}</p>
          <div v-if="loading" class="state">加载中…</div>
          <div v-else-if="adminLoadError" class="state" role="alert">
            <p class="error">{{ adminLoadError }}</p>
            <button class="primary" @click="loadAdmin()">重新加载</button>
          </div>
          <template v-else-if="adminTab === 'overview' && stats">
            <div class="stat-grid">
              <div
                v-for="[label, n] in [
                  ['累计普通用户', stats.totalUsers],
                  ['累计发布片刻', stats.totalPosts],
                  ['今日活跃用户', stats.activeToday],
                  ['可见评论', stats.totalComments],
                ]"
              >
                <span>{{ label }}</span
                ><strong>{{ n }}</strong
                ><small>来自真实系统数据</small>
              </div>
            </div>
            <section class="chart-box">
              <div class="section-head">
                <h2>最近 7 日 · 社区足迹</h2>
                <span>北京时间 / 含今天</span>
              </div>
              <div class="legend">
                <span>新增用户</span><span>新增片刻</span><span>活跃用户</span>
              </div>
              <div class="chart">
                <div class="chart-day" v-for="d in stats.daily">
                  <div class="bars">
                    <div
                      v-for="(key, i) in ['users', 'posts', 'active']"
                      :class="'bar b' + i"
                      :style="{
                        height: Math.max(2, (d[key] / chartMax) * 180) + 'px',
                      }"
                    >
                      <span>{{ d[key] }}</span>
                    </div>
                  </div>
                  <small>{{ d.date.slice(5) }}</small>
                </div>
              </div>
            </section>
            <section class="chart-box">
              <h2>大家正在记录</h2>
              <div class="tag-stats">
                <span v-for="t in stats.tags"
                  ># {{ t.name }}<b>{{ t.count }} 条</b></span
                >
              </div>
              <p class="tip">
                统计时间：{{
                  new Date(stats.asOf).toLocaleString("zh-CN")
                }}。累计包含后来删除或下架的数据；活跃为当日成功登录、发布、评论、评分的普通用户去重数。
              </p>
            </section>
          </template>
          <AdminReview v-else-if="adminTab === 'users' || adminTab === 'posts'" :kind="adminTab" :api="api" />
          <section class="table-box" v-else>
            <h2>最近 100 次管理操作</h2>
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>管理员</th>
                    <th>对象</th>
                    <th>操作</th>
                    <th>时间</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="a in audit">
                    <td>{{ a.admin }}</td>
                    <td>{{ a.target_type }} #{{ a.target_id }}</td>
                    <td>{{ a.action }}</td>
                    <td>
                      {{ new Date(a.created_at).toLocaleString("zh-CN") }}
                    </td>
                  </tr>
                  <tr v-if="!audit.length">
                    <td colspan="4">还没有管理操作</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>
      </div>
    </main>
    <footer class="site-footer">
      <a href="#" @click.prevent="navigate('discover')">片刻 MOMENT</a
      ><span>用影像与文字，留住属于我们的青春日常。</span
      ><button @click="open('about')">关于片刻</button>
    </footer>
  </div>
  <div class="toast" role="status" v-if="toast">{{ toast }}</div>
  <div
    class="overlay"
    v-if="dialog"
    @click.self="dismissDialog"
  >
    <section
      class="dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="
        dialog === 'auth'
          ? '登录片刻'
          : dialog === 'password'
            ? '账号与安全'
            : dialog === 'rating' ? '确认评分' : '关于片刻'
      "
      @keydown.tab="trapFocus"
    >
      <button class="close" aria-label="关闭" @click="dismissDialog"><X /></button>
      <template v-if="dialog === 'rating'">
        <h2>确认评分</h2>
        <p>给这条片刻打 {{ pendingScore }} 星？</p>
        <div class="rating-actions">
          <button class="secondary rating-cancel" @click="dismissDialog">取消</button>
          <button class="primary" :disabled="busy" @click="rate">提交评分</button>
        </div>
      </template>
      <template v-if="dialog === 'auth'"
        ><Aperture class="dialog-icon" :size="35" />
        <div class="eyebrow">WELCOME TO MOMENT</div>
        <h2>{{ register ? "让故事从这里开始" : "欢迎回到，片刻。" }}</h2>
        <p>登录后，把今天留给未来的自己。</p>
        <form @submit.prevent="login">
          <label
            >账号<input
              v-model="authForm.username"
              required
              minlength="3"
              maxlength="20"
              autocomplete="username"
              placeholder="3-20 位字母、数字或下划线" /></label
          ><label v-if="register"
            >昵称<input
              v-model="authForm.nickname"
              required
              maxlength="20"
              placeholder="怎么称呼你？" /></label
          ><label
            >密码<input
              v-model="authForm.password"
              required
              type="password"
              minlength="8"
              maxlength="64"
              :autocomplete="register ? 'new-password' : 'current-password'"
              placeholder="至少 8 位"
          /></label>
          <p class="error" v-if="error">{{ error }}</p>
          <button class="primary full" :disabled="Boolean(authRequest)">
            {{ authRequest ? "请稍候…" : register ? "创建账号" : "登录片刻" }}
          </button>
        </form>
        <button
          class="switch-auth"
          :disabled="Boolean(authRequest)"
          @click="
            register = !register;
            authForm.password = '';
            error = '';
          "
        >
          {{ register ? "已有账号？去登录" : "第一次来？创建账号" }}
        </button></template
      >
      <template v-if="dialog === 'password'"
        ><h2>账号与安全</h2>
        <p>修改密码后，所有设备需要重新登录。</p>
        <form @submit.prevent="changePassword">
          <label
            >原密码<input
              v-model="password.oldPassword"
              type="password"
              required
              autocomplete="current-password" /></label
          ><label
            >新密码<input
              v-model="password.password"
              type="password"
              minlength="8"
              maxlength="64"
              required
              autocomplete="new-password"
          /></label>
          <p class="error">{{ error }}</p>
          <button class="primary full" :disabled="busy">保存新密码</button>
        </form></template
      >
      <template v-if="dialog === 'about'"
        ><Camera class="dialog-icon" :size="32" /><span class="eyebrow"
          >LIFE, THROUGH YOUR LENS</span
        >
        <h2>属于大学的，那些片刻。</h2>
        <p>
          片刻是一个记录与分享校园日常的地方。用照片、视频或文字留下你的生活，按标签和日期找回回忆，在评分与评论中遇见共鸣。
        </p>
        <button
          class="primary full"
          @click="
            closeDialog();
            publish();
          "
        >
          留下我的片刻
        </button></template
      >
    </section>
  </div>
</template>
