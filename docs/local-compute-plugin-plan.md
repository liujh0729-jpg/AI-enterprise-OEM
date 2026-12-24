# 「本地算力」插件方案（AIPDD 平台层 + 插件层）

> 状态：方案草案，未实施。
> 分析依据：AIPDD 桌面端源码（aipdd-tauri，Tauri2 + Vue3 + Rust Core/Worker，仅作协议参考）、
> AWBotDSH 插件体系（awbotdsh-client）、本仓库后端 supply / points 模块。
> 参考实现的链路已验证可以跑通；§2 只列「为了让本插件对接，平台需要新增或修改」的内容，
> 已实现的事实放在 §2.0 作为基线。附件中只有 AIPDD 桌面端，没有平台服务端代码，
> 因此「现状」来自其调用方的证据；接口路径均为示意，不是已存在的契约。
> 交付形态：没有 AIPDD 桌面端，全部功能由 DSH 插件实现。

## 0. 目标与非目标

### 目标

- 菜单叫「本地算力」，用户只需输入一次 AIPDD API Key。
- 用户把本机算力（Ollama / ComfyUI / 后续 FunASR 等）提供给平台接单，产生算力后获得积分。
- 与 ComfyUI、Ollama 深度结合：既能托管它们，也能把它们作为任务执行器。

### 非目标（本期不做）

- 不做模型训练，不做跨设备算力调度（调度在平台）。
- 没有 AIPDD 桌面端：不交付 Tauri 壳，也不运行 Rust Core/Worker 进程。
  本地算力的全部功能由 DSH 插件里的 TypeScript / Node 代码实现。
  只有真正的外部运行时（Ollama、ComfyUI、FunASR 等 Python sidecar）作为受管子进程
  由插件拉起和管理。
- 不在手机端运行本地服务（Ollama / ComfyUI 只在桌面 / 服务器）。

### 硬约束：积分由平台计算，插件不展示

AWcoin 就是共享算力得到的积分，**得到多少积分由平台计算，本地不计算、不估算、不记账**。

- 插件只负责：忠实执行任务、如实上报任务事件与用量证据。
- 插件不得实现本地计价规则、不得预估收益、不得以本地账本作为权威。
- 积分不在插件内展示：用户要知道自己的积分，自己登录 AIPDD 平台查看。
  插件最多提供一个跳转入口，不显示余额或收益数字。

## 1. 背景：现状分析

### 1.1 参考资料：AIPDD 桌面端（仅作协议参考，不再交付）

AIPDD 桌面端 = Vue3 前端 + Tauri2 Shell + 两个 sidecar。
本方案不再交付它；这里记录它，是为了理解平台期望设备客户端遵守的协议与行为。

- 前端 `src/`：
  - `api/`：各能力的 RPC 封装（`compute-device.ts`、`shared-compute.ts`、`ollama.ts`、`comfyui-portable.ts`、`coin.ts` 等）。
  - `pages/`：capability 能力中心、local-server、models、settings、task-records 等。
  - `services/`：会话、快照、验收、能力适配。
  - `shared/desktop-contracts/dto/`：与 Rust 侧共享的 DTO。
- Rust `src-tauri/`：
  - Shell 只做窗口、托盘、更新和 RPC 桥。
  - Core（`aipdd-core`）是状态与协调的唯一 owner。
  - Worker（`aipdd-compute-worker`、`aipdd-inference-worker`）只执行计算。
  - crates：application / domain / local-service / model / platform / protocol / runtime / storage / worker / process / download / diagnostics。
- 协议：`compute_device.proto` 定义 `ComputeDeviceGateway` gRPC 双向流
  （`DeviceSession`）+ 租约续期、任务事件上报；另有 `inference_dispatch.proto`。

### 1.2 本地算力相关能力

| 能力 | 形态 | 位置 |
|---|---|---|
| Ollama | 本地服务 `ollama-default`，托管 `ollama serve` | 127.0.0.1:11434 |
| ComfyUI | 托管 + 便携包两种 | 便携默认 8188，LTX 8190 |
| FunASR / LightX2V | Python sidecar 运行时 | 由 local-service 拉起 |
| LLM / AIPDDCut | 推理与剪辑适配器 | worker 内执行 |

### 1.3 接单协议与鉴权（参考实现的行为事实）

参考实现（AIPDD 桌面端）的接单顺序，插件必须对齐同一契约：

1. 注册设备（`nodeId`、`machineCodeHash`、`node_secret`）。
2. 上报 `accepting=false`。
3. 启动 Tauri compute session。
4. session 成功后 heartbeat 报 `accepting=true`。

