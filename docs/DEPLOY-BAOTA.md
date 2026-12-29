# 使用宝塔面板部署 OpenCode Workbench

适用环境：Linux 宝塔面板 8.x / 9.x（Nginx），服务器可访问外网。不同宝塔版本的菜单名称可能略有差异，文中会同时给出界面路径和等价的手动命令。

> 核心安全模型：OpenCode Workbench **内置登录鉴权**，服务默认监听 `0.0.0.0:4310`，可直接通过 `http://服务器IP:4310` 远程访问。首次打开页面会引导创建管理员用户名和密码（创建前任何可访问服务的人都可以完成初始化，请部署后立即创建），之后页面、REST API 与 SSE 均需登录。
>
> 公网/不可信网络访问推荐用宝塔 Nginx 反向代理提供 HTTPS（保留原始 Host 即可，**不需要**再改写为 `127.0.0.1` 或删除 Origin）；仅需本机访问时可把启动参数改为 `--host 127.0.0.1` 并使用 SSH 隧道。应用只要求请求携带的 `Origin` 与 Host 同源。

---

## 1. 宝塔里需要准备的东西

在宝塔面板左侧「软件商店」确认已安装：

| 软件 | 用途 |
|---|---|
| Node 版本管理器 | 安装 Node.js 22.x（若找不到，先在软件商店搜索安装） |
| Nginx | 仅在使用域名反向代理时需要（宝塔默认已装） |
| PM2 管理器 / Supervisor 管理器（可选） | 如果不用「Node 项目」托管进程，可用其中一个 |
| 宝塔终端 / SSH | 执行构建命令、初始化目录 |

然后在宝塔「终端」中确认 Node 22 的绝对路径（后面启动命令要用）：

```bash
ls -d /www/server/nodejs/* /www/server/nvm/versions/node/* 2>/dev/null
which node && node -v
```

常见路径为 `/www/server/nodejs/v22.xx.x/bin/node` 或 `/www/server/nvm/versions/node/v22.xx.x/bin/node`。下文用 `/www/server/nodejs/v22.xx.x/bin` 代指**你的实际 Node 22 bin 目录**，请按实际路径替换。

如果 `node -v` 不是 22.x，可以在「Node 版本管理器」中设置 22.x 为命令行默认版本，或者后续启动脚本一律使用绝对路径。

---

## 2. 上传代码与构建

### 2.1 放置代码

把项目上传到 `/www/wwwroot/opencode-workbench`：

- **方式 A（面板上传）**：在本地把项目打包成 zip（**不要包含** `node_modules`、`dist`、`.git`、`accounts.json`、`channels.json`），宝塔「文件」进入 `/www/wwwroot`，新建目录 `opencode-workbench`，上传并解压。
- **方式 B（终端 git）**：

```bash
cd /www/wwwroot
git clone <仓库地址> opencode-workbench
cd opencode-workbench
```

### 2.2 安装依赖并构建

在宝塔终端执行（root 或后续运行用户均可，建议构建后统一归属运行用户）：

```bash
cd /www/wwwroot/opencode-workbench

export PATH=/www/server/nodejs/v22.xx.x/bin:$PATH   # 替换为实际 Node 22 bin 路径
node -v                                              # 必须 v22.x

# 国内服务器建议切换 npmmirror
npm config set registry https://registry.npmmirror.com

npm ci
npm run build
ls -l dist/cli.mjs dist/web/index.html               # 两个产物都应存在

# 可选：裁剪开发依赖（运行时只需 better-sqlite3、nodemailer 等）
npm prune --omit=dev
```

如果 `better-sqlite3` 预编译包下载失败：

```bash
# Debian / Ubuntu
apt-get update && apt-get install -y build-essential python3
# CentOS / Rocky / Alma
yum install -y gcc-c++ make python3

# 使用 better-sqlite3 二进制镜像后重试
npm_config_better_sqlite3_binary_host_mirror=https://registry.npmmirror.com/-/binary/better-sqlite3 npm ci
npm run build
```

构建完成后，把程序目录归属给运行用户（宝塔托管进程一般用 `www` 用户）：

```bash
chown -R www:www /www/wwwroot/opencode-workbench
```

---

## 3. 创建数据目录

