# 创作插件组件验收（v1）

- 标尺：[ARCHITECTURE.md](ARCHITECTURE.md)（冻结 v1.0）、[CONTRACT.md](CONTRACT.md)
- 写法：每条写「期望」（用户/模型可见结果）+「证据」（命令或测试文件）。**没有实跑过的项一律记入 §9，不写「已通过」。**
- 通用命令（仓库根目录）：

```bash
pnpm install
pnpm --filter @aipdd/dsh-awbotdsh-media check
pnpm --filter @aipdd/dsh-awbotdsh-media bundle
pnpm exec vitest run packages/client/awbotdsh-media/tests
pnpm --filter @aipdd/dsh-awbotdsh-media smoke   # 见 §8，无密钥时媒体阶段自动跳过
```

## 1. 首页入口卡片

首页分为两个板块。**图像与音视频** 6 张卡（AI图像创作 → 音视频工具 → 影视画布 → AI 剪映自动化 → 3D → ComfyUI，ComfyUI 依赖本机服务与可选安装，固定为最后一张）；**专业服务** 1 张卡（3D 服装设计：内置版型 / 试衣 / 布料模拟 / 导出引擎，入口页含项目选择、能力清单、内置引擎状态与打开按钮）。3D 是基础设施，生成结果可供画布、AI图像创作等使用；原「自媒体运营」三张卡已下线并并入智慧生态插件的 AI Word 编辑器。

| # | 验收项 | 期望 | 证据 |
| --- | --- | --- | --- |
| 1.1 | 两个板块 | 首页有 `#app .card-group` 两区，标题依次为「图像与音视频」「专业服务」；每区有说明文字、非空卡片网格，`h3` 带 id 且 section 的 `aria-labelledby` 指向它 | `panel/app.js` `renderHome()`；`panel/locales.js` `home.section*`；`tests/panel-home.client.spec.ts` |
| 1.2 | 图像与音视频卡片与顺序 | 固定 6 张，动作依次 `open-image-editor` → `open-tools` → `open-canvas` → `open-aipddcut-ai` → `open-pro3d` → `open-comfyui`；两次渲染顺序一致 | 同上 |
| 1.2a | 专业服务 → 3D 服装设计卡片 | 「专业服务」板块 1 张卡「3D 服装设计」，动作 `open-garment`；入口页有项目选择、能力清单、内置引擎状态与「打开 3D 服装设计」按钮，且没有「在画布中查看项目」按钮 | `tests/panel-garment.client.spec.ts`；`panel/app.js` `renderGarment()` |
| 1.2b | 3D 服装设计工作台（内置引擎） | 新建款式自带版型模板；试衣页有 3D 视口、体型预设、摆位、视角与实时模拟；3D 视图工具条可切换单 / 双 / 四视图布局、显示开关（网格 / 地面 / 坐标轴）、每视口独立视角 + 放大 / 缩小 / 重置按钮；舞台物件可放置内置物体（人台基座 / 立方体 / 球体 / 圆柱体 / 圆锥体 / 平面）并导入 GLB / GLTF / FBX 模型；人体可切换抽象人结构模型 / 真人模型；版型页可增删改版片；面料页可切换/编辑面料；模拟页可调参数并宿主端解算；导出页可导出 GLB/GLTF/OBJ/STL/DXF/版型 JSON/快照/视频 | `tests/garment-desk.client.spec.ts`、`tests/garment-scene.client.spec.ts`、`tests/garment-avatar.client.spec.ts`、`tests/garment-props.client.spec.ts`、`tests/garment-engine.host.spec.ts`、`tests/garment-service.host.spec.ts` |
| 1.2c | 图片生成 3D（导演台 + 服装） | 两处工作台都可上传图片并选择 3D 模型生成 GLB；未配置模型时给出「设置 → 模型 → 各分类默认模型 → 3D 模型」指引；服装端支持参考模型叠加与按图片新建款式两种模式 | `tests/model3d.host.spec.ts`、`tests/director-generate3d.client.spec.ts`、`tests/garment-desk.client.spec.ts`、`tests/garment-service.host.spec.ts` |
| 1.2d | 3D 导演台视口操控、多视图与放置导入 | 每个 3D 视口带视角工具条（正/后/左/右/顶/底视角预设、放大/缩小/重置、网格/画框开关、操作提示）；视图布局可切换单视图/双视图/四视图，各视口独立相机；「放置」工具条可添加人形与立方体/球体/圆柱体/圆锥体/平面并导入 GLB/GLTF/FBX 模型 | `tests/director-view-tools.client.spec.ts`、`tests/director-viewport.client.spec.ts`、`tests/director-desk.client.spec.ts` |
| 1.3 | 自媒体运营三张卡已移除 | 首页不再出现「多平台内容分发 / 公众号长文创作 / 社媒多平台帖文」，文案中无 `selfmedia.*` 与 `open-selfmedia` | `tests/panel-home.client.spec.ts` |
| 1.4 | AI图像创作卡片 | 点「打开」向宿主发 `awbotdsh-media:open-image-editor`（同源）；编辑器以全屏 workbench 打开 | `tests/image-editor-card.client.spec.ts`；`src/client/index.ts` `openImageEditor` |
| 1.5 | 旧深链兼容 | 旧 action `open-image-tools` 仍转发为 `open-tools` + `category=image`，不报错、不残留卡片 | `tests/image-editor-card.client.spec.ts` |
| 1.6 | 旧岗位引导已移除 | 首页没有岗位引导、工作方式徽章、下一步与切换入口；旧的 persona 存储键不再重排卡片；文案里没有 `persona.*` 键 | `tests/panel-home.client.spec.ts` |

