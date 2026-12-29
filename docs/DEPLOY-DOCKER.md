# 使用 Docker / Docker Compose 部署 OpenCode Workbench

适用环境：Linux / macOS / Windows 上安装 Docker Engine（或 Docker Desktop）与 Docker Compose v2 的主机。本文按「单机 + 单容器 + Compose + 宿主机默认发布端口 + 登录鉴权」的方式编写。

> 核心安全模型：本工具**内置登录鉴权**。服务默认监听 `0.0.0.0:4310`，Compose 默认把端口发布到宿主机 `0.0.0.0:4310`，可直接通过 `http://服务器IP:4310` 远程访问；**首次打开页面会引导创建管理员用户名和密码**（创建前任何可访问服务的人都可以完成初始化，请部署后立即创建），之后页面、REST API 与 SSE 均需登录。公网或不可信网络访问建议放在 HTTPS 反向代理（Nginx/Caddy）之后；如只需本机访问，可把 `OCW_PUBLISH_HOST` 设为 `127.0.0.1`（或改用 SSH 隧道 / 反向代理）。不要使用 `network_mode: host`。

---

## 1. 部署架构

```text
浏览器 / 运维终端
   │  远程直连 http://服务器IP:4310 或 HTTPS + 反向代理（推荐公网）
   ▼
宿主机 0.0.0.0:4310（Compose 端口映射，默认所有网卡）
   │  端口转发
   ▼
Docker 容器 opencode-workbench（Node.js 22，非 root 用户 node，UID 1000）
   ├─ 容器内监听 0.0.0.0:4310
   ├─ Web 静态页面（/app/dist/web）
   ├─ REST API + SSE（/api/*，除公开接口外需登录会话）
   ├─ 数据卷 ocw-data 挂载 /data
   │    ├─ workbench.db（SQLite，含运行时 -wal / -shm）
   │    ├─ auth.json（0600，管理员用户名与 scrypt 密码哈希、会话签名密钥）
   │    ├─ accounts.json（0600，Web 添加的账号 key）
   │    └─ channels.json（0600，SMTP 密码 / 企业微信 webhook）
   └─ 出站 HTTPS / SMTP
        ├─ opencode.ai（Console / Go API）
        ├─ SMTP 服务器（通知邮箱渠道）
        └─ qyapi.weixin.qq.com（企业微信机器人）
```

- 镜像采用多阶段构建：构建阶段安装全部依赖、执行 `npm ci && npm run build` 生成 `dist/cli.mjs` 与 `dist/web/`，再 `npm prune --omit=dev`；运行阶段只保留 `package.json`、生产 `node_modules` 与 `dist/`。
- 容器内运行用户为 `node`（UID/GID 1000），不包含源码、测试、文档、`.env`、账号或数据库等敏感文件。
- 所有状态都在数据卷 `/data` 中，重新构建或升级镜像不会丢失数据。

---

## 2. 前置要求

| 项目 | 要求 |
|---|---|
| Docker Engine | 24 及以上（或 Docker Desktop 最新稳定版） |
| Docker Compose | v2（使用 `docker compose` 命令，`docker compose version` 确认） |
| 操作系统 | Linux x64/arm64、macOS、Windows（WSL2 / Docker Desktop） |
| 资源 | 1 vCPU / 512 MB 起，推荐 1 GB 内存 |
| 磁盘 | 镜像与构建缓存约 1 GB；数据卷随保留策略增长（通常 < 500 MB） |
| 出站网络 | 构建时需访问 npm registry；运行时需访问 `https://opencode.ai`（443），使用通知时还需 SMTP（587/465）与 `https://qyapi.weixin.qq.com`（443） |
| 入站端口 | `4310`（远程直连）或 `443`（HTTPS 反向代理）；仅本机访问可设 `OCW_PUBLISH_HOST=127.0.0.1` |

> 构建阶段会自动安装 `python3`、`make`、`g++`，用于在 `better-sqlite3` 预编译包不可用时从源码编译。

---

## 3. 快速开始

### 3.1 获取代码

```bash
git clone <仓库地址> opencode-workbench
cd opencode-workbench
```

### 3.2 准备环境变量文件

```bash
cp .env.example .env
chmod 600 .env
```

`.env` 用于两类配置：

