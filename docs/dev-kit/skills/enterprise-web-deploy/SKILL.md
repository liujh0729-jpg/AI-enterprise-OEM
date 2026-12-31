---
name: enterprise-web-deploy
description: >
  Deploy the OEM Enterprise platform on a Linux server: Next.js frontend, Hono +
  Prisma backend, MySQL 8 or PostgreSQL, Nginx, required awbot-remote pairing/relay
  service, and optional GEO worker, coturn and upgrade-agent. Includes minimal
  service selection for 4-core 4GB servers, production build, environment files,
  first-time schema setup, admin seeding, systemd, Docker Compose, Nginx routing,
  health checks, backup, migration and upgrade. Use only for server deployment;
  do not cover the AWBotDSH desktop client, Android/AWBot mobile app or mini-programs.
---

# enterprise-web-deploy

## 适用范围与最小化服务选择

本技能部署 OEM 平台的**服务端**。`awbot-remote` 是必需服务；`GEO worker`、`coturn`、`upgrade-agent` 为非必选服务。

| 服务 | 端口 | 是否必需 | 作用 | 启动条件 |
|---|---|---|---|---|
| web（Next.js） | 15890 | 必需 | 平台页面 | 始终 |
| api（Hono + Prisma） | 1690 | 必需 | 业务接口 | 始终 |
| 数据库（MySQL 8 / PostgreSQL 16 二选一） | 3306 / 5432 | 必需 | 业务数据 | 始终 |
| Nginx | 80 / 443 | 必需 | HTTPS 与路径反代 | 始终（生产） |
| awbot-remote | 8081 | 必需 | AWBotDSH ↔ 手机配对信令与 Remote 中继 | 始终，且后端需配置内部密钥 |
| GEO worker | 1695 | 非必选 | GEO 采集 / SEO 后台任务 | 使用营销 GEO 采集或 GEO 独立站时启动 |
| coturn | 3478、49160-49200 | 非必选 | WebRTC 跨 NAT TURN 中继 | 手机与主机无法直连时启用 |
| upgrade-agent | 无对外端口 | 非必选 | 宿主机 Docker 一键升级助手 | 需要后台「平台升级」一键重建 api/web 时启用 |

**最小化部署（4 核 4G 推荐）**：只运行 **Nginx + web + api + 数据库 + awbot-remote**。不启动 `GEO worker`、`coturn`、`upgrade-agent`；关闭不需要的后台功能，以减少内存和端口占用。

4 核 4G 注意事项：

- 构建比运行更吃内存：前端/后端构建脚本默认 `--max-old-space-size=10240`，4G 机器直接 `pnpm build` 容易 OOM。优先在 8G 以上机器或 CI 构建后传产物；否则至少加 4~8G swap 并降低 `NODE_HEAP_MB`（接受构建变慢和失败风险）。
- 运行时建议给系统加 2G swap 兜底；调小 `DB_POOL_SIZE`（如 `5`）并限制 MySQL `innodb_buffer_pool_size`；数据库尽量独立部署或使用云数据库，给应用留内存。
- 仅适合小团队/低并发验收；若启用 GEO worker、大量 Agent 长连接、文件上传或高并发访问，建议升到 4 核 8G 及以上。

**不在范围**：AWBotDSH 桌面/客户端、Android/AWBot 手机客户端、小程序源码与发布、客户端下载地址配置。`services/ds-harness-remote` 是上游 Remote 插件源码，不是平台 Compose 服务。

事实源：

- `docs/OEM平台部署文档-2026.12.22.md`（完整步骤与逐项说明）
- `docs/awbot-remote部署指南.md`、`docs/系统部署指南.md`、`docs/deployment-security.md`
- `docker-compose.yml`、`package.json`、`scripts/*`、`infra/nginx/enterprise.conf`

## 方式选择

- **生产推荐**：源码生产部署（第 2 节）＋ Nginx ＋ systemd。
- **Docker Compose**：仓库自带的 `docker-compose.yml` 是演示/单机验收编排（api/web 以开发模式运行，web 使用 `next dev`），不要直接当作公网生产配置；最小化部署启动 `mysql api awbot-remote web`（第 3 节）。

