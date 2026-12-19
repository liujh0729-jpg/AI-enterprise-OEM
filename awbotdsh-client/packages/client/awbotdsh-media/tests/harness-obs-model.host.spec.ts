import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addFilter,
  addScene,
  addSource,
  defaultCollectionsDir,
  findSceneCollections,
  listScenes,
  listSources,
  removeScene,
  removeSource,
  renameScene,
  setCurrentScene,
  setFilterEnabled,
  setMuted,
  setSourceSettings,
  setSourceVisible,
  setVolume,
  type SceneCollection,
} from '../src/harness/adapters/obs.js'
import { HarnessError } from '../src/harness/output.js'

const WEB_UUID = 'webcam-uuid-0001'
const TEXT_UUID = 'text-uuid-0001'

/** 一份贴近真实的场景集合：两个场景、带滤镜的摄像头、文本来源，外加未知字段。 */
function fixture (): SceneCollection {
  return {
    name: '直播',
    current_scene: 'Main',
    current_program_scene: 'Main',
    current_transition: 'Fade',
    transition_duration: 300,
    modules: { 'scripts-tool': [{ path: 'x.lua', outputFlags: 0 }] },
    groups: [{ name: 'Group', uuid: 'group-uuid', scene_order: [] }],
    scene_order: [{ name: 'Main' }, { name: 'BRB' }],
    sources: [
      {
        name: 'Main',
        uuid: 'scene-main-uuid',
        id: 'scene',
        versioned_id: 'scene',
        settings: {
          items: [
            { name: 'Webcam', source_uuid: WEB_UUID, visible: true, locked: false, id: 1 },
            { name: 'Title', source_uuid: TEXT_UUID, visible: true, locked: false, id: 2 },
          ],
          custom_size: false,
          id_counter: 3,
        },
      },
      {
        name: 'BRB',
        uuid: 'scene-brb-uuid',
        id: 'scene',
        versioned_id: 'scene',
        settings: { items: [], id_counter: 0 },
      },
      {
        name: 'Webcam',
        uuid: WEB_UUID,
        id: 'dshow_input',
        versioned_id: 'dshow_input',
        settings: { video_device_id: 'cam-1', resolution: 0 },
        volume: 1,
        muted: false,
        filters: [{ name: 'Color Correction', id: 'color_filter_v2', enabled: true, settings: { gamma: 0 } }],
        'unknown_key': { keep: true },
      },
      {
        name: 'Title',
        uuid: TEXT_UUID,
        id: 'text_ft2_source_v2',
        versioned_id: 'text_ft2_source_v2',
        settings: { text: 'Hello' },
      },
    ],
  }
}

