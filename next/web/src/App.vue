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
import { readCommentWindow } from "../../miniprogram/comment-pages.js";
import {
  Aperture,
  Compass,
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
  LayoutDashboard,
  Users,
  ShieldCheck,
  Trash2,
  Eye,
  CalendarDays,
  Settings,
  Menu,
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
  Grip,
} from "lucide-vue-next";
const user = ref(null),
  token = ref(localStorage.getItem("moment-token") || ""),
  view = ref(location.hash.startsWith("#admin") ? "admin" : "discover"),
  adminTab = ref("overview"),
  modal = ref(""),
  dialog = ref(""),
  authRequest = shallowRef(null),
  sessionCheck = shallowRef(null),
  busy = ref(false),
  loading = ref(false),
  feedLoading = ref(true),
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
  searchAdmin = ref(""),
  uploadRequest = shallowRef(null);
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
  draftSaved = ref(""),
  fileInput = ref(null),
  sort = ref("latest");
const pageSize = 10;
let feedRevision = 0;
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
let commentsRevision = 0;
let commentOrderVersion;
let feedPosition = 0;
const categoryTags = computed(() => tags.value.map(t => t.name));
const activeMedia = computed(() => selected.value?.media[mediaIndex.value]);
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
    view.value = "discover";
    modal.value = "";
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    feedScroll();
  }
  criteria.value.q = searchInput.value.trim();
  return load();
}
function discoverTag(value) {
  modal.value = "";
  view.value = "discover";
  if (!criteria.value.tags.includes(value)) criteria.value.tags.push(value);
  load();
  feedScroll();
}
function chooseTopic(t) {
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
function saveDraft() {
  localStorage.setItem(
    "moment-web-draft-" + user.value.id,
    JSON.stringify(editor.value),
  );
  draftSaved.value = new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  notice("草稿已保存到本机");
}
function restoreDraft() {
  try {
    const draft = JSON.parse(
      localStorage.getItem("moment-web-draft-" + user.value.id) || "null",
    );
    if (draft && !draft.id) editor.value = draft;
  } catch {
    /* 旧草稿无效时使用空表单 */
  }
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
  if (e.key === "Escape") {
    if (dialog.value) dismissDialog();
    accountMenu.value = false;
    ownerMenu.value = false;
  }
}
watch(
  dialog,
  async (value) => {
    document.body.style.overflow = value ? "hidden" : "";
    if (value) {
      await nextTick();
      document.querySelector(value === "rating" ? ".rating-cancel" : ".dialog input")?.focus();
    }
  },
);
function cancelUpload() {
  uploadRequest.value?.abort();
  uploadRequest.value = null;
}
// 离开编辑器、切换草稿或身份时，立即停止这一批文件。
watch([modal, editor, token], cancelUpload, { flush: "sync" });
onMounted(() => window.addEventListener("keydown", escapeKey));
onBeforeUnmount(() => {
  cancelUpload();
  authRequest.value?.abort();
  window.removeEventListener("online", retrySession);
  window.removeEventListener("keydown", escapeKey);
  document.body.style.overflow = "";
});
const title = computed(
  () =>
    ({ discover: "发现片刻", mine: "我的回忆", admin: "管理工作台" })[
      view.value
    ],
);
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
  const timeout = setTimeout(abort, form ? 60000 : 15000);
  let r, b;
  try {
    r = await fetch("/api" + url, {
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
function notice(t) {
  toast.value = t;
  setTimeout(() => (toast.value = ""), 3500);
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
  if (["auth", "password", "about", "rating"].includes(name)) dialog.value = name;
  else modal.value = name;
}
function closeDialog() {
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
  if (reset) page.value = 1;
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
      q, topic, from, to,
    });
    for (const tag of tags) params.append("tag", tag);
    const b = await api(
      (view.value === "mine" ? "/me/posts" : "/posts") + "?" + params,
    );
    if (revision !== feedRevision) return;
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
    if (revision === feedRevision) feedLoading.value = false;
  }
}
async function navigate(v) {
  if (v === "mine" && !(await needLogin())) return;
  modal.value = "";
  accountMenu.value = false;
  ownerMenu.value = false;
  window.scrollTo({ top: 0, behavior: "instant" });
  view.value = v;
  location.hash = v === "admin" ? "admin" : "";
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
  closeDialog();
  notice("欢迎来到片刻");
  if (modal.value === "detail") {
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
async function publish(p) {
  if (!(await needLogin())) return;
  editor.value = p
    ? {
        ...p,
        tags: p.tags.join("，"),
        topicId: p.topic_id || "",
        media: [...p.media],
      }
    : {
        title: "",
        body: "",
        tags: "",
        topicId: criteria.value.topic || "",
        media: [],
        id: null,
      };
  if (!p) restoreDraft();
  draftSaved.value = "";
  open("editor");
  window.scrollTo({ top: 0, behavior: "instant" });
}
async function upload(e) {
  if (uploadRequest.value || !token.value || modal.value !== "editor") return;
  const files = Array.from(e.dataTransfer?.files ?? e.target.files);
  if (!e.dataTransfer) e.target.value = "";
  const draft = editor.value;
  const request = new AbortController();
  uploadRequest.value = request;
  try {
    for (const file of files) {
      if (draft.media.length >= 9) throw Error("最多 9 个媒体文件");
      const data = new FormData();
      data.append("file", file);
      const media = await api("/media", { method: "POST", body: data, signal: request.signal });
      if (request.signal.aborted) return;
      draft.media.push(media);
    }
  } catch (e) {
    if (!request.signal.aborted) {
      error.value = e.message;
      notice(e.message);
    }
  } finally {
    if (uploadRequest.value === request) uploadRequest.value = null;
  }
}
async function save() {
  await action(async () => {
    const f = editor.value;
    await api("/posts" + (f.id ? "/" + f.id : ""), {
      method: f.id ? "PUT" : "POST",
      body: {
        title: f.title,
        body: f.body,
        tags: f.tags.split(/[,，\s]+/).filter(Boolean),
        topicId: f.topicId || null,
        mediaIds: f.media.map((m) => m.id),
      },
    });
    modal.value = "";
    if (!f.id) localStorage.removeItem("moment-web-draft-" + user.value.id);
    await load();
    notice(f.id ? "片刻已更新" : "你的片刻已发布");
    tags.value = await api("/tags");
  });
}
async function detail(p) {
  await action(async () => {
    const source = feedRevision;
    const session = token.value;
    const current = () => source === feedRevision && session === token.value && !modal.value && !dialog.value;
    let post;
    try {
      post = await api("/posts/" + p.id);
    } catch (error) {
      if (!current()) return;
      if (error.status === 404) await closeUnavailableDetail(p.id);
      throw error;
    }
    if (!current()) return;
    detailRevision++;
    feedPosition = window.scrollY;
    selected.value = post;
    score.value = post.myScore || 0;
    hoverScore.value = 0;
    comments.value = [];
    nextCommentsPage.value = null;
    mediaIndex.value = 0;
    ownerMenu.value = false;
    commentAttempt = null;
    comment.value = "";
    open("detail");
    await nextTick();
    window.scrollTo({ top: 0, behavior: "instant" });
    await readComments();
  });
}
async function readComments(pageNumber = 1) {
  const id = selected.value.id;
  const revision = ++commentsRevision;
  const session = token.value;
  const current = () => revision === commentsRevision && token.value === session &&
    modal.value === "detail" && selected.value?.id === id;
  commentsError.value = "";
  readingComments.value = true;
  try {
    const result = await readCommentWindow(api, id, pageNumber, comments.value, commentOrderVersion, current);
    if (!result || !current()) return;
    commentOrderVersion = result.orderVersion;
    comments.value = result.items;
    selected.value.commentCount = result.total;
    nextCommentsPage.value = result.hasMore ? result.page + 1 : null;
  } catch (e) {
    if (!current()) return;
    if (e.status === 404) {
      await closeUnavailableDetail(id);
      notice(e.message);
    } else {
      commentsError.value = e.message;
      nextCommentsPage.value = pageNumber;
    }
  } finally {
    if (revision === commentsRevision) readingComments.value = false;
  }
}
async function refreshDetail(id, reloadComments = false) {
  const revision = ++detailRevision;
  const initialCommentsRevision = commentsRevision;
  const session = token.value;
  const isCurrent = () => revision === detailRevision && session === token.value &&
    modal.value === "detail" && selected.value?.id === id;
  try {
    const post = await api("/posts/" + id);
    if (isCurrent()) {
      if (initialCommentsRevision !== commentsRevision) post.commentCount = selected.value.commentCount;
      selected.value = post;
      score.value = post.myScore || 0;
      if (reloadComments && initialCommentsRevision === commentsRevision) await readComments();
    }
  } catch (e) {
    if (!isCurrent()) return;
    if (e.status === 404) {
      await closeUnavailableDetail(id);
    }
    notice(e.message);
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
      comments.value = comments.value.filter(item => item.id !== c.id);
      await readComments();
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
    const previousToken = token.value;
    await api("/me/password", { method: "PUT", body: password.value });
    if (token.value !== previousToken) return;
    forgetSession(previousToken);
    open("auth");
    notice("密码已修改，请重新登录");
  });
}
async function loadAdmin() {
  loading.value = true;
  try {
    if (adminTab.value === "overview") stats.value = await api("/admin/stats");
    else if (adminTab.value === "audit")
      audit.value = await api("/admin/audit");
    else {
      const b = await api(
        "/admin/" +
          (adminTab.value === "users" ? "users" : "posts") +
          "?pageSize=50&q=" +
          encodeURIComponent(searchAdmin.value),
      );
      adminRows.value = b.items;
      total.value = b.total;
    }
  } catch (e) {
    error.value = e.message;
  } finally {
    loading.value = false;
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
function date(s) {
  return new Date(s).toLocaleDateString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "long",
    day: "numeric",
  });
}
function mediaUrl(m) {
  return m.url + (m.url.startsWith("/uploads/") ? "?token=" + token.value : "");
}
async function loadFilterOptions() {
  optionsError.value = "";
  try {
    const [feedTopics, feedTags] = await Promise.all([api("/topics"), api("/tags")]);
    topics.value = feedTopics;
    tags.value = feedTags;
  } catch (e) {
    optionsError.value = e.message;
  }
}
onMounted(async () => {
  window.addEventListener("online", retrySession);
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
            :class="{ active: view === 'discover' && !modal }"
            @click="navigate('discover')"
          >
            发现
          </button>
          <button :class="{ active: modal === 'editor' }" @click="publish()">
            <PencilLine :size="17" />发布
          </button>
          <button
            :class="{ active: view === 'mine' && !modal }"
            @click="navigate('mine')"
          >
            我的回忆
          </button>
          <button
            v-if="user?.role === 'ADMIN'"
            :class="{ active: view === 'admin' && !modal }"
            @click="navigate('admin')"
          >
            管理工作台
          </button>
        </nav>
        <form class="header-search" @submit.prevent="submitSearch(true)">
          <Search :size="18" /><input
            v-model="searchInput"
            aria-label="搜索片刻"
            placeholder="搜索片刻、作者或标签…"
          /><button aria-label="提交搜索" :disabled="invalidDateRange"><ArrowUpRight :size="17" /></button>
        </form>
        <div class="header-account" v-if="user">
          <button
            class="account-trigger"
            @click="accountMenu = !accountMenu"
            aria-label="用户菜单"
            :aria-expanded="accountMenu"
          >
            <span class="avatar">{{ user.nickname.slice(0, 1) }}</span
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
            src="/images/campus-sunset.png"
            alt="晚霞下的校园钟塔与教学楼"
            fetchpriority="high"
          />
          <div class="hero-shade"></div>
          <div class="hero-inner">
            <span class="hero-kicker">MOMENT / CAMPUS JOURNAL</span>
            <h1>记录大学的每一个片刻</h1>
            <p>用影像与文字，留住属于我们的青春日常</p>
            <button class="hero-cta" @click="publish()">
              <Camera :size="21" />发布片刻
            </button>
            <div class="hero-note">
              <span>平凡的日子，也值得被认真收藏。</span
              ><button @click="open('about')">
                关于片刻 <ArrowUpRight :size="15" />
              </button>
            </div>
          </div>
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
        <div class="community-layout" id="moments-feed">
          <section class="feed-column">
            <div class="feed-toolbar">
              <div class="feed-title">
                <h2>{{ view === "mine" ? "我的回忆" : "片刻广场" }}</h2>
                <span>{{ feedTotal }} 个片刻</span>
              </div>
              <div class="feed-actions">
                <button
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
            <div class="category-tabs" role="group" aria-label="标签筛选，可多选">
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
            <form v-if="filters" class="filter-panel" @submit.prevent="submitSearch()">
              <label
                >关键词<input
                  v-model="searchInput"
                  placeholder="标题、文字或作者" /></label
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
                @click="removeCondition(condition)"
              >
                {{ condition.label }} <X :size="14" />
              </button>
              <button class="clear-query" @click="resetFilters()">清空条件</button>
            </div>
            <div class="state" v-if="invalidDateRange" role="alert">
              <p class="error">开始日期不能晚于结束日期，请调整日期或重置筛选。</p>
            </div>
            <div class="state" v-else-if="feedLoading">
              <RefreshCw class="spin" :size="22" />
              <p>正在寻找那些值得记住的片刻…</p>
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
              <template v-else>
                <h3>故事还没开始</h3>
                <button class="primary" @click="publish()">记录一个片刻</button>
              </template>
            </div>
            <div class="photo-grid" v-else>
              <article
                class="moment-card"
                v-for="p in posts"
                :key="p.id"
                :class="{ 'text-moment': !p.media.length }"
              >
                <button
                  class="photo-cover"
                  v-if="p.media.length"
                  :disabled="p.status === 'HIDDEN'"
                  @click="detail(p)"
                  :aria-label="'查看：' + p.title"
                >
                  <img
                    v-if="p.media[0].type === 'image'"
                    :src="mediaUrl(p.media[0])"
                    :alt="p.title"
                    loading="lazy"
                  /><video
                    v-else
                    :src="mediaUrl(p.media[0])"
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
                    <span class="small-avatar">{{ p.author.slice(0, 1) }}</span
                    ><span>{{ p.author }}</span>
                  </div>
                  <span>{{ date(p.created_at) }}</span
                  ><button
                    @click="detail(p)"
                    :disabled="p.status === 'HIDDEN'"
                    :aria-label="'查看 ' + p.commentCount + ' 条评论'"
                  >
                    <MessageCircle :size="14" />{{ p.commentCount }}
                  </button>
                </div>
                <div class="own-actions" v-if="view === 'mine'">
                  <span>{{ p.status === "HIDDEN" ? "已下架" : "已发布" }}</span
                  ><button v-if="p.status === 'PUBLISHED'" @click="publish(p)">
                    <PencilLine :size="13" />编辑</button
                  ><button class="danger" @click="removePost(p)">
                    <Trash2 :size="13" />删除
                  </button>
                </div>
              </article>
            </div>
            <div class="pagination" v-if="!invalidDateRange && feedTotal > pageSize">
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
          <aside class="community-sidebar">
            <section class="side-section">
              <div class="side-heading">
                <h2>本期主题</h2>
                <span>OPEN CALL</span>
              </div>
              <button
                class="topic-photo"
                v-for="t in topics.slice(0, 1)"
                :key="t.id"
                @click="chooseTopic(t)"
              >
                <img src="/images/campus-sunset.png" alt="主题封面" />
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
      <div v-if="modal === 'editor'" class="editor-landscape">
        <div class="editor-layout">
          <section class="editor-card">
            <div class="editor-heading">
              <div>
                <button class="back-link" @click="closePage()">
                  <ArrowLeft :size="17" />返回
                </button>
                <h1>{{ editor.id ? "编辑片刻" : "发布片刻" }}</h1>
                <p>记录此刻的生活、心情与故事，让平凡的日常也值得被珍藏。</p>
              </div>
              <span v-if="draftSaved" class="draft-status"
                >草稿已保存 {{ draftSaved }}</span
              >
            </div>
            <form @submit.prevent="save">
              <div
                class="media-drop"
                @dragover.prevent
                @drop.prevent="upload"
              >
                <div class="upload-previews">
                  <div
                    v-for="(m, i) in editor.media"
                    :key="m.id"
                    class="upload-preview"
                  >
                    <img
                      v-if="m.type === 'image'"
                      :src="mediaUrl(m)"
                      alt="已上传图片"
                    /><video v-else :src="mediaUrl(m)" controls /><button
                      type="button"
                      aria-label="移除媒体"
                      @click="editor.media.splice(i, 1)"
                    >
                      <X :size="15" />
                    </button>
                  </div>
                  <button
                    class="add-media"
                    type="button"
                    :disabled="!!uploadRequest || editor.media.length >= 9"
                    @click="fileInput.click()"
                  >
                    <UploadCloud :size="28" /><span>{{
                      uploadRequest ? "正在上传…" : "添加照片 / 视频"
                    }}</span
                    ><small>支持拖拽上传</small>
                  </button>
                </div>
                <input
                  ref="fileInput"
                  class="visually-hidden"
                  type="file"
                  accept="image/jpeg,image/png,video/mp4"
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
                  >参与主题<select v-model="editor.topicId">
                    <option value="">自由记录</option>
                    <option v-for="t in topics" :key="t.id" :value="t.id">
                      {{ t.title }}
                    </option>
                  </select></label
                >
              </div>
              <p v-if="error" role="alert" class="error">{{ error }}</p>
              <div class="editor-bottom">
                <span><Globe :size="18" />公开 <small>所有人可见</small></span>
                <div>
                  <button
                    v-if="!editor.id"
                    type="button"
                    class="secondary"
                    @click="saveDraft()"
                  >
                    <Save :size="16" />存为草稿</button
                  ><button class="primary" :disabled="busy || !!uploadRequest">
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
      <div class="detail-page" v-if="modal === 'detail' && selected">
        <button class="back-link" @click="closePage()">
          <ArrowLeft :size="19" />返回片刻广场
        </button>
        <div class="detail-layout">
          <section class="gallery-column">
            <div class="main-media" v-if="activeMedia">
              <img
                v-if="activeMedia.type === 'image'"
                :src="mediaUrl(activeMedia)"
                :alt="selected.title"
              /><video
                v-else
                :src="mediaUrl(activeMedia)"
                controls
                autoplay
              /><template v-if="selected.media.length > 1"
                ><button
                  class="gallery-prev"
                  aria-label="上一张图片"
                  @click="
                    mediaIndex =
                      (mediaIndex - 1 + selected.media.length) %
                      selected.media.length
                  "
                >
                  <ChevronLeft /></button
                ><button
                  class="gallery-next"
                  aria-label="下一张图片"
                  @click="mediaIndex = (mediaIndex + 1) % selected.media.length"
                >
                  <ChevronRight /></button
                ><span class="gallery-count"
                  >{{ mediaIndex + 1 }} / {{ selected.media.length }}</span
                ></template
              >
            </div>
            <div v-else class="reading-note">
              <Quote :size="40" />
              <p>{{ selected.body }}</p>
              <small>A MOMENT IN WORDS</small>
            </div>
            <div class="gallery-thumbs" v-if="selected.media.length > 1">
              <button
                v-for="(m, i) in selected.media"
                :key="m.id"
                :class="{ active: mediaIndex === i }"
                :aria-label="'查看第 ' + (i + 1) + ' 个媒体'"
                @click="mediaIndex = i"
              >
                <img
                  v-if="m.type === 'image'"
                  :src="mediaUrl(m)"
                  alt="缩略图"
                /><Film v-else />
              </button>
            </div>
          </section>
          <section class="story-column">
            <div class="story-author">
              <span class="avatar">{{ selected.author.slice(0, 1) }}</span>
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
            <h1>{{ selected.title }}</h1>
            <p class="story-body">{{ selected.body }}</p>
            <div class="story-tags">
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
              <div class="comment-row" v-for="c in comments" :key="c.id">
                <span class="small-avatar">{{ c.author.slice(0, 1) }}</span>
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
          <section
            class="table-box"
            v-else-if="adminTab === 'users' || adminTab === 'posts'"
          >
            <form class="search" @submit.prevent="loadAdmin()">
              <Search :size="18" /><input
                v-model="searchAdmin"
                placeholder="按账号、作者或内容查询"
              /><button>查询</button>
            </form>
            <p class="tip">
              共 {{ total }} 条，当前展示前 50 条；可使用搜索缩小范围。
            </p>
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>
                      {{ adminTab === "users" ? "账号 / 昵称" : "标题 / 作者" }}
                    </th>
                    <th>状态</th>
                    <th>创建时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in adminRows">
                    <td>#{{ r.id }}</td>
                    <td>
                      <b>{{ r.title || r.username }}</b
                      ><small>{{ r.author || r.nickname }}</small>
                    </td>
                    <td>
                      <span class="status">{{
                        {
                          ACTIVE: "正常",
                          DISABLED: "已禁用",
                          DELETED: "已删除",
                          PUBLISHED: "已发布",
                          HIDDEN: "已下架",
                        }[r.status]
                      }}</span>
                    </td>
                    <td>{{ date(r.created_at || r.createdAt) }}</td>
                    <td>
                      <template v-if="r.role !== 'ADMIN'"
                        ><button
                          v-if="r.status !== 'DELETED'"
                          @click="
                            moderate(
                              r,
                              adminTab === 'users'
                                ? r.status === 'ACTIVE'
                                  ? 'DISABLED'
                                  : 'ACTIVE'
                                : r.status === 'PUBLISHED'
                                  ? 'HIDDEN'
                                  : 'PUBLISHED',
                            )
                          "
                        >
                          {{
                            r.status === "ACTIVE"
                              ? "禁用"
                              : r.status === "PUBLISHED"
                                ? "下架"
                                : "恢复"
                          }}</button
                        ><button
                          v-if="r.status !== 'DELETED'"
                          class="danger"
                          @click="moderate(r, 'DELETED')"
                        >
                          删除
                        </button></template
                      ><span v-else>受保护</span>
                    </td>
                  </tr>
                  <tr v-if="!adminRows.length">
                    <td colspan="5">暂无匹配记录</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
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
