# 目标

按 `docs/PRD.md`（V0.3）实现 OpenCode Workbench 的 M1 MVP：一个本地 Web 控制台 + CLI（`ocw`），交付 P0 功能 F1–F6（账号自动发现、实时限额总览、显式手动账号操作、额度预警、本地用量统计、安全基线），并落实 PRD 第 6–9 章对应的界面、架构、数据模型、接口与 NFR，最终交付可构建、可测试、可启动的 TypeScript 项目。M0 已验证的取数结论（Go key 直查、Console OAuth 查 budgets/Go、本地服务 Basic auth、过期/UA 行为）作为实现依据。

# 范围

- 实现 PRD §5.2 的 F1–F6 全部 P0 功能及其验收标准。
- 实现 PRD §4.1/4.3 的 M1 目标与指标口径（以可测量/可验证方式落地）。
- 实现 PRD §6 的信息架构（总览/账号/用量/告警/设置）、核心流程、总览页线框与状态/文案规范。
- 实现 PRD §7 的 M1 适用取数路径与约束（opencode-go 官方直查、opencode Console OAuth 官方接口、本地服务 Basic auth、本地统计兜底、UA/401/1010 处理）。
- 实现 PRD §8 的推荐架构 B 与技术栈 D6：Node 22 + TypeScript、Hono（127.0.0.1:4310，REST + SSE）、React + Vite、better-sqlite3、CLI `ocw`、Vitest；按模块划分与 `QuotaAdapter` 契约实现；创建 8.4 的 `workbench.db` 表与保留策略。
- 实现 PRD §9 的 NFR 与 §10 的 M1 相关风险对策；实现 §11 的 M1 交付内容与 CLI 命令 `serve / status / switch / watch / export`。
- 数据与密钥约束严格按 §8.7/F6：不直接写 opencode.db、不在 workbench.db 存密钥、不在 API/SSE/日志/前端暴露密钥、仅监听 127.0.0.1、Host/Origin 校验、写操作确认标志。

## 目录结构

### 新建

- package.json、tsconfig.json、vite.config.ts、vitest.config.ts、README.md — 项目脚本（build/test/start/ocw）、TypeScript/Vite/Vitest 配置、启动与接口说明。
- src/core/ — 领域类型（AccountRef、QuotaMeter、QuotaSnapshot、QuotaAdapter、LocalUsage 等）、配置加载、状态派生与阈值/窗口键工具。
- src/opencode/bridge.ts — opencode 服务发现（service.json / Basic auth）、HTTP 客户端、账号发现/同步、activate/rename/delete 官方路径、只读 DB 回退。
- src/opencode/local-usage.ts — F5 本地用量只读聚合（仅 message 表，不触碰 part）。
- src/adapters/opencode-go.ts、src/adapters/opencode-console.ts、src/adapters/registry.ts — `opencode-go` key 直查与 `opencode` OAuth Console budgets/Go 适配器、错误映射与注册表。
- src/store/db.ts、src/store/repository.ts — `workbench.db` 表结构初始化、CRUD、小时降采样、保留与清理。
- src/scheduler/poller.ts — 轮询调度、失败退避、手动刷新、事件广播。
- src/alerts/engine.ts — 阈值/耗尽判定、窗口去重、默认规则与事件生成。
- src/server/app.ts、src/server/sse.ts、src/server/static.ts — Hono 路由、Host/Origin 校验、确认标志、SSE 与 Web 静态托管。
- src/cli/index.ts、bin/ocw — CLI 入口与命令实现（serve/status/switch/watch/export）。
- src/web/ — React + Vite 前端：总览、账号、用量、告警、设置五个页面与 API/SSE 客户端。
- tests/ — Vitest 单元与集成测试（fake opencode 服务、fake Console/Go 服务、临时 SQLite/opencode.db）。

### 修改

无

### 删除

无

### 明确不建

- P1/P2 功能（F7–F12）：多 provider 适配器、历史曲线/预测、独立导出页、自动轮换、项目级绑定、托盘常驻/跨平台打包 — M1 不做。
- 产品云服务、多用户/登录体系、凭证导入导出 UI — 不在 M1 范围。
- 修改 opencode 内核或直接写 opencode.db — 不建；写入只走官方 API/CLI，读取仅只读。
- 独立的历史分析/图表库或外部 UI 组件库 — 用 React + 原生 CSS 满足 M1 页面即可。

