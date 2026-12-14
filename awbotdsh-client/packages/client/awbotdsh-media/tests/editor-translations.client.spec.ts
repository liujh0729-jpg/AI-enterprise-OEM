import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  EDITOR_TRANSLATIONS,
  EDITOR_ZH_SOURCE,
  translateEditorString,
  type EditorLocale,
} from '../src/client/editor/editor-translations.ts'

const TRANSLATED_LOCALES = Object.keys(EDITOR_TRANSLATIONS) as EditorLocale[]
const SOURCE_KEYS = Object.keys(EDITOR_ZH_SOURCE)
// 编辑器每处 L(中文, English) 的英文列都是字典键；读源码保证新增文案不会漏翻。
const EDITOR_SOURCE = readFileSync(resolve(import.meta.dirname, '../src/client/editor/ImageEditor.tsx'), 'utf8')
// 表格驱动的文案（工具名、混合模式、快捷键、导出预设）同样以英文列为字典键。
const EDITOR_TABLE_SOURCES = ['ImageEditor.tsx', 'types.ts', 'shortcuts.ts', 'recent-assets.ts', 'export-presets.ts']
  .map(name => readFileSync(resolve(import.meta.dirname, `../src/client/editor/${name}`), 'utf8'))

describe('editor translations', () => {
  it('covers the six translated locales plus the two source locales', () => {
    expect(TRANSLATED_LOCALES.sort()).toEqual(['ar', 'es', 'fr', 'ja', 'ru', 'vi'])
  })

  it('carries at least 150 editor strings', () => {
    expect(SOURCE_KEYS.length).toBeGreaterThanOrEqual(150)
  })

  it('has no empty English key and no empty Chinese source text', () => {
    for (const key of SOURCE_KEYS) {
      expect(key.trim()).not.toBe('')
      expect(EDITOR_ZH_SOURCE[key]!.trim()).not.toBe('')
    }
  })

  it('translates every English key in every locale', () => {
    for (const locale of TRANSLATED_LOCALES) {
      const table = EDITOR_TRANSLATIONS[locale as Exclude<EditorLocale, 'zh' | 'en'>]
      const missing = SOURCE_KEYS.filter((key) => typeof table[key] !== 'string' || table[key].trim() === '')
      expect(missing, `${locale} is missing ${missing.length} of ${SOURCE_KEYS.length} strings`).toEqual([])
    }
  })

  it('keeps each locale at exactly one entry per English key', () => {
    for (const locale of TRANSLATED_LOCALES) {
      const table = EDITOR_TRANSLATIONS[locale as Exclude<EditorLocale, 'zh' | 'en'>]
      expect(Object.keys(table).sort()).toEqual([...SOURCE_KEYS].sort())
    }
  })

  it('returns the key unchanged for English', () => {
    for (const key of SOURCE_KEYS) expect(translateEditorString(key, 'en')).toBe(key)
  })

  it('returns the Chinese source text for zh', () => {
    for (const key of SOURCE_KEYS) expect(translateEditorString(key, 'zh')).toBe(EDITOR_ZH_SOURCE[key])
  })

  it('falls back to the key for strings outside the dictionary', () => {
    const dynamic = 'Current 1024 × 768 px; content outside the canvas is clipped.'
    expect(translateEditorString(dynamic, 'ja')).toBe(dynamic)
    expect(translateEditorString(dynamic, 'zh')).toBe(dynamic)
    expect(translateEditorString('', 'fr')).toBe('')
  })

  it('never returns an empty string for a known key', () => {
    for (const locale of ['ja', 'fr', 'es', 'ru', 'ar', 'vi'] as const) {
      for (const key of SOURCE_KEYS) expect(translateEditorString(key, locale).trim()).not.toBe('')
    }
  })

  it('spot-checks common labels', () => {
    const checks: Array<[string, EditorLocale, string]> = [
      ['Undo', 'zh', '撤销'],
      ['Undo', 'ja', '元に戻す'],
      ['Cancel', 'fr', 'Annuler'],
      ['Cancel', 'es', 'Cancelar'],
      ['Cancel', 'ru', 'Отмена'],
      ['Layers', 'ar', 'الطبقات'],
      ['Layers', 'vi', 'Lớp'],
      ['Export PNG', 'zh', '导出 PNG'],
      ['Export PNG', 'ja', 'PNG で書き出す'],
      ['Crop', 'es', 'Recorte'],
      ['Contrast', 'zh', '对比度'],
      ['Auto white balance applied', 'fr', 'Balance des blancs automatique appliquée'],
    ]
    for (const [key, locale, expected] of checks) expect(translateEditorString(key, locale)).toBe(expected)
  })

  it('keeps every literal L(zh, en) pair as a dictionary key', () => {
    const pairs = [...EDITOR_SOURCE.matchAll(/\bL\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*'((?:[^'\\]|\\.)*)'/gu)]
    expect(pairs.length).toBeGreaterThan(400)
    const missing = pairs
      .map(match => match[2]!)
      .filter(key => !Object.hasOwn(EDITOR_ZH_SOURCE, key))
    expect([...new Set(missing)]).toEqual([])
  })

  it('keeps every table-driven English label as a dictionary key', () => {
    const missing: string[] = []
    for (const source of EDITOR_TABLE_SOURCES) {
      for (const match of source.matchAll(/\ben:\s*'((?:[^'\\]|\\.)*)'/gu)) {
        if (!Object.hasOwn(EDITOR_ZH_SOURCE, match[1]!)) missing.push(match[1]!)
      }
    }
    expect([...new Set(missing)]).toEqual([])
  })


  it('keeps format names and symbols untranslated where the editor did', () => {
    expect(translateEditorString('RGB', 'ja')).toBe('RGB')
    expect(translateEditorString('RGB', 'ar')).toBe('RGB')
    expect(translateEditorString('100%', 'ru')).toBe('100 %')
    expect(translateEditorString('Export PSD…', 'zh')).toBe('导出 PSD…')
    expect(translateEditorString('Load 3D LUT…', 'fr')).toContain('LUT')
  })
})