- 容器环境变量：通过 `.env` 传给容器（`OCW_CONSOLE_ACCOUNTS`、`OCW_CONSOLE_API_KEY`、`OCW_CONSOLE_API_KEYS` 等）；
- Compose 变量插值：`OCW_PUBLISH_HOST` 控制宿主机发布地址（默认 `0.0.0.0`，支持远程访问；设为 `127.0.0.1` 仅本机），`OCW_PUBLISH_PORT` 控制发布端口（默认 `4310`）。

`.env` 已被 `.gitignore` 忽略，**不要提交到版本库**。全部保持注释也可正常启动，之后通过 Web 页面添加账号（见第 4 节）。

### 3.3 构建并启动

```bash
docker compose up -d --build
```

首次构建需拉取 `node:22-bookworm-slim` 并安装依赖，耗时数分钟属正常。启动后检查：

```bash
docker compose ps
docker compose logs --tail=50 opencode-workbench
curl -s http://127.0.0.1:4310/api/health
```

- `docker compose ps` 中服务状态应为 `running`，稍后 `healthy`（镜像内置健康检查，`start-period` 60 秒）。
- `/api/health` 返回包含 `"ok":true` 的 JSON；未登录时只返回 `{ok, version, now}`，登录后包含账号数、adapter 健康、轮询器状态等完整摘要。
- 若 `accounts.withWorkspace` 小于 `total`，说明 key 校验失败；用 `docker compose logs` 与第 8.2 节容器内 CLI 查看具体错误。

本机浏览器访问 <http://127.0.0.1:4310>，远程浏览器访问 `http://服务器IP:4310`。首次访问会进入「创建管理员」页面，填写管理员用户名和密码后自动登录；之后所有页面和接口都需要登录。

---

## 4. 账号配置

Console API key 模式支持两种配置方式，可只选其一或组合使用。

### 4.1 Web 页面添加（推荐）

先打开工作台（`http://服务器IP:4310` 或本机 `http://127.0.0.1:4310`）完成首次管理员创建并登录，然后进入「账号」页填写账号名称与只读 Console API key（`oc_sk_...`，建议使用 Console 的 **Read only** 预设 key）。账号保存在数据卷中的 `/data/accounts.json`（程序自动设为 0600），容器重启或升级后仍然存在。

### 4.2 环境变量提供（不落盘、界面只读）

编辑 `.env`：

```bash
# 多个带名称的只读 key（JSON 数组；整行用单引号包住）
OCW_CONSOLE_ACCOUNTS='[{"name":"主力账号","apiKey":"oc_sk_xxx"},{"name":"备用账号","apiKey":"oc_sk_yyy"}]'

# 或单个 key
# OCW_CONSOLE_API_KEY=oc_sk_xxx

# 或多个无名称 key（逗号分隔，名称回退为工作区名）
# OCW_CONSOLE_API_KEYS=oc_sk_aaa,oc_sk_bbb
```

修改 `.env` 后执行 `docker compose up -d` 重新创建容器使其生效。环境变量账号只存在于容器内存，不写入 `accounts.json`，在 Web 界面中显示为「环境变量（只读）」，不能改名或删除；同一 key 同时在文件和环境变量中时以文件为准。

---

## 5. 访问方式

服务默认监听 `0.0.0.0:4310`、Compose 默认发布到宿主机 `0.0.0.0:4310`，并且内置登录鉴权。首次访问（尚无管理员）会引导创建管理员用户名和密码；创建完成后登录页是唯一入口，页面、API 与 SSE 均受登录会话保护。

### 5.1 直接远程访问（默认）

1. 确保云服务器安全组 / 主机防火墙允许访问 4310（仅在你需要远程直连时放行）。
2. 浏览器打开 `http://服务器IP:4310`，首次访问进入「创建管理员」页面，设置管理员用户名和密码并自动登录。
3. 在「账号」页添加只读 Console API key（或通过 `.env` 环境变量提供）；之后所有页面与 API 均需登录。

> 直接 HTTP 访问时密码与 Cookie 走明文网络，仅建议在可信内网/临时验证使用；公网或不可信网络请使用 5.2 的 HTTPS 反向代理。

### 5.2 HTTPS 反向代理（公网推荐）

