# 创作契约（v1）

本文件是 [ARCHITECTURE.md](ARCHITECTURE.md) §4、§5 的可执行摘要，只复述已冻结的契约，不引入新决策。实现与本文冲突时以架构文档为准，并先补 ADR。

内部主名是 **Creation**，`drama` 只作兼容层：旧名（`DramaSettings`、`DramaService`、`DramaState`、`DramaKey`、`DramaLocales`）以 `@deprecated` 别名保留，新代码统一使用 `Creation*`（`CreationSettings`、`CreationService`、`CreationState`、`CreationKey`、`CreationLocales`）。

对应代码（Host 侧类型，不含 `src/contract/index.ts`，由主流程统一收口）：

| 模块 | 职责 |
| --- | --- |
| `src/contract/job.ts` | Job / JobStep / JobEvent / Checkpoint、状态机、事件名 |
| `src/contract/model.ts` | ModelRef、Capability、Cost、ToolResult |
| `src/contract/http.ts` | `/api/creation/v1` 路径、幂等头、游标分页、错误体与唯一错误码词表（UPPER） |

## 1. HTTP 资源与命令

规范前缀：`/api/creation/v1`。资源 + 命令，不使用单一 action 大开关。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/projects` | 项目列表，游标分页 |
| POST | `/projects` | 创建项目，支持 `Idempotency-Key` |
| GET | `/projects/{id}` | 项目详情（`project.json` 的 DTO） |
| PATCH | `/projects/{id}` | 局部更新 |
| DELETE | `/projects/{id}` | 删除项目并清理其目录；必须显式确认（见下），否则 409 |
| GET | `/projects/{id}/source` | 源文 |
| PUT | `/projects/{id}/source` | 写入源文 |
| GET | `/projects/{id}/episodes` | 分集 |
| GET | `/projects/{id}/beats` | Beat 列表 |
| PATCH | `/projects/{id}/beats` | Beat 局部更新 |
| GET | `/projects/{id}/canvas` | 画布 |
| PUT | `/projects/{id}/canvas` | 写入画布 |
| GET | `/projects/{id}/canvas/configs` | 节点配置 |
| PUT | `/projects/{id}/canvas/configs` | 写入节点配置 |
| POST | `/projects/{id}/generation-runs` | 提交生成，返回 `{ jobId }` |
| GET | `/projects/{id}/artifacts` | 产物列表，游标分页 |
| POST | `/projects/{id}/artifacts/{artifactId}/bind` | 绑定产物到 Beat 槽位（请求体见下） |
| GET | `/projects/{id}/assets` | 素材列表 |
| POST | `/projects/{id}/assets` | 导入素材 |
| GET | `/jobs` | 任务列表 |
| GET | `/jobs/{id}` | 任务详情（含 steps） |
| GET | `/jobs/{id}/events` | SSE 事件流 |
| POST | `/jobs/{id}/cancel` | 取消，等待适配器停止；未知任务 404 |
| POST | `/jobs/{id}/resume` | 断点恢复：只重跑失败且可重试的 Step，已提交 Step 跳过；无可恢复 Step 时 409 + `details.reason`（见下） |
| GET | `/models` | 宿主模型目录 |
| GET | `/models/{ref}/capabilities` | 能力元数据，`{ref}` 为 `<provider>:<model>` 的 URI 编码 |
| GET | `/settings` | 设置 |
| PATCH | `/settings` | 更新设置 |

契约规则：

- 写命令支持 `Idempotency-Key` 头；幂等键 = 项目 + 步骤 + 输入哈希，重复提交返回同一 Job。
- 生成命令返回 `{ jobId }`，不返回产物内容。
- 错误统一为 `{ error: { code, message, requestId, retryable, details? } }`；`code` 为稳定字符串，`retryable` 决定是否可重试。
- 错误码只有一套词表：`src/contract/errors.ts#ErrorCode` 的 UPPER 码（`INVALID_REQUEST`、`INVALID_ID`、`NOT_FOUND`、`CONFLICT`、`IDEMPOTENCY_CONFLICT`…），外加 `src/contract/http.ts` 显式声明的边界扩展码 `FORBIDDEN`（403，宿主所有者准入）。不再存在小写同义词表。
- 404 只由显式分支或结构化缺失信号产生（契约 `NOT_FOUND`、主机 errno `ENOENT`/`ENOTDIR`、任务注册表 `JOB_NOT_FOUND`）；调用方按 `code` 分支，**不得解析 `message` 文案**（含中文）判断语义。
- 列表使用游标分页（`cursor` + `limit`，响应 `{ items, nextCursor }`，`nextCursor: null` 表示结束）；禁止无界数组。
- 资源 DTO 不泄漏内部路径、密钥、适配器对象。
- 旧 `/api/drama/*` 只作为边界适配器存在；**不得新增旧接口**。

