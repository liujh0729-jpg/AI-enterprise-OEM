/**
 * KDEnlive 适配器：MLT XML 解析/序列化、轨道操作与工具层。
 *
 * 渲染工具只测「没有 melt 时拒绝并给出提示」，通过注入后端探测完成，
 * 不启动任何真实进程。
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addProducer,
  addTransition,
  appendToTrack,
  detectBackend,
  kdenliveTools,
  listTracks,
  parseXml,
  readProject,
  removeFromTrack,
  serializeXml,
  setTrackState,
  splitAt,
} from '../src/harness/adapters/kdenlive.js'
import { HarnessError } from '../src/harness/output.js'

/** 一份贴近真实的 .kdenlive 项目：2 条轨道、3 个素材、1 个转场，外加一个未知元素。 */
const FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<mlt LC_NUMERIC="C" version="7.0.0" title="demo" producer="main_bin">
  <profile description="HD 1080p 30 fps" width="1920" height="1080" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="16" display_aspect_den="9" frame_rate_num="30" frame_rate_den="1" colorspace="709" />
  <producer id="producer0" in="0" out="249">
    <property name="resource">black</property>
    <property name="mlt_service">color</property>
  </producer>
  <chain id="chain0" in="0" out="119">
    <property name="resource">/media/interview.mp4</property>
    <property name="mlt_service">avformat-novalidate</property>
  </chain>
  <chain id="chain1" in="0" out="89">
    <property name="resource">/media/broll.mp4</property>
    <property name="mlt_service">avformat-novalidate</property>
  </chain>
  <playlist id="playlist0">
    <entry producer="chain0" in="0" out="59" />
    <blank length="10" />
    <entry producer="chain1" in="5" out="34" />
  </playlist>
  <playlist id="playlist1">
    <property name="kdenlive:audio_track">1</property>
    <entry producer="chain0" in="0" out="119" />
  </playlist>
  <tractor id="tractor0" in="0" out="119">
    <property name="kdenlive:track_name">V1</property>
    <track hide="audio" producer="playlist0" />
  </tractor>
  <tractor id="tractor1" in="0" out="119">
    <property name="kdenlive:track_name">A1</property>
    <property name="kdenlive:audio_track">1</property>
    <track hide="video" producer="playlist1" />
  </tractor>
  <tractor id="{sequence-uuid}" in="0" out="119">
    <property name="kdenlive:uuid">{sequence-uuid}</property>
    <track producer="producer0" />
    <track producer="tractor0" />
    <track producer="tractor1" />
    <transition id="transition0">
      <property name="a_track">0</property>
      <property name="b_track">1</property>
      <property name="mlt_service">mix</property>
      <property name="kdenlive_id">mix</property>
    </transition>
  </tractor>
  <tractor id="tractor_project" in="0" out="119">
    <property name="kdenlive:projectTractor">1</property>
    <track producer="{sequence-uuid}" in="0" out="119" />
  </tractor>
  <custommetadata owner="kdenlive">
    <property name="documentId">{sequence-uuid}</property>
  </custommetadata>
