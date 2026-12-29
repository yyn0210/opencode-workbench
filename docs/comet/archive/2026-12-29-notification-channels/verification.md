---
generated_from_state_version: 8
---

# 验证

## 当前结果

- 结果: **已归档**
- 验证情况: **已完成检查，验证结果已确认**
- 目标周期: 1
- 迭代: 1
- 验证器尝试次数: 1
- 完成时间: 2026-12-29T12:13:04.386Z
- 摘要: 候选实现完整覆盖通知渠道（email/wecom）管理 API 与校验持久化、确认头与脱敏安全、SMTP 与企业微信发送及错误映射、告警全局分发与失败隔离、notification_delivery 记录与查询、测试发送、Web 通知渠道页/告警投递状态/设置入口及 SSE 刷新，兼容既有功能；runtime 的 typecheck/build/test 均通过，A1–A9 全部满足，判定 pass，仅存在若干非阻塞风险与测试深度提示。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | 通知渠道管理 API：`GET/POST/PATCH/DELETE /api/notification-channels` 支持 email 与 wecom 渠道的新增、查询、部分更新（类型不可变，密码/webhook 留空保留原值）、删除与 `enabled`/`selected` 切换；输入校验（名称非空、类型合法、email 的 host/port/from/to/username+password 组合、wecom 的 http(s) webhookUrl）失败返回可读 400，未知 id 返回 404；变更持久化到数据目录 `channels.json` 并在重启后恢复。 | src/notifications/service.ts 实现 GET/POST/PATCH/DELETE 渠道接口与校验（名称非空≤100、类型 email/wecom、email 的 host/port 默认 587/secure/from/to/username+password 组合、wecom 的 http(s) webhookUrl），PATCH 为部分更新且类型不可变、password/webhookUrl 留空或省略保留原值，未知 id 返回 404；store.ts 以 version:1 的 channels.json 原子写入（临时文件+rename、mode 0600）并在重启后通过新建 store 读取恢复；app.ts 路由与错误映射完整，测试覆盖创建/校验/部分更新/删除/持久化。 |
| A2 | passed | brief.md | 渠道写接口安全：POST/PATCH/DELETE/test 缺 `X-OCW-Confirm: true` 返回 400 且无副作用；GET/POST/PATCH 响应、SSE 与页面只返回脱敏配置（不含 SMTP password、企业微信 webhook key/完整 URL 密钥）；`channels.json` 以 0600 写入；用测试假密码与假 webhook key 走通创建、测试发送与告警发送后，API/SSE/日志/`workbench.db` 中均不出现这些密钥值。 | app.ts 对 POST/PATCH/DELETE/test 在解析 body 与服务调用前校验 X-OCW-Confirm: true，缺失返回 400 且无副作用；views/types 的 ChannelView 仅返回 hasPassword 或 webhookUrlMasked（key 替换为 ***、去 userinfo），SSE 事件仅含 action/channelId 与脱敏后的 error；channels.json 以 0600 原子写入且静态服务仅暴露 dist/web；投递表无密钥列，错误文本经 redact.ts 替换密码/webhook URL及 key（含 URL 编码形式）；测试用假密码与假 webhook key 验证 API/SSE/health/DB 字节/静态请求均不泄露。 |
| A3 | passed | brief.md | 邮箱渠道发送（SMTP）：用本地 fake SMTP 服务配置邮箱渠道并测试发送，SMTP 收到从 `from` 发往全部 `to` 的邮件，主题与正文包含级别、账号、meter、阈值、触发值、数据来源、触发时间；配置了用户名/密码时使用 SMTP 认证；连接失败/认证失败/超时返回可读失败原因并记为 failed 投递记录，不产生未捕获异常。 | email.ts 使用 nodemailer 按 host/port/secure 发送（连接 10s、greeting 10s、socket 15s 超时），有 username 时使用 auth(user/password)，from 为配置值、to 为全部收件人；types.ts 生成主题含 OpenCode Workbench、级别中文标签、账号、meterKey、触发百分比，正文含级别、账号、指标、阈值、触发值、来源（official=官方）、触发时间、重置时间（无则重置时间未知）；发送异常统一包装为脱敏的“邮件发送失败：...”并在 attempt 中捕获写入 failed 记录，不产生未捕获异常；tests/notifications.test.ts 用本地 fake SMTP 验证了收件人、认证、主题正文与认证失败脱敏。 |
| A4 | passed | brief.md | 企业微信群机器人发送：用本地 fake 企业微信 HTTP 服务配置渠道并测试发送，收到发往 webhook 的 POST JSON（`msgtype:"markdown"`，content 含级别、账号、meter、阈值、触发值、来源、时间）；HTTP 非 2xx、网络错误或响应 `errcode != 0` 映射为可读失败原因并记为 failed 投递记录，错误文本不含 webhook key。 | wecom.ts 向 webhookUrl POST JSON（msgtype:markdown，markdown.content 含标题/级别/账号/指标/阈值/触发值/来源/时间/重置时间），头含 content-type: application/json 与 user-agent: OpenCode-Workbench/0.1，10s AbortController 超时；HTTP 非 2xx 映射为“企业微信发送失败：HTTP <status>”，非 JSON、errcode!=0 映射为“企业微信发送失败：<errmsg> (errcode=<n>)”，网络错误/超时映射为中文提示，所有错误经 extractWebhookSecrets+redactSecrets 去除完整 URL/key，attempt 捕获后记为 failed 投递，不抛未捕获异常；集成测试用本地 fake 企业微信验证请求格式、errcode 错误脱敏与测试发送。 |
| A5 | passed | brief.md | 告警分发与选择：告警事件写入后仅向 `enabled && selected` 的渠道发送外部通知；未选择/未启用的渠道不发送；`notifyEnabled=false` 时不发送且不记录投递；同一告警窗口去重后重复轮询不重复发送，窗口重置产生的新告警会再次发送；某渠道失败不影响其他渠道发送、告警事件写入与后续轮询。 | service.ts sendAlert 读取 notifyEnabled，为 false 时直接返回不发不收；仅筛选 enabled && selected 渠道；每个渠道 attempt 单独 try/catch 并写 notification_delivery（kind=alert、eventId=alert.id、快照名称/类型、status、脱敏 error、summary、attemptedAt）并广播 notification.delivery；notifyAlerts 异步执行并记录 pending，不阻塞 poller，失败被隔离；poller.ts 仅在 engine.evaluate 产生新告警事件（窗口去重后）时调用 notifyAlerts，重复轮询不重复发送，窗口重置新事件会再次触发；测试覆盖选择过滤、失败隔离、notifyEnabled=false 不记录、重复刷新不重复发送。 |
| A6 | passed | brief.md | 投递记录：每次告警通知和测试发送都写入 `notification_delivery`（含 channelId、渠道名称/类型快照、kind、eventId、status `sent\|failed`、error、summary、attemptedAt），`GET /api/notification-deliveries?limit&channelId` 按时间倒序返回记录，渠道列表包含 `lastDelivery`；记录与数据库中不含任何渠道密钥。 | db.ts 创建 notification_delivery 表，列为 id、channel_id、channel_name、channel_type、kind、event_id、status、error、summary、attempted_at，无密钥列；repository.ts insert/list/getLatest 实现按 attempted_at DESC, id DESC 排序、limit 默认 50 且限制 1–500、支持 channelId 过滤；app.ts 提供 GET /api/notification-deliveries?limit&channelId，渠道列表 ChannelView 附带 lastDelivery；测试验证排序、limit、channelId 过滤、lastDelivery 以及投递文本不含密钥。 |
| A7 | passed | brief.md | 测试发送：`POST /api/notification-channels/:id/test` 需确认头，使用示例告警内容立即通过该渠道发送并返回 `{ok, delivery\|error}`（发送失败时 HTTP 200 且 `ok:false` 带可读错误）；成功/失败均记录一条 `kind:"test"` 投递；未知渠道 404。 | app.ts 的 POST /api/notification-channels/:id/test 要求确认头（缺失 400），调用 service.testChannel：未知渠道 404；发送使用固定示例告警并标明“测试通知”，不受 enabled/selected/notifyEnabled 限制；成功返回 HTTP 200 {ok:true, delivery}，失败返回 HTTP 200 {ok:false, error, delivery} 且 delivery.status=failed、error 为脱敏可读错误；无论成败都写入 kind=test、eventId=null 的投递并广播 notification.delivery；测试覆盖成功/失败/404/缺确认头。 |
| A8 | passed | brief.md | Web 通知渠道管理：构建后的 Web 新增“通知渠道”导航页 `/notifications`，可查看渠道列表、添加/编辑/删除渠道、切换启用与“用于告警”、触发测试发送并查看结果与投递历史；告警页事件列表展示每个事件的通知投递状态；设置页通知开关说明覆盖外部渠道；页面经 SSE（`channel.changed`/`notification.delivery`）或事件刷新自动更新。 | App.tsx 导航新增“通知渠道”并映射 /notifications，订阅 channel.changed 与 notification.delivery 递增 tick；Notifications.tsx 展示渠道列表（名称、类型中文标签、脱敏配置摘要、启用/用于告警开关、最近投递状态/时间）、新增/编辑表单（按类型显示 SMTP 或 webhook 字段、编辑时密码/webhook 留空不改）、删除、测试发送结果提示及投递历史表；Alerts.tsx 事件列表按 eventId 关联投递展示渠道名称与成功/失败或“未发送”；Settings.tsx 通知开关标注“启用告警通知（站内 + 外部渠道）”并提供通知渠道页入口；dist/web 构建产物包含“通知渠道”文案，无外部 CDN/字体，原五视图路由可用。 |
| A9 | passed | brief.md | 兼容与构建：现有告警规则/事件、限额、账号、用量、设置 API 与原有五视图行为保持兼容；`npm run build`、`npm run typecheck`、`npm test` 全部通过，新增测试覆盖通知渠道相关路径且不依赖真实外网。 | Runtime 已执行 typecheck、build、test 均 passed 且 exit 0，dist/web 与 dist/cli.mjs 均晚于所有源码/测试文件（构建为最新）；既有 five-view、账号/限额/用量/告警规则/事件/设置 API 与 schema 保持兼容（WorkbenchSettings 字段与默认值未变，alert_rule/alert_event 不变，健康接口仅追加 channels 计数）；新增测试使用本地 fake SMTP、fake 企业微信与 fake Console（127.0.0.1），不访问真实外网/真实邮箱或企业微信；cli-smoke 验证 /notifications 路由与前端产物。 |

