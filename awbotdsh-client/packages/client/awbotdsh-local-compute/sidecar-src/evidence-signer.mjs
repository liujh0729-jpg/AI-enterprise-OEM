/**
 * 证据签名 sidecar（随包脚本）：在独立进程内读取原始日志与产物目录、提取原生指标、
 * 计算摘要，并用设备 Ed25519 私钥签名证据。
 *
 * 协议（与 src/sidecar/client.ts 对应）：
 * - 父进程经 stdin 传入一行 `{"token":"..."}`；本进程只在 127.0.0.1 随机端口监听 HTTP，
 *   并向 stdout 打印一行握手 `{"port":12345}`。
 * - 所有请求都要带 `Authorization: Bearer <token>`。
 * - `POST /device` 返回 `{ "publicKey": "<base64url>" }`。
 * - `POST /sign` 收 `{ credential, logDir, outputDir }`，返回签名证据 JSON。
 *
 * 设备私钥只在首次运行时生成并保存在数据目录（文件权限 0600），永不输出；
 * 数据目录由 `--data-dir <dir>` 或环境变量 `AWBOTDSH_SIDECAR_DATA_DIR` 指定，
 * 未指定时回退到 `$DSH_HOME/awbotdsh-local-compute/sidecar`（或 `~/.dsh/...`）。
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

/** IPC 请求体上限：只接收路径与短凭证。 */
const MAX_BODY_BYTES = 256 * 1024
/** 启动 token 行的长度上限。 */
const MAX_TOKEN_LINE = 4096
/** 凭证字段长度上限（与 evidence.ts 一致）。 */
const MAX_CREDENTIAL_FIELD = 256
/** 凭证字段字符白名单（与 evidence.ts 一致）。 */
const CREDENTIAL_CHARS = /^[A-Za-z0-9._:-]+$/
/** 指标数量与键名上限（与 evidence.ts 一致）。 */
const MAX_METRICS = 64
const MAX_METRIC_KEY = 128
/** 产物条目与路径长度上限（与 evidence.ts 一致）。 */
const MAX_ARTIFACTS = 256
const MAX_ARTIFACT_PATH = 1024
/** 目录扫描深度上限：防止异常目录结构拖垮递归。 */
const MAX_SCAN_DEPTH = 16
/** 单行日志遍历节点上限：防止超大嵌套 JSON 放大计算。 */
const MAX_WALK_NODES_PER_LINE = 4096
/** 数据目录环境变量名（与 sidecar/client.ts 一致）。 */
const DATA_DIR_ENV = 'AWBOTDSH_SIDECAR_DATA_DIR'
/** 原始日志文件名：`<service>.jsonl` 以及轮转的 `.1` 等。 */
const LOG_FILE_PATTERN = /\.jsonl(?:\.\d+)?$/

/** 带 HTTP 状态码的错误。 */
function httpError(statusCode, message) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}

/** 发送 JSON 响应；响应已结束时忽略。 */
function sendJson(res, statusCode, body) {
  if (res.writableEnded) return
  const payload = JSON.stringify(body)
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/** 读取并解析请求体 JSON：超限返回 413，非法 JSON 返回 400。 */
function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        settled = true
        reject(httpError(413, '请求体过大'))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(httpError(400, '请求体不是合法 JSON'))
      }
    })
  })
}

/** 校验 Authorization: Bearer <token>；定长比较避免时序泄露。 */
function authorized(req, token) {
  const header = req.headers.authorization
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
  const provided = Buffer.from(header.slice('Bearer '.length), 'utf8')
  const expected = Buffer.from(token, 'utf8')
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

/** 解析 sidecar 数据目录：命令行参数优先，其次环境变量，最后回退宿主默认数据目录。 */
function resolveDataDir() {
  const index = process.argv.indexOf('--data-dir')
  if (index >= 0) {
    const value = process.argv[index + 1]
    if (value && value.trim()) return resolve(value)
  }
  const fromEnv = process.env[DATA_DIR_ENV]
  if (fromEnv && fromEnv.trim()) return resolve(fromEnv)
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'awbotdsh-local-compute', 'sidecar')
}

/**
 * 读取已有设备私钥，或首次生成并持久化（0600）。
 * 并发创建时以先写入者为准，后到者读取同一份私钥。
 */
