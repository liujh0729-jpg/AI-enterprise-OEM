# awbot-remote 部署指南（AWBotDSH ↔ 手机 Remote 服务）

> 本文覆盖 awbot-remote（配对信令 + DSH Remote 中继）的完整部署：拓扑、配置、Docker 部署、
> Nginx 反代、验证与常见故障（含 `BINDING_DISABLED`）。
> 配对失败的排查背景见 [AWBotDSH配对排查与awbot-remote配置说明](AWBotDSH配对排查与awbot-remote配置说明.md)。

## 1. 它是什么

`services/awbot-remote` 是 AWBotDSH 桌面端与 AWBot 手机端之间的 **配对服务 + 中继服务**：

- 生成/校验一次性配对码（`XXXX-XXXX`，10 分钟有效，一码一设备）。
- 登记设备身份，签发设备令牌。
- 为手机 ↔ 主机提供 WebRTC 信令与消息中继（`/ws/v1/*`）。

它与平台后端（Hono，:1690）通过内部接口互认：awbot-remote 调后端解析配对码，
后端据此登记 Bot 主机并签发平台会话。

## 2. 拓扑与端口

```
AWBotDSH 客户端 / AWBot 手机 ──https──> Nginx
                                   ├─ /pair、/api/v1/*、/ws/v1/*  ──> awbot-remote (:8081)
                                   └─ /api/*、其余页面           ──> web(:15890) / api(:1690)
awbot-remote (:8081) ──内部 HTTP──> api (:1690)    # AIPDD_PLATFORM_URL
api (:1690)         ──内部 HTTP──> awbot-remote (:8081)   # AWBOT_REMOTE_URL（设备列表/解绑）
```

| 组件 | 默认端口 | 说明 |
|---|---|---|
| awbot-remote | 8081 | 只应对内暴露，由 Nginx 反代 |
| api（后端） | 1690 | 平台业务接口 |
| web（前端） | 15890 | Next.js |
| coturn（可选） | 3478 + 49160-49200 | 跨 NAT 中继，`--profile turn` 才启用 |

## 3. 环境变量

### 3.1 awbot-remote

| 变量 | 必填 | 说明 | 示例 |
|---|---|---|---|
| `DSH_SERVER_PORT` | 否 | 监听端口，默认 8081 | `8081` |
| `DSH_SERVER_HOST` | 否 | 监听地址 | `0.0.0.0` |
| `DSH_SERVER_PUBLIC_URL` | 建议 | 对外 origin；留空则跟随平台 `/api/site-config` 的 `siteUrl` | `https://www.example.com` |
| `AIPDD_PLATFORM_URL` | 是 | 平台后端地址 | Compose：`http://api:1690`；同机：`http://127.0.0.1:1690` |
| `AWBOT_REMOTE_INTERNAL_SECRET` 或 `_FILE` | **是** | 与后端共享的内部密钥；为空会导致 `BINDING_DISABLED` | 见 3.3 |
| `DSH_SERVER_DATA_DIR` / `DSH_SERVER_DATA_FILE` | 否 | 持久化目录/文件 | `/data/state.json` |
| `DSH_SERVER_STUN_URLS` / `DSH_SERVER_TURN_URLS` / `DSH_SERVER_TURN_SECRET` | 否 | 跨 NAT 中继；三项要么都配要么都不配 | 见第 8 节 |

### 3.2 后端（api）

| 变量 | 必填 | 说明 |
|---|---|---|
| `AWBOT_REMOTE_URL` | 是 | 后端访问 awbot-remote 的内部地址。**不要填公网域名**：Compose 用 `http://awbot-remote:8081`；同机非容器用 `http://127.0.0.1:8081`；跨机用内网 IP |
| `AWBOT_REMOTE_INTERNAL_SECRET` 或 `_FILE` | **是** | 与 awbot-remote **同一个值**，用于校验其内部调用 |

### 3.3 内部密钥（关键）

- 必须是 **非空随机串**，两个服务**共用同一个值**。
- Docker 部署用 secrets 文件：`secrets/awbot_remote_internal_secret`（compose 中两端都引用它）。
- 非容器部署直接设环境变量 `AWBOT_REMOTE_INTERNAL_SECRET`。
- 属于根密钥，不要提交 Git、不要写进镜像。
- 生成：`openssl rand -hex 32`。
- **修改后必须重启（重建）两个服务**：密钥只在进程启动时读取。

## 4. Docker Compose 部署（推荐）

根目录 [docker-compose.yml](../docker-compose.yml) 已编排 `mysql / api / awbot-remote / web`（可选 `coturn`、`upgrade-agent`）。