数据目录存放 `workbench.db`、`auth.json`（登录凭据哈希/会话密钥）、`accounts.json`、`channels.json`（含 API key、SMTP 密码、企业微信 webhook），**不要放在网站根目录下**，建议 `/www/ocw-data`：

```bash
mkdir -p /www/ocw-data
chown www:www /www/ocw-data
chmod 700 /www/ocw-data
```

> 后续如果选择以其他用户（例如 `root` 或自建用户）运行进程，请让数据目录属主与运行用户一致，否则写数据库会报 `EACCES` / `SQLITE_CANTOPEN`。

---

## 4. 启动脚本与环境变量

### 4.1 账号配置：推荐用 Web 页面添加

最省事的方式是：**先按第 5 节启动服务，再打开 Web 界面（`http://服务器IP:4310` 或第 6 节的域名/隧道）**，首次访问创建管理员用户名和密码并登录，然后在「账号」页填入账号名称和只读 Console API key（`oc_sk_...`）。账号会保存到 `/www/ocw-data/accounts.json`（程序自动设为 `0600`），登录凭据保存在 `/www/ocw-data/auth.json`，不需要在宝塔里配置任何环境变量。

### 4.2 可选：用环境变量提供账号（不落盘）

如果希望通过配置文件注入账号，创建 `/www/ocw-data/ocw.env`：

```bash
cat > /www/ocw-data/ocw.env <<'EOF'
OCW_CONSOLE_ACCOUNTS='[{"name":"主力账号","apiKey":"oc_sk_xxx"},{"name":"备用账号","apiKey":"oc_sk_yyy"}]'
EOF
chown root:www /www/ocw-data/ocw.env
chmod 640 /www/ocw-data/ocw.env
```

（环境变量账号在 Web 界面中显示为「环境变量（只读）」，不可改名/删除；不要与 `accounts.json` 中的同一 key 重复。）

### 4.3 统一启动脚本

创建 `/www/wwwroot/opencode-workbench/start-ocw.sh`，把 Node 路径、数据目录、环境变量固定下来：

```bash
cat > /www/wwwroot/opencode-workbench/start-ocw.sh <<'EOF'
#!/bin/bash
set -e
set -a
[ -f /www/ocw-data/ocw.env ] && . /www/ocw-data/ocw.env
set +a
exec /www/server/nodejs/v22.xx.x/bin/node /www/wwwroot/opencode-workbench/dist/cli.mjs serve \
  --host 0.0.0.0 --port 4310 --data-dir /www/ocw-data
EOF
chmod 750 /www/wwwroot/opencode-workbench/start-ocw.sh
chown www:www /www/wwwroot/opencode-workbench/start-ocw.sh
```

> 把 `/www/server/nodejs/v22.xx.x/bin/node` 替换成实际路径。启动参数默认监听 `0.0.0.0:4310`（支持远程访问，由登录鉴权保护）；如只需本机访问，把 `--host 0.0.0.0` 改为 `--host 127.0.0.1` 并使用 SSH 隧道或本机反向代理。

---

## 5. 用宝塔托管 Node 进程

### 方式一：宝塔「Node 项目」（推荐）

进入 **网站 → Node 项目 → 添加 Node 项目**（不同版本可能是「Node 项目 → 添加项目」）：

| 配置项 | 填写 |
|---|---|
| 项目名称 | `opencode-workbench` |
| Node 版本 | 选择 **22.x** |
| 项目目录 | `/www/wwwroot/opencode-workbench` |
| 运行目录 | `/`（项目根目录） |
| 启动命令 | `bash /www/wwwroot/opencode-workbench/start-ocw.sh`（若面板不支持自定义命令，则填 `node dist/cli.mjs serve --host 0.0.0.0 --port 4310 --data-dir /www/ocw-data`，并确保 Node 版本选 22.x） |
| 端口 | `4310`（面板识别与实际监听端口；是否放行防火墙取决于是否远程直连） |
| 运行用户 | `www`（需与数据目录属主一致；或选自定义用户并同步 `chown`） |

保存并启动。启动后在面板日志里应看到：

```text
OpenCode Workbench listening on http://0.0.0.0:4310
```

**重要提示：**