async function loadOrCreatePrivateKey(dataDir) {
  const keyPath = join(dataDir, 'device-ed25519.pem')
  try {
    return createPrivateKey(await readFile(keyPath, 'utf8'))
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const { privateKey } = generateKeyPairSync('ed25519')
  const pem = String(privateKey.export({ type: 'pkcs8', format: 'pem' }))
  try {
    await writeFile(keyPath, pem, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (!error || error.code !== 'EEXIST') throw error
    return createPrivateKey(await readFile(keyPath, 'utf8'))
  }
  if (process.platform !== 'win32') await chmod(keyPath, 0o600)
  return privateKey
}

/** 导出设备公钥：Ed25519 原始 32 字节的 base64url（满足 evidence.ts 公钥形态校验）。 */
function publicKeyBase64Url(privateKey) {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
  const x = jwk.x
  if (typeof x !== 'string' || x.length < 16) throw new Error('导出设备公钥失败')
  return x
}

/** 校验任务凭证：字段白名单与长度与 evidence.ts 一致。 */
function parseCredential(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const fields = {}
  for (const name of ['assignmentId', 'taskNonce', 'inputHash']) {
    const value = raw[name]
    if (typeof value !== 'string' || value.length === 0 || value.length > MAX_CREDENTIAL_FIELD || !CREDENTIAL_CHARS.test(value)) {
      return null
    }
    fields[name] = value
  }
  return fields
}

/** 校验目录参数：非空绝对路径，拒绝 NUL 与超长。 */
function parseDirectory(raw, name) {
  if (typeof raw !== 'string') throw httpError(400, `${name} 必须是路径字符串`)
  const value = raw.trim()
  if (!value || value.length > 4096 || value.includes('\0')) throw httpError(400, `${name} 不合法`)
  if (!isAbsolute(value)) throw httpError(400, `${name} 必须是绝对路径`)
  return resolve(value)
}

/** 解析 /sign 请求；非法入参抛 400。 */
function parseSignRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, '请求体必须是对象')
  const credential = parseCredential(body.credential)
  if (!credential) throw httpError(400, '任务凭证不合法')
  const logDir = parseDirectory(body.logDir, 'logDir')
  const outputDir = parseDirectory(body.outputDir, 'outputDir')
  return { credential, logDir, outputDir }
}

/** 流式计算文件 SHA-256（64 位小写十六进制）。 */
async function sha256File(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** 规范化指标键名：只保留安全字符并截断到上限。 */
function metricKeyOf(path) {
  const key = path.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, MAX_METRIC_KEY)
  return key || 'value'
}

/** 递归提取响应里的有限数值，同名指标跨日志行累加；超过 64 项后不再收新键。 */
function walkNumbers(value, path, depth, budget, metrics) {
  if (depth > 8 || budget.remaining <= 0) return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return
    const key = metricKeyOf(path)
    const prior = metrics.get(key)
    if (prior === undefined) {
      if (metrics.size >= MAX_METRICS) return
      metrics.set(key, value)
      return
    }
    const sum = prior + value
    if (Number.isFinite(sum)) metrics.set(key, sum)
    return
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  for (const [name, child] of Object.entries(value)) {
    if (budget.remaining <= 0) return
    budget.remaining -= 1
    walkNumbers(child, path ? `${path}.${name}` : name, depth + 1, budget, metrics)
  }
}

/**
 * 读取 logDir 下的原始日志（按 raw-logs.ts 的 JSONL 结构）：
 * 提取数值指标，并对参与摘要的文件名与内容计算 SHA-256。
 */
async function readLogs(logDir) {
  const hash = createHash('sha256')
  const metrics = new Map()
  let names = []
  try {
    const entries = await readdir(logDir, { withFileTypes: true })
    names = entries
      .filter((entry) => entry.isFile() && LOG_FILE_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort()
  } catch (error) {
    if (error && error.code === 'ENOENT') return { metrics: {}, logDigest: hash.digest('hex') }
    if (error && error.code === 'ENOTDIR') throw httpError(400, 'logDir 不是目录')
    throw error
  }
  for (const name of names) {
    const full = join(logDir, name)
    let info
    try {
      info = await lstat(full)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      throw error
    }
    // 只读日志目录内的普通文件，不跟随符号链接。
    if (!info.isFile()) continue
    let raw
    try {
      raw = await readFile(full)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      throw error
    }
    hash.update(name, 'utf8')
    hash.update('\0')
    hash.update(raw)
    hash.update('\0')
    const content = raw.toString('utf8')
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let row
      try {
        row = JSON.parse(trimmed)
      } catch {
        // 单行日志损坏时不提取指标，但文件内容仍计入摘要。
        continue
      }
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const response = row.response
      if (!response || typeof response !== 'object' || Array.isArray(response)) continue
      const body = response.body !== undefined ? response.body : response
      const budget = { remaining: MAX_WALK_NODES_PER_LINE }
      walkNumbers(body, '', 0, budget, metrics)
    }
  }
  const sorted = [...metrics.entries()].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  const result = {}
  for (const [key, value] of sorted) result[key] = value
  return { metrics: result, logDigest: hash.digest('hex') }
}

/** 扫描产物目录：只收目录内普通文件（不跟随符号链接、不越界），按相对路径排序。 */
async function collectArtifacts(outputDir) {
  const artifacts = []
  await walkArtifacts(outputDir, '', 0, outputDir, artifacts)
  return artifacts
}

