const a = require("../../api");
const NO_TOPIC = { id: null, title: "自由记录" };
function emptyDraft() {
  return {
    capsule: false,
    unlockDate: "",
    unlockTime: "",
    title: "",
    body: "",
    tags: "",
    topics: [NO_TOPIC],
    topicId: null,
    topicIndex: 0,
    media: [],
    busy: false,
    uploading: false,
    error: "",
    id: null,
    checkingEdit: false,
    editCheckError: "",
    published: false,
    canDiscardSubmission: false,
  };
}

module.exports = function editor(topicForm = false) {
  return {
    data: { ...emptyDraft(), topicForm, topicTitle: "" },
    onLoad(options) {
      if (topicForm) {
        this.fixedTopicId = Number(options?.topicId);
        this.enteringTopicForm = true;
      }
    },
    onRouteDone() {
      if (!this.enteringTopicForm) return;
      this.enteringTopicForm = false;
      // 进场动画结束后再返回，避免微信接受 navigateBack 却仍停留在表单。
      if (this.data.published) this.returnToTopic();
    },
    syncSession() {
      const token = wx.getStorageSync("moment-token") || "";
      if (!this.draft || this.draft.token !== token) {
        const userId = token && wx.getStorageSync("moment-user")?.id;
        const sameUser = !!userId && userId === this.draft?.userId;
        if (this.draft?.token) {
          if (sameUser) {
            this.setData({ media: this.data.media.map(a.media), busy: false, uploading: false, error: "" });
          } else {
            this.setData(emptyDraft());
          }
        }
        this.draft = { token, userId, createAttempt: sameUser ? this.draft.createAttempt : null };
      }
      return this.draft;
    },
    currentDraft(draft) {
      return !this.unloaded && this.draft === draft && draft.token === wx.getStorageSync("moment-token");
    },
    onUnload() {
      this.unloaded = true;
    },
    onHide() {
      if (!this.data.id) return;
      this.editCheckVersion = (this.editCheckVersion || 0) + 1;
      this.setData({ checkingEdit: true, editCheckError: "" });
    },
    async verifyEdit(draft) {
      const id = this.data.id;
      const version = (this.editCheckVersion || 0) + 1;
      this.editCheckVersion = version;
      const current = () => this.editCheckVersion === version && this.data.id === id && this.currentDraft(draft);
      this.setData({ checkingEdit: true, editCheckError: "" });
      try {
        const post = await a.request("/posts/" + id);
        if (!current()) return false;
        if (post.sealed || post.user_id !== draft.userId) {
          this.discardEdit(post.sealed ? "时光胶囊开启后可编辑" : "无法编辑此片刻");
          return false;
        }
        const fields = this.loadEditContent ? {
          title: post.title, body: post.body, tags: post.tags.join("，"),
          media: a.post(post).media, topicId: post.topic_id,
        } : {};
        this.loadEditContent = false;
        this.setData({ ...fields, checkingEdit: false });
        return true;
      } catch (error) {
        if (!current()) return false;
        if ([401, 403, 404].includes(error.statusCode)) this.discardEdit(error.message);
        else this.setData({ editCheckError: error.message });
        return false;
      }
    },
    discardEdit(message) {
      this.loadEditContent = false;
      this.draft = { ...this.draft, createAttempt: null };
      this.setData({ ...emptyDraft(), error: message });
    },
    async onShow() {
      this.syncSession();
      const state = getApp().globalData;
      const edit = topicForm ? null : state.edit;
      if (!topicForm) state.edit = null;
      if (topicForm && (!Number.isSafeInteger(this.fixedTopicId) || this.fixedTopicId < 1)) {
        this.setData({ error: "话题不存在" });
        return;
      }
      if (!topicForm && !this.draft.token) return;
      if (edit) {
        // 新打开的编辑表单也不能接收上一份草稿的上传或保存回包。
        this.draft = { ...this.draft, createAttempt: null };
        this.loadEditContent = true;
        this.setData({ ...emptyDraft(), id: edit.id, checkingEdit: true });
      }
      const draft = this.draft;
      if (this.data.id && !(await this.verifyEdit(draft))) return;
      try {
        const options = await a.request("/topics");
        const topics = [NO_TOPIC, ...options];
        if (!this.currentDraft(draft)) return;
        const topicId = topicForm ? this.fixedTopicId : this.data.topicId;
        const index = topics.findIndex(t => t.id === topicId);
        if (topicForm && index < 0) {
          this.setData({ topicTitle: "", topicId: null });
          throw new Error("话题不存在");
        }
        this.setData({ topics, topicId, topicIndex: Math.max(0, index), topicTitle: topics[index]?.title || "", error: "" });
      } catch (e) {
        if (this.currentDraft(draft)) this.setData({ error: e.message });
      }
    },
    input(e) {
      this.setData({ [e.currentTarget.dataset.key]: e.detail.value });
    },
    setCapsule(e) {
      if (this.data.busy) return;
      const capsule = e.detail.value;
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const pad = n => String(n).padStart(2, "0");
      this.setData({
        capsule,
        unlockDate: this.data.unlockDate || [tomorrow.getFullYear(), pad(tomorrow.getMonth() + 1), pad(tomorrow.getDate())].join("-"),
        unlockTime: this.data.unlockTime || "09:00",
      });
    },
    topic(e) {
      if (topicForm || this.data.busy) return;
      const topicIndex = Number(e.detail.value);
      this.setData({ topicIndex, topicId: this.data.topics[topicIndex].id });
    },
    async choose() {
      const draft = this.syncSession();
      if (!a.login()) return;
      if (this.data.uploading || this.data.busy) return;
      this.setData({ uploading: true });
      try {
        const b = await wx.chooseMedia({
          count: Math.max(1, 9 - this.data.media.length),
          mediaType: ["image", "video"],
          sourceType: ["album", "camera"],
        });
        for (const f of b.tempFiles) {
          if (!this.currentDraft(draft)) return;
          if (this.data.media.length >= 9) throw Error("最多 9 个文件");
          const m = await a.upload(f.tempFilePath, draft.token);
          if (!this.currentDraft(draft)) return;
          this.setData({ media: this.data.media.concat(a.media(m)) });
        }
      } catch (e) {
        if (this.currentDraft(draft) && !String(e.errMsg || "").includes("cancel")) a.report(e);
      } finally {
        if (this.currentDraft(draft)) this.setData({ uploading: false });
      }
    },
    remove(e) {
      this.setData({
        media: this.data.media.filter(
          (_, i) => i !== Number(e.currentTarget.dataset.index),
        ),
      });
    },
    async discardSubmission() {
      const draft = this.draft;
      if (!draft?.createAttempt || this.data.id || this.data.busy || this.data.uploading || this.data.published) return;
      let answer;
      try {
        answer = await wx.showModal({
          title: "另写一条投稿？",
          content: "将清空本次表单。已经发布的作品会保留。",
          confirmText: "另写一条",
          cancelText: "保留草稿",
        });
      } catch {
        return;
      }
      if (!answer.confirm || !this.currentDraft(draft) || !draft.createAttempt || this.data.busy || this.data.uploading) return;
      const { topics, topicId, topicIndex } = this.data;
      this.draft = { ...draft, createAttempt: null };
      this.setData({ ...emptyDraft(), topics, ...(topicForm ? { topicId, topicIndex } : {}) });
    },
    async save() {
      const draft = this.syncSession();
      if (!a.login() || this.data.busy || this.data.uploading || this.data.published || this.data.checkingEdit) return;
      if (topicForm && (!this.data.topicTitle || this.data.topicId !== this.fixedTopicId)) {
        this.setData({ error: "请先重新加载话题" });
        return;
      }
      this.setData({ busy: true, error: "" });
      try {
        let unlockAt;
        if (this.data.capsule) {
          const [year, month, day] = this.data.unlockDate.split("-").map(Number);
          const [hour, minute] = this.data.unlockTime.split(":").map(Number);
          const opening = new Date(year, month - 1, day, hour, minute);
          if (!Number.isFinite(opening.getTime()) || opening.getDate() !== day || opening.getHours() !== hour)
            throw Error("请选择有效的本地开启时间");
          unlockAt = opening.toISOString();
        }
        const body = {
          title: topicForm && !this.data.title.trim() ? this.data.topicTitle : this.data.title,
          body: this.data.body,
          tags: this.data.tags.split(/[,，\s]+/).filter(Boolean),
          topicId: this.data.topicId,
          ...(unlockAt ? { unlockAt } : {}),
          mediaIds: this.data.media.map((m) => m.id),
        };
        if (this.data.id) {
          await a.request("/posts/" + this.data.id, "PUT", body);
        } else {
          const signature = JSON.stringify(body);
          if (!draft.createAttempt) {
            const { randomValues } = await wx.getRandomValues({ length: 16 });
            if (!this.currentDraft(draft)) return;
            draft.createAttempt = { id: new Uint32Array(randomValues).join("-"), signature, revision: 1 };
          } else if (draft.createAttempt.signature !== signature) {
            draft.createAttempt.signature = signature;
            draft.createAttempt.revision = (draft.createAttempt.revision ?? 1) + 1;
          }
          await a.request("/posts", "POST", {
            ...body, requestId: draft.createAttempt.id, requestRevision: draft.createAttempt.revision ?? 1,
          });
        }
        if (!this.currentDraft(draft)) return;
        draft.createAttempt = null;
        if (topicForm) {
          this.setData({ published: true, canDiscardSubmission: false });
          wx.showToast({ title: "回忆已添加" });
          if (!this.enteringTopicForm) this.returnToTopic();
          return;
        }
        this.setData({ ...emptyDraft(), topics: this.data.topics });
        wx.showToast({ title: "片刻已保存" });
        wx.switchTab({ url: "/pages/home/home" });
      } catch (e) {
        if (this.currentDraft(draft))
          this.setData({ error: e.message || "发布失败，请重试", canDiscardSubmission: !!draft.createAttempt });
      } finally {
        if (this.currentDraft(draft)) this.setData({ busy: false });
      }
    },
    returnToTopic() {
      const stack = getCurrentPages();
      if (stack[stack.length - 2]?.route === "pages/topic/topic") wx.navigateBack();
      else wx.redirectTo({ url: "/pages/topic/topic?id=" + this.fixedTopicId });
    },
  };
};
