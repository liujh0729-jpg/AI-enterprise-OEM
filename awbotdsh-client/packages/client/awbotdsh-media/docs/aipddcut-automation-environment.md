# AI 剪映自动化：环境支持清单（M1 纯本地）

本文件是「创作 → AI 剪映自动化」卡片的环境交接说明（插件总览见 [`../README.md`](../README.md)）。代码已按“缺少环境时降级、不阻断草稿生成”实现；下面标为「需要环境支持」的项目留给后续 agent 处理，本插件不安装、不修改系统环境。

## 一、当前实现依赖（缺省时的行为）

| 依赖 | 用途 | 缺少时 |
| --- | --- | --- |
| AWBotDSH 文本模型 | 生成分镜 JSON | 直接报错，提示到「设置 → 模型」绑定文本模型 |
| 可选：修复/重写模型（`repairSelection`） | 分镜自检修复、单段重写 | 回落到主文本模型 |
| 可选：视觉模型（`visionSelection`） | 看图理解素材、预览回看自评 | 跳过这两步，规划与成片不受影响 |
| 剪映专业版 / CapCut | 草稿安装目标 | 草稿仍保存到 `aipddcutDir`，安装报错并原样返回 `installError` |
| `ffmpeg`（PATH 中或 `FFMPEG_PATH`） | 预览视频渲染、真实导出渲染（MP4 / WAV） | 跳过预览并写入任务日志，草稿不受影响；导出真实渲染会报错并提示安装 FFmpeg，草稿与 FCPXML 导出不受影响 |
| `ffprobe` | 现有 `aipddcut_*` 工具探测媒体；导出真实渲染前探测片段是否有音视频流 | 现有工具自行报错；自动化卡片会在规划阶段给出素材读取警告；无法探测的片段被跳过并记入 `rendered.warnings` |

取消与中断：

- 自动化以宿主后台任务（`ctx.jobs`）运行，「任务」页签的「取消」会停止该 job。
- 专用接口 `POST /api/drama/aipddcut/automation/cancel`（body `{ id }`）会同时校验 job 与记录状态，并把自动化记录置为 `cancelled`；无关联 job、job 已结束或记录已结束都会返回明确错误。
- 运行中的自动化记录（`status=running`）在旧版工作台渲染里给出「刷新状态」与「取消任务」按钮，取消请用该按钮、任务页签或上述接口。

## 二、需要环境支持（不在本插件内改）

1. **ffmpeg / ffprobe**
   - 要求：可执行文件在宿主的 `PATH` 中，支持 `libx264`（无 `libx264` 时自动退回 `mpeg4`）。
   - 验证：`ffmpeg -version`、`ffprobe -version` 均返回 0。
   - 不做：不自动下载、不写入系统 PATH、不内置二进制。
   - 可选路径覆盖：环境变量 `FFMPEG_PATH` 指定 ffmpeg 可执行文件（`src/tools/aipddcut/process.ts` 的 `ffmpegCommand()`）；未设置时用 `PATH` 里的 `ffmpeg`，ffprobe 优先取与 ffmpeg 同目录的可执行文件。

2. **剪映专业版 / CapCut 安装**
   - macOS 探测顺序：`/Applications/JianyingPro.app`、`/Applications/剪映专业版.app`、`/Applications/VideoFusion-macOS.app`、`~/Applications/*`；CapCut 对应 `CapCut.app`。
   - Windows 探测顺序：`%ProgramFiles%\JianyingPro\JianyingPro.exe`、`%ProgramFiles(x86)%\JianyingPro\JianyingPro.exe`、`D:\JianyingPro\JianyingPro.exe`、`D:\JianyingPro_high\JianyingPro.exe`；CapCut 对应 `CapCut.exe`。
   - 环境变量覆盖（任一存在即可）：
     - 剪映：`JIANYING_PATH` / `JIANYING_EXE`
     - CapCut：`CAPCUT_EXE` / `CAPCUT_PATH`
   - 启动只支持 macOS（`open <App>.app`）与 Windows（`spawn` 可执行文件）；Linux 会明确报错。
   - 不做：不安装编辑器、不激活窗口前台（Windows 置前属于后续增强）。

