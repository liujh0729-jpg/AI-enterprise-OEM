import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { BUILTIN_EFFECTS, effectById, effectIsActive, normalizeEffectParams, transitionWeights, type TransitionKind } from '../../studio/effects/effects.ts'
import { gradePipeline, type Rgb } from '../../studio/color/grade.ts'
import { textAnimationToDraft, transitionToDraft } from '../../studio/presets/draft-presets.ts'
import { TEXT_ANIMATIONS } from '../../studio/motion/text-animation.ts'
import { easing, EASING_NAMES, interpolate } from '../../studio/motion/easing.ts'
import { normalizeVariables, resolveVariables } from '../../studio/motion/variables.ts'
import { oneOf, text } from './shared.js'

/** 解析变量声明 JSON；非法时返回空数组（不抛错，交给 normalizeVariables 过滤）。 */
export function parseVariableJson(raw: string): unknown {
  if (!raw.trim()) return []
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return []
  }
}

/** 解析 `#rrggbb` 颜色；非法返回黑色。 */
export function parseHex(value: string): Rgb {
  const match = /^#?([0-9a-f]{6})$/iu.exec(value.trim())
  if (!match) return [0, 0, 0]
  const hex = match[1] ?? '000000'
  const channel = (from: number): number => Number.parseInt(hex.slice(from, from + 2), 16) / 255
  return [channel(0), channel(2), channel(4)]
}

/** RGB → `#rrggbb`。 */
export function toHex(color: Rgb): string {
  return '#' + color.map(value => Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, '0')).join('')
}

/**
 * 调色与动效预设：一条输入 → 调色结果、特效参数、转场与文字动效的草稿映射。
 *
 * 熔炼自 OpenReel 的 color / effects / presets / motion / easing：全部纯计算，
 * 输出是可直接喂给 AIPDDCut 草稿或渲染器的参数，不调用外部服务。
 */
async function runColorMotionPreset(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const color = parseHex(text(input.color) || '#808080')
  const hueShift = Number(input.hueShift) || 0
  const saturationScale = Number.isFinite(Number(input.saturationScale)) ? Number(input.saturationScale) : 1
  const lightnessDelta = Number(input.lightnessDelta) || 0
  const lift = Number(input.lift) || 0
  const gamma = Number(input.gamma) || 0
  const gain = Number(input.gain) || 0
  const effectId = text(input.effect)
  const transition = oneOf(input.transition, ['crossfade', 'dip-to-black', 'dip-to-white', 'wipe-left', 'wipe-right', 'slide-up', 'slide-down'] as const, 'crossfade') as TransitionKind
  const textAnimation = oneOf(input.textAnimation, TEXT_ANIMATIONS as unknown as readonly string[], 'fade')

  run.progress(0, 2, '计算调色')
  const graded = gradePipeline(color, {
    hsl: { hueShift, saturationScale, lightnessDelta },
    wheels: { lift: { offset: lift }, gamma: { offset: gamma }, gain: { offset: gain } },
  })
  const definition = effectById(effectId)
  const params = definition ? normalizeEffectParams(definition, { amount: Number(input.effectAmount) }) : {}
  const active = definition ? effectIsActive(definition, params) : false
  // 模板变量：声明 JSON + 每行「id=值」；变量之间可用 controlId 互相引用，求值有深度上限。
  const variableDecls = normalizeVariables(parseVariableJson(text(input.variables)))
  const variableValues = Object.fromEntries(
    text(input.variableValues).split(/[\n,]/u).map(row => row.trim()).filter(Boolean).map((row) => {
      const [id = '', value = ''] = row.split(/[=:]/u)
      return [id.trim(), /^-?\d+(?:\.\d+)?$/u.test(value.trim()) ? Number(value) : value.trim()]
    }),
  )
  const resolvedVariables = resolveVariables(variableDecls, variableValues)
  run.progress(1, 2, '计算动效')
  const curve = easing('ease-in-out')
  const motionSamples = [0, 0.25, 0.5, 0.75, 1].map(t => Math.round(interpolate(0, 100, t, curve)))
  const weightsAtMid = transitionWeights(transition, 0.5)
  const draftTransition = transitionToDraft(transition, Math.max(0.1, Number(input.transitionSec) || 0.5))
  const draftText = textAnimationToDraft(textAnimation, Math.round((Number(input.textAnimationMs) || 400)))
  run.progress(2, 2, '完成')
  return {
    input_color: toHex(color),
    graded_color: toHex(graded),
    hsl: { hueShift, saturationScale, lightnessDelta },
    wheels: { lift, gamma, gain },
    effect: definition ? { id: definition.id, name: definition.name, params, active } : null,
    effect_catalog: BUILTIN_EFFECTS.map(effect => ({ id: effect.id, name: effect.name })),
    transition: { kind: transition, weights_at_mid: weightsAtMid, draft: draftTransition ?? null },
    text_animation: { name: textAnimation, draft: draftText ?? null },
    easing_names: EASING_NAMES,
    variables: { declarations: variableDecls, resolved: resolvedVariables },
    motion_samples: motionSamples,
  }
}

