---
generated_from_state_version: 11
---

# 验证

## 当前结果

- 结果: **已归档**
- 验证情况: **已完成检查，验证结果已确认**
- 目标周期: 1
- 迭代: 2
- 验证器尝试次数: 1
- 完成时间: 2026-12-29T13:49:19.747Z
- 摘要: 独立完整复核 brief/spec 全部 Scenario 与 A1–A9：认证存储与 scrypt 哈希、首次初始化、登录/退出/签名会话/限流、访问控制与精简 health、账号修改与旧会话失效、默认 0.0.0.0 远程访问与同源 Origin 校验、Compose/.env/文档/CLI reset-auth、兼容性与构建均满足规格。上一轮 A7 两处缺陷均已真实修复：/api/auth/account 401 现在触发 ocw:unauthorized 并被 App 清空登录态回登录页；设置页修改用户名派发 ocw:user-updated 使侧边栏即时刷新（源码、构建产物、回归测试与 cli-smoke 断言均已核对）。复用绑定当前候选且通过的 typecheck/build/test（10 文件/66 项）Runtime 证据；未发现新的规格偏离，判定 pass。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | **认证凭据与密码哈希**：数据目录生成 `auth.json`（0600 权限、原子写入），内容只含用户名、加盐密码哈希（scrypt）、会话签名密钥与密码版本，不含明文密码；`workbench.db`、API 响应、SSE、日志和静态资源中不出现明文密码或哈希；重启服务后凭据保留。 | src/auth/store.ts 将 auth.json 以 mode 0600 写入临时文件后 rename 原子替换并 chmod；字段为 version=1、username、passwordHash、sessionSecret、passwordVersion、createdAt、passwordChangedAt。src/auth/service.ts 使用 node:crypto scryptSync(N=16384,r=8,p=1, keylen=64) + 16 字节随机盐，verifyPassword 用 timingSafeEqual；sessionSecret 为 32 随机字节。tests/auth.test.ts 验证 auth.json 哈希格式、两次初始化不同盐/哈希、文件与响应不含明文密码/哈希/sessionSecret/会话 Cookie、静态 /auth.json 不泄露、workbench.db 字节不含密码哈希与会话密钥、服务重启后凭据可登录（Runtime test 68 已通过，当前候选绑定）。实现读取 authPath 动态读取，不写 workbench.db，服务端无请求体日志。 |
| A2 | passed | brief.md | **首次访问初始化**：空白数据目录启动后，`GET /api/auth/status` 返回 `requiresSetup: true`、`authenticated: false`；Web 打开任意页面展示「创建管理员」引导页；`POST /api/auth/setup` 校验非空用户名与足够强度的密码后创建管理员并自动登录；初始化完成后 status 返回 `requiresSetup: false`，再次调用 setup 被拒绝且不会覆盖已有账号。 | src/auth/service.ts status() 无 auth.json 时返回 {requiresSetup:true, authenticated:false}；setup() 校验用户名（trim 后 1–64 字符、拒绝控制字符）与密码（8–200 字符），非法输入在写入前抛 400 且不产生 auth.json；成功后写入 auth.json 并签发默认 7 天会话，app.ts 设置 HttpOnly/SameSite=Lax/Path=/ Cookie 并返回 {ok:true,user:{username}}；再次 setup 在读取/存在检查处返回 409 且不覆盖（tests/auth.test.ts 断言 hash 与 username 不变）。Web 端 src/web/AuthGate.tsx requiresSetup 时展示「创建管理员」页（用户名、密码、确认密码，前端校验两次一致与密码长度），成功后进入工作台；tests/auth.test.ts 覆盖 null/非 JSON body/各种非法值 400 及 status 前后变化。 |
| A3 | passed | brief.md | **登录、退出与会话**：`POST /api/auth/login` 用户名密码正确时设置 HttpOnly + SameSite=Lax 会话 Cookie（默认 7 天，记住我 30 天），错误时返回 401 且不泄露账号是否存在；连续多次失败触发 429 限流；`POST /api/auth/logout` 清除 Cookie；服务重启后原有效会话仍可访问；修改密码后旧会话失效。 | src/auth/service.ts 使用 HMAC-SHA256 签名令牌（载荷 v/iat/exp，签名密钥持久化于 auth.json，timingSafeEqual 校验），过期、篡改、密码版本不匹配均被拒。app.ts 登录成功返回 {ok:true,user:{username}} 并设置 ocw_session（HttpOnly、SameSite=Lax、Path=/；默认 Max-Age=604800，remember:true 为 2592000；X-Forwarded-Proto:https 时加 Secure）；用户名不存在与密码错误统一 401 同一中文错误且无 Cookie，含未知用户 dummy 派生；同一 IP+用户名连续 5 次失败后锁定 60 秒，期间第 6 次返回 429，其他 IP 不受影响，锁定期满清除计数，成功登录清零；logout 通过 deleteCookie 返回 Max-Age=0；服务重启后原 Cookie 仍可访问（sessionSecret 持久化）；测试含可控时钟验证 7/30 天过期、篡改拒绝、重启与 60 秒解锁，全部通过。 |
| A4 | passed | brief.md | **访问控制**：未登录访问 `/api/accounts`、`/api/quotas`、`/api/settings`、`/api/events` 等受保护接口返回 401 且不返回任何业务数据；`/api/health` 公开返回精简健康状态（不含账号与设置详情）；登录后原有接口与 SSE 行为保持正常；写接口继续要求 `X-OCW-Confirm: true`。 | app.ts 的 /api/* 中间件仅放行 PUBLIC_API_PATHS（/api/health、/api/auth/status\|setup\|login\|logout），其余返回 401 {error}；tests/auth.test.ts 枚举 accounts、quotas、usage、quotas/refresh、settings(GET/PUT)、alerts/rules、alerts/events、notification-channels、notification-deliveries、/api/events、auth/account(GET/POST) 未登录均 401 且无业务数据；未登录 /api/health 精确仅含 ok/version/now，登录后返回含 accounts/adapters/poller/settings/channels 的完整摘要；静态页面与 /assets/* 无 Cookie 可访问（cli-smoke 验证 /、/accounts、/notifications 与脚本资源）；登录后 server.test.ts（12 项含携带 Cookie 的 SSE hello/quota.updated）与 notifications.test.ts（7 项）全部通过；写接口缺 X-OCW-Confirm 仍 400（与 HEAD 相比 confirmed 检查集合未删减，并新增 auth/account 确认检查）。 |
| A5 | passed | brief.md | **修改账号**：登录后设置页可修改用户名和/或密码，修改需验证当前密码，新值通过校验后保存到 `auth.json`，当前会话保持登录且其他旧会话失效；错误当前密码或非法输入返回可读错误且不改变凭据。 | app.ts POST /api/auth/account 受认证中间件保护（未登录 401），要求 X-OCW-Confirm:true（缺头 400）；service.changeAccount 校验当前密码（错误 400 且不写文件）、要求 username/newPassword 至少一项、校验新用户名/新密码、更新 auth.json；改密递增 passwordVersion 并更新 passwordChangedAt，重新签发当前会话 Cookie，旧 Cookie 因版本不匹配 401；仅改用户名不递增版本，现有会话继续有效。tests/auth.test.ts 断言未登录 401、缺确认头 400、错误当前密码前后 auth.json 完全相等、空/短密码/空用户名 400、改名后旧 Cookie 200 与新用户名登录、改密后旧 Cookie 401 而新 Cookie 200 且旧密码失效新密码可登录。设置页 src/web/pages/Settings.tsx 含「登录账号」区域（当前用户名只读、当前密码、新用户名、新密码、确认新密码、保存按钮）并显示已保存提示。 |
| A6 | passed | brief.md | **默认远程访问与同源校验**：`defaultConfig` 的默认监听地址为 `0.0.0.0`；使用远程 Host（如 `http://192.168.1.20:4310`）访问公开接口与登录接口正常，登录后可正常访问受保护接口；当请求携带跨站 `Origin`（其 host 与请求 Host 不一致）时返回 403，缺失 `Origin` 或同源 `Origin` 正常；`compose.yaml` 默认发布到宿主机 `0.0.0.0`（可通过 `OCW_PUBLISH_HOST` 改回 `127.0.0.1`）。 | src/core/config.ts defaultConfig host 默认 0.0.0.0（OCW_HOST 覆盖，cli --host 覆盖），port 默认 4310，authPath=<dataDir>/auth.json。app.ts 移除 LOCAL_HOSTS 限制；全局中间件在携带 Origin 时校验其为合法 URL 且 host（含端口、小写与默认端口归一化）等于请求 Host（缺失 Host 时用请求 URL host），否则返回 403 {error: forbidden origin}；缺失 Origin 放行；校验覆盖静态页、公开接口、登录与受保护接口。tests/auth.test.ts 与 server.test.ts 验证远程 Host（192.168.1.20:4310、ocw.example.com）公开/登录/受保护访问正常、同源 Origin 200、跨站与非法 Origin 403、缺失 Origin 200、远程端口不一致 403。compose.yaml 端口映射为 ${OCW_PUBLISH_HOST:-0.0.0.0}:${OCW_PUBLISH_PORT:-4310}:4310；.env.example 注释说明默认 0.0.0.0 与可设 127.0.0.1；tests/docker.test.ts 契约通过。 |
| A7 | passed | brief.md | **Web 认证界面**：未登录打开 Web 展示登录页（无账号时为创建管理员页）；登录成功进入完整工作台，侧边栏显示用户名与退出登录按钮；退出后返回登录页；认证过期或接口返回 401 时自动回到登录页；设置页展示账号修改表单。 | src/web/App.tsx 启动调用 /api/auth/status；requiresSetup/未登录时渲染 AuthScreen（创建管理员页含用户名/密码/确认密码；登录页含用户名/密码/记住我，失败显示可读错误），仅 authenticated 时挂载 Workbench（未登录不请求受保护数据、不创建 EventSource，登录后创建 /api/events SSE）；侧边栏显示「已登录：{username}」与退出登录按钮，logout 后回到登录页。上一轮 A7 缺陷已修复并核验：src/web/api.ts 的 PUBLIC_AUTH_PATHS 仅含 /api/auth/status\|setup\|login\|logout，notifyUnauthorized 对受保护路径（含 POST /api/auth/account）401 派发 ocw:unauthorized，App 监听后将 authenticated 置 false 回登录页；login 走 postPublic 不派发；Settings 修改成功派发 ocw:user-updated，App 监听更新 auth.username 使侧边栏即时刷新。构建产物 dist/web/assets/index-Cv9JjlTm.js 经核对包含上述 Set、派发与监听逻辑；tests/auth.test.ts 回归测试「web API helper signals unauthorized for protected account updates but not login failures」通过，cli-smoke 断言构建产物含创建管理员/记住我/退出登录/登录账号/保存账号修改/ocw:user-updated；src/web/styles.css 与构建 CSS 含 auth/sidebar 样式。 |
| A8 | passed | brief.md | **CLI 重置与文档**：`ocw reset-auth --data-dir DIR` 删除认证凭据并提示服务重启后可重新初始化；`README.md` 与三份部署文档、`.env.example` 更新默认监听 `0.0.0.0`、首次访问创建管理员、登录鉴权、`OCW_HOST` 与远程访问/HTTPS 建议；`tests/docker.test.ts` 契约同步更新。 | src/cli/index.ts 新增 reset-auth（AuthStore.remove 删除 auth.json，缺失时输出 No login credentials found 并退出 0，存在时提示 Restart the service 重新初始化），HELP 列出 reset-auth 且 serve 说明默认 http://0.0.0.0:4310 与 --host 127.0.0.1/OCW_HOST；AuthService 每次动态读取 auth.json，删除后 /api/auth/status 返回 requiresSetup:true。tests/cli-smoke.test.ts 验证 missing/present 两场景与 --help 内容。README.md、docs/DEPLOY.md、docs/DEPLOY-BAOTA.md、docs/DEPLOY-DOCKER.md 与 .env.example 已更新默认 0.0.0.0:4310、首次创建管理员、登录鉴权、OCW_HOST/--host/OCW_PUBLISH_HOST=127.0.0.1 本机限制、HTTPS 反向代理保留 Host/Origin 同源与 SSE 关闭缓冲（proxy_buffering off）、reset-auth、auth.json；已核对无「没有登录鉴权/禁止 0.0.0.0/禁止映射/forbidden host/必须改写 Host 删除 Origin」等旧说法（出现的 Host 127.0.0.1:4310 均为「不要设置」的警示）。tests/docker.test.ts 6 项契约测试通过（Runtime test 68）。 |
| A9 | passed | brief.md | **兼容与构建**：`npm run typecheck`、`npm run build`、`npm test` 全部通过；既有账号、限额、用量、告警、通知渠道功能与 API 结构（除认证保护）保持兼容。 | Runtime 检查绑定当前候选 93669b6e（state.json candidateId 一致，日志 75a50421...）：npm run typecheck 退出 0、npm run build 退出 0、npm test 10 个测试文件 / 66 项测试全部通过（日志已核对）。package.json 未修改、未新增运行时依赖；认证仅使用 node:crypto（scryptSync/createHmac/randomBytes/timingSafeEqual）。既有账号、限额、用量、告警、通知渠道测试通过（accounts 6、usage 5、alerts 4、adapters 7、store 5、notifications 7、server 12），server/notifications 仅注入登录 Cookie 辅助并在 Host/Origin 用例按新规格更新，响应结构未变（views.ts 仅导出 HEALTH_VERSION，health 公开分支精简，登录后完整结构保持）。凭据/哈希/会话密钥不写 workbench.db、不出现在 API/SSE/静态资源，服务端无凭据日志。 |

## 检查

| 检查 | 命令 | 工作目录 | 状态 | 退出码 | 耗时 |
| --- | --- | --- | --- | ---: | ---: |
| typecheck | run typecheck | . | passed | 0 | 3501 ms |
| build | run build | . | passed | 0 | 3195 ms |
| test | test | . | passed | 0 | 6809 ms |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- npm run typecheck: passed — tsc --noEmit 无错误
- npm run build: passed — vite build 与 esbuild 生成 dist/web 与 dist/cli.mjs 成功
- npm test: passed — Vitest 10 个测试文件 / 66 项测试全部通过
- 已知限制: 本机没有 Docker CLI/daemon，未执行真实 docker build / docker compose up 运行验证；以 tests/docker.test.ts 静态契约与部署文档核对代替，真实镜像与容器验证需在具备 Docker 的主机执行。
- 已知限制: Web 登录/创建管理员/设置页通过构建产物字符串断言、接口端到端测试、web API 401 事件单元测试与源码审查验证，未在真实浏览器中执行交互测试。
- 已知限制: 既有归档规格（workbench-mvp 与 docker-deployment）仍保留旧的本机回环安全基线描述；本次新增 user-auth 完整目标规格并更新实现、部署文档与测试为新登录鉴权与默认远程访问行为。

## 阻塞项

_无。_

## 风险与跳过的工作

- 本机无真实 Docker CLI/daemon，未执行 docker build / docker compose up；A6/A8 的容器默认值通过 compose.yaml/.env.example/Dockerfile 与 tests/docker.test.ts 静态契约及文档核对确认，真实容器行为需在具备 Docker 的主机验证。
- 无真实浏览器交互测试；A7 通过源码审查、构建产物逻辑/字符串核对、HTTP 端到端测试与 web API 401 事件回归测试验证，未进行真实浏览器点击与 SSE 重连观察。
- 当前验证主机为 Windows，tests/auth.test.ts 对 auth.json 0600 POSIX 权限的断言按平台跳过；实现使用 writeFileSync mode 0600 并对临时文件与最终文件 chmodSync，建议在 POSIX 主机上实测文件权限。
- 既有归档规格 workbench-mvp / docker-deployment 仍保留旧的本机回环安全基线描述（Builder 已声明），不属于本次 user-auth 规格与部署文档范围。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | fail | A7 | 独立核查了 brief/spec 全部 Scenario、候选源码（auth store/service、server app/views/workbench、cli、Web AuthGate/App/api/Settings/styles）、测试与文档，并复用绑定当前候选且均 passed 的 typecheck/build/test 证据。A1–A6、A8、A9 均满足对应 Given/When/Then；A7 存在一处可复现的规格偏离：受保护接口 POST /api/auth/account 返回 401 时，前端 api.ts 的 notifyUnauthorized 因跳过 /api/auth/ 前缀而不会清空登录态/回到登录页，违反「任意 API 返回 401 时前端清空登录态并回到登录页」；另外设置页改用户名后侧边栏用户名不会即时更新。按逐项结果一致原则判定 verdict=fail（仅 A7 失败）。 | 2026-12-29T13:42:41.426Z |
| 1 | 2 | 1 | pass | — | 独立完整复核 brief/spec 全部 Scenario 与 A1–A9：认证存储与 scrypt 哈希、首次初始化、登录/退出/签名会话/限流、访问控制与精简 health、账号修改与旧会话失效、默认 0.0.0.0 远程访问与同源 Origin 校验、Compose/.env/文档/CLI reset-auth、兼容性与构建均满足规格。上一轮 A7 两处缺陷均已真实修复：/api/auth/account 401 现在触发 ocw:unauthorized 并被 App 清空登录态回登录页；设置页修改用户名派发 ocw:user-updated 使侧边栏即时刷新（源码、构建产物、回归测试与 cli-smoke 断言均已核对）。复用绑定当前候选且通过的 typecheck/build/test（10 文件/66 项）Runtime 证据；未发现新的规格偏离，判定 pass。 | 2026-12-29T13:49:19.747Z |



## 结论

独立完整复核 brief/spec 全部 Scenario 与 A1–A9：认证存储与 scrypt 哈希、首次初始化、登录/退出/签名会话/限流、访问控制与精简 health、账号修改与旧会话失效、默认 0.0.0.0 远程访问与同源 Origin 校验、Compose/.env/文档/CLI reset-auth、兼容性与构建均满足规格。上一轮 A7 两处缺陷均已真实修复：/api/auth/account 401 现在触发 ocw:unauthorized 并被 App 清空登录态回登录页；设置页修改用户名派发 ocw:user-updated 使侧边栏即时刷新（源码、构建产物、回归测试与 cli-smoke 断言均已核对）。复用绑定当前候选且通过的 typecheck/build/test（10 文件/66 项）Runtime 证据；未发现新的规格偏离，判定 pass。