3. **草稿目录**
   - 复用现有 `editorTargets()`：macOS 剪映容器目录、CapCut 默认目录；Windows `%LOCALAPPDATA%` 下对应目录。
   - 编辑器至少启动过一次才会创建草稿目录。
   - 尚未实现：读取剪映 `.scm/config.json` 的 `currentCustomDraftPath`（AIPDDCut 桌面端有该逻辑）；自定义草稿位置目前请用「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」作为输出目录，再手动导入。

4. **随包模板资产（打包安装后的客户端）**
   - 草稿模板随包分发在包根 `assets/templates/`：`template_jianying_10_2`（剪映专业版 10.2，`draft_content.json`）、`template_jianying`（剪映旧版，`draft_info.json`）、`template`（CapCut 旧版，`draft_info.json`）。
   - 解析：`src/tools/aipddcut/draft.ts` 的 `templateRoot(profile)` 调用 `src/package-root.ts` 的 `packageResource(['assets', 'templates', PROFILE_INFO[profile].templateDir])`，从 `import.meta.url` 所在目录逐级向上探测真实存在的路径。源码态模块在 `src/tools/aipddcut/draft.ts`（需要 `../../../assets/...`），打包态在 `lib/index.js`（需要 `../assets/...`），两处都能找到 `<pkg>/assets/templates/<dir>/`；打包安装后 `<pkg>` 为 `app.asar` 内的 `dsh/node_modules/@aipdd/dsh-awbotdsh-media/`。找不到时抛出的错误列出全部尝试过的路径。
   - 复制：保存草稿时把模板目录递归复制到草稿目录。Electron 的 asar 虚拟文件系统不支持 `fs.promises.cp` / `fs.cpSync` 读取目录（会报 `ENOENT, ... not found in ...app.asar`），因此 `draft.ts` 用 `readdir(withFileTypes) + copyFile + mkdir` 逐文件复制（`copyTree`），真实磁盘与 asar 内路径都可用。
   - 同类随包资产：`src/index.ts`（`skill-assets/<folder>/SKILL.md`、`skill-assets/` 资源目录、`assets/comfyui/`）与 `src/toolbox/prompt-assist.ts`（`skill-assets/prompt-master/references/`）同样经 `packageRoot()` 定位，避免源码态与 `lib/index.js` 打包态相对层数不同导致的路径错误。
   - 验证：`tests/aipddcut-template-assets.host.spec.ts` 覆盖源码态 `loadTemplateContent('jianying_pro_10')`、模拟 `<pkg>/lib/index.js` 布局的包根解析、缺失资源报错与提示词助手规则读取；`scripts/smoke.mjs` 启动构建后的 `lib/index.js`。