## 2. 「图片编辑」更名「AI图像创作」

| # | 验收项 | 期望 | 证据 |
| --- | --- | --- | --- |
| 2.1 | 宿主文案 | `home.imageEditorTitle` = 「AI图像创作」/「AI image creation」；描述列出文生图、图生图、去水印、修复放大、智能消除 | `panel/locales.js` |
| 2.2 | 编辑器文案 | 8 种语言 zh/en/ja/fr/es/ru/ar/vi，键为英文原文；切换语言不改文档、焦点与未保存输入 | `src/client/editor/editor-translations.ts`（`EditorLocale`）；`tests/editor-translations.client.spec.ts` |
| 2.3 | 命名范围 | 目录仍是 `src/client/editor/`；旧称只出现在兼容注释与本文档 | `docs/IMAGE_EDITOR_COMPLETION.md`、`src/client/editor/entry-context.ts` |
| 2.4 | 画布互入口 | 图片节点与分镜卡缩略图上的「在 AI 图像创作中打开」按一次只加一个按钮，带上项目与相对路径 | `tests/image-editor-card.client.spec.ts`（canvas image entry 三例） |

## 3. 右侧「AI图像工具」5 项能力

面板顺序固定为：文生图 → 图生图 → 去水印 → 修复放大 → 智能消除，id 与工具箱 kind 一一对应。

| # | 能力 | kind | 画布输入 | 选区用法 | prompt |
| --- | --- | --- | --- | --- | --- |
| 3.1 | 文生图 | `image-generate` | 不需要 | 不使用 | 必填 |
| 3.2 | 图生图 | `image-edit` | 当前文档 | 选区 → 蒙版 | 必填 |
| 3.3 | 去水印 | `image-watermark` | 当前文档 | 选区 → 归一化区域框 | 默认模板，`custom` 时必填 |
| 3.4 | 修复放大 | `image-restore` | 当前文档 | 不使用 | 不需要 |
| 3.5 | 智能消除 | `image-smart-erase` | 当前文档 | 选区 → 蒙版 | 不需要 |

验收要点：

