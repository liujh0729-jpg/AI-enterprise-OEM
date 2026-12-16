import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { appendFile, copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseEvidence } from '../src/session/evidence.js'
import { appendRawLog, rawLogDir } from '../src/session/raw-logs.js'
import { resolveBundledSidecar, type BundledSidecarResolution } from '../src/sidecar/bundled.js'
import { fileSha256, startSidecar, type SidecarChild, type SidecarSpawn } from '../src/sidecar/client.js'

/**
 * 随包证据签名 sidecar 的真实子进程测试：
 * 完整性校验、握手、bearer 鉴权、/device 公钥、读盘取证与 Ed25519 签名、
 * 非法入参 4xx 不崩溃、stdin 关闭后退出、设备私钥持久化。
 */

type SpawnSpec = Parameters<SidecarSpawn>[0]

let home = ''
let previousHome: string | undefined
let bundled: BundledSidecarResolution

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-bundled-sidecar-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  bundled = resolveBundledSidecar()
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

/** 按 spawn spec 真正拉起子进程：验证 argv 与 env，也供 startSidecar 全链路使用。 */
function spawnReal(spec: SpawnSpec): SidecarChild {
  const [program, ...args] = spec.argv
  if (!program) throw new Error('argv 为空')
  const child = spawn(program, args, {
    cwd: spec.cwd,
    env: { ...process.env, ...(spec.env ?? {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const done = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) => {
    child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))
  })
  return {
    ...(child.pid !== undefined ? { pid: child.pid } : {}),
    stdin: child.stdin as Writable,
    stdout: child.stdout as Readable,
    stderr: child.stderr as Readable,
    done,
    terminate: () => { child.kill('SIGTERM') },
  }
}

/** 读取 stream 上的一行握手输出。 */
function readFirstLine(stream: Readable, timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => { cleanup(); reject(new Error('读取握手行超时')) }, timeoutMs)
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString()
      const index = buffer.indexOf('\n')
      if (index < 0) return
      cleanup()
      resolve(buffer.slice(0, index))
    }
    const onError = (error: Error): void => { cleanup(); reject(error) }
    const onEnd = (): void => { cleanup(); reject(new Error('stdout 已结束')) }
    function cleanup(): void {
      clearTimeout(timer)
      stream.off('data', onData)
      stream.off('error', onError)
      stream.off('end', onEnd)
    }
    stream.on('data', onData)
    stream.on('error', onError)
    stream.on('end', onEnd)
  })
}

/** 等待子进程退出。 */
function waitExit(child: ChildProcess, timeoutMs = 5_000): Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('等待 sidecar 退出超时')) }, timeoutMs)
    child.once('close', (exitCode, signal) => {
      clearTimeout(timer)
      resolve({ exitCode, signal })
    })
  })
}

