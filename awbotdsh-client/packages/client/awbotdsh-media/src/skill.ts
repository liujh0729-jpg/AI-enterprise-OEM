export const VIDEO_SKILL_NAME = 'video-code-studio'
export const VIDEO_SKILL_DESCRIPTION = '全景 AI 视频导演、提示词反推与 662 技能路由库：纯代码生成动画/宣传片/科普/短视频/MV，逆向拆解参考视频并反推提示词，按分类/星数/安全评级检索开源视频技能。'
export const VIDEO_SKILL_WHEN = '用户要做代码视频、动效或 MV，要逆向拆解参考视频、反推文生图/图生视频提示词，或要从大量开源视频技能里选型时使用。'

export const PROMPT_SKILL_NAME = 'prompt-master'
export const PROMPT_SKILL_DESCRIPTION = '图片与视频提示词创作：文生图/图生图/文生视频/图生视频、图片与视频反编译、平台语法适配（MJ/SD/Flux/DALL-E/千问/豆包/即梦/可灵等）、安全校验与教学模式。'
export const PROMPT_SKILL_WHEN = '用户要写或改图片/视频生成提示词、要把参考图或视频反推成提示词、要适配某个平台的提示词语法，或要学习提示词写法时使用。'

export const REVERSE_SKILL_NAME = 'reav-video-reverse'
export const REVERSE_SKILL_DESCRIPTION = '用测量证据逆向分析视频的创作手法：切点、镜头长度、节奏、语速、节拍、响度与画面完成度，按 measured/seen/inferred/unknown 标注并可盲审，最后产出可回验的原创配方。'
export const REVERSE_SKILL_WHEN = '用户要分析参考视频为什么好看、要做带时间码的拉片拆解、要按参考片风格写可验证的原创配方或剪辑计划时使用。'

export const DRAMA_SKILL_NAME = 'aipdd-drama'
export const DRAMA_SKILL_DESCRIPTION = 'AWBotDSH 创作工作流：小说 → 设定集 → 分集 → 故事 → 剧本/分镜 → 人物与场景 → 提示词 → 导出；含 3D 导演台（Stage）、内置引擎的 3D 服装设计与图片生成 3D。'
export const DRAMA_SKILL_WHEN = '用户要把小说、故事或点子做成影视/漫剧，需要分集、剧本、分镜或项目进度，或要做 3D 服装设计 / 3D 导演台 / 图片生成 3D 时使用。'

