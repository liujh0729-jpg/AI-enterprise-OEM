/**
 * 拆解文档：把一份板面数据渲染成可独立阅读的 teardown.md，并交叉核对选择。
 *
 * 章节顺序照上游 references/teardown.md：我在看什么、风格 DNA、结构、更多发现
 * （六个镜头分组全部列出）、做一个类似的（carry / look / sound 行、工具箱、
 * 制作顺序、节拍表、素材）、我说不清的（含两个计数）。
 *
 * 渲染是纯函数；缺字段抛可读错误（`拆解数据 board.recipe.duration：...`），
 * 引用台账里不存在的命题也抛错。auditBoard 只核对“排位与更多发现都指向
 * supported 的命题”，不读图片、不改文字。
 *
 * @module reverse/teardown
 */
import type { AuditVerdict, EvidenceKind } from './contract.js'
import type { ClaimLedger, ClaimTallies } from './claims.js'

/** 六个固定的镜头分组（证据台账的 lens）。 */
export type Lens = 'edit-rhythm' | 'camera-staging' | 'colour-light' | 'sound-music' | 'type-graphics' | 'writing-structure'

/** 分组 id 与显示名；全部六组在拆解里都要出现。 */
export const LENSES: readonly { readonly id: Lens; readonly label: string }[] = [
  { id: 'edit-rhythm', label: '剪辑节奏' },
  { id: 'camera-staging', label: '机位与场面调度' },
  { id: 'colour-light', label: '色彩与光线' },
  { id: 'sound-music', label: '声音与音乐' },
  { id: 'type-graphics', label: '字体与图形' },
  { id: 'writing-structure', label: '文案与结构' },
]

/** 工具箱里的角色。 */
export const TOOLBOX_ROLES: readonly string[] = ['scene', 'stills', 'motion', 'voice', 'music', 'type', 'edit']

/** 声音的三个层：每层必须有且只有一行。 */
export const SOUND_LAYERS: readonly string[] = ['voice', 'music', 'effects']

/** 一个结构段落（时间码与名字）。 */
export interface TeardownSection {
  readonly start: number
  readonly end: number
  readonly name: string
  readonly kind?: string
}

/** carry 行：一条排位命题如何带到新片。 */
export interface CarryRow {
  readonly choice: string
  readonly rule: string
  readonly make: string
  readonly check: string
  readonly free: string
}

/** look 行：一类画面在参考片与新片里的做法与差距。 */
export interface LookRow {
  readonly class: string
  readonly reference: string
  readonly ours: string
  readonly finish: string
  readonly role: string
  readonly gap: string
  readonly beats?: readonly string[]
}

/** sound 行：声音的层。 */
export interface SoundRow {
  readonly layer: string
  readonly reference: string
  readonly ours: string
  readonly role: string
  readonly gap: string
}

/** 工具箱行：新片要用到的工具。 */
export interface ToolboxRow {
  readonly role: string
  readonly use: string
  readonly route: string
  readonly check: string
}

/** 制作顺序的一步。 */
export interface BuildRow {
  readonly step: string
  readonly role: string
  readonly makes: string
  readonly check: string
}

/** 节拍表的一行（新片自己的时钟）。 */
export interface BeatRow {
  readonly start: number
  readonly end: number
  readonly beat: string
  readonly action: string
}

/** 素材行：某个节拍要准备什么。 */
export interface MaterialRow {
  readonly beat: string
  readonly what: string
  readonly count: number
  readonly role: string
  readonly how: string
}

/** 新片的制作计划。 */
export interface TeardownRecipe {
  readonly premise: string
  readonly duration: number
  readonly carry: readonly CarryRow[]
  readonly look: readonly LookRow[]
  readonly sound: readonly SoundRow[]
  readonly toolbox: readonly ToolboxRow[]
  readonly build: readonly BuildRow[]
}

/** 收尾特写：保留的一张细节图与说明。 */
export interface CloserRow {
  readonly start: number
  readonly end: number
  readonly src: string
  readonly caption: string
}

/** 板面数据：拆解与交叉核对共用的输入。 */
export interface TeardownBoard {
  readonly form: string
  /** 一句话结论（thesis）：只由已支持的发现写成。 */
  readonly summary: string
  /** 覆盖与局限：单位、理由、预算、采样、步长、下钻范围都在这一句里。 */
  readonly coverage: string
  readonly sections: readonly TeardownSection[]
  /** 3–6 个排位命题 id，最强在前。 */
  readonly choices: readonly string[]
  /** 更多发现：按镜头分组，六组全部显示（空组写破折号）。 */
  readonly findings: Readonly<Partial<Record<Lens, readonly string[]>>>
  readonly recipe: TeardownRecipe
  readonly beat_sheet: readonly BeatRow[]
  readonly materials: readonly MaterialRow[]
  readonly unknowns: readonly string[]
  readonly closer?: readonly CloserRow[]
  readonly rechecks?: readonly { readonly claim: string; readonly note: string }[]
}

