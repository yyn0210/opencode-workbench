# 使用 Docker / Docker Compose 部署 OpenCode Workbench

适用环境：Linux / macOS / Windows 上安装 Docker Engine（或 Docker Desktop）与 Docker Compose v2 的主机。本文按「单机 + 单容器 + Compose + 宿主机回环端口 + SSH 隧道 / 反向代理」的方式编写。

> 核心安全前提：本工具**没有登录鉴权**，应用层只接受 `Host` / `Origin` 为 `localhost`、`127.0.0.1`、`::1` 的请求。Compose 默认只把容器端口发布到宿主机 `127.0.0.1:4310`，**禁止把端口映射改成 `0.0.0.0:4310:4310`，禁止使用 `network_mode: host`，也不要在防火墙/安全组放行 4310**。远程访问请使用第 5 节的 SSH 隧道或带认证的反向代理。

---

## 1. 部署架构

```text
浏览器 / 运维终端
   │  SSH 隧道（推荐）或 HTTPS + 认证的反向代理
   ▼
宿主机 127.0.0.1:4310（Compose 端口映射，仅回环）
   │  端口转发
   ▼
Docker 容器 opencode-workbench（Node.js 22，非 root 用户 node，UID 1000）
   ├─ 容器内监听 0.0.0.0:4310（容器网络需要；宿主机侧只发布到 127.0.0.1）
   ├─ Web 静态页面（/app/dist/web）
   ├─ REST API + SSE（/api/*）
   ├─ 数据卷 ocw-data 挂载 /data
   │    ├─ workbench.db（SQLite，含运行时 -wal / -shm）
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
| 入站端口 | 仅 SSH（22）用于管理/隧道；**不需要**开放 4310 |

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
- Compose 变量插值：`OCW_PUBLISH_PORT` 控制宿主机回环发布端口（默认 `4310`）。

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
- `/api/health` 返回包含 `"ok":true` 的 JSON；`accounts.total` 应等于配置的账号数（首次尚未添加账号时为 0）。
- 若 `accounts.withWorkspace` 小于 `total`，说明 key 校验失败；用 `docker compose logs` 与第 8.2 节容器内 CLI 查看具体错误。

本机浏览器访问 <http://127.0.0.1:4310>（或通过第 5 节远程访问）。

---

## 4. 账号配置

Console API key 模式支持两种配置方式，可只选其一或组合使用。

### 4.1 Web 页面添加（推荐）

先按第 5.1 节建立 SSH 隧道，打开 `http://127.0.0.1:4310`，进入「账号」页填写账号名称与只读 Console API key（`oc_sk_...`，建议使用 Console 的 **Read only** 预设 key）。账号保存在数据卷中的 `/data/accounts.json`（程序自动设为 0600），容器重启或升级后仍然存在。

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

应用只接受本机 Host/Origin，直接访问 `http://服务器IP:4310` 会超时/拒绝或返回 `403 forbidden host`。请选择下面任一方式。

### 5.1 SSH 隧道（推荐，最简单且无需额外软件）

```bash
ssh -N -o ServerAliveInterval=30 -L 4310:127.0.0.1:4310 user@your-server
```

保持终端不断开，然后在本地浏览器访问：<http://127.0.0.1:4310>。

- 若本地 4310 已被占用，可换本地端口：`ssh -N -L 14310:127.0.0.1:4310 user@your-server`，访问 <http://127.0.0.1:14310>。
- 如果宿主机使用自定义 `OCW_PUBLISH_PORT`，把命令中的目标端口同步改为该值。
- 访问控制与传输加密完全由 SSH 负责，浏览器看到的是本地回环地址，Host/Origin 校验与 SSE 均自然通过。

### 5.2 反向代理 + HTTPS + 认证

适合需要多人通过浏览器访问的场景。Nginx/Caddy 必须做两件事：**把 Host 改写为 `127.0.0.1:4310`**，并**删除浏览器带来的 Origin 头**；同时关闭缓冲以支持 SSE。还必须配置 HTTPS 与 Basic Auth（或公司 SSO / VPN 白名单）。

Nginx 示例：

```nginx
server {
    listen 443 ssl;
    server_name ocw.example.com;

    ssl_certificate     /etc/letsencrypt/live/ocw.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/ocw.example.com/privkey.pem;

    auth_basic           "OpenCode Workbench";
    auth_basic_user_file /etc/nginx/.htpasswd;

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:4310;
        proxy_http_version 1.1;

        # 关键：应用只接受本机 Host / Origin
        proxy_set_header Host 127.0.0.1:4310;
        proxy_set_header Origin "";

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
    basicauth {
        ocw-admin <bcrypt-hash>
    }
    reverse_proxy 127.0.0.1:4310 {
        header_up Host 127.0.0.1:4310
        header_up -Origin
        flush_interval -1
    }
}
```