Nginx/Caddy 只需正常反向代理并保留原始 `Host`（默认行为即可），**不需要**再把 Host 改写为 `127.0.0.1` 或删除 `Origin`（应用会校验 `Origin` 与请求 Host 同源）。同时关闭缓冲以支持 SSE，并建议保留 HTTPS 与额外的访问保护（Basic Auth / IP 白名单 / VPN）。

Nginx 示例：

```nginx
server {
    listen 443 ssl;
    server_name ocw.example.com;

    ssl_certificate     /etc/letsencrypt/live/ocw.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/ocw.example.com/privkey.pem;

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:4310;
        proxy_http_version 1.1;

        # 保留浏览器原始 Host，使 Origin 同源校验通过
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        # SSE（/api/events）长连接：关闭缓冲并放宽超时
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```

Caddy 示例：

```caddy
ocw.example.com {
    reverse_proxy 127.0.0.1:4310 {
        flush_interval -1
    }
}
```

注意：

- 反向代理必须代理在**根路径**（`/`），不支持子路径（如 `/ocw/`）。
- 应用要求 `Origin` 的 host 与请求 `Host` 一致；代理需保留原始 Host（Nginx `proxy_set_header Host $host;`，Caddy 默认保留）。若代理改写了 Host 却不改 Origin，写接口会返回 `403 forbidden origin`。
- 代理端口应指向宿主机 `127.0.0.1:${OCW_PUBLISH_PORT}`；此时可在 `.env` 设置 `OCW_PUBLISH_HOST=127.0.0.1`，只允许本机代理访问 4310。
- 代理需传递 `X-Forwarded-Proto: https`（Nginx 示例已配置），应用会据此为会话 Cookie 加上 `Secure` 属性。

### 5.3 仅本机访问 / SSH 隧道

如果不想暴露任何远程端口，可在 `.env` 设置：

```bash
OCW_PUBLISH_HOST=127.0.0.1
```

然后 `docker compose up -d`，端口只在宿主机 `127.0.0.1:4310` 监听。远程通过 SSH 隧道访问：

```bash
ssh -N -o ServerAliveInterval=30 -L 4310:127.0.0.1:4310 user@your-server
```

保持终端不断开，然后在本地浏览器访问：<http://127.0.0.1:4310>（首次访问同样会引导创建管理员）。

- 若本地 4310 已被占用，可换本地端口：`ssh -N -L 14310:127.0.0.1:4310 user@your-server`，访问 <http://127.0.0.1:14310>。
- 如果宿主机使用自定义 `OCW_PUBLISH_PORT`，把命令中的目标端口同步改为该值。

### 5.4 安全提醒

- 首次打开创建管理员的人将获得工作台全部权限：请部署后**立即**打开页面完成初始化，避免被他人抢先创建。若已暴露且需要重置，执行 `docker compose exec opencode-workbench node dist/cli.mjs reset-auth --data-dir /data` 后重启容器。
- 公网/不可信网络访问必须叠加 HTTPS；直连 HTTP 仅建议可信内网使用。
- 不要在远程访问场景使用 `network_mode: host`；不要修改容器内 `OCW_HOST=127.0.0.1`（会导致端口映射无法访问容器）。
- 登录凭据保存在 `/data/auth.json`（0600），包含 scrypt 密码哈希与会话签名密钥，随数据卷一起备份并妥善保管。

---

## 6. 环境变量

Compose 通过 `.env`（`env_file: .env`）向容器传递环境变量，同时用于 Compose 变量插值。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OCW_DATA_DIR` | `/data` | 数据目录（容器内固定）；包含 `workbench.db`、`auth.json`、`accounts.json`、`channels.json` |
| `OCW_HOST` | `0.0.0.0` | 容器内监听地址（`compose.yaml` 固定）；不要改为 `127.0.0.1` |
| `OCW_PORT` | `4310` | 容器内监听端口（`compose.yaml` 固定为 4310） |
| `OCW_PUBLISH_HOST` | `0.0.0.0` | 宿主机发布地址（Compose 变量插值）；设为 `127.0.0.1` 则仅本机访问 |
| `OCW_PUBLISH_PORT` | `4310` | 宿主机发布端口（Compose 变量插值，例如改成 `14310` 对应 `<OCW_PUBLISH_HOST>:14310`） |
| `OCW_CONSOLE_ACCOUNTS` | 无 | 多个带名称只读 key：JSON 数组 `[{name,apiKey}]` 或每行 `name=apiKey`（不落盘） |
| `OCW_CONSOLE_API_KEY` | 无 | 单个只读 Console API key（不落盘） |
| `OCW_CONSOLE_API_KEYS` | 无 | 多个只读 key（逗号/换行分隔或 JSON 字符串数组；名称回退工作区名） |
| `OCW_CONSOLE_BASE_URL` | `https://opencode.ai/console` | Console API 基地址（一般无需修改） |
| `OCW_GO_BASE_URL` | `https://opencode.ai` | Go 用量接口基地址（一般无需修改） |

