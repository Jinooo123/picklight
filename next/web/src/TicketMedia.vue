<script setup>
import { ref, watch } from "vue";

// 票据只随预览组件存在，不写入媒体对象、草稿或本地存储。
const props = defineProps({ api: Function, endpoint: String, video: Boolean, link: Boolean, label: String });
const src = ref("");
const error = ref("");
const retry = ref(0);
let expires = 0;

watch([() => props.endpoint, retry], async ([endpoint], _, onCleanup) => {
  const controller = new AbortController();
  let timer;
  onCleanup(() => {
    clearTimeout(timer);
    controller.abort();
  });
  src.value = "";
  error.value = "";
  try {
    const ticket = await props.api(endpoint, { method: "POST", signal: controller.signal });
    if (controller.signal.aborted) return;
    src.value = ticket.url;
    expires = Math.max(Date.now() + 30000, Date.parse(ticket.expiresAt));
    // 后台原图可在新标签页打开。提前刷新链接，不打断正在播放的视频。
    if (props.link && !props.video)
      timer = setTimeout(() => retry.value++, Math.max(60000, expires - Date.now() - 30000));
  } catch (e) {
    if (!controller.signal.aborted) error.value = e.message;
  }
}, { immediate: true });

function failed() {
  if (Date.now() >= expires) retry.value++;
  else error.value = props.video ? "无法播放，请检查视频编码" : "图片加载失败";
}
</script>

<template>
  <span v-if="error" class="ticket-state" role="alert">
    {{ error }} <button type="button" @click="retry++">重新加载</button>
  </span>
  <span v-else-if="!src" class="ticket-state" role="status">正在加载…</span>
  <video v-else-if="video" controls playsinline preload="metadata" :src="src" :aria-label="label" @error="failed" />
  <a v-else-if="link" :href="src" target="_blank" rel="noopener noreferrer">
    <img :src="src" :alt="label" @error="failed" />
  </a>
  <img v-else :src="src" :alt="label" @error="failed" />
</template>

<style scoped>
.ticket-state { display: grid; gap: 4px; align-content: center; min-height: 80px; height: 100%; padding: 8px; color: #6c574e; font-size: 12px; text-align: center; }
.ticket-state button { color: #a73f20; text-decoration: underline; }
</style>
