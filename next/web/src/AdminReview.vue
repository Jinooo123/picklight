<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
const props = defineProps({ kind: String, api: Function, token: String });
const emit = defineEmits(['changed']);
const rows = ref([]), total = ref(0), page = ref(1), q = ref(''), status = ref('');
const loading = ref(false), error = ref(''), selected = ref(null), saving = ref(false), reason = ref('');
const detailLoading = ref(false), detailError = ref('');
const labels = { ACTIVE: '正常', DISABLED: '已禁用', DELETED: '已删除', PUBLISHED: '已发布', HIDDEN: '已下架', DELETE_COMMENT: '删除评论' };
const size = 12;
let version = 0, detailVersion = 0;
const time = value => new Date(value).toLocaleString('zh-CN');
async function load(reset = false) {
  if (reset) page.value = 1;
  const current = ++version;
  loading.value = true; error.value = '';
  try {
    const params = new URLSearchParams({ page: page.value, pageSize: size, q: q.value, status: status.value });
    const data = await props.api('/admin/' + props.kind + '?' + params);
    if (current !== version) return;
    total.value = data.total;
    const last = Math.max(1, Math.ceil(data.total / size));
    if (page.value > last) { page.value = last; return await load(); }
    rows.value = data.items;
  } catch (e) { if (current === version) error.value = e.message; }
  finally { if (current === version) loading.value = false; }
}
function close() { ++detailVersion; selected.value = null; reason.value = ''; detailError.value = ''; }
async function review(id) {
  const current = ++detailVersion;
  selected.value = { id }; detailLoading.value = true; detailError.value = ''; reason.value = '';
  try {
    const data = await props.api('/admin/posts/' + id);
    if (current === detailVersion) selected.value = data;
  } catch (e) { if (current === detailVersion) detailError.value = e.message; }
  finally { if (current === detailVersion) detailLoading.value = false; }
}
async function moderate(row, nextStatus) {
  if (saving.value) return;
  if (nextStatus === 'HIDDEN' && !reason.value.trim()) { detailError.value = '请填写下架原因'; return; }
  if (!confirm('确认' + (labels[nextStatus] || nextStatus) + ' #' + row.id + '？')) return;
  saving.value = true; error.value = ''; detailError.value = '';
  try {
    await props.api('/admin/' + props.kind + '/' + row.id, { method: 'PATCH', body: { status: nextStatus, reason: reason.value } });
    await load();
    if (selected.value?.id === row.id) await review(row.id);
    emit('changed');
  } catch (e) { error.value = e.message; detailError.value = e.message; }
  finally { saving.value = false; }
}
async function removeComment(comment) {
  if (saving.value || !confirm('删除这条评论？')) return;
  const id = selected.value.id;
  saving.value = true;
  try {
    await props.api('/admin/comments/' + comment.id, { method: 'DELETE' });
    await review(id); await load(); emit('changed');
  } catch (e) { detailError.value = e.message; }
  finally { saving.value = false; }
}
const mediaUrl = m => '/api/admin/posts/' + selected.value.id + '/media/' + m.id + '?token=' + encodeURIComponent(props.token);
function visibility() {
  close(); rows.value = []; ++version;
  if (!document.hidden) void load();
}
function keyboard(e) { if (e.key === 'Escape') close(); }
watch(() => props.kind, () => { close(); rows.value = []; q.value = ''; status.value = ''; void load(true); }, { immediate: true });
onMounted(() => { document.addEventListener('visibilitychange', visibility); window.addEventListener('keydown', keyboard); });
onBeforeUnmount(() => { ++version; ++detailVersion; document.removeEventListener('visibilitychange', visibility); window.removeEventListener('keydown', keyboard); });
</script>
<template>
  <section class="table-box">
    <form class="search" @submit.prevent="load(true)">
      <input v-model="q" aria-label="管理关键词" placeholder="按账号、作者或内容查询" />
      <select v-model="status" aria-label="状态筛选" @change="load(true)">
        <option value="">全部状态</option>
        <option v-for="s in (kind === 'users' ? ['ACTIVE','DISABLED','DELETED'] : ['PUBLISHED','HIDDEN','DELETED'])" :key="s" :value="s">{{ labels[s] }}</option>
      </select><button>查询</button>
    </form>
    <p class="tip">共 {{ total }} 条 · 第 {{ page }} / {{ Math.max(1, Math.ceil(total / size)) }} 页</p>
    <p v-if="error" class="error" role="alert">{{ error }} <button @click="load()">重试</button></p>
    <p v-if="loading" role="status">正在读取…</p>
    <div v-else class="table-scroll"><table>
      <thead><tr><th>ID</th><th>{{ kind === 'users' ? '账号 / 昵称' : '标题 / 作者' }}</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
      <tbody><tr v-for="row in rows" :key="row.id">
        <td>#{{ row.id }}</td><td><b>{{ row.sealed ? '封存中的时光胶囊' : row.title || row.username || '时光胶囊' }}</b><small>{{ row.author || row.nickname }}</small></td>
        <td>{{ labels[row.status] }}</td><td>{{ time(row.created_at || row.createdAt) }}</td>
        <td class="review-actions">
          <button v-if="kind === 'posts'" @click="review(row.id)">审核详情</button>
          <template v-else-if="row.role !== 'ADMIN' && row.status !== 'DELETED'">
            <button :disabled="saving" @click="moderate(row, row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE')">{{ row.status === 'ACTIVE' ? '禁用' : '恢复' }}</button>
            <button class="danger" :disabled="saving" @click="moderate(row, 'DELETED')">删除</button>
          </template><span v-else-if="row.role === 'ADMIN'">受保护</span>
        </td></tr><tr v-if="!rows.length"><td colspan="5">暂无匹配记录</td></tr></tbody>
    </table></div>
    <div class="review-pagination"><button :disabled="loading || page <= 1" @click="page--; load()">上一页</button><button :disabled="loading || page * size >= total" @click="page++; load()">下一页</button></div>
  </section>
  <aside v-if="selected" class="review-panel" aria-label="作品审核详情">
    <header><h2>作品 #{{ selected.id }}</h2><button @click="close()">关闭详情</button></header>
    <p v-if="detailLoading">正在读取详情…</p>
    <p v-if="detailError" class="error" role="alert">{{ detailError }}</p>
    <template v-if="!detailLoading && selected.status">
      <p>{{ selected.author }} · {{ labels[selected.status] }}</p>
      <p v-if="selected.sealed || (selected.isCapsule && selected.status !== 'PUBLISHED')" class="notice">时光胶囊内容受保护，{{ time(selected.unlockAt) }} 开启；下架或删除不会因到期自动恢复。</p>
      <template v-else>
        <h3>{{ selected.title }}</h3><p class="review-body">{{ selected.body }}</p>
        <div class="review-media" v-for="m in selected.media" :key="m.id"><a v-if="m.type === 'image'" :href="mediaUrl(m)" target="_blank" rel="noopener"><img :src="mediaUrl(m)" alt="审核原图" /></a><video v-else :src="mediaUrl(m)" controls /></div>
        <h3>评论（{{ selected.comments?.length || 0 }}）</h3>
        <div v-for="c in selected.comments" :key="c.id" class="review-comment"><b>{{ c.author }} · #{{ c.id }}</b><p>{{ c.body }}</p><small v-if="c.mediaId">图片 #{{ c.mediaId }} · 坐标 {{ c.x }}, {{ c.y }}</small><button class="danger" :disabled="saving" @click="removeComment(c)">删除此评论</button></div>
      </template>
      <div v-if="selected.status !== 'DELETED'" class="review-controls">
        <label v-if="selected.status === 'PUBLISHED'">下架原因<textarea v-model="reason" maxlength="500" placeholder="说明处理原因，最多500字" /></label>
        <button :disabled="saving" @click="moderate(selected, selected.status === 'PUBLISHED' ? 'HIDDEN' : 'PUBLISHED')">{{ selected.status === 'PUBLISHED' ? '下架作品' : '恢复作品' }}</button>
        <button class="danger" :disabled="saving" @click="moderate(selected, 'DELETED')">逻辑删除作品</button>
      </div>
      <h3>处理历史</h3><p v-if="!selected.history?.length">尚无处理记录</p>
      <div v-for="entry in selected.history" :key="entry.id" class="review-history">{{ entry.admin }} · {{ time(entry.created_at) }} · {{ labels[entry.action] || entry.action }}<p>{{ entry.reason }}</p></div>
    </template>
  </aside>
