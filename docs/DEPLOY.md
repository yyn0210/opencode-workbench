# OpenCode Workbench 服务器部署指南

> 使用**宝塔面板**部署请看独立文档：[DEPLOY-BAOTA.md](DEPLOY-BAOTA.md)。本文为通用 Linux / systemd 部署方案。

本文说明如何把 OpenCode Workbench 部署到一台 Linux 服务器上长期运行。文档按「单机 + systemd + 默认监听 0.0.0.0 + 内置登录鉴权」的方式编写，也适用于任何支持 Node.js 22 的云主机或内网服务器。

> 核心安全模型：本工具**内置登录鉴权**，服务默认监听 `0.0.0.0:4310`，可直接通过 `http://服务器IP:4310` 远程访问。首次打开页面会引导创建管理员用户名和密码（创建前任何可访问服务的人都可以完成初始化，请部署后立即创建），之后页面、API 与 SSE 均需登录。公网或不可信网络访问建议由第 6 节的 HTTPS 反向代理提供 TLS；如只需本机访问，可设置 `OCW_HOST=127.0.0.1` 或使用 `--host 127.0.0.1` 并配合 SSH 隧道 / 本地反向代理。

---

## 1. 部署架构

```text
浏览器 / 运维终端
   │  默认直连 http://服务器IP:4310，或 HTTPS + 反向代理（公网推荐）
   ▼
Nginx / sshd / 直连  ──►  0.0.0.0:4310  OpenCode Workbench (Node.js 进程)
                                           ├─ Web 静态页面（dist/web，含登录/创建管理员页）
                                           ├─ REST API + SSE（/api/*，除公开接口外需登录）
                                           ├─ SQLite：workbench.db
                                           ├─ 登录凭据：auth.json（0600，scrypt 哈希 + 会话密钥）
                                           ├─ 账号密钥：accounts.json（0600）
                                           └─ 通知渠道密钥：channels.json（0600）
                                                      │
                                                      ▼ 出站 HTTPS / SMTP
                               opencode.ai（Console / Go API）、SMTP 服务器、企业微信机器人
```

- 一个 Node.js 进程同时提供 Web 页面、REST API 与 SSE。
- 所有状态都在数据目录（`OCW_DATA_DIR`）中，程序目录本身无状态，升级只需替换程序并重启。
- 服务需要**出站**网络（HTTPS 443 访问 `opencode.ai` 及通知目标；SMTP 587/465），默认也需要开放入站 4310（远程直连）或 443（HTTPS 反向代理）。

---

## 2. 服务器要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Linux x64/arm64（Ubuntu 22.04/24.04、Debian 12、Rocky/Alma 9 等） |
| Node.js | **22 及以上**（`node -v` 确认） |
| 内存 / CPU | 1 vCPU / 512 MB 起即可（推荐 1 GB） |
| 磁盘 | 200 MB 程序与依赖；数据目录随保留策略增长（快照 14 天、小时聚合 12 个月，通常 < 500 MB） |
| 构建工具 | 若 `better-sqlite3` 使用预编译包失败，需要 `build-essential`、`python3`（Debian/Ubuntu） |
| 出站网络 | `https://opencode.ai`（443）；使用通知时还需 SMTP（587 或 465）与企业微信 `https://qyapi.weixin.qq.com`（443） |
| 入站端口 | 默认需开放 `4310`（远程直连）或 `443`（HTTPS 反向代理）；仅本机访问时用 `OCW_HOST=127.0.0.1` + SSH 隧道，无需对外开放端口 |

> 服务启动时会访问 `https://opencode.ai/console/api/v2/me` 与 Go 用量接口校验账号，并默认每 45 秒轮询一次。请确保服务器可访问外网，且未被出口防火墙拦截。

---

## 3. 创建运行用户与目录

以 root 身份执行：

