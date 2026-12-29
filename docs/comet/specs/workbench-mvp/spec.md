# OpenCode Workbench M1 MVP 完整规格

本规格描述 M1 MVP（P0 F1–F6）实现后的完整行为；实现必须遵守 `docs/PRD.md` V0.3 与本规格。所有 HTTP API 仅监听 `127.0.0.1`（默认端口 4310），返回 UTF-8 JSON（SSE 除外），错误响应统一为 `{ "error": string }`。所有时间为毫秒时间戳（除标记为 ISO 的提供方原始字段）。

## Scenario: 账号自动发现与同步（F1）

Given workbench 服务启动并可访问 opencode 本地服务或只读 `opencode.db`
When 调用 `GET /api/accounts` 或 `POST /api/accounts/sync`
Then 返回 `{ "items": AccountItem[] }`，每项字段为 `credentialId`、`integrationId`、`label`、`credentialType`（`key|oauth|environment|external`）、`active`（boolean）、`firstSeenAt`、`lastSeenAt`、`readonly`；凭证账号来自 `GET /api/credential`，environment 类型账号来自 `GET /api/integration` 的 `connections`（`type = "env"`，合成 id 为 `env:<integrationId>:<name>`，label 为 env 名称，`active=false`、`readonly=true`）；对 `opencode.auth list` 存在的账号均能发现且字段一致；响应中任何字段都不包含密钥/令牌值；opencode 本地服务不可用（连接失败/401/超时）时回退只读查询 `opencode.db` 的 `credential` 表，仍返回凭证账号列表；同步时把结果 upsert 到 `account_ref`（移除已不存在的凭证行），并广播 `account.changed`（`action: "synced"`）。
验收：A1

## Scenario: 零配置首次启动与首屏缓存（F1/F2）

Given 一个空白 workbench 数据目录（无任何历史快照/手动配置）
When 启动 `ocw serve`（或测试创建的 app 实例）并完成首次同步/轮询
Then 不需要用户录入任何密钥或手工配置：服务自动发现账号并拉取限额，写入快照；`GET /api/quotas` 返回包含已发现账号的 `items`（每项含 `credentialId`、`integrationId`、`label`、`credentialType`、`active`、`supported`、`snapshot`、`stale`），`snapshot` 为最近一次持久化快照（`credentialId`、`integrationId`、`fetchedAt`、`source`、`status`、`meters`、`budgets`、`error`）；首屏/GET 读取本地缓存而非现场等待外网请求；Web 端可直接加载，不要求任何配置表单。
验收：A2

## Scenario: OpenCode Go 逐账号限额（F2）

Given `opencode-go` 集成有多个 key 凭证（本机 2 个），凭证值类型为 key
When 轮询/刷新执行 `opencode-go` 适配器
Then 对每个凭证各自请求 `GET https://opencode.ai/zen/go/v1/usage`（`Authorization: Bearer <该凭证 key>`，**不发送** `x-opencode-org-id` / `x-org-id` 等 org 头，`Accept: application/json`，明确 `User-Agent` 如 `OpenCode-Workbench/0.1`，超时 15s）；解析响应 `{ usage: { rolling, weekly, monthly: { status, percent, resetsAt } } }`，为每个账号独立生成 3 条 meter：key `rolling_5h`（label `5 小时滚动`）、`weekly`（`每周`）、`monthly`（`每月`）；`percent` 保留提供方数值，`limited = status === "rate-limited"`，`resetsAt = Date.parse(resetsAt ISO)`；`source = "official"`，`budgets` 为空数组；不同凭证的快照与数值不得互相覆盖或混用；若响应缺失/字段非法则按解析错误处理并写入可取读的 error。
验收：A3

## Scenario: OpenCode Console OAuth 的 budgets 与 Go meter（F2/F4）

Given `opencode` 集成的 OAuth 凭证（metadata 含 `server`、`orgID`）为可查询对象
When 执行 `opencode` Console 适配器
Then 使用 OAuth access token 调用 `GET {server}/api/policies/current-budgets`（`Authorization: Bearer <access>`，`x-org-id: <orgID>`）与 `GET {origin}/zen/go/v1/usage`（`Authorization: Bearer <access>`，`x-opencode-org-id: <orgID>`），`server` 默认 `https://opencode.ai/console`（旧 `https://console.opencode.ai` 改写为默认）；budgets 响应为数组（空数组合法）时映射为 `BudgetInfo`（`id`←`ruleID`、`limit`←`limitDollars`、`spent`←`spentDollars`、`currency:"USD"`、`resetsAt` 为毫秒、可选 `scope`/`coverage`）并按 `percent = spent/limit*100`（`limit > 0`）生成 key 为 `budget:<ruleID>` 的 meter；`limit ≤ 0` 或金额不可解析时只保留预算原始数值、不生成参与判定的 meter，状态按未知处理且不参与耗尽/告警；budgets 为 `[]` 时页面/响应显示“无预算规则”；预算 `limit>0` 且 `spent ≥ limit` 视为耗尽（`limited=true`）；Go 端点 200 时解析三 meter，403 时视为无 Go 配额（不报错、不生成 Go meter）；budgets 403 视为 `[]`；401 或其它非预期状态按错误处理。
验收：A4

