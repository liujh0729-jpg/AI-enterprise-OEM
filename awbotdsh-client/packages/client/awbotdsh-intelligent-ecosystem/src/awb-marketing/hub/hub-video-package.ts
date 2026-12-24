/**
 * 短视频制作包：数字人 / 真人出镜获客视频的可执行制作流程与提示词校验。
 *
 * 思路熔炼自数字人直播获客视频技能包（无任何外部 API Key，纯本地规则）：
 * - 事实四栏：已确认 / 合理假设 / 待核验 / 禁止使用，避免把假设当事实。
 * - 素材台账与授权门：每张参考图记录编号、用途、授权状态与必须保留项。
 * - 一致性锁：人物 / 场景 / 产品 / 光向 / 动作，减少多段生成时的漂移。
 * - 分镜六项参数 + 九维细节，口播字数随时长收紧上限。
 * - 底片不生成字幕/价格/二维码/Logo，文字在后期确定性添加。
 * - 校验器：时间轴连续且等于指定时长、每镜六项齐全、光比、运镜量化、
 *   口播字数、行业禁词、承接动作、素材映射、BGM BPM，与 Python 检查脚本同口径。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { TextSelection } from '../types.ts'

export const VIDEO_DURATIONS = [15, 30, 60] as const
export type VideoDuration = typeof VIDEO_DURATIONS[number]

/** 口播上限：15 秒 50 字、30 秒 70 字、60 秒每 15 秒约 35 字。 */
export function spokenLimit (duration: number): number {
  return duration <= 15 ? 50 : duration <= 30 ? 70 : Math.round(duration / 60 * 140)
}

/** 视频类型路由：口播、叙事、轻剧情、产品展示，各自的结构建议。 */
export const VIDEO_TYPES: Array<{ key: string; label: string; guidance: string }> = [
  { key: 'talking', label: '口播类', guidance: '15 秒 1-3 段；口播短句，一个镜头只讲一个结论。' },
  { key: 'narrative', label: '纯叙事类', guidance: '15 秒 7-10 个短镜头，用环境、动作和证据物完成叙事。' },
  { key: 'drama', label: '轻剧情类', guidance: '每 15 秒一个片段，人物、服装、空间、道具、光向和动作保持连续。' },
  { key: 'product', label: '产品/服务展示类', guidance: '需求钩子 → 细节证据 → 使用场景 → 选择理由 → 行动句。' },
]

/** 分镜必备的六项技术参数（按固定顺序）。 */
export const SHOT_FIELDS = ['景别', '运镜', '光影', '构图', '氛围', '情绪'] as const

/** 生成底片禁止出现的后期元素。 */
export const BASE_LAYER_BANS = ['无字幕', '无价格贴', '无二维码', '无新增Logo']

/** 行业禁词：与合规扫描词库重叠的部分在这里按「承诺」口径再列一次。 */
export const VIDEO_FORBIDDEN = [
  '全网第一', '行业第一', '最好', '最强', '顶级', '百分之百', '100%', '保证成交', '保证获客', '必爆',
  '稳赚', '零风险', '永久有效', '一次见效', '无人值守',
]

/** 可执行承接动作的关键词：结尾至少命中一个。 */
export const CTA_WORDS = ['评论', '私信', '预约', '咨询', '到店', '团购', '报名', '试用', '领取', '下单', '查看']

export interface FactInput {
  subject?: string
  city?: string
  business?: string
  audience?: string
  goal?: string
  materials?: string[]
  verified?: string[]
  assumed?: string[]
  pending?: string[]
  forbidden?: string[]
}

export interface FactSheet {
  confirmed: string[]
  assumed: string[]
  pending: string[]
  forbidden: string[]
  missingGates: string[]
}

