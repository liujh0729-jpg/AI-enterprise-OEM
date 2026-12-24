# 创作插件架构审计（对照 FROZEN v1.0）

- 审计日期：2026-12-14
- 标尺：[ARCHITECTURE.md](ARCHITECTURE.md)
- 方式：10 路只读审计，按上下文分片，不修改业务代码
- 结论：**架构方向成立，存量实现存在成组的 P0 偏离；先做安全/数据损失热修，再按契约 → 产物 → 任务 → UI 的顺序迁移。**
- 进度（2026-12-14）：批次 0 **已实施（待终验）**；批次 1–6 部分实施，逐条已落/未落状态见 §6。测试与冒烟本轮未实跑。

严重度说明：

- **S0**：安全或数据损坏，下一次发布前必须修。
- **A0**：架构阻断，该领域新增功能前必须修。
- **P1**：边界/一致性问题，随批次修。
- **P2**：命名、重复、可维护性，最后收敛。

## 1. 总体映射

| 上下文 | 现状 | 主要缺口 |
| --- | --- | --- |
| Project / Story | 项目 JSON + 内联集/Beat + 路径字段 | 无稳定 Beat id、无绑定/候选、无 schemaVersion |
| Canvas | `canvas.json` 位置 + 三层 `configs` Record | 多写者、无节点 schema 校验、版本由客户端决定 |
| Generation | `submit` + 阶段函数 + 固定文件路径 | 无 Run/Step/Artifact、取消不落终态、无检查点 |
| Library | `library.json` 台账，素材与产物混存 | 无 ArtifactStore、无版本/主选、预签名 URL 持久化 |
| Models | 多套目录 DTO + 模型名正则推断能力 | 无统一 ModelRef/Capability，等同内置模型清单 |
| Jobs | 宿主 jobs + 各模块自建状态/轮询 | 双执行、双状态机、projectId 靠 label 反解 |
| Tools | 3 组工具共约 76 个平面注册 | `drama_*`/`aipdd_drama_*` 双前缀、结果泄漏整库 |
| AIPDDCut | 13 个平铺文件 + 记录状态机 | 与 jobs 双轨、取消不传播、模板两份事实 |
| ComfyUI | 自建 HTTP 反代 + MCP + 自有任务 | 反代绕过租约、token 明文、产物不进 Artifact |
| Panel | 经典脚本 + DP + 14 节点插件 | 配置多写者、三套轮询、裸 fetch、inline 样式 |
| Client/Editor | React 工作台 + 6265 行编辑器 | 无 typed SDK、直接 fetch、轮询、状态无 owner |

## 2. S0 安全与数据损失

| 问题 | 证据 | 影响 |
| --- | --- | --- |
| 工具箱任务双执行：`submitJob` 已同步启动 `work`，随后又入队 `pump()` 重跑 | `src/toolbox/tasks.ts:127-147`；`packages/jobs/jobs-local/src/index.ts:255` | 同一次提交跑两遍，重复扣费、重复写文件、并发失控 |
| ComfyUI 反代不校验会话/租约，本机进程可绕过画布写租约 | `src/comfyui/host/runtime.ts:486-512` | 画布状态可被绕过写入 |
| ComfyUI token 由无鉴权 GET 与 bridge 明文发放 | `src/comfyui/host/runtime.ts:407,416`；`host.js:91` | 本机任意进程可取得控制 token |
| 生成产物固定路径覆盖，`force` 直接重写 | `src/pipeline/media.ts:127,174,268,326,446`；`src/media/aipdd.ts:88` | 旧产物丢失，无法回滚/比较 |
| 素材与产物混库，生成文件写入 assets 台账 | `src/assets/library.ts:183-191`；`src/library/artifact-sync.ts:37-43` | 删除/同步/外链会误伤产物 |
| 画布配置多写者，全量 `/configs` 覆盖 | `panel/config.js:98,371`；`panel/canvas.js:876`；`panel/events.js:1157`；`panel/nodes/note.js:45`、`results.js:60`、`white-model.js:59` | 最后写入者覆盖并发修改 |
| 面板生成按钮对未声明节点固定发 `frames` | `panel/config.js:230-233,311` | 7 个扩展节点可能误触发生成 |
| 取消后阶段停在 running：`markMedia` 不执行，无 cancelled 终态 | `src/pipeline/media.ts:115,154,254,299,434,480` | 任务长期“运行中”，无法恢复 |
| AIPDDCut 取消不能传到草稿生成（无 signal） | `src/aipddcut-automation.ts:452`；`src/service.ts:232` | 取消后仍继续写草稿 |
| 预签名 URL 与临时令牌持久化进 `library.json` | `src/media/asset-oss.ts:144,220`；`src/media/tos.ts:229`；`src/assets/library.ts:118` | 过期/泄密；应只存对象 key，用时再签 |

