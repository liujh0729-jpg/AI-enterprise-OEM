import { describe, expect, it } from 'vitest'
import {
  checkNovelChapter,
  novelBodyLines,
  novelChapterPrompt,
  novelToWordBlocks,
  parseChapterPlan,
  parseStoryBible,
  planNovel,
  reviewNovelChapter,
  storyBibleTemplate,
  volumePlanTemplate,
} from '../../src/daily/office/novel.ts'

const chapter = [
  '# 第 1 章：雨夜',
  '## 本章概要',
  '- **核心事件**：主角被赶出家门。',
  '## 正文',
  '“滚。”男人把行李扔到雨里。',
  '她弯腰捡起，手指在泥水里抠了半天，才抓住箱子的提手。',
  '“我会回来的。”她抬头笑了一下。',
  '男人愣了一下，那笑不像认输。',
  '远处街灯下停着一辆黑色的车，车窗降下一半。',
  '## 章节备注',
  '- 下章预告：车里的人是谁。',
].join('\n')

describe('novel plan', () => {
  it('derives chapter count and word range from the target', () => {
    const plan = planNovel({ emotion: '打脸爽文', genre: '都市现实', targetWords: 150_000 })
    expect(plan.chapterWords).toEqual({ min: 2200, max: 2500 })
    expect(plan.chapters).toBe(60)
    expect(plan.gene.emotion).toBe('打脸爽文')
    expect(plan.openingIdeas).toHaveLength(3)
    const male = planNovel({ lead: '男主独角戏', targetWords: 300_000 })
    expect(male.chapterWords).toEqual({ min: 2500, max: 3000 })
    expect(male.chapters).toBe(100)
  })

  it('falls back to valid defaults for unknown values', () => {
    const plan = planNovel({ emotion: '不存在', genre: '不存在', targetWords: 1 })
    expect(plan.gene.emotion).toBe('打脸爽文')
    expect(plan.gene.genre).toBe('悬疑推理')
    expect(plan.gene.targetWords).toBe(20_000)
  })
})

describe('novel chapter check', () => {
  it('reads only the body and reports gate results', () => {
    expect(novelBodyLines(chapter).some(line => line.includes('核心事件'))).toBe(false)
    const check = checkNovelChapter(chapter)
    expect(check.paragraphs).toBeGreaterThan(0)
    expect(check.dialogueRatio).toBeGreaterThan(0)
    expect(check.gates.map(gate => gate.id)).toEqual([1, 3, 9, 10])
    expect(check.gates.find(gate => gate.id === 3)?.ok).toBe(true)
    expect(check.aiMarkers).toEqual([])
  })

  it('flags AI markers and short chapters', () => {
    const sloppy = '## 正文\n' + '他嘴角勾起一抹笑，眼中闪过一丝悲伤。'.repeat(20)
    const check = checkNovelChapter(sloppy)
    expect(check.inRange).toBe(false)
    expect(check.aiMarkers.map(item => item.kind)).toEqual(expect.arrayContaining(['禁用词', '高频词', '长段落']))
    expect(check.score).toBeLessThan(100)
  })
})

describe('novel to Word', () => {
  it('converts markdown into Word blocks with headings, lists and tables', () => {
    const blocks = novelToWordBlocks('## 人物\n- 主角：林晚\n\n| 章 | 钩子 |\n| --- | --- |\n| 1 | 反转 |', '设定集')
    expect(blocks[0]).toMatchObject({ type: 'paragraph', style: 'h1' })
    expect(blocks.some(block => block.style === 'h2')).toBe(true)
    expect(blocks.some(block => block.style === 'bullet')).toBe(true)
    expect(blocks.some(block => block.type === 'table')).toBe(true)
  })

  it('builds a chapter prompt with hook rotation and constraints', () => {
    const plan = planNovel({ emotion: '悬疑惊悚' })
    const prompt = novelChapterPrompt(plan, 2, '发现尸体', '上一章结尾……')
    expect(prompt).toContain('第 2 章')
    expect(prompt).toContain('本章细纲：\n发现尸体')
    expect(prompt).toContain('上一章结尾')
    expect(prompt).toContain('前 20% 必须出现即时冲突')
    expect(prompt).toContain(plan.hookTypes[1])
  })
})

describe('story bible and volume plan', () => {
  it('round-trips a story bible template', () => {
    const template = storyBibleTemplate('雨夜')
    expect(template).toContain('# 《雨夜》故事圣经')
    const bible = parseStoryBible([
      '# 《雨夜》故事圣经',
      '## 一句话前提',
      '一个女警追查旧案。',
      '## 力量体系',
      '- 等级从低到高：一阶到九阶',
      '## 人物',
      '| 姓名 | 定位 | 当前状态 | 备注 |',
      '| --- | --- | --- | --- |',
      '| 林晚 | 主角 | 死亡 | 反差点：失忆 |',
      '## 地点',
      '- 旧城区',
      '## 关键情节',
      '- 第 1 章发现尸体',
      '## 未回收伏笔',
      '- 那把钥匙',
    ].join('\n'))
    expect(bible.title).toBe('雨夜')
    expect(bible.premise).toBe('一个女警追查旧案。')
    expect(bible.characters).toEqual([{ name: '林晚', role: '主角', status: '死亡', notes: '反差点：失忆' }])
    expect(bible.locations).toEqual(['旧城区'])
    expect(bible.openThreads).toEqual(['那把钥匙'])
  })

  it('parses chapter plan rows from the volume template', () => {
    const plan = volumePlanTemplate(1, 1, 3)
    expect(plan).toContain('第 1 卷章节规划（第 1-3 章）')
    const rows = parseChapterPlan([
      '| 章节 | 核心任务 | 爽点类型 | 关键情节 | 情绪曲线 | 状态 |',
      '| --- | --- | --- | --- | --- | --- |',
      '| 第1章 | 退婚羞辱 | 获金手指 | 觉醒 | 低开高走 | 完成 |',
      '| 第2章 | 首次炼丹 | 突破认知 | 震惊 | 层层递进 | 待写 |',
    ].join('\n'))
    expect(rows).toEqual([
      { chapter: 1, task: '退婚羞辱', payoff: '获金手指', keyScene: '觉醒', emotion: '低开高走', status: '完成' },
      { chapter: 2, task: '首次炼丹', payoff: '突破认知', keyScene: '震惊', emotion: '层层递进', status: '待写' },
    ])
  })

  it('reviews a chapter across nine dimensions', () => {
    const bible = parseStoryBible('# 《雨夜》故事圣经\n## 人物\n| 姓名 | 定位 | 当前状态 | 备注 |\n| --- | --- | --- | --- |\n| 林晚 | 主角 | 死亡 | |')
    const deadChapter = chapter.replace('她弯腰', '林晚弯腰')
    const review = reviewNovelChapter(deadChapter, bible)
    expect(review.dimensions).toHaveLength(9)
    expect(review.dimensions.find(item => item.id === 3)).toMatchObject({ ok: false })
    expect(review.dimensions.find(item => item.id === 3)?.detail).toContain('林晚')
    expect(review.rating).not.toBe('优秀')
    const clean = reviewNovelChapter(chapter.replace('## 章节备注', '> 承接上章：他被赶走。\n## 章节备注'), null)
    expect(clean.dimensions.find(item => item.id === 8)?.ok).toBe(true)
  })
})
