# 片刻 API

2026-12-11 集成补充：发布与编辑的 `mediaIds` 顺序会持久化，并在列表、详情与审核预览中保留；旧数据按原媒体 ID 顺序迁移。

当前 Node 服务的管理员入口：`GET /admin/users` 支持 q、status、page、pageSize；`GET /admin/posts/:id` 返回作品、有效 comments 和处理 history。`PATCH /admin/posts/:id` 接受 status 和最多500字的 reason（下架时旧客户端省略原因采用“管理员下架”）。`DELETE /admin/comments/:id` 删除指定评论并记录历史。`GET /admin/posts/:id/media/:mediaId` 提供受保护的审核原图/视频，可使用有效管理员 query token；封存和不可见胶囊仍拒绝读取。上述路径均位于 `/api` 下，普通用户无权访问。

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
| POST | /posts | 已登录。title(1-60字)、body(最多2000字)、tags(最多5个、每个1-16字)、topicId可空、mediaIds数组，可选 requestId 和 requestRevision。正文与媒体至少一项。 |
| PUT | /posts/:id | 作者；与发布相同完整字段，媒体重新绑定 |
| DELETE | /posts/:id | 作者；逻辑删除 |
| PUT | /posts/:id/rating | 已登录且非作者。传 1–5 的整数 `score`，可选 `sequence` 表示确认顺序。返回当前详情及评分。 |
| GET | /posts/:id/comments | 公开可见内容；分页 |
| GET | /posts/:id/media/:mediaId/notes | 公开可见动态中该照片的全部有效留言，按留言 ID 降序返回数组。 |
| POST | /posts/:id/comments | 已登录。传 `body` 和可选的重试标识 `requestId`。正文去首尾空白，经 NFKC 规范化后为 1–500 个 Unicode 码点。 |
| DELETE | /comments/:id | 评论作者或管理员 |
| GET | /admin/users | 管理员；q按账号昵称检索，page/pageSize |
| PATCH | /admin/users/:id | 管理员；status为ACTIVE/DISABLED/DELETED |
| GET | /admin/posts | 管理员；公开列表的查询条件加status；含所有状态 |
| PATCH | /admin/posts/:id | 管理员；status为PUBLISHED/HIDDEN/DELETED |
| GET | /admin/stats | 管理员；totalUsers,totalPosts,totalComments,activeToday,daily,tags,asOf |
| GET | /admin/audit | 管理员；最近100条管理操作 |

话题投稿沿用 `POST /posts`，重试规则与普通发布相同，详见下文。编辑作品时省略 `topicId` 会保留原话题，传 `null` 可解除关联。话题作品页按创建时间和 ID 倒序排列，删除或下架作品后公开计数随之更新。

使用页码的接口返回 `{items,page,pageSize,total}`。内容返回title/body/tags/media、user_id、author、topic_id、status、created_at、updated_at及average/ratingCount/commentCount。创建、编辑与评分还会返回myScore。

上传接受 JPEG、PNG 图片和 MP4 视频。HEIC、HEIF、AVIF 照片返回 HTTP 400，用户可将照片转换为 JPEG 或 PNG 后重新上传。

发现页可用 `GET /posts?id=123&tag=摄影` 核对一张卡片是否仍满足当前筛选。正整数 `id` 与其他条件取交集，未命中返回空列表。

发现页合并多页排序结果时可传 `includeOrder=1`。响应中的 `orderVersion` 是符合本次查询的全部动态 ID 按当前排序排列后的摘要。各页版本一致时可以合并。若版本变化，客户端从第一页重新读取已浏览的范围，原列表保留到新结果完整返回。

最新发布排序同时返回 `snapshotMaxId`。续页和因删除而补读时传回这个值，本轮列表会排除首屏之后新增的作品，已删除或下架的作品仍会移除。下拉刷新或切换筛选时省略该参数，即可看到新发布的作品。

对同一会话、同一动态，客户端每次确认评分时使用递增的正安全整数 `sequence`。服务端保留序号最大的评分，旧序号或重发均返回当前结果。省略序号的客户端沿用原有更新方式。

照片留言沿用 `POST /posts/:id/comments`。例如 `{"body":"交棒的一刻","mediaId":81,"x":0.35,"y":0.62}`。从完整照片的左上角计算横纵比例，两个数均在闭区间 [0, 1] 内。三个定位字段需同时提供，普通评论省略这三个字段。字段缺失或数值越界返回 400，图片不属于当前动态、已移除、为视频或动态不可见时返回 404。

照片留言保存成功时返回 `data: {"id": 123}`，供客户端选中刚提交的标记。普通评论保存成功仍返回 `data: null`。

动态详情 `GET /posts/:id` 的每个图片项包含 `noteCount`，表示该图当前可见的位置留言数。没有留言时为 0。视频和列表卡片省略该字段，封存期间详情的 `media` 为空数组。