- 可以通过 `http://服务器IP:4310` 直接访问（需在防火墙/安全组放行 4310）；无论哪种方式，访问页面/接口都需要先完成首次管理员创建并登录。
- 如需通过域名访问，建议用第 6.2 节的手动 Nginx 反向代理并配置 HTTPS；宝塔 Node 项目的「域名管理」若把 `Host` 设为域名、浏览器 `Origin` 也是同一域名，同源校验可以通过，但请确认实际行为符合预期。
- 防火墙规则按访问方式决定：直接远程访问需要放行 4310（仅建议内网/临时）；使用反向代理或 SSH 隧道时不需要对公网放行 4310。
- 如果页面提示找不到 `start-ocw.sh` 或权限不足，检查脚本有可执行权限、运行用户能读取它（`chmod 750`、属主 `www`）。

### 方式二：Supervisor 管理器

如果面板没有「Node 项目」：

1. 安装并打开「Supervisor 管理器」→ 添加守护进程。
2. 填写：
   - 名称：`opencode-workbench`
   - 运行用户：`www`
   - 运行目录：`/www/wwwroot/opencode-workbench`
   - 启动命令：`bash /www/wwwroot/opencode-workbench/start-ocw.sh`
3. 保存并启动，确认开机自启。

### 方式三：PM2 管理器

在「PM2 管理器」中添加项目/自定义启动命令：

- 项目目录：`/www/wwwroot/opencode-workbench`
- 启动命令：`bash /www/wwwroot/opencode-workbench/start-ocw.sh`

并开启开机自启/守护。

### 启动后本机验证

在宝塔终端执行：

```bash
curl -s http://127.0.0.1:4310/api/health
```

期望返回包含 `"ok":true` 的 JSON（未登录 `/api/health` 只返回精简 `{ok, version, now}`；登录后可见完整摘要与 `accounts.total`）。同时确认进程监听地址：

```bash
ss -ltnp | grep 4310
```

默认应看到 `0.0.0.0:4310` 或 `*:4310`（支持远程访问）；如果启动脚本使用了 `--host 127.0.0.1`，则看到 `127.0.0.1:4310`（仅本机，需隧道或本机反代）。

---

## 6. 访问方式

### 6.1 直接远程访问（默认）

服务默认监听 `0.0.0.0:4310` 并内置登录鉴权：

1. 在宝塔「安全 → 防火墙」与云安全组放行 `4310`（仅在你需要远程直连时）。
2. 浏览器打开 `http://服务器IP:4310`，首次访问进入「创建管理员」页面，填写管理员用户名和密码并自动登录。
3. 之后在登录页登录；页面、REST API 与 SSE 均受登录会话保护。

> 直接 HTTP 访问时密码与 Cookie 走明文网络，仅建议可信内网/临时验证使用；公网请使用 6.2 的 HTTPS 反向代理。

### 6.2 宝塔 Nginx 反向代理 + 域名（公网推荐）

用宝塔 Nginx 为域名提供 HTTPS 反向代理。代理**保留浏览器原始 Host 即可**（宝塔默认 `proxy_set_header Host $host;` 可用），**不需要**改写为 `127.0.0.1` 或删除 `Origin`；应用会校验 `Origin` 与请求 Host 同源。

#### 步骤 1：在宝塔添加站点

1. **网站 → 添加站点**，填写域名（例如 `ocw.example.com`），根目录可以随便建一个空目录（如 `/www/wwwroot/ocw-proxy`，不会被实际使用）；PHP 版本选「纯静态」；不要创建数据库/FTP。
2. **SSL**：在站点设置里申请 Let's Encrypt 证书并开启「强制 HTTPS」。
3. 确认域名已解析到服务器公网 IP，且云厂商安全组/宝塔防火墙放行 80、443。

#### 步骤 2：添加反向代理并修改配置

1. 站点设置 → **反向代理 → 添加反向代理**：
   - 代理名称：`ocw`
   - 目标 URL：`http://127.0.0.1:4310`
   - 发送域名：填 `$host`（或保留面板默认值；关键是代理传给应用的 Host 与浏览器访问的域名一致）
2. 保存后，在反向代理列表点「配置文件/编辑配置文件」，确认 `location` 块与下面这段等价（宝塔不同版本生成形式略不同）：

```nginx
location ^~ / {
    proxy_pass http://127.0.0.1:4310;
    proxy_http_version 1.1;

    # 保留浏览器原始 Host，使 Origin 同源校验通过
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Connection "";

    # SSE 实时推送（/api/events）需要关闭缓冲并延长超时
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
}
```

对应的配置文件通常在：

