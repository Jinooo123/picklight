const api = require("../../api");
const { selectPhotoNotes, groupPhotoNotes, noteKey, regionDraft, canRepick, readCandidates, segmentError, segmentPrompt, cycleMarker,
  readLayers, retainLayers, resolveRegion, optionalLayerData, relatedRegions, photoThreads, focusTransform, promptPoints, refinePoints,
  followSegmentQueue, photoNotePage, readPhotoNotes } = require("../../photo-note-list");

const emptyRegion = { segmenting: false, needsRegionChoice: false, segmentMessage: "", concept: "", candidateCount: 0, candidateIndex: 0, candidateTiles: [],
  refining: -1, points: [], canUndo: false, subject: "", draftGroup: null, expired: false, queueAhead: 0 };
const emptyDraft = { ...emptyRegion, draft: null, body: "", bodyLength: 0, picking: false, focusInput: false, writeState: "", writeError: "" };
const bodyLength = value => Array.from(value.trim().normalize("NFKC")).length;
// 系统返回会销毁页面和组件。只在小程序进程内保留已经发出、尚待确认的留言。
const pendingWrites = new Map();
const unconfirmed = { writeState: "unconfirmed", writeError: "尚未收到保存结果，请重新确认。" };
const emptyFilters = { query: "", mine: false, oldest: false };
const emptyThreads = { objectCount: 0, byTime: false, folded: {} };
const emptyPage = { notes: [], notePage: 1, notePages: 1, matchCount: 0 };
const emptySelection = { selected: null, selectedId: 0, selectedNumber: 0, selectedPosition: 0, pointMembers: [],
  zoom: "", related: [], memories: [], canZoom: false };
// 完整遮罩只为当前选区传给视图。缺少抠图的候选仍占原位置，便于按序号选择。
function candidateTiles(candidates) {
  const tiles = (candidates || []).map(({ regionId, cutout }) => ({
    regionId, src: typeof cutout === "string" && cutout.startsWith("data:image/png;base64,") ? cutout : "",
  }));
  return tiles.some(tile => tile.src) ? tiles : [];
}
function noteList(all, options, objects) {
  const visible = selectPhotoNotes(all, options);
  for (const note of visible) {
    if (note.regionId) note.objectLabel = objects.get(note.regionId).label;
  }
  if (!objects.size || options.byTime) return [{ key: "all", notes: visible }];
  return photoThreads(visible, all);
}
function selectionIn(notes, id) {
  const index = notes.findIndex(note => note.id === id);
  const selected = notes[index];
  if (!selected) return emptySelection;
  const pointMembers = notes.filter(note => noteKey(note) === noteKey(selected))
    .map(({ id, number }) => ({ id, number }));
  return { selected: { ...selected, key: noteKey(selected) }, selectedId: id, selectedNumber: selected.number, selectedPosition: index + 1, pointMembers };
}
// 切换服务器后数字 ID 可能完全相同。已发出的草稿和异步结果只能回到原服务。
function accountScope(userId) {
  const user = userId ? wx.getStorageSync("moment-user") : null;
  return [getApp().globalData.api, userId, user?.id === userId ? user?.createdAt : ""].join("/");
}
function viewScope({ postId, mediaId, userId }) {
  return [accountScope(userId), postId, mediaId].join("/");
}
function writeScope(data) {
  const { postId, mediaId, userId } = data;
  if (postId && mediaId && userId && wx.getStorageSync("moment-token") && wx.getStorageSync("moment-user")?.id === userId)
    return viewScope(data);
}