/** 交叉核对结果：问题清单与台账计数。 */
export interface BoardAudit {
  readonly ok: boolean
  readonly problems: readonly string[]
  readonly tallies: ClaimTallies
}

const TIMECODE = /\b\d{1,2}:[0-5]\d\b/

function fail (path: string, message: string): never {
  throw new Error(`拆解数据 ${path}：${message}`)
}

function obj (value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(path, '必须是对象')
  return value as Record<string, unknown>
}

function text (value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') fail(path, '必须是非空文本')
  return value
}

function arr (value: unknown, path: string, minimum = 0): readonly unknown[] {
  if (!Array.isArray(value) || value.length < minimum) fail(path, `必须是至少 ${minimum} 项的数组`)
  return value
}

function num (value: unknown, path: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) {
    fail(path, `必须是 ${minimum}–${maximum} 之间的有限数字`)
  }
  return value
}

function idList (value: unknown, path: string, minimum: number): readonly string[] {
  const rows = arr(value, path, minimum)
  const ids = rows.map((row, i) => text(row, `${path}[${i}]`))
  if (new Set(ids).size !== ids.length) fail(path, '不得重复')
  return ids
}

/**
 * 校验板面数据的必填字段与取值范围。
 * @param value - 任意值（通常来自 board.json）。
 * @returns 校验通过的板面数据。
 * @throws 可读错误：路径加原因。
 */
