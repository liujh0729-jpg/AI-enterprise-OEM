/**
 * 会议工具：把会议域的全部主持人动作暴露给 Agent。
 *
 * 动作集合与面板/路由一致（state / identity / create / invite / revoke /
 * join-self / kick / end），执行复用 {@link meetingAction}，不复制业务逻辑；
 * 邀请码、会话令牌等敏感值只由服务返回，工具不额外读取。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { meetingAction } from './routes.ts'
import type { MeetingService } from './service.ts'

/** 有界、转义的 JSON 文本：工具结果进入对话记录与 /mcp 响应。 */
function bounded (value: unknown, max = 24_000): string {
  return JSON.stringify(value)
    .replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
    .slice(0, max)
}

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

const ACTIONS = ['state', 'identity', 'create', 'invite', 'revoke', 'join-self', 'kick', 'end', 'resolve'] as const

/**
 * 生成会议工具集。
 * @param service - 会议域服务（由生态入口创建）。
 * @returns 工具定义列表。
 */
export function meetingTools (service: MeetingService): ToolDefinition[] {
  return [
    defineTool({
      name: 'meeting_admin',
      description: 'Inspect or run this machine\'s invited-only meeting room. Use it when the user asks to create, invite into, join, manage or end a meeting. Actions: state and identity are read-only; create needs type (and optional title / iceServersJson / ttlSec) and opens the room; invite returns a one-time invite link; revoke takes inviteId; join-self takes the host display name; kick takes peerId; end closes the meeting; resolve takes meetingId and code and returns the host address published on the P2P network, so a guest does not fill it by hand. Creating or joining requires the local P2P node identity, and a refused action returns a readable MeetingError. 中文：查看或操作本机邀请制会议室，用户要求创建/邀请/加入/管理/结束会议时使用。动作：state、identity 只读；create 需要 type（可带 title / iceServersJson / ttlSec）并开启会议；invite 返回一次性邀请链接；revoke 需要 inviteId；join-self 传主机显示名；kick 传 peerId；end 结束会议；resolve 传 meetingId 与 code，返回 P2P 网络上发布的主持人地址，受邀者无需手填。创建/加入依赖本机 P2P 节点身份，被拒绝时返回可读的 MeetingError。',
      parameters: {
        action: { type: 'string' as const, enum: [...ACTIONS], required: true, description: '要执行的动作。' },
        type: { type: 'string' as const, description: 'create：会议类型。' },
        title: { type: 'string' as const, description: 'create：会议标题。' },
        iceServersJson: { type: 'string' as const, description: 'create：ICE 服务器数组 JSON（可选）。' },
        ttlSec: { type: 'number' as const, description: 'create：会议有效期秒数（可选，10 分钟 .. 24 小时）。' },
        meetingId: { type: 'string' as const, description: 'resolve：会议号。' },
        code: { type: 'string' as const, description: 'resolve：邀请码。' },
        inviteId: { type: 'string' as const, description: 'revoke：邀请 id。' },
        name: { type: 'string' as const, description: 'join-self：显示名。' },
        peerId: { type: 'string' as const, description: 'kick：成员 peer id。' },
      },
      output,
      timeoutMs: 60_000,
      execute: async (args: Record<string, unknown>) => {
        const action = typeof args.action === 'string' ? args.action : ''
        if (!(ACTIONS as readonly string[]).includes(action)) throw new Error(`未知 action：${action}`)
        const body: Record<string, unknown> = { ...args }
        if (typeof args.iceServersJson === 'string' && args.iceServersJson.trim()) {
          try { body.iceServers = JSON.parse(args.iceServersJson) } catch { throw new Error('iceServersJson 不是合法 JSON') }
        }
        const readOnly = action === 'state' || action === 'identity'
        try {
          return bounded(await Promise.resolve(meetingAction(service, readOnly ? 'GET' : 'POST', action, body)))
        } catch (error) {
          throw new Error(error instanceof Error ? error.message : String(error))
        }
      },
    }),
  ]
}
