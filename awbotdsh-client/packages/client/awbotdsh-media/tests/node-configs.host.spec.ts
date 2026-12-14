/**
 * 节点参数配置的持久化与清洗回归。
 *
 * 配置层写的是自由结构（前端字段目录决定键名），所以存储侧必须有边界：
 * 只收标量、限长度与数量、非对象输入不炸。否则一个坏值就能把整个画布配置读没。
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CONFIGS_SCHEMA_VERSION } from '../src/types.ts'
import {
  LEGACY_NODE_CONFIGS_BACKUP,
  LEGACY_NODE_CONFIGS_FILE,
  NODE_CONFIGS_FILE,
  exists,
  loadConfigs,
  sanitizeConfigs,
  saveConfigs,
  type NodeConfigs,
} from '../src/store.ts'
import { mediaParamsOf } from '../src/service.ts'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-configs-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('sanitizeConfigs', () => {
  it('只保留标量值，丢掉对象、数组与 NaN', () => {
    const result = sanitizeConfigs({
      video: { video: { prompt: 'ok', nested: { a: 1 }, list: [1], bad: Number.NaN, n: 5, on: true } },
    })
    expect(result.video!.video!).toEqual({ prompt: 'ok', n: 5, on: true })
  })

  it('非对象输入回空而不是抛错', () => {
    expect(sanitizeConfigs(null)).toEqual({})
    expect(sanitizeConfigs('x')).toEqual({})
    expect(sanitizeConfigs([1, 2])).toEqual({})
  })

  it('超长文本截断，键名限长', () => {
    const long = '字'.repeat(5000)
    const result = sanitizeConfigs({ video: { video: { prompt: long } } })
    expect(String(result.video!.video!.prompt).length).toBe(4000)
    const wideKey = 'k'.repeat(200)
    expect(Object.keys(sanitizeConfigs({ video: { video: { [wideKey]: 1 } } }).video!.video!)[0]!).toHaveLength(80)
  })

  it('节点、kind 与字段数量都有上限，防止前端塞爆磁盘', () => {
    const many: Record<string, unknown> = {}
    for (let index = 0; index < 400; index += 1) many[`node-${String(index)}`] = { video: { a: 1 } }
    expect(Object.keys(sanitizeConfigs(many)).length).toBe(200)
  })
})

describe('node-configs 落盘', () => {
  it('保存后能按项目读回，且写入的是清洗后的值', async () => {
    await saveConfigs(workspace, '123', { video: { video: { prompt: '春天的茶园', junk: { a: 1 } } } })
    expect(await exists(join(workspace, '123', LEGACY_NODE_CONFIGS_FILE))).toBe(false)
    const loaded = await loadConfigs(workspace, '123')
    expect(loaded.video!.video!).toEqual({ prompt: '春天的茶园' })
  })

  it('文件缺失回空对象；新文件内容损坏时给出可操作错误而不是静默回空', async () => {
    expect(await loadConfigs(workspace, 'missing')).toEqual({})
    await saveConfigs(workspace, '456', { video: { video: { a: 1 } } })
    await writeFile(join(workspace, '456', NODE_CONFIGS_FILE), '{ 坏 JSON', 'utf8')
    await expect(loadConfigs(workspace, '456')).rejects.toThrow(/node-configs\.json 无法读取.*修复或删除/)
  })
})

describe('configs.json → node-configs.json 迁移', () => {
  it('只有旧文件时读到旧内容，并迁移到新文件、旧文件转只读备份', async () => {
    const dir = join(workspace, 'legacy')
    await mkdir(dir, { recursive: true })
    const legacyText = JSON.stringify({ video: { video: { prompt: '旧配置' } } })
    await writeFile(join(dir, LEGACY_NODE_CONFIGS_FILE), legacyText, 'utf8')

    expect(await loadConfigs(workspace, 'legacy')).toEqual({ video: { video: { prompt: '旧配置' } } })

    const migrated = JSON.parse(await readFile(join(dir, NODE_CONFIGS_FILE), 'utf8')) as Record<string, unknown>
    expect(migrated).toEqual({
      schemaVersion: CONFIGS_SCHEMA_VERSION,
      nodes: { video: { video: { prompt: '旧配置' } } },
    })
    expect(await exists(join(dir, LEGACY_NODE_CONFIGS_FILE))).toBe(false)
    expect(await readFile(join(dir, LEGACY_NODE_CONFIGS_BACKUP), 'utf8')).toBe(legacyText)
    // 迁移后再次读取只走新文件
    expect(await loadConfigs(workspace, 'legacy')).toEqual({ video: { video: { prompt: '旧配置' } } })
  })

  it('新文件优先：两份都在时只读新文件，旧文件转备份', async () => {
    const dir = join(workspace, 'both')
    await mkdir(dir, { recursive: true })
    const legacyText = JSON.stringify({ video: { video: { prompt: '旧值' } } })
    await writeFile(join(dir, LEGACY_NODE_CONFIGS_FILE), legacyText, 'utf8')
    await writeFile(join(dir, NODE_CONFIGS_FILE), JSON.stringify({
      schemaVersion: CONFIGS_SCHEMA_VERSION,
      nodes: { video: { video: { prompt: '新值' } } },
    }), 'utf8')

    expect(await loadConfigs(workspace, 'both')).toEqual({ video: { video: { prompt: '新值' } } })
    expect(await readFile(join(dir, LEGACY_NODE_CONFIGS_BACKUP), 'utf8')).toBe(legacyText)
  })

  it('旧文件损坏时报可操作错误，且不写新文件、不改动旧文件', async () => {
    const dir = join(workspace, 'bad-legacy')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, LEGACY_NODE_CONFIGS_FILE), '{ 坏 JSON', 'utf8')

    await expect(loadConfigs(workspace, 'bad-legacy')).rejects.toThrow(/configs\.json（旧文件名） 无法读取.*修复或删除/)
    expect(await exists(join(dir, NODE_CONFIGS_FILE))).toBe(false)
    expect(await exists(join(dir, LEGACY_NODE_CONFIGS_BACKUP))).toBe(false)
    expect(await readFile(join(dir, LEGACY_NODE_CONFIGS_FILE), 'utf8')).toBe('{ 坏 JSON')
  })

  it('新文件损坏时报错且不回退旧文件，避免用旧数据覆盖较新配置', async () => {
    const dir = join(workspace, 'bad-new')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, LEGACY_NODE_CONFIGS_FILE), JSON.stringify({ video: { video: { prompt: '旧值' } } }), 'utf8')
    await writeFile(join(dir, NODE_CONFIGS_FILE), '{ 坏 JSON', 'utf8')

    await expect(loadConfigs(workspace, 'bad-new')).rejects.toThrow(/node-configs\.json 无法读取.*重新保存节点配置/)
    expect(await exists(join(dir, LEGACY_NODE_CONFIGS_BACKUP))).toBe(false)
  })

  it('并发写入串行化：落盘始终是完整信封，不会交叉', async () => {
    const writes = Array.from({ length: 20 }, (_, index) => saveConfigs(workspace, 'race', {
      video: { video: { step: index } },
    }))
    const reads = Array.from({ length: 5 }, () => loadConfigs(workspace, 'race'))
    await Promise.all([...writes, ...reads])

    const file = join(workspace, 'race', NODE_CONFIGS_FILE)
    const raw = JSON.parse(await readFile(file, 'utf8')) as { schemaVersion: number; nodes: NodeConfigs }
    expect(raw.schemaVersion).toBe(CONFIGS_SCHEMA_VERSION)
    expect(typeof raw.nodes.video!.video!.step).toBe('number')
    expect(await loadConfigs(workspace, 'race')).toEqual(raw.nodes)
  })

  it('并发迁移：两个读同时触发时只落一份新文件与一份备份', async () => {
    const dir = join(workspace, 'race-legacy')
    await mkdir(dir, { recursive: true })
    const legacyText = JSON.stringify({ video: { video: { a: 1 } } })
    await writeFile(join(dir, LEGACY_NODE_CONFIGS_FILE), legacyText, 'utf8')

    const [first, second] = await Promise.all([loadConfigs(workspace, 'race-legacy'), loadConfigs(workspace, 'race-legacy')])
    expect(first).toEqual({ video: { video: { a: 1 } } })
    expect(second).toEqual({ video: { video: { a: 1 } } })
    expect((await readdir(dir)).sort()).toEqual([LEGACY_NODE_CONFIGS_BACKUP, NODE_CONFIGS_FILE].sort())
    expect(await readFile(join(dir, LEGACY_NODE_CONFIGS_BACKUP), 'utf8')).toBe(legacyText)
  })
})

describe('mediaParamsOf：只有后端兑现的参数放行', () => {
  it('白名单内的参数原样保留，提示词去首尾空白并截到 4000', () => {
    expect(mediaParamsOf({
      prompt: `  ${'灯'.repeat(4200)}  `,
      size: '1024x1536',
      ratio: '9:16',
      resolution: '1080p',
      durationSec: '6',
    })).toEqual({
      prompt: '灯'.repeat(4000),
      size: '1024x1536',
      ratio: '9:16',
      resolution: '1080p',
      durationSec: 6,
    })
  })

  it('越界与未知参数一律丢弃，空输入回空对象', () => {
    expect(mediaParamsOf(undefined)).toEqual({})
    expect(mediaParamsOf('x' as never)).toEqual({})
    expect(mediaParamsOf({
      prompt: '   ',
      size: 'big',
      ratio: '21:9',
      resolution: '4k',
      durationSec: 1,
      engine: 'gpu',
      force: true,
    })).toEqual({})
    expect(mediaParamsOf({ durationSec: 31 })).toEqual({})
    expect(mediaParamsOf({ durationSec: 'abc' })).toEqual({})
  })

  it('合成/增强引擎只放行 auto / volc / local', () => {
    expect(mediaParamsOf({ engine: 'local' })).toEqual({ engine: 'local' })
    expect(mediaParamsOf({ engine: 'volc' })).toEqual({ engine: 'volc' })
    expect(mediaParamsOf({ engine: ' auto ' })).toEqual({ engine: 'auto' })
    expect(mediaParamsOf({ engine: 'cloud' })).toEqual({})
    expect(mediaParamsOf({ engine: 42 })).toEqual({})
  })

  it('时长取整到秒', () => {
    expect(mediaParamsOf({ durationSec: 5.6 })).toEqual({ durationSec: 6 })
  })

  it('节点选择的模型 id 放行，非 id 形状的字符串丢弃', () => {
    expect(mediaParamsOf({ imageModel: ' ap-seedream-5.0-pro ', videoModel: 'ap-minimax-h3' })).toEqual({
      imageModel: 'ap-seedream-5.0-pro',
      videoModel: 'ap-minimax-h3',
    })
    expect(mediaParamsOf({ imageModel: 'two words', videoModel: 'k'.repeat(201) })).toEqual({})
    expect(mediaParamsOf({ imageModel: 42, videoModel: { id: 'x' } })).toEqual({})
  })

  it('超清开关只认 on / true', () => {
    expect(mediaParamsOf({ superResolution: 'on' })).toEqual({ superResolution: true })
    expect(mediaParamsOf({ superResolution: true })).toEqual({ superResolution: true })
    expect(mediaParamsOf({ superResolution: '' })).toEqual({})
    expect(mediaParamsOf({ superResolution: 'off' })).toEqual({})
  })

  it('配音节点参数放行模型与声线', () => {
    expect(mediaParamsOf({ ttsModel: 'ap-indextts-2', voice: 'zh-CN-XiaoxiaoNeural' })).toEqual({
      ttsModel: 'ap-indextts-2',
      voice: 'zh-CN-XiaoxiaoNeural',
    })
    expect(mediaParamsOf({ voice: 'x'.repeat(101) })).toEqual({})
    expect(mediaParamsOf({ ttsModel: 'bad model' })).toEqual({})
  })

  it('超清默认模型接受宿主目录里的 id，非法值丢弃', () => {
    expect(mediaParamsOf({ enhanceModel: 'ap-super-res-4k' })).toEqual({ enhanceModel: 'ap-super-res-4k' })
    expect(mediaParamsOf({ enhanceModel: 'bad model' })).toEqual({})
    expect(mediaParamsOf({ enhanceModel: 'x'.repeat(201) })).toEqual({})
  })
})
