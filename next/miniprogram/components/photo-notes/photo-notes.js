const api = require("../../api");
const { selectPhotoNotes, groupPhotoNotes } = require("../../photo-note-list");

const emptyDraft = { draft: null, body: "", bodyLength: 0, picking: false, focusInput: false, writeState: "", writeError: "" };
const bodyLength = value => Array.from(value.trim().normalize("NFKC")).length;
// 系统返回会销毁页面和组件。只在小程序进程内保留已经发出、尚待确认的留言。
const pendingWrites = new Map();
const unconfirmed = { writeState: "unconfirmed", writeError: "尚未收到保存结果，请重新确认。" };
const emptyFilters = { query: "", mine: false, oldest: false };
const emptySelection = { selected: null, selectedId: 0, selectedNumber: 0, selectedPosition: 0, pointMembers: [] };
function selectionIn(notes, id) {
  const index = notes.findIndex(note => note.id === id);
  const selected = notes[index];
  if (!selected) return emptySelection;
  const pointMembers = notes.filter(note => note.x === selected.x && note.y === selected.y)
    .map(({ id, number }) => ({ id, number }));
  return { selected, selectedId: id, selectedNumber: selected.number, selectedPosition: index + 1, pointMembers };
}
function writeScope(postId, mediaId, userId) {
  if (postId && mediaId && userId && wx.getStorageSync("moment-token") && wx.getStorageSync("moment-user")?.id === userId)
    return [userId, postId, mediaId].join("/");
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
    photos: [], index: 0, notes: [], markers: [], totalNotes: 0, markersVisible: false,
    ...emptyFilters, ...emptySelection,
    ...emptyDraft, bounds: null, loading: false, saving: false,
    error: "", imageError: false,
    pulses: [], savedId: 0,
  },
  observers: {
    "postId, mediaId, media, userId, focusId": function () {
      if (this.mounted) this.showPhoto();
    },
    "pulses, bounds": function (pulses, bounds) {
      clearTimeout(this.pulseTimer);
      if (!pulses.length || !bounds || !this.mounted) return;
      const key = pulses[0].key;
      this.pulseTimer = setTimeout(() => {
        if (this.mounted && this.data.pulses[0]?.key === key) this.setData({ pulses: [] });
      }, 1500);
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
      clearTimeout(this.pulseTimer);
      if (this.backAlertEnabled) wx.disableAlertBeforeUnload?.({});
    },
  },
  methods: {
    showPhoto() {
      const photos = this.data.media.filter(photo => photo.type === "image");
      const index = photos.findIndex(photo => photo.id === this.data.mediaId);
      if (index < 0) {
        // 详情重新确认可见期间，移除旧图片和留言，只在组件实例内保存未发出的草稿。
        this.read = (this.read || 0) + 1;
        this.naturalSize = null;
        this.pointRequest = null;
        this.allNotes = [];
        this.setData({ photos: [], notes: [], markers: [], totalNotes: 0, selected: null, pointMembers: [], pulses: [], savedId: 0, bounds: null, picking: false, focusInput: false, loading: false, error: "" });
        return;
      }
      const view = [this.data.postId, this.data.mediaId, this.data.userId].join("/");
      const changedPhoto = this.currentView !== view;
      const changedFocus = this.lastFocus !== this.data.focusId;
      this.lastFocus = this.data.focusId;
      if (changedPhoto || changedFocus) this.pendingFocus = this.data.focusId || 0;
      if (this.currentView === view && this.data.photos[this.data.index]?.url === photos[index].url) {
        this.setData({ photos, index });
        if (changedFocus && this.pendingFocus) return this.readNotes();
        return;
      }
      const reader = [this.data.postId, this.data.userId].join("/");
      const markersVisible = this.reader === reader && this.data.markersVisible;
      this.reader = reader;
      this.currentView = view;
      this.naturalSize = null;
      this.pointRequest = null;
      this.allNotes = [];
      if (changedPhoto) {
        this.requestKey = null;
        this.activeWrite = null;
      }
      this.setData({
        photos, index, notes: [], markers: [], totalNotes: 0, selected: null, pointMembers: [], pulses: [], savedId: 0, bounds: null, imageError: false, loading: true, error: "",
        ...(changedPhoto ? { ...emptyDraft, ...emptyFilters, ...emptySelection, selectedId: this.pendingFocus, saving: false, markersVisible } : {}),
      });
      return this.readNotes();
    },
    async readNotes() {
      if (!this.data.postId || !this.data.media.length || !this.data.photos.length) return;
      const id = this.data.mediaId;
      const postId = this.data.postId;
      const token = wx.getStorageSync("moment-token");
      const scope = writeScope(postId, id, this.data.userId);
      const read = (this.read || 0) + 1;
      this.read = read;
      const current = () => this.mounted && this.read === read && this.data.postId === postId &&
        this.data.mediaId === id && wx.getStorageSync("moment-token") === token;
      this.setData({ loading: true, error: "" });
      try {
        const notes = await api.request("/posts/" + postId + "/media/" + id + "/notes");
        if (!current()) return;
        this.allNotes = notes;
        this.updateList({}, this.pendingFocus);
        this.pendingFocus = 0;
        const pending = pendingWrites.get(scope);
        if (pending && !this.data.saving && this.requestKey !== pending.requestId) {
          this.requestKey = pending.requestId;
          this.setData({ ...unconfirmed, draft: pending.draft, body: pending.body, bodyLength: bodyLength(pending.body), picking: false, focusInput: false });
        }
        const sourceId = this.data.focusId;
        if (sourceId && !notes.some(note => note.id === sourceId))
          this.triggerEvent("sourcemissing", { id: sourceId });
      } catch (e) {
        if (!current()) return;
        this.allNotes = [];
        this.setData({ notes: [], markers: [], totalNotes: 0, selected: null, pointMembers: [], pulses: [], picking: false, focusInput: false, error: e.message });
        if (e.statusCode === 404) this.triggerEvent("unavailable");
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
    updateList(changes = {}, revealId = 0) {
      const all = this.allNotes || [];
      const { query, mine, oldest, userId } = this.data;
      const options = { query, mine, oldest, userId, ...changes };
      const focus = revealId && all.find(note => note.id === revealId);
      if (focus) {
        if (options.mine && focus.user_id !== userId) options.mine = false;
        if (options.query && !selectPhotoNotes(all, { query: options.query }).some(note => note.id === revealId)) options.query = "";
      }
      const notes = selectPhotoNotes(all, options);
      const markers = groupPhotoNotes(notes).map(({ x, y, notes: members }) => {
        const { id, number, author } = members[0];
        return { x, y, id, number, author, count: members.length };
      });
      this.setData({ query: options.query, mine: options.mine, oldest: options.oldest, notes, markers, totalNotes: all.length,
        ...selectionIn(notes, revealId || this.data.selectedId),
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
      this.setData({ imageError: false });
      this.measure();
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
      const scope = writeScope(this.data.postId, this.data.mediaId, this.data.userId);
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
      return !!this.data.bounds && !this.data.loading && !this.data.saving && !this.data.error && !this.data.writeState;
    },
    togglePicking() {
      if (!this.canPlace() || !api.login()) return;
      this.pointRequest = null;
      this.setData({ picking: !this.data.picking, focusInput: false, pulses: [], savedId: 0 });
    },
    tapPhoto(e) {
      if (this.data.picking) this.startNote(e);
    },
    startNote(e) {
      if (!this.canPlace()) return;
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
      query.select(".photo-surface").boundingClientRect(rect => {
        if (!this.mounted || this.pointRequest !== query || !this.canPlace() || !rect?.width || !rect.height) return;
        const x = (clientX - rect.left) / rect.width;
        const y = (clientY - rect.top) / rect.height;
        this.compose({ x, y });
      }).exec();
    },
    composeAtSelected() {
      if (this.data.selected && !this.data.draft && !this.data.picking) this.compose(this.data.selected);
    },
    compose({ x, y }) {
      if (!this.canPlace() || ![x, y].every(v => Number.isFinite(v) && v >= 0 && v <= 1) || !api.login()) return;
      this.pointRequest = null;
      if (this.data.draft?.x !== x || this.data.draft?.y !== y) this.requestKey = null;
      this.setData({ ...emptySelection, draft: { x, y }, pulses: this.pulseAt({ x, y }), savedId: 0, picking: false, focusInput: true, writeError: "" });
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
      this.forgetPending();
      this.requestKey = null;
      this.setData({ ...emptyDraft, pulses: [], picking });
    },
    selectNote(e) {
      if (this.data.saving) return;
      const id = Number(e.currentTarget.dataset.id);
      this.showNote(this.data.notes.find(note => note.id === id));
      if (e.currentTarget.dataset.locate) wx.pageScrollTo({ scrollTop: 0, duration: 180 });
    },
    showNote(selected) {
      if (!selected) return;
      this.pointRequest = null;
      this.setData({ ...selectionIn(this.data.notes, selected.id), pulses: this.pulseAt(selected), savedId: 0, picking: false, focusInput: false });
    },
    toggleMarkers() {
      this.setData({ markersVisible: !this.data.markersVisible, pulses: [] });
    },
    stepNote(e) {
      const { notes, selectedPosition } = this.data;
      if (!notes.length || this.data.picking || this.data.draft) return;
      const step = Number(e.currentTarget.dataset.step);
      const next = selectedPosition ? (selectedPosition - 1 + step + notes.length) % notes.length : (step > 0 ? 0 : notes.length - 1);
      this.showNote(notes[next]);
    },
    async save() {
      if (this.data.saving || this.data.loading || this.data.error || this.data.writeState === "ended" || !this.data.postId || !this.data.draft || !api.login()) return;
      const body = this.data.body.trim();
      if (!body || bodyLength(body) > 500) return api.report(new Error("请填写 1-500 字内容"));
      const id = this.data.mediaId;
      const session = wx.getStorageSync("moment-token");
      const userId = this.data.userId;
      const scope = writeScope(this.data.postId, id, userId);
      if (!scope) return;
      if (!this.requestKey) this.requestKey = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
      const command = { requestId: this.requestKey, draft: this.data.draft, body: this.data.body };
      pendingWrites.set(scope, command);
      this.activeWrite = command;
      this.setData({ saving: true, focusInput: false, writeError: "" });
      try {
        const saved = await api.request("/posts/" + this.data.postId + "/comments", "POST", {
          body, mediaId: id, ...this.data.draft, requestId: this.requestKey,
        });
        if (this.activeWrite !== command || !this.sameView(id, session, userId)) return;
        if (pendingWrites.get(scope) === command) pendingWrites.delete(scope);
        this.requestKey = null;
        this.pendingFocus = saved?.id || 0;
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
            this.setData({ writeState: error.statusCode === 409 ? "ended" : "", writeError: error.message });
          }
        }
      } finally {
        if (this.mounted && this.activeWrite === command) this.setData({ saving: false });
      }
    },
    sameView(id, session, userId) {
      const token = wx.getStorageSync("moment-token");
      return this.mounted && this.data.mediaId === id && this.data.userId === userId &&
        (token === session || (token && userId && wx.getStorageSync("moment-user")?.id === userId));
    },
    async remove(e) {
      if (this.data.saving || !api.login()) return;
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
        // 删除完成前启动的读取可能仍含旧标记。
        this.read++;
        this.allNotes = this.allNotes.filter(item => item.id !== note.id);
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
