# AWBotDSH 配对失败排查与 awbot-remote 配置说明

> 适用版本：2026-12-09 当前 main。站点示例：`https://www.xxxx.com`。

## 1. 现象

- 在 AWBotDSH 客户端「设置 → 账号与余额 → 设备绑定」填入平台地址 + 配对码（如 `Q9R6-5X8K`）后，报错：
  `The Server returned invalid JSON.`
- 平台上点「复制地址和配对码」，粘贴出来的是「地址 + 换行 + 配对码」拼在一起的一整段，内容不对。

## 2. 报错的来源

客户端在 [server-api.ts](../awbotdsh-client/packages/client/aipdd-ds-harness-remote/src/server-api.ts) 的 `parseBody()` 里解析响应体：

- 响应体不是合法 JSON 时，抛出 `The Server returned invalid JSON.`（错误码 `invalid_json`）。

也就是说：**客户端发出了请求，但收到的不是 JSON 响应**，最常见的是 Nginx 的 HTML 错误页。

## 3. 线上实测结论（2026-12-09 对 www.xxxx.com 探测）

| 请求 | 线上返回 |
|---|---|
| `POST /api/v1/bind/claim`（配对真正走的路径） | **502 Bad Gateway（HTML）** |
| `GET /pair` | **502** |
| `GET /ws/v1/connect` | **502** |
| `GET /api/site-config`（平台后端） | 200，正常 |
| `POST /api/v1/mcp`（平台 MCP） | 401，要求 Key（说明服务在线） |

结论：

- 平台后端（Hono，1690）在线。
- Nginx 已把 Remote 专用路径反代到 `127.0.0.1:8081`（见 [infra/nginx/enterprise.conf](../infra/nginx/enterprise.conf)），但 **8081 上的 awbot-remote 服务没有在跑，或端口不可达**，于是 Nginx 返回 HTML 的 502，客户端解析失败 → `invalid JSON`。
- 配对码本身没有问题。它是 10 分钟有效、一码一设备，服务恢复后需**重新生成**。

## 4. 链路：两条独立的通道，不要混

```
AWBotDSH 客户端 ──https──> Nginx ──/api/v1/*、/pair、/ws/v1/*──> awbot-remote (:8081)
后端 Hono (:1690) ──内部 HTTP──> awbot-remote (:8081)          ← AWBOT_REMOTE_URL 的用途
```

1. **客户端 → Nginx → awbot-remote**：配对、信令、中继。只需要 Nginx 能反代到 8081。
2. **后端 → awbot-remote**：后端在「我的设备」列表、解绑设备时主动调用 awbot-remote 的内部接口（[remote-bind.service.ts](../backend/src/remote-bind/remote-bind.service.ts) 的 `remoteBaseUrl()`）。

`AWBOT_REMOTE_URL` 只管第 2 条，**不是**给浏览器或 Nginx 用的。

## 5. 配置项说明

### 5.1 `AWBOT_REMOTE_URL`（后端 → awbot-remote 的内部地址）

- 读取方：后端进程（`remoteBaseUrl()`），默认 `http://127.0.0.1:8081`。
- 拼出的请求：`${AWBOT_REMOTE_URL}/api/v1/internal/account/devices`（服务端到服务端，与浏览器无关）。
- 原则：**填后端进程能直接访问到 awbot-remote 的地址，不要填公网域名。**

按部署方式选择：

| 部署方式 | 推荐值 |
|---|---|
| Docker Compose（本仓库默认） | `http://awbot-remote:8081`（服务名即容器 DNS，见 [docker-compose.yml](../docker-compose.yml)） |
| 后端与 awbot-remote 同机、非容器 | `http://127.0.0.1:8081`（默认值，可不配） |
| 后端在容器、awbot-remote 在宿主机 | `http://host.docker.internal:8081`（Linux 需加 `extra_hosts: ["host.docker.internal:host-gateway"]`） |
| 分两台机器 | `http://<awbot-remote 所在机器内网 IP>:8081` |

不建议填 `https://www.xxxx.com`：会绕回 Nginx，多一跳且内网可能不通。