## 来源覆盖

覆盖边界：以 `docs/PRD.md`（V0.3）中 M1 需要实现与验收的章节为边界：§4.1、§4.3、§5.1（P0 行）、§5.2 F1–F6、§6.1–6.4、§7.1（opencode-go / opencode / 本地统计行）、§7.2–7.3、§8.1–8.7、§9、§10（R1、R3–R9）、§11 M1、§12.1 D1–D7、附录 A。边界外章节（§0–§3、§4.2、§5.3、§7.1 的 P1 provider 行、§11 M0/M2/M3、§12.2、附录 B/C）作为背景、非目标或参考。

| 来源条目与位置 | 读取状态 | 需要保留的内容 | Spec 位置 | 验收 ID | 覆盖状态 | 理由或替代关系 |
|---|---|---|---|---|---|---|
| S1 §4.1 产品目标 1–5 | complete | 5 秒内看清账号；Go 5h/周/月与 Console 准确；官方路径切换；阈值前提醒；本地统计诚实标注 | spec §2、§3、§4、§6、§11 | A1、A2、A3、A4、A6、A7、A8、A9 | covered | 当前有效目标 |
| S2 §4.3 成功指标与口径 | complete | 北极星基线/统计；覆盖、效率、轮询成功率、切换成功率、预警误报口径 | spec §3、§6、§9、§11 | A2、A5、A6、A9、A12 | covered | 指标落地为可测数据 |
| S3 §5.1 优先级总览 P0（F1–F6） | complete | P0 六项功能为 M1 范围；F7–F12 非 M1 | spec §1–§11 | A1–A14 | covered | P1/P2 行见 S25 非目标 |
| S4 §5.2 F1 功能描述、验收标准 | complete | API/DB 发现账号、字段、分组、environment 只读、无密钥明文、零配置 | spec §1 | A1、A2、A10 | covered | 当前有效需求 |
| S5 §5.2 F2 功能描述、验收标准 | complete | Go 三 meter；Console budgets 使用率；状态/来源/更新时间；缓存/轮询/SSE/手动刷新；错误与过期状态 | spec §2、§3 | A2、A3、A4、A5、A6 | covered | 当前有效需求 |
| S6 §5.2 F3 功能描述、验收标准 | complete | activate/PATCH/DELETE 官方路径、二次确认、切换影响提示、environment 只读、操作后刷新、可读错误 | spec §4 | A7 | covered | 当前有效需求 |
| S7 §5.2 F4 功能描述、验收标准 | complete | 80/95 阈值与耗尽优先级、窗口去重、站内通知、规则配置持久化、来源标注 | spec §5 | A8 | covered | 当前有效需求 |
| S8 §5.2 F5 功能描述、验收标准 | complete | 只读 opencode.db 24h/7d/30d 聚合、仅 message、不触碰 part、本地统计标签、空状态、性能 | spec §6 | A9 | covered | 当前有效需求 |
| S9 §5.2 F6 功能描述、验收标准 | complete | 127.0.0.1:4310、Host/Origin 403、脱敏、workbench.db 无密钥、显式确认标志、无遥测 | spec §7 | A10 | covered | 当前有效需求 |
| S10 §6.1 信息架构 | complete | 总览/账号/用量/告警/设置五个页面与职责 | spec §11 | A14 | covered | 当前有效需求 |
| S11 §6.2 核心流程与 CLI 约定 | complete | 启动→发现→拉取→SSE；切换流程；告警流程；CLI serve/status/switch/watch/export | spec §3、§10、§11 | A6、A13 | covered | 当前有效需求 |
| S12 §6.3 总览页线框 | complete | 推荐账号、卡片、meter 条、频率、刷新时间、状态/来源标签 | spec §11 | A14 | covered | 界面参考 |
| S13 §6.4 状态与文案规范 | complete | 状态优先级与判定；已过期派生；来源标签 | spec §2 | A5 | covered | 当前有效需求 |
| S14 §7.1 opencode-go / opencode / 本地统计行 | complete | Go 官方直查；Console OAuth budgets/Go；API key 过期 401；本地统计无额度 | spec §2 | A3、A4、A5 | covered | P1 provider 行为非 M1 |
| S15 §7.2 取数策略与降级 | complete | 五级取数顺序；降级路径；不自动切换账号；本地统计不冒充额度 | spec §2、§3 | A3、A4、A5、A12 | covered | 当前有效需求 |
| S16 §7.3 关键约束 | complete | usage/limits 限制；Cloudflare UA；Basic auth；凭证过期；会话无 credential；实时定义；兼容 v2.x | spec §2、§3、§7、§9 | A3、A5、A9、A10、A12 | covered | 当前有效需求 |
| S17 §8.1–8.3 架构对比、技术栈、模块划分 | complete | 方案 B、技术栈 D6、8 个模块职责与约束 | spec §12 | A12、A13、A14 | covered | 采用推荐方案 |
| S18 §8.4 数据模型与保留策略 | complete | 7 张表结构、索引/主键、14 天/12 个月/7 天保留、raw_json 默认不写 | spec §8 | A11 | covered | 当前有效需求 |
| S19 §8.5 内部 API 草图 | complete | 健康/账号/配额/本地用量/告警/SSE/设置路由与职责 | spec §3、§4、§5、§6、§7、§9、§10 | A6、A7、A8、A9、A10、A12、A13 | covered | 细化响应结构见 spec |
| S20 §8.6 Provider Adapter 契约 | complete | QuotaSource/Status、AccountRef、QuotaMeter、BudgetInfo、QuotaSnapshot、AdapterContext、QuotaAdapter 与契约要求 | spec §2、§12 | A3、A4、A12 | covered | 当前有效需求 |
| S21 §8.7 安全设计 | complete | 127.0.0.1、Host/Origin、密钥仅内存、日志脱敏、明文存储提示、写确认、无自动切换、DB 权限 | spec §7 | A10 | covered | 当前有效需求 |
| S22 §9 非功能需求 | complete | 性能、可靠性、兼容性、可观测性、隐私、存储、可维护性 | spec §3、§6、§7、§8、§9、§11、§12 | A2、A6、A9、A10、A11、A12、A14 | covered | 当前有效需求 |
| S23 §10 风险 R1、R3–R9（R2 背景） | complete | 官方接口非公开/API key 未验证；切换影响未实测；凭证泄露；升级；大 DB；实时预期；本地鉴权；过期/网关 | spec §2、§4、§7、§9、§12 | A3、A5、A7、A10、A12 | covered | R2 属 P1 适配器，背景 |
| S24 §11 M1 MVP 交付与验收 | complete | F1–F6、覆盖范围（2 Go + Console OAuth；过期 key 标注）、指标达标、CLI 命令 | spec §1–§11 | A1–A14 | covered | 当前有效需求 |
| S25 §12.1 默认决策 D1–D7 | complete | 形态、范围、管理深度、运行环境、隐私、技术栈、界面语言 | spec §12 | A13、A14 | covered | 按默认采用（用户未推翻） |
| S26 附录 A 关键事实速查 | complete | 路径、命令、本地服务 Basic auth、Console/Go 端点、UA、凭证过期、DB 只读 | spec §1、§2、§3、§7 | A1、A3、A4、A7、A10、A12 | covered | 实测事实 |
| S27 §0、§1、§2、§3 | complete | 摘要、背景、定位、竞品 | — | — | background | 背景信息，不产生 M1 实现项 |
| S28 §4.2 非目标（V1） | complete | 不做共享/绕过/改内核/自动切换/云端/移动端/v1 兼容 | spec §12 | — | non-goal | 明确排除 |
| S29 §5.3 P1/P2 需求 F7–F12 | complete | 多 provider 适配器、历史预测、导出、自动轮换、项目级绑定、托盘 | — | — | non-goal | M1 不实现，留待后续 |
| S30 §7.1 deepseek / zhipu / minimax / Anthropic/OpenAI 行 | complete | P1 适配器与本地统计兜底说明 | — | — | non-goal | M1 不接入 P1 provider；无接口账号走 F5 |
| S31 §11 M0（已完成背景） | complete | M0 任务、判据与实测结果 | spec §2、§12 | A3、A4、A12 | background | 已完成，作为实现依据 |
| S32 §11 M2/M3 | complete | 扩展与智能化里程碑 | — | — | non-goal | 后续里程碑 |
| S33 §12.2 Q1–Q4 待确认问题 | complete | Q1 不触发；Q2/Q3/Q4 为后续决策 | spec §12 | — | background | Q1 已不触发；其余不阻塞 M1，按默认 D4/D6 |
| S34 附录 B 术语表、附录 C V0.2 审查摘要 | complete | 术语、历史审查记录 | — | — | background | 参考信息 |

