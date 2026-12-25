# 创作（AWBotDSH 默认插件）

AWBotDSH / DeepSeek Harness 的影视生产插件。侧边栏入口「创作」，把小说做成：

**小说 → 设定集 → 分集 → 故事 → 分镜脚本 → 人物卡/场景 → 首帧 → 视频 → 配音/字幕 → 成片**

## Summary

AWBotDSH 影视生产插件：把小说一路做成成片，覆盖设定集、分集、故事、分镜脚本、人物卡、场景、首帧、逐镜视频、配音与字幕。画布按项目保存节点、连线与提示词预设；内置 72 个能力的原生工具箱覆盖文本、图片、视频与音频任务，不依赖 Python 后端；ComfyUI 工作台与 AIPDDCut 剪辑草稿自动化在本机完成编辑。文本走宿主模型网关，图片 / 视频 / 语音阶段可选接入 AIPDD 多模态插件，所有产物都保存在本地项目目录。

## 界面入口

首页（创作工作台）是卡片式入口，与智慧分析保持一致，分为两个板块：

**图像与音视频**（6 张卡）：

- **AI图像创作**：全屏图层工作台 + 右侧「AI图像工具」5 项能力（文生图 / 图生图 / 去水印 / 修复放大 / 智能消除，见下文）。
- **音视频工具**：直接打开插件内置的原生工具箱（72 个能力），不需要先建项目。
- **影视画布**：只有画布需要先建 / 选择项目；进入项目后包含「画布 / 剧集 / 提示词预设」。
- **AI 剪映自动化**：输入主题或口播稿，生成分镜并安装剪映 / CapCut 草稿（见下文与环境文档）。
- **3D**：3D 基础设施——搭场景、摆人物骨骼、设机位与关键帧并导出运镜参考视频，生成结果可供画布、图像创作等使用；白模与 3D 预演视频在画布「白模素材」节点导入查看，不做 3D 渲染。
- **ComfyUI**：直接打开插件内置的 ComfyUI 工作台（节点编辑、AI 操作、改动历史、图片库、任务队列）；连接地址在面板的「连接设置」里配置。它依赖本机服务，固定为最后一张卡。

**专业服务**（1 张卡）：

- **3D 服装设计**：插件内置的 3D 服装设计引擎（熔炼 Style3D 的能力模型：版型、缝合、面料、人体试衣、布料模拟、导出），无需安装 Style3D 或 UE；产物（GLB / GLTF / OBJ / STL / DXF / 版型 JSON / 3D 快照 / 预览视频）回流画布「3D 服装素材」节点与 AI 图像创作。详见下文「3D 服装设计」。

原「自媒体运营」三张卡（多平台内容分发、公众号长文创作、社媒多平台帖文）已下线并并入智慧生态插件的 AI Word/Markdown/HTML/社媒编辑器；本插件首页不再提供对应入口。

## 文档

- 架构（**冻结 v1.0**）：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；存量对照与迁移批次：[docs/ARCHITECTURE_AUDIT.md](docs/ARCHITECTURE_AUDIT.md)；HTTP / 工具 / 事件 / 存储契约：[docs/CONTRACT.md](docs/CONTRACT.md)；组件验收：[docs/COMPONENT_ACCEPTANCE.md](docs/COMPONENT_ACCEPTANCE.md)。
- AI图像创作交付说明与已知限制：[docs/IMAGE_EDITOR_COMPLETION.md](docs/IMAGE_EDITOR_COMPLETION.md)（方案见 [docs/IMAGE_EDITOR_PLAN.md](docs/IMAGE_EDITOR_PLAN.md)）。
- AI 剪映自动化的环境要求、探测顺序与验收步骤：[docs/aipddcut-automation-environment.md](docs/aipddcut-automation-environment.md)。

## 当前阶段

- Agent 主入口：20 个 `drama_*` 旧名工具 + `creation_models` 模型目录 + 6 个 `creation_*` 上下文别名（`creation_project/story/canvas/generate/job/library`，与旧名执行同一实现、结果一致），另有 `creation_tools`、`creation_stage`（3D 基础设施）、`creation_garment`（3D 服装设计）等其它 13 个 `creation_*` 工具、72 个 `aipdd_drama_*` 与 41 个 `aipddcut_*`（另有 reverse_* / media_* / harness / mcp__comfyui__* 等顶层工具）；内置 `aipdd-drama`（影视主链）与 `aipddcut`（剪辑草稿）等 5 个 Skill。可从空项目或小说开始，一路跑到成片；首页「音视频工具」卡片进入插件内置的原生工具箱（72 个能力），不依赖 Python 后端或外部项目。
- 后台任务统一走宿主任务管理（`ctx.jobs`）：影视主链任务与工具箱任务都以 `drama` 类型注册，在任务管理器里可见、可取消，AI 完成后经 `tool-jobs` 收到完成通知；任务的 owner 是发起它的会话。
- 已实现：**先建空项目 → 进画布（默认空画布，按需「添加节点」）→ 从小说导入或直接编排**；核心画布（暗色、点阵背景、浮动工具栏、节点卡片、贝塞尔连线、缩放/平移/小地图、节点位置持久化，画布上只显示已添加的节点，新节点自动避开已有节点）；视频节点内直接选视频模型与超清增强（超清调用火山 AI MediaKit），生成动作失败会在画布上显示具体原因；小说解析、分集、故事、分镜脚本、人物/场景/道具、首帧与视频提示词、人物定妆照、场景图、首帧、逐镜视频、配音+字幕、本机 ffmpeg 合成、Markdown 导出、后台任务与进度。
- 项目级「提示词预设」：故事文风、分镜约束、首帧 / 人物 / 场景 / 视频画面风格可查看、编辑、恢复默认，保存在项目的 `project.json`，生成链路即时使用。
- 文本走 DSH 模型网关；图片 / 视频 / 语音**可选**走 AWBotDSH AIPDD 多模态插件（`dsh-awbotdsh-aipdd`）网关。未安装该插件时，面板、项目存储、本地后端与文本链路照常工作，只有媒体阶段提示接入。本插件不保存模型 Key、不自建模型网关。
- 所有图片、视频、配音、字幕、成片都下载/写入本地项目目录；项目里只保存本地相对路径。
- 资产主通道是数字资产：素材交给上游模型时优先走平台资产服务（`awbotdshPlatformAssets`，由 `awbotdsh-api-link` 提供）；该服务未接入时才用本机 IPv6 直连（需填写可被外部访问的公开地址）。阿里云 / 腾讯云 / TOS 等对象存储由数字资产管理在「设置 → 应用设置 → 数字资产」里显式选择，本插件只保留旧台账条目的签名兼容。需要公网 URL 的场景（如视频首帧、视频参考素材）会先尝试平台资产上传；本地参考素材在图片生成时直接读本机文件，在需要公网地址的模型接口上自动上传换取公网地址，已有公网地址的参考素材直接复用；也可以让 Agent 调 `drama_tos` 上传任意产物。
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

首页「AI 剪映自动化」卡片（纯本地）进入仿剪映专业版风格的整屏工作区：剪映风格首页（草稿管理）与剪辑界面，模板库、预设库收在「模板」子页。

