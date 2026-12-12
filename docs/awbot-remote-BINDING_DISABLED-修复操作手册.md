# awbot-remote 配对失败（BINDING_DISABLED）修复操作手册

> 现象：AWBotDSH 客户端用平台配对码（如 `2DU8-F2AX`）绑定，始终失败；线上接口返回
> `503 {"error":{"code":"BINDING_DISABLED",...}}`。换新配对码无效。

## 1. 结论与原因

`BINDING_DISABLED` 表示 **awbot-remote 进程启动时没有读到内部密钥** `AWBOT_REMOTE_INTERNAL_SECRET`。

依据：

- 代码里该错误只有一个来源：[server.ts](../services/awbot-remote/src/server.ts) 中
  `if (!internalSecret) throw new ApiError('BINDING_DISABLED', 503)`。
- 它在校验配对码之前执行，所以**换任何配对码结果都一样**。
- 密钥在 [main.ts](../services/awbot-remote/src/main.ts) 启动时一次性读取：
  先读 `AWBOT_REMOTE_INTERNAL_SECRET_FILE` 指向的文件，再读环境变量。
- 修改密钥文件后**必须重启（重建）容器**，否则进程仍在用旧的内存值。

这不是配对码问题，也不是客户端问题，而是线上 awbot-remote 的部署环境缺少内部密钥。

## 2. 涉及的两个服务

| 服务 | 用途 | 需要的变量 |
|---|---|---|
| awbot-remote (:8081) | 配对、信令、中继；调用平台解析绑定码 | `AWBOT_REMOTE_INTERNAL_SECRET(_FILE)`、`AIPDD_PLATFORM_URL` |
| api / 后端 (:1690) | 校验 awbot-remote 的内部调用；管理设备列表 | `AWBOT_REMOTE_INTERNAL_SECRET(_FILE)`、`AWBOT_REMOTE_URL` |

**两个服务必须使用同一个密钥值**，否则密钥修复后会从 `BINDING_DISABLED` 变成 `BINDING_DENIED`（403）。

## 3. 操作步骤

以下命令在运行 8081 的那台服务器、仓库根目录（含 `docker-compose.yml`）执行。

### 步骤 1：确认 8081 是哪个容器

```bash
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' | grep -E '8081|remote'
```

记下容器名（通常是 `oem-enterprise-awbot-remote-1`）。

### 步骤 2：确认容器内的密钥

```bash
docker exec <awbot-remote容器名> sh -c 'printf "file=%s bytes env=[%s]\n" "$(wc -c < /run/secrets/awbot_remote_internal_secret 2>/dev/null)" "$AWBOT_REMOTE_INTERNAL_SECRET"'
```

判定：

- `file=0 bytes env=[]` → 文件为空或缺失：执行步骤 3。
- 非空，但线上仍报错 → 容器是旧的：执行步骤 4 强制重建。
- 非空且重建后仍报错 → 才需要怀疑镜像版本，执行步骤 6。

### 步骤 3：写入密钥（文件为空或缺失时）

```bash
# 生成一个随机密钥（若已有非空文件且想保留旧值，可跳过本步）
openssl rand -hex 32 > secrets/awbot_remote_internal_secret
wc -c secrets/awbot_remote_internal_secret   # 应为 65 左右（非 0）
```

> api 与 awbot-remote 在 compose 里共用同一个 secrets 文件，无需分别配置。

### 步骤 4：强制重建两个容器

`docker compose up -d` 不会因 secrets 文件内容变化而重建容器，必须 `--force-recreate`：

```bash
docker compose up -d --force-recreate api awbot-remote
```

等待启动：

```bash
docker compose ps
docker compose logs --tail=50 awbot-remote
```

### 步骤 5：验证

从服务器本机直接打 Remote（不经过 Nginx）：

```bash
curl -si http://127.0.0.1:8081/api/v1/auth/oauth/providers      # 期望 200 JSON
```

经域名验证密钥是否生效（`0000-0000` 是假码，不会消费真实配对码）：

```bash
curl -s -X POST https://ae.zzxxit.cn/api/v1/bind/claim \
  -H 'content-type: application/json' \
  -d '{"v":1,"code":"0000-0000","devices":[]}'
```

判定：

- 返回 `BINDING_DISABLED` → 密钥仍为空，回到步骤 2 检查。
- 返回其它 JSON 错误（如 `INVALID_MESSAGE`、`BIND_CODE_INVALID`）→ **密钥已生效**，可以正常配对。

最后在平台的「Bot 主机」页**重新生成配对码**（一码一设备、10 分钟有效），在客户端完成配对。

### 步骤 6（备用）：容器内密钥非空但仍报错

说明线上运行的镜像可能不是本仓库当前版本：

```bash
docker exec <awbot-remote容器名> sh -c 'ls -la /app; grep -rn "BINDING_DISABLED" /app 2>/dev/null | head'
docker compose build awbot-remote && docker compose up -d --force-recreate awbot-remote
```

把输出发给开发方确认镜像版本。

## 4. 常见误区

- **只改文件不重启**：密钥在进程启动时读取，必须重建容器。
- **用普通 `up -d`**：不会因 secrets 内容变化而重建，需 `--force-recreate`。
- **只重启了一个服务**：api 与 awbot-remote 两端必须同为同一密钥。
- **把 `AWBOT_REMOTE_URL` 配成公网域名**：它只用于后端访问 awbot-remote 内部接口，应配容器/内网地址（如 `http://awbot-remote:8081`）。
- **怀疑配对码**：`BINDING_DISABLED` 发生在校验配对码之前，与配对码无关。

## 5. 一键自检脚本

```bash
#!/bin/sh
# 在仓库根目录执行
C=$(docker ps --format '{{.Names}}' | grep -E 'awbot-remote' | head -1)
echo "container: $C"
docker exec "$C" sh -c 'printf "secret file=%s bytes env=[%s]\n" "$(wc -c < /run/secrets/awbot_remote_internal_secret 2>/dev/null)" "$AWBOT_REMOTE_INTERNAL_SECRET"'
echo "--- direct 8081 ---"
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8081/api/v1/auth/oauth/providers
echo "--- domain bind/claim ---"
curl -s -X POST https://ae.zzxxit.cn/api/v1/bind/claim -H 'content-type: application/json' -d '{"v":1,"code":"0000-0000","devices":[]}'
echo
```
