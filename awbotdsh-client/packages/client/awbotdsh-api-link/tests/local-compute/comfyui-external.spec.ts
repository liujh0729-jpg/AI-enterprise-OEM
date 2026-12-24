import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildExternalComfyLaunch,
  detectExternalComfyUI,
  readMediaComfyConfig,
  validateExternalComfyDir,
} from '../../src/local-compute/runtime/comfyui-external.js'

/**
 * 已有 ComfyUI 探测：读取创作插件配置与目录结构，
 * 校验显式目录，并生成外部启动参数。
 */
let home = ''
const previous = process.env.DSH_HOME

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-comfy-external-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true })
})

async function writeComfy(root: string, version: string, options: { portable?: string } = {}): Promise<string> {
  const dir = join(root, 'ComfyUI')
  await mkdir(join(dir, 'comfy'), { recursive: true })
  await mkdir(join(dir, 'custom_nodes'), { recursive: true })
  await writeFile(join(dir, 'main.py'), 'print("comfyui")\n')
  await writeFile(join(dir, 'comfyui_version.py'), `__version__ = "${version}"\n`)
  if (options.portable) {
    await mkdir(join(options.portable, 'python_embeded'), { recursive: true })
    await writeFile(join(options.portable, 'python_embeded', 'python.exe'), 'fake python')
  }
  return dir
}

async function writeMediaConfig(value: Record<string, unknown>): Promise<void> {
  await mkdir(join(home, 'comfyui'), { recursive: true })
  await writeFile(join(home, 'comfyui', 'config.json'), JSON.stringify(value), 'utf8')
}

