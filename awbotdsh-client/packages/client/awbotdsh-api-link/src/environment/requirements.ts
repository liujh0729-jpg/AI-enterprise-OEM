/**
 * 创作功能 → 环境要求矩阵。
 *
 * 环境检测项（`EnvCheckItem`）是平铺的；这里把检测项聚合成用户视角的功能要求，
 * 并写明每一项缺失时哪些功能降级或不可用。矩阵是代码常量，只有检测项 id
 * 与扫描器保持一致；缺失项不会被推断成“已安装”，未上报的检测项按 `info` 处理。
 */
import type {
  BilingualText, EnvCapability, EnvCapabilityGap, EnvCapabilityReport,
  EnvCapabilityState, EnvCapabilitySummary, EnvCheckItem, EnvRequirement,
} from './types.js'

function work(zh: string, en: string): BilingualText {
  return { zh, en }
}

function need(
  check: string,
  level: EnvRequirement['level'],
  purpose: BilingualText,
  impact: BilingualText,
): EnvRequirement {
  return { check, level, purpose, impact }
}

export const ENV_CAPABILITIES: readonly EnvCapability[] = [
  {
    id: 'drama-compose',
    title: work('影视主链合成', 'Film & TV main pipeline'),
    summary: work(
      '剧本到成片的合成、转码、抽帧与音频处理，依赖本机 FFmpeg/FFprobe 与磁盘空间。',
      'Compose, transcode, frame extraction and audio for the film pipeline; needs local FFmpeg/FFprobe and disk space.',
    ),
    requirements: [
      need('ffmpeg', 'required',
        work('视频合成、转码、抽帧与音频处理的执行器', 'Executor for compose, transcode, frame extraction and audio'),
        work('影视合成、MG 与音频处理全部不可用', 'Film compose, motion graphics and audio processing are unavailable')),
      need('ffmpeg-encoders', 'optional',
        work('H.264 编码器（libx264 优先）', 'H.264 encoder (libx264 preferred)'),
        work('缺少 libx264 时合成回退 mpeg4，画质与播放兼容性下降', 'Without libx264, compose falls back to mpeg4 with lower quality and playback compatibility')),
      need('ffprobe', 'required',
        work('读取时长、分辨率与码率', 'Read duration, resolution and bitrate'),
        work('素材校验、时长对齐与封面抽帧失败', 'Media validation, duration alignment and cover extraction fail')),
      need('disk', 'optional',
        work('输出成片、临时帧与模型产物', 'Output videos, temporary frames and model artifacts'),
        work('可用空间不足时导出与合成中断', 'Exports and compose abort when free space is insufficient')),
    ],
  },
  {
    id: 'jianying-automation',
    title: work('AI 剪映自动化', 'AI Jianying automation'),
    summary: work(
      'AI 生成脚本与字幕，写入剪映/CapCut 草稿并自动导出；需要文本模型、FFmpeg、草稿目录写入权限与客户端。',
      'AI writes scripts and subtitles into a Jianying/CapCut draft and exports it; needs a text model, FFmpeg, draft write access and the client.',
    ),
    requirements: [
      need('key-aipdd', 'required',
        work('文本模型（AIPDD / 平台模型渠道）驱动脚本与字幕', 'Text model (AIPDD / platform channels) drives scripts and subtitles'),
        work('AI 脚本与字幕无法生成，自动化退化为手动整理', 'AI scripts and subtitles cannot be generated; automation falls back to manual work')),
      need('ffmpeg', 'required',
        work('素材预处理与预览转码', 'Media preprocessing and preview transcoding'),
        work('素材无法预处理，草稿缺少裁剪后的片段', 'Media cannot be preprocessed; drafts lack trimmed clips')),
      need('ffprobe', 'required',
        work('读取素材时长与分辨率以对齐时间线', 'Read duration and resolution to align the timeline'),
        work('时间线与字幕无法对齐，导出成片错位', 'Timeline and subtitles cannot align; exports are out of sync')),
      need('aipddcut-editor', 'optional',
        work('定位剪映/CapCut 草稿目录', 'Locate the Jianying/CapCut draft directory'),
        work('无法自动定位草稿目录，需要在面板手动指定', 'The draft directory cannot be detected; specify it manually in the panel')),
      need('aipddcut-draft-writable', 'required',
        work('向剪映/CapCut 草稿目录写入草稿', 'Write drafts into the Jianying/CapCut draft directory'),
        work('草稿无法写入，自动化产物无法在剪映/CapCut 中打开', 'Drafts cannot be written, so automated output cannot open in Jianying/CapCut')),
      need('aipddcut-editor-app', 'optional',
        work('启动剪映/CapCut 客户端完成导出', 'Launch the Jianying/CapCut client to export'),
        work('无法自动启动客户端导出，需要手动打开草稿', 'The client cannot be launched automatically; open the draft manually')),
      need('disk', 'optional',
        work('草稿缓存与导出成片', 'Draft cache and exported videos'),
        work('空间不足时导出失败', 'Exports fail when free space is insufficient')),
    ],
  },
  {
    id: 'video-editor',
    title: work('视频剪辑', 'Video editor'),
    summary: work(
      '多轨剪辑、预览与导出剪映草稿；字幕识别、配音等 AI 步骤调用 AWBotDSH 模型，需要 FFmpeg、草稿写入权限与模型渠道。',
      'Multi-track editing, previewing and exporting Jianying drafts; AI steps (captions, voiceover) call AWBotDSH models and need FFmpeg, draft write access and model channels.',
    ),
    requirements: [
      need('ffmpeg', 'required',
        work('素材转码、预览渲染与字幕烧录', 'Transcode, preview rendering and caption burn-in'),
        work('预览与字幕烧录不可用，仍可编辑与保存草稿', 'Preview and caption burn-in are unavailable; editing and draft saving still work')),
      need('ffprobe', 'required',
        work('读取素材时长与分辨率', 'Read media duration and resolution'),
        work('素材信息缺失，时间线对齐与抽帧失败', 'Media facts are missing; timeline alignment and frame extraction fail')),
      need('key-aipdd', 'optional',
        work('字幕识别、口播润色、配音等 AI 步骤的模型渠道', 'Model channel for caption recognition, script polish and voiceover'),
        work('AI 步骤不可用，手动剪辑与草稿导出不受影响', 'AI steps are unavailable; manual editing and draft export still work')),
      need('memory', 'optional',
        work('实时预览与多轨合成占用内存', 'Live preview and multi-track compositing use memory'),
        work('大工程或高分辨率预览可能卡顿', 'Large projects or high-resolution previews may stutter')),
      need('aipddcut-draft-writable', 'required',
        work('导出剪映/CapCut 草稿供编辑器打开', 'Export a Jianying/CapCut draft to open in the editor'),
        work('只能保存在剪辑工作区内，无法在剪映中打开', 'Output stays in the editor workspace and cannot open in Jianying')),
      need('aipddcut-editor', 'optional',
        work('定位剪映/CapCut 草稿目录', 'Locate the Jianying/CapCut draft directory'),
        work('导出后需手动把草稿放进剪映草稿目录', 'After export, move the draft into the Jianying draft directory manually')),
      need('disk', 'optional',
        work('草稿、预览与导出的成片', 'Drafts, previews and exported videos'),
        work('空间不足时保存与导出中断', 'Saving and exporting abort when free space is insufficient')),
    ],
  },
  {
    id: 'image-editor',
    title: work('图片编辑器', 'Image editor'),
    summary: work(
      '本机图片编辑与 PSD/大图处理，不依赖任何外部程序，只受内存与磁盘影响。',
      'Local image editing and PSD/large-image processing; no external program, limited only by memory and disk.',
    ),
    requirements: [
      need('memory', 'optional',
        work('大图与 PSD 解码占用内存', 'Decoding large images and PSDs consumes memory'),
        work('处理大图/PSD 时可能内存不足或卡顿', 'Large images/PSDs may run out of memory or stutter')),
      need('disk', 'optional',
        work('图层缓存与导出图片', 'Layer cache and exported images'),
        work('空间不足时保存与导出失败', 'Saving and exporting fail when free space is insufficient')),
    ],
  },
  {
    id: 'media-gen',
    title: work('媒体生成 / 超清', 'Media generation & upscaling'),
    summary: work(
      'AIPDD 图片、视频、语音生成与超清/媒体处理；超清需要 MediaKit，需要公网参考媒体时还需要 TOS/OSS。',
      'AIPDD image, video and speech generation plus upscaling/media processing; upscaling needs MediaKit and public reference media needs TOS/OSS.',
    ),
    requirements: [
      need('key-aipdd', 'required',
        work('AIPDD 多模态生成凭据', 'AIPDD multimodal generation credential'),
        work('图片/视频/语音生成不可用', 'Image, video and speech generation are unavailable')),
      need('key-mediakit', 'optional',
        work('火山 MediaKit 超清与媒体处理（在「设置 → 模型 → 第三方模型提供商」添加「火山引擎 AI MediaKit」）', 'Volcengine MediaKit upscaling and media processing (add "Volcengine AI MediaKit" under Settings → Models → Third-party model provider)'),
        work('超清增强、擦字幕等 MediaKit 处理不可用', 'MediaKit processing such as upscaling and subtitle removal is unavailable')),
      need('key-tos', 'optional',
        work('需要公网可访问参考媒体时的对象存储', 'Object storage for publicly reachable reference media'),
        work('需要公网参考媒体的任务不可用（本机文件任务不受影响）', 'Tasks needing public reference media fail (local-file tasks are unaffected)')),
      need('disk', 'optional',
        work('生成产物落盘', 'Persist generated artifacts'),
        work('空间不足时生成结果保存失败', 'Generated results fail to save when free space is insufficient')),
    ],
  },
  {
    id: 'comfyui-workflow',
    title: work('ComfyUI 工作流', 'ComfyUI workflows'),
    summary: work(
      '调用本机 ComfyUI 执行图片/视频工作流；需要随包源码、Python 3.10+、PyTorch 与音视频处理依赖，安装桥接扩展还要求 custom_nodes 目录可写。',
      'Run image/video workflows on local ComfyUI; needs the bundled source, Python 3.10+, PyTorch and media tooling, and a writable custom_nodes directory for the bridge extension.',
    ),
    requirements: [
      need('comfyui-source', 'required',
        work('随包安装的 ComfyUI 源码与版本', 'Bundled ComfyUI source and version'),
        work('ComfyUI 无法启动或更新', 'ComfyUI cannot start or update')),
      need('comfyui-python', 'required',
        work('ComfyUI 所需 Python（≥3.10）', 'Python required by ComfyUI (≥3.10)'),
        work('ComfyUI 无法运行', 'ComfyUI cannot run')),
      need('comfyui-torch', 'required',
        work('ComfyUI 所需 PyTorch / torchvision / torchaudio', 'PyTorch / torchvision / torchaudio required by ComfyUI'),
        work('ComfyUI 启动时报依赖缺失', 'ComfyUI fails at startup with missing dependencies')),
      need('ffmpeg', 'optional',
        work('视频工作流与音视频处理', 'Video workflows and audio/video processing'),
        work('涉及视频音频的 ComfyUI 工作流不可用或降级', 'ComfyUI workflows using video or audio are unavailable or degraded')),
      need('comfyui', 'required',
        work('ComfyUI 服务可访问', 'ComfyUI service is reachable'),
        work('ComfyUI 工作流全部不可用', 'All ComfyUI workflows are unavailable')),
      need('comfyui-custom-nodes', 'optional',
        work('custom_nodes 目录可写，用于安装桥接扩展', 'Writable custom_nodes directory for the bridge extension'),
        work('无法安装桥接扩展，部分面板联动能力不可用', 'The bridge extension cannot be installed, so some panel integration degrades')),
      need('code-git', 'optional',
        work('按官方手动安装指南使用 Git 拉取源码（本插件默认用源码包更新，不依赖 Git）', 'Git for the official manual source install guide (this plugin updates from source archives and does not require Git)'),
        work('不影响随包源码运行，仅官方手动 git 操作不可用', 'Bundled source still runs; only manual git operations are unavailable')),
    ],
  },
  {
    id: 'blockout-3d',
    title: work('白模 / 3D / Previz', 'Blockout / 3D / Previz'),
    summary: work(
      '白模、3D 预演与 Previz 渲染；Blender 是必需的渲染器，ComfyUI 渲染与磁盘/内存决定上限。',
      'Blockout, 3D preview and Previz rendering; Blender is the required renderer, while ComfyUI rendering and disk/memory set the ceiling.',
    ),
    requirements: [
      need('blender', 'required',
        work('白模与 3D 预演的渲染器', 'Renderer for blockout and 3D preview'),
        work('白模、3D 预演与 Previz 全部不可用', 'Blockout, 3D preview and Previz are unavailable')),
      need('comfyui', 'optional',
        work('ComfyUI 工作流渲染（可选路径）', 'ComfyUI workflow rendering (optional path)'),
        work('只能使用 Blender 本地渲染，无法走 ComfyUI 工作流', 'Only local Blender rendering works; ComfyUI workflows are unavailable')),
      need('disk', 'optional',
        work('场景缓存与渲染帧', 'Scene cache and rendered frames'),
        work('空间不足时渲染中断', 'Rendering aborts when free space is insufficient')),
      need('memory', 'optional',
        work('场景与渲染内存', 'Scene and rendering memory'),
        work('复杂场景或高分辨率渲染可能失败', 'Complex scenes or high-resolution renders may fail')),
    ],
  },
  {
    id: 'capture-360',
    title: work('360 / 截图', '360 capture & screenshots'),
    summary: work(
      '360 全景截图与网页/客户端截图，依赖 Chromium 渲染内核；驱动已登录会话时需要 CDP。',
      '360 panorama and page/client screenshots rely on the Chromium kernel; driving a logged-in session needs CDP.',
    ),
    requirements: [
      need('chromium-render', 'required',
        work('Chromium 渲染内核', 'Chromium render kernel'),
        work('360 全景与截图渲染不可用', '360 panoramas and screenshot rendering are unavailable')),
      need('chrome-cdp', 'optional',
        work('常驻 CDP 调试端口', 'Persistent CDP debugging endpoint'),
        work('无法驱动已登录的浏览器会话，需要手动操作', 'Logged-in browser sessions cannot be driven; operate manually')),
    ],
  },
  {
    id: 'garment-design',
    title: work('3D 服装设计', '3D garment design'),
    summary: work(
      'AWBotDSH 内置 3D 服装设计引擎：版型模板与版片编辑、缝合、面料、多体型 3D 人体试衣、PBD 布料模拟与 GLB/OBJ/DXF/快照等导出；产物回流画布「3D 服装素材」节点与 AI 图像创作，无需安装任何外部软件。',
      'AWBotDSH built-in 3D garment design engine: pattern templates and piece editing, sewing, fabrics, multi-body 3D avatar fitting, PBD cloth simulation and GLB/OBJ/DXF/snapshot export; outputs flow back to the canvas 3D garment assets node and AI image creation with no external software required.',
    ),
    requirements: [
      need('disk', 'optional',
        work('款式文档、模拟数据与导出产物', 'Garment documents, simulation data and exported artifacts'),
        work('空间不足时保存或导出中断', 'Saving or exporting aborts when free space is insufficient')),
      need('memory', 'optional',
        work('高密度版型网格与实时布料解算占用内存', 'High-density garment meshes and live cloth solving use memory'),
        work('复杂款式或高分辨率导出可能卡顿', 'Complex garments or high-resolution exports may stutter')),
    ],
  },
  {
    id: 'fashion-trend-ai',
    title: work('时尚趋势分析 AI 研判', 'Fashion trend AI insights'),
    summary: work(
      '在「智慧分析 → 时尚趋势分析」里做趋势调研、视觉分析、品牌分析、报告解析/对比、款式衍生与陈列策划；数据来自用户自己采集或导入的商品数据，外部能力走 AIPDD 聚合网关，缺少的通道会如实降级。',
      'Runs trend research, fashion vision analysis, brand analysis, report analysis/comparison, style derivation and visual merchandising planning in Smart Work → Fashion trend analysis. Data comes from the products the user collected or imported; external capabilities go through the AIPDD gateway, and missing channels degrade transparently.',
    ),
    requirements: [
      need('key-aipdd', 'required',
        work('AIPDD API Key：模型 → AIPDD、AIPDD API 市场（媒体接口）、AIPDD 多模态/生图共用同一凭据', 'AIPDD API Key: shared by Models → AIPDD, the AIPDD API marketplace (media API) and AIPDD multimodal/image generation'),
        work('AI 研判的模型与多模态/生图通道不可用，只能使用已有的规则看板', 'The model and multimodal/image channels for AI insights are unavailable; only the rule-based dashboards remain')),
      need('model-gateway', 'required',
        work('宿主模型通道（文本模型）驱动调研、品牌、报告解析/对比与方案生成', 'Host model gateway (text model) drives research, brand analysis, report analysis/comparison and plan generation'),
        work('所有 AI 研判功能不可用，提示去「设置 → 模型」配置', 'All AI insight features are unavailable and point the user to Settings → Models')),
      need('media-api', 'optional',
        work('小红书/抖音/微信公众号媒体接口（AIPDD 媒体接口）', 'Xiaohongshu / Douyin / WeChat Official Account media API (AIPDD media API)'),
        work('不影响网页采集与 AI 研判，只影响这三个平台的接口采集', 'Web collection and AI insights are unaffected; only interface-based collection for these three platforms is unavailable')),
    ],
  },
]