/** 事实四栏：只整理用户给出的内容，缺项进入待补，不编造。 */
export function buildFactSheet (input: FactInput): FactSheet {
  const confirmed: string[] = []
  const gates: string[] = []
  if (input.subject) confirmed.push(`经营主体：${input.subject}`)
  if (input.city) confirmed.push(`城市：${input.city}`)
  if (input.business) confirmed.push(`业务：${input.business}`)
  if (input.audience) confirmed.push(`目标客户：${input.audience}`)
  if (input.goal) confirmed.push(`本次目标：${input.goal}`)
  for (const item of input.verified ?? []) if (item.trim()) confirmed.push(item.trim())
  const assumed = (input.assumed ?? []).map(item => item.trim()).filter(Boolean)
  const pending = (input.pending ?? []).map(item => item.trim()).filter(Boolean)
  if (!input.subject) gates.push('缺少经营主体：先补上主体名称')
  if (!input.audience) gates.push('缺少目标客户：先补上目标客户')
  if (!input.goal) gates.push('缺少本次目标：先确定一个目标')
  if (!(input.materials ?? []).length) gates.push('还没有素材：可以先只产出提示词，授权素材到位后再生成')
  if (!(input.verified ?? []).length) gates.push('没有可核验事实（价格/资质/案例）：口播里不要出现具体数字')
  return {
    confirmed, assumed, pending,
    forbidden: (input.forbidden ?? []).map(item => item.trim()).filter(Boolean),
    missingGates: gates,
  }
}

export interface MaterialEntry {
  code: string
  kind: 'person' | 'scene' | 'product' | 'evidence'
  content: string
  authorization: string
  purpose: string
  mustKeep: string
  risk: string
}

/** 素材台账：按编号记录用途与授权；未说明授权的一律标为待确认。 */
export function buildMaterialLedger (materials: string[]): MaterialEntry[] {
  const kinds: MaterialEntry['kind'][] = ['person', 'scene', 'product', 'evidence']
  const purposes: Record<MaterialEntry['kind'], string> = {
    person: 'AI 出镜人', scene: '主场景', product: '证据镜头', evidence: '信任镜头',
  }
  const mustKeep: Record<MaterialEntry['kind'], string> = {
    person: '五官、发型、肤色', scene: '动线、门头、陈设', product: '外观、包装、动作', evidence: '可读信息',
  }
  return materials.map((raw, index) => {
    const kind = kinds[Math.min(index, kinds.length - 1)]!
    const match = raw.match(/授权[:：]?\s*(是|否|待确认|[^,，;；\s]+)/)
    const authorization = match ? (match[1] === '待确认' ? '待用户确认' : match[1]!) : '待用户确认'
    const content = raw.replace(/授权[:：]?\s*[^,，;；]+/, '').trim() || raw.trim()
    return {
      code: `@图片${index + 1}`, kind, content, authorization,
      purpose: purposes[kind], mustKeep: mustKeep[kind],
      risk: authorization === '否' ? '无授权：改用虚拟人物或删除该素材' : authorization === '待用户确认' ? '授权未确认：交付前必须确认' : '无',
    }
  })
}

/** 人物一致性锁模板：空白项留给用户填写，不自动编造。 */
export function consistencyLock (role?: string): Record<string, string> {
  return {
    角色编号: '', 授权状态: '待确认', 身份表达: role?.trim() || '',
    脸型五官肤色: '', 发型发色: '', 身形站姿: '', 固定服装配饰: '',
    口型与声音: '', 禁止漂移: '五官、发型、服装、品牌标识、产品结构',
  }
}

