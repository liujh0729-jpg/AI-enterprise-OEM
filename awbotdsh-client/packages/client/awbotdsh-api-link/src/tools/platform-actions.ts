/**
 * 平台接入的 Agent 工具面：账号绑定、消息中心、建议反馈、AIPDD Key、
 * 数字资产、手机直连与模型渠道。
 *
 * 工具按 `action` 枚举分发，方法直接取自各域已有的实现：
 *  - `awbotdsh_account` → `LinkStore`（account/facade.ts，与 /api/platform/link 路由同源）；
 *  - `awbotdsh_message` → `inbox/messages.ts`（聚合快照与已读回写）；
 *  - `awbotdsh_feedback` → `LinkStore.suggest`（inbox/feedback.ts）；
 *  - `awbotdsh_key` → `keys/aipdd-key.ts`（状态、保存、验真、清除、余额）；
 *  - `awbotdsh_asset` → `AssetsService`（assets/service.ts，与 assets/* 路由同源）；
 *  - `awbotdsh_phone` → `DirectLink`（mobile/direct-link.ts）与 `acceptHostClaim`（account/claim.ts）；
 *  - `awbotdsh_model_channel` → `LinkStore.syncModelChannels/modelSyncStatus/clearModelChannels`（models/channels.ts）。
 *
 * 所有输出都是有界纯文本 JSON；Key 只以掩码出现，参数里的 Key 在回显前也会被抹掉。
 * 改状态的动作（登录、绑定、解绑、发送、删除、保存/清除 Key、上传、清空渠道）只应在用户明确授权后执行。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { acceptHostClaim } from '../account/claim.ts'
import type { LinkStore } from '../account/facade.ts'
import type { AssetsService } from '../assets/service.ts'
import { strOf } from '../core/json.ts'
import { markAllMessagesRead, markMessageRead, readMessageCenter } from '../inbox/messages.ts'
import { awcoinBalance, clearKey, describeKey, saveKey, testKey } from '../keys/aipdd-key.ts'
import type { DirectLink } from '../mobile/direct-link.ts'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** 单次输出上限：工具结果要进上下文，长列表或长消息不能整段回传。 */
const MAX_OUTPUT = 24_000

/** 有界纯文本：转义 HTML 尖括号（避免结果被当成标记），再按字符截断。 */
function bounded (value: unknown): string {
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    text = JSON.stringify(String(value))
  }
  return text
    .replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
    .slice(0, MAX_OUTPUT)
}

/** 失败也按同一格式返回，Agent 能读到可操作的错误而不是一个空结果。 */
function failure (action: string, error: unknown): string {
  const message = error instanceof Error ? error.message : strOf(error) || String(error)
  return bounded({ ok: false, action, error: message })
}

/** 把已知的敏感值（如本次传入的 Key）从回显文本里抹掉，只留位置提示。 */
function redact (text: string, secrets: readonly string[]): string {
  let result = text
  for (const secret of secrets) {
    const value = secret.trim()
    if (value.length >= 8) result = result.split(value).join('****')
  }
  return result
}

/** 账号动作分发：与 routes/account.ts 使用同一组 LinkStore 方法。 */
async function runAccount (store: LinkStore, args: Record<string, unknown>): Promise<unknown> {
  const action = strOf(args.action) || 'status'
  switch (action) {
    case 'status': return store.status()
    case 'claim': return store.claim(args.baseUrl, args.code)
    case 'switch': return store.switchServer(args.baseUrl)
    case 'unbind': return store.unbind()
    case 'logout': return store.logout()
    case 'qr': return store.createQr()
    case 'phones': return store.phones()
    case 'phone_send': return store.sendPhone(args.hostId, args.text)
    case 'phone_delete': return store.deletePhone(args.hostId)
    default: throw new Error(`不支持的 action：${action}（可用：status|claim|switch|unbind|logout|qr|phones|phone_send|phone_delete）`)
  }
}

