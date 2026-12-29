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
- 完成时间: 2026-12-29T08:08:08.676Z
- 摘要: A1–A14 全部 14 项验收通过。独立核查了源码、测试与构建产物，并复跑 npm test（7 文件 42 项全通过）与 npx tsc --noEmit（exit 0）；在系统临时目录启动构建后的 dist/cli.mjs serve 做了只读冒烟：零配置连接本机 opencode 服务发现 11 个账号（含 env:dth:DTH_API_KEY 只读项）、死端点时回退真实 opencode.db 发现 10 个凭证账号、/api/health 返回 connected:false+可读错误、Host/Origin 非本机 403、缺 X-OCW-Confirm 400、SPA 五路由与 JS/CSS 静态托管正常、SSE text/event-stream、真实 1.77GB opencode.db 只读聚合耗时 0.02–0.26s；同时确认无隐藏 mock/硬编码、源码/构建产物无密钥与外部 CDN。存在少量非阻塞风险（见 risks），集中在轮询并发串行化的窄窗口与个别 spec 细节偏差，不影响 brief 中 A1–A14 的验收标准。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | `GET /api/accounts`（及 `POST /api/accounts/sync`）返回与 opencode 账号一致的列表：包含 integration、label、凭证类型、active、最近同步时间；包含 environment 类型只读项；响应不含密钥/令牌明文；opencode 服务不可用时回退只读 `opencode.db` 仍能发现账号。 | src/opencode/bridge.ts syncAccounts 通过 GET /api/credential（id/integrationID/label/active/value）与 GET /api/integration 的 connections(type=env,name) 生成 env:<integrationId>:<name> 只读项，API 失败时 readDbCredentials 以 readonly 打开 opencode.db 查询 credential 表；src/server/app.ts 的 GET /api/accounts 与 POST /api/accounts/sync 返回 views.ts 中脱敏 AccountItem（无 value/key/access/refresh）。独立只读验证：以不可达 OCW_OPENCODE_BASE_URL 启动构建产物 serve（临时数据目录）回退真实 opencode.db 仍发现 10 个凭证账号；默认配置连接本机 opencode 服务发现 11 个账号含 env:dth:DTH_API_KEY(readonly=true,active=false)；tests/bridge.test.ts、tests/server.test.ts 断言字段与 FAKE_SECRETS 不泄露。 |
| A2 | passed | brief.md | 在空白 workbench 数据目录、无需手工录入密钥的情况下启动 `ocw serve` 并完成一次同步/轮询后，`GET /api/quotas` 返回自动发现的账号及缓存限额快照；页面无需配置即可加载。 | src/server/start.ts startWorkbenchServer 在监听后调用 workbench.poller.start()（schedule(0) 立即 tick：syncAccounts→各适配器拉取→insertSnapshot）；src/server/workbench.ts createWorkbench 在空白 dataDir 初始化 workbench.db、默认规则/设置、适配器与 poller；views.ts quotasResponse 只读最近持久化快照；src/web/pages/Overview.tsx 挂载即 GET /api/quotas。独立验证：空白临时 OCW_DATA_DIR 启动 dist/cli.mjs serve 并连本机 opencode（外部额度端点指向不可达以隔离外网）后，/api/quotas 返回 11 项、4 个 supported 账号均有缓存 snapshot；tests/server.test.ts 缓存与重启恢复、tests/cli-smoke.test.ts serve+refresh 均通过。 |
| A3 | passed | brief.md | `opencode-go` 集成的每个 key 账号均通过各自凭证独立调用 Go 用量接口，产出各自的 5h/周/月三条 meter（percent、limited、resetsAt），不同账号数值互不混用且与提供方响应一致。 | src/adapters/opencode-go.ts 对每个 opencode-go key 账号用各自 key 请求 {goBaseUrl}/zen/go/v1/usage，仅发送 authorization: Bearer <key>、accept、user-agent，不发送任何 org 头；src/adapters/common.ts parseGoUsage 生成 rolling_5h(5 小时滚动)、weekly(每周)、monthly(每月)，percent 保留提供方原值，limited=status==='rate-limited'，resetsAt=Date.parse(ISO)，source='official'，budgets=[]，缺字段/非法 percent 抛 parse 错误。tests/adapters.test.ts 断言两个 key 分别 10/20/30 与 40/50/96、无 org 头、rate-limited→exhausted、401/CF 映射；tests/server.test.ts 断言 cred-go-1/cred-go-2 快照互不串值。 |
| A4 | passed | brief.md | `opencode` 集成 OAuth 账号通过 Console 接口获取 budgets 与 Go meter：预算按 `spent/limit` 生成使用率 meter 并展示已用/上限与重置时间；budgets 为空数组显示“无预算规则”；`limit ≤ 0` 的预算不参与耗尽与告警判定。 | src/adapters/opencode-console.ts 对 opencode OAuth 凭证用 metadata.orgID 与 metadata.server（缺省 https://opencode.ai/console，旧 console.opencode.ai 前缀改写）请求 budgets（Authorization Bearer + x-org-id）与 Go（Authorization Bearer + x-opencode-org-id）；budgets 数组映射 BudgetInfo(id/limit/spent/currency=USD/resetsAt/scope/coverage)，limit>0 生成 budget:<ruleID> meter（percent=spent/limit*100，limited=spent>=limit，带 resetsAt），limit<=0 不生成 meter 不参与判定；budgets 403 视为 []、Go 403 不生成 Go meter、401 按 auth 错误；Overview.tsx 对 opencode oauth 且 budgets=[] 显示“无预算规则”，有预算展示 spent/limit 与重置倒计时。tests/adapters.test.ts（b1=36%、Go 5/10/15、空预算、limit=0、超限 exhausted）与 tests/server.test.ts 均通过。 |
| A5 | passed | brief.md | 凭证过期/401/403 显示“凭证失效（需重新登录或更换密钥）”类状态而不是“无额度”；未知与已过期（超过轮询间隔 3 倍未更新）状态可区分；状态优先级为耗尽 > 严重 > 预警 > 充足（未知单列），且 API/页面可见数据来源与更新时间。 | src/core/errors.ts 与 adapters/common.ts：401/api_key_expired→“凭证失效（API key 已过期，需重新登录或更换密钥）”或“凭证失效（需重新登录或更换密钥）”，403→无权限，Cloudflare 1010/网关→网关拦截提示，超时/网络/解析错各有原因；poller 捕获后写 status=unknown 且带可读 error；src/core/status.ts deriveStatus 优先级 exhausted(limited)>critical(>=95)>warning(>=80)>healthy，无有效 meter→unknown；views.ts stale = now - snapshot.fetchedAt > 3*pollIntervalMs 且 API 返回 fetchedAt/source；Overview.tsx 显示中文状态标签、来源“官方”、更新于 X 秒前、“数据可能已过期”角标，unknown 与 stale 可区分。tests/adapters.test.ts（401 过期/受限/CF）、tests/server.test.ts（cred-go-exp/cred-api-key unknown+凭证失效/过期、cred-go-2 critical、stale 计算）通过。 |
| A6 | passed | brief.md | `GET /api/quotas` 返回最近缓存快照，`POST /api/quotas/refresh` 立即触发所有可用适配器拉取；后台按配置间隔轮询（默认 45 秒）；SSE `/api/events` 推送 `quota.updated`、`account.changed`、`alert.triggered`、`adapter.health`。 | src/server/app.ts GET /api/quotas 读缓存快照（无缓存 snapshot:null，不等待外网）；POST /api/quotas/refresh 调 poller.refreshNow() 等待一轮全量可用适配器拉取并返回同结构 QuotasResponse；src/scheduler/poller.ts 后台按 settings.pollIntervalMs（默认 45000）轮询并写快照，成功后 scheduleAfterPoll；app.ts /api/events 使用 Hono streamSSE 推送 quota.updated、account.changed、alert.triggered、adapter.health（poller 与写接口 emit），响应 Content-Type text/event-stream 且支持 event:/data: 帧与 15s 心跳。tests/server.test.ts refresh/SSE(hello+quota.updated)/staleAfterMs 测试与 tests/cli-smoke.test.ts serve 轮询测试通过。 |
| A7 | passed | brief.md | 账号写操作 `POST /api/accounts/:id/activate`、`PATCH /api/accounts/:id`、`DELETE /api/accounts/:id` 在带 `X-OCW-Confirm: true` 时走 opencode 官方 API（切换失败时降级 `opencode auth switch`），缺少确认标志返回 400；environment 类型拒绝操作；失败返回可读错误且不改变状态；成功后同步账号并广播 `account.changed`。 | src/server/app.ts 三个写接口先校验 X-OCW-Confirm:true，缺失/非 true 返回 400 且无任何上游调用；activate 调 bridge.activate→POST /api/credential/{id}/activate，失败降级 cliRunner(['auth','switch',integrationId,label])；PATCH 校验 label 为非空且 trim 后 ≤100 字符并调 PATCH /api/credential/{id} {label}；DELETE 调 DELETE /api/credential/{id}；不直接写 opencode.db；environment/readonly 返回 400、未知 id 404、上游失败返回 502 可读错误且状态不变；成功后重新 syncAccounts、emit account.changed(action=activated\|renamed\|deleted)、返回更新 item，activate 异步触发 refreshNow 且响应带切换提示 message。tests/server.test.ts（无确认 400、activate/rename/delete 成功、env 400、未知 404、失败 502 状态不变）与 tests/bridge.test.ts（API 路径与 CLI 降级）通过。 |
| A8 | passed | brief.md | 预警引擎按默认 80%（warning）/95%（critical）以及 `limited=true`（或预算 `limit>0 且 spent≥limit`）判定；同一 `meter_key` + 重置窗口（`resetsAt` 或 UTC 自然小时/日/周/月桶）只触发一次，窗口重置后可再触发；本地统计不触发；`GET/PUT /api/alerts/rules` 可配置并持久化；`GET /api/alerts/events` 返回含账号、meter、阈值、触发时数值、数据来源的告警记录。 | Repository.ensureDefaults 首启写入两条全局规则 meter_key='*' 80 warning/95 critical；src/alerts/engine.ts ruleMatches 支持精确/通配 */budget:* 及 credential_id NULL/匹配，effective=limited?100:percent，effective>=threshold 时写入 alert_event（UNIQUE(rule_id,credential_id,meter_key,window_key) 去重）并 emit alert.triggered；window_key=meterKey+':'+(resetsAt ?? UTC 自然桶)，resetsAt 变化可再次触发；本地统计不经过 alert engine；GET/PUT /api/alerts/rules 校验 meterKey/threshold 0-100/severity/enabled/credentialId 并 replaceAlertRules 持久化（更新/新增/删除旧规则）；GET /api/alerts/events?limit 返回含 id/ruleId/credentialId/integrationId/label/meterKey/severity/threshold/value/source/triggeredAt/resetAt/windowKey 的记录。tests/alerts.test.ts、tests/server.test.ts、tests/store.test.ts 通过。 |
| A9 | passed | brief.md | `GET /api/usage/local?range=24h\|7d\|30d` 以只读连接聚合 opencode.db 的 message 数据，返回时间范围、总计与按 provider 汇总（含最近活跃模型、tokens、cost），标注“本地统计”语义，不触碰 part 表、不写库；无数据/库不可用返回空状态结构，且结果不触发告警。 | src/opencode/local-usage.ts 用 new Database(dbPath,{readonly:true,fileMustExist:true}) 只查询 message 表 time_created>=from 的行，解析 data 中 assistant 的 providerID/modelID/cost/tokens（含 cache.read/cache.write），不引用 part 表、不写库；返回 {range,from,to,label:'本地统计',available,error,totals,providers}（provider 含 requests/tokens/cost/lastUsedAt/lastModelId/models）；24h/7d/30d 回溯、非法 range 由 app.ts 返回 400、无数据 available=true providers:[]、库缺失/缺表 HTTP 200 available=false+error；不调用告警引擎。tests/local-usage.test.ts、tests/server.test.ts 通过；独立在真实 1.77GB opencode.db 只读执行同样查询（0.02–0.26s，远低于 2s）并核对真实 message.data 字段与实现匹配。 |
| A10 | passed | brief.md | 服务仅绑定 127.0.0.1（默认 4310）；非本机 Host/Origin 返回 403；用测试假密钥走通拉取后，API 响应、SSE 事件、日志与 workbench.db 中均不出现该密钥值；workbench.db 不存在保存密钥/令牌的列或值（`setting.key` 仅为配置键名）；写接口缺失确认标志返回 400。 | src/core/config.ts 默认 host=127.0.0.1、port=4310；src/server/app.ts 中间件对 Host 非 localhost/127.0.0.1/[::1] 或 Origin 非本机（含不可解析）返回 403，覆盖 API/SSE/静态；写接口缺 X-OCW-Confirm:true 返回 400；响应仅含 AccountItem/快照脱敏字段，不含 value/key/access/refresh；bridge 凭证仅存内存 credentialCache；src/store/db.ts schema 无密钥/令牌列（setting.key 仅为配置键名），tests/server.test.ts 断言 API 响应文本、DB 文件字节（WAL checkpoint 后）、setting 值、raw_json 均不含 FAKE_SECRETS；源码无 console 日志、web 源码/dist 无外部 CDN/字体/遥测。独立启动构建服务验证：evil Host=403、evil Origin=403、本机 Origin=200、activate 无确认=400。 |
| A11 | passed | brief.md | `workbench.db` 创建 account_ref、quota_snapshot、quota_hourly、alert_rule、alert_event、poll_state、setting 表；逐次快照保留 14 天、小时聚合保留 12 个月、raw_json 默认不写（仅错误或调试开关开启时保存，7 天后清理）；清理逻辑可执行且不删除有效账号、规则与设置。 | src/store/db.ts 创建 account_ref、quota_snapshot、quota_hourly(PK credential_id,meter_key,hour_start)、alert_rule(含 severity)、alert_event(含 source 与 UNIQUE(rule_id,credential_id,meter_key,window_key))、poll_state、setting；Repository.ensureDefaults 以 INSERT OR IGNORE 写默认设置 poll_interval_ms=45000/notify_enabled=true/debug_raw_snapshots=false，alert_rule 为空时写两条默认规则；insertSnapshot 后 rebuildHourly 重算 (credential_id,meter_key,hour_start) 的 min/avg/max/last_status；raw_json 默认 NULL，仅 debugRaw 或 snapshot.error 时写入脱敏 {meters,budgets,error}；cleanup(now) 删除 fetched_at<now-14d 的 quota_snapshot、hour_start<now-365d(约12个月) 的 quota_hourly、清 fetched_at<now-7d 的 raw_json，且不删除 account_ref/alert_rule/setting；重启从库恢复快照/规则/设置。tests/store.test.ts 与 tests/server.test.ts 重启恢复测试通过。 |
| A12 | passed | brief.md | 单个 adapter/账号失败不影响其他账号刷新；失败按退避重试且有上限，成功后恢复常规轮询；opencode 服务不可用时账号发现回退只读 DB 且状态接口返回可读原因；服务重启后可从 workbench.db 恢复快照并继续轮询。 | src/scheduler/poller.ts 对每个账号独立 try/catch 并各自写入 unknown 快照，单个失败不影响其他账号；失败按 failures 计数采用 BACKOFF_MS=[60s,300s,900s] 封顶的 nextDue 退避，成功后 failures.delete 并 nextDue=now+base interval 恢复常规轮询；poll_state 记录 adapter_id/last_success_at/last_error/consecutive_failures，经 /api/health 与 adapter.health 事件暴露；opencode 不可用时 bridge.syncAccounts 回退只读 opencode.db（独立死端点实测发现 10 个真实凭证账号），/api/health 返回 connected:false+可读 error，写接口经 bridge 抛错返回 502；GET /api/quotas 返回缓存快照；重启后 startWorkbenchServer 再次 poller.start() 并读取 DB 快照；refreshNow 忽略退避。tests/server.test.ts（重启恢复、502、独立失败）、tests/bridge.test.ts（DB 回退）、tests/store.test.ts（poll_state）通过。 |
| A13 | passed | brief.md | 构建后的 CLI 支持 `serve`（Web+API，127.0.0.1:4310）、`status`（输出账号与最新限额摘要）、`switch <integration> <label\|id>`（官方路径切换）、`watch`（终端轮询视图）、`export`（导出快照/用量 JSON 或 CSV）；`--help` 可用。 | 构建产物 dist/cli.mjs 存在（esbuild 打包，mtime 晚于源码），bin/ocw 与 bin/ocw.cmd 指向它；独立运行 node dist/cli.mjs --help 列出 serve/status/switch/watch/export，--version 输出 0.1.0，子命令 --help 可用；src/cli/index.ts：serve 启动 Web+API 并 poller.start（独立实测打印监听地址并响应 /api/health 等）、status 输出账号与最新快照摘要并支持 --json 与无快照提示、switch <integration> <label\|id> 走 bridge.activate 官方路径（未知账号非零退出）、watch --once 刷新并输出一次、export 支持 --format json\|csv、--out 文件与默认 stdout；失败统一 catch 设置 exitCode=1 且错误信息不含密钥。tests/cli-smoke.test.ts 6 项测试全部通过。 |
| A14 | passed | brief.md | `npm run build` 成功生成 React/Vite 前端并由 `ocw serve` 托管；页面包含总览、账号、用量、告警、设置五个视图；总览渲染账号卡片（状态、来源、更新时间、meter 条），并展示“无预算规则/凭证失效/无额度数据/已过期/尚未拉取”等状态；`npm test` 通过。 | npm run build 与 npm test 被 Runtime 接受为通过，且独立复跑 npm test（7 个测试文件 42 项全部通过）与 npx tsc --noEmit（exit 0）；dist/web/index.html + assets/index-*.js/css 由 Vite 生成（mtime 15:58 晚于源码），独立启动 serve 验证 / 与 /accounts 返回 200 text/html（SPA 回退）、JS 返回 200 text/javascript、CSS 返回 200 text/css，index/源码无外部 CDN/字体；src/web/App.tsx 含总览/账号/用量/告警/设置五视图并通过 EventSource 订阅四类事件自动刷新；Overview.tsx 渲染账号卡片（label、当前激活、中文状态标签、来源官方、更新时间、过期角标、meter 百分比条与重置倒计时、预算 spent/limit 与重置、无预算规则、snapshot.error 凭证失效、无官方额度接口、尚未拉取、当前推荐、刷新按钮）；Accounts/Usage/Alerts/Settings 页满足操作/只读/范围切换/本地统计/规则编辑/事件列表/轮询间隔开关健康摘要；构建 JS 中已确认包含上述关键文案，dist/web 无 FAKE_SECRETS。 |

