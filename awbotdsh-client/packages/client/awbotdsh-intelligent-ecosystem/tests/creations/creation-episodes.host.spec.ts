/**
 * 创作域·分集与分镜：数据模型规范化、存储辅助函数、CreationService 分集方法、摘要 beats 计数与导出 epNNN.md。
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CreationService } from '../../src/creations/service.ts'
import {
  exportProject, getEpisode, normalizeBeats, normalizeEpisode, projectSummary, removeEpisode, sanitizeEpisodeIndex,
  saveProject, loadProject, upsertEpisode,
  type CreationEpisode, type CreationProject,
} from '../../src/creations/projects.ts'
import { findEpisode } from '../../src/creations/story.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

let home = ''
let originHome: string | undefined

beforeEach(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-creation-episodes-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  await removeTreeTolerant(home)
})

describe('episode and beat normalization', () => {
  it('validates episode index as an integer in 1-200', () => {
    expect(sanitizeEpisodeIndex(1)).toBe(1)
    expect(sanitizeEpisodeIndex('200')).toBe(200)
    expect(sanitizeEpisodeIndex(12)).toBe(12)
    for (const bad of [0, 201, -1, 1.5, '', 'abc', null, undefined, Number.NaN, Infinity, {}, []]) {
      expect(() => sanitizeEpisodeIndex(bad)).toThrow('集数必须是 1-200 的整数')
    }
  })

  it('normalizes an episode with defaults, unknown fields dropped and text limits', () => {
    const episode = normalizeEpisode({
      title: '   ',
      summary: '  s '.repeat(20000),
      keyEvents: ['a', '', 'b', 123, null],
      hook: 'h'.repeat(5000),
      story: 'line1\r\nline2',
      script: 'script',
      stages: { story: 'done', script: 'pending', bad: 1 },
      beats: [
        { index: 99, title: 't', scene: 's', characters: ['甲', '甲', ''], action: 'a'.repeat(5000), dialogue: [{ speaker: '甲', text: '你好' }, { text: '' }], narration: 'n', imagePrompt: 'i', videoPrompt: 'v', durationSec: 999 },
        'not-an-object',
        { dialogue: [{ text: 'only text' }], durationSec: 'abc' },
      ],
      unknown: 'drop-me',
    }, 2)
    expect(episode.index).toBe(2)
    expect(episode.title).toBe('第 2 集')
    expect(episode.summary?.length).toBe(20000)
    expect(episode.keyEvents).toEqual(['a', 'b'])
    expect(episode.hook?.length).toBe(2000)
    expect(episode.story).toBe('line1\nline2')
    expect(episode.script).toBe('script')
    expect(episode.stages).toEqual({ story: 'done', script: 'pending' })
    expect(episode).not.toHaveProperty('unknown')
    expect(episode.beats).toHaveLength(2)
    expect(episode.beats?.[0]).toMatchObject({
      index: 1, title: 't', scene: 's', characters: ['甲'], dialogue: [{ speaker: '甲', text: '你好' }],
      narration: 'n', imagePrompt: 'i', videoPrompt: 'v', durationSec: 120,
    })
    expect(episode.beats?.[0]?.action?.length).toBe(4000)
    expect(episode.beats?.[1]).toEqual({ index: 2, dialogue: [{ text: 'only text' }] })

    // 标题过长截断到 200，标题缺省时用「第 N 集」。
    expect(normalizeEpisode({ title: '长'.repeat(500) }, 1).title.length).toBe(200)
    expect(normalizeEpisode({}, 3).title).toBe('第 3 集')
    // 缺省字段不写入对象。
    expect(normalizeEpisode({}, 1)).toEqual({ index: 1, title: '第 1 集' })
    expect(() => normalizeEpisode({}, 0)).toThrow('集数必须是 1-200 的整数')
  })

  it('normalizes beats to at most 80 and renumbers 1..N', () => {
    const many = Array.from({ length: 120 }, (_value, position) => ({ index: 50 - position, action: `动作 ${position + 1}` }))
    const beats = normalizeBeats(many)
    expect(beats).toHaveLength(80)
    expect(beats[0]).toEqual({ index: 1, action: '动作 1' })
    expect(beats[79]).toEqual({ index: 80, action: '动作 80' })
    expect(normalizeBeats('nope')).toEqual([])
    expect(normalizeBeats([null, 1, { action: 'x' }])).toEqual([{ index: 1, action: 'x' }])
  })
})

function projectOf (): CreationProject {
  return {
    version: 2, schemaVersion: 1, id: 'p', title: 'p', createdAt: '', updatedAt: '',
    sourceFile: 'source.txt', sourceChars: 0,
    style: { aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, genre: '', tone: '' },
    stages: { ingest: 'pending', episodes: 'pending', plan: 'pending', prompts: 'pending', media: 'pending', compose: 'pending', export: 'pending' },
    bible: null, chapters: [], characters: [], scenes: [], props: [], episodes: [],
  }
}

describe('upsertEpisode and summary beats', () => {
  it('inserts, replaces and keeps episodes sorted by index', () => {
    const ep3: CreationEpisode = { index: 3, title: '三', beats: [{ index: 1 }, { index: 2 }] }
    const ep1: CreationEpisode = { index: 1, title: '一', beats: [{ index: 1 }] }
    const ep2: CreationEpisode = { index: 2, title: '二' }
    let project = projectOf()
    project = upsertEpisode(project, ep3)
    project = upsertEpisode(project, ep1)
    project = upsertEpisode(project, ep2)
    expect(project.episodes.map(item => (item as CreationEpisode).index)).toEqual([1, 2, 3])
    expect(projectSummary(project)).toMatchObject({ episodes: 3, beats: 3 })

    const replaced = upsertEpisode(project, { index: 2, title: '二改', beats: [{ index: 1 }, { index: 2 }, { index: 3 }] })
    expect(replaced.episodes).toHaveLength(3)
    expect(replaced.episodes[1]).toMatchObject({ index: 2, title: '二改' })
    expect(projectSummary(replaced)).toMatchObject({ episodes: 3, beats: 6 })
  })
})

describe('CreationService episodes', () => {
  it('saves a new episode with only known fields and reads it back', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '分集项目' })
    const saved = await creation.saveEpisode('分集项目', 1, {
      title: '雨夜', summary: '主角醒来', keyEvents: ['发现照片'], hook: '门外是谁', story: '故事', script: '剧本',
      stages: { story: 'done' }, beats: [{ title: '开场', action: '睁眼', durationSec: 5 }], unknown: 'drop-me',
    })
    expect(saved.episode.index).toBe(1)
    expect(saved.episode.title).toBe('雨夜')
    expect(saved.episode).not.toHaveProperty('unknown')
    expect(saved.episode.beats).toEqual([{ index: 1, title: '开场', action: '睁眼', durationSec: 5 }])
    expect(saved.project).toMatchObject({ episodes: 1, beats: 1 })

    const got = await creation.episode('分集项目', '1')
    expect(got.episode).toEqual(saved.episode)
    expect(got.project.beats).toBe(1)

    const listed = await creation.episodes('分集项目')
    expect(listed.episodes.map(item => item.index)).toEqual([1])
    expect(listed.episodes[0]?.title).toBe('雨夜')
    // 与 story.ts 的 findEpisode 兼容。
    const detail = await creation.getProject('分集项目')
    expect(findEpisode(detail.detail, 1)).toMatchObject({ index: 1, title: '雨夜', summary: '主角醒来', hook: '门外是谁', story: '故事' })
  })

  it('keeps stored values for omitted fields and creates a missing index', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '合并项目' })
    await creation.saveEpisode('合并项目', 2, { title: '第二集', summary: '大纲', hook: '钩子' })
    const patch = await creation.saveEpisode('合并项目', 2, { hook: '新钩子', ignored: 1 })
    expect(patch.episode).toMatchObject({ index: 2, title: '第二集', summary: '大纲', hook: '新钩子' })
    expect(patch.episode).not.toHaveProperty('ignored')

    const other = await creation.saveEpisode('合并项目', 1, { title: '第一集' })
    expect(other.episode.index).toBe(1)
    const listed = await creation.episodes('合并项目')
    expect(listed.episodes.map(item => item.index)).toEqual([1, 2])
  })

  it('findEpisode matches by episode index and only falls back to array position for legacy rows without index', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '索引查找' })
    await creation.saveEpisode('索引查找', 3, { title: '第三集', story: '第三集内容' })
    const detail = await creation.getProject('索引查找')
    // 只有第 3 集时，查第 1 集不能按数组位置误返回第 3 集的内容。
    expect(findEpisode(detail.detail, 1)).toMatchObject({ index: 1, title: '第 1 集', story: '' })
    expect(findEpisode(detail.detail, 3)).toMatchObject({ index: 3, title: '第三集', story: '第三集内容' })
    // 旧数据没有 index / episode / no 字段时，按数组位置回退。
    const legacy = { ...detail.detail, episodes: [{ title: '旧第一集', story: '旧内容' }] }
    expect(findEpisode(legacy, 1)).toMatchObject({ index: 1, title: '旧第一集', story: '旧内容' })
    expect(findEpisode(legacy, 2)).toMatchObject({ index: 2, title: '第 2 集', story: '' })
  })

  it('saves episode story and beats separately, validating index', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '故事分镜' })
    const story = await creation.saveEpisodeStory('故事分镜', 1, '雨夜里\r\n他推开了门。')
    expect(story.episode.story).toBe('雨夜里\n他推开了门。')
    expect(story.episode.stages?.story).toBe('done')

    const beats = await creation.saveEpisodeBeats('故事分镜', 1, [
      { title: 'b1', action: '推门', dialogue: [{ speaker: '甲', text: '谁？' }] },
      { title: 'b2', narration: '旁白', durationSec: 6 },
    ])
    expect(beats.episode.beats?.map(item => item.index)).toEqual([1, 2])
    expect(beats.project).toMatchObject({ episodes: 1, beats: 2 })
    // 保存分镜不会丢失故事稿。
    expect(beats.episode.story).toBe('雨夜里\n他推开了门。')

    await expect(creation.saveEpisodeStory('故事分镜', 0, 'x')).rejects.toThrow('集数必须是 1-200 的整数')
    await expect(creation.saveEpisodeBeats('故事分镜', 201, [])).rejects.toThrow('集数必须是 1-200 的整数')
    await expect(creation.saveEpisode('故事分镜', 1.5, {})).rejects.toThrow('集数必须是 1-200 的整数')
  })

  it('removes an episode and keeps remaining indexes unchanged', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '删除分集' })
    await creation.saveEpisode('删除分集', 1, { title: '一', beats: [{ index: 1 }] })
    await creation.saveEpisode('删除分集', 2, { title: '二', beats: [{ index: 1 }, { index: 2 }] })
    await creation.saveEpisode('删除分集', 3, { title: '三' })
    const removed = await creation.removeEpisode('删除分集', 2)
    expect(removed.removed).toBe(2)
    expect(removed.project).toMatchObject({ episodes: 2, beats: 1 })
    const listed = await creation.episodes('删除分集')
    expect(listed.episodes.map(item => item.index)).toEqual([1, 3])
    await expect(creation.episode('删除分集', 2)).rejects.toThrow('第 2 集不存在')
    await expect(creation.removeEpisode('删除分集', 2)).rejects.toThrow('第 2 集不存在')
  })

  it('reads and removes episodes through low-level helpers and keeps revisions monotonic', async () => {
    const creation = await CreationService.create()
    const created = await creation.createProject({ title: '底层' })
    const updated = upsertEpisode(created, { index: 1, title: '一', beats: [{ index: 1 }] })
    const saved = await saveProject(updated)
    expect(saved.revision).toBe(2)
    const loaded = await loadProject('底层')
    expect(await getEpisode('底层', 1)).toMatchObject({ index: 1, title: '一' })
    const afterRemove = await removeEpisode('底层', 1)
    expect(afterRemove.revision).toBe((loaded.revision ?? 0) + 1)
    expect(afterRemove.episodes).toEqual([])
  })

  it('exports episodes as epNNN.md and keeps empty projects at README + project.json only', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '导出分集' })
    const empty = await creation.exportProject('导出分集')
    expect(empty.files).toEqual(['README.md', 'project.json'])

    await creation.saveEpisode('导出分集', 1, {
      title: '雨夜', summary: '主角醒来', keyEvents: ['发现照片'], hook: '门外是谁', story: '故事稿正文',
      script: '剧本正文', beats: [{ title: '开场', scene: '卧室', characters: ['甲'], action: '睁眼', dialogue: [{ speaker: '甲', text: '谁？' }], narration: '旁白', durationSec: 5 }],
    })
    await creation.saveEpisode('导出分集', 3, { title: '空集' })
    const exported = await exportProject('导出分集')
    expect(exported.files).toEqual(['README.md', 'ep001.md', 'project.json'])
    const markdown = readFileSync(join(exported.dir, 'ep001.md'), 'utf8')
    expect(markdown).toContain('# 第 1 集 · 雨夜')
    expect(markdown).toContain('主角醒来')
    expect(markdown).toContain('- 发现照片')
    expect(markdown).toContain('> 结尾钩子：门外是谁')
    expect(markdown).toContain('## 故事')
    expect(markdown).toContain('故事稿正文')
    expect(markdown).toContain('## 剧本')
    expect(markdown).toContain('### Beat 1 · 开场（5s）')
    expect(markdown).toContain('- 场景：卧室')
    expect(markdown).toContain('- 人物：甲')
    expect(markdown).toContain('- 甲：谁？')
  })

  it('accepts legacy episode rows with episode/no fields', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '旧分集' })
    const detail = await creation.getProject('旧分集')
    const legacy: CreationProject = {
      ...detail.detail,
      episodes: [
        { episode: 2, title: '旧二', synopsis: '旧大纲', keyEvents: ['一'], hook: '', story: '', script: '', stages: {}, beats: [] },
        { no: 1, title: '旧一', summary: '新大纲', keyEvents: [], hook: '', story: '', script: '', stages: {}, beats: [{ index: 1, title: 'b', scene: 's', characters: [], action: 'a', dialogue: [], narration: '', imagePrompt: '', videoPrompt: '', durationSec: 5 }] },
      ],
    }
    await saveProject(legacy)
    const listed = await creation.episodes('旧分集')
    expect(listed.episodes.map(item => item.index)).toEqual([1, 2])
    expect(listed.episodes[0]?.title).toBe('旧一')
    expect(listed.episodes[1]).toMatchObject({ index: 2, title: '旧二', summary: '旧大纲' })
    expect(listed.project.beats).toBe(1)
    expect(await getEpisode('旧分集', 1)).toMatchObject({ index: 1, title: '旧一' })
  })
})