## 检查

| 检查 | 命令 | 工作目录 | 状态 | 退出码 | 耗时 |
| --- | --- | --- | --- | ---: | ---: |
| npm run typecheck | run typecheck | . | passed | 0 | 3624 ms |
| npm run build | run build | . | passed | 0 | 3439 ms |
| npm test | run test | . | passed | 0 | 6514 ms |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- typecheck: passed — npm run typecheck：tsc --noEmit 无错误
- build: passed — npm run build 成功：vite 生成 dist/web/（含通知渠道页面），esbuild 生成 dist/cli.mjs（external better-sqlite3/nodemailer）
- test: passed — npm test：8 个测试文件 / 51 项测试全部通过（新增 tests/notifications.test.ts 7 项，更新 tests/store.test.ts 与 tests/cli-smoke.test.ts）
- 已知限制: 未对真实 SMTP 服务器或真实企业微信群机器人做端到端发送，使用本地 fake SMTP 与 fake 企业微信 HTTP 服务验证协议、认证、错误映射与脱敏；生产 SMTP 的 TLS/STARTTLS 行为依赖 nodemailer 默认实现。
- 已知限制: 未做浏览器自动化 E2E；通知渠道页面通过 npm run build、/notifications SPA 路由 smoke 与构建产物字符串断言验证，交互逻辑经代码核查。
- 已知限制: 通知投递记录目前全部保留（未加入自动清理策略），记录仅含元数据且不含密钥。

