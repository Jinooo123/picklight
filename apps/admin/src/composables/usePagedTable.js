import { computed, reactive, ref } from 'vue'

/**
 * 两张开表共用的分页 + 条件查询状态机。
 *
 * 三条硬规则（对应 Issue #121 的验收）：
 * 1. 任一查询条件变更 → 从第 1 页重新拉，不停留在旧页码
 * 2. 删除末页最后一条 → 服务端返回空 items 时自动回退到最后一个有效页
 * 3. 翻页只改 page，不动已生效的条件（filters 是输入框，applied 是本次查询快照）
 */
export function usePagedTable({ fetcher, pageSize = 10, defaultFilters = {} }) {
  const rows = ref([])
  const total = ref(0)
  const page = ref(1)
  const size = ref(pageSize)
  const loading = ref(false)
  const error = ref('')

  const filters = reactive({ ...defaultFilters })
  const applied = reactive({ ...defaultFilters })

  const pageCount = computed(() => Math.max(1, Math.ceil(total.value / size.value)))
  const isEmpty = computed(() => !loading.value && !error.value && rows.value.length === 0)

  async function load(targetPage = page.value) {
    loading.value = true
    error.value = ''
    try {
      const result = await fetcher({ page: targetPage, pageSize: size.value, ...applied })

      // 末页被删空：退到最后一个有效页。total 归零时 lastPage 也是 1，
      // 否则分页器会停在已经不存在的页码上。
      if (!result.items.length) {
        const lastPage = Math.max(1, Math.ceil(result.total / result.pageSize))
        if (lastPage < targetPage) return load(lastPage)
      }

      rows.value = result.items
      total.value = result.total
      page.value = result.page
    } catch (cause) {
      error.value = cause.userMessage || '加载失败，请重试'
      rows.value = []
      total.value = 0
    } finally {
      loading.value = false
    }
  }

  /** 查询条件变更：快照条件 + 回到第 1 页 */
  async function search() {
    Object.assign(applied, filters)
    return load(1)
  }

  async function reset() {
    Object.assign(filters, defaultFilters)
    return search()
  }

  async function changePage(nextPage) {
    const target = Number(nextPage) || 1
    if (target === page.value) return
    await load(target)
  }

  async function changeSize(nextSize) {
    size.value = Number(nextSize) || pageSize
    return load(1)
  }

  /** 执行过变更（下架/禁用等）后刷新当前页，空页会自动回退 */
  async function refreshAfterMutation() {
    return load(page.value)
  }

  return {
    rows,
    total,
    page,
    size,
    loading,
    error,
    filters,
    applied,
    pageCount,
    isEmpty,
    load,
    search,
    reset,
    changePage,
    changeSize,
    refreshAfterMutation
  }
}