注意：

- 反向代理必须代理在**根路径**（`/`），不支持子路径（如 `/ocw/`）。
- 未改写 Host 会返回 `403 forbidden host`；未删除 Origin 时写接口会返回 `403 forbidden origin`。
- 代理端口应指向宿主机 `127.0.0.1:${OCW_PUBLISH_PORT}`，不要将容器端口直接暴露到公网。

### 5.3 安全提醒

- **不要**把 `compose.yaml` 的端口映射改成 `"0.0.0.0:4310:4310"` 或 `"4310:4310"`（后者等价于监听全部网卡）。
- **不要**使用 `network_mode: host`，也不要修改容器内 `OCW_HOST=127.0.0.1`（会导致端口映射无法访问容器；容器内必须监听 `0.0.0.0`，由宿主机端口绑定控制暴露范围）。
- 不要在云安全组或主机防火墙放行 4310。
- 域名访问必须叠加 HTTPS + Basic Auth / IP 白名单 / VPN。

---

## 6. 环境变量

Compose 通过 `.env`（`env_file: .env`）向容器传递环境变量，同时用于 Compose 变量插值。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `OCW_DATA_DIR` | `/data` | 数据目录（容器内固定）；包含 `workbench.db`、`accounts.json`、`channels.json` |
| `OCW_HOST` | `0.0.0.0` | 容器内监听地址（`compose.yaml` 固定）；不要改为 `127.0.0.1` |
| `OCW_PORT` | `4310` | 容器内监听端口（`compose.yaml` 固定为 4310） |
| `OCW_PUBLISH_PORT` | `4310` | 宿主机回环发布端口（Compose 变量插值，例如改成 `14310` 对应 `127.0.0.1:14310`） |
| `OCW_CONSOLE_ACCOUNTS` | 无 | 多个带名称只读 key：JSON 数组 `[{name,apiKey}]` 或每行 `name=apiKey`（不落盘） |
| `OCW_CONSOLE_API_KEY` | 无 | 单个只读 Console API key（不落盘） |
| `OCW_CONSOLE_API_KEYS` | 无 | 多个只读 key（逗号/换行分隔或 JSON 字符串数组；名称回退工作区名） |
| `OCW_CONSOLE_BASE_URL` | `https://opencode.ai/console` | Console API 基地址（一般无需修改） |
| `OCW_GO_BASE_URL` | `https://opencode.ai` | Go 用量接口基地址（一般无需修改） |

轮询间隔（默认 45 秒，5–600 秒）、通知总开关、调试原始响应开关在 Web「设置」页 / `GET|PUT /api/settings` 修改；通知渠道（SMTP / 企业微信）在 Web「通知渠道」页配置并保存在数据卷 `channels.json`。

修改 `.env` 后执行 `docker compose up -d` 使容器环境变量更新；修改 `OCW_PUBLISH_PORT` 后同样执行该命令并改用新端口访问/转发。

---

## 7. 数据持久化、备份与恢复

### 7.1 数据卷

`compose.yaml` 顶部项目名为 `opencode-workbench`，默认数据卷名为 `opencode-workbench_ocw-data`，挂载到容器 `/data`：

- `workbench.db` 及运行时 `workbench.db-wal`、`workbench.db-shm`（SQLite WAL 模式）；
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

- 备份文件包含 API key、SMTP 密码、企业微信 webhook，属于机密数据：`backups/` 权限 700、压缩包权限 600，异地保存前请先加密（如 `gpg`/`age`）。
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

日志只包含轮询/错误摘要，不包含 API key、SMTP 密码或 webhook 密钥。

### 8.2 容器内 CLI 检查

```bash
# 账号与最新额度摘要
docker compose exec opencode-workbench node dist/cli.mjs status --data-dir /data

# 终端轮询视图（--once 只打印一次）
docker compose exec opencode-workbench node dist/cli.mjs watch --once --data-dir /data

# 导出账号、最新快照与 7 天官方用量（JSON / CSV，输出到标准输出）
docker compose exec opencode-workbench node dist/cli.mjs export --format json --data-dir /data > ocw-export.json
```

