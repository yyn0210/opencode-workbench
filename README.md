# OpenCode Workbench（Console API key 模式）

本地优先的 opencode 账号与限额驾驶舱：**每个账号 = 一个 OpenCode Console 只读 API key + 自定义账号名称**，支持同时配置多个账号。账号身份、工作区、限额、预算和官方用量全部通过 OpenCode Console / Go 的 **REST API** 获取，不再依赖本机 opencode CLI、`service.json` 或本地 SQLite 数据库。

## 数据来源（全部 REST API，Bearer 只读 key）

| 信息 | 接口 | 说明 |
|---|---|---|
| 账号/工作区身份 | `GET https://opencode.ai/console/api/v2/me` | workspace id/name、credential kind、用户邮箱/服务账号名、key_prefix、permissions、scopes、expires_at |
| Go 限额 | `GET https://opencode.ai/zen/go/v1/usage` | rolling（5h）/ weekly / monthly 的 `percent`、`status`、`resetsAt` |
| Console 预算 | `GET https://opencode.ai/console/api/policies/current-budgets` | 返回 budgets（本机只读 key 实测为 `[]`；403 时按无预算数据容错） |
| 官方用量 | `GET https://opencode.ai/console/api/v2/usage/export?range=7d\|30d\|90d` | 每日按 member/provider/model 的 requests、tokens、cost CSV |

所有请求带 `Authorization: Bearer oc_sk_...`、`User-Agent: OpenCode-Workbench/0.1` 与 15s 超时；401/403/Cloudflare 1010/429/503 映射为可读错误。

> 说明：`/api/v2/budget-policies` 与 `/api/v2/budgets/members` 在只读个人 key 上实测返回 403（即使 scope 含 `budgets:read`），因此工作台使用 legacy `current-budgets` 并在 403 时按空预算容错。

## 功能范围

- **多账号管理**：通过 Web 账号页或环境变量添加多个带名称的 Console 只读 API key；`/api/v2/me` 校验并展示工作区、身份、key 前缀、权限与 scopes；支持修改账号名称/删除（环境变量账号只读）；**不支持切换激活账号**（Console API key 模式下无此概念）。
- **实时限额总览**：每个账号卡片展示 Go 的 5h/周/月 meter、状态（充足/预警/严重/耗尽/未知）、预算（无预算规则/已用/上限/重置）、数据来源、更新时间与过期标记。
- **额度预警**：默认 80%（warning）/ 95%（critical）；`limited` 视为耗尽并按最高级触发；按 meter + 重置窗口去重；规则可配置持久化。
- **通知渠道**：内置**邮箱（SMTP）**与**企业微信（群机器人 Webhook）**两类渠道；新增强制默认规则后，告警事件会异步发送到所有“启用 + 用于告警”的渠道，并记录每次投递结果（成功/失败、错误原因、摘要、时间）。支持单渠道测试发送。
- **官方用量**：`7d / 30d / 90d` 切换；通过 Usage Export API 按 provider/model 聚合；同一工作区配置多把 key 时自动去重，不重复计数。
- **登录鉴权与远程访问**：首次访问（尚无账号时）引导创建唯一管理员用户名和密码并自动登录；之后页面、REST API 与 SSE 均需登录，支持「记住我」、退出登录与设置页修改用户名/密码；`serve` 默认监听 `0.0.0.0:4310`，支持通过服务器 IP / 域名远程访问（`--host` / `OCW_HOST` 可改回 `127.0.0.1`）。登录凭据保存在数据目录 `auth.json`（0600，scrypt 加盐哈希，不保存明文密码）；未登录仅可访问精简 `/api/health` 与登录接口。
- **安全基线**：默认监听 `0.0.0.0:4310`（登录鉴权）；同源 `Origin` 校验；写接口要求 `X-OCW-Confirm: true`；API key 不写入 workbench.db、不返回接口/SSE/日志/静态资源；通知渠道密钥仅保存在本机 `channels.json`（0600）并脱敏返回；无遥测。
- **告警/设置/SSE**：与 M1 相同，SSE 推送 `quota.updated`、`account.changed`、`alert.triggered`、`adapter.health`、`channel.changed`、`notification.delivery`。