5. **磁盘与权限**
   - 预览输出在 `$DSH_HOME/awbotdsh-media/aipddcut-automation/<id>/preview.mp4`。
   - 1080×1920、30 秒预览通常为几十 MB；长素材请预留磁盘。
   - macOS `open` 与 Windows `spawn` 不需要管理员权限。
   - 剪辑界面真实导出渲染的成品在 `<剪辑根>/editor/exports/<documentId>/<文件名>.<扩展名>`（`editorRoot()` 默认 `$DSH_HOME/awbotdsh-aipddcut/editor`，导出目录由 `src/tools/aipddcut/editor-render.ts` 的 `editorExportRoot` 给出），通过 `GET /api/drama/aipddcut/editor/export?documentId=...&file=...` 下载；MP4 / WAV 渲染同样需要本机 `ffmpeg`（优先 `FFMPEG_PATH`，否则 PATH 中的 `ffmpeg`；ffprobe 优先取 ffmpeg 同目录），FCPXML 为纯文本工程不需要 ffmpeg。成品目录不会自动清理，长素材请预留磁盘。
   - 剪辑文档本身保存在 `<剪辑根>/editor/<documentId>.json`（`src/tools/aipddcut/editor-persist.ts` 的 `editorRoot()` / `saveEditorDocument`），面板通过 `POST /api/drama/aipddcut/editor` 的 `list` / `get` / `create` / `save` / `fromDraft` / `export` 等 action 读写。接口清单：
     - `GET /api/drama/aipddcut/editor/media?path=<本机绝对路径>`（`AipddCutService.aipddcutEditorLocalMedia`）：剪辑界面预览本地媒体文件。只接受媒体扩展名（mp4 / mov / m4v / webm / mkv / avi / flv / mp3 / wav / m4a / aac / flac / ogg / opus / jpg / jpeg / png / webp / gif / bmp / avif）的绝对路径，非法、缺失或不存在返回 404 `{ error: '媒体文件不存在' }`；内部调用 `serveStoredFile`，缓存 `private, max-age=60`。
     - `POST /api/drama/aipddcut/editor`（`AipddCutService.aipddcutEditorAction`）的 `export` 分支：先保存 / 导出并安装剪映草稿（`exportEditorDraft`）；当 `format` 为 `mp4` / `wav` / `fcpxml` 时再调用 `src/tools/aipddcut/editor-render.ts` 的 `renderEditorDocument` 做真实文件渲染，返回值除草稿结果外含 `rendered: { format, file, width, height, durationUs, warnings }`。
     - `GET /api/drama/aipddcut/editor/export?documentId=...&file=...`（`AipddCutService.aipddcutEditorExportFile`）：下载导出的成品文件，`documentId` 走 `safeEditorId` 白名单、`file` 只允许导出目录下的单层文件名，非法或不存在返回 404 `{ error: '导出文件不存在' }`。
     - 以上 `/api/drama/*` 路由统一在 `src/api/http.ts` 的 `mount()` 里挂载，要求 `auth: 'required'` 且 `guardOwner` 仅放行宿主所有者（非所有者 403 `{ error: '仅宿主所有者可访问「创作」' }`）。
     - 剪辑界面导入弹窗上传文件走 `POST /api/drama/tools/upload?projectId=__tools__`（`src/toolbox/assets.ts` 的 `saveUpload`，返回含 `absolutePath` 的结果），粘贴的本机绝对路径直接经 `addMediaPath` 加入时间线。

## 三、验收步骤

1. 设置文本模型：Harness「设置 → 模型」选择默认模型；剪辑草稿目录在「设置 → 创作 → AI 剪映自动化」里配置。
2. `ffmpeg -version` 可执行（需要预览时）。
3. 安装并启动一次剪映/CapCut，确认草稿目录存在。
4. 创作首页「AI 剪映自动化」卡片（首页「图像与音视频」第 4 张）：
   - 默认进入剪映风格首页（草稿管理），不再是模板库；剪辑草稿目录可在顶部「剪映自动化设置」子页、或「设置 → 创作 → AI 剪映自动化」里填写；
   - 侧栏「模板」进入模板子页（模板库 / 预设库 / 视频剪辑）；点「创建模板」进入创建表单，或点模板卡上的「使用模板」把提示词交给 AI Agent（宿主左侧对话新会话预填提示词）；
   - 创建表单里输入主题与 1-2 个本机绝对路径素材；
   - 生成分镜方案 → 生成草稿；
   - 预期：出现「已安装到 … 草稿目录」，可点「打开剪映」；开启预览时出现 `<video>`。
   - 剪辑界面：顶部「开始创作」或点击草稿卡片进入；左侧素材面板「媒体 → 导入」可上传本地文件或粘贴本机绝对路径；预览本地路径媒体走 `GET /api/drama/aipddcut/editor/media?path=...`。
