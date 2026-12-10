const ACTIVE_UPLOAD_STATUSES = new Set(["pending", "uploading"]);
const BLOCKING_UPLOAD_STATUSES = new Set(["failed", "cancelled"]);

function prepareMediaSubmission(queue) {
  const items = queue.snapshot();
  if (items.some(item => item.status === "missing")) {
    return { ok: false, message: "本地附件已失效，请移除后重新选择图片或视频", mediaIds: [] };
  }
  if (items.some((item) => ACTIVE_UPLOAD_STATUSES.has(item.status))) {
    return { ok: false, message: "请等待上传完成", mediaIds: [] };
  }
  if (items.some((item) => BLOCKING_UPLOAD_STATUSES.has(item.status))) {
    return { ok: false, message: "存在上传失败或已取消的附件，请重试或移除", mediaIds: [] };
  }
  if (items.some((item) => item.status !== "uploaded" || !Number.isInteger(item.id))) {
    return { ok: false, message: "附件状态异常，请移除后重新选择", mediaIds: [] };
  }
  const mediaIds = queue.mediaIds();
  if (new Set(mediaIds).size !== mediaIds.length || mediaIds.length !== items.length) {
    return { ok: false, message: "附件数据异常，请移除后重新选择", mediaIds: [] };
  }
  return { ok: true, message: "", mediaIds };
}

function buildPostPayload(data, queue) {
  const prepared = prepareMediaSubmission(queue);
  if (!prepared.ok) return prepared;
  return {
    ...prepared,
    payload: {
      title: data.title,
      body: data.body,
      tags: String(data.tags || "").split(/[,，\s]+/).filter(Boolean),
      topicId: data.topicId,
      mediaIds: prepared.mediaIds,
    },
  };
}

module.exports = { prepareMediaSubmission, buildPostPayload };
