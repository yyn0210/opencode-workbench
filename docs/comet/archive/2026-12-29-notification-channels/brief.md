# 目标

为 OpenCode Workbench 增加通知渠道管理：内置**邮箱**与**企业微信**两类通知渠道，支持在 Web 中新增、编辑、删除、启用渠道，并将选中的渠道用于告警通知；告警事件写入后通过选中的渠道发送外部通知，记录每次发送结果与失败原因。现有站内告警、限额总览、安全基线与五视图保持不变。

# 范围

- **通知渠道管理**：渠道的新增、查询、编辑（部分更新）、删除、启用/停用、`selected`（用于告警）切换；内置渠道类型为 `email`（标准 SMTP）与 `wecom`（企业微信群机器人 Webhook）。
- **渠道配置存储**：完整配置（含 SMTP 密码、企业微信 webhook 地址/key）保存在数据目录的 `channels.json`（0600、原子写入），沿用 `accounts.json` 模式；密钥不写入 `workbench.db`，不出现在 API/SSE/日志/静态资源中，API 只返回脱敏配置。更新渠道时留空密钥字段表示保留原值。
- **告警通知分发**：告警引擎写入新告警事件后，向所有 `enabled && selected` 的渠道发送通知；未选择或未启用的渠道不发送；`notifyEnabled=false` 时不发送且不记录投递；单个渠道发送失败不影响其他渠道、告警记录与轮询。
- **通知内容**：包含告警级别（warning=预警 / critical=严重）、账号名称、meter key、阈值、触发值、数据来源、触发时间、重置时间（未知则说明）。邮件通过 SMTP 发送文本/HTML 邮件；企业微信通过群机器人 webhook 发送 markdown 消息。
- **发送结果记录**：每次告警通知与测试发送都写入 `notification_delivery` 表（channelId、渠道名称/类型快照、kind、eventId、status、error、summary、attemptedAt），不存密钥；提供投递记录查询 API，渠道列表包含最近一次投递结果。
- **测试发送**：对单个渠道执行测试发送（使用示例告警内容），返回成功/失败结果并记录一条 `kind="test"` 投递。
- **Web UI**：新增“通知渠道”导航页（`/notifications`）完成渠道管理与投递记录查看；告警页事件列表展示通知投递状态；设置页通知开关说明覆盖外部渠道；通过 SSE 刷新。
- **测试**：本地 fake SMTP 服务与 fake 企业微信 HTTP 服务验证协议与错误映射；覆盖渠道校验、脱敏、告警分发、确认头、密钥不落库与兼容性。

## 目录结构

### 新建

- `src/notifications/types.ts` — 通知渠道类型（email/wecom）、渠道配置与脱敏视图、投递记录与校验相关类型。
- `src/notifications/store.ts` — `channels.json` 本机持久化（0600、原子写入、密钥仅在文件中）。
- `src/notifications/email.ts` — 邮箱渠道 SMTP 发送实现（`nodemailer`）与错误映射。
- `src/notifications/wecom.ts` — 企业微信群机器人 webhook 发送实现与响应/错误映射。
- `src/notifications/service.ts` — 渠道管理（增删改查/测试发送/视图）与告警通知分发（渠道选择、发送、记录投递、SSE 事件）。
- `src/web/pages/Notifications.tsx` — 通知渠道管理页面（渠道列表、表单、启用/用于告警切换、测试发送、投递历史）。
- `tests/notifications.test.ts` — 渠道校验/存储/脱敏、SMTP 与企业微信发送、告警分发与失败记录、投递记录测试。

### 修改