describe('OBS 场景集合文档模型', () => {
  it('列出场景与当前场景', () => {
    const scenes = listScenes(fixture())
    expect(scenes.map(scene => scene.name)).toEqual(['Main', 'BRB'])
    expect(scenes[0]).toMatchObject({ kind: 'scene', current: true, sourceCount: 2 })
    expect(scenes[1]).toMatchObject({ current: false, sourceCount: 0 })
  })

  it('列出场景成员（含滤镜数与音频状态）', () => {
    const sources = listSources(fixture(), 'Main')
    expect(sources.map(source => source.name)).toEqual(['Webcam', 'Title'])
    expect(sources[0]).toMatchObject({ kind: 'dshow_input', visible: true, filterCount: 1, volume: 1, muted: false })
    expect(sources[1]).toMatchObject({ kind: 'text_ft2_source_v2', filterCount: 0 })
  })

  it('添加、重命名与删除场景，并保持 scene_order 同步', () => {
    const doc = fixture()
    expect(addScene(doc, 'Game')).toContain('Game')
    expect(doc.scene_order?.map(entry => entry.name)).toEqual(['Main', 'BRB', 'Game'])
    expect(renameScene(doc, 'Game', 'Gameplay')).toContain('Gameplay')
    expect(doc.scene_order?.map(entry => entry.name)).toEqual(['Main', 'BRB', 'Gameplay'])
    expect(removeScene(doc, 'Gameplay')).toContain('Gameplay')
    expect(doc.scene_order?.map(entry => entry.name)).toEqual(['Main', 'BRB'])
    expect(doc.sources.some(source => source.name === 'Gameplay')).toBe(false)
  })

  it('删除当前场景需要 force，且不能删除最后一个场景', () => {
    const doc = fixture()
    expect(() => removeScene(doc, 'Main')).toThrowError(HarnessError)
    expect(() => removeScene(doc, 'Main')).toThrowError(/当前场景/)
    removeScene(doc, 'Main', { force: true })
    expect(doc.current_scene).toBe('BRB')
    expect(() => removeScene(doc, 'BRB', { force: true })).toThrowError(/最后一个场景/)
  })

  it('重命名场景同步事项目与当前场景', () => {
    const doc = fixture()
    const brb = doc.sources.find(source => source.name === 'BRB')
    if (brb !== undefined) brb.settings.items = [{ name: 'Main', source_uuid: 'scene-main-uuid' }]
    setCurrentScene(doc, 'Main')
    renameScene(doc, 'Main', 'Intro')
    expect(doc.current_scene).toBe('Intro')
    expect(doc.current_program_scene).toBe('Intro')
    expect((brb?.settings.items as { name: string }[])[0]?.name).toBe('Intro')
  })

  it('添加来源并在场景里生成事项目', () => {
    const doc = fixture()
    expect(addSource(doc, 'BRB', { kind: 'browser_source', name: 'Overlay', settings: { url: 'https://x' } })).toContain('Overlay')
    const source = doc.sources.find(item => item.name === 'Overlay')
    expect(source).toMatchObject({ id: 'browser_source', settings: { url: 'https://x' } })
    const items = doc.sources.find(item => item.name === 'BRB')?.settings.items as { name: string; source_uuid: string }[]
    expect(items[0]).toMatchObject({ name: 'Overlay', source_uuid: source?.uuid })
  })

  it('从场景移除来源：无其他引用时删除来源条目', () => {
    const doc = fixture()
    removeSource(doc, 'Main', 'Title')
    expect(doc.sources.some(source => source.name === 'Title')).toBe(false)
    expect(listSources(doc, 'Main').find(source => source.kind === 'missing')).toBeUndefined()
  })

  it('设置来源设置时深合并并保留未知字段', () => {
    const doc = fixture()
    setSourceSettings(doc, 'Webcam', { resolution: 3, nested: { a: 1 } })
    setSourceSettings(doc, 'Webcam', { nested: { b: 2 } })
    const webcam = doc.sources.find(source => source.name === 'Webcam')
    expect(webcam?.settings).toEqual({ video_device_id: 'cam-1', resolution: 3, nested: { a: 1, b: 2 } })
    expect(webcam?.unknown_key).toEqual({ keep: true })
    expect(webcam?.uuid).toBe(WEB_UUID)
  })

  it('滤镜：添加与启停', () => {
    const doc = fixture()
    addFilter(doc, 'Webcam', { kind: 'chroma_key_filter_v2', name: 'Chroma', settings: { similarity: 400 } })
    const filters = doc.sources.find(source => source.name === 'Webcam')?.filters ?? []
    expect(filters.map(filter => filter.name)).toEqual(['Color Correction', 'Chroma'])
    setFilterEnabled(doc, 'Webcam', 'Chroma', false)
    expect(filters[1]?.enabled).toBe(false)
    setFilterEnabled(doc, 'Webcam', 'Chroma', true)
    expect(filters[1]?.enabled).toBe(true)
  })

  it('可见性、音量与静音', () => {
    const doc = fixture()
    setSourceVisible(doc, 'Webcam', false)
    expect(listSources(doc, 'Main')[0]?.visible).toBe(false)
    expect(doc.sources.find(source => source.name === 'Webcam')?.visible).toBe(false)
    setVolume(doc, 'Webcam', 0.5)
    expect(doc.sources.find(source => source.name === 'Webcam')?.volume).toBe(0.5)
    setMuted(doc, 'Webcam', true)
    expect(doc.sources.find(source => source.name === 'Webcam')?.muted).toBe(true)
    setMuted(doc, 'Webcam', 'false' as unknown as boolean)
    expect(doc.sources.find(source => source.name === 'Webcam')?.muted).toBe(false)
  })

  it('not-found 错误点名缺失的对象并给出可用项', () => {
    const doc = fixture()
    expect(() => listSources(doc, 'Nope')).toThrowError(/Nope/)
    const sceneError = (() => { try { listSources(doc, 'Nope') } catch (error) { return error } })()
    expect(sceneError).toBeInstanceOf(HarnessError)
    expect((sceneError as HarnessError).type).toBe('not-found')
    expect((sceneError as HarnessError).hint).toContain('Main')
    expect(() => setVolume(doc, 'Ghost', 1)).toThrowError(/Ghost/)
    expect(() => setFilterEnabled(doc, 'Webcam', 'Ghost', true)).toThrowError(/Ghost/)
  })

  it('空名字与重名被拒绝', () => {
    const doc = fixture()
    expect(() => addScene(doc, '  ')).toThrowError(HarnessError)
    expect(() => addScene(doc, 'BRB')).toThrowError(/已存在/)
    expect(() => addSource(doc, 'BRB', { kind: 'image_source', name: 'Webcam' })).toThrowError(/已存在/)
    expect(() => addFilter(doc, 'Webcam', { kind: 'gain_filter', name: 'Color Correction' })).toThrowError(/已有滤镜/)
    expect(() => renameScene(doc, 'BRB', 'Main')).toThrowError(/已存在/)
  })
})

describe('findSceneCollections 与默认目录', () => {
  let root = ''

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'obs-scenes-'))
    await mkdir(join(root, 'nested'), { recursive: true })
    await writeFile(join(root, '直播.json'), JSON.stringify(fixture()))
    await writeFile(join(root, 'other.json'), JSON.stringify({ sources: [], name: 'empty' }))
    await writeFile(join(root, 'notes.json'), JSON.stringify({ hello: 'world' }))
    await writeFile(join(root, 'broken.json'), '{not json')
    await writeFile(join(root, 'readme.txt'), JSON.stringify(fixture()))
    await writeFile(join(root, 'nested', 'deep.json'), JSON.stringify({ sources: [{ name: 'X', id: 'scene', settings: {} }] }))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('只收带 sources 数组的 JSON，跳过其他 JSON 与坏文件', async () => {
    const found = await findSceneCollections([root])
    expect(found.map(path => path.split(/[\\/]/).pop())).toEqual(['other.json', '直播.json'])
  })

  it('递归扫描子目录，重复目录去重，缺失目录不报错', async () => {
    const found = await findSceneCollections([join(root, 'nested'), join(root, 'nested'), join(root, 'missing')])
    expect(found).toHaveLength(1)
    expect(found[0]).toMatch(/deep\.json$/)
  })

  it('默认目录按平台指向 OBS 的场景集合目录', () => {
    const dir = defaultCollectionsDir()
    expect(dir).toMatch(/obs-studio[\\/]basic[\\/]scenes$/)
    if (process.platform === 'win32') expect(dir).toMatch(/AppData[\\/]Roaming|APPDATA/)
    else expect(dir).toContain('.config')
  })
})