- 站点配置：`/www/server/panel/vhost/nginx/ocw.example.com.conf`
- 反向代理配置：`/www/server/panel/vhost/nginx/proxy/ocw.example.com/*.conf`

保存后执行 `nginx -t` 并在宝塔重载 Nginx（或终端 `nginx -s reload`）。

> 注意：确保代理没有把 `Host` 改成 `127.0.0.1:4310` 而又把 `Origin` 原样透传，否则写接口会返回 `403 forbidden origin`。宝塔在重新保存反向代理表单时可能重写该配置文件，修改后请点开配置文件确认关键指令仍在。

#### 步骤 3：可选加固（推荐）

应用已内置登录鉴权，此外可叠加：

- **IP 白名单**：宝塔「安全 → 防火墙」或站点 Nginx 配置里只放行公司/家庭出口 IP。
- **仅内网 / VPN 访问**：域名只解析到内网地址，或通过 VPN 接入后再访问。
- **密码访问**：站点设置 → 访问限制/密码访问（Nginx Basic Auth），作为额外一层防护。

#### 步骤 4：验证

浏览器打开 `https://ocw.example.com`：

- 首次访问应看到「创建管理员」页面，创建后进入工作台；之后显示登录页；
- 打开总览页等待几十秒，SSE 应能实时更新（Network 面板里 `/api/events` 保持长连接）；
- 在「账号」或「设置」页执行一次写操作（保存设置/添加账号），能成功保存说明同源校验与 `X-OCW-Confirm` 正常；若返回 `403 forbidden origin`，回查代理的 `Host` 与 `X-Forwarded-Proto` 头。

### 6.3 仅本机访问 / SSH 隧道

如果不想对外开放任何端口，把启动脚本中的 `--host 0.0.0.0` 改为 `--host 127.0.0.1`（或在环境变量中设置 `OCW_HOST=127.0.0.1`），重启进程后只监听本机。远程通过 SSH 隧道访问：

```bash
ssh -N -o ServerAliveInterval=30 -L 4310:127.0.0.1:4310 root@你的服务器IP
```

保持终端不断开，本地浏览器访问：<http://127.0.0.1:4310>（首次访问同样引导创建管理员）。

- 若本地 4310 被占用，可改成 `-L 14310:127.0.0.1:4310`，访问 <http://127.0.0.1:14310>。
- 宝塔面板的 SSH 端口若不是 22，加 `-p 端口`。

---

## 7. 防火墙与安全

- 访问方式决定防火墙：直接远程访问需在宝塔防火墙/云安全组放行 `4310`（建议仅内网/临时）；使用反向代理或 SSH 隧道时**不要**对公网放行 4310。
- 云服务器（阿里云/腾讯云/华为云等）的**安全组**放行 22（或自定义 SSH 端口）、80、443、宝塔面板端口，以及（仅在远程直连时）4310。
- `/www/ocw-data` 权限 `700`，属主与运行用户一致；`auth.json`、`accounts.json`、`channels.json` 由程序写为 `0600`；不要把数据目录放到 `/www/wwwroot` 站点目录下。
- 部署后立即打开页面创建管理员用户名和密码；公网/不可信网络访问使用 HTTPS + 反向代理，并建议叠加 IP 白名单 / VPN。
- 使用 OpenCode Console 的 **Read only** 只读 key，不要用具备推理/写入权限的 key。
- 宝塔面板本身也建议：修改默认端口、强密码、开启面板 SSL、限制面板访问 IP。

---

## 8. 首次使用

通过 `http://服务器IP:4310`、隧道或域名打开 Web 后：

0. **创建管理员**：首次访问进入「创建管理员」页面，设置管理员用户名和密码并自动登录；创建完成后入口关闭，之后只显示登录页。请部署后立即完成，避免被他人抢先创建；登录后可在「设置 → 登录账号」修改用户名/密码。
1. **账号**：添加账号名称 + 只读 API key（`oc_sk_...`），点击「校验并添加」；可添加多个。用 `ocw.env` 注入的账号会显示为环境变量（只读）。
2. **总览**：点刷新或等一次轮询（默认 45 秒），确认出现 5h / 周 / 月额度。
3. **设置**：按需调整轮询间隔（5–600 秒）、通知总开关。
4. **通知渠道**：添加邮箱 SMTP 或企业微信机器人，点「测试发送」验证。注意云服务器一般封 25 端口，SMTP 请用 587（`secure=false`，STARTTLS）或 465（`secure=true`）。

