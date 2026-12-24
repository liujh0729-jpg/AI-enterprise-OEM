# 创作插件架构（冻结版）

- 状态：**FROZEN v1.1**
- 冻结日期：2026-12-14（v1.1：新增 Stage 上下文，ADR：[2026-12-14-stage-3d-director-context](../../../../.agents/notes/implemented/architecture/2026-12-14-stage-3d-director-context.md)）
- 适用范围：`@aipdd/dsh-awbotdsh-media` 及其面板、客户端、Agent 工具、宿主服务
- 变更方式：任何偏离必须先写架构决策（ADR），说明动机、影响与迁移，再提升版本号；实现不得先于决策。

本文件是创作插件后续所有功能新增与重构的唯一架构依据。现有代码按迁移计划逐步收敛；**新功能从生效之日起必须直接落在本架构内，不再向旧结构追加**。

## 1. 第一原则

1. **契约优先**：先定义领域模型、HTTP/工具/事件/持久化契约，再写实现。
2. **业务纵切**：按业务能力组织模块，不按 `service/routes/components` 技术层横切。
3. **任务与产物是一等公民**：长任务有状态机、检查点、幂等与恢复；生成产物不可覆盖，只能追加版本。
4. **依赖单向**：入口 → 契约 → 应用 → 领域 → 端口 → 适配器；反向依赖禁止。
5. **显式优于隐式**：模型、参数、默认值、错误、成本都必须显式解析；禁止静默兜底。
6. **本地优先、可移植**：项目、素材、产物、草稿以本机文件为真源；云端只是适配器。
7. **一个事实一个所有者**：共享状态挂在拥有它的服务或聚合上，不建全局单例。

## 2. 架构形态

**契约优先的模块化单体**：一个插件包、一个宿主进程、一组纵切上下文。不引入微服务、消息中间件或通用工作流引擎。

```text
contract   对外稳定契约：HTTP、Agent 工具、事件、持久化 schema
   ↑
application  用例编排、事务边界、权限、幂等、成本确认
   ↑
domain     纯业务规则：状态机、版本、候选、绑定、定价、校验
   ↑
ports      仓储、模型网关、媒体网关、任务运行器、剪辑器、时钟
   ↑
adapters   文件、SQLite、HTTP、AIPDD、火山、ComfyUI、AIPDDCut、ffmpeg
```

约束：

- `domain` 不 import 框架、文件系统、网络或 UI。
- `application` 不拼 HTML、不直接发 HTTP、不写 SQL。
- `adapters` 不包含业务分支；供应商差异在适配器内收口。
- `contract` 只含类型与 schema，不含运行时逻辑。

## 3. 业务上下文

| 上下文 | 职责 | 聚合/对象 |
| --- | --- | --- |
| Project | 项目生命周期、源文、风格、集数与阶段 | Project、Source、Style |
| Story | 分集、Beat、剧本文本、提示词预设 | Episode、Beat、PromptPreset |
| Canvas | 画布图、节点位置、节点配置、选择与版本 | CanvasGraph、NodeConfig |
| Generation | 规划、图片、视频、音频、合成、增强的用例编排 | GenerationRun、GenerationStep |
| Library | 用户素材与生成产物、引用、外链、像素/时长元数据 | Asset、Artifact、ArtifactVersion、ArtifactGroup |
| Models | 模型目录、能力、渠道、限额、计价、默认解析；3D 生成（图片 → 3D）走 DSH 模型网关的 `threeD` 分类 | ModelCatalog、Capability、ModelRef、Generate3dResult |
| Jobs | 任务生命周期、进度、取消、恢复、事件 | Job、JobStep、JobEvent、Checkpoint |
| Tools | 本地工具箱、ComfyUI、AIPDDCut 的定义与执行 | ToolDefinition、ToolRun、Draft |
| Editor | 图片编辑 bounded context | Document、Layer、Mask、Export |
| Stage | 3D（基础设施）：场景、骨骼、镜头、关键帧、渲染导出，结果可供画布、图像创作等使用 | StageDocument、StageShot、KeyframeTrack、StageRender |
| Garment | 3D 服装设计（专业服务，内置引擎）：版型 / 缝合 / 面料 / 人体试衣 / PBD 布料模拟 / 导出，产物回流画布与图像创作 | GarmentDocument、GarmentPatternPiece、GarmentFabric、GarmentArtifact、GarmentEnvReport |
| Settings | 用户设置与密钥引用 | Settings、SecretRef |
| Research | 选题与公开内容检索 | ResearchQuery、ResearchResult |

