---
kind: upgrade-guide
description: "非回环 webserver 绑定且无 TLS 时，激活阶段现在会失败，除非 allowPlaintextLan 为 true；dsh web 新增 --allow-plaintext-lan。"
---

# 网络地址上的明文 HTTP 需要显式选择加入

English | [中文](guide.md)

## 变更

未配置 `tls` 时，`@deepseek-ai/dsh-host-webserver` 会拒绝回环之外的 `host`：监听器会把每个 Cookie 与请求体以明文发送到网络上。激活现在会在 socket 绑定之前抛错，错误信息点名该地址与两条出路。新增的 `allowPlaintextLan` 配置字段（默认 `false`）显式接受这一暴露，允许绑定时启动警告仍然保留。随附的 `dsh web` 命令由 `--allow-plaintext-lan` 设置它，因此 `dsh web --host <局域网 IP>` 需要该标志，除非同时提供 `--tls-cert` 与 `--tls-key`。回环绑定与 TLS 监听不受影响。

谁会看到：以明文 HTTP 绑定非回环地址的运维人员，以及在 `cordis.yml` 中为 `webserver` 设置这类 `host` 而不配置 `tls` 的组合。

## 迁移

1. 优先加密：传入 `--tls-cert` 与 `--tls-key`，或让监听器留在回环并置于负责 TLS 终结的代理之后。
2. 若仍要在某个网络地址上提供明文 HTTP，在 `dsh web` 调用中加上 `--allow-plaintext-lan`，或在 `webserver` 行的 `config` 中写 `allowPlaintextLan: true`。
3. 确认：命令能启动并打印 `dsh web:` URL 行；不带该标志时会以点名 `allowPlaintextLan` 的激活错误退出。
