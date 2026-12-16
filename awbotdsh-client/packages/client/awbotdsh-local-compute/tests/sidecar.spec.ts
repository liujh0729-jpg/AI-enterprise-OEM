import { spawn } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SidecarChild } from '../src/sidecar/client.js'
import { fileSha256, parseHandshake, resolveSidecarArgv, startSidecar, verifySidecarBinary } from '../src/sidecar/client.js'

/**
 * 用本机假 sidecar（node 脚本）验证客户端契约：
 * - 二进制 SHA-256 不符时拒绝启动；
 * - bearer token 只经 stdin 传入（不在命令行），握手行给出回环端口；
 * - signEvidence 只发凭证与路径，返回值按严格证据解析；
 * - stop 终止进程并清理，重复停止幂等。
 */
const FAKE_PUBLIC_KEY = 'devpub-fake-0123456789abcdef0123456789'
const FAKE_SIGNATURE = 'S'.repeat(64)

/** 假 sidecar：读一行 stdin 拿到 token，起回环 HTTP，打印握手行。 */
const SIDECAR_SCRIPT = `
const { createServer } = require('node:http')
const FAKE_PUBLIC_KEY = ${JSON.stringify(FAKE_PUBLIC_KEY)}
const FAKE_SIGNATURE = ${JSON.stringify(FAKE_SIGNATURE)}
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString()
  const index = buffer.indexOf('\\n')
  if (index < 0) return
  const { token } = JSON.parse(buffer.slice(0, index))
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token) { res.statusCode = 401; res.end('{}'); return }
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.url === '/device') { res.end(JSON.stringify({ publicKey: FAKE_PUBLIC_KEY })); return }
      if (req.url === '/sign') {
        const request = JSON.parse(body)
        res.end(JSON.stringify({
          credential: request.credential,
          evidenceMeta: {
            metrics: { eval_count: 7 },
            artifactSha256: [{ path: 'out/a.png', sha256: 'b'.repeat(64) }],
            logDigest: 'digest',
            capturedAt: new Date().toISOString(),
            devicePubKey: FAKE_PUBLIC_KEY,
          },
          proofSignature: FAKE_SIGNATURE,
        }))
        return
      }
      res.statusCode = 404
      res.end('{}')
    })
  })
  server.listen(0, '127.0.0.1', () => {
    console.log(JSON.stringify({ port: server.address().port }))
  })
  process.on('SIGTERM', () => { server.close(); process.exit(0) })
})
`

/** 拉起一个 node 子进程并包装成 SidecarChild。 */
function spawnNode(scriptPath: string): SidecarChild {
  const child = spawn(process.execPath, [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'] })
  const done = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) => {
    child.on('close', (code, signal) => resolve({ exitCode: code, signal }))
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

let dir = ''
let scriptPath = ''

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lc-sidecar-'))
  scriptPath = join(dir, 'fake-sidecar.cjs')
  await writeFile(scriptPath, SIDECAR_SCRIPT, 'utf8')
  // node 用 process.execPath 拉起脚本，脚本不需要可执行位；非 Windows 平台仍补上，保持行为一致。
  if (process.platform !== 'win32') await chmod(scriptPath, 0o755)
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('sidecar 二进制完整性', () => {
  it('摘要一致时通过并返回实际值', async () => {
    const expected = await fileSha256(scriptPath)
    expect(await verifySidecarBinary({ executable: scriptPath, sha256: expected })).toBe(expected)
  })

  it('文件被篡改后拒绝', async () => {
    const expected = await fileSha256(scriptPath)
    await writeFile(scriptPath, `${SIDECAR_SCRIPT}\n// tampered\n`, 'utf8')
    await expect(verifySidecarBinary({ executable: scriptPath, sha256: expected })).rejects.toThrow(/完整性校验失败/)
    // 还原，供后续用例使用。
    await writeFile(scriptPath, SIDECAR_SCRIPT, 'utf8')
  })

  it('未配置路径或摘要格式错误时拒绝', async () => {
    await expect(verifySidecarBinary({ executable: '', sha256: 'a'.repeat(64) })).rejects.toThrow(/可执行文件/)
    await expect(verifySidecarBinary({ executable: scriptPath, sha256: 'not-a-digest' })).rejects.toThrow(/SHA-256/)
  })
})

describe('握手行解析', () => {
  it('接受合法端口，拒绝越界与乱码', () => {
    expect(parseHandshake('{"port":1234}')).toEqual({ port: 1234 })
    expect(parseHandshake('{"port":"1234"}')).toEqual({ port: 1234 })
    expect(parseHandshake('{"port":0}')).toBeNull()
    expect(parseHandshake('{"port":70000}')).toBeNull()
    expect(parseHandshake('not json')).toBeNull()
  })
})

describe('启动 argv 组装', () => {
  it('Node 脚本用当前 Node 可执行文件拉起，原生二进制直接作为 argv[0]', () => {
    expect(resolveSidecarArgv('/opt/sidecar/evidence-signer.mjs')).toEqual([process.execPath, '/opt/sidecar/evidence-signer.mjs'])
    expect(resolveSidecarArgv('/opt/sidecar/evidence-signer.cjs')).toEqual([process.execPath, '/opt/sidecar/evidence-signer.cjs'])
    expect(resolveSidecarArgv('/opt/sidecar/evidence-signer')).toEqual(['/opt/sidecar/evidence-signer'])
    expect(resolveSidecarArgv('C:\\sidecar\\signer.exe')).toEqual(['C:\\sidecar\\signer.exe'])
  })
})

describe('sidecar 客户端（真实子进程 + 回环 IPC）', () => {
  it('获取公钥、只传路径与凭证签名、停止后清理', async () => {
    const sha256 = await fileSha256(scriptPath)
    const proxy = await startSidecar(
      { executable: scriptPath, sha256, startupTimeoutMs: 10_000, ipcTimeoutMs: 10_000 },
      (spec) => {
        // 客户端不得把 token 放进命令行：argv 只有 Node 可执行文件与脚本路径。
        expect(spec.argv).toEqual([process.execPath, scriptPath])
        return spawnNode(scriptPath)
      },
    )
    expect(proxy.running).toBe(true)
    expect(await proxy.devicePublicKey()).toBe(FAKE_PUBLIC_KEY)

    const credential = { assignmentId: 'a1', taskNonce: 'n1', inputHash: 'sha256:h1' }
    const signed = await proxy.signEvidence({ credential, logDir: join(dir, 'logs'), outputDir: join(dir, 'out') })
    expect(signed.credential).toEqual(credential)
    expect(signed.proofSignature).toBe(FAKE_SIGNATURE)
    expect(signed.evidenceMeta.devicePubKey).toBe(FAKE_PUBLIC_KEY)

    await proxy.stop()
    expect(proxy.running).toBe(false)
    // 幂等：重复停止不抛错。
    await proxy.dispose()
    await expect(proxy.devicePublicKey()).rejects.toThrow(/未运行/)
  })

  it('子进程握手前退出时抛出可诊断错误', async () => {
    const brokenPath = join(dir, 'broken.cjs')
    await writeFile(brokenPath, 'console.error("boom"); process.exit(2)\n', 'utf8')
    const sha256 = await fileSha256(brokenPath)
    await expect(startSidecar({ executable: brokenPath, sha256, startupTimeoutMs: 5_000 }, () => spawnNode(brokenPath)))
      .rejects.toThrow(/握手前退出/)
  })
})