参考实现的鉴权现状（决定平台缺口，见 §2）：

- 设备身份由本机自生成：`node_secret = uuid.uuid`，与 `machineCodeHash` 一起写入
  `compute-device.json`（`compute_device/session.rs`）。
- gRPC 连接本身**不带 Authorization / Bearer**，身份靠 `DeviceHello.node_secret`
  随双向流上报（`compute_device/gateway.rs` 的 `connect()`）。
- 平台 REST 的用户鉴权是**登录云会话的 Bearer token**（如 `shared-tasks/scripts/{code}`
  需要 Bearer；产物上传用 `aipdd_platform::cloud_session` 续期）。
- sk- Key 目前用于模型网关和部分共享任务接口（`/user/info` 用 `x-api-key` 读余额）。
- 奖励以 AWcoin 记在平台账户；AWcoin 即共享算力积分，数额由平台计算；客户端只查询
  供给记录 / 收益，**没有积分使用入口**
  （`shared-compute.ts`、`coin.ts`）。

**关键差距：现有设备客户端的接单身份是「登录用户会话 + 本机自生成的 node_secret」，
API Key 不是设备主体。**

### 1.4 AWBotDSH 已有的积木

- AIPDD Key 已在凭据库：`awbotdsh-api-link` 的 `aipdd-key.ts` 统一读写 `AIPDD_API_KEY`，
  与「供需服务、AIPDD 多模态、模型 provider、小世界」共用；`awcoinBalance()` 已能用该 Key
  从 `api.aipdd.work/user/info` 读余额。
- 插件机制：DSH bundle（`cordis.patch.yml`）+ 网页半侧（`dsh.client`）+ dshGo 原生插槽
  （胶囊、菜单、状态条、面板）；插件跑在引擎 Node 环境里，客户端自带 `subprocess` 包。
- 企业后端已有积分与供给业务：`PointAccount` / `PointTransaction` 总账、
  `AwcoinClient`、`supply/`（服务站、商品、订单、预约）。
  但本仓库后端没有 compute / shared-tasks 接口，这部分只在 AIPDD 平台。

### 1.5 可行性结论

| 需求 | 结论 | 说明 |
|---|---|---|
| 菜单「本地算力」 | 可行 | 插件设置命名空间 + 面板，或侧栏入口 |
| 只输入一次 API Key | 客户端可行；设备会话鉴权需平台改 | 读 Key 复用现有凭据；见 §2 G1 |
| Ollama / ComfyUI 本地结合 | 可行 | 都是 HTTP 接口（11434 / 8188） |
| 本地算力供给平台 | 协议已存在 | gRPC 网关、能力目录与 REST 供给接口已跑通，插件需实现客户端 |
| 积分 | 不在插件内 | 平台计价；用户自己登录 AIPDD 平台查看 |

## 2. AIPDD 平台层要改什么（对接差距清单）

### 2.0 基线：源码已实现（不需要平台重做）

| 已实现 | 证据 |
|---|---|
| gRPC `ComputeDeviceGateway` 双向流：会话、心跳、租约续期、任务事件 | `proto/compute_device.proto`、`compute_device/gateway.rs` |
| 设备身份（`nodeId` + `machineCodeHash` + 自生成 `node_secret`） | `compute_device/session.rs` |
| 能力上报、runtime snapshot、`accepting` 接单判定 | `session.rs`、`gateway.rs` |
| 能力目录与任务类型（capability ↔ `taskTypeCode`）及接单 policy | 桌面端 adapters + 平台 `shared-tasks/types` |
| 供给记录 / 收益查询 REST（`shared-tasks/supply/*`） | `src/api/shared-compute.ts` |
| Key 读账户余额（`/user/info`） | `src/api/auth.ts` + api-link `aipdd-key.ts` |
| AWcoin 奖励总账 | `shared-compute.ts`、`coin.ts` |

### 2.1 必须改（否则插件无法对接）

#### G1. 让设备会话接受 API Key 鉴权

- **现状**：参考实现的 gRPC 连接不带 Authorization，靠本机自生成的 `node_secret`
  标识设备；用户侧的 Key 鉴权只覆盖部分 REST 接口。
- **要改**：设备会话（`DeviceSession` 双向流）的请求元数据接受 API Key
  （`Authorization: Bearer sk-…` 或 `x-api-key`，走 TLS），插件只用 Key 与平台通信，
  不再需要单独的设备令牌或密钥。
