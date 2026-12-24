/**
 * 制作方案：生产卡、整单报价、一次提交幂等、轮询退避、任务恢复与一文件交付。
 *
 * 熔炼自 Beatra 技能包的工作流纪律（worked-example / price-a-whole-job /
 * deliver-one-file / tasks-and-results / billing-errors-and-recovery / faq）：
 * - 生产卡六要素：做什么、积分（按你填的单价估算）、几笔、每笔一个请求标识、
 *   若停手留下什么、余额不足怎么办。
 * - 一次逻辑付费操作只提交一次：载荷定稿后再生成请求标识，同一载荷重试沿用，
 *   任何参数变化都是新工作。
 * - 轮询 2s 起，5、10 秒后封顶 15 秒；有 deadline 按它，没有则 30 分钟停止主动轮询。
 * - 多段片段拼接成一个文件交付，拼接本身也是卡上的一行。
 *
 * 它依赖的外部 MCP 服务、实时价格卡、积分与账号一律不学：单价由调用方填写，
 * 估算只是算术，不代表服务报价。
 */
import { createHash } from 'node:crypto'
import type { HubModule } from './hub.ts'

/** 可计费的调用类型。 */
export type CallKind = 'image' | 'video' | 'music' | 'speech' | 'compose' | 'social' | 'audio'

export const CALL_KIND_LABELS: Record<CallKind, string> = {
  image: '图片', video: '视频', music: '音乐', speech: '语音', compose: '拼接合成', social: '公开数据查找', audio: '音频后期',
}

/** 一类付费调用会引出另一类：需要整单报价。 */
export const CALL_CHAINS: Array<[CallKind, CallKind]> = [
  ['speech', 'video'], ['image', 'video'], ['video', 'compose'], ['music', 'compose'], ['video', 'audio'],
]

export interface PaidCall {
  kind: CallKind
  label?: string | undefined
  count?: number | undefined
  /** 单价由调用方按自己的服务 / 模型设置填写；缺省表示未定价。 */
  unitCost?: number | undefined
}

export interface WholeJobCheck {
  wholeJob: boolean
  paidCalls: number
  reason: string
}

/**
 * 判断是否需要整单报价：超过 3 次付费调用，或一类调用会引出另一类。
 * @param calls - 本单的付费调用。
 */
export function checkWholeJob (calls: PaidCall[]): WholeJobCheck {
  const paidCalls = calls.reduce((sum, call) => sum + Math.max(1, Math.floor(call.count ?? 1)), 0)
  const kinds = new Set(calls.filter(call => (call.count ?? 1) > 0).map(call => call.kind))
  const chain = CALL_CHAINS.find(([from, to]) => kinds.has(from) && kinds.has(to))
  if (paidCalls > 3) return { wholeJob: true, paidCalls, reason: `本单有 ${paidCalls} 次付费调用（超过 3 次）：用一张卡覆盖全部调用` }
  if (chain) return { wholeJob: true, paidCalls, reason: `「${CALL_KIND_LABELS[chain[0]]}」会引出「${CALL_KIND_LABELS[chain[1]]}」：用一张卡覆盖整条链` }
  return { wholeJob: false, paidCalls, reason: '调用少且互不依赖：每一项各自确认即可' }
}

/** 稳定序列化：键排序，保证同一载荷得到同一摘要。 */
function stableStringify (value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const record = value as Record<string, unknown>
  return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + stableStringify(record[key])).join(',') + '}'
}

/**
 * 生成不透明请求标识：同一载荷稳定，参数一变就不同。
 * @param payload - 已定稿的调用载荷。
 */
export function mintRequestId (payload: unknown): string {
  const digest = createHash('sha256').update(stableStringify(payload)).digest('hex')
  return 'req_' + digest.slice(0, 32)
}

export interface CardLine {
  kind: CallKind
  label: string
  count: number
  unitCost: number | null
  subtotal: number | null
  requestId: string
}

