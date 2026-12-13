import http from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { verifyTicket } from './tickets.js'
import { normalizeIPv6 } from './network.js'
import { parseRange } from './files.js'
import { sourceState } from './source.js'
import { handleLocalControl, handleLocalPublic } from './local-http.js'

export function canReadSocialContent(content, owner = false) {
  if (!content || content.visibility !== 'PUBLIC') return false
  return owner || content.channel?.visibility === 'PUBLIC'
}
export function socialContentList(channels, contents, owner = false) {
  const map = new Map((channels || []).map((channel) => [channel.id, channel]))
  return (contents || []).map((content) => ({ ...content, channel: map.get(content.channel_id) })).filter((content) => canReadSocialContent(content, owner)).map(({ channel, ...content }) => ({ ...content, channelId: content.channel_id }))
}
const TEXT = { zh: { closed: '小世界未开放', denied: '无权访问，请从 AIworkin 重新进入', needTicket: '此可见范围需要有效访问票', menu: '当前仅注册 features 面板；顶级左侧菜单需宿主打包时接入。', media: '网页仅只读观看，不采集摄像头或麦克风。' }, en: { closed: 'This world is closed', denied: 'Access denied; reopen it from AIworkin', needTicket: 'A valid ticket is required for this visibility', menu: 'Only a features panel is registered; top-level navigation needs host packaging integration.', media: 'Read-only web viewing; no camera or microphone capture.' } }
const digest = (value) => createHash('sha256').update(value).digest('hex')
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)) }
async function body(req, max = 131072) { let size = 0; const chunks = []; for await (const chunk of req) { size += chunk.length; if (size > max) throw new Error('body too large'); chunks.push(chunk) } try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { throw new Error('invalid JSON') } }
function secureHeaders(res) {
  res.setHeader('content-security-policy', "default-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'")
  res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'no-referrer'); res.setHeader('permissions-policy', 'camera=(), microphone=()')
}

