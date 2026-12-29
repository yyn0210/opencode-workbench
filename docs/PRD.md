# OpenCode Workbench 产品方案（PRD）

| 项目 | 内容 |
|---|---|
| 文档版本 | V0.4（Console API key 模式） |
| 日期 | 2026-12-29 |
| 状态 | 已审查修订；M1 已归档；V0.4 架构变更为 Console API key 模式 |
| 产品代号 | OpenCode Workbench（CLI 名：`ocw`） |
| 工作区 | `D:\workspaces_agents\opencode-workbench` |

> 说明：V0.1 的默认决策（第 12.1 节 D1–D7）来自 2026-12-29 的方案讨论，用户当时未对三项澄清问题作出选择，故按推荐默认值推进；V0.2 为文档自审修订，V0.3 回填 M0 可行性验证结论（见 `docs/spikes/2026-12-29-m0-quota-feasibility.md`），均不改变这些默认值，仍均可推翻。

---

## 0. 一页摘要

**一句话定位**：本地优先的 OpenCode 多账号与限额驾驶舱——自动发现已有 opencode 账号，一屏看清算力余量，一键切换到还有额度的账号。

**要解决的问题**：同时持有多个 AI coding 订阅/账号的开发者，在限额耗尽时才发现额度用完；opencode 虽已支持多账号保存与切换，但没有跨账号的限额总览、历史、预警和切换编排。

**V1 方案**：本地 Web 控制台 + CLI（`ocw`）。读取 opencode 本地账号，聚合 OpenCode Go / OpenCode Console 的限额（官方数据优先；无法获取时如实显示未知，并以本地统计辅助）；其他 provider 用适配器扩展。MVP 只做查看、预警、**显式手动切换**与账号维护（改名/删除），不自动修改 opencode 状态。

**北极星指标**：每月“限额耗尽后才发现”的次数（以上线前 4 周自评为基线，上线后下降 ≥ 80%）。

---

## 1. 背景与问题

> 本文所有实测基于本机 Windows + opencode v2.6.6；产品兼容基线为 opencode v2.x，不承诺兼容 v1 旧版（见 7.3）。

### 1.1 本地调研事实（本机 opencode v2.6.6 实测）

| 事实 | 说明 |
|---|---|
| opencode 已原生支持同一集成多账号 | `opencode auth list / login / switch / logout`；另有 `auth export / import` |
| 账号存放位置 | 本地 SQLite `~/.local/share/opencode/opencode.db` 的 `credential` 表（含 `integration_id`、`label`、`value`、`active`、`time_created` 等）；`value` 含密钥/令牌，读取时必须脱敏 |
| 本地服务 API | `opencode service status` → `http://127.0.0.1:42000`（默认端口，应动态发现）；`/openapi.json` 暴露 `credential.list/create/update/remove/activate`、`integration.list` 等；鉴权已确认（M0）：`~/.local/state/opencode/service.json` 的 `url` + `password`，Basic auth（用户名 `opencode`）直连成功，也可用 `opencode api` CLI 代理 |
| 限额接口 | `GET /api/experimental/usage/limits` 返回 `{ workspace, go: { rolling, weekly, monthly }, budgets[] }`；每项 meter 含 `percent`（0-100）、`limited`、`resetsAt`（毫秒时间戳） |
| 限额接口的关键限制 | 只返回“当前激活的 Console 登录态（workspace）”的数据；实测当前激活为 API key 账号时返回 `{"data": null}` |
| Console / Go 用量接口（v2.6.6 源码 + M0 实测） | `opencode-go` key：`GET https://opencode.ai/zen/go/v1/usage`（Bearer key，不带 org 头）逐账号返回 rolling/weekly/monthly；Console OAuth：`GET {server}/api/policies/current-budgets`（Bearer access + `x-org-id`）与 Go 端点（+ `x-opencode-org-id`）；在 Cloudflare 后，需非默认 UA（实测 `OpenCode-Workbench/0.1` 可访问） |
| 凭证时效（M0 实测） | `opencode` 集成的 API key 已过期，Console/Go 接口返回 401 `api_key_expired`；OAuth access token 有有效期（当前有效，约 20 天后到期）；两者需在 UI 区分“凭证失效/需重新登录”与“无额度” |
| 本地会话数据 | `message` 表 `data` 字段记录 `providerID`、`modelID`、`cost`、`tokens`（input/output/reasoning/cache）；**不记录使用了哪个 credential**；`part` 表体积占数据库绝大部分 |
| 官方写入路径 | 官方建议不要直接编辑 SQLite；账号增删改/切换应走 `/api/credential/*` 或 `opencode auth` 系列命令 |
| 本机账号样本（脱敏，`opencode auth list` 口径） | OpenCode Go ×2、OpenCode ×2（OAuth + API key）、DeepSeek、MiniMax ×2、智谱 Coding Plan、商汤、1 个 environment 类型，共 10 个凭证 |

### 1.2 现有方案的缺口

1. **没有跨账号视图**：`usage/limits` 只看当前激活登录态，无法同时查看两个 OpenCode Go 账号的余量。
2. **opencode 原生只看账号不看额度**：`/connect` 与 `auth list` 能激活、改名、删除，但没有任何限额信息。
3. **各 provider 控制台各自为政**：DeepSeek、智谱、MiniMax 等额度分散在不同控制台，需要逐个登录。
4. **没有历史、预测与预警**：无法知道“按当前速度多久会耗尽”，也没有临期提醒。
5. **没有切换编排**：耗尽后需要手动记起命令、找到正确账号再切换。
6. **社区工具覆盖不全**：`cc-switch`、`ccusage`、Claude Code 用量监控等大多只覆盖单家 provider，且不接管 opencode 的账号存储。

### 1.3 机会声明

**“opencode 多账号 × 统一限额视图 × 一键切换”目前是空白。**
本产品不重复录入密钥、不修改 opencode 内核，只做一层本地驾驶舱：发现账号 → 聚合限额 → 预警 →（经官方路径）切换。

---

## 2. 产品定位

### 2.1 一句话定位

本地优先的 OpenCode 多账号与限额驾驶舱：自动发现你已有的 opencode 账号，一屏看清剩余额度，一键切到还有额度的那个。

### 2.2 目标用户

- **主要用户**：同时持有 2 个以上 AI coding 订阅/账号、以 opencode 为主力的个人开发者。
- **典型画像**：本机有 2 个 OpenCode Go 账号 + 若干 Coding Plan（智谱、MiniMax 等）的开发者，常在限额耗尽时被打断。
- **非目标用户（V1）**：需要团队共享账号的团队、需要云端多租户的买家、想共享/转卖账号或绕过限额的用户。

### 2.3 核心场景（Jobs to be done）

| # | 场景 | 用户想要完成的事 | 产品回应 |
|---|---|---|---|
| 1 | 开工前 5 秒 | “今天该用哪个账号？” | 总览页显示每个账号的剩余额度、重置倒计时，并给出“当前推荐” |
| 2 | 限额耗尽时 | “切到还有额度的账号，别打断我” | 卡片一键切换（显式确认）+ 切换后即时刷新 |
| 3 | 周期复盘 / 睡前 | “哪个账号快见底、该补哪张卡？” | 限额历史曲线、耗尽预测、预警记录 |
| 4 | 新增账号 | “不想再录一遍密钥” | 复用 opencode 已存凭证，零重复录入 |
| 5 | 新增 provider | “把 DeepSeek/智谱/MiniMax 的额度也放进来” | P1 适配器扩展，本地统计兜底 |

### 2.4 价值主张

- **看得见**：所有账号的限额变成一眼可见的卡片。
- **来得及**：阈值预警 + 重置时间，不再“耗尽才发现”。
- **切得快**：一键切换，走 opencode 官方能力，不破坏现有配置。
- **不泄密**：数据不出本机，密钥不进前端、不进日志、不进快照库。