5. 失败排查：
   - 没有文本模型：任务失败信息包含「尚未配置文本模型」。
   - 没有编辑器：`installError` 提示编辑器官网/路径；草稿目录仍已生成。
   - 没有 ffmpeg：任务完成且日志提示跳过预览。剪辑界面导出真实渲染时没有 ffmpeg：返回错误并提示安装 FFmpeg，草稿仍已安装。
   - 导出真实渲染验收（需装有 ffmpeg 的机器）：剪辑界面顶栏「导出」→ 选 MP4 / WAV / FCPXML → 确认；预期弹窗关闭后浏览器自动下载成品，成品同时落在 `<剪辑根>/editor/exports/<documentId>/`，接口 `GET /api/drama/aipddcut/editor/export?documentId=...&file=...` 可再次下载。
   - 本地媒体预览验收：在剪辑界面导入（上传或粘贴绝对路径）素材后，预览 `<video>` 的 src 为 `/api/drama/aipddcut/editor/media?path=...`；非媒体扩展名 / 相对路径 / 不存在的文件返回 404。

验证状态：预览跳过、取消与编辑器探测等路径已有宿主侧测试覆盖（`tests/aipddcut-automation.host.spec.ts`）；尚未在未安装剪映/CapCut 的机器上完成端到端实机验收。Linux 只支持保存草稿与安装，拉起编辑器会明确报错。导出真实渲染有 `tests/jianying-editor-render.host.spec.ts`（参数 / 纯函数 / FCPXML 真实文件输出）与 `tests/jianying-export-render-service.host.spec.ts`（服务层 `export` 分支、导出文件路径校验、`GET /api/drama/aipddcut/editor/export` 下载）等宿主侧单测覆盖；真实 MP4 / WAV 渲染依赖本机 ffmpeg，尚未在装有 ffmpeg 的机器上做端到端实测。

## 四、明确不做（M1 边界）

- 不生成图片/视频/语音（M2 再接 AIPDD）；剪辑界面导出时的真实渲染只在本机用 ffmpeg 合成/写出文件，不调用云端模型、不联网。
- 不做剪映 UI 自动化、内存注入或脚本注入。
- 不访问网络，不接收 URL 素材，只读本机绝对路径。
- 不自动安装 ffmpeg、编辑器或修改系统配置。

## 五、工作区布局（2026-12）

「AI 剪映自动化」现在是仿剪映专业版风格的整屏工作区：剪映风格首页（草稿管理）+ 剪辑界面；模板库、预设库收在「模板」子页（子标签「模板库 / 预设库 / 视频剪辑」）。旧的三个页签工作区（模板库默认 / 预设库 / 草稿库）只在 `panel/jianying.js` 缺失时由 `panel/app.js` 的 `renderAipddCutAi` 兜底。

