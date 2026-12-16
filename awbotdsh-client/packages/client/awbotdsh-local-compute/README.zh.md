# 本地算力

[English](README.md) | 中文

`@aipdd/dsh-awbotdsh-local-compute`

## Summary

AWBotDSH 本地算力插件：按 AIPDD API Key 接入共享算力，托管本机 Ollama / ComfyUI，并为创作插件提供统一的 ComfyUI 服务。

## 功能

- **共享算力接入**：用户只需配置 AIPDD API Key（复用凭据库中的 `AIPDD_API_KEY`，不复制、不落盘）；设备注册、心跳与任务事件上报都以该 Key 鉴权。
- **Redis 任务通道**：不使用双向流；任务从 Redis 队列消费、结果回写队列。Redis 地址、口令与键前缀由平台在 Key 鉴权后下发，用户不填写。
- **本机运行时监测**：探测 Ollama（`127.0.0.1:11434`）、ComfyUI（`127.0.0.1:8188`）、FunASR、LightX2V 与 VectCutAPI；未安装或未启动时如实报告，对应能力不可用。
- **运行时托管**：通过宿主 `ctx.subprocess` 启动 / 停止本机运行时。
- **证据签名 sidecar**：随包安装的闭源组件，纳入环境监测；未安装或未运行时不能接单。它在独立进程中读取原始日志、计算指标并签名证据，插件只转发路径与平台凭证。
- **创作联动**：通过 `ctx.awbotdshLocalCompute` 暴露 ComfyUI 运行地址，创作插件的 ComfyUI 工作台使用同一台本机服务。
- **接单状态机**：只有 Key、会话与能力健康都就绪才向平台上报 `accepting=true`，失败回落到不可接单并保留原因。

## 积分

AWcoin 是共享算力积分，**数额由平台计算**。本插件只如实上报任务与用量证据（token 数、耗时），不计算、不估算、不展示积分；用户登录 AIPDD 平台查看。

## 设置

设置区「应用与基础设置 → 本地算力」：

- AIPDD API Key 状态（掩码）与跳转；
- 各本机运行时在线状态与地址、模型列表（下载进度 / 删除）；
- 证据签名 sidecar 的安装与运行状态；
- 共享算力接单开关与状态；
- 当前可用能力、端口占用、存储统计、系统日志与 Docker 状态。

## 配置

`awbotdsh-local-compute` 命名空间：

| 键 | 默认 | 说明 |
|---|---|---|
| `ollamaUrl` | `http://127.0.0.1:11434` | Ollama 地址，只允许回环主机 |
| `comfyuiUrl` | `http://127.0.0.1:8188` | ComfyUI 地址，只允许回环主机 |
| `accepting` | `false` | 接单意图；真正可接单还需会话与能力健康 |
| `maxConcurrency` | `1` | 并发任务上限（1–8） |
| `defaultModel` | `qwen2.5:0.5b` | 本地推理默认模型 |
| `funasrUrl` / `lightx2vUrl` / `vectcutUrl` | 回环默认值 | 各本机服务地址，只允许回环主机 |
| `comfyuiDir` | 空 | ComfyUI 安装目录（安装自定义节点时使用） |
| `deviceName` | `AWBotDSH Local Compute` | 上报平台的设备名 |
| `sidecarExecutable` / `sidecarSha256` | 空 | 证据签名 sidecar 路径与期望摘要；留空时自动使用随包编译产物 `sidecar/evidence-signer.cjs` |

## 许可

专有软件：可下载分发，但不开源。源码不公开，未经书面授权不得复制、修改或再分发。详见 `LICENSE`。

## 开发

```sh
pnpm --filter @aipdd/dsh-awbotdsh-local-compute run check
pnpm exec vitest run --root . packages/client/awbotdsh-local-compute/tests
pnpm --filter @aipdd/dsh-awbotdsh-local-compute run bundle
```

## Model Experience

### 算力工具结果

#### What the model sees

`local_compute` 任务执行后，工具结果只包含产物与用量证据（token 数、耗时）。积分、价格与余额不会进入请求。

#### Token effect

仅当 Agent 调用本地算力工具时：请求增加该工具的结果。普通请求不增加任何内容。

#### KV Cache effect

不使缓存失效：插件只追加工具结果，从不改写之前的请求 token。

## Known Limitations and Deferred Work

- 平台共享算力接口尚未最终确定，路径集中在 `src/session/platform.ts` 的 `PLATFORM_ROUTES`。
- 未安装 Ollama / ComfyUI 等运行时无法生产对应能力，这是设计上的如实降级。
- 闭源 sidecar 的跨平台分发与自动更新仍待定；发布产物只携带编译后的 `sidecar/evidence-signer.cjs` 与清单，不包含源码。