## Scenario: 凭证失效、未知、已过期与状态优先级（F2/F4）

Given 适配器返回错误或某项数据缺失
When 计算并展示账号状态
Then 401（含 `api_key_expired`）或 403/无权限类错误显示 `status = "unknown"` 并把 `error` 写为可读“凭证失效（需重新登录或更换密钥）”/“无权限”类提示（不得显示为“无额度”或伪造数值）；HTTP 403 且响应体为 Cloudflare 1010 / 网关拦截时 `error` 说明网关拦截；超时/网络/解析错误也归为 unknown 且带原因；状态判定优先级（仅当有有效 meter 时）为：任一 `limited=true`（或预算 `spent≥limit` 且 `limit>0`）→ `exhausted`；否则任一 `percent ≥ 95` → `critical`；否则任一 `80 ≤ percent < 95` → `warning`；否则有 meter/budget 数据 → `healthy`；无任何有效 meter 与预算 → `unknown`。快照的 `source` 为 `official`；`GET /api/quotas` 每项含 `stale = now - snapshot.fetchedAt > 3 * pollIntervalMs` 与 `fetchedAt`，API/页面区分 unknown 与 stale；数据来源显示“官方”，并显示“更新于 X 秒前/时间”。凭证 401/403 不改变其他账号快照。
验收：A5

## Scenario: 缓存、手动刷新、后台轮询与 SSE 事件（F2）

Given 服务运行中，存在可查询账号
When 打开/请求 quota 数据或触发刷新
Then `GET /api/quotas` 立即返回最近缓存（无缓存时 `snapshot: null`，`supported` 正确，不阻塞等待外网）；`POST /api/quotas/refresh` 等待触发一轮针对所有可用适配器的拉取并返回与 `GET /api/quotas` 同结构的刷新结果；后台按 `poll_interval_ms`（默认 45000，可配置）轮询并写入快照；对同一适配器同一时刻最多 1 个请求、轮询并发不重叠；每次快照变化通过 `/api/events` SSE 推送：`quota.updated`（`{credentialId, integrationId, status, fetchedAt, error}`）、`account.changed`（`{action, credentialId?}`）、`alert.triggered`（`{eventId, credentialId, meterKey, severity, threshold, value}`）、`adapter.health`（`{adapterId, lastSuccessAt, lastError, consecutiveFailures}`）；SSE 响应 `Content-Type: text/event-stream` 并支持 `event:`/`data:` 帧和心跳注释；SSE 同样受 Host/Origin 校验；`staleAfterMs = 3 * pollIntervalMs` 随设置变更。
验收：A6

## Scenario: 账号写操作走官方路径（F3）

Given 账号列表已同步，存在凭证账号（非 environment）与只读 environment 项
When 调用 `POST /api/accounts/:id/activate`、`PATCH /api/accounts/:id`（body `{label}`）、`DELETE /api/accounts/:id`
Then 三个写接口必须带请求头 `X-OCW-Confirm: true`，缺失时返回 400 `{error}` 且无任何副作用；`activate` 调用 opencode `POST /api/credential/{id}/activate`，失败时降级执行 `opencode auth switch <integrationId> <label|credentialId>`；`PATCH` 调用 `PATCH /api/credential/{id}`（仅 body `{label}`，校验非空字符串 ≤ 100 字符）；`DELETE` 调用 `DELETE /api/credential/{id}`；这些操作不得直接写 `opencode.db`；对 `credentialType = environment` 或合成 env id 返回 400 可读错误（只读）；未知 id 返回 404；opencode 调用失败返回 502/可读错误摘要（脱敏）且账号状态不变；成功后重新同步 `account_ref`、返回更新结果并广播 `account.changed`（action = `activated|renamed|deleted`）；切换成功后触发一次配额刷新（可异步）；切换接口响应需带可选提示文案字段或文档说明“切换对新会话生效，可能影响运行中会话（以 opencode 为准）”。
验收：A7