- **剪映风格首页（草稿箱）**：左侧栏只有「草稿箱」（`home`）与「模板」两个导航项，不再有底部活动 banner（「寻找灵感大神 / 分享创意视频，领现金激励」）；不再有登录账户 / 100GB 云空间卡片、「我的云空间」「热门活动」。主区只保留「开始创作」渐变主按钮与草稿区，不再有剪映 logo 与四张快捷入口卡片（视频翻译、图文成片、智能裁剪、创作脚本）。顶部有「返回创作首页」（`data-jy="back-creation-home"`，文案 `jy.backToHome`，回到创作插件的首页）、「AI Agent」（`data-jy="ai-agent"`，文案 `jy.aiAgent`，点击调用 `DP.openAiSide('media-aipddcut', …)` 打开右侧 AI Agent 三栏）与「剪映自动化设置」，不再有教程、反馈、最小化 / 最大化 / 关闭按钮。剪映外壳的草稿箱 / 模板 / 预设 / 剪映自动化设置子页共用同一套顶栏，因此每页都有 AI Agent 按钮；独立浏览器里没有宿主时提示 `jy.aiNeedHost`。
- **草稿管理**：草稿来自 `$DSH_HOME/awbotdsh-aipddcut/drafts`，标题显示「草稿 (N)」，支持搜索、网格 / 列表视图切换与「最近删除」；草稿卡片显示封面、名称和「大小 | 时长」（大小取草稿目录字节数，缺失时退回素材数）。点击草稿或「开始创作」进入剪辑界面。卡片操作有重命名、复制、安装到剪映、删除；删除是软删除，草稿目录移到 `drafts/.trash/`，可在「最近删除」里恢复或彻底删除。
- **模板与预设子页**：侧栏「模板」页顶部用「模板库 / 预设库 / 视频剪辑」子标签切换，模板库与预设库复用原有界面；「视频剪辑」子标签等同「开始创作」，新建空白工程进入剪辑界面。顶部「剪映自动化设置」入口进入剪映外壳内的设置子页（剪辑草稿目录、默认画幅，「打开更多创作设置」进入统一设置页并记住返回视图）；剪辑界面顶栏的设置按钮也进入该子页。
- **模板交给 AI Agent**：模板卡上的「使用模板」被 `panel/jianying.js` 在捕获阶段拦截，拼出中文提示词后调用 `DP.askAi(prompt, 'AI 剪映自动化')`——`panel/core.js` 的 `DP.AI_PROMPT_MESSAGE = 'awbotdsh-media:ai-prompt'` 经 `postMessage` 交给宿主 `src/client/index.ts` 的 `connectFrame`，宿主调用 `ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })`，在左侧对话的新会话里预填提示词，由 AI Agent 调用 `aipddcut_*` 等 MCP 工具；独立浏览器（无宿主）打开时提示 `jy.aiNeedHost`。「创建模板」在模板子页只有一个（`data-act="vc-template-create"` 被捕获监听接到 `jianying.js`，另有 `data-jy="create-template"` 兜底），点击进入创建表单（`#vcai-template-name` 等字段，可返回模板库）。
- **模板库**：12 个内置精选模板与用户自建模板（「我的」）在同一个网格里混排，可按 全部 / 精选 / 我的 与品类筛选；顶部主按钮是「创建模板」。创建类型为口播模板（voiceover）/ 图文模板（storyboard）/ 混剪模板（montage）。精选模板卡片带 4 秒案例短片，短片随包存放在 `assets/template-previews/`，运行时只经本地接口 `/api/drama/aipddcut/template/preview` 读取，不联网。
- **深度制作**：点「创建模板」进入创建表单——主题/口播稿、本机素材、画幅、风格、时长 → 生成分镜方案 → 生成草稿 → 预览并安装到剪映/CapCut；创建模板时填了模板名会先保存为「我的模板」（保存失败只提示，不阻断生成）。模板卡上的「使用模板」不再进入该表单，而是交给 AI Agent（见上条）；没有宿主的独立浏览器里点它会提示 `jy.aiNeedHost`。
- **预设库**：内置 8 个文字预设（开场钩子、三点卖点、价格权益、片尾 CTA、对比测评、门店信息、教程步骤、剧情悬念）排在前面并标记「内置」，不可删除、不可改名，可直接 inspect/套用；用户自建预设在后面。新建入口是「从最近生成创建」，只列已完成（done）且带 projectId 的自动化记录；预设库没有「从项目提取」下拉。点「套用」后表单出现在预设库顶部。
- **剪辑界面**（按剪映专业版 5.9 剪辑界面重绘，`panel/editor.js` + `panel/editor-ui.js` + `panel/jianying-editor.css`）：顶栏不再有剪映 logo / 品牌名，只保留菜单▾、项目名、回到创作首页（`editor:backHome`，回剪映首页）、设置（`editor:openSettings`，进入剪映外壳内的「剪映自动化设置」子页）、AI Agent 按钮（`editor:openAiAgent`，图标 + 文字「AI Agent」→ `DP.openAiSide('media-aipddcut', …)` → postMessage `{ type: 'awbotdsh-ai-surface:open', kind: 'media-aipddcut', title }` 打开右侧 AI Agent 三栏）、导出、关闭（`editor:winClose` 回剪映首页）。左侧素材面板只有 2 个页签：「媒体」（子导航「本地」「导入」；导入打开导入弹窗 `#dp-import-modal`，可选本地文件上传到 `/api/drama/tools/upload?projectId=__tools__`，或粘贴本机绝对路径每行一个；导入的素材进入左侧素材列表（`state.importedMedia`），不直接落到时间线，点击素材卡片才经 `addMediaPath` 放到对应类型轨道；空态文案为「还没有导入的素材，点击导入添加」；素材卡片可拖到时间线，拖到已有轨道加到该轨道（类型不匹配时自动新建对应类型轨道），拖到轨道下方空白处按素材类型新建轨道（`Core.addTrack`）；素材卡片按类型区分缩略图：图片直接预览、音频用蓝色波形 `.jy-ed-media-wave`、视频用帧条占位 `.jy-ed-media-video`、草稿有封面用封面否则用草稿占位 `.jy-ed-media-draft` 并带「草稿」徽标；草稿卡片不可拖入时间线，点击是打开草稿工程（与服务端 `fromDraft` 相同，时间线已有片段时先确认），不会把草稿当成视频片段插入；时间线空轨道的「＋ 添加素材」和双击空白区按轨道类型从已导入素材里取一项（`addImportedByKind`：音频轨只加音频，视频轨只加视频 / 图片，没有匹配素材时给出提示），不会把视频塞进音频轨；搜索、视图切换 / 排序 / 筛选、草稿素材卡片）与「模板」（回首页模板库）；已删除音频 / 文本 / 贴纸 / 特效 / 转场 / 字幕 / 滤镜 / 调节 8 个占位页签与我的预设 / 云素材 / 素材库 3 个占位子导航。中部播放器（播放 / 暂停、当前 / 总时长帧时间码 HH:MM:SS:FF、比例切换、适应窗口、全屏、播放列表弹层）：播放按钮从当前播放头连续推进（播放中 `DP.setMessage` / 素材库加载等整页重绘不会打断播放；播放头停在结尾时点播放从入点或 0 重新开始）；比例菜单含原始比例 / 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / 自定义比例（输入「宽:高」，如 21:9），预览画幅用 `--jy-preview-ratio` + 容器查询单位严格保持比例；「原始比例」跟随播放头处当前视频 / 图片素材的真实宽高（`videoWidth`/`videoHeight`、`naturalWidth`/`naturalHeight`），元数据未就绪或无画面素材时回退文档画幅，打开 / 新建文档时重置为「原始比例」；「全屏」把整个播放器放大铺满剪辑界面（`is-fullscreen`，再点一次或按 Esc 退出）；预览区按轨道配置显示画面与播放声音：画面取所有未隐藏轨道上覆盖播放头的图片（`<img>`）/ 视频（`<video>`）片段，按导出渲染的叠层顺序叠加（`Core.previewVisualLayers`，后出现的片段盖在上面；轨道静音只影响声音，不隐藏画面），并叠加显示未隐藏文字轨上的文字片段（字号 / 描边 / 颜色 / 加粗、缩放 / 位置 / 旋转，`Core.previewTextLayers`）；声音只取未静音、未隐藏音频轨上覆盖播放头的音频片段（`Core.previewAudioLayers`），每条片段一个 `<audio>` 随播放头起止、切换片段、seek、暂停、循环播放同步发声，多音频轨同时播放（混音），音量取片段 `volume`（0–2，播放时按元素上限钳制到 0–1），视频轨自带声音在预览里始终静音——与导出渲染一致（WAV 导出只混音频轨道，忽略视频轨声音）。暂停、停止播放、离开剪辑界面或切换轨道静音 / 隐藏时，所有预览媒体元素都会被暂停并清理，不留残余声音。预览里的视频 / 图片 / 文字元素都可以直接拖动移动位置、拖四角控制点缩放（选中时显示白色选中框与 4 个手柄，位置 / 缩放实时同步属性面板并在松手后保存）。右侧属性面板：音频片段只有「基础」「变速」两个页签；视频 / 图片片段只有「画面」「音频」「变速」「调节」四个页签（「画面」含缩放、等比缩放、位置、旋转、对齐、混合与混合模式、不透明度、视频防抖；「调节」含曝光 / 对比度 / 饱和度 / 色温 / 色调，由 `panel/jianying-inspector.js` 的 `adjustControlsHtml` 提供；已删除「动画」「AI效果」「声音效果」「抠像 / 蒙版 / 美颜」等占位项）；文字片段为「文本」页签（文本内容 / 字号 / 加粗 / 颜色 / 描边 / 开始 / 时长 / 音量）；音频控件含音量 dB、淡入 / 淡出时长与曲线、响度统一、人声美化强度、音频翻译、三段均衡器与 5 个预设。本软件为开源软件，所有功能免费可用，界面中不显示任何 VIP / 会员标记或徽标（音频翻译保留 AI 徽标）。时间线工具条保留：选择 / 切刀、撤销、重做、分割、删除、波纹删除、复制、定格；右侧吸附、循环播放、AI Agent、缩放适应 / 缩小 / 滑杆 / 放大；已删除关键帧、录音、轨道磁吸、联动、主轨、AI 粗剪等纯提示或无效按钮。轨道头已删除「封面」按钮，属性面板所有「关键帧」菱形按钮已删除；标尺、标记、入出点、片段右键菜单（波纹删除、倒放、关闭空隙等）保留。时间线片段按素材类型显示不同样式：音频片段 `is-audio`（深蓝底 + 铺满宽度的 `.jy-ed-wave` 波形柱状图，柱高由片段 id 确定性派生，代表音量起伏）、视频片段 `is-video`（青绿底 + `.jy-ed-thumbs-video` 占位缩略帧条）、图片片段 `is-image`（紫色底 + `.jy-ed-thumbs-image` 用 `previewSrc(clip.path)` 平铺的图片缩略图）、文字片段 `is-text`（棕色底）；每类都有独立的选中 / 悬停配色，片段同时带 `data-kind` 属性。
- **导入与预览**：导入弹窗同时支持本地文件上传（服务端 `saveUpload` 返回 `absolutePath`）和粘贴本机绝对路径，导入结果进入左侧素材列表而不是直接加入时间线（点击素材卡片或拖到时间线才加入）；预览 `<video>` / `<img>` 对本地绝对路径通过 `GET /api/drama/aipddcut/editor/media?path=...`（`AipddCutService.aipddcutEditorLocalMedia`，只接受媒体扩展名的绝对路径）预览。输入类弹窗统一改为自定义模态框 `DP.prompt`（`panel/core.js`），不再依赖 iframe 里可能被禁用的 `window.prompt`（`panel/events.js`、`panel/config.js`、`panel/editor.js`、`panel/jianying.js` 的调用点都已替换）。宿主 iframe 增加 `allow="fullscreen"` / `allowFullScreen`。
- **剪辑能力**：时间线标记（M 添加，标尺旗标，可改名 / 换色 / 跳转 / 删除）、入出点（I / O，Shift+X 清除，范围外压暗）、切刀工具（C）、分割（S / Ctrl+K）、关闭空隙 / 关闭全部空隙（右键或顶栏菜单）、均衡音频电平（顶栏菜单或右键）、倒放（片段右键菜单）、定格帧、循环播放（L）、视频片段右键菜单的「分离音频」与「人声分离」（见下条）。
- **分离音频 / 人声分离**：选中带素材路径的视频片段（`clip.kind === 'video'` 且 `path` 非空）时，右键菜单（`ACTIONS.separateAudio` / `ACTIONS.separateVocal`，仅这两项在 `state.busy` 时禁用）出现「分离音频」「人声分离」；音频 / 图片 / 文字或没有路径的视频片段不显示。面板经 `DP.api('/aipddcut/editor', { action: 'separateAudio', documentId, clipId, mode: 'audio' | 'vocal' })` 请求服务端，未建工程时先 `ensureProject() -> persist()` 保存当前文档再请求。服务端 `AipddCutService.aipddcutEditorAction` 的 `separateAudio` 分支调用 `src/tools/aipddcut/editor-audio-separate.ts`：`separateClipAudio` 先用 ffprobe 确认视频有音轨并取声道数，再用本机 ffmpeg 从 `trimStartUs` 截取 `durationUs × speed` 的源区间（`speed ≠ 1` 时用 `atempo` 链校回时间线时长），输出 AAC / m4a 48kHz 立体声到 `<剪辑根>/editor/media/<documentId>/<安全名>-<角色>-<短id>.m4a`，原视频文件不改动。`mode: 'audio'` 用 `-vn -map 0:a:0` 直接提取音轨，产物名 `<原名>-音频`；`mode: 'vocal'` 输出人声 `<原名>-人声` 与伴奏 `<原名>-伴奏` 两个文件。本机无专用音源分离引擎（`demucs` / `spleeter` / `uvr` 未安装，仓库内也无可调用的分离模型），因此人声分离采用 ffmpeg `pan` 的中置 / 侧向声道提取近似：人声 = mid = (L+R)/2 并叠加 80Hz 高通，伴奏 = side = (L−R)/2；界面返回结果时会提示这是近似方案。单声道素材做人声分离、视频没有音轨、找不到文件、ffmpeg 失败都会返回明确中文错误且清理半成品。规划新片段时（服务端 `planSeparatedClips` 与面板 `Core.planSeparatedClips`）优先复用与视频同时间且在该区间空闲的未锁定音频轨，没有则自动新建 `音频 N` 轨道，新片段与视频片段同 `startUs` / `durationUs`、`kind: 'audio'`、`volume: 1`，保留原视频片段；面板侧整次分离记一条撤销历史。
- **导出与打开草稿**：顶栏「导出」打开导出设置弹窗，可设文件名、格式（MP4 / WAV / FCPXML）、分辨率、画幅、编码（H.264 / HEVC）、质量、包含音频、响度目标、只导出入出点范围，并实时显示输出尺寸与估算大小；确认后先保存文档，再按所选导出画布尺寸生成草稿并安装到剪映。点击首页草稿卡片会把剪映/CapCut 草稿读成可编辑的剪辑文档后进入剪辑界面（不认识的贴纸 / 特效等素材跳过，不让整份草稿打不开）。
- **导出真实渲染**：导出弹窗确认后，除保存文档与生成 / 安装剪映草稿外，当 format 为 `mp4` / `wav` / `fcpxml` 时后端还会按弹窗设置做真实文件渲染（`src/tools/aipddcut/editor-render.ts` 的 `renderEditorDocument`）；`AipddCutService.aipddcutEditorAction` 的 `export` 分支在结果里返回 `rendered: { format, file, width, height, durationUs, warnings }`。成品写入 `<剪辑根>/editor/exports/<documentId>/<文件名>.<扩展名>`，通过 `GET /api/drama/aipddcut/editor/export?documentId=...&file=...` 下载（`documentId` 与文件名都做白名单校验，非法或不存在返回 404），面板在导出成功后自动触发下载。
- **渲染语义**：MP4 用 ffmpeg 合成——视频 / 图片片段按时间裁剪、缩放、位置（`positionX` / `positionY` 为相对画布中心的百分比）、旋转、不透明度、调色（曝光 / 对比度 / 饱和度）叠加，文字片段用 `drawtext` 烧录（颜色 / 字号 / 加粗 / 描边），音频片段按音量 / 淡入淡出 / 均衡器（低 / 中 / 高频、80Hz 低切）混合，可选响度统一（`loudnorm`），可选 H.264 / HEVC 编码与高质量 / 网页两档 CRF（无音频片段且包含音频时补静音轨）；WAV 只混音频轨（48kHz 16 位 PCM 立体声，没有音频片段时报错）；FCPXML 输出 FCP 7 风格 `xmeml` 工程（`toFcpXml`）。`rangeOnly` 开启且文档有合法入出点时只导出入出点区间。ffmpeg 可执行文件优先取 `FFMPEG_PATH`，否则用 PATH 中的 `ffmpeg`；ffprobe 优先取 ffmpeg 同目录，否则用 PATH 中的 `ffprobe`。
- **生成结果区**：安装到剪映、打开剪映 / CapCut、保存为我的模板、保存为预设、重新规划。