不包含：本地 opencode 账号的切换/改名/删除、多 provider（DeepSeek/智谱/MiniMax 等）适配器、历史曲线/预测、自动轮换、项目级绑定、桌面托盘。

## 环境要求

- Node.js 22+
- 一个或多个 OpenCode Console **只读 API key**（`oc_sk_...`）。用量导出需要 owner/admin 且 key 具备 `usage:read` 权限（Read only 预设默认包含）。

## 安装与构建

```bash
npm install
npm run build   # 生成 dist/cli.mjs 与 dist/web/
npm test        # Vitest：10 个文件 / 66 项测试
```

> 若 `better-sqlite3` 预编译包下载失败，可设置镜像后重试：`NODEJS_ORG_MIRROR=https://registry.npmmirror.com/-/binary/node npm_config_better_sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/better-sqlite3 npm install`，或安装本机 C++ 构建工具后使用源码编译。

## 配置账号

首次访问工作台先创建管理员用户名和密码并登录；之后进入 **账号** 页配置账号。

方式 A（Web）：在 **账号** 页填入**账号名称**（如“主力账号”，可选时默认使用工作区名）与只读 API key，点击“校验并添加”；可重复添加多个账号。账号保存在数据目录的 `accounts.json`（`{ id, name, apiKey, createdAt }`，POSIX 权限 0600）。

方式 B（环境变量，不落盘，适合验证/CI）：

```bash
# 多个带名称的账号（推荐）
export OCW_CONSOLE_ACCOUNTS='[{"name":"主力账号","apiKey":"oc_sk_..."},{"name":"备用账号","apiKey":"oc_sk_..."}]'
# 或每行 name=key
export OCW_CONSOLE_ACCOUNTS="主力账号=oc_sk_...
备用账号=oc_sk_..."
# 兼容旧变量（名称回退为工作区名）
export OCW_CONSOLE_API_KEY=oc_sk_...
export OCW_CONSOLE_API_KEYS=oc_sk_a,oc_sk_b
```

环境变量提供的账号在界面/接口中标记为“环境变量（只读）”，不可改名/删除；同一 key 同时在文件与环境变量中时以文件为准。

## 启动

```bash
node dist/cli.mjs serve
# 或
./bin/ocw serve          # macOS / Linux / Git Bash
bin\ocw.cmd serve        # Windows CMD / PowerShell
```

默认监听 `0.0.0.0:4310`（本机访问 <http://127.0.0.1:4310>，远程通过 `http://服务器IP:4310` 访问）；首次访问会引导创建管理员用户名和密码，之后需登录；仅允许本机访问时可加 `--host 127.0.0.1` 或设置 `OCW_HOST=127.0.0.1`。服务启动时会校验账号元数据并开始轮询。

服务器部署见 [docs/DEPLOY.md](docs/DEPLOY.md)（通用 Linux / systemd）、[docs/DEPLOY-BAOTA.md](docs/DEPLOY-BAOTA.md)（宝塔面板）与 [docs/DEPLOY-DOCKER.md](docs/DEPLOY-DOCKER.md)（Docker / Compose）。

Docker / Compose 快速开始：

```bash
cp .env.example .env    # 必须复制；可按需填写只读 Console API key
docker compose up -d --build
curl -s http://127.0.0.1:4310/api/health
```

服务默认把端口发布到宿主机所有网卡 `0.0.0.0:4310`，支持远程访问（首次访问创建管理员并登录）；如需仅本机访问，在 `.env` 中设置 `OCW_PUBLISH_HOST=127.0.0.1`。公网暴露建议配合 HTTPS 反向代理，详见 Docker 部署文档。

## CLI 命令

