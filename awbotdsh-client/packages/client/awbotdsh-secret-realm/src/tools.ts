/**
 * 掌界灵工具：让 DSH 主 Agent 能查询洞府、推进灵历与发起探索。
 * 有后果的动作仍由玩家在面板确认；工具只返回结构化状态。
 * @module @aipdd/dsh-awbotdsh-secret-realm/tools
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { RealmError, type RealmService } from './service.ts'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

async function guarded(run: () => Promise<unknown>): Promise<string> {
  try {
    return json(await run())
  } catch (error) {
    if (error instanceof RealmError) return json({ ok: false, code: error.code, message: error.message })
    return json({ ok: false, code: 'REALM_FAILED', message: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * 构建游戏工具。
 * @param service - 秘境奇遇服务。
 * @returns 可注册的工具定义。
 */
export function realmTools(service: RealmService): ToolDefinition[] {
  return [
    defineTool({
      name: 'awbotdsh_realm_status',
      description: 'Read the local secret-realm profile: dependency state, player, spirit, calendar day, characters, and the latest expedition. 中文：查询秘境奇遇本地状态，包括生态依赖、守界人、灵息、灵历、灵契者与最近一次探索。',
      parameters: {},
      output,
      execute: () => guarded(() => service.status()),
    }),
    defineTool({
      name: 'awbotdsh_realm_next_day',
      description: 'Close the current day and advance the local spirit calendar. 中文：闭关结束当前灵历日，恢复灵息并生成当日回顾。',
      parameters: {},
      output,
      execute: () => guarded(() => service.nextDay()),
    }),
    defineTool({
      name: 'awbotdsh_realm_start_expedition',
      description: 'Start a deterministic local expedition when spirit remains. 中文：在灵息足够时生成一局本地秘境探索；结果由本地规则判定，模型只负责叙述。',
      parameters: {},
      output,
      execute: () => guarded(() => service.startExpedition()),
    }),
    defineTool({
      name: 'awbotdsh_realm_choose',
      description: 'Choose a path in an active expedition. 中文：在当前探索中选择一条路径；可指定协助的灵契者。',
      parameters: {
        expeditionId: { type: 'string' as const, required: true, description: '探索 id' },
        choiceId: { type: 'string' as const, required: true, description: '选项 id' },
        characterId: { type: 'string' as const, description: '协助的灵契者 id，可省略' },
      },
      output,
      execute: args => guarded(() => service.choose(args.expeditionId, args.choiceId, args.characterId)),
    }),
  ]
}