---

## 3. 竞品与替代方案

> 以下为截至 2026-12 公开信息概述，用于定位差异化，不构成对第三方最新版本的完整评测。

| 方案 | 账号管理 | 跨账号限额总览 | 历史/预警 | 一键切换 | 主要缺口 |
|---|---|---|---|---|---|
| opencode 原生（`/connect`、`auth`） | ✅ 多账号 | ❌ 只看当前 | ❌ | ✅ 命令行 | 无统一限额视图 |
| 各 provider 控制台 | 单账号 | 仅单家 | 有限 | ❌ | 需逐个登录，口径不一 |
| cc-switch / ccusage / 用量监控类工具 | 单家为主 | 仅单家 | 部分 | 部分 | 不覆盖 opencode 全部账号与凭证 |
| 自写脚本 | 有限 | 取决于脚本 | ❌ | 脆弱 | 维护成本高、接口一变就坏 |
| **OpenCode Workbench** | ✅ 复用 opencode | ✅ 聚合 + 来源标注 | ✅ | ✅ 官方路径 | — |

**差异化**：零配置发现 opencode 账号、官方数据优先 + 本地统计辅助、对每张卡透明展示“数据来源 + 更新时间”。

---

## 4. 目标与非目标

### 4.1 产品目标（V1）

1. 打开工具 5 秒内看清本机全部 opencode 账号及其额度状态。
2. 在 M0 结论约束下，把 OpenCode Go（5h/周/月）与 OpenCode Console（budgets）做到可验证地准确（数据源由 M0 决定，见第 11 节）。
3. 用官方路径完成账号切换，操作成功后状态一致率 100%，不破坏 opencode 现有状态。
4. 在额度达到阈值或耗尽前主动提醒。
5. 对没有官方额度接口的 provider 给出诚实的本地统计（不冒充额度），并明确标注来源。

### 4.2 非目标（V1）

- 不做账号共享、转卖、池化出租。
- 不做任何绕过限额、伪造请求或风控规避。
- 不修改 opencode 内核，不 fork opencode。
- 不在 MVP 中默认自动切换账号。
- 不做云端多租户、团队协作、计费代付。
- 不做移动端。
- 不兼容 opencode v1 旧版。

### 4.3 成功指标

| 类型 | 指标 | 目标 | 口径 |
|---|---|---|---|
| 北极星 | 每月“限额耗尽后才发现”的次数 | 下降 ≥ 80% | 上线前 4 周用户自评月均值为基线；上线后按月统计；无法自评时以上线后首月为基线 |
| 覆盖 | OpenCode 系账号的限额可见率 | 100%（M0 已验证 P1：本机 2 个 Go + Console OAuth 可查；过期 API key 单列） | 可查询账号中，能以官方数据展示至少一项限额的账号数 ÷ 可查询账号总数；凭证失效（401/过期）账号标注“凭证失效”并单独列出，不计入可查询分母 |
| 效率 | 打开工具 → 定位到可用账号 | < 5 秒 | 从打开总览到首屏可操作（可定位到可用账号）的本地测量中位数 |
| 可靠性 | 后台轮询成功率 | ≥ 99% | 7 天滚动：成功产出可解析快照的轮询次数 ÷ 计划轮询次数（不含用户关机/服务停止时段） |
| 可靠性 | 手动切换成功率 | 100% | 切换操作中“opencode 激活状态与工具内显示一致”的次数 ÷ 切换操作总次数 |
| 准确性 | 预警误报 | 0 | 基于官方/opencode 数据的告警中，因阈值解析或状态判断错误产生的条数；本地统计不触发阈值告警 |

---

## 5. 功能需求

### 5.1 优先级总览

| 优先级 | 编号 | 功能 | 备注 |
|---|---|---|---|
| P0 | F1 | 账号自动发现 | 零配置 |
| P0 | F2 | 实时限额总览 | 核心 |
| P0 | F3 | 账号操作（切换/改名/删除） | 官方路径 |
| P0 | F4 | 额度预警 | 站内通知 |
| P0 | F5 | 本地用量统计 | 诚实标注，不冒充额度 |
| P0 | F6 | 安全基线 | 本地 only |
| P1 | F7 | 多 provider 适配器 | 智谱/MiniMax/DeepSeek/Anthropic/OpenAI |
| P1 | F8 | 历史与预测 | 快照曲线 + 耗尽预测 |
| P1 | F9 | 导出 | CSV/JSON |
| P2 | F10 | 自动轮换（opt-in） | 默认关闭 |
| P2 | F11 | 项目级账号绑定 / 多账号并行 | 复杂度最高 |
| P2 | F12 | 托盘常驻 / 跨平台打包 | 体验增强 |

### 5.2 P0 需求详述

#### F1 账号自动发现

**用户故事**：作为用户，我打开工具就能看到 opencode 里已有的全部账号，不需要重新输入密钥。

**功能描述**
- 通过 opencode 本地服务 API（`GET /api/credential`、`GET /api/integration`）发现账号；服务不可用或鉴权不可用时回退为对 `opencode.db` 的**只读**查询。
- 展示字段：integration 名称、label、凭证类型（key/oauth/environment/external）、是否当前激活、最近同步时间。
- 提供账号数量摘要与按 integration 分组。
- environment 类型账号只读展示，不参与切换/改名/删除操作。

**验收标准**
- [ ] 列出的账号与 `opencode auth list` 一致（含 environment 类型的只读展示）。
- [ ] 列表展示 integration、label、凭证类型、激活状态、最近同步时间五个字段；账号数量摘要与分组计数正确。
- [ ] 任何接口响应、页面、日志中都不出现密钥/令牌明文。
- [ ] 首次加载无需任何配置或手填密钥。

#### F2 实时限额总览

**用户故事**：作为用户，我想在一个页面看到每个账号当前还剩多少额度、何时重置，从而决定用哪个账号。

**功能描述**
- 每个账号一张卡片，包含：
  - OpenCode Go：`rolling`（5 小时）、`weekly`、`monthly` 三条 meter，显示百分比条、`limited` 状态、`resetsAt` 倒计时。
  - OpenCode Console：`budgets` 列表。对每个预算计算使用率 `percent = spent / limit × 100`（`limit > 0` 时），按 meter 同样规则展示与判定状态；同时展示 `spent / limit` 数值、`resetsAt`、`scope`/`coverage`。`limit ≤ 0` 或金额结构无法解析时只展示原始数值，状态置为未知，且不参与耗尽与阈值告警判定。金额按官方数值字段 `limitDollars`/`spentDollars` 归一化（M0 源码确认）。
  - Console budgets 与 Go meter 通过 Console 官方接口按 OAuth 凭证查询（M0 实测本机 budgets 为空数组）；`opencode` API key 凭证返回 401 `api_key_expired` 时显示“凭证失效”。
  - 状态标签：充足 / 预警 / 严重 / 耗尽 / 未知（判定与优先级见 6.4）。
  - 数据来源标签：官方 / opencode（本地服务）；以及“更新于 X 秒前”。
- 打开页面立即显示最近一次缓存快照；后台每 30–60 秒轮询（按 provider 限频），通过 SSE 推送到前端；支持手动刷新。
- 无官方数据或拉取失败时显示“未知/已过期”，不伪造数值，不影响其他账号展示；本地统计（F5）只在“用量”页展示，不冒充剩余额度，也不计算额度百分比。
- environment 类型或无额度来源的账号显示“未知（无额度数据）”，不参与告警。