</mlt>
`

let dir: string | undefined
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'kdenlive-')) })
afterEach(async () => { if (dir !== undefined) await rm(dir, { recursive: true, force: true }); dir = undefined })

/** 写一份 fixture 到临时目录并返回路径。 */
async function fixtureFile (text = FIXTURE): Promise<string> {
  const path = join(dir as string, 'demo.kdenlive')
  await writeFile(path, text, 'utf8')
  return path
}

describe('MLT XML 解析与序列化', () => {
  it('解析出规格、素材、轨道与转场', () => {
    const project = readProject(FIXTURE)
    expect(project.profile).toMatchObject({ width: 1920, height: 1080, fps: 30, progressive: true })
    expect(project.producers.map(producer => producer.id)).toEqual(['producer0', 'chain0', 'chain1'])
    expect(project.tracks).toHaveLength(2)
    // hide="audio" 表示该轨道的音频被关掉（静音），视频仍然可见。
    expect(project.tracks[0]).toMatchObject({ playlistId: 'playlist0', name: 'V1', kind: 'video', muted: true, hidden: false })
    expect(project.tracks[0]?.clips).toEqual([
      { index: 0, producer: 'chain0', in: 0, out: 59, position: 0 },
      { index: 1, producer: 'chain1', in: 5, out: 34, position: 70 },
    ])
    expect(project.tracks[0]?.duration).toBe(100)
    expect(project.tracks[1]).toMatchObject({ name: 'A1', kind: 'audio', hidden: true })
    expect(project.transitions).toEqual([{ id: 'transition0', mltService: 'mix', aTrack: 0, bTrack: 1, in: 0, out: 0 }])
    expect(project.duration).toBe(120)
  })

  it('listTracks 返回轨道摘要', () => {
    const tracks = listTracks(parseXml(FIXTURE))
    expect(tracks.map(track => [track.index, track.name, track.clips.length])).toEqual([[0, 'V1', 2], [1, 'A1', 1]])
  })

  it('拒绝 DOCTYPE（防 XXE）', () => {
    const malicious = '<?xml version="1.0"?>\n<!DOCTYPE mlt [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>\n<mlt><producer id="p0"><property name="resource">&xxe;</property></producer></mlt>'
    expect(() => parseXml(malicious)).toThrowError(HarnessError)
    expect(() => parseXml(malicious)).toThrowError(/DOCTYPE/)
  })

  it('拒绝未知实体与不匹配的结束标签', () => {
    expect(() => parseXml('<mlt>&xxe;</mlt>')).toThrowError(/未知实体/)
    expect(() => parseXml('<mlt><playlist id="p"></mlt>')).toThrowError(/不匹配/)
  })

  it('往返序列化保留未知元素、注释与属性顺序', () => {
    const doc = parseXml(FIXTURE)
    const roundTripped = serializeXml(doc)
    expect(roundTripped).toContain('<custommetadata owner="kdenlive">')
    expect(roundTripped).toContain('documentId')
    expect(roundTripped.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<mlt LC_NUMERIC="C" version="7.0.0"')).toBe(true)
    // 再解析一次得到同样的项目事实。
    expect(readProject(roundTripped)).toEqual(readProject(FIXTURE))
    const withComment = serializeXml(parseXml('<mlt><!-- keep me --><producer id="p0" /></mlt>'))
    expect(withComment).toContain('<!-- keep me -->')
    expect(withComment).toContain('<producer id="p0" />')
  })
})

describe('轨道编辑', () => {
  it('追加素材到轨道末尾', () => {
    const doc = parseXml(FIXTURE)
    const clip = appendToTrack(doc, 0, 'chain1', { in: 0, out: 9 })
    expect(clip).toMatchObject({ index: 2, producer: 'chain1', in: 0, out: 9, position: 100 })
    expect(readProject(doc).tracks[0]?.duration).toBe(110)
  })

  it('按帧切片段，后半段从切点开始', () => {
    const doc = parseXml(FIXTURE)
    const [first, second] = splitAt(doc, 0, 30)
    expect(first).toMatchObject({ in: 0, out: 29, position: 0 })
    expect(second).toMatchObject({ in: 30, out: 59, position: 30 })
    const clips = readProject(doc).tracks[0]?.clips ?? []
    expect(clips.map(clip => [clip.in, clip.out, clip.position])).toEqual([[0, 29, 0], [30, 59, 30], [5, 34, 70]])
  })

  it('删除片段保留其余片段的时间线位置', () => {
    const doc = parseXml(FIXTURE)
    const removed = removeFromTrack(doc, 0, 0)
    expect(removed).toMatchObject({ producer: 'chain0', in: 0, out: 59 })
    const clips = readProject(doc).tracks[0]?.clips ?? []
    // 不涟漪：空出来的 70 帧变成 blank，后面的片段仍在原位。
    expect(clips.map(clip => [clip.producer, clip.position])).toEqual([['chain1', 70]])
    expect(serializeXml(doc)).toContain('<blank length="70" />')
  })

  it('加素材与转场，并设置轨道静音', () => {
    const doc = parseXml(FIXTURE)
    const id = addProducer(doc, { resource: '/media/title.png', in: 0, out: 149 })
    expect(id).toBe('producer1')
    const transition = addTransition(doc, { mltService: 'qtblend', aTrack: 0, bTrack: 1, in: 10, out: 40 })
    // id 在整个文档内唯一：已有 transition0，因此新的是 transition1。
    expect(transition).toBe('transition1')
    const state = setTrackState(doc, 1, { mute: true })
    expect(state).toMatchObject({ name: 'A1', muted: true, hidden: true })
    const project = readProject(doc)
    expect(project.producers.some(producer => producer.id === 'producer1' && producer.resource === '/media/title.png')).toBe(true)
    expect(project.transitions).toHaveLength(2)
    expect(project.transitions[1]).toMatchObject({ mltService: 'qtblend', aTrack: 0, bTrack: 1, in: 10, out: 40 })
  })

  it('不存在的 id 与越界轨道报 not-found', () => {
    const doc = parseXml(FIXTURE)
    const missing = (() => { try { appendToTrack(doc, 0, 'chain99') } catch (error) { return error } })()
    expect(missing).toBeInstanceOf(HarnessError)
    expect((missing as HarnessError).type).toBe('not-found')
    expect((missing as HarnessError).message).toContain('chain99')
    expect(() => appendToTrack(doc, 9, 'chain0')).toThrowError(/track 9 not found/)
    expect(() => splitAt(doc, 0, 500)).toThrowError(/no clip spans frame 500/)
  })

  it('加转场拒绝同一条轨道', () => {
    const doc = parseXml(FIXTURE)
    expect(() => addTransition(doc, { mltService: 'mix', aTrack: 1, bTrack: 1 })).toThrowError(/不同的轨道/)
  })
})

describe('kdenliveTools', () => {
  it('注册三个工具', () => {
    const tools = kdenliveTools({ root: dir as string })
    expect(tools.map(entry => entry.name)).toEqual(['kdenlive_project', 'kdenlive_edit', 'kdenlive_render'])
  })

  it('project 工具读出项目，edit 工具原子保存并留下 .bak', async () => {
    const path = await fixtureFile()
    const tools = kdenliveTools({ root: dir as string })
    const project = tools[0] as unknown as { execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }
    const read = JSON.parse(await project.execute({ file: 'demo.kdenlive' }, { signal: new AbortController().signal })) as { tracks: { name: string }[]; duration: number }
    expect(read.tracks.map(track => track.name)).toEqual(['V1', 'A1'])
    expect(read.duration).toBe(120)

    const edit = tools[1] as unknown as { execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }
    const result = JSON.parse(await edit.execute({
      file: 'demo.kdenlive',
      action: 'add-producer',
      patch: { resource: '/media/music.mp3', in: 0, out: 99 },
    }, { signal: new AbortController().signal })) as { action: string; result: { id: string } }
    expect(result).toMatchObject({ action: 'add-producer', result: { id: 'producer1' } })
    expect(await readFile(path, 'utf8')).toContain('/media/music.mp3')
    expect(await readFile(`${path}.bak`, 'utf8')).toBe(FIXTURE)
    // 越出根目录被拒绝。
    await expect(edit.execute({ file: '../escape.kdenlive', action: 'split', patch: { track: 0, frame: 5 } }, { signal: new AbortController().signal }))
      .rejects.toThrowError(/根目录/)
  })

  it('没有 melt 时渲染工具拒绝并给出安装提示', async () => {
    const path = await fixtureFile()
    const tools = kdenliveTools({ root: dir as string, detect: async () => ({ melt: false, kdenlive: false, hint: '请安装 melt' }) })
    const render = tools[2] as unknown as { execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }
    const error = await render.execute({ file: 'demo.kdenlive', output: 'out/final.mp4' }, { signal: new AbortController().signal })
      .catch((value: unknown) => value) as HarnessError
    expect(error).toBeInstanceOf(HarnessError)
    expect(error.type).toBe('app-missing')
    expect(error.hint).toContain('melt')
    expect(path).toContain('demo.kdenlive')
  })

  it('detectBackend 把缺失的可执行文件报成不可用而不是抛错', async () => {
    const missing = await detectBackend({ run: async () => { throw new Error('未找到 melt') } })
    expect(missing).toMatchObject({ melt: false, kdenlive: false })
    expect(missing.hint).toContain('melt')
    const present = await detectBackend({ run: async () => ({ code: 0, stdout: 'MLT melt 7.0.0', stderr: '' }) })
    expect(present).toMatchObject({ melt: true, kdenlive: true })
  })
})
