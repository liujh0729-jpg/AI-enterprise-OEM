# 创作（AWBotDSH 默认插件）

AWBotDSH / DeepSeek Harness 的影视生产插件。侧边栏入口「创作」，把小说做成：

**小说 → 设定集 → 分集 → 故事 → 剧本/分镜 → 人物卡/场景 → 首帧 → 视频 → 配音/字幕 → 成片**

## Summary

AWBotDSH 影视生产插件：把小说一路做成成片，覆盖设定集、分集、故事、剧本与分镜、人物卡、场景、首帧、逐镜视频、配音与字幕。画布按项目保存节点、连线与提示词预设；内置 30 个工具的原生工具箱覆盖文本、图片、视频与音频任务，不依赖 Python 后端；ComfyUI 工作台与 VectCut 剪辑草稿自动化在本机完成编辑。文本走宿主模型网关，图片 / 视频 / 语音阶段可选接入 AIPDD 多模态插件，所有产物都保存在本地项目目录。

## 界面入口

首页（创作工作台）是卡片式入口，与智慧分析保持一致，只有一个板块：

**图像与音视频**（6 张卡）：

- **AI图像创作**：全屏图层工作台 + 右侧「AI图像工具」5 项能力（文生图 / 图生图 / 去水印 / 修复放大 / 智能消除，见下文）。
- **音视频工具**：直接打开插件内置的原生工具箱（30 个工具），不需要先建项目。
- **影视画布**：只有画布需要先建 / 选择项目；进入项目后包含「画布 / 剧集 / 提示词预设」。
- **AI 剪映自动化**：输入主题或口播稿，生成分镜并安装剪映 / CapCut 草稿（见下文与环境文档）。
- **3D导演台**：同一页两个页签，「场景导演台」搭场景、摆人物骨骼、设机位与关键帧并导出运镜参考视频；「白模与预演」导入本机 Blender 白模与 3D 预演视频查看，不做 3D 渲染。
- **ComfyUI**：直接打开插件内置的 ComfyUI 工作台（节点编辑、AI 操作、改动历史、图片库、任务队列）；连接地址在面板的「连接设置」里配置。它依赖本机服务，固定为最后一张卡。

原「自媒体运营」三张卡（多平台内容分发、公众号长文创作、社媒多平台帖文）已下线并并入智慧生态插件的 AI Word/Markdown/HTML/社媒编辑器；本插件首页不再提供对应入口。

## 文档

- 架构（**冻结 v1.0**）：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；存量对照与迁移批次：[docs/ARCHITECTURE_AUDIT.md](docs/ARCHITECTURE_AUDIT.md)；HTTP / 工具 / 事件 / 存储契约：[docs/CONTRACT.md](docs/CONTRACT.md)；组件验收：[docs/COMPONENT_ACCEPTANCE.md](docs/COMPONENT_ACCEPTANCE.md)。
- AI图像创作交付说明与已知限制：[docs/IMAGE_EDITOR_COMPLETION.md](docs/IMAGE_EDITOR_COMPLETION.md)（方案见 [docs/IMAGE_EDITOR_PLAN.md](docs/IMAGE_EDITOR_PLAN.md)）。
- AI 剪映自动化的环境要求、探测顺序与验收步骤：[docs/vectcut-automation-environment.md](docs/vectcut-automation-environment.md)。

## 当前阶段

