# 目标

为 OpenCode Workbench 增加 Docker 部署支持：提供可重复构建的生产镜像（`Dockerfile`）、单机一键部署的 Compose 配置（`compose.yaml`）、环境变量模板（`.env.example`）与完整的中文部署运维文档（`docs/DEPLOY-DOCKER.md`），沿用现有「无登录鉴权、仅本机回环访问、Host/Origin 校验」安全模型，使部署者能够在有 Docker 的 Linux/macOS/Windows 主机上通过 `docker compose up -d --build` 启动服务，并通过 SSH 隧道或带认证的反向代理访问，数据（`workbench.db`、`accounts.json`、`channels.json`）持久化在容器数据卷中。

# 范围

- **容器镜像构建**：多阶段 `Dockerfile`，基于 `node:22-bookworm-slim`；构建阶段安装依赖、构建 Web 静态资源与 CLI、裁剪开发依赖；运行阶段仅复制运行所需产物，使用非 root 的 `node` 用户，声明 `/data` 数据卷与 `4310` 端口，提供基于 `/api/health` 的健康检查，并以 `node dist/cli.mjs serve` 作为默认入口。
- **Compose 一键部署**：`compose.yaml` 定义单一 `opencode-workbench` 服务，构建本地镜像，使用命名数据卷 `ocw-data` 挂载 `/data`，端口**只发布到宿主机回环地址** `127.0.0.1:${OCW_PUBLISH_PORT:-4310}:4310`，容器内部监听 `0.0.0.0:4310`；配置重启策略、初始化进程、`no-new-privileges` 与 `cap_drop: ALL`、停止宽限时间；支持通过 `.env` 注入环境变量账号和自定义宿主机发布端口。
- **环境变量与忽略规则**：`.env.example` 提供可直接复制的配置模板；`.gitignore` 忽略 `.env` 与本地绑定挂载数据目录；`.dockerignore` 排除 `node_modules`、`dist`、`.git`、Comet 工作流目录、`docs`/`tests`、`.env`、本地数据库与密钥文件，避免敏感数据进入构建上下文与镜像。
- **部署与运维文档**：`docs/DEPLOY-DOCKER.md` 覆盖架构与安全前提、前置要求、快速开始、账号配置（Web 页面或环境变量）、SSH 隧道与反向代理访问（Host/Origin 改写、SSE 关闭缓冲）、容器内 CLI、数据卷备份与恢复、升级、故障排查与安全清单；`README.md` 部署说明增加 Docker 文档入口与快速开始命令。
- **部署契约测试**：新增不依赖 Docker daemon 的静态测试，校验 Dockerfile、Compose、忽略文件与文档的关键安全/运行契约；不修改应用运行时源码与既有接口行为。
- **现有部署方式保持不变**：不改动 `docs/DEPLOY.md`、`docs/DEPLOY-BAOTA.md` 的现有内容与既有运行方式。

## 目录结构

### 新建

- `Dockerfile` — 多阶段镜像：构建阶段安装依赖（含 `better-sqlite3` 编译工具兜底）、执行 `npm run build` 并裁剪开发依赖；运行阶段复制 `package.json`、生产 `node_modules`、`dist/`，以 `node` 用户运行，设置 `OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`，声明卷 `/data`、暴露 4310、健康检查与 `serve` 命令。
- `.dockerignore` — 排除 `node_modules`、`dist`、`.git`、`.comet`、`.agents`/`.codex`/`.dsh`/`.workbuddy`/`.zcode`、`.env*`、`docs`、`tests`、`accounts.json`、`channels.json`、`workbench.db*`、`data/` 等，缩小构建上下文并防止密钥进镜像。
- `compose.yaml` — 单服务 Compose：顶部 `name: opencode-workbench`，`build: .`，镜像标签 `opencode-workbench:latest`，仅回环端口映射，`env_file: .env`，环境变量 `OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`，命名卷 `ocw-data:/data`，健康检查继承镜像，安全选项与重启策略。
- `.env.example` — Compose 环境变量模板：注释形式给出 `OCW_CONSOLE_ACCOUNTS`（JSON 数组）、`OCW_CONSOLE_API_KEY`、`OCW_CONSOLE_API_KEYS` 与 `OCW_PUBLISH_PORT` 示例，默认全部注释、不包含真实密钥。
- `docs/DEPLOY-DOCKER.md` — Docker / Compose 部署指南，覆盖架构与安全前提、前置要求、快速开始、账号配置、访问方式、环境变量、数据备份恢复、升级、容器内 CLI、故障排查与安全清单。
- `tests/docker.test.ts` — 静态契约测试：校验 Dockerfile 多阶段/非 root/卷/端口/健康检查/入口、Compose 仅回环发布/数据卷/环境变量/安全选项、`.dockerignore` 与 `.gitignore` 排除项、`.env.example` 无真实密钥、部署文档包含关键章节与命令。