## 1. 前置条件

| 项目 | 要求 |
|---|---|
| 系统 | Linux（Ubuntu 22.04+ / Debian 12+ 推荐） |
| Node.js | ≥ 24（仓库声明 `.node-version`） |
| pnpm | ≥ 10，建议 `pnpm@10.33.0` |
| 数据库 | MySQL 8 或 PostgreSQL 16，二选一 |
| 反向代理 | Nginx |
| 工具 | git、curl、openssl、rsync/tar |
| 目录 | 示例 `/opt/oem-enterprise`，运行用户示例 `oem` |

域名与防火墙：

- DNS 指向服务器，80/443 可访问（生产必须 HTTPS）。
- 公网只开放 `80/tcp`、`443/tcp`。
- `1690`（api）、`15890`（web）、`8081`（awbot-remote）、`1695`（GEO worker）、`3306/5432`（数据库）只绑 `127.0.0.1` 或内网，不要暴露公网。
- 启用 coturn 时才额外放行 `3478/udp`、`3478/tcp`、`49160-49200/udp`。

## 2. 方式 A：源码生产部署（推荐）

### 2.1 放代码并安装依赖

```bash
sudo mkdir -p /opt/oem-enterprise
sudo chown <运行用户>:<运行用户> /opt/oem-enterprise
cd /opt/oem-enterprise
git clone <仓库地址> .
node -v                      # >= 24
corepack enable
corepack prepare pnpm@10.33.0 --activate
pnpm install --frozen-lockfile
```

### 2.2 准备数据库

创建 MySQL 8 或 PostgreSQL 16 业务库与账号。**生产库名必须带 `prod` / `production` / `live` / `release` 标记**，不能带 `test` / `dev` / `staging` / `local`（生产环境守卫会按库名拒绝误连）。

MySQL 示例：

```sql
CREATE DATABASE enterprise CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'enterprise'@'%' IDENTIFIED BY '<强随机密码>';
GRANT ALL PRIVILEGES ON enterprise.* TO 'enterprise'@'%';
FLUSH PRIVILEGES;
```

PostgreSQL 示例：

```sql
CREATE DATABASE enterprise;
CREATE USER enterprise WITH PASSWORD '<强随机密码>';
GRANT ALL PRIVILEGES ON DATABASE enterprise TO enterprise;
```

### 2.3 创建后端生产环境文件

创建 `/opt/oem-enterprise/backend/.env.production`，权限 `600`、属主为运行用户：

```dotenv
ENTERPRISE_ENV=production
NODE_ENV=production

# MySQL 8 / PostgreSQL 二选一，DB_PROVIDER 必须与 DATABASE_URL 协议一致
DB_PROVIDER=mysql
DATABASE_URL=mysql://enterprise:<URL编码后的密码>@127.0.0.1:3306/enterprise
# DB_PROVIDER=postgres
# DATABASE_URL=postgresql://enterprise:<URL编码后的密码>@127.0.0.1:5432/enterprise?schema=public

HOST=127.0.0.1
PORT=1690

JWT_SECRET=<openssl rand -base64 48>
JWT_ISSUER=oem-enterprise
EXTERNAL_CRED_KEY=<openssl rand -base64 48>

SITE_URL=https://www.example.com
CORS_ORIGIN_PATTERNS=https://www.example.com

DEV_AUTO_LOGIN=false
AUTH_COOKIE_SECURE=true

# awbot-remote 内部通信（必填，与 awbot-remote 使用同一个值）
AWBOT_REMOTE_URL=http://127.0.0.1:8081
AWBOT_REMOTE_INTERNAL_SECRET=<openssl rand -hex 32>

AIWORKIN_ENABLED=true
AIWORKIN_BASE_URL=https://api.aiworkin.com
AIPDD_KEY_VERIFY=off

# 可选：仅在启用 GEO worker 时使用
GEO_WORKER_PORT=1695
```

注意：

