import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  BLEND_MODES,
  EQ_PRESETS,
  FADE_CURVES,
  applyEqPreset,
  dbToLinear,
  estimateLoudnessGain,
  fadeGain,
  isBlendMode,
  isFadeCurve,
  isHexColor,
  linearToDb,
  addClip,
  createDocument,
  updateClip,
} from '../panel/editor-core.ts'
import * as Persist from '../src/tools/aipddcut/editor-persist.ts'

const panelDir = resolve(import.meta.dirname, '../panel')

/** 在无 window 的沙箱里执行 panel/editor-core.js，拿到浏览器副本的 API。 */
function loadEditorCoreJs(): Record<string, any> {
  const source = readFileSync(resolve(panelDir, 'editor-core.js'), 'utf8')
  const sandbox: Record<string, any> = { module: { exports: {} }, exports: {}, console, Math, Number, String, Object, Array, Error, isFinite }
  runInNewContext(source, sandbox)
  return sandbox.module.exports
}

/** 在无 window 的沙箱里执行 panel/jianying-inspector.js，拿到 window.JianyingInspector。 */
function loadInspectorJs(): Record<string, any> {
  const source = readFileSync(resolve(panelDir, 'jianying-inspector.js'), 'utf8')
  const sandbox: Record<string, any> = { window: {}, console, Math, Number, String, Object, Array, Error, RegExp, isFinite }
  runInNewContext(source, sandbox)
  return sandbox.window.JianyingInspector
}

function clip(overrides: Record<string, unknown> = {}) {
  return {
    trackId: 'video-1',
    name: '镜头',
    path: '/tmp/a.mp4',
    kind: 'video' as const,
    startUs: 0,
    durationUs: 2_000_000,
    trimStartUs: 0,
    speed: 1,
    volume: 1,
    text: '',
    ...overrides,
  }
}

const js = loadEditorCoreJs()
const insp = loadInspectorJs()

/** 模拟 editor.js 的 ctx：t 默认返回 key（触发 FALLBACK_TEXT），sliderRow/toggleRow 输出可断言的最小 HTML。 */
function makeCtx(clipObj: Record<string, any>, options: { t?: (key: string) => string } = {}) {
  const rows: Array<{ key: string } & Record<string, any>> = []
  const toggles: Array<{ key: string } & Record<string, any>> = []
  return {
    clip: clipObj,
    doc: createDocument(),
    fps: 30,
    t: options.t ?? ((key: string) => key),
    sliderRow(opt: { key: string } & Record<string, any>) {
      rows.push(opt)
      return '<div class="jy-ed-row" data-test-row="' + opt.key + '" data-min="' + opt.min + '" data-max="' + opt.max + '" data-step="' + opt.step + '" data-kind="' + opt.displayKind + '" data-disabled="' + (opt.disabled === true) + '"></div>'
    },
    toggleRow(opt: { key: string } & Record<string, any>) {
      toggles.push(opt)
      return '<label class="jy-ed-check-row" data-test-toggle="' + opt.key + '" data-checked="' + (opt.checked === true) + '" data-badge="' + (opt.badge || '') + '"><span class="jy-ed-check-label">' + opt.label + '</span></label>'
    },
    rows,
    toggles,
  }
}

