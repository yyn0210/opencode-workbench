# OpenCode Workbench 用户登录与远程访问完整规格

本规格描述 OpenCode Workbench 增加登录用户验证并默认支持远程访问后的完整行为：首次访问引导创建唯一管理员用户名和密码，之后页面、REST API 与 SSE 均需登录会话；`ocw serve` 默认监听 `0.0.0.0:4310` 接受远程 Host，并以同源 `Origin` 校验和 `X-OCW-Confirm` 写确认头维持跨站防护。所有 HTTP API 返回 UTF-8 JSON（SSE 与静态资源除外），错误响应统一为 `{ "error": string }`，时间为毫秒时间戳。认证凭据存放在数据目录 `auth.json`（0600、原子写入），不写入 `workbench.db`，不出现在 API/SSE/日志/静态资源中。

## Scenario: 认证凭据与密码哈希

Given 空白数据目录并启动 workbench（`config.authPath` 默认 `<dataDir>/auth.json`）
When 通过首次初始化创建用户名 `admin` 与密码 `secret-password-123`
Then `<dataDir>/auth.json` 存在（POSIX 权限 0600，原子写入）；JSON 含 `version: 1`、`username`、`passwordHash`、`sessionSecret`、`passwordVersion`、`createdAt`、`passwordChangedAt`；`passwordHash` 为 scrypt 加盐哈希格式（记录算法、参数、随机盐与派生值），同一密码两次创建得到不同哈希；文件不含明文密码或会话 Cookie 值；`workbench.db` 文件字节与所有表不包含明文密码或密码哈希；API 响应、SSE、日志与静态资源中不出现明文密码与密码哈希；重启 workbench 后仍可用同一用户名密码登录。
验收：A1

## Scenario: 首次访问初始化

Given 空白数据目录（尚未创建管理员）并启动服务
When 请求 `GET /api/auth/status`、打开 Web 任意页面，并调用 `POST /api/auth/setup`
Then `GET /api/auth/status` 返回 `{ requiresSetup: true, authenticated: false }`；Web 任意路径展示「创建管理员」引导页（用户名、密码、确认密码输入）；`POST /api/auth/setup` 校验用户名（trim 后 1–64 字符、不包含控制字符）与密码（8–200 字符），非法输入返回 400 `{error}` 且不写入 `auth.json`；合法请求创建管理员、写入 `auth.json`、设置登录会话 Cookie 并返回 `{ ok: true, user: { username } }`；随后 status 返回 `{ requiresSetup: false, authenticated: true, username }`；再次调用 setup 返回 409 `{error}` 且不覆盖已有账号或修改密码。
验收：A2

## Scenario: 登录、退出与会话

Given 已创建管理员（用户名 `admin`，密码 `secret-password-123`）
When 调用 `POST /api/auth/login`、`POST /api/auth/logout`，并携带或不携带 Cookie 调用 `/api/auth/status` 与受保护接口
Then 登录成功返回 200 `{ ok: true, user: { username } }` 并设置 Cookie `ocw_session`（`HttpOnly`、`SameSite=Lax`、`Path=/`；未传 `remember: true` 时 `Max-Age=604800`，`remember: true` 时 `Max-Age=2592000`；请求经 `X-Forwarded-Proto: https` 代理时附加 `Secure`）；会话令牌为 HMAC 签名令牌，包含密码版本与过期时间，伪造、篡改或过期令牌被拒绝；用户名不存在与密码错误均返回 401 `{error}` 且不区分原因；同一 IP + 用户名连续 5 次登录失败后锁定 60 秒返回 429 `{error}`，成功登录后失败计数清零；未登录 status 返回 `{ requiresSetup: false, authenticated: false }`，已登录返回 `{ requiresSetup: false, authenticated: true, username }`；`POST /api/auth/logout` 返回 `{ ok: true }` 并清除 Cookie（`Max-Age=0`）；服务重启后未过期的原会话 Cookie 仍可访问受保护接口；登录响应不包含密码哈希或会话密钥。
验收：A3

## Scenario: 访问控制

Given 已创建管理员并启动 app
When 未登录与已登录分别请求各 API 与 SSE
Then 未登录访问 `GET /api/accounts`、`GET /api/quotas`、`GET /api/usage`、`GET /api/settings`、`PUT /api/settings`、`GET /api/alerts/rules`、`GET /api/notification-channels`、`GET /api/notification-deliveries`、`GET /api/events` 等受保护接口均返回 401 `{error}` 且不返回业务数据、不建立 SSE 流；公开接口 `GET /api/health` 返回 200 且仅含 `{ ok: true, version, now }`（未登录时不包含 accounts、adapters、poller、settings、channels 字段）；`GET /api/auth/status`、`POST /api/auth/setup`（未初始化时）、`POST /api/auth/login`、`POST /api/auth/logout` 无需登录即可访问；静态页面与资源（`/`、`/accounts` 等 SPA 回退与 `/assets/*`）无需登录即可加载；登录后原有各 `/api/*` GET/POST/PUT/PATCH/DELETE 与 SSE 正常返回原有结构，且 `GET /api/health` 返回包含 accounts/adapters/poller/settings/channels 的完整摘要；写接口缺少 `X-OCW-Confirm: true` 仍返回 400。
验收：A4

