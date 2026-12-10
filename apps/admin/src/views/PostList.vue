<template>
  <div>
    <el-card shadow="never">
      <el-form inline @submit.prevent="onSearch">
        <el-form-item label="关键词">
          <el-input
            v-model="table.filters.keyword"
            placeholder="正文 / 作者 / 标签"
            clearable
            style="width: 220px"
            @keyup.enter="onSearch"
          />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="table.filters.status" placeholder="全部" clearable style="width: 140px">
            <el-option label="正常" value="PUBLISHED" />
            <el-option label="已下架" value="HIDDEN" />
            <el-option label="已删除" value="DELETED" />
          </el-select>
        </el-form-item>
        <el-button type="primary" :loading="table.loading.value" @click="onSearch">查询</el-button>
        <el-button @click="onReset">重置</el-button>
      </el-form>

      <el-alert v-if="table.error.value" :title="table.error.value" type="error" show-icon class="alert">
        <el-button link type="primary" @click="table.load()">重试</el-button>
      </el-alert>

      <el-table v-loading="table.loading.value" :data="table.rows.value" border @row-dblclick="openDetail">
        <el-table-column prop="id" label="ID" width="70" />
        <el-table-column prop="authorName" label="作者" width="120" />
        <el-table-column prop="body" label="正文" min-width="220" show-overflow-tooltip />
        <el-table-column label="标签" width="120">
          <template #default="{ row }">
            <el-tag v-for="tag in row.tags" :key="tag" size="small" class="tag">{{ tag }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="statusType(row.status)" size="small">{{ statusText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="commentCount" label="评论" width="70" />
        <el-table-column label="发布时间" width="170">
          <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row)">详情</el-button>
          </template>
        </el-table-column>
        <template #empty>
          <span class="muted">{{ table.isEmpty.value ? '没有符合条件的作品' : '暂无数据' }}</span>
        </template>
      </el-table>

      <div class="pager">
        <span class="muted">共 {{ table.total.value }} 条</span>
        <el-pagination
          :current-page="table.page.value"
          :page-size="table.size.value"
          :page-sizes="[10, 20, 50]"
          :total="table.total.value"
          layout="sizes, prev, pager, next, jumper"
          background
          @current-change="table.changePage"
          @size-change="table.changeSize"
        />
      </div>
    </el-card>

    <ReviewDrawer v-model="drawerVisible" :post-id="activeId" @changed="table.refreshAfterMutation" />
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { fetchPosts } from '../api/review'
import { usePagedTable } from '../composables/usePagedTable'
import ReviewDrawer from '../components/ReviewDrawer.vue'

const STATUS_TEXT = { PUBLISHED: '正常', HIDDEN: '已下架', DELETED: '已删除' }
const STATUS_TYPE = { PUBLISHED: 'success', HIDDEN: 'warning', DELETED: 'info' }

const statusText = (status) => STATUS_TEXT[status] || status
const statusType = (status) => STATUS_TYPE[status] || 'info'

function formatTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', { hour12: false })
}

const table = usePagedTable({
  fetcher: fetchPosts,
  pageSize: 10,
  defaultFilters: { keyword: '', status: '' }
})

const drawerVisible = ref(false)
const activeId = ref(null)

function onSearch() {
  table.search()
}

function onReset() {
  table.reset()
}

function openDetail(row) {
  activeId.value = row ? row.id : null
  drawerVisible.value = true
}

onMounted(() => table.load(1))
</script>

<style scoped>
.alert { margin-bottom: 12px; }
.tag { margin-right: 4px; }
.muted { color: var(--el-text-color-secondary); font-size: 13px; }
.pager { display: flex; align-items: center; justify-content: space-between; margin-top: 14px; }
</style>
