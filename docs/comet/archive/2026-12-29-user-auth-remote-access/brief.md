# 目标

为 OpenCode Workbench 增加登录用户验证，并默认支持远程访问：

- 服务启动且尚无登录账号时，首次打开工作台会进入「创建管理员」引导页，创建用户名和密码后自动登录进入工作台。
- 之后访问工作台页面、REST API 与 SSE 必须登录；支持退出登录，并可在设置页修改用户名和密码。
- `ocw serve` 默认监听 `0.0.0.0:4310`，允许通过服务器 IP / 域名远程访问；登录会话鉴权取代原先「仅本机 Host/Origin」的访问限制。
- 同步更新 Docker / Compose、`.env.example`、README 与部署文档中的默认监听地址、登录鉴权与安全说明。

# 范围

- **登录凭据存储**：数据目录新增 `auth.json`（0600、原子写入），保存用户名、scrypt 加盐密码哈希、会话签名密钥与密码版本；不保存明文密码、不写入 `workbench.db`，API/SSE/日志/静态资源不暴露密码或哈希。
- **首次访问初始化**：未创建任何账号时，前端展示「创建管理员」引导页（用户名 + 密码 + 确认密码）；`POST /api/auth/setup` 创建唯一管理员并自动登录；创建成功后初始化接口关闭，只允许登录。
- **登录 / 退出 / 会话**：`POST /api/auth/login`（用户名、密码、可选“记住我”）、`POST /api/auth/logout`；HttpOnly + SameSite=Lax Cookie，默认 7 天、记住我 30 天，服务重启后会话仍有效；修改密码后旧会话失效；登录失败返回统一错误并有限流保护。
- **账号设置**：登录后可在设置页修改用户名和/或密码（需验证当前密码），保存后保持登录。
- **访问控制**：除公开接口（`/api/auth/status`、`/api/auth/setup`、`/api/auth/login`、`/api/auth/logout`、精简 `/api/health`）外，所有 `/api/*`（含 `/api/events` SSE）未登录返回 401；现有写接口继续要求 `X-OCW-Confirm: true`。
- **远程访问默认值**：`serve` 默认监听 `0.0.0.0:4310`（`--host` / `OCW_HOST` 可改回 `127.0.0.1`）；不再拒绝非本机 Host；若请求携带 `Origin`，要求其 host（含端口）与请求 Host 一致（防跨站请求），不再要求改写为 `127.0.0.1`；Compose 默认将端口发布到宿主机所有网卡（`OCW_PUBLISH_HOST` 默认 `0.0.0.0`，可设为 `127.0.0.1` 仅本机）。
- **重置与运维**：提供 `ocw reset-auth` CLI 命令（清除登录凭据以重新进入首次初始化）；更新 `README.md`、部署文档、`.env.example` 与 Docker 静态契约测试。
- **测试**：新增认证与访问控制测试，更新现有 HTTP 测试以携带登录会话；验证公开接口、401 保护、同源校验与远程 Host 访问。

## 目录结构

### 新建

- `src/auth/store.ts` — `auth.json` 持久化（用户名、scrypt 密码哈希、会话签名密钥、密码版本；0600 原子写入）。
- `src/auth/service.ts` — 密码哈希/校验、会话令牌签发与验证、初始化、登录、改密、失败限流。
- `src/web/AuthGate.tsx` — 首次创建管理员引导页与登录页组件（含认证状态切换）。
- `tests/auth.test.ts` — 认证存储、会话、初始化、登录、改密、限流与访问控制测试。
- `docs/comet/changes/user-auth-remote-access/specs/user-auth/spec.md` — 本次变更的完整目标规格。

### 修改

