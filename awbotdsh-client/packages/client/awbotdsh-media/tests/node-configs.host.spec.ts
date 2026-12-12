/**
 * 节点参数配置的持久化与清洗回归。
 *
 * 配置层写的是自由结构（前端字段目录决定键名），所以存储侧必须有边界：
 * 只收标量、限长度与数量、非对象输入不炸。否则一个坏值就能把整个画布配置读没。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfigs, sanitizeConfigs, saveConfigs } from '../src/store.ts'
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

describe('configs 落盘', () => {
  it('保存后能按项目读回，且写入的是清洗后的值', async () => {
    await saveConfigs(workspace, '123', { video: { video: { prompt: '春天的茶园', junk: { a: 1 } } } })
    const loaded = await loadConfigs(workspace, '123')
    expect(loaded.video!.video!).toEqual({ prompt: '春天的茶园' })
  })

  it('文件缺失或内容损坏时回空对象而不是抛错', async () => {
    expect(await loadConfigs(workspace, 'missing')).toEqual({})
    await saveConfigs(workspace, '456', { video: { video: { a: 1 } } })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(workspace, '456', 'configs.json'), '{ 坏 JSON', 'utf8')
    expect(await loadConfigs(workspace, '456')).toEqual({})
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
      engine: 'volc',
      force: true,
    })).toEqual({})
    expect(mediaParamsOf({ durationSec: 31 })).toEqual({})
    expect(mediaParamsOf({ durationSec: 'abc' })).toEqual({})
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
})
