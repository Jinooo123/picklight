<template>
  <el-drawer
    :model-value="modelValue"
    :size="760"
    :title="title"
    destroy-on-close
    @update:model-value="(value) => emit('update:modelValue', value)"
  >
    <div v-loading="loading" class="drawer">
      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />

      <template v-if="detail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="作品 ID">{{ detail.id }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="statusType(detail.status)" size="small">{{ statusText(detail.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="作者">
            {{ detail.authorName }}
            <span class="muted">（ID {{ detail.authorId }}）</span>
          </el-descriptions-item>
          <el-descriptions-item label="发布时间">{{ formatTime(detail.createdAt) }}</el-descriptions-item>
          <el-descriptions-item label="标签" :span="2">
            <el-tag v-for="tag in detail.tags" :key="tag" size="small" class="tag">{{ tag }}</el-tag>
            <span v-if="!detail.tags || !detail.tags.length" class="muted">无</span>
          </el-descriptions-item>
          <el-descriptions-item label="评分" :span="2">
            {{ detail.averageScore }} 分 · {{ detail.ratingCount }} 人评分
          </el-descriptions-item>
        </el-descriptions>

        <h4>正文</h4>
        <div class="body">{{ detail.body || '（无正文）' }}</div>

        <h4>媒体（{{ (detail.media || []).length }}）</h4>
        <div v-if="detail.media && detail.media.length" class="media">
          <template v-for="item in detail.media" :key="item.id">
            <el-image
              v-if="item.mediaType === 'IMAGE'"
              class="media__image"
              :src="item.url"
              :preview-src-list="imageUrls"
              :initial-index="imageIndex(item.id)"
              fit="cover"
              preview-teleported
            />
            <template v-else>
              <video
                v-if="item.url"
                class="media__video"
                :src="item.url"
                controls
                @error="markVideoBroken(item.id)"
              />
              <p v-if="!item.url || brokenVideos[item.id]" class="muted media__note">
                {{ item.url ? '该视频暂时无法播放，可继续审核正文与评论' : '演示视频：种子数据没有真实文件，真实上传后可播放' }}
              </p>
            </template>
          </template>
        </div>
        <p v-else class="muted">该作品没有媒体文件</p>

        <h4>评论（{{ detail.comments.length }}）</h4>
        <el-empty v-if="!detail.comments.length" description="暂无评论" :image-size="60" />
        <ul v-else class="comments">
          <li v-for="comment in detail.comments" :key="comment.id" class="comments__item">
            <div class="comments__head">
              <span class="comments__author">{{ comment.authorName }}</span>
              <span class="muted">{{ formatTime(comment.createdAt) }}</span>
              <el-button link type="danger" size="small" @click="onDeleteComment(comment)">删除</el-button>
            </div>
            <div class="comments__body">{{ comment.body }}</div>
          </li>
        </ul>

        <h4>处理历史</h4>
        <el-empty v-if="!detail.operations.length" description="暂无处理记录" :image-size="60" />
        <el-timeline v-else>
          <el-timeline-item
            v-for="op in detail.operations"
            :key="op.id"
            :timestamp="formatTime(op.createdAt)"
            :type="actionType(op.action)"
          >
            <div class="op__line">
              <el-tag size="small" :type="actionType(op.action)">{{ actionText(op.action) }}</el-tag>
              <span class="op__operator">{{ op.operator }}</span>
            </div>
            <div v-if="op.reason" class="op__reason">原因：{{ op.reason }}</div>
          </el-timeline-item>
        </el-timeline>
      </template>
    </div>

    <template #footer>
      <div class="footer">
        <span class="muted">下架会在小程序端立即隐藏，恢复后重新可见</span>
        <div class="footer__actions">
          <el-button :disabled="!detail || detail.status === 'PUBLISHED'" @click="onRestore">恢复</el-button>
          <el-button type="danger" plain :disabled="!detail || detail.status === 'DELETED'" @click="onDeletePost">
            逻辑删除
          </el-button>
          <el-button type="warning" :disabled="!detail || detail.status === 'HIDDEN'" @click="openHideDialog">
            {{
              !detail || detail.status !== 'HIDDEN' ? '下架' : '已下架'
            }}
          </el-button>
        </div>
      </div>
    </template>

    <el-dialog v-model="hideDialogVisible" title="下架作品" width="480px" append-to-body>
      <el-form label-width="80px">
        <el-form-item label="作品">
          <span>#{{ detail && detail.id }} · {{ detail && detail.body }}</span>
        </el-form-item>
        <el-form-item label="下架原因" required>
          <el-select
            v-model="hideReason"
            filterable
            allow-create
            default-first-option
            placeholder="选择或输入原因"
            style="width: 100%"
          >
            <el-option v-for="reason in REASONS" :key="reason" :label="reason" :value="reason" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="hideDialogVisible = false">取消</el-button>
        <el-button type="warning" :loading="submitting" @click="onHide">确认下架</el-button>
      </template>
    </el-dialog>
  </el-drawer>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { fetchPostDetail, removeComment, setPostStatus } from '../api/review'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  postId: { type: [Number, String], default: null }
})
const emit = defineEmits(['update:modelValue', 'changed'])