```bash
# 1) 系统用户（无登录 shell，家目录即数据目录）
sudo useradd --system --create-home --home-dir /var/lib/opencode-workbench \
  --shell /usr/sbin/nologin ocw

# 2) 数据目录：仅 ocw 可读写（内含 API key / SMTP 密码等敏感文件）
sudo chown ocw:ocw /var/lib/opencode-workbench
sudo chmod 700 /var/lib/opencode-workbench

# 3) 程序目录与环境文件目录
sudo mkdir -p /opt/opencode-workbench /etc/opencode-workbench
sudo chown ocw:ocw /opt/opencode-workbench
```

---

## 4. 安装 Node.js 22 与构建

### 4.1 安装 Node.js 22

Ubuntu / Debian（NodeSource）：

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git rsync
node -v   # 应输出 v22.x 或更高
```

也可以使用发行版自带源、nvm（需注意 systemd 中使用 Node 绝对路径）或官方二进制包。

### 4.2 获取代码并构建

```bash
# 方式一：git 拉取
sudo -u ocw git clone <仓库地址> /opt/opencode-workbench
# （如果目录已存在且非空，改用 git -C /opt/opencode-workbench pull）

# 方式二：从本地发布包同步（在开发机执行，dist 与 node_modules 不需要同步）
rsync -av --exclude node_modules --exclude dist --exclude .git \
  ./ user@server:/tmp/ocw-src/
# 然后在服务器上把 /tmp/ocw-src 内容移到 /opt/opencode-workbench

cd /opt/opencode-workbench
sudo -u ocw npm ci
sudo -u ocw npm run build     # 生成 dist/cli.mjs 与 dist/web/
```

构建后确认产物存在：

```bash
ls -l dist/cli.mjs dist/web/index.html
```

可选：构建完成后裁剪开发依赖（运行时只需要 `better-sqlite3`、`nodemailer` 等生产依赖，esbuild 已将其他代码打进 `dist/cli.mjs`）：

```bash
sudo -u ocw npm prune --omit=dev
```

> `npm ci` 会安装 `devDependencies`（vite、esbuild 等），因此**必须先完整安装再 build**，不能一开始就 `--omit=dev`。
>
> 如果 `better-sqlite3` 安装失败（预编译下载失败或缺少编译环境）：
>
> ```bash
> sudo apt-get install -y build-essential python3
> # 或使用镜像后重试：
> NODEJS_ORG_MIRROR=https://registry.npmmirror.com/-/binary/node \
> npm_config_better_sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/better-sqlite3 \
> sudo -u ocw npm ci
> ```

---

## 5. 配置环境变量与 systemd 服务

### 5.1 环境变量文件

创建 `/etc/opencode-workbench/ocw.env`：

```bash
sudo tee /etc/opencode-workbench/ocw.env >/dev/null <<'EOF'
# 多个带名称的只读 Console API key（环境变量账号不落盘，在界面中为只读）
OCW_CONSOLE_ACCOUNTS='[{"name":"主力账号","apiKey":"oc_sk_xxx"},{"name":"备用账号","apiKey":"oc_sk_yyy"}]'

# 可选：覆盖默认数据目录 / 监听端口 / 监听地址
# OCW_DATA_DIR=/var/lib/opencode-workbench
# OCW_PORT=4310
# 默认 0.0.0.0 支持远程访问；只允许本机访问时改为 127.0.0.1（配合 SSH 隧道/本机反向代理）
# OCW_HOST=0.0.0.0
EOF

