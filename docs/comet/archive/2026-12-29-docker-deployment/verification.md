---
generated_from_state_version: 8
---

# 验证

## 当前结果

- 结果: **已归档**
- 验证情况: **已完成检查，验证结果已确认**
- 目标周期: 1
- 迭代: 1
- 验证器尝试次数: 1
- 完成时间: 2026-12-29T12:50:56.861Z
- 摘要: 独立核对 Dockerfile、compose.yaml、.dockerignore、.env.example、.gitignore、README.md、docs/DEPLOY-DOCKER.md、tests/docker.test.ts 及运行时/既有文档后，A1–A5 全部满足静态验收契约；运行时 typecheck/build/test 已通过，src/ 与既有部署文档未改动。未发现阻断项，判定通过；仅保留无 Docker 环境未做真实构建等风险说明。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | **镜像构建契约**：`Dockerfile` 存在且为多阶段构建，构建阶段基于 `node:22-bookworm-slim` 安装依赖、执行 `npm run build` 并裁剪为生产依赖；运行阶段仅复制 `package.json`、生产 `node_modules` 与 `dist/`，设置 `OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`，以非 root `node` 用户运行，声明 `VOLUME ["/data"]`、`EXPOSE 4310`，`HEALTHCHECK` 通过 Node `fetch` 请求 `http://127.0.0.1:<OCW_PORT>/api/health` 判断健康，`CMD` 为 `node dist/cli.mjs serve`；不复制数据目录、`accounts.json`、`channels.json` 或 `.env` 到镜像。 | Dockerfile 为多阶段构建：builder 阶段 FROM node:22-bookworm-slim，安装 python3/make/g++，执行 npm ci、npm run build、npm prune --omit=dev；runtime 阶段同为 node:22-bookworm-slim，仅 COPY package.json、node_modules、dist 到 /app，不复制 .env/accounts.json/channels.json/workbench.db 或 data（其余文件已由 .dockerignore 在构建上下文排除），设置 NODE_ENV=production、OCW_DATA_DIR=/data、OCW_HOST=0.0.0.0、OCW_PORT=4310，创建并 chown node:node、chmod 700 /data，USER node，VOLUME ["/data"]、EXPOSE 4310，HEALTHCHECK 用 node fetch 请求 http://127.0.0.1:<OCW_PORT>/api/health 并按 r.ok 退出码判定，CMD ["node", "dist/cli.mjs", "serve"]。tests/docker.test.ts 对应静态断言覆盖上述契约。 |
| A2 | passed | brief.md | **Compose 一键部署与安全默认**：`compose.yaml` 定义单一 `opencode-workbench` 服务，`build: .`、`image: opencode-workbench:latest`、`restart: unless-stopped`、`init: true`、`env_file: .env`，环境变量固定 `OCW_DATA_DIR=/data`、`OCW_HOST=0.0.0.0`、`OCW_PORT=4310`；端口仅发布为 `127.0.0.1:${OCW_PUBLISH_PORT:-4310}:4310`（不含 `0.0.0.0:` 发布，不使用 `network_mode: host`）；命名卷 `ocw-data:/data`；配置 `cap_drop: [ALL]`、`no-new-privileges:true` 与 `stop_grace_period: 20s`；`.env.example` 提供可选账号环境变量与 `OCW_PUBLISH_PORT` 注释示例且不含真实密钥；`.dockerignore` 排除 `node_modules`、`dist`、`.git`、`.comet`、`.env*`、`docs`、`tests`、`accounts.json`、`channels.json`、`workbench.db*`、`data/`，`.gitignore` 忽略 `.env` 与 `data/`。 | compose.yaml 顶层 name: opencode-workbench，仅定义单一 opencode-workbench 服务，build.context=. 且 dockerfile=Dockerfile、image: opencode-workbench:latest、restart: unless-stopped、init: true、env_file: .env；environment 固定 OCW_DATA_DIR=/data、OCW_HOST=0.0.0.0、OCW_PORT=4310；ports 仅 "127.0.0.1:${OCW_PUBLISH_PORT:-4310}:4310"，无 0.0.0.0: 发布、无 network_mode: host；命名卷 ocw-data:/data；cap_drop: [ALL]、no-new-privileges:true、stop_grace_period: 20s。.env.example 全部为注释示例（OCW_CONSOLE_ACCOUNTS/OCW_CONSOLE_API_KEY/OCW_CONSOLE_API_KEYS/OCW_PUBLISH_PORT），仅 oc_sk_xxx 占位符无真实密钥。.dockerignore 排除 node_modules、dist、.git、.comet、.agents/.codex/.dsh/.workbuddy/.zcode、.env 与 .env.*、docs、tests、accounts.json、channels.json、workbench.db 与 workbench.db-*、data 等；.gitignore 已忽略 .env、data/、backups/。 |
| A3 | passed | brief.md | **数据持久化与容器运维**：文档说明数据卷 `opencode-workbench_ocw-data` 挂载到 `/data`，保存 `workbench.db`（含 WAL）、`accounts.json`、`channels.json`，容器以 UID 1000 的 `node` 用户运行、数据目录权限 700；提供停止服务后的数据卷备份与恢复命令（保留最近备份、权限 600）；说明 Web 页面与环境变量两种账号配置方式（环境变量账号在界面只读、不写入 `accounts.json`）、绑定挂载 `./data:/data` 时的 `chown 1000:1000` 与 `chmod 700` 要求、`docker compose logs`、容器内 `node dist/cli.mjs status/watch/export --data-dir /data` 检查命令、`docker compose up -d --build` 升级流程（数据卷保留）。 | docs/DEPLOY-DOCKER.md 第 7 节说明默认数据卷名 opencode-workbench_ocw-data 挂载到 /data，保存 workbench.db（含 -wal/-shm）、accounts.json（0600）、channels.json（0600），并说明容器以 UID 1000 的 node 用户运行、/data 权限 700；7.3/7.4 提供先 docker compose stop 的临时容器 tar 备份命令（时间戳备份文件、backups 700、chmod 600、提及 cron 并保留最近 N 份）与恢复命令（清空卷、解压、chown 1000:1000、chmod 700）；第 4 节说明 Web 页面写入 /data/accounts.json 与环境变量两种账号方式（环境变量账号不落盘、界面只读、不可改名删除）；7.2 说明绑定挂载 ./data:/data 需 mkdir、chown 1000:1000、chmod 700；8.1/8.2 给出 docker compose logs、status/watch --once/export --format json --data-dir /data 命令；8.3 给出 git pull 后 docker compose up -d --build 升级流程并说明数据卷保留。 |
| A4 | passed | brief.md | **访问控制与远程访问**：`compose.yaml` 与文档保持「宿主机仅监听 127.0.0.1」约束，明确禁止将端口发布改为 `0.0.0.0` 或使用 `network_mode: host`；文档给出 SSH 隧道命令（`ssh -N -L 4310:127.0.0.1:4310 user@server`）；反向代理示例必须改写 `Host` 为 `127.0.0.1:4310`、删除 `Origin` 头（`proxy_set_header Origin "";`）、关闭代理缓冲并放宽 SSE 读超时，并展示 HTTPS/Basic Auth 与访问保护要求；现有 Host/Origin 校验与 `X-OCW-Confirm` 行为保持不变，`docs/DEPLOY.md` 与 `docs/DEPLOY-BAOTA.md` 内容不被修改。 | compose.yaml 端口固定绑定 127.0.0.1 并含禁止改 0.0.0.0 的注释；DEPLOY-DOCKER.md 第 5 节顶部与 5.3、第 9 节明确禁止端口改 0.0.0.0、禁止 network_mode: host、禁止防火墙放行 4310；5.1 给出 ssh -N -o ServerAliveInterval=30 -L 4310:127.0.0.1:4310 user@your-server（附自定义本地端口 14310 示例）；5.2 的 Nginx 示例含 proxy_set_header Host 127.0.0.1:4310、proxy_set_header Origin ""、proxy_buffering off、proxy_cache off、proxy_read_timeout 3600s，并配 ssl 与 auth_basic；Caddy 示例含 header_up Host 127.0.0.1:4310、header_up -Origin、flush_interval -1、basicauth；要求 HTTPS+Basic Auth/IP 白名单/VPN。src/server/app.ts 的 LOCAL_HOSTS Host/Origin 校验与 X-OCW-Confirm 校验未改动（git diff 对 src 为空）；docs/DEPLOY.md 与 docs/DEPLOY-BAOTA.md 的 mtime 为 20:32:36，早于本次变更创建/候选文件写入（20:42–20:45）且内容无 Docker 改动。 |
| A5 | passed | brief.md | **文档完整性与兼容性**：`docs/DEPLOY-DOCKER.md` 包含架构与安全前提、前置要求（Docker Engine + Compose v2）、快速开始、账号配置、访问方式、环境变量表、备份恢复、升级、容器内 CLI、故障排查表与安全清单；`README.md` 部署说明包含 `docs/DEPLOY-DOCKER.md` 链接与快速开始命令；新增 `tests/docker.test.ts` 静态校验上述文件契约且不访问 Docker daemon 或外网；`npm run typecheck`、`npm run build`、`npm test` 全部通过，应用运行时源码与既有 API/视图行为不发生变更。 | docs/DEPLOY-DOCKER.md 章节完整：1 部署架构与安全前提、2 前置要求（Docker Engine 24+/Compose v2）、3 快速开始（cp .env.example .env、docker compose up -d --build、健康检查）、4 账号配置、5 访问方式、6 环境变量表（含全部要求变量）、7 备份与恢复、8 升级与容器内 CLI（8.2/8.3）、9 故障排查表、10 安全清单；README.md 部署说明新增 docs/DEPLOY-DOCKER.md 链接与 Docker/Compose 快速开始命令并保留既有部署文档链接；tests/docker.test.ts 仅用 node:fs 与 path 静态读取仓库文件，未调用 child_process/Docker daemon/网络，覆盖 Dockerfile/Compose/忽略文件/.env.example/文档契约；提供的 Runtime 检查 typecheck、build、test 均 exit 0（当前 dist/cli.mjs 与 dist/web 已生成）；git status 显示 src/ 无任何修改，既有 API/视图行为与部署文档保持兼容。 |