# 非目标

- 不实现 F7–F12（多 provider 适配器、历史曲线/预测、独立导出功能、自动轮换、项目级绑定、托盘常驻/跨平台）。
- 不做云端服务、登录/多用户、账号共享/转卖、绕过限额、修改 opencode 内核。
- 不直接写 opencode.db，不采购/抓取第三方凭证；不新增遥测或外部上报。
- 不承诺兼容 opencode v1；M1 兼容基线为 v2.x（当前 v2.6.6）。
- 不提供凭证导入/导出界面（按 PRD 12.2 Q4，后续决定）。

# 验收示例

- `GET /api/accounts`（及 `POST /api/accounts/sync`）返回与 opencode 账号一致的列表：包含 integration、label、凭证类型、active、最近同步时间；包含 environment 类型只读项；响应不含密钥/令牌明文；opencode 服务不可用时回退只读 `opencode.db` 仍能发现账号。
- 在空白 workbench 数据目录、无需手工录入密钥的情况下启动 `ocw serve` 并完成一次同步/轮询后，`GET /api/quotas` 返回自动发现的账号及缓存限额快照；页面无需配置即可加载。
- `opencode-go` 集成的每个 key 账号均通过各自凭证独立调用 Go 用量接口，产出各自的 5h/周/月三条 meter（percent、limited、resetsAt），不同账号数值互不混用且与提供方响应一致。
- `opencode` 集成 OAuth 账号通过 Console 接口获取 budgets 与 Go meter：预算按 `spent/limit` 生成使用率 meter 并展示已用/上限与重置时间；budgets 为空数组显示“无预算规则”；`limit ≤ 0` 的预算不参与耗尽与告警判定。
- 凭证过期/401/403 显示“凭证失效（需重新登录或更换密钥）”类状态而不是“无额度”；未知与已过期（超过轮询间隔 3 倍未更新）状态可区分；状态优先级为耗尽 > 严重 > 预警 > 充足（未知单列），且 API/页面可见数据来源与更新时间。
- `GET /api/quotas` 返回最近缓存快照，`POST /api/quotas/refresh` 立即触发所有可用适配器拉取；后台按配置间隔轮询（默认 45 秒）；SSE `/api/events` 推送 `quota.updated`、`account.changed`、`alert.triggered`、`adapter.health`。
- 账号写操作 `POST /api/accounts/:id/activate`、`PATCH /api/accounts/:id`、`DELETE /api/accounts/:id` 在带 `X-OCW-Confirm: true` 时走 opencode 官方 API（切换失败时降级 `opencode auth switch`），缺少确认标志返回 400；environment 类型拒绝操作；失败返回可读错误且不改变状态；成功后同步账号并广播 `account.changed`。
- 预警引擎按默认 80%（warning）/95%（critical）以及 `limited=true`（或预算 `limit>0 且 spent≥limit`）判定；同一 `meter_key` + 重置窗口（`resetsAt` 或 UTC 自然小时/日/周/月桶）只触发一次，窗口重置后可再触发；本地统计不触发；`GET/PUT /api/alerts/rules` 可配置并持久化；`GET /api/alerts/events` 返回含账号、meter、阈值、触发时数值、数据来源的告警记录。
- `GET /api/usage/local?range=24h|7d|30d` 以只读连接聚合 opencode.db 的 message 数据，返回时间范围、总计与按 provider 汇总（含最近活跃模型、tokens、cost），标注“本地统计”语义，不触碰 part 表、不写库；无数据/库不可用返回空状态结构，且结果不触发告警。
- 服务仅绑定 127.0.0.1（默认 4310）；非本机 Host/Origin 返回 403；用测试假密钥走通拉取后，API 响应、SSE 事件、日志与 workbench.db 中均不出现该密钥值；workbench.db 不存在保存密钥/令牌的列或值（`setting.key` 仅为配置键名）；写接口缺失确认标志返回 400。
- `workbench.db` 创建 account_ref、quota_snapshot、quota_hourly、alert_rule、alert_event、poll_state、setting 表；逐次快照保留 14 天、小时聚合保留 12 个月、raw_json 默认不写（仅错误或调试开关开启时保存，7 天后清理）；清理逻辑可执行且不删除有效账号、规则与设置。
- 单个 adapter/账号失败不影响其他账号刷新；失败按退避重试且有上限，成功后恢复常规轮询；opencode 服务不可用时账号发现回退只读 DB 且状态接口返回可读原因；服务重启后可从 workbench.db 恢复快照并继续轮询。
- 构建后的 CLI 支持 `serve`（Web+API，127.0.0.1:4310）、`status`（输出账号与最新限额摘要）、`switch <integration> <label|id>`（官方路径切换）、`watch`（终端轮询视图）、`export`（导出快照/用量 JSON 或 CSV）；`--help` 可用。
- `npm run build` 成功生成 React/Vite 前端并由 `ocw serve` 托管；页面包含总览、账号、用量、告警、设置五个视图；总览渲染账号卡片（状态、来源、更新时间、meter 条），并展示“无预算规则/凭证失效/无额度数据/已过期/尚未拉取”等状态；`npm test` 通过。