# 敏感文件：仅 root 可读（systemd 会以 root 身份读取 EnvironmentFile 后再降权运行进程）
sudo chown root:root /etc/opencode-workbench/ocw.env
sudo chmod 600 /etc/opencode-workbench/ocw.env
```

说明：

- `OCW_CONSOLE_ACCOUNTS` 使用**单引号包住 JSON**，避免 systemd 解析内层双引号时出错。
- 也可以只写单个 key：`OCW_CONSOLE_API_KEY=oc_sk_xxx`；或多个无名称 key：`OCW_CONSOLE_API_KEYS=oc_sk_a,oc_sk_b`。
- 环境变量账号只存在于内存，不写入 `accounts.json`，适合“配置即代码”的部署方式，但在 Web 界面中不能改名/删除。
- 如果更希望在 Web 界面里管理账号，可跳过 `OCW_CONSOLE_ACCOUNTS`，启动后通过“账号”页添加，账号会保存在数据目录的 `accounts.json`（0600）。此时请确保数据目录权限为 `700`。
- 登录凭据（管理员用户名、scrypt 密码哈希、会话签名密钥）保存在数据目录的 `auth.json`（0600）。首次访问时创建管理员，之后登录使用；忘记密码可停服后执行 `node dist/cli.mjs reset-auth --data-dir /var/lib/opencode-workbench` 再启动。

### 5.2 systemd unit

创建 `/etc/systemd/system/opencode-workbench.service`：

```ini
[Unit]
Description=OpenCode Workbench
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ocw
Group=ocw
WorkingDirectory=/opt/opencode-workbench
EnvironmentFile=/etc/opencode-workbench/ocw.env
ExecStart=/usr/bin/node /opt/opencode-workbench/dist/cli.mjs serve --host 0.0.0.0 --port 4310 --data-dir /var/lib/opencode-workbench
Restart=on-failure
RestartSec=5
TimeoutStopSec=15

# 安全加固
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ReadWritePaths=/var/lib/opencode-workbench

[Install]
WantedBy=multi-user.target
```

> 如果你的 Node 不在 `/usr/bin/node`（例如通过 nvm 安装），请把 `ExecStart` 改为 `which node` 得到的绝对路径；nvm 路径可能随用户环境变化，生产环境更推荐系统级 Node。

### 5.3 启动与检查

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now opencode-workbench
sudo systemctl status opencode-workbench --no-pager
journalctl -u opencode-workbench -n 50 --no-pager
```

本机健康检查：

```bash
curl -s http://127.0.0.1:4310/api/health
```

未登录时 `/api/health` 只返回精简状态：

```json
{"ok":true,"version":"0.1.0","now":...}
```

登录后（携带会话 Cookie）请求 `/api/health` 会返回完整摘要，类似：

```json
{"ok":true,"version":"0.1.0","mode":"console-api-key","accounts":{"total":1,"withWorkspace":1},"adapters":[...],"poller":{...},"settings":{...},"channels":{"total":0,"enabled":0,"selected":0},"now":...}
```

- 使用 CLI `status --json` 查看账号详情；`accounts.total` 应等于配置的账号数（若为 0，请检查 `OCW_CONSOLE_ACCOUNTS` 是否正确加载）。
- 若 `accounts.withWorkspace` 小于 `total`，说明 key 校验失败，可用 CLI 或日志查看具体错误（见第 9 节）。

也可以在不启动服务的情况下用 CLI 检查账号：

```bash
sudo -u ocw /usr/bin/node /opt/opencode-workbench/dist/cli.mjs status --data-dir /var/lib/opencode-workbench
```

---

## 6. 远程访问方式

服务默认监听 `0.0.0.0:4310` 并内置登录鉴权，可以直接远程访问；应用接受任意 Host，只在请求带有 `Origin` 时要求其 host 与请求 Host 一致（同源校验）。页面、REST API 与 SSE 除公开接口外均需登录。

### 方式 A：直接远程访问（默认）

1. 在云服务器安全组 / 防火墙放行 `4310`（仅在你需要远程直连时）。
2. 浏览器访问 `http://服务器IP:4310`，首次打开会进入「创建管理员」页面，填写管理员用户名和密码并自动登录。
3. 在「账号」页添加只读 Console API key，之后所有页面与接口都需登录。

> 直接 HTTP 访问时密码与 Cookie 以明文传输，仅建议可信内网或临时验证使用；公网/不可信网络请使用方式 B。

### 方式 B：HTTPS 反向代理（公网推荐）