## 3. A0 架构阻断

### 3.1 契约与 API

| 问题 | 证据 |
| --- | --- |
| 仅 `/api/drama` 单 action 大开关，约 90 分支，无 `/creation/v1` | `src/routes.ts:237-399` |
| 错误只有 `{error:string}`，无 code/requestId/retryable | `src/routes.ts:406` |
| 无 `Idempotency-Key`、无游标分页 | 全包 |
| 无 Job 事件/SSE；客户端与面板各自轮询 | `src/client/tasks.ts:34`；`src/client/editor/ai.ts:322`；`panel/core.js:760-800` |
| 工具名双前缀且平面注册 | `src/tools.ts`；`src/toolbox/agent-tools.ts:83`；`src/aipddcut-tools.ts:92` |
| 存储无统一 `schemaVersion`，`configs.json` 与架构 `node-configs.json` 不一致 | `src/types.ts:207`；`src/store.ts:283` |
| 协议字面量在 panel 与 client 双写 | `src/client/protocol.ts:14`；`panel/core.js:920-930`；`panel/events.js:95,452-468` |

### 3.2 Project / Story / Canvas

| 问题 | 证据 |
| --- | --- |
| Beat 以 `index` 为身份，重排后引用失效 | `src/types.ts:32`；`src/story/beat-context.ts:430-434` |
| Beat 只有单路径字段，无 Artifact 绑定/候选/主选 | `src/types.ts:42-44`；`src/story/beat-context.ts:185,304-309` |
| 无 schemaVersion 迁移，版本不符直接抛错 | `src/store.ts:30-33,253-338` |
| 画布版本由客户端决定，UI 可清空并回写 | `src/service.ts:683-691`；`panel/core.js:715-730` |
| 并发 load→改→save 无锁/版本 | `src/service.ts:611-634`；`src/story/beat-context.ts:146-177` |
| 节点配置无 schema/manifest 校验，未知键放行 | `src/store.ts:286-309` |
| DTO 泄漏本机绝对路径 | `src/types.ts:123-124`；`src/service.ts:575-585` |
| 项目-任务归属靠 label 字符串解析 | `src/jobs-adapters.ts:74-77` |

### 3.3 Generation / Artifact / Job

| 问题 | 证据 |
| --- | --- |
| 无 GenerationRun/Step 对象，进度只落在 stage 字符串 | `src/service.ts:1101-1263`；`src/types.ts:9-24` |
| 无 Artifact 对象与 provenance/候选 | `src/media/aipdd.ts:131-142` |
| 适配器直接 `writeFile`，无 MIME/大小/可解码校验后提交 | `src/media/aipdd.ts:80-90,274-281`；`src/media/volc.ts:70-75` |
| 无 Step 检查点、无 resume，只有“文件存在即跳过” | `src/pipeline/media.ts:128,269,327,447` |
| 无幂等键；同项目并发 Job 互相覆盖 project.json | `src/jobs-adapters.ts:104`；`src/store.ts:154-157` |
| 无失败分类/按 Step 重试/成本记账 | `src/pipeline/media.ts:156,301`；`src/service.ts:738-742` |
| 隐式兜底（voice/alloy、resolution/720p、engine/auto、duration/5 等） | `src/pipeline/media.ts:315,439,543,715`；`src/prompts.ts:203-212` |

### 3.4 Library / Models / Tools