- **验收**：插件只凭 Key 即可建立会话、心跳与接单，不需要任何额外凭据。

#### G2. 奖励归属与对账

- **现状**：AWcoin 奖励入账依赖登录账户；无 Key 维度的对账视图。
- **要改**：明确奖励记到 Key 所属账户；幂等键 `assignment:<assignmentId>`；
  提供按设备 / Key 的对账字段。
- **验收**：完成一单后，Key 账户余额变化与 assignment 记录一致。

### 2.2 不需要平台改的（明确排除）

- **积分展示与使用**：插件不展示积分，用户自己登录 AIPDD 平台查看，平台无需为本插件
  新增兑换或消费接口。
- **能力目录与任务类型**：已实现（见 §2.0 基线），插件按现有命名上报即可。
- **宿主会话桥、风控限额、运行时分发**：非本期必须项，不纳入本方案。

## 3. 插件层要做什么

### B1. 位置与命名

- 新插件：`awbotdsh-client/packages/client/awbotdsh-local-compute`
- 包名：`@aipdd/dsh-awbotdsh-local-compute`；`dsh.id = awbotdsh-local-compute`；显示名「本地算力」。
- 设置命名空间：`awbotdsh-local-compute`。Key 不复制存储，从共享凭据服务读取
  （`aipdd-key.ts` 是 AIPDD Key 的唯一读写入口）。
- dshGo 清单：`contributes.panels = [{ id: "local-compute", title: "本地算力", placement: ["session.tab", "features"] }]`；
  可选 `composer.strip` 显示接单状态。

### B2. 模块划分

```
src/
  key/        aipdd-key-bridge.ts    读共享凭据、掩码元数据（不落明文）
  runtime/    ollama.ts comfyui.ts registry.ts
                                     探测 11434 / 8188、起停、模型与工作流清单、健康检查
  session/    register.ts heartbeat.ts accepting.ts gateway.ts
                                     Key 鉴权 → 注册(accepting=false) → session → 心跳(accepting=true)
  executor/   ollama-executor.ts comfyui-executor.ts types.ts
                                     统一任务 envelope，按能力分派，上报用量证据
  client/     panel.tsx locales.ts    原生面板 + 网页半侧，中英文
  config.ts   data-root.ts            $DSH_HOME/awbotdsh-local-compute，状态文件 0600
  compose.ts  cordis.patch.yml       依赖注入与入口
```

### B3. 本地算力生产（Ollama + ComfyUI）

- **探测**：`http://127.0.0.1:11434/api/tags` 列 Ollama 模型；`http://127.0.0.1:8188` 检查 ComfyUI；只连回环地址。
- **托管**：插件用 `subprocess` 起停 `ollama serve` / ComfyUI；数据与模型目录遵守 dataRoot
  （安装目录只放程序）。
- **资源约束**：并发槽默认 1，显存 / CPU 上限、任务超时、一次最多选择 N 类能力。
- **断线恢复**：durable intent 保留「用户想接单」的意图；重连时重新走
  「注册 → session → accepting」顺序，不得跳过。

### B4. 接单状态机（对齐 AIPDD 现有规则）

```
closed → key-ready → registered(accepting=false)
       → session-up → accepting(heartbeat 成功)
```

- 任一环节失败：回退到 `registered(accepting=false)` 并向云端上报不可接单，
  同时保留 durable intent 以便下次恢复。
- 关闭接单：先报 `accepting=false`，再停 session，最后停本地服务
  （本地服务是否停止遵循用户设置，不强行停）。
- 手动心跳、能力刷新、行级开关都必须走同一状态机，不允许绕过 session 成功条件。

### B5. 积分：不展示

- 插件内不显示余额、收益或任何积分数字；面板只提供「登录 AIPDD 平台查看积分」的跳转入口。
- **不做本地计价**：不实现单价 / 时长 / 算力折算，不预估收益；执行器的输出只含任务结果与
  如实上报的用量证据（如 token 数、耗时），计价完全在平台。

### B6. 数据与安全

- 状态文件只存：设备绑定记录、接单意图；全部 0600，
  位于 `$DSH_HOME/awbotdsh-local-compute`。
- Key 明文永不落盘、永不进日志、永不回显，界面只显示掩码。
- 出站只连 `api.aipdd.work`（及配对下发的同类地址）与 `127.0.0.1`（本地服务），走 TLS；
  不接受调用方传入 URL。
- Key 被移除时立即断开 session。

### B7. 界面（「本地算力」菜单）

面板分三块，一张卡只讲一件事：

