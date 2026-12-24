/**
 * 分镜提示词：镜头六项参数、逐镜细节、口播字数预算、时间轴校验、行业镜头预设
 * 与失败回滚建议。
 *
 * 思路熔炼自数字人直播获客视频技能包（本地工作流，无外部服务）：
 * - 每镜先写「景别 / 运镜 / 光影 / 构图 / 氛围 / 情绪」六项，再写画面动作、口播、
 *   声音与剪辑衔接；运镜必须带设备与量化速度，光影必须带灯位与光比。
 * - 口播上限随时长收紧：15 秒 50 字、30 秒 70 字、60 秒 140 字。
 * - 时间轴从 0 秒开始、连续、无重叠，结束时间等于指定时长。
 * - 生成底片不要求模型写字幕、价格、二维码或 Logo，文字交给后期确定性添加。
 * 该技能包的程序与授权流程不学，这里只有可本地复现的规则与模板。
 */

/** 分镜必备的六项技术参数（固定顺序）。 */
export const SHOT_FIELDS = ['景别', '运镜', '光影', '构图', '氛围', '情绪'] as const

/** 视频类型路由：结构与口播建议。 */
export const VIDEO_TYPE_ROUTES: ReadonlyArray<{ key: string; label: string; guidance: string }> = [
  { key: 'talking', label: '口播类', guidance: '15 秒 1-3 段；口播短句，一个镜头只讲一个结论。' },
  { key: 'narrative', label: '纯叙事类', guidance: '15 秒 7-10 个短镜头，用环境、动作和证据物完成叙事。' },
  { key: 'drama', label: '轻剧情类', guidance: '每 15 秒一个片段，人物、服装、空间、道具、光向与动作保持连续。' },
  { key: 'product', label: '产品/服务展示类', guidance: '需求钩子 → 细节证据 → 使用场景 → 选择理由 → 行动句。' },
]

/**
 * 口播字数上限。时长不是有限正数时返回最紧的 50 字上限。
 * @param durationSec - 成片时长（秒）。
 */
export function spokenLimit(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 50
  return durationSec <= 15 ? 50 : durationSec <= 30 ? 70 : Math.round(durationSec / 60 * 140)
}

/** 镜头任务：推荐景别与每镜动作上限。 */
export const SHOT_ROLES: ReadonlyArray<{ role: string; framing: string; maxActions: number; purpose: string }> = [
  { role: '三秒钩子', framing: '中近景或特写', maxActions: 1, purpose: '点明客户需求时刻' },
  { role: '环境建立', framing: '全景或广角', maxActions: 1, purpose: '证明真实经营场景' },
  { role: '服务过程', framing: '中景或近景', maxActions: 1, purpose: '展示动作、流程' },
  { role: '产品细节', framing: '微距或特写', maxActions: 1, purpose: '呈现可核验细节' },
  { role: '证据镜头', framing: '固定近景', maxActions: 1, purpose: '展示真实资料、样本' },
  { role: '行动收束', framing: '中近景', maxActions: 1, purpose: '说清下一步' },
]

/** 行业镜头预设：调色、灯位光比、量化运镜与 BGM。 */
export const LENS_PRESETS: ReadonlyArray<{ key: string; label: string; color: string; light: string; camera: string; bgm: string }> = [
  { key: 'brand', label: '品牌直播间', color: '品牌色科技调，肤色自然不过度磨皮', light: '虚拟正面柔光 + 左右轮廓灯，光比 2:1', camera: '虚拟机位固定中景 + 0.12 米/秒数字缓推', bgm: '低音量商业电子乐 96-108BPM' },
  { key: 'documentary', label: '真人采集纪实', color: '中性白纪实调', light: '正前方大柔光箱 + 左右 45 度补光，光比 1.5:1', camera: '电影机三脚架固定半身 + 滑轨横移 0.1 米/秒', bgm: '理性科技氛围 84-98BPM' },
  { key: 'control', label: '中控值守', color: '深蓝灰控制室调，屏幕清晰', light: '屏幕环境光 + 右后方蓝色轮廓灯，光比 2.2:1', camera: '稳定器横移 0.22 米/秒 + 定机位特写', bgm: '稳健脉冲电子乐 100-114BPM' },
]