Nginx/Caddy 只需正常反向代理并保留原始 `Host`（默认行为），**不需要**改写 Host 为 `127.0.0.1` 或删除 `Origin`。建议加上 HTTPS、`X-Forwarded-Proto` 并对 SSE 关闭缓冲：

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

        # 保留原始 Host，使 Origin 同源校验通过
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

Caddy 写法：

```caddy
ocw.example.com {
    reverse_proxy 127.0.0.1:4310 {
        flush_interval -1
    }
}
```

注意：

- 反向代理必须代理在**根路径**（`/`），不支持子路径（如 `/ocw/`），因为前端使用绝对路径 `/api/...`。
- 代理需保留浏览器原始 `Host`；若代理改写 Host 却不改 Origin，写接口会返回 `403 forbidden origin`。
- 代理需传递 `X-Forwarded-Proto: https`（Nginx 示例已配置），应用会据此为会话 Cookie 加上 `Secure` 属性。
- 如后端只绑定了 `127.0.0.1`（`OCW_HOST=127.0.0.1`），Nginx 代理到 `http://127.0.0.1:4310` 仍然可用。
- 可在代理层额外叠加 Basic Auth / IP 白名单 / VPN，但不替代应用登录。

### 方式 C：仅本机访问 / SSH 隧道

如果不希望对外开放端口，设置 `OCW_HOST=127.0.0.1`（或启动参数 `--host 127.0.0.1`），服务只监听本机 `127.0.0.1:4310`。远程通过 SSH 隧道访问：

```bash
ssh -N -L 4310:127.0.0.1:4310 user@your-server
```

保持终端不断开，然后在本地浏览器访问 <http://127.0.0.1:4310>（首次访问同样会引导创建管理员）。

- 如果本地 4310 已被占用，可换本地端口：`ssh -N -L 14310:127.0.0.1:4310 user@your-server`，然后访问 <http://127.0.0.1:14310>。
- 保持连接可加 `ServerAliveInterval`：`ssh -N -o ServerAliveInterval=30 -L 4310:127.0.0.1:4310 user@your-server`。
- 也可配合本地反向代理（Nginx/Caddy）访问。

---

## 7. 首次使用配置

打开 Web 界面（`http://服务器IP:4310` 或通过反向代理 / SSH 隧道地址）：

0. **创建管理员**：首次访问会进入「创建管理员」页面，填写管理员用户名和密码并自动登录；创建完成后该入口关闭，之后只显示登录页。请部署后立即完成，避免被他人抢先创建；也可在「设置 → 登录账号」修改用户名/密码。忘记密码时停服执行 `node dist/cli.mjs reset-auth --data-dir /var/lib/opencode-workbench` 再启动即可重新创建。
1. **账号**：确认已通过环境变量配置的账号出现在列表中；也可在此添加带名称的只读 Console API key（`oc_sk_...`，建议使用 Console 的 **Read only** 预设 key）。提示“环境变量（只读）”的账号来自环境变量，不能在此改名/删除。
2. **总览**：等待首次轮询完成（默认 45 秒，可点刷新），确认能显示 5h / 周 / 月额度与状态。
3. **设置**：按需调整轮询间隔（5–600 秒）、通知总开关、调试原始响应开关。
4. **通知渠道**（按需）：添加邮箱（SMTP）或企业微信机器人，填好后点“测试发送”验证；只有同时开启“启用”和“用于告警”的渠道会收到告警通知。
   - SMTP 常用配置：587 端口 + `secure=false`（STARTTLS），或 465 端口 + `secure=true`（SSL/TLS）。
   - 企业微信：填入群机器人 webhook URL。
5. 除登录/初始化与公开精简 `/api/health` 外，所有 `/api/*`（含 SSE `/api/events`）都需要登录会话 Cookie；写操作在前端会自动附带 `X-OCW-Confirm: true`，如果通过 `curl` 调 API，需先登录并携带 Cookie，再手动加 `X-OCW-Confirm: true` 请求头。
6. 请求带 `Origin` 时需与请求 Host 同源；跨站 Origin 返回 `403 forbidden origin`。

