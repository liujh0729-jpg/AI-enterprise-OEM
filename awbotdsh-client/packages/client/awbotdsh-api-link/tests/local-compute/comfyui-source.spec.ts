import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildComfyDownloadCandidates,
  comfyEnvironmentMarker,
  ComfySourceManager,
  comfyVenvPython,
  compareComfyVersions,
  readComfySourceVersion,
  resolveBundledComfySource,
  resolveComfySourceRelease,
} from '../../src/local-compute/runtime/comfyui-source.js'

let home = ''
const previousHome = process.env.DSH_HOME

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'lc-comfy-source-'))
  process.env.DSH_HOME = home
})

afterEach(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  vi.restoreAllMocks()
  rmSync(home, { recursive: true, force: true })
})

function writeSource(dir: string, version: string): void {
  mkdirSync(join(dir, 'comfy'), { recursive: true })
  writeFileSync(join(dir, 'main.py'), 'print("comfyui")\n')
  writeFileSync(join(dir, 'comfyui_version.py'), `__version__ = "${version}"\n`)
  writeFileSync(join(dir, 'comfy', 'model_management.py'), '')
  writeFileSync(join(dir, 'requirements.txt'), 'torch\n')
}

function seedEnvironment(rootDir: string, version: string): void {
  const python = comfyVenvPython(rootDir, 'win32')
  mkdirSync(join(python, '..'), { recursive: true })
  writeFileSync(python, 'fake python')
  writeFileSync(comfyEnvironmentMarker(rootDir), JSON.stringify({
    version, python, torchVersion: '2.6.0', installedAt: new Date().toISOString(),
  }))
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

interface FakeCommand {
  readonly command: string
  readonly args: string[]
}

function fakeProcessSpawn(options: {
  torchVersion?: string
  torchInstalled?: boolean
  cudaAvailable?: boolean
  nvidia?: boolean
  onExtract?: (dest: string) => void
} = {}) {
  const calls: FakeCommand[] = []
  let torchInstalled = options.torchInstalled !== false
  let cudaAvailable = options.cudaAvailable === true
  const spawn = ((command: string, args: string[]) => {
    calls.push({ command, args })
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter
      stderr: EventEmitter
      kill(): void
    }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => { child.emit('close', 1) }
    const emit = (text: string, stream: EventEmitter = child.stdout): void => {
      stream.emit('data', Buffer.from(text))
    }
    queueMicrotask(() => {
      let code = 0
      if (command === 'nvidia-smi') {
        if (options.nvidia !== false) emit('NVIDIA GeForce RTX 5060 Ti\n')
        else code = 1
      } else if (args.includes('--version')) {
        emit('Python 3.12.5\n')
      } else if (args.includes('-m') && args.includes('venv')) {
        const venvDir = args[args.length - 1] ?? ''
        if (venvDir) {
          const python = join(venvDir, 'Scripts', 'python.exe')
          mkdirSync(join(python, '..'), { recursive: true })
          writeFileSync(python, 'fake python')
        }
      } else if (args[0] === '-m' && args[1] === 'pip' && args[2] === '--version') {
        emit('pip 25.0\n')
      } else if (args[0] === '-c' && String(args[1]).includes('torch.cuda.is_available')) {
        if (torchInstalled) emit(cudaAvailable ? 'CUDA_OK\n' : 'CUDA_NO\n')
        else {
          emit('ModuleNotFoundError: No module named torch\n', child.stderr)
          code = 1
        }
      } else if (args[0] === '-c' && String(args[1]).includes('import torch')) {
        if (torchInstalled) emit(`${options.torchVersion ?? '2.6.0'}\n`)
        else {
          emit('ModuleNotFoundError: No module named torch\n', child.stderr)
          code = 1
        }
      } else if (args[0] === '-m' && args[1] === 'pip' && args[2] === 'install') {
        if (args.includes('torch')) {
          torchInstalled = true
          cudaAvailable = args.includes('--index-url') && args.includes('https://download.pytorch.org/whl/cu130')
        }
        emit('Successfully installed packages\n')
      } else if (command === 'powershell.exe' || command === 'unzip') {
        const joined = args.join(' ')
        const embedded = /-DestinationPath "((?:[^"\\]|\\.)*)"/.exec(joined)?.[1]
        const dest = embedded ? JSON.parse(`"${embedded}"`) as string : ''
        options.onExtract?.(dest)
      }
      child.emit('close', code)
    })
    return child
  }) as never
  return { spawn, calls }
}

