import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ComfyUIInstaller, findComfyRootSync, resolveComfyRelease } from '../src/runtime/comfyui-install.js'

let home = ''
const previousHome = process.env.DSH_HOME

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'lc-comfy-install-'))
  process.env.DSH_HOME = home
})

afterEach(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('ComfyUI 安装源解析', () => {
  it('从 GitHub Release 选择 nvidia 便携包并带上摘要', async () => {
    const digest = 'a'.repeat(64)
    const fetchFn = vi.fn(async () => jsonResponse({
      tag_name: 'v0.49.0',
      assets: [
        { name: 'ComfyUI_windows_portable_amd.7z', browser_download_url: 'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.49.0/ComfyUI_windows_portable_amd.7z' },
        {
          name: 'ComfyUI_windows_portable_nvidia.7z',
          browser_download_url: 'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.49.0/ComfyUI_windows_portable_nvidia.7z',
          digest: `sha256:${digest}`,
        },
      ],
    })) as unknown as typeof fetch
    const source = await resolveComfyRelease(fetchFn)
    expect(source.url).toContain('ComfyUI_windows_portable_nvidia.7z')
    expect(source.digest).toBe(digest)
    expect(source.version).toBe('v0.49.0')
  })

  it('API 不可用时回退到 latest 直链', async () => {
    const fetchFn = vi.fn(async () => new Response('no', { status: 503 })) as unknown as typeof fetch
    const source = await resolveComfyRelease(fetchFn)
    expect(source.url).toBe('https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_nvidia.7z')
  })
})

describe('ComfyUI 安装器', () => {
  it('定位便携包解压后的 ComfyUI 主目录', () => {
    const root = join(home, 'runtimes', 'comfyui')
    mkdirSync(join(root, 'ComfyUI_windows_portable', 'ComfyUI'), { recursive: true })
    // 没有 main.py 时不算安装完成。
    expect(findComfyRootSync(root)).toBeNull()
    writeFileSync(join(root, 'ComfyUI_windows_portable', 'ComfyUI', 'main.py'), 'print(1)')
    expect(findComfyRootSync(root)).toBe(join(root, 'ComfyUI_windows_portable', 'ComfyUI'))
  })

  it('下载、校验摘要、解压并校验出 ComfyUI 目录，保留进度状态', async () => {
    const archive = Buffer.from('fake-comfy-archive')
    const digest = createHash('sha256').update(archive).digest('hex')
    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url === 'https://www.7-zip.org/a/7zr.exe') {
        return new Response(new Uint8Array(120_000), {
          status: 200,
          headers: { 'content-length': '120000' },
        })
      }
      return new Response(archive, {
        status: 200,
        headers: { 'content-length': String(archive.byteLength) },
      })
    }) as unknown as typeof fetch
    const spawnCalls: Array<{ command: string; args: string[] }> = []
    const spawnFn = ((command: string, args: string[]) => {
      spawnCalls.push({ command, args })
      const child = new EventEmitter() as EventEmitter & { stderr: EventEmitter; kill(): void }
      child.stderr = new EventEmitter()
      child.kill = () => { child.emit('close', 1) }
      const outputArg = args.find((arg) => arg.startsWith('-o'))
      const destination = outputArg?.slice(2) || ''
      queueMicrotask(() => {
        mkdirSync(join(destination, 'ComfyUI_windows_portable', 'ComfyUI'), { recursive: true })
        writeFileSync(join(destination, 'ComfyUI_windows_portable', 'ComfyUI', 'main.py'), 'print(1)')
        child.emit('close', 0)
      })
      return child
    }) as never

    const target = join(home, 'runtimes', 'comfyui-target')
    const installer = new ComfyUIInstaller({
      platform: 'win32',
      targetDir: target,
      fetch: fetchFn,
      spawn: spawnFn,
      resolveSource: async () => ({
        url: 'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.49.0/ComfyUI_windows_portable_nvidia.7z',
        digest,
      }),
    })
    const started = await installer.start()
    expect(started.phase).toBe('downloading')
    const done = await installer.settled()
    expect(done.phase).toBe('done')
    expect(done.percent).toBe(100)
    expect(done.comfyRoot).toBe(join(target, 'ComfyUI_windows_portable', 'ComfyUI'))
    expect(readFileSync(join(done.comfyRoot!, 'main.py'), 'utf8')).toContain('print(1)')
    expect(spawnCalls[0]?.args[0]).toBe('x')
    expect(existsSync(join(target, '.dsh-comfyui-install'))).toBe(false)
  })

  it('摘要不一致时停止安装且不解压', async () => {
    const archive = Buffer.from('tampered')
    const fetchFn = vi.fn(async () => new Response(archive, {
      status: 200,
      headers: { 'content-length': String(archive.byteLength) },
    })) as unknown as typeof fetch
    const spawnFn = vi.fn() as unknown as never
    const target = join(home, 'runtimes', 'comfyui-bad')
    const installer = new ComfyUIInstaller({
      platform: 'win32',
      targetDir: target,
      fetch: fetchFn,
      spawn: spawnFn,
      resolveSource: async () => ({
        url: 'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.49.0/ComfyUI_windows_portable_nvidia.7z',
        digest: '0'.repeat(64),
      }),
    })
    await installer.start()
    const status = await installer.settled()
    expect(status.phase).toBe('failed')
    expect(status.error).toContain('校验失败')
    expect(spawnFn).not.toHaveBeenCalled()
  })
})
