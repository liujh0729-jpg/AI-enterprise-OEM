/**
 * 「小世界」面板（社交 / 我的世界 / 私域直播 / 供需）的字典键。
 *
 * 这些面板来自小世界旧包，取文案的写法保持不变；并入本插件后所有键统一加
 * `world.` 前缀写在 `src/client/locales.ts`，既不改动既有键值，也不与小世界
 * 旧包或本插件其它面板的键冲突。这里做一次集中映射，面板内部仍用短键。
 */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS, type InsightKey } from '../locales.ts'

/** 本插件字典里带 `world.` 前缀的键。 */
export type WorldKey = Extract<InsightKey, `world.${string}`>

/** 面板内部使用的短键：去掉 `world.` 前缀后的部分。 */
export type WorldMessageKey = WorldKey extends `world.${infer Message}` ? Message : never

export type WorldTranslate = (key: WorldMessageKey) => string

/** 把宿主注入的 `t` 收窄成世界面板的短键翻译器。 */
export function worldTranslate(t: TranslateNS<typeof NS>): WorldTranslate {
  return key => t(`world.${key}`)
}
