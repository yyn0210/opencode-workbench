# 使用宝塔面板部署 OpenCode Workbench

适用环境：Linux 宝塔面板 8.x / 9.x（Nginx），服务器可访问外网。不同宝塔版本的菜单名称可能略有差异，文中会同时给出界面路径和等价的手动命令。

> 先明确一个关键约束：OpenCode Workbench **没有登录鉴权**，只监听 `127.0.0.1:4310`，并且应用层只接受 Host/Origin 为 `localhost`、`127.0.0.1`、`::1` 的请求。
>
> 因此**不能**像普通宝塔 Node 项目那样在面板里「绑定域名 / 开启外网映射」直接访问（会返回 `403 forbidden host`），也**不要**在宝塔防火墙放行 4310。推荐：宝塔只负责托管 Node 进程，访问用 **SSH 隧道**；如需域名访问，用宝塔 Nginx 反向代理并**改写 Host、删除 Origin**，再加密码访问或 IP 白名单。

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

数据目录存放 `workbench.db`、`accounts.json`、`channels.json`（含 API key、SMTP 密码、企业微信 webhook），**不要放在网站根目录下**，建议 `/www/ocw-data`：

```bash
mkdir -p /www/ocw-data
chown www:www /www/ocw-data
chmod 700 /www/ocw-data
```

> 后续如果选择以其他用户（例如 `root` 或自建用户）运行进程，请让数据目录属主与运行用户一致，否则写数据库会报 `EACCES` / `SQLITE_CANTOPEN`。

---

## 4. 启动脚本与环境变量

### 4.1 账号配置：推荐用 Web 页面添加

最省事的方式是：**先按第 5 节启动服务，再通过 SSH 隧道或第 6 节的域名打开 Web 界面**，在「账号」页填入账号名称和只读 Console API key（`oc_sk_...`）。账号会保存到 `/www/ocw-data/accounts.json`（程序自动设为 `0600`），不需要在宝塔里配置任何环境变量。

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
  --host 127.0.0.1 --port 4310 --data-dir /www/ocw-data
EOF
chmod 750 /www/wwwroot/opencode-workbench/start-ocw.sh
chown www:www /www/wwwroot/opencode-workbench/start-ocw.sh
```

> 把 `/www/server/nodejs/v22.xx.x/bin/node` 替换成实际路径。启动参数固定监听 `127.0.0.1:4310`，不要改成 `0.0.0.0`。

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
| 启动命令 | `bash /www/wwwroot/opencode-workbench/start-ocw.sh`（若面板不支持自定义命令，则填 `node dist/cli.mjs serve --host 127.0.0.1 --port 4310 --data-dir /www/ocw-data`，并确保 Node 版本选 22.x） |
| 端口 | `4310`（仅用于面板识别，**不要**据此放行防火墙） |
| 运行用户 | `www`（需与数据目录属主一致；或选自定义用户并同步 `chown`） |

保存并启动。启动后在面板日志里应看到：

```text
OpenCode Workbench listening on http://127.0.0.1:4310
```

**重要提示：**

- **不要**在这个 Node 项目里开启「域名管理 / 外网映射 / 绑定域名」——宝塔默认会把上游 `Host` 设成你的域名，应用会返回 `403 forbidden host`。域名访问请用第 6.2 节的手动反向代理。
- 如果宝塔自动在「安全 → 防火墙」里放行了 `4310`，请删掉该规则；只需要服务器本机可访问 4310。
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

期望返回包含 `"ok":true` 的 JSON，且 `accounts.total` 等于账号数（首次启动若尚未添加账号则为 0）。同时确认进程只监听本机：

```bash
ss -ltnp | grep 4310
```

应看到 `127.0.0.1:4310`，而不是 `0.0.0.0:4310` 或 `*:4310`。

---

## 6. 访问方式

### 6.1 SSH 隧道（推荐，最安全简单）

在本地电脑执行：

```bash
ssh -N -o ServerAliveInterval=30 -L 4310:127.0.0.1:4310 root@你的服务器IP
```

保持终端不断开，本地浏览器访问：<http://127.0.0.1:4310>。

- 不需要域名、SSL、Nginx 反代，也不用手动处理 Host/Origin 校验。
- 若本地 4310 被占用，可改成 `-L 14310:127.0.0.1:4310`，访问 <http://127.0.0.1:14310>。
- 宝塔面板的 SSH 端口若不是 22，加 `-p 端口`。

### 6.2 宝塔 Nginx 反向代理 + 域名（需改写 Host、删除 Origin）

适合希望直接用域名打开的场景。**必须配合密码访问或 IP 白名单**，因为应用本身没有登录鉴权。

#### 步骤 1：在宝塔添加站点

1. **网站 → 添加站点**，填写域名（例如 `ocw.example.com`），根目录可以随便建一个空目录（如 `/www/wwwroot/ocw-proxy`，不会被实际使用）；PHP 版本选「纯静态」；不要创建数据库/FTP。
2. **SSL**：在站点设置里申请 Let's Encrypt 证书并开启「强制 HTTPS」。
3. 确认域名已解析到服务器公网 IP，且云厂商安全组/宝塔防火墙放行 80、443。

#### 步骤 2：添加反向代理并修改配置

1. 站点设置 → **反向代理 → 添加反向代理**：
   - 代理名称：`ocw`
   - 目标 URL：`http://127.0.0.1:4310`
   - 发送域名：可填 `127.0.0.1:4310`（不同版本叫法不同，若没有可留空，下一步会手动写）
