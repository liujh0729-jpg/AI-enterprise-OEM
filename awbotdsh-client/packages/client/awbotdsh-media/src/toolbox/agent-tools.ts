import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterPropertySpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { CreationService } from '../service.js'
import { IMAGE_ABILITY_KINDS, imageAbilityTool, isImageAbilityKind } from '../agent/image-abilities.js'
import type { ToolField } from './fields.js'
import { EXECUTORS } from './registry.js'
import { toToolResult } from './result.js'
import { agentToolName, TOOL_CONTEXTS, TOOL_GROUP_ALIAS, TOOLS, type ToolKind } from './spec.js'

const output = {
  schema: { type: 'string' } as const,
  // 内容块的 type 必须是字面量，否则推断成 string 后不满足 ContentBlock。
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

/**
 * `projectId` is the one parameter every toolbox tool requires.
 *
 * Declaring `required` lets the tool pipeline reject a missing value before
 * execution with its unified `invalid arguments` error; execution still parses
 * the same argument, so existing callers keep working.
 */
const projectParameter: ParameterPropertySpec = { type: 'string', description: '插件项目 id（必填）', required: true }

function recordOf(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

/** 参数值是任意 JSON 值：只把字符串与数字当作文本，其余视为空。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

const DESCRIPTION: Record<ToolKind, string> = {
  'caption-polish': '字幕一键成片：视频 → 口播识别 → AI 润色断句、去口头禅 → 可选双语翻译并烧录字幕成片。',
  'voiceover-edit': '口播配音剪辑：视频 → 口播稿（或给定稿）→ 合成配音并混入视频，可选保留原声压低做背景。',
  'oral-script': '短视频口播稿：处境 + 素材 → 可直接念的逐字稿（含标题候选、净台词 txt）。',
  'article-video': '公众号文章：主题/素材 → Markdown → 公众号合规 HTML（span leaf），返回 HTML 与警告。',
  'channel-short-video': '渠道短视频：素材 → 渠道脚本 + 配音 + 竖屏成片 + 封面。',
  'media-copywrite': '音视频提取文案：链接/上传视频/上传音频 → ASR 文案 txt；可改写为自己的文案（语气/产品/提示词）。链接下载需要 yt-dlp。',
  'video-clone': '视频复刻：参考视频 → 关键帧拆镜 → 逐镜生成 → 拼接成片。',
  'video-mix': '混剪短视频：素材池 + 口播文案 → 配音/字幕/混剪成片。',
  'narration-smart-edit': '口播智能剪辑：静音剪、口误剪、字幕、B-roll、垫音与成片。',
  'video-idea': '一句话生成短视频：分段执行——先出分镜脚本，再出角色/场景图供修改，最后逐镜生成并拼接。',
  'voice-clone': '人声复刻：上传参考音频复刻声线，按行文本批量合成语音。',
  'video-dubbing': '视频配音：先提取原台词供确认；再用参考音频配音、替换整条音轨，可清除原字幕。',
  'lip-sync': '对口型视频：参考音频 + 底图/视频 → 对口型视频（附件自动上传平台数字资产）。',
  'replace-person': '替换视频人物：原视频 + 人物参考图 → 替换人物（附件自动上传平台数字资产）。',
  'replace-product': '替换视频产品：原视频 + 产品参考图 → 替换产品（附件自动上传平台数字资产）。',
  'video-watermark': '视频去水印：按归一化框选区域用 ffmpeg 本地擦除。',
  'image-generate': '文生图：提示词 → AIPDD 图像模型生成图片并保存到项目素材。',
  'image-edit': '图生图：1–4 张参考图 + 编辑提示词 → 改风格、换背景或局部修改。',
  'image-watermark': '图片去水印：批量图生图擦除水印、全部文字或图标。',
  'image-restore': '图片超清修复：低清图片 → 超清与细节修复（通用/纹理/人像侧重）。',
  'image-smart-erase': '图片智能全消：批量清理字幕、图标、角标、水印等叠加层，可限定范围。',
  'image-layer-split': '图层拆分：一张图 → 按主体、文字、多个对象或自定义主体拆成多个透明图层，每层单独输出并附白底预览。',
  'image-cutout': '图片抠图：批量抠出主体、人物、商品或文字，输出透明背景图。',
  'image-expand': '图片扩图：按目标画幅扩展画布，四周自然延展背景并保持主体位置与内容不变。',
  'image-face-swap': '图片换脸：一张人脸参考图 → 批量替换目标图五官，保留姿势、服装、场景与光线。',
  'image-outfit': '图片换装：按服装参考图或描述替换衣服，保留脸、姿势、场景与光线。',
  'image-inpaint': '局部重绘：蒙版圈出区域，按描述只重绘白色区域，其余保持原样。',
  'image-style': '图片风格化：动漫、油画、水彩、赛博朋克等风格，可带风格参考图与强度。',
  'image-bg-replace': '图片换背景：去掉原背景，换成参考背景或描述的场景，人物光线可贴合新背景。',
  'image-colorize': '老照片上色修复：黑白图上色（色调可选）或修复划痕噪点，可两者同时。',
  'image-describe': '图片反推提示词：视觉模型看图，输出主体、场景、构图、光线、风格与色彩，可生成中英文、简要或详细的提示词。',
  'image-product-shot': '商品图：商品图放进影棚、生活场景、平铺或渐变布景，保留商品形状、材质与 logo。',
  'image-id-photo': '证件照：一寸/二寸/护照/签证等规格，换白、蓝、红、灰底，居中裁剪。',
  'image-sketch-to-image': '草图转成品：线稿/草图 → 写实、插画、3D、界面稿或平面布局。',
  'image-watermark-batch': '图片信息与批量处理：读取尺寸信息、按原名另存、按前缀批量改名（纯本地）。',
  'image-slice': '长图切分：长图按高度切成多片，可设重叠（纯本地 ffmpeg）。',
  'image-collage': '多图拼贴：多张图按网格拼成一张，可选布局、间距与背景色（纯本地 ffmpeg）。',
  'image-expression': '表情编辑：调整人像表情（微笑、大笑、惊讶等），可选年龄感，保留身份与场景。',
  'image-watermark-stamp': '批量加水印：多张图叠加文字或图片水印，可选位置、透明度与大小（纯本地 ffmpeg）。',
  'image-text-translate': '图片文字翻译：识别图内文字并翻译，按原排版重绘图片。',
  'image-ask': '图片问答：视觉模型看图做描述、问答、提取文字或合规审核，结果保存为 txt。',
  'image-compare': '模型对比：同一提示词用两个图像模型各出一张，视觉模型从贴合度、细节、伪影、构图评判优劣。',
  poster: '算法式海报：主题 → 参数化设计哲学 → 极简排版的 SVG 海报并导出 PNG（纯本机渲染，不调用外部模型）。',
  'short-video-plan': '短视频策划：赛道剧本 + 时长 → 口播稿，附 10 维质量分、分镜硬约束、AI 合规六闸与流量池诊断；规则全在本机执行，写稿走 DSH 文本模型。',
  'char-sheet': '角色三视图垫图：角色描述（可选参考图锁脸）→ 4×4 网格人设表（五官特写 + 四角度脸型 + 正侧背三视图），用于角色一致性与训练素材。',
  'novel-storyboard': '小说转分镜：正文 → 分镜脚本 + 角色卡 + 场景卡（本地解析），可用模型给每个镜头补画面提示词，输出 Markdown 与 JSON。',
  'novel-evaluate': '小说六维评分：情节/人物/文笔/世界观/情感/创新共 100 分并定级（S/A/B/C/D）；文笔维度用本地指标，其余由文本模型打分。',
  'edit-workbench': '混剪工作台：多机位素材 + 说话人区间 → 自动切镜表、导出计划，并生成 OTIO/FCPXML/EDL 工程文件。',
  'color-motion-preset': '调色与动效预设：色轮/HSL 调色、内置特效参数、转场权重与文字动效映射，输出可直接用于草稿或渲染的参数。',
  'publish-review': '发布前检查：一次汇总字数预算、口播规范、版面安全区/行宽/孤字/字号集合、分镜口播上限与利益诱导，并给题材配乐配色建议。',
  pixelate: '像素化：图片 → 像素风抖动与调色板量化（灰阶/Game Boy/PICO-8/棕褐），最近邻放大保持硬边。',
  'depth-stack': '深度叠字：含人物图片 + 大标题 → 主体抠图后叠字，文字在人物身后（穿出）或身前。',
  'video-restore': '视频超清修复：批量放大到 720P/1080P/2K，本地重编码并可选降噪；已是高分辨率则跳过。',
  'dynamic-captions': '动态字幕：识别口播 → 生成带样式的字幕并烧录进视频，另存 SRT/ASS 供剪映使用。',
  'viral-template': '网感模板：给视频加开场钩子卡、进度条与结尾引导，可选强调色。',
  'video-smart-erase': '视频智能全消：逐帧擦除字幕、图标、角标、水印，可限定范围与抽帧间隔；较慢。',
  'video-subtitle-erase': '视频去字幕：框选字幕区域，本地 delogo 快速擦除并保留原音轨。',
  'video-reverse-script': '视频反推剧本：关键帧 → 视觉模型 → 分镜 txt。',
  'face-swap-live': '换脸直播控制：查看/启停本机换脸引擎、上传人脸、修改参数。',
  'motion-blockbuster': '动效大片：文本写 MG 页面 → 随包 Chromium 逐帧 → ffmpeg 成片。',
  'whiteboard-animation': '白板动画：口播文案 → 分镜线稿 → 逐幕揭示 + 配音成片。',
  'explainer-video': '科普讲解：参考资料 → 章节解说词 → 逐帧 MG + 配音成片。',
  'music-create': '音乐创作：一句话/歌词/纯音乐/翻唱/哼唱，经 DSH 算力网关生成。',
  'silence-cut': '静音剪除：自动检测无声段，删除或加速（跳切），或只标记静音区间；可留缓冲避免吞字。',
  'video-trimmer': '视频裁剪/变速/拼接：按时间区间裁剪、1-4 倍速变速（音画同步）、多段顺序拼接，纯本机 ffmpeg。',
  'rank-board': '排名板：标题 + 条目（标签|等级|备注）→ 竖屏/横屏/方图榜单，逐项入场，适合评测与对比。',
  'video-health': '画质体检：本地抽帧统计亮度、黑帧、过曝、静止段，并给出 PPT 化风险评分。',
  'beat-cut': '卡点混剪：多素材按 BPM 等距切段轮换取用，拼成踩拍成片（可选保留原声）。',
  'comment-sticker': '评论贴纸：评论列表（文本|点赞|作者）→ 错峰气泡画面，点赞越多越大，左右交替。',
  'highlight-clip': '长视频高光切片：识别字幕 → 模型评分 → 对齐筛选 → 裁出多条短视频并带标题；模型失败时本地兜底。',
  'branding': '品牌片尾与角标：给视频叠加角标水印与片尾卡，可批量，位置/大小/时长可调。',
  'audio-enhance': '音频增强：对视频或音频做降噪、响度归一与清晰度提升，输出增强后的音频或视频。',
}

function parameterFor(field: ToolField): ParameterPropertySpec {
  // 不标注 base 的类型：ParameterPropertySpec 要求每个分支都带自己的 type，
  // 公共的 description 交由下面各 return 分支去匹配对应的 spec。
  const range = field.min === undefined && field.max === undefined
    ? ''
    : `（范围 ${field.min === undefined ? '' : String(field.min)}–${field.max === undefined ? '' : String(field.max)}）`
  const base = { description: range === '' ? field.label.zh : `${field.label.zh}${range}` }
  // The value-schema DSL accepts only type/enum/const on scalars; bounds stay in the description
  // and the executor clamps them.
  if (field.type === 'number') return { ...base, type: 'number' }
  if (field.type === 'switch') return { ...base, type: 'boolean' }
  if (field.type === 'select') return { ...base, type: 'string', enum: field.options?.map(option => option.value) ?? [] }
  if (field.type === 'upload') {
    return field.multiple
      ? { ...base, type: 'array', items: { type: 'string' }, description: `${field.label.zh}：本机文件绝对路径，可多个` }
      : { ...base, type: 'string', description: `${field.label.zh}：本机文件绝对路径` }
  }
  return { ...base, type: 'string' }
}

function toolName(kind: ToolKind): string {
  return agentToolName(kind)
}

/** 工具名 → 上下文；未登记的旧名按工具箱分组兜底。 */
function contextOf(name: string): string {
  return TOOL_CONTEXTS[name] ?? TOOL_GROUP_ALIAS
}

/** 把已注册的工具名还原成工具箱 kind；不是工具箱工具时返回空串。 */
function toolboxKindOf(name: string): string {
  if (name === '') return ''
  return TOOLS.find(entry => agentToolName(entry.kind) === name)?.kind ?? ''
}

function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

/** Whether a tool needs the caller to pin a model itself (no default may exist). */
function modelRequired(kind: ToolKind): boolean {
  return (EXECUTORS[kind]?.fields ?? []).some(field => field.type === 'model' && field.required !== false)
}

/**
 * `creation_tools`：工具箱分组别名。
 *
 * 只做目录与参数键的自省，不执行、不读设置；执行仍是逐工具的 `aipdd_drama_*`。
 * 结果只含 kind、工具名、能力、参数键与所属上下文，不含任何内部路径。
 */
function creationToolsAlias(): ToolDefinition {
  return defineTool({
    name: TOOL_GROUP_ALIAS,
    description: '创作工具箱分组（creation_tools）：list 列出全部本机工具、其 aipdd_drama_* 工具名、所需模型能力与所属上下文；describe 查看某个工具的参数键与模型要求，或用 tool 直接查任意已注册工具（含 drama_* 与 creation_* 别名）所属的上下文。执行某个工具仍调用对应的 aipdd_drama_* 工具。',
    parameters: {
      action: { type: 'string', enum: ['list', 'describe'], description: '操作，默认 list' },
      kind: { type: 'string', description: 'describe 时的工具 kind，例如 image-generate' },
      tool: { type: 'string', description: 'describe 时可直接给已注册工具名，例如 drama_story / creation_project' },
    },
    output,
    // oxlint-disable-next-line typescript/require-await -- ToolDefinition.execute 契约返回 Promise，同步实现由 async 包装
    async execute(rawArgs: unknown): Promise<string> {
      const args = recordOf(rawArgs)
      const action = asText(args.action).trim() || 'list'
      if (action === 'describe') {
        const kindArg = asText(args.kind).trim()
        const toolArg = asText(args.tool).trim()
        const kind = kindArg === '' ? toolboxKindOf(toolArg) : kindArg
        if (kind !== '') {
          const spec = TOOLS.find(entry => entry.kind === kind)
          const executor = spec === undefined ? undefined : EXECUTORS[spec.kind]
          if (spec === undefined || executor === undefined) throw new Error(`未知工具：${kind}`)
          return safeJson({
            artifactIds: [],
            warnings: [],
            kind: spec.kind,
            tool: toolName(spec.kind),
            context: contextOf(toolName(spec.kind)),
            modelKind: spec.modelKind ?? null,
            modelRequired: modelRequired(spec.kind),
            fields: executor.fields.map(field => ({ key: field.key, type: field.type, required: field.required !== false })),
          })
        }
        if (toolArg === '') throw new Error(`未知工具：${kindArg}`)
        const context = TOOL_CONTEXTS[toolArg]
        if (context === undefined) throw new Error(`未知工具：${toolArg}`)
        return safeJson({ artifactIds: [], warnings: [], tool: toolArg, context })
      }
      if (action !== 'list') throw new Error('action 只能是 list / describe')
      return safeJson({
        artifactIds: [],
        warnings: [],
        context: TOOL_GROUP_ALIAS,
        tools: TOOLS.map(spec => ({
          kind: spec.kind,
          tool: toolName(spec.kind),
          context: contextOf(toolName(spec.kind)),
          modelKind: spec.modelKind ?? null,
          modelRequired: modelRequired(spec.kind),
          available: EXECUTORS[spec.kind] !== undefined,
        })),
        // 全部已注册工具（含旧 drama_* 与上下文别名）的归属；schema 封闭，只能旁路列出。
        contexts: Object.entries(TOOL_CONTEXTS)
          .map(([tool, context]) => ({ tool, context }))
          .sort((left, right) => left.tool.localeCompare(right.tool)),
      })
    },
  })
}

/** 工具箱任务（creation_toolbox_task）：查看本机任务台账，或取消一个排队/运行中的任务。 */
function toolboxTaskTool(service: CreationService): ToolDefinition {
  return defineTool({
    name: 'creation_toolbox_task',
    description: '工具箱任务（creation_toolbox_task）：list 列出本机工具箱任务（可按 projectId 过滤）；'
      + 'cancel 取消一条任务（taskId 必填），排队中的直接移除，运行中的停止其后台任务并中止执行。'
      + '任务 id 来自 list 或 aipdd_drama_* 工具返回的 taskId。\n\n'
      + 'English: Native toolbox tasks. list shows recent tasks (optionally filtered by projectId); '
      + 'cancel stops one queued or running task by taskId and returns the updated task record.',
    parameters: {
      action: { type: 'string', enum: ['list', 'cancel'], description: '操作，默认 list' },
      projectId: { type: 'string', description: 'list 时只看该项目（工具空间用 __tools__）' },
      taskId: { type: 'string', description: 'cancel 时的任务 id' },
    },
    output,
    async execute(rawArgs: unknown): Promise<string> {
      const args = recordOf(rawArgs)
      const action = asText(args.action).trim() || 'list'
      if (action === 'list') {
        const projectId = asText(args.projectId).trim()
        return safeJson(service.toolboxTasks(projectId === '' ? undefined : projectId))
      }
      if (action === 'cancel') {
        const taskId = asText(args.taskId).trim()
        if (!taskId) throw new Error('cancel 需要 taskId：先用 action=list 查看任务 id')
        return safeJson(service.toolboxCancel(taskId))
      }
      throw new Error('action 只能是 list / cancel')
    },
  })
}

/** Native Agent tools: one per toolbox executor, sharing the page's DSH implementation. */
export function toolboxTools(service: CreationService): ToolDefinition[] {
  return [...TOOLS.flatMap((spec) => {
    // 5 个图像能力由 image-abilities 的专用 schema 注册（与编辑器面板同源），这里不重复。
    if (isImageAbilityKind(spec.kind)) return []
    const executor = EXECUTORS[spec.kind]
    if (executor === undefined) return []
    const parameters: Record<string, ParameterPropertySpec> = { projectId: projectParameter }
    // 只声明必填字段与有界枚举：可选自由文本字段（如 elements）由 executor 从同一个
    // input 对象读取，省略不等于不支持；全部声明会把工具 schema 堆到 8 个参数以上。
    const essential = executor.fields.filter(field =>
      field.required === true || (field.type === 'select' && (field.options?.length ?? 0) > 0))
    for (const field of essential) parameters[field.key] = parameterFor(field)
    return [defineTool({
      name: toolName(spec.kind),
      description: `${DESCRIPTION[spec.kind]}（原生实现；文本走 DSH 模型网关，媒体走 AIPDD/算力网关）。`,
      parameters,
      output,
      async execute(rawArgs: unknown, exec): Promise<string> {
        const args = recordOf(rawArgs)
        const projectId = asText(args.projectId).trim()
        if (!projectId) throw new Error('请提供 projectId')
        const input: Record<string, unknown> = {}
        for (const field of executor.fields) {
          const value = args[field.key]
          if (value === undefined || value === null || value === '') continue
          if (field.type !== 'upload') {
            input[field.key] = value
            continue
          }
          const paths = (Array.isArray(value) ? value : [value]).map(item => asText(item).trim()).filter(Boolean)
          const uploaded: Awaited<ReturnType<CreationService['toolboxImport']>>[] = []
          for (const path of paths) uploaded.push(await service.toolboxImport(projectId, path))
          if (field.multiple) input[field.key] = uploaded
          else if (uploaded[0] !== undefined) input[field.key] = uploaded[0]
        }
        const value = await service.toolboxRunNow(projectId, spec.kind, input, exec.signal, exec.agent?.id)
        // 只回稳定 ID、告警与实际模型；去路径与去 settings 见 toolbox/result.ts。
        return safeJson(toToolResult({ value, localModel: spec.kind }))
      },
    })]
  }), ...IMAGE_ABILITY_KINDS.map(kind => imageAbilityTool(kind, service)), creationToolsAlias(), toolboxTaskTool(service)]
}
