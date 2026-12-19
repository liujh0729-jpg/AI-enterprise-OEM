/**
 * 邮箱工具：把 AI 邮箱面板的全部动作暴露给 Agent。
 *
 * 动作集合由 {@link MailEngine.handle} 的分派表决定（与面板同源，不另抄一份
 * 枚举，避免漂移）：accounts / records / drafts / compose / send-draft / search /
 * message / folders / mark / archive / delete-message / tasks / rules / templates /
 * contacts 等。发送、删除、改账号属于敏感动作，需用户已明确授权。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { MailEngine } from './mail-engine.ts'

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

/**
 * 生成邮箱工具集。
 * @param engine - 邮箱引擎（由生态入口创建）。
 * @returns 工具定义列表。
 */
export function mailTools (engine: MailEngine): ToolDefinition[] {
  return [defineMailboxTool(engine)]
}

/**
 * 生成 mailbox 工具定义：Agent 工具面与 MCP Hub 共用同一个定义，避免两处漂移。
 * @param engine - 邮箱引擎。
 * @returns 单个 mailbox 工具定义。
 */
export function defineMailboxTool (engine: MailEngine): ToolDefinition {
  return defineTool({
      name: 'mailbox',
      description: 'Read or act in the AI mailbox; every action name and payload matches the AI mailbox panel, so call accounts first to discover account ids and folders. Common reads: accounts, records{id,page,pageSize}, drafts{id}, sent{id}, folders{id}, threads{id}, search{id,query}, message{key}, labels, tasks{id}, rules{id}, templates, contacts. Common writes: compose{id,...}, send-draft{id}, mark{keys,flag}, archive{keys}, delete-message{keys}, tag{id,key,label,on}, add-task{id,key,title,dueAt}, save-rule{...}. Sending, deleting or changing accounts is irreversible and needs the user\'s explicit authorization for that exact action; results are bounded page data, never credentials. 中文：读写 AI 邮箱，动作名与参数与 AI 邮箱面板一致，先 call accounts 发现账号 id 与文件夹。常用读：accounts、records{id,page,pageSize}、drafts{id}、sent{id}、folders{id}、threads{id}、search{id,query}、message{key}、labels、tasks{id}、rules{id}、templates、contacts；常用写：compose{id,...}、send-draft{id}、mark{keys,flag}、archive{keys}、delete-message{keys}、tag{id,key,label,on}、add-task{id,key,title,dueAt}、save-rule{...}。发送、删除、改账号不可逆，必须已有用户对该动作的明确授权；结果是有界页面数据，不含凭据。',
      parameters: {
        action: { type: 'string' as const, required: true, description: '面板动作名（与 AI 邮箱面板一致），例如 accounts / records / drafts / compose / send-draft / search / message / folders / mark / archive / delete-message / labels / tasks / rules / templates / contacts。' },
        payloadJson: { type: 'string' as const, description: '动作参数的 JSON 对象（可选），例如 {"id":"acc_1","page":1}。' },
      },
      output,
      timeoutMs: 180_000,
      execute: async (args: Record<string, unknown>) => {
        const action = typeof args.action === 'string' ? args.action.trim() : ''
        if (!action) throw new Error('action 必填')
        let payload: Record<string, unknown> = {}
        if (typeof args.payloadJson === 'string' && args.payloadJson.trim()) {
          let parsed: unknown
          try { parsed = JSON.parse(args.payloadJson) } catch { throw new Error('payloadJson 不是合法 JSON') }
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('payloadJson 必须是 JSON 对象')
          payload = parsed as Record<string, unknown>
        }
        try {
          return bounded(await engine.handle(action, payload))
        } catch (error) {
          throw new Error(error instanceof Error ? error.message : String(error))
        }
      },
  })
}

/** ctx.mcpManager 的最小面（宿主提供，未安装时缺省）。 */
export interface MailMcpManagerLike {
  register?: (name: string, entry: unknown) => () => void
}

/**
 * 把 mailbox 工具注册进宿主 MCP Hub，供其它 MCP 客户端调用。
 * 同名 server 已存在时跳过；返回注销函数。
 * @param manager - 宿主 MCP Hub。
 * @param engine - 邮箱引擎。
 * @returns 注销函数；宿主没有 MCP Hub 时返回 undefined。
 */
export function registerMailMcpServer (manager: MailMcpManagerLike | undefined, engine: MailEngine): (() => void) | undefined {
  if (!manager || typeof manager.register !== 'function') return undefined
  const tool = defineMailboxTool(engine)
  try {
    return manager.register('awbotdsh-mail', {
      tools: [{
        name: tool.name,
        description: tool.description,
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', description: '面板动作名，例如 accounts / threads / message / compose / send-draft / mark / archive / delete-message' },
            payloadJson: { type: 'string', description: '动作参数的 JSON 对象（可选）' },
          },
          required: ['action'],
        },
        handler: async (args: Record<string, unknown>) => {
          const action = typeof args.action === 'string' ? args.action.trim() : ''
          if (!action) throw new Error('action 必填')
          let payload: Record<string, unknown> = {}
          if (typeof args.payloadJson === 'string' && args.payloadJson.trim()) {
            const parsed: unknown = JSON.parse(args.payloadJson)
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('payloadJson 必须是 JSON 对象')
            payload = parsed as Record<string, unknown>
          }
          return await engine.handle(action, payload)
        },
      }],
    })
  } catch {
    // 同名 server 已存在：保留既有注册。
    return undefined
  }
}