允许依赖：

```text
Generation → Project, Story, Canvas, Library, Models, Jobs
Tools      → Library, Models, Jobs, Settings
Story      → Project
Canvas     → Project
Library    → Settings
Models     → Settings
Research   → Models, Tools
Editor     → Library
Stage      → Project, Library, Jobs, Models, Settings
Stage      → Canvas（只读引用 Beat/分镜）
Garment    → Project, Library, Models, Settings
Generation → Stage（Stage 渲染产物作为参考视频输入）
Presentation（UI）→ contract only
```

禁止循环依赖。跨上下文只通过应用服务、领域事件或只读 ID 引用协作，不共享可变对象。

### 3.1 语义区分

- **Asset**：用户提供或复用的输入素材。
- **Artifact**：一次生成的不可变产物；重新生成产生新版本，不覆盖旧文件。
- **Binding**：Beat/场景/角色对某个 Artifact 的“主选”引用。
- **Job**：一次异步执行；一个 Job 可包含多个 Step。
- **Node**：画布上的能力声明与配置，不是执行器。
- **Tool**：可直接运行的本机能力（工具箱/ComfyUI/AIPDDCut）。

禁止在同一概念上混用 `result`、`output`、`product`、`generatedFile`；统一使用 `artifact`。

## 4. 领域模型

### 4.1 Project

```text
Project
  id, title, createdAt, updatedAt, schemaVersion
  source: SourceRef
  style: Style
  stages: StageStatus
  episodes: Episode[]（或按需加载的 Episode 索引）
  canvas: CanvasRef
  assets: AssetRef[]
  artifactGroups: ArtifactGroupRef[]
```

项目是可移植聚合：以项目目录为边界，`project.json` 为权威文档，原子替换写入；大对象（提示词历史、产物清单）可拆分文件，但必须由同一个 schema 版本管理。

### 4.2 Episode / Beat

- `Episode`：序号、标题、故事、剧本状态。
- `Beat`：集内序号、台词/旁白、场景、时长、提示词覆盖、绑定（首帧/视频/音频）。
- Beat 的生成参数解析顺序固定：**节点/调用显式参数 → 项目覆盖 → 创作默认 → 全局默认 → 明确报错**。不存在“目录第一项”兜底。

### 4.3 Artifact

```text
Artifact
  id, projectId, kind, groupId?
  file, mime, bytes
  width?, height?, durationMs?
  provenance: { provider, model, channel, paramsHash, promptHash, jobId, stepId }
  cost?: { currency, amount, unit }
  createdAt
ArtifactGroup
  id, projectId, slot, artifactIds[], primaryArtifactId?
```

- 产物文件写入后不再修改；缩略图/转码是派生产物，另有 id。
- 没有 provenance 的产物不得进入候选组或绑定。
- 删除项目时产物随项目目录清理；跨项目引用只能引用 Asset，不能引用 Artifact。

### 4.4 Job

```text
Job
  id, projectId, type
  status: queued | running | succeeded | failed | cancelled
  steps: JobStep[]
  idempotencyKey, inputHash
  createdAt, startedAt?, finishedAt?
  error?: { code, message, retryable, requestId }
  cost?
JobStep
  id, kind, status, progress, checkpoint?, artifactIds[], error?
```

规则：

- 状态只能沿箭头推进；终态不可回退。
- 取消必须传播到下游适配器并等待其停止。
- 幂等键由“项目 + 步骤 + 输入哈希”组成；重复提交返回同一 Job。
- 每个 Step 成功后提交检查点；恢复从第一个未完成 Step 继续。
- 失败重试只重跑失败 Step；不得重复生成已提交产物。
- Job 事件持久化后通过 SSE 推送；UI 不靠轮询猜测状态。

### 4.5 ModelRef / Capability

```text
ModelRef { provider, model }
Capability {
  kind: text | image | video | audio | music | asr | vision | embedding | enhance | threeD
  options: { ratio?, size?, quality?, resolution?, duration?, mode?, maxReferences? }
  channel, pricing?, limits?
}
```

能力元数据只来自宿主模型目录；插件不得内置模型清单或静默默认。缺省必须显式报错并给出设置入口。