/** 行业视觉预设：调色、灯位光比、运镜速度与 BGM。 */
export const VISUAL_PRESETS: Array<{ key: string; label: string; color: string; light: string; camera: string; bgm: string }> = [
  { key: 'tech', label: '品牌科技调', color: '品牌色科技调，肤色自然不过度磨皮', light: '正面柔光 + 左右轮廓灯，光比 2:1', camera: '固定中景 + 0.12 米/秒数字缓推', bgm: '商业电子乐 96-108BPM' },
  { key: 'doc', label: '中性白纪实调', color: '中性白纪实调', light: '正前方大柔光箱 + 左右 45 度补光，光比 1.5:1', camera: '三脚架固定半身 + 滑轨横移 0.1 米/秒', bgm: '理性科技氛围 84-98BPM' },
  { key: 'studio', label: '控制室深蓝调', color: '深蓝灰控制室调，屏幕清晰', light: '屏幕环境光 + 右后方蓝色轮廓灯，光比 2.2:1', camera: '稳定器横移 0.22 米/秒 + 定机位特写', bgm: '稳健脉冲电子乐 100-114BPM' },
]

/** 镜头分工：任务 → 推荐景别与动作上限。 */
export const SHOT_ROLES: Array<{ role: string; framing: string; maxActions: number; purpose: string }> = [
  { role: '三秒钩子', framing: '中近景或特写', maxActions: 1, purpose: '点明客户需求时刻' },
  { role: '环境建立', framing: '全景或广角', maxActions: 1, purpose: '证明真实经营场景' },
  { role: '服务过程', framing: '中景或近景', maxActions: 1, purpose: '展示动作、流程' },
  { role: '产品细节', framing: '微距或特写', maxActions: 1, purpose: '呈现可核验细节' },
  { role: '证据镜头', framing: '固定近景', maxActions: 1, purpose: '展示真实资料、样本' },
  { role: '行动收束', framing: '中近景', maxActions: 1, purpose: '说清下一步' },
]

export interface StoryboardShot {
  from: number
  to: number
  title: string
  role: string
}

/** 分镜骨架：15 秒 5 镜（钩子/环境/细节/证据/行动），30 秒与 60 秒按比例加细节与证据镜。 */
export function buildStoryboard (duration: number): StoryboardShot[] {
  const roles = duration <= 15
    ? ['三秒钩子', '环境建立', '产品细节', '证据镜头', '行动收束']
    : duration <= 30
      ? ['三秒钩子', '环境建立', '服务过程', '产品细节', '证据镜头', '证据镜头', '行动收束']
      : ['三秒钩子', '环境建立', '服务过程', '产品细节', '证据镜头', '服务过程', '产品细节', '证据镜头', '行动收束']
  const step = duration / roles.length
  return roles.map((role, index) => ({
    from: Math.round(index * step * 10) / 10,
    to: Math.round((index + 1) * step * 10) / 10,
    title: role,
    role,
  }))
}

export interface PackageInput extends FactInput {
  platform?: string
  duration?: number
  videoType?: string
  action?: string
  preset?: string
  role?: string
}