## 检查

| 检查 | 命令 | 工作目录 | 状态 | 退出码 | 耗时 |
| --- | --- | --- | --- | ---: | ---: |
| npm run typecheck | run typecheck | . | passed | 0 | 3230 ms |
| npm run build | run build | . | passed | 0 | 3111 ms |
| npm test | run test | . | passed | 0 | 5393 ms |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- typecheck: passed — npx tsc --noEmit 无错误
- build: passed — npm run build 成功：dist/web/index.html + assets（vite v6.4.6），dist/cli.mjs 163.2kb（esbuild）
- vitest: passed — npm test：7 个测试文件 / 42 个测试全部通过（~3.6s）
- live-readonly-smoke: passed — OCW_DATA_DIR=temp ./bin/ocw watch --once 只读轮询：Console OAuth/Go/Go 2 返回实时数值，过期 API key 显示凭证失效；未修改 opencode 激活状态
- 已知限制: OAuth access token 过期后的自动刷新未实现完整流程：M1 复用 opencode 刷新能力或显示凭证失效（需重新登录或更换密钥）；本机当前 token 仍有效。
- 已知限制: opencode API key（非 OAuth）的控制台额度仅在过期凭证上实测（401 api_key_expired → 凭证失效）；有效 API key 的 Console 行为未在真实环境验证。
- 已知限制: 未做浏览器自动化 E2E；Web UI 通过 Vite 生产构建 + 静态托管/SPA/资源 smoke 与代码审查验证。
- 已知限制: 本地用量统计仅按 provider 维度，无法按 credential 拆分（opencode 会话数据不含 credential 归属）。
- 已知限制: M1 仅支持 OpenCode Go 与 OpenCode Console OAuth/API key；其他 provider 为 unsupported（仅本地统计），符合 M1 范围。