export interface ProductionCard {
  work: string
  lines: CardLine[]
  callCount: number
  estimatedTotal: number | null
  unpriced: number
  wholeJob: WholeJobCheck
  ifStop: string
  ifBalanceShort: string
  fields: string[]
}

export interface CardInput {
  work: string
  calls: PaidCall[]
  ifStop?: string | undefined
  ifBalanceShort?: string | undefined
}

/** 生产卡的六项固定字段。 */
export const CARD_FIELDS = ['做什么', '积分', '几笔', '请求标识', '若就此停手', '若余额不足'] as const

/**
 * 生成生产卡：每行调用各自一个请求标识，总价只是按填写单价的算术和。
 * @param input - 作品说明与调用清单。
 */
export function buildProductionCard (input: CardInput): ProductionCard {
  const work = input.work.trim()
  if (work === '') throw new Error('请先说明这次要做什么')
  if (!input.calls.length) throw new Error('至少列出一项要执行的调用')
  for (const call of input.calls) {
    if (!Object.hasOwn(CALL_KIND_LABELS, call.kind)) throw new Error(`未知的调用类型：${String(call.kind)}`)
    if ((call.count ?? 1) < 1) throw new Error('调用次数必须至少为 1')
    if (call.unitCost !== undefined && !(call.unitCost >= 0)) throw new Error('单价不能为负')
  }
  const lines: CardLine[] = input.calls.map(call => {
    const count = Math.max(1, Math.floor(call.count ?? 1))
    const label = call.label?.trim() || CALL_KIND_LABELS[call.kind]
    const unitCost = call.unitCost === undefined ? null : call.unitCost
    return {
      kind: call.kind, label, count, unitCost,
      subtotal: unitCost === null ? null : Math.round(unitCost * count * 100) / 100,
      requestId: mintRequestId({ work, kind: call.kind, label, count, unitCost }),
    }
  })
  const priced = lines.filter(line => line.subtotal !== null)
  const estimatedTotal = priced.length ? Math.round(priced.reduce((sum, line) => sum + (line.subtotal ?? 0), 0) * 100) / 100 : null
  return {
    work,
    lines,
    callCount: lines.reduce((sum, line) => sum + line.count, 0),
    estimatedTotal,
    unpriced: lines.length - priced.length,
    wholeJob: checkWholeJob(input.calls),
    ifStop: input.ifStop?.trim() || '停手时已完成的产物都保留；还没有产物就如实说「这次还没有花钱买到任何东西」。',
    ifBalanceShort: input.ifBalanceShort?.trim() || '先说明缺口与用途，再给充值入口；充值后只继续未完成项，沿用原请求标识。',
    fields: [...CARD_FIELDS],
  }
}

// ---------------------------------------------------------------------------
// 轮询与恢复
// ---------------------------------------------------------------------------

/** 第 n 次（从 0 起）轮询前等待的秒数：2、5、10，之后封顶 15。 */
export function pollDelay (attempt: number): number {
  return [2, 5, 10][attempt] ?? 15
}

export interface PollPolicy {
  delays: number[]
  maxDelaySec: number
  stopAfterMinutes: number
  rule: string
}

/**
 * 轮询计划：给出前几次间隔与停止规则；有 deadline 时以它为准。
 * @param deadlineAt - 任务返回的截止时间（ISO 字符串，可选）。
 */
export function pollPlan (deadlineAt?: string): PollPolicy {
  const delays = Array.from({ length: 8 }, (_, attempt) => pollDelay(attempt))
  return {
    delays,
    maxDelaySec: 15,
    stopAfterMinutes: 30,
    rule: deadlineAt
      ? `按任务给的截止时间 ${deadlineAt} 停止；到点后报告任务状态与恢复方式，不重复提交。`
      : '没有截止时间时，主动轮询 30 分钟后停止，报告任务状态与恢复方式，不重复提交。',
  }
}

export type TaskVerdict = 'continue' | 'done' | 'stop' | 'check'

