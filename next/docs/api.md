# 片刻 API

前缀 `/api`。JSON成功响应 `{code:0,message:"成功",data:...}`；错误返回对应HTTP状态并使用 `{code:HTTP状态,message:"可读原因",data:null}`。认证为 `Authorization: Bearer <token>`。日期字段为UTC ISO8601，日期筛选按北京时间。ID为整数。

| 方法 | 路径 | 权限/输入 |
| --- | --- | --- |
| GET | /health | 公开 |
| POST | /auth/register | username(3-20字母数字下划线)、nickname(1-20字)、password(8-64位)；返回token,user |
| POST | /auth/login | username,password；返回token,user |
| POST | /auth/logout | 已登录；撤销当前会话 |
| GET | /me | 已登录；返回不含密码的本人资料 |
| PUT | /me/password | oldPassword,password；成功撤销所有会话 |
| GET | /me/posts | 已登录；自己的非删除内容分页 |
| GET | /topics | 话题列表，含发起人 ID、昵称及公开投稿数 postCount |
| POST | /topics | 已登录。必填 title（1–60 字）、description（1–300 字），返回新话题 |
| GET | /topics/:id | 公开。返回话题、发起人及当前公开投稿数，话题不存在返回 404 |
| GET | /topics/:id/posts | 公开。返回 {topic,items,nextCursor}。pageSize 默认 12、最大 50，续页将 nextCursor 原样传给 before，末页游标为 null |
| GET | /tags | 最多20个公开内容标签及数量 |
| POST | /media | 已登录；multipart字段file；返回id,url,type |
| GET | /posts | page默认1，pageSize默认12最大50，q、tag、topic、from、to可选，tag 可重复传入 |
| GET | /posts/:id | 公开内容详情；不可见返回404 |
| POST | /posts | 已登录；title(1-60字)、body(最多2000字)、tags(最多5个、每个1-16字)、topicId可空、mediaIds数组；正文与媒体至少一项 |
| PUT | /posts/:id | 作者；与发布相同完整字段，媒体重新绑定 |
| DELETE | /posts/:id | 作者；逻辑删除 |
| PUT | /posts/:id/rating | 已登录且非作者。传 1–5 的整数 `score`，可选 `sequence` 表示确认顺序。返回当前详情及评分。 |
| GET | /posts/:id/comments | 公开可见内容；分页 |
| POST | /posts/:id/comments | 已登录。传 `body` 和可选的重试标识 `requestId`。正文去首尾空白，经 NFKC 规范化后为 1–500 个 Unicode 码点。 |
| DELETE | /comments/:id | 评论作者或管理员 |
| GET | /admin/users | 管理员；q按账号昵称检索，page/pageSize |
| PATCH | /admin/users/:id | 管理员；status为ACTIVE/DISABLED/DELETED |
| GET | /admin/posts | 管理员；公开列表的查询条件加status；含所有状态 |
| PATCH | /admin/posts/:id | 管理员；status为PUBLISHED/HIDDEN/DELETED |
| GET | /admin/stats | 管理员；totalUsers,totalPosts,totalComments,activeToday,daily,tags,asOf |
| GET | /admin/audit | 管理员；最近100条管理操作 |

话题投稿沿用 `POST /posts`。同一账号重试同一次发布时使用相同的 `requestId`（1–80 个英文字母、数字、下划线或短横线）。内容相同会返回原作品，内容不同返回 409。编辑时省略 `topicId` 会保留原话题，传 `null` 可解除关联。作品页按创建时间和 ID 倒序排列，删除或下架作品后公开计数随之更新。

使用页码的接口返回 `{items,page,pageSize,total}`。内容返回title/body/tags/media、user_id、author、topic_id、status、created_at、updated_at及average/ratingCount/commentCount。创建、编辑与评分还会返回myScore。

发现页可用 `GET /posts?id=123&tag=摄影` 核对一张卡片是否仍满足当前筛选。正整数 `id` 与其他条件取交集，未命中返回空列表。

发现页合并多页排序结果时可传 `includeOrder=1`。响应中的 `orderVersion` 是符合本次查询的全部动态 ID 按当前排序排列后的摘要。各页版本一致时可以合并。若版本变化，客户端从第一页重新读取已浏览的范围，原列表保留到新结果完整返回。

最新发布排序同时返回 `snapshotMaxId`。续页和因删除而补读时传回这个值，本轮列表会排除首屏之后新增的作品，已删除或下架的作品仍会移除。下拉刷新或切换筛选时省略该参数，即可看到新发布的作品。

对同一会话、同一动态，客户端每次确认评分时使用递增的正安全整数 `sequence`。服务端保留序号最大的评分，旧序号或重发均返回当前结果。省略序号的客户端沿用原有更新方式。

同一用户对同一动态重试发送同一条评论时，沿用原 `requestId`。该标识允许 1–100 个英文字母、数字、下划线或短横线。重试返回成功且只保存一条。用同一标识提交不同正文返回 409，主动再发一条评论应生成新标识。

评论分页同时返回 `orderVersion`。续页请求可原样带回该值。若评论列表已变化，服务端会返回最新第一页，响应中的 `page` 为 1。客户端应替换旧列表，再按需读取后续页。省略 `orderVersion` 时仍按指定页码读取。

动态检索中，每个 `tag` 对应一个精确标签名。多个标签取交集，重复标签算一次，空标签忽略。关键词、标签和起止日期同时生效。服务端筛选后计算 `total` 并分页。例如，`GET /api/posts?tag=校园&tag=光影&from=2026-12-01&to=2026-12-03` 返回北京时间 12 月 1 日至 3 日同时带这两个标签的动态。客户端分别对每个标签值进行 URL 编码。

文件 url 相对服务端根地址；未发布的上传文件须通过query token访问；发布后无需token。客户端不得把原始文件路径作为媒体ID。视频不能与其他媒体混发。

401需重新登录；403越权；404不可见/不存在；409账号重复；400校验失败；429登录注册频率过高；500服务故障。客户端不能把错误当0条数据。

电脑端补充：`GET /posts` 接受 `sort=latest|rating|comments`，分别按发布时间、平均评分、有效评论数排序，均在服务端完成后再分页；非法sort返回400。关键词q同时匹配标题、正文、作者昵称和标签。携带有效会话访问内容详情时返回本人myScore；游客返回0。