- Agent 主入口：17 个 `drama_*` 旧名工具 + `creation_models` 模型目录 + 6 个 `creation_*` 上下文别名（`creation_project/story/canvas/generate/job/library`，与旧名执行同一实现、结果一致），另有 `creation_tools`、30 个 `aipdd_drama_*` 与 29 个 `vectcut_*`；内置 `aipdd-drama`（影视主链）与 `aipdd-vectcut`（剪辑草稿）两个 Skill。可从空项目或小说开始，一路跑到成片；首页「音视频工具」卡片进入插件内置的原生工具箱（30 个工具），不依赖 Python 后端或外部项目。
- 后台任务统一走宿主任务管理（`ctx.jobs`）：影视主链任务与工具箱任务都以 `drama` 类型注册，在任务管理器里可见、可取消，AI 完成后经 `tool-jobs` 收到完成通知；任务的 owner 是发起它的会话。
- 已实现：**先建空项目 → 进画布（默认空画布，按需「添加节点」）→ 从小说导入或直接编排**；核心画布（暗色、点阵背景、浮动工具栏、节点卡片、贝塞尔连线、缩放/平移/小地图、节点位置持久化，画布上只显示已添加的节点，新节点自动避开已有节点）；视频节点内直接选视频模型与超清增强（超清调用火山 AI MediaKit），生成动作失败会在画布上显示具体原因；小说解析、分集、故事、剧本、人物/场景/道具、首帧与视频提示词、人物定妆照、场景图、首帧、逐镜视频、配音+字幕、本机 ffmpeg 合成、Markdown 导出、后台任务与进度。
- 项目级「提示词预设」：故事文风、分镜约束、首帧 / 人物 / 场景 / 视频画面风格可查看、编辑、恢复默认，保存在项目的 `project.json`，生成链路即时使用。
- 文本走 DSH 模型网关；图片 / 视频 / 语音**可选**走 AWBotDSH AIPDD 多模态插件（`dsh-awbotdsh-aipdd`）网关。未安装该插件时，面板、项目存储、本地后端与文本链路照常工作，只有媒体阶段提示接入。本插件不保存模型 Key、不自建模型网关。
- 所有图片、视频、配音、字幕、成片都下载/写入本地项目目录；项目里只保存本地相对路径。
- 资产主通道是数字资产：素材交给上游模型时优先走平台资产服务（`awbotdshPlatformAssets`，由 `awbotdsh-api-link` 提供）；该服务未接入时才用本机 IPv6 直连（需填写可被外部访问的公开地址）。阿里云 / 腾讯云 / TOS 等对象存储由数字资产管理在「设置 → 应用设置 → 数字资产」里显式选择，本插件只保留旧台账条目的签名兼容。需要公网 URL 的场景（如视频首帧）会先尝试平台资产上传；也可以让 Agent 调 `drama_tos` 上传任意产物。
- 预留「原样画布」：设置页填写当前 AIPDD 画布地址后，项目页会出现「原样画布」tab，直接 iframe 嵌入当前系统的画布；留空则使用内置核心画布。

## 界面语言

- 复用宿主的「设置 → 语言」，不另加语言开关。侧栏「创作」、设置项、工作台、画布、工具页和操作提示均提供中文 / English；宿主选用其他语言时，本插件界面回退英文。
- 「AI图像创作」编辑器额外提供中文 / English / 日本語 / Français / Español / Русский / العربية / Tiếng Việt：工具名、提示、混合模式、快捷键、导出预设与「AI图像工具」面板文案都以英文原文为键存于 `editor-translations.ts`，只有带运行时插值的模板串保留中英兜底。
- 切换语言只改变界面文案，不翻译用户的小说、故事、剧本或提示词；未保存的输入内容、焦点和选区保持不变。
- 嵌入的原生 AIPDD 页面仍使用其自身的语言能力，由被嵌入页面负责。

## AI图像创作

首页「AI图像创作」卡片进入全屏编辑器（`src/client/editor/`），不依赖外部修图软件：

- 多标签文档、图层/组、蒙版、剪贴蒙版、图层样式、自由变换、调整图层。
- 选框/套索/魔棒/画笔/橡皮/图章/污点修复/钢笔/文字等工具，选区羽化与布尔组合。
- 调色、曲线、色阶、LUT、锐化/降噪/内容感知填充等滤镜。
- 导入 PNG/JPEG/WebP/GIF/PSD/PSB/`.pcomp.json`，导出 PNG/JPEG/WebP/AVIF/TIFF/PDF/分层 PSD。
- 入口与资产互通：可把导出结果直接「保存到项目资产」（复用创作项目资产库接口，不覆盖已有资产），也可把项目里已有的图片「导入项目图片到画布」；有项目列表可选，未建项目时提示先建项目。
- 右侧「AI图像工具」吸收工具箱的 5 个图像能力：文生图、图生图（参考编辑）、去水印（水印/文字/图标）、修复放大、智能消除；当前文档自动作为输入，选区自动生成蒙版或区域，结果作为新图层（无文档时为新文档）进入编辑历史。
- 模型必须显式：面板读取宿主图像模型目录并显示渠道；没有可用的显式默认时提示前往「设置 → 模型」选择，不会静默使用目录首项。确认后经 AWBotDSH 内置 AIPDD 网关调用，提交/轮询/取消复用编辑器自己的 `ai.ts`。
- 新增运行时依赖 `ag-psd`。已知限制（RAW/ICC/16-bit/GPU、部分 PSD 特性）见 [docs/IMAGE_EDITOR_COMPLETION.md](docs/IMAGE_EDITOR_COMPLETION.md)。

## AI 剪映自动化

首页「AI 剪映自动化」卡片（纯本地）是三个页签的工作区：模板库（默认）/ 预设库 / 草稿库。