describe('EditorClip 扩展字段与 updateClip 范围校验', () => {
  function baseDoc() {
    return addClip(createDocument(), clip()).document
  }

  it('合法的扩展字段都可写入并在新文档里读回', () => {
    const origin = baseDoc()
    const id = origin.clips[0]!.id
    const next = updateClip(origin, id, {
      fadeInCurve: 'easeIn',
      fadeOutCurve: 'smooth',
      eqBass: -2,
      eqMid: 1.5,
      eqTreble: 12,
      eqCutRumble: true,
      exposure: 1.25,
      contrast: -50,
      saturation: 100,
      temperature: 33,
      tint: -12,
      blendMode: 'multiply',
      fontSize: 600,
      bold: true,
      color: '#ff8800',
      outlineColor: '#000000',
      outlineWidth: 40,
      reversed: true,
      freezeFrame: true,
    })
    const saved = next.clips[0]!
    expect(saved.fadeInCurve).toBe('easeIn')
    expect(saved.fadeOutCurve).toBe('smooth')
    expect(saved.eqBass).toBe(-2)
    expect(saved.eqMid).toBe(1.5)
    expect(saved.eqTreble).toBe(12)
    expect(saved.eqCutRumble).toBe(true)
    expect(saved.exposure).toBe(1.25)
    expect(saved.contrast).toBe(-50)
    expect(saved.saturation).toBe(100)
    expect(saved.temperature).toBe(33)
    expect(saved.tint).toBe(-12)
    expect(saved.blendMode).toBe('multiply')
    expect(saved.fontSize).toBe(600)
    expect(saved.bold).toBe(true)
    expect(saved.color).toBe('#ff8800')
    expect(saved.outlineColor).toBe('#000000')
    expect(saved.outlineWidth).toBe(40)
    expect(saved.reversed).toBe(true)
    expect(saved.freezeFrame).toBe(true)
    // 原文档不被修改。
    expect(origin.clips[0]!.eqBass).toBeUndefined()
  })

  it('越界数值、非法曲线 / 混合模式 / 颜色、越界字号与描边宽度都抛错', () => {
    const origin = baseDoc()
    const id = origin.clips[0]!.id
    const bad: Array<Record<string, unknown>> = [
      { fadeInCurve: 'bounce' },
      { fadeOutCurve: 'bounce' },
      { eqBass: -13 },
      { eqBass: 13 },
      { eqMid: 12.5 },
      { eqTreble: -12.5 },
      { exposure: 2.5 },
      { exposure: -2.5 },
      { contrast: 51 },
      { contrast: -51 },
      { saturation: 101 },
      { saturation: -101 },
      { temperature: 51 },
      { tint: -51 },
      { blendMode: 'plus' },
      { blendMode: '' },
      { fontSize: 9 },
      { fontSize: 601 },
      { color: 'red' },
      { color: '#fff' },
      { outlineColor: '#gggggg' },
      { outlineWidth: -1 },
      { outlineWidth: 41 },
    ]
    for (const patch of bad) {
      expect(() => updateClip(origin, id, patch), JSON.stringify(patch)).toThrow()
    }
    // 边界值本身是合法的。
    expect(updateClip(origin, id, { eqBass: -12, eqMid: 12, exposure: 2, contrast: -50, saturation: 0, fontSize: 10, outlineWidth: 0, color: '#FFFFFF', blendMode: 'plusLighter' }).clips[0]!.blendMode).toBe('plusLighter')
  })

  it('布尔字段倒放 / 定格 / 低切可正常翻转', () => {
    const origin = baseDoc()
    const id = origin.clips[0]!.id
    const next = updateClip(origin, id, { reversed: true, freezeFrame: false, eqCutRumble: true })
    expect(next.clips[0]!.reversed).toBe(true)
    expect(next.clips[0]!.freezeFrame).toBe(false)
    expect(next.clips[0]!.eqCutRumble).toBe(true)
    const back = updateClip(next, id, { reversed: false, freezeFrame: true, eqCutRumble: false })
    expect(back.clips[0]!.reversed).toBe(false)
    expect(back.clips[0]!.freezeFrame).toBe(true)
    expect(back.clips[0]!.eqCutRumble).toBe(false)
  })
})