Component({
  properties: {
    postId: Number,
    mediaId: Number,
    media: Array,
    focusId: Number,
    returnToComment: Boolean,
    userId: Number,
    role: String,
  },
  data: {
    photos: [], index: 0, ...emptyPage, markers: [], totalNotes: 0, markersVisible: false,
    ...emptyFilters, ...emptySelection, ...emptyThreads,
    ...emptyDraft, bounds: null, loading: false, saving: false,
    error: "", imageError: false, portrait: false, quickPick: false,
    pulses: [], savedId: 0, layers: [], layerState: "", regionBase: "",
  },
  observers: {
    "postId, mediaId, media, userId, focusId": function () {
      if (this.mounted) this.showPhoto();
    },
    "pulses, bounds, draft, selected, markersVisible, picking, loading, error, regionBase, zoom": function () {
      if (!this.mounted) return;
      const { bounds, picking, draft, selected, pulses, markersVisible, loading, error, regionBase, layers } = this.data;
      const note = draft || (pulses.length || markersVisible || this.data.zoom ? selected : null);
      const src = bounds && !picking && !loading && !error && note?.regionId
        ? note.preview || regionBase + note.regionId : "";
      if (src !== (layers[0]?.src || "")) {
        this.layerSequence = (this.layerSequence || 0) + 1;
        this.setData({ layers: src ? [{ key: this.layerSequence, src }] : [], layerState: src ? "loading" : "" });
      }
      this.schedulePulseEnd();
    },
    "draft, body, subject, concept, expired": function () {
      const quickPick = canRepick(this.data.draft, this.data);
      if (quickPick !== this.data.quickPick) this.setData({ quickPick });
    },
    "body, writeState": function (body, writeState) {
      const protect = !!body.trim() && !writeState;
      if (protect === !!this.backAlertEnabled) return;
      this.backAlertEnabled = protect;
      if (protect) wx.enableAlertBeforeUnload?.({ message: "照片留言尚未保存，确定离开吗？" });
      else wx.disableAlertBeforeUnload?.({});
    },
  },
  lifetimes: {
    ready() {
      this.mounted = true;
      this.showPhoto();
    },
    detached() {
      this.mounted = false;
      this.abortSegment();
      clearTimeout(this.pulseTimer);
      if (this.backAlertEnabled) wx.disableAlertBeforeUnload?.({});
    },
  },
  methods: {
    schedulePulseEnd() {
      clearTimeout(this.pulseTimer);
      const { pulses, bounds, layerState } = this.data;
      if (!pulses.length || !bounds || !this.mounted) return;
      const key = pulses[0].key;
      this.pulseTimer = setTimeout(() => {
        if (this.mounted && this.data.pulses[0]?.key === key) this.setData({ pulses: [] });
      }, layerState === "loading" ? 15000 : 1500);
    },
    layerSettled(e) {
      if (!this.mounted || this.data.layers[0]?.key !== Number(e.currentTarget.dataset.key)) return;
      this.setData({ layerState: e.type === "load" ? "ready" : "failed" });
      this.schedulePulseEnd();
    },
    showPhoto() {
      const photos = this.data.media.filter(photo => photo.type === "image");
      const index = photos.findIndex(photo => photo.id === this.data.mediaId);
      if (index < 0) {
        this.interruptSegment();
        // 详情重新确认可见期间，移除旧图片和留言，只在组件实例内保存未发出的草稿。
        this.read = (this.read || 0) + 1;
        this.naturalSize = null;
        this.pointRequest = null;
        this.timeline = null;
        this.setNotes([]);
        this.layerMap = new Map();
        this.setData({ ...emptySelection, selectedId: this.data.selectedId, photos: [], ...emptyPage, markers: [],
          objectCount: 0, totalNotes: 0, pulses: [], savedId: 0, bounds: null, picking: false,
          refining: -1, focusInput: false, loading: false, error: "" });
        return;
      }
      const view = viewScope(this.data);
      const changedPhoto = this.currentView !== view;
      const changedFocus = this.lastFocus !== this.data.focusId;
      this.lastFocus = this.data.focusId;
      if (changedPhoto || changedFocus) this.pendingFocus = this.data.focusId || 0;
      if (this.currentView === view && this.data.photos[this.data.index]?.url === photos[index].url) {
        this.setData({ photos, index });
        if (changedFocus && this.pendingFocus) return this.readNotes();
        return;
      }
      this.origin = getApp().globalData.api;
      this.account = accountScope(this.data.userId);
      const reader = [this.account, this.data.postId].join("/");
      const markersVisible = this.reader === reader && this.data.markersVisible;
      this.reader = reader;
      this.currentView = view;
      this.naturalSize = null;
      this.pointRequest = null;
      this.timeline = null;
      this.setNotes([]);
      if (changedPhoto) {
        this.abortSegment();
        this.layerMap = new Map();
        this.steps = [];
        this.candidates = null;
        this.requestKey = null;
        this.activeWrite = null;
      }
      this.setData({
        regionBase: this.origin + "/api/posts/" + this.data.postId + "/media/" + this.data.mediaId + "/regions/",
        photos, index, ...emptyPage, markers: [], objectCount: 0, totalNotes: 0, selected: null, pointMembers: [], pulses: [], savedId: 0, bounds: null, imageError: false, loading: true, error: "",
        ...(changedPhoto ? { ...emptyDraft, ...emptyFilters, ...emptySelection, ...emptyThreads, selectedId: this.pendingFocus, saving: false, markersVisible } : {}),
      });
      return this.readNotes();
    },
    readFailed(e) {
      this.setNotes([]);
      this.layerMap = new Map();
      this.timeline = this.pointRequest = null;
      this.setData({ ...emptySelection, ...emptyPage, markers: [], objectCount: 0, totalNotes: 0, pulses: [], picking: false, focusInput: false, error: e.message });
      if ([401, 403, 404].includes(e.statusCode)) this.triggerEvent("unavailable");
    },
    async readLayersForPhoto(base, current) {
      try {
        const rows = await api.request(base + "/layers").catch(optionalLayerData);
        if (!current() || !rows) return;
        this.layerMap = readLayers(rows, this.allNotes, this.layerMap);
        // 加载期间可能切换了筛选或选中的留言。只更新依赖掩码的部分，保留当前草稿和定位。
        const { selected } = this.data;
        const notes = this.matches;
        this.setData({
          ...this.markerData(notes), related: relatedRegions(notes, this.layerMap, selected, this.objects),
          canZoom: this.layerMap.has(selected?.regionId),
        });
      } catch (e) {
        if (current(e)) this.readFailed(e);
      }
    },
    async readNotes() {
      if (!this.data.postId || !this.data.media.length || !this.data.photos.length) return;
      const id = this.data.mediaId;
      const postId = this.data.postId;
      const token = wx.getStorageSync("moment-token");
      const scope = writeScope(this.data);
      const read = (this.read || 0) + 1;
      this.read = read;
      const current = error => {
        if (!this.mounted || this.read !== read || this.currentView !== viewScope(this.data)) return false;
        // 401 到达组件时，API 层可能已清空本次请求使用的登录凭据。
        const session = wx.getStorageSync("moment-token");
        return session === token || (error?.statusCode === 401 && !session);
      };
      const base = "/posts/" + postId + "/media/" + id;
      this.setData({ loading: true, error: "" });
      try {
        const notes = await readPhotoNotes(api.request, base, this.allNotes, current);
        if (!current()) return;
        const retained = retainLayers(this.layerMap, notes);
        this.layerMap = retained.layers;
        this.setNotes(notes);
        this.updateList({}, this.pendingFocus);
        this.pendingFocus = 0;
        if (retained.needsLoad) this.readLayersForPhoto(base, current);
        const pending = pendingWrites.get(scope);
        if (pending && !this.data.saving && this.requestKey !== pending.requestId) {
          this.requestKey = pending.requestId;
          this.subjectEdited = true;
          this.setData({ ...unconfirmed, draft: pending.draft, draftGroup: this.objects.get(pending.draft.regionId) || null,
            subject: pending.subject || "", concept: pending.concept,
            points: promptPoints(pending.draft), body: pending.body, bodyLength: bodyLength(pending.body), picking: false, focusInput: false });
        }
        const sourceId = this.data.focusId;
        if (sourceId && !notes.some(note => note.id === sourceId))
          this.triggerEvent("sourcemissing", { id: sourceId });
      } catch (e) {
        if (current(e)) this.readFailed(e);
      } finally {
        if (this.mounted && this.read === read) this.setData({ loading: false });
      }
    },
    retry() {
      return this.readNotes();
    },
    pulseAt({ x, y }) {
      this.pulseSequence = (this.pulseSequence || 0) + 1;
      return [{ key: this.pulseSequence, x, y }];
    },
    selection(notes, id) {
      const result = selectionIn(notes, id);
      this.timeline = null;
      // 未单独命名的回复沿用该组的真实名称，不把「物体 1」等显示编号当作主题。
      if (result.selected?.regionId && !result.selected.subject)
        result.selected.subject = this.objects.get(result.selected.regionId)?.subject || "";
      const key = result.selected?.regionId || "points";
      const folded = result.selected && this.data.folded[key] ? { ...this.data.folded, [key]: false } : this.data.folded;
      return { ...emptySelection, ...result, folded, related: relatedRegions(notes, this.layerMap, result.selected, this.objects),
        canZoom: !!this.layerMap?.has(result.selected?.regionId) };
    },
    toggleFocus() {
      this.pointRequest = null;
      const layer = this.layerMap?.get(this.data.selected?.regionId);
      if (layer) this.setData({ zoom: this.data.zoom ? "" : focusTransform(layer) });
    },
    switchList(e) {
      const byTime = e.currentTarget.dataset.view === "time";
      if (this.data.byTime !== byTime) this.updateList({ byTime });
    },
    toggleThread(e) {
      const key = e.currentTarget.dataset.key;
      const first = this.data.notes.find(note => note.thread?.key === key);
      if (!first) return;
      const folded = { ...this.data.folded, [key]: !this.data.folded[key] };
      this.setData({ folded, ...this.pageRows(this.data.notePage, folded, first.id) });
    },
    cutoutFailed(e) {
      const { index, key, base } = e.currentTarget.dataset;
      if (base === this.data.regionBase && this.data.notes[index]?.thread?.key === key)
        this.setData({ [`notes[${index}].thread.hasCutout`]: false });
    },
    async toggleMemories() {
      const { selected, memories } = this.data;
      if (!selected?.subject) return;
      if (memories.length) return this.setData({ memories: [] });
      const request = this.timeline = {};
      try {
        const rows = await api.request("/region-memories?subject=" + encodeURIComponent(selected.subject));
        if (this.mounted && this.timeline === request && this.currentView === viewScope(this.data) && this.data.selected?.id === selected.id)
          this.setData({ memories: rows });
      } catch (e) {
        if (this.mounted && this.timeline === request) api.report(e);
      }
    },
    openMemory(e) {
      const item = this.data.memories[e.currentTarget.dataset.index];
      if (!item || this.data.draft) return;
      if (item.mediaId === this.data.mediaId) return this.updateList({}, item.noteId);
      wx.navigateTo({ url: "/pages/detail/detail?id=" + item.postId + "&photo=" + item.mediaId + "&memory=" + item.noteId });
    },
    markerData(notes) {
      const groups = groupPhotoNotes(notes, this.layerMap);
      const markers = groups.map(({ x, y, key, notes: members }) => {
        const { id, number, author } = members[0];
        return { x, y, key, id, number, author, count: members.length };
      });
      return { markers };
    },
    setNotes(notes) {
      this.allNotes = notes;
      this.matches = [];
      this.sections = [];
      // 物体名称和总数与当前筛选无关，切换候选或继续留言时沿用同一组信息。
      this.objects = new Map();
      for (const { regionId, label, subject, count } of photoThreads(notes)) {
        if (regionId) this.objects.set(regionId, { label, subject, count });
      }
    },
    pageRows(page, folded, focusId) {
      // 全图检索、标记命中和前后跳转在逻辑层完成，仅传本页正文和组头。
      const window = photoNotePage(this.sections, page, key => folded[key], focusId);
      const notes = [];
      for (const { notes: members, ...thread } of window.rows) {
        for (const { id, number, author, user_id, body, regionId, objectLabel } of members) {
          const row = { id, number, author, user_id, body, regionId: regionId || "", objectLabel: objectLabel || "" };
          if (thread.key !== "all" && id === thread.firstId) row.thread = thread;
          notes.push(row);
        }
      }
      return { notes, notePage: window.page, notePages: window.pages };
    },
    changeNotePage(e) {
      const page = this.data.notePage + Number(e.currentTarget.dataset.step);
      if (!Number.isInteger(page) || page < 1 || page > this.data.notePages) return;
      this.setData(this.pageRows(page, this.data.folded), () => {
        if (!e.currentTarget.dataset.scroll || !this.mounted) return;
        const query = this.createSelectorQuery();
        query.select(".notes-heading").boundingClientRect();
        query.selectViewport().scrollOffset();
        query.exec(([box, view]) => {
          if (this.mounted && box && view) wx.pageScrollTo({ scrollTop: Math.max(0, box.top + view.scrollTop), duration: 180 });
        });
      });
    },
    updateList(changes = {}, revealId = 0) {
      this.pointRequest = null;
      const all = this.allNotes || [];
      const { query, mine, oldest, userId, byTime } = this.data;
      const options = { query, mine, oldest, userId, byTime, ...changes };
      const focus = revealId && all.find(note => note.id === revealId);
      if (focus) {
        if (options.mine && focus.user_id !== userId) options.mine = false;
        if (options.query && !selectPhotoNotes(all, { query: options.query }).some(note => note.id === revealId)) options.query = "";
      }
      this.sections = noteList(all, options, this.objects);
      const notes = this.matches = this.sections.reduce((result, section) => {
        for (const note of section.notes) result.push(note);
        return result;
      }, []);
      const selection = this.selection(notes, revealId || this.data.selectedId);
      if (options.query !== query || options.mine !== mine) selection.folded = {};
      const page = Object.keys(changes).length ? 1 : this.data.notePage;
      this.setData({ query: options.query, mine: options.mine, oldest: options.oldest, matchCount: notes.length, totalNotes: all.length,
        objectCount: this.objects.size, byTime: options.byTime, draftGroup: this.objects.get(this.data.draft?.regionId) || null,
        ...this.markerData(notes),
        ...selection, ...this.pageRows(page, selection.folded, selection.selectedId),
        pulses: focus ? this.pulseAt(focus) : [] });
    },
    searchNotes(e) {
      this.updateList({ query: e.detail.value });
    },
    toggleMine() {
      if (this.data.userId) this.updateList({ mine: !this.data.mine });
    },
    toggleSort() {
      this.updateList({ oldest: !this.data.oldest });
    },
    clearFilters() {
      this.updateList({ query: "", mine: false });
    },
    imageLoaded(e) {
      if (Number(e.currentTarget.dataset.id) !== this.data.mediaId) return;
      this.naturalSize = e.detail;
      const portrait = e.detail.height > e.detail.width;
      const resized = portrait !== this.data.portrait;
      this.setData({ imageError: false, portrait });
      this.measure(resized);
    },
    imageFailed(e) {
      if (Number(e.currentTarget.dataset.id) !== this.data.mediaId) return;
      this.naturalSize = null;
      this.pointRequest = null;
      this.setData({ imageError: true, bounds: null, picking: false, pulses: [] });
    },
    retryImage() {
      this.setData({ imageError: false });
    },
    forgetPending() {
      const scope = writeScope(this.data);
      if (this.requestKey && this.requestKey === pendingWrites.get(scope)?.requestId) pendingWrites.delete(scope);
    },
    measure(afterResize = false) {
      const size = this.naturalSize;
      if (!size?.width || !size.height) return;
      const query = this.createSelectorQuery();
      this.frameRequest = query;
      this.pointRequest = null;
      if (this.data.bounds) this.setData({ bounds: null });
      query.select(".photo-stage").boundingClientRect(rect => {
        if (!this.mounted || this.frameRequest !== query || size !== this.naturalSize || !rect?.width || !rect.height) return;
        const scale = Math.min(rect.width / size.width, rect.height / size.height);
        this.setData({ bounds: { width: size.width * scale, height: size.height * scale } });
      });
      if (afterResize) wx.nextTick(() => query.exec());
      else query.exec();
    },
    async confirmDiscard() {
      const { draft, body, writeState } = this.data;
      const pending = writeState === "unconfirmed";
      if (!pending && (writeState || !draft || !body.trim())) return true;
      if (this.confirmingDiscard) return false;
      this.confirmingDiscard = true;
      const key = this.requestKey;
      const view = this.currentView;
      try {
        const result = await wx.showModal({
          title: pending ? "放弃待确认的留言？" : "放弃未保存的留言？",
          content: pending ? "上次留言可能已经保存。放弃后另写的留言会单独发表。" : "离开后，刚输入的文字和选点会丢失。",
          confirmText: "放弃", cancelText: "保留",
        });
        return result.confirm && this.mounted && !!this.data.media.length && !this.data.saving &&
          view === this.currentView && key === this.requestKey && writeState === this.data.writeState &&
          body === this.data.body && draft?.x === this.data.draft?.x && draft?.y === this.data.draft?.y;
      } catch {
        return false;
      } finally {
        this.confirmingDiscard = false;
      }
    },
    async move(e) {
      const photo = this.data.photos[this.data.index + Number(e.currentTarget.dataset.step)];
      if (photo && !this.data.saving && await this.confirmDiscard()) {
        this.forgetPending();
        this.triggerEvent("switchphoto", { mediaId: photo.id });
      }
    },
    async close() {
      if (!this.data.saving && await this.confirmDiscard()) {
        this.forgetPending();
        this.triggerEvent("close");
      }
    },
    fullImage() {
      const current = this.data.photos[this.data.index];
      if (current && !this.data.saving) wx.previewImage({ current: current.url, urls: this.data.photos.map(photo => photo.url) });
    },
    canPlace() {
      return !!this.data.bounds && !this.data.loading && !this.data.saving && !this.data.error && !this.data.writeState
        && this.currentView === viewScope(this.data);
    },
    togglePicking() {
      if (!this.canPlace() || !api.login()) return;
      this.interruptSegment();
      this.pointRequest = null;
      this.setData({ picking: !this.data.picking, refining: -1, zoom: "", focusInput: false, pulses: [], savedId: 0 });
    },
    startNote(e) {
      if (!this.canPlace() || this.data.segmenting) return;
      const preview = this.data.draft && !this.data.picking && this.data.refining < 0;
      if (preview && (!this.data.photos[this.data.index].canSegment || !this.data.quickPick)) return;
      const reading = !preview && e.type === "tap" && !this.data.picking && this.data.refining < 0;
      const point = e.changedTouches?.[0] || e.touches?.[0];
      const query = this.createSelectorQuery();
      let clientX = point?.clientX, clientY = point?.clientY;
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
        // 仅含 detail 的 tap 事件使用文档坐标，换算到当前视口。
        const pageX = point?.pageX ?? e.detail?.x, pageY = point?.pageY ?? e.detail?.y;
        if (!Number.isFinite(pageX) || !Number.isFinite(pageY)) return;
        query.selectViewport().scrollOffset(offset => {
          if (!offset) return;
          clientX = pageX - offset.scrollLeft;
          clientY = pageY - offset.scrollTop;
        });
      }
      this.pointRequest = query;
      query.select(".photo-plane").boundingClientRect(async rect => {
        if (!this.mounted || this.pointRequest !== query || !this.canPlace() || !rect?.width || !rect.height) return;
        const x = (clientX - rect.left) / rect.width;
        const y = (clientY - rect.top) / rect.height;
        if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
        if (preview && !this.data.quickPick) return;
        if (reading) {
          const { postId, mediaId } = this.data;
          const notes = this.matches;
          const groups = groupPhotoNotes(notes, this.layerMap);
          const filtered = notes.length !== this.allNotes.length && this.allNotes.some(n => n.regionId);
          const current = () => this.mounted && this.pointRequest === query && this.matches === notes && this.canPlace();
          try {
            const group = await resolveRegion(groups, this.layerMap, { x, y },
              path => api.request("/posts/" + postId + "/media/" + mediaId + path), filtered);
            if (!current()) return;
            if (group) this.showNote(group.notes[0]);
            else if (group === null) api.report(new Error(filtered ? "请清除筛选后重试，或从列表阅读留言" : "暂时无法确定该区域，请从列表阅读留言"));
            else this.compose({ x, y });
          } catch {
            if (current()) this.triggerEvent("unavailable");
          }
        } else if (this.data.refining >= 0 && this.data.draft) {
          this.segment(refinePoints(this.data.draft, { x, y }, this.data.refining));
        } else this.compose({ x, y });
      }).exec();
    },
    composeAtSelected() {
      if (this.data.selected && !this.data.draft && !this.data.picking) this.compose(this.data.selected);
    },
    composeAtThread(e) {
      const note = this.matches.find(n => n.id === Number(e.currentTarget.dataset.id));
      if (!note?.regionId || this.data.draft || this.data.picking || !this.canPlace()) return;
      this.compose(note);
      if (this.data.draft) wx.pageScrollTo({ scrollTop: 0, duration: 180 });
    },
    compose({ x, y, id, regionId = null, subject = "" }) {
      if (!this.canPlace() || ![x, y].every(v => Number.isFinite(v) && v >= 0 && v <= 1) || !api.login()) return;
      this.pointRequest = null;
      this.abortSegment();
      this.candidates = this.requestKey = null;
      this.steps = [];
      this.subjectEdited = !!this.data.draft && !!this.subjectEdited;
      // 已有留言直接沿用原物体或坐标。新选点在后台分割，正文可以同时编辑。
      const auto = !id && !regionId && this.data.photos[this.data.index].canSegment;
      const group = this.objects.get(regionId);
      const draft = { x, y, regionId };
      this.setData({ ...emptySelection, ...emptyRegion, draft, subject: this.subjectEdited ? this.data.subject : group?.subject || subject || "",
        draftGroup: group || null, points: promptPoints(draft), pulses: this.pulseAt({ x, y }), savedId: 0,
        picking: false, focusInput: !auto && !regionId, writeError: "" });
      if (auto) return this.segment();
    },
    inputConcept(e) {
      this.setData({ concept: e.detail.value });
    },
    inputSubject(e) {
      if (!this.data.draft || this.data.writeState || this.data.saving) return;
      this.subjectEdited = true;
      this.requestKey = null;
      this.setData({ subject: e.detail.value });
    },
    toggleCorrection(e) {
      if (!this.canPlace() || this.data.segmenting) return;
      this.pointRequest = null;
      const label = Number(e.currentTarget.dataset.label);
      this.setData({ refining: label === this.data.refining ? -1 : label, focusInput: false, segmentMessage: "" });
      if (this.data.refining >= 0) wx.pageScrollTo({ scrollTop: 0, duration: 160 });
    },
    undoRefinement() {
      if (!this.canPlace() || this.data.segmenting || this.data.expired || this.data.picking || !this.steps?.length) return;
      this.pointRequest = null;
      const step = this.steps.pop();
      this.candidates = step.candidates;
      this.requestKey = null;
      this.setData({ draft: step.draft, candidateIndex: step.index, candidateCount: this.candidates?.length || 0,
        candidateTiles: candidateTiles(this.candidates),
        draftGroup: this.objects.get(step.draft.regionId) || null, subject: this.subjectEdited ? this.data.subject : step.subject,
        points: promptPoints(step.draft), canUndo: !!this.steps.length, refining: -1, segmentMessage: "", writeError: "" });
    },
    abortSegment() {
      const request = this.segmentRequest;
      this.segmentRequest = null;
      request?.progress?.stop();
      request?.poll?.abort?.();
      request?.abort?.();
    },
    interruptSegment() {
      if (!this.data.segmenting) return;
      this.abortSegment();
      this.setData({ segmenting: false, segmentMessage: this.data.draft?.regionId
        ? "识别中断，已保留原选区。" : "识别已中断，请重新识别或选择「仅点选」。" });
    },
    cancelSegment() {
      if (!this.data.segmenting) return;
      this.abortSegment();
      this.setData({ segmenting: false, needsRegionChoice: false, segmentMessage: "" });
    },
    async segment(input) {
      if (!this.canPlace() || !this.data.draft || this.data.segmenting || !api.login()) return;
      const { postId, mediaId, userId, draft } = this.data;
      const token = wx.getStorageSync("moment-token");
      const concept = this.data.concept.trim();
      const points = Array.isArray(input) ? input : null;
      const request = this.segmentRequest = {};
      const current = () => this.segmentRequest === request && this.sameView(mediaId, token, userId)
        && this.data.postId === postId && !this.data.picking;
      // 初次识别只有选中轮廓或用户明确选择「仅点选」后才能保存。纠偏仍保留上次选区。
      this.setData({ segmenting: true, queueAhead: 0, needsRegionChoice: !draft.regionId, refining: -1, segmentMessage: "", writeError: "", focusInput: false });
      const path = "/posts/" + postId + "/media/" + mediaId + "/segments";
      request.poll = {};
      request.progress = followSegmentQueue(
        id => current() ? api.request(path + "/" + id, "GET", undefined, request.poll) : null,
        queueAhead => { if (current()) this.setData({ queueAhead }); },
      );
      try {
        const result = await api.request(path, "POST",
          { ...segmentPrompt(draft, concept, points), requestId: request.progress.requestId }, request);
        if (!current()) return;
        const choices = readCandidates(result);
        if (choices.length) {
          if (points) this.steps.push({ draft, subject: this.data.subject, candidates: this.candidates, index: this.data.candidateIndex });
          this.candidates = choices;
          const expired = this.data.expired;
          const index = expired ? this.candidates.findIndex(c => c.regionId === draft.regionId) : 0;
          this.setData({ candidateTiles: candidateTiles(this.candidates) });
          this.chooseRegion(Math.max(0, index), points);
          if (expired) this.setData({ segmentMessage: "已重新识别，请确认轮廓后再保存。" });
        } else this.setData({ segmentMessage: points || draft.points?.length ? "没有同时满足所有点的区域，已保留上次选区。" : "未找到对应物体，请换个名称再试，或选择「仅点选」。" });
      } catch (error) {
        if (!current()) return;
        if (error.statusCode === 404) this.triggerEvent("unavailable");
        else this.setData({ segmentMessage: segmentError(error, !!draft.regionId) });
      } finally {
        request.progress.stop();
        request.poll.abort?.();
        if (this.mounted && this.segmentRequest === request) {
          this.segmentRequest = null;
          this.setData({ segmenting: false, queueAhead: 0 });
        }
      }
    },
    candidateFailed(e) {
      const { index, id } = e.currentTarget.dataset;
      const tiles = this.data.candidateTiles;
      if (!this.mounted || !tiles[index]?.src || tiles[index].regionId !== id) return;
      this.setData(tiles.some((tile, i) => i !== Number(index) && tile.src)
        ? { [`candidateTiles[${index}].src`]: "" } : { candidateTiles: [] });
    },
    switchRegion(e) {
      const { candidateIndex, candidateTiles, segmenting, picking, expired } = this.data;
      if (!this.mounted || !this.canPlace() || segmenting || picking || expired || !this.candidates?.length) return;
      const { index, id } = e.currentTarget.dataset;
      // 纠偏或重新选点后，旧按钮的事件不能按相同序号切到另一组候选。
      if (candidateTiles.length) {
        if (!id || candidateTiles[index]?.regionId !== id) return;
        if (Number(index) !== candidateIndex) this.chooseRegion(Number(index));
      } else if (index === undefined) this.chooseRegion((candidateIndex + 1) % this.candidates.length);
    },
    restorePoint() {
      if (this.data.saving || this.data.segmenting || this.data.writeState) return;
      this.abortSegment();
      this.chooseRegion(-1);
    },
    chooseRegion(index, points) {
      // 识别期间无法提交当前草稿，但可删除别条留言。删除占用 saving 时仍需应用识别结果。
      if (!this.data.draft || this.data.writeState || (this.data.saving && !this.data.segmenting)) return;
      this.pointRequest = null;
      const { cutout, ...region } = this.candidates?.[index] || {};
      const draft = regionDraft(this.data.draft, region);
      this.requestKey = null;
      const group = this.objects.get(draft.regionId);
      if (index < 0) {
        this.steps = [];
        this.candidates = null;
      } else if (points || this.data.draft.points) draft.points = points || this.data.draft.points;
      this.setData({ draft, pulses: [], refining: -1, expired: false, needsRegionChoice: false, writeError: "", segmentMessage: "", ...(index < 0 ? { ...emptyRegion, subject: this.data.subject } :
        { candidateIndex: index, candidateCount: this.candidates.length, points: promptPoints(draft), canUndo: !!this.steps.length,
          draftGroup: group || null, subject: this.subjectEdited ? this.data.subject : group?.subject || this.data.concept.trim() }) });
    },
    blurInput() {
      this.setData({ focusInput: false });
    },
    input(e) {
      if (this.data.saving || this.data.writeState || !this.data.draft || this.data.body === e.detail.value) return;
      this.requestKey = null;
      this.setData({ body: e.detail.value, bodyLength: bodyLength(e.detail.value), writeError: "" });
    },
    async cancel() {
      if (this.data.saving || (this.data.writeState && !await this.confirmDiscard())) return;
      const picking = !!this.data.writeState && !!this.data.bounds;
      this.pointRequest = null;
      this.abortSegment();
      this.candidates = null;
      this.steps = [];
      this.forgetPending();
      this.requestKey = null;
      this.setData({ ...emptyDraft, pulses: [], picking });
    },
    async selectNote(e) {
      if (this.data.saving || this.confirmingMove) return;
      const { marker, locate, id } = e.currentTarget.dataset;
      const { markers, selected, bounds, draft } = this.data;
      const notes = this.matches;
      const hit = marker && markers.find(item => item.key === marker);
      const group = hit && cycleMarker(markers, hit, draft ? noteKey(draft) : selected?.key, bounds);
      const target = group ? (selected?.key === group.key ? selected.id : group.id) : Number(id);
      const note = notes.find(item => item.id === target);
      if (!note) return;
      if (draft) {
        if (!this.canPlace()) return;
        const view = this.currentView;
        this.confirmingMove = true;
        try {
          const result = await wx.showModal({
            title: "移动留言草稿？", confirmText: "移动", cancelText: "保留原位",
            content: "移到第 " + note.number + " 条留言的" + (note.regionId ? "区域" : "位置") + "，已输入的文字会保留。",
          });
          if (!result.confirm || !this.mounted || view !== this.currentView || draft !== this.data.draft ||
              !this.canPlace() || !this.matches.some(item => item.id === target)) return;
          this.compose(note);
        } catch {
          return;
        } finally {
          this.confirmingMove = false;
        }
      } else this.showNote(note);
      if (locate) wx.pageScrollTo({ scrollTop: 0, duration: 180 });
    },
    showNote(selected) {
      if (!selected || this.data.draft) return;
      this.pointRequest = null;
      const selection = this.selection(this.matches, selected.id);
      const page = this.pageRows(this.data.notePage, selection.folded, selected.id);
      const changed = page.notePage !== this.data.notePage || selection.folded !== this.data.folded;
      this.setData({ ...selection, ...(changed ? page : {}), pulses: this.pulseAt(selected), savedId: 0, picking: false, focusInput: false });
    },
    toggleMarkers() {
      this.setData({ markersVisible: !this.data.markersVisible, pulses: [] });
    },
    stepNote(e) {
      const { selectedPosition } = this.data;
      const notes = this.matches;
      if (!notes.length || this.data.picking || this.data.draft) return;
      const step = Number(e.currentTarget.dataset.step);
      const next = selectedPosition ? (selectedPosition - 1 + step + notes.length) % notes.length : (step > 0 ? 0 : notes.length - 1);
      this.showNote(notes[next]);
    },
    async save() {
      if (this.data.saving || this.data.segmenting || this.data.needsRegionChoice || this.data.loading || this.data.error || this.data.expired || this.data.writeState === "ended" || !this.data.postId || !this.data.draft || !api.login()) return;
      const body = this.data.body.trim();
      if (!body || bodyLength(body) > 500) return api.report(new Error("请填写 1-500 字内容"));
      const id = this.data.mediaId;
      const session = wx.getStorageSync("moment-token");
      const userId = this.data.userId;
      const scope = writeScope(this.data);
      if (!scope || scope !== this.currentView) return;
      if (!this.requestKey) this.requestKey = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
      const command = { requestId: this.requestKey, draft: this.data.draft, subject: this.data.subject, concept: this.data.concept, body: this.data.body };
      pendingWrites.set(scope, command);
      this.activeWrite = command;
      this.pointRequest = null;
      this.setData({ saving: true, refining: -1, focusInput: false, writeError: "", segmentMessage: "" });
      try {
        const { x, y, regionId } = this.data.draft;
        const saved = await api.request("/posts/" + this.data.postId + "/comments", "POST", {
          body, mediaId: id, x, y, regionId: regionId || null, subject: regionId ? this.data.subject.trim() : undefined, requestId: this.requestKey,
        });
        if (this.activeWrite !== command || !this.sameView(id, session, userId)) return;
        if (!Number.isSafeInteger(saved?.id) || saved.id < 1) {
          this.setData(unconfirmed);
          return;
        }
        if (pendingWrites.get(scope) === command) pendingWrites.delete(scope);
        this.requestKey = null;
        this.pendingFocus = saved.id;
        this.steps = [];
        this.candidates = null;
        this.setData({ ...emptyDraft, ...emptySelection, pulses: [], savedId: this.pendingFocus });
        this.triggerEvent("changed");
        await this.readNotes();
      } catch (error) {
        if (this.activeWrite === command && this.sameView(id, session, userId)) {
          if (error.transportFailure || error.statusCode == null || error.statusCode >= 500)
            this.setData(unconfirmed);
          else if (error.statusCode === 404) this.triggerEvent("unavailable");
          else {
            if (pendingWrites.get(scope) === command) pendingWrites.delete(scope);
            this.setData({ writeState: error.statusCode === 409 ? "ended" : "", writeError: error.message,
              expired: error.statusCode === 422 && !!command.draft.regionId });
          }
        }
      } finally {
        if (this.mounted && this.activeWrite === command) this.setData({ saving: false });
      }
    },
    sameView(id, session, userId) {
      const token = wx.getStorageSync("moment-token");
      // 详情切至后台会暂时清空 postId，原服务返回的保存回执仍需处理。
      return this.mounted && this.account === accountScope(userId) && this.data.mediaId === id && this.data.userId === userId &&
        (token === session || (token && userId && wx.getStorageSync("moment-user")?.id === userId));
    },
    async remove(e) {
      if (this.data.saving || this.currentView !== viewScope(this.data) || !api.login()) return;
      const note = this.data.notes.find(item => item.id === Number(e.currentTarget.dataset.id));
      if (!note || (note.user_id !== this.data.userId && this.data.role !== "ADMIN")) return;
      const id = this.data.mediaId;
      const session = wx.getStorageSync("moment-token");
      const userId = this.data.userId;
      const command = {};
      this.activeWrite = command;
      this.setData({ saving: true });
      try {
        await api.request("/comments/" + note.id, "DELETE");
        if (this.activeWrite !== command || !this.sameView(id, session, userId)) return;
        // 仅丢弃尚未返回的留言列表。仍在加载的图层只用于更新删除后保留的留言。
        if (this.data.loading) this.read++;
        this.setNotes(this.allNotes.filter(item => item.id !== note.id));
        this.setData({ loading: false });
        this.updateList();
        this.triggerEvent("changed");
      } catch (error) {
        if (this.activeWrite === command && this.sameView(id, session, userId)) {
          api.report(error);
          await this.readNotes();
        }
      } finally {
        if (this.mounted && this.activeWrite === command) this.setData({ saving: false });
      }
    },
  },
});
