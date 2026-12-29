# OpenCode Workbench 通知渠道完整规格

本规格描述通知渠道能力实现后的完整行为：在工作台内管理**邮箱（SMTP）**与**企业微信（群机器人 Webhook）**两类通知渠道，并在告警事件产生时通过选中的渠道发送外部通知、记录每次投递结果。所有 HTTP API 仅监听 `127.0.0.1`（默认 4310），返回 UTF-8 JSON（SSE 除外），错误响应统一为 `{ "error": string }`；所有时间为毫秒时间戳。渠道配置（含密钥）保存在数据目录的 `channels.json`（权限 0600），密钥不进入 `workbench.db`、API 响应、SSE、日志或静态资源；投递记录保存在 `workbench.db` 的 `notification_delivery` 表且不含密钥。

## Scenario: 通知渠道管理 API 与持久化

Given 服务启动并初始化数据目录（可配置 `channelsPath` 默认 `<dataDir>/channels.json`）
When 调用通知渠道 API：`GET /api/notification-channels`、`POST /api/notification-channels`、`PATCH /api/notification-channels/:id`、`DELETE /api/notification-channels/:id`
Then `GET` 返回 `{ "items": ChannelView[] }`（按创建顺序），`ChannelView` 字段为 `id`、`name`、`type`（`email|wecom`）、`enabled`、`selected`、`createdAt`、`updatedAt`、`config`（脱敏配置）、`lastDelivery`（最近一条投递记录或 `null`）；`POST` body `{ name, type, config, enabled?, selected? }` 校验通过后生成 `id`（`ch_` 前缀随机 hex）、默认 `enabled=true`、`selected=false`、写入 `channels.json` 并返回 `{ "ok": true, "item": ChannelView }`；`PATCH` body 为部分字段 `{ name?, enabled?, selected?, config? }`（`type` 不可变，传入不同 `type` 返回 400），未提供的字段保持原值，email 的 `password` 留空或省略保留原密码、wecom 的 `webhookUrl` 留空或省略保留原 webhook，合并后校验并返回 `{ "ok": true, "item": ChannelView }`；`DELETE` 从 `channels.json` 移除渠道并返回 `{ "ok": true }`（保留历史投递记录）；未知 `id` 的 PATCH/DELETE 返回 404；`channels.json` 为 `{ "version": 1, "channels": [...] }`，以临时文件+重命名原子写入并设置 0600 权限，重启后渠道配置完整恢复；文件不存在视为空列表。输入校验（400 可读错误）：`name` 为非空字符串且 ≤100 字符；`type` 仅 `email`/`wecom`；`enabled`/`selected` 为布尔；email 的 `config` 要求 `host` 非空、`port` 为 1–65535 整数（默认 587）、`secure` 布尔（默认 false）、`from` 非空、`to` 为非空字符串数组且至少 1 项、`username`/`password` 为字符串且当 `username` 非空时最终密码必须非空（`password` 可选）；wecom 的 `config` 要求 `webhookUrl` 为合法 `http://` 或 `https://` URL（更新时留空保留原值）。`ChannelView.config` 脱敏：email 为 `{ host, port, secure, username, from, to, hasPassword }`（永不包含 `password`）；wecom 为 `{ hasWebhook, webhookUrlMasked }`（URL 中 `key` 查询参数值替换为 `***`，去除 userinfo，无法解析时为 `***`）。
验收：A1

## Scenario: 渠道密钥与写接口安全

Given 通知渠道可能保存 SMTP 密码与企业微信 webhook 地址/key
When 调用渠道写接口、读取渠道视图或执行发送
Then `POST /api/notification-channels`、`PATCH /api/notification-channels/:id`、`DELETE /api/notification-channels/:id` 与 `POST /api/notification-channels/:id/test` 缺少请求头 `X-OCW-Confirm: true` 时返回 400 `{error}` 且不产生任何副作用；所有渠道 API 响应、SSE 事件与 Web 页面中不出现 SMTP 密码、企业微信 webhook key 或完整 webhook URL；用测试假密码与假 webhook key 完成创建、测试发送与告警发送后，`workbench.db` 文件字节中不出现这些密钥值，且 `notification_delivery` 表没有任何保存密钥/令牌的列；`channels.json` 以 0600 权限保存完整配置（含密钥），但不会被静态资源服务暴露（请求 `/channels.json` 不返回其内容）；发送失败时记录的错误文本经过脱敏，不包含密码或 webhook key/URL；日志输出中不出现密钥。
验收：A2