</template>
<style scoped>
.search { display:flex; gap:12px; flex-wrap:wrap; } .search input { flex:1; min-width:180px; } .search select { padding:8px; color:inherit; background:transparent; border:1px solid #7775; border-radius:8px; }
.review-actions button { margin:3px; } .review-pagination { display:flex; gap:12px; justify-content:flex-end; margin-top:16px; }
.review-panel { position:fixed; inset:80px 20px 20px auto; width:min(680px,calc(100vw - 40px)); padding:28px; background:#faf8f5; color:#202431; border:1px solid #ddd; box-shadow:0 16px 60px #0007; z-index:60; overflow:auto; border-radius:16px; }
.review-panel header { display:flex; justify-content:space-between; align-items:center; gap:16px; margin-bottom:16px; } .review-panel h3 { margin:24px 0 12px; } .review-panel p { line-height:1.8; overflow-wrap:anywhere; } .review-body { white-space:pre-wrap; }
.review-media img,.review-media video { display:block; max-width:100%; max-height:420px; margin:12px auto; } .review-comment,.review-history { padding:14px 0; border-bottom:1px solid #ddd; } .review-comment button { display:block; margin-top:8px; }
.review-controls { display:flex; flex-wrap:wrap; gap:12px; margin-top:24px; } .review-controls label { width:100%; } .review-controls textarea { display:block; width:100%; min-height:90px; padding:12px; margin-top:8px; background:white; border:1px solid #ccc; border-radius:8px; color:inherit; }
.review-panel button { background:#eee8e2; color:#24242d; padding:8px 13px; border-radius:8px; } .review-panel .danger { color:#a52f13; } small { display:block; }
</style>