图片生成 3D（`Generate3dResult`，见 `src/contract/model3d.ts`）走 DSH 模型网关的 `threeD` 分类，模型选择顺序固定为：调用方显式 model → 创作设置 `model3dModel` → 宿主 `awbotdshModelDefaults` 的 `threeD` 分类默认 → 平台默认 → 明确报错（不猜模型，不取目录首项）。未配置时返回 `ok: false` 与可操作错误，指向「设置 → 模型 → 各分类默认模型 → 3D 模型」。

## 5. 契约

### 5.1 HTTP

规范前缀：`/api/creation/v1`。资源 + 命令，不使用单一 action 大开关。

```text
GET    /projects
POST   /projects
GET    /projects/{id}
PATCH  /projects/{id}
DELETE /projects/{id}

GET    /projects/{id}/source
PUT    /projects/{id}/source
GET    /projects/{id}/episodes
GET    /projects/{id}/beats
PATCH  /projects/{id}/beats

GET    /projects/{id}/canvas
PUT    /projects/{id}/canvas
GET    /projects/{id}/canvas/configs
PUT    /projects/{id}/canvas/configs

POST   /projects/{id}/generation-runs
GET    /projects/{id}/artifacts
POST   /projects/{id}/artifacts/{artifactId}/bind
GET    /projects/{id}/assets
POST   /projects/{id}/assets

GET    /jobs
GET    /jobs/{id}
GET    /jobs/{id}/events        # SSE
POST   /jobs/{id}/cancel
POST   /jobs/{id}/resume

GET    /models
GET    /models/{ref}/capabilities
GET    /settings
PATCH  /settings
```

契约规则：

- 写命令支持 `Idempotency-Key`；生成命令返回 `{ jobId }`。
- 错误统一为 `{ error: { code, message, requestId, retryable, details? } }`。
- 列表使用游标分页；不返回无界数组。
- 资源 DTO 不泄漏内部路径、密钥或适配器对象。
- 旧 `/api/drama/*` 仅作为兼容适配器存在于边界层；**不得新增旧接口**。

### 5.2 Agent 工具

规范工具按上下文分组：

```text
creation_project   项目/源文/阶段
creation_story     分集/Beat/提示词
creation_canvas    画布与节点配置
creation_generate  生成任务
creation_job       任务查询/取消/恢复
creation_library   素材与产物
creation_models    模型目录与能力
creation_stage     3D 场景/摄像机/关键帧（Stage）
creation_garment   3D 服装设计（内置版型 / 试衣 / PBD 布料模拟 / 导出 / 图片生成 3D）
creation_tools     工具箱/ComfyUI/AIPDDCut
```

工具只做 schema 映射与结果裁剪，调用应用服务。结果返回稳定 ID（projectId/jobId/artifactId），不返回整库状态。旧 `drama_*` 作为兼容别名，不扩展。

### 5.3 事件

命名：`<上下文>.<过去式>`。

```text
project.created
job.queued / job.started / job.progressed / job.succeeded / job.failed / job.cancelled
artifact.created
artifact.bound
asset.imported
```

事件在状态提交后发布；消费者必须可重放，事件载荷只含 ID 与必要摘要。

### 5.4 持久化

- 项目目录：`project.json`、`canvas.json`、`node-configs.json`、`source/`、`assets/`、`artifacts/`。
- 每个 JSON 文档带 `schemaVersion`，写入采用临时文件 + 原子替换。
- Job 与事件使用 SQLite，迁移脚本只增不改；迁移失败必须中止启动并给出可操作错误。
- Settings 与凭据分离：settings 只存 `SecretRef`，密钥只进宿主凭据服务。
- 任何破坏性迁移必须先提供备份与恢复路径。

## 6. 执行与恢复

- 生成分为 Step：解析输入 → 解析模型 → 调用适配器 → 下载/校验 → 写入 Artifact → 提交绑定。
- 每步校验产物（MIME、大小、可解码性、像素/时长）后才提交。
- 失败分类：可重试（网络、限流、临时 5xx）、不可重试（参数、鉴权、内容拒绝）、未知。
- 取消后不得再提交新产物；已提交产物保留。
- 成本在调用前可预估、调用后记账；超预算需用户确认。

## 7. UI 架构

- 一个 Shell，按上下文纵切页面模块：Project、Canvas、Library、Models、Jobs、Tools、Settings。
- UI 只消费 typed SDK；页面不得直接 `fetch`。SDK 镜像或生成自契约。
- 画布节点使用 manifest：

```text
{ id, title, schema, capabilities, renderer, executor, resultBinding }
```