### 修改

- `README.md` — 部署说明增加 `docs/DEPLOY-DOCKER.md` 链接与 `docker compose` 快速开始命令（保留现有部署文档链接与用户已有改动）。
- `.gitignore` — 增加 `.env` 与 `data/` 忽略规则。

### 删除

无

### 明确不建

- CI/CD 流水线、镜像仓库发布、多架构自动构建与镜像签名 — 本次只提供本地 `docker build` / `docker compose` 支持。
- 内置 Nginx/Caddy/TLS/Basic Auth 反向代理容器 — 沿用现有 SSH 隧道或外部反向代理方案，仅在文档给出配置示例。
- Kubernetes / Helm / Docker Swarm 编排与容器内多副本 — 单机单实例部署。
- 应用运行时鉴权、把 SQLite 换成外部数据库、修改现有 API/启动逻辑 — 现有安全模型与运行时行为不变。
- 自动定时备份服务 — 文档提供备份/恢复命令，调度由部署者自行配置。

# 非目标

- 不提供公共镜像仓库、镜像签名、漏洞扫描或自动发布流程。
- 不为容器增加登录鉴权、多用户或公网直连能力；不绕过 Host/Origin 校验，不默认发布到 `0.0.0.0`。
- 不修改现有 systemd 与宝塔部署文档，不破坏既有部署方式。
- 不实现数据库迁移到外部存储、容器集群高可用或水平扩展。
- 不自动管理 TLS 证书、域名解析或反向代理认证账号。

# 验收示例

- **镜像构建契约**：`Dockerfile` 存在且为多阶段构建，构建阶段基于 `node:22-bookworm-slim` 安装依赖、执行 `npm run build` 并裁剪为生产依赖；运行阶段仅复制 `package.json`、生产 `node_modules` 与 `dist/`，设置 `OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`，以非 root `node` 用户运行，声明 `VOLUME ["/data"]`、`EXPOSE 4310`，`HEALTHCHECK` 通过 Node `fetch` 请求 `http://127.0.0.1:<OCW_PORT>/api/health` 判断健康，`CMD` 为 `node dist/cli.mjs serve`；不复制数据目录、`accounts.json`、`channels.json` 或 `.env` 到镜像。
- **Compose 一键部署与安全默认**：`compose.yaml` 定义单一 `opencode-workbench` 服务，`build: .`、`image: opencode-workbench:latest`、`restart: unless-stopped`、`init: true`、`env_file: .env`，环境变量固定 `OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`；端口仅发布为 `127.0.0.1:${OCW_PUBLISH_PORT:-4310}:4310`（不含 `0.0.0.0:` 发布，不使用 `network_mode: host`）；命名卷 `ocw-data:/data`；配置 `cap_drop: [ALL]`、`no-new-privileges:true` 与 `stop_grace_period: 20s`；`.env.example` 提供可选账号环境变量与 `OCW_PUBLISH_PORT` 注释示例且不含真实密钥；`.dockerignore` 排除 `node_modules`、`dist`、`.git`、`.comet`、`.env*`、`docs`、`tests`、`accounts.json`、`channels.json`、`workbench.db*`、`data/`，`.gitignore` 忽略 `.env` 与 `data/`。
- **数据持久化与容器运维**：文档说明数据卷 `opencode-workbench_ocw-data` 挂载到 `/data`，保存 `workbench.db`（含 WAL）、`accounts.json`、`channels.json`，容器以 UID 1000 的 `node` 用户运行、数据目录权限 700；提供停止服务后的数据卷备份与恢复命令（保留最近备份、权限 600）；说明 Web 页面与环境变量两种账号配置方式（环境变量账号在界面只读、不写入 `accounts.json`）、绑定挂载 `./data:/data` 时的 `chown 1000:1000` 与 `chmod 700` 要求、`docker compose logs`、容器内 `node dist/cli.mjs status/watch/export --data-dir /data` 检查命令、`docker compose up -d --build` 升级流程（数据卷保留）。
- **访问控制与远程访问**：`compose.yaml` 与文档保持「宿主机仅监听 127.0.0.1」约束，明确禁止将端口发布改为 `0.0.0.0` 或使用 `network_mode: host`；文档给出 SSH 隧道命令（`ssh -N -L 4310:127.0.0.1:4310 user@server`）；反向代理示例必须改写 `Host` 为 `127.0.0.1:4310`、删除 `Origin` 头（`proxy_set_header Origin "";`）、关闭代理缓冲并放宽 SSE 读超时，并展示 HTTPS/Basic Auth 与访问保护要求；现有 Host/Origin 校验与 `X-OCW-Confirm` 行为保持不变，`docs/DEPLOY.md` 与 `docs/DEPLOY-BAOTA.md` 内容不被修改。
- **文档完整性与兼容性**：`docs/DEPLOY-DOCKER.md` 包含架构与安全前提、前置要求（Docker Engine + Compose v2）、快速开始、账号配置、访问方式、环境变量表、备份恢复、升级、容器内 CLI、故障排查表与安全清单；`README.md` 部署说明包含 `docs/DEPLOY-DOCKER.md` 链接与快速开始命令；新增 `tests/docker.test.ts` 静态校验上述文件契约且不访问 Docker daemon 或外网；`npm run typecheck`、`npm run build`、`npm test` 全部通过，应用运行时源码与既有 API/视图行为不发生变更。