若账号通过 `.env` 环境变量提供，`docker compose exec` 会自动继承容器环境变量。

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
| 直接访问 `http://服务器IP:4310` 超时/拒绝 | 正常：Compose 只把端口发布到宿主机 `127.0.0.1`。请使用 SSH 隧道（5.1）或反向代理（5.2）；不要改为 `0.0.0.0` 或 `network_mode: host`。 |
| 域名访问返回 `{"error":"forbidden host"}` | 反向代理未改写 Host。加上 `proxy_set_header Host 127.0.0.1:4310;`，删除 `Host $host` 等自动指令。 |
| 写接口返回 `{"error":"forbidden origin"}` | 反向代理未删除浏览器 Origin。加上 `proxy_set_header Origin "";` 并重载代理。 |
| 域名 502 Bad Gateway | 容器未运行、端口不一致或健康检查失败。查看 `docker compose ps`、`docker compose logs`，确认宿主机发布端口与代理上游一致。 |
| 页面能打开但数据不刷新 / SSE 断开 | 反向代理未关闭缓冲。确认 `proxy_buffering off;`、`proxy_cache off;`、`proxy_read_timeout 3600s;`、`proxy_http_version 1.1;`、`proxy_set_header Connection "";`。 |
| 启动报 `EACCES` / `SQLITE_CANTOPEN` | 使用了绑定挂载但宿主机目录属主不是 UID 1000。执行 `chown 1000:1000 data && chmod 700 data`，或改回命名卷 `ocw-data:/data`。 |
| `docker compose up` 报找不到 `.env` | 未执行 `cp .env.example .env`；先复制模板再启动。 |
| 构建 `better-sqlite3` 失败 | 构建阶段已安装 `python3 make g++`；检查构建主机网络/npm registry/代理配置，重试 `docker compose build --no-cache`。 |
| 容器状态 `unhealthy` | 查看 `docker compose logs opencode-workbench`；在容器内自检：`docker compose exec opencode-workbench node -e "fetch('http://127.0.0.1:4310/api/health').then(r=>console.log(r.status))"`。启动后 60 秒内为 `starting` 属正常。 |
| `accounts.total` 为 0 | `.env` 未加载或格式错误。确认 `.env` 存在、`OCW_CONSOLE_ACCOUNTS` 用单引号包住整行 JSON、修改后执行 `docker compose up -d`；或改用 Web 账号页添加。不要用 `docker compose config` 排查含密钥的 `.env`（它会输出完整值）。 |
| 账号校验失败 / `withWorkspace` 小于 `total` | key 无效、已过期、非 `oc_sk_` 只读 key，或容器无法访问 `https://opencode.ai`。查看 `docker compose logs` 与容器内 `status`；在容器内测试连通性：`docker compose exec opencode-workbench node -e "fetch('https://opencode.ai/console/api/v2/me').then(r=>console.log(r.status))"`（未带鉴权通常为 401）。 |
| 页面 404 / 提示 Web UI not built | 镜像构建不完整（`dist/web` 缺失）。重新执行 `docker compose build --no-cache && docker compose up -d`；不要把宿主机目录挂载覆盖 `/app`。 |
| 端口 4310 被占用 | 在 `.env` 中设置 `OCW_PUBLISH_PORT=14310`，执行 `docker compose up -d`，改用 `127.0.0.1:14310` 访问并同步修改 SSH 隧道/反向代理目标端口。 |
| `docker compose stop` 等待较久 | 有浏览器 SSE 长连接时进程会等待连接关闭，最多到 `stop_grace_period: 20s` 后被终止；SQLite WAL 保证数据安全。 |
| 升级后报 `NODE_MODULE_VERSION` 不匹配 | 基础镜像或依赖缓存与 Node 版本不一致。执行 `docker compose build --no-cache` 重建镜像。 |
| 通知测试失败 | 检查容器出站网络：SMTP 587/465（很多云主机封 25）、`qyapi.weixin.qq.com` 是否可达；检查用户名/密码、`from`、`to` 与 webhook URL；错误文本已脱敏，可在通知渠道页和投递记录中查看。 |

---

## 10. 安全清单

- [ ] `compose.yaml` 端口映射保持 `127.0.0.1:${OCW_PUBLISH_PORT:-4310}:4310`，**未**改为 `0.0.0.0`、**未**使用 `network_mode: host`；主机防火墙与云安全组**未**放行 4310。
- [ ] 远程访问使用 SSH 隧道，或 HTTPS + Basic Auth / IP 白名单 / VPN 的反向代理；反向代理已改写 `Host` 为 `127.0.0.1:4310` 并删除 `Origin`，SSE 已关闭缓冲。
- [ ] `.env` 权限为 `600` 且不纳入版本控制；备份文件按机密数据管理（目录 700、文件 600，必要时加密）。
- [ ] 使用 OpenCode Console 的 **Read only**（或最小权限）API key，不使用具备推理/写入权限的 key。
- [ ] 容器以非 root 用户 `node`（UID 1000）运行；数据卷或绑定挂载目录仅该用户可读写（`/data` 权限 700，`accounts.json`/`channels.json` 0600）。
- [ ] 定期备份数据卷并按需升级镜像（`git pull && docker compose up -d --build`），关注 `docker compose logs` 中的持续报错。
- [ ] 不在命令行历史、脚本或聊天记录中明文传递 key；`.env`、`accounts.json`、`channels.json` 不提交到版本库。