**验收标准**
- [ ] 本机 2 个 OpenCode Go 账号可在同一页面各自展示 5h/周/月三项 meter（分别来自各自 API key 的官方接口），数值与官方接口返回一致。
- [ ] Console OAuth 账号展示 Go meter 与 budgets（budgets 为空数组时显示“无预算规则”）；`spent/limit`、使用率、`resetsAt` 与接口返回一致。
- [ ] 凭证过期/失效显示“凭证失效（需重新登录或更换密钥）”，不展示伪造或错配到其他账号的数据。
- [ ] 每张卡片可见数据来源与更新时间；超过轮询间隔 3 倍未更新标记为“已过期”。
- [ ] 页面打开后 ≤ 1 秒出现首屏（缓存）；增量更新经 SSE 到达。
- [ ] 手动刷新触发一次针对所有可用适配器的拉取。

#### F3 账号操作

**用户故事**：作为用户，我可以在工具里切换当前账号、改名、删除，而不用记命令行。

**功能描述**
- **切换**：调用 opencode 本地 API `POST /api/credential/{id}/activate`；不可用时降级为 `opencode auth switch <integration> <label|id>`。切换前二次确认，提示“切换对该 integration 的后续新建会话生效；可能影响正在运行的会话（实际行为以 opencode 为准）”；检测到活跃会话时给出额外警示。
- **改名**：`PATCH /api/credential/{id}`（仅改 label）。
- **删除**：`DELETE /api/credential/{id}`，二次确认；删除当前激活账号时提示后续激活账号以 opencode 行为为准。
- **新增**：提供 `opencode auth login` 的引导入口（复制命令 / 打开终端），不在 Web 表单中收集密钥。
- environment 类型账号只读，不提供上述操作。
- 操作完成后立即刷新账号列表与限额。

**验收标准**
- [ ] 切换后 `opencode auth list` 的激活状态与工具内一致。
- [ ] 所有写操作只走 opencode 官方 API 或 CLI，不直接写 `opencode.db`。
- [ ] 取消确认不产生任何状态变更。
- [ ] 删除/改名失败时给出可读的错误信息与原始错误摘要（脱敏）。
- [ ] environment 类型账号不出现切换/改名/删除入口。

#### F4 额度预警

**用户故事**：作为用户，我希望在额度快到上限或耗尽时收到提醒，而不是任务跑一半才发现。

**功能描述**
- 判定：任一 meter（含预算使用率）`80% ≤ percent < 95%` 为“预警”，`percent ≥ 95%` 为“严重”，`limited = true`（或预算 `limit > 0` 且 `spent ≥ limit`）为“耗尽”（最高优先级）；优先级顺序见 6.4。本地统计不参与阈值告警。
- 按 `meter_key` + 重置窗口去重：`window_key = meter_key + ':' + (resetsAt ?? 自然周期 bucket)`（无 `resetsAt` 时按 meter 周期取 UTC 自然小时/日/周/月桶）。同一周期内只提醒一次。
- 通知渠道：站内（Toast + 告警列表）为 P0；系统通知 / 浏览器通知为增强项。
- 耗尽时在卡片上显示“何时恢复”（基于 `resetsAt` 倒计时）；无 `resetsAt` 时说明“恢复时间未知”。

**验收标准**
- [ ] 阈值、启用状态可在“告警”页配置并持久化；轮询间隔等全局设置位于“设置”页。
- [ ] 告警触发时，告警列表出现对应事件且当前会话出现 Toast；同一窗口内重复轮询不会重复触发。
- [ ] 窗口重置后再次越线可重新触发。
- [ ] 每条告警记录包含账号、meter、阈值、触发时数值与数据来源；不因本地统计数据触发阈值告警。

#### F5 本地用量统计

**用户故事**：对于没有公开额度接口的 provider，我也想大概知道这段时间用了多少。

**功能描述**
- 只读打开 `opencode.db`，按 `message.data` 中的 `providerID`、`modelID`、`cost`、`tokens`、`time` 聚合近 24 小时 / 7 天 / 30 天的用量；只扫描时间窗口内的 `message` 行，不触碰 `part` 大表。
- 展示“最近活跃模型”、tokens 与 cost（按 provider 维度）。
- 页面与接口一律标注“本地统计”，不冒充官方额度；不尝试从中反推“剩余百分比”，不产生额度告警。
- 会话数据不含 credential 归属，本地统计只能做到 provider 维度。

**验收标准**
- [ ] 仅使用 SQLite 只读连接（`mode=ro`），不写入；在 opencode 正常运行、WAL 模式下连续 3 次查询不出现 busy/locked。
- [ ] 24 小时 / 7 天 / 30 天可切换，结果带时间范围与“本地统计”标签。
- [ ] 本机 1.7GB 数据库下，单次聚合 P95 < 2 秒。
- [ ] 无数据时显示空状态说明。

#### F6 安全基线

**功能描述**
- 服务仅监听 `127.0.0.1`，默认端口 `4310`（可配置）；与 opencode 默认端口 `42000` 区分。
- 仅接受本机来源：校验 `Host`/`Origin`（防 DNS rebinding），非本机来源返回 403；REST 与 SSE 均适用。
- 前端与内部 API 永不返回密钥明文；日志统一脱敏（`key` / `token` / `secret` / `password` / `access` / `refresh` 等字段）。
- workbench 自有数据库**不保存**任何密钥，只存 credentialId、label、快照与配置。
- 写操作（切换/改名/删除）需显式用户操作；MVP 不提供自动切换。
- 不引入遥测与外部上报；除 provider 官方接口和 opencode 本地服务外不发起外网请求。

**验收标准**
- [ ] 服务只绑定 `127.0.0.1:4310`（或配置端口）；非本机 `Host`/`Origin` 请求返回 403。
- [ ] 用一条测试假密钥走通一次拉取后，任何 API 响应、SSE 事件与日志文件中均不出现该密钥值。
- [ ] `workbench.db` 中不存在保存密钥/令牌值的列或数据（`setting` 表的 `key` 仅为配置键名）；用测试假密钥验证数据库文件中不出现该密钥值。
- [ ] 写接口在缺少显式用户操作确认标志时拒绝执行（例如缺少确认参数返回 400）。

### 5.3 P1 / P2 需求概要

| 编号 | 需求 | 说明 |
|---|---|---|
| F7 | 多 provider 适配器 | 智谱 Coding Plan、MiniMax Coding Plan、DeepSeek 余额、Anthropic/OpenAI OAuth 用量；逐家验证接口与字段，独立健康状态 |
| F8 | 历史与预测 | 保存每次快照；绘制限额曲线；按当前消耗速率估算“约 X 小时后耗尽”（标注为估算） |
| F9 | 导出 | 当前快照与历史导出 CSV/JSON |
| F10 | 自动轮换（opt-in） | 当前账号 `limited` 时按策略切到下一个可用账号；支持冷却时间与恢复回切；默认关闭；切换前记录原因，可审计 |
| F11 | 项目级 / 会话级绑定 | 按项目或会话指定账号，支持多账号并行；需评估 opencode 是否支持会话级凭证 |
| F12 | 托盘常驻 / 跨平台 | 后续可做 Tauri 托盘、系统通知、Windows/macOS/Linux 打包 |

---

## 6. 用户体验与信息架构

### 6.1 信息架构

```
OpenCode Workbench
├── 总览 Dashboard        /            推荐账号 + 所有账号限额卡片
├── 账号 Accounts         /accounts    账号列表、切换、改名、删除、新增引导
├── 用量 Usage            /usage       本地统计（provider/model/时间范围）
├── 告警 Alerts           /alerts      规则配置 + 告警事件
└── 设置 Settings         /settings    轮询间隔、通知开关、adapter 健康、存储与隐私说明
```

### 6.2 核心流程