照片留言同时出现在动态的评论分页中。每条评论返回 `id`、`body`、`user_id`、`author`、`created_at`、`mediaId`、`x` 和 `y`，普通评论的后三项为 null。删除留言或从动态移除照片后，相关留言从公开列表和评论计数中移除。

管理员逻辑删除用户后，该用户的照片标记、普通评论及评分从公开结果、互动计数与排序中移除。恢复账号后，仍有效的互动重新显示。仅禁用登录时，该用户在他人公开作品上的已有互动保留。

「共同回忆」的小程序作品页使用 `GET /topics/:id/posts`，通过 `nextCursor` 续页。网页使用 `GET /posts?topic=<id>`，可按页码和所选排序浏览同一批投稿。两端「添加回忆」时均将话题 ID 放入 `topicId`，照片留言按作品和图片 ID 读取。

普通发布和话题投稿都可携带 `requestId`，取值为 1–100 个英文字母、数字、下划线或短横线。同一作者的一次投稿沿用同一标识，服务端只创建一条作品。原样重试返回当前详情，已封存返回封存卡，已下架或删除返回 404。省略标识时，每次成功请求都会新建作品。

双端首次发送时附上正整数 `requestRevision: 1`。未收到成功响应时，原样重试沿用修订号，修改内容后再发则递增。服务端原子地创建或修订同一作品。较旧的修订或同一修订号携带不同内容返回 409。封存中的作品以及已从详情页单独编辑过的作品也会拒绝发布表单的内容修改。旧客户端仅传 `requestId` 时仍可原样重试，更改内容返回 409。

从旧话题版本升级后，历史发布回执仍可确认原投稿。需要修改这些作品时，从作品详情进入编辑，以保留作者在投稿后做过的修改。

发布可以附带 `unlockAt`，取值为带时区的未来 ISO 8601 时间，例如 `2030-05-01T09:30:00+08:00`。服务端保存 UTC，在作品响应中返回 `unlockAt`、`unlock_at`、`isCapsule`、`sealed`、`locked` 与 `serverTime`。其中 `sealed` 和 `locked` 是同一服务器时刻的判断结果；普通作品的开启时间为 `null`，胶囊标识和封存状态均为 `false`。更新省略 `unlockAt` 时保留原值。封存期间作者可以删除作品，编辑返回 409。

详情、列表、本人页和后台对封存作品只返回卡片所需的元数据与开启时间，正文和标题为空，标签和媒体数组为空，互动数为 0。到期后仍处于 `HIDDEN`、`DELETED` 状态或作者账号已禁用的胶囊，在管理预览中也继续脱敏。关键词、标签、话题筛选及话题／标签数量不包含未开启胶囊。开启前读取媒体、评论、照片留言，或向作品写入留言和评分，均返回 404。服务端时间到达 `unlockAt` 后，重新访问即可读取已公开作品，并按原权限留言。删除和下架继续生效。

`serverTime` 是计算本次 `sealed` / `locked` 状态所用的 UTC 时间。客户端可以用它校准倒计时显示，但不能按本机时间自行释放正文、媒体或互动接口。

后台概览的 `totalComments` 统计当前可公开读取的普通评论和照片留言。作品封存期间，其留言移出计数；到期后，仍公开的作品和有效留言自动恢复计数。

同一用户对同一动态重试发送同一条评论时，沿用原 `requestId`。该标识允许 1–100 个英文字母、数字、下划线或短横线。原样重试只保存一条，照片留言返回原标记 ID。若该照片留言已删除且照片仍可见，原样重试返回 409。用同一标识改变正文、照片或坐标也会返回 409，主动另写一条应生成新标识。

评论分页同时返回 `orderVersion`。续页请求可原样带回该值。若评论列表已变化，服务端会返回最新第一页，响应中的 `page` 为 1。客户端应替换旧列表，再按需读取后续页。省略 `orderVersion` 时仍按指定页码读取。

动态检索中，每个 `tag` 对应一个精确标签名。多个标签取交集，重复标签算一次，空标签忽略。关键词、标签和起止日期同时生效。服务端筛选后计算 `total` 并分页。例如，`GET /api/posts?tag=校园&tag=光影&from=2026-12-01&to=2026-12-03` 返回北京时间 12 月 1 日至 3 日同时带这两个标签的动态。客户端分别对每个标签值进行 URL 编码。

文件 url 相对服务端根地址；未发布的上传文件须通过query token访问；发布后无需token。客户端不得把原始文件路径作为媒体ID。视频不能与其他媒体混发。

401需重新登录；403越权；404不可见/不存在；409账号重复；400校验失败；429登录注册频率过高；500服务故障。客户端不能把错误当0条数据。

电脑端补充：`GET /posts` 接受 `sort=latest|rating|comments`，分别按发布时间、平均评分、有效评论数排序，均在服务端完成后再分页；非法sort返回400。关键词q同时匹配标题、正文、作者昵称和标签。携带有效会话访问内容详情时返回本人myScore；游客返回0。