describe('ComfyUI 源码版本与下载源', () => {
  it('插件默认内置 ComfyUI 源码并可读取版本号', async () => {
    const bundled = resolveBundledComfySource()
    expect(bundled).not.toBeNull()
    if (bundled === null) return
    expect(existsSync(join(bundled, 'main.py'))).toBe(true)
    const version = await readComfySourceVersion(bundled)
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('版本比较与下载候选源：GitHub 官方直连优先，后续为备用加速镜像', () => {
    expect(compareComfyVersions('0.49.0', '0.50.0')).toBe(-1)
    expect(compareComfyVersions('0.50.0', '0.50.0')).toBe(0)
    expect(compareComfyVersions('v0.51.0', '0.50.9')).toBe(1)
    const candidates = buildComfyDownloadCandidates(
      'https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/v0.49.0.zip',
    )
    expect(candidates[0]).toEqual({
      url: 'https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/v0.49.0.zip',
      label: 'GitHub 官方直连',
    })
    expect(candidates.length).toBeGreaterThan(2)
    expect(candidates.some(item => item.url.startsWith('https://gh-proxy.com/https://github.com/'))).toBe(true)
  })

  it('GitHub API 直连失败时通过 gh-proxy 解析 release tag', async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url === 'https://api.github.com/repos/Comfy-Org/ComfyUI/releases/latest') {
        throw new Error('network down')
      }
      if (url.startsWith('https://gh-proxy.com/https://api.github.com/')) {
        return jsonResponse({ tag_name: 'v0.50.1' })
      }
      return new Response('no', { status: 503 })
    }) as unknown as typeof fetch
    const release = await resolveComfySourceRelease(fetchFn)
    expect(release).toEqual({
      version: '0.50.1',
      tag: 'v0.50.1',
      url: 'https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/v0.50.1.zip',
    })
  })
})