/** 消息中心动作分发：list 读快照，read/read_all 回写已读。 */
async function runMessage (ctx: Context, args: Record<string, unknown>): Promise<unknown> {
  const action = strOf(args.action) || 'list'
  if (action === 'list') return readMessageCenter(ctx)
  if (action === 'read_all') return { ok: true, ...await markAllMessagesRead(ctx) }
  if (action === 'read') {
    const id = strOf(args.id).trim()
    if (!id) throw new Error('read 需要 id：先用 action=list 取消息编号（platform: / aiworkin: / aipdd: 前缀）')
    await markMessageRead(ctx, id)
    return { ok: true, id, read: true }
  }
  throw new Error(`不支持的 action：${action}（可用：list|read|read_all）`)
}

/** AIPDD Key 动作分发：返回值永远是掩码/状态/余额，不是明文。 */
async function runKey (ctx: Context, args: Record<string, unknown>): Promise<unknown> {
  const action = strOf(args.action) || 'status'
  switch (action) {
    case 'status': return describeKey(ctx)
    case 'save': {
      const key = strOf(args.key).trim()
      if (!key) throw new Error('save 需要 key：请让用户提供完整的 AIPDD API Key')
      return saveKey(ctx, key)
    }
    case 'test': return testKey(ctx)
    case 'clear': return clearKey(ctx)
    case 'balance': return awcoinBalance(ctx)
    default: throw new Error(`不支持的 action：${action}（可用：status|save|test|clear|balance）`)
  }
}

/** 工具可选依赖：服务不在场时保持注册，只在调用时给出可操作错误。 */
export interface PlatformActionDeps {
  assets?: AssetsService | undefined
  directLink?: DirectLink | undefined
}

/** 数字资产动作分发：与 routes/assets.ts 使用同一组 AssetsService 方法。 */
async function runAsset (assets: AssetsService | undefined, args: Record<string, unknown>): Promise<unknown> {
  const action = strOf(args.action) || 'status'
  if (!assets) throw new Error('数字资产服务未就绪：当前装配没有配置数字资产，请先启用对应插件')
  switch (action) {
    case 'status': return assets.status()
    case 'local': return { items: await assets.listLocal() }
    case 'cloud': {
      const query: { source?: unknown; type?: string; keyword?: string } = { source: args.source }
      if (strOf(args.type)) query.type = strOf(args.type)
      if (strOf(args.keyword)) query.keyword = strOf(args.keyword)
      return assets.listCloud(query)
    }
    case 'upload': return assets.upload({ path: strOf(args.path) }, args.target)
    case 'share': return assets.share({ source: args.source, id: args.id, key: args.key })
    case 'delete': return assets.deleteCloud({ source: args.source, id: args.id, key: args.key })
    case 'read': return assets.readLocal({ path: strOf(args.path) })
    case 'p2p_search': return assets.searchP2P(args.keyword)
    case 'p2p_download': return assets.downloadP2P({ fileSha256: args.fileSha256 })
    default: throw new Error(`不支持的 action：${action}（可用：status|local|cloud|upload|share|delete|read|p2p_search|p2p_download）`)
  }
}

/**
 * 手机直连动作分发：与 routes/mobile.ts 的 direct-* 动作同源。
 * 待确认票据只回脱敏视图，绑定码永不出现在结果里。
 */
async function runPhone (store: LinkStore, direct: DirectLink | undefined, args: Record<string, unknown>): Promise<unknown> {
  const action = strOf(args.action) || 'peers'
  if (!direct) throw new Error('手机直连服务未就绪：当前装配没有启动直连通道')
  switch (action) {
    case 'code': {
      const issued = await direct.code()
      return { code: issued.code, expiresAt: issued.expiresAt, endpoints: issued.payload.host.endpoint }
    }
    case 'peers': return { list: direct.list() }
    case 'revoke': return { revoked: await direct.revoke(strOf(args.id)) }
    case 'send': return direct.enqueue(strOf(args.id), strOf(args.text))
    case 'messages': return { list: direct.messages(strOf(args.id)) }
    case 'claims': return { list: direct.listClaims() }
    case 'claim_accept': return acceptHostClaim(direct, store, strOf(args.id))
    case 'claim_reject': return { dropped: direct.dropClaim(strOf(args.id)) }
    default: throw new Error(`不支持的 action：${action}（可用：code|peers|revoke|send|messages|claims|claim_accept|claim_reject）`)
  }
}