轮询间隔（默认 45 秒，5–600 秒）、通知总开关、调试原始响应开关在 Web「设置」页 / `GET|PUT /api/settings` 修改；通知渠道（SMTP / 企业微信）在 Web「通知渠道」页配置并保存在数据卷 `channels.json`。

修改 `.env` 后执行 `docker compose up -d` 使容器环境变量更新；修改 `OCW_PUBLISH_HOST` 或 `OCW_PUBLISH_PORT` 后同样执行该命令并改用新地址/端口访问或转发。

---

## 7. 数据持久化、备份与恢复

### 7.1 数据卷

`compose.yaml` 顶部项目名为 `opencode-workbench`，默认数据卷名为 `opencode-workbench_ocw-data`，挂载到容器 `/data`：

- `workbench.db` 及运行时 `workbench.db-wal`、`workbench.db-shm`（SQLite WAL 模式）；
- `auth.json`（管理员用户名、scrypt 密码哈希、会话签名密钥，0600）；
- `accounts.json`（Web 添加的账号 key，0600）；
- `channels.json`（SMTP 密码、企业微信 webhook，0600）。

容器重启、`docker compose down`（不带 `-v`）或升级镜像后数据保留；**`docker compose down -v` 会删除数据卷及全部数据，请勿在未备份时执行**。

### 7.2 可选：改用宿主机绑定挂载

如果不使用命名卷而想把数据直接放在宿主机目录 `./data`，把 `compose.yaml` 中的 `ocw-data:/data` 改为 `./data:/data` 并删除顶部 `volumes` 段中的 `ocw-data`，同时确保宿主机目录对容器内 UID 1000 可写：

```bash
mkdir -p data
sudo chown 1000:1000 data
chmod 700 data
docker compose up -d
```

否则容器会报 `EACCES` / `SQLITE_CANTOPEN`。重新改回命名卷前请先备份 `./data`。

### 7.3 备份

先停止服务再打包数据卷，保证 SQLite 一致性（包含 WAL 数据）：

```bash
cd /path/to/opencode-workbench
docker compose stop
mkdir -p backups && chmod 700 backups
docker run --rm \
  -v opencode-workbench_ocw-data:/data:ro \
  -v "$PWD/backups:/backup" \
  node:22-bookworm-slim \
  tar -czf "/backup/ocw-$(date +%F-%H%M).tar.gz" -C /data .
chmod 600 backups/ocw-*.tar.gz
docker compose start
```

- 备份文件包含登录凭据哈希/会话密钥、API key、SMTP 密码、企业微信 webhook，属于机密数据：`backups/` 权限 700、压缩包权限 600，异地保存前请先加密（如 `gpg`/`age`）。
- 可按需把备份命令加入主机 cron 或计划任务，并保留最近 N 份。

### 7.4 恢复

将备份文件名替换为实际文件（`ocw-YYYY-MM-DD-HHMM.tar.gz`），先停止服务再恢复：

```bash
cd /path/to/opencode-workbench
docker compose stop
docker run --rm \
  -v opencode-workbench_ocw-data:/data \
  -v "$PWD/backups:/backup:ro" \
  node:22-bookworm-slim \
  sh -c 'find /data -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -xzf /backup/ocw-YYYY-MM-DD-HHMM.tar.gz -C /data && chown -R 1000:1000 /data && chmod 700 /data'
docker compose start
curl -s http://127.0.0.1:4310/api/health
```

### 7.5 迁移到另一台服务器