/**
 * 任务状态的含义：排队/运行不是失败，终态才停止。
 * @param state - 任务状态字符串。
 */
export function classifyTaskState (state: string): TaskVerdict {
  const value = state.toLowerCase()
  if (['queued', 'running', 'pending', 'waiting'].includes(value)) return 'continue'
  if (['succeeded', 'success', 'done'].includes(value)) return 'done'
  if (['failed', 'canceled', 'cancelled', 'error'].includes(value)) return 'stop'
  return 'check'
}

export interface RecoveryCase {
  case: string
  retry: 'never' | 'same-id' | 'new-id' | 'after-topup'
  steps: string[]
}

/** 常见失败与恢复：哪些沿用原请求标识，哪些必须换新。 */
export const RECOVERY_TABLE: RecoveryCase[] = [
  { case: '幂等冲突', retry: 'never', steps: ['同一请求标识已经提交过：不要重试，先查原任务。'] },
  { case: '限流 / 并发已满', retry: 'same-id', steps: ['按提示等待，参数与请求标识都不变。'] },
  { case: '参数或模型不兼容', retry: 'new-id', steps: ['按报错重新核对可用参数，修正后生成新的请求标识并重新确认。'] },
  { case: '上传授权过期 / MIME 或字节不符', retry: 'new-id', steps: ['申请新的上传授权，重新上传未修改的原文件；已用过的授权不能复用。'] },
  { case: '响应丢失 / 不确定是否成功', retry: 'never', steps: ['先列出最近任务，逐个比对已保存的载荷（模型、素材、参数），确认不是同一项工作后才新建。'] },
  { case: '余额不足', retry: 'after-topup', steps: ['转述返回的公开文案并保留充值链接；用户确认充值后用同一个冻结的请求标识重试。'] },
  { case: '取消后仍继续', retry: 'never', steps: ['取消与终态冲突时任务会继续：只能继续跟踪同一任务，不提交替代任务，也不承诺停止或退款。'] },
]

/**
 * 给一次失败挑出恢复步骤。
 * @param key - 失败类别（见 RECOVERY_TABLE.case）。
 * @param savedPayload - 是否已保存原载荷。
 */
export function recoveryFor (key: string, savedPayload = true): RecoveryCase & { note: string } {
  const row = RECOVERY_TABLE.find(item => item.case === key) ?? {
    case: key, retry: 'never' as const, steps: ['保留错误原文，先核对请求字段，不猜测原因。'],
  }
  const note = savedPayload ? '已保存原载荷：可逐字段比对。' : '没有保存原载荷：只能按任务详情比对，先不重复提交。'
  return { ...row, note }
}

// ---------------------------------------------------------------------------
// 一文件交付
// ---------------------------------------------------------------------------

export interface OneFileClip {
  durationSec: number
  /** 片段本身有声音（口播、对口型）。 */
  keepAudio?: boolean
  lipSynced?: boolean
}

export interface OneFileInput {
  clips: OneFileClip[]
  maxClips?: number | undefined
  maxTotalSec?: number | undefined
  narrationSec?: number | undefined
  music?: { volume?: number; underPresenter?: boolean } | undefined
  subtitles?: Array<{ start: number; end: number; text: string }> | undefined
}

export interface OneFilePlan {
  announcement: string
  joinLine: string
  batches: Array<{ index: number; clipCount: number; durationSec: number }>
  checks: string[]
  issues: string[]
  mutedClips: number[]
  srtShift: { rule: string; example: string }
}

/** 默认上限：片段数取工具 schema 的上限，总长取当前交付上限。 */
export const ONE_FILE_DEFAULTS = { maxClips: 12, maxTotalSec: 120, maxSubtitleChars: 80 }

/**
 * 规划一文件交付：先声明段数与秒数，拼接作为卡上独立一行，再逐项检查。
 * @param input - 片段、旁白、配乐与字幕。
 */