- 输入为本机绝对路径素材（视频/图片/音频），不接收 URL；任务记录在 `$DSH_HOME/awbotdsh-media/aipddcut-automation/`；草稿目录取自「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」，空则 `$DSH_HOME/awbotdsh-aipddcut`。
- 随包模板资产：草稿模板在包根 `assets/templates/`（`template_jianying_10_2` = 剪映专业版 10.2、`template_jianying` = 剪映旧版、`template` = CapCut 旧版）。`src/tools/aipddcut/draft.ts` 的 `templateRoot(profile)` 经 `src/package-root.ts` 的 `packageResource(['assets', 'templates', <templateDir>])` 从当前模块逐级向上解析真实存在的 `<pkg>/assets/templates/<templateDir>/`，同一份代码在源码运行（`src/tools/aipddcut/draft.ts`）与打包运行（`lib/index.js`，可位于 `app.asar` 的 `dsh/node_modules/@aipdd/dsh-awbotdsh-media/` 内）都成立；模板复制改用 `readdir + copyFile` 递归复制，不用 Electron asar 虚拟文件系统不支持的 `fs.promises.cp`（会报 `ENOENT ... not found in ...app.asar`）。随包技能资料（`skill-assets/`）与 ComfyUI 桥接资源（`assets/comfyui/`）在 `src/index.ts`、`src/toolbox/prompt-assist.ts` 同样经 `packageRoot()` 定位。
- 环境要求与降级：缺文本模型直接报错并提示配置位置；缺剪映/CapCut 时草稿仍保存、返回 `installError`；缺 ffmpeg 时跳过预览；缺 ffprobe 时规划阶段给出素材读取警告。导出真实渲染依赖本机 `ffmpeg` / `ffprobe`（与「设置 → 环境检测」同一口径），缺失时渲染报错并提示到「应用设置 → 环境监测」安装 FFmpeg；草稿安装与渲染文件下载是两件事，渲染失败不影响草稿照常安装。探测器序、环境变量覆盖与验收步骤见 [docs/aipddcut-automation-environment.md](docs/aipddcut-automation-environment.md)。
- 取消：运行中的自动化可在页面直接「取消任务」；后台任务由宿主任务管理承载，接口 `POST /api/drama/aipddcut/automation/cancel` 同步把自动化记录置为 `cancelled`。
- 不生成图片/视频/语音、不做剪映 UI 自动化、不访问网络；导出真实渲染（MP4 / WAV / FCPXML）只是在本机用 ffmpeg 合成或写出工程文件，不联网、不调用云端模型。