宝塔终端里也可以用 CLI 检查（切到 www 用户并确保 Node 22）：

```bash
su -s /bin/bash www -c '/www/server/nodejs/v22.xx.x/bin/node /www/wwwroot/opencode-workbench/dist/cli.mjs status --data-dir /www/ocw-data'
su -s /bin/bash www -c '/www/server/nodejs/v22.xx.x/bin/node /www/wwwroot/opencode-workbench/dist/cli.mjs watch --once --data-dir /www/ocw-data'
# 忘记密码/重置登录凭据（执行后重启 Node 项目，重新进入创建管理员流程）
su -s /bin/bash www -c '/www/server/nodejs/v22.xx.x/bin/node /www/wwwroot/opencode-workbench/dist/cli.mjs reset-auth --data-dir /www/ocw-data'
```

> 若账号是通过 `ocw.env` 环境变量提供，CLI 命令需先加载该文件，例如：
> `su -s /bin/bash www -c 'set -a; . /www/ocw-data/ocw.env; set +a; /www/server/nodejs/v22.xx.x/bin/node ... status --data-dir /www/ocw-data'`。

---

## 9. 升级

1. 先按第 10 节备份数据。
2. 更新代码（宝塔文件上传覆盖，或终端 `cd /www/wwwroot/opencode-workbench && git pull`）。
3. 宝塔终端重新构建：

```bash
cd /www/wwwroot/opencode-workbench
export PATH=/www/server/nodejs/v22.xx.x/bin:$PATH
npm config set registry https://registry.npmmirror.com
npm ci
npm run build
# 可选：npm prune --omit=dev
chown -R www:www /www/wwwroot/opencode-workbench
```

4. 在宝塔「Node 项目 / Supervisor / PM2」中**重启** `opencode-workbench`。
5. 验证：`curl -s http://127.0.0.1:4310/api/health`；页面刷新正常。
6. Nginx 反向代理配置无需改动；数据目录 `/www/ocw-data` 不受升级影响。

> 如果通过宝塔「Node 版本管理器」切换了 Node 大版本（如 22→24），需要重新执行 `npm rebuild better-sqlite3`（或重新 `npm ci`），否则可能报 `NODE_MODULE_VERSION` 不匹配。

---

## 10. 备份（宝塔计划任务）

数据目录包含数据库与密钥，建议每天自动备份。SQLite 开启了 WAL 模式，直接拷贝 `workbench.db` 可能漏掉 `-wal` 中的数据，建议用 `sqlite3 .backup` 在线备份：

先安装 sqlite3 命令行工具：

```bash
# Debian / Ubuntu
apt-get install -y sqlite3
# CentOS / Rocky / Alma
yum install -y sqlite
```

在宝塔 **计划任务 → 添加任务 → Shell 脚本**，执行周期选「每天」，脚本内容：

```bash
#!/bin/bash
set -euo pipefail
DATA=/www/ocw-data
BACKUP_DIR=/www/backup/ocw
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 在线一致性备份数据库（自动包含 WAL 内容）
sqlite3 "$DATA/workbench.db" ".backup '$TMP/workbench.db'"

# 登录凭据、账号与通知渠道密钥
for f in auth.json accounts.json channels.json; do
  [ -f "$DATA/$f" ] && cp -p "$DATA/$f" "$TMP/$f"
done

umask 077
tar -czf "$BACKUP_DIR/ocw-$(date +%F-%H%M).tar.gz" -C "$TMP" .
chmod 600 "$BACKUP_DIR"/ocw-*.tar.gz

# 只保留最近 30 天
find "$BACKUP_DIR" -name 'ocw-*.tar.gz' -mtime +30 -delete
```

- 备份包含登录凭据哈希/会话密钥、API key、SMTP 密码、企业微信 webhook，属于机密数据：`/www/backup/ocw` 权限 `700`，压缩包 `600`；如需异地保存请先加密（如 `gpg`/`age`）再同步。
- 恢复：停止 Node 项目 → 解压备份包覆盖 `/www/ocw-data/` 下对应文件 → `chown -R www:www /www/ocw-data`、`chmod 700 /www/ocw-data`、`chmod 600 auth.json accounts.json channels.json` → 启动。