### 1.1 绑定产物（`POST /projects/{id}/artifacts/{artifactId}/bind`）

- 路径参数：`projectId`、`artifactId`。`artifactId` 就是主产物，是唯一事实来源。
- 请求体：`{ groupId, episode, beat, slot }`，四个字段都必填：
  - `groupId`：候选组 id，非空字符串。
  - `episode`：正整数，与 `EpisodeState.index` 一致。
  - `beat`：正整数，与 `Beat.index` 一致。
  - `slot`：`firstFrame` | `video` | `audio`。
- 缺任一字段、`slot` 不在白名单、或 body 里的 `primaryArtifactId` 与路径 `artifactId` 不一致 → 400 `INVALID_REQUEST`。不从其它 body 字段推断 `slot` / `episode` / `beat`，也不借该入口改文案或绑定其它槽位。
- 成功返回 `{ data: { projectId, artifactId, slot, beatContext } }`；写入仍走既有 Beat 绑定命令（`bindings[slot] = { groupId, primaryArtifactId: artifactId }`）。

### 1.2 删除项目（`DELETE /projects/{id}`）

- 破坏性操作必须显式确认：query `?confirm=true` 或请求体 `{ "confirm": true }`。
- 缺失确认（或值为其它任何值）→ 409 `CONFLICT`，`details.reason = "confirmation_required"`；不替调用方补 `confirm=true`，也不静默删除。
- 旧 `/api/drama` 的 `delete`（`{ confirm }`）行为不变，仍是旧的 400 文案错误。

### 1.3 恢复任务（`POST /jobs/{id}/resume`）

- 断点恢复按 Job Step 检查点执行（`src/jobs/step-journal.ts`）：提交新任务，**只重跑失败且可重试的 Step**；已成功的 `commit-artifact` Step 直接跳过，不再调用适配器（不重复扣费、不重复落产物）。
- 幂等键沿用被恢复任务的键（记录里带 `resumedFrom`），不新造身份。
- 成功返回 `{ data: { jobId, projectId, resumedFrom, steps } }`；`steps` 列出本次要重跑的 Step。
- 未知任务 → 404 `NOT_FOUND`。
- 以下情况 409 `CONFLICT`，`retryable: false`，`details.implemented = true`；调用方按 `details.reason` 分支：
  - `reason = "job_running"`：任务仍在 `running` / `stopping`，无需恢复。
  - `reason = "job_cancelled"`：任务已取消（取消是用户意图，不自动重跑）。
  - `reason = "no_resumable_steps"`：任务已成功、或失败项不可重试/已达重试上限（`steps` 给出失败摘要）。
  - `reason = "checkpoint_missing"`：没有 Step 检查点记录（旧任务或非可恢复入口）。
  - `reason = "operation_not_resumable"`：操作描述不属于可重放的生成入口。
- 失败分类三态：`retryable` / `not_retryable` / `unknown`；同一 Step 最多尝试两次（首次 + 一次重试），不可重试的 Step 原地失败。

### 1.4 当前实现状态（2026-12-14）

上表是冻结目标；`src/api/v1-routes.ts` 当前已接入的路径如下，其余仍是目标态，不要按已实现调用：

