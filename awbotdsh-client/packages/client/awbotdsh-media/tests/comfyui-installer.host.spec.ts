import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { ComfyInstaller } from '../src/tools/comfyui/host/installer.js'

// The spawn fake materializes the portable-bundle layout the verifier looks for, so the
// installer's proof-by-files logic is exercised without downloading or extracting anything.
function fakeSpawn(onStart?: (dest: string) => Promise<void> | void) {
  const calls: { command: string; args: string[] }[] = []
  const fn = (_command: string, args: string[]) => {
    calls.push({ command: _command, args })
    const child = new EventEmitter() as EventEmitter & { kill(): void; stderr: EventEmitter; pid: number }
    child.kill = () => { child.emit('close', 1) }
    child.stderr = new EventEmitter()
    child.pid = 1234
    queueMicrotask(() => {
      void (async () => {
        const oarg = args.find(a => a.startsWith('-o'))
        const embedded = args.join(' ').match(/-DestinationPath "((?:[^"\\]|\\.)*)"/)?.[1]
        const dest: string = oarg ? oarg.slice(2) : embedded ? (JSON.parse('"' + embedded + '"') as string) : ''
        await onStart?.(dest)
        child.emit('close', 0)
      })()
    })
    return child
  }
  return { fn: fn as never, calls }
}

function fakeFetch(chunks: Uint8Array[], opts: { fail?: number; ignoreAbort?: boolean } = {}) {
  return (async (_url: string, init?: { signal?: AbortSignal }) => {
    const signal = init?.signal
    let index = 0
    return {
      ok: !opts.fail, status: opts.fail ?? 200,
      headers: { get: (name: string) => name.toLowerCase() === 'content-length' ? String(chunks.reduce((n, c) => n + c.byteLength, 0)) : null },
      body: { getReader: () => ({ read: () => new Promise((resolvePromise, rejectPromise) => {
        if (signal && !opts.ignoreAbort) signal.addEventListener('abort', () =>{  rejectPromise(signal.reason instanceof Error ? signal.reason : new Error('fetch aborted')) }, { once: true })
        setTimeout(() => {
          if (index < chunks.length) resolvePromise({ done: false, value: chunks[index++] })
          else resolvePromise({ done: true, value: undefined })
        }, 1)
      }) }) },
    }
  }) as never
}

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-comfy-install-'))
}

const portable = join('ComfyUI_windows_portable', 'ComfyUI')

describe('ComfyUI 一键安装器', () => {
  it('拒绝非 Windows、非法目录与非法压缩包地址', async () => {
    const work = await tempDir()
    const linux = new ComfyInstaller(work, { platform: 'linux' })
    await expect(linux.start({ dir: 'C:\\x', url: 'https://host/a.zip' })).rejects.toThrow('仅支持 Windows')
    const installer = new ComfyInstaller(work, { platform: 'win32' })
    await expect(installer.start({ dir: 'relative/path', url: 'https://host/a.zip' })).rejects.toThrow('绝对安装目录')
    await expect(installer.start({ dir: 'C:\\', url: 'https://host/a.zip' })).rejects.toThrow('盘符根目录')
    await expect(installer.start({ dir: 'C:\\AI\\ComfyUI', url: 'https://host/a.exe' })).rejects.toThrow('.zip 或 .7z')
    await expect(installer.start({ dir: 'C:\\AI\\ComfyUI', url: 'file:///C:/a.zip' })).rejects.toThrow('http/https')
  })

  it('下载并解压后校验出 ComfyUI 目录，任务期间拒绝重复开始', async () => {
    const work = await tempDir()
    const target = join(work, 'install-target')
    const spawn = fakeSpawn(async (dest) => {
      await mkdir(join(dest, portable, 'comfy'), { recursive: true })
      await writeFile(join(dest, portable, 'main.py'), 'print("comfyui")')
    })
    let onDoneCalls = 0
    const installer = new ComfyInstaller(work, { platform: 'win32', spawn: spawn.fn,
      fetch: fakeFetch([Buffer.from('a'), Buffer.from('b')]), onDone: () => { onDoneCalls += 1 } })
    const started = await installer.start({ dir: target, url: 'https://mirror.example/ComfyUI_windows_portable_nvidia.zip' })
    expect(started.phase).toBe('downloading')
    await expect(installer.start({ dir: target, url: 'https://mirror.example/a.zip' })).rejects.toThrow('正在进行')
    await installer.settled()
    const status = installer.getStatus()
    expect(status.phase).toBe('done')
    expect(status.comfyRoot).toBe(join(target, portable))
    expect(onDoneCalls).toBe(1)
    expect(spawn.calls[0]!.command).toBe('powershell.exe')
    expect(spawn.calls[0]!.args.join(' ')).toContain('Expand-Archive')
    await expect(stat(join(work, 'install.log'))).resolves.toBeTruthy()
    // The archive is transient: a finished install leaves no multi-gigabyte copy behind.
    expect(await readdir(target)).toEqual(['ComfyUI_windows_portable'])
  })

  it('解压产物不是 ComfyUI 时明确失败', async () => {
    const work = await tempDir()
    const installer = new ComfyInstaller(work, { platform: 'win32', spawn: fakeSpawn().fn,
      fetch: fakeFetch([Buffer.from('x')]) })
    await installer.start({ dir: join(work, 't'), url: 'https://mirror.example/portable.zip' })
    await installer.settled()
    expect(installer.getStatus().phase).toBe('failed')
    expect(installer.getStatus().error).toContain('没有 ComfyUI')
  })

  it('取消下载留下可解释的失败态', async () => {
    const work = await tempDir()
    const installer = new ComfyInstaller(work, { platform: 'win32', spawn: fakeSpawn().fn,
      fetch: fakeFetch(Array.from({ length: 50 }, () => Buffer.alloc(8))) })
    await installer.start({ dir: join(work, 't'), url: 'https://mirror.example/portable.zip' })
    installer.cancel()
    await installer.settled()
    expect(installer.getStatus().phase).toBe('cancelled')
    expect(installer.getStatus().error).toContain('取消')
  })

  it('.7z 走 7z.exe 参数，等待接口有上限', async () => {
    const work = await tempDir()
    const spawn = fakeSpawn(async (dest) => {
      await mkdir(join(dest, 'ComfyUI', 'comfy'), { recursive: true })
      await writeFile(join(dest, 'ComfyUI', 'main.py'), 'x')
    })
    const installer = new ComfyInstaller(work, { platform: 'win32', spawn: spawn.fn, fetch: fakeFetch([Buffer.from('a')]) })
    await installer.start({ dir: join(work, 't2'), url: 'https://mirror.example/ComfyUI.7z' })
    const waiting = installer.wait(50)
    expect(['downloading', 'extracting', 'verifying', 'done']).toContain((await waiting).phase)
    await installer.settled()
    expect(installer.getStatus().phase).toBe('done')
    expect(spawn.calls[0]!.args[0]).toBe('x')
  })
})

