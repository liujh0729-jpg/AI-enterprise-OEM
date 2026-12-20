# 本地算力

[English](README.md) | 中文

`@aipdd/dsh-awbotdsh-local-compute`

## Summary

AWBotDSH 本地算力插件：按 AIPDD API Key 接入共享算力，托管本机 Ollama / ComfyUI，并为创作插件提供统一的 ComfyUI 服务。

## 功能

- **共享算力接入**：用户只需配置 AIPDD API Key（复用凭据库中的 `AIPDD_API_KEY`，不复制、不落盘）；设备注册、心跳与任务事件上报都以该 Key 鉴权。
- **Redis 任务通道**：不使用双向流；任务从 Redis 队列消费、结果回写队列。Redis 地址、口令与键前缀由平台在 Key 鉴权后下发，用户不填写。
- **本机运行时监测**：探测 Ollama（`127.0.0.1:11434`）、ComfyUI（`127.0.0.1:8188`）、FunASR、LightX2V 与 VectCutAPI；未安装或未启动时如实报告，对应能力不可用。
- **ComfyUI 源码默认安装与更新**：随包携带最新 ComfyUI 源码，首次使用时复制到可写数据目录 `$DSH_HOME/awbotdsh-local-compute/runtimes/comfyui/source`。首次打开若 Python 环境尚未安装，按钮显示「安装」，点击后基于已内置源码创建虚拟环境并安装 PyTorch / torchvision / torchaudio 与 `requirements.txt` 依赖；完成后按钮变为「更新」，只有本地版本低于 GitHub Release 时才可点击。更新时 GitHub 直连优先，失败自动切换备用加速源，并保留 `models`、`custom_nodes` 与 `extra_model_paths.yaml` 等用户数据。安装完成后可直接点击「启动」，由插件托管启动 ComfyUI。
- **使用已有 ComfyUI**：在「ComfyUI 配置」区选择内置 ComfyUI 或使用已有 ComfyUI。已有模式与内置 ComfyUI 的配置要求一致：安装目录必须包含 `main.py`、`comfy` 与自带 Python（`python_embeded` / `python` / `venv`），保证点击「启动」即可一键启动；仅配置 `.lnk` 快捷方式或缺少 Python 的目录会被明确拒绝。插件也会自动读取创作插件配置（`$DSH_HOME/comfyui/config.json`）与本机安装目录，校验回环服务地址，并把配置保存在本地算力命名空间；该模式下不显示内置安装/更新按钮。
- **运行时托管**：通过宿主 `ctx.subprocess` 启动 / 停止本机运行时。
- **证据签名 sidecar**：随包安装的闭源组件，纳入环境监测；未安装或未运行时不能接单。它在独立进程中读取原始日志、计算指标并签名证据，插件只转发路径与平台凭证。
- **创作联动**：通过 `ctx.awbotdshLocalCompute` 暴露 ComfyUI 运行地址，创作插件的 ComfyUI 工作台使用同一台本机服务。
- **接单状态机**：只有 Key、会话与能力健康都就绪才向平台上报 `accepting=true`，失败回落到不可接单并保留原因。
- **随包 AIPDD 共享算力 CLI**：插件自带官方 `@aipdd/cli` 二进制（只含编译产物，从 `cli/<platform>-<arch>` 解析），用户无需单独安装。本地算力面板是统一入口：登录（API Key 只经标准输入传给 CLI）、能力列表、免费试单、开始/停止接单、状态、日志与收益。执行、检测与计价仍由 CLI 负责，本插件只集成并展示其 JSON 结果，不在本地计算积分。

## 积分

AWcoin 是共享算力积分，**数额由平台计算**。本插件只如实上报任务与用量证据（token 数、耗时），不计算、不估算、不展示积分；用户登录 AIPDD 平台查看。

## 设置

设置区「应用与基础设置 → 本地算力」，按同一条配置链路分为四个页签（先看状态 → 配置运行时 → 获得模型能力 → 接单并查看日志）：

- **基础面板**：Key 状态（掩码）、证据签名组件、设备身份，以及本地算力的调用方式（Ollama 与 ComfyUI 地址及在线状态）；
- **算力配置**：各本机运行时在线状态与地址、模型、ComfyUI 来源配置（内置 ComfyUI / 使用已有 ComfyUI 切换、服务地址、安装目录、自动检测与保存）与自定义节点；
- **模型能力**：接单面板、共享算力接单开关、能力表（ComfyUI / VectCutAPI / FunASR / LightX2V / LLM 推理）与本地模型；
- **接单日志**：随包 AIPDD CLI 面板（登录、能力、试单、开始/停止接单、收益、日志）、最近任务与本机诊断。

## 配置

`awbotdsh-local-compute` 命名空间：

| 键 | 默认 | 说明 |
|---|---|---|
| `ollamaUrl` | `http://127.0.0.1:11434` | Ollama 地址，只允许回环主机 |
| `comfyuiUrl` | `http://127.0.0.1:8188` | ComfyUI 地址，只允许回环主机 |
| `comfyuiMode` | `bundled` | `bundled` 使用插件托管源码；`external` 使用用户已有 ComfyUI |
| `accepting` | `false` | 接单意图；真正可接单还需会话与能力健康 |
| `maxConcurrency` | `1` | 并发任务上限（1–8） |
| `defaultModel` | `qwen2.5:0.5b` | 本地推理默认模型 |
| `funasrUrl` / `lightx2vUrl` / `vectcutUrl` | 回环默认值 | 各本机服务地址，只允许回环主机 |
| `comfyuiDir` | 空 | `external` 模式下用户已有 ComfyUI 的安装目录；留空时从创作插件配置自动探测 |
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
- 未安装 Ollama / ComfyUI 等运行时无法生产对应能力，这是设计上的如实降级；ComfyUI 源码随包提供并默认安装，首次安装环境会下载 PyTorch 与 ComfyUI 依赖，需要可用网络与足够磁盘空间。已有模式下由用户自行维护其 ComfyUI 依赖与更新。
- 闭源 sidecar 的跨平台分发与自动更新仍待定；发布产物只携带编译后的 `sidecar/evidence-signer.cjs` 与清单，不包含源码。