- 渲染器只读节点配置与产物元数据；执行走 Job；节点不直接调用模型/ffmpeg。
- 图片编辑器是独立 bounded context：独立 store、历史、导出；通过 Library 交换资产，不共享画布可变状态。
- 文案、主题、快捷键、间距归设计系统；节点不得复制样式或硬编码文案。

## 8. 命名规范

| 对象 | 规范 | 示例 |
| --- | --- | --- |
| 产品/域 | Creation | `creation` |
| 上下文目录 | 单数、kebab-case | `generation/`、`library/` |
| 应用用例 | `<Verb><Noun>` | `StartGeneration`、`ResumeJob` |
| 端口 | `<Domain>Repository/Gateway` | `ArtifactStore`、`ModelGateway` |
| 适配器 | `<Vendor><Capability>Adapter` | `VolcMediaAdapter` |
| 事件 | `<context>.<past-tense>` | `artifact.created` |
| HTTP | 资源复数 + 命令 | `/generation-runs` |
| 工具 | `creation_<context>` | `creation_generate` |
| 节点 id | kebab-case 名词 | `storyboard-grid` |
| 节点动作 | kebab-case 动词 | `node:audio-studio:dub` |
| 文件 | kebab-case；一个文件一个主概念 | `artifact-store.ts` |
| 类型 | PascalCase；输入/输出带 `Input`/`Result` | `GenerateImagesInput` |
| 常量 | SCREAMING_SNAKE_CASE；仅协议常量与安全边界 | `MAX_BODY_BYTES` |
| 文案键 | `<surface>.<element>`，中英成对 | `canvas.modelMissing` |

禁用词：`drama`（仅兼容层）、`result/output/product`（统一 `artifact`）、`auto/default` 作为未解析的隐式行为。

## 9. 安全与可靠性

- 路径沙箱：所有文件访问必须经项目根与 `realpath` 校验，拒绝符号链接逃逸。
- 外链抓取使用协议 + 主机白名单；拒绝私网/回环（显式允许的本机服务除外）。
- 密钥只经凭据服务；日志、错误、产物元数据不得含明文密钥。
- 外部响应按大小、类型、数量、时间设上限；完整结果始终有界。
- 插件初始化失败必须降级到可见状态，不得用未处理拒绝拖垮宿主进程。

## 10. 质量门禁

功能完成必须同时满足：

1. 契约测试：HTTP、工具、事件、持久化 schema。
2. 领域单测：状态机、版本、候选、解析、定价。
3. 应用测试：端口 fake，覆盖成功/失败/取消/恢复。
4. 适配器集成：真实文件/进程/网络边界的最小验证。
5. 一条真实 composition 冒烟；关键旅程 e2e。
6. 分层依赖检查与命名检查通过。
7. 文案中英对齐，错误含可操作指引。
8. 未验证项如实记录。

## 11. 变更控制

- 本文件版本号与冻结日期随架构变更递增。
- 新增功能若无法归入现有上下文，先新增上下文并更新本节依赖图，再写代码。
- 任何例外必须形成 ADR，包含：问题、决策、替代方案、影响、迁移与回滚。
- 旧接口、旧字段、旧节点只能通过兼容适配器保留；不得在新代码中继续扩散。
- **实施纪律**：架构缺陷必须先修正架构并升版，再改代码；不得用临时绕过掩盖架构错误。已批准的迁移必须执行到底，除非新 ADR 明确替代；迁移中的意外失败必须修复后继续，不能停在半迁移状态。每个批次必须定义兼容与回滚策略，并在结束时验证旧数据/旧契约仍可用。

## 12. 实施顺序

架构冻结不要求一次性重写。实施按纵切推进：

1. 契约层：领域 schema、HTTP/工具/事件契约、持久化 schema。
2. Project → Canvas → Story 纵切打通。
3. Generation → Jobs → Artifact 纵切打通，含取消/恢复/成本。
4. Library → Models → Tools 纵切打通。
5. Editor、Research、AIPDDCut、ComfyUI 作为独立上下文接入。
6. 旧实现按上下文迁移，迁移一层、删除一层；迁移期间新功能只进目标结构。

存量对照与批次计划见 [ARCHITECTURE_AUDIT.md](ARCHITECTURE_AUDIT.md)。批次 0 的 S0 安全/数据损失项未完成前不发布；某领域仍有 A0 阻断时，该领域只允许修复与迁移。
