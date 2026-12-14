import type { AcceptKind, ToolModelKind } from './spec.js'

/** Bilingual copy owned by the toolbox page. */
export interface LocalizedText {
  readonly zh: string
  readonly en: string
}

/**
 * 模型选择器的统一提示：留空不是“随便选一个”，而是按固定顺序解析
 * （显式 → 创作默认 → 全局默认），三层都没有时报错并指向设置入口。
 */
export const MODEL_FIELD_HINT: LocalizedText = {
  zh: '留空按「创作默认 → 全局默认」解析；都没有时会报错，请到「设置 → 模型」选择',
  en: 'Leave empty to resolve the creation default, then the global default; otherwise it fails and points to Settings → Models',
}

/**
 * 组合模型提示：保留各工具自己的选型建议，再统一说明留空的解析规则。
 * @param advice - 该工具特有的选型建议。
 * @returns 合并后的提示文案。
 */
export function modelFieldHint(advice?: LocalizedText): LocalizedText {
  if (advice === undefined) return MODEL_FIELD_HINT
  return { zh: `${advice.zh}；${MODEL_FIELD_HINT.zh}`, en: `${advice.en} ${MODEL_FIELD_HINT.en}` }
}

/** Input control a tool form renders. */
export type ToolFieldType = 'text' | 'textarea' | 'number' | 'select' | 'switch' | 'model' | 'upload' | 'box'

/** One declarative form control; executors own the keys their run() reads. */
export interface ToolField {
  readonly key: string
  readonly type: ToolFieldType
  /** Model fields default to required; false keeps an optional AI picker. */
  readonly required?: boolean
  readonly label: LocalizedText
  readonly hint?: LocalizedText
  readonly placeholder?: LocalizedText
  readonly options?: ReadonlyArray<{ readonly value: string; readonly label: LocalizedText }>
  readonly accept?: AcceptKind
  readonly multiple?: boolean
  readonly maxFiles?: number
  readonly modelKind?: ToolModelKind | 'text' | 'asr'
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly defaultValue?: unknown
  /** Render only while another field holds one of these values. */
  readonly when?: { readonly key: string; readonly equals?: unknown; readonly in?: readonly unknown[] }
  /** Visual section heading; adjacent fields with the same section stay together. */
  readonly section?: LocalizedText
}

/** One native tool implementation and the form that feeds it. */
export interface ToolExecutor {
  readonly fields: readonly ToolField[]
  run(input: Record<string, unknown>, run: import('./run.js').ToolRun): Promise<unknown>
}