- `src/core/config.ts` — 增加 `authPath`（数据目录 `auth.json`）；默认监听地址改为 `0.0.0.0`。
- `src/server/app.ts` — 认证相关路由、认证中间件、公开健康响应、同源 Origin 校验。
- `src/server/workbench.ts` — 组装并注入认证服务。
- `src/server/views.ts` — 认证状态与登录后完整健康摘要。
- `src/cli/index.ts` — 新增 `reset-auth` 命令，更新 `serve` 默认地址说明。
- `src/web/App.tsx` — 认证门控（初始化页 / 登录页 / 工作台）、用户名展示与退出登录。
- `src/web/api.ts` — 认证 API 封装与 401 统一处理。
- `src/web/pages/Settings.tsx` — 当前账号信息与修改用户名/密码表单。
- `src/web/styles.css` — 登录、初始化与账号设置样式。
- `compose.yaml`、`.env.example` — 默认远程发布（`OCW_PUBLISH_HOST` 默认 `0.0.0.0`）。
- `README.md`、`docs/DEPLOY.md`、`docs/DEPLOY-BAOTA.md`、`docs/DEPLOY-DOCKER.md` — 登录鉴权、首次访问初始化与默认远程访问说明。
- `tests/server.test.ts`、`tests/notifications.test.ts`、`tests/helpers.ts`、`tests/docker.test.ts`、`tests/cli-smoke.test.ts` — 登录会话辅助、远程访问与部署契约更新。

### 删除

无

### 明确不建

- 多因素认证（TOTP/短信）、邮箱验证与邮件找回密码 — 本期使用本地管理员密码，忘记密码通过 `ocw reset-auth` 或删除 `auth.json` 重置。
- OAuth / SSO / LDAP 等外部身份提供商 — 单机自管账号。
- 内置 HTTPS 证书申请与续期 — 公网部署建议由 Nginx/Caddy 反向代理提供 TLS。
- 多租户与细粒度权限 — 单管理员使用全部工作台功能。

# 非目标

- 不改变账号密钥、通知渠道密钥的现有安全基线（不落 workbench.db、不进 API/SSE/日志）。
- 不实现多用户、角色权限或用户自助注册。
- 不改变既有总览、账号、用量、告警、通知渠道页面的业务功能与接口数据结构（除认证保护外）。
- 不自动配置防火墙、域名、证书或反向代理。
- 不迁移或远程同步工作台数据。

# 验收示例

- **认证凭据与密码哈希**：数据目录生成 `auth.json`（0600 权限、原子写入），内容只含用户名、加盐密码哈希（scrypt）、会话签名密钥与密码版本，不含明文密码；`workbench.db`、API 响应、SSE、日志和静态资源中不出现明文密码或哈希；重启服务后凭据保留。
- **首次访问初始化**：空白数据目录启动后，`GET /api/auth/status` 返回 `requiresSetup: true`、`authenticated: false`；Web 打开任意页面展示「创建管理员」引导页；`POST /api/auth/setup` 校验非空用户名与足够强度的密码后创建管理员并自动登录；初始化完成后 status 返回 `requiresSetup: false`，再次调用 setup 被拒绝且不会覆盖已有账号。
- **登录、退出与会话**：`POST /api/auth/login` 用户名密码正确时设置 HttpOnly + SameSite=Lax 会话 Cookie（默认 7 天，记住我 30 天），错误时返回 401 且不泄露账号是否存在；连续多次失败触发 429 限流；`POST /api/auth/logout` 清除 Cookie；服务重启后原有效会话仍可访问；修改密码后旧会话失效。
- **访问控制**：未登录访问 `/api/accounts`、`/api/quotas`、`/api/settings`、`/api/events` 等受保护接口返回 401 且不返回任何业务数据；`/api/health` 公开返回精简健康状态（不含账号与设置详情）；登录后原有接口与 SSE 行为保持正常；写接口继续要求 `X-OCW-Confirm: true`。
- **修改账号**：登录后设置页可修改用户名和/或密码，修改需验证当前密码，新值通过校验后保存到 `auth.json`，当前会话保持登录且其他旧会话失效；错误当前密码或非法输入返回可读错误且不改变凭据。
- **默认远程访问与同源校验**：`defaultConfig` 的默认监听地址为 `0.0.0.0`；使用远程 Host（如 `http://192.168.1.20:4310`）访问公开接口与登录接口正常，登录后可正常访问受保护接口；当请求携带跨站 `Origin`（其 host 与请求 Host 不一致）时返回 403，缺失 `Origin` 或同源 `Origin` 正常；`compose.yaml` 默认发布到宿主机 `0.0.0.0`（可通过 `OCW_PUBLISH_HOST` 改回 `127.0.0.1`）。
- **Web 认证界面**：未登录打开 Web 展示登录页（无账号时为创建管理员页）；登录成功进入完整工作台，侧边栏显示用户名与退出登录按钮；退出后返回登录页；认证过期或接口返回 401 时自动回到登录页；设置页展示账号修改表单。
- **CLI 重置与文档**：`ocw reset-auth --data-dir DIR` 删除认证凭据并提示服务重启后可重新初始化；`README.md` 与三份部署文档、`.env.example` 更新默认监听 `0.0.0.0`、首次访问创建管理员、登录鉴权、`OCW_HOST` 与远程访问/HTTPS 建议；`tests/docker.test.ts` 契约同步更新。
- **兼容与构建**：`npm run typecheck`、`npm run build`、`npm test` 全部通过；既有账号、限额、用量、告警、通知渠道功能与 API 结构（除认证保护）保持兼容。