命令行常用检查：

```bash
# 账号与最新额度摘要
sudo -u ocw /usr/bin/node /opt/opencode-workbench/dist/cli.mjs status --data-dir /var/lib/opencode-workbench

# 终端轮询视图（Ctrl+C 退出；--once 只打印一次）
sudo -u ocw /usr/bin/node /opt/opencode-workbench/dist/cli.mjs watch --once --data-dir /var/lib/opencode-workbench

# 导出账号、最新快照与 7 天官方用量（JSON / CSV）
sudo -u ocw /usr/bin/node /opt/opencode-workbench/dist/cli.mjs export --format json --out /tmp/ocw-export.json --data-dir /var/lib/opencode-workbench

# 清除登录凭据（停服执行后重启，重新进入创建管理员流程）
sudo -u ocw /usr/bin/node /opt/opencode-workbench/dist/cli.mjs reset-auth --data-dir /var/lib/opencode-workbench
```

> 若同时配置了环境变量账号，运行上述 CLI 命令时也要带上相同的 `OCW_CONSOLE_ACCOUNTS` 环境（例如 `sudo -u ocw env OCW_CONSOLE_ACCOUNTS='...' node ...`），否则 CLI 只能看到 `accounts.json` 中的文件账号。

---

## 8. 日常运维

### 8.1 查看日志与状态

```bash
sudo systemctl status opencode-workbench
sudo journalctl -u opencode-workbench -f          # 实时日志
sudo journalctl -u opencode-workbench --since today
```

日志只包含轮询/错误摘要，不包含 API key、SMTP 密码或 webhook 密钥。

### 8.2 升级

```bash
cd /opt/opencode-workbench
sudo -u ocw git pull                              # 或同步新版本源码
sudo -u ocw npm ci
sudo -u ocw npm run build
# 可选：sudo -u ocw npm prune --omit=dev
sudo systemctl restart opencode-workbench
sleep 2
curl -s http://127.0.0.1:4310/api/health
```

- 数据目录（`/var/lib/opencode-workbench`）不受升级影响。
- 升级前建议先备份（见 8.3）。如果新版本异常，可切回上一版代码并重启，或恢复数据备份。
- 注意不要以 root 运行 `npm ci`/`npm run build` 导致文件属主变为 root；始终用 `sudo -u ocw` 执行（或构建后 `chown -R ocw:ocw`）。

### 8.3 备份与恢复

数据目录包含全部状态与密钥，需要备份的文件：

- `workbench.db`（以及运行时的 `workbench.db-wal`、`workbench.db-shm`）
- `auth.json`（管理员用户名、scrypt 密码哈希、会话签名密钥）
- `accounts.json`（Web 添加的账号 key）
- `channels.json`（SMTP 密码、企业微信 webhook）

SQLite 开启了 WAL 模式，**不要只拷贝 `workbench.db` 而忽略 `-wal`**。推荐用 SQLite 在线备份命令，或在停服后拷贝整个目录：

```bash
# 停服备份（最简单、一致性最好）
sudo systemctl stop opencode-workbench
sudo tar -C /var/lib -czf /root/ocw-backup-$(date +%F).tar.gz opencode-workbench
sudo systemctl start opencode-workbench

# 运行中在线备份（需要 sqlite3 命令行工具）
sudo apt-get install -y sqlite3
sudo -u ocw sqlite3 /var/lib/opencode-workbench/workbench.db \
  ".backup '/var/lib/opencode-workbench/backup-workbench.db'"
sudo -u ocw cp -p /var/lib/opencode-workbench/auth.json \
  /var/lib/opencode-workbench/accounts.json \
  /var/lib/opencode-workbench/channels.json /var/lib/opencode-workbench/backup-workbench.db /root/
# 备份完成后记得删除数据目录里的临时备份文件
```

恢复：

