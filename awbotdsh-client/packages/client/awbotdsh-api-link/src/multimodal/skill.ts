export const AIPDD_SKILL_NAME = 'aipdd-multimodal'

export const AIPDD_SKILL_DESCRIPTION = 'AIPDD 多模态与算力工具箱：AIPDD 文本/生图/改图/生视频/TTS/ASR/嵌入/决策，火山 AI MediaKit 全量 98 个媒体处理端点，方舟 Seedance/Seedream，以及本系统算力广场与 NewAPI 两套 OpenAI 兼容算力。包含选型、密钥、上传、异步任务与产物回收规则。'

export const AIPDD_SKILL_CONTENT = String.raw`# AIPDD 多模态工具箱

## 先做什么

1. 文本、生图、生视频、TTS、ASR、嵌入、决策：先调用 aipdd_capabilities，确认 AIPDD_API_KEY 可用并查看按 kind 分组的模型。
2. 视频/音频/图片的编辑、修复、切片、抠图、转码、理解：先调用 volc_mediakit_capabilities，再用 volc_mediakit_catalog 搜索具体端点。
3. 本系统算力广场：先调用 compute_sources，看到 source=plaza 已配置再用 compute_models 选模型。这是本系统平台统一上架、按积分计费的算力，优先于 NewAPI。
4. NewAPI 算力：先调用 compute_sources，看到 source=newapi 已配置再用 compute_models。自建 NewAPI 只作为补充算力源。
5. Seedance 视频或 Seedream 图片：先调用 volc_ark_capabilities，确认 ARK_API_KEY 可用。
6. 不要凭猜测拼端点或参数。目录条目的 summary 是官方文档摘要，docUrl 是字段依据。

## 五套密钥 / 凭据，不可混用

| 能力 | 环境变量或来源 | 适用工具 |
| --- | --- | --- |
| AIPDD 网关 | AIPDD_API_KEY | aipdd_* 全部工具 |
| 火山 AI MediaKit | 设置 → 模型 → 第三方模型提供商 →「火山引擎 AI MediaKit」的 API Key；也兼容 VOLCENGINE_MEDIAKIT_API_KEY / VOLCENGINE_API_KEY 环境变量 | volc_mediakit_*、volc_video_enhance*、volc_mediakit_call、命名媒体工具、volc_maas_proxy、volc_doubao_* |
| 火山方舟 ARK | ARK_API_KEY 或 VOLCENGINE_ARK_API_KEY | volc_seedance_generate、volc_seedream_generate、volc_ark_video_task |
| 本系统算力广场 | 自动读 AWBotDSH 平台登录与 model.json 的 lk_/ek_；也可设 AWBOTDSH_PLATFORM_BASE_URL + AWBOTDSH_PLATFORM_KEY | compute_sources / compute_models / compute_*，source=plaza |
| NewAPI 算力 | NEWAPI_BASE_URL + NEWAPI_API_KEY（兼容 NEWAPI_KEY / NEW_API_KEY） | compute_sources / compute_models / compute_*，source=newapi |

MediaKit Key 不能调用 Seedance/Seedream；ARK Key 也不能调用 MediaKit 端点；AIPDD sk- 不能当算力广场 ek_/lk_ 使用。缺少密钥时直接告诉用户要配置哪一个，不要改成另一套接口硬试。

## 本系统算力广场（最重要）

算力广场就是本系统「模型广场」的 OpenAI 兼容 '/v1/*'，按积分计费，有平台折扣。插件会自动读取 'awbotdsh-link' 已登录的平台地址与模型授权：

- 若授权是站内 LocalAPI（lk_），用平台站点 '/v1' 调用，不依赖 localhost。
- 若已签发 ek_，可用 AWBOTDSH_PLATFORM_KEY 或 AWBOTDSH_PLATFORM_BASE_URL 覆盖。
- 平台 '/v1/models' 会返回模型 ID、endpoints、billing_unit、discount_rate；先按 endpoints 判断能不能走目标接口。
- 对话走 compute_chat；图片走 compute_image_generate / compute_image_edit；语音走 compute_audio_speech；转写走 compute_transcribe；向量走 compute_embeddings；视频走 compute_video_generate；其他端点用 compute_request。
- 算力广场的模型可能只开放部分 endpoints，调用前以 compute_models 返回的 endpoints 为准。

## NewAPI 算力

NewAPI 是自建 OpenAI 兼容聚合网关，接口与算力广场同形：'/v1/models'、'/v1/chat/completions'、'/v1/images/generations'、'/v1/images/edits'、'/v1/embeddings'、'/v1/audio/*'、'/v1/videos'、'/v1/rerank'、'/v1/systemone'。

- Base 填 OpenAI 兼容根地址：'https://host/v1'，或只填 'https://host' 时自动补 '/v1'。
- 先 compute_sources 看 source=newapi 是否已配置；再 compute_models 搜模型。
- 其余统一走 compute_chat / compute_image_* / compute_audio_* / compute_transcribe / compute_embeddings / compute_video_generate / compute_request。
- 不要把 NewAPI 和算力广场混为一套：source=plaza 扣本系统积分，source=newapi 走 NewAPI 自己的额度。

## 选择工具

### AIPDD 原生接口

- aipdd_chat：文本对话、写作、摘要、分类、媒体结果后处理，POST /chat/completions。
- aipdd_image_generate：文生图，POST /images/generations（同步返回 data[].url；异步模型返回 task 对象，waitMs 默认 120000 自动轮询，0 只提交）。异步任务按 id 查询 GET /images/generations/{id}。
- aipdd_image_edit：图生图、局部重绘、参考图改图，POST /images/edits（multipart 传本机图片）；异步任务按 id 查询 GET /images/edits/{id}（与生成任务不是同一路径）。
- aipdd_video_generate：文生视频，POST /videos（异步；waitMs 默认 180000 轮询 GET /videos/{id}，0 只提交，返回 taskId）。
- aipdd_audio_speech：TTS 配音，POST /audio/speech（同步；input 1–100 字符、voice 必填、固定返回 wav 单声道 24kHz；超过 100 字改用 aipdd_speech_job）。
- aipdd_transcribe：ASR 转写与字幕初稿，POST /audio/transcriptions（普通转写模型同步返回 text；共享算力 funasr-c 返回 202 任务 id，会自动轮询 GET /audio/transcriptions/{id}）。
- aipdd_embeddings：文本向量，POST /embeddings，最多 64 条。
- aipdd_systemone：决策/判定/路由，POST /systemone。
- aipdd_task_status：按 id 查 AIPDD 异步任务——kind=image 查 GET /images/generations/{taskId}，kind=image-edit 查 GET /images/edits/{taskId}，kind=video 查 GET /videos/{taskId}，kind=transcription 查 GET /audio/transcriptions/{taskId}（异步转写如 funasr-c）。
- aipdd_balance：查 Key 额度与账户余额，GET /balance（返回 data.key 与 data.account，金额为 {currency, amount} 对象，CNY 十进制字符串，不限额 Key 的 remaining 为 null）。
- aipdd_logs：查调用日志 GET /logs 与单次调用详情 GET /logs/{id}（传 id）。超时/5xx 后核实上游是否已生成时用。
- aipdd_video_list：分页查 /videos 视频任务历史 GET /videos。
- aipdd_speech_voices：查 IndexTTS 2.5 预设音色 GET /audio/speech/voices。
- aipdd_speech_job：异步语音合成任务，POST /audio/speech/jobs（action=create，必带 Idempotency-Key）与 GET /audio/speech/jobs/{id}（action=query）；input 1–2000 字。

### MediaKit 常用命名工具

- 擦字幕：成片交付用 volc_erase_subtitle_pro；快速预览用 volc_erase_subtitle。
- 提字幕：画面硬字幕用 volc_video_ocr_subtitle；语音转字幕用 volc_doubao_asr 或 aipdd_transcribe。
- 切分：镜头边界用 volc_segment_scenes；按语义主题用 volc_semantic_segment / volc_semantic_segment_pro。
- 找爆点：影视用 volc_highlights_microdrama；影视拆条用 volc_highlights_movie。
- 抠像：绿幕用 volc_matte_greenscreen；实景人物用 volc_matte_portrait。
- 剧情：结构分析用 volc_analyze_storyline；还原剧本用 volc_drama_script；生成横版/竖版解说用 volc_drama_recap / volc_drama_recap_vertical。
- 增强：常规修复用 volc_video_enhance；需要生成补细节用 volc_video_enhance_generative；极智超清用 volc_martencode_video。
- 人物：换口型用 volc_lip_sync；动作数据用 volc_deep_motion_capture。
- 去杂物：自动/手动擦物体用 volc_smart_erase。

### MediaKit 其余端点

目录有 98 个端点，命名工具只覆盖高频项。其他端点统一走 volc_mediakit_call：

1. volc_mediakit_catalog 用中文关键词搜索，例如“图像压缩”“音频混音”“人脸打码”“视频横转竖”“AIGC 元数据”。
2. 取返回条目的 slug、summary、mediaArg、docUrl。
3. 调 volc_mediakit_call：endpoint=slug；按 mediaArg 传 video/audio/image；端点专有字段放 options，字段名与官方文档一致。
4. 返回 taskId 后用 volc_mediakit_task 查询；用户撤回时用 volc_mediakit_cancel。

### 方舟 Seedance / Seedream

- volc_seedance_generate：文生视频、首尾帧、多参考图、参考视频/音频、编辑、延长。
- volc_seedream_generate：文生图、公网参考图生图。
- volc_ark_video_task：查 Seedance 任务。
- 参考素材必须是公网 http(s) URL 或 asset:// 素材地址，不接受本机路径。用户只给本机文件时，先说明方舟直连的限制；需要先传到可公网访问的位置，或改用 AIPDD 的图片/视频工具。

### 本系统算力广场 / NewAPI

- compute_sources：看 plaza 和 newapi 是否配置、Base URL、模型数量。先调这个。
- compute_models：按算力源列出模型，支持关键词和能力过滤；广场模型带 endpoints。
- compute_chat：文本对话。
- compute_image_generate / compute_image_edit：生图与改图。
- compute_audio_speech / compute_transcribe：TTS 与 ASR。
- compute_embeddings：向量。
- compute_video_generate：视频生成与任务轮询。
- compute_request：直调任意 OpenAI 兼容端点，用于重排、审核、任务查询和未封装接口。

## 媒体输入

- 命名工具和 volc_mediakit_call 的 video/audio/image 都接受本机绝对路径或 http(s)/mediakit://、vod://、tos:// 地址。
- 本机路径会自动上传并换成 MediaKit 引用，不需要先调用 volc_mediakit_upload。
- 一个端点需要多段素材时，把额外素材写进 options 的官方字段，不要把多个路径塞进同一个参数。
- 图像编辑（aipdd_image_edit）：官方 multipart 只接收一个 image 文件（images 里传一张本机绝对路径，可另传 maskPath）；多张参考图用 imageUrls 传公网 HTTPS 地址数组（JSON images 字段），两者不能混用。

## 异步任务

- AIPDD 图片/视频/语音/转写任务的查询路径各不相同：文生图 GET /images/generations/{id}、图片编辑 GET /images/edits/{id}、视频 GET /videos/{id}、异步语音 GET /audio/speech/jobs/{id}、异步转写 GET /audio/transcriptions/{id}。拿到 taskId 后用 aipdd_task_status（kind=image/image-edit/video/transcription）或 aipdd_speech_job（action=query）查询。
- aipdd_image_generate / aipdd_image_edit 的 waitMs 默认 120000，aipdd_video_generate 默认 180000；传 0 只提交并返回 taskId，之后再按 id 查询。
- 所有 MediaKit 与 Seedance 提交默认 waitMs=0，只返回 taskId，不阻塞。
- 需要当场拿结果时传 waitMs：短视频增强 300000-600000，切片/分析 600000，生成视频 300000 左右。
- 已有 taskId 时用 aipdd_task_status、aipdd_speech_job、volc_mediakit_task 或 volc_ark_video_task 继续查，不要重复提交。
- 汇报时区分“已提交”“处理中”“已完成”；只有拿到 mediaUrl/videoUrl/url/images 才能说产物可用。

## 结果口径

- AIPDD 生图/改图返回 images[].url 或 images[].path；TTS 返回 path 或 url；ASR 返回 text 或 response。
- MediaKit 任务完成后返回 taskId、status、mediaUrl/videoUrl，复杂结果在 response 或 result。
- 不要把 taskId 当成成品地址；不要把“已提交”说成“已生成”。
- 产物是临时链接时，提醒用户及时下载或转存。

## 自愈与重试

- 模型目录、任务查询等只读请求遇到网络抖动、408、425、429、500、502、503、504 时，最多自动重试 2 次，并遵守 Retry-After（上限 2 秒）。
- 生成类 POST 只在明确收到 429 时自动重试；5xx 或网络中断不重复提交，避免重复生成与重复计费。
- 400、401、403、402、404、422 等错误不自动重试，按「错误处理」先修正配置、权限、余额或参数。
- 已有 taskId 时只重试查询，不重新提交任务；自动重试仍失败时，错误信息会带上已重试次数。

## 错误处理

- 缺少 AIPDD_API_KEY：提示用户到「基础设置 → API 聚合设置」填写（或 设置 → 模型 → AIPDD），并可用 aipdd_capabilities 复验。
- 缺少 MediaKit 凭据：提示用户到「设置 → 模型 → 第三方模型提供商」添加「火山引擎 AI MediaKit」并填写 API Key（旧环境变量 VOLCENGINE_MEDIAKIT_API_KEY / VOLCENGINE_API_KEY 仍然有效），再跑 volc_mediakit_capabilities。
- 缺少 ARK_API_KEY：提示 Seedance/Seedream 需要方舟 Key，不能用 MediaKit Key 代替。
- 算力广场未配置：提示先在 AWBotDSH 登录并配对平台账号；或到「API Key 管理」签发 ek_，并设置 AWBOTDSH_PLATFORM_KEY。
- 算力广场只有 sk-：说明 AIPDD Key 不是广场 Key，广场需要 ek_ 或 LocalAPI 的 lk_；AIPDD 请走 aipdd_* 工具。
- NewAPI 未配置：提示设置 NEWAPI_BASE_URL 与 NEWAPI_API_KEY，Base 可填网关根地址或已带 /v1 的地址。
- 401/403：密钥无效或无该模型权限，不要反复重试同一请求。
- 402：AIPDD 是账户可用资金或 Key 额度不足（本系统算力广场是积分不足），不要换另一套接口偷偷重试，直接告诉用户充值、调整限额或换模型。
- 端点未知：回到 volc_mediakit_catalog 搜索，不要猜 slug。
- 参数报错：打开条目 docUrl 核对字段；options 原样透传，工具不会自动纠正官方字段名。
- 本机文件不存在或超过大小限制：先确认路径与大小；图片编辑单图 10MB，ASR 100MB。
`