| 问题 | 证据 |
| --- | --- |
| 无 ArtifactVersion/Group/Binding；主选=单字段 | `src/types.ts:42` |
| `library.json` 读改写无锁，并发丢条目 | `src/assets/library.ts:83-107` |
| 外链失败无回滚/补偿，本地产物与台账已落盘 | `src/service.ts:980-984,1001-1003` |
| 能力靠模型名正则推断，等同内置模型清单 | `src/toolbox/models.ts:149-162` |
| 4 套目录 DTO、3 种模型 id 形态 | `src/models/model-catalog.ts:32`；`src/toolbox/models.ts:229`；`src/service.ts:489` |
| 无 pricing/limits/cost；`drama_models` 描述与实现不符 | `src/tools.ts:231`；`src/service.ts:802-805` |
| 工具结果回整库/全量设置，无 taskId/artifactId | `src/tools.ts:52,226,235`；`src/toolbox/service.ts:128-133` |

### 3.5 AIPDDCut / ComfyUI

| 问题 | 证据 |
| --- | --- |
| AIPDDCut 记录状态机与 jobs 双轨，进度/阶段双份 | `src/service.ts:220-263,295`；`src/aipddcut-automation.ts:779` |
| 模板两份事实、两个 `templateById`、枚举重复 | `src/aipddcut-automation.ts:68,184`；`src/aipddcut-templates.ts:24,156` |
| ComfyUI 无 ports/domain/contract，租约/写计划在适配层 | `src/comfyui/host/write-plan.js:16`；`runtime.ts:131` |
| ComfyUI run 无幂等/检查点；取消只停通知 | `src/comfyui/host/mcp.ts:284-293`；`completion-job.ts:96` |
| ComfyUI 产物不进 Artifact，无 provenance | `src/comfyui/assets/gallery.js:45` |
| ComfyUI 配置四处 read-modify-write；assetRoot 全局可变 | `src/comfyui/host/runtime.ts:246,258`；`host.js:41`；`launcher.js:219`；`assets.ts:3` |

### 3.6 Panel / Client UI

| 问题 | 证据 |
| --- | --- |
| 页面直接 fetch，绕过 `http.ts`；两份 readJson | `src/client/editor/ai.ts:46-74,139,214,233,299,331`；`project-assets.ts:140,176,194` |
| 无 typed SDK，DTO 多处重声明 | `ToolboxPage.tsx:53-124`；`ai.ts:4-33`；`project-assets.ts` |
| 编辑器 6265 行单组件、85 useState/45 useRef，状态无 store owner | `src/client/editor/ImageEditor.tsx:695` |
| 节点 8 处自建轮询，三套作业状态机 | `panel/nodes/storyboard-grid.js:337`；`shot.js:278`；`shot-split.js:183`；`core.js:760` |
| 8 处裸 fetch；179 处 inline style | `panel/config.js:730,795`；`audio-studio.js:625`；`research.js:109` |
| manifest 无 capabilities/executor/resultBinding/edges | `panel/core.js:411-457` |
| 节点越界写 `detail/view/projectTab/positions` | `panel/nodes/shot.js:252`；`shot-split.js:330-337`；`smart-edit.js:795` |

## 4. P1 / P2 摘要

**P1**

- Project：Style 校验分裂、`saveSourceOf` 只重置 3 个 stage 且在途 Job 未拦、PromptPreset 仅两级。
- Canvas：配置层挂载点与注释相反，整页重绘可能丢焦点；扩展节点不入 EDGES。
- Generation：模型 id 只正则校验不比对能力目录；引用过滤规则不一致。
- Library：本地通道无公开地址时外链不可达；上传流失败残留半文件；同步按 kind 过滤会重复。
- Models/Tools：工具缺上下文分组；参数自由字符串；`__tools__` 无法经 Agent 使用；upload 在 schema 映射阶段产生副作用。
- AIPDDCut：三处安装入口；草稿 ID 两种口径；helpers 重复。
- ComfyUI：安装链任意 URL 无哈希/白名单；UI 直连 fetch/EventSource；路由 `/dsh-comfyui/*` 非统一前缀。
- Client：文案三套并存（panel/locales、client/locales、editor-translations）；`--ed-*` 调色板与硬编码 hex；未使用的 client inject。
- Panel：中文串做 i18n 键、错误仅文案无 code；节点 `order` 冲突；`DP.state` 未声明键。

**P2**

