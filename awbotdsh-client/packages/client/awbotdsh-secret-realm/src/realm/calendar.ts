/**
 * 灵历与灵息：纯函数，不依赖网络与模型，保证同一天在不同节点得到相同天象。
 * @module @aipdd/dsh-awbotdsh-secret-realm/realm/calendar
 */

export const DAY_MS = 24 * 60 * 60 * 1000
export const EPOCH_MS = Date.UTC(2026, 0, 1)
export const DAYS_PER_YEAR = 112
export const SEASONS = ['春', '夏', '秋', '冬'] as const
export const PHASES = ['晨', '午', '暮', '夜'] as const
export const WEATHERS = ['晴', '雨', '雾', '雪', '灵潮'] as const
export const OMENS = ['宜探索', '宜会友', '宜炼器', '宜闭关', '诸事平常'] as const

/** 当前灵历日序号，从 1 开始。 */
export function dayNumber(now: number = Date.now()): number {
  return Math.max(1, Math.floor((now - EPOCH_MS) / DAY_MS) + 1)
}

/** 季节：4 季 × 28 天。 */
export function seasonOf(day: number): string {
  const index = Math.floor(((Math.max(1, day) - 1) % DAYS_PER_YEAR) / 28)
  return SEASONS[index] ?? SEASONS[0]
}

/** 一天内的时辰：按已消耗灵息推进。 */
export function phaseOf(actionsUsed: number): string {
  const index = Math.min(PHASES.length - 1, Math.max(0, Math.floor(actionsUsed)))
  return PHASES[index] ?? PHASES[0]
}

/** 每日灵息：周末 4 点，其余 3 点。 */
export function dailyEnergy(day: number): number {
  const weekday = (Math.max(1, day) - 1) % 7
  return weekday >= 5 ? 4 : 3
}

/** FNV-1a 32 位哈希：跨节点稳定的确定性来源。 */
export function hashText(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export interface DaySky {
  weather: string
  omen: string
  seed: number
}

/** 同一天、同一洞府种子得到同一份天象。 */
export function skyOf(day: number, realmSeed = 0): DaySky {
  const seed = hashText(`sky:${realmSeed}:${day}`)
  return {
    weather: WEATHERS[seed % WEATHERS.length] ?? WEATHERS[0],
    omen: OMENS[Math.floor(seed / WEATHERS.length) % OMENS.length] ?? OMENS[0],
    seed,
  }
}

/** 当日回顾的确定性文案；有模型时由叙述层覆盖。 */
export function dayRecap(day: number, sky: DaySky, actionsUsed: number): string {
  return `灵历第 ${day} 日，${seasonOf(day)}季，${sky.weather}，${sky.omen}。今日共耗 ${actionsUsed} 点灵息。`
}