## 设置

设置页（`/drama/settings`）左侧固定 3 个分区：

- **创作**（id 仍为 `production`）：外观、默认画幅、集数/每集 beat、音色与媒体并发、原样画布地址；「AI 剪映自动化」小节配置剪辑草稿目录；「目录与同步」小节配置工作区目录与产物同步（影视项目 / 本地 / 云）。
- **模型**：11 个页签的模型目录（含「3D 模型」分类，其中「其它」只展示）与「创作默认 / 继承全局」；分区末尾只读展示文本模型与媒体网关连接状态。第三方模型提供商（含火山引擎 AI MediaKit）在「设置 → 模型 → 第三方提供商」里添加。
- **资产**：只有两个默认勾选的开关（IPv6 本机直连、AWBotDSH 数字资产管理）与 IPv6 公开地址输入，外加保存与「测试资产来源」。这里不再配置 OSS / TOS 的桶与密钥；数字资产管理未就绪时提示去「设置 → 应用设置 → 数字资产」配置。两项都不勾时保存被禁用并提示至少选一项。

剪辑草稿目录在「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」里配置（可直接输入路径，或点输入框旁的「文件夹选择」按钮调用宿主原生目录选择器，由 `DP.pickDirectory()` 经 postMessage `awbotdsh-media:pick-directory` → 宿主 `ctx.uiWorkspace.pickDirectory()` 选择，结果以 `awbotdsh-media:picked-directory` 回传并填入输入框）；AI 剪映自动化工作区顶部的「剪映自动化设置」（以及剪辑界面顶栏的设置按钮）进入剪映外壳内的设置子页，同样可直接修改剪辑草稿目录（支持手动输入与「文件夹选择」）与默认画幅（`POST /api/drama/settings`），「打开更多创作设置」再进入统一设置页的「创作」分区并记住返回视图。