2. 保存后，在反向代理列表点「配置文件/编辑配置文件」，把生成的 `location` 块替换为下面这段（宝塔不同版本生成形式略不同，核心是这 9 行指令）：

```nginx
location ^~ / {
    proxy_pass http://127.0.0.1:4310;
    proxy_http_version 1.1;

    # 关键 1：应用只接受本机 Host，必须覆盖为 127.0.0.1:4310
    proxy_set_header Host 127.0.0.1:4310;
    # 关键 2：删除浏览器带来的 Origin，否则写接口会 403 forbidden origin
    proxy_set_header Origin "";

    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Connection "";

    # 关键 3：SSE 实时推送（/api/events）需要关闭缓冲并延长超时
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
}
```

对应的配置文件通常在：

- 站点配置：`/www/server/panel/vhost/nginx/ocw.example.com.conf`
- 反向代理配置：`/www/server/panel/vhost/nginx/proxy/ocw.example.com/*.conf`

保存后执行 `nginx -t` 并在宝塔重载 Nginx（或终端 `nginx -s reload`）。

> 注意：如果同一 `location` 里还残留宝塔自动生成的 `proxy_set_header Host $host;`，请删除或改成上文的固定 Host；否则 Host 校验仍会失败。
> 另外宝塔在重新保存反向代理表单时可能重写该配置文件，修改后请点开配置文件确认三条关键指令仍在。

#### 步骤 3：加访问保护（必做）

任选其一或叠加使用：

- **密码访问**：站点设置 → 访问限制/密码访问（不同版本叫法：密码访问 / 认证），添加用户名密码（即 Nginx Basic Auth）。
- **IP 白名单**：宝塔「安全 → 防火墙」或站点 Nginx 配置里只放行公司/家庭出口 IP。
- **仅内网 / VPN 访问**：域名只解析到内网地址，或通过 VPN 接入后再访问。

#### 步骤 4：验证

浏览器打开 `https://ocw.example.com`：

- 输入密码后应能看到工作台界面；
- 打开总览页等待几十秒，SSE 应能实时更新（Network 面板里 `/api/events` 保持长连接）；
- 在「账号」或「设置」页执行一次写操作（保存设置/添加账号），能成功保存说明 Origin 已正确删除且 `X-OCW-Confirm` 正常透传；若返回 `403 forbidden origin`，回查 `proxy_set_header Origin "";` 是否生效。

---

## 7. 防火墙与安全

- 宝塔 **安全 → 防火墙** 中**不要**放行 `4310`；如已自动加入请删除。
- 云服务器（阿里云/腾讯云/华为云等）的**安全组**同样只放行 22（或自定义 SSH 端口）、80、443、宝塔面板端口，**不要**放行 4310。
- `/www/ocw-data` 权限 `700`，属主与运行用户一致；`accounts.json`、`channels.json` 由程序写为 `0600`；不要把数据目录放到 `/www/wwwroot` 站点目录下。
- 使用 OpenCode Console 的 **Read only** 只读 key，不要用具备推理/写入权限的 key。
- 域名访问必须加密码访问 / IP 白名单 / VPN；SSH 隧道则不暴露任何 Web 入口。
- 宝塔面板本身也建议：修改默认端口、强密码、开启面板 SSL、限制面板访问 IP。

---

## 8. 首次使用

通过隧道或域名打开 Web 后：

1. **账号**：添加账号名称 + 只读 API key（`oc_sk_...`），点击「校验并添加」；可添加多个。用 `ocw.env` 注入的账号会显示为环境变量（只读）。
2. **总览**：点刷新或等一次轮询（默认 45 秒），确认出现 5h / 周 / 月额度。
3. **设置**：按需调整轮询间隔（5–600 秒）、通知总开关。
4. **通知渠道**：添加邮箱 SMTP 或企业微信机器人，点「测试发送」验证。注意云服务器一般封 25 端口，SMTP 请用 587（`secure=false`，STARTTLS）或 465（`secure=true`）。

宝塔终端里也可以用 CLI 检查（切到 www 用户并确保 Node 22）：