- 只读：`GET /projects`、`GET /projects/{id}`、`GET /projects/{id}/canvas`、`GET /projects/{id}/artifacts`（Artifact/Group 视图，游标分页）、`GET /projects/{id}/assets`、`GET /models`、`GET /jobs/{id}`、`GET /jobs/{id}/events`（SSE）。
- 写命令：`POST /projects`、`PATCH|DELETE /projects/{id}`、`PUT /projects/{id}/canvas`、`PUT /projects/{id}/canvas/configs`、`POST /projects/{id}/generation-runs`、`POST /projects/{id}/artifacts/{artifactId}/bind`、`POST /jobs/{id}/cancel`、`POST /jobs/{id}/resume`（按 Step 检查点恢复，见 §1.3）。
- 未开放（仍只经旧 `/api/drama` 或尚未实现）：`/projects/{id}/source`、`/episodes`、`/beats`、`GET /jobs`、`/models/{ref}/capabilities`、`GET|PATCH /settings`。
- 写命令的 `confirm`（§1.2）、`bind`（§1.1）与 `resume`（§1.3）规则以本节及上文为准；`Idempotency-Key` 只在已开放的写路径生效（持久化、24h TTL、同 key 串行）。
- 冒烟 `scripts/smoke.mjs` 覆盖：v1 列表/详情/任务读取、`DELETE` 缺确认 409、`bind` 非法 slot 400、`resume` 无可恢复 Step 409 + `details.implemented=true`；不依赖外部模型的 3D 服装设计内置引擎（`creation_garment` 的 `env` / `templates` / `create` / `simulate` / `export` glb 与 dxf、`catalog3d`，未配置 3D 模型时 `generate3d` 返回 `ok:false` 且错误包含「设置 → 模型」）；不覆盖需要密钥的媒体调用，也不发起真实 3D 模型生成调用。

## 2. Agent 工具分组

工具按业务上下文分组，只做 schema 映射与结果裁剪，调用应用服务：

```text
creation_project    项目/源文/阶段
creation_story      分集/Beat/提示词
creation_canvas     画布与节点配置
creation_generate   生成任务
creation_job        任务查询/取消/恢复
creation_library    素材与产物
creation_models     模型目录与能力
creation_stage      3D 场景/摄像机/关键帧（Stage：list/get/create/save/镜头与角色/关键帧/时间轴/plan/delete/export/import_blend/blender_status/generate3d）
creation_garment    3D 服装设计（内置版型 / 试衣 / PBD 布料模拟 / 导出 / 图片生成 3D：env/templates/catalog3d/list/get/create/save/delete/simulate/export/generate3d）
creation_tools      工具箱/ComfyUI/AIPDDCut
```

结果形状为 `ToolResult`：`taskId?`、`artifactIds`、`warnings`、`resolvedModel`。只返回稳定 ID（`projectId`/`jobId`/`artifactId`），不返回整库状态、settings/凭据或内部路径。旧 `drama_*` 仅作兼容别名，不扩展。`creation_job` 当前只提供 `status` / `cancel`；断点恢复只在 HTTP `POST /jobs/{id}/resume` 开放（§1.3），工具面不额外暴露恢复动作。

3D 服装设计与 3D 导演台的 HTTP 动作（旧 `/api/drama` 边界适配器，见 `src/api/garment-routes.ts` / `src/api/stage-routes.ts`，不新增旧接口）：`GET garment-env` / `garment-templates` / `garment-list` / `garment` / `model3d-catalog`；`POST garment-create` / `garment-save` / `garment-delete` / `garment-simulate` / `garment-export` / `garment-generate3d` / `garment-import-model`；`GET stage-list` / `stage` / `stage-blender`；`POST stage-create` / `stage-save` / `stage-delete` / `stage-export` / `stage-import-blend` / `stage-generate3d`。图片生成 3D 的模型选择遵循 DSH 模型网关：调用方显式 model → 创作设置 `model3dModel`（分类键 `threeD`）→ 宿主 `awbotdshModelDefaults` 的 `threeD` 分类默认 → 平台默认 → 明确报错（不猜模型）。

