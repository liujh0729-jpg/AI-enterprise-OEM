/**
 * 功能要求矩阵：把平铺的环境检测项聚合成“功能 → 环境要求 → 缺失影响”，
 * 并覆盖新增检测项（FFmpeg 编码器、草稿目录写入、ComfyUI custom_nodes）。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ENV_CAPABILITIES, capabilityReport, capabilityReports, summarizeCapabilities } from '../src/environment/requirements.ts'
import { scanEnvironment } from '../src/environment/scanner.ts'
import type { EnvCheckItem, EnvStatus } from '../src/environment/types.ts'
import type { CommandResult, CommandRunner } from '../src/environment/probe.ts'

let dir = ''

function ok (stdout = '', stderr = ''): CommandResult {
  return { ok: true, code: 0, stdout, stderr, error: '' }
}

function missing (): CommandResult {
  return { ok: false, code: 1, stdout: '', stderr: '', error: 'not found' }
}

function check (id: string, status: EnvStatus): EnvCheckItem {
  return { id, group: 'runtime', status, required: false, detail: { zh: id, en: id } }
}

function capabilityOf (id: string) {
  const found = ENV_CAPABILITIES.find(capability => capability.id === id)
  if (!found) throw new Error(`missing capability ${id}`)
  return found
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'env-requirements-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('创作功能要求矩阵', () => {
  it('为每个创作功能声明检测项要求与缺失影响', () => {
    expect(ENV_CAPABILITIES.map(capability => capability.id)).toEqual([
      'drama-compose', 'jianying-automation', 'image-editor', 'media-gen', 'comfyui-workflow', 'blockout-3d', 'capture-360',
    ])
    const checksOf = (id: string): string[] => capabilityOf(id).requirements.map(requirement => requirement.check)
    expect(checksOf('drama-compose')).toEqual(['ffmpeg', 'ffmpeg-encoders', 'ffprobe', 'disk'])
    expect(checksOf('jianying-automation')).toEqual([
      'key-aipdd', 'ffmpeg', 'ffprobe', 'vectcut-editor', 'vectcut-draft-writable', 'vectcut-editor-app', 'disk',
    ])
    expect(checksOf('image-editor')).toEqual(['memory', 'disk'])
    expect(checksOf('media-gen')).toEqual(['key-aipdd', 'key-mediakit', 'key-tos', 'disk'])
    expect(checksOf('comfyui-workflow')).toEqual([
      'comfyui-source', 'comfyui-python', 'comfyui-torch', 'ffmpeg', 'comfyui', 'comfyui-custom-nodes', 'code-git',
    ])
    expect(checksOf('blockout-3d')).toEqual(['blender', 'comfyui', 'disk', 'memory'])
    expect(checksOf('capture-360')).toEqual(['chromium-render', 'chrome-cdp'])
    for (const capability of ENV_CAPABILITIES) {
      expect(capability.title.zh).not.toBe('')
      expect(capability.title.en).not.toBe('')
      for (const requirement of capability.requirements) {
        expect(requirement.impact.zh).not.toBe('')
        expect(requirement.impact.en).not.toBe('')
        expect(requirement.purpose.zh).not.toBe('')
      }
    }
    expect(capabilityOf('drama-compose').requirements.find(row => row.check === 'ffmpeg-encoders')?.level).toBe('optional')
    expect(capabilityOf('blockout-3d').requirements.find(row => row.check === 'blender')?.level).toBe('required')
  })

  it('把检测项状态映射成就绪、降级与不可用，并汇总缺失项', () => {
    const ready = capabilityReport(capabilityOf('blockout-3d'), [
      check('blender', 'ok'), check('comfyui', 'ok'), check('disk', 'ok'), check('memory', 'ok'),
    ])
    expect(ready).toMatchObject({ state: 'ready', ready: 4, total: 4, percent: 100, gaps: [] })

    const degraded = capabilityReport(capabilityOf('image-editor'), [check('memory', 'warn'), check('disk', 'ok')])
    expect(degraded).toMatchObject({ state: 'degraded', ready: 1, total: 2, percent: 50 })
    expect(degraded.gaps).toEqual([{
      check: 'memory', level: 'optional', status: 'warn', impact: capabilityOf('image-editor').requirements[0]?.impact,
    }])

    const blocked = capabilityReport(capabilityOf('blockout-3d'), [check('blender', 'missing')])
    expect(blocked.state).toBe('blocked')
    expect(blocked.gaps.map(gap => gap.check)).toContain('blender')
    expect(blocked.gaps.find(gap => gap.check === 'blender')?.level).toBe('required')

    // 必需项“注意”也会阻塞；未上报的检测项按 info 处理，绝不推断成已安装。
    expect(capabilityReport(capabilityOf('comfyui-workflow'), [check('comfyui', 'warn')]).state).toBe('blocked')
    const unreported = capabilityReport(capabilityOf('capture-360'), [])
    expect(unreported.state).toBe('blocked')
    expect(unreported.gaps.every(gap => gap.status === 'info')).toBe(true)

    const summary = summarizeCapabilities(capabilityReports([
      check('ffmpeg', 'ok'), check('ffprobe', 'ok'), check('blender', 'ok'),
    ]))
    expect(summary.total).toBe(ENV_CAPABILITIES.length)
    expect(summary.ready + summary.degraded + summary.blocked).toBe(summary.total)
    expect(summary.gaps).toBeGreaterThan(0)
  })
})

describe('环境监测新增检测项', () => {
  function runWith (encoders: string): CommandRunner {
    return async (command, args) => {
      if (command === 'ffmpeg') {
        if (args[0] === '-version') return ok('ffmpeg version 6.1.1 Copyright')
        if (args.includes('-encoders')) return ok(encoders)
      }
      if (command === 'ffprobe' && args[0] === '-version') return ok('ffprobe version 6.1.1')
      return missing()
    }
  }

  async function scan (run: CommandRunner) {
    return scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: 'win32',
      env: { LOCALAPPDATA: join(dir, 'local'), ProgramFiles: join(dir, 'pf') },
      run,
      probe: async () => false,
      hasCredential: async () => false,
      release: async () => null,
      ipv6: (async () => null) as never,
    })
  }

  it('识别 libx264；缺失时提示回退 mpeg4', async () => {
    const withX264 = await scan(runWith(' V....D libx264  libx264 H.264 / AVC\n V....D mpeg4  MPEG-4 part 2\n'))
    const encoder = withX264.items.find(item => item.id === 'ffmpeg-encoders')
    expect(encoder).toMatchObject({ group: 'runtime', status: 'ok', required: false })
    expect(encoder?.detail.zh).toContain('libx264')

    const withoutX264 = await scan(runWith(' V....D mpeg4  MPEG-4 part 2\n'))
    const fallback = withoutX264.items.find(item => item.id === 'ffmpeg-encoders')
    expect(fallback).toMatchObject({ status: 'warn' })
    expect(fallback?.hint?.zh).toContain('mpeg4')
    expect(fallback?.downloadUrl).toContain('ffmpeg/builds')
    expect(withoutX264.capabilities.find(capability => capability.id === 'drama-compose')?.gaps.map(gap => gap.check))
      .toContain('ffmpeg-encoders')
  })

  it('检测草稿目录写入权限与 ComfyUI custom_nodes 可写', async () => {
    const draft = join(dir, 'local', 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft')
    const customNodes = join(dir, 'comfy-custom')
    await mkdir(draft, { recursive: true })
    await mkdir(customNodes, { recursive: true })
    await mkdir(join(dir, 'comfyui'), { recursive: true })
    await writeFile(join(dir, 'comfyui', 'config.json'), JSON.stringify({ url: 'http://127.0.0.1:8188', customNodesDir: customNodes }))

    const report = await scan(runWith(''))
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('vectcut-draft-writable')).toMatchObject({ group: 'vectcut', status: 'ok', path: draft })
    expect(byId.get('comfyui-custom-nodes')).toMatchObject({ group: 'render', status: 'ok', path: customNodes })
    expect(report.items.filter(item => item.id === 'memory')).toHaveLength(1)
    expect(report.items.filter(item => item.id === 'disk')).toHaveLength(1)
    expect(report.capabilities.map(capability => capability.id)).toEqual(ENV_CAPABILITIES.map(capability => capability.id))
  })

  it('未配置或配置错误时不伪造 custom_nodes 就绪', async () => {
    const unconfigured = await scan(runWith(''))
    const byId = new Map(unconfigured.items.map(item => [item.id, item]))
    expect(byId.get('comfyui-custom-nodes')).toMatchObject({ status: 'info' })
    expect(byId.get('vectcut-draft-writable')).toMatchObject({ status: 'info' })

    await mkdir(join(dir, 'comfyui'), { recursive: true })
    await writeFile(join(dir, 'comfyui', 'config.json'), JSON.stringify({ customNodesDir: join(dir, 'does-not-exist') }))
    const broken = await scan(runWith(''))
    expect(broken.items.find(item => item.id === 'comfyui-custom-nodes')).toMatchObject({ status: 'warn' })
  })
})