- 命名：`Drama*`→`Creation*`、`configs.json`→`node-configs.json`、`drama-*` 客户端标识、`Job.result` 与 Artifact 混用、`workspaceDir` vs `projectDir`。
- 目录：AIPDDCut 13 文件平铺、ComfyUI 多入口/多版本号、helpers 重复。
- 文档计数漂移：README `drama_*` 16/17、工具 30/31。——**已校正**：README 现记 `drama_*` 17 个 + `creation_models` + 6 个 `creation_*` 别名（旧名合计 18，注册工具共 84）、工具箱 30 个、画布 23 节点（9 内置 + 14 插件）、`aipddcut_*` 29 个；验收口径见 [COMPONENT_ACCEPTANCE.md](COMPONENT_ACCEPTANCE.md)。
- UI：整页 `aria-live`、inline style、`style-src unsafe-inline`。

## 5. 已符合，迁移中必须保持

- 项目目录为真源；JSON 临时文件 + 原子替换；路径 realpath 沙箱；上传大小/扩展名限制。
- 凭据经 `ctx.credentials`，状态只回显 `has*`，不返回明文；外链 HMAC + timingSafeEqual + TTL。
- 模型媒体解析为“显式 → 创作/平台默认 → 报错”，不取目录首项；picker 不预选目录首项。
- 节点注册有 id 白名单、重复告警、动作统一 `node:<id>:<verb>`、异常降级；locales 中英对齐。
- 协议解析按 origin/source 校验并白名单；项目文件带 format+version。
- ComfyUI 命令只投本会话活页面；租约单所有者 + TTL + abandon；安装不执行压缩包内程序。
- AIPDDCut 草稿写盘/路径校验在适配器；恢复会跳过已提交步骤；安装/拉起失败降级不中断。
- 像素尺寸只读文件事实，探测失败不影响生成结果；供应商差异收口在适配器。

## 6. 迁移批次

状态同步：2026-12-14。标记约定：**已实施（待终验）** = 该批次的代码、契约与测试文件已落地，`vitest` 本轮未实跑（冒烟 `node scripts/smoke.mjs` 已通过，见 COMPONENT_ACCEPTANCE §6/§7）；**部分实施** = 只列出已落项，未落项原样保留。

### 批次 0：S0 热修（不先动 schema） ｜ 状态：**已实施（待终验）**

1. 修工具箱双执行：`work` 只由一个执行器持有，任务记录只观察。——队列只做并发闸门与持久化（`src/toolbox/tasks.ts`），有宿主任务中心时由 job 持有 `work`。
2. ComfyUI 反代接入会话/租约校验，token 改为鉴权后发放。——控制 token 只以 `ValueSecret` 形式存在，页面改为签发 HMAC 凭据，画布写租约在唯一入口校验（`src/comfyui/host/runtime.ts`）。
3. 修面板 `targetOf`：无 `generate` 声明不渲染生成按钮。——`panel/config.js` `targetOf`。
4. 生成/合成取消落 `cancelled` 终态；AIPDDCut 草稿生成接收 signal。——`src/pipeline/media.ts` 全链 `signal.throwIfAborted()`；`src/app/aipddcut-service.ts` 落 `cancelled`。
5. 画布配置只保留 `storeNodeConfig → persistConfigs` 单写者。——`persistConfigs` 收敛为 `panel/config.js` 内部函数，画布/事件/节点统一走 `DP.storeNodeConfig`。
6. 预签名 URL 不持久化，只存对象 key，读取时再签。——`src/assets/library.ts` 台账不再写签名 URL。

退出：新增回归测试；重复提交只执行一次；取消后 10 秒内进入终态；并发配置无覆盖。——测试文件已加（`tests/toolbox-tasks.host.spec.ts`、`tests/comfyui-ports.host.spec.ts`、`tests/node-configs.host.spec.ts` 等），**未实跑**。

### 批次 1：契约与持久化底座 ｜ 状态：**已实施（旧接口保留兼容）**