## 3. 事件与协议

命名：`<上下文>.<过去式>`。当前集合：

```text
project.created
job.queued / job.started / job.progressed / job.succeeded / job.failed / job.cancelled
artifact.created
artifact.bound
asset.imported
```

- 事件在状态提交后发布；载荷只含 ID 与必要摘要，消费者必须可重放。
- Job 事件持久化后经 `/jobs/{id}/events` 以 SSE 推送；UI 不靠轮询猜测状态。
- 状态迁移只允许 `queued → running → succeeded|failed|cancelled` 与 `queued → cancelled`；终态不可回退，非法迁移显式报错。`job.progressed` 不改变状态。
- 取消必须传播到下游适配器并等待其停止；失败重试只重跑失败 Step，不重复生成已提交产物。

## 4. Settings

- `GET/PATCH /settings` 只承载可序列化的偏好（模型选择、默认参数）。
- Settings 与凭据分离：settings 只存 `SecretRef`，密钥只进宿主凭据服务。
- 能力元数据只来自宿主模型目录；插件不内置模型清单，缺省必须显式报错并给出设置入口。

### 4.1 资产通道

- 资产主通道是数字资产：平台资产服务（`awbotdshPlatformAssets`，由 `awbotdsh-api-link` 提供）存在时，`assetChannelStatus()` 恒报 `channel: 'platform'`，`ready` 只由该服务的 `status().storageReady` 决定；上传走 `assets.upload()`，对象 key 记为平台资产 id。
- 平台服务未接入时只剩本机直连（`channel: 'local'`，`ready` 取决于 `assetPublicBaseUrl` 是否可被外部访问）。本插件的阿里云 / 腾讯云 / TOS 字段只回显、不再决定去向（标注「未使用（数字资产管理优先）」）；对象存储只在「设置 → 应用设置 → 数字资产」里显式选择时由数字资产管理使用。
- 设置页只提供两个默认勾选的开关（IPv6 本机直连、AWBotDSH 数字资产管理）。保存时提交 `{ assetChannel: 'local', assetPublicBaseUrl }`，取消 IPv6 则地址为空串；两项都不勾时拒绝保存。数字资产管理是否优先由宿主按服务状态判定，不由这两个开关提交。
- 云同步（`artifactSync.cloud`）只经平台资产服务：未就绪时工具箱任务前置检查阻断，建项目降级为警告；上传成功后写回外链，台账写回失败按 `pending` 标记待重试。
- `GET/POST /asset-channel` 读写这些设置，`POST /asset-channel-test` 探测当前通道并返回 `{ ok, channel, url, detail }`。
- 参考素材（`references`）可以保存本机地址（`/drama-media/<项目>/<相对路径>`、`/drama-asset/<令牌>` 或项目内相对路径）。图片模型直接把本机文件作为 multipart 参考字节读取，不要求公网地址；需要公网地址的模型接口（如视频）在生成时逐个解析：`http(s)` 地址直接使用，台账已有 `externalUrl` 直接复用，本地素材才自动上传换取公网地址（平台数字资产 → TOS → 已配置的公开直连地址），都没有时抛出可操作提示。参考用途的 `POST /asset-link` 在无公开地址时（`allowLocal: true`）返回项目内 `/drama-media/...` 地址，复制外链用途仍明确报缺公开地址。

## 5. 存储 schema 版本规则

- 项目目录：`project.json`、`canvas.json`、`node-configs.json`、`source/`、`assets/`、`artifacts/`；`project.json` 是权威文档。
- 每个 JSON 文档带 `schemaVersion`；写入采用临时文件 + 原子替换。
- 同一 schema 版本管理全部拆分文件（提示词历史、产物清单等），不得各自演进。
- 产物文件写入后不再修改，缩略图/转码是带新 id 的派生产物。
- Job 与事件使用 SQLite；迁移脚本只增不改，迁移失败中止启动并给出可操作错误。
- 任何破坏性迁移必须先提供备份与恢复路径。