- **模板库**：12 个内置精选模板与用户自建模板（「我的」）在同一个网格里混排，可按 全部 / 精选 / 我的 与品类筛选；顶部主按钮是「创建模板」。创建类型为口播模板（voiceover）/ 图文模板（storyboard）/ 混剪模板（montage）。精选模板卡片带 4 秒案例短片，短片随包存放在 `assets/template-previews/`，运行时只经本地接口 `/api/drama/vectcut/template/preview` 读取，不联网。
- **深度制作**：点「创建模板」或模板卡上的「使用模板」后进入同一套表单——主题/口播稿、本机素材、画幅、风格、时长 → 生成分镜方案 → 生成草稿 → 预览并安装到剪映/CapCut；创建模板时填了模板名会先保存为「我的模板」（保存失败只提示，不阻断生成）。
- **预设库**：内置 8 个文字预设（开场钩子、三点卖点、价格权益、片尾 CTA、对比测评、门店信息、教程步骤、剧情悬念）排在前面并标记「内置」，不可删除、不可改名，可直接 inspect/套用；用户自建预设在后面。新建入口是「从最近生成创建」，只列已完成（done）且带 projectId 的自动化记录；预设库没有「从项目提取」下拉。点「套用」后表单出现在预设库顶部。
- **草稿库**：列出 `$DSH_HOME/awbotdsh-vectcut/drafts` 下的本地草稿（封面、时长、轨道/素材数），支持重命名、复制、删除、安装到剪映和导入已有剪映/CapCut 草稿目录。
- **生成结果区**：安装到剪映、打开剪映 / CapCut、保存为我的模板、保存为预设、重新规划。

- 输入为本机绝对路径素材（视频/图片/音频），不接收 URL；任务记录在 `$DSH_HOME/awbotdsh-media/vectcut-automation/`；草稿目录取自「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」，空则 `$DSH_HOME/awbotdsh-vectcut`。
- 环境要求与降级：缺文本模型直接报错并提示配置位置；缺剪映/CapCut 时草稿仍保存、返回 `installError`；缺 ffmpeg 时跳过预览；缺 ffprobe 时规划阶段给出素材读取警告。探测器序、环境变量覆盖与验收步骤见 [docs/vectcut-automation-environment.md](docs/vectcut-automation-environment.md)。
- 取消：运行中的自动化可在页面直接「取消任务」；后台任务由宿主任务管理承载，接口 `POST /api/drama/vectcut/automation/cancel` 同步把自动化记录置为 `cancelled`。
- 不生成图片/视频/语音、不做剪映 UI 自动化、不访问网络。

## 设置

设置页（`/drama/settings`）左侧固定 3 个分区：

- **创作**（id 仍为 `production`）：外观、默认画幅、集数/每集 beat、音色与媒体并发、原样画布地址；「AI 剪映自动化」小节配置剪辑草稿目录；「目录与同步」小节配置工作区目录与产物同步（影视项目 / 本地 / 云）。
- **模型**：9 类模型目录与「创作默认 / 继承全局」；分区末尾只读展示文本模型与媒体网关连接状态。第三方模型提供商（含火山引擎 AI MediaKit）在「设置 → 模型 → 第三方提供商」里添加。
- **资产**：只有两个默认勾选的开关（IPv6 本机直连、AWBotDSH 数字资产管理）与 IPv6 公开地址输入，外加保存与「测试资产来源」。这里不再配置 OSS / TOS 的桶与密钥；数字资产管理未就绪时提示去「设置 → 应用设置 → 数字资产」配置。两项都不勾时保存被禁用并提示至少选一项。

剪辑草稿目录在「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」里配置；AI 剪映自动化工作区内不再有独立设置按钮。

旧分区 id（`directory`、`gateway`、`mediakit`、`assetChannel`、`tos`）会映射到新分区，升级后不会停在空页签。

## 模型