```text
ocw serve      [--host 0.0.0.0] [--port 4310] [--data-dir DIR]
ocw status     [--json] [--data-dir DIR]
ocw watch      [--once] [--interval SECONDS] [--data-dir DIR]
ocw export     [--format json|csv] [--out FILE] [--data-dir DIR]
ocw reset-auth [--data-dir DIR]
```

- `serve`：启动 Web + API（默认 `0.0.0.0:4310`）；首次访问引导创建管理员用户名和密码。
- `status`：输出账号（工作区/身份/key 前缀）与最近快照摘要；`--json` 输出完整 JSON。
- `watch`：终端轮询视图；`--once` 刷新并打印一次。
- `export`：导出账号、最新快照与 7 天官方用量（JSON 或 CSV）。
- `reset-auth`：删除数据目录的 `auth.json` 登录凭据（服务未运行时执行后重启），下次访问可重新创建管理员。
- `switch` 已移除（Console API key 模式不支持切换激活账号）。

## 配置（环境变量）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OCW_DATA_DIR` | `~/.local/share/opencode-workbench` | 数据目录（`workbench.db`、`accounts.json`、`channels.json`、`auth.json`） |
| `OCW_HOST` | `0.0.0.0` | 监听地址（默认支持远程访问；设为 `127.0.0.1` 仅本机） |
| `OCW_PORT` | `4310` | 监听端口（`--port` 优先） |
| `OCW_CONSOLE_API_KEY` | 无 | 单个只读 Console API key（不落盘，只读账号） |
| `OCW_CONSOLE_ACCOUNTS` | 无 | 多个带名称的只读 key：JSON 数组 `[{name,apiKey}]` 或每行 `name=apiKey`（不落盘） |
| `OCW_CONSOLE_API_KEYS` | 无 | 多个只读 key（无名称，回退工作区名）：逗号/换行分隔或 JSON 数组 |
| `OCW_CONSOLE_BASE_URL` | `https://opencode.ai/console` | Console API 基地址（测试覆盖） |
| `OCW_GO_BASE_URL` | `https://opencode.ai` | Go 用量接口基地址（测试覆盖） |

轮询间隔（默认 45s，5–600s）、通知开关、调试原始响应开关在 Web“设置”页 / `GET|PUT /api/settings` 修改。

## 通知渠道与告警通知

Web 侧边栏新增 **通知渠道** 页（`/notifications`），也可通过 API 管理。内置两类渠道：

| 类型 | 配置字段 | 发送方式 |
|---|---|---|
| `email`（邮箱，SMTP） | `host`、`port`（默认 587）、`secure`（默认 false，SSL/TLS）、`username`/`password`（可选成对，有用户名时密码必填）、`from`、`to`（字符串数组，至少 1 个） | `nodemailer` 连接 SMTP；配置用户名时使用 SMTP AUTH；超时 10–15s |
| `wecom`（企业微信，群机器人） | `webhookUrl`（`http(s)` URL，如 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...`） | 向 webhook POST JSON `{"msgtype":"markdown","markdown":{"content":"..."}}`，校验响应 `errcode === 0` |

- 每个渠道有 `enabled`（启用）与 `selected`（用于告警）两个开关；只有 `enabled && selected` 的渠道会收到告警通知（全局选择，不按规则/级别过滤）。
- 告警事件写入后异步发送到所有选中的渠道，告警邮件/企微消息包含级别（预警/严重）、账号、指标、阈值、触发值、数据来源、触发时间与重置时间；单个渠道失败不影响其他渠道、告警记录与轮询。
- `notifyEnabled=false` 时不发送外部通知且不记录投递；同一告警窗口去重后重复轮询不会重复发送。
- 每次告警通知与测试发送都写入 `workbench.db` 的 `notification_delivery` 表，可在通知渠道页与告警事件列表查看成功/失败状态与错误原因。
- `POST /api/notification-channels/:id/test` 使用示例告警内容立即测试发送（不受 `enabled`/`selected`/`notifyEnabled` 限制），成功/失败均记录一条 `kind="test"` 投递并返回可读结果。
- 密钥安全：SMTP 密码与企业微信 webhook 地址保存在数据目录的 `channels.json`（0600、原子写入），不写入 `workbench.db`，不出现在 API 响应（只返回 `hasPassword`/`webhookUrlMasked` 等脱敏字段）、SSE、日志与静态资源中；更新时密码或 `webhookUrl` 留空/省略表示保留原值。错误消息会脱敏后再记录。
- 通知渠道的创建/修改/删除/测试发送均要求 `X-OCW-Confirm: true`。

## 主要 API（除公开接口外需登录）

登录接口与首次初始化：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/auth/status` | 查询是否待初始化与当前登录状态（公开） |
| POST | `/api/auth/setup` | 首次创建管理员（仅未初始化时可用，公开；body `{username, password}`） |
| POST | `/api/auth/login` | 登录（公开；body `{username, password, remember?}`，设置 `ocw_session` Cookie） |
| POST | `/api/auth/logout` | 退出登录并清除 Cookie（公开） |
| POST | `/api/auth/account` | 修改用户名/密码（需登录、当前密码与 `X-OCW-Confirm: true`） |