- **剪映风格首页（草稿箱）**（`panel/jianying.js`）：左侧栏只有「草稿箱」「模板」两个导航项，不再有底部活动 banner（「寻找灵感大神 / 分享创意视频，领现金激励」）；主区只有「开始创作」渐变主按钮与草稿区（「草稿 (N)」、搜索、网格/列表视图、最近删除、草稿卡片及重命名/复制/安装/删除、恢复/彻底删除）；无剪映 logo、无四张快捷卡片，也无登录账户 / 100GB 云空间卡片、我的云空间、热门活动。顶部有「返回创作首页」按钮（回到创作插件的首页）、「AI Agent」按钮（`data-jy="ai-agent"`，文案 `jy.aiAgent`，点击调用 `DP.openAiSide('media-aipddcut', …)` 打开右侧 AI Agent 三栏）与「剪映自动化设置」，不再有教程、反馈、最小化/最大化/关闭按钮。草稿箱 / 模板 / 预设 / 剪映自动化设置子页共用顶栏，每页都能一键打开 AI Agent；独立浏览器里没有宿主时提示 `jy.aiNeedHost`。
- **剪映自动化设置子页**：点首页顶部「剪映自动化设置」或剪辑界面顶栏设置按钮进入（`nav='settings'`），可改剪辑草稿目录（`settings.json` 的 `aipddcutDir`，可直接输入路径，也可点「文件夹选择」按钮调用宿主原生目录选择器）与默认画幅并保存（`POST /api/drama/settings`）；「打开更多创作设置」进入统一设置页的「创作」分区并记住返回视图（统一设置页的「剪辑草稿目录」同样有「文件夹选择」按钮）。项目目录与素材同步在同一创作分区的「目录与同步」。剪映/CapCut 与 ffmpeg 的探测结果在生成结果里给出。
- **模板库**：12 个内置精选模板与用户自建模板（「我的」）在同一网格混排，可按 全部 / 精选 / 我的 与品类筛选；顶部「创建模板」进入创建表单。创建类型为口播模板（voiceover）/ 图文模板（storyboard）/ 混剪模板（montage）。精选模板卡片带 4 秒静音循环案例短片，短片已随包存放在 `assets/template-previews/<id>.mp4`，运行时由本地 `/api/drama/aipddcut/template/preview` 读取，**不访问外网**。
- **模板的使用与创建**：模板卡上的「使用模板」由 `panel/jianying.js` 在捕获阶段拦截，拼出中文提示词后经 `DP.askAi` 发送 `awbotdsh-media:ai-prompt`，宿主 `src/client/index.ts` 调用 `ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })` 在左侧对话新会话里预填提示词，由 AI Agent 调用 `aipddcut_*` / `aipddcut_*` 等 MCP 工具；无宿主时提示 `jy.aiNeedHost`。「创建模板」在模板子页只有一个（`vc-template-create` 被捕获监听接到 `jianying.js`，另有 `data-jy="create-template"` 兜底），点击进入创建表单（`#vcai-template-name` 等字段）。旧流程的创建 / 深度制作表单（主题/口播稿、本机素材、画幅、风格、时长 → 分镜方案 → 生成草稿 → 预览并安装到剪映/CapCut）由 `panel/app.js` 的 `vcRenderWorkbench` 实现，在 `mode` 为 `create` / `featured` / `custom` 时使用。
- **预设库**：内置 8 个文字预设（开场钩子、三点卖点、价格权益、片尾 CTA、对比测评、门店信息、教程步骤、剧情悬念）排在前面并标记「内置」，不可删除、不可改名，可直接 inspect/套用；用户自建预设在后面。新建入口是「从最近生成创建」，只列已完成（done）且带 projectId 的自动化记录，按该记录的项目提取占位符；预设库没有「从项目提取」下拉。
- **草稿管理**：草稿来自 `aipddcutDir/drafts`，扫描显示名称、封面、时长、画布、轨道/素材数、大小和更新时间；草稿卡片操作有重命名、复制、安装到剪映、删除（软删除进 `drafts/.trash/`），「最近删除」里可恢复或彻底删除；点击草稿会 `fromDraft` 读成剪辑文档进入剪辑界面。
- **剪辑界面**（`panel/editor.js` + `panel/editor-ui.js` + `panel/jianying-editor.css`）：顶栏（菜单▾、项目名、回到创作首页、设置、AI Agent 按钮（图标 + 文字）、导出、关闭；不含剪映 logo / 品牌名）；左侧素材面板 2 个页签（「媒体」含子导航「本地」「导入」、「模板」回模板库）；中部播放器（比例含自定义比例；「全屏」把播放器放大铺满剪辑界面；预览区内可拖动 / 缩放视频、图片、文字元素）；右侧属性面板（视频/图片：画面 / 音频 / 变速 / 调节；音频：基础 / 变速；文字：文本）；时间线（选择/切刀、撤销、重做、分割、删除、波纹删除、复制、定格、吸附、循环播放、AI Agent、缩放适应/缩小/滑杆/放大，以及标尺、标记、入出点、轨道头锁定/显隐/静音）。本软件为开源软件，所有功能免费可用，界面中不显示任何 VIP / 会员标记或徽标（音频翻译保留 AI 徽标）。完整细节见 [`../README.md`](../README.md)「AI 剪映自动化」章节。
- **导入与预览**：导入弹窗 `#dp-import-modal`（`openImportDialog`）支持选择本地文件上传到 `POST /api/drama/tools/upload?projectId=__tools__`（`saveUpload` 返回 `absolutePath`），或粘贴本机绝对路径（每行一个）；导入的素材先进入左侧素材列表（`state.importedMedia`，不直接加入时间线），点击素材卡片才经 `addMediaPath` 加入时间线，素材卡片也可拖到时间线（已有轨道按落点时间放入；类型不匹配或拖到轨道下方空白处时按素材类型新建轨道）。空态文案为「还没有导入的素材，点击导入添加」；预览 `<video>` 对本地绝对路径走 `GET /api/drama/aipddcut/editor/media?path=...`（`AipddCutService.aipddcutEditorLocalMedia`，仅媒体扩展名绝对路径）。输入类弹窗统一用 `DP.prompt`（`panel/core.js`），不再依赖 `window.prompt`；宿主 iframe 增加 `allow="fullscreen"` / `allowFullScreen`。