```bash
sudo systemctl stop opencode-workbench
sudo -u ocw cp /path/to/workbench.db /var/lib/opencode-workbench/workbench.db
sudo -u ocw cp /path/to/auth.json /var/lib/opencode-workbench/auth.json
sudo -u ocw cp /path/to/accounts.json /var/lib/opencode-workbench/accounts.json
sudo -u ocw cp /path/to/channels.json /var/lib/opencode-workbench/channels.json
sudo chown ocw:ocw /var/lib/opencode-workbench/*
sudo chmod 600 /var/lib/opencode-workbench/auth.json /var/lib/opencode-workbench/accounts.json /var/lib/opencode-workbench/channels.json
sudo systemctl start opencode-workbench
```

> 备份文件包含登录凭据哈希/会话密钥、API key、SMTP 密码、企业微信密钥，必须按机密数据保管（加密、限制访问）。

### 8.4 迁移到另一台服务器

1. 在新服务器按第 3–5 节准备好用户、程序和环境变量；
2. 停掉旧服务并拷贝整个数据目录到新服务器 `/var/lib/opencode-workbench`（属主 `ocw:ocw`，权限 `700`）；
3. 启动新服务并检查 `/api/health`；确认无误后关闭旧服务器服务。

---

## 9. 故障排查

| 现象 | 可能原因与处理 |
|---|---|
| 浏览器打开页面显示登录页 / 接口返回 401 | 正常：除公开接口外都需要登录。首次访问先完成「创建管理员」，之后在登录页登录。 |
| 页面一直停留在「创建管理员」或提示已完成初始化 | 数据目录 `auth.json` 是否存在决定初始化状态；忘记密码可停服执行 `reset-auth`（见第 7 节）后重启重新创建管理员。 |
| POST/PUT 请求返回 `403 forbidden origin` | 请求携带的 `Origin` 与请求 Host 不一致（常见于反向代理改写了 Host 但保留原 Origin）。让代理保留原始 Host（Nginx `proxy_set_header Host $host;`、Caddy 默认），不要手工清空/改写 Origin。 |
| 直接访问 `http://服务器IP:4310` 超时/拒绝 | 检查云安全组/防火墙是否放行 4310、进程是否监听 `0.0.0.0:4310`（`ss -ltnp` 查看）；若设置了 `OCW_HOST=127.0.0.1` 则只能本机/SSH 隧道或本机反代访问。 |
| 页面能打开但数据不刷新 / SSE 断开 | 未登录（SSE 需登录）或反代未关闭缓冲。确认已登录并检查 `proxy_buffering off;`、`proxy_read_timeout`、`Connection ""` 与 `X-Forwarded-Proto`。 |
| 登录后 `accounts.total` 为 0 | `ocw.env` 未加载或格式错误：检查 `systemctl show opencode-workbench -p Environment`（不会显示全部值时可看 `EnvironmentFiles`）、确认 `EnvironmentFile` 路径与单引号 JSON 格式；或改用 Web 账号页添加。 |
| 账号校验失败 / `withWorkspace` 小于 `total` | key 无效、已过期、非 `oc_sk_` 只读 key，或服务器无法访问 `https://opencode.ai`。用 `journalctl` 与 `ocw status` 查看具体错误；在服务器上执行 `curl -sI https://opencode.ai/console/api/v2/me` 应能收到 HTTP 响应（未带鉴权通常为 401）。 |
| 用量页 403 / 预算显示“无预算规则” | 只读 key 对部分预算端点返回 403 属已知行为，预算会按空数据容错；用量导出需要 key 具备 `usage:read`（Read only 预设默认包含）且账号具备 owner/admin 权限。 |
| 通知测试失败 | 检查服务器出站网络：SMTP 587/465 是否被云厂商安全组/防火墙封锁（很多云主机封 25 端口，请用 587/465），企业微信域名 `qyapi.weixin.qq.com` 是否可达；检查用户名/密码、`from`、`to` 与 webhook URL。错误信息已脱敏，可在通知渠道页和投递记录中查看。 |
| `npm ci` 安装 `better-sqlite3` 失败 | 安装 `build-essential python3`，或按 4.2 节设置镜像后重试。 |
| 端口被占用 / 启动失败 | `ss -ltnp \| grep 4310` 查找占用；或用 `--port` / `OCW_PORT` 换端口（同时改隧道或反代配置）。 |
| `systemctl stop` 等待较久 | 有浏览器 SSE 长连接时 `server.close()` 会等待其结束，最多到 `TimeoutStopSec` 后被 systemd 终止；属正常，SQLite WAL 保证数据安全。 |
| 升级后页面 404 / 提示 Web UI not built | `dist/web` 未构建成功。重新执行 `sudo -u ocw npm run build` 并确认 `dist/web/index.html` 存在。 |