- 能力表与提交载荷：`tests/editor-ai-tools.client.spec.ts`（5 个 id 顺序、`needsCanvas`/`selectionMask`/`selectionBox` 归属、未知 id 回退图生图、各工具 payload 与空画布拒绝）。
- 结果入历史：有文档时结果作为**新图层追加到最上层并 pushHistory**（撤销可回退）；无文档时打开为**新文档**（独立历史）。`tests/editor-ai-tools.client.spec.ts` 的「AI result placement」两组用例；落点在 `src/client/editor/ImageEditor.tsx` 的 `aiResultPlacement(...)` 分支。
- 模型显式：面板读宿主图像模型目录并显示渠道，没有显式默认时提示去「设置 → 模型」，不静默取首项；提交/轮询/取消复用编辑器 `ai.ts`。`tests/image-editor-ai.client.spec.ts`、`tests/image-editor-ai-model.client.spec.ts`。
- 与工具箱同源：5 个 kind 仍由工具箱执行（`src/toolbox/spec.ts`），编辑器只镜像能力表，不新增执行路径；蒙版类输入的宿主侧回归见 `tests/toolbox-image-edit-mask.host.spec.ts`。

## 4. 画布 25 节点

- 结构：9 个内置主链节点（`upload`/`style`/`screenplay`/`script`/`storyboard`/`image`/`video`/`audio`/`compose`）+ 16 个插件节点（`panel/nodes/*.js` 共 16 个文件），**合计 25**。
- 内置顺序不可变、扩展只追加；非法 id 拒绝、重复注册以最后为准；清单只列安全单层 `.js`，`panel/nodes-index.js` 串行插入，单个脚本失败只告警、内置 9 节点照常工作。
- 节点动作统一 `node:<id>:<verb>`，异常降级不抛到页面；配置只经 `DP.storeNodeConfig` 落盘。仍未清：`shot-split` / `shot` / `smart-edit` 会写 `DP.state.projectTab | positions | view`，见 ARCHITECTURE_AUDIT §3.6。
- 证据：`tests/node-registry.client.spec.ts`（内置 9 顺序 + `beat-context` 追加、ID 白名单、动作分派、清单加载）；`tests/node-frame.host.spec.ts`（`/drama/nodes/manifest`、脚本路由、Beat 上下文、节点产物 `node-assets/<nodeId>/`）；`tests/node-configs.host.spec.ts`（配置单写者与 `node-configs.json`）。

## 5. 契约与任务状态（v1）

- `/api/creation/v1` 已开放只读资源（`/projects`、`/projects/{id}`、`/{id}/canvas`、`/{id}/assets`、`/models`、`/jobs/{id}`、`/jobs/{id}/events` SSE）与写命令（`POST /projects`、`PATCH|DELETE /projects/{id}`、`PUT /{id}/canvas`、`PUT /{id}/canvas/configs`、`POST /{id}/generation-runs`、`POST /{id}/artifacts/{artifactId}/bind`、`POST /jobs/{id}/cancel|resume`）；未开放的路径见 [CONTRACT.md](CONTRACT.md) §1.4。
- 写命令规则：`DELETE /projects/{id}` 缺显式确认 → 409 `CONFLICT`（`details.reason = "confirmation_required"`）；`bind` 要求 `groupId`/`episode`/`beat`/`slot` 齐全且 slot 只认 `firstFrame`/`video`/`audio`；`resume` 按 Step 检查点只重跑失败且可重试的 Step，无可恢复 Step 时 409 `CONFLICT` + `details.reason`（`no_resumable_steps` / `job_running` / `job_cancelled` / `checkpoint_missing` / `operation_not_resumable`）且 `details.implemented = true`。
- 统一包络：成功 `{ data }`；失败 `{ error: { code, message, requestId, retryable } }`；列表游标分页；错误文本不含本机绝对路径。
- Artifact 无状态：写入即终态、不覆盖，重生成 → 新 `ArtifactVersion`，同槽位 → `ArtifactGroup`，主选 → `Binding`；无 provenance 不得入组或绑定。
- Job 状态机：`queued → running → succeeded|failed|cancelled`（`queued` 可直接 `cancelled`），终态不可回退，非法迁移抛错；事件先落盘再 SSE，`Last-Event-ID` 可重放。
- 证据：`tests/v1-routes.host.spec.ts`、`tests/contract-job.host.spec.ts`、`tests/contract-ids.host.spec.ts`、`tests/job-event-log.host.spec.ts`、`tests/library-artifact-store.host.spec.ts`、`tests/library-artifact-library.host.spec.ts`、`tests/beats-bindings.host.spec.ts`。