export function validateBoard (value: unknown): TeardownBoard {
  const b = obj(value, 'board')
  text(b['form'], 'board.form')
  text(b['summary'], 'board.summary')
  text(b['coverage'], 'board.coverage')

  const sections = arr(b['sections'], 'board.sections', 1)
  let previousEnd = 0
  sections.forEach((row, i) => {
    const path = `board.sections[${i}]`
    const o = obj(row, path)
    const start = num(o['start'], `${path}.start`, previousEnd, Number.MAX_SAFE_INTEGER)
    const end = num(o['end'], `${path}.end`, start, Number.MAX_SAFE_INTEGER)
    if (end <= start) fail(`${path}.end`, '必须大于 start')
    text(o['name'], `${path}.name`)
    if (o['kind'] !== undefined) text(o['kind'], `${path}.kind`)
    previousEnd = end
  })

  const choices = idList(b['choices'], 'board.choices', 3)
  if (choices.length > 6) fail('board.choices', '最多 6 个排位命题')

  const findings = obj(b['findings'], 'board.findings')
  const lensIds = new Set<string>(LENSES.map(lens => lens.id))
  for (const [key, ids] of Object.entries(findings)) {
    if (!lensIds.has(key)) fail(`board.findings.${key}`, `未知的镜头分组，只能是 ${[...lensIds].join('/')}`)
    idList(ids, `board.findings.${key}`, 0)
  }

  const r = obj(b['recipe'], 'board.recipe')
  text(r['premise'], 'board.recipe.premise')
  const duration = num(r['duration'], 'board.recipe.duration', 1, 3600)

  const beats = arr(b['beat_sheet'], 'board.beat_sheet', 1)
  const beatNames: string[] = []
  let beatEnd = 0
  beats.forEach((row, i) => {
    const path = `board.beat_sheet[${i}]`
    const o = obj(row, path)
    const start = num(o['start'], `${path}.start`, beatEnd, duration)
    const end = num(o['end'], `${path}.end`, start, duration)
    if (end <= start) fail(`${path}.end`, '必须大于 start')
    beatNames.push(text(o['beat'], `${path}.beat`))
    text(o['action'], `${path}.action`)
    beatEnd = end
  })

  const carry = arr(r['carry'], 'board.recipe.carry', 1)
  const carried: string[] = []
  carry.forEach((row, i) => {
    const path = `board.recipe.carry[${i}]`
    const o = obj(row, path)
    const choice = text(o['choice'], `${path}.choice`)
    if (!choices.includes(choice)) fail(`${path}.choice`, `必须是排位命题之一：${choice}`)
    carried.push(choice)
    for (const key of ['make', 'check', 'free']) text(o[key], `${path}.${key}`)
    const rule = text(o['rule'], `${path}.rule`)
    if (TIMECODE.test(rule)) fail(`${path}.rule`, '规则写的是关系，不写本片的具体时钟时间；换主题、换时长也要成立')
  })
  if (new Set(carried).size !== carried.length) fail('board.recipe.carry', '每条排位命题只能有一行')
  const uncarried = choices.filter(choice => !carried.includes(choice))
  if (uncarried.length > 0) fail('board.recipe.carry', `缺少这些排位命题的行：${uncarried.join('，')}`)

  const roles: string[] = []
  arr(r['toolbox'], 'board.recipe.toolbox', 1).forEach((row, i) => {
    const path = `board.recipe.toolbox[${i}]`
    const o = obj(row, path)
    const role = text(o['role'], `${path}.role`)
    if (!TOOLBOX_ROLES.includes(role)) fail(`${path}.role`, `必须是 ${TOOLBOX_ROLES.join('/')}`)
    roles.push(role)
    for (const key of ['use', 'route', 'check']) text(o[key], `${path}.${key}`)
  })
  if (new Set(roles).size !== roles.length) fail('board.recipe.toolbox', '角色不得重复')

  const lookClasses: string[] = []
  arr(r['look'], 'board.recipe.look', 1).forEach((row, i) => {
    const path = `board.recipe.look[${i}]`
    const o = obj(row, path)
    lookClasses.push(text(o['class'], `${path}.class`))
    for (const key of ['reference', 'ours', 'finish', 'gap']) text(o[key], `${path}.${key}`)
    const role = text(o['role'], `${path}.role`)
    if (!TOOLBOX_ROLES.includes(role)) fail(`${path}.role`, `必须是 ${TOOLBOX_ROLES.join('/')}`)
    if (o['beats'] !== undefined) {
      arr(o['beats'], `${path}.beats`, 1).forEach((beat, j) => {
        const name = text(beat, `${path}.beats[${j}]`)
        if (!beatNames.includes(name)) fail(`${path}.beats[${j}]`, `节拍表里没有 ${name}`)
      })
    }
  })
  if (new Set(lookClasses).size !== lookClasses.length) fail('board.recipe.look', '画面类别不得重复')

  const layers: string[] = []
  const sound = arr(r['sound'], 'board.recipe.sound', 3)
  if (sound.length !== 3) fail('board.recipe.sound', '必须正好三行：voice、music、effects')
  sound.forEach((row, i) => {
    const path = `board.recipe.sound[${i}]`
    const o = obj(row, path)
    const layer = text(o['layer'], `${path}.layer`)
    if (!SOUND_LAYERS.includes(layer)) fail(`${path}.layer`, `必须是 ${SOUND_LAYERS.join('/')}`)
    layers.push(layer)
    for (const key of ['reference', 'ours', 'role', 'gap']) text(o[key], `${path}.${key}`)
  })
  if (new Set(layers).size !== layers.length) fail('board.recipe.sound', '每层只能有一行')

  arr(r['build'], 'board.recipe.build', 1).forEach((row, i) => {
    const path = `board.recipe.build[${i}]`
    const o = obj(row, path)
    text(o['step'], `${path}.step`)
    const role = text(o['role'], `${path}.role`)
    if (role !== 'plan' && role !== 'check' && !roles.includes(role)) {
      fail(`${path}.role`, `必须是 plan、check 或工具箱角色：${role}`)
    }
    for (const key of ['makes', 'check']) text(o[key], `${path}.${key}`)
  })

  arr(b['materials'], 'board.materials', 1).forEach((row, i) => {
    const path = `board.materials[${i}]`
    const o = obj(row, path)
    const beat = text(o['beat'], `${path}.beat`)
    if (beat !== 'all' && !beatNames.includes(beat)) fail(`${path}.beat`, `节拍表里没有 ${beat}（或写 all）`)
    text(o['what'], `${path}.what`)
    const count = o['count']
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) fail(`${path}.count`, '必须是正整数')
    const role = text(o['role'], `${path}.role`)
    if (!roles.includes(role)) fail(`${path}.role`, `必须是工具箱里已有的角色：${role}`)
    text(o['how'], `${path}.how`)
  })

  arr(b['unknowns'], 'board.unknowns', 0).forEach((item, i) => text(item, `board.unknowns[${i}]`))

  if (b['closer'] !== undefined) {
    arr(b['closer'], 'board.closer', 1).forEach((row, i) => {
      const path = `board.closer[${i}]`
      const o = obj(row, path)
      num(o['start'], `${path}.start`, 0, Number.MAX_SAFE_INTEGER)
      num(o['end'], `${path}.end`, 0, Number.MAX_SAFE_INTEGER)
      text(o['src'], `${path}.src`)
      text(o['caption'], `${path}.caption`)
    })
  }
  if (b['rechecks'] !== undefined) {
    arr(b['rechecks'], 'board.rechecks', 0).forEach((row, i) => {
      const path = `board.rechecks[${i}]`
      const o = obj(row, path)
      text(o['claim'], `${path}.claim`)
      text(o['note'], `${path}.note`)
    })
  }
  return b as unknown as TeardownBoard
}