在旧服务器按 7.3 备份 → 把压缩包与项目代码复制到新服务器 → 在新服务器 `docker compose up -d --build` 初始化数据卷后按 7.4 恢复 → 确认 `/api/health` 正常后停用旧服务器。

---

## 8. 日常运维

### 8.1 日志与状态

```bash
docker compose ps
docker compose logs -f --tail=100 opencode-workbench
docker inspect --format '{{.State.Health.Status}}' opencode-workbench
curl -s http://127.0.0.1:4310/api/health
```

日志只包含轮询/错误摘要，不包含 API key、登录密码/哈希、SMTP 密码或 webhook 密钥。

### 8.2 容器内 CLI 检查

```bash
# 账号与最新额度摘要
docker compose exec opencode-workbench node dist/cli.mjs status --data-dir /data

# 终端轮询视图（--once 只打印一次）
docker compose exec opencode-workbench node dist/cli.mjs watch --once --data-dir /data

# 导出账号、最新快照与 7 天官方用量（JSON / CSV，输出到标准输出）
docker compose exec opencode-workbench node dist/cli.mjs export --format json --data-dir /data > ocw-export.json

# 清除登录凭据（服务启动后重新进入创建管理员流程）
docker compose exec opencode-workbench node dist/cli.mjs reset-auth --data-dir /data
```

若账号通过 `.env` 环境变量提供，`docker compose exec` 会自动继承容器环境变量。`reset-auth` 执行后建议 `docker compose restart`，再打开页面重新创建管理员。

### 8.3 升级

```bash
cd /path/to/opencode-workbench
# 建议先按 7.3 备份
git pull
docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:4310/api/health
```

- 数据卷 `opencode-workbench_ocw-data` 不受升级影响，`.env` 与反向代理配置无需改动。
- 可选清理旧镜像：`docker image prune -f`。
- 若新版本异常，可切回旧版代码重新 `docker compose up -d --build`，或按 7.4 恢复数据备份。

### 8.4 停止、重启与卸载

```bash
docker compose restart                 # 重启容器，保留数据卷
docker compose stop                    # 停止容器，保留数据卷
docker compose down                    # 删除容器和网络，保留数据卷
docker compose down -v                 # 删除容器、网络和数据卷（会清空全部数据，慎用）
```

---

## 9. 故障排查