/** 调色与动效预设：色轮/HSL 调色、特效参数、转场与文字动效映射。 */
export const colorMotionPresetExecutor: ToolExecutor = {
  fields: [
    { key: 'color', type: 'text', defaultValue: '#808080', label: { zh: '基色（#rrggbb）', en: 'Base color (#rrggbb)' } },
    { key: 'hueShift', type: 'number', defaultValue: 0, min: -180, max: 180, step: 1, label: { zh: '色相偏移', en: 'Hue shift' } },
    { key: 'saturationScale', type: 'number', defaultValue: 1, min: 0, max: 3, step: 0.05, label: { zh: '饱和度倍数', en: 'Saturation scale' } },
    { key: 'lightnessDelta', type: 'number', defaultValue: 0, min: -1, max: 1, step: 0.01, label: { zh: '明度增减', en: 'Lightness delta' } },
    { key: 'lift', type: 'number', defaultValue: 0, min: -1, max: 1, step: 0.01, label: { zh: '暗部（lift）', en: 'Lift' } },
    { key: 'gamma', type: 'number', defaultValue: 0, min: -1, max: 1, step: 0.01, label: { zh: '中间调（gamma）', en: 'Gamma' } },
    { key: 'gain', type: 'number', defaultValue: 0, min: -1, max: 1, step: 0.01, label: { zh: '高光（gain）', en: 'Gain' } },
    {
      key: 'effect', type: 'select', defaultValue: 'glow', label: { zh: '特效', en: 'Effect' },
      options: BUILTIN_EFFECTS.map(effect => ({ value: effect.id, label: { zh: effect.name, en: effect.id } })),
    },
    { key: 'effectAmount', type: 'number', defaultValue: 0.3, min: -1, max: 40, step: 0.05, label: { zh: '特效强度', en: 'Effect amount' } },
    {
      key: 'transition', type: 'select', defaultValue: 'crossfade', label: { zh: '转场', en: 'Transition' },
      options: ['crossfade', 'dip-to-black', 'dip-to-white', 'wipe-left', 'wipe-right', 'slide-up', 'slide-down'].map(value => ({ value, label: { zh: value, en: value } })),
    },
    { key: 'transitionSec', type: 'number', defaultValue: 0.5, min: 0.1, max: 3, step: 0.1, label: { zh: '转场时长（秒）', en: 'Transition (s)' } },
    {
      key: 'textAnimation', type: 'select', defaultValue: 'fade', label: { zh: '文字动效', en: 'Text animation' },
      options: (TEXT_ANIMATIONS as readonly string[]).map(value => ({ value, label: { zh: value, en: value } })),
    },
    { key: 'textAnimationMs', type: 'number', defaultValue: 400, min: 100, max: 3000, step: 50, label: { zh: '文字动效时长（毫秒）', en: 'Text animation (ms)' } },
    { key: 'variables', type: 'textarea', label: { zh: '模板变量声明（JSON，可选）', en: 'Template variables (JSON, optional)' }, placeholder: { zh: '[{"id":"accent","label":"强调色","type":"color","defaultValue":"#ff6600"},{"id":"speed","type":"number","defaultValue":1,"min":0.2,"max":3}]', en: '[{"id":"speed","type":"number","defaultValue":1,"min":0.2,"max":3}]' }, hint: { zh: '声明 id/标签/类型/默认值/范围；在下方填值后求值。', en: 'Declare id/label/type/default/range, then fill values below.' } },
    { key: 'variableValues', type: 'textarea', label: { zh: '变量取值（每行 id=值）', en: 'Variable values (id=value per line)' }, placeholder: { zh: 'speed=1.5；accent=#ffcc00', en: 'speed=1.5; accent=#ffcc00' } },
  ],
  run: runColorMotionPreset,
}