export async function createLocalServer(runtime, options) {
  const { control = false, host, port, token } = options
  const server = http.createServer(async (req, res) => {
    secureHeaders(res)
    try {
      const remote = req.socket.remoteAddress
      if (control && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return json(res, 403, { error: 'loopback only' })
      const baseHost = host.includes(':') ? `[${host}]` : host
      const url = new URL(req.url, `http://${baseHost}`)
      if (control) return await handleControl(runtime, req, res, url, token)
      return await handlePublic(runtime, req, res, url)
    } catch (error) { json(res, error.message.includes('range') ? 416 : 400, { error: error.message }) }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen({ host, port, ipv6Only: host.includes(':') }, resolve) })
  return server
}

async function handleControl(runtime, req, res, url, token) {
  const route = `${req.method} ${url.pathname}`
  if (route === 'GET /mail' || route === 'GET /mail.js' || route === 'GET /styles.css' || route === 'GET /locales.js') {
    const file = route === 'GET /styles.css' ? 'styles.css' : route === 'GET /mail' ? 'mail.html' : route === 'GET /locales.js' ? 'locales.js' : 'mail.js'
    // 浏览器脚本由 runtime/web/build.ts 从 TS 源码编译到 web/dist；HTML 等静态页仍在 web/。
    const filename = file.endsWith('.js') ? new URL(`../web/dist/${file}`, import.meta.url) : new URL(`../web/${file}`, import.meta.url)
    let data = await readFile(filename)
    if (file === 'mail.js') data = Buffer.concat([Buffer.from(`window.__CONTROL_TOKEN__ = ${JSON.stringify(token)};\n`), data])
    res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    return res.end(data)
  }
  if (route !== 'GET /api/control/health') {
    const provided = req.headers['x-awbot-session-token']
    if (typeof provided !== 'string' || Buffer.byteLength(provided) !== Buffer.byteLength(token) || !timingSafeEqual(Buffer.from(provided), Buffer.from(token))) return json(res, 401, { error: 'invalid session token' })
  }
  if (route === 'GET /api/control/health') return json(res, 200, { ok: true })
  if (route === 'POST /api/control/social') {
    const data = await body(req)
    const action = typeof data.socialAction === 'string' ? data.socialAction : data.action
    return json(res, 200, await runtime.social(action, data))
  }
  if (await handleLocalControl(runtime, req, res, url)) return
  if (route === 'GET /api/control/status') return json(res, 200, runtime.status())
  if (route === 'GET /api/control/config') return json(res, 200, runtime.getConfig())
  if (route === 'POST /api/control/visibility') { const { visibility } = await body(req); return json(res, 200, await runtime.setVisibility(visibility)) }
  if (route === 'POST /api/control/pair') { const { code, name } = await body(req); return json(res, 200, await runtime.pair(code, name)) }
  if (route === 'POST /api/control/open') return json(res, 200, await runtime.open())
  if (route === 'POST /api/control/close') return json(res, 200, await runtime.close())
  if (route === 'POST /api/control/backup') { const { destination, password } = await body(req); return json(res, 200, await runtime.backup(destination, password)) }
  if (route === 'POST /api/control/export') { const { destination } = await body(req); return json(res, 200, await runtime.exportData(destination)) }
  if (route === 'POST /api/control/delete-world') { const { confirmation } = await body(req); return json(res, 200, await runtime.deleteWorld(confirmation)) }
  if (route === 'GET /api/control/live-settings') return json(res, 200, { iceServers: runtime.liveIceServers() })
  if (route === 'POST /api/control/live-settings') return json(res, 200, { iceServers: runtime.setLiveIceServers((await body(req)).iceServers) })
  if (route === 'GET /api/control/whip-state') return json(res, 200, runtime.whip?.info?.() || { active: false, sessionId: null })
  if (route === 'POST /api/control/whip-stop') return json(res, 200, runtime.whip?.stop() || { stopped: true })
  if (route === 'POST /api/control/restore/inspect') { const { filename, password } = await body(req); return json(res, 200, await runtime.restoreInspect(filename, password)) }
  if (route === 'POST /api/control/restore') { const { filename, password, confirmation } = await body(req); return json(res, 200, await runtime.restore(filename, password, confirmation)) }
  if (route === 'GET /api/control/source-state') return json(res, 200, await sourceState(runtime.sourceDir))
  if (route === 'GET /api/control/network') return json(res, 200, runtime.network())
  if (route === 'POST /api/control/network/preview') { const plan = await body(req); const preview = runtime.repairPreview(plan); const id = randomBytes(12).toString('hex'); runtime.repairs.set(id, plan); return json(res, 200, { ...preview, previewId: id }) }
  if (route === 'POST /api/control/network/apply') { const { previewId, confirmation } = await body(req); if (!runtime.repairs.has(previewId)) throw new Error('preview required'); return json(res, 200, await runtime.repairApply(previewId, confirmation)) }
  if (route === 'POST /api/control/network/rollback') { const { action, confirmation } = await body(req); const { rollbackRepair } = await import('./repair.js'); return json(res, 200, await rollbackRepair({ action }, runtime.adapter, confirmation)) }
  if (route === 'POST /api/control/media/start') { const { mode, options } = await body(req); return json(res, 200, await runtime.startMedia(mode, options)) }
  if (route === 'POST /api/control/media/join') { const { meetingId, options } = await body(req); return json(res, 200, await runtime.room.joinMeeting(meetingId, options)) }
  if (route === 'POST /api/control/media/renew') return json(res, 200, await runtime.room.renew())
  if (route === 'POST /api/control/media/stop') { const { mode } = await body(req); return json(res, 200, await runtime.stopMedia(mode)) }
  if (route === 'POST /api/control/live/start') return json(res, 200, await runtime.startLive(await body(req)))
  if (route === 'POST /api/control/live/stop') { const { sessionId } = await body(req); return json(res, 200, await runtime.stopLive(sessionId)) }
  if (route === 'POST /api/control/live/obs') {
    // A fresh publish token per request: it is shown once and only its hash is kept.
    const token = randomBytes(24).toString('hex')
    const port = Number(runtime.store.setting('port', '17630'))
    const address = runtime.address()
    const base = `http://${address.includes(':') ? `[${address}]` : address}:${port}`
    return json(res, 200, {
      whipUrl: `${base}/api/live/whip?token=${token}`,
      viewerUrl: `${base}/`,
      token,
      active: runtime.whip?.info() || { active: false, sessionId: null },
      hint: 'OBS：设置 → 直播 → 服务选「WHIP」，服务器填上面的推流地址，串流密钥留空。',
    })
  }
  if (route === 'POST /api/control/live/join') { const data = await body(req); return json(res, 200, runtime.live.join(data.sessionId, 'host', true)) }
  if (route === 'POST /api/control/live/signal') { const data = await body(req); return json(res, 200, runtime.live.send(data.sessionId, 'host', data.peerId, data.kind, data)) }
  if (route === 'GET /api/control/live/signals') return json(res, 200, runtime.live.poll(url.searchParams.get('sessionId'), 'host', Number(url.searchParams.get('after') || 0)))
  if (route === 'GET /api/control/contents') return json(res, 200, runtime.store.list(url.searchParams.get('kind') || 'blog'))
  if (route === 'POST /api/control/contents') return json(res, 200, runtime.createContent(await body(req, 1_100_000)))
  if (route === 'POST /api/control/contents/update') return json(res, 200, runtime.updateContent(await body(req, 1_100_000)))
  if (route === 'POST /api/control/assets/import') return json(res, 200, await runtime.importAsset(await body(req)))
  if (route === 'POST /api/control/channels/manage') return json(res, 200, runtime.manageChannel(await body(req)))
  if (route === 'GET /api/control/chats') return json(res, 200, runtime.listChats({ threadId: url.searchParams.get('threadId') || undefined }))
  if (route === 'POST /api/control/source/export') { const { destination } = await body(req); return json(res, 200, await runtime.exportSource(destination)) }
  if (route === 'POST /api/control/config') { const data = await body(req); for (const key of ['ipv6', 'port', 'control_port', 'name', 'upstream_kbps']) if (data[key] !== undefined) runtime.store.setSetting(key, data[key]); return json(res, 200, runtime.status()) }
  return json(res, 404, { error: 'not found' })
}

function originOk(req, url) {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    const parsed = new URL(origin)
    return parsed.protocol === url.protocol && parsed.host === req.headers.host
  } catch { return false }
}
function ddnsHost(runtime) {
  try {
    const domain = runtime.store.setting('ddns_domain', '')
    const rr = runtime.store.setting('ddns_rr', '')
    if (typeof domain !== 'string' || !domain) return ''
    return (!rr || rr === '@' ? domain : `${rr}.${domain}`).toLowerCase()
  } catch { return '' }
}
function hostOk(req, runtime, url) {
  const header = req.headers.host
  if (typeof header !== 'string') return false
  const configured = String(runtime.store.setting('port', '17630'))
  const domainHost = ddnsHost(runtime)
  if (domainHost) {
    const value = header.toLowerCase()
    if (value === domainHost || value === `${domainHost}:${configured}`) return true
  }
  const match = header.match(/^(?:\[([^\]]+)\]|([0-9a-f:]+))(?::(\d+))?$/i)
  if (!match) return false
  return normalizeIPv6(match[1] || match[2]) === url.hostname.replace(/^\[|\]$/g, '') && String(match[3] || 80) === configured
}
async function session(req, runtime) {
  const cookie = (req.headers.cookie || '').split(';').map((x) => x.trim()).find((x) => x.startsWith('awsw_session='))?.slice(13)
  if (!cookie) return null
  const row = runtime.store.db.prepare('SELECT * FROM local_sessions WHERE id_hash=?').get(digest(cookie))
  if (!row || row.expires_at < Date.now() || String(row.visibility_version) !== runtime.store.setting('visibility_version', '1')) return null
  return row
}
function localSession(req, runtime) {
  const cookie = (req.headers.cookie || '').split(';').map((x) => x.trim()).find((x) => x.startsWith('awsw_session='))?.slice(13)
  return cookie ? runtime.localAuth?.session(cookie) || null : null
}
function signalSession(req, runtime, legacy) {
  if (legacy) return { ...legacy, local: false }
  const local = localSession(req, runtime)
  return local ? { ...local, visitor: local.user.id, local: true } : null
}
async function authorize(runtime, req, res) {
  const visibility = runtime.store.setting('visibility', 'PUBLIC')
  const s = await session(req, runtime)
  const config = runtime.publicConfig()
  const worldId = runtime.store.get('world_id')
  const owner = runtime.store.get('world_owner_user_id') || 'local-owner'
  if (!runtime.open || visibility === 'PRIVATE' || visibility === 'CLOSED') return { allowed: false, reason: 'closed' }
  if (visibility === 'PUBLIC' || s) return { allowed: true, session: s }
  if (!config?.publicKey) return { allowed: false, reason: 'config' }
  return { allowed: false, reason: 'needTicket', worldId, owner }
}
async function handlePublic(runtime, req, res, url) {
  if (!originOk(req, url) || !hostOk(req, runtime, url)) return json(res, 403, { error: 'Host/Origin not allowed' })
  if (await handleLocalPublic(runtime, req, res, url)) return
  const route = `${req.method} ${url.pathname}`
  if (route === 'GET /health') return json(res, 200, { ok: runtime.open })
  if (route === 'GET /api/social/export') return json(res, 200, await runtime.social('feed-export', {}))
  if (route === 'GET /' || route === 'GET /app.js' || route === 'GET /locales.js' || route === 'GET /styles.css' || route === 'GET /admin' || route === 'GET /admin.js' || route === 'GET /about' || route === 'GET /about.html' || route === 'GET /chat.js' || route === 'GET /live.js') {
    const file = route === 'GET /' ? 'index.html' : route === 'GET /admin' ? 'admin.html' : route === 'GET /about' ? 'about.html' : url.pathname.slice(1)
    // 浏览器脚本由 runtime/web/build.ts 从 TS 源码编译到 web/dist；HTML 等静态页仍在 web/。
    const filename = file.endsWith('.js') ? new URL(`../web/dist/${file}`, import.meta.url) : new URL(`../web/${file}`, import.meta.url)
    const info = await stat(filename)
    res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript; charset=utf-8' : file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    return createReadStream(filename).pipe(res)
  }
  if (route === 'POST /session') {
    const ticket = (await body(req)).ticket
    const config = runtime.publicConfig()
    if (!config?.publicKey || !config.keyId) throw new Error('platform ticket key unavailable')
    const claims = await verifyTicket(ticket, { ...config, worldId: runtime.store.get('world_id'), ownerId: runtime.store.get('world_owner_user_id'), deviceId: runtime.store.get('device_peer_id'), visibilityVersion: runtime.store.setting('visibility_version', '1') })
    const owner = runtime.store.get('world_owner_user_id')
    if (!owner || claims.owner !== owner) throw new Error('owner mismatch')
    const raw = randomBytes(32).toString('base64url')
    const expiresAt = claims.exp * 1000
    runtime.store.transaction(() => {
      runtime.store.db.prepare('DELETE FROM used_ticket_nonces WHERE expires_at<=?').run(Date.now())
      runtime.store.db.prepare('INSERT INTO used_ticket_nonces(nonce,expires_at) VALUES(?,?)').run(claims.nonce, expiresAt)
      runtime.store.db.prepare('INSERT INTO local_sessions(id_hash,world_id,visitor,visibility_version,expires_at) VALUES(?,?,?,?,?)').run(digest(raw), claims.world, claims.visitor || 'anonymous', claims.visibilityVersion, expiresAt)
    })
    res.setHeader('set-cookie', `awsw_session=${raw}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))}`)
    return json(res, 200, { ok: true })
  }
  if (route === 'POST /logout') { const s = await session(req, runtime); if (s) runtime.store.db.prepare('DELETE FROM local_sessions WHERE id_hash=?').run(digest(req.headers.cookie.match(/awsw_session=([^;]+)/)?.[1] || '')); res.setHeader('set-cookie', 'awsw_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); return json(res, 200, { ok: true }) }
  const auth = await authorize(runtime, req, res)
  if (!auth.allowed) return json(res, auth.reason === 'closed' ? 404 : 403, { error: TEXT[auth.reason] || TEXT.denied })
  if (route === 'GET /api/world') return json(res, 200, { name: runtime.store.setting('name', '小世界'), visibility: runtime.store.setting('visibility', 'PUBLIC'), visibilityVersion: runtime.store.setting('visibility_version', '1'), warning: 'HTTP 不提供 TLS 级机密性。', menuNotice: TEXT.menu })
  if (route === 'GET /api/channels') return json(res, 200, runtime.store.db.prepare('SELECT * FROM channels ORDER BY position').all())
  if (route.startsWith('GET /api/channels/')) return json(res, 200, runtime.store.channelEntities(url.pathname.split('/').pop()))
  if (route === 'GET /api/contents') return json(res, 200, runtime.store.list(url.searchParams.get('kind') || 'blog').filter((row) => auth.session || row.visibility === 'PUBLIC').map(({ visibility, ...row }) => row))
  if (route.startsWith('GET /api/contents/')) { const row = runtime.store.getContent(url.pathname.split('/').pop()); if (!row || (!auth.session && row.visibility !== 'PUBLIC')) return json(res, 404, { error: 'not found' }); return json(res, 200, row) }
  if (route === 'GET /api/gallery') { const items = [...runtime.store.list('gallery'), ...runtime.store.list('video')].filter((row) => auth.session || row.visibility === 'PUBLIC'); return json(res, 200, items) }
  if (route === 'GET /api/files') return json(res, 200, runtime.store.db.prepare('SELECT id,size,mime,created_at FROM files').all())
  if (route.startsWith('GET /api/files/')) return serveFile(runtime, req, res, url.pathname.split('/').pop(), url.searchParams.get('download') === '1')
  if (route === 'GET /api/live') return json(res, 200, { ...runtime.room.status, readOnly: true, message: TEXT.media })
  if (route === 'POST /api/chat/signals') {
    if (!auth.session) return json(res, 403, { error: TEXT.needTicket })
    if (typeof runtime.adapter.sendChatSignal !== 'function') return json(res, 501, { error: '宿主加密 mailbox 聊天适配器未接入 / encrypted chat adapter unavailable' })
    const data = await body(req)
    if (typeof data.body !== 'string' || data.body.length > 4000 || typeof data.threadId !== 'string') throw new Error('invalid chat message')
    return json(res, 200, await runtime.adapter.sendChatSignal({ ...data, sender: auth.session.visitor }))
  }
  const viewerSession = signalSession(req, runtime, auth.session)
  if (route === 'GET /api/live/signals') {
    if (!viewerSession) return json(res, 403, { error: TEXT.needTicket })
    if (typeof runtime.adapter.pollViewerSignals !== 'function') return json(res, 501, { error: '宿主加密 mailbox 观看适配器未接入 / encrypted viewer mailbox adapter unavailable' })
    return json(res, 200, await runtime.adapter.pollViewerSignals(viewerSession, url.searchParams.get('peerId')))
  }
  if (route === 'POST /api/live/signals') {
    if (!viewerSession) return json(res, 403, { error: TEXT.needTicket })
    if (viewerSession.local && !runtime.localAuth.verifyCsrf(viewerSession, req.headers['x-csrf-token'])) return json(res, 403, { error: 'CSRF 校验失败' })
    if (typeof runtime.adapter.sendChatSignal !== 'function') return json(res, 501, { error: '宿主加密 mailbox 回传适配器未接入 / encrypted viewer mailbox adapter unavailable' })
    const data = await body(req)
    return json(res, 200, await runtime.adapter.sendChatSignal({ ...data, threadId: data.threadId || `live:${data.sessionId || 'current'}`, sender: viewerSession.visitor }))
  }
  return json(res, 404, { error: 'not found' })
}
async function serveFile(runtime, req, res, id, download) {
  const row = runtime.files.descriptor(id, download)
  const filename = await runtime.files.pathFor(id); const info = await stat(filename)
  let range = { start: 0, end: info.size - 1 }, partial = false
  if (req.headers.range) { range = parseRange(req.headers.range, info.size); partial = true }
  const headers = { 'content-type': row.mime, 'content-disposition': row.disposition, 'accept-ranges': 'bytes', 'content-length': range.end - range.start + 1, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }
  if (partial) headers['content-range'] = `bytes ${range.start}-${range.end}/${info.size}`
  res.writeHead(partial ? 206 : 200, headers)
  if (req.method === 'HEAD') return res.end()
  const stream = createReadStream(filename, { start: range.start, end: range.end }); stream.on('error', () => res.destroy()); stream.pipe(res)
}