/** 组装可直接复制的提示词：总定义 + 逐镜头六项参数与九维细节 + 口播 + 声音 + 剪辑。 */
export function composeVideoPackage (input: PackageInput): Record<string, unknown> {
  const duration = VIDEO_DURATIONS.includes((input.duration ?? 15) as VideoDuration) ? (input.duration ?? 15) : 15
  const preset = VISUAL_PRESETS.find(item => item.key === (input.preset ?? 'tech')) ?? VISUAL_PRESETS[0]!
  const facts = buildFactSheet(input)
  const ledger = buildMaterialLedger(input.materials ?? [])
  const shots = buildStoryboard(duration)
  const limit = spokenLimit(duration)
  const type = VIDEO_TYPES.find(item => item.key === (input.videoType ?? 'talking')) ?? VIDEO_TYPES[0]!
  const action = (input.action ?? '评论关键词领取资料').trim()

  const definitions = [
    `画幅：9:16 竖屏。`, `时长：${duration} 秒。`, `帧率：25fps 或按发布平台要求。`,
    `画质：真实商业短片质感，皮肤、材质和空间不过度磨皮。`, `色调：${preset.color}。`,
    ledger.length ? `角色：引用 @图片1 并应用人物一致性锁。` : '角色：人物一致性锁待补充。',
    ledger.length > 1 ? `场景：引用 @图片2 并应用空间一致性锁。` : '',
    ledger.length > 2 ? `产品/服务：引用 @图片3，不改变真实结构与使用方式。` : '',
    '生成底片：无 AI 生成字幕、无价格贴、无二维码、无虚构 Logo。',
  ].filter(Boolean).join('\n')

  const timeline = shots.map((shot) => {
    const chunk = [
      `【${shot.from}-${shot.to}秒｜${shot.title}】`,
      `景别：${SHOT_ROLES[indexOfRole(shot.role)]?.framing ?? '中景'}。`,
      `运镜：${preset.camera}。`,
      `光影：${preset.light}。`,
      '构图：主体位于三分线，视觉重心落在主信息，前后景关系清楚。',
      `氛围：${input.business ?? '经营场景'}。`,
      `情绪：${shotIndexEmotion(shot.role)}。`,
      `画面与动作：保持人物、场景、产品与素材编号一一对应；本镜只安排一个主要动作，写明起始姿态、结束姿态和下一镜衔接点。`,
      shot.role === '行动收束' ? `口播：${action.slice(0, Math.max(8, Math.floor(limit / shots.length)))}` : '口播：无口播，保留现场动作声。',
      `声音：BGM ${preset.bgm}；只配与动作对位的必要音效。`,
      `剪辑：以上一镜动作结束点匹配剪切；生成底片${BASE_LAYER_BANS.join('、')}。`,
    ]
    return chunk.join('\n')
  }).join('\n')

  return {
    facts, ledger, type: type.key, typeGuidance: type.guidance, duration, spokenLimit: limit,
    preset: preset.key, storyboard: shots, definitions, timeline,
    handoff: { cta: action, commentKeyword: guessKeyword(action), dmOpening: `你好，看到你对「${input.business ?? input.subject ?? '我们的服务'}」感兴趣，方便说下你现在的需求和城市吗？`, nextStep: '预约演示或到店咨询' },
    tools: {
      jimeng: '即梦：简洁中文自然语言，先主体动作再场景镜头光影；一个片段只安排一个主要动作，长视频拆成 3-5 秒片段，以上一段末帧作下一段首帧。',
      seedance: 'Seedance：保留明确时间轴（时间段 + 主体动作 + 镜头 + 光影 + 声音 + 连续性）；每段给起始与结束姿态；重复一致性锁，不用近义词改写关键特征。',
      fallback: '模型只支持单参考图时：先合成「人物+环境+产品」标准关键帧，人工确认后逐段图生视频。',
    },
    postProduction: {
      subtitles: '按口播逐句添加字幕，不让视频模型生成文字。',
      brand: '品牌只用真实门头、包装、工牌或证据素材，不生成不存在的资质与荣誉。',
      review: ['授权（肖像/声音/品牌/音乐）', '事实（价格/活动/资质/案例）', '行业禁词', 'AI 生成标识', '发布平台规则'],
    },
  }
}

function indexOfRole (role: string): number {
  return SHOT_ROLES.findIndex(item => item.role === role)
}

function shotIndexEmotion (role: string): string {
  if (role === '三秒钩子') return '被理解'
  if (role === '环境建立') return '安心'
  if (role === '证据镜头') return '信任'
  if (role === '行动收束') return '愿意行动'
  return '好奇'
}

function guessKeyword (action: string): string {
  const match = action.match(/【([^】]+)】/)
  return match ? match[1]! : action.replace(/^(评论|私信|预约|咨询|领取)/, '').trim() || '预约'
}

export interface PromptIssue {
  level: 'error' | 'warn'
  rule: string
  message: string
}

export interface PromptCheck {
  passed: boolean
  duration: number | null
  spokenCount: number
  issues: PromptIssue[]
}