/**
 * 把一个功能的要求矩阵和当前检测项合成就绪度。
 * 必需项只要不是 `ok` 就算不可用（缺失、注意或未检测都说明核心链路不能保证）；
 * 只有可选项未满足时是降级。未上报的检测项按 `info` 处理，不伪造结果。
 */
export function capabilityReport(capability: EnvCapability, items: readonly EnvCheckItem[]): EnvCapabilityReport {
  const byId = new Map(items.map(item => [item.id, item]))
  const gaps: EnvCapabilityGap[] = []
  for (const requirement of capability.requirements) {
    const status = byId.get(requirement.check)?.status ?? 'info'
    if (status === 'ok') continue
    gaps.push({ check: requirement.check, level: requirement.level, status, impact: requirement.impact })
  }
  const blocked = gaps.some(gap => gap.level === 'required')
  const state: EnvCapabilityState = blocked ? 'blocked' : gaps.length > 0 ? 'degraded' : 'ready'
  const total = capability.requirements.length
  const ready = total - gaps.length
  return {
    id: capability.id,
    title: capability.title,
    summary: capability.summary,
    state,
    ready,
    total,
    percent: total === 0 ? 100 : Math.round((ready / total) * 100),
    gaps,
    requirements: capability.requirements.map(requirement => ({
      check: requirement.check,
      level: requirement.level,
      purpose: requirement.purpose,
    })),
  }
}

export function capabilityReports(items: readonly EnvCheckItem[]): EnvCapabilityReport[] {
  return ENV_CAPABILITIES.map(capability => capabilityReport(capability, items))
}

export function summarizeCapabilities(reports: readonly EnvCapabilityReport[]): EnvCapabilitySummary {
  const summary: EnvCapabilitySummary = { total: reports.length, ready: 0, degraded: 0, blocked: 0, requirements: 0, gaps: 0 }
  for (const report of reports) {
    summary[report.state] += 1
    summary.requirements += report.total
    summary.gaps += report.gaps.length
  }
  return summary
}