## 检查

| 检查 | 命令 | 工作目录 | 状态 | 退出码 | 耗时 |
| --- | --- | --- | --- | ---: | ---: |
| npm run typecheck | run typecheck | . | passed | 0 | 3585 ms |
| npm run build | run build | . | passed | 0 | 3542 ms |
| npm test | test | . | passed | 0 | 7452 ms |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- typecheck: passed — npm run typecheck：tsc --noEmit 无错误
- build: passed — npm run build：vite 6.4.6 生成 dist/web/，esbuild 生成 dist/cli.mjs（external better-sqlite3/nodemailer）
- test: passed — npm test：9 个测试文件 / 56 项测试全部通过，含 tests/docker.test.ts 5 项
- docker-build: not-run — 本机无 Docker CLI/daemon（docker --version 不可用），未执行真实镜像构建与容器启动；验证命令已写入 docs/DEPLOY-DOCKER.md
- 已知限制: 当前开发环境没有可用的 Docker CLI/daemon，未实际执行 docker build / docker compose up；Dockerfile 与 compose.yaml 通过静态契约测试校验，真实构建与容器运行验证命令已写入 docs/DEPLOY-DOCKER.md，需在具备 Docker 的主机执行。
- 已知限制: 未做真实浏览器端到端测试；部署文档中的 SSH 隧道、反向代理与备份恢复命令为按现有应用行为与 Docker/Compose 规范编写的操作步骤。