业务接口（需登录会话；未登录返回 401）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 未登录仅返回 `{ok, version, now}`；登录后返回服务/账号数/adapter 健康/轮询器状态 |
| GET | `/api/accounts` | 账号列表（含 `name`、`workspace*`、`identity`、`keyPrefix` 等 `/api/v2/me` 元数据；不含 API key） |
| POST | `/api/accounts/sync` | 重新校验全部账号并同步元数据 |
| POST | `/api/accounts` | 添加账号（body `{name?, apiKey}`，需 `X-OCW-Confirm: true`） |
| PATCH | `/api/accounts/:id` | 修改账号名称（body `{name}`，需确认头） |
| DELETE | `/api/accounts/:id` | 移除账号配置（需确认头；环境变量账号拒绝） |
| GET | `/api/quotas` | 所有账号最新缓存快照（含 `supported`/`stale`/`staleAfterMs`） |
| POST | `/api/quotas/refresh` | 立即拉取全量可用账号并返回刷新后 quotas |
| GET | `/api/usage?range=7d\|30d\|90d` | 官方用量聚合（按工作区去重） |
| GET / PUT | `/api/alerts/rules` | 查询 / 替换告警规则 |
| GET | `/api/alerts/events?limit=50` | 告警事件（含账号、meter、阈值、触发值、来源） |
| GET | `/api/notification-channels` | 通知渠道列表（脱敏配置 + `lastDelivery`） |
| POST | `/api/notification-channels` | 新增渠道（body `{name, type, config, enabled?, selected?}`，需确认头） |
| PATCH | `/api/notification-channels/:id` | 部分更新渠道名称/开关/配置（密钥留空保留原值，需确认头） |
| DELETE | `/api/notification-channels/:id` | 删除渠道（保留投递历史，需确认头） |
| POST | `/api/notification-channels/:id/test` | 测试发送示例告警（需确认头；返回 `{ok, delivery, error?}`） |
| GET | `/api/notification-deliveries?limit=50&channelId=` | 通知投递记录（按时间倒序，可按渠道过滤） |
| GET | `/api/events` | SSE：`hello` / `quota.updated` / `account.changed` / `alert.triggered` / `adapter.health` / `channel.changed` / `notification.delivery` / `ping` |
| GET / PUT | `/api/settings` | 轮询间隔、通知总开关、调试开关 |

除公开接口（`/api/health`、`/api/auth/status|setup|login|logout`）与登录页静态资源外，所有 `/api/*`（含 `/api/events` SSE）未登录返回 401。请求携带 `Origin` 时要求与请求 Host 同源（跨站返回 403）；写接口缺 `X-OCW-Confirm: true` 返回 400。`POST /api/accounts/:id/activate` 返回 400（模式不支持）。