1. **账户**：Key 掩码、「去设置 Key」入口、「登录 AIPDD 平台查看积分」链接。
2. **本机能力**：Ollama（模型数）、ComfyUI（端口 / 在线）、接单开关、当前并发与在线状态
   （用 `metric` + `progress`）。

不设收益卡片；积分只在 AIPDD 平台查看。

状态条（可选）：`接单中 · 2 个模型`，≤ 24 字；中英文都写。

### B8. 测试与收口

- **单元**：状态机（session 失败不得报 accepting）、能力上报、不出现本地计价。
- **集成**：mock 平台接口覆盖 401 / 过期 Key / 解绑 / 任务完成。
- **手动**：真机 Ollama + ComfyUI 各接一单，平台侧确认积分到账（插件内不核对数字）。
- **架构守卫**：`arch:check`（插件自带 `scripts/check-plugin-architecture.mjs`）。
- **收口**：`pnpm typecheck && pnpm lint && pnpm check:architecture`；
  升版同步 `plugins-index.json`；README 全语言版本同步。

### B10. 证据签名 sidecar（共享算力的前置条件）

目标：抵御开源 DSH 插件 TS 代码被篡改后伪造算力执行证据。sidecar 是独立的闭源可执行程序，
运行在独立操作系统进程中；它只提高篡改成本，平台验签 + G3/G4 才是信任根。
sidecar 随插件包安装，并纳入环境监测：只有安装且校验通过的 sidecar 运行时，才允许开启共享算力接单。

#### 划分原则

- 交给闭源 sidecar：生成任务可信证据、密码学签名、读取原始不可替代数据源。
- 交给开源插件：UI 面板、平台 gRPC 会话、任务调度、托管/探测 Ollama/ComfyUI、IPC 调用 sidecar、
  上传文件、上报事件、用户配置。
- 插件可被篡改，因此插件输出的业务数据本身不被平台信任，必须附带 sidecar 产出的密码学证明。

#### sidecar（闭源二进制）职责

1. 首次运行生成设备非对称密钥对，私钥保留在 sidecar 内部永不输出；设备公钥 `dev_pub` 交由插件上报平台并与 nodeId 绑定。
2. IPC 入参仅接收平台下发任务凭证（assignmentId / taskNonce / inputHash）、日志目录、产物输出目录路径；不接收 token、耗时、文件内容等业务数据（inputHash 属于平台下发的任务凭证字段，不是运行指标）。
3. sidecar 自行读取磁盘上 Ollama/ComfyUI 原始运行日志与产物文件，提取原生 metrics，计算文件 sha256 摘要。
4. 使用内部设备私钥对完整证据结构生成 `proof_signature`，输出签名与证据元数据给插件。
5. 路径越界防护；不访问网络，不接收 AIPDD API-Key，不管理 runtime 进程。

#### DSH 插件 awbotdsh-local-compute 职责

1. 原有全部能力：UI 面板、gRPC 设备会话、心跳状态机、Ollama/ComfyUI 探测托管、任务调度、文件上传。
2. 强制将 Ollama/ComfyUI 完整原始响应日志落盘至 `$DSH_HOME/awbotdsh-local-compute`，供 sidecar 读取。
3. 管理 sidecar 分发（随包安装）、版本、完整性 hash 校验、进程启停保活；通过 IPC 调用 sidecar 获取签名证据。
4. gRPC 上报任务事件必须携带平台原始任务凭证、sidecar 输出的 `evidence_meta` 以及 `proof_signature`。
5. 环境监测：sidecar 未安装、未运行或完整性校验失败时拒绝接单，并在面板中显示为缺失项。

#### 平台侧配套（补充 G3）

1. 设备注册时存储 `nodeId ↔ dev_pub` 映射。
2. 任务上报接收 `proof_signature`，使用绑定公钥验签；验签失败直接判定证据无效，不计 AWcoin 奖励，记入风控审计。
3. 验签仅作为增强校验，G3/G4 全套校验逻辑不可删除。

#### 风险备注

1. 本机拥有管理员权限的攻击者可以替换 sidecar 二进制或篡改磁盘原始日志，本方案无法抵御该场景，依赖平台兜底风控。
2. 无法抵御攻击者窃取 API-Key 后完全绕过 DSH 与 sidecar 直接实现外部 gRPC 客户端；该场景上报缺少合法签名，平台直接拒绝发放奖励。
3. AIPDD 凭据库需要增加调用方权限控制，仅白名单插件 `awbotdsh-local-compute` 允许读取 AIPDD_API_KEY，防止第三方插件窃取密钥。