- 设置 → 模型：按「图片 / 视频 / 音频 / 音乐 / 文本 / 视觉理解 / 分镜修复 / 向量（Embedding）/ 超清 / 其它」10 个页签列出模型；字幕识别（ASR）归在音频页签，不单独设页签。系统不预置任何默认（含超清）；用户点「设为默认」才保存，不选就没有默认；「其它」只展示，不持久化、不设默认。
- 默认继承：顺序为**显式 → 创作默认 → 全局默认**，全局默认里 `awbotdshModelDefaults` 的分类默认（设置 → 模型的分类默认，可选服务，未接入时跳过）先于平台默认，文本再优先宿主默认模型选择。分类键为 text / vision / image / video / audio / asr / music / repair / embedding / enhance（不含 other）。可「恢复继承」清掉创作自己的值（空串即继承）。`repair` 除创作默认外也参与全局继承：修复步骤取创作 `repairSelection`，否则全局 repair 默认，最后回落主文本模型。
- 来源：文本与视觉理解来自宿主 `ctx.llm` 目录；图片/视频/音频/音乐/ASR/Embedding/超清来自宿主模型目录的同能力分类。超清完全以宿主目录为准（配置 MediaKit 等超清模型后才列出）；未设默认时超清生成走 MediaKit 标准增强，不阻塞。
- 文本：走宿主 `ctx.llm`。默认跟随 Harness 的默认模型；也可以在「设置 → 模型 → 文本」固定 provider/model。
- 媒体（可选）：通过 `ctx.get('aipddMedia')?.api` 复用 AIPDD 网关客户端与 `AIPDD_API_KEY`；该服务来自其它插件，未接入时媒体能力明确不可用，不阻塞插件启动；图片生成/编辑、`/videos`、`/audio/speech` 都由 AIPDD 多模态插件负责。没有 Key 时媒体阶段会明确提示配置位置，不伪造产物。
- MediaKit：火山 AI MediaKit 在「设置 → 模型 → 第三方提供商」里添加和配置；超清与成片增强复用同一套凭据。
- 超清增强（可选）：视频节点选「超清（AI MediaKit）」后，逐镜视频生成完会再走 MediaKit 增强；节点与画布合成都复用同一套 MediaKit 凭据，未配置时会直接报错说明。凭据由「设置 → 模型 → 第三方模型提供商」里的「火山引擎 AI MediaKit」持有（档案只存引用，Key 只进凭据库），旧环境变量 `VOLCENGINE_MEDIAKIT_API_KEY` / `VOLCENGINE_API_KEY` 仍然兼容。成片增强：通过 `ctx.get('aipddMedia')?.volc` 复用 MediaKit 客户端；`drama_media(kind='enhance', engine='auto')` 有 MediaKit 凭据时走云端，否则用本机 ffmpeg 放大并轻度锐化。`engine='local'` 强制本机，`engine='volc'` 强制 MediaKit；MediaKit 是独立付费能力，调用前需用户确认。
- 对象存储（旧通道）：设置页不再提供 OSS / TOS 表单，资产去向由数字资产管理决定。已存在的火山 TOS 配置仍可被 `drama_tos` 与旧台账条目使用（S3 兼容虚拟主机端点 `bucket.tos-s3-<region>.volces.com`，SigV4）；AK/SK 只存 DSH 凭据服务（`VOLC_TOS_ACCESS_KEY_ID` / `VOLC_TOS_SECRET_ACCESS_KEY` / `VOLC_TOS_SESSION_TOKEN`），不写 `settings.json`、不回显。

## 环境检测

宿主的「设置 → 环境检测」由 AWBotDSH 的 `awbotdsh-api-link` 插件提供，本插件只消费其结论，不自行检测或安装系统软件。与本插件相关的检测项：

- `ffmpeg` / `ffprobe`：本机合成、预览与白板/讲解/动效渲染。
- 剪映专业版 / CapCut：草稿目录与客户端程序，供 AI 剪映自动化与 `vectcut_*` 安装草稿。
- ComfyUI：本机服务是否在线，供 ComfyUI 工作台与 `mcp__comfyui__*`。
- Blender：白模 / 3D 预演用（仅检测）。
- 缺失的 ffmpeg 等开发工具可由该页「一键安装」；剪映/CapCut、ComfyUI、Blender 等外部软件只提供官方下载链接与操作提示，不自动下载安装。项级探测顺序与覆盖用环境变量见 [docs/vectcut-automation-environment.md](docs/vectcut-automation-environment.md)。

## 白模 / 3D 预演

- 白模 / Previz 视频支持导入、列表与删除：只接受本机绝对路径的 mp4/mov/webm/mkv（2GB 以内），复制到项目 `white-model/` 并记录来源路径；同名文件绝不覆盖，可经 `/drama-media/<projectId>/<file>` 预览。
- 入口：首页「3D导演台」的「白模与预演」页签，以及画布上的「白模素材」节点；对应接口 `POST /api/drama/white-model/import`、`/white-model/remove` 与 `GET /api/drama/white-model/list`。
- 不做 3D 渲染；Blender 与 ComfyUI 仅在「设置 → 环境检测」中检测并给下载链接，本插件不调用它们渲染，也不生成 3D 场景。

## 画布节点

画布内置 9 个主链节点（小说/素材、风格、剧本、分集、分镜板、图片、视频、配音、合成），并通过 `panel/nodes/*.js` 插件化扩展 14 个专业节点（**合计 23 个**）：镜头上下文、AI 图片、图片编辑、音频工坊、镜头、结果库、白模素材、视频拆解、后期包装、文本备注、分镜拆排、智能剪辑、选题参考、宫格分镜。模型/文案/图标由节点文件自注册，`panel/nodes-index.js` 按 `/drama/nodes/manifest` 的顺序串行加载，不改共享定义。