## 阻塞项

_无。_

## 风险与跳过的工作

- channels.json 未加入 .gitignore（.gitignore 仅忽略 accounts.json）；默认 dataDir 在仓库外，但若用户将 OCW_DATA_DIR 指向仓库内存在被误提交密钥的风险。
- 集成测试未在网络上直接覆盖 SMTP 连接拒绝/超时与 WeCom HTTP 500/网络超时分支（helpers 提供 http500 模式但未被测试使用）；这些分支在代码中有明确映射与脱敏，属测试覆盖深度问题而非功能缺陷。
- chmod 0600 在 Windows 上为 best-effort 无效操作，相关权限测试在 win32 跳过；0600 权限保证仅适用于 POSIX 平台。
- 告警页仅拉取最近 200 条投递记录用于按 eventId 关联，更早事件的投递状态可能显示为“未发送”。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | pass | — | 候选实现完整覆盖通知渠道（email/wecom）管理 API 与校验持久化、确认头与脱敏安全、SMTP 与企业微信发送及错误映射、告警全局分发与失败隔离、notification_delivery 记录与查询、测试发送、Web 通知渠道页/告警投递状态/设置入口及 SSE 刷新，兼容既有功能；runtime 的 typecheck/build/test 均通过，A1–A9 全部满足，判定 pass，仅存在若干非阻塞风险与测试深度提示。 | 2026-12-29T12:13:04.386Z |



## 结论

候选实现完整覆盖通知渠道（email/wecom）管理 API 与校验持久化、确认头与脱敏安全、SMTP 与企业微信发送及错误映射、告警全局分发与失败隔离、notification_delivery 记录与查询、测试发送、Web 通知渠道页/告警投递状态/设置入口及 SSE 刷新，兼容既有功能；runtime 的 typecheck/build/test 均通过，A1–A9 全部满足，判定 pass，仅存在若干非阻塞风险与测试深度提示。