/** 直接用已知 token 启动随包 sidecar，返回子进程与握手端口（用于测试鉴权和非法入参）。 */
async function startRawSidecar(token: string, dataDir: string): Promise<{ child: ChildProcess; port: number }> {
  if (!bundled.ok) throw new Error(bundled.reason)
  const child = spawn(process.execPath, [bundled.executable], {
    env: { ...process.env, AWBOTDSH_SIDECAR_DATA_DIR: dataDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  if (!child.stdin || !child.stdout) throw new Error('子进程缺少 stdin/stdout 管道')
  child.stdin.write(`${JSON.stringify({ token })}\n`)
  const line = await readFirstLine(child.stdout)
  const parsed = JSON.parse(line) as { port?: unknown }
  if (typeof parsed.port !== 'number') throw new Error('握手行缺少端口')
  return { child, port: parsed.port }
}

/** 稳定 JSON：对象键递归排序，数组保持顺序（与 sidecar 的签名载荷一致）。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const row = value as Record<string, unknown>
  return `{${Object.keys(row).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(row[key])}`).join(',')}}`
}

describe('随包 sidecar 全链路', () => {
  it('握手 → /device 公钥 → 读日志与产物 → /sign 证据通过 parseEvidence 且签名可验签', async () => {
    expect(bundled.ok).toBe(true)
    if (!bundled.ok) return
    const verified = bundled
    // 清单里的 SHA-256 必须与仓库内产物一致。
    expect(await fileSha256(verified.executable)).toBe(verified.sha256)
    const dataDir = join(home, 'sidecar-data')
    const proxy = await startSidecar(
      { executable: verified.executable, sha256: verified.sha256, dataDir, startupTimeoutMs: 15_000, ipcTimeoutMs: 15_000 },
      (spec) => {
        expect(spec.argv).toEqual([process.execPath, verified.executable])
        // Electron 打包后 process.execPath 是客户端可执行文件：必须带 ELECTRON_RUN_AS_NODE 才能按 Node 运行脚本。
        expect(spec.env).toEqual({ ELECTRON_RUN_AS_NODE: '1', AWBOTDSH_SIDECAR_DATA_DIR: dataDir })
        return spawnReal(spec)
      },
    )
    let publicKey = ''
    try {
      expect(proxy.running).toBe(true)
      publicKey = await proxy.devicePublicKey()
      expect(publicKey).toMatch(/^[A-Za-z0-9_-]{16,}$/)

      const assignmentId = 'task-1'
      await appendRawLog(assignmentId, 'ollama', {
        request: { model: 'm' },
        response: { status: 200, body: { eval_count: 7, eval_duration: 1234.5, prompt_eval_count: 3 } },
      })
      await appendRawLog(assignmentId, 'ollama', {
        request: { model: 'm' },
        response: { status: 200, body: { eval_count: 2, nested: { total_duration: 10 } } },
      })
      const outputDir = join(home, 'output', assignmentId)
      await mkdir(join(outputDir, 'nested'), { recursive: true })
      await writeFile(join(outputDir, 'a.png'), 'hello', 'utf8')
      await writeFile(join(outputDir, 'nested', 'b.txt'), 'world', 'utf8')
      // 目录外文件不应进入产物摘要。
      await writeFile(join(home, 'output', 'outside.txt'), 'outside', 'utf8')

      const credential = { assignmentId, taskNonce: 'nonce-1', inputHash: 'sha256:input' }
      const signed = await proxy.signEvidence({ credential, logDir: rawLogDir(assignmentId), outputDir })
      expect(parseEvidence(signed)).not.toBeNull()
      expect(signed.credential).toEqual(credential)
      expect(signed.evidenceMeta.devicePubKey).toBe(publicKey)
      expect(signed.evidenceMeta.metrics.eval_count).toBe(9)
      expect(signed.evidenceMeta.metrics.prompt_eval_count).toBe(3)
      expect(signed.evidenceMeta.metrics.eval_duration).toBe(1234.5)
      expect(signed.evidenceMeta.metrics['nested.total_duration']).toBe(10)
      expect(signed.evidenceMeta.logDigest).toMatch(/^[0-9a-f]{64}$/)

      const artifacts = [...signed.evidenceMeta.artifactSha256]
      expect(artifacts.map(item => item.path)).toEqual(['a.png', 'nested/b.txt'])
      expect(artifacts[0]?.sha256).toBe(createHash('sha256').update('hello').digest('hex'))
      expect(artifacts[1]?.sha256).toBe(createHash('sha256').update('world').digest('hex'))

      // 用设备公钥验证 Ed25519 签名对规范化载荷有效。
      const spki = Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from(publicKey, 'base64url'),
      ])
      const key = createPublicKey({ key: spki, format: 'der', type: 'spki' })
      const payload = canonicalJson({ credential: signed.credential, evidenceMeta: signed.evidenceMeta })
      expect(verify(null, Buffer.from(payload, 'utf8'), key, Buffer.from(signed.proofSignature, 'base64url'))).toBe(true)
      expect(signed.proofSignature).toMatch(/^[A-Za-z0-9_-]{32,4096}$/)
    } finally {
      await proxy.dispose()
    }

    // 重启后复用持久化设备私钥，公钥保持不变。
    const second = await startSidecar(
      { executable: verified.executable, sha256: verified.sha256, dataDir, startupTimeoutMs: 15_000, ipcTimeoutMs: 15_000 },
      spawnReal,
    )
    try {
      expect(await second.devicePublicKey()).toBe(publicKey)
    } finally {
      await second.dispose()
    }
    if (process.platform !== 'win32') {
      expect((await stat(join(dataDir, 'device-ed25519.pem'))).mode & 0o777).toBe(0o600)
    }
  })

  it('产物被篡改后拒绝启动且不拉起子进程', async () => {
    expect(bundled.ok).toBe(true)
    if (!bundled.ok) return
    const tampered = join(home, 'tampered-signer.mjs')
    await copyFile(bundled.executable, tampered)
    const originalHash = await fileSha256(tampered)
    await appendFile(tampered, '\n// tampered\n', 'utf8')
    let spawned = false
    await expect(startSidecar(
      { executable: tampered, sha256: originalHash, startupTimeoutMs: 5_000 },
      (spec) => { spawned = true; return spawnReal(spec) },
    )).rejects.toThrow(/完整性校验失败/)
    expect(spawned).toBe(false)
  })

  it('无 token、错误 token 与非法入参被拒且服务不崩溃；stdin 关闭后退出', async () => {
    const token = 'test-token-0123456789abcdef'
    const { child, port } = await startRawSidecar(token, join(home, 'direct-data'))
    const exited = waitExit(child)
    try {
      const base = `http://127.0.0.1:${port}`
      const post = (path: string, body: unknown, auth?: string): Promise<Response> => fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
        body: JSON.stringify(body),
      })
      expect((await post('/device', {})).status).toBe(401)
      expect((await post('/device', {}, 'Bearer wrong-token')).status).toBe(401)
      const deviceRes = await post('/device', {}, `Bearer ${token}`)
      expect(deviceRes.status).toBe(200)
      const deviceBody = await deviceRes.json() as { publicKey?: unknown }
      expect(typeof deviceBody.publicKey).toBe('string')

      const credential = { assignmentId: 'a-1', taskNonce: 'n-1', inputHash: 'h-1' }
      expect((await post('/sign', { credential: { ...credential, assignmentId: '' }, logDir: home, outputDir: home }, `Bearer ${token}`)).status).toBe(400)
      expect((await post('/sign', { credential, logDir: 'relative', outputDir: home }, `Bearer ${token}`)).status).toBe(400)
      expect((await post('/sign', {}, `Bearer ${token}`)).status).toBe(400)
      const fileAsDir = join(home, 'not-a-dir.txt')
      await writeFile(fileAsDir, 'x', 'utf8')
      expect((await post('/sign', { credential, logDir: fileAsDir, outputDir: home }, `Bearer ${token}`)).status).toBe(400)
      expect((await post('/unknown', {}, `Bearer ${token}`)).status).toBe(404)
      // 空目录也能签名出合法证据（空指标、空产物、空日志摘要）。
      const emptyRes = await post('/sign', {
        credential,
        logDir: join(home, 'no-logs'),
        outputDir: join(home, 'no-output'),
      }, `Bearer ${token}`)
      expect(emptyRes.status).toBe(200)
      const emptyEvidence = parseEvidence(await emptyRes.json())
      expect(emptyEvidence).not.toBeNull()
      expect(emptyEvidence?.evidenceMeta.metrics).toEqual({})
      expect(emptyEvidence?.evidenceMeta.artifactSha256).toEqual([])
      expect(emptyEvidence?.evidenceMeta.logDigest).toMatch(/^[0-9a-f]{64}$/)

      // 非法请求后服务仍存活。
      expect((await post('/device', {}, `Bearer ${token}`)).status).toBe(200)
    } finally {
      child.stdin?.end()
      const outcome = await exited
      expect(outcome.exitCode).toBe(0)
    }
  })
})
