import { describe, expect, it } from 'vitest'
import {
  alignCuesToWindows, AUDIO_STEP_ORDER, buildMusicBrief, describeDelivery, describeLoudness, explainSeam,
  filterVoices, planSongLength, STEM_NOTES, validateAudioJob, validateDialogue, validateSpeechScript,
  validateTranscribe, VOICE_CAPABILITY_FIELDS,
} from '../src/pipeline/voice-rules.ts'

describe('口播稿纪律', () => {
  it('空稿、超长、手写表演标记与找不到的读音注记都报错', () => {
    expect(validateSpeechScript('   ')).toContain('口播稿不能为空')
    expect(validateSpeechScript('字'.repeat(50_001))[0]).toContain('上限')
    expect(validateSpeechScript('大家好[停顿两秒]欢迎')).toEqual(['口播稿里不要手写 [停顿] 之类的表演标记：改用表演目标字段'])
    expect(validateSpeechScript('鸿蒙系统', { pronunciation: [{ text: '鸿蒙', read: 'hong meng' }, { text: '不存在', read: 'x' }] }))
      .toEqual(['读音注记「不存在」在原文中找不到'])
  })

  it('表演目标只描述念法，不改字词', () => {
    const text = describeDelivery({ tone: '亲切', pacing: '先慢后快', beats: ['开头压低声音'], pauses: ['第三句后停半秒'], pronunciation: [{ text: '鸿蒙', read: 'hong meng' }] })
    expect(text).toContain('不增删或改写任何字词')
    expect(text).toContain('第 1 段：开头压低声音')
    expect(text).toContain('「鸿蒙」读作「hong meng」')
  })
})

describe('多人对话与音色', () => {
  it('轮数、字数、音色数、克隆声数与支持性', () => {
    const base = [{ speaker: '甲', text: '你好' }, { speaker: '乙', text: '在的' }]
    expect(validateDialogue(base)).toEqual([])
    expect(validateDialogue([{ speaker: '甲', text: '只有一轮' }])[0]).toContain('2-50 轮')
    expect(validateDialogue([{ speaker: '甲', text: '字'.repeat(1001) }, { speaker: '乙', text: '字'.repeat(1000) }])[0]).toContain('分段合成')
    expect(validateDialogue([...base, { speaker: '乙', text: '不支持', supportsDialogue: false }]).join('|')).toContain('不支持同场对话')
    expect(validateDialogue([{ speaker: '甲', text: ' ' }, { speaker: '乙', text: 'x' }])[0]).toContain('第 1 轮台词为空')
    const clones = Array.from({ length: 5 }, (_, index) => ({ speaker: `克隆${String(index)}`, text: 'x', cloned: true }))
    expect(validateDialogue(clones).join('|')).toContain('克隆声超过 4 个')
  })

  it('按声明能力筛选，不推断未声明的能力', () => {
    expect(VOICE_CAPABILITY_FIELDS).toHaveLength(11)
    const voices = [
      { id: 'a', name: 'A', language: 'zh', capabilities: { supports_dialogue: true } },
      { id: 'b', name: 'B', language: 'zh', capabilities: {} },
    ]
    expect(filterVoices(voices, { supports_dialogue: true }).map(voice => voice.id)).toEqual(['a'])
    expect(filterVoices(voices, {}).map(voice => voice.id)).toEqual(['a', 'b'])
  })
})