#### 边界权衡

1. 把「证据采集 + 密码签名」放到隔离的闭源 sidecar 进程，覆盖最容易被 TS 篡改的环节。
2. 复杂业务、网络、UI、进程托管全部留在成熟的 DSH 插件，不需要大改原有架构。
3. sidecar 不碰密钥、不碰网络，最大程度缩小闭源二进制攻击面；闭源部分代码量尽量小，逻辑尽量简单。
4. sidecar 只提高篡改成本，平台验签 + G3/G4 才是信任根。

## 4. 业务架构图

```mermaid
flowchart LR
  U[用户] -->|输入一次 AIPDD API Key| P[DSH 开源插件<br/>awbotdsh-local-compute]

  subgraph LOCAL[本机算力域]
    P -->|托管/探测| O[Ollama<br/>127.0.0.1:11434]
    P -->|托管/探测| F[ComfyUI<br/>127.0.0.1:8188 / 8190]
    P -->|完整原始日志 + 产物| D[(磁盘<br/>$DSH_HOME/awbotdsh-local-compute/logs/raw)]
    P -->|IPC：只传凭证与路径| SC[闭源 sidecar<br/>独立进程]
    SC -->|读盘提取 metrics / sha256| D
    SC -->|proof_signature + evidence_meta| P
  end

  subgraph AIPDD[AIPDD 平台]
    P -->|gRPC<br/>API Key 鉴权 + dev_pub| T[设备会话与 nodeId 绑定]
    P -->|任务事件：凭证 + 证据 + 签名 + 产物| V[验签 + G3 + G4]
    V -->|全部通过| L[AWcoin 记账]
    V -->|任意失败| R[不给积分<br/>风控审计]
  end

  U -.->|自己登录查看积分| L
```

平台按 API-Key 鉴权下发任务；插件执行任务并把原始日志与产物落盘；sidecar 读盘采集指标并签名；
插件组装带凭证、证据、签名与产物的上报；平台用预先绑定的 `dev_pub` 验签，再跑 G3/G4，
全部通过才记 AWcoin，否则不给积分并进入风控审计。插件不展示积分，用户自己登录 AIPDD 平台查看。

## 5. 分阶段实施计划

| 阶段 | 范围 | 依赖 | 验收 |
|---|---|---|---|
| P1 | 插件骨架 + 设置分组「本地算力」+ 读 Key 掩码 + Ollama / ComfyUI 探测 + 面板 | 无（纯客户端） | 面板正确显示在线状态；Key 不落盘 |
| P2 | 托管 Ollama / ComfyUI 生命周期 + 本地推理工具卡 + 任务队列与计量 | P1 | 可从面板起停并跑一次本地推理 |
| P3 | Key 鉴权接单 + 注册 / 心跳 / 接单状态机 + executor | 平台 G1–G2 | 接一单并回传结果；失败不报可接单 |
| P4 | 引入 B10 sidecar 签名增强：随包安装、环境监测门禁、证据上报 | P3 | 无 sidecar 不能接单；有 sidecar 时上报带签名证据 |

P3 范围是基础插件 + 平台 G1–G4，sidecar 不在 P3 内。P1 对现有代码零侵入，建议先做；P3 需要 §2 的平台差距先关闭。

## 6. 主要风险与待确认项

1. **平台差距清单归谁做**：G1–G2 需 AIPDD 平台团队确认接口形态、路径与鉴权。
2. **DSH 插件边界**：插件能否长期驻留接单进程（引擎内长任务是否允许常驻）。
3. **运行时分发**：ComfyUI / Ollama 体积大，是否随插件分发还是要求用户自装。
4. **gRPC 客户端**：主路线是在插件内用 Node 实现 `ComputeDeviceGateway` 双向流；
   仅在迁移成本过高时评估复用 AIPDD worker 作 sidecar（涉及二进制分发与许可，
   需登记 `docs/dev-kit/THIRD_PARTY.md`）。
5. **sidecar 二进制**：跨平台二进制分发、自动更新、二进制完整性校验机制待定；闭源二进制需登记 `THIRD_PARTY.md`。

## 设备注册流程

1. DSH 插件启动本地算力。
2. 插件 spawn sidecar，调用获取设备公钥 `dev_pub`。
3. DSH 插件通过 gRPC 设备注册接口，把 `dev_pub` 上报平台，绑定当前 nodeId。
4. 平台存储 `nodeId ↔ dev_pub` 映射关系，后续所有该设备任务上报，都用这个公钥验签。