1. 启动 `ocw serve`（默认启动 Web + API，监听 `127.0.0.1:4310` 并打印访问地址）→ 探测 opencode 本地服务（地址取自 `opencode service status`，默认 `127.0.0.1:42000`，不硬编码）。
2. F1 发现账号 → 读取最近快照渲染首屏 → 后台调度器按 provider 拉取新快照 → 写入快照库 → SSE 刷新 UI。
3. 用户在卡片点“切换” → 二次确认 → 调用 opencode 官方接口 → 刷新账号与限额 → Toast 反馈。
4. 告警引擎对每次新快照判定阈值 → 命中后写入告警事件并通知；同一窗口去重。
5. 用户在总览页看到“当前推荐”卡片，或直接按卡片余量自行决定。

**CLI 命令约定（MVP）**：`ocw serve`（Web + API）、`ocw status`（打印账号与最新快照）、`ocw switch <integration> <label|id>`（经官方路径切换）、`ocw watch`（终端轮询视图）、`ocw export`（导出快照/用量）。

### 6.3 总览页线框

```
OpenCode Workbench                          [刷新] 更新于 12s 前
当前推荐：OpenCode Go 2  （5h 45% · 周 32% · 月 18%）

┌ OpenCode Go ●当前 ─────┐ ┌ OpenCode Go 2 ─────────┐ ┌ OpenCode (OAuth) ──────┐
│ 5h   ████████░░ 82%     │ │ 5h   ████░░░░░░ 45%    │ │ budgets                │
│ 周   ██████░░░░ 61%     │ │ 周   ███░░░░░░░ 32%    │ │ 本月 $18 / $50         │
│ 月   ████░░░░░░ 44%     │ │ 月   ██░░░░░░░░ 18%    │ │ 3 项预算 · 下次重置 6d │
│ 2h13m 后重置  [切换]    │ │ 5h 后重置  [切换]      │ │ [切换] [详情]          │
└─────────────────────────┘ └────────────────────────┘ └────────────────────────┘
```

### 6.4 状态与文案规范

**状态优先级**：耗尽 > 严重 > 预警 > 充足；任一 meter/预算命中更高优先级即取高优先级；全部无数据为未知。阈值同时适用于 Go meter 的 `percent` 与预算使用率 `spent / limit × 100`。

| 状态 | 判定（默认） | 展示 |
|---|---|---|
| 充足 | `limited = false` 且所有 meter/预算 `percent < 80` | 绿色 / 正常 |
| 预警 | 任一 meter/预算 `80 ≤ percent < 95` | 黄色 / 提醒 |
| 严重 | 任一 meter/预算 `percent ≥ 95` 且 `limited = false` | 橙色 / 强提醒 |
| 耗尽 | `limited = true`（或预算 `limit > 0` 且 `spent ≥ limit`） | 红色 / 显示恢复时间（未知则说明） |
| 未知 | 拉取失败、无官方额度接口或凭证类型不支持 | 灰色 / 说明原因 |

**已过期**为派生展示态（不落库）：`now - fetchedAt > 3 × 轮询间隔` 时叠加“数据可能已过期”角标。

**数据来源标签**：`官方`（provider 官方 API，`source = official`）/ `opencode`（opencode 本地服务接口，`source = opencode_local`）。本地统计单独标注“本地统计”，不作为额度来源。

---

## 7. 数据源与可行性

### 7.1 数据源矩阵

| Provider | 限额模型 | 候选数据源 | 状态 | MVP 策略 |
|---|---|---|---|---|
| opencode-go（OpenCode Go） | 5h / 周 / 月 meter + `status`（`ok`/`rate-limited`）+ `resetsAt` | `GET https://opencode.ai/zen/go/v1/usage`（Bearer Go key，不带 org 头） | 🟢 M0 已验证（逐账号） | 官方接口直查；`status = rate-limited` → `limited = true` |
| opencode（OpenCode Console） | workspace budgets + Go meter | OAuth：`GET {server}/api/policies/current-budgets`（Bearer access + `x-org-id`）与 Go 端点（Bearer access + `x-opencode-org-id`）；API key 凭证实测过期 401 | 🟢 OAuth 已验证；有效 API key 待复测 | OAuth 按官方接口查询；401/403 显示“凭证失效/无权限” |
| deepseek | 账户余额 | `GET https://api.deepseek.com/user/balance`（公开接口，字段待 P1 接入前复核） | 🟢 有公开文档 | P1 适配器 |
| zhipuai-coding-plan | 周期额度 | `open.bigmodel.cn` 监控/额度接口（具体路径与鉴权待验证） | 🟡 待验证 | P1 适配器 |
| minimax-cn-coding-plan | 周期额度 | MiniMax 开放平台/控制台接口（具体路径与鉴权待验证） | 🟡 待验证 | P1 适配器 |
| Anthropic / OpenAI OAuth | 5h / 周利用率 | 社区已知 OAuth 用量接口（待验证） | 🟡 待验证 | P1 适配器 |
| 商汤 sensenova / Ollama / environment 类型 / 其他 | 无公开额度接口 | 只读 opencode.db 本地统计或仅展示 | ⚪ 本地统计 | F5 兜底，不展示额度百分比 |

> 状态说明：🟢 已验证/有公开文档；🟡 有线索/社区先例但需实测；⚪ 无官方额度接口。M0 结论为 P1（直接逐账号查询可行），证据见 `docs/spikes/2026-12-29-m0-quota-feasibility.md`。
> 未列出的 environment 类型凭证（如 dth）只在账号列表只读展示，不查询额度。

### 7.2 取数策略（M0 已验证）

1. **OpenCode Go 官方接口**：`GET https://opencode.ai/zen/go/v1/usage`（Bearer Go key，不带 org 头）逐账号返回 rolling/weekly/monthly。
2. **OpenCode Console 官方接口**（OAuth）：`GET {server}/api/policies/current-budgets` 与 Go 端点，分别带 `x-org-id` 与 `x-opencode-org-id`。
3. **其他 provider 官方额度 API**：按 F7 适配器逐家接入（DeepSeek/智谱/MiniMax/…，接入前先验证）。
4. **opencode 本地服务 `/api/experimental/usage/limits`**：仅在 active 为 Console OAuth 时返回当前 workspace 数据，保留作交叉校验/兜底，不是 F2 主路径。
5. **本地统计**：只读聚合 `opencode.db` 的 tokens/cost（不是额度，只在用量页展示，明确标注“本地统计”）。

**降级路径**（若未来官方接口失效或被阻断，对应 R1/R9）：
- 受限展示（“不可直接查询/数据受限”）+ 本地统计；
- 不自动切换账号取数；是否提供“临时切换查询并恢复”实验能力由用户决定（原 Q1，当前不触发）；
- 不提供自动轮询切换。

### 7.3 关键约束

- `usage/limits` 仅对当前激活的 Console 登录态返回数据（已实测）；F2 主路径改用官方直连接口（见 7.2）。
- Console/Go 接口在 Cloudflare 后：需设置明确 `User-Agent`（实测 `OpenCode-Workbench/0.1` 等可用，默认 Python-urllib UA 返回 1010）；接口属非公开内部 API，随 opencode 版本可能变化，需契约测试与健康降级。
- 本地服务鉴权已确认：`~/.local/state/opencode/service.json` 的 `url` + `password`，Basic auth（用户名 `opencode`）直连 200；也可用 `opencode api` 代理。
- 凭证可能失效或过期：本机 `opencode` 的 API key 实测返回 401 `api_key_expired`；OAuth access token 有有效期（当前有效，约 20 天后到期），M1 需处理刷新或提示重新登录。
- 本地会话数据不含 credential 归属 → 无法按账号拆分本地用量，只能按 provider 维度。
- 「实时」的产品定义：页面打开时 30–60 秒轮询 + SSE 推送；首屏来自缓存；provider 服务端数据本身可能有分钟级延迟，UI 必须显示更新时间。
- 兼容基线：opencode v2.x（当前实测 v2.6.6）；不承诺兼容 v1。

---

## 8. 技术方案

### 8.1 架构方案对比