旧分区 id（`directory`、`gateway`、`mediakit`、`assetChannel`、`tos`）会映射到新分区，升级后不会停在空页签。

## 模型

- 设置 → 模型：按「图片 / 视频 / 音频 / 音乐 / 文本 / 视觉理解 / 分镜修复 / 向量（Embedding）/ 超清 / 3D 模型 / 其它」11 个页签列出模型；字幕识别（ASR）归在音频页签，不单独设页签。系统不预置任何默认（含超清）；用户点「设为默认」才保存，不选就没有默认；「其它」只展示，不持久化、不设默认。
- 默认继承：顺序为**显式 → 创作默认 → 全局默认**，全局默认里 `awbotdshModelDefaults` 的分类默认（设置 → 模型的分类默认，可选服务，未接入时跳过）先于平台默认，文本再优先宿主默认模型选择。分类键为 text / vision / image / video / audio / asr / music / repair / embedding / enhance / threeD（不含 other）。可「恢复继承」清掉创作自己的值（空串即继承）。`repair` 除创作默认外也参与全局继承：修复步骤取创作 `repairSelection`，否则全局 repair 默认，最后回落主文本模型。
- 来源：文本与视觉理解来自宿主 `ctx.llm` 目录；图片/视频/音频/音乐/ASR/Embedding/超清/3D 模型来自宿主模型目录的同能力分类。超清完全以宿主目录为准（配置 MediaKit 等超清模型后才列出）；未设默认时超清生成走 MediaKit 标准增强，不阻塞。
- 文本：走宿主 `ctx.llm`。默认跟随 Harness 的默认模型；也可以在「设置 → 模型 → 文本」固定 provider/model。
- 媒体（可选）：通过 `ctx.get('aipddMedia')?.api` 复用 AIPDD 网关客户端与 `AIPDD_API_KEY`；该服务来自其它插件，未接入时媒体能力明确不可用，不阻塞插件启动；图片生成/编辑、`/videos`、`/audio/speech` 都由 AIPDD 多模态插件负责。接口事实以官方文档 https://app.aipdd.work/docs 为准：文生图 `POST /v1/images/generations` 的异步任务用 `GET /v1/images/generations/{id}` 查询，图片编辑 `POST /v1/images/edits` 的异步任务用 `GET /v1/images/edits/{id}` 查询，视频 `POST /v1/videos` 异步提交后用 `GET /v1/videos/{id}` 轮询到 `completed` 读 `url`；`POST /v1/audio/speech` 同步返回 wav 且 input 1–100 字，超过 100 字改走 `POST /v1/audio/speech/jobs` 并按 `GET /v1/audio/speech/jobs/{id}` 查询（必带 Idempotency-Key）。没有 Key 时媒体阶段会明确提示配置位置，不伪造产物。
- MediaKit：火山 AI MediaKit 在「设置 → 模型 → 第三方提供商」里添加和配置；超清与成片增强复用同一套凭据。
- 超清增强（可选）：视频节点选「超清（AI MediaKit）」后，逐镜视频生成完会再走 MediaKit 增强；节点与画布合成都复用同一套 MediaKit 凭据，未配置时会直接报错说明。凭据由「设置 → 模型 → 第三方模型提供商」里的「火山引擎 AI MediaKit」持有（档案只存引用，Key 只进凭据库），旧环境变量 `VOLCENGINE_MEDIAKIT_API_KEY` / `VOLCENGINE_API_KEY` 仍然兼容。成片增强：通过 `ctx.get('aipddMedia')?.volc` 复用 MediaKit 客户端；`drama_media(kind='enhance', engine='auto')` 有 MediaKit 凭据时走云端，否则用本机 ffmpeg 放大并轻度锐化。`engine='local'` 强制本机，`engine='volc'` 强制 MediaKit；MediaKit 是独立付费能力，调用前需用户确认。
- 对象存储（旧通道）：设置页不再提供 OSS / TOS 表单，资产去向由数字资产管理决定。已存在的火山 TOS 配置仍可被 `drama_tos` 与旧台账条目使用（S3 兼容虚拟主机端点 `bucket.tos-s3-<region>.volces.com`，SigV4）；AK/SK 只存 DSH 凭据服务（`VOLC_TOS_ACCESS_KEY_ID` / `VOLC_TOS_SECRET_ACCESS_KEY` / `VOLC_TOS_SESSION_TOKEN`），不写 `settings.json`、不回显。

## 环境检测

宿主的「设置 → 环境检测」由 AWBotDSH 的 `awbotdsh-api-link` 插件提供，本插件只消费其结论，不自行检测或安装系统软件。与本插件相关的检测项：

- `ffmpeg` / `ffprobe`：本机合成、预览、剪辑界面导出的真实渲染（MP4 / WAV）与白板/讲解/动效渲染。
- 剪映专业版 / CapCut：草稿目录与客户端程序，供 AI 剪映自动化与 `aipddcut_*` 安装草稿。
- ComfyUI：本机服务是否在线，供 ComfyUI 工作台与 `mcp__comfyui__*`。
- Blender：白模 / 3D 预演用（仅检测）。
- 缺失的 ffmpeg 等开发工具可由该页「一键安装」；剪映/CapCut、ComfyUI、Blender 等外部软件只提供官方下载链接与操作提示，不自动下载安装。项级探测顺序与覆盖用环境变量见 [docs/aipddcut-automation-environment.md](docs/aipddcut-automation-environment.md)。
- 3D 服装设计不依赖任何外部软件：版型、3D 试衣、布料模拟与导出全部内置（见下文「3D 服装设计」）。

## 白模 / 3D 预演

- 白模 / Previz 视频支持导入、列表与删除：只接受本机绝对路径的 mp4/mov/webm/mkv（2GB 以内），复制到项目 `white-model/` 并记录来源路径；同名文件绝不覆盖，可经 `/drama-media/<projectId>/<file>` 预览。
- 入口：首页「3D」，以及画布上的「白模素材」节点；对应接口 `POST /api/drama/white-model/import`、`/white-model/remove` 与 `GET /api/drama/white-model/list`。
- 不做 3D 渲染；Blender 与 ComfyUI 仅在「设置 → 环境检测」中检测并给下载链接，本插件不调用它们渲染，也不通过它们生成 3D 场景。3D 场景与服装由插件内置的 3D 导演台与 3D 服装设计引擎完成，「图片生成 3D」经 DSH 模型网关生成 GLB。

## 3D 导演台：视口操控、多视图与放置导入