describe('向导式计算函数（editor-core.ts）', () => {
  it('fadeGain 四种曲线在 0 / 0.5 / 1 处的取值，并按进度钳制', () => {
    // linear = p
    expect(fadeGain('linear', 0)).toBe(0)
    expect(fadeGain('linear', 0.5)).toBe(0.5)
    expect(fadeGain('linear', 1)).toBe(1)
    // easeIn = p^3
    expect(fadeGain('easeIn', 0.5)).toBeCloseTo(0.125, 10)
    expect(fadeGain('easeIn', 0.8)).toBeCloseTo(0.512, 10)
    // easeOut = 1-(1-p)^3
    expect(fadeGain('easeOut', 0.5)).toBeCloseTo(0.875, 10)
    expect(fadeGain('easeOut', 0.2)).toBeCloseTo(0.488, 10)
    // smooth = p*p*(3-2*p)
    expect(fadeGain('smooth', 0.5)).toBe(0.5)
    expect(fadeGain('smooth', 0.25)).toBeCloseTo(0.15625, 10)
    // 缺省按 linear
    expect(fadeGain(undefined, 0.3)).toBe(0.3)
    // progress 先钳制到 0..1
    expect(fadeGain('linear', -2)).toBe(0)
    expect(fadeGain('easeOut', 5)).toBe(1)
    expect(fadeGain('easeIn', -1)).toBe(0)
    expect(fadeGain('smooth', Number.NaN)).toBe(0)
  })

  it('FADE_CURVES 与 isFadeCurve', () => {
    expect([...FADE_CURVES]).toEqual(['linear', 'easeIn', 'easeOut', 'smooth'])
    for (const name of FADE_CURVES) expect(isFadeCurve(name)).toBe(true)
    expect(isFadeCurve('bounce')).toBe(false)
    expect(isFadeCurve('')).toBe(false)
    expect(isFadeCurve(undefined)).toBe(false)
    expect(isFadeCurve(1)).toBe(false)
  })

  it('dbToLinear / linearToDb 的边界与往返换算', () => {
    expect(dbToLinear(0)).toBe(1)
    expect(dbToLinear(-6)).toBeCloseTo(0.501187, 5)
    expect(dbToLinear(6)).toBeCloseTo(1.995262, 5)
    expect(dbToLinear(-59.5)).toBe(0)
    expect(dbToLinear(-60)).toBe(0)
    expect(dbToLinear(-100)).toBe(0)
    expect(linearToDb(0)).toBe(-60)
    expect(linearToDb(0.0001)).toBe(-60)
    expect(linearToDb(0.00005)).toBe(-60)
    expect(linearToDb(1)).toBe(0)
    expect(linearToDb(0.501187)).toBeCloseTo(-6, 3)
    expect(linearToDb(100)).toBe(12)
    expect(linearToDb(1000)).toBe(12)
    expect(linearToDb(0.001)).toBeCloseTo(-60, 0)
    // 往返一致（-59..11 dB 范围内）
    for (const db of [-50, -12, -6, 0, 6, 11]) {
      expect(linearToDb(dbToLinear(db))).toBeCloseTo(db, 6)
    }
  })

  it('EQ_PRESETS 含 5 个预设且参数与 Editroom 一致', () => {
    expect(EQ_PRESETS.map(item => item.name)).toEqual(['clearerVoice', 'backgroundMusic', 'phoneCall', 'fuller', 'crisper'])
    expect(EQ_PRESETS).toEqual([
      { name: 'clearerVoice', bass: -2, mid: 1.5, treble: 2.5, cutRumble: true },
      { name: 'backgroundMusic', bass: 1, mid: -4, treble: 1.5, cutRumble: false },
      { name: 'phoneCall', bass: -12, mid: 4, treble: -12, cutRumble: true },
      { name: 'fuller', bass: 3, mid: -1, treble: -3, cutRumble: false },
      { name: 'crisper', bass: -1, mid: 1, treble: 4, cutRumble: false },
    ])
  })

  it('applyEqPreset 经 updateClip 写入并返回新文档；未知预设或片段抛错', () => {
    const origin = addClip(createDocument(), clip()).document
    const id = origin.clips[0]!.id
    const applied = applyEqPreset(origin, id, 'phoneCall')
    expect(applied).not.toBe(origin)
    expect(applied.clips[0]).toMatchObject({ eqBass: -12, eqMid: 4, eqTreble: -12, eqCutRumble: true })
    // 可撤销（走的是 updateClip 的 commit 历史）。
    expect(applied.undo).toHaveLength(origin.undo.length + 1)
    expect(origin.clips[0]!.eqBass).toBeUndefined()
    for (const preset of EQ_PRESETS) {
      const next = applyEqPreset(origin, id, preset.name)
      expect(next.clips[0]).toMatchObject({ eqBass: preset.bass, eqMid: preset.mid, eqTreble: preset.treble, eqCutRumble: preset.cutRumble })
    }
    expect(() => applyEqPreset(origin, id, 'unknown')).toThrow(/不存在/)
    expect(() => applyEqPreset(origin, 'missing-id', 'clearerVoice')).toThrow(/不存在/)
  })

  it('BLEND_MODES 有 18 种，isBlendMode 精确匹配', () => {
    expect(BLEND_MODES).toEqual([
      'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
      'colorDodge', 'colorBurn', 'hardLight', 'softLight', 'difference', 'exclusion',
      'hue', 'saturation', 'color', 'luminosity', 'plusDarker', 'plusLighter',
    ])
    expect(BLEND_MODES).toHaveLength(18)
    for (const mode of BLEND_MODES) expect(isBlendMode(mode)).toBe(true)
    expect(isBlendMode('Normal')).toBe(false)
    expect(isBlendMode('plus-lighter')).toBe(false)
    expect(isBlendMode('')).toBe(false)
    expect(isBlendMode(undefined)).toBe(false)
    expect(isBlendMode(3)).toBe(false)
  })

  it('isHexColor 只接受 #rrggbb', () => {
    expect(isHexColor('#ffffff')).toBe(true)
    expect(isHexColor('#FFFFFF')).toBe(true)
    expect(isHexColor('#00c0cc')).toBe(true)
    expect(isHexColor('#fff')).toBe(false)
    expect(isHexColor('ffffff')).toBe(false)
    expect(isHexColor('#gggggg')).toBe(false)
    expect(isHexColor(123)).toBe(false)
  })

  it('estimateLoudnessGain 计算目标增益并钳制到 -60..40', () => {
    expect(estimateLoudnessGain(-20, -14)).toBe(6)
    expect(estimateLoudnessGain(-14, -14)).toBe(0)
    expect(estimateLoudnessGain(-5, -14)).toBe(-9)
    // 下限 -60、上限 40
    expect(estimateLoudnessGain(0, -100)).toBe(-60)
    expect(estimateLoudnessGain(-100, 0)).toBe(40)
  })
})

