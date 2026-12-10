# 拾光圈原生微信小程序

本目录是 PR #115 后的新版原生小程序。媒体上传使用 `POST /api/media`，动态发布使用 `POST /api/posts` 或 `PUT /api/posts/:id`，不要接入旧版 `apps/miniprogram` 或 Spring Boot 接口。

## 启动与 API 地址

先在 `next` 目录安装依赖并启动新版服务端：

```powershell
npm ci
npm run dev
```

微信开发者工具导入 `next/miniprogram`。模拟器默认连接：

```text
http://127.0.0.1:8088
```

启动时会读取本地存储键 `moment-api-origin`。真机测试时，手机不能使用电脑的 `127.0.0.1`，应让手机和电脑连接同一受信局域网，并把服务端监听地址设为 `0.0.0.0`，再在开发者工具控制台设置电脑的局域网 IPv4 地址：

```js
wx.setStorageSync("moment-api-origin", "http://<电脑局域网IPv4>:8088")
```

重新启动小程序后生效。不要把个人 IP、密码、Token 写入代码或提交。正式小程序必须改用已备案 HTTPS 域名并配置 `request`、`uploadFile`、`downloadFile` 合法域名；`urlCheck: false` 只用于本地课程演示。

## 媒体选择与上传

编辑页提供三个入口：相册图片、相机拍照、相册视频。规则与新版服务端一致：

- JPEG、PNG 图片，单张不超过 10MB；
- MP4 视频，不超过 30MB；
- 最多 9 张图片，或者单独 1 个视频；
- 图片和视频不能混发；
- 服务端没有视频时长限制，小程序也不额外限制时长。

每个附件显示选择顺序、预览、进度和上传状态。可以取消上传中的单项、移除任意附件、重试单个失败项或批量重试全部失败项。发布前必须等待全部上传成功；失败或取消的附件必须重试或移除。纯文字动态不受影响。

上传使用 Bearer Token 和字段名 `file`。队列默认并发数为 3，成功附件不会因其他附件失败而重复上传，最终 `mediaIds` 始终按原选择顺序提交。

## 测试步骤

自动化验证：

```powershell
cd next
npm test
npm run build
```

微信开发者工具中建议按以下顺序验证：

1. 登录后分别选择相册图片、拍照和相册 MP4；检查预览和进度。
2. 选择三张图片，制造第二张失败，确认第一、第三张成功后只重试第二张，发布顺序仍为 1、2、3。
3. 上传时点击发布，确认提示“请等待上传完成”。
4. 保留失败项点击发布，确认提示重试或移除；移除后可发布。
5. 验证 10MB 图片、30MB 视频边界，以及超限、错误格式、10 张图片和图片视频混发提示。
6. 断网后观察单项失败，恢复网络后单项或批量重试。
7. 发布失败后确认文字和成功附件仍保留，再次发布不会重复上传成功附件。
8. 编辑已有作品，保留、移除或新增附件后保存；再验证纯文字动态。

自动化队列测试使用可控的 `wx.uploadFile` 替身；服务端测试使用真实临时 HTTP 服务和 multipart 上传。相机权限、相册权限、后台切换、临时文件存活时间和不同手机的 MP4 解码兼容性仍需开发者工具及真机验收。

## 与 PR #127 草稿功能对接

不要在草稿模块内复制上传实现。编辑页提供以下稳定接口：

```js
this.getMediaAttachments();
// [{ id, type, url, localPath, status }]

this.getMediaSnapshot();
// 完整队列状态，含 clientId、order、progress、error、size 等 UI 字段

this.restoreMediaAttachments(attachments, { autoUpload: true });
```

建议成员 1 按以下方式接入：

1. 保存草稿时调用 `getMediaAttachments()`，保持返回数组顺序，不要自行按 ID 排序。
2. 页面恢复后调用 `restoreMediaAttachments(draft.media, { autoUpload: true })`。
3. `status: "uploaded"` 且带有效 `id` 的附件会直接恢复，绝不会再次上传。
4. 没有后端 ID、但有 `localPath` 的本地附件会按状态恢复；上次处于 `uploading` 的项会转为 `failed` 并提示重新上传，因为不能保证小程序退出后的上传任务仍在运行。
5. 如果只想恢复界面而暂不继续等待项，省略 `autoUpload`，之后由用户触发失败项重试。
6. 草稿的公开兼容字段保持 `{ id, type, url, localPath, status }`；不要依赖队列内部 `clientId` 跨页面保持不变。
7. 合并 `editor.js` 冲突时，保留成员 1 的草稿保存/恢复时机，把上述三个页面方法接入对应生命周期；不要改写 `upload-queue.js` 的状态机。

页面 `onHide` 不会取消队列，页面实例仍存活时状态会保留。`onUnload` 会中止活动上传并隔离迟到回调；草稿代码如需在退出时保存，应先调用 `getMediaAttachments()`，再销毁页面。
