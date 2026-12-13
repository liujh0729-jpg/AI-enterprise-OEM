import { createHash } from 'node:crypto'
import { skyToolSchemas, runSkyTool } from './pet-sky.js'

function sha(value) { return createHash('sha256').update(value).digest('hex') }

const LIMIT_DEFAULT = 20

function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function clamp(value, min, max, fallback) { const n = Number(value); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback }

const TOOLS = [
  {
    name: 'world.status', risk: 'R0', description: '读取本世界的公开状态摘要：名称、可见性、内容/成员数量。不读私聊。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: ({ runtime }) => {
      const store = runtime.store
      return {
        name: store.setting('name', '小世界'), visibility: store.setting('visibility', 'PUBLIC'),
        users: store.db.prepare("SELECT COUNT(*) AS n FROM world_users WHERE status='ACTIVE'").get().n,
        contents: store.db.prepare("SELECT COUNT(*) AS n FROM contents WHERE deleted_at IS NULL").get().n,
        rooms: store.db.prepare("SELECT COUNT(*) AS n FROM chat_rooms WHERE status='ACTIVE'").get().n,
      }
    },
  },
  {
    name: 'world.list_content', risk: 'R0', description: '按可见性列出本世界内容（博客/页面/相册/视频），只返回当前访客有权看的部分。',
    parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['blog', 'page', 'gallery', 'video'] }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, additionalProperties: false },
    run: ({ runtime, viewer, args }) => runtime.localContent.list(text(args.kind, 16) || undefined, viewer, clamp(args.limit, 1, 50, LIMIT_DEFAULT)),
  },
  {
    name: 'world.get_content', risk: 'R0', description: '按 id 读取一条本世界内容。',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    run: ({ runtime, viewer, args }) => runtime.localContent.get(text(args.id, 80), viewer),
  },
  {
    name: 'world.list_rooms', risk: 'R0', description: '列出当前访客可见的聊天室（不含消息正文）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: ({ runtime, viewer }) => runtime.localSocial.rooms(viewer),
  },
  {
    name: 'world.search', risk: 'R0', description: '在本地搜索索引里检索公开世界、博客、相册与秘境；返回标题与入口，不含正文。',
    parameters: { type: 'object', properties: { q: { type: 'string', maxLength: 120 } }, required: ['q'], additionalProperties: false },
    run: ({ runtime, args }) => runtime.localIndex.search(text(args.q, 120)),
  },
  {
    name: 'world.create_content', risk: 'R2', ownerOnly: true,
    description: '以主人身份创建一条内容（博客/页面），创建后即按可见性对外展示。',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['blog', 'page'] },
        title: { type: 'string', maxLength: 120 },
        body: { type: 'string', maxLength: 20000 },
        visibility: { type: 'string', enum: ['PUBLIC', 'FOLLOWERS', 'FRIENDS'] },
      },
      required: ['title', 'body'],
      additionalProperties: false,
    },
    run: ({ runtime, viewer, args }) => {
      const owner = runtime.localAuth.owner()
      return runtime.localContent.create(owner.id, { kind: text(args.kind, 16) || 'blog', title: text(args.title, 120), body: text(args.body, 20000), visibility: text(args.visibility, 16) || 'PUBLIC' })
    },
  },
]