describe('editor-core.js 浏览器副本与 editor-core.ts 行为一致', () => {
  it('曲线、预设、混合模式常量与 TS 版完全相同', () => {
    expect([...js.FADE_CURVES]).toEqual([...FADE_CURVES])
    expect(js.EQ_PRESETS).toEqual(EQ_PRESETS.map(item => ({ ...item })))
    expect([...js.BLEND_MODES]).toEqual([...BLEND_MODES])
  })

  it('fadeGain 在所有曲线与进度点输出一致', () => {
    const curves: Array<string | undefined> = ['linear', 'easeIn', 'easeOut', 'smooth', undefined, 'unknown']
    const points = [-1, 0, 0.1, 0.25, 0.5, 0.75, 0.9, 1, 2, Number.NaN]
    for (const curve of curves) {
      for (const p of points) {
        expect(js.fadeGain(curve, p), `${curve}@${p}`).toBe(fadeGain(curve as any, p))
      }
    }
  })

  it('dbToLinear / linearToDb / estimateLoudnessGain 输出一致', () => {
    const dbs = [-100, -60, -59.5, -30, -12, -6, -1, 0, 3, 12, 24]
    for (const db of dbs) {
      expect(js.dbToLinear(db), `dbToLinear(${db})`).toBe(dbToLinear(db))
    }
    const values = [0, 0.00001, 0.0001, 0.001, 0.1, 0.5, 1, 2, 10, 100]
    for (const value of values) {
      expect(js.linearToDb(value), `linearToDb(${value})`).toBe(linearToDb(value))
    }
    expect(js.estimateLoudnessGain(-20, -14)).toBe(estimateLoudnessGain(-20, -14))
    expect(js.estimateLoudnessGain(0, -100)).toBe(estimateLoudnessGain(0, -100))
    expect(js.estimateLoudnessGain(-100, 0)).toBe(estimateLoudnessGain(-100, 0))
  })

  it('isFadeCurve / isBlendMode / isHexColor 判定一致', () => {
    const samples: unknown[] = ['linear', 'easeIn', 'smooth', 'normal', 'multiply', 'plusLighter', '#ffffff', '#FFF', 'red', '', 1, undefined, null]
    for (const sample of samples) {
      expect(js.isFadeCurve(sample), `isFadeCurve(${String(sample)})`).toBe(isFadeCurve(sample))
      expect(js.isBlendMode(sample), `isBlendMode(${String(sample)})`).toBe(isBlendMode(sample))
      expect(js.isHexColor(sample), `isHexColor(${String(sample)})`).toBe(isHexColor(sample))
    }
  })

  it('applyEqPreset 与 updateClip 范围校验在 JS 副本里结果一致', () => {
    const origin = js.addClip(js.createDocument(), clip({ kind: 'audio', trackId: 'audio-1' }))
    const id = origin.clip.id
    const applied = js.applyEqPreset(origin.document, id, 'fuller')
    expect(applied.clips[0]).toMatchObject({ eqBass: 3, eqMid: -1, eqTreble: -3, eqCutRumble: false })
    expect(() => js.applyEqPreset(origin.document, id, 'nope')).toThrow(/不存在/)
    expect(() => js.updateClip(origin.document, id, { eqBass: 20 })).toThrow()
    expect(() => js.updateClip(origin.document, id, { blendMode: 'bad' })).toThrow()
    expect(() => js.updateClip(origin.document, id, { color: 'red' })).toThrow()
    expect(() => js.updateClip(origin.document, id, { fadeInCurve: 'bad' })).toThrow()
    expect(() => js.updateClip(origin.document, id, { exposure: 3 })).toThrow()
    expect(() => js.updateClip(origin.document, id, { fontSize: 1000 })).toThrow()
    expect(() => js.updateClip(origin.document, id, { outlineWidth: 100 })).toThrow()
    const ok = js.updateClip(origin.document, id, { fadeInCurve: 'easeOut', blendMode: 'screen', fontSize: 88, color: '#00c0cc', reversed: true, freezeFrame: true })
    expect(ok.clips[0]).toMatchObject({ fadeInCurve: 'easeOut', blendMode: 'screen', fontSize: 88, color: '#00c0cc', reversed: true, freezeFrame: true })
  })

  it('轨道类型校验在 JS 副本与 TS 版结果一致：音频轨只接受音频片段，视频轨接受视频/图片', () => {
    for (const kind of ['video', 'image', 'audio', 'text'] as const) {
      expect(js.trackKindForClipKind(kind), kind).toBe(Persist.trackKindForClipKind(kind))
      for (const trackKind of ['video', 'audio', 'text'] as const) {
        let tsMessage = ''
        let jsMessage = ''
        try { Persist.assertClipFitsTrack(kind, trackKind, '轨') } catch (error) { tsMessage = (error as Error).message }
        try { js.assertClipFitsTrack(kind, trackKind, '轨') } catch (error) { jsMessage = (error as Error).message }
        expect(jsMessage, `${kind}→${trackKind}`).toBe(tsMessage)
      }
    }
    const doc = js.createDocument()
    expect(() => js.addClip(doc, clip({ trackId: 'audio-1', kind: 'video' }))).toThrow('视频片段不能放到音频轨道「音频 1」上')
    expect(() => js.addClip(doc, clip({ trackId: 'video-1', kind: 'audio', path: '/tmp/a.mp3' }))).toThrow('音频片段不能放到视频轨道「视频 1」上')
    const videoDoc = js.addClip(doc, clip({ trackId: 'video-1' })).document
    const videoId = videoDoc.clips[0].id
    expect(() => js.updateClip(videoDoc, videoId, { trackId: 'audio-1' })).toThrow('视频片段不能放到音频轨道「音频 1」上')
    expect(() => js.moveClip(videoDoc, videoId, 'audio-1', 0)).toThrow('视频片段不能放到音频轨道「音频 1」上')
    expect(() => js.moveClip(videoDoc, videoId, 'text-1', 0)).toThrow('视频片段不能放到文字轨道「文字 1」上')
    expect(js.moveClip(videoDoc, videoId, 'video-1', 500_000).clips[0].startUs).toBe(500_000)
  })
})