const REASONS = ['内容涉及他人隐私', '含违规或不良信息', '疑似广告推广', '涉嫌侵犯版权', '其他（请在下方填写）']

const detail = ref(null)
const loading = ref(false)
const error = ref('')
const submitting = ref(false)
const hideDialogVisible = ref(false)
const hideReason = ref('')
const brokenVideos = ref({})

function markVideoBroken(id) {
  brokenVideos.value = { ...brokenVideos.value, [id]: true }
}

const title = computed(() => (props.postId ? `作品审核 · #${props.postId}` : '作品审核'))
const imageUrls = computed(() =>
  (detail.value && detail.value.media ? detail.value.media : [])
    .filter((item) => item.mediaType === 'IMAGE')
    .map((item) => item.url)
)

function imageIndex(id) {
  const images = (detail.value && detail.value.media ? detail.value.media : []).filter(
    (item) => item.mediaType === 'IMAGE'
  )
  return Math.max(0, images.findIndex((item) => item.id === id))
}

const STATUS_TEXT = { PUBLISHED: '正常', HIDDEN: '已下架', DELETED: '已删除' }
const STATUS_TYPE = { PUBLISHED: 'success', HIDDEN: 'warning', DELETED: 'info' }
const ACTION_TEXT = { HIDE: '下架', RESTORE: '恢复', DELETE: '逻辑删除' }
const ACTION_TYPE = { HIDE: 'warning', RESTORE: 'success', DELETE: 'danger' }

const statusText = (status) => STATUS_TEXT[status] || status
const statusType = (status) => STATUS_TYPE[status] || 'info'
const actionText = (action) => ACTION_TEXT[action] || action
const actionType = (action) => ACTION_TYPE[action] || 'primary'

function formatTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', { hour12: false })
}

async function load() {
  if (!props.postId) return
  loading.value = true
  error.value = ''
  try {
    detail.value = await fetchPostDetail(props.postId)
  } catch (cause) {
    error.value = cause.userMessage || '详情加载失败'
    detail.value = null
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.modelValue, props.postId],
  ([visible]) => {
    if (visible) {
      hideReason.value = ''
      load()
    }
  },
  { immediate: true }
)

async function applyStatus(status, reason = '') {
  submitting.value = true
  try {
    await setPostStatus(props.postId, status, { reason })
    await load()
    emit('changed')
    ElMessage.success('操作成功')
    return true
  } catch (cause) {
    ElMessage.error(cause.userMessage || '操作失败')
    return false
  } finally {
    submitting.value = false
  }
}

function openHideDialog() {
  hideReason.value = ''
  hideDialogVisible.value = true
}

async function onHide() {
  const reason = String(hideReason.value || '').trim()
  if (!reason) {
    ElMessage.warning('请填写或选择下架原因')
    return
  }
  const done = await applyStatus('HIDDEN', reason)
  if (done) hideDialogVisible.value = false
}

async function onRestore() {
  await applyStatus('PUBLISHED', '恢复上架')
}

async function onDeletePost() {
  try {
    await ElMessageBox.confirm(
      '逻辑删除后该作品在小程序端彻底不可见，数据库仍保留记录。确认继续？',
      '确认删除',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await applyStatus('DELETED', '逻辑删除')
}

async function onDeleteComment(comment) {
  try {
    await ElMessageBox.confirm('删除后小程序端该评论会立即消失，确认删除？', '删除评论', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
  } catch {
    return
  }
  try {
    await removeComment(comment.id)
    await load()
    emit('changed')
    ElMessage.success('评论已删除')
  } catch (cause) {
    ElMessage.error(cause.userMessage || '删除失败')
  }
}
</script>

<style scoped>
.drawer { min-height: 300px; }
h4 { margin: 20px 0 10px; font-size: 14px; font-weight: 500; color: var(--el-text-color-primary); }
.muted { color: var(--el-text-color-secondary); font-size: 12px; }
.tag { margin-right: 6px; }
.body { padding: 10px 12px; border: 1px solid var(--el-border-color-light); border-radius: 6px; background: var(--el-fill-color-lighter); line-height: 1.7; white-space: pre-wrap; }
.media { display: flex; flex-wrap: wrap; gap: 10px; }
.media__image { width: 150px; height: 150px; border-radius: 6px; }
.media__video { width: 300px; max-height: 220px; border-radius: 6px; background: #000; }
.media__note { flex-basis: 100%; margin: 0; }
.comments { margin: 0; padding: 0; list-style: none; }
.comments__item { padding: 10px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.comments__head { display: flex; align-items: center; gap: 10px; }
.comments__author { font-size: 13px; font-weight: 500; }
.comments__body { margin-top: 4px; font-size: 13px; line-height: 1.6; }
.op__line { display: flex; align-items: center; gap: 8px; }
.op__operator { font-size: 13px; color: var(--el-text-color-regular); }
.op__reason { margin-top: 4px; font-size: 12px; color: var(--el-text-color-secondary); }
.footer { display: flex; align-items: center; justify-content: space-between; }
.footer__actions { display: flex; gap: 8px; }
</style>