## Scenario: 额度预警判定、窗口去重与规则配置（F4）

Given 工作中存在默认告警规则（全局 `meter_key="*"`：threshold 80 severity `warning`；threshold 95 severity `critical`）或用户自定义规则
When 每次快照写入后执行告警引擎
Then 对快照内每个 meter（含预算使用率 meter）按匹配规则（`meter_key` 精确匹配或通配 `*`/`budget:*`，`credential_id` 为 NULL 或当前凭证）判定：有效百分比 `effective = limited ? 100 : percent`；`effective ≥ threshold` 且该 `rule_id + credential_id + meter_key + window_key` 未记录过则写入 `alert_event` 并广播 `alert.triggered`；`window_key = meter_key + ":" + (resetsAt ?? 自然周期桶)`，自然周期桶按 UTC：`rolling*`/默认→小时桶、`weekly`→周桶、`monthly`→月桶、`budget*`→月桶；同一窗口不重复；`resetsAt` 改变（窗口重置）后可再触发；`alert_event` 记录 `rule_id、credential_id、meter_key、triggered_at、window_key、value（原始 percent）、reset_at、source`；本地统计不参与告警；`GET /api/alerts/rules` 返回规则列表 `{items}`；`PUT /api/alerts/rules` body `{rules:[{id?, credentialId?, meterKey, threshold, severity:"warning"|"critical", enabled}]}` 校验并持久化（替换/更新/新增，不存在的旧规则删除），返回更新后的 `{items}`；`GET /api/alerts/events?limit=N` 返回事件列表，事件含 `id、ruleId、credentialId、integrationId、label、meterKey、severity、threshold、value、source、triggeredAt、resetAt、windowKey`。
验收：A8

## Scenario: 本地用量统计（F5）

Given 本机存在 opencode.db（只读）
When 调用 `GET /api/usage/local?range=24h|7d|30d`（默认 `7d`）
Then 返回 `{range, from, to, label:"本地统计", available, error, totals:{requests, tokens:{input,output,reasoning,cacheRead,cacheWrite,total}, cost}, providers:[{providerId, requests, tokens:{...}, cost, lastUsedAt, lastModelId, models:[{modelId, requests, cost, tokens}]}]}`；聚合只读连接 opencode.db（SQLite `readonly`），只查询 `message` 表时间范围内的 `time_created` 行并解析 `data` 中的 `providerID/modelID/cost/tokens`，**不访问/不解析 `part` 表**，不执行任何写入；`24h/7d/30d` 分别回溯对应毫秒；无 assistant 可用数据时返回空 `providers: []`、`totals` 为 0、`available: true`；opencode.db 不存在/不可读/缺少 message 表时返回 HTTP 200、`available: false`、`error` 可读原因、`providers: []`；非法 range 返回 400；响应与调用不得产生告警，也不得把本地统计标为额度来源；在本机大库上只读聚合应在 2 秒内完成（P95 目标）。
验收：A9

## Scenario: 安全基线（F6）

Given 服务运行在 127.0.0.1（默认端口 4310，可配置）
When 发送 API/SSE/静态资源请求
Then 服务只绑定 `127.0.0.1`（测试可通过监听地址/选项验证）；对 `Host` 不是 `127.0.0.1`、`localhost`、`[::1]`（允许带端口）或 `Origin` 不是同源本机地址的请求返回 403；全部 API 响应、SSE 事件、日志输出中不出现任何凭证密钥/令牌值（用测试假密钥走通一次拉取后验证：响应 JSON、SSE 文本、捕获的 stdout/stderr 与数据目录下日志文件均无该假密钥）；`workbench.db` 不含保存密钥/令牌的列或值（`setting.key` 只是配置键名）；写接口（activate/PATCH/DELETE）缺 `X-OCW-Confirm: true` 返回 400；API 不返回 credential 的 `value`/`key`/`access`/`refresh`；不引入遥测、外部字体/CDN 或无必要外网请求；静态资源与响应不包含密钥。
验收：A10

## Scenario: workbench.db 数据模型与保留策略（8.4）