| 现象 | 可能原因与处理 |
|---|---|
| 直接访问 `http://服务器IP:4310` 超时/拒绝 | 检查云安全组/主机防火墙是否放行 4310；确认 `docker compose ps` 端口映射为 `0.0.0.0:4310->4310/tcp`（若设置了 `OCW_PUBLISH_HOST=127.0.0.1`，则只能通过 SSH 隧道或本机代理访问）。 |
| 访问时提示需要登录 / 接口返回 401 | 正常：除公开的 `/api/health`、登录/初始化接口与静态登录页外，所有 API/SSE 需登录。首次访问请完成「创建管理员」，之后在登录页登录。 |
| 页面一直是「创建管理员」或提示已完成初始化 | 数据目录 `auth.json` 是否存在决定初始化状态。忘记密码可执行 `docker compose exec opencode-workbench node dist/cli.mjs reset-auth --data-dir /data` 后重启容器重新创建管理员。 |
| 写接口返回 `{"error":"forbidden origin"}` | 反向代理改写了 Host 但未保持 Origin 同源。让代理保留浏览器原始 `Host`（Nginx `proxy_set_header Host $host;`，Caddy 默认保留），不要手工清空/改写 Origin。 |
| 反向代理后 Cookie 无法保存/退出登录异常 | 确认代理传递 `X-Forwarded-Proto: https` 且浏览器地址为 HTTPS；会话 Cookie 依赖同源访问，代理需代理在根路径 `/`。 |
| 域名 502 Bad Gateway | 容器未运行、端口不一致或健康检查失败。查看 `docker compose ps`、`docker compose logs`，确认宿主机发布端口与代理上游一致。 |
| 页面能打开但数据不刷新 / SSE 断开 | 反向代理未关闭缓冲或未登录。确认 `proxy_buffering off;`、`proxy_cache off;`、`proxy_read_timeout 3600s;`、`proxy_http_version 1.1;`、`proxy_set_header Connection "";`，并确认已登录。 |
| 启动报 `EACCES` / `SQLITE_CANTOPEN` | 使用了绑定挂载但宿主机目录属主不是 UID 1000。执行 `chown 1000:1000 data && chmod 700 data`，或改回命名卷 `ocw-data:/data`。 |
| `docker compose up` 报找不到 `.env` | 未执行 `cp .env.example .env`；先复制模板再启动。 |
| 构建 `better-sqlite3` 失败 | 构建阶段已安装 `python3 make g++`；检查构建主机网络/npm registry/代理配置，重试 `docker compose build --no-cache`。 |
| 容器状态 `unhealthy` | 查看 `docker compose logs opencode-workbench`；在容器内自检：`docker compose exec opencode-workbench node -e "fetch('http://127.0.0.1:4310/api/health').then(r=>console.log(r.status))"`（公开精简健康接口无需登录）。启动后 60 秒内为 `starting` 属正常。 |
| 登录后 `accounts.total` 为 0 | `.env` 未加载或格式错误。确认 `.env` 存在、`OCW_CONSOLE_ACCOUNTS` 用单引号包住整行 JSON、修改后执行 `docker compose up -d`；或改用 Web 账号页添加。不要用 `docker compose config` 排查含密钥的 `.env`（它会输出完整值）。 |
| 账号校验失败 / `withWorkspace` 小于 `total` | key 无效、已过期、非 `oc_sk_` 只读 key，或容器无法访问 `https://opencode.ai`。查看 `docker compose logs` 与容器内 `status`；在容器内测试连通性：`docker compose exec opencode-workbench node -e "fetch('https://opencode.ai/console/api/v2/me').then(r=>console.log(r.status))"`（未带鉴权通常为 401）。 |
| 页面 404 / 提示 Web UI not built | 镜像构建不完整（`dist/web` 缺失）。重新执行 `docker compose build --no-cache && docker compose up -d`；不要把宿主机目录挂载覆盖 `/app`。 |
| 端口 4310 被占用 | 在 `.env` 中设置 `OCW_PUBLISH_PORT=14310`，执行 `docker compose up -d`，改用新端口访问并同步修改反向代理/SSH 隧道目标端口。 |
| `docker compose stop` 等待较久 | 有浏览器 SSE 长连接时进程会等待连接关闭，最多到 `stop_grace_period: 20s` 后被终止；SQLite WAL 保证数据安全。 |
| 升级后报 `NODE_MODULE_VERSION` 不匹配 | 基础镜像或依赖缓存与 Node 版本不一致。执行 `docker compose build --no-cache` 重建镜像。 |
| 通知测试失败 | 检查容器出站网络：SMTP 587/465（很多云主机封 25）、`qyapi.weixin.qq.com` 是否可达；检查用户名/密码、`from`、`to` 与 webhook URL；错误文本已脱敏，可在通知渠道页和投递记录中查看。 |

---

## 10. 安全清单

- [ ] 部署后已立即打开页面创建管理员用户名和密码；密码足够强，不与其他服务共用。
- [ ] 公网访问已配置 HTTPS 反向代理（保留原始 Host / Origin 同源、`X-Forwarded-Proto: https`），SSE 已关闭缓冲；或通过 `OCW_PUBLISH_HOST=127.0.0.1` + SSH 隧道限制访问。
- [ ] 仅可信内网或临时验证才使用直接 HTTP 远程访问；未使用 `network_mode: host`。
- [ ] `.env` 权限为 `600` 且不纳入版本控制；备份文件按机密数据管理（目录 700、文件 600，必要时加密）。
- [ ] 使用 OpenCode Console 的 **Read only**（或最小权限）API key，不使用具备推理/写入权限的 key。
- [ ] 容器以非 root 用户 `node`（UID 1000）运行；数据卷或绑定挂载目录仅该用户可读写（`/data` 权限 700，`auth.json`/`accounts.json`/`channels.json` 0600）。
- [ ] 定期备份数据卷并按需升级镜像（`git pull && docker compose up -d --build`），关注 `docker compose logs` 中的持续报错。
- [ ] 不在命令行历史、脚本或聊天记录中明文传递 key/密码；`.env`、`auth.json`、`accounts.json`、`channels.json` 不提交到版本库。
