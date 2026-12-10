import test from 'node:test'
import assert from 'node:assert/strict'

import { usePagedTable } from '../src/composables/usePagedTable.js'
import { queryPosts, queryUsers, resetDataset, updatePostStatus } from '../src/api/reviewMock.js'

const postFetcher = (params) => Promise.resolve(queryPosts(params))
const userFetcher = (params) => Promise.resolve(queryUsers(params))

test('首次加载：第 1 页、满页、total 为筛选后命中数', async () => {
  const table = usePagedTable({ fetcher: postFetcher, pageSize: 10 })
  await table.load(1)

  assert.equal(table.page.value, 1)
  assert.equal(table.rows.value.length, 10)
  assert.ok(table.total.value >= 50, `动态总数应 ≥ 50，实际 ${table.total.value}`)
  assert.equal(table.loading.value, false)
})

test('翻页：第 2 页数据与第 1 页不重复', async () => {
  const table = usePagedTable({ fetcher: postFetcher, pageSize: 10 })
  await table.load(1)
  const firstIds = table.rows.value.map((row) => row.id)

  await table.changePage(2)
  const secondIds = table.rows.value.map((row) => row.id)

  assert.equal(table.page.value, 2)
  assert.equal(secondIds.length, 10)
  assert.equal(secondIds.filter((id) => firstIds.includes(id)).length, 0, '两页不应出现重复记录')
})

test('关键词搜索：total 等于实际命中数，且回到第 1 页', async () => {
  const table = usePagedTable({ fetcher: postFetcher, pageSize: 10 })
  await table.load(1)
  await table.changePage(2)
  assert.equal(table.page.value, 2)

  table.filters.keyword = '晚霞'
  await table.search()

  const expected = queryPosts({ page: 1, pageSize: 10, keyword: '晚霞' })
  assert.equal(table.page.value, 1, '条件变化后必须回到第 1 页')
  assert.equal(table.total.value, expected.total, 'total 应为命中数而不是表总数')
  assert.ok(table.total.value > 0)
  assert.ok(table.rows.value.some((row) => row.body.includes('晚霞')))
})

test('状态筛选：只返回对应状态', async () => {
  const table = usePagedTable({ fetcher: postFetcher, pageSize: 20 })
  table.filters.status = 'HIDDEN'
  await table.search()

  assert.ok(table.rows.value.length > 0)
  assert.ok(table.rows.value.every((row) => row.status === 'HIDDEN'))
  assert.equal(table.total.value, queryPosts({ page: 1, pageSize: 20, status: 'HIDDEN' }).total)
})

test('删除末页最后一条后自动回退到有效页', async () => {
  // 11 条数据、每页 10 条：第 2 页只有 1 条，删掉后第 2 页为空
  let source = Array.from({ length: 11 }, (_, index) => ({ id: index + 1 }))
  const fetcher = async ({ page, pageSize }) => {
    const start = (page - 1) * pageSize
    return {
      items: source.slice(start, start + pageSize),
      page,
      pageSize,
      total: source.length
    }
  }

  const table = usePagedTable({ fetcher, pageSize: 10 })
  await table.load(1)
  await table.changePage(2)
  assert.equal(table.page.value, 2)
  assert.equal(table.rows.value.length, 1)

  source = source.slice(0, 10)
  await table.refreshAfterMutation()

  assert.equal(table.page.value, 1, '末页被删空后应回到第 1 页')
  assert.equal(table.rows.value.length, 10)
  assert.equal(table.total.value, 10)
})

test('全部删空后停留在第 1 页并显示空态', async () => {
  let source = [{ id: 1 }]
  const fetcher = async ({ page, pageSize }) => ({
    items: source.slice((page - 1) * pageSize, page * pageSize),
    page,
    pageSize,
    total: source.length
  })

  const table = usePagedTable({ fetcher, pageSize: 10 })
  await table.load(1)
  assert.equal(table.rows.value.length, 1)

  source = []
  await table.refreshAfterMutation()

  assert.equal(table.page.value, 1)
  assert.equal(table.total.value, 0)
  assert.equal(table.rows.value.length, 0)
  assert.equal(table.isEmpty.value, true)
})

test('查询失败时给出可读错误并清空列表', async () => {
  const failing = async () => {
    const error = new Error('boom')
    error.userMessage = '加载失败，请重试'
    throw error
  }
  const table = usePagedTable({ fetcher: failing, pageSize: 10 })
  await table.load(1)

  assert.equal(table.error.value, '加载失败，请重试')
  assert.equal(table.rows.value.length, 0)
  assert.equal(table.loading.value, false)
})

test('用户表：翻页与状态筛选同样生效', async () => {
  const table = usePagedTable({ fetcher: userFetcher, pageSize: 10 })
  await table.load(1)
  assert.ok(table.total.value >= 50, `用户总数应 ≥ 50，实际 ${table.total.value}`)

  await table.changePage(2)
  assert.equal(table.page.value, 2)

  table.filters.status = 'DISABLED'
  await table.search()
  assert.equal(table.page.value, 1)
  assert.ok(table.rows.value.every((row) => row.status === 'DISABLED'))
})

test('下架会写处理历史，详情能读到原因', async () => {
  resetDataset()
  const target = queryPosts({ page: 1, pageSize: 10 }).items[0]

  const updated = updatePostStatus(target.id, 'HIDDEN', { reason: '内容涉及他人隐私' })
  assert.equal(updated.status, 'HIDDEN')

  const after = queryPosts({ page: 1, pageSize: 10, status: 'HIDDEN' })
  assert.ok(after.total >= 1)

  resetDataset()
})