function timecode (seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds - minutes * 60
  const fixed = Number.isInteger(rest) ? String(rest).padStart(2, '0') : rest.toFixed(2).padStart(5, '0')
  return `${minutes}:${fixed}`
}

function cell (value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim()
}

function row (values: readonly string[]): string {
  return `| ${values.map(cell).join(' | ')} |`
}

function claimLine (id: string, ledger: ClaimLedger): string {
  const record = ledger.get(id)
  if (record === undefined) throw new Error(`拆解引用了台账里没有的命题：${id}`)
  const { claim } = record
  const bits = [`**${claim.id}**（${claim.kind}）${cell(claim.proposition)}`]
  if ((claim.spans ?? []).length > 0) {
    bits.push(`@ ${(claim.spans ?? []).map(span => `${timecode(span.start)}–${timecode(span.end)}`).join('，')}`)
  }
  if (claim.citations.length > 0) bits.push(`← ${claim.citations.map(cell).join('，')}`)
  if (claim.confidence !== undefined) bits.push(`置信：${cell(claim.confidence)}`)
  return bits.join(' · ')
}

/**
 * 渲染拆解文档。
 * @param board - 板面数据（未校验的也行，缺字段抛可读错误）。
 * @param ledger - 证据台账：命题正文与计数都从它取。
 * @returns Markdown 文本。
 */