- **视角操控**（`src/client/director/viewport/ViewportEditor.tsx` + `navigation.ts` + `viewport.module.css`）：每个 3D 视口自带工具条，提供 6 个标准视角预设（正 / 后 / 左 / 右 / 顶 / 底视图）、放大 / 缩小 / 重置视角按钮、网格与画框（含安全框）显示开关，以及操作提示「中键环绕 · 右键平移 · 滚轮缩放」；继续支持鼠标中键环绕、Shift+中键平移、滚轮缩放与键盘快捷键（Home 聚焦、1 正视图、3 右视图、7 顶视图）。
- **多视图**：视口上方「视图布局」条可切换单视图 / 双视图（正视图 + 右视图）/ 四视图（正 / 右 / 顶 / 透视），每个视口有独立相机、视角状态与工具条，共享同一镜头文档。
- **放置与导入**：视口上方「放置」工具条可添加人形角色与 5 种基础几何体（立方体、球体、圆柱体、圆锥体、平面），并可从「导入模型…」选择 GLB / GLTF / FBX（复用 3D 导演台的 `addActor` / `importModel`）。`src/stage/domain/scene.ts` 的 `addActor(document, kind, color?, primitive)` 新增可选 `primitive` 参数。

## 3D 导演台：图片生成 3D

- 入口：3D 导演台「文件 → 从图片生成 3D 模型…」或操作符搜索同名操作。上传图片 + 可选提示词 + 选择 3D 模型后，调用 `POST stage-generate3d {projectId, stageId, imageBase64, mime?, prompt?, model?}`，宿主经 DSH 模型网关的「3D 模型」分类生成 GLB 并作为 `kind: 'model'` 的 actor 加入活动镜头。
- 模型选择顺序：显式 model → 创作设置 `model3dModel` → 「设置 → 模型 → 各分类默认模型 → 3D 模型」→ 平台默认 → 明确报错（不猜模型）。
- 生成结果写入 `stage/models/img3d-<时间>.<格式>`（模型返回 GLB 时为 `.glb`），actor 的 `modelRef` 为 `{ type: 'file', file }`，可在视口中继续变换与打关键帧。
- 内置引擎生成的模型同样可用于 3D 服装设计（参考模型）与画布导出。

## 3D 服装设计

首页「专业服务」板块的「3D 服装设计」卡片：插件内置的 3D 服装设计引擎，熔炼 Style3D 的能力模型（版型 / 缝合 / 面料 / 人体 / 试衣 / 模拟 / 导出），由本插件自己完成设计与 3D 试衣，**不需要安装 Style3D 或 UE**。产物回流到画布「3D 服装素材」节点、AI 图像创作与视频生成。

- **入口**：创作面板首页「专业服务 → 3D 服装设计」→ 入口页（项目选择、能力说明、内置引擎状态）→「打开 3D 服装设计」进入宿主原生工作台（`src/client/garment/GarmentDesk.tsx`）。
- **内置版型引擎**（`src/garment/`）：5 套可直接试衣的版型模板（T 恤 / 连衣裙 / 衬衫 / 长裤 / 半身裙），每套含版片（躯干 / 裙摆 / 左右袖等人体区域）、覆盖角度、起止比例与松量；版片映射到人体表面生成三角网格，并生成距离约束与缝合线。
- **3D 试衣**（`src/client/garment/scene.ts`，three.js）：4 种体型预设（身高 / 胸围 / 腰围 / 臀围）、缩放 / 离地高度 / 旋转；人体模型两种可选——抽象人结构模型（默认）与真人模型（程序化几何生成，服装自动套在人体上）；6 个视角（3/4、正面、背面、左侧、右侧、俯视）、轨道控制；人体 / 网格 / 地面 / 坐标轴可开关显示。
- **3D 视图工具与多视图**（`src/client/garment/GarmentDesk.tsx` + `props.ts`）：视口浮层工具条 / 顶部工具条提供布局切换（单视图 / 双视图 / 四视图，各视口有独立相机与视角选择）、放大 / 缩小 / 重置视角按钮、网格 / 地面 / 坐标轴显示开关与操作提示（左键旋转 · 右键平移 · 滚轮缩放）；多个视口共享同一 three.js 场景，模拟步进只算一次。
- **舞台物件（放置与导入）**（`src/client/garment/props.ts`）：可在 3D 场景里放置内置物体（人台基座、立方体、球体、圆柱体、圆锥体、平面）并编辑名称 / 位置 / 旋转 / 缩放 / 颜色 / 显隐 / 删除；也可导入外部 GLB / GLTF / FBX 模型（`POST garment-import-model` 写入 `garment/<garmentId>/model-<时间>.<格式>` 并登记为 `kind: 'model'` 的舞台物件）。舞台物件保存在款式文档的 `stageProps` 字段里。
- **面料**（5 种内置 + 自定义）：颜色、挺括度、光泽、不透明度；当前面料应用到全部版片。
- **布料模拟**（`src/garment/simulation.ts`）：PBD（基于位置的动力学）解算，参数含解算步数、重力、空气阻尼、风力、摩擦、地面高度；浏览器端实时逐帧预览，宿主端可用同一解算器跑完整帧序列。碰撞约束保证布料贴合人体且不入体。
- **导出**：GLB（二进制 glTF 2.0）、GLTF、OBJ、STL、DXF（2D 纸样）、版型 JSON、3D 快照（浏览器渲染 PNG 上传）、预览视频（WebCodecs + mediabunny 编码）。
- **图片生成 3D**：工作台「图片生成 3D」上传 PNG/JPEG/WebP 图片（≤10MB），可选提示词与 3D 模型，经 DSH 模型网关的「3D 模型」分类调用（如 Hy3D / Hunyuan3D / Tripo / Meshy），返回 GLB 写入 `stage/models/img3d-<时间>.<格式>`。提供两种模式：登记到当前款式（作为 `referenceModel` 在 3D 视口半透明叠加对比，并登记为产物）、按图片新建款式（宿主按连衣裙模板新建款式并登记参考模型与产物）。
- **宿主接口**（`/api/drama`）：`GET garment-env` / `garment-templates` / `model3d-catalog` / `garment-list` / `garment`；`POST garment-create` / `garment-save` / `garment-delete` / `garment-simulate` / `garment-export` / `garment-generate3d` / `garment-import-model`。
- **持久化**：款式文档 `garment/<garmentId>.json`（含版型、缝合、面料、摆位、模拟参数、人体类型、舞台物件、参考模型、产物列表），产物与导入的模型在 `garment/<garmentId>/`，生成的 3D 模型在 `stage/models/`，经 `/drama-media/<projectId>/<file>` 预览。
- **Agent 工具**：`creation_garment`（`env` / `templates` / `catalog3d` / `generate3d` / `list` / `get` / `create` / `save` / `delete` / `simulate` / `export`）。
- **画布联动**：「3D 服装素材」节点读取项目款式产物并预览 / 打开。

## 画布节点

画布内置 9 个主链节点（小说/素材、风格、分集故事、分镜脚本、分镜板、图片、视频、配音、合成），并通过 `panel/nodes/*.js` 插件化扩展 16 个专业节点（**合计 25 个**）：镜头上下文、AI 图片、图片编辑、音频工坊、镜头、结果库、白模素材、3D 服装素材、视频拆解、参考分析、后期包装、文本备注、分镜拆排、智能剪辑、选题参考、宫格分镜。模型/文案/图标由节点文件自注册，`panel/nodes-index.js` 按 `/drama/nodes/manifest` 的顺序串行加载，不改共享定义。

