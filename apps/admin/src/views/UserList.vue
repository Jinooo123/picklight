<template>
  <div>
    <el-card shadow="never">
      <el-form inline @submit.prevent="onSearch">
        <el-form-item label="用户名">
          <el-input
            v-model="table.filters.keyword"
            placeholder="模糊查询"
            clearable
            style="width: 200px"
            @keyup.enter="onSearch"
          />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="table.filters.status" placeholder="全部" clearable style="width: 140px">
            <el-option label="正常" value="ACTIVE" />
            <el-option label="已禁用" value="DISABLED" />
            <el-option label="已删除" value="DELETED" />
          </el-select>
        </el-form-item>
        <el-button type="primary" :loading="table.loading.value" @click="onSearch">查询</el-button>
        <el-button @click="onReset">重置</el-button>
      </el-form>

      <el-alert v-if="table.error.value" :title="table.error.value" type="error" show-icon class="alert">
        <el-button link type="primary" @click="table.load()">重试</el-button>
      </el-alert>

      <el-table v-loading="table.loading.value" :data="table.rows.value" border>
        <el-table-column prop="id" label="ID" width="70" />
        <el-table-column prop="username" label="用户名" width="180" />
        <el-table-column label="角色" width="100">
          <template #default="{ row }">
            <el-tag :type="row.role === 'ADMIN' ? 'danger' : 'info'" size="small">
              {{ row.role === 'ADMIN' ? '管理员' : '普通用户' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="statusType(row.status)" size="small">{{ statusText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="注册时间" width="180">
          <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" min-width="180">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 'ACTIVE'"
              link
              type="warning"
              :disabled="row.role === 'ADMIN'"
              @click="changeStatus(row, 'DISABLED')"
            >
              禁用
            </el-button>
            <el-button
              v-if="row.status === 'DISABLED'"
              link
              type="success"
              @click="changeStatus(row, 'ACTIVE')"
            >
              恢复
            </el-button>
            <el-button
              v-if="row.status !== 'DELETED'"
              link
              type="danger"
              :disabled="row.role === 'ADMIN'"
              @click="removeUser(row)"
            >
              删除
            </el-button>
            <span v-if="row.status === 'DELETED'" class="muted">已逻辑删除</span>
          </template>
        </el-table-column>
        <template #empty>
          <span class="muted">{{ table.isEmpty.value ? '没有符合条件的用户' : '暂无数据' }}</span>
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
  </div>
</template>

<script setup>
import { onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { setUserStatus, fetchUsers } from '../api/review'
import { usePagedTable } from '../composables/usePagedTable'

const STATUS_TEXT = { ACTIVE: '正常', DISABLED: '已禁用', DELETED: '已删除' }
const STATUS_TYPE = { ACTIVE: 'success', DISABLED: 'warning', DELETED: 'info' }

const statusText = (status) => STATUS_TEXT[status] || status
const statusType = (status) => STATUS_TYPE[status] || 'info'

function formatTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('zh-CN', { hour12: false })
}

const table = usePagedTable({
  fetcher: fetchUsers,
  pageSize: 10,
  defaultFilters: { keyword: '', status: '' }
})

function onSearch() {
  table.search()
}

function onReset() {
  table.reset()
}

async function changeStatus(row, status) {
  const label = status === 'DISABLED' ? '禁用' : '恢复'
  try {
    await ElMessageBox.confirm(
      status === 'DISABLED'
        ? `禁用后「${row.username}」将立即失去登录态，确认继续？`
        : `恢复后「${row.username}」可以重新登录，确认继续？`,
      `${label}账号`,
      { type: 'warning', confirmButtonText: label, cancelButtonText: '取消' }
    )
  } catch {
    return
  }

  try {
    await setUserStatus(row.id, status)
    await table.refreshAfterMutation()
    ElMessage.success(`${label}成功`)
  } catch (cause) {
    ElMessage.error(cause.userMessage || `${label}失败`)
  }
}

async function removeUser(row) {
  try {
    await ElMessageBox.confirm(
      `逻辑删除「${row.username}」后账号不再可见，数据库仍保留记录。确认继续？`,
      '删除账号',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }

  try {
    await setUserStatus(row.id, 'DELETED')
    await table.refreshAfterMutation()
    ElMessage.success('已逻辑删除')
  } catch (cause) {
    ElMessage.error(cause.userMessage || '删除失败')
  }
}

onMounted(() => table.load(1))
</script>

<style scoped>
.alert { margin-bottom: 12px; }
.muted { color: var(--el-text-color-secondary); font-size: 13px; }
.pager { display: flex; align-items: center; justify-content: space-between; margin-top: 14px; }
</style>
