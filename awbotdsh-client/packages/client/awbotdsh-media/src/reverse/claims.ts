/**
 * 证据台账：claims.jsonl 的结构校验、查询、盲审结论与计数。
 *
 * 台账只管结构与地址，不管真伪：id 唯一、命题非空、类型合法、measured/seen
 * 必须带引用、时间码为正且按序。一条命题是否成立由 audit.ts 的盲审定，这里
 * 只记录结论并计数。
 *
 * @module reverse/claims
 */
import type { AuditVerdict, EvidenceClaim, EvidenceKind } from './contract.js'

/** 四种证据类型，按稳定顺序排列（计数时含零项）。 */
export const CLAIM_KINDS: readonly EvidenceKind[] = ['measured', 'seen', 'inferred', 'unknown']

/** 三种盲审结论。 */
export const AUDIT_VERDICTS: readonly AuditVerdict[] = ['supported', 'contradicted', 'not shown']

/** 单条命题（含结论）序列化后的最大字节数：超过就拆成更小的命题。 */
export const MAX_CLAIM_BYTES = 32 * 1024 - 1

const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/
const CLAIM_FIELDS: ReadonlySet<string> = new Set([
  'id', 'proposition', 'kind', 'spans', 'citations', 'confidence', 'why',
])

/** 台账里的一行：命题本身，加上可选的盲审结论。 */
export interface ClaimRecord {
  readonly claim: EvidenceClaim
  readonly verdict?: AuditVerdict
}

/** add() 的输入：裸命题，或已带结论的一行。 */
export type ClaimInput = EvidenceClaim | ClaimRecord

/** 查询过滤。 */
export interface ClaimFilters {
  readonly kind?: EvidenceKind
  /** 指定结论；`unaudited` 只留尚未盲审的行。 */
  readonly verdict?: AuditVerdict | 'unaudited'
  readonly idPrefix?: string
  /** 只要还没结论的行。 */
  readonly needsAudit?: boolean
}

/** 计数：按类型、按结论，以及尚未盲审的条数。 */
export interface ClaimTallies {
  readonly total: number
  readonly byKind: Readonly<Record<EvidenceKind, number>>
  readonly byVerdict: Readonly<Record<AuditVerdict, number>>
  readonly unaudited: number
}

/** 证据台账。所有写操作先整批校验，失败则一条也不写。 */
export interface ClaimLedger {
  readonly size: number
  /** 追加一条或多条；任何一条不合法就整批拒绝并报出是哪一条。 */
  add(claims: ClaimInput | readonly ClaimInput[]): readonly ClaimRecord[]
  get(id: string): ClaimRecord | undefined
  list(filters?: ClaimFilters): readonly ClaimRecord[]
  /** 记录一条盲审结论；未知 id 或非法结论抛错。 */
  verdict(id: string, verdict: AuditVerdict): ClaimRecord
  tallies(): ClaimTallies
  /** 序列化为 claims.jsonl 文本（结论写成 `audit` 字段，与上游一致）。 */
  toJsonl(): string
}

