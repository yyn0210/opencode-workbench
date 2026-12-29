# M0 可行性 Spike 记录：OpenCode 限额逐账号查询

| 项目 | 内容 |
|---|---|
| 日期 | 2026-12-29 |
| 状态 | 已完成 |
| 结论 | **P1：直接逐账号查询可行** |
| 关联文档 | `docs/PRD.md`（V0.3）第 7、10、11、12 节与附录 A |

## 1. 结论摘要

- **OpenCode Go（`opencode-go` 集成）**：每个 Go API key 可直接请求 `GET https://opencode.ai/zen/go/v1/usage`（`Authorization: Bearer <key>`，**不带** org 头）并按 key 返回自己的 `rolling / weekly / monthly` 用量百分比、`status`、`resetsAt`。2 个 Go 凭证返回了不同数值，确认可逐账号查询，**无需切换激活账号**。
- **OpenCode Console（`opencode` 集成 OAuth 登录态）**：可用 OAuth access token 请求 `GET {server}/api/policies/current-budgets`（附 `x-org-id: <metadata.orgID>`）与 `GET {origin}/zen/go/v1/usage`（附 `x-opencode-org-id: <orgID>`），分别返回 budgets 与 Go 用量。
- **`opencode` 集成的 API key 凭证**：本机该 key 已过期，两个端点均返回 `401 api_key_expired`；产品需要把这种状态显示为“凭证失效/需更新”，而不是“无额度”。
- **本地服务鉴权已确认**：`~/.local/state/opencode/service.json` 提供 `url` 与 `password`；使用 Basic auth（用户名 `opencode`）直连 `/api/*` 成功（`/api/info`、`/api/credential` 均 200）。同时 `opencode api` CLI 作为可用代理。
- **本地 `/api/experimental/usage/limits`** 仅在 `opencode` 集成当前激活为 Console OAuth 登录态时返回数据；切回 API key 后返回 `data: null`（切换测试后已恢复原激活状态）。
- **网络注意**：Console/Go 接口位于 Cloudflare 后，空/默认 `Python-urllib` UA 会被 1010 拦截；使用明确 UA（实测 `OpenCode-Workbench/0.1`、`Mozilla/5.0`、`curl/8.0`、`opencode/2.6.6` 均通过）可正常访问。
- 因此 PRD 12.2 的 Q1（M0 若只能切换后查询的降级策略）**不触发**，保留作为未来接口失效时的备选。

## 2. T0.1 接口来源（opencode v2.6.6 源码）

仓库 `anomalyco/opencode`，tag `v2.6.6`：

- `packages/core/src/usage-limits.ts`
  - `readBudgets`：`GET {server}/api/policies/current-budgets`，headers 来自 `ConsoleAccess.headers`；`403` 视为无 budgets（`[]`）。
  - `readGo`：`GET {new URL(server).origin}/zen/go/v1/usage`，`Authorization: Bearer <oauth.access 或 key>`，`x-opencode-org-id: <metadata.orgID>`；`403` 视为无 Go allowance。
  - Go 响应结构：`{ usage: { rolling, weekly, monthly: { status: "ok" | "rate-limited", percent, resetsAt } } }`；`limited = status === "rate-limited"`。
  - Console 响应结构：数组，每项 `{ ruleID, limitDollars, spentDollars, scope, per, coverage, models[], vendors[], inputPriceAtLeast?, picked, shared, resetsAt }`。
  - 本地 `usage/limits` 依赖 `opencode` 集成**当前激活**连接，且要求 `credential.metadata.orgID` 为字符串；否则返回 `undefined`（API 表现为 `data: null`）。
- `packages/core/src/console-access.ts`
  - 默认 server：`https://opencode.ai/console`；旧 `https://console.opencode.ai` 会被改写为默认 server。
  - `headers()`：`authorization: Bearer <oauth.access | key>`，`x-org-id: <metadata.orgID>`（若有）。
  - Console 用 `x-org-id` 识别 workspace；推理/Go 用 `x-opencode-org-id` 识别 workspace。
- `packages/core/test/usage-limits.test.ts` 验证了上述两个 header 的分工。

## 3. T0.2 逐账号实测（2026-12-29，已脱敏）

请求均带 `Accept: application/json` 与 `User-Agent: opencode/2.6.6`；仅记录状态码与数值，不记录密钥。

| 凭证（label） | 端点 | 状态 | 结果摘要 |
|---|---|---|---|
| opencode / Default（OAuth） | `GET /api/policies/current-budgets`（+`x-org-id`） | 200 | `[]` |
| opencode / Default（OAuth） | `GET /zen/go/v1/usage`（+`x-opencode-org-id`） | 200 | rolling 8% / weekly 26% / monthly 31%，均 `status=ok` |
| opencode / API key（当前激活） | 两个端点 | 401 | `api_key_expired`（`keyKind: service-account`）；workspaceID 与 OAuth 相同 |
| opencode-go / OpenCode Go | `GET /zen/go/v1/usage`（无 org 头） | 200 | rolling 8% / weekly 26% / monthly 31% |
| opencode-go / OpenCode Go | `GET /api/policies/current-budgets` | 403 | `{"_tag":"Forbidden"}`（Go key 不用于 budgets） |
| opencode-go / OpenCode Go 2 | `GET /zen/go/v1/usage`（无 org 头） | 200 | rolling 8% / weekly 15% / monthly 92% |
| opencode-go / OpenCode Go 2 | `GET /zen/go/v1/usage`（带 OAuth 的 `x-opencode-org-id`） | 403 | `Workspace access denied`（**不可带其他 workspace 的 org 头**） |
| opencode-go / OpenCode Go 2 | `GET /api/policies/current-budgets` | 403 | `{"_tag":"Forbidden"}` |