Given 首次启动或测试初始化 workbench 数据库
When 初始化与运行清理任务
Then 创建表：`account_ref`、`quota_snapshot`、`quota_hourly`（主键 `credential_id, meter_key, hour_start`）、`alert_rule`（含 `severity`）、`alert_event`（含 `source` 与唯一约束 `rule_id, credential_id, meter_key, window_key`）、`poll_state`、`setting`；首启时若 `alert_rule` 为空则写入默认两条全局规则（80 warning、95 critical，`meter_key="*"`），若 `setting` 无值则写入默认设置（`poll_interval_ms` 来自配置默认 45000、`notify_enabled=true`、`debug_raw_snapshots=false`）；每次快照写入后更新对应 `(credential_id, meter_key, hour_start)` 的 `quota_hourly`（min/avg/max/last_status）；`cleanup(now)`：删除 `fetched_at < now-14天` 的 `quota_snapshot`、删除 `hour_start < now-12个月` 的 `quota_hourly`、把 `fetched_at < now-7天` 的 `raw_json` 置 NULL；`raw_json` 默认不写入（仅 `debug_raw_snapshots=true` 或该次拉取出错时保存脱敏后的内容）；清理不删除 `account_ref`、`alert_rule`、`setting`；重启后从该库恢复快照、规则与设置。
验收：A11

## Scenario: 可靠性与降级（9）

Given 一个或多个适配器/账号调用失败
When 轮询/刷新执行
Then 单个账号或适配器的失败不影响其他账号/适配器的拉取与快照写入（每个账号独立 try/catch 并各自记录 unknown 快照）；失败的账号按退避重试（首次 60s，之后 300s、900s 封顶；成功后恢复基础轮询间隔）；`poll_state` 记录 `adapter_id`、`last_success_at`、`last_error`、`consecutive_failures` 并通过 `/api/health` 与 `adapter.health` 暴露；opencode 本地服务不可用时：`/api/health` 返回 `connected:false` 与可读 `error`，账号发现回退只读 DB，写入接口返回明确的 502/错误而不会破坏状态；`GET /api/quotas` 在失败时仍返回上次成功快照并标 `stale`（若超时阈值）或 `snapshot:null`（无历史）；服务重启后从 DB 读取快照并恢复轮询调度；同一适配器同时最多一个请求；手动刷新不受退避等待限制。
验收：A12

## Scenario: CLI 与构建产物（6.2/8.2）

Given 项目已 `npm install` 且已构建（`npm run build` 产出 `dist/cli.mjs` 与 `dist/web/`）
When 执行构建后的 CLI 与 npm 脚本
Then `node dist/cli.mjs --help` 与各子命令 `--help` 可用；`serve [--port N] [--host 127.0.0.1] [--data-dir DIR]` 启动 Web+API（默认 127.0.0.1:4310，打印监听地址并启动轮询）；`status [--json]` 输出现有账号与最新快照摘要（含 integration、label、active、状态、meter 数值、更新时间；无快照时的提示）；`switch <integration> <label|id>` 通过 opencode 官方路径切换并输出结果（失败非零退出与可读错误）；`watch [--once]` 渲染轮询视图（可周期刷新；`--once` 输出一次后退出，便于验证）；`export [--format json|csv] [--out FILE]` 导出当前账号/最新快照（JSON 或 CSV，默认 stdout）；`npm run build` 与 `npm test` 成功退出；CLI 失败时非零退出码且错误信息不含密钥。
验收：A13

## Scenario: Web UI 五视图与构建托管（6.1/6.3/8.2）

Given `dist/web/` 由 Vite 构建生成且 `ocw serve` 正在运行
When 浏览器/HTTP 请求访问 `/`、`/accounts`、`/usage`、`/alerts`、`/settings`
Then 服务返回 `dist/web/index.html`（SPA 回退），静态资源（`/assets/*.js`、CSS 等）返回 200 与正确 Content-Type；页面不引用外部 CDN/字体；React 应用包含总览、账号、用量、告警、设置五个导航视图；总览渲染账号卡片（label、active 标记、状态中文标签、来源标签、更新时间/过期标记、5h/周/月 meter 百分比条与重置倒计时；预算展示已用/上限与重置；空 budgets 显示“无预算规则”；凭证失效显示“凭证失效（需重新登录或更换密钥）”；不支持或无数据账号显示“无官方额度接口/尚未拉取”）；总览显示“当前推荐”及刷新按钮；账号页展示账号列表与切换/改名/删除操作（调用内部 API 并带确认标志），environment 显示只读；用量页支持 24h/7d/30d 切换并显示“本地统计”与空状态；告警页展示/编辑规则与事件列表；设置页展示/保存轮询间隔与开关及健康摘要；页面使用 SSE `/api/events` 或事件刷新使其在数据更新后自动刷新；构建与页面渲染在无外网依赖下可用。
验收：A14