当前明确边界：白模素材节点只做白模视频的导入与预览，不调用 Blender / ComfyUI 渲染 3D；3D 生成能力是 3D 导演台与 3D 服装设计里的「图片生成 3D」（经 DSH 模型网关的「3D 模型」分类，需用户先配置模型）；音频工坊可写回分集配音、后期包装可替换本镜视频、分镜拆排可保存顺序/删除；智能剪辑产物独立文件；视频拆解写回不可用时自动降级为只读。图片节点与分镜卡可直接打开图片编辑器。

主链命名与功能区一一对应，并在画布右上角（运行中任务浮窗的右侧）提供「制作帮助」按钮，打开从小说到成片的分步指引（10 步，按当前项目数据标记完成状态）：小说/素材（导入并解析小说）→ 分集故事（规划分集、生成全部故事）→ 分镜脚本（生成全部分镜）→ 分镜板（补齐提示词）→ 图片（生成定妆 / 生成场景 / 生成首帧）→ 视频（生成视频）→ 配音（生成配音）→ 合成（合成成片 / 增强到 1080P）。「故事稿」是拆镜头前可编辑的中间稿，因此保留为独立阶段，不合并进分镜脚本。

## 画布与当前 AIPDD 画布的关系

- 视觉：复用当前 AIPDD 画布的暗色 token（`#0a0c12` 画布、`#242426` 节点、`#5ba0ff` 强调色、14px 节点圆角、20px 点阵）和浮动工具栏/节点卡片/连线的交互习惯。
- 逻辑：按当前主链编排核心节点（小说 → 分集故事 → 分镜脚本 → 分镜板 → 图片 → 视频 → 配音 → 合成），节点操作直接调用本插件工具。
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
| `drama_script` | 生成分镜脚本（beat 镜头） |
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

6 个 `creation_*` 上下文别名只做 action 路由，执行复用上表工具，结果逐字相同：`creation_project`（list/create/import/detail/source/save_source/export/delete）、`creation_story`（ingest/episodes/story/script/plan/prompts）、`creation_canvas`（detail）、`creation_generate`（media/run）、`creation_job`（status/cancel）、`creation_library`（assets/tos_*）。工具注册总数以实跑为准（当前 211 个）：20 个 `drama_*` 旧名 + `creation_models` + 6 个 `creation_*` 上下文别名 + 13 个其它 `creation_*`（含 `creation_tools`、`creation_stage`、`creation_garment`）+ 72 个 `aipdd_drama_*` + 41 个 `aipddcut_*` + 26 个顶层工具（reverse_* / media_* / 桌面软件适配器）+ 32 个 `mcp__comfyui__*`（ComfyUI 桥接）；`scripts/smoke.mjs` 启动插件后断言注册面并打印实际数量。

`drama_run` 默认只跑文本主链；`through=media/final` 会消耗 AIPDD 图片/视频/语音额度，执行前应先向用户确认。

另注册 5 个 Skill：`aipdd-drama` 告诉模型按主链顺序调用（含 3D 服装设计与 3D 导演台），`aipddcut` 描述剪辑草稿的完整流程，另有 `video-code-studio`、`reav-video-reverse` 与 `prompt-master`。

## 接口、契约与任务状态

- HTTP：规范前缀 `/api/creation/v1`（契约见 [docs/CONTRACT.md](docs/CONTRACT.md) §1、代码见 `src/api/v1-routes.ts` 与 `src/contract/http.ts`）。**已实现**的只读资源：`GET /projects`、`GET /projects/{id}`、`/projects/{id}/canvas`、`/projects/{id}/assets`、`GET /models`、`GET /jobs/{id}`，以及 SSE `/jobs/{id}/events`；**已实现**的写命令：`POST /projects`、`PATCH|DELETE /projects/{id}`、`PUT /projects/{id}/canvas`、`PUT /projects/{id}/canvas/configs`、`POST /projects/{id}/generation-runs`、`POST /projects/{id}/artifacts/{artifactId}/bind`、`POST /jobs/{id}/cancel|resume`。删除项目必须显式确认（`?confirm=true` 或 `{ "confirm": true }`，否则 409）；绑定要求 `groupId`/`episode`/`beat`/`slot` 四字段齐全；`resume` 按 Step 检查点只重跑失败且可重试的 Step，无可恢复 Step 时 409 + `details.reason` 且 `details.implemented=true`（见 CONTRACT.md §1.3）。写命令支持 `Idempotency-Key`（持久化、24h TTL、同 key 串行）。契约里列出的 `/source`、`/episodes`、`/beats`、`GET /artifacts`、`GET /jobs`、`/models/{ref}/capabilities`、`/settings` 仍是目标态，当前未在 v1 开放；旧 `/api/drama` 只作兼容适配层，不新增 action。v1 成功体统一 `{ data }`，失败统一 `{ error: { code, message, requestId, retryable, details? } }`，列表走 `cursor` + `limit` 游标分页，DTO 不泄漏本机路径。
- 契约代码：`src/contract/` 只放类型与 schema（`project` / `artifact` / `job` / `model` / `http` / `ids` / `errors`），不含运行时业务；用例编排在 `src/app/`，产物存储在 `src/library/`。
- **Artifact（产物）没有「状态」**：写入即终态、文件永不覆盖，重新生成产生新版本（`ArtifactVersion`）；同槽位候选归入 `ArtifactGroup`，主选由 `Binding` 记录。每条产物必须记录生成来源（provider / model / channel / paramsHash / jobId…）与可选 cost，缺少生成来源的产物不得进入候选组或绑定。落盘在项目 `artifacts/{files,records,groups,bindings}`，读取只认 `records/`，不完整的提交不可见。
- **Job（任务）状态机**：`queued → running → succeeded | failed | cancelled`（`queued` 也可直接 `cancelled`），终态不可回退，非法迁移显式报错；一个 Job 含多个 Step 与检查点，取消传播到下游适配器。这是契约词表（`src/contract/job.ts`）；宿主任务注册表 `@deepseek-ai/dsh-jobs` 自己的状态是 `running`/`stopping`/`completed`/`killed`/`failed`，`/api/creation/v1` 与工具读到的宿主状态原样透传，映射留在适配层。事件按 `<上下文>.<过去式>` 命名（`job.succeeded`、`artifact.created` 等），先落盘再经 SSE 推送，`Last-Event-ID` 可重放。事件日志当前为 `$DSH_HOME/awbotdsh-media/jobs/events/<jobId>.jsonl`（append-only，尚未改 SQLite）。