> 关于 `OCW_HOST`：默认即 `0.0.0.0`（支持远程访问，由应用登录鉴权保护）。如果只需要本机访问，设置为 `127.0.0.1` 并通过 SSH 隧道或本机反向代理访问；公网访问建议放在 HTTPS 反向代理之后。

---

## 10. 安全清单

- [ ] 服务以无登录权限的专用用户 `ocw` 运行，数据目录权限 `700`。
- [ ] 部署后已立即打开页面创建管理员用户名和密码；密码足够强、不与其他服务共用。
- [ ] `ocw.env` 权限 `600`（root 所有）；`auth.json`、`accounts.json`、`channels.json` 权限 `600`。
- [ ] 默认监听 `0.0.0.0:4310` 时，防火墙/安全组只对需要的来源放行 4310（或改走 HTTPS 反向代理）；公网/不可信网络访问已配置 HTTPS（反代保留 Host / Origin 同源并传递 `X-Forwarded-Proto`）。
- [ ] 如仅需本机访问，已设置 `OCW_HOST=127.0.0.1` 并通过 SSH 隧道或本机反向代理访问。
- [ ] 使用 OpenCode Console 的 **Read only**（或最小权限）API key，不使用具备推理/写入权限的 key。
- [ ] 不在命令行历史、脚本或聊天记录中明文传递 key/密码；`ocw.env`、`auth.json` 与数据目录不纳入版本控制。
- [ ] 定期备份数据目录，备份文件按机密数据管理。
- [ ] 定期升级 Node.js 与依赖（`npm ci && npm run build` 后重启），并关注 `journalctl` 中的持续报错。

---

## 附录：Windows Server 简要说明

若必须部署在 Windows 服务器上：

1. 安装 Node.js 22 x64，克隆/拷贝代码到如 `C:\opencode-workbench`，执行 `npm ci && npm run build`。
2. 创建仅本机访问的数据目录（如 `C:\ProgramData\opencode-workbench`，限制为服务账号可读写）。
3. 用 NSSM 或任务计划程序把 `node C:\opencode-workbench\dist\cli.mjs serve --host 0.0.0.0 --port 4310 --data-dir C:\ProgramData\opencode-workbench` 注册为开机自启服务（默认即 0.0.0.0，可省略 `--host`；仅本机访问时改 `127.0.0.1`），账号 API key 通过系统环境变量 `OCW_CONSOLE_ACCOUNTS` 传入（注意环境变量含 JSON 引号时，建议通过 Web 账号页添加以便保存到 `accounts.json`）。
4. 访问方式：默认可直接通过 `http://服务器IP:4310` 远程访问并登录（首次访问创建管理员）。公网访问建议使用 IIS/Nginx 反向代理提供 HTTPS（保留原始 Host / Origin 同源，不要改写成 `127.0.0.1` 或删除 Origin）；仅本机访问可设 `--host 127.0.0.1` 后使用 SSH 隧道。
5. Windows 下 `chmod 0600` 不生效，程序会依赖用户目录 ACL；请确保数据目录只允许运行服务的账号与管理员访问。