async function walkArtifacts(dir, rel, depth, root, artifacts) {
  if (artifacts.length >= MAX_ARTIFACTS || depth > MAX_SCAN_DEPTH) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return
    if (error && error.code === 'ENOTDIR') throw httpError(400, 'outputDir 不是目录')
    throw error
  }
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  for (const entry of entries) {
    if (artifacts.length >= MAX_ARTIFACTS) return
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name
    if (nextRel.length > MAX_ARTIFACT_PATH) continue
    const full = resolve(dir, entry.name)
    const inside = relative(root, full)
    // 防路径穿越：解析后的路径必须仍在产物目录内。
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) continue
    let info
    try {
      info = await lstat(full)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      throw error
    }
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) {
      await walkArtifacts(full, nextRel, depth + 1, root, artifacts)
      continue
    }
    if (!info.isFile()) continue
    let sha256
    try {
      sha256 = await sha256File(full)
    } catch (error) {
      if (error && error.code === 'ENOENT') continue
      throw error
    }
    artifacts.push({ path: nextRel, sha256 })
  }
}

/** 稳定 JSON：对象键递归按字典序排序，数组保持原顺序。 */
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

/** 读盘采集并签名，返回 evidence.ts 能解析的证据对象。 */
async function buildEvidence(privateKey, publicKey, request) {
  const { metrics, logDigest } = await readLogs(request.logDir)
  const artifactSha256 = await collectArtifacts(request.outputDir)
  const evidenceMeta = {
    metrics,
    artifactSha256,
    logDigest,
    capturedAt: new Date().toISOString(),
    devicePubKey: publicKey,
  }
  const payload = canonicalJson({ credential: request.credential, evidenceMeta })
  const proofSignature = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64url')
  return { credential: request.credential, evidenceMeta, proofSignature }
}

/** 处理单个 HTTP 请求。 */
async function handleRequest(req, res, context) {
  if (!authorized(req, context.token)) {
    req.resume()
    sendJson(res, 401, { error: '未授权的 sidecar 请求' })
    return
  }
  const pathname = (req.url || '/').split('?', 1)[0]
  if (req.method !== 'POST') {
    req.resume()
    sendJson(res, 405, { error: '只支持 POST' })
    return
  }
  if (pathname === '/device') {
    req.resume()
    sendJson(res, 200, { publicKey: context.publicKey })
    return
  }
  if (pathname === '/sign') {
    const body = await readJsonBody(req)
    const request = parseSignRequest(body)
    sendJson(res, 200, await buildEvidence(context.privateKey, context.publicKey, request))
    return
  }
  req.resume()
  sendJson(res, 404, { error: '未知接口' })
}

/** 等待 stdin 上的一行启动 token。 */
function readStartupToken() {
  return new Promise((resolveToken, reject) => {
    let buffer = ''
    const onData = (chunk) => {
      buffer += chunk.toString('utf8')
      const index = buffer.indexOf('\n')
      if (index < 0) {
        if (buffer.length > MAX_TOKEN_LINE) {
          cleanup()
          reject(new Error('启动 token 行过长'))
        }
        return
      }
      cleanup()
      try {
        const parsed = JSON.parse(buffer.slice(0, index))
        const token = parsed && typeof parsed === 'object' && typeof parsed.token === 'string' ? parsed.token : ''
        if (token.length < 16) throw new Error('启动 token 无效')
        resolveToken(token)
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
    const onEnd = () => {
      cleanup()
      reject(new Error('未收到启动 token'))
    }
    const onError = (error) => {
      cleanup()
      reject(error)
    }
    function cleanup() {
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      process.stdin.off('error', onError)
    }
    process.stdin.on('data', onData)
    process.stdin.on('end', onEnd)
    process.stdin.on('error', onError)
  })
}

async function main() {
  const token = await readStartupToken()
  let server = null
  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    if (!server) {
      process.exit(0)
      return
    }
    server.close(() => process.exit(0))
    server.closeAllConnections()
    setTimeout(() => process.exit(0), 1000).unref()
  }
  // token 行之后继续消费 stdin：父进程关闭 stdin 或发退出信号时退出。
  process.stdin.on('data', () => undefined)
  process.stdin.on('end', shutdown)
  process.stdin.on('close', shutdown)
  process.stdin.on('error', shutdown)
  process.stdin.resume()
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  const dataDir = resolveDataDir()
  const privateKey = await loadOrCreatePrivateKey(dataDir)
  if (shuttingDown) return
  const publicKey = publicKeyBase64Url(privateKey)
  server = createServer((req, res) => {
    handleRequest(req, res, { token, privateKey, publicKey }).catch((error) => {
      const statusCode = error && Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 499
        ? error.statusCode
        : 500
      if (statusCode >= 500) process.stderr.write(`evidence-signer: ${error instanceof Error ? error.message : String(error)}\n`)
      sendJson(res, statusCode, { error: error instanceof Error ? error.message : '请求处理失败' })
    })
  })
  server.on('error', (error) => {
    process.stderr.write(`evidence-signer: ${error.message}\n`)
    process.exit(1)
  })
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    if (!address || typeof address === 'string') {
      process.stderr.write('evidence-signer: 无法获取监听端口\n')
      process.exit(1)
    }
    process.stdout.write(`${JSON.stringify({ port: address.port })}\n`)
  })
}

main().catch((error) => {
  process.stderr.write(`evidence-signer: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
