import { describe, expect, it } from 'vitest'
import { CHAR_GRID_LAYOUT, CHAR_SHEET_NEGATIVE, charSheetPrompt, charSheetSize, validateGridLayout } from '../src/pipeline/character-sheet.js'
import { combineScores, gradeOf, NOVEL_DIMENSIONS, proseMetrics, proseScore } from '../src/pipeline/novel-rubric.js'
import { extractCharacters, groupScenes, inferMood, inferTime, parseParagraphs, storyboardDraft, suggestShotType } from '../src/pipeline/novel-storyboard.js'

describe('角色三视图', () => {
  it('标准布局铺满 4×4 的 16 格且不重叠', () => {
    expect(validateGridLayout(CHAR_GRID_LAYOUT)).toEqual([])
    const covered = CHAR_GRID_LAYOUT.reduce((sum, area) => sum + area.rowSpan * area.colSpan, 0)
    expect(covered).toBe(16)
  })

  it('布局越界与重叠被报告', () => {
    const problems = validateGridLayout([
      { label: 'A', row: 0, col: 0, rowSpan: 2, colSpan: 2 },
      { label: 'B', row: 1, col: 1, rowSpan: 2, colSpan: 2 },
      { label: 'C', row: 3, col: 3, rowSpan: 5, colSpan: 2 },
    ])
    expect(problems.some(item => item.includes('重叠'))).toBe(true)
    expect(problems.some(item => item.includes('超出'))).toBe(true)
  })

  it('提示词包含布局、锁脸约束与画质；负向词齐全', () => {
    const locked = charSheetPrompt({ characterDesc: '银发少年', style: 'anime', quality: 'hd', hasReference: true })
    expect(locked).toContain('银发少年')
    expect(locked).toContain('4x4 grid')
    expect(locked).toContain('identical to reference image')
    expect(locked).toContain('high detail')
    expect(charSheetPrompt({ characterDesc: 'x', style: 'anime', quality: 'hd', hasReference: false })).not.toContain('identical to reference image')
    expect(CHAR_SHEET_NEGATIVE).toContain('watermark')
    expect(charSheetSize('ultra')).toBe('2048x2048')
  })
})

describe('小说评分', () => {
  it('六维加权到 100 分并保留一位小数', () => {
    const { total, breakdown } = combineScores({ plot: 9, character: 8, prose: 7, world: 9, emotion: 8, innovation: 6 })
    expect(breakdown).toHaveLength(6)
    // 22.5 + 16 + 10.5 + 13.5 + 12 + 6 = 80.5
    expect(total).toBe(80.5)
    expect(gradeOf(total).grade).toBe('A')
  })

  it('得分被收敛到 0–10', () => {
    const { total } = combineScores({ plot: 99, character: -5, prose: 0, world: 0, emotion: 0, innovation: 0 })
    expect(total).toBe(25)
  })

  it('等级线', () => {
    expect(gradeOf(95).grade).toBe('S')
    expect(gradeOf(60).grade).toBe('C')
    expect(gradeOf(0).grade).toBe('D')
    expect(NOVEL_DIMENSIONS.reduce((sum, item) => sum + item.max, 0)).toBe(100)
  })

  it('文笔指标：AI 味短语与长句占比可复现', () => {
    const text = '他深吸一口气。'.repeat(5) + '这是一个很长很长的句子，长到超过三十个字，用来测试长句比例的统计是否正确无误。'
    const metrics = proseMetrics(text)
    expect(metrics.aiTells['深吸一口气']).toBe(5)
    expect(metrics.longSentenceRatio).toBeGreaterThan(0)
    expect(proseScore(metrics)).toBeLessThan(10)
    expect(proseScore(proseMetrics('他推开门。'))).toBe(10)
  })
})

describe('小说转分镜', () => {
  const script = [
    '第一场 旧街道 黄昏',
    '',
    '街道上行人稀少，橙红色的夕阳把影子拉得很长。',
    '',
    '林默（站在路口）：我知道你一直在这里。',
    '',
    '阿九：你终于来了。',
    '',
    '第二场 咖啡馆内 夜晚',
    '',
    '咖啡馆里灯光昏黄，角落里只剩最后一桌客人，气氛紧张。',
  ].join('\n')

  it('段落类型标注', () => {
    const paragraphs = parseParagraphs(script)
    expect(paragraphs.filter(item => item.kind === 'scene-header')).toHaveLength(2)
    const dialogues = paragraphs.filter(item => item.kind === 'dialogue')
    expect(dialogues.map(item => item.speaker)).toEqual(['林默', '阿九'])
  })

  it('场景聚合推断时间与氛围', () => {
    const scenes = groupScenes(parseParagraphs(script))
    expect(scenes).toHaveLength(2)
    expect(scenes[0]?.time).toBe('黄昏')
    expect(scenes[1]?.time).toBe('夜晚')
    expect(scenes[1]?.mood).toBe('紧张')
    expect(inferTime('无标头', '夜里下雨')).toBe('夜晚')
    expect(inferMood('他吼了一声砸了杯子')).toBe('激烈')
  })

  it('角色统计按台词数排序并取样', () => {
    const characters = extractCharacters(parseParagraphs(script))
    expect(characters.map(item => item.name).sort()).toEqual(['林默', '阿九'].sort())
    expect(characters[0]?.sampleLines.length).toBeGreaterThan(0)
  })

  it('镜头类型推断与分镜草稿', () => {
    expect(suggestShotType('远处的山一片苍茫')).toBe('远景')
    expect(suggestShotType('他慢慢走进房间')).toBe('全景')
    expect(suggestShotType('她的眼睛微微发红')).toBe('特写')
    expect(suggestShotType('他心中一震')).toBe('大特写')
    const shots = storyboardDraft(groupScenes(parseParagraphs(script)))
    expect(shots.map(item => item.shotIndex)).toEqual(shots.map((_item, index) => index + 1))
    expect(shots[0]?.tone).toBeTruthy()
  })
})
