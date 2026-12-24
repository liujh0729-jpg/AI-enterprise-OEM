/**
 * 模板类别：与模板类型（口播/图文/混剪）正交的题材维度，用于模板库筛选。
 *
 * 参考 OpenReel `editing-templates/categories.ts` 的分类思路，按我们的使用场景收敛：
 * 一个模板可以声明多个类别；未声明时按类型给默认类别。
 */

import type { CustomTemplateType } from '../../tools/aipddcut/custom-templates.ts'

export const TEMPLATE_CATEGORIES = [
  'cinema',
  'glitch',
  'retro',
  'social',
  'branding',
  'color',
  'overlay',
  'text-effects',
  'transitions',
] as const

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]

export const TEMPLATE_CATEGORY_LABELS: Readonly<Record<TemplateCategory, { zh: string; en: string }>> = {
  cinema: { zh: '电影感', en: 'Cinema' },
  glitch: { zh: '故障风', en: 'Glitch' },
  retro: { zh: '复古', en: 'Retro' },
  social: { zh: '社媒', en: 'Social' },
  branding: { zh: '品牌', en: 'Branding' },
  color: { zh: '调色', en: 'Color' },
  overlay: { zh: '叠加层', en: 'Overlay' },
  'text-effects': { zh: '文字特效', en: 'Text effects' },
  transitions: { zh: '转场', en: 'Transitions' },
}

const isCategory = (value: unknown): value is TemplateCategory =>
  typeof value === 'string' && (TEMPLATE_CATEGORIES as readonly string[]).includes(value)

/** 规范化类别列表：去重、白名单、上限。 */
export function normalizeCategories(value: unknown): TemplateCategory[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter(isCategory))].slice(0, TEMPLATE_CATEGORIES.length)
}

/** 类型默认类别：口播→社媒，图文→社媒，混剪→电影感。 */
export function defaultCategory(type: CustomTemplateType): TemplateCategory {
  return type === 'montage' ? 'cinema' : 'social'
}

/** 模板实际类别：声明的类别，或按类型的默认类别。 */
export function categoriesOf(type: CustomTemplateType, declared: readonly TemplateCategory[] | undefined): TemplateCategory[] {
  return declared?.length ? [...declared] : [defaultCategory(type)]
}

/** 按类别筛选：空类别返回全部。 */
export function filterByCategory<T extends { categories: readonly TemplateCategory[] }>(items: readonly T[], category: string): T[] {
  if (!isCategory(category)) return [...items]
  return items.filter(item => item.categories.includes(category))
}