| 维度 | A. 单文件 CLI + JSON 快照 | B. 本地 Web 控制台 + CLI（推荐） | C. Tauri 桌面托盘 |
|---|---|---|---|
| 开发速度 | ⭐⭐⭐⭐⭐ | ⭐⭐⭐⭐ | ⭐⭐ |
| 可视化 / 实时体验 | ⭐⭐ | ⭐⭐⭐⭐⭐ | ⭐⭐⭐⭐ |
| 扩展性 | ⭐⭐ | ⭐⭐⭐⭐ | ⭐⭐⭐⭐ |
| 打包 / 部署成本 | 低 | 低（单 Node 进程） | 高（需打包与签名） |
| 适用场景 | 快速验证概念 | MVP + 长期演进 | 后续常驻版本 |

**推荐 B**：本地 Web 控制台 + CLI，共用同一 core。理由：满足“实时总览、历史曲线、告警”的视觉诉求，同时保留 CLI 的脚本能力；单 Node 进程即可运行，无安装负担；适配器边界清晰，便于后续扩展到 P1/P2。

### 8.2 推荐技术栈

| 层 | 选型 |
|---|---|
| 运行时 | Node.js 22 + TypeScript |
| 本地 API / SSE | Hono（监听 `127.0.0.1:4310`） |
| Web UI | React + Vite（构建产物由本地服务托管） |
| 本地存储 | better-sqlite3（`workbench.db`） |
| CLI | `ocw`（复用 core 模块） |
| 测试 | Vitest（adapter 契约测试、alert 引擎、bridge 只读测试） |

### 8.3 模块划分

```
┌───────────────────────────── OpenCode Workbench ─────────────────────────────┐
│  web-ui (React+Vite)      cli (ocw)                                           │
│         │                      │                                              │
│         └──────────┬───────────┘                                              │
│                api-server (Hono, 127.0.0.1, SSE)                              │
│         ┌───────────┼────────────┬───────────────┬──────────────┐             │
│   opencode-bridge  quota-adapters  poller-scheduler  alert-engine  snapshot-store │
│         │              │                 │                              │      │
│   opencode 本地 API   官方/本地接口     定时/退避/缓存               workbench.db │
│   + 只读 opencode.db                                                     │      │
└───────────────────────────────────────────────────────────────────────────────┘
```

| 模块 | 职责 | 约束 |
|---|---|---|
| `opencode-bridge` | 发现 opencode 服务、读取账号、调用官方写操作（切换/改名/删除）；只读访问 `opencode.db`（含本地用量聚合） | 不直接写 `opencode.db`；所有写操作走官方 API/CLI；负责服务鉴权 |
| `quota-adapters` | 每个 provider 一个适配器，实现统一契约；负责调用官方接口并归一化数据 | 独立失败隔离；不猜测/编造数据；不处理本地统计 |
| `poller-scheduler` | 定时轮询、手动刷新、限频、指数退避、登录态/服务可用性检测 | 同一 adapter 同一时刻最多 1 个请求；失败退避有上限 |
| `snapshot-store` | 存储账号引用（不含密钥）、配额快照、告警规则与事件、配置；执行保留/降采样策略 | 不保存密钥明文 |
| `alert-engine` | 阈值判定、窗口去重、告警事件生成 | 同一窗口只触发一次；不处理本地统计 |
| `api-server` | 对前端/CLI 提供 REST + SSE；脱敏中间层；Host/Origin 校验 | 仅 127.0.0.1；不返回密钥 |
| `web-ui` | 总览、账号、用量、告警、设置 | 首屏读缓存，实时靠 SSE |
| `cli` | `ocw serve / status / switch / watch / export` | 与 Web 共用同一 core |

### 8.4 数据模型（`workbench.db`）

```sql
-- 账号引用：镜像 opencode 的 credential 元数据，不存密钥
CREATE TABLE account_ref (
  credential_id   TEXT PRIMARY KEY,
  integration_id  TEXT NOT NULL,
  label           TEXT NOT NULL,
  credential_type TEXT NOT NULL,          -- key | oauth | environment | external
  active          INTEGER NOT NULL DEFAULT 0,
  first_seen_at   INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL
);

-- 配额快照：每次拉取一行
CREATE TABLE quota_snapshot (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  credential_id   TEXT NOT NULL,
  integration_id  TEXT NOT NULL,
  fetched_at      INTEGER NOT NULL,
  source          TEXT NOT NULL,          -- official | opencode_local
  status          TEXT NOT NULL,          -- healthy | warning | critical | exhausted | unknown
  meters_json     TEXT NOT NULL,          -- [{key,label,percent,limited,resetsAt}]；含预算使用率（key=budget:<id>）
  budgets_json    TEXT,                   -- 预算明细（limit/spent/resetsAt/scope/coverage，脱敏）
  raw_json        TEXT,                   -- 已脱敏的原始响应；默认不落盘，仅错误或开启调试时写入
  error           TEXT
);
CREATE INDEX idx_snapshot_cred_time ON quota_snapshot(credential_id, fetched_at);

-- 小时降采样：保留最近 12 个月，供历史曲线（P1 F8）使用；M1 可先只保留表结构
CREATE TABLE quota_hourly (
  credential_id TEXT NOT NULL,
  meter_key     TEXT NOT NULL,            -- 同 quota_snapshot 的 meter key，含 budget:<id>
  hour_start    INTEGER NOT NULL,         -- 整点毫秒时间戳
  min_percent   REAL,
  avg_percent   REAL,
  max_percent   REAL,
  last_status   TEXT NOT NULL,
  PRIMARY KEY (credential_id, meter_key, hour_start)
);

CREATE TABLE alert_rule (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  credential_id  TEXT,                    -- NULL = 适用于所有账号
  meter_key      TEXT NOT NULL,           -- rolling_5h | weekly | monthly | budget:<id>
  threshold      REAL NOT NULL,           -- 0-100
  severity       TEXT NOT NULL DEFAULT 'warning', -- warning | critical
  enabled        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE alert_event (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id        INTEGER NOT NULL,
  credential_id  TEXT NOT NULL,
  meter_key      TEXT NOT NULL,
  triggered_at   INTEGER NOT NULL,
  window_key     TEXT NOT NULL,           -- meter_key + ':' + (resetsAt ?? 自然周期 bucket)
  value          REAL,
  reset_at       INTEGER,
  UNIQUE(rule_id, credential_id, meter_key, window_key)
);

CREATE TABLE poll_state (
  adapter_id      TEXT PRIMARY KEY,
  last_success_at INTEGER,
  last_error      TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

**数据保留与清理策略**（每日运行一次）：
- 逐次 `quota_snapshot` 保留 14 天；之后按小时降采样（每小时每 credential 每 meter 一条，保留 min/avg/max percent 与状态）保留 12 个月。
- `raw_json` 默认不写入；仅当设置开启调试或该次拉取出错时保存，保留 7 天。
- 存储期上限与清理结果在“设置”页可见；清理失败不阻塞轮询，并写入独立日志（不覆盖 `poll_state.last_error`）。

### 8.5 内部 API 草图（前端/CLI 调用，仅 127.0.0.1）

> 本表为 workbench 自有内部 API，与 opencode 的 `/api/credential/*` 是两层；内部 API 在 `opencode-bridge` 下调 opencode 官方接口。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务、opencode 连接/鉴权状态、adapter 健康摘要 |
| GET | `/api/accounts` | 账号列表（脱敏字段 + active） |
| POST | `/api/accounts/sync` | 从 opencode 重新同步账号 |
| POST | `/api/accounts/:id/activate` | 切换激活账号（官方路径；请求需带确认标志） |
| PATCH | `/api/accounts/:id` | 修改 label（请求需带确认标志） |
| DELETE | `/api/accounts/:id` | 删除账号（请求需带确认标志） |
| GET | `/api/quotas` | 所有账号最新快照（含来源、更新时间、是否过期） |
| POST | `/api/quotas/refresh` | 立即触发一轮拉取 |
| GET | `/api/usage/local?range=24h|7d|30d` | 本地统计聚合（仅 provider 维度） |
| GET | `/api/alerts/rules` / PUT `/api/alerts/rules` | 告警规则 |
| GET | `/api/alerts/events` | 告警事件 |
| GET | `/api/events` | SSE：`quota.updated` / `account.changed` / `alert.triggered` / `adapter.health` |
| GET | `/api/settings` / PUT `/api/settings` | 轮询间隔、通知开关、调试开关等 |

### 8.6 Provider Adapter 契约

```ts
export type QuotaSource = 'official' | 'opencode_local'
export type QuotaStatus = 'healthy' | 'warning' | 'critical' | 'exhausted' | 'unknown'

export interface AccountRef {
  credentialId: string
  integrationId: string
  label: string
  credentialType: 'key' | 'oauth' | 'environment' | 'external'
  active: boolean
}

export interface QuotaMeter {
  key: string                 // e.g. 'rolling_5h' | 'weekly' | 'monthly' | 'budget:<id>'
  label: string
  percent: number             // 0..100
  limited: boolean
  resetsAt?: number           // 毫秒时间戳
}

export interface BudgetInfo {
  id: string
  limit: number               // 归一化后的金额数值
  spent: number
  currency: string
  resetsAt?: number
  scope?: string
  coverage?: string
}

export interface QuotaSnapshot {
  credentialId: string
  integrationId: string
  fetchedAt: number
  source: QuotaSource
  status: QuotaStatus
  meters: QuotaMeter[]
  budgets?: BudgetInfo[]
  error?: string
}

export interface AdapterContext {
  now: number
  signal: AbortSignal
  /** 仅在本次调用内可用；不得缓存、记录或返回 */
  credential:
    | { kind: 'key'; key: string }
    | { kind: 'oauth'; accessToken: string }
}