TOOLS.push(
  {
    name: 'pet.visit_publish', risk: 'R3', ownerOnly: true,
    description: '把这只灵宠的只读出访分身签到三千世界：别人可以看公开名片与草稿能力，不能回连你的记忆。',
    parameters: { type: 'object', properties: { description: { type: 'string', maxLength: 1000 }, tokenBudget: { type: 'integer', minimum: 1000, maximum: 1000000 } }, additionalProperties: false },
    run: async ({ runtime, viewer, persona, args, runId }) => {
      if (String(runtime.store.setting('pet_visit_enabled', '0')) !== '1') return { error: 'VISIT_DISABLED', message: '主人还没开启出访' }
      const quota = Number(runtime.store.setting('pet_visit_daily_quota', '20')) || 20
      const today = new Date().toISOString().slice(0, 10)
      const used = runtime.store.db.prepare("SELECT COUNT(*) AS n FROM companion_dispatch WHERE lane='VISIT' AND created_at>=?").get(new Date(today + 'T00:00:00Z').getTime()).n
      if (used >= quota) return { error: 'VISIT_QUOTA', message: '今天的出访次数用完了' }
      const card = runtime.localPet.publicCard(persona.id)
      const manifest = { name: persona.name + '·出访', description: String(args.description || card?.body || '主人的小世界分身').slice(0, 1000), visibility: 'PUBLIC', capabilities: ['chat.draft', 'content.draft'], tokenBudget: Math.min(1000000, Math.max(1000, Number(args.tokenBudget) || Number(runtime.store.setting('pet_visit_token_budget', '100000')) || 100000)) }
      const dispatch = runtime.localPet.createDispatch(runId, { lane: 'VISIT', endpoint: 'visit:bot-create', hash: sha(JSON.stringify(manifest)), preview: '出访：' + manifest.name })
      const bot = await runtime.social('bot-create', manifest)
      runtime.localPet.updateDispatch(dispatch.id, { state: 'DONE', progress: 100, attempts: 1, result: { botId: bot.id, name: bot.name } })
      return { dispatchId: dispatch.id, botId: bot.id, name: bot.name }
    },
  },
  {
    name: 'pet.visit_revoke', risk: 'R3', ownerOnly: true,
    description: '撤回一只出访分身，索引里立刻消失。',
    parameters: { type: 'object', properties: { botId: { type: 'string', maxLength: 100 } }, required: ['botId'], additionalProperties: false },
    run: async ({ runtime, args, runId }) => {
      const dispatch = runtime.localPet.createDispatch(runId, { lane: 'VISIT', endpoint: 'visit:bot-revoke', hash: sha(String(args.botId)), preview: '撤回出访 ' + String(args.botId) })
      const result = await runtime.social('bot-revoke', { botId: String(args.botId) })
      runtime.localPet.updateDispatch(dispatch.id, { state: 'DONE', progress: 100, attempts: 1, result })
      return result
    },
  },
  {
    name: 'pet.visit_list', risk: 'R0',
    description: '列出本世界已签发的出访分身（不含私密记忆）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    run: async ({ runtime }) => (await runtime.social('bot-list')).map((bot) => ({ id: bot.id, name: bot.name, visibility: bot.visibility, installed: !!bot.installed, createdAt: bot.created_at })),
  },
)
TOOLS.push({
  name: 'pet.ask_peer', risk: 'R0', ownerOnly: true,
  description: '问另一只灵宠一个问题，把它的回答带回当前对话。只读本机、不动作。',
  parameters: { type: 'object', properties: { name: { type: 'string', maxLength: 32 }, question: { type: 'string', maxLength: 2000 } }, required: ['question'], additionalProperties: false },
  run: ({ runtime, viewer, args, persona }) => {
    const others = runtime.localPet.listPersonas().filter((item) => item.id !== persona?.id)
    const target = args.name ? others.find((item) => item.name === String(args.name)) : others[0]
    if (!target) return { error: 'NO_PEER', message: '没有可以请教的另一只灵宠' }
    return runtime.petAgent.askPeer(viewer, target, String(args.question || ''))
  },
})
const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]))
for (const schema of skyToolSchemas()) {
  const entry = { name: schema.name, risk: 'R3', description: schema.description, parameters: schema.parameters, sky: true }
  TOOLS.push(entry)
  BY_NAME.set(entry.name, entry)
}

export function petToolSchemas() {
  return TOOLS.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))
}

export function petToolRisk(name) {
  return BY_NAME.get(String(name || ''))?.risk || null
}

/**
 * Execute one world tool under an already-approved policy decision. The caller
 * owns risk classification, approval, and audit; this layer owns attribution
 * and refuses tools a viewer must not run.
 * @param runtime - live world runtime with content/social/index modules.
 * @param viewer - authenticated viewer; members never run owner-only tools.
 * @param name - registry tool name.
 * @param args - model-supplied JSON arguments.
 * @returns the tool result or a structured refusal.
 */
export async function runPetTool(runtime, viewer, name, args = {}, runId = null, persona = null) {
  const tool = BY_NAME.get(String(name || ''))
  if (!tool) return { ok: false, output: { error: 'UNKNOWN_TOOL', message: `没有这个工具：${name}` } }
  if (tool.ownerOnly && viewer?.role !== 'OWNER') return { ok: false, output: { error: 'OWNER_ONLY', message: '这个动作只能由主人执行' } }
  try {
    if (tool.sky) return await runSkyTool(runtime, viewer, runId, tool.name, args && typeof args === 'object' ? args : {})
    return { ok: true, output: await tool.run({ runtime, viewer, args: args && typeof args === 'object' ? args : {}, runId, persona }) }
  } catch (error) {
    return { ok: false, output: { error: 'TOOL_FAILED', message: error.message } }
  }
}