- 生产只读取 `backend/.env.production`（或 `.env.production.local`），**不会回退到 `backend/.env`**；POSIX 下文件权限必须是 `600`。
- 若目录里残留开发用 `backend/.env` / `.env.local`，且其中的数据库或环境标记与生产冲突，生产启动会被拒绝；清理开发文件或保持同指向同标记。
- `EXTERNAL_CRED_KEY` 一旦用于生产并保存过密文凭据，不能直接替换；`JWT_SECRET` 与 `EXTERNAL_CRED_KEY` 不要复用。
- `AWBOT_REMOTE_URL` 同机非容器用 `http://127.0.0.1:8081`，Compose 用 `http://awbot-remote:8081`，跨机用内网地址；**不要填公网域名**。

校验环境文件（不连库）：

```bash
cd /opt/oem-enterprise
node scripts/production-database.mjs check --environment production \
  --env-file /opt/oem-enterprise/backend/.env.production
```

### 2.4 创建前端生产环境

从 `frontend/.env.production.example` 复制为 `frontend/.env.production`，并确保在 `pnpm build` 前就位：

```dotenv
ENTERPRISE_ENV=production
NODE_ENV=production
NEXT_PUBLIC_AIWORKIN_URL=https://www.aiworkin.com
BACKEND_URL=http://127.0.0.1:1690
```

`BACKEND_URL` 供 Next 在生产下转发 `/s/:code` 与 `/geo-site/*` 到后端（默认即 `http://127.0.0.1:1690`）。

### 2.5 空库首次建表

已有数据的生产库不要执行这一步，改用第 4 节的 `pnpm production:migrate`。空库初始化执行（MySQL 走 `migrate deploy`，PostgreSQL 自动派生 schema 后 `db push`，同时生成对应方言 Prisma Client）：

```bash
cd /opt/oem-enterprise
node --input-type=module -e "
import { loadEnvironment } from './scripts/lib/enterprise-environment.mjs';
import { applySchema } from './scripts/lib/schema-deploy.mjs';
const { env } = loadEnvironment({ environment: 'production', backendDir: './backend' });
const dialect = applySchema({ backendDir: './backend', env, generate: true });
console.log('schema applied:', dialect);
"
```

### 2.6 构建

```bash
cd /opt/oem-enterprise
pnpm build
```

`pnpm build` 依次构建 `@enterprise/finance-core` → `@enterprise/contracts` → 后端 `backend/dist` → 前端 `next build`。

### 2.7 创建平台管理员（首次必须）

管理员不会自动创建。可临时在 shell 导出 `ADMIN_USERNAME` / `ADMIN_PASSWORD`（不写入仓库），生产启动包装脚本会把生产环境文件和当前 shell 变量一起传给 `seed-admin.ts`：

```bash
cd /opt/oem-enterprise
export ADMIN_USERNAME=admin
export ADMIN_PASSWORD='<强密码>'
pnpm --filter aiworkin-enterprise-api exec node ../scripts/run-with-environment.mjs \
  --environment production -- tsx scripts/seed-admin.ts
unset ADMIN_PASSWORD
```

已存在管理员时默认跳过；需要重置密码并强制首登改密时加 `--reset`。登录后立即修改密码。

### 2.8 配置 awbot-remote 并设置 systemd

`awbot-remote` 依赖服务端依赖，先安装：

```bash
cd /opt/oem-enterprise/services/awbot-remote
npm ci --omit=dev
```

创建 `/etc/oem/oem-remote.env`（权限 `600`，属主 `oem`）：

```dotenv
DSH_SERVER_PORT=8081
DSH_SERVER_HOST=127.0.0.1
DSH_SERVER_DATA_FILE=/opt/oem-enterprise/data/awbot-remote-state.json
AIPDD_PLATFORM_URL=http://127.0.0.1:1690
DSH_SERVER_PUBLIC_URL=https://www.example.com
AWBOT_REMOTE_INTERNAL_SECRET=<与 backend/.env.production 中的值完全相同>
```