## 实现结构

```text
src/
  core/       领域类型、配置、状态派生/阈值/窗口键
  console/    ConsoleApiClient（/api/v2/me、Go usage、budgets、usage export）与 CSV 解析/聚合
  accounts/   AccountStore（accounts.json + env 合并）、AccountService（校验/同步/增删改）
  auth/       AuthStore（auth.json 凭据）、AuthService（scrypt 哈希、HMAC 会话、登录限流、改密）
  adapters/   ConsoleKeyAdapter（Go meter + 预算使用率）与 AdapterRegistry
  store/      workbench.db schema 与 Repository（快照/小时降采样/告警/投递记录/账号元数据/保留清理）
  alerts/     告警判定与窗口去重
  notifications/ 通知渠道存储（channels.json）、SMTP/企业微信发送、渠道管理与告警分发
  scheduler/  轮询、退避、手动刷新、SSE 事件广播
  server/     Hono REST/SSE、安全中间件、静态托管与启动
  cli/        ocw CLI（serve/status/watch/export/reset-auth）
  web/        React + Vite 页面（登录/初始化 + 总览/账号/用量/告警/通知渠道/设置）
tests/        Vitest 测试（fake Console API、fake SMTP、fake 企业微信、临时目录/DB）
```

### 数据与安全

- `workbench.db` 表：`account_ref`、`account_meta`（工作区/身份/key 前缀/scopes，无密钥）、`quota_snapshot`、`quota_hourly`、`alert_rule`、`alert_event`、`notification_delivery`（投递结果，无密钥）、`poll_state`、`setting`。
- 保留策略：逐次快照 14 天；小时聚合 12 个月；`raw_json` 默认不写，仅调试开关开启或该次拉取出错时保存，7 天后清理。
- **登录凭据**：保存在数据目录的 `auth.json`（0600、原子写入），含用户名、scrypt 加盐密码哈希、会话签名密钥与密码版本；不保存明文密码、不写入 `workbench.db`、不出现在 API/SSE/日志/静态资源。会话 Cookie 为 HttpOnly + SameSite=Lax 的 HMAC 签名令牌（默认 7 天，「记住我」30 天）；修改密码后旧会话失效。
- **API key 与账号名称**：文件账号保存在 `accounts.json`（`id/name/apiKey/createdAt`，仅当前用户可读，POSIX 0600 / Windows 用户目录 ACL）；环境变量账号只在内存中。API key 不会写入 `workbench.db`、不会出现在任何 API 响应/SSE/日志/静态资源中；`accounts.json` 不通过静态服务暴露。
- **通知渠道配置**：保存在数据目录的 `channels.json`（0600，原子写入，含 SMTP 密码与企业微信 webhook 地址）；不会写入 `workbench.db`，API 只返回脱敏字段（`hasPassword`、`webhookUrlMasked`），不通过静态服务暴露；投递记录中的错误文本会替换密码/webhook key 后再保存。
- 建议使用 OpenCode Console 的 **Read only**（或自定义最小权限）API key；本工具不会调用推理/写入接口。

## 已知限制

- 只读个人 key 上 `/api/v2/budget-policies`、`/api/v2/budgets/members` 实测 403；预算读取走 legacy `current-budgets`，403 时按“无预算规则/数据”处理。
- 用量导出仅支持 `7d / 30d / 90d`（API 限制，无 24h），CSV 无 reasoning token 字段（按 0 处理）；每日数据可能滞后约 1 分钟；Console API 限制约 300 请求/分钟/账号。
- 同一工作区多把 key 时限额卡片分别展示（同一工作区数值相同），用量聚合按 workspace 去重。
- 不再支持本机 opencode 账号的切换/改名/删除；只读 API key 模式无“激活账号”概念。
- `OCW_CONSOLE_BASE_URL`/`OCW_GO_BASE_URL` 环境变量可用于测试 mock。