/** 模型渠道动作分发：同步/状态/分类默认/清空，均来自 ModelChannelSync。 */
async function runModelChannel (store: LinkStore, args: Record<string, unknown>): Promise<unknown> {
  const action = strOf(args.action) || 'status'
  switch (action) {
    case 'sync': return maskedModelStatus(await store.syncModelChannels(args.force === true))
    case 'status': return maskedModelStatus(store.modelSyncStatus())
    case 'defaults': return { defaults: store.modelSyncStatus().defaults }
    case 'clear': await store.clearModelChannels(); return { ok: true, cleared: true }
    default: throw new Error(`不支持的 action：${action}（可用：sync|status|defaults|clear）`)
  }
}

/** 模型同步状态的对外视图：渠道内部键不进入模型可见结果。 */
function maskedModelStatus (status: ReturnType<LinkStore['modelSyncStatus']>): Record<string, unknown> {
  return {
    paired: status.paired,
    syncedAt: status.syncedAt,
    error: status.error,
    platformComputeOnly: status.platformComputeOnly,
    providers: status.providers.map(row => ({ id: row.id, name: row.name, models: row.models })),
    defaults: status.defaults,
  }
}

/**
 * 平台接入工具组。
 * @param ctx - Host context：消息中心与 Key 工具从这里取 credentials。
 * @param store - 已装配的 LinkStore（与平台路由同一实例）。
 * @param deps - 可选的数字资产服务与手机直连通道；缺省时对应工具仍注册，但调用会返回可操作错误。
 * @returns 工具定义列表，供 `ctx.tools.register` 注册。
 */