## Scenario: 邮箱（SMTP）渠道发送

Given 存在一个启用/任意状态的 `email` 类型渠道，配置了 `host`、`port`、`secure`、`username`、`password`、`from`、`to`
When 触发测试发送或告警通知发送
Then 使用 SMTP 连接 `host:port`（`secure=true` 使用隐式 TLS，`secure=false` 在服务器支持时使用 STARTTLS）发送邮件；当 `username` 非空时以 SMTP AUTH（`user=username`、`pass=password`）认证；邮件 `from` 为配置的 `from`，收件人为 `to` 数组全部地址；告警邮件主题包含 `OpenCode Workbench`、级别中文标签（`warning`→`预警`、`critical`→`严重`）、账号名称（无名称时为 credentialId）、`meterKey` 与触发百分比；正文文本包含级别、账号、指标（meterKey）、阈值（%）、触发值（%）、数据来源（`official` 显示“官方”）、触发时间与重置时间（无则“重置时间未知”）；测试发送使用固定示例告警内容并在主题/正文标明“测试通知”；连接失败、认证失败、超时或 SMTP 拒绝映射为可读中文错误（`邮件发送失败：...`，保留错误码/摘要、不含密码）并写入一条 `status="failed"` 投递记录，不抛出未捕获异常；成功写入 `status="sent"` 投递记录。
验收：A3

## Scenario: 企业微信群机器人发送

Given 存在一个 `wecom` 类型渠道，配置了 `webhookUrl`
When 触发测试发送或告警通知发送
Then 向 `webhookUrl` 发送 `POST` 请求，头包含 `content-type: application/json` 与 `user-agent: OpenCode-Workbench/0.1`，请求体为 `{ "msgtype": "markdown", "markdown": { "content": "..." } }`，超时约 10 秒；markdown 内容包含标题（`OpenCode Workbench` 与级别中文标签/“测试通知”）以及账号、指标、阈值、触发值、数据来源、触发时间、重置时间（无则说明未知）；HTTP 非 2xx 响应映射为可读错误（如 `企业微信发送失败：HTTP 500`）；响应为 JSON 且 `errcode` 非 0 时映射为 `企业微信发送失败：<errmsg> (errcode=<n>)`；网络错误/超时映射为可读中文错误；所有错误文本不含 webhook key/完整 URL，发送成功与失败分别写入 `sent`/`failed` 投递记录，不抛出未捕获异常。
验收：A4

## Scenario: 告警通知分发与全局选择

Given 告警引擎写入新的 `alert_event`（按既有窗口去重规则仅在首次命中时产生），存在若干通知渠道与 `notifyEnabled` 设置
When 轮询或手动刷新产生告警事件
Then 仅当 `settings.notifyEnabled=true` 时执行外部通知分发：遍历所有 `enabled=true && selected=true` 的渠道并逐个发送该告警通知；`notifyEnabled=false` 时不发送且不写入投递记录；`enabled=false` 或 `selected=false` 的渠道不发送；每个被尝试的渠道写入一条 `notification_delivery`（`kind="alert"`、`eventId=alert.id`、渠道名称/类型快照、`status="sent|failed"`、`error`、`summary`、`attemptedAt`），并广播 SSE `notification.delivery`（`{deliveryId, channelId, kind, status, error}`）；单个渠道发送失败只记录该渠道的 failed 投递，不影响其他渠道发送、告警事件写入与轮询流程；告警分发异步执行/超时受限，不阻塞轮询完成；同一告警窗口重复轮询不产生新事件也不重复发送；窗口重置后新告警事件再次触发发送；`summary` 为包含账号、meterKey、级别与触发值的简短摘要（不含密钥）。
验收：A5