数据位置：

- 项目：`$DSH_HOME/awbotdsh-aipddcut/projects`
- 草稿：`$DSH_HOME/awbotdsh-aipddcut/drafts`（或「设置 → 创作 → AI 剪映自动化 → 剪辑草稿目录」）
- 我的模板：`$DSH_HOME/awbotdsh-aipddcut/templates/<id>/template.json`
- 预设：`$DSH_HOME/awbotdsh-aipddcut/presets/<presetId>/{preset.json,assets}`
- 自动化记录与预览：`$DSH_HOME/awbotdsh-media/aipddcut-automation`

## 六、Agent 调用边界

- 主题成片：`aipddcut_list_templates` → `aipddcut_plan_video` → `aipddcut_generate_draft`；后两者接受 `templateId`。
- 局部改写：`aipddcut_replan_segment`（传入已有 `plan`、`segmentIndex`、`instruction`）只重写目标段，其余段与素材分配保持不变；返回的新方案可再传给 `aipddcut_generate_draft` 的 `plan`。
- 分镜质量闭环：规划后先按提示词契约做机器校验（段数、单段时长、字幕长度与重复、空段、总时长偏差），有问题自动修复一轮；修复失败沿用首版并写警告。配置视觉模型时，规划前会看图理解素材、预览后会对成片截帧做审片自评，结果写进任务日志。
- 草稿库：`aipddcut_list_drafts`、`aipddcut_inspect_draft`、`aipddcut_rename_draft`、`aipddcut_duplicate_draft`、`aipddcut_delete_draft`、`aipddcut_install_library_draft`、`aipddcut_import_draft`。
- 预设库：`aipddcut_list_presets`、`aipddcut_inspect_preset`、`aipddcut_create_preset`（按 `projectId` 从已完成生成记录提取）、`aipddcut_apply_preset`、`aipddcut_rename_preset`、`aipddcut_delete_preset`；内置预设只读，删除/改名会直接报错。自建模板的增删改只走面板与 `POST /api/drama/aipddcut/templates`，不另开 Agent 工具。
- 删除草稿/预设不可恢复，Agent 必须先得到用户明确确认。
- 仍不访问网络、不做剪映 UI 自动化；预设与草稿都只在本机读写。

## 七、模板内容参考（AIPDDCut 安装包静态分析）

对 `AIPDDCut-Setup-latest-x64.exe`（Electron + NSIS 安装包）做过一次只读静态分析，用来对齐模板品类与文案风格。记录如下，供后续调模板时参考：

- 内置 manifest 数量：视频 72、图片 42、音频 35、数字人/网感字幕 14。
- 随包分发的字幕模板（caption templates）包括 `karaoke`、`word-highlight`、`popping-word`、`moving-pill`、`kit-*` 等。

用途与边界：

- 只作为品类划分与文案风格的参考，**没有复制**它的素材、字体、模板文件或 prompt 文本。
- 分析工具限制：REA 的深层 provider 不可用，改用便携 7-Zip 解包安装包的静态载荷后查看清单；**没有运行安装器**，也没有注入或反编译其运行时逻辑。
- 模板案例短片：视频模板清单的 `previewVideoUrl` 指向演示视频 CDN；已按品类下载并转码为 4 秒 360×640 静音预览，随包存放于 `assets/template-previews/`。运行时只读本地文件，不联网；替换案例素材时覆盖同名 mp4 即可。
- 因此本文档不对其运行行为、许可授权或素材版权做任何结论；需要商用素材时另行确认来源与许可。