## Scenario: 修改账号（用户名与密码）

Given 已登录管理员
When 调用 `POST /api/auth/account`（需请求头 `X-OCW-Confirm: true`）提交 `{ currentPassword, username?, newPassword? }`
Then 未登录返回 401；缺少确认头返回 400 且无副作用；`currentPassword` 错误返回 400 `{error}` 且不修改凭据；`username` 与 `newPassword` 至少提供一个；用户名（trim 后 1–64 字符、无控制字符）与密码（8–200 字符）非法返回 400；合法请求更新 `auth.json`（修改密码时递增 `passwordVersion` 并更新 `passwordChangedAt`），返回 200 `{ ok: true, user: { username } }` 并刷新当前会话 Cookie；修改密码后此前签发的旧会话 Cookie 访问受保护接口返回 401，修改用户名后现有会话保持有效；设置页展示当前用户名与修改用户名/密码表单（含当前密码、新用户名、新密码、确认新密码），成功后显示提示。
验收：A5

## Scenario: 默认远程访问与同源校验

Given 项目默认配置、`compose.yaml` 与 `.env.example`
When 检查默认值并以不同 Host / Origin 发送请求
Then `defaultConfig()` 的 `host` 默认为 `0.0.0.0`（`OCW_HOST` 可覆盖，`--host` 可覆盖 `serve` 监听地址），端口默认 `4310`；`compose.yaml` 端口映射默认发布到宿主机所有网卡：`"${OCW_PUBLISH_HOST:-0.0.0.0}:${OCW_PUBLISH_PORT:-4310}:4310"`；`.env.example` 说明 `OCW_PUBLISH_HOST`（默认 `0.0.0.0`，设为 `127.0.0.1` 仅本机）；应用接受任意 Host 的请求（如 `Host: 192.168.1.20:4310`、`Host: ocw.example.com`），不再返回 `forbidden host`；请求携带 `Origin` 时，若 `Origin` 不是合法 URL 或其 host（含端口，大小写不敏感）与请求 Host 不一致，返回 403 `{ error: "forbidden origin" }`；缺失 `Origin` 或同源 `Origin` 正常处理；校验适用于公开接口、登录接口、受保护接口与静态页面；通过远程 Host 登录后可正常访问受保护接口与 SSE。
验收：A6

## Scenario: Web 认证界面

Given 由 Vite 构建生成的 `dist/web/` 与运行中的服务
When 浏览器以未初始化、未登录、已登录三种状态打开 `/`、`/accounts` 等任意路径
Then SPA 启动调用 `/api/auth/status`；`requiresSetup: true` 时展示「创建管理员」页（用户名、密码、确认密码；前端校验两次密码一致，提交 `POST /api/auth/setup`，成功后进入完整工作台）；`requiresSetup: false && authenticated: false` 时展示登录页（用户名、密码、记住我；提交 `POST /api/auth/login`，失败显示可读错误，成功后进入工作台）；已登录时展示既有侧边栏导航与全部页面，侧边栏显示当前用户名与「退出登录」按钮（调用 `POST /api/auth/logout` 后回到登录页）；设置页包含「登录账号」区域可修改用户名/密码；任意 API 返回 401 时前端清空登录态并回到登录页；未登录时不请求受保护数据接口、不建立 `/api/events` SSE 连接，登录后建立 SSE 并保持事件刷新。
验收：A7

## Scenario: CLI 重置与部署文档

Given CLI、README、部署文档、`.env.example` 与 `tests/docker.test.ts`
When 运行 `ocw reset-auth --data-dir DIR` 并检查文档/配置/测试
Then `reset-auth` 删除 `<dataDir>/auth.json`（文件不存在时也成功退出 0 并提示），删除后 `GET /api/auth/status` 返回 `requiresSetup: true`；`ocw --help` 列出 `reset-auth`；`ocw serve --help` 说明默认监听 `0.0.0.0:4310`；`README.md`、`docs/DEPLOY.md`、`docs/DEPLOY-BAOTA.md`、`docs/DEPLOY-DOCKER.md` 更新为：默认监听 `0.0.0.0:4310` 支持远程访问、首次访问引导创建管理员用户名和密码、登录后访问页面/API/SSE、`OCW_HOST`/`--host` 可设 `127.0.0.1` 限制本机、公网建议 HTTPS 反向代理（保留 Host/Origin 同源、SSE 关闭缓冲）、`ocw reset-auth` 重置方式，并删除“没有登录鉴权、禁止 0.0.0.0、禁止放行 4310、必须改写 Host 删除 Origin”等旧说法；`.env.example` 包含 `OCW_PUBLISH_HOST` 注释说明；`tests/docker.test.ts` 契约断言与上述默认值一致。
验收：A8

## Scenario: 兼容与构建

Given 完整仓库依赖已安装
When 执行 `npm run typecheck`、`npm run build`、`npm test`
Then 全部命令成功退出；既有账号、限额、用量、告警、通知渠道 API 与 SSE 在登录后保持原有成功响应结构（现有 HTTP 测试携带登录会话 Cookie 后继续通过）；登录凭据、密码哈希与会话密钥不写入 `workbench.db`，不出现在 API/SSE/日志/静态资源；认证实现只使用 Node 内置 `crypto`，不新增运行时依赖或外部服务调用。
验收：A9