export function platformActionTools (ctx: Context, store: LinkStore, deps: PlatformActionDeps = {}): ToolDefinition[] {
  return [
    defineTool({
      name: 'awbotdsh_account',
      description: 'Inspect or change the AWBotDSH platform account and device binding: status (read-only binding view), claim a pairing code, switch to an archived server profile, create a phone pairing QR code, list paired phones, send a message to one phone, delete one phone row, or unbind/log out this desktop. Use it when the user asks about their platform account, login state, pairing, or paired phones. Only status, phones and qr are harmless reads; claim, switch, unbind, logout, phone_send and phone_delete change state or reach other devices, so run them only after the user explicitly authorized that exact action. Device binding is pairing-code only. Example: {"action":"status"} or {"action":"claim","baseUrl":"https://platform.example.com","code":"ABCD-1234"}. 中文：查看或修改 AWBotDSH 平台账号与设备绑定：status 查看当前绑定；claim 兑换绑定码；switch 切换已保存的服务器档案；qr 生成手机配对二维码；phones 列出已配对手机；phone_send 向指定手机发消息；phone_delete 删除手机记录；unbind/logout 解除本机绑定并退出。用户问账号、登录状态、配对或手机时使用。设备绑定只支持绑定码。status/phones/qr 是安全读取；claim、switch、unbind、logout、phone_send、phone_delete 会改状态或触达其它设备，必须先在用户明确授权该动作后执行。示例：{"action":"status"}、{"action":"phones"}、{"action":"phone_send","hostId":"12","text":"打开设置页"}。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['status', 'claim', 'switch', 'unbind', 'logout', 'qr', 'phones', 'phone_send', 'phone_delete'], description: '必填。动作：status=查看绑定；claim=绑定码配对；switch=切换服务器档案；unbind/logout=解除绑定；qr=手机配对二维码；phones=手机列表；phone_send/phone_delete=对指定手机发送/删除。' },
        baseUrl: { type: 'string' as const, description: '平台地址（http/https），claim/switch 使用；省略时由平台方法按当前档案判断。' },
        code: { type: 'string' as const, description: '绑定码（XXXX-XXXX），仅 claim 使用。' },
        hostId: { type: 'string' as const, description: '手机设备编号，phone_send/phone_delete 必填；先用 action=phones 取 id。' },
        text: { type: 'string' as const, description: '发给手机的消息正文，仅 phone_send 使用。' },
      },
      output,
      timeoutMs: 120_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action) || 'status'
        try {
          return bounded(await runAccount(store, args))
        } catch (error) {
          return failure(action, error)
        }
      },
    }),
    defineTool({
      name: 'awbotdsh_message',
      description: 'Read the global message bell of AWBotDSH (platform notifications plus the AIPDD message center) and mark messages read. action=list returns the bounded snapshot with unified ids (platform: / aiworkin: / aipdd: prefixes), unread count and per-source state; action=read marks one message read and needs one of those ids; action=read_all marks both sources best-effort. Use it when the user asks what messages arrived, wants one opened/acknowledged, or wants the bell cleared. Example: {"action":"list"} or {"action":"read","id":"platform:7"}. 中文：读取 AWBotDSH 的全局消息铃铛（平台站内通知 + AIPDD 消息中心）并标记已读。list 返回有界快照（统一编号带 platform:/aiworkin:/aipdd: 前缀、未读数、各来源状态）；read 标记单条已读，需要 id；read_all 尽力把两个来源全部标为已读。用户问收到什么消息、要看/处理某条、或要清空铃铛时使用。示例：{"action":"list"}、{"action":"read","id":"aipdd:90"}、{"action":"read_all"}。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['list', 'read', 'read_all'], description: '必填。list=读取消息快照；read=标记单条已读；read_all=全部已读。' },
        id: { type: 'string' as const, description: '统一消息编号，read 必填：取自 list 的 items[].id（platform: / aiworkin: / aipdd: 前缀）。' },
      },
      output,
      timeoutMs: 60_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action) || 'list'
        try {
          return bounded(await runMessage(ctx, args))
        } catch (error) {
          return failure(action, error)
        }
      },
    }),
    defineTool({
      name: 'awbotdsh_feedback',
      description: 'Submit one suggestion or feedback about AWBotDSH to the platform service desk, where an AI desk picks it up. module names the feature area (for example "browser", "media", "settings") and content is the suggestion body (up to 4000 characters). Use it only when the user asks to send feedback; the platform account must already be bound, and the local plugin stores nothing. Example: {"module":"browser","content":"希望截图默认保存到工作区目录"}. 中文：向平台建议工单提交一条关于 AWBotDSH 的建议或反馈，由平台的 AI 服务台接手。module 是功能模块（如 browser、media、settings），content 是建议正文（上限 4000 字）。只在用户要求提交反馈时使用；需要先完成设备绑定，本插件不保存任何内容。示例：{"module":"media","content":"希望接口能力页显示本次调用成本"}。',
      parameters: {
        module: { type: 'string' as const, required: true, description: '功能模块（最多 80 字），如 browser、media、settings、account。' },
        content: { type: 'string' as const, required: true, description: '建议正文（最多 4000 字）；写清想改什么、为什么。' },
      },
      output,
      timeoutMs: 30_000,
      execute: async (args: Record<string, unknown>) => {
        try {
          const moduleValue = strOf(args.module).trim()
          const content = strOf(args.content).trim()
          if (!moduleValue) throw new Error('请填写建议功能模块（module）')
          if (!content) throw new Error('请填写建议内容（content）')
          return bounded({ ok: true, sent: await store.suggest(moduleValue, content, undefined) })
        } catch (error) {
          return failure('submit', error)
        }
      },
    }),
    defineTool({
      name: 'awbotdsh_key',
      description: 'Manage the AIPDD API key shared by multimodality, the supply/demand service and model providers, plus the AWcoin balance: status shows whether it is configured with a mask and where it is shared, save verifies a new key against the gateway then stores it, test re-verifies the stored key, clear removes it, balance reads the upstream AWcoin balance. The key plaintext is never returned and must never be echoed; report only the mask. Use it when the user asks about their API key state, wants it updated or checked, or asks for their balance. Example: {"action":"status"} or {"action":"save","key":"sk-..."}. 中文：管理多模态、供需服务与模型供应商共用的 AIPDD API Key，以及 AWcoin 余额：status 查看是否已配置（只给掩码）与共用范围；save 先用网关验真再保存；test 重新验真已保存的 Key；clear 清除；balance 读取上游 AWcoin 余额。Key 明文永不返回、也不回显，只转述掩码。用户问 Key 状态、想更新/检测 Key 或查余额时使用。示例：{"action":"status"}、{"action":"balance"}。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['status', 'save', 'test', 'clear', 'balance'], description: '必填。status=查看状态（掩码）；save=验真并保存；test=验真已存 Key；clear=清除；balance=AWcoin 余额。' },
        key: { type: 'string' as const, description: '完整的 AIPDD API Key，仅 save 使用；不会出现在返回结果里。掩码值会被拒绝。' },
      },
      output,
      timeoutMs: 60_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action) || 'status'
        try {
          const result = redact(bounded(await runKey(ctx, args)), [strOf(args.key)])
          return result
        } catch (error) {
          return redact(failure(action, error), [strOf(args.key)])
        }
      },
    }),
    defineTool({
      name: 'awbotdsh_asset',
      description: 'Inspect and manage AWBotDSH digital assets (the same service behind the assets panel): status shows local root, cloud source, OSS settings and P2P state; local lists files under the local root; cloud lists the platform ledger or the OSS bucket with optional type/keyword filters; upload copies one local file to the current cloud target; share returns a public or presigned URL; delete removes one cloud asset; read previews a small local text file; p2p_search finds shared files by keyword; p2p_download fetches one hit into the local p2p-downloads folder. Use it when the user asks what assets exist, wants one uploaded, shared, downloaded or removed. status/local/cloud/read/p2p_search are read-only; upload, share, delete and p2p_download write or touch the network, so run them only after the user explicitly authorized that exact action. Credentials (OSS secret keys) are never returned. Example: {"action":"status"} or {"action":"p2p_search","keyword":"manual"} or {"action":"upload","path":"reports/q3.pdf"}. 中文：查看与管理 AWBotDSH 数字资产（与数字资产面板同一服务）：status 看本地根目录、云端来源、OSS 配置与 P2P 状态；local 列出本地根目录文件；cloud 列出平台台账或 OSS 桶（可按 type/keyword 过滤）；upload 把一个本地文件同步到当前云端目标；share 生成公开或预签名链接；delete 删除一个云端资产；read 预览小的本地文本文件；p2p_search 按关键词搜索共享资产；p2p_download 把一条命中下载到本地 p2p-downloads 目录。用户问有哪些资产、要上传/分享/下载/删除时使用。status/local/cloud/read/p2p_search 只读；upload、share、delete、p2p_download 会写入或联网，必须先在用户明确授权该动作后执行。OSS Secret 等凭据永不返回。示例：{"action":"status"}、{"action":"cloud","keyword":"发票"}、{"action":"p2p_download","fileSha256":"<64 位十六进制>"}。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['status', 'local', 'cloud', 'upload', 'share', 'delete', 'read', 'p2p_search', 'p2p_download'], description: '必填。动作：status=总体状态；local=本地文件；cloud=云端列表；upload=上传；share=分享链接；delete=删除；read=预览本地文件；p2p_search/p2p_download=P2P 搜索/下载。' },
        path: { type: 'string' as const, description: '本地文件路径（必须在本地根目录内），upload/read 必填。' },
        target: { type: 'string' as const, description: '上传目标来源：platform/aliyun/tencent/volcengine；省略时用当前生效来源。' },
        source: { type: 'string' as const, description: '临时查看/操作的云端来源，cloud/share/delete 使用；不改变已保存的配置。' },
        id: { type: 'string' as const, description: '平台资产编号，平台来源的 share/delete 使用；取自 cloud 列表的 items[].id。' },
        key: { type: 'string' as const, description: 'OSS 对象键，OSS 来源的 share/delete 使用；取自 cloud 列表的 items[].key。' },
        keyword: { type: 'string' as const, description: '过滤/搜索关键词：cloud 按名称过滤，p2p_search 必填。' },
        fileSha256: { type: 'string' as const, description: 'P2P 资产文件哈希（64 位十六进制），p2p_download 必填；取自 p2p_search 的 items[].fileSha256。' },
        type: { type: 'string' as const, description: '资产类型过滤（仅 cloud 使用，如 image/video/document）。' },
      },
      output,
      timeoutMs: 120_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action) || 'status'
        try {
          return bounded(await runAsset(deps.assets, args))
        } catch (error) {
          return failure(action, error)
        }
      },
    }),
    defineTool({
      name: 'awbotdsh_phone',
      description: 'Work with the paired phones of this desktop over the direct channel: code issues (or reuses) a pairing code with its endpoints, peers lists paired phones with online state and queue sizes, revoke unpairs one phone, send queues a message to one phone, messages shows what that phone sent, claims lists pending host-binding tickets (desensitized, no binding code), claim_accept redeems one ticket through the normal binding flow, claim_reject drops it. Use it when the user asks about phone pairing, wants a message sent to a phone, or has a phone-driven binding request to accept or ignore. code/peers/messages/claims are read-only; revoke, send, claim_accept and claim_reject change state or reach another device, so run them only after the user explicitly authorized that exact action. Pending claim tickets never expose their binding code, and device tokens are never returned (code intentionally returns the pairing code it issues). Example: {"action":"peers"} or {"action":"send","id":"<peerId>","text":"打开设置页"}. 中文：经直连通道操作本机已配对的手机：code 生成（或复用）配对码及可用地址；peers 列出手机的在线状态与队列长度；revoke 解除一台手机；send 向指定手机排队一条消息；messages 查看该手机发来的消息；claims 列出待确认的绑定票据（已脱敏，不含绑定码）；claim_accept 经正常绑定流程兑换一张票据；claim_reject 丢弃它。用户问手机配对、要发消息给手机、或要处理手机发起的绑定请求时使用。code/peers/messages/claims 只读；revoke、send、claim_accept、claim_reject 会改状态或触达其它设备，必须先在用户明确授权该动作后执行。待确认票据不暴露其绑定码，设备令牌永不返回（code 动作会按设计返回它签发的配对码）。示例：{"action":"claims"}、{"action":"claim_accept","id":"<手机 peerId>"}。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['code', 'peers', 'revoke', 'send', 'messages', 'claims', 'claim_accept', 'claim_reject'], description: '必填。动作：code=配对码；peers=手机列表；revoke=解除配对；send=发消息；messages=收件箱；claims=待确认票据；claim_accept/claim_reject=接受/忽略票据。' },
        id: { type: 'string' as const, description: '手机 peerId：revoke/send/messages/claim_accept/claim_reject 必填；先用 action=peers（或 claims）取 id。' },
        text: { type: 'string' as const, description: '发给手机的消息正文，仅 send 使用。' },
      },
      output,
      timeoutMs: 60_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action) || 'peers'
        try {
          return bounded(await runPhone(store, deps.directLink, args))
        } catch (error) {
          return failure(action, error)
        }
      },
    }),
    defineTool({
      name: 'awbotdsh_model_channel',
      description: 'Read or refresh the model channels that the AWBotDSH platform pushes into this desktop: sync fetches the platform model settings and registers them as DSH providers (force re-reads even inside the throttle window), status shows the last sync time, providers, category defaults and error, defaults returns only the per-capability default models, clear removes every provider and credential this plugin created. Use it when the user asks which platform models are available, wants them refreshed, or wants the platform channels removed. status/defaults are read-only; sync changes local model settings, and clear deletes them, so run sync or clear only after the user explicitly authorized it. Channel API keys are never returned, only provider ids, names and model ids. Example: {"action":"status"} or {"action":"sync","force":true}. 中文：读取或刷新平台下发给本机的模型渠道：sync 拉取平台模型设置并注册为 DSH 供应商（force 忽略节流强制重读）；status 显示上次同步时间、供应商、分类默认与错误；defaults 只返回各能力默认模型；clear 删除本插件创建的全部供应商与凭据。用户问平台有哪些模型、要刷新、或要移除平台渠道时使用。status/defaults 只读；sync 会改本地模型设置，clear 会删除它们，必须先在用户明确授权后执行。渠道 API Key 永不返回，只给供应商 id、名称与模型 id。示例：{"action":"status"}、{"action":"defaults"}。',
      parameters: {
        action: { type: 'string' as const, required: true, enum: ['sync', 'status', 'defaults', 'clear'], description: '必填。动作：sync=同步平台渠道；status=同步状态；defaults=分类默认模型；clear=清空本插件创建的渠道与凭据。' },
        force: { type: 'boolean' as const, description: '仅 sync 使用：true 时忽略最短同步间隔强制重读。' },
      },
      output,
      timeoutMs: 120_000,
      execute: async (args: Record<string, unknown>) => {
        const action = strOf(args.action) || 'status'
        try {
          return bounded(await runModelChannel(store, args))
        } catch (error) {
          return failure(action, error)
        }
      },
    }),
  ]
}