- `src/core/types.ts` — 增加通知渠道、投递记录领域类型。
- `src/core/config.ts` — 增加 `channelsPath`（数据目录下 `channels.json`）。
- `src/server/workbench.ts` — 组装通知渠道存储、通知服务，注入 poller 与 tests 可见的 flush。
- `src/server/app.ts` — 新增 `/api/notification-channels` CRUD、`/:id/test`、`/api/notification-deliveries`，校验输入与 `X-OCW-Confirm`。
- `src/server/views.ts` — 渠道脱敏视图、投递记录视图；健康摘要补充渠道计数。
- `src/server/sse.ts` — 新增 `channel.changed`、`notification.delivery` 事件类型。
- `src/scheduler/poller.ts` — 告警事件产生后异步触发通知分发，失败不影响轮询。
- `src/store/db.ts` — 新增 `notification_delivery` 表（无任何密钥列）。
- `src/store/repository.ts` — 投递记录写入/查询（支持 limit 与 channelId 过滤）。
- `src/web/App.tsx` — 新增“通知渠道”导航与 `/notifications` 路由，订阅新 SSE 事件。
- `src/web/api.ts` — 通知渠道与投递记录类型、API 封装。
- `src/web/pages/Alerts.tsx` — 事件列表展示通知投递状态（成功/失败/未发送）。
- `src/web/pages/Settings.tsx` — 通知开关文案说明与通知渠道页入口。
- `src/web/styles.css` — 渠道表单、状态标签等补充样式（优先复用现有类）。
- `package.json` / `package-lock.json` — 增加 `nodemailer` 依赖（及 TypeScript 类型，如需要）。
- `README.md` — 通知渠道配置、API、投递记录与安全说明。
- `tests/helpers.ts` — fake SMTP 服务与 fake 企业微信 webhook 辅助。
- `tests/server.test.ts` / `tests/store.test.ts` — 新 API、安全/不泄露密钥、存储表与兼容性测试。

### 删除

无

### 明确不建

- 短信、钉钉、飞书、Slack、自定义 Webhook、浏览器/系统通知 — 本次内置范围仅邮箱与企业微信。
- 通知策略编排、升级链、静默期、重试队列 — 首版按告警事件即时发送并记录结果。
- 按告警规则的渠道选择或按级别过滤 — 已确认为全局选择（渠道上的 `enabled` + `selected`）。
- 渠道导入/导出接口与云端转发服务 — 沿用本机文件存储与既有安全约束。
- 修改现有五视图的信息架构或移除站内告警 — 现有行为保持不变。

# 非目标

- 不引入多用户、登录或云端转发服务；渠道配置仍为本机单用户。
- 不做通知渠道的远程同步/共享。
- 不改动现有告警判定、窗口去重与规则模型（除新增外部通知分发外）。
- 不提供 Web 表单以外的凭证导入/导出。
- 不发送除告警事件与测试发送以外的通知（如用量日报、账号变更通知）。
- 不支持企业微信自建应用消息、不实现 SMTP 邮件模板编辑或附件。

# 验收示例

- 通知渠道管理 API：`GET/POST/PATCH/DELETE /api/notification-channels` 支持 email 与 wecom 渠道的新增、查询、部分更新（类型不可变，密码/webhook 留空保留原值）、删除与 `enabled`/`selected` 切换；输入校验（名称非空、类型合法、email 的 host/port/from/to/username+password 组合、wecom 的 http(s) webhookUrl）失败返回可读 400，未知 id 返回 404；变更持久化到数据目录 `channels.json` 并在重启后恢复。
- 渠道写接口安全：POST/PATCH/DELETE/test 缺 `X-OCW-Confirm: true` 返回 400 且无副作用；GET/POST/PATCH 响应、SSE 与页面只返回脱敏配置（不含 SMTP password、企业微信 webhook key/完整 URL 密钥）；`channels.json` 以 0600 写入；用测试假密码与假 webhook key 走通创建、测试发送与告警发送后，API/SSE/日志/`workbench.db` 中均不出现这些密钥值。
- 邮箱渠道发送（SMTP）：用本地 fake SMTP 服务配置邮箱渠道并测试发送，SMTP 收到从 `from` 发往全部 `to` 的邮件，主题与正文包含级别、账号、meter、阈值、触发值、数据来源、触发时间；配置了用户名/密码时使用 SMTP 认证；连接失败/认证失败/超时返回可读失败原因并记为 failed 投递记录，不产生未捕获异常。
- 企业微信群机器人发送：用本地 fake 企业微信 HTTP 服务配置渠道并测试发送，收到发往 webhook 的 POST JSON（`msgtype:"markdown"`，content 含级别、账号、meter、阈值、触发值、来源、时间）；HTTP 非 2xx、网络错误或响应 `errcode != 0` 映射为可读失败原因并记为 failed 投递记录，错误文本不含 webhook key。
- 告警分发与选择：告警事件写入后仅向 `enabled && selected` 的渠道发送外部通知；未选择/未启用的渠道不发送；`notifyEnabled=false` 时不发送且不记录投递；同一告警窗口去重后重复轮询不重复发送，窗口重置产生的新告警会再次发送；某渠道失败不影响其他渠道发送、告警事件写入与后续轮询。
- 投递记录：每次告警通知和测试发送都写入 `notification_delivery`（含 channelId、渠道名称/类型快照、kind、eventId、status `sent|failed`、error、summary、attemptedAt），`GET /api/notification-deliveries?limit&channelId` 按时间倒序返回记录，渠道列表包含 `lastDelivery`；记录与数据库中不含任何渠道密钥。
- 测试发送：`POST /api/notification-channels/:id/test` 需确认头，使用示例告警内容立即通过该渠道发送并返回 `{ok, delivery|error}`（发送失败时 HTTP 200 且 `ok:false` 带可读错误）；成功/失败均记录一条 `kind:"test"` 投递；未知渠道 404。
- Web 通知渠道管理：构建后的 Web 新增“通知渠道”导航页 `/notifications`，可查看渠道列表、添加/编辑/删除渠道、切换启用与“用于告警”、触发测试发送并查看结果与投递历史；告警页事件列表展示每个事件的通知投递状态；设置页通知开关说明覆盖外部渠道；页面经 SSE（`channel.changed`/`notification.delivery`）或事件刷新自动更新。
- 兼容与构建：现有告警规则/事件、限额、账号、用量、设置 API 与原有五视图行为保持兼容；`npm run build`、`npm run typecheck`、`npm test` 全部通过，新增测试覆盖通知渠道相关路径且不依赖真实外网。

