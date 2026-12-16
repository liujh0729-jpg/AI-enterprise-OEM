/**
 * 算力执行证据的结构与严格校验。
 *
 * 证据由闭源 sidecar 采集并签名，本模块只负责两件事：
 * - 定义插件与平台共享的证据形状（凭证、证据元数据、签名）；
 * - 在开源插件这一侧做严格解析：sidecar 的输出同样是外部输入，字段逐个校验，
 *   不可信的 JSON 一律拒绝，签名只校验形态，不做真正验签（那是平台的职责）。
 */

/** 平台下发的任务凭证：插件原样转发给 sidecar，并随任务事件上报。 */
export interface TaskCredential {
  /** 任务分配号。 */
  readonly assignmentId: string
  /** 一次性任务随机数，防重放。 */
  readonly taskNonce: string
  /** 输入内容的摘要，绑定任务输入。 */
  readonly inputHash: string
}

/** 一个产物的摘要记录。 */
export interface ArtifactDigest {
  /** 产物路径（相对产物目录，不跟随目录外路径）。 */
  readonly path: string
  /** 文件内容的 SHA-256（64 位十六进制）。 */
  readonly sha256: string
}

/** sidecar 返回的证据元数据：只描述发生了什么，不含任何积分或金额。 */
export interface EvidenceMeta {
  /** 从原始运行日志提取的原生指标（数值键值对，例如 eval_count、耗时毫秒）。 */
  readonly metrics: Readonly<Record<string, number>>
  /** 产物文件与摘要。 */
  readonly artifactSha256: readonly ArtifactDigest[]
  /** 原始日志的摘要（sidecar 计算，插件只转发）。 */
  readonly logDigest: string
  /** 采集时间（ISO 8601）。 */
  readonly capturedAt: string
  /** 设备公钥：与注册时上报的 dev_pub 比对即可确认证据来源。 */
  readonly devicePubKey: string
}

/** 一次已签名的证据：凭证 + 元数据 + sidecar 的签名。 */
export interface SignedEvidence {
  readonly credential: TaskCredential
  readonly evidenceMeta: EvidenceMeta
  readonly proofSignature: string
}

/** 凭证字段的字符白名单：平台任务号只由安全字符组成。 */
const CREDENTIAL_CHARS = /^[A-Za-z0-9._:-]+$/

/** 凭证字段的长度上限。 */
const CREDENTIAL_MAX = 256

/** 签名的长度范围（base64url 或 hex 编码后的字符串）。 */
const SIGNATURE_MIN = 32
const SIGNATURE_MAX = 4096

/** 签名字符集：base64url 的字母表同时覆盖 hex（hex 是它的子集）。 */
const SIGNATURE_SHAPE = /^[A-Za-z0-9_-]+$/

/** 公钥形态：base64url / hex / PEM 之外的常见编码（只校验长度与字符）。 */
const PUBLIC_KEY_SHAPE = /^[A-Za-z0-9_+/=-]+$/

/** 指标键名上限。 */
const METRIC_KEY_MAX = 128

/** 指标与产物条目数量上限：防止 sidecar 输出被放大成超大事件。 */
const MAX_METRICS = 64
const MAX_ARTIFACTS = 256

/** 一个凭证字段是否合法。 */
function isCredentialField(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= CREDENTIAL_MAX && CREDENTIAL_CHARS.test(value)
}

/**
 * 校验任务凭证。
 * @param raw - 任意 JSON。
 * @returns 合法凭证；字段缺失、超长或含白名单外字符时为 null。
 */
export function parseCredential(raw: unknown): TaskCredential | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const { assignmentId, taskNonce, inputHash } = row
  if (!isCredentialField(assignmentId) || !isCredentialField(taskNonce) || !isCredentialField(inputHash)) return null
  return { assignmentId, taskNonce, inputHash }
}

/** 指标对象：只收有限数值，键名非空有上限，数量有上限。 */
function parseMetrics(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > MAX_METRICS) return null
  const metrics: Record<string, number> = {}
  for (const [key, value] of entries) {
    if (!key || key.length > METRIC_KEY_MAX) return null
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    metrics[key] = value
  }
  return metrics
}

/** 产物摘要数组：路径非空、摘要为 64 位十六进制，数量有上限。 */
function parseArtifacts(raw: unknown): ArtifactDigest[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ARTIFACTS) return null
  const artifacts: ArtifactDigest[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const row = item as Record<string, unknown>
    const path = typeof row.path === 'string' ? row.path.trim() : ''
    const sha256 = typeof row.sha256 === 'string' ? row.sha256.trim().toLowerCase() : ''
    if (!path || path.length > 1024 || !/^[0-9a-f]{64}$/.test(sha256)) return null
    artifacts.push({ path, sha256 })
  }
  return artifacts
}

/**
 * 严格解析 sidecar 返回的证据。
 * @param raw - sidecar 输出的任意 JSON（不可信）。
 * @returns 合法证据；任一字段不合法时为 null。
 */
export function parseEvidence(raw: unknown): SignedEvidence | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const credential = parseCredential(row.credential)
  if (!credential) return null
  const proofSignature = typeof row.proofSignature === 'string' ? row.proofSignature.trim() : ''
  if (!proofSignature) return null
  const metaRaw = row.evidenceMeta
  if (!metaRaw || typeof metaRaw !== 'object' || Array.isArray(metaRaw)) return null
  const meta = metaRaw as Record<string, unknown>
  const metrics = parseMetrics(meta.metrics)
  const artifactSha256 = parseArtifacts(meta.artifactSha256)
  const logDigest = typeof meta.logDigest === 'string' ? meta.logDigest.trim() : ''
  const capturedAt = typeof meta.capturedAt === 'string' ? meta.capturedAt.trim() : ''
  const devicePubKey = typeof meta.devicePubKey === 'string' ? meta.devicePubKey.trim() : ''
  if (!metrics || !artifactSha256 || !logDigest || !capturedAt || !devicePubKey) return null
  if (Number.isNaN(Date.parse(capturedAt))) return null
  const evidenceMeta: EvidenceMeta = { metrics, artifactSha256, logDigest, capturedAt, devicePubKey }
  const evidence: SignedEvidence = { credential, evidenceMeta, proofSignature }
  return verifyEvidenceShape(evidence) ? evidence : null
}

/**
 * 校验签名字段（base64url 或 hex 的长度合理字符串）与公钥形态。
 * 这里只做形态检查：真正的验签在平台，开源侧没有私钥也不该假装能验。
 * @param signed - 已组装的证据。
 * @returns 形态合法时为 true。
 */
export function verifyEvidenceShape(signed: SignedEvidence): boolean {
  const signature = signed.proofSignature
  if (signature.length < SIGNATURE_MIN || signature.length > SIGNATURE_MAX) return false
  if (!SIGNATURE_SHAPE.test(signature)) return false
  const pubKey = signed.evidenceMeta.devicePubKey
  if (pubKey.length < 16 || pubKey.length > 4096 || !PUBLIC_KEY_SHAPE.test(pubKey)) return false
  return parseCredential(signed.credential) !== null
}