export function planOneFile (input: OneFileInput): OneFilePlan {
  const maxClips = input.maxClips ?? ONE_FILE_DEFAULTS.maxClips
  const maxTotalSec = input.maxTotalSec ?? ONE_FILE_DEFAULTS.maxTotalSec
  const durations = input.clips.map(clip => Math.max(0, clip.durationSec))
  const total = Math.round(durations.reduce((sum, value) => sum + value, 0) * 10) / 10
  const issues: string[] = []
  if (!input.clips.length) issues.push('至少需要一段片段')
  if (total > maxTotalSec) issues.push(`总时长 ${total} 秒超过当前上限 ${maxTotalSec} 秒：请缩短或拆成多条成片`)

  const batches: OneFilePlan['batches'] = []
  if (input.clips.length) {
    const batchCount = Math.ceil(input.clips.length / maxClips)
    for (let index = 0; index < batchCount; index += 1) {
      const slice = durations.slice(index * maxClips, (index + 1) * maxClips)
      batches.push({ index: index + 1, clipCount: slice.length, durationSec: Math.round(slice.reduce((sum, value) => sum + value, 0) * 10) / 10 })
    }
    if (batchCount > 1) issues.push(`片段 ${input.clips.length} 段超过单条上限 ${maxClips} 段：按顺序交付 ${batchCount} 条拼接视频，它们保持独立`)
  }

  const mutedClips = input.clips.map((clip, index) => (clip.keepAudio === true || clip.lipSynced === true) ? -1 : index).filter(index => index >= 0)
  const mutedTotal = mutedClips.reduce((sum, index) => sum + (durations[index] ?? 0), 0)
  if (input.narrationSec !== undefined && input.narrationSec > mutedTotal) {
    issues.push(`旁白 ${input.narrationSec} 秒不能长于无原声片段总时长 ${Math.round(mutedTotal * 10) / 10} 秒：请缩短旁白或增加静音片段`)
  }

  const musicVolume = input.music?.volume ?? 0.25
  if (!(musicVolume > 0 && musicVolume <= 1)) issues.push('配乐音量必须在 (0, 1]')

  for (const [index, cue] of (input.subtitles ?? []).entries()) {
    if ([...cue.text].length > ONE_FILE_DEFAULTS.maxSubtitleChars) issues.push(`第 ${index + 1} 条字幕超过 ${ONE_FILE_DEFAULTS.maxSubtitleChars} 字`)
    if (!(cue.end > cue.start)) issues.push(`第 ${index + 1} 条字幕结束时间必须晚于开始时间`)
  }

  return {
    announcement: `${input.clips.length} 段共约 ${total} 秒，会按故事顺序拼成一条视频交付。`,
    joinLine: `拼接合成 · 1 次 · ${batches.length} 条成片（卡上单独一行，独立请求标识）`,
    batches, checks: [
      '等全部片段成功后再按顺序拼接。',
      '每段结束点取口播结束 + 约 0.3 秒，且不超过片段实际时长。',
      '只有对口型或有声片段保留原声，其余静音。',
      `旁白只铺在静音片段上；配乐默认音量 0.25${input.music?.underPresenter ? '，连续出镜时降到 0.1-0.2' : ''}，会自动避让、收尾与淡出。`,
      '拼接失败时片段仍在：如实说明已花的钱，先修命名的错误，获得同意再重拼。',
    ],
    issues, mutedClips, srtShift: {
      rule: '每条字幕先裁在本片段起止内，再平移「此前累计片段时长 − 本片段起点」。',
      example: '第 2 段起于 5 秒、此前已拼 3 秒：字幕 [5.5, 7] → [3.5, 5]。',
    },
  }
}

/**
 * 把单个片段的字幕平移到成片时间轴。
 * @param cues - 该片段的字幕（相对成片原音轨）。
 * @param clipStartSec - 片段起点。
 * @param clipEndSec - 片段终点。
 * @param cumulativeSec - 此前片段拼接后的累计时长。
 */