当前明确边界：白模/3D 只做素材导入与预览，不生成 3D（需 Blender/ComfyUI 环境监测）；音频工坊可写回分集配音、后期包装可替换本镜视频、分镜拆排可保存顺序/删除；智能剪辑产物独立文件；视频拆解写回不可用时自动降级为只读。图片节点与分镜卡可直接打开图片编辑器。

## 画布与当前 AIPDD 画布的关系

- 视觉：复用当前 AIPDD 画布的暗色 token（`#0a0c12` 画布、`#242426` 节点、`#5ba0ff` 强调色、14px 节点圆角、20px 点阵）和浮动工具栏/节点卡片/连线的交互习惯。
- 逻辑：按当前主链编排核心节点（小说 → 剧本 → 分镜 → 分镜板 → 图片 → 视频 → 配音 → 合成），节点操作直接调用本插件工具。
- 已补白模素材、结果库、图片编辑、AI 图片、视频拆解、后期包装、音频工坊、镜头上下文、文本备注、分镜拆排、宫格分镜等扩展节点；真实 3D 渲染、可编辑时间线、技能节点执行仍未实现，可切到「原样画布」嵌入当前系统。

## 工具

| 工具 | 作用 |
| --- | --- |
| `drama_check` | 检查文本模型、AIPDD 媒体网关、TOS、工作区、项目数 |
| `drama_projects` | 列表 / 新建空项目 / 从本机 txt/md 导入 |
| `drama_project` | 详情 / 原文 / 保存原文 / 导出 / 删除（需 confirm） |
| `drama_ingest` | 解析小说，产设定集、人物、章节 |
| `drama_episodes` | 规划分集 |
| `drama_story` | 生成 / 优化 / 保存分集故事 |
| `drama_script` | 生成 beat 剧本与分镜 |
| `drama_plan` | 人物卡 / 场景 / 道具规划 |
| `drama_prompts` | 补齐首帧与视频提示词 |
| `drama_media` | 人物定妆照 / 场景图 / 首帧 / 逐镜视频 / 配音+字幕 / 合成 / 成片增强 |
| `drama_run` | 一键生产：`through=text/media/final`，自动补齐整条链路 |
| `drama_assets` | 列出项目本地文本与媒体产物路径 |
| `drama_models` | 列出 DSH 文本模型与 AIPDD 图片/视频/语音模型 |
| `creation_models` | 模型目录按能力解析（显式 → 创作默认 → 全局默认）；缺默认时报错并指向「设置 → 模型」 |
| `drama_tos` | TOS 状态 / 测试 / 上传项目产物 |
| `drama_research` | 按关键词搜索小红书/抖音/公众号公开内容做选题调研；只读、按次计费，不下载素材、不判断版权 |
| `drama_status` | 任务状态 |
| `drama_cancel` | 取消任务 |

6 个 `creation_*` 上下文别名只做 action 路由，执行复用上表工具，结果逐字相同：`creation_project`（list/create/import/detail/source/save_source/export/delete）、`creation_story`（ingest/episodes/story/script/plan/prompts）、`creation_canvas`（detail）、`creation_generate`（media/run）、`creation_job`（status/cancel）、`creation_library`（assets/tos_*）。工具注册总数：18 个旧名（17 个 `drama_*` + `creation_models`）+ 6 个别名 + `creation_tools` + 30 个 `aipdd_drama_*` + 29 个 `vectcut_*` = 84。

`drama_run` 默认只跑文本主链；`through=media/final` 会消耗 AIPDD 图片/视频/语音额度，执行前应先向用户确认。

另注册两个 Skill：`aipdd-drama` 告诉模型按主链顺序调用，`aipdd-vectcut` 描述剪辑草稿的完整流程。

## 接口、契约与任务状态