# 约束与不变量

- 安全基线：渠道密钥（SMTP 密码、企业微信 webhook key/地址）不写入 `workbench.db`、不出现在 API/SSE/日志/静态资源；API 只返回脱敏或存在性标志；`channels.json` 权限 0600 并原子写入；错误文本必须脱敏，不能包含凭证。
- 原有站内告警行为、告警判定/窗口去重/规则 API、限额轮询与现有五视图不能被破坏；外部通知发送异步执行且逐渠道隔离失败，不能阻塞轮询或丢弃告警记录。
- 仅监听 127.0.0.1、Host/Origin 校验、写接口 `X-OCW-Confirm: true` 对新增写接口同样适用。
- 测试不依赖真实外网：使用本地 fake SMTP 服务（127.0.0.1 临时端口）与 fake 企业微信 HTTP 服务；不向真实邮箱/企业微信发送测试消息。
- 企业微信 HTTP 请求与 SMTP 发送设置明确超时（约 10–15s）与 `User-Agent`，不引入遥测；错误映射为可读中文提示。

# 决策

- **Q1 企业微信接入方式**：企业微信群机器人 Webhook（`POST {webhookUrl}`，body `{"msgtype":"markdown","markdown":{"content":"..."}}`，校验响应 `errcode === 0`）。不实现自建应用消息。
- **Q2 渠道选择粒度**：全局选择 — 渠道上提供 `enabled`（启用）与 `selected`（用于告警）两个布尔字段；告警发送到所有 `enabled && selected` 的渠道；不按规则或级别筛选。
- **Q3 发送记录**：记录每次发送 — 告警通知与测试发送都持久化 `notification_delivery` 记录并在 Web 展示历史。
- 渠道配置存储在数据目录的 `channels.json`（0600、原子写入），不复用 `workbench.db` 存密钥；投递记录元数据存 `workbench.db`（无密钥列）。
- 现有 `notifyEnabled` 设置作为告警通知总开关：关闭时不再向外部渠道发送且不记录投递；渠道自身的 `enabled` 与 `selected` 分别控制可用性与是否被选中接收告警。
- 新增独立导航页面 `/notifications`（通知渠道）管理渠道与投递历史；告警页展示每个事件的投递状态。
- 邮箱渠道使用标准 SMTP（`host`、`port` 默认 587、`secure` 默认 false、`username`/`password` 可选成对（有用户名时密码必填）、`from`、`to` 数组至少 1 项），通过 `nodemailer` 发送。
- 渠道 `id` 由服务端生成（如 `ch_<随机 hex>`），`type` 创建后不可修改；PATCH 为部分更新，email 的 `password` 留空或省略保留原值，wecom 的 `webhookUrl` 留空或省略保留原值。
- 现有告警引擎、`alert_event` 与规则 API 保持不变；通知分发在告警事件写入成功后异步触发，同一告警事件只触发一次。
- 现有 `WorkbenchSettings` 与 `alert_rule`/`alert_event` 的结构与接口保持兼容；新增 SSE 事件为 `channel.changed`（`{action, channelId?}`）与 `notification.delivery`（`{deliveryId, channelId, kind, status, error}`）。