export function shiftClipSrt (cues: Array<{ start: number; end: number; text: string }>, clipStartSec: number, clipEndSec: number, cumulativeSec: number): Array<{ start: number; end: number; text: string }> {
  const offset = cumulativeSec - clipStartSec
  return cues
    .filter(cue => cue.end > clipStartSec && cue.start < clipEndSec)
    .map(cue => ({
      start: Math.round((Math.max(cue.start, clipStartSec) + offset) * 100) / 100,
      end: Math.round((Math.min(cue.end, clipEndSec) + offset) * 100) / 100,
      text: cue.text,
    }))
}

// ---------------------------------------------------------------------------
// 模块
// ---------------------------------------------------------------------------

export function createProductionCardModule (): HubModule {
  return {
    name: 'production-card',
    actions: ['production-card'],
    read: (_deps, action) => {
      if (action !== 'production-card/meta') throw new Error('接口不存在')
      return {
        fields: CARD_FIELDS, kinds: CALL_KIND_LABELS, chains: CALL_CHAINS,
        poll: pollPlan(), recovery: RECOVERY_TABLE.map(item => ({ case: item.case, retry: item.retry })),
        oneFile: ONE_FILE_DEFAULTS,
      }
    },
    write: (_deps, action, body) => {
      if (action === 'production-card/build') {
        const calls = Array.isArray(body.calls)
          ? body.calls.flatMap((entry): PaidCall[] => {
            if (!entry || typeof entry !== 'object') return []
            const item = entry as Record<string, unknown>
            return [{
              kind: String(item.kind ?? '') as CallKind,
              label: item.label === undefined ? undefined : String(item.label),
              count: item.count === undefined ? undefined : Number(item.count),
              unitCost: item.unitCost === undefined ? undefined : Number(item.unitCost),
            }]
          })
          : []
        return buildProductionCard({
          work: String(body.work ?? ''), calls,
          ifStop: body.ifStop === undefined ? undefined : String(body.ifStop),
          ifBalanceShort: body.ifBalanceShort === undefined ? undefined : String(body.ifBalanceShort),
        })
      }
      if (action === 'production-card/request-id') return { requestId: mintRequestId(body.payload ?? {}) }
      if (action === 'production-card/poll') {
        if (Array.isArray(body.states)) return { verdicts: body.states.map(state => ({ state: String(state), verdict: classifyTaskState(String(state)) })) }
        const attempt = Math.max(0, Math.floor(Number(body.attempt ?? 0)))
        return { attempt, delaySec: pollDelay(attempt), plan: pollPlan(body.deadlineAt === undefined ? undefined : String(body.deadlineAt)) }
      }
      if (action === 'production-card/one-file') {
        const clips = Array.isArray(body.clips)
          ? body.clips.flatMap((entry): OneFileClip[] => {
            if (typeof entry === 'number') return [{ durationSec: entry }]
            if (!entry || typeof entry !== 'object') return []
            const item = entry as Record<string, unknown>
            return [{ durationSec: Number(item.durationSec ?? 0), keepAudio: item.keepAudio === true, lipSynced: item.lipSynced === true }]
          })
          : []
        return planOneFile({
          clips,
          maxClips: body.maxClips === undefined ? undefined : Number(body.maxClips),
          maxTotalSec: body.maxTotalSec === undefined ? undefined : Number(body.maxTotalSec),
          narrationSec: body.narrationSec === undefined ? undefined : Number(body.narrationSec),
          music: body.music && typeof body.music === 'object' ? body.music as OneFileInput['music'] : undefined,
          subtitles: Array.isArray(body.subtitles) ? body.subtitles as OneFileInput['subtitles'] : undefined,
        })
      }
      if (action === 'production-card/recover') {
        return recoveryFor(String(body.case ?? ''), body.savedPayload !== false)
      }
      throw new Error('接口不存在')
    },
  }
}