**UA 测试**（同一个 Go key，请求 `/zen/go/v1/usage`）：

| User-Agent | 状态 |
|---|---|
| Python-urllib 默认 UA | 403 Cloudflare 1010 `browser_signature_banned` |
| `OpenCode-Workbench/0.1` | 200 |
| `Mozilla/5.0` | 200 |
| `curl/8.0` | 200 |
| `opencode/2.6.6` | 200 |

## 4. T0.3 本地 `usage/limits` 切换验证

1. 切换前：`opencode` 集成 active = `API key`（`Default` = false）。
2. `opencode auth switch opencode Default` → 成功。
3. 调用 `opencode api GET /api/experimental/usage/limits` → 返回：
   - `workspace.name = "Default"`，`usageURL = https://opencode.ai/console/<workspaceID>/activity/overview`
   - `go.rolling.percent = 8`、`weekly = 26`、`monthly = 31`；`limited = false`
   - `budgets = []`
4. `opencode auth switch opencode "API key"` → 恢复成功；`/api/credential` 确认 active 标志回到 `API key=true`、`Default=false`。
5. 再次调用 `usage/limits` → `data: null`（与切换前一致）。

结论：切换可用且可恢复；但既然 Go key 可直接查询，F2 无需依赖切换。

## 5. T0.4 本地服务地址与鉴权

- 地址发现：`opencode service status` 输出 `http://127.0.0.1:42000`；状态文件 `~/.local/state/opencode/service.json` 含 `{ id, version, url, pid, password }`。
- 鉴权验证：对 `url` 发送 `Authorization: Basic base64("opencode:<password>")`：
  - `GET /api/info` → 200（version 2.6.6）
  - `GET /api/credential` → 200
- 备选：`opencode api GET /openapi.json` 等 CLI 代理可用（Git Bash 需 `MSYS_NO_PATHCONV=1`）。
- 安全注意：`service.json` 的 password 是本地敏感值，仅内存读取，不写日志/快照/前端。

## 6. 对实现的影响（写入 PRD 的结论）

1. **Adapter 设计**（仍遵守 `QuotaAdapter` 契约与只读约束，无需切换账号）：
   - `opencode-go`：匹配 `integrationId = opencode-go`；用该 credential 的 key 调 `https://opencode.ai/zen/go/v1/usage`，不发 org 头；映射 `status/percent/resetsAt`，`source = official`。
   - `opencode`（OAuth）：匹配 `integrationId = opencode` 且 `credentialType = oauth`；用 metadata.server + orgID：budgets 端点 + Go 端点；budgets `[]` 正常处理；`source = official`。
   - `opencode`（API key）：有效 key 的 Console 行为未实测（本机 key 已过期 401）；先按 401/403 → “凭证失效/无权限”提示，不伪造额度；后续用有效 key 复测。
2. **HTTP 客户端**：设置明确的 `User-Agent`（如 `OpenCode-Workbench/0.1`）与 `Accept: application/json`、超时（15s）；对 Cloudflare 1010/403 给出可读告警并按网络错误处理，不静默当作无额度。
3. **凭证过期/刷新**：OAuth access token 有有效期（本机约 20 天后到期，期间有效）；M1 需处理到期：优先走 opencode 的刷新能力或提示重新登录；不得把过期误报为“无额度”。
4. **本地 `usage/limits`**：保留为“当前激活 Console 登录态”的交叉校验/兜底，不是 F2 主路径；仅在 active 为 OAuth 且有 orgID 时有数据。
5. **PRD 更新**：第 4.3、5.2 F2、7.1–7.3、10（R1/R8/R9）、11（M0 完成）、12.2（Q1 不触发）、附录 A 已按以上结论更新（V0.3）。

## 7. 复现命令（脱敏）

- 源码：`gh api -H "Accept: application/vnd.github.raw" "repos/anomalyco/opencode/contents/packages/core/src/usage-limits.ts?ref=v2.6.6"`
- 本地状态：`opencode service status`；`~/.local/state/opencode/service.json`
- 本地 API：`MSYS_NO_PATHCONV=1 opencode api GET /api/credential`；`... GET /api/experimental/usage/limits`
- 切换：`opencode auth switch opencode Default` → 查询 → `opencode auth switch opencode "API key"`
- 直连 Console/Go：`GET https://opencode.ai/zen/go/v1/usage`（`Authorization: Bearer <Go key>`，自定义 UA，不带 org 头）；`GET https://opencode.ai/console/api/policies/current-budgets`（Bearer OAuth access + `x-org-id`）