## 6. AI 剪映自动化：模板库 / 预设库 / 草稿库

页签结构为「模板库（默认）/ 预设库 / 草稿库」，没有「开始创作」页签，也没有页内设置按钮。「精选模板」不是独立页签：12 个精选模板与「我的」自建模板在同一网格混排，另有 全部/精选/我的 与品类筛选。

| # | 验收项 | 期望 | 证据 |
| --- | --- | --- | --- |
| 6.1 | 模板库默认与混排 | 进入「AI 剪映自动化」默认是模板库；精选与「我的」同一网格，有 全部/精选/我的 + 品类筛选；顶部「创建模板」；创建类型 voiceover/storyboard/montage，选类型后风格跟随，模板名可回填；没有「开始创作」页签或按钮 | `tests/panel-aipddcut.client.spec.ts`（默认模板库、筛选、空库文案、创建模式与类型、使用精选/自建模板进入深度制作、无 create 页签） |
| 6.2 | 内置预设 | 8 个内置预设排在磁盘预设之前，列表投影带 `builtin: true`；删除/改名被拒绝；`inspect`/`apply` 可直接解析内置预设；用户预设删除后不会回退成同名内置 | `tests/aipddcut-builtin-presets.host.spec.ts` |
| 6.3 | 自建模板 CRUD 与路径安全 | 创建后落盘 `templates/<id>/template.json` 并在列表标 `source: custom`；重命名/删除生效；非法参数回退默认值；id 越界与非法格式一律拒绝 | `tests/aipddcut-custom-templates.host.spec.ts` |
| 6.4 | 库分区块容错 | `GET /api/drama/aipddcut/library` 返回 `templates/source`、`customTemplates`、`presets/builtin`、`drafts` 与按区块收集的 `errors`；单区块失败不拖垮其余区块 | 后端 spec：`tests/aipddcut-library.host.spec.ts`（草稿/预设/精选模板分组）、`tests/aipddcut-automation.host.spec.ts`（生成记录）；实现见 `src/app/aipddcut-service.ts` 的 `aipddcutLibrary()` |
| 6.5 | 从最近生成创建预设 | 预设库只列已完成（done）且带 projectId 的自动化记录，按该项目提取占位符；记录无项目、旧 create 缺项目 id 时给可操作中文错误；「从项目提取」下拉已移除 | `tests/aipddcut-builtin-presets.host.spec.ts`（预设动作：从自动化记录创建）；`tests/panel-aipddcut.client.spec.ts`（无记录时的提示与创建入口） |
| 6.6 | 生成结果区动作 | 结果区提供安装到剪映、打开剪映/CapCut、保存为我的模板、保存为预设、重新规划 | `tests/panel-aipddcut.client.spec.ts`（生成结果区保存为模板/预设） |
| 6.7 | 全局设置三分区与设置归位 | 设置页左侧只有 创作 / 模型 / 资产；剪辑草稿目录、项目目录与素材同步都并入「影视生产设置」（id 仍为 `production` 的「AI 剪映自动化」与「目录与同步」小节）；AI 剪映自动化工作区内不再有独立设置按钮 | `tests/settings-models.client.spec.ts`；`tests/panel-aipddcut.client.spec.ts` |
| 6.7a | 分类默认键与继承链 | 模型页 11 个页签（含「3D 模型」与「其它」，「其它」仅展示、不持久化）；默认分类键为 text/vision/image/video/audio/asr/music/repair/embedding/enhance/threeD（`model3dModel`），`modelDefaults` 含 repair、threeD、不含 other；继承顺序 显式 → 创作默认 → 全局默认，全局层里 `awbotdshModelDefaults` 分类默认先于平台默认；服务未接入时按无默认处理；空串表示继承，「恢复继承」只清创作字段 | `tests/model-defaults.host.spec.ts`；`tests/model-catalog.host.spec.ts`；`tests/settings-model-inherit.client.spec.ts`；`tests/settings-models.client.spec.ts` |
| 6.7b | 分镜修复的全局继承 | 修复步骤取创作 `repairSelection`，否则全局 repair 默认（先于平台默认），最后回落主文本模型 | `tests/model-defaults.host.spec.ts` |
| 6.8 | 模板案例短片 | 12 个精选模板卡片带 4 秒静音循环短片；短片为 AIPDDCut 模板清单 `previewVideoUrl` 的演示视频转码后随包存放（`assets/template-previews/<id>.mp4`），运行时只读本地接口，不联网；只有精选 id 能取到文件，未知/自建 id 返回 404 | `tests/aipddcut-templates.host.spec.ts`（精选有路径、未知 id 为 null）；`tests/panel-aipddcut.client.spec.ts`（精选卡含 video，自建卡不含） |
| 6.9 | 预设套用可用 | 点预设卡「套用」后，套用表单出现在预设库顶部；提交调用 `apply_draft` 并带 presetId | `tests/panel-aipddcut.client.spec.ts`（点套用出现表单、表单位于网格前、提交参数） |
| 6.10 | 真机安装 | 真机安装剪映/CapCut、真实草稿打开仍为人工验收，不自动化 | 按 [aipddcut-automation-environment.md](aipddcut-automation-environment.md) §三 手测 |