- HTTP：规范前缀 `/api/creation/v1`（契约见 [docs/CONTRACT.md](docs/CONTRACT.md) §1、代码见 `src/api/v1-routes.ts` 与 `src/contract/http.ts`）。**已实现**的只读资源：`GET /projects`、`GET /projects/{id}`、`/projects/{id}/canvas`、`/projects/{id}/assets`、`GET /models`、`GET /jobs/{id}`，以及 SSE `/jobs/{id}/events`；**已实现**的写命令：`POST /projects`、`PATCH|DELETE /projects/{id}`、`PUT /projects/{id}/canvas`、`PUT /projects/{id}/canvas/configs`、`POST /projects/{id}/generation-runs`、`POST /projects/{id}/artifacts/{artifactId}/bind`、`POST /jobs/{id}/cancel|resume`。删除项目必须显式确认（`?confirm=true` 或 `{ "confirm": true }`，否则 409）；绑定要求 `groupId`/`episode`/`beat`/`slot` 四字段齐全；`resume` 尚未实现，已知任务恒 409 + `details.implemented=false`。写命令支持 `Idempotency-Key`（持久化、24h TTL、同 key 串行）。契约里列出的 `/source`、`/episodes`、`/beats`、`GET /artifacts`、`GET /jobs`、`/models/{ref}/capabilities`、`/settings` 仍是目标态，当前未在 v1 开放；旧 `/api/drama` 只作兼容适配层，不新增 action。v1 成功体统一 `{ data }`，失败统一 `{ error: { code, message, requestId, retryable, details? } }`，列表走 `cursor` + `limit` 游标分页，DTO 不泄漏本机路径。
- 契约代码：`src/contract/` 只放类型与 schema（`project` / `artifact` / `job` / `model` / `http` / `ids` / `errors`），不含运行时业务；用例编排在 `src/app/`，产物存储在 `src/library/`。
- **Artifact（产物）没有「状态」**：写入即终态、文件永不覆盖，重新生成产生新版本（`ArtifactVersion`）；同槽位候选归入 `ArtifactGroup`，主选由 `Binding` 记录。每条产物必须记录生成来源（provider / model / channel / paramsHash / jobId…）与可选 cost，缺少生成来源的产物不得进入候选组或绑定。落盘在项目 `artifacts/{files,records,groups,bindings}`，读取只认 `records/`，不完整的提交不可见。
- **Job（任务）状态机**：`queued → running → succeeded | failed | cancelled`（`queued` 也可直接 `cancelled`），终态不可回退，非法迁移显式报错；一个 Job 含多个 Step 与检查点，取消传播到下游适配器。这是契约词表（`src/contract/job.ts`）；宿主任务注册表 `@deepseek-ai/dsh-jobs` 自己的状态是 `running`/`stopping`/`completed`/`killed`/`failed`，`/api/creation/v1` 与工具读到的宿主状态原样透传，映射留在适配层。事件按 `<上下文>.<过去式>` 命名（`job.succeeded`、`artifact.created` 等），先落盘再经 SSE 推送，`Last-Event-ID` 可重放。事件日志当前为 `$DSH_HOME/awbotdsh-media/jobs/events/<jobId>.jsonl`（append-only，尚未改 SQLite）。

## 原生工具箱（30 个工具）

首页「音视频工具」卡片打开插件内置的原生工具箱，不需要先建画布项目；没有项目时自动使用隐藏的「工具空间」保存上传与产物，该空间不会出现在影视画布项目列表。工具箱全部 TypeScript 实现，不依赖 Python 源码目录、uv 或外部系统：

- 文本类：短视频口播稿、公众号文章、渠道短视频、音视频提取文案、视频反推剧本。
- 图片/视频类：视频复刻、混剪、口播智能剪辑、一句话生成、对口型、换人、换产品、视频/图片去水印、图片超清修复、图片智能全消、视频超清修复、动态字幕、网感模板、视频智能全消、视频去字幕。
- 音频/音乐：人声复刻、视频配音、音乐创作。
- 本地渲染：白板动画、科普讲解、动效大片（随包 Chromium 逐帧截图 + ffmpeg 编码）。
- 换脸直播：本机引擎控制面板（引擎未安装时在 设置 → 环境检测 中提示）。

文本走 DSH 模型网关；图片/视频/语音/ASR/音乐走 AIPDD 多模态与算力网关；本地成片用 ffmpeg 和随包 Chromium。参考视频/音频等需要公网地址的云端能力优先使用数字资产管理提供的外链；只有已配置的旧火山 TOS 通道才走 TOS。同一套实现同时注册为 Agent 工具 `aipdd_drama_<kind>`，上传字段传本机绝对路径。

## 提示词预设

项目页「提示词预设」tab 管理本项目生成链路使用的提示词片段：

- 文本生成：`story.style`（故事文风）、`script.style`（分镜约束）追加到对应系统提示词。
- 图片生成：`firstFrame.style`（首帧）、`portrait.style`（人物定妆照）、`scene.style`（场景图）追加到图片提示词。
- 视频生成：`video.style`（视频运动风格）追加到逐镜视频提示词。

覆盖值保存在项目 `project.json` 的 `prompts`；恢复默认即删除对应覆盖，不会改写内置默认文本。

## ComfyUI

首页「ComfyUI」卡片直接打开插件内置的 ComfyUI 工作台，不再依赖另装 `dsh-comfyui-web`：