/** 失败回滚：现象 → 第一步处理。 */
export const FAILURE_ROLLBACK: ReadonlyArray<{ symptom: string; fix: string }> = [
  { symptom: '人脸漂移', fix: '减少同段动作，固定正面关键帧和发型服装。' },
  { symptom: '场景漂移', fix: '用环境全景做首帧，减少虚构空间形容词。' },
  { symptom: '产品变形', fix: '产品单独生成特写，再与人物镜头剪辑组合。' },
  { symptom: '手部异常', fix: '缩短动作、遮挡不必要手指细节，或改用工具近景。' },
  { symptom: '文字乱码', fix: '删除模型写字要求，改由剪辑软件添加。' },
  { symptom: '镜头不连续', fix: '锁定上一段末帧、光向和动作结束姿态后重做下一段。' },
]

/** 工具适配：哪些内容不可变、哪些可转换。 */
export const TOOL_ADAPTATION = {
  invariant: ['真实事实', '授权边界', '人物身份', '场景结构', '产品外观', '时间轴', '口播', '行动句'],
  convertible: ['参考图调用语法', '单段时长', '镜头组合方式', '参数顺序', '模型专用负面词'],
  rule: '禁止为了适配工具而改变价格、资质、项目效果、产品参数、客户案例或场地事实。',
} as const

/** 一镜的输入。 */
export interface ShotInput {
  from: number
  to: number
  title: string
  framing?: string
  camera?: string
  light?: string
  composition?: string
  atmosphere?: string
  emotion?: string
  action?: string
  spoken?: string
  sound?: string
  transition?: string
}

/**
 * 生成一镜的提示词：六项参数在前，随后是画面动作、口播、声音与剪辑衔接。
 * 没写的参数保留占位，不自动编造。
 * @param shot - 本镜内容。
 */
export function buildShotPrompt(shot: ShotInput): string {
  const lines: Array<[string, string | undefined]> = [
    ['景别', shot.framing], ['运镜', shot.camera], ['光影', shot.light],
    ['构图', shot.composition], ['氛围', shot.atmosphere], ['情绪', shot.emotion],
  ]
  return [
    `【${shot.from}-${shot.to}秒｜${shot.title}】`,
    ...lines.map(([label, value]) => `${label}：${value?.trim() || '（待填写）'}。`),
    `画面与动作：${shot.action?.trim() || '（待填写：本镜只安排一个主要动作，写明起始与结束姿态）'}。`,
    `口播：${shot.spoken?.trim() || '无口播，保留现场动作声。'}`,
    `声音：${shot.sound?.trim() || 'BGM 贯穿但不盖过人声；只配与动作对位的必要音效。'}`,
    `剪辑：${shot.transition?.trim() || '以上一镜动作结束点匹配剪切'}；生成底片无字幕、无价格贴、无二维码、无新增 Logo。`,
  ].join('\n')
}

/** 分镜校验结果。 */
export interface ShotPromptCheck {
  passed: boolean
  segments: number
  spokenCount: number
  spokenLimit: number | null
  issues: Array<{ level: 'error' | 'warn'; rule: string; message: string }>
}

/** 行业禁用承诺（成品口播、字幕、标题、行动句中不得出现）。 */
export const FORBIDDEN_CLAIMS = ['全网第一', '行业第一', '最好', '最强', '顶级', '百分之百', '100%', '保证成交', '保证获客', '必爆', '稳赚', '零风险', '永久有效', '一次见效'] as const

/** 可执行承接动作关键词：结尾至少命中一个。 */
export const CTA_WORDS = ['评论', '私信', '预约', '咨询', '到店', '团购', '报名', '试用', '领取', '下单', '查看'] as const

/**
 * 校验分镜提示词。
 * @param text - 完整提示词文本。
 * @param durationSec - 指定时长；缺省取最后一段时间轴。
 */