## 7. 资产设置（数字资产）

设置 → 资产只有两个默认勾选的开关：IPv6 本机直连、AWBotDSH 数字资产管理；不再渲染对象存储（阿里云 / 腾讯云 / 火山 TOS）的桶与密钥表单。数字资产管理是资产主通道。

| # | 验收项 | 期望 | 证据 |
| --- | --- | --- | --- |
| 7.1 | 只有两个开关 | `#set-asset-ipv6` 与 `#set-asset-platform` 默认勾选；`#set-asset-public` 的 placeholder 为 `http://[240e::1]:3080`；`#set-asset-channel`、`#set-aliyun-bucket`、`#set-tencent-bucket`、`#set-tos-bucket` 与 `[data-act="save-tos\|test-tos\|clear-tos"]` 都不存在；保存与测试按钮保留 | `tests/settings-models.client.spec.ts` |
| 7.2 | 勾选组合与提交 | 取消 IPv6 只隐藏地址输入不重绘；保存提交 `{ assetChannel: 'local', assetPublicBaseUrl }`，只勾数字资产时地址为空串；两项都不勾时保存禁用并提示「至少选择一项」 | 同上 |
| 7.3 | 未就绪提示 | 数字资产管理未就绪时开关旁提示去「设置 → 应用设置 → 数字资产」配置，状态行显示未就绪详情；就绪时显示当前来源「AWBotDSH 数字资产管理」且不再提示 | 同上 |
| 7.4 | 资产通道解析 | 平台数字资产就绪时 `assetChannelStatus()` 报 `channel: 'platform'` 且 `ready: true`；上传走平台资产服务并把资产 id 记为 key；平台不可用时才看用户选定的对象存储通道 | `tests/asset-platform-channel.host.spec.ts`、`tests/asset-external.host.spec.ts`、`tests/cloud-asset-source.host.spec.ts` |
| 7.5 | 云同步只走数字资产 | 云同步开启时先要求平台资产可用，未就绪则阻断（工具箱）或降级为警告（建项目）；上传成功后才写回外链，台账写回失败标记 pending 待重试 | `src/library/artifact-sync.ts`、`tests/cloud-asset-source.host.spec.ts` |

## 8. e2e 口径

本包**没有 Playwright / 浏览器 e2e**。「e2e」在这里只指以下三档，缺一档必须写明：

