# OpenCode Workbench Docker 部署完整规格

本规格描述 OpenCode Workbench 的 Docker / Docker Compose 部署支持：提供可重复构建的生产镜像、单机一键部署的 Compose 配置、环境变量模板与中文部署运维文档，并保持应用现有的本机回环访问与 Host/Origin 安全模型不变。部署产物位于仓库根目录与 `docs/` 下，不改变 `src/` 中的运行时行为与既有部署文档。

## Scenario: 镜像构建契约

Given 仓库根目录存在 `Dockerfile`
When 在具备 Docker 的主机执行镜像构建
Then `Dockerfile` 使用多阶段构建：构建阶段必须以 `node:22-bookworm-slim` 为基础镜像，安装构建依赖（包含 `python3`、`make`、`g++` 作为 `better-sqlite3` 编译兜底），执行 `npm ci`、`npm run build` 生成 `dist/cli.mjs` 与 `dist/web/`，并执行 `npm prune --omit=dev` 裁剪开发依赖；运行阶段同样基于 `node:22-bookworm-slim`，仅复制构建产出的 `package.json`、生产 `node_modules` 与 `dist/` 到 `/app`，不复制 `.env`、`accounts.json`、`channels.json`、`workbench.db` 或整个仓库源码；运行阶段设置环境变量 `NODE_ENV=production`、`OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`；创建 `/data` 目录并归属 `node` 用户，使用非 root 的 `USER node` 运行；声明 `VOLUME ["/data"]` 与 `EXPOSE 4310`；`HEALTHCHECK` 使用 Node 内置 `fetch` 请求 `http://127.0.0.1:<OCW_PORT>/api/health` 并在非 2xx 或请求异常时以非零码退出；默认命令为 `node dist/cli.mjs serve`；镜像入口可正常读取 `/app/package.json` 并定位 `/app/dist/web` 静态资源。
验收：A1

## Scenario: Compose 一键部署与安全默认

Given 仓库根目录存在 `compose.yaml`、`.env.example`、`.dockerignore` 与更新后的 `.gitignore`
When 部署者复制 `.env.example` 为 `.env` 后执行 `docker compose up -d --build`
Then `compose.yaml` 定义单一服务 `opencode-workbench`，使用 `build: .`、镜像标签 `opencode-workbench:latest`、`container_name: opencode-workbench`、`restart: unless-stopped`、`init: true`、`env_file: .env`；服务环境变量设置 `OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`；端口映射仅发布到宿主机回环地址 `127.0.0.1:${OCW_PUBLISH_PORT:-4310}:4310`，不包含 `0.0.0.0:` 发布规则且不使用 `network_mode: host`；命名卷 `ocw-data` 挂载到 `/data`，顶层项目名为 `opencode-workbench`（卷名为 `opencode-workbench_ocw-data`）；配置 `cap_drop: [ALL]`、`security_opt: [no-new-privileges:true]` 与 `stop_grace_period: 20s`；`.env.example` 以注释给出 `OCW_CONSOLE_ACCOUNTS`、`OCW_CONSOLE_API_KEY`、`OCW_CONSOLE_API_KEYS`、`OCW_PUBLISH_PORT` 示例且不包含真实密钥；`.dockerignore` 排除 `node_modules`、`dist`、`.git`、`.comet`、`.agents`、`.codex`、`.dsh`、`.workbuddy`、`.zcode`、`.env`/`.env.*`、`docs`、`tests`、`accounts.json`、`channels.json`、`workbench.db*`、`data/` 与日志文件；`.gitignore` 忽略 `.env` 与 `data/`。
验收：A2

## Scenario: 数据持久化与容器运维