---

## 11. 宝塔部署常见问题

| 现象 | 原因与处理 |
|---|---|
| 浏览器显示登录页 / 接口返回 401 | 正常：除公开接口外都需要登录。首次访问先完成「创建管理员」，之后在登录页登录。 |
| 页面一直停留在「创建管理员」或提示已完成初始化 | 数据目录 `auth.json` 是否存在决定初始化状态；忘记密码可停服执行 `reset-auth`（见第 8 节）后启动重新创建管理员。 |
| 添加账号/保存设置返回 `{"error":"forbidden origin"}` | 代理改写了 Host 但保留了浏览器原 Origin，导致不同源。让代理保留原始 Host（`proxy_set_header Host $host;`），不要设置 `Host 127.0.0.1:4310` 或清空 Origin。 |
| 域名 502 Bad Gateway | Node 进程未运行或端口不对。在宝塔 Node 项目/PM2/Supervisor 查看日志；确认 `ss -ltnp` 有 4310 监听（默认 `0.0.0.0:4310`，仅本机模式为 `127.0.0.1:4310`）。 |
| `curl 127.0.0.1:4310/api/health` 正常，但网页打不开 | 反向代理未生效或 SSL/防火墙问题；检查 Nginx 配置与域名解析、放行 443。 |
| 页面实时数据不更新 / SSE 断线 | 未登录（SSE 需登录）或代理未关闭缓冲/超时太短。确认已登录并检查 `proxy_buffering off;`、`proxy_cache off;`、`proxy_read_timeout 3600s;`、`proxy_http_version 1.1;`、`proxy_set_header Connection "";`。 |
| 启动报 `EACCES` / `SQLITE_CANTOPEN` | 数据目录属主与运行用户不一致。`chown -R www:www /www/ocw-data`（运行用户是 www 时）。 |
| 启动报 `Cannot find module better-sqlite3` 或 `NODE_MODULE_VERSION` 不匹配 | 构建与运行使用的 Node 版本不同。用 Node 22 重新 `npm ci`（或 `npm rebuild better-sqlite3`），并确认启动脚本/Node 项目选择的是 22.x。 |
| `better-sqlite3` 安装失败 | 安装 `build-essential python3`（CentOS 为 `gcc-c++ make python3`），或用第 2.2 节的二进制镜像重试。 |
| 宝塔终端里 `node -v` 不是 22 | 在「Node 版本管理器」设置默认版本，或启动脚本改用 Node 22 绝对路径。 |
| 访问 `http://服务器IP:4310` 能打开但没有登录就直接看到工作台数据 | 异常：确认没有绕过认证（升级后应出现登录页/创建管理员页）；若仍异常请检查 `dist/cli.mjs` 是否为最新构建。 |
| 改了反向代理配置又被还原 | 宝塔重新保存代理表单会重写 `proxy/*.conf`。修改后确认 `Host $host`、`X-Forwarded-Proto`、SSE 缓冲配置仍在；或在面板代理设置中保存后再手工检查文件。 |
| 升级后页面 404 或提示 Web UI not built | `dist/web` 未构建。重新执行 `npm run build` 并确认 `dist/web/index.html` 存在，再重启进程。 |

---

## 12. 安全清单（宝塔版）

- [ ] 部署后已立即打开页面创建管理员用户名和密码；密码足够强、不与其他服务共用。
- [ ] 远程访问方式已明确：直接访问时防火墙/云安全组仅对需要来源放行 4310 且优先 HTTPS；或使用 HTTPS 反向代理 / `--host 127.0.0.1` + SSH 隧道。
- [ ] 进程以 `www`（或专用低权限用户）运行，`/www/ocw-data` 权限 `700` 且属主一致；`auth.json`、`accounts.json`、`channels.json` 权限 600。
- [ ] 域名访问通过 Nginx 反代并启用 HTTPS，代理保留原始 Host、传递 `X-Forwarded-Proto`，并建议叠加 IP 白名单 / VPN / Basic Auth。
- [ ] 使用 Console **Read only** 只读 API key；`ocw.env` 权限 640、属主 `root:www`。
- [ ] 宝塔计划任务每日备份 `/www/ocw-data`（含 `auth.json`），备份目录与压缩包仅管理员可读。
- [ ] 宝塔面板本身已改端口、强密码、面板 SSL、限制访问 IP。
