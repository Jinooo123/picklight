import request from './request'
import * as mock from './reviewMock'

/**
 * 审核工作台的数据入口。
 *
 * USE_MOCK = false 时直连服务端 /api/v1/admin 接口。
 * 本地联调：后端默认 8080，可用 apps/admin/.env.development 里的 VITE_API_BASE_URL 覆盖。
 */
const USE_MOCK = false
const LATENCY = 140

const delay = (ms = LATENCY) => new Promise((resolve) => setTimeout(resolve, ms))

async function unwrap(promise) {
  const body = await promise
  if (!body || body.code !== 0) {
    const error = new Error((body && body.message) || '请求失败')
    error.userMessage = error.message
    throw error
  }
  return body.data
}

export async function fetchUsers(params = {}) {
  if (USE_MOCK) {
    await delay()
    return mock.queryUsers(params)
  }
  return unwrap(request.get('/admin/users', { params }))
}

export async function fetchPosts(params = {}) {
  if (USE_MOCK) {
    await delay()
    return mock.queryPosts(params)
  }
  return unwrap(request.get('/admin/posts', { params }))
}

export async function fetchPostDetail(id) {
  if (USE_MOCK) {
    await delay()
    return mock.getPostDetail(id)
  }
  return unwrap(request.get(`/admin/posts/${id}`))
}

export async function setPostStatus(id, status, { reason = '' } = {}) {
  if (USE_MOCK) {
    await delay()
    return mock.updatePostStatus(id, status, { reason })
  }
  return unwrap(request.patch(`/admin/posts/${id}/status`, { status, reason }))
}

export async function setUserStatus(id, status) {
  if (USE_MOCK) {
    await delay()
    return mock.updateUserStatus(id, status)
  }
  return unwrap(request.patch(`/admin/users/${id}/status`, { status }))
}

export async function removeComment(id) {
  if (USE_MOCK) {
    await delay()
    return mock.deleteComment(id)
  }
  return unwrap(request.delete(`/admin/comments/${id}`))
}

export const isMockMode = USE_MOCK