# 约束与不变量

- 遵守 PRD §8.6 Adapter 契约：`fetch` 只读、不得修改 opencode 状态或切换 active credential；不记录/缓存/返回令牌；本地统计不走 `QuotaAdapter`。
- opencode 写入只走 `/api/credential/*` 或 `opencode auth switch`（降级），不直接写 `opencode.db`；只读访问 opencode.db（`readonly: true`）。
- 密钥安全：不落 workbench.db、不进前端/SSE/日志/快照；API 序列化只输出脱敏字段；仅监听 `127.0.0.1`；Host/Origin 校验；写接口确认标志。
- HTTP 客户端：Console/Go 请求设置明确 `User-Agent`（`OpenCode-Workbench/0.1`）、`Accept: application/json`、超时（15s）；正确映射 401/403/Cloudflare 1010/超时/解析错误。
- 测试不依赖真实外网与真实账号：使用 fake opencode、fake Console/Go 服务与临时 SQLite/opencode.db；不修改本机 opencode 账号状态（除用户已同意的 live 验证外）。
- 仅实现 M1 范围；不改 PRD 已确认的需求边界（如需改变走需求变更）。

# 决策

- 技术栈采用 D6：Node 22 + TypeScript；Hono + @hono/node-server（127.0.0.1:4310）；React + Vite；better-sqlite3；Vitest；esbuild 打包 CLI；构建产物 `dist/cli.mjs` 与 `dist/web/`。
- 工作台数据默认放在 `~/.local/share/opencode-workbench/workbench.db`，可用 `OCW_DATA_DIR` 覆盖；opencode 状态目录默认 `~/.local/state/opencode`、数据目录 `~/.local/share/opencode`，可用环境变量覆盖（便于测试）。
- 默认轮询间隔 45 秒（设置项可配置）；默认告警阈值 80%（warning）/95%（critical）；默认规则为全局 `meter_key='*'` 两条规则；告警窗口按 PRD F4 定义。
- PRD 8.5 未明确的 API 细节由 spec 细化：写接口确认标志使用 `X-OCW-Confirm: true`；错误统一 `{ error: string }`；响应结构见 spec 各节。
- opencode API key（非 OAuth）在 M1 不强制支持 Console 限额：遇到 401/403 显示“凭证失效/无权限”，不伪造数据；OAuth 需处理 token 过期提示，刷新逻辑 M1 采用“复用 opencode 刷新能力或提示重新登录”的最小实现。
- 测试策略：Vitest 覆盖 adapter、bridge、store、alerts、server API、security、local usage；另提供构建后 CLI/静态托管 smoke 检查。

# 待解决问题

无阻塞问题；PRD 12.2 的 Q2–Q4 不阻塞 M1，按默认决策（D4/D6）执行。