Given Docker 部署已启动并生成数据卷 `opencode-workbench_ocw-data`
When 运行服务、通过 Web 或环境变量配置账号、备份数据、升级镜像或执行容器内 CLI
Then 数据卷挂载到容器 `/data`，保存 `workbench.db`（及运行时 `-wal`/`-shm`）、`accounts.json`、`channels.json`；容器内以 UID 1000 的 `node` 用户运行且 `/data` 权限为 700，新建的 `accounts.json` 与 `channels.json` 权限为 600；容器重启或 `docker compose down`（不带 `-v`）后重新 `up` 数据仍存在；文档说明 `docker compose down -v` 会删除数据卷并需谨慎；提供停止服务后通过临时容器打包数据卷的备份命令（备份文件权限 600、仅管理员可读）与对应恢复步骤；文档说明两种账号配置方式：通过 SSH 隧道在 Web 账号页添加（保存到数据卷 `accounts.json`）或通过 `.env` 设置环境变量账号（不落盘、Web 中显示为环境变量只读）；文档说明改用绑定挂载 `./data:/data` 时需 `mkdir -p data`、`chown 1000:1000 data`、`chmod 700 data`；文档给出 `docker compose logs -f`、`docker compose ps`、`curl -s http://127.0.0.1:4310/api/health`、`docker compose exec opencode-workbench node dist/cli.mjs status|watch --once|export --data-dir /data` 检查命令，以及 `git pull && docker compose up -d --build`（数据卷保留）的升级流程。
验收：A3

## Scenario: 访问控制与远程访问

Given Docker 部署默认只把容器 4310 发布到宿主机 `127.0.0.1`
When 部署者从远程或本机访问工作台
Then `compose.yaml` 与 `docs/DEPLOY-DOCKER.md` 保持宿主机仅监听 `127.0.0.1`，明确说明禁止把端口发布改为 `0.0.0.0`、禁止使用 `network_mode: host`、禁止在防火墙/安全组放行 4310；文档给出 SSH 隧道命令 `ssh -N -L 4310:127.0.0.1:4310 user@server`（含自定义本地端口与 `ServerAliveInterval` 示例）并在本机浏览器访问 `http://127.0.0.1:4310`；文档给出 Nginx 或 Caddy 反向代理示例，必须设置 `Host` 为 `127.0.0.1:4310`、删除/清空浏览器 `Origin` 头（如 `proxy_set_header Origin "";`）、关闭缓冲（`proxy_buffering off;`、`proxy_cache off;`）并放宽 SSE 读超时（如 `proxy_read_timeout 3600s;`），同时要求 HTTPS 与 Basic Auth/IP 白名单/VPN 保护；应用现有 Host/Origin 校验与写接口 `X-OCW-Confirm: true` 行为保持不变；`docs/DEPLOY.md` 与 `docs/DEPLOY-BAOTA.md` 未被修改。
验收：A4

## Scenario: 文档完整性与兼容性

Given 部署文档、README 与测试套件
When 阅读文档并运行项目检查
Then `docs/DEPLOY-DOCKER.md` 包含：部署架构与安全前提、前置要求（Docker Engine + Compose v2、出站网络）、快速开始（`cp .env.example .env`、`docker compose up -d --build`、健康检查）、账号配置、访问方式、环境变量表（`OCW_DATA_DIR`、`OCW_HOST`、`OCW_PORT`、`OCW_PUBLISH_PORT`、`OCW_CONSOLE_ACCOUNTS`、`OCW_CONSOLE_API_KEY`、`OCW_CONSOLE_API_KEYS`）、备份与恢复、升级、容器内 CLI、故障排查表与安全清单；`README.md` 部署说明包含 `docs/DEPLOY-DOCKER.md` 链接与 Docker Compose 快速开始命令；新增 `tests/docker.test.ts` 使用文件读取静态校验上述 Dockerfile、Compose、忽略文件、`.env.example` 与部署文档契约，不访问 Docker daemon 或外部网络；`npm run typecheck`、`npm run build`、`npm test` 全部通过；`src/` 应用运行时源码无变更，既有 API、页面视图、数据存储与部署方式保持兼容。
验收：A5