describe('ComfyUI 安装策略（可选，不改变默认流程）', () => {
  it('配置了主机白名单时，白名单外的地址在下载前被拒绝', async () => {
    const work = await tempDir()
    const spawn = fakeSpawn()
    const installer = new ComfyInstaller(work, { platform: 'win32', spawn: spawn.fn,
      fetch: fakeFetch([Buffer.from('a')]), policy: { allowedHosts: ['mirror.example'] } })
    await expect(installer.start({ dir: join(work, 't'), url: 'https://evil.example/portable.zip' }))
      .rejects.toThrow('允许的主机')
    expect(spawn.calls).toHaveLength(0)
    // A host on the list (or under it) still works, so the policy narrows without breaking the flow.
    const started = await installer.start({ dir: join(work, 't'), url: 'https://cdn.mirror.example/portable.zip' })
    expect(started.phase).toBe('downloading')
    await installer.settled()
  })

  it('没有配置策略时，任意 http/https 直链照旧可用', async () => {
    const work = await tempDir()
    const spawn = fakeSpawn(async (dest) => {
      await mkdir(join(dest, 'ComfyUI', 'comfy'), { recursive: true })
      await writeFile(join(dest, 'ComfyUI', 'main.py'), 'x')
    })
    const installer = new ComfyInstaller(work, { platform: 'win32', spawn: spawn.fn, fetch: fakeFetch([Buffer.from('a')]) })
    await installer.start({ dir: join(work, 't0'), url: 'https://any-host.example/portable.zip' })
    await installer.settled()
    expect(installer.getStatus().phase).toBe('done')
    expect(installer.getStatus().sha256).toBeUndefined()
  })

  it('哈希不一致时失败且不解压；一致时记录摘要', async () => {
    const work = await tempDir()
    const chunks = [Buffer.from('ab'), Buffer.from('cd')]
    const digest = createHash('sha256').update(Buffer.concat(chunks)).digest('hex')
    const spawnBad = fakeSpawn()
    const wrong = new ComfyInstaller(work, { platform: 'win32', spawn: spawnBad.fn,
      fetch: fakeFetch(chunks), policy: { sha256: '0'.repeat(64) } })
    await wrong.start({ dir: join(work, 'bad'), url: 'https://mirror.example/portable.zip' })
    await wrong.settled()
    expect(wrong.getStatus().phase).toBe('failed')
    expect(wrong.getStatus().error).toContain('校验失败')
    expect(spawnBad.calls).toHaveLength(0)

    const good = new ComfyInstaller(work, { platform: 'win32', spawn: fakeSpawn().fn,
      fetch: fakeFetch(chunks), policy: { sha256: digest } })
    await good.start({ dir: join(work, 'good'), url: 'https://mirror.example/portable.zip' })
    await good.settled()
    const status = good.getStatus()
    expect(status.phase).toBe('failed')
    expect(status.sha256).toBe(digest)
  })
})