describe('ComfySourceManager', () => {
  it('首次使用把随包源码复制到可写数据目录，版本高于/等于本地时不提示更新', async () => {
    const bundled = join(home, 'bundled')
    writeSource(bundled, '0.49.0')
    const rootDir = join(home, 'runtimes', 'comfyui')
    const fetchFn = vi.fn(async () => jsonResponse({ tag_name: 'v0.49.0' })) as unknown as typeof fetch
    const manager = new ComfySourceManager({ rootDir, bundledDir: bundled, fetch: fetchFn })
    const status = await manager.sourceStatus()
    expect(status).toMatchObject({ installed: true, version: '0.49.0', source: 'managed' })
    expect(status.path).toBe(join(rootDir, 'source'))
    expect(status.environment.installed).toBe(false)
    expect(existsSync(join(rootDir, 'source', 'main.py'))).toBe(true)
    expect(readFileSync(join(rootDir, 'source', 'comfyui_version.py'), 'utf8')).toContain('0.49.0')

    const check = await manager.checkUpdate(true)
    expect(check).toMatchObject({
      sourceInstalled: true,
      localVersion: '0.49.0',
      latestVersion: '0.49.0',
      updateAvailable: false,
    })
  })

  it('首次安装基于已下载源码创建虚拟环境并安装 PyTorch 与 ComfyUI 依赖', async () => {
    const bundled = join(home, 'bundled')
    writeSource(bundled, '0.49.0')
    const rootDir = join(home, 'runtimes', 'comfyui')
    const { spawn, calls } = fakeProcessSpawn({ torchVersion: '2.6.0', torchInstalled: false })
    const manager = new ComfySourceManager({
      platform: 'win32', rootDir, bundledDir: bundled, spawn, basePython: 'fake-python',
    })
    const initial = await manager.startInstall()
    expect(initial.phase).toBe('preparing')
    const done = await manager.settled()
    expect(done.phase).toBe('done')
    expect(done.mode).toBe('install')
    expect(done.version).toBe('0.49.0')
    expect(done.percent).toBe(100)
    const status = await manager.sourceStatus()
    expect(status.environment.installed).toBe(true)
    expect(status.environment.python).toBe(comfyVenvPython(rootDir, 'win32'))
    const marker = JSON.parse(readFileSync(comfyEnvironmentMarker(rootDir), 'utf8')) as {
      version: string; torchVersion: string
    }
    expect(marker.version).toBe('0.49.0')
    expect(marker.torchVersion).toBe('2.6.0')
    expect(calls.some(call => call.args.includes('venv'))).toBe(true)
    expect(calls.some(call => call.args.includes('torch') && call.args.includes('torchvision'))).toBe(true)
    expect(calls.some(call => call.args.includes('-r'))).toBe(true)
  })

  it('NVIDIA 机器安装 CUDA 版 PyTorch（--index-url），不会有 GPU 时却退回 CPU', async () => {
    const bundled = join(home, 'bundled')
    writeSource(bundled, '0.49.0')
    const rootDir = join(home, 'runtimes', 'comfyui')
    const { spawn, calls } = fakeProcessSpawn({ torchVersion: '2.6.0', torchInstalled: false, nvidia: true })
    const manager = new ComfySourceManager({
      platform: 'win32', rootDir, bundledDir: bundled, spawn, basePython: 'fake-python',
    })
    await manager.startInstall()
    const done = await manager.settled()
    expect(done.phase).toBe('done')
    const torchInstall = calls.find(call => call.args.includes('torch') && call.args.includes('torchvision'))
    expect(torchInstall?.args).toContain('--index-url')
    expect(torchInstall?.args).toContain('https://download.pytorch.org/whl/cu130')
  })

  it('已有 CPU 版 PyTorch 时启动模式回退 cpu，避免 ComfyUI 调 CUDA 崩溃', async () => {
    const bundled = join(home, 'bundled')
    writeSource(bundled, '0.49.0')
    const rootDir = join(home, 'runtimes', 'comfyui')
    const { spawn } = fakeProcessSpawn({ torchVersion: '2.16.0+cpu', cudaAvailable: false, nvidia: true })
    const manager = new ComfySourceManager({
      platform: 'win32', rootDir, bundledDir: bundled, spawn, basePython: 'fake-python',
    })
    // 模拟已存在的 CPU 版环境（不触发安装）。
    await manager.sourceStatus()
    seedEnvironment(rootDir, '0.49.0')
    expect(await manager.resolveComfyLaunchMode()).toBe('cpu')
  })

  it('本地版本低于 GitHub 时更新源码，自动切换备用源并保留用户数据与已装环境', async () => {
    const bundled = join(home, 'bundled')
    writeSource(bundled, '0.49.0')
    const rootDir = join(home, 'runtimes', 'comfyui')
    const sourceDir = join(rootDir, 'source')
    mkdirSync(join(sourceDir, 'models', 'checkpoints'), { recursive: true })
    mkdirSync(join(sourceDir, 'custom_nodes', 'my-node'), { recursive: true })
    writeFileSync(join(sourceDir, 'main.py'), 'old')
    writeFileSync(join(sourceDir, 'comfyui_version.py'), '__version__ = "0.49.0"\n')
    writeFileSync(join(sourceDir, 'models', 'checkpoints', 'old-model.bin'), 'model')
    writeFileSync(join(sourceDir, 'custom_nodes', 'my-node', 'node.py'), 'node')
    writeFileSync(join(sourceDir, 'extra_model_paths.yaml'), 'custom: true\n')

    const archiveUrl = 'https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/v0.50.0.zip'
    const called: string[] = []
    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input)
      called.push(url)
      if (url === 'https://api.github.com/repos/Comfy-Org/ComfyUI/releases/latest') {
        return jsonResponse({ tag_name: 'v0.50.0' })
      }
      if (url === archiveUrl) return new Response('bad gateway', { status: 502 })
      if (url === `https://gh-proxy.com/${archiveUrl}`) {
        return new Response(Buffer.from('zip-bytes'), {
          status: 200,
          headers: { 'content-type': 'application/zip', 'content-length': '9' },
        })
      }
      return new Response('no', { status: 404 })
    }) as unknown as typeof fetch
    const { spawn, calls } = fakeProcessSpawn({
      torchVersion: '2.6.0',
      onExtract: (dest) => {
        const newRoot = join(dest, 'ComfyUI-0.50.0')
        writeSource(newRoot, '0.50.0')
      },
    })
    const manager = new ComfySourceManager({
      platform: 'win32', rootDir, bundledDir: bundled, fetch: fetchFn, spawn, basePython: 'fake-python',
    })
    const initial = await manager.startUpdate()
    expect(initial.phase).toBe('downloading')
    const done = await manager.settled()
    expect(done.phase).toBe('done')
    expect(done.mode).toBe('update')
    expect(done.version).toBe('0.50.0')
    expect(done.source).toContain('gh-proxy')
    expect(called).toContain(archiveUrl)
    expect(called).toContain(`https://gh-proxy.com/${archiveUrl}`)
    expect(calls.some(call => call.command === 'powershell.exe')).toBe(true)
    expect(await readComfySourceVersion(sourceDir)).toBe('0.50.0')
    // 用户模型、自定义节点与配置在更新后保留。
    expect(readFileSync(join(sourceDir, 'models', 'checkpoints', 'old-model.bin'), 'utf8')).toBe('model')
    expect(readFileSync(join(sourceDir, 'custom_nodes', 'my-node', 'node.py'), 'utf8')).toBe('node')
    expect(readFileSync(join(sourceDir, 'extra_model_paths.yaml'), 'utf8')).toBe('custom: true\n')
    expect(existsSync(join(rootDir, '.source-update'))).toBe(false)
    expect((await manager.sourceStatus()).environment.installed).toBe(true)

    const check = await manager.checkUpdate(false)
    expect(check).toMatchObject({ localVersion: '0.50.0', latestVersion: '0.50.0', updateAvailable: false })
  })

  it('已是最新且环境已安装时更新直接完成且不下载源码包', async () => {
    const bundled = join(home, 'bundled')
    writeSource(bundled, '0.49.0')
    const rootDir = join(home, 'runtimes', 'comfyui')
    await new ComfySourceManager({ rootDir, bundledDir: bundled }).sourceStatus()
    seedEnvironment(rootDir, '0.49.0')
    const called: string[] = []
    const fetchFn = vi.fn(async (input: string | URL) => {
      called.push(String(input))
      return jsonResponse({ tag_name: 'v0.49.0' })
    }) as unknown as typeof fetch
    const spawn = vi.fn() as unknown as never
    const manager = new ComfySourceManager({
      platform: 'win32', rootDir, bundledDir: bundled, fetch: fetchFn, spawn, basePython: 'fake-python',
    })
    await manager.startUpdate()
    const status = await manager.settled()
    expect(status.phase).toBe('done')
    expect(status.status).toContain('已是最新')
    expect(called).toHaveLength(1)
    expect(spawn).not.toHaveBeenCalled()
  })
})