describe('后端持久化保留扩展字段（editor-persist.ts）', () => {
  it('normalizeEditorDocument 保留合法字段并按范围钳制数值、丢弃非法枚举与非法颜色', () => {
    const normalized = Persist.normalizeEditorDocument({
      width: 1080,
      height: 1920,
      tracks: [{ id: 'video-1', kind: 'video', name: 'V1' }, { id: 'audio-1', kind: 'audio', name: 'A1' }, { id: 'text-1', kind: 'text', name: 'T1' }],
      clips: [
        {
          id: 'clip-ok', trackId: 'video-1', kind: 'video', name: '视频', durationUs: 2_000_000,
          fadeInCurve: 'easeIn', fadeOutCurve: 'smooth',
          eqBass: -2, eqMid: 1.5, eqTreble: 2.5, eqCutRumble: true,
          exposure: 1.25, contrast: -50, saturation: 100, temperature: 50, tint: -50,
          blendMode: 'colorDodge', fontSize: 600, bold: true, color: '#ff8800', outlineColor: '#000000', outlineWidth: 40,
          reversed: true, freezeFrame: true,
        },
        {
          id: 'clip-clamp', trackId: 'video-1', kind: 'video', name: '越界', startUs: 3_000_000, durationUs: 2_000_000,
          // 数值越界被钳制到范围。
          eqBass: 99, eqMid: -99, eqTreble: 13, exposure: -5, contrast: 500, saturation: -500, temperature: 80, tint: -80,
          fontSize: 5, outlineWidth: 100,
          // 非法枚举 / 颜色被丢弃。
          fadeInCurve: 'bounce', fadeOutCurve: 3, blendMode: 'plus', color: 'red', outlineColor: '#fff',
        },
      ],
    })
    expect(normalized.clips).toHaveLength(2)
    const ok = normalized.clips[0]!
    expect(ok).toMatchObject({
      fadeInCurve: 'easeIn', fadeOutCurve: 'smooth',
      eqBass: -2, eqMid: 1.5, eqTreble: 2.5, eqCutRumble: true,
      exposure: 1.25, contrast: -50, saturation: 100, temperature: 50, tint: -50,
      blendMode: 'colorDodge', fontSize: 600, bold: true, color: '#ff8800', outlineColor: '#000000', outlineWidth: 40,
      reversed: true, freezeFrame: true,
    })
    const clamped = normalized.clips[1]!
    expect(clamped).toMatchObject({
      eqBass: 12, eqMid: -12, eqTreble: 12, exposure: -2, contrast: 50, saturation: -100, temperature: 50, tint: -50,
      fontSize: 10, outlineWidth: 40,
    })
    expect(clamped.fadeInCurve).toBeUndefined()
    expect(clamped.fadeOutCurve).toBeUndefined()
    expect(clamped.blendMode).toBeUndefined()
    expect(clamped.color).toBeUndefined()
    expect(clamped.outlineColor).toBeUndefined()
  })

  it('18 种混合模式与 4 种曲线全部被保留，旧文档缺省字段仍可读', () => {
    for (const mode of BLEND_MODES) {
      const normalized = Persist.normalizeEditorDocument({
        tracks: [{ id: 'video-1', kind: 'video', name: 'V1' }],
        clips: [{ id: 'c1', trackId: 'video-1', kind: 'video', durationUs: 1_000_000, blendMode: mode }],
      })
      expect(normalized.clips[0]?.blendMode).toBe(mode)
    }
    for (const curve of FADE_CURVES) {
      const normalized = Persist.normalizeEditorDocument({
        tracks: [{ id: 'video-1', kind: 'video', name: 'V1' }],
        clips: [{ id: 'c1', trackId: 'video-1', kind: 'video', durationUs: 1_000_000, fadeInCurve: curve, fadeOutCurve: curve }],
      })
      expect(normalized.clips[0]?.fadeInCurve).toBe(curve)
      expect(normalized.clips[0]?.fadeOutCurve).toBe(curve)
    }
    const legacy = Persist.normalizeEditorDocument({
      tracks: [{ id: 'video-1', kind: 'video', name: 'V1' }],
      clips: [{ id: 'c1', trackId: 'video-1', kind: 'video', durationUs: 1_000_000, name: '旧片段' }],
    })
    expect(legacy.clips[0]?.name).toBe('旧片段')
    expect(legacy.clips[0]?.eqBass).toBeUndefined()
    expect(legacy.clips[0]?.blendMode).toBeUndefined()
  })
})