```bash
su -s /bin/bash www -c '/www/server/nodejs/v22.xx.x/bin/node /www/wwwroot/opencode-workbench/dist/cli.mjs status --data-dir /www/ocw-data'
su -s /bin/bash www -c '/www/server/nodejs/v22.xx.x/bin/node /www/wwwroot/opencode-workbench/dist/cli.mjs watch --once --data-dir /www/ocw-data'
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

# 账号与通知渠道密钥
for f in accounts.json channels.json; do
  [ -f "$DATA/$f" ] && cp -p "$DATA/$f" "$TMP/$f"
done

umask 077
tar -czf "$BACKUP_DIR/ocw-$(date +%F-%H%M).tar.gz" -C "$TMP" .
chmod 600 "$BACKUP_DIR"/ocw-*.tar.gz

# 只保留最近 30 天
find "$BACKUP_DIR" -name 'ocw-*.tar.gz' -mtime +30 -delete
```

- 备份包含 API key、SMTP 密码、企业微信 webhook，属于机密数据：`/www/backup/ocw` 权限 `700`，压缩包 `600`；如需异地保存请先加密（如 `gpg`/`age`）再同步。
- 恢复：停止 Node 项目 → 解压备份包覆盖 `/www/ocw-data/` 下对应文件 → `chown -R www:www /www/ocw-data`、`chmod 700 /www/ocw-data`、`chmod 600 accounts.json channels.json` → 启动。

---

## 11. 宝塔部署常见问题

| 现象 | 原因与处理 |
|---|---|
| 访问域名返回 `{"error":"forbidden host"}` | 反向代理把 Host 转发成了域名。在 Nginx 代理配置里设置 `proxy_set_header Host 127.0.0.1:4310;`，删除 `Host $host`；并确保没有启用宝塔 Node 项目的「域名映射」。 |
| 添加账号/保存设置返回 `{"error":"forbidden origin"}` | 代理未删除浏览器 Origin 头。在代理配置里加 `proxy_set_header Origin "";`，重载 Nginx。 |
| 域名 502 Bad Gateway | Node 进程未运行或端口不对。在宝塔 Node 项目/PM2/Supervisor 查看日志；确认 `ss -ltnp \| grep 4310` 有监听，且是 `127.0.0.1:4310`。 |
| `curl 127.0.0.1:4310/api/health` 正常，但网页打不开 | 反向代理未生效或 SSL/防火墙问题；检查 Nginx 配置与域名解析、放行 443。 |
| 页面实时数据不更新 / SSE 断线 | 代理未关闭缓冲或超时太短。确认 `proxy_buffering off;`、`proxy_cache off;`、`proxy_read_timeout 3600s;`、`proxy_http_version 1.1;`、`proxy_set_header Connection "";`。 |
| 启动报 `EACCES` / `SQLITE_CANTOPEN` | 数据目录属主与运行用户不一致。`chown -R www:www /www/ocw-data`（运行用户是 www 时）。 |
| 启动报 `Cannot find module better-sqlite3` 或 `NODE_MODULE_VERSION` 不匹配 | 构建与运行使用的 Node 版本不同。用 Node 22 重新 `npm ci`（或 `npm rebuild better-sqlite3`），并确认启动脚本/Node 项目选择的是 22.x。 |
| `better-sqlite3` 安装失败 | 安装 `build-essential python3`（CentOS 为 `gcc-c++ make python3`），或用第 2.2 节的二进制镜像重试。 |
| 宝塔终端里 `node -v` 不是 22 | 在「Node 版本管理器」设置默认版本，或启动脚本改用 Node 22 绝对路径。 |
| 访问 `http://服务器IP:4310` 能打开 | 危险信号：说明进程监听在 `0.0.0.0` 或被反代暴露。改为 `--host 127.0.0.1` / 启动脚本固定 `127.0.0.1`，删除防火墙 4310 放行。 |
| 改了反向代理配置又被还原 | 宝塔重新保存代理表单会重写 `proxy/*.conf`。修改后确认三条关键指令仍在；或在面板代理设置中保存后再手工检查文件。 |
| 升级后页面 404 或提示 Web UI not built | `dist/web` 未构建。重新执行 `npm run build` 并确认 `dist/web/index.html` 存在，再重启进程。 |

---

## 12. 安全清单（宝塔版）

- [ ] 宝塔防火墙与云安全组**未放行** 4310；服务只监听 `127.0.0.1:4310`。
- [ ] 进程以 `www`（或专用低权限用户）运行，`/www/ocw-data` 权限 `700` 且属主一致。
- [ ] 未启用 Node 项目的域名映射；域名访问通过手动 Nginx 反代，且已设置 `Host 127.0.0.1:4310` 与 `Origin ""`。
- [ ] 域名访问启用 HTTPS + 密码访问 / IP 白名单 / VPN。
- [ ] 使用 Console **Read only** 只读 API key；`ocw.env` 权限 640、属主 `root:www`。
- [ ] 宝塔计划任务每日备份 `/www/ocw-data`，备份目录与压缩包仅管理员可读。
- [ ] 宝塔面板本身已改端口、强密码、面板 SSL、限制访问 IP。
