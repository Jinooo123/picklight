/**
 * 审核工作台的本地数据源（P0 阶段用）。
 *
 * 目的：在后端 /admin 接口落地前，用真实的分页 / 关键词 / 状态筛选语义
 * 跑通两张开表与详情面板。这里的查询函数与将来 Java 端要保持同一套规则：
 * - total 是「筛选后」的命中数，不是表总数
 * - 关键词模糊匹配、大小写不敏感
 * - 排序固定为主键倒序，保证翻页不跳条
 * - page 超界时返回空 items，由前端负责回退到有效页
 *
 * 一旦 T-121 的服务端接口上线，把 api/review.js 的 USE_MOCK 改成 false 即可，
 * 页面与组合式函数一行都不用动。
 */

const USER_COUNT = 62
const POST_COUNT = 64

const USER_STATUS = ['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE', 'DISABLED', 'ACTIVE', 'DELETED']
const POST_STATUS = ['PUBLISHED', 'PUBLISHED', 'PUBLISHED', 'PUBLISHED', 'HIDDEN', 'PUBLISHED', 'DELETED']
const BODIES = [
  '图书馆四楼靠窗的位置，下午的光刚好落在书上',
  '深大南门的晚霞，今天橙色特别浓',
  '食堂新出的那个窗口，排了二十分钟',
  '夜跑回来，操场边上的路灯一盏一盏亮起来',
  '随手拍了一张雨后的教学楼',
  '周末去了海边，风很大',
  '宿舍楼下的猫又胖了一圈',
  '今天的晚霞',
  '课间十分钟，走廊里全是人',
  '第一次用胶片机，颜色有点意外',
  '今天的晚霞',
  '实验室的窗对着荔枝林',
  '早餐摊的豆浆还是两块钱',
  '操场看台的台阶上坐了一会儿'
]
const TAG_POOL = ['校园', '晚霞', '夜景', '美食', '运动', '随手拍', '胶片', '海边']
const COMMENT_POOL = ['拍得不错', '这个地方我也常去', '光线很好', '下次一起去', '构图可以再压一点', '羡慕']
const ADMIN_NAMES = ['admin', 'reviewer']

function makeRandom(seed) {
  let value = seed % 2147483647
  if (value <= 0) value += 2147483646
  return () => {
    value = (value * 16807) % 2147483647
    return (value - 1) / 2147483646
  }
}

function pad(number, width = 2) {
  return String(number).padStart(width, '0')
}

function isoAt(dayOffset, minuteOffset) {
  const base = Date.UTC(2026, 9, 1, 2, 0, 0)
  const time = base + dayOffset * 86400000 + minuteOffset * 60000
  return new Date(time).toISOString()
}

function buildDataset() {
  const random = makeRandom(20261210)
  const users = []
  const posts = []
  const comments = []
  const operations = []

  ADMIN_NAMES.forEach((name, index) => {
    users.push({
      id: index + 1,
      username: name,
      role: 'ADMIN',
      status: 'ACTIVE',
      createdAt: isoAt(0, index * 5)
    })
  })

  users.push({
    id: 3,
    username: 'test-user',
    role: 'USER',
    status: 'ACTIVE',
    createdAt: isoAt(0, 20)
  })

  for (let i = 1; i <= USER_COUNT; i += 1) {
    const status = USER_STATUS[Math.floor(random() * USER_STATUS.length)]
    users.push({
      id: users.length + 1,
      username: `member${pad(i, 2)}`,
      role: 'USER',
      status,
      createdAt: isoAt(Math.floor(random() * 60), Math.floor(random() * 1440))
    })
  }

  const userPool = users.filter((user) => user.role === 'USER')

  for (let i = 1; i <= POST_COUNT; i += 1) {
    const author = userPool[Math.floor(random() * userPool.length)]
    const body = BODIES[Math.floor(random() * BODIES.length)]
    const isVideo = i % 11 === 0
    const imageCount = isVideo ? 0 : 1 + Math.floor(random() * 3)
    const media = []
    if (isVideo) {
      media.push({ id: i * 10 + 1, mediaType: 'VIDEO', url: `https://media.example.com/${i}-v.mp4`, duration: 12 + i })
    } else {
      for (let m = 0; m < imageCount; m += 1) {
        media.push({
          id: i * 10 + m + 1,
          mediaType: 'IMAGE',
          url: `https://media.example.com/${i}-${m}.jpg`,
          width: 1080,
          height: 1080 + m * 40
        })
      }
    }
    const status = POST_STATUS[Math.floor(random() * POST_STATUS.length)]
    const tag = TAG_POOL[Math.floor(random() * TAG_POOL.length)]
    posts.push({
      id: i,
      authorId: author.id,
      authorName: author.username,
      body,
      tags: [tag],
      media,
      status,
      createdAt: isoAt(60 - Math.floor(random() * 30), Math.floor(random() * 1440)),
      commentCount: 0,
      ratingCount: Math.floor(random() * 8),
      averageScore: Number((3 + random() * 2).toFixed(1))
    })
  }

  // 保证「两条同名作品」一定存在：body 相同、作者与内容不同
  const sameBody = '今天的晚霞'
  const twins = posts.filter((post) => post.body === sameBody).slice(0, 2)
  if (twins.length >= 2) {
    twins[1].tags = ['夜景']
    twins[1].media = [{ id: 9001, mediaType: 'IMAGE', url: 'https://media.example.com/twin-b.jpg', width: 1080, height: 1080 }]
  }

  posts.forEach((post) => {
    const count = 1 + Math.floor(random() * 3)
    for (let c = 0; c < count; c += 1) {
      const commenter = userPool[Math.floor(random() * userPool.length)]
      comments.push({
        id: comments.length + 1,
        postId: post.id,
        authorId: commenter.id,
        authorName: commenter.username,
        body: COMMENT_POOL[Math.floor(random() * COMMENT_POOL.length)],
        createdAt: post.createdAt,
        deleted: false
      })
    }
    post.commentCount = count
  })

  // 预置一条下架记录，便于详情面板直接演示「处理历史」
  const hidden = posts.find((post) => post.status === 'HIDDEN')
  if (hidden) {
    operations.push({
      id: 1,
      targetType: 'POST',
      targetId: hidden.id,
      action: 'HIDE',
      reason: '内容涉及他人隐私',
      operator: 'admin',
      createdAt: isoAt(59, 600)
    })
    hidden.operations = operations.filter((op) => op.targetId === hidden.id)
  }

  return { users, posts, comments, operations }
}