### 5.2 `AWBOT_REMOTE_INTERNAL_SECRET`（两端共享的内部密钥）

- 后端用它校验 `/api/public/awbotdsh/bind/resolve` 的调用方；awbot-remote 用它调用该接口。
- **后端与 awbot-remote 必须使用同一个值**，否则配对时会被拒（403 `BINDING_DENIED` / `internal secret rejected`）。
- Docker 部署用 `_FILE` 形式（`/run/secrets/awbot_remote_internal_secret`），非容器部署直接设环境变量。
- 属于根密钥，不要写进镜像或 Git。

### 5.3 awbot-remote 侧变量

| 变量 | 作用 | 建议值 |
|---|---|---|
| `DSH_SERVER_PORT` | 监听端口 | `8081` |
| `DSH_SERVER_HOST` | 监听地址 | 容器内 `0.0.0.0` |
| `DSH_SERVER_PUBLIC_URL` | 对外公开 origin；留空则跟随平台 `/api/site-config` 的 `siteUrl` | `https://www.xxxx.com` |
| `AIPDD_PLATFORM_URL` | awbot-remote → 后端地址 | Compose 下 `http://api:1690` |
| `AWBOT_REMOTE_INTERNAL_SECRET_FILE` | 内部密钥文件 | `/run/secrets/awbot_remote_internal_secret` |
| `DSH_SERVER_DATA_DIR` / `DSH_SERVER_DATA_FILE` | 持久化数据 | `/data/state.json`（挂载卷） |

### 5.4 Nginx

Remote 专用路径需反代到 8081（见 [infra/nginx/enterprise.conf](../infra/nginx/enterprise.conf)）：`/pair`、`/api/v1/*`、`/ws/v1/*`（WebSocket 需 Upgrade，空闲超时 > 75s）。平台自己的 `/api/v1/mcp`、`/api/v1/data-tables`、`/api/v1/hardware` 精确落回 1690。

## 6. 排查步骤

在服务器上执行：

```bash
# 1. 容器是否在跑
docker compose ps            # 确认 awbot-remote 是 Up
docker compose logs --tail=100 awbot-remote

# 2. 宿主机 8081 是否有监听（Nginx 反代的目标）
ss -lntp | grep 8081

# 3. 从宿主机直接打 Remote
curl -si http://127.0.0.1:8081/api/v1/auth/oauth/providers   # 期望 200 JSON

# 4. 经域名打
curl -si https://www.xxxx.com/api/v1/auth/oauth/providers    # 期望 200 JSON，而不是 502 HTML

# 5. 配对端点（期望 JSON 错误而不是 502）
curl -si -X POST https://www.xxxx.com/api/v1/bind/claim \
  -H 'content-type: application/json' -d '{}'

# 6. 后端 → Remote 内部连通（在后端容器内）
docker compose exec api sh -c 'wget -qO- http://awbot-remote:8081/api/v1/auth/oauth/providers'
```

判定：

- 第 1、2 步失败 → awbot-remote 没起来：先 `docker compose up -d awbot-remote`，看日志报错。
- 第 3 步通、第 4 步 502 → Nginx 反代或端口映射有问题。
- 第 4 步通、客户端仍失败 → 多半是 `AWBOT_REMOTE_INTERNAL_SECRET` 两端不一致，或 `DSH_SERVER_PUBLIC_URL` 与平台 `siteUrl` 不一致（配对时 `serverUrl` 必须与生成配对码时记录的地址一致）。

修复后：在平台重新生成配对码，再在客户端配对。

## 7. 本轮已修改的代码

前端 [host-panel.tsx](../frontend/src/app/agent-bot/_components/bot-host/host-panel.tsx)：复制按钮由「复制地址和配对码」改为「复制配对码」，只复制配对码本身（如 `Q9R6-5X8K`），不再拼接平台地址。已通过前端 typecheck 与 lint。

## 8. 配对成功后的能力待验证

- 数字资产增删改查同步、平台 MCP 使用、是否扣积分：相关平台接口线上可达（未登录返回 401 而非 404/502），但完整功能需配对后用账号实际验证。