# 约束与不变量

- 安全基线不变：应用无登录鉴权，Host/Origin 只接受 localhost/127.0.0.1/::1；Docker 部署只能把端口发布到宿主机回环地址 127.0.0.1，禁止默认发布到 0.0.0.0 或使用 `network_mode: host`；远程访问必须经 SSH 隧道或带认证/访问控制的反向代理。
- 容器不以 root 运行；运行时镜像不包含 `.env`、`accounts.json`、`channels.json`、数据库文件或开发依赖；数据目录 `/data` 与非 root 用户权限匹配（UID 1000）。
- 不修改现有应用运行时源码与既有 `npm run build` / `npm test` 行为；现有 `docs/DEPLOY.md`、`docs/DEPLOY-BAOTA.md` 保持原样。
- 构建所需依赖与 Node 版本保持一致：镜像基于 Node 22（与应用要求一致），`better-sqlite3` 在构建阶段可编译/安装，运行时仅依赖生产依赖。
- 不访问真实外网与真实仓库/镜像仓库；静态测试只读取仓库文件。

# 决策

- **D1 镜像形态**：多阶段构建，`node:22-bookworm-slim` 作为构建与运行基础镜像；构建阶段安装 `python3 make g++` 作为 `better-sqlite3` 预编译失败时的兜底，构建后 `npm prune --omit=dev`；运行阶段只保留 `package.json`、`node_modules`、`dist/`，使用基础镜像内置 `node` 用户（UID/GID 1000）。
- **D2 容器监听与宿主机发布**：容器内必须监听 `0.0.0.0:4310` 才能通过端口映射访问；宿主机侧 Compose 端口严格绑定 `127.0.0.1:${OCW_PUBLISH_PORT:-4310}:4310`，既保留现有本机访问/SSH 隧道模型，又不扩大暴露面。
- **D3 数据持久化**：Compose 默认使用命名卷 `ocw-data` 挂载 `/data`（项目名 `opencode-workbench`，实际卷名 `opencode-workbench_ocw-data`），避免 Linux 绑定挂载的属主权限问题；文档同时说明绑定挂载 `./data:/data` 的权限要求和备份/恢复方法。
- **D4 配置方式**：提供 `.env.example` 作为 Compose `.env` 模板，支持 `OCW_CONSOLE_ACCOUNTS` / `OCW_CONSOLE_API_KEY` / `OCW_CONSOLE_API_KEYS` 环境变量账号与 `OCW_PUBLISH_PORT`；推荐首次部署后经 SSH 隧道在 Web 账号页添加账号（保存在数据卷 `accounts.json`）。
- **D5 测试策略**：当前开发环境没有可用的 Docker CLI/daemon，无法在本地执行真实 `docker build`/`docker compose up`；以 `tests/docker.test.ts` 静态校验部署产物契约，并在文档中给出在有 Docker 的机器上验证的命令，不伪造构建结果。

# 验证要求

- 执行 `npm run typecheck`、`npm run build`、`npm test`，全部通过；其中 `tests/docker.test.ts` 覆盖 Dockerfile、`compose.yaml`、`.env.example`、`.dockerignore`、`.gitignore` 与部署文档契约；现有测试全部保持通过。
- 核对 `docs/DEPLOY.md`、`docs/DEPLOY-BAOTA.md` 未被修改；核对应用运行时源码 `src/` 无改动。
- 本机无 Docker CLI/daemon，真实镜像构建与容器运行验证步骤写入 `docs/DEPLOY-DOCKER.md`，由部署者在具备 Docker 的主机执行。