### 4.1 首次部署

```bash
# 1) 生成 .env 与 secrets（管理员密码只打印一次）
pnpm setup:env

# 2) 确认内部密钥非空（两端共用此文件）
wc -c secrets/awbot_remote_internal_secret      # 非 0；为空则：openssl rand -hex 32 > secrets/awbot_remote_internal_secret

# 3) 启动（构建镜像）
docker compose up -d --build

# 4) 查看状态
docker compose ps
```

### 4.2 关键 compose 片段（与仓库一致）

```yaml
api:
  environment:
    AWBOT_REMOTE_INTERNAL_SECRET_FILE: /run/secrets/awbot_remote_internal_secret
    AWBOT_REMOTE_URL: http://awbot-remote:8081
  secrets: [awbot_remote_internal_secret]

awbot-remote:
  environment:
    DSH_SERVER_PUBLIC_URL: ${SITE_URL:-}
    AIPDD_PLATFORM_URL: http://api:1690
    AWBOT_REMOTE_INTERNAL_SECRET_FILE: /run/secrets/awbot_remote_internal_secret
    DSH_SERVER_HOST: 0.0.0.0
    DSH_SERVER_PORT: 8081
    DSH_SERVER_DATA_FILE: /data/state.json
  secrets: [awbot_remote_internal_secret]
  volumes:
    - awbot-remote-data:/data
  ports:
    - "127.0.0.1:${AWBOT_REMOTE_PORT:-8081}:8081"   # 只给宿主机 Nginx 用

secrets:
  awbot_remote_internal_secret:
    file: ./secrets/awbot_remote_internal_secret
```

> 端口映射绑定 `127.0.0.1`，公网流量必须经 Nginx，不要直接把 8081 暴露到公网。

### 4.3 更新与重建

改了内部密钥、`.env` 或镜像后：

```bash
docker compose up -d --force-recreate api awbot-remote
```

> 普通 `docker compose up -d` **不会**因为 secrets 文件内容变化而重建容器，务必加 `--force-recreate`。

## 5. Nginx 反向代理

生产环境将 Remote 专用路径反代到 8081（样例见 [infra/nginx/enterprise.conf](../infra/nginx/enterprise.conf)）：

```nginx
# 平台自己的 /api/v1 先精确落回后端
location /api/v1/mcp        { proxy_pass http://127.0.0.1:1690; }
location /api/v1/data-tables{ proxy_pass http://127.0.0.1:1690; }
location /api/v1/hardware   { proxy_pass http://127.0.0.1:1690; }

# 其余 /api/v1/* 归 Remote
location /api/v1/ {
    proxy_pass http://127.0.0.1:8081;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 300s;
}

location = /pair { proxy_pass http://127.0.0.1:8081; proxy_set_header Host $host; proxy_http_version 1.1; }

location /ws/v1/ {
    proxy_pass http://127.0.0.1:8081;
    proxy_set_header Host $host;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;   # WebSocket 长连接，需大于 75s
}
```

要点：

- `/ws/v1/*` 必须允许 WebSocket Upgrade，空闲超时大于 75 秒。
- 平台自身的 `/api/v1/mcp`、`/api/v1/data-tables`、`/api/v1/hardware` 必须精确落回 1690，否则会被 Remote 截走。
- `DSH_SERVER_PUBLIC_URL` 应与浏览器访问的 origin 一致（含协议、域名、非默认端口）。

改完后 `nginx -t && nginx -s reload`。

## 6. 非 Docker 部署（同机进程）

```bash
# 后端
export AWBOT_REMOTE_URL=http://127.0.0.1:8081
export AWBOT_REMOTE_INTERNAL_SECRET=<随机串>

# awbot-remote
export DSH_SERVER_PORT=8081
export DSH_SERVER_HOST=0.0.0.0
export DSH_SERVER_PUBLIC_URL=https://www.example.com
export AIPDD_PLATFORM_URL=http://127.0.0.1:1690
export AWBOT_REMOTE_INTERNAL_SECRET=<与后端相同>
export DSH_SERVER_DATA_FILE=/var/lib/awbot-remote/state.json
node services/awbot-remote/dist/main.js   # 或按服务的启动脚本
```

建议用 systemd 或进程守护管理，两个进程都要在密钥设置后重启。

## 7. 验证

### 7.1 服务存活（不经过 Nginx）

```bash
curl -si http://127.0.0.1:8081/api/v1/auth/oauth/providers
# 期望：200，JSON
```

### 7.2 经域名

```bash
curl -si https://www.example.com/api/v1/auth/oauth/providers
# 期望：200 JSON；若是 502 HTML，说明 Nginx 到 8081 不通
```