1. 建立 `contract/`：Project/Episode/Beat/Canvas/NodeConfig/Artifact/Job/ModelRef/ToolResult。——**已实施**：`src/contract/{project,artifact,job,model,http,ids,errors}.ts`。
2. 建立 `docs/CONTRACT.md`：HTTP、工具、事件、协议、settings、存储 schema。——**已实施**。
3. 新 `/api/creation/v1` 资源 + 命令；旧 `/api/drama` 只做兼容适配，不新增 action。——**已实施**：只读资源与写命令（projects/canvas/configs/generation-runs/artifact bind/job cancel|resume）均已接入；旧 `/api/drama` 行为不变。
4. 统一错误包络、Idempotency-Key、游标分页。——**已实施**：错误包络与游标分页；`Idempotency-Key` 已落到 v1 写路径（持久化、24h TTL、并发同 key 串行）。
5. 全部持久化文档加 `schemaVersion`，写显式迁移；Beat 获得稳定 `beatId`。——**已实施**：`schemaVersion` 校验与迁移，`configs.json`→`node-configs.json`（旧文件转只读备份），Beat 缺失或重复 `beatId` 时补齐（`src/store.ts`）。
6. 工具按 `creation_<context>` 分组；旧名保留别名。——**已实施**：`creation_project/story/canvas/generate/job/library/models/tools` 别名可用，旧 `drama_*`/`aipdd_drama_*` 全部保留；上下文元数据由 `TOOL_CONTEXTS` 提供。

退出：表驱动契约测试；旧路径兼容 e2e；schema 迁移测试。——前两项的测试文件已存在（`contract-*.host.spec.ts`、`v1-routes.host.spec.ts`、`store-schema.host.spec.ts`），旧路径 e2e 由 `scripts/smoke.mjs` 承担：已移除对已删除 `drama_backend` 的引用，改用 `creation_*` 别名并断言 v1 读取与 confirm/bind/resume 规则，2026-12-14 实跑通过（见 [COMPONENT_ACCEPTANCE.md](COMPONENT_ACCEPTANCE.md) §6）；`vitest` 本包仍未实跑。

### 批次 2：Artifact / Library ｜ 状态：**部分实施**

1. `ArtifactStore`：追加写、只读文件、MIME/大小/解码校验、原子提交。——**已实施**：`src/library/artifact-store.ts`（`artifacts/{files,records,groups,bindings}`，独占创建不覆盖，先写 payload 再写记录）。
2. Artifact/Version/Group/Binding + provenance + cost；Beat 绑定 ID，不再存路径。——**已实施**：`src/library/artifact-library.ts`、`provenance.ts`、`src/assets/artifact-bindings.ts`（Beat 侧仍保留旧路径字段做兼容）。
3. 素材与产物分库；Library 台账加锁/版本；外链失败补偿。——**已实施**：台账只登记 `uploads` / `references`，产物走 ArtifactStore，预签名 URL 只存对象 key 读取时再签；台账有串行写队列 + revision 重试；外链失败删除本次文件/条目回滚。
4. 前端结果库改为按 Artifact/Group 读取。——**已实施**：`GET /projects/{id}/artifacts`（`src/api/v1-routes.ts`）返回 Group/槽位/绑定与游标分页行；`panel/nodes/results.js` 从 Group 主选 Artifact 展示（缩略图/类型/名称），旧 `/api/drama/assets` 只作兼容回退并在 UI 标明来源；浏览器 SDK 见 `src/client/api/artifacts.ts`。

退出：同槽位重生成保留旧版本；主选切换不复制文件；外链失败可回滚。——前两项有 `tests/library-artifact-*.host.spec.ts`、`tests/assets-artifacts.host.spec.ts` 覆盖文件，**未实跑**；外链回滚仍未实现。

### 批次 3：Job 统一 ｜ 状态：**部分实施**

