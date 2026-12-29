# OpenCode Workbench (M1 MVP)

本地优先的 OpenCode 多账号与限额驾驶舱：自动发现 opencode 已存账号，聚合 OpenCode Go / OpenCode Console 的限额，提供预警、本地用量统计与显式手动切换账号。

产品方案见 [docs/PRD.md](docs/PRD.md)（V0.3）；M0 可行性验证见 [docs/spikes/2026-12-29-m0-quota-feasibility.md](docs/spikes/2026-12-29-m0-quota-feasibility.md)。

## 功能范围（M1）

- **F1 账号自动发现**：读取 opencode 本地服务 `/api/credential` 与 `/api/integration`（含 environment 只读项）；服务不可用时回退只读 `opencode.db`。
- **F2 实时限额总览**：`opencode-go` 每个 API key 直查 `/zen/go/v1/usage`；`opencode` OAuth 查询 Console budgets 与 Go 用量；缓存首屏 + 轮询 + SSE；状态（充足/预警/严重/耗尽/未知）与数据来源、更新时间、过期标记。
- **F3 账号操作**：切换 / 改名 / 删除，走 opencode 官方 API（切换失败降级 `opencode auth switch`）；写接口要求 `X-OCW-Confirm: true`；environment 只读。
- **F4 额度预警**：默认 80%（warning）/ 95%（critical），`limited` 或预算超限按耗尽触发；按 `meter_key` + 重置窗口去重；规则可配置。
- **F5 本地用量统计**：只读聚合 `opencode.db` 的 `message` 数据（24h / 7d / 30d），标注“本地统计”，不触碰 `part` 表、不写库。
- **F6 安全基线**：仅绑定 `127.0.0.1:4310`；Host/Origin 校验；不落库/不返回/不记录密钥；无遥测。

不包含（M1 非目标）：多 provider 适配器（DeepSeek/智谱/MiniMax 等）、历史曲线与预测、自动轮换、项目级绑定、托盘/跨平台打包、云端多用户、凭证导入导出 UI。

## 环境要求

- Node.js 22+
- npm
- 本机已安装并登录 opencode v2.x（当前验证 v2.6.6）。本工具不修改 opencode 内核，也不直接写 `opencode.db`。

## 安装与构建

```bash
npm install
npm run build   # 生成 dist/cli.mjs 与 dist/web/
npm test        # 运行全部 Vitest 测试
```

> 若 `better-sqlite3` 预编译包下载失败，可设置镜像后重试：`NODEJS_ORG_MIRROR=https://registry.npmmirror.com/-/binary/node npm_config_better_sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/better-sqlite3 npm install`，或安装本机 C++ 构建工具后使用源码编译。

## 启动

```bash
node dist/cli.mjs serve
# 或
./bin/ocw serve          # macOS / Linux / Git Bash
bin\ocw.cmd serve        # Windows CMD / PowerShell
```

默认访问地址：<http://127.0.0.1:4310>

服务启动后会自动同步 opencode 账号并开始轮询；Web 控制台包含 **总览 / 账号 / 用量 / 告警 / 设置** 五个视图。

## CLI 命令

```text
ocw serve   [--host 127.0.0.1] [--port 4310] [--data-dir DIR]
ocw status  [--json] [--data-dir DIR]
ocw switch  <integration> <label|credentialId> [--data-dir DIR]
ocw watch   [--once] [--interval SECONDS] [--data-dir DIR]
ocw export  [--format json|csv] [--out FILE] [--data-dir DIR]
```

- `serve`：启动 Web + API，默认监听 `127.0.0.1:4310`。
- `status`：输出已发现账号与最近快照摘要（`--json` 输出完整 JSON）。
- `switch`：通过 opencode 官方 API 切换激活账号（失败时降级 `opencode auth switch`）。
- `watch`：终端轮询视图；`--once` 仅刷新并打印一次。
- `export`：导出当前账号与最新快照（JSON 或 CSV；`localUsage` 为近 7 天本地统计）。

