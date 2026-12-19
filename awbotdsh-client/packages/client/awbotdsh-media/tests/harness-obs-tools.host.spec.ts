import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { obsTools } from '../src/harness/adapters/obs-tools.js'
import { HarnessError } from '../src/harness/output.js'

/** 工具的执行入口（工具定义在运行时接受参数对象并返回文本）。 */
type ToolLike = { execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }

/** 一份贴近真实的场景集合：一个场景、摄像头来源，外加未知字段。 */
function fixture (): Record<string, unknown> {
  return {
    name: '直播',
    current_scene: 'Main',
    current_program_scene: 'Main',
    scene_order: [{ name: 'Main' }],
    sources: [
      {
        name: 'Main',
        uuid: 'scene-main-uuid',
        id: 'scene',
        versioned_id: 'scene',
        settings: { items: [{ name: 'Webcam', source_uuid: 'webcam-uuid', visible: true, locked: false, id: 1 }], id_counter: 2 },
      },
      {
        name: 'Webcam',
        uuid: 'webcam-uuid',
        id: 'dshow_input',
        versioned_id: 'dshow_input',
        settings: { video_device_id: 'cam-1' },
        volume: 1,
        muted: false,
        filters: [{ name: 'Color Correction', id: 'color_filter_v2', enabled: true, settings: {} }],
        unknown_key: { keep: true },
      },
    ],
  }
}

const exec = { signal: new AbortController().signal }

/** 按名字取工具并收窄成可直接调用的形态。 */
function toolOf (tools: ToolDefinition[], name: string): ToolLike {
  const found = tools.find(tool => tool.name === name)
  if (found === undefined) throw new Error(`工具不存在：${name}`)
  return found as unknown as { execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }
}

describe('OBS 场景集合工具', () => {
  let root = ''
  let collectionsDir = ''
  let tools: ToolDefinition[]

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'obs-tools-'))
    collectionsDir = join(root, 'basic', 'scenes')
    await mkdir(collectionsDir, { recursive: true })
    await writeFile(join(collectionsDir, '直播.json'), JSON.stringify(fixture()))
    await writeFile(join(root, 'basic', 'global.ini'), '[General]\nSceneCollection=直播\n')
    tools = obsTools({ collectionsDir: () => collectionsDir })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('注册三个工具并列出场景集合（含当前集合）', async () => {
    expect(tools.map(tool => tool.name)).toEqual(['obs_collections', 'obs_scenes', 'obs_edit'])
    const text = await toolOf(tools, 'obs_collections').execute({}, exec)
    expect(text).toContain('直播.json')
    expect(text).toContain(collectionsDir)
    expect(text).toContain('[当前]')
    expect(text).toContain('当前场景集合：直播')
  })

  it('读取场景与来源详情', async () => {
    const scenes = toolOf(tools, 'obs_scenes')
    const all = await scenes.execute({ collection: '直播.json' }, exec)
    expect(all).toContain('- Main（场景，当前，1 个来源）')
    expect(all).toContain('Webcam [dshow_input]')
    const one = await scenes.execute({ collection: '直播', scene: 'Main' }, exec)
    expect(one).toContain('场景「Main」的来源')
    expect(one).toContain('Color Correction')
    expect(one).toContain('音量=1')
  })

  it('通过 obs_edit 添加来源后能在 obs_scenes 里看到', async () => {
    const edit = toolOf(tools, 'obs_edit')
    const added = await edit.execute({ collection: '直播.json', action: 'add-source', scene: 'Main', source: 'Overlay', value: 'browser_source', settingsJson: { url: 'https://x' } }, exec)
    expect(added).toContain('Overlay')
    expect(added).toContain('已保存到')
    const scenes = await toolOf(tools, 'obs_scenes').execute({ collection: '直播.json', scene: 'Main' }, exec)
    expect(scenes).toContain('Overlay [browser_source]')
  })

  it('set-visible 隐藏来源并写回文件', async () => {
    const edit = toolOf(tools, 'obs_edit')
    const hidden = await edit.execute({ collection: '直播.json', action: 'set-visible', source: 'Webcam', value: false }, exec)
    expect(hidden).toContain('隐藏')
    const scenes = await toolOf(tools, 'obs_scenes').execute({ collection: '直播.json', scene: 'Main' }, exec)
    expect(scenes).toContain('Webcam [dshow_input] uuid=webcam-uuid 隐藏')
  })

  it('不存在的来源报 not-found 并点名', async () => {
    const error = await toolOf(tools, 'obs_edit')
      .execute({ collection: '直播.json', action: 'set-volume', source: 'Ghost', value: 1 }, exec)
      .catch((value: unknown) => value)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as HarnessError).type).toBe('not-found')
    expect((error as HarnessError).message).toContain('Ghost')
    expect((error as HarnessError).message).toContain('直播.json')
  })

  it('拒绝越出集合目录的文件名', async () => {
    const error = await toolOf(tools, 'obs_scenes')
      .execute({ collection: '../secret.json' }, exec)
      .catch((value: unknown) => value)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as HarnessError).type).toBe('invalid-input')
  })
})