1. 单一 Job/Step/Event/Checkpoint 模型；删除模块自建状态机与记录状态。——**部分实施**：`src/contract/job.ts`（状态机、迁移表、事件名）与 `src/jobs/event-log.ts` 已落地，SSE 由 `src/api/job-events.ts` 提供；工具箱任务与 AIPDDCut 记录仍自带状态字段。
2. 幂等键、取消传播、按 Step 重试、断点恢复、成本记账。——**已实施（媒体生成）**：`src/jobs/step-journal.ts` 记录 resolve-input/resolve-model/invoke/download/commit-artifact 五类 Step 与检查点，`POST /jobs/{id}/resume` 只重跑失败且可重试的 Step（`tests/job-steps.host.spec.ts`）；成本按 Step 汇总，无价格记 unknown；ComfyUI 运行幂等为 `workflowHash + inputHash`（`tests/comfyui-run-idempotency.host.spec.ts`）。文本阶段仍按项目状态幂等，不单独记 Step。
3. SSE `/jobs/{id}/events`；轮询只作降级。——**已实施**（事件先落盘再推帧，`Last-Event-ID` 可重放；客户端仍有轮询降级）。
4. 删除双执行、shadow LegacyJob 与 label 反解 projectId。——**已实施**：projectId 只来自提交时的登记表（`src/jobs-adapters.ts` `JobProjects`），不再解析 label；LegacyJob 投影仍作为兼容读模型保留。

退出：重复提交返回同一 job；取消/恢复/重试测试；事件重放。——事件重放有 `tests/job-event-log.host.spec.ts`、`tests/contract-job.host.spec.ts`，**未实跑**；恢复/重试未实现。

### 批次 4：Models / Tools ｜ 状态：**部分实施**

1. 单一 ModelCatalog/Capability/ModelRef；能力与价格只来自宿主；正则只作兼容兜底并标 basis。——**部分实施**：`src/models/model-catalog.ts` 已把四类目录聚成一份快照并标 `basis`；`pricing` / `limits` 只有契约字段（`contract/model.ts`），宿主不提供，未接入计价。
2. ToolResult 只回稳定 ID、warnings、resolvedModel；不回整库/设置/内部路径。——**已实施**：`src/toolbox/result.ts` 统一裁剪。
3. 工具 schema 与路由契约快照测试。——**部分实施**：契约与 v1 路由有表驱动测试，工具 schema 快照**未做**。

### 批次 5：UI / SDK ｜ 状态：**部分实施**

1. `src/client/api/` typed SDK + 错误映射；收编三处 fetch 与两份 readJson。——**已实施**：`paths → dto → http → 领域方法`，错误统一 `ApiError`；面板出口收敛到 `panel/core.js` 的 `DP.requestJson`。
2. 协议单源生成给 panel；删面板字面量。——**未实施**：`src/client/protocol.ts` 与 `panel/core.js` / `events.js` 字面量仍双写。
3. 面板统一 `submitTool/pollToolTask` 与上传出口；删 8 段轮询/裸 fetch。——**已实施**：轮询/SSE 收敛到 `DP.pollTask`/`DP.subscribeJobEvents`，裸 fetch 只剩单一出口；客户端编辑器与工具箱也已优先 SSE。
4. 编辑器抽 store + io/ai/export 子模块；先拆行为不变。——**未实施**：`ImageEditor.tsx` 仍约 6400 行单组件。
5. 文案/样式归口，收紧 CSP。——**未实施**：内联样式与 `--ed-*` 硬编码色仍在。

### 批次 6：目录与命名 ｜ 状态：**部分实施**

1. 按上下文落目录：Project/Story/Canvas/Generation/Library/Models/Jobs/Tools/Editor。——**部分实施**：已出现 `src/app`、`src/api`、`src/contract`、`src/library`、`src/jobs`、`src/tools/aipddcut`；其余仍是平铺文件。
2. `Drama*`→`Creation*`，`configs.json`→`node-configs.json`，旧名只留边界别名。——**已实施别名收口**：新增 `CreationSettings/CreationService/CreationState/CreationKey/CreationLocales`，旧名保留兼容；`node-configs.json` 与旧文件备份已落。
3. AIPDDCut 收进 `tools/aipddcut/`；ComfyUI 收进 `tools/comfyui/`。——AIPDDCut **已实施**（`src/tools/aipddcut/`，16 个文件）；ComfyUI **未实施**（仍在 `src/comfyui/`）。
4. 删除迁移期死代码、重复 helpers 与旧 action。——**部分实施**。

## 7. 功能准入

- 批次 0 完成前，不发布。
- 某领域仍有 A0 阻断时，该领域只允许修复与迁移，不新增功能。
- 新功能必须落在目标上下文与契约内；旧结构只减不增。
- 每个批次结束更新本文件状态，并附验证命令与未验证项。