### 7.3 内部密钥是否生效（用假码，不消费真实配对码）

```bash
curl -s -X POST https://www.example.com/api/v1/bind/claim \
  -H 'content-type: application/json' \
  -d '{"v":1,"code":"0000-0000","devices":[]}'
```

| 返回 | 含义 |
|---|---|
| `{"error":{"code":"BINDING_DISABLED",...}}` | awbot-remote 未拿到内部密钥（见第 9 节） |
| 其它 JSON 错误（如 `INVALID_MESSAGE`、`BIND_CODE_INVALID`） | 密钥已生效，链路正常 |
| HTML `502` | Nginx 到 8081 不通 / awbot-remote 未运行 |

### 7.4 容器内自检

```bash
C=$(docker ps --format '{{.Names}}' | grep awbot-remote | head -1)
docker exec "$C" sh -c 'printf "secret file=%s bytes env=[%s]\n" "$(wc -c < /run/secrets/awbot_remote_internal_secret 2>/dev/null)" "$AWBOT_REMOTE_INTERNAL_SECRET"'
docker exec "$C" sh -c 'wget -qO- http://api:1690/api/site-config | head -c 80'   # 能访问后端
```

### 7.5 端到端

在平台「Agent-Bot → Bot 主机」生成配对码，在 AWBotDSH「设置 → 账号与余额 → 设备绑定」填入
平台地址 + 配对码，配对成功后平台主机状态变为「在线」。

## 8. 跨 NAT 中继（可选，coturn）

只有手机与主机无法直连时才需要：

```bash
docker compose --profile turn up -d
# 需在 .env 配置：
# AWBOT_TURN_SECRET=<强随机>
# AWBOT_TURN_EXTERNAL_IP=<公网 IP>
# AWBOT_TURN_URLS=turn:www.example.com:3478
# AWBOT_STUN_URLS=stun:www.example.com:3478
```

并放行 UDP/TCP 3478 与 49160-49200/udp。

## 9. 常见故障

### 9.1 `BINDING_DISABLED`（配对始终失败，换码无效）

原因：awbot-remote 启动时 `AWBOT_REMOTE_INTERNAL_SECRET` 为空。该错误在校验配对码之前抛出，
所以换任何配对码都一样。

处理：

1. `docker exec <awbot-remote容器> sh -c 'wc -c < /run/secrets/awbot_remote_internal_secret'` 是否为 0。
2. 为空：`openssl rand -hex 32 > secrets/awbot_remote_internal_secret`。
3. `docker compose up -d --force-recreate api awbot-remote`。
4. 用 7.3 的假码验证不再是 `BINDING_DISABLED`，再重新生成配对码配对。

### 9.2 `The Server returned invalid JSON`（客户端）

客户端收到非 JSON 响应，通常是 Nginx 的 502 HTML 页：awbot-remote 未运行或 8081 不通。
先按 7.1、7.2 检查。

### 9.3 `BINDING_DENIED` / `internal secret rejected`（403）

两端内部密钥不一致。让 api 与 awbot-remote 指向同一个 secrets 文件后重建两端。

### 9.4 `BIND_CODE_INVALID`

配对码不存在、已过期或地址不匹配。`serverUrl` 必须与生成配对码时记录的站点地址一致；
确认 `DSH_SERVER_PUBLIC_URL` 与平台「站点设置 → 站点域名」一致后，重新生成配对码。

### 9.5 `BIND_CODE_USED`

一码一设备，已被消费。重新生成。

### 9.6 设备列表/解绑失败

后端访问不到 Remote：检查 `AWBOT_REMOTE_URL` 是否为容器/内网可达地址（不是���网域名）。

### 9.7 WebSocket 连接断开

`/ws/v1/*` 反代未开启 Upgrade，或空闲超时过短（应大于 75 秒）。

## 10. 安全清单

- 8081 只绑 `127.0.0.1` 或内网，公网只经 Nginx。
- 内部密钥强随机、两端一致、不进 Git/镜像。
- 全站 HTTPS。
- `DSH_SERVER_PUBLIC_URL` 与实际访问 origin 一致。

## 11. 相关文档

- [Agent-Bot 方案](Agent-Bot方案.md)（配对协议与安全红线）
- [AWBotDSH 配对排查与 awbot-remote 配置说明](AWBotDSH配对排查与awbot-remote配置说明.md)
- [awbot-remote BINDING_DISABLED 修复操作手册](awbot-remote-BINDING_DISABLED-修复操作手册.md)
- [三端整体技术架构分析与优化方案](三端整体技术架构分析与优化方案.md)
- [部署安全说明](deployment-security.md)