## Scenario: 投递记录与查询 API

Given 已产生若干告警通知与测试发送
When 调用 `GET /api/notification-deliveries?limit=N&channelId=<id>` 并读取 `GET /api/notification-channels`
Then `workbench.db` 创建 `notification_delivery` 表（列：`id`、`channel_id`、`channel_name`、`channel_type`、`kind`、`event_id`、`status`、`error`、`summary`、`attempted_at`，无密钥列）；投递查询返回 `{ "items": DeliveryView[] }`，每项字段为 `id`、`channelId`、`channelName`、`channelType`、`kind`（`alert|test`）、`eventId`（number 或 null）、`status`（`sent|failed`）、`error`（string 或 null）、`summary`、`attemptedAt`，按 `attemptedAt DESC, id DESC` 排序；`limit` 默认 50、范围 1–500（非法值按默认处理），`channelId` 仅返回该渠道记录；渠道列表每项 `lastDelivery` 为该渠道最新投递记录或 `null`；记录中不出现任何渠道密钥。
验收：A6

## Scenario: 测试发送

Given 已存在一个有效渠道（无论其 `enabled`/`selected` 状态）
When 调用 `POST /api/notification-channels/:id/test`（带 `X-OCW-Confirm: true`）
Then 使用固定的示例告警内容立即通过该渠道发送（不要求 `enabled`/`selected` 为 true，也不受 `notifyEnabled=false` 阻止）；成功时返回 HTTP 200 `{ "ok": true, "delivery": DeliveryView }`；发送失败时返回 HTTP 200 `{ "ok": false, "error": string, "delivery": DeliveryView }`，其中 `delivery.status="failed"`、`error` 为可读脱敏错误；无论成功失败均持久化一条 `kind="test"`、`eventId=null`、`summary` 标明测试通知的投递记录并广播 `notification.delivery`；未知渠道返回 404；缺少确认头返回 400。
验收：A7

## Scenario: Web 通知渠道页面与告警投递展示

Given `npm run build` 生成 `dist/web/` 且 `ocw serve` 正在运行
When 访问 Web UI 的 `/notifications`、`/alerts`、`/settings` 及原有五个路由 `/`、`/accounts`、`/usage`、`/alerts`、`/settings`
Then 侧边导航新增“通知渠道”入口并渲染通知渠道页面：展示渠道列表（名称、类型中文标签 邮箱/企业微信、启用、用于告警、脱敏配置摘要、最近投递状态/时间）、提供新增/编辑表单（按类型显示 SMTP 字段或 webhook 字段；编辑时密钥留空表示不修改）、可切换 `enabled` 与 `selected`、删除渠道、点击测试发送并展示成功/失败结果与错误、展示投递历史表格（时间、渠道、类型 告警/测试、状态 成功/失败、摘要、错误）；告警页事件列表新增通知投递状态（按 `eventId` 关联投递记录显示渠道名称与成功/失败，未投递显示“未发送”或“—”）；设置页通知开关标注为告警通知总开关（覆盖站内与外部渠道）并提供前往通知渠道页的入口；页面订阅 SSE 并响应 `channel.changed` 与 `notification.delivery` 刷新数据；页面不引用外部 CDN/字体，原有五视图仍可访问且功能保持。
验收：A8

## Scenario: 兼容性与构建

Given 既有工作台实现与测试
When 执行 `npm run typecheck`、`npm run build`、`npm test`
Then 三个命令全部成功退出；`dist/web/` 包含更新后的前端且 `dist/cli.mjs` 可用；既有账号、限额、用量、告警规则/事件、设置 API 与数据结构保持兼容（`WorkbenchSettings` 字段与默认值不变、`alert_rule`/`alert_event` 表与接口不变、现有五视图路由与行为不变）；新增测试使用本地 fake SMTP 与 fake 企业微信 HTTP 服务覆盖通知渠道校验、脱敏、发送、分发、投递记录与确认头，不访问真实外网或真实邮箱/企业微信；`channels.json` 不通过静态资源暴露；现有测试全部通过。
验收：A9