export function renderTeardown (board: unknown, ledger: ClaimLedger): string {
  const b = validateBoard(board)
  const lines: string[] = [`# 拆解 · ${cell(b.form)}`, '']

  lines.push('## 1 · 我在看什么？', '')
  lines.push(`**一句话结论**：${cell(b.summary)}`, '')
  lines.push(`- 覆盖与局限：${cell(b.coverage)}`, '')

  lines.push('## 2 · 风格 DNA', '', '排位 3–6 条，最强在前；每条都必须是盲审为 supported 的命题。', '')
  b.choices.forEach((id, i) => lines.push(`${i + 1}. ${claimLine(id, ledger)}`))
  lines.push('')

  lines.push('## 3 · 结构', '', row(['起', '止', '段落']), row(['---', '---', '---']))
  for (const section of b.sections) {
    lines.push(row([timecode(section.start), timecode(section.end), section.kind === undefined ? section.name : `${section.name}（${section.kind}）`]))
  }
  lines.push('')

  lines.push('## 4 · 更多发现', '', '六个镜头分组全部列出，空组写破折号；只放 supported 的额外命题，排位里已覆盖的只做交叉引用。', '')
  for (const lens of LENSES) {
    lines.push(`### ${lens.label}`, '')
    const ids = b.findings[lens.id] ?? []
    if (ids.length === 0) lines.push('- —')
    else for (const id of ids) lines.push(`- ${claimLine(id, ledger)}`)
    lines.push('')
  }

  const r = b.recipe
  lines.push('## 5 · 做一个类似的', '')
  lines.push(`- 前提：${cell(r.premise)}`)
  lines.push(`- 新片时长：${r.duration} 秒`, '')
  lines.push('这是为新素材做的计划，不是关于参考片如何制作的断言。', '')

  lines.push('### 带走的规则（carry）', '', row(['命题', '规则', '制作', '检查', '自由']), row(['---', '---', '---', '---', '---']))
  for (const carry of r.carry) lines.push(row([carry.choice, carry.rule, carry.make, carry.check, carry.free]))
  lines.push('')

  lines.push('### 画面（look）', '', row(['类别', '参考片', '我们的', '完成度', '角色', '差距']), row(['---', '---', '---', '---', '---', '---']))
  for (const look of r.look) lines.push(row([look.class, look.reference, look.ours, look.finish, look.role, look.gap]))
  lines.push('')

  lines.push('### 声音（sound）', '', row(['层', '参考片', '我们的', '角色', '差距']), row(['---', '---', '---', '---', '---']))
  for (const sound of r.sound) lines.push(row([sound.layer, sound.reference, sound.ours, sound.role, sound.gap]))
  lines.push('')

  lines.push('### 工具箱（toolbox）', '', row(['角色', '用途', '路线', '检查']), row(['---', '---', '---', '---']))
  for (const tool of r.toolbox) lines.push(row([tool.role, tool.use, tool.route, tool.check]))
  lines.push('')

  lines.push('### 制作顺序（build）', '')
  r.build.forEach((step, i) => lines.push(`${i + 1}. **${cell(step.step)}** · ${cell(step.role)} · 产出：${cell(step.makes)} · 检查：${cell(step.check)}`))
  lines.push('')

  lines.push('### 节拍表（beat sheet）', '', row(['起', '止', '节拍', '动作']), row(['---', '---', '---', '---']))
  for (const beat of b.beat_sheet) lines.push(row([timecode(beat.start), timecode(beat.end), beat.beat, beat.action]))
  lines.push('')

  lines.push('### 素材（materials）', '', row(['节拍', '素材', '数量', '角色', '做法']), row(['---', '---', '---', '---', '---']))
  for (const material of b.materials) lines.push(row([material.beat, material.what, String(material.count), material.role, material.how]))
  lines.push('')

  if ((b.closer ?? []).length > 0) {
    lines.push('### 收尾特写（closer）', '')
    for (const closer of b.closer ?? []) {
      lines.push(`- ${timecode(closer.start)}–${timecode(closer.end)} · ${cell(closer.src)} · ${cell(closer.caption)}`)
    }
    lines.push('')
  }
  if ((b.rechecks ?? []).length > 0) {
    lines.push('### 复查（rechecks）', '')
    for (const recheck of b.rechecks ?? []) lines.push(`- **${cell(recheck.claim)}**：${cell(recheck.note)}`)
    lines.push('')
  }

  lines.push('## 6 · 我说不清的', '')
  if (b.unknowns.length === 0) lines.push('没有未决问题。')
  else for (const unknown of b.unknowns) lines.push(`- ${cell(unknown)}`)
  lines.push('')

  const tallies = ledger.tallies()
  const supportedByKind: Record<EvidenceKind, number> = { measured: 0, seen: 0, inferred: 0, unknown: 0 }
  for (const record of ledger.list({ verdict: 'supported' })) supportedByKind[record.claim.kind] += 1
  const verdict = (name: AuditVerdict): number => tallies.byVerdict[name]
  lines.push('### 计数', '')
  lines.push(`- 已支持的命题按类型：measured ${supportedByKind.measured}，seen ${supportedByKind.seen}，inferred ${supportedByKind.inferred}，unknown ${supportedByKind.unknown}`)
  lines.push(`- 全部已审命题按结论：supported ${verdict('supported')}，contradicted ${verdict('contradicted')}，not shown ${verdict('not shown')}`)
  if (tallies.unaudited > 0) lines.push(`- 尚未盲审：${tallies.unaudited}（拆解只应引用已审的命题）`)
  lines.push('', '被排除（contradicted / not shown）的命题连同其推论不进入本文档，只在计数里保留。')
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

/**
 * 交叉核对板面与台账：每个排位/更多发现都必须是 supported 的命题，
 * 每条 supported 命题（unknown 局限除外）恰好出现一次。
 * @param board - 板面数据。
 * @param ledger - 证据台账。
 * @returns 是否通过、问题清单与计数。
 */
export function auditBoard (board: unknown, ledger: ClaimLedger): BoardAudit {
  const b = validateBoard(board)
  const problems: string[] = []
  const selected: string[] = []

  const check = (id: string, path: string): void => {
    const record = ledger.get(id)
    if (record === undefined) {
      problems.push(`${path}：台账里没有 ${id}`)
    } else if (record.verdict !== 'supported') {
      problems.push(`${path}：${id} 的结论是 ${record.verdict ?? '尚未盲审'}，未支持不得引用`)
    }
    selected.push(id)
  }

  b.choices.forEach((id, i) => check(id, `choices[${i}]`))
  for (const [lens, ids] of Object.entries(b.findings)) {
    (ids ?? []).forEach((id, i) => check(id, `findings.${lens}[${i}]`))
  }
  for (const record of ledger.list({ verdict: 'supported' })) {
    if (record.claim.kind === 'unknown') continue
    const count = selected.filter(id => id === record.claim.id).length
    if (count === 0) problems.push(`${record.claim.id} 已支持，但没有出现在排位或更多发现里`)
    if (count > 1) problems.push(`${record.claim.id} 重复出现 ${count} 次`)
  }
  return { ok: problems.length === 0, problems, tallies: ledger.tallies() }
}