## 原生工具箱（72 个能力）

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
- 工作流市场（ComfyUI 工具栏「工作流市场」）：本机来源读本机 ComfyUI 的 userdata；Comfy Cloud 来源用用户自己的 Comfy Cloud API Key（保存在本机凭据库）读 `https://cloud.comfy.org/api/userdata`。云端还没有 `workflows` 目录时接口返回 404，按空列表处理（与 ComfyUI 官方前端 `listUserDataFullInfo` 一致），不再误报「读取云端工作流列表失败（HTTP 404）」。
- 面板通过 `mcp__comfyui__*` 工具让 Agent 读取/修改/运行当前工作流；桥接资源随包分发在 `assets/comfyui/`。
- 宿主端注册 `/dsh-comfyui/api`、`/dsh-comfyui/events`、`/dsh-comfyui/media` 路由，配置与任务数据落在 `$DSH_HOME/comfyui/`。
- 需要先在本机启动 ComfyUI；首次使用按面板提示配置 ComfyUI 前端目录或 `custom_nodes`。
- 本机还没有 ComfyUI？面板「启动设置」内置一键安装：自己选安装目录（目录选择器或手填），自己选压缩包来源（官方 [Comfy-Org/ComfyUI releases](https://github.com/Comfy-Org/ComfyUI/releases) 的 Windows 便携包直链，或你信任的镜像 `.zip`/`.7z` 直链），宿主负责下载、解压、按文件校验安装结果，可随时取消；完成后自动检测并选中这个新安装，桥接扩展随启动自动写入。下载与解压全程不执行压缩包内任何程序。
- 也可以让 Agent 完成同一件事：MCP 工具 `install_comfyui`（`op=start/status/wait/cancel`，参数同样是用户选定的目录与直链）；对话侧面板里「让 AI 安装」会把指令填进当前输入框，工作台面板则复制到剪贴板。macOS/Linux 与手动安装路径不受影响。
- ComfyUI 未在 DSH 启动时运行也没关系：从面板启动或打开面板后，宿主会重试连接并自动注册 `mcp__comfyui__*` 工具。
- 主工作台的 ComfyUI 面板使用独立的本地会话；图片库和画布写租约与对话右侧的 ComfyUI 面板相互隔离。需要和某次对话共享任务/图片库时，从该对话右侧的 ComfyUI 面板操作。
- 本集成移植自 MIT 许可的 [dsh-comfyui-web](https://github.com/mangfufu/dsh-comfyui-web) 0.5.19，源码与桥接资源保留在其原始许可下。
- 如果之前单独安装过 `dsh-comfyui-web`，请卸载后再启用新版「创作」插件，避免两边注册同一组 `/dsh-comfyui/*` 路由和 `mcp__comfyui__*` 工具。

## 内置剪辑面（AIPDDCut）

剪辑由本插件内置：纯本地 41 个 `aipddcut_*` 工具（主题成片、精选模板、草稿库、预设库、剪辑界面文档（editor_*），以及建项目/素材/片段/文字/字幕、保存并安装剪映 / CapCut 草稿）已收进 **`src/tools/aipddcut/`**（25 个文件，原 `src/vectcut-*.ts` 平铺文件已迁走并统一更名为 `aipddcut`），配套 `aipddcut` 技能描述完整流程。原独立插件 `@aipdd/dsh-awbotdsh-vectcut` 已退役并入本插件（退役包名保持不变，供老 profile 识别）。

- 本插件的 MCP 桥接只注册 `aipdd_drama_*` 前缀，**不桥接 `aipddcut_*`**（如 `aipddcut_add_text`、`aipddcut_save_draft`），对外工具面与并入前一致。
- `drama_media(compose)` 只做本机 ffmpeg 直连合成或写 `compose.json` 清单；需要可继续编辑的草稿时，用 `drama_assets` 取本地绝对路径后交给 `aipddcut_*`。
- 草稿存储根在「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」（`settings.json` 的 `aipddcutDir`），留空即 `$DSH_HOME/awbotdsh-aipddcut`。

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
- AI 剪映自动化：尚未在未安装剪映/CapCut 的机器上做完整实机验收（验收步骤见 [docs/aipddcut-automation-environment.md](docs/aipddcut-automation-environment.md)）；Linux 不支持拉起编辑器。剪映风格首页、剪辑界面、模板库 / 预设库子页与草稿软删除 / 恢复 / 彻底删除、从草稿打开、导出弹窗的验证来自面板 / 后端单测（vitest：如 `jianying-panel`、`jianying-editor-panel`、`jianying-editor-integration`、`jianying-export`、`jianying-inspector`、`jianying-editops`、`aipddcut-library` 等）以及一次临时的 Playwright 浏览器验证脚本（脚本未入库）；真实剪映/CapCut 安装与实机验收仍需人工完成。
- AI 剪映自动化 · 导出真实渲染：真实 MP4 / WAV 渲染依赖本机 ffmpeg，目前只在无 ffmpeg 环境下验证了 FCPXML 真实文件输出与参数 / 纯函数 / 服务 / 路由单测（vitest：`jianying-editor-render`、`jianying-export-render-service`、`jianying-backend-edge` 等），MP4 / WAV 渲染参数尚未在装有 ffmpeg 的机器上做端到端实测。
- AI 剪映自动化 · 分离音频 / 人声分离：分离音频与人声分离依赖本机 ffmpeg / ffprobe（`FFMPEG_PATH`）。人声分离在无专用分离引擎（`demucs` / `spleeter` / `uvr` 等）时使用 ffmpeg `pan` 的中置 / 侧向声道提取近似，只对立体声素材可用（单声道会报错提示），人声居中、伴奏偏两侧的素材效果较好，不等同于基于模型的音源分离；后续如需更高质量，可在此同时接入专用分离引擎。相关测试见 `tests/editor-audio-separate.host.spec.ts`、`tests/editor-core.host.spec.ts` 与 `tests/jianying-audio-separate.client.spec.ts`。
- 白模 / 3D：首页「3D」进入 3D 基础设施工作台，白模视频在画布「白模素材」节点导入、预览和删除；不做 3D 场景渲染。
- 3D 服装设计：内置版型 / 试衣 / 模拟 / 导出已由单元测试覆盖（`garment-engine.host.spec.ts`、`garment-scene.client.spec.ts`、`garment-service.host.spec.ts`）；WebGL 离屏渲染与 WebCodecs 视频编码取决于运行环境的浏览器能力，在无 WebGL（如 jsdom）时给出可操作错误；未在真实桌面客户端的 GPU 环境做端到端人工验收。
- 图片生成 3D：通过 DSH 模型网关的「3D 模型」分类调用，单测用假网关验证（`model3d.host.spec.ts`）；真实 3D 生成模型（如 Hy3D）的调用依赖用户在「设置 → 模型 → 各分类默认模型 → 3D 模型」配置可用模型，是否支持 3D 输出由所选模型决定。

## 边界

- 核心影视链路纯 Node，不依赖 Python；ComfyUI 面板作为内置可选工作台，未启动 ComfyUI 时不影响影视主链；ffmpeg 用于本地成片，随包 Chromium 用于白板/讲解/动效渲染。工具箱与 Agent 工具都不再引用任何外部源码目录或 Python 后端。
- 文本模型调用消耗宿主模型额度；图片 / 视频 / 语音消耗 AIPDD 额度；执行 `drama_run(through=media|final)` 前先向用户确认。
- 删除项目会等待该项目任务取消并落为 `cancelled` 后再删除本地产物，必须显式确认。
- 插件卸载会取消并等待在途任务，关闭本插件启动的 MCP / 后端子进程，并撤回工具、路由、Skill 与 Client 槽位注册。
- 旧 TOS 通道只用于需要公网 URL 的场景；默认返回预签名 URL，桶无需公开读。使用自定义域名时再填「公有访问基础 URL」。
- 内置画布是核心主链复刻；要做到与当前 AIPDD 画布 100% 一致，使用设置页的「原样画布」地址嵌入当前系统。