export interface QuotaAdapter {
  readonly id: string                       // e.g. 'opencode-go'
  readonly label: string
  match(account: AccountRef): boolean       // 是否负责该账号
  fetch(account: AccountRef, ctx: AdapterContext): Promise<QuotaSnapshot>
}
```

**契约要求**
- `fetch` 必须只读、不得修改 opencode 状态，**不得切换 active credential**。M0 已验证可只读直查、无需切换；若未来接口变化导致只能“切换后查询”，该能力作为独立 opt-in 实验策略实现（见 R1 / 7.2），不放进 `QuotaAdapter` 定时轮询，MVP 默认不启用。
- 失败必须抛出带原因的 `error`，由调度器写入 `poll_state`，UI 显示“未知/已过期”。
- 适配器不得记录、缓存或返回任何令牌/密钥。
- OAuth access token 的刷新由 `opencode-bridge` 负责（复用 opencode 的刷新能力或提示重新登录；M1 实现）；适配器不持久化令牌。
- 本地统计（F5）不走 `QuotaAdapter`，由 `opencode-bridge` 的只读用量服务提供，返回结构化统计而非 `QuotaSnapshot`。

### 8.7 安全设计

- 绑定 `127.0.0.1:4310`（可配置），不暴露公网；`Host`/`Origin` 校验防 DNS rebinding，REST/SSE 一律校验。
- 密钥仅存在于 opencode 的存储中；workbench 只在调用官方接口的瞬间读取，不经前端、不落盘、不进日志。
- 实测 opencode 自身 SQLite 的 `credential.value` 以未加密 JSON 保存密钥/令牌；本产品不改变其存储方式，但需在设置页/README 明确提示该本地明文风险，并保证自身不复制、不扩大暴露面。
- 日志统一脱敏字段：`key`、`token`、`secret`、`password`、`access`、`refresh`。
- 写操作二次确认；内部写 API 需带显式确认标志；MVP 不提供自动切换。
- 本地数据库文件权限仅当前用户可读写。

---

## 9. 非功能需求

| 类别 | 要求 |
|---|---|
| 性能 | 首屏 < 1s（读缓存）；配额拉取 p95 < 3s；SSE 更新延迟 < 1s；本地用量聚合只扫描时间窗口内 `message` 行，P95 < 2s（1.7GB 库） |
| 可靠性 | 单个 adapter 失败不影响其他账号；同一 adapter 同一时刻最多 1 个请求；指数退避（如 1m → 5m → 15m 封顶）；服务重启后恢复轮询 |
| 兼容性 | 启动时检测 `opencode --version`，非 v2.x 时提示不支持并禁用写入；本地 API 不可用时降级为只读 DB/仅本地统计 |
| 可观测性 | 每个 adapter 展示最近成功时间与错误原因；设置页可查看 adapter 健康状态与存储清理结果 |
| 隐私 | 无遥测、无外部上报；除 provider 官方接口和 opencode 本地服务外无外网请求 |
| 存储 | 按 8.4 的保留策略清理快照与原始响应，防止 `workbench.db` 无限增长 |
| 可维护性 | adapter 独立目录 + 契约测试；每个模块单一职责，接口清晰 |

---

## 10. 风险与对策

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| R1 | 官方额度接口为非公开内部 API（v2.6.6 已验证可按 credential 直查）；有效 API key（非 OAuth）的 Console 行为未验证 | 适配器失效、数据过期或错误 | M0 已验证 Go key 与 Console OAuth 直查路径；每个 adapter 独立健康状态 + 契约测试 + 来源/更新时间标注；失效时降级为受限展示 + 本地统计（7.2 降级路径） |
| R2 | 第三方额度接口非公开、随时变动 | 适配器失效、数据不准 | 适配器隔离 + 健康标记 + 契约测试 + 透明标注来源；永不猜测数值 |
| R3 | 全局切换可能影响正在运行的会话（行为未实测） | 用户任务中断 | MVP 仅手动切换 + 二次确认 + 明确提示影响范围与“实际行为以 opencode 为准”；自动切换放 P2 且默认关闭 |
| R4 | 凭证泄露 | 严重安全事件 | 不复制密钥、不进前端/日志/快照库；仅 127.0.0.1 + Host/Origin 校验；最小权限；提示 opencode 本地明文存储风险 |
| R5 | opencode 升级导致 API 变化 | 功能失效 | 启动版本检测（仅 v2.x）+ 契约测试 + 只读降级 |
| R6 | 本地 opencode.db 巨大（约 1.7GB，`part` 表为主）且存在 WAL | 读取慢、锁冲突 | 只读连接；只查 `message` 时间窗口；不触碰 `part`；不写入；查询超时上限 |
| R7 | 用户对“实时”预期过高 | 体验落差 | 明确“30–60 秒轮询 + 更新时间 + 数据可能延迟”的说明 |
| R8 | 本地 opencode 服务鉴权方式（M0 已解决） | F1/F3 无法稳定调用本地 API | M0 确认读取 `~/.local/state/opencode/service.json` 的 `url`/`password` 走 Basic auth，或使用 `opencode api` CLI 代理；service.json 缺失时回退 CLI |
| R9 | 凭证过期/失效或 Cloudflare 网关拦截（默认 UA 1010） | 拉取失败被误判为无额度 | 区分 401/403/1010：401 显示“凭证失效（需重新登录或更换密钥）”；网关错误按网络错误重试并显示来源状态；HTTP 客户端设置明确 UA |

---

## 11. 里程碑与计划

### M0 可行性 Spike（1–2 天）—— 已完成（2026-12-29）

**目标**：锁定 F2 的取数方案，回答“能不能逐账号拿到 OpenCode Go / Console 的限额”，并确认本地服务鉴权方式。

**状态**：已完成；结论 **P1（直接逐账号查询可行）**，详见 `docs/spikes/2026-12-29-m0-quota-feasibility.md`。

| 任务 | 内容 | 产出 |
|---|---|---|
| T0.1 | 静态阅读客户端内 Console 线索，确认 `/zen/go/v1/usage`、`/api/policies/current-budgets` 的请求方式与鉴权（`x-opencode-org-id` 等） | 接口草稿 + 是否可逐账号调用 |
| T0.2 | 在用户同意下，用一个 Go API key 账号做只读验证（不打印完整密钥，失败不改变任何状态） | 脱敏响应样例 |
| T0.3 | 在用户同意下验证“切换激活后调用 `/api/experimental/usage/limits`”的行为与副作用（随后恢复原激活账号） | 切换方案的可行性结论 |
| T0.4 | 确认本地服务 API 的鉴权方式（直连所需认证或 `opencode api` 代理），以及 `opencode service status` 的地址发现 | 鉴权/发现方式结论 |
| T0.5 | 汇总判定结论并更新本文档第 7 节与附录 A | Spike 记录（写入 `docs/spikes/`） |

**实测结果**（2026-12-29，脱敏；详见 spike 记录）：
- `opencode-go` 两个 key 直接调用 `/zen/go/v1/usage` 均 200，且数值不同（Go：rolling 8% / weekly 26% / monthly 31%；Go 2：8% / 15% / 92%），确认可按 key 逐账号查询；携带其他 workspace 的 org 头会导致 403。
- Console OAuth：`current-budgets` 200（`[]`）；Go 端点 200（与 OAuth workspace 一致）。
- `opencode` API key：401 `api_key_expired`（凭证已过期）。
- 切换 OAuth 后 `usage/limits` 返回 workspace/go/budgets；切回 API key 后返回 `data: null`，原激活状态已恢复。
- 本地服务 Basic auth（`service.json` 的 `url` + `password`）直连 `/api/info`、`/api/credential` 均 200。
- 默认 Python-urllib UA 被 Cloudflare 1010 拦截；`OpenCode-Workbench/0.1` 等明确 UA 通过。

**通过/不通过判据**：

| 结论 | 条件 | 后续策略 |
|---|---|---|
| P1 直接查询（验证通过，采用） | 至少 2 个 OpenCode Go 凭证可通过官方 API 或本地接口**按 credential** 获取 5h/周/月 meter + `resetsAt`；且 Console budgets 可获取 | F2 按官方/opencode 适配器实现，覆盖 2 个 Go + Console OAuth 账号（过期 API key 显示凭证失效） |
| P2 仅当前激活可查 | 官方/本地接口只能返回当前激活 Console 登录态数据；逐账号需切换 | MVP 默认“受限展示 + 本地统计”；切换后查询列为 opt-in 实验项（需用户按 Q1 确认），不进入轮询 |
| P3 均不可查 | 除本地统计外无法获取任何官方额度数据 | F2 缩减为当前激活账号可见 + 本地统计；M1 范围需重新确认 |

- 超过 2 天仍无法得出 P1 结论时，按 P2/P3 保守路径推进并在 `docs/spikes/` 记录证据。
- M0 的产出必须包含脱敏响应样例、鉴权方式、结论与对第 7 节的更新；不得把未验证线索当结论。

### M1 MVP（1–2 周）

- 交付 F1–F6：账号发现、限额总览、手动切换/改名/删除、预警、本地用量统计、安全基线。
- 覆盖范围：本机 2 个 OpenCode Go + Console OAuth 账号（M0 已验证可直查）；`opencode` API key 凭证已过期，按“凭证失效”处理并标注。
- 验收：全部 P0 功能的验收标准通过；4.3 节中覆盖/效率/可靠性/准确性指标在本地测得达标；北极星指标从上线起连续统计 4 周并与基线对比（不在 M1 内做结项判定）。
- `ocw` CLI 可执行 `serve / status / switch / watch / export`。

### M2 扩展（2–3 周，取决于适配器接口可用性）

- F7 多 provider 适配器（智谱、MiniMax、DeepSeek、Anthropic、OpenAI），每家需先完成接口验证再接入。
- F8 历史与预测；F9 导出。

### M3 智能化与体验

- F10 自动轮换（opt-in + 冷却 + 审计）。
- F11 项目级绑定；F12 托盘常驻与跨平台打包。

---

## 12. 待确认事项与决策记录

### 12.1 默认决策（未收到用户明确确认，按推荐采用；均可推翻）

| 编号 | 决策 | 默认值 | 状态 |
|---|---|---|---|
| D1 | 产品形态 | 本地 Web 控制台 + CLI | 待确认（默认采用） |
| D2 | 账号范围 | OpenCode 系优先（Go + Console），其他 provider 放 P1 | 待确认（默认采用） |
| D3 | 管理深度 | MVP 只做查看 + 显式手动切换（含改名/删除等维护操作） | 待确认（默认采用） |
| D4 | 运行环境 | 个人本机自用，Windows 优先，跨平台为后置 | 待确认（默认采用） |
| D5 | 数据与隐私 | 仅 127.0.0.1，本地存储，无遥测，密钥不落 workbench 库 | 待确认（默认采用） |
| D6 | 技术栈 | Node 22 + TypeScript + Hono + React/Vite + better-sqlite3 + CLI `ocw` | 待确认（默认采用） |
| D7 | 界面语言 | 中文 | 待确认（默认采用） |

### 12.2 待确认问题

1. **Q1（M0 降级策略，当前不触发）**：M0 已验证 P1（Go key 与 Console OAuth 可直查），Q1 不触发；保留为官方接口未来失效时的备选：
   - A（默认）：仅显示“受限 + 本地统计”，不切换账号；
   - B：提供显式开启的“临时切换后查询并恢复原激活账号”实验能力（默认关闭、不进入轮询）；
   - C：允许轮询自动临时切换（不推荐，与 D3 冲突）。
2. 是否需要 macOS/Linux 支持？是否接受浏览器通知/系统通知权限？
3. 是否确认技术栈（Node/TS）与 CLI 名称 `ocw`？
4. 是否需要“导入/导出凭证”的界面入口（复用 `opencode auth export/import`，涉及明文导出，安全上需谨慎）？

---

## 附录 A：本机 opencode 关键事实速查（脱敏）

- 版本：opencode v2.6.6
- 数据目录：`~/.local/share/opencode`（`opencode.db`、`auth.json`、旧 `account.json`）
- 路径查询：`opencode debug paths`
- 账号命令：`opencode auth list | login | logout | switch | export | import`
- 本地服务：`opencode service status` → `http://127.0.0.1:42000`（默认端口，需动态发现）；`~/.local/state/opencode/service.json` 含 `url`、`password`、`pid`、`version`，可用 Basic auth（用户名 `opencode`）直连 `/api/*`（M0 验证 200）
- Console / Go 官方用量接口（v2.6.6）：
  - `opencode-go` key：`GET https://opencode.ai/zen/go/v1/usage`（`Authorization: Bearer <Go key>`，**不带 org 头**）→ `{ usage: { rolling, weekly, monthly: { status, percent, resetsAt } } }`（`resetsAt` 为 ISO 字符串；`status = rate-limited` 即受限）
  - Console OAuth：`GET {server}/api/policies/current-budgets`（`Authorization: Bearer <access>` + `x-org-id: <orgID>`）→ budgets 数组，每项 `{ ruleID, limitDollars, spentDollars, scope, per, coverage, models, vendors, picked, shared, resetsAt }`；Go 端点同上并带 `x-opencode-org-id: <orgID>`
  - `server` 默认 `https://opencode.ai/console`（旧 `https://console.opencode.ai` 改写为默认 server）
  - 需设置明确 `User-Agent`（默认 Python UA 会被 Cloudflare 1010 拦截）；`opencode` API key 实测过期返回 401 `api_key_expired`