## 阻塞项

_无。_

## 风险与跳过的工作

- 验证环境无 Docker CLI/daemon，未实际执行 docker build、docker compose up 或容器健康检查；A1/A2 的结论基于 Dockerfile/compose.yaml 静态契约与 tests/docker.test.ts 校验，真实构建仍需在具备 Docker 的主机确认（DEPLOY-DOCKER.md 已给出验证命令）。
- docs/DEPLOY.md 与 docs/DEPLOY-BAOTA.md 为未跟踪文件，缺少可对比的 git 基线；判定未修改依据为其 mtime（20:32:36）早于本次变更创建（20:37:19）与候选文件写入（20:42–20:45），且内容不含 Docker 相关新改动。
- README.md「安装与构建」中的测试数量说明仍为旧值（8 个文件 / 51 项测试），实际现为 9 个文件 / 56 项测试；属非验收项文案滞后，不影响 A5。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | pass | — | 独立核对 Dockerfile、compose.yaml、.dockerignore、.env.example、.gitignore、README.md、docs/DEPLOY-DOCKER.md、tests/docker.test.ts 及运行时/既有文档后，A1–A5 全部满足静态验收契约；运行时 typecheck/build/test 已通过，src/ 与既有部署文档未改动。未发现阻断项，判定通过；仅保留无 Docker 环境未做真实构建等风险说明。 | 2026-12-29T12:50:56.861Z |



## 结论

独立核对 Dockerfile、compose.yaml、.dockerignore、.env.example、.gitignore、README.md、docs/DEPLOY-DOCKER.md、tests/docker.test.ts 及运行时/既有文档后，A1–A5 全部满足静态验收契约；运行时 typecheck/build/test 已通过，src/ 与既有部署文档未改动。未发现阻断项，判定通过；仅保留无 Docker 环境未做真实构建等风险说明。