## 阻塞项

_无。_

## 风险与跳过的工作

- src/scheduler/poller.ts（tick 与 refreshNow/runSerialized）：定时 tick 的 pollOnce 未登记到 this.polling，仅 refreshNow 之间互相串行；若后台轮询进行中收到手动刷新或设置变更触发的重调度，可能出现两轮 pollOnce 并发、同一 adapter 同时发出请求，与 spec「同一适配器同一时刻最多 1 个请求、轮询并发不重叠」存在窄窗口偏差（brief A6/A12 验收文本未直接要求该并发约束，未判失败）。
- src/core/status.ts naturalBucket：非 rolling/weekly/monthly/budget 前缀的自定义 meterKey 在无 resetsAt 时回退到 UTC 日桶（d:），而 spec 写明 rolling*/默认→小时桶；M1 实际 meter key 均被覆盖，影响仅限自定义 key。
- src/server/app.ts /api/events 心跳使用 event: ping 帧（data: {}）而非 SSE 注释行（: ...），与 spec「心跳注释」措辞略有差异，但保持连接与协议兼容。
- src/scheduler/poller.ts 失败时会写入新的 unknown/error 快照并成为 latest，因此 GET /api/quotas 返回该失败快照（fetchedAt=now、stale=false）而非 spec A12 细节中「上次成功快照并标 stale」；此行为与 A5 要求 401/403 显示 unknown+error 及现有测试一致。
- src/adapters/opencode-console.ts 对预算金额非数字/缺失时 BudgetInfo.limit/spent 落为 0 而非保留原始不可解析值；真实接口返回数值，影响有限。
- src/scheduler/poller.ts 退避取 Math.max(backoff, base)：若用户把 poll_interval_ms 配置为大于 60s，首次失败等待会大于 spec 的 60s（默认为 45s 时符合 60/300/900s）。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | pass | — | A1–A14 全部 14 项验收通过。独立核查了源码、测试与构建产物，并复跑 npm test（7 文件 42 项全通过）与 npx tsc --noEmit（exit 0）；在系统临时目录启动构建后的 dist/cli.mjs serve 做了只读冒烟：零配置连接本机 opencode 服务发现 11 个账号（含 env:dth:DTH_API_KEY 只读项）、死端点时回退真实 opencode.db 发现 10 个凭证账号、/api/health 返回 connected:false+可读错误、Host/Origin 非本机 403、缺 X-OCW-Confirm 400、SPA 五路由与 JS/CSS 静态托管正常、SSE text/event-stream、真实 1.77GB opencode.db 只读聚合耗时 0.02–0.26s；同时确认无隐藏 mock/硬编码、源码/构建产物无密钥与外部 CDN。存在少量非阻塞风险（见 risks），集中在轮询并发串行化的窄窗口与个别 spec 细节偏差，不影响 brief 中 A1–A14 的验收标准。 | 2026-12-29T08:08:08.676Z |



## 结论

A1–A14 全部 14 项验收通过。独立核查了源码、测试与构建产物，并复跑 npm test（7 文件 42 项全通过）与 npx tsc --noEmit（exit 0）；在系统临时目录启动构建后的 dist/cli.mjs serve 做了只读冒烟：零配置连接本机 opencode 服务发现 11 个账号（含 env:dth:DTH_API_KEY 只读项）、死端点时回退真实 opencode.db 发现 10 个凭证账号、/api/health 返回 connected:false+可读错误、Host/Origin 非本机 403、缺 X-OCW-Confirm 400、SPA 五路由与 JS/CSS 静态托管正常、SSE text/event-stream、真实 1.77GB opencode.db 只读聚合耗时 0.02–0.26s；同时确认无隐藏 mock/硬编码、源码/构建产物无密钥与外部 CDN。存在少量非阻塞风险（见 risks），集中在轮询并发串行化的窄窗口与个别 spec 细节偏差，不影响 brief 中 A1–A14 的验收标准。