- M0 验证记录：`docs/spikes/2026-12-29-m0-quota-feasibility.md`
- 本地 API（示例）：
  - `GET /openapi.json`（直连需鉴权；裸 HTTP 返回 `UnauthorizedError`）
  - `GET /api/credential`、`POST /api/credential/{id}/activate`、`PATCH /api/credential/{id}`、`DELETE /api/credential/{id}`
  - `GET /api/experimental/usage/limits`
- Git Bash 调用注意：`MSYS_NO_PATHCONV=1 opencode api GET /openapi.json`
- `usage/limits` 返回结构要点：
  - `workspace { id, name, usageURL }`
  - `go.rolling | go.weekly | go.monthly { percent, limited, resetsAt }`
  - `budgets[] { id, limit, spent, scope, per, coverage, models, picked, shared, resetsAt }`
- 会话库相关列：`message.data` 内 `providerID/modelID/cost/tokens/finish/time`；`part` 表为数据库体积主要来源
- 凭证表：`credential.value` 含密钥/令牌（未加密 JSON），读取时必须脱敏、不得落盘或记录
- 结论：写入操作走官方 API/CLI；只读访问 opencode.db 可用于本地统计

## 附录 B：术语表

| 术语 | 含义 |
|---|---|
| opencode | 本产品所服务的 AI coding agent CLI（v2.x） |
| integration | opencode 中的 provider/服务集成标识（如 `opencode-go`、`opencode`、`deepseek`） |
| credential / account | opencode 中同一 integration 下保存的一个凭证/账号（含 label、type、active） |
| meter | 一条限额计量（如 5 小时滚动、周、月；预算使用率复用该模型） |
| budget | OpenCode Console 的预算条目（limit / spent / resetsAt） |
| adapter | 每个 provider 的限额查询适配器 |
| snapshot | 某一时刻某个账号的限额快照 |
| limited | provider 返回的“当前已受限/耗尽”标志 |
| 本地统计 | 基于 opencode.db 会话数据的 tokens/cost 聚合，不是额度 |