describe('panel/jianying-inspector.js 控件拼装', () => {
  it('挂载 window.JianyingInspector 并暴露三个导出函数与 FALLBACK_TEXT', () => {
    expect(typeof insp.audioControlsHtml).toBe('function')
    expect(typeof insp.videoControlsHtml).toBe('function')
    expect(typeof insp.textControlsHtml).toBe('function')
    expect(insp.FALLBACK_TEXT['editor.inspEq']).toBe('均衡器')
    expect(insp.FALLBACK_TEXT['editor.inspAdjust']).toBe('调节')
  })

  it('audioControlsHtml 输出基础、响度、人声美化、音频翻译与均衡器的完整控件', () => {
    const ctx = makeCtx({ id: 'clip-a', kind: 'audio', durationUs: 6_000_000, volume: 1, fadeInUs: 0, fadeOutUs: 0 })
    const html = insp.audioControlsHtml(ctx)
    // 滑杆：音量 / 淡入 / 淡出 / 美化强度 / 三段 EQ
    expect(ctx.rows.map((r: { key: string }) => r.key)).toEqual([
      'volume', 'fadeInUs', 'fadeOutUs', 'voiceBeautifyLevel', 'eqBass', 'eqMid', 'eqTreble',
    ])
    const byKey: Record<string, any> = {}
    for (const row of ctx.rows) byKey[row.key] = row
    expect(byKey.volume).toMatchObject({ min: 0, max: 2, step: 0.01, displayKind: 'volume' })
    expect(byKey.fadeInUs).toMatchObject({ min: 0, max: 6_000_000, step: 100000, displayKind: 'seconds' })
    expect(byKey.fadeOutUs).toMatchObject({ min: 0, max: 6_000_000, step: 100000, displayKind: 'seconds' })
    expect(byKey.voiceBeautifyLevel).toMatchObject({ min: 0, max: 100, step: 1, displayKind: 'percent', disabled: true })
    expect(byKey.eqBass).toMatchObject({ min: -12, max: 12, step: 0.5, displayKind: 'number' })
    expect(byKey.eqMid).toMatchObject({ min: -12, max: 12, step: 0.5, displayKind: 'number' })
    expect(byKey.eqTreble).toMatchObject({ min: -12, max: 12, step: 0.5, displayKind: 'number' })
    // 开关：响度 / 人声美化 / 音频翻译 / 低切
    expect(ctx.toggles.map((r: { key: string }) => r.key)).toEqual(['loudnessNormalize', 'voiceBeautify', 'audioTranslate', 'eqCutRumble'])
    const toggleByKey: Record<string, any> = {}
    for (const row of ctx.toggles) toggleByKey[row.key] = row
    expect(toggleByKey.loudnessNormalize).toMatchObject({ checked: false })
    expect(toggleByKey.loudnessNormalize.badge).toBeUndefined()
    expect(toggleByKey.voiceBeautify).toMatchObject({ checked: false })
    expect(toggleByKey.voiceBeautify.badge).toBeUndefined()
    expect(toggleByKey.audioTranslate).toMatchObject({ badge: 'ai', checked: false })
    expect(toggleByKey.eqCutRumble).toMatchObject({ checked: false })
    // 所有功能免费可用，不输出 VIP 徽标或文字
    expect(html).not.toContain('VIP')
    expect(html).not.toContain('jy-vip-badge')
    // 淡入 / 淡出曲线下拉
    expect(html).toContain('data-act="editor:setClipCurve" data-field="fadeInCurve" data-id="clip-a"')
    expect(html).toContain('data-act="editor:setClipCurve" data-field="fadeOutCurve" data-id="clip-a"')
    expect((html.match(/data-act="editor:setClipCurve"/g) || []).length).toBe(2)
    // 4 种曲线选项
    for (const curve of FADE_CURVES) expect(html).toContain('<option value="' + curve + '"')
    // 5 个均衡器预设按钮
    for (const preset of ['clearerVoice', 'backgroundMusic', 'phoneCall', 'fuller', 'crisper']) {
      expect(html).toContain('data-act="editor:applyEqPreset" data-preset="' + preset + '"')
    }
    // 文案：均衡器标题、低切、响度提示
    expect(html).toContain('均衡器')
    expect(html).toContain('降低低频噪音(80Hz)')
    expect(html).toContain('开启后可统一所单选或多选的原片段响度')
    // 当前值参与选中态与默认值
    expect(html).toContain('<option value="linear" selected>线性</option>')
  })

  it('audioControlsHtml 人声美化勾选后美化强度不再禁用，并回显曲线与低切状态', () => {
    const ctx = makeCtx({ id: 'clip-b', kind: 'audio', durationUs: 2_000_000, voiceBeautify: true, fadeInCurve: 'easeIn', fadeOutCurve: 'smooth', eqCutRumble: true })
    const html = insp.audioControlsHtml(ctx)
    const level = ctx.rows.find((r: { key: string }) => r.key === 'voiceBeautifyLevel')
    expect(level!.disabled).toBe(false)
    expect(html).toContain('<option value="easeIn" selected>渐入</option>')
    expect(html).toContain('<option value="smooth" selected>平滑</option>')
    expect(ctx.toggles.find((r: { key: string }) => r.key === 'eqCutRumble')!.checked).toBe(true)
    // 未知曲线值回退到 linear
    const fallback = makeCtx({ id: 'clip-c', kind: 'audio', durationUs: 1_000_000, fadeInCurve: 'bounce' })
    expect(insp.audioControlsHtml(fallback)).toContain('<option value="linear" selected>线性</option>')
  })

  it('videoControlsHtml 输出位置大小、混合与视频防抖控件', () => {
    const ctx = makeCtx({ id: 'clip-v', kind: 'video', durationUs: 2_000_000, scale: 120, opacity: 0.8, positionX: 10, positionY: -20, rotation: 45 })
    const html = insp.videoControlsHtml(ctx)
    // 滑杆：只有不透明度（调色参数已移到 adjustControlsHtml）
    expect(ctx.rows.map((r: { key: string }) => r.key)).toEqual(['opacity'])
    const byKey: Record<string, any> = {}
    for (const row of ctx.rows) byKey[row.key] = row
    expect(byKey.opacity).toMatchObject({ min: 0, max: 1, step: 0.01, displayKind: 'percent01', disabled: false })
    // 开关：视频防抖
    expect(ctx.toggles.map((r: { key: string }) => r.key)).toEqual(['stabilize'])
    // 位置大小控件
    for (const needle of [
      'data-field="scale"', 'data-field="uniformScale"', 'data-field="positionX"', 'data-field="positionY"', 'data-field="rotation"',
      'data-act="editor:resetField" data-field="scale" data-id="clip-v"',
    ]) {
      expect(html).toContain(needle)
    }
    // 6 个对齐按钮
    for (const align of ['left', 'centerX', 'right', 'top', 'centerY', 'bottom']) {
      expect(html).toContain('data-act="editor:alignClip" data-align="' + align + '" data-id="clip-v"')
    }
    expect((html.match(/data-act="editor:alignClip"/g) || []).length).toBe(6)
    expect((html.match(/data-act="editor:alignClip"[^>]*><svg/g) || []).length).toBe(6)
    // 混合模式下拉：18 个选项
    expect(html).toContain('data-act="editor:setClipBlend" data-field="blendMode" data-id="clip-v"')
    expect((html.match(/<option value=/g) || []).length).toBe(18)
    for (const mode of BLEND_MODES) expect(html).toContain('<option value="' + mode + '"')
    // 中文混合模式名
    for (const label of ['正常', '正片叠底', '滤色', '叠加', '变暗', '变亮', '颜色减淡', '颜色加深', '强光', '柔光', '差值', '排除', '色相', '饱和度', '颜色', '明度', '加深', '提亮']) {
      expect(html).toContain('>' + label + '</option>')
    }
    expect(html).toContain('<option value="normal" selected>正常</option>')
    // 分节标题
    expect(html).toContain('位置大小')
    expect(html).toContain('混合')
    expect(html).toContain('视频防抖')
    expect(html).not.toContain('调节')
  })

  it('adjustControlsHtml 输出曝光、对比度、饱和度、色温、色调五个调色滑杆与重置按钮', () => {
    const ctx = makeCtx({ id: 'clip-adj', kind: 'video', durationUs: 2_000_000 })
    const html = insp.adjustControlsHtml(ctx)
    expect(ctx.rows.map((r: { key: string }) => r.key)).toEqual(['exposure', 'contrast', 'saturation', 'temperature', 'tint'])
    const byKey: Record<string, any> = {}
    for (const row of ctx.rows) byKey[row.key] = row
    expect(byKey.exposure).toMatchObject({ min: -2, max: 2, step: 0.05, displayKind: 'number' })
    expect(byKey.contrast).toMatchObject({ min: -50, max: 50, step: 1, displayKind: 'number' })
    expect(byKey.saturation).toMatchObject({ min: -100, max: 100, step: 1, displayKind: 'number' })
    expect(byKey.temperature).toMatchObject({ min: -50, max: 50, step: 1, displayKind: 'number' })
    expect(byKey.tint).toMatchObject({ min: -50, max: 50, step: 1, displayKind: 'number' })
    expect(html).toContain('data-act="editor:resetField" data-field="exposure" data-id="clip-adj"')
    expect(html).toContain('调节')
  })

  it('videoControlsHtml 按 opacity 决定混合开关与不透明度禁用态，回显混合模式', () => {
    const off = makeCtx({ id: 'clip-v2', kind: 'video', durationUs: 1_000_000, opacity: 0, blendMode: 'screen' })
    const offHtml = insp.videoControlsHtml(off)
    expect(off.toggles.map((r: { key: string }) => r.key)).toEqual(['stabilize'])
    expect(off.rows.find((r: { key: string }) => r.key === 'opacity')!.disabled).toBe(true)
    expect(offHtml).toContain('data-field="mixEnabled" data-id="clip-v2" /><span class="jy-ed-check-label">混合</span>')
    expect(offHtml).toContain('<option value="screen" selected>滤色</option>')
    const on = makeCtx({ id: 'clip-v3', kind: 'video', durationUs: 1_000_000, opacity: 0.5, blendMode: 'unknown-mode' })
    const onHtml = insp.videoControlsHtml(on)
    expect(on.rows.find((r: { key: string }) => r.key === 'opacity')!.disabled).toBe(false)
    expect(onHtml).toContain('data-field="mixEnabled" data-id="clip-v3" checked />')
    // 未知混合模式回退 normal
    expect(onHtml).toContain('<option value="normal" selected>正常</option>')
  })

  it('textControlsHtml 输出文本域、字号、加粗、颜色、描边、开始/时长与音量', () => {
    const ctx = makeCtx({ id: 'clip-t', kind: 'text', text: '标题<字幕>', startUs: 1_500_000, durationUs: 3_000_000, fontSize: 72, bold: true, color: '#ff0000', outlineColor: '#00ff00', outlineWidth: 8, volume: 0.5 })
    const html = insp.textControlsHtml(ctx)
    // 文本域（内容被转义）
    expect(html).toContain('class="jy-ed-textarea" rows="3" data-act="editor:setClipText" data-id="clip-t"')
    expect(html).toContain('>标题&lt;字幕&gt;</textarea>')
    // 滑杆：字号 / 描边宽度 / 音量
    expect(ctx.rows.map((r: { key: string }) => r.key)).toEqual(['fontSize', 'outlineWidth', 'volume'])
    const byKey: Record<string, any> = {}
    for (const row of ctx.rows) byKey[row.key] = row
    expect(byKey.fontSize).toMatchObject({ min: 10, max: 600, step: 1, displayKind: 'number' })
    expect(byKey.outlineWidth).toMatchObject({ min: 0, max: 40, step: 1, displayKind: 'number' })
    expect(byKey.volume).toMatchObject({ min: 0, max: 2, step: 0.01, displayKind: 'volume' })
    // 开关：加粗
    expect(ctx.toggles.map((r: { key: string }) => r.key)).toEqual(['bold'])
    expect(ctx.toggles[0]!.checked).toBe(true)
    // 颜色与描边颜色
    expect(html).toContain('<input type="color" class="jy-ed-color" data-act="editor:setClipColor" data-field="color" data-id="clip-t" value="#ff0000" />')
    expect(html).toContain('<input type="color" class="jy-ed-color" data-act="editor:setClipColor" data-field="outlineColor" data-id="clip-t" value="#00ff00" />')
    // 开始 / 时长（ms）
    expect(html).toContain('data-field="startUsMs" data-kind="ms" data-id="clip-t"')
    expect(html).toContain('value="1500"')
    expect(html).toContain('data-field="durationUsMs" data-kind="ms" data-id="clip-t"')
    expect(html).toContain('value="3000"')
  })

  it('textControlsHtml 缺省字段用默认值，且输出默认颜色', () => {
    const ctx = makeCtx({ id: 'clip-t2', kind: 'text', text: '', startUs: 0, durationUs: 1_000_000 })
    const html = insp.textControlsHtml(ctx)
    const byKey: Record<string, any> = {}
    for (const row of ctx.rows) byKey[row.key] = row
    expect(byKey.fontSize.value).toBe(60)
    expect(byKey.outlineWidth.value).toBe(6)
    expect(byKey.volume.value).toBe(1)
    expect(ctx.toggles[0]!.checked).toBe(false)
    expect(html).toContain('data-field="color" data-id="clip-t2" value="#ffffff" />')
    expect(html).toContain('data-field="outlineColor" data-id="clip-t2" value="#000000" />')
  })

  it('ctx.t 返回空串或 key 本身时回退 FALLBACK_TEXT；有值则优先 ctx.t', () => {
    const empty = makeCtx({ id: 'clip-i', kind: 'audio', durationUs: 1_000_000 }, { t: () => '' })
    expect(insp.audioControlsHtml(empty)).toContain('均衡器')
    expect(insp.audioControlsHtml(empty)).toContain('响度统一')
    const echo = makeCtx({ id: 'clip-i', kind: 'audio', durationUs: 1_000_000 })
    expect(insp.audioControlsHtml(echo)).toContain('人声美化')
    const custom = makeCtx({ id: 'clip-i', kind: 'audio', durationUs: 1_000_000 }, { t: (key: string) => (key === 'inspEq' ? 'EQ!' : '') })
    expect(insp.audioControlsHtml(custom)).toContain('EQ!')
    expect(insp.audioControlsHtml(custom)).toContain('响度统一')
  })

  it('文本片段与片段 id/文本里的特殊字符被转义', () => {
    const ctx = makeCtx({ id: 'clip"&<>', kind: 'text', text: '<script>alert(1)</script>', startUs: 0, durationUs: 1_000_000 })
    const html = insp.textControlsHtml(ctx)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('data-id="clip&quot;&amp;&lt;&gt;"')
  })
})