export function checkShotPrompt(text: string, durationSec?: number): ShotPromptCheck {
  const issues: ShotPromptCheck['issues'] = []
  const segments: Array<[number, number]> = []
  for (const match of text.matchAll(/【\s*(\d+(?:\.\d+)?)\s*[-—至]\s*(\d+(?:\.\d+)?)\s*秒/gu)) {
    segments.push([Number(match[1]), Number(match[2])])
  }
  // 指定时长必须是有限正数，否则按时间轴推断，并给出可读错误。
  const durationValid = durationSec === undefined || (Number.isFinite(durationSec) && durationSec > 0)
  if (!durationValid) issues.push({ level: 'error', rule: 'timeline', message: `指定时长 ${String(durationSec)} 不是有效数字：需为有限正数` })
  const inferred = (durationValid ? durationSec : undefined) ?? (segments.length > 0 ? segments[segments.length - 1]![1] : undefined)
  if (segments.length === 0) {
    issues.push({ level: 'error', rule: 'timeline', message: '未找到【0-3秒】格式的时间轴' })
  } else {
    if (segments[0]![0] !== 0) issues.push({ level: 'error', rule: 'timeline', message: '时间轴必须从 0 秒开始' })
    for (const [index, [start, end]] of segments.entries()) {
      if (end <= start) issues.push({ level: 'error', rule: 'timeline', message: `第 ${index + 1} 段结束时间必须大于开始时间` })
      const previous = segments[index - 1]
      if (previous && start !== previous[1]) issues.push({ level: 'error', rule: 'timeline', message: `第 ${index} 段结束 ${previous[1]} 秒与第 ${index + 1} 段开始 ${start} 秒不连续` })
    }
    if (inferred !== undefined && segments[segments.length - 1]![1] !== inferred) {
      issues.push({ level: 'error', rule: 'timeline', message: `时间轴结束于 ${segments[segments.length - 1]![1]} 秒，不等于指定 ${inferred} 秒` })
    }
  }
  const chunks = text.split(/(?=【\s*\d+(?:\.\d+)?\s*[-—至])/u).filter(chunk => /【\s*\d+(?:\.\d+)?\s*[-—至]/u.test(chunk))
  for (const [index, chunk] of chunks.entries()) {
    const missing = SHOT_FIELDS.filter(field => !chunk.includes(`${field}：`))
    if (missing.length > 0) issues.push({ level: 'error', rule: 'shot-fields', message: `第 ${index + 1} 镜缺少：${missing.join('、')}` })
    if (!chunk.includes('光比')) issues.push({ level: 'error', rule: 'lighting', message: `第 ${index + 1} 镜光影缺少光比` })
    if (!/(m\/s|米\/秒|秒\/圈|每秒|固定机位|三脚架|斯坦尼康|稳定器|滑轨|手持)/u.test(chunk)) {
      issues.push({ level: 'warn', rule: 'camera', message: `第 ${index + 1} 镜运镜可能缺少设备或量化参数` })
    }
  }
  const spoken = [...text.matchAll(/口播：([^\n]+)/gu)]
    .map(match => match[1] ?? '')
    .filter(line => !line.includes('无口播'))
    .join('')
  const spokenCount = (spoken.match(/[\u4e00-\u9fff]/gu) ?? []).length + (spoken.match(/[A-Za-z0-9]+/gu) ?? []).length
  const limit = inferred !== undefined ? spokenLimit(inferred) : null
  if (limit !== null && spokenCount > limit) issues.push({ level: 'error', rule: 'spoken', message: `口播约 ${spokenCount} 字，超过 ${inferred} 秒建议上限 ${limit} 字` })
  for (const word of FORBIDDEN_CLAIMS) {
    if (text.includes(word)) issues.push({ level: 'error', rule: 'forbidden', message: `命中行业禁用承诺：${word}` })
  }
  if (!CTA_WORDS.some(word => text.includes(word))) issues.push({ level: 'error', rule: 'cta', message: '缺少评论、私信、预约、咨询或其他可执行承接动作' })
  if (!text.toUpperCase().includes('BPM')) issues.push({ level: 'warn', rule: 'bgm', message: '没有明确 BGM 的 BPM' })
  if (!/@图片\d+/u.test(text)) issues.push({ level: 'warn', rule: 'materials', message: '没有找到 @图片N 素材映射' })
  return { passed: !issues.some(issue => issue.level === 'error'), segments: segments.length, spokenCount, spokenLimit: limit, issues }
}
