/**
 * 创作扩展的环境项：剪映/CapCut 客户端、ComfyUI 服务与 Blender（白模 / 3D 预演）。
 * 全部用注入的 platform/env/run/probe 与临时目录判断，不依赖本机真实安装。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanEnvironment } from '../src/environment/scanner.ts'
import { blenderSpec, editorAppSpecs } from '../src/environment/probe.ts'
import type { CommandResult, CommandRunner } from '../src/environment/probe.ts'

let dir = ''

function ok (stdout = '', stderr = ''): CommandResult {
  return { ok: true, code: 0, stdout, stderr, error: '' }
}

function missing (): CommandResult {
  return { ok: false, code: 1, stdout: '', stderr: '', error: 'not found' }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'env-creation-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('environment monitor creation extensions', () => {
  it('Linux：剪映/CapCut 记为不支持，Blender 与 ComfyUI 缺失时给官方下载链接', async () => {
    const probed: string[] = []
    const report = await scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: 'linux',
      env: {},
      run: async () => missing(),
      probe: async (url) => { probed.push(url); return false },
      hasCredential: async () => false,
      release: async () => null,
      ipv6: async () => null as never,
    })
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('aipddcut-editor-app')).toMatchObject({ group: 'aipddcut', status: 'unsupported', required: false })
    expect(byId.get('aipddcut-editor-app')?.hint?.zh).toContain('Linux')
    expect(byId.get('blender')).toMatchObject({ group: 'render', status: 'missing', required: false })
    expect(byId.get('blender')?.downloadUrl).toBe('https://www.blender.org/download/')
    expect(byId.get('comfyui')).toMatchObject({ group: 'render', status: 'missing' })
    expect(byId.get('comfyui')?.downloadUrl).toContain('ComfyUI')
    expect(probed).toContain('http://127.0.0.1:8188/system_stats')
    expect(report.summary.unsupported).toBe(1)
  })

  it('Windows：命中带版本号安装目录里的剪映与 Blender，并返回版本与路径', async () => {
    const jianying = join(dir, 'local', 'JianyingPro', 'Apps', '5.9.0', 'JianyingPro.exe')
    const blender = join(dir, 'pf', 'Blender Foundation', 'Blender 4.2', 'blender.exe')
    await mkdir(join(jianying, '..'), { recursive: true })
    await mkdir(join(blender, '..'), { recursive: true })
    await writeFile(jianying, '')
    await writeFile(blender, '')
    const run: CommandRunner = async (command, args) => {
      if (args[0] === '--version' && command.toLowerCase().endsWith('blender.exe')) return ok('Blender 4.2.1\n')
      return missing()
    }
    const report = await scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: 'win32',
      env: { ProgramFiles: join(dir, 'pf'), LOCALAPPDATA: join(dir, 'local') },
      run,
      probe: async () => false,
      hasCredential: async () => false,
      release: async () => null,
      ipv6: async () => null as never,
    })
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('aipddcut-editor-app')).toMatchObject({ status: 'ok' })
    expect(byId.get('aipddcut-editor-app')?.path).toBe(jianying)
    expect(byId.get('blender')).toMatchObject({ status: 'ok', version: '4.2.1' })
    expect(byId.get('blender')?.path).toBe(blender)
  })

  it('环境变量可覆盖安装目录探测（JIANYING_EXE / BLENDER_PATH）', async () => {
    const custom = join(dir, 'custom-jianying')
    const customBlender = join(dir, 'custom-blender')
    await writeFile(custom, '')
    await writeFile(customBlender, '')
    const report = await scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: 'darwin',
      env: { JIANYING_EXE: custom, BLENDER_PATH: customBlender },
      run: async () => missing(),
      probe: async () => false,
      hasCredential: async () => false,
      release: async () => null,
      ipv6: async () => null as never,
    })
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('aipddcut-editor-app')).toMatchObject({ status: 'ok', path: custom })
    // 可执行文件在，但读不到版本：给出 warn 而不是假装正常或报缺失。
    expect(byId.get('blender')).toMatchObject({ status: 'warn', path: customBlender })
  })

  it('ComfyUI 读取创作面板保存的地址并探测 /system_stats', async () => {
    const config = join(dir, 'comfyui', 'config.json')
    await mkdir(join(config, '..'), { recursive: true })
    await writeFile(config, JSON.stringify({ url: 'http://127.0.0.1:9199/', mcpEnabled: true }))
    const probed: string[] = []
    const report = await scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: 'linux',
      env: {},
      run: async () => missing(),
      probe: async (url) => { probed.push(url); return url.startsWith('http://127.0.0.1:9199/') },
      hasCredential: async () => false,
      release: async () => null,
      ipv6: async () => null as never,
    })
    const comfy = report.items.find(item => item.id === 'comfyui')
    expect(comfy).toMatchObject({ status: 'ok', path: 'http://127.0.0.1:9199' })
    expect(probed).toContain('http://127.0.0.1:9199/system_stats')
  })

  it('环境监测包含 ComfyUI 源码、Python 与 PyTorch 必要环境', async () => {
    const source = join(dir, 'awbotdsh-local-compute', 'runtimes', 'comfyui', 'source')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'main.py'), 'print(1)')
    await writeFile(join(source, 'comfyui_version.py'), '__version__ = "0.50.0"\n')
    const run: CommandRunner = async (command, args) => {
      if (command === 'python' && args[0] === '--version') return ok('Python 3.12.5\n')
      if (command === 'python' && args[0] === '-c' && String(args[1]).includes('import torch')) return ok('2.6.0\n')
      return missing()
    }
    const report = await scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: 'win32',
      env: {},
      run,
      probe: async () => false,
      hasCredential: async () => false,
      release: async () => null,
      ipv6: async () => null as never,
    })
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('comfyui-source')).toMatchObject({ group: 'render', status: 'ok', version: '0.50.0', path: source })
    expect(byId.get('comfyui-python')).toMatchObject({ group: 'render', status: 'ok', version: '3.12.5' })
    expect(byId.get('comfyui-torch')).toMatchObject({ group: 'render', status: 'ok', version: '2.6.0' })
    const gaps = report.capabilities.find(capability => capability.id === 'comfyui-workflow')?.gaps.map(gap => gap.check) ?? []
    expect(gaps).not.toContain('comfyui-source')
    expect(gaps).not.toContain('comfyui-python')
    expect(gaps).not.toContain('comfyui-torch')
  })
})

describe('desktop app candidates', () => {
  it('Windows 的剪映/CapCut 与 Blender 候选优先环境变量、包含常见安装目录', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', JIANYING_EXE: 'D:\\Pro\\JianyingPro.exe' }
    const specs = editorAppSpecs('C:\\Users\\u', 'win32', env)
    expect(specs.map(spec => spec.name)).toEqual(['剪映专业版', 'CapCut'])
    expect(specs[0]?.envPaths[0]).toBe('D:\\Pro\\JianyingPro.exe')
    expect(specs[0]?.roots.some(root => root.endsWith(join('Local', 'JianyingPro')))).toBe(true)
    expect(specs[1]?.exe).toBe('CapCut.exe')
    expect(blenderSpec('C:\\Users\\u', 'win32', env).roots.some(root => root.includes('Blender Foundation'))).toBe(true)
  })

  it('macOS 使用 .app 包内路径，Linux 没有桌面客户端候选', () => {
    expect(editorAppSpecs('/Users/u', 'darwin', {}).some(spec => spec.roots.some(root => root.includes('/Applications/')))).toBe(true)
    expect(editorAppSpecs('/home/u', 'linux', {})).toEqual([])
    expect(blenderSpec('/home/u', 'linux', {}).exe).toBe('blender')
  })
})
