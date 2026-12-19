#!/usr/bin/env node
// 从企业平台契约生成客户端快照（客户端不依赖 @enterprise/*，只能以生成物共享口径）。
// 用法：node awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/scripts/sync-contracts.mjs
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const insightRoot = resolve(here, '..')
const repoRoot = resolve(insightRoot, '../../../..')
const contractsDist = join(repoRoot, 'packages/contracts/dist/index.js')

const require = createRequire(import.meta.url)
const contracts = require(contractsDist)

const quote = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
const keyOf = (key) => (/^[A-Za-z_$][\w$]*$/.test(key) ? key : quote(key))
const entries = (record, indent = '  ') =>
  Object.entries(record).map(([key, value]) => `${indent}${keyOf(key)}: ${quote(value)},`).join('\n')
const literal = (value) => JSON.stringify(value)

const platformLabels = {}
for (const platform of [...contracts.INSIGHT_PLATFORMS, ...contracts.INSIGHT_ECOM_PLATFORMS]) {
  platformLabels[platform] =
    contracts.INSIGHT_PLATFORM_LABELS[platform] ??
    contracts.INSIGHT_ECOM_PLATFORM_LABELS[platform] ??
    platform
}
const stageKeys = [...contracts.INSIGHT_STAGES]
const stageLabels = Object.fromEntries(stageKeys.map((key) => [key, contracts.INSIGHT_STAGE_LABELS[key] ?? key]))
const legacy = {}
for (const [key, label] of Object.entries(stageLabels)) legacy[label] = key

// 表单字段清单：契约是唯一事实源，客户端表单与提示词只消费这份快照。
const fieldSpec = (field) => `{ key: ${quote(field.key)}, group: ${quote(field.group)}, label: ${quote(field.label)}, hint: ${quote(field.hint)}, required: ${field.required === true}, control: ${quote(field.control)}, placeholder: ${quote(field.placeholder ?? '')}, maxLength: ${Number(field.maxLength ?? 0)}, rows: ${Number(field.rows ?? 0)}, options: [${(field.options ?? []).map((option) => `{ value: ${quote(option.value)}, label: ${quote(option.label)} }`).join(', ')}] }`
const groupSpec = (group) => `{ key: ${quote(group.key)}, label: ${quote(group.label)}, desc: ${quote(group.desc)} }`

const fdeFields = contracts.FDE_PROFILE_FIELDS.map(fieldSpec)
const fdeGroups = contracts.FDE_FIELD_GROUPS.map(groupSpec)
const industryLabels = { ...contracts.FDE_INDUSTRY_LABELS }
const consultingFields = contracts.CONSULTING_PROFILE_FIELDS.map(fieldSpec)
const consultingGroups = contracts.CONSULTING_FIELD_GROUPS.map(groupSpec)
const consultingFrameworks = contracts.CONSULTING_FRAMEWORKS.map(
  (item) => `{ key: ${quote(item.key)}, group: ${quote(item.group)}, label: ${quote(item.label)}, desc: ${quote(item.desc)} }`,
)
const consultingFrameworkGroups = contracts.CONSULTING_FRAMEWORK_GROUPS.map(groupSpec)
const consultingStageLabels = { ...contracts.CONSULTING_STAGE_LABELS }
const matrixAxes = Object.fromEntries(Object.entries(contracts.CONSULTING_FRAMEWORK_AXES))

const body = `/**
 * GENERATED FILE — do not edit.
 *
 * 由 packages/contracts/src/insight.ts 同步而来的客户端快照：AWBotDSH 客户端不依赖企业平台包，
 * 只能以生成物方式共享契约口径。重新生成：
 *   node awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/scripts/sync-contracts.mjs
 * 一致性由 tests/contracts-sync.host.spec.ts 校验。
 */

export const PLATFORM_LABELS: Readonly<Record<string, string>> = {
${entries(platformLabels)}
}

/** 英文 key 为唯一口径；旧数据里可能出现中文阶段名，normalize 时统一映射。 */
export const STAGE_KEYS = [${stageKeys.map(quote).join(', ')}] as const
export type StageKey = (typeof STAGE_KEYS)[number]

export const STAGE_LABELS: Readonly<Record<string, string>> = {
${entries(stageLabels)}
}

/** 旧中文口径 → 英文 key（历史本机数据兼容）。 */
export const LEGACY_STAGE_TO_KEY: Readonly<Record<string, StageKey>> = {
${entries(legacy)}
}

export function normalizeStage(value: string): StageKey {
  const key = STAGE_KEYS.find((item) => item === value)
  return key ?? LEGACY_STAGE_TO_KEY[value] ?? 'stable'
}

export function stageLabel(value: string): string {
  const key = normalizeStage(value)
  return STAGE_LABELS[key] ?? key
}

// ---------- AI-FDE 实施分析 ----------

export type FieldSpec = {
  key: string
  group: string
  label: string
  hint: string
  required: boolean
  control: string
  placeholder: string
  maxLength: number
  rows: number
  options: Array<{ value: string; label: string }>
}

export const FDE_PROFILE_FIELDS: readonly FieldSpec[] = [
${fdeFields.map((line) => `  ${line},`).join('\n')}
]

export const FDE_FIELD_GROUPS = [
${fdeGroups.map((line) => `  ${line},`).join('\n')}
] as const

export const INDUSTRY_LABELS: Readonly<Record<string, string>> = {
${entries(industryLabels)}
}

// ---------- 企业咨询（多模型战略分析）----------

export const CONSULTING_PROFILE_FIELDS: readonly FieldSpec[] = [
${consultingFields.map((line) => `  ${line},`).join('\n')}
]

export const CONSULTING_FIELD_GROUPS = [
${consultingGroups.map((line) => `  ${line},`).join('\n')}
] as const

export const CONSULTING_FRAMEWORKS = [
${consultingFrameworks.map((line) => `  ${line},`).join('\n')}
] as const

export const CONSULTING_FRAMEWORK_GROUPS = [
${consultingFrameworkGroups.map((line) => `  ${line},`).join('\n')}
] as const

export const CONSULTING_STAGE_LABELS: Readonly<Record<string, string>> = {
${entries(consultingStageLabels)}
}

export const CONSULTING_FRAMEWORK_AXES: Readonly<Record<string, { xLabel: string; yLabel: string }>> = ${literal(matrixAxes)}

export function consultingFrameworkLabel(key: string): string {
  const found = CONSULTING_FRAMEWORKS.find((item) => item.key === key)
  return found ? found.label : key
}
`

const target = join(insightRoot, 'src/contracts.generated.ts')
if (process.argv.includes('--check')) {
  const { readFileSync } = await import('node:fs')
  const current = readFileSync(target, 'utf8')
  if (current !== body) {
    console.error('contracts.generated.ts 与契约不一致：请运行 sync-contracts.mjs')
    process.exit(1)
  }
  console.log('contracts.generated.ts 与契约一致')
} else {
  writeFileSync(target, body)
  console.log(`已生成 ${target}`)
}