- 内嵌 ComfyUI Web（默认 `http://127.0.0.1:8188`），支持改动历史、图片库、任务队列、连接设置与本机启动入口。
- 面板通过 `mcp__comfyui__*` 工具让 Agent 读取/修改/运行当前工作流；桥接资源随包分发在 `assets/comfyui/`。
- 宿主端注册 `/dsh-comfyui/api`、`/dsh-comfyui/events`、`/dsh-comfyui/media` 路由，配置与任务数据落在 `$DSH_HOME/comfyui/`。
- 需要先在本机启动 ComfyUI；首次使用按面板提示配置 ComfyUI 前端目录或 `custom_nodes`。
- 本机还没有 ComfyUI？面板「启动设置」内置一键安装：自己选安装目录（目录选择器或手填），自己选压缩包来源（官方 [Comfy-Org/ComfyUI releases](https://github.com/Comfy-Org/ComfyUI/releases) 的 Windows 便携包直链，或你信任的镜像 `.zip`/`.7z` 直链），宿主负责下载、解压、按文件校验安装结果，可随时取消；完成后自动检测并选中这个新安装，桥接扩展随启动自动写入。下载与解压全程不执行压缩包内任何程序。
- 也可以让 Agent 完成同一件事：MCP 工具 `install_comfyui`（`op=start/status/wait/cancel`，参数同样是用户选定的目录与直链）；对话侧面板里「让 AI 安装」会把指令填进当前输入框，工作台面板则复制到剪贴板。macOS/Linux 与手动安装路径不受影响。
- ComfyUI 未在 DSH 启动时运行也没关系：从面板启动或打开面板后，宿主会重试连接并自动注册 `mcp__comfyui__*` 工具。
- 主工作台的 ComfyUI 面板使用独立的本地会话；图片库和画布写租约与对话右侧的 ComfyUI 面板相互隔离。需要和某次对话共享任务/图片库时，从该对话右侧的 ComfyUI 面板操作。
- 本集成移植自 MIT 许可的 [dsh-comfyui-web](https://github.com/mangfufu/dsh-comfyui-web) 0.5.19，源码与桥接资源保留在其原始许可下。
- 如果之前单独安装过 `dsh-comfyui-web`，请卸载后再启用新版「创作」插件，避免两边注册同一组 `/dsh-comfyui/*` 路由和 `mcp__comfyui__*` 工具。

## 内置剪辑面（VectCut）

剪辑由本插件内置：纯本地 29 个 `vectcut_*` 工具（主题成片、精选模板、草稿库、预设库，以及建项目/素材/片段/文字/字幕、保存并安装剪映 / CapCut 草稿）已收进 **`src/tools/vectcut/`**（16 个文件，原 `src/vectcut-*.ts` 平铺文件已迁走），配套 `aipdd-vectcut` 技能描述完整流程。原独立插件 `@aipdd/dsh-awbotdsh-vectcut` 已退役并入本插件，旧工具名与技能名保持不变。

- 本插件的 MCP 桥接只注册 `aipdd_drama_*` 前缀，**不桥接 `vectcut_*`**（如 `vectcut_add_text`、`vectcut_save_draft`），对外工具面与并入前一致。
- `drama_media(compose)` 只做本机 ffmpeg 直连合成或写 `compose.json` 清单；需要可继续编辑的草稿时，用 `drama_assets` 取本地绝对路径后交给 `vectcut_*`。
- 草稿存储根在「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」（`settings.json` 的 `vectcutDir`），留空即 `$DSH_HOME/awbotdsh-vectcut`。

## 资产同步与云资产前置校验

- 新建影视项目、工具箱任务产物同步到云端前，先经 `awbotdshPlatformAssets` 检查数字资产管理是否就绪；未就绪直接阻断并提示配置入口（启用 `awbotdsh-api-link`、完成平台绑定登录，存储未就绪由管理员在平台管理后台启用）。对象存储字段不再是判定依据。
- 工具箱任务成功后，产物按「产物同步」设置（`settings.json` 的 `artifactSync`，默认影视项目 / 本地 / 云全开、可逐项关闭）同步到影视项目资产库、本地数字资产管理（`<工作区>/_digital-assets/`）与云数字资产管理；单项失败只记入任务的 `artifactSync` 结果，不阻断其余目标。云同步只经平台资产服务上传，未就绪时跳过并保留本地产物。

## 数据

默认全部落 `$DSH_HOME/awbotdsh-media/`；项目目录可在「设置 → 影视生产设置 → 创作 → 目录与同步」里改为本机任意绝对路径（`settings.json` 的 `workspaceDir`），改完即时生效：

```text
awbotdsh-media/
  settings.json
  tool-tasks.json
  idempotency/<hash>.json
  jobs/events/<jobId>.jsonl
  projects/<id>/
    project.json
    canvas.json
    node-configs.json
    source.txt
    characters/*-portrait.png
    scenes/*.png
    white-model/*.mp4
    artifacts/
      files/<artifactId>-v<version>.<ext>
      records/<artifactId>.json
      groups/<groupId>.json
      bindings/<key>.json
    ep001/
      story.md
      script.json
      script.md
      frames/beat_001.png
      videos/beat_001.mp4
      audio/beat_001.mp3
      subtitles.srt
      final.mp4
      final.enhanced.mp4
      compose.json
    export/
      README.md
      ep001.md
      project.json
```

## 开发

```bash
# 在 deepseek-harness 仓库根目录
pnpm install
pnpm --filter @aipdd/dsh-awbotdsh-media check
pnpm --filter @aipdd/dsh-awbotdsh-media bundle
pnpm exec vitest run packages/client/awbotdsh-media/tests
pnpm --filter @aipdd/dsh-awbotdsh-media smoke
```

`smoke` 用 mock ctx 直接启动插件本体（`lib/index.js`，需先 `bundle`），不需要任何运行时密钥：文本模型是 fake，媒体网关返回不可用，媒体阶段打印 `media=skipped(no-aipdd-key)` 并跳过，不发起付费调用。

插件是 AWBotDSH 默认插件：已登记到 `DEFAULT_PROFILE_PLUGINS`、`@deepseek-ai/dsh-web-app` 依赖与 AIPDD 插件市场目录。新建的 `web` / `desktop` profile 会自动带上「创作」，无需手动安装。

## 架构要点

**架构已冻结（v1.0，2026-12-14）：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。后续所有新增功能必须按该文档的上下文、依赖方向、契约与命名落地；偏离需先写架构决策并升版。**

- 画布节点参数只有一个写者：`configs` 由服务层 `configsOf` / `saveConfigsOf` 统一读写，其它入口不落盘；落盘文件是项目内 `node-configs.json`，旧 `configs.json` 只转成只读备份。
- 客户端 HTTP 与轮询各收敛一份：`src/client/http.ts` 统一 fetch + JSON + 错误文案，`src/client/tasks.ts` 的 `pollTask` 统一任务轮询。
- 面板 postMessage 消息名以 `src/client/protocol.ts` 为唯一来源；改动需与 `panel/*.js` 同步。
- 环境检测不在本插件内自建：面板与客户端不保存环境字段，统一使用宿主「设置 → 环境检测」的结论。
- 宿主模型目录只遍历一次：`src/toolbox/models.ts` 的 `readHostModels` 供能力目录、设置页与工具箱共用；分类与继承判定（`hostModelDefaults` / `globalDefaultOf` / `creationDefaultOf`）也在同一文件，全局层先读可选的 `awbotdshModelDefaults` 分类默认再读平台默认。目录里列出的模型本身不构成默认：用户未设创作默认、全局也没有默认时，生成阶段直接提示去「设置 → 模型」选择，不再静默取目录首项。

## 已知限制

- AI图像创作：未接入 RAW / ICC、16-bit 与 CMYK 编辑、GPU 渲染；PSD 的 Multichannel / Duotone / LAB 与部分专有混合模式、图层效果只能近似；图案叠加暂无选择器 UI。完整清单见 [docs/IMAGE_EDITOR_COMPLETION.md](docs/IMAGE_EDITOR_COMPLETION.md)。
- AI 剪映自动化：尚未在未安装剪映/CapCut 的机器上做完整实机验收（验收步骤见 [docs/vectcut-automation-environment.md](docs/vectcut-automation-environment.md)）；Linux 不支持拉起编辑器。模板库 / 预设库 / 草稿库的改造只有面板单测与宿主侧单测证据，真实剪映/CapCut 安装与浏览器 e2e 仍属人工验收。
- 白模 / 3D：首页「3D导演台」的「白模与预演」页签可导入、预览和删除白模视频，「场景导演台」页签只做运镜参考；不做 3D 场景渲染。

## 边界

- 核心影视链路纯 Node，不依赖 Python；ComfyUI 面板作为内置可选工作台，未启动 ComfyUI 时不影响影视主链；ffmpeg 用于本地成片，随包 Chromium 用于白板/讲解/动效渲染。工具箱与 Agent 工具都不再引用任何外部源码目录或 Python 后端。
- 文本模型调用消耗宿主模型额度；图片 / 视频 / 语音消耗 AIPDD 额度；执行 `drama_run(through=media|final)` 前先向用户确认。
- 删除项目会等待该项目任务取消并落为 `cancelled` 后再删除本地产物，必须显式确认。
- 插件卸载会取消并等待在途任务，关闭本插件启动的 MCP / 后端子进程，并撤回工具、路由、Skill 与 Client 槽位注册。
- 旧 TOS 通道只用于需要公网 URL 的场景；默认返回预签名 URL，桶无需公开读。使用自定义域名时再填「公有访问基础 URL」。
- 内置画布是核心主链复刻；要做到与当前 AIPDD 画布 100% 一致，使用设置页的「原样画布」地址嵌入当前系统。