describe('已有 ComfyUI 探测与启动参数', () => {
  it('读取创作插件保存的配置，并从启动器目录识别已有 ComfyUI 与内置 Python', async () => {
    const portable = join(home, 'ComfyUI_windows_portable')
    const comfyDir = await writeComfy(portable, '0.52.1', { portable })
    await writeMediaConfig({
      url: 'http://127.0.0.1:8190/',
      launcher: { kind: 'comfyui', path: comfyDir },
      customNodesDir: join(comfyDir, 'custom_nodes'),
    })
    const media = readMediaComfyConfig(home)
    expect(media.url).toBe('http://127.0.0.1:8190')
    expect(media.launcherPath).toBe(comfyDir)
    const detection = detectExternalComfyUI('', home)
    expect(detection.configuredError).toBe('')
    expect(detection.detected).toMatchObject({
      dir: comfyDir,
      version: '0.52.1',
      python: join(portable, 'python_embeded', 'python.exe'),
      url: 'http://127.0.0.1:8190',
      source: 'media-config',
    })
  })

  it('显式配置的目录优先；无效目录给出可读错误并保留自动探测结果', async () => {
    const mediaPortable = join(home, 'media-portable')
    const mediaDir = await writeComfy(mediaPortable, '0.50.0', { portable: mediaPortable })
    await writeMediaConfig({ url: 'http://127.0.0.1:8188', launcher: { kind: 'comfyui', path: mediaDir } })
    const customPortable = join(home, 'my-portable')
    const customDir = await writeComfy(customPortable, '0.53.0', { portable: customPortable })
    const configured = detectExternalComfyUI(customPortable, home)
    expect(configured.configuredError).toBe('')
    expect(configured.detected).toMatchObject({ dir: customDir, version: '0.53.0', source: 'configured' })
    const invalidDir = join(home, 'not-comfy')
    await mkdir(invalidDir, { recursive: true })
    const invalid = detectExternalComfyUI(invalidDir, home)
    expect(invalid.configuredError).toContain('不是有效的 ComfyUI 安装目录')
    // 显式目录无效时仍可回退到创作插件保存的已有安装。
    expect(invalid.detected?.dir).toBe(mediaDir)
    expect(validateExternalComfyDir(customPortable)).toBe(customDir)
    expect(() => validateExternalComfyDir('relative/path')).toThrow('绝对路径')
    expect(() => validateExternalComfyDir(join(home, 'missing'))).toThrow('不存在')
  })

  it('按已探测目录生成启动命令：自带 Python 优先，监听配置的地址与端口', async () => {
    const portable = join(home, 'portable')
    const comfyDir = await writeComfy(portable, '0.52.0', { portable })
    const detection = detectExternalComfyUI(portable, home)
    expect(detection.detected).not.toBeNull()
    if (detection.detected === null) return
    const launch = buildExternalComfyLaunch(detection.detected, 'http://localhost:8190')
    expect(launch).toEqual({
      executable: join(portable, 'python_embeded', 'python.exe'),
      args: ['-s', join(comfyDir, 'main.py'), '--listen', '127.0.0.1', '--port', '8190'],
      cwd: comfyDir,
    })
  })

  it('拒绝 .lnk 快捷方式与缺少内置 Python 的目录，要求与内置 ComfyUI 配置一致', async () => {
    // 目录结构完整但没有任何 Python：无法一键启动。
    const noPythonRoot = join(home, 'no-python')
    const dir = join(noPythonRoot, 'ComfyUI')
    await mkdir(join(dir, 'comfy'), { recursive: true })
    await writeFile(join(dir, 'main.py'), 'print("comfyui")\n')
    await writeFile(join(dir, 'comfyui_version.py'), '__version__ = "0.52.0"\n')
    expect(() => validateExternalComfyDir(noPythonRoot)).toThrow('缺少内置 Python')
    const missingPython = detectExternalComfyUI(noPythonRoot, home)
    expect(missingPython.detected).toBeNull()
    expect(missingPython.configuredError).toContain('缺少内置 Python')

    // 创作插件只保存了 .lnk 快捷方式：不参与检测并被明确拒绝。
    const lnk = join(home, 'ComfyUI.lnk')
    await writeFile(lnk, 'fake shortcut')
    await writeMediaConfig({ url: 'http://127.0.0.1:8188', launcher: { kind: 'launcher', path: lnk } })
    const fromLnk = detectExternalComfyUI('', home)
    expect(fromLnk.detected).toBeNull()
    expect(fromLnk.configuredError).toContain('.lnk')
  })

  it('自动搜索常见目录：找到两层内的 ComfyUI 且只接受含内置 Python 的目录', async () => {
    const searchRoot = join(home, 'drive-root')
    const backup = join(searchRoot, '备份')
    const portableRoot = join(backup, 'ComfyUI_windows_portable')
    const comfyDir = await writeComfy(portableRoot, '0.53.1', { portable: portableRoot })
    // 另一个缺少 Python 的 ComfyUI 不应被采用。
    const noPython = join(searchRoot, 'ComfyUI_no_python')
    await mkdir(join(noPython, 'comfy'), { recursive: true })
    await writeFile(join(noPython, 'main.py'), 'print(1)\n')
    const result = detectExternalComfyUI('', home, { search: true, searchRoots: [searchRoot] })
    expect(result.configuredError).toBe('')
    expect(result.detected).toMatchObject({
      dir: comfyDir,
      version: '0.53.1',
      python: join(portableRoot, 'python_embeded', 'python.exe'),
      source: 'auto-detected',
      launchable: true,
    })
  })

  it('服务保存 ComfyUI 配置：校验回环地址与目录、写入设置并切换外部模式', async () => {
    const portable = join(home, 'saved-portable')
    const comfyDir = await writeComfy(portable, '0.52.2', { portable })
    let mode: string = 'bundled'
    let url = 'http://127.0.0.1:8188'
    let dir = ''
    const ops: unknown[] = []
    const ctx = {
      get: (name: string) => {
        if (name === 'credentials') return { resolve: async () => ({ value: '', source: 'file' }), describe: async () => ({ configured: false }) }
        if (name === 'settings') {
          return {
            mutate: async (ns: string, edits: Array<{ op: string; path: string[]; value: unknown }>) => {
              expect(ns).toBe('awbotdsh-api-link')
              for (const edit of edits) {
                ops.push(edit)
                if (edit.path[0] === 'comfyuiMode') mode = String(edit.value)
                if (edit.path[0] === 'comfyuiUrl') url = String(edit.value)
                if (edit.path[0] === 'comfyuiDir') dir = String(edit.value)
              }
            },
          }
        }
        return undefined
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    }
    const config = {
      ollamaUrl: { get: () => 'http://127.0.0.1:11434' },
      comfyuiUrl: { get: () => url },
      comfyuiMode: { get: () => mode },
      funasrUrl: { get: () => 'http://127.0.0.1:8741' },
      lightx2vUrl: { get: () => 'http://127.0.0.1:18752' },
      aipddcutUrl: { get: () => 'http://127.0.0.1:9000' },
      defaultModel: { get: () => 'm' },
      comfyuiDir: { get: () => dir },
    }
    const { LocalCompute } = await import('../../src/local-compute/service.js')
    const service = new LocalCompute(ctx as never, config as never)
    try {
      const view = await service.saveComfyUISettings({ mode: 'external', url: 'http://localhost:8190/', dir: portable })
      expect(ops).toEqual([
        { op: 'set', path: ['comfyuiMode'], value: 'external' },
        { op: 'set', path: ['comfyuiUrl'], value: 'http://localhost:8190' },
        { op: 'set', path: ['comfyuiDir'], value: comfyDir },
      ])
      expect(view.mode).toBe('external')
      expect(view.dir).toBe(comfyDir)
      expect(view.detected).toMatchObject({ dir: comfyDir, version: '0.52.2', source: 'configured' })
      expect(service.comfyuiMode()).toBe('external')
      expect(service.comfyuiDir()).toBe(comfyDir)
      await expect(service.saveComfyUISettings({ mode: 'external', url: 'http://192.168.1.5:8188', dir: portable }))
        .rejects.toThrow('只允许连接本机回环地址')
      await expect(service.saveComfyUISettings({ mode: 'external', url: 'http://127.0.0.1:8188', dir: join(home, 'missing') }))
        .rejects.toThrow('不存在')
    } finally {
      await service.dispose()
    }
  })
})