## 配置（环境变量）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OCW_DATA_DIR` | `~/.local/share/opencode-workbench` | workbench 数据目录（`workbench.db` 所在） |
| `OCW_HOST` | `127.0.0.1` | 监听地址（只应使用本机回环地址） |
| `OCW_PORT` | `4310` | 监听端口（`--port` 优先） |
| `OCW_OPENCODE_STATE_DIR` | `~/.local/state/opencode` | opencode 状态目录（读取 `service.json`） |
| `OCW_OPENCODE_DATA_DIR` | `~/.local/share/opencode` | opencode 数据目录（只读 `opencode.db`） |
| `OCW_OPENCODE_DB_PATH` | `<data>/opencode.db` | opencode 数据库路径（测试/高级覆盖） |
| `OCW_OPENCODE_BASE_URL` | 自动从 `service.json` 发现 | opencode 本地服务地址（覆盖） |
| `OCW_OPENCODE_PASSWORD` | 来自 `service.json` | opencode 本地服务 Basic auth 密码（覆盖） |
| `OCW_CONSOLE_BASE_URL` | 凭证 metadata / `https://opencode.ai/console` | Console 地址（测试覆盖） |
| `OCW_GO_BASE_URL` | `https://opencode.ai` | Go 用量接口地址（测试覆盖） |

轮询间隔、通知开关与调试原始响应开关在 Web“设置”页 / `GET/PUT /api/settings` 中修改（默认轮询 45 秒）。

## 主要 API（仅本机）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务、opencode 连接、adapter 健康与轮询器状态 |
| GET | `/api/accounts` | 账号列表（脱敏字段 + active + 最近同步时间） |
| POST | `/api/accounts/sync` | 重新同步账号并广播 `account.changed` |
| POST | `/api/accounts/:id/activate` | 切换激活账号（需 `X-OCW-Confirm: true`） |
| PATCH | `/api/accounts/:id` | 修改 label（body `{label}`，需确认头） |
| DELETE | `/api/accounts/:id` | 删除账号（需确认头） |
| GET | `/api/quotas` | 所有账号最新缓存快照（含 `supported`/`stale`/`staleAfterMs`） |
| POST | `/api/quotas/refresh` | 立即触发一轮全量可用 adapter 拉取，返回刷新后的 quotas |
| GET | `/api/usage/local?range=24h\|7d\|30d` | 本地统计聚合 |
| GET / PUT | `/api/alerts/rules` | 查询 / 替换告警规则 |
| GET | `/api/alerts/events?limit=50` | 告警事件（含账号、meter、阈值、触发值、来源） |
| GET | `/api/events` | SSE：`hello` / `quota.updated` / `account.changed` / `alert.triggered` / `adapter.health` / `ping` |
| GET / PUT | `/api/settings` | 轮询间隔、通知开关、调试开关 |

所有请求进行 `Host`/`Origin` 本机校验（非本机返回 403）。写接口缺 `X-OCW-Confirm: true` 返回 400。

## 实现结构

```text
src/
  core/       领域类型、配置、状态派生/阈值/窗口键
  opencode/   bridge（服务发现/Basic auth/账号/写操作/DB 回退）与本地用量统计
  adapters/   opencode-go、opencode-console 与 AdapterRegistry
  store/      workbench.db schema 与 Repository（快照/小时降采样/告警/保留清理）
  alerts/     告警判定与窗口去重
  scheduler/  轮询、退避、手动刷新、SSE 事件广播
  server/     Hono REST/SSE、安全中间件、静态托管与启动
  cli/        ocw CLI
  web/        React + Vite 五个页面
tests/        Vitest 单元与集成测试（fake opencode / fake Console/Go / 临时 SQLite）
```

### 数据与安全

- `workbench.db` 表：`account_ref`、`quota_snapshot`、`quota_hourly`、`alert_rule`、`alert_event`、`poll_state`、`setting`。
- 保留策略：逐次快照 14 天；小时聚合 12 个月；`raw_json` 默认不写，仅调试开关开启或该次拉取出错时保存，7 天后清理。
- 不保存任何凭证密钥/令牌；`account_ref` 只保存 opencode credential 的元数据。密钥只在内存中的 polling 请求期间使用。
- 注意：opencode 自身 SQLite 的 `credential.value` 以未加密 JSON 保存凭证，这是 opencode 的本地存储行为；请保护本机文件权限。
- Console/Go 请求设置 `User-Agent: OpenCode-Workbench/0.1` 与 15s 超时；401/403/Cloudflare 1010 分别映射为凭证失效 / 无权限 / 网关拦截提示。
- 测试不依赖真实外网与真实账号，使用 fake opencode 与 fake Console/Go 服务。

## 已知限制

- OAuth access token 到期后的刷新在 M1 采用“复用 opencode 刷新能力或提示重新登录”的最小实现；过期时页面显示“凭证失效（需重新登录或更换密钥）”。
- `opencode` API key 凭证的 Console 限额行为依赖提供方接口；本机该 API key 已过期，实测返回 401 并显示为凭证失效。
- 仅兼容 opencode v2.x（当前验证 v2.6.6）；本地用量统计只能按 provider 维度，不能按 credential 拆分（opencode 会话数据不含 credential 归属）。