function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite (value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isVerdict (value: unknown): value is AuditVerdict {
  return typeof value === 'string' && (AUDIT_VERDICTS as readonly string[]).includes(value)
}

function isKind (value: unknown): value is EvidenceKind {
  return typeof value === 'string' && (CLAIM_KINDS as readonly string[]).includes(value)
}

function byteLength (value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/**
 * 校验一条证据命题的结构（不判断真伪）。
 * @param claim - 待校验的值。
 * @returns 错误列表；空数组表示结构合法。
 */
export function validateClaim (claim: unknown): readonly string[] {
  if (!isRecord(claim)) return ['不是对象']
  const errors: string[] = []
  for (const key of Object.keys(claim)) {
    if (!CLAIM_FIELDS.has(key)) errors.push(`未知字段 ${key}`)
  }
  const { id, proposition, kind, spans, citations, confidence, why } = claim
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    errors.push('id 必须以字母开头，只含字母、数字、_ 或 -')
  }
  if (typeof proposition !== 'string' || proposition.trim() === '') {
    errors.push('proposition 不能为空：一条命题只写一个事实')
  }
  if (!isKind(kind)) {
    errors.push(`kind 必须是 ${CLAIM_KINDS.join('/')}`)
  }
  if (!Array.isArray(citations)) {
    errors.push('citations 必须是数组')
  } else {
    if ((kind === 'measured' || kind === 'seen') && citations.length === 0) {
      errors.push(`${String(kind)} 命题必须引用证据（citations 不能为空）`)
    }
    for (const [i, citation] of citations.entries()) {
      if (typeof citation !== 'string' || citation.trim() === '') {
        errors.push(`citations[${i}] 必须是非空字符串`)
      } else if (citation.includes('\0')) {
        errors.push(`citations[${i}] 含 NUL 字符`)
      } else if (/^[\\/]/.test(citation) || /^[A-Za-z]:/.test(citation)) {
        errors.push(`citations[${i}] 必须是相对 E 的路径：${citation}`)
      } else if (citation.split(/[\\/]/).some(part => part === '..')) {
        errors.push(`citations[${i}] 不能含 .. 越出证据目录：${citation}`)
      }
    }
  }
  if (spans !== undefined) {
    if (!Array.isArray(spans)) {
      errors.push('spans 必须是数组')
    } else {
      let previousEnd = 0
      for (const [i, span] of spans.entries()) {
        if (!isRecord(span) || !finite(span['start']) || !finite(span['end'])) {
          errors.push(`spans[${i}] 需要数字 start/end`)
          continue
        }
        const start = span['start']
        const end = span['end']
        if (start < 0) errors.push(`spans[${i}].start 不能为负`)
        if (end <= start) errors.push(`spans[${i}] 需要 end > start（半开区间）`)
        if (start < previousEnd) errors.push(`spans[${i}] 与前一段重叠或未按时间排序`)
        previousEnd = Math.max(previousEnd, end)
      }
    }
  }
  for (const [key, value] of [['confidence', confidence], ['why', why]] as const) {
    if (value !== undefined && typeof value !== 'string') errors.push(`${key} 必须是字符串`)
  }
  try {
    if (byteLength(claim) > MAX_CLAIM_BYTES) {
      errors.push(`超过 ${MAX_CLAIM_BYTES} 字节：拆成更小的命题`)
    }
  } catch {
    errors.push('无法序列化（含循环引用？）')
  }
  return errors
}

function asVerdict (value: unknown, label: string): AuditVerdict {
  if (!isVerdict(value)) {
    throw new Error(`${label}：audit 必须是 ${AUDIT_VERDICTS.join('/')}，收到 ${JSON.stringify(value)}`)
  }
  return value
}

/** 把一行 JSONL 值转成台账行：支持审计字段 `audit` 或 `verdict`，以及 [start,end] 元组形式的时间码。 */
function toRecord (value: unknown, label: string): ClaimRecord {
  if (!isRecord(value)) throw new Error(`${label}：不是对象`)
  const { audit, verdict: verdictField, ...fields } = value
  const spans = fields['spans']
  if (Array.isArray(spans)) {
    fields['spans'] = spans.map(span => Array.isArray(span) && span.length === 2 ? { start: span[0], end: span[1] } : span)
  }
  const errors = validateClaim(fields)
  if (errors.length > 0) throw new Error(`${label}：${errors.join('；')}`)
  const claim = fields as unknown as EvidenceClaim
  const rawVerdict = verdictField ?? audit
  return rawVerdict === undefined ? { claim } : { claim, verdict: asVerdict(rawVerdict, label) }
}

/**
 * 解析 claims.jsonl 文本（一行一条，空行忽略）。
 * @param text - 文件内容。
 * @returns 台账行（含已有结论）。
 * @throws 行号加原因的可读错误。
 */
export function parseClaims (text: string): readonly ClaimRecord[] {
  const records: ClaimRecord[] = []
  for (const [i, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue
    let value: unknown
    try {
      value = JSON.parse(line) as unknown
    } catch (error) {
      throw new Error(`claims.jsonl 第 ${i + 1} 行不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
    }
    records.push(toRecord(value, `claims.jsonl 第 ${i + 1} 行`))
  }
  return records
}

/** 把一行序列化成 JSONL（结论写成 `audit`）。 */
export function serializeClaim (record: ClaimRecord): string {
  const row = record.verdict === undefined ? { ...record.claim } : { ...record.claim, audit: record.verdict }
  return JSON.stringify(row)
}

function toRecordInput (input: ClaimInput): ClaimRecord {
  return isRecord(input) && 'claim' in input ? input as ClaimRecord : { claim: input as EvidenceClaim }
}

/**
 * 建立内存台账。
 * @param initial - 初始行（通常来自 {@link parseClaims}）；重复 id 抛错。
 */
export function createClaimLedger (initial: readonly ClaimInput[] = []): ClaimLedger {
  const entries = new Map<string, ClaimRecord>()

  const insert = (record: ClaimRecord, label: string): void => {
    const errors = validateClaim(record.claim)
    if (errors.length > 0) throw new Error(`${label}：${errors.join('；')}`)
    if (record.verdict !== undefined && !isVerdict(record.verdict)) {
      throw new Error(`${label}：结论必须是 ${AUDIT_VERDICTS.join('/')}`)
    }
    if (entries.has(record.claim.id)) throw new Error(`${label}：重复 id ${record.claim.id}`)
    entries.set(record.claim.id, record)
  }

  for (const [i, input] of initial.entries()) insert(toRecordInput(input), `初始第 ${i + 1} 条`)

  return {
    get size () {
      return entries.size
    },
    add (claims) {
      const inputs: readonly ClaimInput[] = Array.isArray(claims) ? claims : [claims as ClaimInput]
      // 先整批校验：一条坏行就整批不写，并指出是哪一条。
      const pending: ClaimRecord[] = []
      const ids = new Set(entries.keys())
      for (const [i, input] of inputs.entries()) {
        const record = toRecordInput(input)
        const label = `第 ${i + 1} 条（${typeof record.claim?.id === 'string' ? record.claim.id : '?'}）`
        const errors = validateClaim(record.claim)
        if (errors.length > 0) throw new Error(`${label}：${errors.join('；')}`)
        if (record.verdict !== undefined && !isVerdict(record.verdict)) {
          throw new Error(`${label}：结论必须是 ${AUDIT_VERDICTS.join('/')}`)
        }
        if (ids.has(record.claim.id)) throw new Error(`${label}：重复 id ${record.claim.id}`)
        ids.add(record.claim.id)
        pending.push(record)
      }
      for (const record of pending) entries.set(record.claim.id, record)
      return pending
    },
    get (id) {
      return entries.get(id)
    },
    list (filters = {}) {
      const { kind, verdict, idPrefix, needsAudit } = filters
      return [...entries.values()].filter(record => {
        if (kind !== undefined && record.claim.kind !== kind) return false
        if (verdict === 'unaudited') {
          if (record.verdict !== undefined) return false
        } else if (verdict !== undefined && record.verdict !== verdict) {
          return false
        }
        if (idPrefix !== undefined && !record.claim.id.startsWith(idPrefix)) return false
        if (needsAudit === true && record.verdict !== undefined) return false
        return true
      })
    },
    verdict (id, verdict) {
      const record = entries.get(id)
      if (record === undefined) throw new Error(`未知的命题 id：${id}`)
      if (!isVerdict(verdict)) throw new Error(`结论必须是 ${AUDIT_VERDICTS.join('/')}`)
      const updated: ClaimRecord = { claim: record.claim, verdict }
      entries.set(id, updated)
      return updated
    },
    tallies () {
      const byKind: Record<EvidenceKind, number> = { measured: 0, seen: 0, inferred: 0, unknown: 0 }
      const byVerdict: Record<AuditVerdict, number> = { supported: 0, contradicted: 0, 'not shown': 0 }
      let unaudited = 0
      for (const record of entries.values()) {
        byKind[record.claim.kind] += 1
        if (record.verdict === undefined) unaudited += 1
        else byVerdict[record.verdict] += 1
      }
      return { total: entries.size, byKind, byVerdict, unaudited }
    },
    toJsonl () {
      return [...entries.values()].map(serializeClaim).map(line => line + '\n').join('')
    },
  }
}