const dataset = buildDataset()

function normalize(text) {
  return String(text == null ? '' : text).trim().toLowerCase()
}

function paginate(list, page, pageSize) {
  const safePage = Math.max(1, Number(page) || 1)
  const safeSize = Math.min(100, Math.max(1, Number(pageSize) || 10))
  const start = (safePage - 1) * safeSize
  return {
    items: list.slice(start, start + safeSize),
    page: safePage,
    pageSize: safeSize,
    total: list.length
  }
}

export function queryUsers({ page = 1, pageSize = 10, keyword = '', status = '' } = {}) {
  const key = normalize(keyword)
  const filtered = dataset.users
    .filter((user) => (status ? user.status === status : true))
    .filter((user) => (key ? normalize(user.username).includes(key) : true))
    .slice()
    .sort((a, b) => b.id - a.id)
  return paginate(filtered, page, pageSize)
}

export function queryPosts({ page = 1, pageSize = 10, keyword = '', status = '' } = {}) {
  const key = normalize(keyword)
  const filtered = dataset.posts
    .filter((post) => (status ? post.status === status : true))
    .filter((post) => {
      if (!key) return true
      const haystack = [post.body, post.authorName, ...(post.tags || [])].join(' ')
      return normalize(haystack).includes(key)
    })
    .slice()
    .sort((a, b) => b.id - a.id)
  return paginate(filtered, page, pageSize)
}

export function getPostDetail(id) {
  const post = dataset.posts.find((item) => item.id === Number(id))
  if (!post) return null
  return {
    ...post,
    comments: dataset.comments.filter((comment) => comment.postId === post.id && !comment.deleted),
    operations: dataset.operations
      .filter((op) => op.targetId === post.id)
      .slice()
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }
}

export function updatePostStatus(id, status, { reason = '', operator = 'admin' } = {}) {
  const post = dataset.posts.find((item) => item.id === Number(id))
  if (!post) return null
  post.status = status
  const action = status === 'HIDDEN' ? 'HIDE' : status === 'DELETED' ? 'DELETE' : 'RESTORE'
  dataset.operations.push({
    id: dataset.operations.length + 1,
    targetType: 'POST',
    targetId: post.id,
    action,
    reason: reason || (action === 'RESTORE' ? '恢复上架' : ''),
    operator,
    createdAt: new Date().toISOString()
  })
  post.operations = dataset.operations.filter((op) => op.targetId === post.id)
  return post
}

export function updateUserStatus(id, status) {
  const user = dataset.users.find((item) => item.id === Number(id))
  if (!user) return null
  user.status = status
  return user
}

export function deleteComment(id) {
  const comment = dataset.comments.find((item) => item.id === Number(id))
  if (!comment) return false
  comment.deleted = true
  const post = dataset.posts.find((item) => item.id === comment.postId)
  if (post) post.commentCount = Math.max(0, post.commentCount - 1)
  return true
}

export function resetDataset() {
  const fresh = buildDataset()
  dataset.users = fresh.users
  dataset.posts = fresh.posts
  dataset.comments = fresh.comments
  dataset.operations = fresh.operations
}

export const datasetSize = { users: USER_COUNT + ADMIN_NAMES.length + 1, posts: POST_COUNT }