describe('音乐简报', () => {
  it('纯音乐与歌词互斥，标题必填', () => {
    const result = buildMusicBrief({ genre: '电子', mood: '明快', tempoFeel: '偏快', instrumentation: '合成器', intendedUse: '教程', instrumental: true, lyrics: '有词' })
    expect(result.issues.join('|')).toContain('互斥')
    expect(result.issues.join('|')).toContain('标题')
  })

  it('带唱歌曲必须有歌词', () => {
    expect(buildMusicBrief({ genre: '流行', mood: '温暖', tempoFeel: '中速', instrumentation: '吉他', intendedUse: '故事', title: '夜' }).issues.join('|')).toContain('需要歌词')
  })

  it('点名的艺人换成音乐特征并告知', () => {
    const result = buildMusicBrief({ genre: '像周杰伦的中国风', mood: '悠远', tempoFeel: '中速', instrumentation: '古筝', intendedUse: '品牌片', instrumental: true, title: '山水' })
    expect(result.prompt).toContain('华语流行')
    expect(result.prompt).not.toContain('周杰伦')
    expect(result.replacedReferences[0]?.from).toBe('周杰伦')
    expect(result.issues).toEqual([])
  })

  it('时长按 10 / 30 / 360 秒边界规划', () => {
    expect(planSongLength(8)).toMatchObject({ effective: 10, fit: 'ask-minimum' })
    expect(planSongLength(20)).toMatchObject({ effective: 30, fit: 'trimmed' })
    expect(planSongLength(120)).toMatchObject({ effective: 120, fit: 'exact' })
    expect(planSongLength(400).effective).toBe(360)
    expect(planSongLength(Number.NaN)).toMatchObject({ effective: 10, fit: 'ask-minimum' })
    expect(planSongLength(Number.POSITIVE_INFINITY).effective).toBe(10)
  })
})

describe('音频后期', () => {
  it('固定处理顺序', () => {
    expect(AUDIO_STEP_ORDER).toEqual(['main', 'fade', 'loudness', 'format'])
  })

  it('互斥字段与范围', () => {
    expect(validateAudioJob({ operation: 'trim', endMs: 5000, targetDurationMs: 5000 })).toContain('trim 的结束时间与目标时长只能二选一')
    expect(validateAudioJob({ operation: 'loop', loopCount: 1 })[0]).toContain('循环次数')
    expect(validateAudioJob({ operation: 'loop', targetDurationMs: 36_000_000 })[0]).toContain('循环时长')
    expect(validateAudioJob({ operation: 'normalize_loudness', lufs: -40 })[0]).toContain('响度')
    expect(validateAudioJob({ operation: 'convert_format', format: 'wav', bitrateKbps: 128 })).toContain('码率只适用于 mp3/ogg/m4a')
    expect(validateAudioJob({ operation: 'convert_format', format: 'wav', sampleRate: 96000 }).join('|')).toContain('采样率')
    expect(validateAudioJob({ operation: 'fade', fadeMs: 40_000 })[0]).toContain('淡化时长')
    expect(validateAudioJob({ operation: 'trim', startMs: 0, endMs: 1000 })).toEqual([])
  })

  it('接缝评分与响度报告', () => {
    expect(explainSeam(null)).toContain('没有明显可重复')
    expect(explainSeam(0.91)).toContain('0.91 / 1')
    expect(explainSeam(0.7)).toContain('交叉淡化')
    expect(describeLoudness({ lufs: -14.1, truePeak: -1.6 })).toContain('达标')
    expect(describeLoudness({ lufs: -18, truePeak: -1.2, peakLimited: true })).toContain('峰值限制')
    expect(STEM_NOTES.multiStem).toContain('其他')
  })
})

describe('字幕对齐与转写', () => {
  it('字幕按时间中点归入画面窗并裁剪边界', () => {
    const aligned = alignCuesToWindows(
      [{ start: 0, end: 2, text: 'a' }, { start: 2.5, end: 4, text: 'b' }, { start: 9, end: 11, text: 'c' }],
      [{ start: 0, end: 3 }, { start: 3, end: 6 }],
    )
    expect(aligned[0]?.cues.map(cue => cue.text)).toEqual(['a'])
    expect(aligned[1]?.cues.map(cue => cue.text)).toEqual(['b', 'c'])
    expect(aligned[1]?.cues[1]?.end).toBe(6)
  })

  it('没有画面时间窗时返回空结果，由调用方报错而不是静默丢弃字幕', () => {
    expect(alignCuesToWindows([{ start: 0, end: 2, text: 'a' }], [])).toEqual([])
  })

  it('转写边界与说话人数', () => {
    expect(validateTranscribe({ seconds: 10, bytes: 1024 })).toEqual([])
    expect(validateTranscribe({ seconds: 0.1, bytes: 1024 })[0]).toContain('时长')
    expect(validateTranscribe({ seconds: 10, bytes: 101 * 1024 * 1024 })[0]).toContain('100MB')
    expect(validateTranscribe({ seconds: 10, bytes: 1, diarize: true, numSpeakers: 40 })[0]).toContain('说话人数')
  })
})