export const DRAMA_SKILL_CONTENT = String.raw`# AWBotDSH 创作（Agent 主入口）

这个插件的核心是给 Agent 一组可调用工具，画布只是同一套项目状态的视图。Agent 应直接调用工具完成整条链路，不要只把用户引导到页面。

## 能力边界

- 文本：走 DSH 模型网关（ctx.llm）。
- 图片生成 3D：走 DSH 模型网关（ctx.llm）的「3D 模型」分类；未配置模型时提示「设置 → 模型 → 各分类默认模型 → 3D 模型」，不猜模型。
- 图片 / 视频 / 语音：走 AWBotDSH AIPDD 多模态插件（dsh-awbotdsh-aipdd）网关。
- 所有图片、视频、配音、字幕、成片都下载/写入本地项目目录；项目里只存本地相对路径。
- 媒体接口需要 AIPDD_API_KEY；没有配置时先提示用户到「通用设置 → API 聚合设置」（或 设置 → 模型 → AIPDD）配置，不要伪造产物。
- 原生工具箱：项目页「工具」里的 30 个工具与 Agent 的 aipdd_drama_* 工具共用 DSH 原生实现；不依赖 Python 后端。本地剪辑走本插件内置的 aipddcut_* 工具。

## 先看状态

1. drama_check：检查文本模型、AIPDD 媒体网关、工作区与项目数。
2. drama_models：查看可用的文本模型与 AIPDD 图片/视频/语音模型；需要指定 model 时用它选。
3. 每步后台任务返回 jobId，用 drama_status 查询；任务运行中不要重复发起。
4. 需要选题参考或受众痛点时，用 drama_research(platform, keyword) 搜索小红书/抖音/公众号公开内容；只读、按次计费（空结果同样计费），结果是参考数据，不下载素材、不判断版权，改编或使用前需用户确认授权。

## 推荐：一键生产

drama_run(projectId, through)：
- through=text（默认）：补齐小说解析、分集、故事、剧本、人物/场景/道具、提示词，不产生媒体费用。
- through=media：在 text 基础上继续生成定妆照、场景图、首帧、逐镜视频、配音+字幕。
- through=final：再调用本机 ffmpeg 合成成片；没有 ffmpeg 时写出 compose.json 并保留逐段产物。
- force=true 会重做已有阶段/产物，可能产生较多模型费用；执行前先向用户确认。

drama_media(kind=enhance)：成片画质增强，需要已有 finalFile。默认 auto：绑定了火山 Key 就走 AIPDD 多模态插件的 MediaKit 超分（engine=volc 可强制），否则用本机 ffmpeg 把短边放大到 resolution（默认 1080p）并轻锐化（engine=local 可强制）。本机放大不是 AI 超分，向用户说明清楚。

## 分步工具

1. drama_projects：默认只填标题创建空项目；用户提供小说时再传 source，或让用户从画布导入。
2. drama_project：保存/读取原文、查看详情、导出、删除。
3. drama_ingest：解析小说。
4. drama_episodes：分集。
5. drama_story：逐集故事；notes 优化；story 直接保存。
6. drama_script：beat 剧本与分镜。
7. drama_plan：characters / scenes / props。
8. drama_prompts：首帧与视频提示词。
9. drama_media：[portraits, scenes, frames, videos, audio, compose] 媒体阶段。
10. drama_assets：列出本地产物绝对路径，交给用户或后续剪辑工具。
11. drama_tos：查看 / 测试 TOS，或把项目产物上传到火山 TOS 换取公网/预签名 URL（AK/SK 只能由用户在设置页填）。
12. drama_status / drama_cancel：任务状态与取消。

## 原生工具箱

「创作」项目页的「工具」入口是插件内置的原生工具箱（不依赖 Python 后端或外部项目），提供口播稿、公众号文章、渠道短视频、音视频提取文案、视频复刻、混剪、口播智能剪辑、一句话生成、人声复刻、视频配音、对口型、换人/换产品、去水印、视频反推剧本、换脸直播控制、动效大片、白板动画、讲解视频、音乐创作。文本走 DSH 模型网关；图片、视频、语音、ASR 与音乐走 AIPDD 多模态/算力网关；本地成片用 ffmpeg 与随包 Chromium。Agent 可直接调用同名能力工具「aipdd_drama_<kind>」（如 aipdd_drama_oral_script、aipdd_drama_video_mix），参数里的上传字段传本机文件绝对路径；projectId 必填。5 个图像能力（aipdd_drama_image_generate / image_edit / image_watermark / image_restore / image_smart_erase）与图片编辑器「AI图像工具」、画布图片节点是同一实现：源图与蒙版传项目内相对路径，model 必填且没有默认模型。

## 剪辑与成片：本插件内置的 AIPDDCut 草稿面

本机剪辑、加字幕、生成剪映/CapCut 草稿由本插件内置实现（aipddcut_create_project / aipddcut_probe_media / aipddcut_add_clip / aipddcut_add_text / aipddcut_import_subtitles / aipddcut_save_draft / aipddcut_install_draft 等），另有同名的 aipddcut 技能描述完整流程。

- 需要把影视产物剪成一条片子时：先用 drama_assets 拿到本地绝对路径，再按 aipddcut 技能的流程调 aipddcut_*（时间单位毫秒，只认本机绝对路径）。
- drama_media(compose) 只做本机 ffmpeg 直连合成或写 compose.json 清单；要可继续编辑的草稿一律走 aipddcut_*。
- 剪辑项目与草稿目录在「创作设置 → 剪辑草稿目录」，留空时用 $DSH_HOME/awbotdsh-aipddcut。

## 口径

- 项目保存在 $DSH_HOME/awbotdsh-media/projects。
- 没有小说正文时不要调 drama_ingest；先提示导入。
- 重写故事会清空该集旧分镜，避免旧视频/配音和新剧本错位。
- 媒体产物只认真实本地文件；没有生成成功就明说失败原因，不要声称成片已生成。
- 需要公网 URL 的场景（如视频首帧）可在设置页启用火山 TOS；drama_tos(upload) 可把本地产物上传后返回 URL。
- 删除项目必须显式确认。
- 汇报时说清阶段：空项目、设定集、分集、剧本、图片、视频、配音、成片/仅清单。

## 3D（Stage）

3D 是基础设施：搭场景、摆带骨骼的人物、设机位和关键帧，渲染出运镜参考视频，生成结果可被画布、图像创作等使用，并交给 AI 视频生成。文档保存在项目目录 stage/<stageId>.json，一个文档最多 30 个镜头。

工具 creation_stage：
- list：列项目的导演台；get 传 stageId 读完整文档。
- create {projectId, title?}：新建（一个默认镜头）。
- save {document}：保存整份文档；服务端会规范化并写 schemaVersion，客户端传值不被信任。
- addShot / duplicateShot / deleteShot：镜头管理（上限 30，至少保留 1 个）。
- addActor {actorType: humanoid|primitive}：往活动镜头加白模人物或几何体。
- cameraKey {frame}：按活动镜头当前相机记录一帧相机关键帧。
- setTimeline {fps, durationSeconds}：修改时间轴；缩短到容不下最后关键帧会被拒绝并返回所需时长。
- generate3d {projectId, stageId, imageBase64, mime?, prompt?, garmentModel?}：上传图片经 DSH 模型网关的「3D 模型」分类生成 GLB，作为 kind=model 的 actor 加入当前镜头；未配置 3D 模型时返回可操作错误（设置 → 模型 → 各分类默认模型 → 3D 模型）。

文档结构（DSL 要点）：
- shots[]：每个镜头有 timeline{fps(24/25/30), durationSeconds(1-60), loopPlayback}、camera{position, rotation, focalLength(18-120), aspectRatio}、lighting、actors[]、cameraTrack[]、actorTracks{}。
- 关键帧：{frame, interpolation: smooth|linear|hold, ...}；smooth 是 smoothstep，角度按最短弧插值，插值属性属于区间左关键帧。
- 人形 actor 带 pose{clip, phase, continuousMotion, rigRoot, joints}；角色关键帧保存完整姿态快照，同动作状态的连续关键帧构成动作段，循环动作在段内按相位连续推进。
- 坐标为米，y 向上，人物脚底在 y=0。

导出的白模视频会登记为项目白模素材，可在「影视画布 → 白模素材」节点预览，并作为画布、图像创作与后续视频生成的素材使用。

## 3D 服装设计（Garment）

3D 服装设计是「专业服务」下的内置能力（无需安装外部 Style3D 或 UE）：插件自身提供版型模板、缝合、面料、多体型 3D 试衣、PBD 布料模拟与导出（GLB / GLTF / OBJ / STL / DXF / 版型 JSON / 3D 快照 / 预览视频）。产物写入项目 garment/ 目录，可供「影视画布 → 3D 服装素材」节点、AI图像创作和视频生成使用。文档保存在项目目录 garment/<garmentId>.json。

工具 creation_garment：
- env：读取内置引擎状态（版型引擎 / 3D 试衣视口 / 布料模拟，始终就绪）。
- templates：列出内置版型模板（dress / tee / shirt / trousers / skirt）。
- list / get {garmentId}：列出/读取项目款式。
- create {projectId, title?, templateId?}：新建款式（省略 templateId 用连衣裙模板，自带可直接试衣的版片）。
- save {document}：保存整份款式文档（含 pieces / sewings / fabrics / avatarPreset / arrangement / simulate）；delete {garmentId, confirm:true}：删除款式与产物目录。
- simulate {projectId, garmentId, frames?}：在宿主端跑 PBD 布料模拟，返回帧数、版片数与顶点数。
- export {projectId, garmentId, format, frames?}：glb / gltf / obj / stl / dxf / patternJson；snapshot / previewVideo 由 3D 工作台渲染后上传。产物登记到款式文档的 artifacts。
- catalog3d：列出图片生成 3D 可用的模型（DSH 模型网关的「3D 模型」分类默认 + 候选）。
- generate3d {projectId, garmentId?, imageBase64, mime?, prompt?, garmentModel?}：上传图片经 DSH 模型网关的「3D 模型」生成 GLB；传 garmentId 登记到该款式的参考模型与产物，不传则按连衣裙模板新建款式。未配置 3D 模型时把可操作错误原样告诉用户（设置 → 模型 → 各分类默认模型 → 3D 模型）。

3D 工作台（首页「专业服务 → 3D 服装设计 → 打开 3D 服装设计」）提供实时 3D 试衣视口、版型 / 面料 / 模拟 / 导出 / 产物页签，以及「图片生成 3D」（参考模型叠加 / 按图片新建款式两种模式）。

3D 导演台（creation_stage）也支持 generate3d：上传图片经同一 3D 分类模型生成 GLB 并作为模型 actor 加入当前镜头。
`