`DSH_SERVER_PUBLIC_URL` 必须是纯 origin（`https://www.example.com`，不能带路径/查询串）。`AWBOT_REMOTE_INTERNAL_SECRET` 为空会导致 `BINDING_DISABLED`，两端不一致会导致 `BINDING_DENIED`。

`/etc/systemd/system/oem-api.service`：

```ini
[Unit]
Description=OEM Enterprise API
After=network.target
Wants=network-online.target

[Service]
Type=simple
User=oem
Group=oem
WorkingDirectory=/opt/oem-enterprise
Environment=HOME=/home/oem
ExecStartPre=/usr/local/bin/node /opt/oem-enterprise/scripts/production-database.mjs check --environment production --env-file /opt/oem-enterprise/backend/.env.production
ExecStart=/usr/local/bin/pnpm --filter aiworkin-enterprise-api start:prod
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/oem-web.service`：

```ini
[Unit]
Description=OEM Enterprise Web
After=network.target oem-api.service
Wants=oem-api.service

[Service]
Type=simple
User=oem
Group=oem
WorkingDirectory=/opt/oem-enterprise
Environment=HOME=/home/oem
ExecStart=/usr/local/bin/pnpm --filter aiworkin-enterprise-web start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/oem-remote.service`：

```ini
[Unit]
Description=OEM Enterprise awbot-remote
After=network.target oem-api.service
Wants=oem-api.service

[Service]
Type=simple
User=oem
Group=oem
WorkingDirectory=/opt/oem-enterprise/services/awbot-remote
EnvironmentFile=/etc/oem/oem-remote.env
ExecStart=/usr/local/bin/npx tsx src/main.ts
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

**非必选**：启用 GEO worker 时再增加 `oem-worker.service`，`ExecStart=/usr/local/bin/pnpm --filter aiworkin-enterprise-api worker:prod`；不启用就不创建。

```bash
sudo mkdir -p /etc/oem /opt/oem-enterprise/data
sudo chmod 600 /etc/oem/oem-remote.env
sudo chown oem:oem /etc/oem/oem-remote.env
sudo systemctl daemon-reload
sudo systemctl enable --now oem-api oem-web oem-remote
# 非必选（使用 GEO 时）：sudo systemctl enable --now oem-worker
sudo systemctl status oem-api oem-web oem-remote --no-pager
```

### 2.9 Nginx（Web + awbot-remote）

在 `infra/nginx/enterprise.conf` 基础上配置；最小化 Web+Remote 需要以下路径分派：

```nginx
server {
    listen 80;
    server_name www.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name www.example.com;

    ssl_certificate     /etc/nginx/ssl/www.example.com.pem;
    ssl_certificate_key /etc/nginx/ssl/www.example.com.key;

    client_max_body_size 16m;
    proxy_read_timeout 95s;

    # awbot-remote：配对入口与 WebSocket 中继
    location = /pair {
        proxy_pass http://127.0.0.1:8081;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
    }

    location /ws/v1/ {
        proxy_pass http://127.0.0.1:8081;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    # 平台自己的 /api/v1 精确路径必须先落回后端，其余 /api/v1/* 归 awbot-remote
    location /api/v1/mcp         { proxy_pass http://127.0.0.1:1690; proxy_set_header Host $host; }
    location /api/v1/data-tables { proxy_pass http://127.0.0.1:1690; proxy_set_header Host $host; }
    location /api/v1/hardware    { proxy_pass http://127.0.0.1:1690; proxy_set_header Host $host; }
    location /api/v1/crm         { proxy_pass http://127.0.0.1:1690; proxy_set_header Host $host; }

    location /api/v1/ {
        proxy_pass http://127.0.0.1:8081;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_read_timeout 300s;
    }

    # 平台接口（Agent 对话是 SSE：关闭缓冲并给足超时）
    location /api/ {
        proxy_pass http://127.0.0.1:1690;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 300s;
    }

    # 素材上传与数字资产上传（后端上限 1GB）
    location /api/backend/enterprise/content/uploads {
        proxy_pass http://127.0.0.1:1690;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        client_max_body_size 1g;
        proxy_request_buffering off;
        proxy_read_timeout 600s;
    }

    location /api/backend/enterprise/content/digital-assets/upload {
        proxy_pass http://127.0.0.1:1690;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        client_max_body_size 1g;
        proxy_request_buffering off;
        proxy_read_timeout 600s;
    }

    # 前端页面
    location / {
        proxy_pass http://127.0.0.1:15890;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

启用 GEO 独立站（泛子域/自定义域名）时再合并 `infra/nginx/geo-site.conf`；未启用不要添加 `default_server` 站点段。`coturn` 是可选服务，只有启用时才配置 TURN/STUN 环境变量与端口。

### 2.10 健康检查与首次登录

```bash
curl -s http://127.0.0.1:1690/health
curl -s http://127.0.0.1:1690/health/ready
curl -s http://127.0.0.1:1690/health/version
curl -si http://127.0.0.1:8081/api/v1/auth/oauth/providers | head -10
curl -si https://www.example.com/api/site-config | head -5
curl -si https://www.example.com/login | head -5

# 假绑定码 0000-0000，不消费真实码；返回其它 JSON 错误说明内部密钥链路正常
curl -s -X POST https://www.example.com/api/v1/bind/claim \
  -H 'content-type: application/json' -d '{"v":1,"code":"0000-0000","devices":[]}'
```

预期：`/health` 为 up，`/health/ready` 返回 200 且 ready，`awbot-remote` providers 返回 200 JSON，`/api/site-config` 与 `/login` 返回 200。若 `bind/claim` 返回 `BINDING_DISABLED` 表示内部密钥为空，`BINDING_DENIED` 表示两端密钥不一致。

登录 `https://www.example.com/login` 后按后台顺序初始化：

1. **系统与内容 → 系统设置 → 站点设置**：填写站点域名（`https://www.example.com`，优先级高于 `SITE_URL`）。
2. **系统设置 → 账号与登录**：选择注册方式、登录方式、密码重置方式；启用邮箱/短信前先配置 SMTP / 阿里云短信。
3. 按需配置 **模型服务 → API Key 管理 / 模型设置**、**文件存储（OSS）** 等业务凭据；密文凭据保存后只回掩码。

## 3. 方式 B：Docker Compose（最小化：mysql + api + awbot-remote + web）

```bash
cd /opt/oem-enterprise
pnpm setup:env
# 管理员密码只显示一次，立即保存；secrets/ 目录权限由脚本设为 700/600
wc -c secrets/awbot_remote_internal_secret     # 必须 > 0
docker compose up -d --build mysql api awbot-remote web
docker compose ps
# 首次启动 api 会自动执行迁移；随后创建平台管理员
# ADMIN_USERNAME 在 .env（默认 admin），密码在 secrets/admin_password
docker compose exec api pnpm --filter aiworkin-enterprise-api exec tsx scripts/seed-admin.ts
```

访问 `http://服务器IP:15890`（仅验收；公网生产请按第 2 节或把镜像改为生产构建）。

非必选服务的启用方式：

```bash
# 仅跨 NAT 中继需要：先在根 .env 配置 AWBOT_TURN_SECRET / AWBOT_TURN_EXTERNAL_IP / AWBOT_TURN_URLS / AWBOT_STUN_URLS
docker compose --profile turn up -d coturn

# 仅需要后台「平台升级」一键重建 api/web 时启用（独立容器持 docker.sock）
docker compose --profile upgrade up -d
```

注意：

- 最小化部署只启动 `mysql api awbot-remote web`；`coturn`、`upgrade-agent` 非必选，不要默认启动。
- 默认 Compose 以开发模式运行，且 ports 会映射到所有网卡；至少用防火墙封住 1690/15890/8081/13306，或改为只绑定 `127.0.0.1`。
- 修改 `secrets/*` 或环境变量后需 `docker compose up -d --force-recreate api awbot-remote web`。
- `docker compose down` 不删除数据卷；不要执行 `down -v`。

## 4. 备份、迁移与升级

```bash
cd /opt/oem-enterprise

# 日常备份：备份目录必须是绝对路径、权限 700
pnpm production:backup --backup-dir /opt/backup/oem-enterprise

# 已有生产库迁移：先备份，再带 manifest 迁移（备份需 24 小时内且校验目标/SHA-256）
pnpm production:migrate --backup-manifest /opt/backup/oem-enterprise/<刚生成的>.json
```

代码升级顺序：

```bash
git pull
pnpm install --frozen-lockfile
# 如本次包含 schema 变更，先执行上面的 production:backup + production:migrate
pnpm build
sudo systemctl restart oem-api oem-web oem-remote
# 非必选（使用 GEO 时）：sudo systemctl restart oem-worker
curl -s http://127.0.0.1:1690/health/ready
```

不要对已有数据的生产库直接使用 `pnpm prisma:migrate:deploy`：生产环境守卫会拒绝并提示使用带备份清单的 `pnpm production:migrate`。根密钥轮换先评估 `EXTERNAL_CRED_KEY` 已存密文的重新加密，不能直接替换；修改 `AWBOT_REMOTE_INTERNAL_SECRET` 后必须同时重启 api 与 awbot-remote。

## 5. 常见故障排查

| 现象 | 排查 |
|---|---|
| 后端起不来，提示 `JWT_SECRET` / `EXTERNAL_CRED_KEY` / `DATABASE_URL` 未配置 | 确认通过 `start:prod` 启动、`backend/.env.production` 存在且权限 600 |
| 生产启动报环境文件权限/字段错误 | `chmod 600 backend/.env.production`；确认 `ENTERPRISE_ENV=production`、`NODE_ENV=production`、`DEV_AUTO_LOGIN=false`，库名不为开发/测试库 |
| `/health/ready` 非 200 | 检查数据库运行、连接串/账号权限、`journalctl -u oem-api -f` |
| 浏览器页面 502/404 | 检查 Nginx `/` → 15890、`/api/` → 1690，以及 `oem-web`/`oem-api` 状态 |
| 登录页图形验证码不显示 | 检查 `/api/auth/captcha` 经域名是否返回 JSON；确认 `/api/` 反向代理 |
| 上传大文件 413 | 检查 Nginx 两条上传 location 的 `client_max_body_size 1g` 与后端 1GB 上限 |
| Agent 对话卡住/流式返回被截断 | `/api/` 未关闭 `proxy_buffering` / `proxy_cache` 或超时过短 |
| 客户端配对报 `The Server returned invalid JSON` / HTML 502 | `awbot-remote` 未运行或 Nginx `/api/v1/` 未转发到 8081 |
| 配对返回 `BINDING_DISABLED` / `BINDING_DENIED` | 内部密钥为空或两端不一致：统一 `AWBOT_REMOTE_INTERNAL_SECRET` 后同时重启 api 与 awbot-remote |
| WebSocket 连接断开 | Nginx `/ws/v1/` 未开启 Upgrade 或超时 < 75s |
| 设备列表/解绑失败 | 后端 `AWBOT_REMOTE_URL` 是否指向内网/本机 8081 而非公网域名 |
| 数据库方言错配 | `DB_PROVIDER` 与 `DATABASE_URL` 协议一致；不要混用 MySQL/PG schema |

## 6. 上线前安全清单

- [ ] `JWT_SECRET`、`EXTERNAL_CRED_KEY`、`AWBOT_REMOTE_INTERNAL_SECRET`、数据库密码均为强随机值，未进入 Git/日志/聊天。
- [ ] `backend/.env.production`、`/etc/oem/oem-remote.env`、备份目录/文件权限收紧，运行用户与属主一致。
- [ ] 全站 HTTPS，`AUTH_COOKIE_SECURE=true`、`NODE_ENV=production`、`DEV_AUTO_LOGIN=false`。
- [ ] 1690/15890/8081/1695/数据库端口不暴露公网，公网只开 80/443（启用 coturn 时再按需放开中继端口）。
- [ ] 管理员首次登录后立即修改密码；定期执行 `pnpm scan:secrets`。
- [ ] 备份与根密钥分开保管；`EXTERNAL_CRED_KEY` 变更前先评估已有密文。