---

## 附录 C：V0.2 审查维度与处理摘要

| 审核维度 | 结论 | 本次处理 |
|---|---|---|
| 产品定位与用户价值 | 通过 | 目标与指标口径对齐（打开到定位 < 5 秒）；北极星基线与统计方式明确 |
| 范围与优先级 | 通过 | P0/P1/P2 边界不变；明确本地统计不作为额度来源；environment 类型只读 |
| 验收标准可验证性 | 已修订 | 补全 F1–F6 的可判断验收标准；M0 增加通过/不通过判据 |
| 数据源与可行性 | 已修订 | 明确矩阵状态与端口/鉴权不确定性（R8）；补充 P2/P3 降级策略与 Q1 |
| 技术架构与数据模型 | 已修订 | 补全 Adapter 契约类型；补充数据保留策略、`quota_hourly`、alert severity、端口与 CLI 约定 |
| 安全与隐私 | 已修订 | 新增 Host/Origin 校验、写接口确认标志、脱敏验收与 opencode 明文存储风险提示 |
| 风险与依赖 | 已修订 | 修正 R1/R3；新增 R8（本地服务鉴权）；每个风险均给出对策 |
| 文档内部一致性 | 已修订 | 统一状态优先级、预算使用率映射、来源标签、章节互引与编号；去除未验证断言 |

## 附录 D：架构变更 —— Console API key 模式（V0.4，2026-12-29）

用户决定把获取 opencode 的信息从本地 CLI/SQLite 整体改为 **OpenCode Console REST API + 只读 API key 账号模式**，本节覆盖 V0.3 中的本地账号发现、本地用量与切换设计：

- **账号 = OpenCode Console API key**（`oc_sk_...`，只读预设）；每个 key 对应一个工作区，可配置多个 key。
- **数据源（全部 REST）**：
  - `GET https://opencode.ai/console/api/v2/me`：账号/工作区/身份/权限/scopes（替代本地账号发现）
  - `GET https://opencode.ai/zen/go/v1/usage`：Go 5h/周/月余量（每个 key 独立）
  - `GET https://opencode.ai/console/api/policies/current-budgets`：预算（403 按无预算容错；v2 budget-policies/budgets 端点实测 403）
  - `GET https://opencode.ai/console/api/v2/usage/export?range=7d|30d|90d`：官方每日用量（按 workspace 去重聚合）
- **移除**：本地 opencode 服务 `/api/credential` 发现、`service.json` Basic auth、`opencode` CLI（`service status` / `auth switch`）、只读 `opencode.db` 本地统计、`switch` 命令。
- **账号管理**：支持同时配置多个账号，每个账号带自定义**名称**（`name`，未填写时回退工作区名 / key 前缀）；Web 账号页或环境变量（`OCW_CONSOLE_ACCOUNTS`：JSON `[{name,apiKey}]` 或每行 `name=apiKey`；兼容 `OCW_CONSOLE_API_KEY` / `OCW_CONSOLE_API_KEYS`，名称为空时回退工作区名）；支持添加（`{name?, apiKey}`，`/api/v2/me` 校验）、修改名称（`PATCH {name}`）、删除；环境变量账号只读；写接口保留 `X-OCW-Confirm: true`；`/api/accounts/:id/activate` 返回 400（不支持切换）。
- **存储与安全**：API key 与账号名称保存于本机 `accounts.json`（`{id,name,apiKey,createdAt}`，POSIX 0600）或仅环境变量；key 不写 `workbench.db`、不进 API/SSE/日志/静态资源；新增 `account_meta` 表只存工作区/身份/key 前缀/scopes 等非敏感元数据。
- **用量页**：范围改为 7d/30d/90d（API 限制，无 24h），不再提供本地 SQLite 统计。
- 其余章节（F1 账号字段展示、F2 限额总览、F4 告警、F6 安全基线、状态/保留策略）继续适用；F3 的“切换激活”与 F5 的“本地 SQLite 统计”由本节替代。实现与验证见 `README.md`。

*文档结束。*

**变更记录**：
- V0.1（2026-12-29）：初稿，基于本机 opencode v2.6.6 实测与方案讨论整理。
- V0.2（2026-12-29）：审查修订——统一切换影响描述（去除“运行中会话不受影响”的未验证断言）；补充 budgets 使用率映射、状态优先级与窗口去重定义；把“本地估算”从额度来源拆分为独立的“本地统计”；补全 Adapter 契约中的 `AccountRef`/`AdapterContext`/`BudgetInfo` 类型；新增数据保留与清理策略（含 `quota_hourly` 降采样表）、workbench 端口与 CLI 命令约定、Host/Origin 与确认标志等安全验收；补充本地服务鉴权不确定性（R8）与 M0 通过/不通过判据；修正北极星与各指标口径、M1 验收范围、M2 周期估计；补全 F1/F2/F3/F4/F5/F6 的可验证验收标准；同步附录 A；按独立验收意见修正降采样粒度、覆盖指标口径、预算 limit=0 规则、账号计数口径与 F6 数据库列表述。
- V0.3（2026-12-29）：回填 M0 可行性验证结论（P1 逐账号直查可行，见 `docs/spikes/2026-12-29-m0-quota-feasibility.md`）：更新 1.1、4.3、F2、7.1–7.3、10（R1/R8 更新、新增 R9）、11（M0 完成与实测结果、M1 覆盖范围）、12.2（Q1 不触发）、附录 A。
- V0.4（2026-12-29）：架构变更为 Console API key 模式（用户决定）：账号 = OpenCode Console 只读 API key，支持多账号与自定义账号名称（`OCW_CONSOLE_ACCOUNTS`）；数据源改为 /api/v2/me、/zen/go/v1/usage、/api/policies/current-budgets、/api/v2/usage/export；移除本地 opencode CLI/SQLite/service.json 依赖与 switch 命令；新增 account_meta 与 accounts.json（0600）存储；详见附录 D。