# 约束与不变量

- 密码使用 scrypt 加盐哈希（每账号随机盐、恒定时间比较），不保存或记录明文密码；`auth.json` 权限 0600（POSIX）并原子写入。
- 会话 Cookie 必须 HttpOnly、SameSite=Lax、Path=/；HTTPS 反向代理场景下可按 `X-Forwarded-Proto` 设置 Secure；会话令牌使用持久化随机密钥签名并可校验过期时间与密码版本。
- 不把登录凭据、密码哈希或会话密钥写入 `workbench.db`、API 响应、SSE、日志或前端静态资源。
- 保留现有 `X-OCW-Confirm: true` 写接口确认机制与密钥脱敏/不泄露基线；公开 `/api/health` 不暴露账号、设置等运行细节。
- 现有账号、限额、用量、告警、通知渠道的业务逻辑与数据模型保持兼容；认证中间件只增加访问控制，不改变接口成功响应结构。
- 测试不依赖真实外网，使用本地临时数据目录与 fake Console API；不引入新的运行时依赖（使用 Node 内置 `crypto` 实现哈希与签名）。

# 决策

- **D1 单管理员账号**：首次访问创建唯一用户名和密码，登录后可在设置页修改；不提供多用户管理与角色权限。
- **D2 首次初始化入口**：无账号时任何能访问服务的访问者首次打开都会进入创建管理员页面，完成后入口永久关闭；无额外初始化令牌。
- **D3 公开接口范围**：`/api/health` 保持公开但仅返回精简状态（`ok`、`version`、`now`），登录后才返回完整健康摘要；其余 `/api/*`（含 SSE）必须登录；登录/初始化/状态/退出接口公开。
- **D4 远程访问默认值**：`serve` 默认监听 `0.0.0.0:4310`，直接 HTTP 访问、不内置 TLS；移除仅本机 Host 限制，保留同源 Origin 校验与 `X-OCW-Confirm`；Compose 默认发布到宿主机 `0.0.0.0`（`OCW_PUBLISH_HOST` 可改回 `127.0.0.1`）。
- **D5 会话机制**：无状态 HMAC 签名 Cookie（有效载荷含密码版本、签发时间、过期时间），签名密钥持久化在 `auth.json`；默认 7 天、“记住我”30 天；修改密码递增密码版本使旧会话失效；用户名修改不使会话失效。
- **D6 登录限流**：同一 IP + 用户名连续 5 次登录失败后锁定 60 秒（内存计数，成功登录清零）。
- **D7 重置方式**：新增 `ocw reset-auth [--data-dir DIR]` 删除 `auth.json`；服务端同样在 `auth.json` 不存在时进入待初始化状态。