1. **真实 composition 冒烟**：`scripts/smoke.mjs`，用一个 mock `ctx` 启动插件本体，跑 建项目 → 解析 → 分集 → 故事 → 剧本 → 分镜 → 导出，再跑 3D 服装设计内置引擎（`creation_garment` 的 `env` / `templates` / `create` / `simulate` / `export`，以及未配置 3D 模型时 `generate3d` 的可操作错误），再起本机 HTTP 服务打 `/drama` 与 `/api/drama/*`；模型、媒体网关是 fake，不消耗真实额度。
2. **跨层旅程**：`tests/*.host.spec.ts`（服务 + 路由 + 文件存储）与 `tests/*.client.spec.ts`（jsdom 里的面板/编辑器），按关键旅程覆盖；新功能的「e2e 口径」指这一档，加上被改动路径的宿主侧与客户端两侧 spec 同时存在。
3. **真机端到端**：剪映/CapCut 安装草稿、ComfyUI 连接与运行、Blender 检测、真实 AIPDD/火山出图出片，**不自动化**，由人工按 [aipddcut-automation-environment.md](aipddcut-automation-environment.md) 验收。

现状（2026-12-23）：`scripts/smoke.mjs` 不再引用已删除的 `drama_backend`，改用 `creation_*` 别名跑建项目 → 解析 → 分集 → 故事 → 剧本 → 分镜 → 导出，并新增 `/api/creation/v1` 读取与 `confirm`/`bind`/`resume` 规则断言，以及不依赖外部模型的 3D 服装设计内置引擎断言（`creation_garment` 的 `env` 就绪、5 套版型模板、`create`、`simulate`、`export` glb/dxf、`catalog3d` 与未配置 3D 模型时 `generate3d` 返回 `ok:false` 且错误包含「设置 → 模型」）；实跑 `node scripts/smoke.mjs` 通过（exit 0，输出 `tools=211 routes=31`，无密钥时 `media=skipped(no-aipdd-key)`）。因此 25 节点、AI图像创作、3D 服装内置引擎与 v1 路由的 e2e 口径达到第 1 档；第 3 档真机旅程仍不自动化。

## 9. 未验证项

- 2026-12-23：文档与冒烟收尾时实跑 `pnpm run bundle`（通过）、`node scripts/smoke.mjs`（通过，exit 0，`tools=211 routes=31`，`media=skipped(no-aipdd-key)`）、`vitest run tests/panel-locales.host.spec.ts tests/locale-metadata.host.spec.ts`（2 个文件 / 8 个测试通过）、`tsc -b tsconfig.host.json tsconfig.client.json`（通过）、`tsx scripts/run-oxlint.ts src/skill.ts`（0 warnings / 0 errors）与根仓库 `node scripts/check-architecture.mjs`（通过）；`pnpm --filter @aipdd/dsh-awbotdsh-media check` 未单独实跑。
- `scripts/smoke.mjs` 与已删除 `drama_backend` 的漂移已修（见 §8）；媒体阶段在无 AIPDD 密钥时明确跳过，不构成媒体链路证据。
- §3 AI 真实出图、剪映/CapCut 与 ComfyUI 真机旅程均无自动化证据。
- §6 的模板库/预设库/草稿库改造：面板与宿主侧单测由改造方执行并通过；本次只改文档与 e2e 断言，未重跑 vitest，`apps/web/tests/awbotdsh-media-components.e2e.ts` 的新流程（模板库 → 创建模板 → 表单）未在真实浏览器执行。
- Job 事件目前是 `jobs/events/<jobId>.jsonl`，架构 §5.4 要求的 SQLite 尚未落地。
- 图片生成 3D 的真实模型调用（如 Hy3D / Hunyuan3D / Tripo / Meshy）需要用户在「设置 → 模型 → 各分类默认模型 → 3D 模型」配置可用模型，冒烟只断言未配置时的可操作错误，不发起真实生成调用。
- 3D 服装设计的 WebGL 实时视口与 WebCodecs 视频编码取决于浏览器能力，未在真实桌面客户端 GPU 环境做端到端人工验收。