/** 与 Python 检查脚本同口径的校验：时间轴、六项参数、光比、运镜量化、口播、禁词、承接、素材、BPM。 */
export function checkVideoPrompt (text: string, duration?: number): PromptCheck {
  const issues: PromptIssue[] = []
  const segments: Array<[number, number]> = []
  const pattern = /【\s*(\d+(?:\.\d+)?)\s*[-—至]\s*(\d+(?:\.\d+)?)\s*秒/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) segments.push([Number(match[1]), Number(match[2])])
  const inferred = duration ?? (segments.length ? segments[segments.length - 1]![1] : null)
  if (!segments.length) issues.push({ level: 'error', rule: 'timeline', message: '未找到【0-3秒】格式的时间轴' })
  else {
    if (segments[0]![0] !== 0) issues.push({ level: 'error', rule: 'timeline', message: '时间轴必须从 0 秒开始' })
    segments.forEach(([start, end], index) => {
      if (end <= start) issues.push({ level: 'error', rule: 'timeline', message: `第 ${index + 1} 段结束时间必须大于开始时间` })
      const previous = segments[index - 1]
      if (previous && start !== previous[1]) issues.push({ level: 'error', rule: 'timeline', message: `第 ${index} 段结束 ${previous[1]} 秒与第 ${index + 1} 段开始 ${start} 秒不连续` })
    })
    if (inferred !== null && segments[segments.length - 1]![1] !== inferred) {
      issues.push({ level: 'error', rule: 'timeline', message: `时间轴结束于 ${segments[segments.length - 1]![1]} 秒，不等于指定 ${inferred} 秒` })
    }
  }
  const chunks = text.split(/(?=【\s*\d+(?:\.\d+)?\s*[-—至])/).filter(chunk => /【\s*\d+(?:\.\d+)?\s*[-—至]/.test(chunk))
  chunks.forEach((chunk, index) => {
    const missing = SHOT_FIELDS.filter(field => !chunk.includes(field + '：'))
    if (missing.length) issues.push({ level: 'error', rule: 'shot-fields', message: `第 ${index + 1} 镜缺少：${missing.join('、')}` })
    if (!chunk.includes('光比')) issues.push({ level: 'error', rule: 'lighting', message: `第 ${index + 1} 镜光影缺少光比` })
    if (!/(m\/s|米\/秒|秒\/圈|每秒|固定机位|三脚架|斯坦尼康|稳定器|滑轨|手持)/.test(chunk)) {
      issues.push({ level: 'warn', rule: 'camera', message: `第 ${index + 1} 镜运镜可能缺少设备或量化参数` })
    }
  })
  const spoken = [...text.matchAll(/口播：([^\n]+)/g)]
    .map(item => item[1]!)
    .filter(line => !line.includes('无口播'))
    .join('')
  const spokenCount = (spoken.match(/[\u4e00-\u9fff]/g)?.length ?? 0) + (spoken.match(/[A-Za-z0-9]+/g)?.length ?? 0)
  if (inferred !== null) {
    const limit = spokenLimit(inferred)
    if (spokenCount > limit) issues.push({ level: 'error', rule: 'spoken', message: `口播约 ${spokenCount} 字，超过 ${inferred} 秒建议上限 ${limit} 字` })
  }
  for (const word of VIDEO_FORBIDDEN) {
    if (text.includes(word)) issues.push({ level: 'error', rule: 'forbidden', message: `命中行业禁用承诺：${word}` })
  }
  if (!CTA_WORDS.some(word => text.includes(word))) issues.push({ level: 'error', rule: 'cta', message: '缺少评论、私信、预约、咨询或其他可执行承接动作' })
  if (!text.toUpperCase().includes('BPM')) issues.push({ level: 'warn', rule: 'bgm', message: '没有明确 BGM 的 BPM' })
  if (!/@图片\d+/.test(text)) issues.push({ level: 'warn', rule: 'materials', message: '没有找到 @图片N 素材映射' })
  return { passed: !issues.some(issue => issue.level === 'error'), duration: inferred, spokenCount, issues }
}

// ---------------------------------------------------------------------------
// 模型层（可选）：只改写措辞，保留事实与镜头意图。
// ---------------------------------------------------------------------------

function parseSelection (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}

async function refineTimeline (deps: HubDeps, body: Record<string, unknown>, draft: Record<string, unknown>): Promise<unknown> {
  const selection = parseSelection(body.model)
  if (!selection) return { ...draft, refined: false, note: '未选择模型：返回模板提示词' }
  const prompt = [
    `【行业】${String(body.business ?? '')}`, `【目标客户】${String(body.audience ?? '')}`,
    `【时长】${String(draft.duration)} 秒（口播上限 ${String(draft.spokenLimit)} 字）`, `【唯一行动】${String(body.action ?? '')}`,
    `【已确认事实】${(draft.facts as FactSheet).confirmed.join('；') || '无'}`,
    `【禁止使用】${(draft.facts as FactSheet).forbidden.join('；') || '无'}`,
    '【模板】\n' + String(draft.definitions) + '\n' + String(draft.timeline),
  ].join('\n')
  try {
    const text = await deps.llm.complete({
      system: [
        '你把短视频分镜模板改写成更自然、更具体的可直接生成提示词，只输出最终提示词全文。',
        '不得改变：时间轴区间、事实、价格、资质、案例、行动句、人物与素材编号。',
        '不得新增用户没有提供的事实或数字；不得删除每镜的景别/运镜/光影/构图/氛围/情绪六项与光比。',
        '保留【x-y秒｜标题】格式，最后必须包含一个可执行的承接动作。',
      ].join('\n'),
      user: prompt,
      maxTokens: 4000,
      signal: AbortSignal.timeout(120_000),
    }, selection)
    const check = checkVideoPrompt(text, Number(draft.duration) || undefined)
    return { refined: true, model: `${selection.provider}::${selection.model}`, text, check }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ...draft, refined: false, note: `模型改写失败（${selection.provider}::${selection.model}）：${reason}。已返回模板提示词` }
  }
}

// ---------------------------------------------------------------------------
// 模块
// ---------------------------------------------------------------------------

export function createVideoPackageModule (): HubModule {
  return {
    name: 'video-package',
    actions: ['video-package'],
    read: (_deps, action) => {
      if (action !== 'video-package/meta') throw new Error('接口不存在')
      return {
        durations: [...VIDEO_DURATIONS], spokenLimits: VIDEO_DURATIONS.map(duration => ({ duration, limit: spokenLimit(duration) })),
        types: VIDEO_TYPES, presets: VISUAL_PRESETS.map(preset => ({ key: preset.key, label: preset.label })),
        shotFields: SHOT_FIELDS, shotRoles: SHOT_ROLES, ctaWords: CTA_WORDS, forbidden: VIDEO_FORBIDDEN,
      }
    },
    write: async (deps, action, body) => {
      if (action === 'video-package/facts') return buildFactSheet(body as FactInput)
      if (action === 'video-package/ledger') {
        const materials = Array.isArray(body.materials) ? body.materials.map(item => String(item)) : []
        return { ledger: buildMaterialLedger(materials), lock: consistencyLock(typeof body.role === 'string' ? body.role : undefined) }
      }
      if (action === 'video-package/compose') return composeVideoPackage(body as PackageInput)
      if (action === 'video-package/refine') {
        const draft = composeVideoPackage(body as PackageInput)
        return refineTimeline(deps, body, draft)
      }
      if (action === 'video-package/check') {
        const text = String(body.text ?? '')
        if (!text.trim()) throw new Error('请先粘贴要检查的提示词或分镜')
        const duration = Number(body.duration)
        return checkVideoPrompt(text, Number.isFinite(duration) && duration > 0 ? duration : undefined)
      }
      throw new Error('接口不存在')
    },
  }
}
