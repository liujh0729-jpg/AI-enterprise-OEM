import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { parseRange } from './files.js'
import { parseCookies, safeEqual, tokenHash as hashToken } from './local-security.js'
import { allocateTopology, effectiveUplink } from './topology.js'

const JSON_TYPE = 'application/json; charset=utf-8'
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function etagFor(value) { return `"${createHash('sha256').update(value).digest('hex').slice(0, 32)}"` }
const rateBuckets = new Map()
function allowRate(key, limit, windowMs = 60000) {
  const at = Date.now()
  const bucket = rateBuckets.get(key)
  if (!bucket || at - bucket.start > windowMs) { rateBuckets.set(key, { start: at, count: 1 }); return true }
  bucket.count += 1
  return bucket.count <= limit
}
function notModified(req, etag, lastModified = 0) {
  const candidate = req.headers['if-none-match']
  if (candidate && candidate.split(',').map((value) => value.trim()).includes(etag)) return true
  const since = req.headers['if-modified-since']
  if (since && lastModified) {
    const parsed = Date.parse(since)
    if (Number.isFinite(parsed) && Math.floor(lastModified / 1000) * 1000 <= parsed) return true
  }
  return false
}
function json(res, code, body, headers = {}) {
  res.writeHead(code, { 'content-type': JSON_TYPE, 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}
async function readBody(req, max = 131072) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw new Error('body too large')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { throw new Error('invalid JSON') }
}
async function readRawBody(req, max = 131072) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw new Error('body too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
function refreshSearch(runtime, ownerId) {
  try { if (runtime.localIndex?.settings?.().enabled) runtime.localIndex.rebuild(ownerId) } catch {}
}
function cookies(req) { return parseCookies(req.headers.cookie) }
function sessionToken(req) { return cookies(req).awsw_session || null }
function sessionFor(runtime, req) { return runtime.localAuth?.session(sessionToken(req)) || null }
function requireCsrf(req, session) {
  if (!session) throw new Error('请先登录')
  const cookie = cookies(req).awsw_csrf || ''
  const header = req.headers['x-csrf-token'] || ''
  if (!cookie || !header || !safeEqual(cookie, header) || !runtimeCsrf(session, header)) throw new Error('CSRF 校验失败')
}
function runtimeCsrf(session, token) {
  // Hash comparison is done by LocalAuth; imported lazily to keep this module small.
  return !!session && typeof session.csrf_token_hash === 'string' && hashToken(token) === session.csrf_token_hash
}
function setAuthCookies(res, token, csrf, expiresAt) {
  const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
  res.setHeader('set-cookie', [
    `awsw_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`,
    `awsw_csrf=${encodeURIComponent(csrf)}; SameSite=Strict; Path=/; Max-Age=${maxAge}`,
  ])
}
function clearAuthCookies(res) {
  res.setHeader('set-cookie', ['awsw_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0', 'awsw_csrf=; SameSite=Strict; Path=/; Max-Age=0'])
}

function allowedFiles(runtime, viewer) {
  const files = runtime.store.db.prepare('SELECT id,mime,size,created_at FROM files ORDER BY created_at DESC').all()
  if (viewer?.role === 'OWNER') return files.map((row) => ({ ...row, contentId: null }))
  const links = runtime.store.db.prepare("SELECT ca.content_id, ca.file_id FROM content_assets ca JOIN contents c ON c.id=ca.content_id WHERE c.status='PUBLISHED' AND c.deleted_at IS NULL").all()
  const result = []
  const seen = new Set()
  for (const link of links) {
    if (seen.has(link.file_id)) continue
    const content = runtime.store.db.prepare('SELECT * FROM contents WHERE id=?').get(link.content_id)
    if (!runtime.localContent.canReadContent(content, viewer)) continue
    const file = files.find((row) => row.id === link.file_id)
    if (!file) continue
    seen.add(link.file_id)
    result.push({ ...file, contentId: link.content_id })
  }
  return result
}
async function serveAllowedFile(runtime, req, res, url) {
  const id = decodeURIComponent(url.pathname.split('/').pop())
  const viewer = runtime.localAuth.session(sessionToken(req))?.user || null
  const file = runtime.store.db.prepare('SELECT * FROM files WHERE id=?').get(id)
  if (!file) { json(res, 404, { error: 'not found' }); return }
  if (viewer?.role !== 'OWNER') {
    const links = runtime.store.db.prepare("SELECT ca.content_id FROM content_assets ca JOIN contents c ON c.id=ca.content_id WHERE ca.file_id=? AND c.status='PUBLISHED' AND c.deleted_at IS NULL").all(id)
    const allowed = links.some((link) => runtime.localContent.canReadContent(runtime.store.db.prepare('SELECT * FROM contents WHERE id=?').get(link.content_id), viewer))
    if (!allowed) { json(res, 404, { error: 'not found' }); return }
  }
  const row = runtime.files.descriptor(id, url.searchParams.get('download') === '1')
  // 付费下载：未解锁时拒绝字节，只提示价格与解锁入口。
  const access = runtime.localPaid ? runtime.localPaid.fileAccess(id, viewer) : { price: 0, unlocked: true }
  if (!access.unlocked) { json(res, 402, { error: `下载需要 ${access.price} 灵晶，请先解锁`, locked: true, downloadPrice: access.price }); return }
  const filename = await runtime.files.pathFor(id); const info = await stat(filename)
  let range = { start: 0, end: info.size - 1 }, partial = false
  if (req.headers.range) { range = parseRange(req.headers.range, info.size); partial = true }
  const headers = { 'content-type': row.mime, 'content-disposition': row.disposition, 'accept-ranges': 'bytes', 'content-length': range.end - range.start + 1, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }
  if (partial) headers['content-range'] = `bytes ${range.start}-${range.end}/${info.size}`
  res.writeHead(partial ? 206 : 200, headers)
  if (req.method === 'HEAD') return res.end()
  createReadStream(filename, { start: range.start, end: range.end }).on('error', () => res.destroy()).pipe(res)
}
async function serveContentImage(runtime, res, contentId, fileId, token) {
  if (!runtime.localContent || !runtime.localRss) { json(res, 404, { error: 'not found' }); return }
  let viewer = null
  if (token) {
    const resolved = runtime.localRss.resolveToken(token)
    if (!resolved) { json(res, 401, { error: 'RSS Token 无效' }); return }
    viewer = resolved.user
  }
  let content = null
  try { content = runtime.localContent.ensureContent(contentId) } catch { json(res, 404, { error: 'not found' }); return }
  if (!runtime.localContent.canReadContent(content, viewer)) { json(res, 404, { error: 'not found' }); return }
  const asset = runtime.store.db.prepare('SELECT f.* FROM content_assets ca JOIN files f ON f.id=ca.file_id WHERE ca.content_id=? AND ca.file_id=?').get(contentId, fileId)
  if (!asset || !/^image\/(png|jpe?g|gif|webp|avif)$/i.test(asset.mime)) { json(res, 404, { error: 'not found' }); return }
  const filename = await runtime.files.pathFor(asset.id)
  const info = await stat(filename)
  if (info.size > 8 * 1024 * 1024) { json(res, 413, { error: 'image too large' }); return }
  const data = await readFile(filename)
  res.writeHead(200, { 'content-type': asset.mime, 'content-length': data.length, 'cache-control': token ? 'private, max-age=300' : 'public, max-age=300', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" })
  res.end(data)
}

async function streamRoom(runtime, req, res, viewer, roomId, after) {
  let initial
  try { initial = runtime.localSocial.messages(viewer, roomId) } catch (error) { json(res, 403, { error: error.message }); return }
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  let cursor = after > 0 ? after : 0
  const send = (event, data) => { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) } catch {} }
  send('ready', { roomId, cursor })
  for (const message of initial) if (message.createdAt > cursor) send('message', message)
  if (initial.length) cursor = Math.max(cursor, ...initial.map((message) => message.createdAt))
  const timer = setInterval(() => {
    try {
      for (const message of runtime.localSocial.messages(viewer, roomId)) if (message.createdAt > cursor) { send('message', message); cursor = message.createdAt }
      res.write(': ping\n\n')
    } catch { clearInterval(timer); try { res.end() } catch {} }
  }, 2000)
  timer.unref?.()
  req.on('close', () => { clearInterval(timer); try { res.end() } catch {} })
}

function petStream(runtime, req, res, viewer, threadId) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  const send = (event, data) => { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) } catch {} }
  let cursor = 0
  const pending = []
  let draining = false
  const drain = () => {
    draining = false
    for (const item of pending.splice(0)) send(item.event, item.data)
  }
  const push = (event, data) => {
    pending.push({ event, data })
    if (!draining) { draining = true; queueMicrotask(drain) }
  }
  try {
    for (const message of runtime.localPet.messages(viewer, threadId, 0)) send('message', message)
    cursor = Math.max(0, ...runtime.localPet.messages(viewer, threadId, 0).map((message) => message.seq))
  } catch (error) { send('error', { message: error.message }); res.end(); return }
  send('ready', { threadId, cursor })
  const unsubscribe = runtime.localPet.on((event) => {
    if (event.threadId && event.threadId !== threadId) return
    if (event.type === 'message') {
      if (event.update) { push('message', event.message); return }
      if (event.message.seq > cursor) { cursor = event.message.seq; push('message', event.message) }
      return
    }
    push(event.type, event)
  })
  const timer = setInterval(() => {
    try {
      runtime.localPet.expireApprovals()
      for (const message of runtime.localPet.messages(viewer, threadId, cursor)) { push('message', message); cursor = message.seq }
      res.write(': ping\n\n')
    } catch { clearInterval(timer); try { res.end() } catch {} }
  }, 2000)
  timer.unref?.()
  req.on('close', () => { clearInterval(timer); unsubscribe(); try { res.end() } catch {} })
}

async function handleFeed(runtime, req, res, url, { viewer, session }) {
  const feed = runtime.localFeed
  if (!feed) return false
  const pathname = url.pathname
  const admin = pathname.startsWith('/api/admin/sns/')
  const member = pathname === '/api/feed' || pathname === '/api/reels' || pathname === '/api/stories' || pathname === '/api/saved' || pathname === '/api/world/meta' || pathname.startsWith('/api/contents/')
  if (!admin && !member) return false
  const store = runtime.store
  if (admin) {
    if (!viewer || viewer.role !== 'OWNER') { json(res, 403, { error: '仅主人可访问' }); return true }
    if (req.method !== 'GET') requireCsrf(req, session)
    const data = req.method === 'GET' ? {} : await readBody(req, 131072)
    if (`${req.method} ${pathname}` === 'GET /api/admin/sns/reports') { json(res, 200, { list: feed.reports() }); return true }
    if (`${req.method} ${pathname}` === 'POST /api/admin/sns/reports/resolve') { json(res, 200, feed.resolveReport(text(data.id, 100), text(data.status, 16).toUpperCase())); return true }
    if (`${req.method} ${pathname}` === 'POST /api/admin/sns/preset') {
      const map = { preset: 'world_preset', template: 'world_template', density: 'world_density', width: 'world_width', feedSort: 'world_feed_sort', reactionCustom: 'reaction_custom_label' }
      for (const [key, setting] of Object.entries(map)) if (typeof data[key] === 'string') store.setSetting(setting, data[key].slice(0, 40))
      if (data.themeSet !== undefined) store.setSetting('world_theme_set', JSON.stringify(Array.isArray(data.themeSet) ? data.themeSet.slice(0, 8).map((v) => text(v, 20)) : []))
      if (data.storiesEnabled !== undefined) store.setSetting('world_stories_enabled', data.storiesEnabled ? '1' : '0')
      json(res, 200, feed.meta()); return true
    }
    if (`${req.method} ${pathname}` === 'POST /api/admin/sns/discoverability') {
      const map = { searchable: 'world_searchable', dht: 'dht_enabled', index: 'search_enabled', platformCard: 'platform_card_enabled' }
      for (const [key, setting] of Object.entries(map)) if (data[key] !== undefined) store.setSetting(setting, data[key] ? '1' : '0')
      if (data.anonymous !== undefined) store.setSetting('require_login_for_read', data.anonymous ? '0' : '1')
      if (data.platformCard === false) { try { await runtime.removeProfile?.() } catch {} }
      if (data.platformCard === true) { try { await runtime.publishProfile?.({}) } catch {} }
      if (data.searchable === false) { try { runtime.localIndex?.withdraw(); runtime.localIndex?.dht?.withdrawSearch?.(); await runtime.localDht?.withdraw?.() } catch {} }
      if (data.dht === false) { try { await runtime.localDht?.withdraw?.() } catch {} }
      json(res, 200, feed.meta()); return true
    }
    if (`${req.method} ${pathname}` === 'GET /api/admin/sns/archive') { json(res, 200, runtime.mediaArchive?.status() || null); return true }
    if (`${req.method} ${pathname}` === 'POST /api/admin/sns/archive') { json(res, 200, await runtime.mediaArchive.archive(data)); return true }
    if (`${req.method} ${pathname}` === 'POST /api/admin/sns/archive/restore') { json(res, 200, await runtime.mediaArchive.restore(data)); return true }
    if (`${req.method} ${pathname}` === 'GET /api/admin/sns/shard-manifest') { json(res, 200, { state: runtime.localIndex?.shardState() || null, verify: runtime.localIndex?.verifyShardManifest() || null }); return true }
    if (`${req.method} ${pathname}` === 'POST /api/admin/sns/shard-manifest') { const built = runtime.localIndex?.shardManifest(); json(res, 200, { state: runtime.localIndex?.shardState() || null, built: built ? { version: built.version, rootHash: built.rootHash, bucketCount: built.bucketCount } : null }); return true }
    if (`${req.method} ${pathname}` === 'POST /api/admin/sns/pin') { store.db.prepare('UPDATE contents SET pinned=? WHERE id=?').run(data.pinned ? 1 : 0, text(data.id, 80)); json(res, 200, { pinned: !!data.pinned }); return true }
    json(res, 404, { error: 'unknown sns admin route' }); return true
  }
  const route = `${req.method} ${pathname}`
  try {
    if (!viewer && req.method !== 'GET') { json(res, 401, { error: '请先登录' }); return true }
    if (route === 'GET /api/world/meta') { json(res, 200, { worldId: store.get('world_id'), name: store.setting('name', '小世界'), meta: feed.meta() }); return true }
    if (route === 'GET /api/feed') { json(res, 200, feed.feed(viewer, { before: url.searchParams.get('before'), limit: url.searchParams.get('limit'), type: url.searchParams.get('type'), sort: url.searchParams.get('sort') })); return true }
    if (route === 'GET /api/reels') { json(res, 200, feed.reels(viewer, { before: url.searchParams.get('before'), limit: url.searchParams.get('limit') })); return true }
    if (route === 'GET /api/stories') { json(res, 200, { list: feed.stories(viewer) }); return true }
    if (route === 'POST /api/stories') { requireCsrf(req, session); json(res, 200, feed.addStory(viewer, await readBody(req))); return true }
    if (route === 'GET /api/saved') { if (!viewer) { json(res, 401, { error: '请先登录' }); return true } json(res, 200, { list: feed.saved(viewer) }); return true }
    const match = pathname.match(/^\/api\/contents\/([^/]+)\/(reaction|save|share|report|hide|reactions)$/)
    if (match) {
      const id = decodeURIComponent(match[1])
      const action = match[2]
      if (action === 'reactions' && req.method === 'GET') { json(res, 200, { list: feed.listReactions(id), summary: feed.reactions(id, viewer?.id) }); return true }
      if (req.method !== 'GET') requireCsrf(req, session)
      if (action === 'reaction' && req.method === 'POST') { json(res, 200, feed.react(viewer, id, text((await readBody(req)).kind, 12))); return true }
      if (action === 'reaction' && req.method === 'DELETE') { json(res, 200, feed.react(viewer, id, null)); return true }
      if (action === 'save' && (req.method === 'POST' || req.method === 'DELETE')) { json(res, 200, feed.save(viewer, id, req.method === 'POST')); return true }
      if (action === 'share' && req.method === 'POST') { json(res, 200, feed.share(viewer, id, await readBody(req))); return true }
      if (action === 'report' && req.method === 'POST') { json(res, 200, feed.report(viewer, id, (await readBody(req)).reason)); return true }
      if (action === 'hide' && req.method === 'POST') { json(res, 200, feed.hide(viewer, id, (await readBody(req)).days)); return true }
    }
    json(res, 404, { error: 'unknown sns route' }); return true
  } catch (error) { json(res, 400, { error: error.message }); return true }
}

async function handlePet(runtime, req, res, url, { viewer, session }) {
  const pet = runtime.localPet
  if (!pet) return false
  const pathname = url.pathname
  const member = pathname.startsWith('/api/pet/')
  const admin = pathname.startsWith('/api/admin/pet/')
  if (!member && !admin) return false
  if (admin) {
    if (!viewer || viewer.role !== 'OWNER') { json(res, 403, { error: '仅主人可访问' }); return true }
    if (req.method !== 'GET') requireCsrf(req, session)
  } else if (!viewer) { json(res, 401, { error: '请先登录' }); return true }
  else if (req.method !== 'GET') requireCsrf(req, session)
  const route = `${req.method} ${pathname}`
  const data = req.method === 'GET' ? {} : await readBody(req, 262_144)
  const idOf = (pattern) => { const match = pathname.match(pattern); return match ? decodeURIComponent(match[1]) : null }

  if (admin) {
    if (route === 'GET /api/admin/pet/summary') { json(res, 200, { summary: pet.summary(), settings: pet.settings(), status: pet.status(viewer), policy: pet.policy(viewer) }); return true }
    if (route === 'POST /api/admin/pet/settings') { json(res, 200, pet.updateSettings(viewer.id, data)); return true }
    if (route === 'POST /api/admin/pet/personas') { json(res, 200, pet.createPersona(viewer.id, data)); return true }
    const personaId = idOf(/^\/api\/admin\/pet\/personas\/([^/]+)$/)
    if (personaId && (req.method === 'PUT' || req.method === 'POST')) { json(res, 200, pet.updatePersona(viewer.id, personaId, data)); return true }
    if (personaId && req.method === 'DELETE') { json(res, 200, pet.removePersona(viewer.id, personaId)); return true }
    if (route === 'POST /api/admin/pet/sky-probe') {
      const sky = runtime.adapter?.pet?.skyClient || runtime.adapter?.pet?.sky
      if (!sky || typeof sky.call !== 'function') { json(res, 200, { bound: false, ok: false, error: 'PET_SKY_NOT_BOUND' }); return true }
      try {
        const probe = await sky.call('get_match_status', { matchRunId: 'probe' })
        json(res, 200, { bound: true, ok: probe?.ok !== false, error: probe?.ok === false ? String(probe.error || '平台调用失败') : null })
      } catch (error) { json(res, 200, { bound: true, ok: false, error: error.message }) }
      return true
    }
    if (route === 'GET /api/admin/pet/visit') {
      const bots = await runtime.social('bot-list')
      const actions = await runtime.social('bot-action-list')
      json(res, 200, {
        bots: bots.map((bot) => ({ id: bot.id, name: bot.name, visibility: bot.visibility, installed: !!bot.installed, createdAt: bot.created_at })),
        actions: actions.slice(0, 50).map((action) => ({ id: action.id, botId: action.bot_id, action: action.action, target: action.target, status: action.status, createdAt: action.created_at })),
      })
      return true
    }
    if (route === 'POST /api/admin/pet/visit/revoke') { json(res, 200, await runtime.social('bot-revoke', { botId: text(data.botId, 100) })); return true }
    if (route === 'POST /api/admin/pet/visit/decide') { json(res, 200, await runtime.social('bot-action-decide', { actionId: text(data.actionId, 100), approve: data.approve === true })); return true }
    if (route === 'GET /api/admin/pet/dispatch') { json(res, 200, { list: pet.dispatches(100) }); return true }
    if (route === 'POST /api/admin/pet/dispatch/poll') { const { pollSkyOnce } = await import('./pet-sky.js'); json(res, 200, { touched: await pollSkyOnce(runtime) }); return true }
    if (route === 'GET /api/admin/pet/approvals') { json(res, 200, { list: pet.pendingApprovals(viewer) }); return true }
    if (route === 'GET /api/admin/pet/runs') { json(res, 200, { list: pet.db().prepare('SELECT * FROM companion_runs ORDER BY started_at DESC LIMIT 100').all() }); return true }
    if (route === 'GET /api/admin/pet/memory') { json(res, 200, { list: pet.memory(data.personaId || pet.defaultPersona()?.id || '', { limit: 200 }) }); return true }
    if (route === 'POST /api/admin/pet/memory') { json(res, 200, pet.remember(data.personaId || pet.defaultPersona()?.id || '', data)); return true }
    if (route === 'POST /api/admin/pet/memory/forget') { json(res, 200, data.id ? pet.forget(viewer, String(data.id)) : pet.forgetAll(viewer, String(data.personaId || ''))); return true }
    if (route === 'GET /api/admin/pet/grants') { json(res, 200, { list: pet.grants(String(url.searchParams.get('personaId') || pet.defaultPersona()?.id || '')) }); return true }
    if (route === 'POST /api/admin/pet/grants') { json(res, 200, pet.grant(viewer, String(data.personaId || ''), data)); return true }
    if (route === 'POST /api/admin/pet/grants/revoke') { json(res, 200, pet.revokeGrant(viewer, String(data.personaId || ''), String(data.tool || ''))); return true }
    json(res, 404, { error: 'unknown pet admin route' }); return true
  }

  if (!pet.enabled()) { json(res, 409, { error: 'PET_DISABLED' }); return true }
  try {
    if (!pet.canUse(viewer)) { json(res, 403, { error: 'PET_MEMBER_LOCKED' }); return true }
    if (route === 'GET /api/pet/status') { json(res, 200, pet.status(viewer)); return true }
    if (route === 'GET /api/pet/personas') { json(res, 200, { list: pet.listPersonas() }); return true }
    if (route === 'GET /api/pet/policy') { json(res, 200, pet.policy(viewer)); return true }
    if (route === 'GET /api/pet/tools') { json(res, 200, { list: pet.tools(viewer) }); return true }
    if (route === 'GET /api/pet/threads') { json(res, 200, { list: pet.listThreads(viewer) }); return true }
    if (route === 'POST /api/pet/threads') { json(res, 200, pet.ensureThread(viewer, data.personaId || null, data)); return true }
    if (route === 'GET /api/pet/approvals') { json(res, 200, { list: pet.pendingApprovals(viewer) }); return true }
    const approval = idOf(/^\/api\/pet\/approvals\/([^/]+)$/)
    if (approval && req.method === 'POST') { json(res, 200, pet.decideApproval(viewer, approval, String(data.decision || 'DENY').toUpperCase())); return true }
    const run = idOf(/^\/api\/pet\/runs\/([^/]+)$/)
    if (run && req.method === 'GET') { const value = pet.getRun(run); if (!value) { json(res, 404, { error: '回合不存在' }); return true } if (viewer.role !== 'OWNER' && value.requestedBy !== viewer.id) { json(res, 403, { error: '无权访问' }); return true } json(res, 200, value); return true }
    if (run && req.method === 'POST') { json(res, 200, pet.cancelRun(viewer, run)); return true }
    const messages = pathname.match(/^\/api\/pet\/threads\/([^/]+)\/messages$/)
    if (messages && req.method === 'GET') { json(res, 200, { list: pet.messages(viewer, decodeURIComponent(messages[1]), Number(url.searchParams.get('after') || 0)) }); return true }
    if (messages && req.method === 'POST') {
      const threadId = decodeURIComponent(messages[1])
      const body = text(data.body, 4000)
      if (!body) { json(res, 400, { error: '说点什么吧' }); return true }
      if (!allowRate(`pet:${viewer.id}`, 30)) { json(res, 429, { error: 'rate limited' }); return true }
      const userMessage = pet.appendUser(viewer, threadId, body)
      setImmediate(() => { runtime.petAgent?.run(viewer, threadId, userMessage).catch(() => {}) })
      json(res, 202, { accepted: true, threadId, messageId: userMessage.id }); return true
    }
    const stream = pathname.match(/^\/api\/pet\/threads\/([^/]+)\/stream$/)
    if (stream && req.method === 'GET') { petStream(runtime, req, res, viewer, decodeURIComponent(stream[1])); return true }
    json(res, 404, { error: 'unknown pet route' }); return true
  } catch (error) {
    json(res, 400, { error: error.message, code: error.code || 'PET_FAILED' }); return true
  }
}

async function handleDht(runtime, req, res, url) {
  if (!runtime.localDht) return false
  const route = `${req.method} ${url.pathname}`
  try {
    if (route === 'GET /api/dht/info') { json(res, 200, await runtime.localDht.info()); return true }
    if (route === 'POST /api/dht/gossip') {
      if (!allowRate(`gossip:${req.socket.remoteAddress}`, 120)) { json(res, 429, { error: 'rate limited' }); return true }
      const body = await readBody(req, 2_000_000)
      json(res, 200, await runtime.localDht.gossip(body.records, body.from))
      return true
    }
    if (route === 'GET /api/dht/records') {
      const keys = String(url.searchParams.get('keys') || '').split(',').map((key) => key.trim()).filter(Boolean).slice(0, 64)
      json(res, 200, { records: runtime.localDht.localRecords(keys) })
      return true
    }
    if (route === 'GET /api/dht/catalog') {
      json(res, 200, { list: await runtime.localDht.catalog(Number(url.searchParams.get('limit')) || 200, { peers: false }) })
      return true
    }
    if (route === 'GET /api/dht/catalog/root') { json(res, 200, await runtime.localDht.catalogRoot()); return true }
    const shard = url.pathname.match(/^\/api\/dht\/catalog\/shard\/([^/]+)$/)
    if (shard && req.method === 'GET') { json(res, 200, runtime.localDht.catalogShard(decodeURIComponent(shard[1]))); return true }
    if (route === 'GET /api/dht/list') {
      const kind = text(url.searchParams.get('kind'), 16).toLowerCase()
      if (!['world', 'blog', 'album', 'live', 'chat'].includes(kind)) throw new Error('unsupported kind')
      json(res, 200, { list: await runtime.localDht.list(kind, Number(url.searchParams.get('limit')) || 200, { peers: false }) })
      return true
    }
    if (route === 'GET /api/dht/assets') {
      if (!allowRate(`dht-assets:${req.socket.remoteAddress}`, 120)) { json(res, 429, { error: 'rate limited' }); return true }
      json(res, 200, {
        records: runtime.localDht.assetRecords({
          fileSha256: text(url.searchParams.get('sha'), 64),
          version: Number(url.searchParams.get('version')) || undefined,
          limit: Number(url.searchParams.get('limit')) || 50,
        }),
      })
      return true
    }
    if (route === 'GET /api/dht/search') {
      if (!allowRate(`dht-search:${req.socket.remoteAddress}`, 120)) { json(res, 429, { error: 'rate limited' }); return true }
      json(res, 200, await runtime.localDht.search(text(url.searchParams.get('q'), 200), { peers: false }))
      return true
    }
    if (route === 'POST /api/dht/peers') {
      const body = await readBody(req)
      json(res, 200, { endpoint: await runtime.localDht.addPeer(body.endpoint, body.publicKey || null) })
      return true
    }
    if (route === 'POST /api/peer/heartbeat') {
      const body = await readBody(req)
      const valid = !!body.publicKey && !!body.payload && !!body.signature && runtime.localDht.verify(body.publicKey, body.payload, body.signature)
      const fresh = valid && Number(body.payload.expiresAt || 0) > Date.now()
      json(res, valid && fresh ? 200 : 400, { received: valid && fresh, ttl: 1 })
      return true
    }
  } catch (error) {
    json(res, 400, { error: error.message })
    return true
  }
  return false
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}


async function handleWhip(runtime, req, res, url) {
  if (!url.pathname.startsWith('/api/live/whip')) return false
  if (!runtime.whip) { json(res, 501, { error: 'OBS 推流未接入' }); return true }
  const route = `${req.method} ${url.pathname}`
  try {
    if (route === 'POST /api/live/whip') {
      // WHIP ingest handshake: OBS posts its SDP offer as the raw body.
      if (!allowRate(`whip:${req.socket.remoteAddress}`, 10)) { json(res, 429, { error: '请求过于频繁' }); return true }
      const token = text(url.searchParams.get('token'), 64)
      if (!/^[a-f0-9]{48}$/.test(token)) { json(res, 401, { error: '推流凭据无效' }); return true }
      const created = await runtime.whip.create(token, await readRawBody(req, 65536))
      res.writeHead(201, { 'content-type': 'application/sdp', location: `/api/live/whip?sessionId=${created.id}` })
      res.end(created.answer)
      return true
    }
    if (route === 'DELETE /api/live/whip') {
      json(res, 200, runtime.whip.stop())
      return true
    }
    if (route === 'POST /api/live/whip/join') {
      // A viewer offers to receive; the response is the SDP answer.
      const data = await readBody(req, 65536)
      const joined = await runtime.whip.join(text(data.peerId, 80), String(data.offer || ''))
      json(res, 200, joined)
      return true
    }
    if (route === 'POST /api/live/whip/candidate') {
      const data = await readBody(req, 65536)
      json(res, 200, await runtime.whip.candidate(text(data.peerId, 80) || 'host', data.candidate))
      return true
    }
    if (route === 'POST /api/live/whip/leave') {
      const data = await readBody(req)
      json(res, 200, runtime.whip.leave(text(data.peerId, 80)))
      return true
    }
    if (route === 'GET /api/live/whip/state') {
      json(res, 200, runtime.whip.info())
      return true
    }
  } catch (error) {
    json(res, 400, { error: error.message })
    return true
  }
  return false
}

export async function handleLocalPublic(runtime, req, res, url) {
  if (!runtime.localAuth || !runtime.localContent) return false
  const route = `${req.method} ${url.pathname}`
  const session = sessionFor(runtime, req)
  const viewer = session?.user || null
  const unlockToken = cookies(req).awsw_unlock || null
  if (await handleWhip(runtime, req, res, url)) return true
  if (await handleDht(runtime, req, res, url)) return true
  try {
    if (route === 'POST /api/private-channel/join') {
      if (!allowRate(`private-join:${req.socket.remoteAddress}`, 20)) { json(res, 429, { error: 'rate limited' }); return true }
      const body = await readBody(req)
      json(res, 200, runtime.redeemPrivateChannelInvite(text(body.channelId, 100), body))
      return true
    }
    if (route === 'GET /api/private-channel/feed') {
      if (!allowRate(`private-feed:${req.socket.remoteAddress}`, 120)) { json(res, 429, { error: 'rate limited' }); return true }
      json(res, 200, await runtime.privateChannelFeed(
        text(url.searchParams.get('channelId'), 100),
        text(url.searchParams.get('token'), 200),
      ))
      return true
    }
  } catch (error) {
    json(res, 400, { error: error.message })
    return true
  }
  const locked = !!runtime.localAccess?.enabled() && !runtime.localAccess.canRead(viewer, unlockToken)
  try {
    if (locked && route === 'GET /api/world') {
      const world = runtime.localContent.world(viewer)
      json(res, 200, { ...world, locked: true, accessHint: runtime.localAccess.hint() })
      return true
    }
    const unlockOpenRoutes = new Set(['GET /api/auth/session', 'POST /api/auth/login', 'POST /api/auth/logout', 'POST /api/auth/world-unlock'])
    if (locked && !unlockOpenRoutes.has(route) && !url.pathname.startsWith('/rss/subscribe/')) {
      json(res, 403, { error: 'WORLD_PASSWORD_REQUIRED' })
      return true
    }
    if (await handleFeed(runtime, req, res, url, { viewer, session })) return true
    if (await handlePet(runtime, req, res, url, { viewer, session })) return true
    if (url.pathname.startsWith('/api/admin/')) {
      if (!viewer || viewer.role !== 'OWNER') { json(res, 403, { error: '仅主人可访问' }); return true }
      if (req.method !== 'GET') requireCsrf(req, session)
      const data = req.method === 'GET' ? {} : await readBody(req, 1_100_000)
      if (route === 'GET /api/admin/summary') {
        json(res, 200, {
          worldId: runtime.store.get('world_id'),
          users: runtime.localAuth.listUsers().length,
          contents: runtime.store.db.prepare("SELECT COUNT(*) AS n FROM contents WHERE status='PUBLISHED' AND deleted_at IS NULL").get().n,
          rooms: runtime.store.db.prepare("SELECT COUNT(*) AS n FROM chat_rooms WHERE status='ACTIVE'").get().n,
          subscriptions: runtime.localReader.subscriptions().length,
          points: runtime.store.db.prepare('SELECT COUNT(*) AS n FROM world_point_accounts').get().n,
          settings: runtime.localContent.worldSettings(),
          access: runtime.localAccess.status(),
          search: runtime.localIndex.status(),
          rss: { enabled: runtime.localRss.enabled(), publicEnabled: runtime.localRss.publicEnabled(), contentMode: runtime.store.setting('rss_content_mode', 'SUMMARY'), itemLimit: runtime.localRss.limit() },
        }); return true
      }
      if (route === 'POST /api/admin/world-settings') { json(res, 200, runtime.localContent.updateSettings(viewer.id, data)); return true }
      if (route === 'POST /api/admin/contents') { const result = runtime.localContent.create(viewer.id, data); refreshSearch(runtime, viewer.id); json(res, 200, result); return true }
      if (route === 'POST /api/admin/invites') { json(res, 200, runtime.localAuth.createInvite(viewer.id, data)); return true }
      if (route === 'POST /api/admin/access-password') { json(res, 200, data.enabled === false ? runtime.localAccess.disable(viewer.id) : runtime.localAccess.setPassword(viewer.id, data)); return true }
      if (route === 'POST /api/admin/points/rules') { json(res, 200, runtime.localPoints.updateRule(viewer.id, data)); return true }
      if (route === 'POST /api/admin/points/content-price') { json(res, 200, runtime.localPaid.setContentPrice(viewer.id, text(data.contentId, 80), data.price)); return true }
      if (route === 'POST /api/admin/points/file-price') { json(res, 200, runtime.localPaid.setFilePrice(viewer.id, text(data.fileId, 80), data.price)); return true }
      if (route === 'GET /api/admin/points/paid-summary') { json(res, 200, { summary: runtime.localPaid.summary() }); return true }
      if (route === 'POST /api/admin/points/packages') { json(res, 200, runtime.localPayment.createPackage(viewer.id, data)); return true }
      if (route === 'POST /api/admin/payment-config') { json(res, 200, await runtime.localPayment.setConfig(viewer.id, data)); return true }
      if (route === 'POST /api/admin/rss/settings') {
        for (const [key, value] of Object.entries({ rss_enabled: data.enabled, rss_public_enabled: data.publicEnabled, rss_content_mode: data.contentMode, rss_item_limit: data.itemLimit })) if (value !== undefined) runtime.store.setSetting(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
        json(res, 200, { enabled: runtime.localRss.enabled(), publicEnabled: runtime.localRss.publicEnabled() }); return true
      }
      if (route === 'POST /api/admin/rss/token') { json(res, 200, runtime.localRss.createToken(viewer.id, data)); return true }
      if (route === 'POST /api/admin/search-settings') { json(res, 200, runtime.localIndex.updateSettings(viewer.id, data)); return true }
      if (route === 'POST /api/admin/search-rebuild') { json(res, 200, runtime.localIndex.rebuild(viewer.id)); return true }
      if (route === 'POST /api/admin/private-channels') { json(res, 200, runtime.createPrivateChannel(viewer, data)); return true }
      if (route === 'GET /api/admin/private-channels') { json(res, 200, { list: runtime.privateChannels(viewer) }); return true }
      const channelInvite = url.pathname.match(/^\/api\/admin\/private-channels\/([^/]+)\/invite$/)
      if (channelInvite && req.method === 'POST') { json(res, 200, runtime.createPrivateChannelInvite(viewer, decodeURIComponent(channelInvite[1]))); return true }
      const channelPublish = url.pathname.match(/^\/api\/admin\/private-channels\/([^/]+)\/publish$/)
      if (channelPublish && req.method === 'POST') { json(res, 200, await runtime.publishPrivateChannelCard(viewer, decodeURIComponent(channelPublish[1]))); return true }
      if (route === 'POST /api/admin/ai/weekly') { json(res, 200, await runtime.aiWeekly(viewer, data)); return true }
      if (route === 'POST /api/admin/ai/content') { json(res, 200, await runtime.aiContent(viewer, data)); return true }
      if (route === 'POST /api/admin/ai/import-articles') { json(res, 200, await runtime.importAiworkinArticles(viewer)); return true }
      if (route === 'POST /api/admin/profile/publish') { json(res, 200, await runtime.publishProfile(data)); return true }
      if (route === 'POST /api/admin/profile/heartbeat') { json(res, 200, await runtime.heartbeatProfile()); return true }
      if (route === 'DELETE /api/admin/profile') { json(res, 200, await runtime.removeProfile()); return true }
      if (route === 'POST /api/admin/reader/subscriptions') { json(res, 200, await runtime.localReader.addSubscription(viewer.id, data)); return true }
      const adminRefresh = url.pathname.match(/^\/api\/admin\/reader\/subscriptions\/([^/]+)\/refresh$/)
      if (adminRefresh && req.method === 'POST') { json(res, 200, await runtime.localReader.refresh(viewer.id, decodeURIComponent(adminRefresh[1]))); return true }
      if (route === 'GET /api/admin/users') { json(res, 200, { list: runtime.localAuth.listUsers() }); return true }
      if (route === 'POST /api/admin/users/status') { const result = runtime.localAuth.setStatus(text(data.userId, 100), text(data.status, 16).toUpperCase()); if (result.status !== 'ACTIVE') runtime.localAuth.bindAiworkin(result.id, null); json(res, 200, result); return true }
      if (route === 'POST /api/admin/users') { json(res, 200, runtime.localAuth.createMember(viewer.id, data)); return true }
      if (route === 'GET /api/admin/invites') { json(res, 200, { list: runtime.localAuth.listInvites() }); return true }
      if (route === 'GET /api/admin/contents') { json(res, 200, { list: runtime.store.db.prepare("SELECT * FROM contents WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 200").all() }); return true }
      const adminContent = url.pathname.match(/^\/api\/admin\/contents\/([^/]+)$/)
      if (adminContent && (req.method === 'PUT' || req.method === 'POST')) { const result = runtime.localContent.update(viewer.id, { ...data, id: decodeURIComponent(adminContent[1]) }); refreshSearch(runtime, viewer.id); json(res, 200, result); return true }
      if (adminContent && req.method === 'DELETE') { const result = runtime.localContent.remove(viewer.id, decodeURIComponent(adminContent[1])); refreshSearch(runtime, viewer.id); json(res, 200, result); return true }
      if (route === 'GET /api/admin/chat-rooms') { json(res, 200, { list: runtime.localSocial.rooms(viewer) }); return true }
      if (route === 'POST /api/admin/chat-rooms') { json(res, 200, runtime.localSocial.createRoom(viewer.id, data)); return true }
      const adminRoom = url.pathname.match(/^\/api\/admin\/chat-rooms\/([^/]+)\/(archive|close|live|mute|update|remove-member)$/)
      if (adminRoom && req.method === 'POST') {
        const roomId = decodeURIComponent(adminRoom[1])
        if (adminRoom[2] === 'archive') json(res, 200, runtime.localSocial.archiveRoom(viewer.id, roomId))
        else if (adminRoom[2] === 'close') json(res, 200, runtime.localSocial.closeRoom(viewer.id, roomId))
        else if (adminRoom[2] === 'live') json(res, 200, runtime.localSocial.bindLiveRoom(viewer.id, roomId, data.liveSessionId))
        else if (adminRoom[2] === 'mute') json(res, 200, runtime.localSocial.muteMember(viewer.id, roomId, text(data.userId, 100), data.muted !== false))
        else if (adminRoom[2] === 'remove-member') json(res, 200, runtime.localSocial.removeRoomMember(viewer.id, roomId, text(data.userId, 100)))
        else json(res, 200, runtime.localSocial.updateRoom(viewer.id, roomId, data))
        return true
      }
      if (route === 'POST /api/admin/mystery/posts/delete') { json(res, 200, runtime.localSocial.deleteGroupPost(viewer, text(data.postId, 100))); return true }
      if (route === 'POST /api/admin/mystery/groups/delete') { json(res, 200, runtime.localSocial.deleteGroup(viewer.id, text(data.groupId, 100))); return true }
      if (route === 'POST /api/admin/mystery/activities/delete') { json(res, 200, runtime.localSocial.deleteActivity(viewer.id, text(data.activityId, 100))); return true }
      if (route === 'GET /api/admin/mystery') { json(res, 200, { mystery: runtime.localSocial.mystery(viewer), groups: runtime.store.db.prepare('SELECT * FROM mystery_groups ORDER BY created_at').all(), activities: runtime.store.db.prepare('SELECT * FROM mystery_activities ORDER BY start_at').all() }); return true }
      if (route === 'POST /api/admin/mystery') { json(res, 200, runtime.localSocial.createMystery(viewer.id, data)); return true }
      if (route === 'POST /api/admin/mystery/groups') { json(res, 200, runtime.localSocial.createGroup(viewer.id, text(data.mysteryId, 100), data)); return true }
      if (route === 'POST /api/admin/mystery/activities') { json(res, 200, runtime.localSocial.createActivity(viewer.id, text(data.mysteryId, 100), data)); return true }
      if (route === 'POST /api/admin/mystery/activities/status') { json(res, 200, runtime.localSocial.setActivityStatus(viewer.id, text(data.activityId, 100), text(data.status, 16).toUpperCase())); return true }
      if (route === 'GET /api/admin/reader/subscriptions') { json(res, 200, { list: runtime.localReader.subscriptions() }); return true }
      const adminSubscription = url.pathname.match(/^\/api\/admin\/reader\/subscriptions\/([^/]+)$/)
      if (adminSubscription && req.method === 'DELETE') { json(res, 200, runtime.localReader.removeSubscription(viewer.id, decodeURIComponent(adminSubscription[1]))); return true }
      if (route === 'GET /api/admin/reader/items') { json(res, 200, { list: runtime.localReader.items(viewer.id, url.searchParams.get('subscriptionId') || null) }); return true }
      if (route === 'POST /api/admin/reader/read') { json(res, 200, runtime.localReader.mark(viewer.id, text(data.itemId, 120), data.read !== false, !!data.starred)); return true }
      if (route === 'GET /api/admin/reader/opml') { res.writeHead(200, { 'content-type': 'text/x-opml; charset=utf-8', 'cache-control': 'no-store' }); res.end(await runtime.localReader.opml()); return true }
      if (route === 'POST /api/admin/reader/opml') { json(res, 200, await runtime.localReader.importOpml(viewer.id, data.opml || '')); return true }
      if (route === 'GET /api/admin/points/accounts') { json(res, 200, { list: runtime.localAuth.listUsers().filter((user) => user.role === 'MEMBER').map((user) => ({ user, account: runtime.localPoints.publicAccount(user.id) })) }); return true }
      if (route === 'GET /api/admin/points/ledger') { json(res, 200, { list: runtime.localPoints.ledger(text(url.searchParams.get('userId'), 100)) }); return true }
      if (route === 'POST /api/admin/points/adjust') { json(res, 200, runtime.localPoints.adjust(viewer.id, text(data.userId, 100), Number(data.delta), text(data.note, 500))); return true }
      if (route === 'POST /api/admin/points/activity-attendance') { json(res, 200, runtime.localSocial.markAttendance(viewer.id, text(data.activityId, 100), text(data.userId, 100))); return true }
      if (route === 'GET /api/admin/points/rewards') { json(res, 200, { list: runtime.localPoints.rewards() }); return true }
      if (route === 'POST /api/admin/points/rewards') { json(res, 200, runtime.localPoints.createReward(viewer.id, data)); return true }
      if (route === 'GET /api/admin/points/redemptions') { json(res, 200, { list: runtime.localPoints.redemptions() }); return true }
      const adminRedemption = url.pathname.match(/^\/api\/admin\/points\/redemptions\/([^/]+)\/(fulfill|cancel)$/)
      if (adminRedemption && req.method === 'POST') {
        const redemptionId = decodeURIComponent(adminRedemption[1])
        json(res, 200, adminRedemption[2] === 'fulfill' ? runtime.localPoints.fulfillRedemption(viewer.id, redemptionId) : runtime.localPoints.cancelRedemption(viewer.id, redemptionId))
        return true
      }
      if (route === 'GET /api/admin/points/orders') { json(res, 200, { list: runtime.localPayment.orders() }); return true }
      const adminCloseOrder = url.pathname.match(/^\/api\/admin\/points\/orders\/([^/]+)\/close$/)
      if (adminCloseOrder && req.method === 'POST') { json(res, 200, await runtime.localPayment.closeOrder(decodeURIComponent(adminCloseOrder[1]), viewer.id)); return true }
      if (route === 'GET /api/admin/rss/tokens') { json(res, 200, { list: runtime.localRss.tokens() }); return true }
      if (route === 'POST /api/admin/rss/revoke') { json(res, 200, runtime.localRss.revokeToken(viewer.id, text(data.id, 120))); return true }
      if (route === 'GET /api/admin/sensitive-rules') { json(res, 200, { list: runtime.localSocial.sensitiveRules() }); return true }
      if (route === 'POST /api/admin/sensitive-rules') { json(res, 200, runtime.localSocial.addSensitiveRule(viewer.id, data)); return true }
      if (route === 'GET /api/admin/sensitive-hits') { json(res, 200, { list: runtime.localSocial.sensitiveHits() }); return true }
      if (route === 'GET /api/admin/profile') { json(res, 200, await runtime.localPlatform.profile()); return true }
      if (route === 'GET /api/admin/aiworkin/status') { json(res, 200, runtime.ownerConnectionStatus?.() || { connected: false }); return true }
      if (route === 'GET /api/admin/live-settings') { json(res, 200, { iceServers: runtime.liveIceServers?.() || [] }); return true }
      if (route === 'POST /api/admin/live-settings') { json(res, 200, { iceServers: runtime.setLiveIceServers?.(data.iceServers) || [] }); return true }
      if (route === 'GET /api/admin/dht/status') { json(res, 200, runtime.localDht ? { settings: { worldSeq: Number(runtime.store.setting('dht_world_seq', '0')), publishAckAt: Number(runtime.store.setting('dht_publish_ack_at', '0')) || null, bootstrap: runtime.store.setting('dht_bootstrap', '[]') }, peers: await runtime.localDht.peers(), records: runtime.store.db.prepare('SELECT kind,COUNT(*) AS n FROM dht_records GROUP BY kind').all(), display: runtime.localDht.displayConfig() } : { settings: {}, peers: [], records: [], display: {} }); return true }
      if (route === 'POST /api/admin/dht/publish') { if (!runtime.localDht) throw new Error('分布式索引未初始化'); json(res, 200, await runtime.localDht.publishWorld()); return true }
      if (route === 'POST /api/admin/dht/refresh') { if (!runtime.localDht) throw new Error('分布式索引未初始化'); json(res, 200, await runtime.localDht.refreshPeers()); return true }
      if (route === 'POST /api/admin/dht/repair') { if (!runtime.localDht) throw new Error('分布式索引未初始化'); json(res, 200, await runtime.localDht.repair()); return true }
      if (route === 'POST /api/admin/dht/bootstrap') { runtime.store.setSetting('dht_bootstrap', JSON.stringify(Array.isArray(data.endpoints) ? data.endpoints.slice(0, 32) : [])); json(res, 200, { endpoints: JSON.parse(runtime.store.setting('dht_bootstrap', '[]')) }); return true }
      if (route === 'GET /api/admin/display-rules') { json(res, 200, runtime.localDht?.displayConfig?.() || {}); return true }
      if (route === 'POST /api/admin/display-rules') { if (!runtime.localDht) throw new Error('分布式索引未初始化'); json(res, 200, runtime.localDht.updateDisplay(data)); return true }
      if (route === 'GET /api/admin/ddns/status') { if (!runtime.localDdns) throw new Error('DDNS 未初始化'); json(res, 200, await runtime.localDdns.status()); return true }
      if (route === 'POST /api/admin/ddns/settings') { if (!runtime.localDdns) throw new Error('DDNS 未初始化'); json(res, 200, await runtime.localDdns.saveSettings(data)); return true }
      if (route === 'POST /api/admin/ddns/sync') { if (!runtime.localDdns) throw new Error('DDNS 未初始化'); json(res, 200, await runtime.localDdns.sync()); return true }
      if (route === 'POST /api/admin/ddns/clear') { if (!runtime.localDdns) throw new Error('DDNS 未初始化'); json(res, 200, runtime.localDdns.clearCredentials()); return true }
      json(res, 404, { error: 'not found' }); return true
    }
    if (url.pathname.startsWith('/dht/')) {
      // 只做索引副本的节点（本地搜索关闭）也要能服务 gossip 复制来的分片。
      if (!runtime.localIndex.settings().enabled && !runtime.localDht?.hasReplicas?.()) { json(res, 404, { error: '搜索索引未开启' }); return true }
      const send = (body) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60' }); res.end(JSON.stringify(body)) }
      if (route === 'GET /dht/health') { send({ ok: true, worldId: runtime.store.get('world_id'), version: runtime.localIndex.settings().indexVersion }); return true }
      if (route === 'GET /dht/search/head') {
        const tokenHash = url.searchParams.get('tokenHash') || ''
        const row = runtime.localIndex.dhtHead(tokenHash) || runtime.localDht?.replicaHead?.(tokenHash)
        if (!row) { json(res, 404, { error: 'not found' }); return true }
        send(row); return true
      }
      if (route === 'GET /dht/search/shard') {
        const tokenHash = url.searchParams.get('tokenHash') || ''
        const bucket = Number(url.searchParams.get('bucket') || 0)
        const row = runtime.localIndex.dhtShard(tokenHash, bucket) || runtime.localDht?.replicaShard?.(tokenHash, bucket)
        if (!row) { json(res, 404, { error: 'not found' }); return true }
        let postings = []
        if (Array.isArray(row.postings)) postings = row.postings
        else try { postings = JSON.parse(String(row.postings)) } catch {}
        send({ ...row, postings }); return true
      }
      if (route === 'GET /dht/search/doc') {
        const docHash = url.searchParams.get('docHash') || ''
        const row = runtime.localIndex.dhtDoc(docHash) || runtime.localDht?.replicaDoc?.(docHash)
        if (!row) { json(res, 404, { error: 'not found' }); return true }
        send(row); return true
      }
      if (route === 'GET /dht/provider') {
        const worldHash = url.searchParams.get('worldHash') || ''
        const row = runtime.localIndex.dhtProvider(worldHash) || runtime.localDht?.replicaProvider?.(worldHash)
        if (!row) { json(res, 404, { error: 'not found' }); return true }
        send(row); return true
      }
      if (route === 'GET /dht/catalog/root') { const row = runtime.localIndex.dhtRoot(); if (!row) { json(res, 404, { error: 'not found' }); return true } send(row); return true }
      if (route === 'GET /dht/catalog/shard') { send({ list: runtime.localIndex.dhtCatalog(url.searchParams.get('shardKey') || 'local') }); return true }
      json(res, 404, { error: 'not found' }); return true
    }
    if (route === 'GET /api/world') { json(res, 200, runtime.localContent.world(viewer)); return true }
    if (route === 'GET /api/auth/session') {
      json(res, 200, { user: viewer ? runtime.localAuth.publicUser(viewer) : null, csrf: cookies(req).awsw_csrf || null, ownerConfigured: runtime.localAuth.hasOwner(), locked, accessHint: runtime.localAccess?.hint() || '' })
      return true
    }
    if (route === 'POST /api/auth/world-unlock') {
      if (!runtime.localAccess?.enabled()) { json(res, 200, { ok: true, enabled: false }); return true }
      const result = runtime.localAccess.unlock((await readBody(req)).password, req.socket.remoteAddress)
      const maxAge = Math.max(0, Math.floor((result.expiresAt - Date.now()) / 1000))
      res.setHeader('set-cookie', `awsw_unlock=${encodeURIComponent(result.token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`)
      json(res, 200, { ok: true, expiresAt: result.expiresAt })
      return true
    }
    if (route === 'POST /api/auth/login') {
      const data = await readBody(req)
      const result = runtime.localAuth.login(data.username, data.password, { ip: req.socket.remoteAddress })
      setAuthCookies(res, result.token, result.csrf, result.expiresAt)
      json(res, 200, { user: result.user, csrf: result.csrf, expiresAt: result.expiresAt })
      return true
    }
    if (route === 'POST /api/auth/register') {
      const data = await readBody(req)
      const user = runtime.localAuth.register(data)
      json(res, 200, { user })
      return true
    }
    if (route === 'POST /api/account/bind-code') {
      requireCsrf(req, session)
      const data = await readBody(req)
      const user = await runtime.bindAiworkin(viewer, data.code)
      json(res, 200, { user })
      return true
    }
    if (route === 'DELETE /api/account/bind-code') {
      requireCsrf(req, session)
      json(res, 200, { user: runtime.unbindAiworkin(viewer) })
      return true
    }
    if (route.startsWith('/api/ai/') && !viewer) { json(res, 401, { error: '请先登录' }); return true }
    if (route === 'GET /api/ai/models') { json(res, 200, await runtime.aiModels(viewer)); return true }
    if (route === 'POST /api/ai/chat') {
      requireCsrf(req, session)
      const data = await readBody(req)
      json(res, 200, await runtime.aiChat(viewer, data))
      return true
    }
    if (route === 'GET /api/ai/sessions') { json(res, 200, { list: runtime.aiSessions(viewer) }); return true }
    const aiSession = url.pathname.match(/^\/api\/ai\/sessions\/([^/]+)$/)
    if (aiSession && req.method === 'GET') { json(res, 200, runtime.aiSession(viewer, decodeURIComponent(aiSession[1]))); return true }
    if (aiSession && req.method === 'DELETE') {
      requireCsrf(req, session)
      json(res, 200, runtime.aiDeleteSession(viewer, decodeURIComponent(aiSession[1])))
      return true
    }
    if (route.startsWith('/api/world-events') && !viewer) { json(res, 401, { error: '请先登录' }); return true }
    if (route === 'GET /api/world-events') { json(res, 200, { list: runtime.worldEvents(viewer), unread: runtime.worldEventUnread(viewer) }); return true }
    if (route === 'POST /api/world-events/sync') {
      requireCsrf(req, session)
      json(res, 200, await runtime.syncWorldEvents())
      return true
    }
    const eventRead = url.pathname.match(/^\/api\/world-events\/([^/]+)\/read$/)
    if (eventRead && req.method === 'POST') {
      requireCsrf(req, session)
      json(res, 200, runtime.readWorldEvent(viewer, decodeURIComponent(eventRead[1])))
      return true
    }
    if (route.startsWith('/api/joint-events') && !viewer) { json(res, 401, { error: '请先登录' }); return true }
    if (route === 'GET /api/joint-events') { json(res, 200, { list: runtime.jointEvents(viewer) }); return true }
    if (route === 'POST /api/joint-events/sync') {
      requireCsrf(req, session)
      json(res, 200, await runtime.syncJointEvents())
      return true
    }
    if (route === 'POST /api/joint-events/tickets/verify') {
      requireCsrf(req, session)
      json(res, 200, runtime.verifyJointTicket((await readBody(req)).ticket))
      return true
    }
    if (route === 'POST /api/joint-events') {
      requireCsrf(req, session)
      json(res, 200, await runtime.createJointEvent(viewer, await readBody(req)))
      return true
    }
    const jointJoin = url.pathname.match(/^\/api\/joint-events\/([^/]+)\/join$/)
    if (jointJoin && req.method === 'POST') {
      requireCsrf(req, session)
      json(res, 200, await runtime.joinJointEvent(viewer, decodeURIComponent(jointJoin[1])))
      return true
    }
    const jointTicket = url.pathname.match(/^\/api\/joint-events\/([^/]+)\/ticket$/)
    if (jointTicket && req.method === 'GET') { json(res, 200, runtime.jointTicket(viewer, decodeURIComponent(jointTicket[1]))); return true }
    const jointEvent = url.pathname.match(/^\/api\/joint-events\/([^/]+)$/)
    if (jointEvent && req.method === 'DELETE') {
      requireCsrf(req, session)
      json(res, 200, await runtime.cancelJointEvent(viewer, decodeURIComponent(jointEvent[1])))
      return true
    }
    if (route.startsWith('/api/private-channels') && !viewer) { json(res, 401, { error: '请先登录' }); return true }
    if (route === 'GET /api/private-channels') { json(res, 200, { subscriptions: runtime.channelSubscriptions(), cards: runtime.channelCards() }); return true }
    if (route === 'POST /api/private-channels/sync-cards') {
      requireCsrf(req, session)
      json(res, 200, await runtime.syncChannelCards())
      return true
    }
    if (route === 'POST /api/private-channels/join') {
      requireCsrf(req, session)
      json(res, 200, await runtime.joinPrivateChannel(viewer, await readBody(req)))
      return true
    }
    const channelSync = url.pathname.match(/^\/api\/private-channels\/([^/]+)\/sync$/)
    if (channelSync && req.method === 'POST') {
      requireCsrf(req, session)
      json(res, 200, await runtime.syncPrivateChannel(viewer, decodeURIComponent(channelSync[1])))
      return true
    }
    const channelMessages = url.pathname.match(/^\/api\/private-channels\/([^/]+)\/messages$/)
    if (channelMessages && req.method === 'GET') { json(res, 200, { list: runtime.privateChannelMessages(viewer, decodeURIComponent(channelMessages[1])) }); return true }
    if (route === 'POST /api/auth/logout') {
      const token = sessionToken(req)
      runtime.localAuth.logout(token, session)
      clearAuthCookies(res)
      json(res, 200, { ok: true })
      return true
    }
    if (url.pathname === '/rss.xml' || url.pathname === '/rss/world.xml' || url.pathname === '/rss/blog.xml' || url.pathname === '/rss/album.xml' || /^\/rss\/mystery\/[^/]+\.xml$/.test(url.pathname)) {
      if (req.method !== 'GET' || !runtime.localRss) return false
      if (!runtime.localRss.enabled()) { json(res, 404, { error: 'RSS 未开启' }); return true }
      if (runtime.localRss.passwordEnabled() || !runtime.localRss.publicEnabled()) { json(res, 403, { error: '公开 RSS 未开启' }); return true }
      const type = url.pathname === '/rss/blog.xml' ? 'BLOG' : url.pathname === '/rss/album.xml' ? 'ALBUM' : url.pathname.startsWith('/rss/mystery/') ? 'MYSTERY' : 'WORLD'
      const id = type === 'MYSTERY' ? decodeURIComponent(url.pathname.split('/')[3].replace(/\.xml$/, '')) : null
      const xml = runtime.localRss.generate(type, viewer, id)
      const etag = etagFor(xml); const lastModified = runtime.localRss.lastModified(type, viewer, id)
      if (notModified(req, etag, lastModified)) { res.writeHead(304, { etag, 'cache-control': 'public, max-age=60', 'referrer-policy': 'no-referrer' }); res.end(); return true }
      res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=60', etag, 'last-modified': new Date(lastModified || Date.now()).toUTCString(), 'referrer-policy': 'no-referrer' })
      res.end(xml)
      return true
    }
    const tokenFeed = url.pathname.match(/^\/rss\/subscribe\/([^/]+)\.xml$/)
    if (tokenFeed && req.method === 'GET') {
      if (!runtime.localRss) return false
      const rawToken = decodeURIComponent(tokenFeed[1])
      const resolved = runtime.localRss.resolveToken(rawToken)
      if (!resolved) { json(res, 401, { error: 'RSS Token 无效' }); return true }
      const xml = runtime.localRss.generate(resolved.token.feed_type, resolved.user, resolved.token.feed_id, { token: rawToken })
      const etag = etagFor(xml); const lastModified = runtime.localRss.lastModified(resolved.token.feed_type, resolved.user, resolved.token.feed_id)
      if (notModified(req, etag, lastModified)) { res.writeHead(304, { etag, 'cache-control': 'private, max-age=60', 'referrer-policy': 'no-referrer' }); res.end(); return true }
      res.writeHead(200, { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'private, max-age=60', etag, 'last-modified': new Date(lastModified || Date.now()).toUTCString(), 'referrer-policy': 'no-referrer' })
      res.end(xml)
      return true
    }
    const publicMedia = url.pathname.match(/^\/rss\/media\/public\/([^/]+)\/([^/]+)$/)
    if (publicMedia && req.method === 'GET') {
      await serveContentImage(runtime, res, decodeURIComponent(publicMedia[1]), decodeURIComponent(publicMedia[2]), null)
      return true
    }
    const tokenMedia = url.pathname.match(/^\/rss\/media\/([^/]+)\/([^/]+)\/([^/]+)$/)
    if (tokenMedia && req.method === 'GET') {
      await serveContentImage(runtime, res, decodeURIComponent(tokenMedia[2]), decodeURIComponent(tokenMedia[3]), decodeURIComponent(tokenMedia[1]))
      return true
    }
    if (route === 'GET /api/gallery') {
      const list = [...runtime.localContent.list('gallery', viewer, 100), ...runtime.localContent.list('video', viewer, 100)]
      json(res, 200, { list })
      return true
    }
    if (route === 'GET /api/files') { json(res, 200, { list: allowedFiles(runtime, viewer).map((file) => ({ ...file, downloadPrice: runtime.localPaid ? runtime.localPaid.filePrice(file.id) : 0, unlocked: runtime.localPaid ? runtime.localPaid.fileAccess(file.id, viewer).unlocked : true })) }); return true }
    if (url.pathname.startsWith('/api/files/') && req.method === 'GET') { await serveAllowedFile(runtime, req, res, url); return true }
    if (route === 'GET /api/live') {
      const room = runtime.localSocial?.activeLiveRoom?.() || null
      const status = runtime.room?.status || { active: false, supported: false }
      const whip = runtime.whip?.info?.() || { active: false, sessionId: null }
      json(res, 200, { ...status, active: whip.active || !!status.active, sessionId: whip.sessionId || status.sessionId || null, whipActive: whip.active, readOnly: true, chatRoomId: room?.id || null, chatRoomName: room?.name || null, iceServers: runtime.liveIceServers?.() || [], message: '网页仅只读观看，不采集摄像头或麦克风。' })
      return true
    }
    if (route === 'GET /api/live/topology') {
      const row = runtime.store.db.prepare("SELECT * FROM live_sessions WHERE status='ACTIVE' ORDER BY created_at DESC LIMIT 1").get()
      let topology = null
      try { topology = row?.topology_json ? JSON.parse(row.topology_json) : null } catch {}
      json(res, 200, { topology, sessionId: row?.id || null, relayOptIn: viewer ? runtime.store.setting('relay_optin:' + viewer.id, '0') === '1' : false })
      return true
    }
    if (route === 'POST /api/live/topology') {
      requireCsrf(req, session)
      const data = await readBody(req)
      const measuredKbps = Number(data.measuredKbps) || 0
      if (measuredKbps <= 0) throw new Error('需要实测上行')
      const bitrateKbps = Math.max(200, Number(data.bitrateKbps) || 2500)
      const uplink = effectiveUplink(measuredKbps * 1000) / 1000
      const rootCapacity = Math.min(8, Math.max(1, Math.floor(uplink * 0.6 / bitrateKbps)))
      const childCapacity = Math.min(4, Math.max(0, Math.floor(uplink * 0.6 / bitrateKbps)))
      const topology = allocateTopology({ rootCapacity, childCapacity })
      const row = runtime.store.db.prepare("SELECT id FROM live_sessions WHERE status='ACTIVE' ORDER BY created_at DESC LIMIT 1").get()
      if (row) runtime.store.db.prepare('UPDATE live_sessions SET topology_json=? WHERE id=?').run(JSON.stringify(topology), row.id)
      json(res, 200, { topology, sessionId: row?.id || null })
      return true
    }
    if (route === 'POST /api/live/relay-optin') {
      requireCsrf(req, session)
      if (!viewer) throw new Error('请先登录')
      const data = await readBody(req)
      runtime.store.setSetting('relay_optin:' + viewer.id, data.enabled ? '1' : '0')
      json(res, 200, { relayOptIn: !!data.enabled })
      return true
    }
    if (route === 'GET /api/call') {
      const row = runtime.store.db.prepare("SELECT id,title,mode,created_at FROM live_sessions WHERE status='LIVE' AND mode='CALL' ORDER BY created_at DESC LIMIT 1").get()
      const participants = row ? runtime.store.db.prepare('SELECT peer_id,last_seen_at FROM live_viewers WHERE session_id=? AND last_seen_at>?').all(row.id, Date.now() - 60_000) : []
      json(res, 200, { active: !!row, session: row ? { id: row.id, title: row.title, createdAt: row.created_at } : null, participants: participants.map((item) => item.peer_id), cap: Math.max(2, Math.min(6, Number(runtime.store.setting('call_max_participants', '6')) || 6)) })
      return true
    }
    if (route === 'POST /api/call') {
      requireCsrf(req, session)
      const data = await readBody(req)
      const current = runtime.store.db.prepare("SELECT id FROM live_sessions WHERE status='LIVE' AND mode='CALL' ORDER BY created_at DESC LIMIT 1").get()
      if (!current) {
        const id = 'call_' + Math.random().toString(36).slice(2, 10)
        runtime.live.start({ id, title: String(data.title || '连麦').slice(0, 60) }, 'CALL')
      }
      const row = runtime.store.db.prepare("SELECT id FROM live_sessions WHERE status='LIVE' AND mode='CALL' ORDER BY created_at DESC LIMIT 1").get()
      json(res, 200, { sessionId: row.id })
      return true
    }
    if (route === 'POST /api/call/join') {
      requireCsrf(req, session)
      const data = await readBody(req)
      json(res, 200, runtime.live.join(text(data.sessionId, 80), text(data.peerId, 80), !!data.sender))
      return true
    }
    if (route === 'POST /api/call/signal') {
      requireCsrf(req, session)
      const data = await readBody(req)
      json(res, 200, runtime.live.send(text(data.sessionId, 80), text(data.sender, 80), text(data.recipient, 80), text(data.kind, 12), data.payload))
      return true
    }
    if (route === 'GET /api/call/poll') {
      const sessionId = text(url.searchParams.get('sessionId'), 80)
      const peerId = text(url.searchParams.get('peer'), 80)
      json(res, 200, runtime.live.poll(sessionId, peerId, Number(url.searchParams.get('after')) || 0))
      return true
    }
    if (route === 'POST /api/call/leave') {
      requireCsrf(req, session)
      const data = await readBody(req)
      json(res, 200, runtime.live.leave(text(data.sessionId, 80), text(data.peerId, 80)))
      return true
    }
    if (route === 'GET /api/rss/feeds') {
      if (!runtime.localRss) { json(res, 200, { list: [] }); return true }
      json(res, 200, { list: runtime.localRss.clientFeeds(viewer), enabled: runtime.localRss.enabled(), publicEnabled: runtime.localRss.publicEnabled() })
      return true
    }
    if (route === 'GET /api/rss/items') {
      if (!viewer) throw new Error('请先登录')
      const type = text(url.searchParams.get('feed'), 16).toUpperCase() || 'WORLD'
      const id = url.searchParams.get('id') || null
      json(res, 200, { list: runtime.localRss.ownItems(viewer, type, id) })
      return true
    }
    if (route === 'POST /api/rss/read') {
      requireCsrf(req, session)
      const data = await readBody(req)
      json(res, 200, runtime.localRss.markOwnRead(viewer, data.feed || 'WORLD', data.id || null, data.itemId, data.read !== false, !!data.starred))
      return true
    }
    if (route === 'GET /api/contents') {
      json(res, 200, { list: runtime.localContent.list(url.searchParams.get('kind') || null, viewer) })
      return true
    }
    const contentMatch = url.pathname.match(/^\/api\/contents\/([^/]+)$/)
    if (contentMatch && req.method === 'GET') {
      const row = runtime.localContent.get(decodeURIComponent(contentMatch[1]), viewer)
      // 付费阅读：未解锁时只回摘要与价格，正文不外发。
      const access = runtime.localPaid ? runtime.localPaid.contentAccess(row.id, viewer) : { price: 0, unlocked: true }
      if (!access.unlocked) {
        json(res, 200, {
          id: row.id, kind: row.kind, title: row.title, visibility: row.visibility,
          createdAt: row.created_at, updatedAt: row.updated_at, locked: true, readPrice: access.price,
          body: String(row.body || '').slice(0, 160),
        })
        return true
      }
      json(res, 200, { ...row, locked: false, readPrice: access.price })
      return true
    }
    const contentUnlockMatch = url.pathname.match(/^\/api\/contents\/([^/]+)\/unlock$/)
    if (contentUnlockMatch && req.method === 'POST') {
      requireCsrf(req, session)
      if (!viewer) throw new Error('请先登录')
      json(res, 200, { ...runtime.localPaid.unlockContent(viewer, decodeURIComponent(contentUnlockMatch[1])), account: runtime.localPoints.publicAccount(viewer.id) })
      return true
    }
    const fileUnlockMatch = url.pathname.match(/^\/api\/files\/([^/]+)\/unlock$/)
    if (fileUnlockMatch && req.method === 'POST') {
      requireCsrf(req, session)
      if (!viewer) throw new Error('请先登录')
      json(res, 200, { ...runtime.localPaid.unlockFile(viewer, decodeURIComponent(fileUnlockMatch[1])), account: runtime.localPoints.publicAccount(viewer.id) })
      return true
    }
    if (route === 'GET /api/points/purchases') {
      if (!viewer) throw new Error('请先登录')
      json(res, 200, runtime.localPaid.purchases(viewer.id))
      return true
    }
    const commentsMatch = url.pathname.match(/^\/api\/contents\/([^/]+)\/comments$/)
    if (commentsMatch && req.method === 'GET') {
      json(res, 200, { list: runtime.localContent.comments(decodeURIComponent(commentsMatch[1]), viewer) })
      return true
    }
    if (commentsMatch && req.method === 'POST') {
      requireCsrf(req, session)
      const data = await readBody(req)
      const contentId = decodeURIComponent(commentsMatch[1])
      const comment = runtime.localContent.addComment(viewer, contentId, data.body)
      try { runtime.localPoints.award(viewer.id, 'BLOG_COMMENT', 'content', contentId) } catch {}
      if (viewer.role !== 'OWNER') runtime.notifySocial?.({ eventType: 'BLOG_COMMENT', eventId: comment.id, actorName: viewer.displayName || viewer.display_name || viewer.username, path: `/#comment-${comment.id}` })?.catch?.(() => {})
      json(res, 200, comment)
      return true
    }
    if (route.startsWith('DELETE /api/comments/')) {
      requireCsrf(req, session)
      const id = decodeURIComponent(url.pathname.split('/').pop())
      json(res, 200, runtime.localContent.deleteComment(viewer, id))
      return true
    }
    if (route === 'GET /api/relations/following') { json(res, 200, { list: runtime.localSocial.following(viewer) }); return true }
    if (route === 'GET /api/relations/followers') { json(res, 200, { list: runtime.localSocial.followers(viewer) }); return true }
    if (route === 'GET /api/relations/friends') { json(res, 200, { list: runtime.localSocial.friends(viewer) }); return true }
    if (route === 'POST /api/relations/follow') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.follow(viewer, data.userId)); return true }
    if (route === 'POST /api/relations/unfollow') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.unfollow(viewer, data.userId)); return true }
    if (route === 'POST /api/relations/friends/request') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.friendRequest(viewer, data.userId)); return true }
    if (route === 'POST /api/relations/friends/accept') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.friendAccept(viewer, data.userId)); return true }
    if (route === 'POST /api/relations/friends/remove') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.friendRemove(viewer, data.userId)); return true }
    if (route === 'POST /api/relations/block') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.block(viewer, data.userId)); return true }
    if (route === 'POST /api/relations/unblock') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.unblock(viewer, data.userId)); return true }
    if (route === 'GET /api/accounts') {
      const userId = url.searchParams.get('userId') || viewer?.id
      if (!userId) throw new Error('缺少 userId')
      json(res, 200, { list: runtime.localSocial.accounts(userId, viewer) })
      return true
    }
    if (route === 'POST /api/accounts') {
      requireCsrf(req, session)
      json(res, 200, runtime.localSocial.setAccount(viewer, await readBody(req)))
      return true
    }
    const deleteAccount = url.pathname.match(/^\/api\/accounts\/([^/]+)$/)
    if (deleteAccount && req.method === 'DELETE') { requireCsrf(req, session); json(res, 200, runtime.localSocial.deleteAccount(viewer, decodeURIComponent(deleteAccount[1]))); return true }
    if (route === 'GET /api/footprints') { json(res, 200, { list: runtime.localSocial.footprints(viewer) }); return true }
    if (route === 'POST /api/footprints') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.addFootprint(viewer, data.message)); return true }
    if (route === 'GET /api/chat/direct') { json(res, 200, { list: runtime.localSocial.directThreads(viewer) }); return true }
    if (route === 'POST /api/chat/direct/open') { requireCsrf(req, session); json(res, 200, runtime.localSocial.openDirect(viewer, text((await readBody(req)).userId, 100))); return true }
    const directMessages = url.pathname.match(/^\/api\/chat\/direct\/([^/]+)\/messages$/)
    if (directMessages && req.method === 'GET') { json(res, 200, { list: runtime.localSocial.directMessages(viewer, decodeURIComponent(directMessages[1])) }); return true }
    if (directMessages && req.method === 'POST') { requireCsrf(req, session); json(res, 200, runtime.localSocial.sendDirect(viewer, decodeURIComponent(directMessages[1]), (await readBody(req)).body)); return true }
    if (url.pathname.startsWith('/api/chat/direct/messages/') && req.method === 'DELETE') { requireCsrf(req, session); json(res, 200, runtime.localSocial.deleteDirectMessage(viewer, decodeURIComponent(url.pathname.split('/').pop()))); return true }
    if (route === 'GET /api/chat/rooms') { json(res, 200, { list: runtime.localSocial.rooms(viewer) }); return true }
    if (route === 'POST /api/chat/rooms') {
      requireCsrf(req, session)
      if (viewer.role !== 'OWNER') throw new Error('仅主人可创建聊天室')
      json(res, 200, runtime.localSocial.createRoom(viewer.id, await readBody(req)))
      return true
    }
    const joinRoom = url.pathname.match(/^\/api\/chat\/rooms\/([^/]+)\/(join|leave)$/)
    if (joinRoom && req.method === 'POST') { requireCsrf(req, session); json(res, 200, joinRoom[2] === 'join' ? runtime.localSocial.joinRoom(viewer, decodeURIComponent(joinRoom[1])) : runtime.localSocial.leaveRoom(viewer, decodeURIComponent(joinRoom[1]))); return true }
    const roomMessages = url.pathname.match(/^\/api\/chat\/rooms\/([^/]+)\/messages$/)
    if (roomMessages && req.method === 'GET') { json(res, 200, { list: runtime.localSocial.messages(viewer, decodeURIComponent(roomMessages[1])) }); return true }
    if (roomMessages && req.method === 'POST') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.sendMessage(viewer, decodeURIComponent(roomMessages[1]), data.body)); return true }
    const roomStream = url.pathname.match(/^\/api\/chat\/rooms\/([^/]+)\/stream$/)
    if (roomStream && req.method === 'GET') { await streamRoom(runtime, req, res, viewer, decodeURIComponent(roomStream[1]), Number(url.searchParams.get('after')) || 0); return true }
    if (url.pathname.startsWith('/api/chat/messages/') && req.method === 'DELETE') { requireCsrf(req, session); json(res, 200, runtime.localSocial.deleteMessage(viewer, decodeURIComponent(url.pathname.split('/').pop()))); return true }
    if (route === 'GET /api/mysteries') { json(res, 200, { mystery: runtime.localSocial.mystery(viewer) }); return true }
    const mysteryDetail = url.pathname.match(/^\/api\/mysteries\/([^/]+)$/)
    if (mysteryDetail && req.method === 'GET') {
      const mystery = runtime.localSocial.mystery(viewer)
      if (!mystery || mystery.id !== decodeURIComponent(mysteryDetail[1])) throw new Error('秘境不存在')
      json(res, 200, { mystery })
      return true
    }
    const joinMystery = url.pathname.match(/^\/api\/mysteries\/([^/]+)\/join$/)
    if (joinMystery && req.method === 'POST') { requireCsrf(req, session); json(res, 200, runtime.localSocial.joinMystery(viewer, decodeURIComponent(joinMystery[1]))); return true }
    const groupsMatch = url.pathname.match(/^\/api\/mysteries\/([^/]+)\/groups$/)
    if (groupsMatch && req.method === 'GET') { json(res, 200, { list: runtime.localSocial.groups(viewer, decodeURIComponent(groupsMatch[1])) }); return true }
    const postsMatch = url.pathname.match(/^\/api\/mysteries\/([^/]+)\/groups\/([^/]+)\/posts$/)
    if (postsMatch && req.method === 'GET') { json(res, 200, { list: runtime.localSocial.posts(viewer, decodeURIComponent(postsMatch[2])) }); return true }
    if (postsMatch && req.method === 'POST') { requireCsrf(req, session); const data = await readBody(req); json(res, 200, runtime.localSocial.addPost(viewer, decodeURIComponent(postsMatch[2]), data)); return true }
    if (url.pathname.startsWith('/api/mysteries/posts/') && req.method === 'DELETE') { requireCsrf(req, session); json(res, 200, runtime.localSocial.deleteGroupPost(viewer, decodeURIComponent(url.pathname.split('/').pop()))); return true }
    const activitiesMatch = url.pathname.match(/^\/api\/mysteries\/([^/]+)\/activities$/)
    if (activitiesMatch && req.method === 'GET') { json(res, 200, { list: runtime.localSocial.activities(viewer, decodeURIComponent(activitiesMatch[1])) }); return true }
    const signupMatch = url.pathname.match(/^\/api\/mysteries\/([^/]+)\/activities\/([^/]+)\/signup$/)
    if (signupMatch && req.method === 'POST') { requireCsrf(req, session); json(res, 200, runtime.localSocial.signup(viewer, decodeURIComponent(signupMatch[2]))); return true }
    if (route === 'POST /api/bot/search') {
      if (!allowRate(`search:${req.socket.remoteAddress}`, 30)) { json(res, 429, { error: '查询过于频繁' }); return true }
      const data = await readBody(req)
      const query = text(data.q, 200)
      const words = query.split(/\s+/).filter(Boolean)
      if (!query || words.length > 8) throw new Error('查询词需为 1~8 个')
      const limit = Math.max(1, Math.min(Number(data.limit) || 20, 20))
      const result = runtime.localDht ? await runtime.localDht.search(query) : runtime.localIndex.search(query)
      const types = Array.isArray(data.types) ? new Set(data.types.map((value) => String(value).toLowerCase())) : null
      const list = types ? result.list.filter((row) => types.has(row.kind)) : result.list
      json(res, 200, { ...result, list: list.slice(0, limit) })
      return true
    }
    if (route === 'GET /api/worlds/list') {
      const items = runtime.localDht ? await runtime.localDht.list('world') : []
      const visible = runtime.localDht ? runtime.localDht.filterByDisplay(items, 'world') : items
      const list = visible.length ? visible.map((item) => ({ worldId: item.worldId, name: item.name, openStatus: item.openStatus, ownerName: null, features: item.features || {}, region: item.region || '', onlineCount: item.onlineUserCount || 0, endpoint: item.endpoint })) : (runtime.localContent.owner() ? [{ worldId: runtime.store.get('world_id'), name: runtime.localContent.world(viewer).name, openStatus: runtime.open ? 'OPEN' : 'CLOSED', features: {}, region: '', onlineCount: 0, endpoint: null }] : [])
      json(res, 200, { list })
      return true
    }
    if (route === 'GET /api/blogs/list') {
      let visible = runtime.localDht ? runtime.localDht.filterByDisplay(await runtime.localDht.list('blog'), 'blog') : []
      if (!visible.length) visible = runtime.localContent.list('blog', viewer, 100).map((row) => ({ worldId: runtime.store.get('world_id'), entryId: row.id, title: row.title, status: 'PUBLISHED', updatedAt: row.updatedAt, endpoint: '' }))
      json(res, 200, { list: visible.map((item) => ({ worldId: item.worldId, postId: item.entryId, title: item.title, status: item.status, updatedAt: item.updatedAt, endpoint: item.endpoint ? `${item.endpoint}/#${encodeURIComponent(item.entryId)}` : null })) })
      return true
    }
    if (route === 'GET /api/albums/list') {
      let visible = runtime.localDht ? runtime.localDht.filterByDisplay(await runtime.localDht.list('album'), 'album') : []
      if (!visible.length) visible = runtime.localContent.list('gallery', viewer, 100).map((row) => ({ worldId: runtime.store.get('world_id'), entryId: row.id, title: row.title, status: 'OPEN', updatedAt: row.updatedAt, endpoint: '' }))
      json(res, 200, { list: visible.map((item) => ({ worldId: item.worldId, albumId: item.entryId, title: item.title, itemCount: 1, status: item.status, endpoint: item.endpoint ? `${item.endpoint}/#${encodeURIComponent(item.entryId)}` : null })) })
      return true
    }
    if (route === 'GET /api/live/list') {
      let visible = runtime.localDht ? runtime.localDht.filterByDisplay(await runtime.localDht.list('live'), 'live') : []
      if (!visible.length && runtime.room?.active?.mode === 'LIVE') visible = [{ worldId: runtime.store.get('world_id'), entryId: runtime.room.active.sessionId, title: '直播', status: 'LIVE', endpoint: null }]
      json(res, 200, { list: visible.map((item) => ({ worldId: item.worldId, liveId: item.entryId, title: item.title, status: item.status, chatRoomId: runtime.localSocial?.activeLiveRoom?.()?.id || null, startedAt: null, endpoint: item.endpoint })) })
      return true
    }
    if (route === 'GET /api/chat-rooms/list') {
      let visible = runtime.localDht ? runtime.localDht.filterByDisplay(await runtime.localDht.list('chat'), 'chat') : []
      if (!visible.length && runtime.localSocial) visible = runtime.localSocial.rooms(viewer).filter((room) => room.visibility === 'PUBLIC_READ').map((room) => ({ worldId: runtime.store.get('world_id'), entryId: room.id, title: room.name, visibility: room.visibility, status: room.status, endpoint: null }))
      json(res, 200, { list: visible.map((item) => ({ worldId: item.worldId, roomId: item.entryId, name: item.title, visibility: item.visibility, status: item.status, endpoint: item.endpoint })) })
      return true
    }
    if (route === 'GET /api/points/account') {
      if (!viewer) throw new Error('请先登录')
      json(res, 200, runtime.localPoints.publicAccount(viewer.id))
      return true
    }
    if (route === 'PATCH /api/points/account') {
      requireCsrf(req, session)
      const data = await readBody(req)
      json(res, 200, runtime.localPoints.updateLeaderboardVisibility(viewer.id, !!data.leaderboardVisible))
      return true
    }
    if (route === 'GET /api/points/ledger') {
      if (!viewer) throw new Error('请先登录')
      json(res, 200, { list: runtime.localPoints.ledger(viewer.id) })
      return true
    }
    if (route === 'POST /api/points/checkin') {
      requireCsrf(req, session)
      const result = runtime.localPoints.checkin(viewer.id)
      json(res, 200, { result, account: runtime.localPoints.publicAccount(viewer.id) })
      return true
    }
    if (route === 'GET /api/points/rewards') {
      json(res, 200, { list: runtime.localPoints.rewards() })
      return true
    }
    const redeemMatch = url.pathname.match(/^\/api\/points\/rewards\/([^/]+)\/redeem$/)
    if (redeemMatch && req.method === 'POST') {
      requireCsrf(req, session)
      const data = await readBody(req)
      const result = runtime.localPoints.redeem(viewer.id, decodeURIComponent(redeemMatch[1]), data.idempotencyKey)
      json(res, 200, { ...result, account: runtime.localPoints.publicAccount(viewer.id) })
      return true
    }
    if (route === 'GET /api/points/packages') {
      json(res, 200, { list: runtime.localPayment.packages() })
      return true
    }
    if (route === 'POST /api/points/purchase') {
      requireCsrf(req, session)
      const data = await readBody(req)
      json(res, 200, await runtime.localPayment.createOrder(viewer.id, data.packageId))
      return true
    }
    const purchaseMatch = url.pathname.match(/^\/api\/points\/purchase\/([^/]+)$/)
    if (purchaseMatch && req.method === 'GET') {
      json(res, 200, runtime.localPayment.order(decodeURIComponent(purchaseMatch[1]), viewer.id))
      return true
    }
    const queryPurchase = url.pathname.match(/^\/api\/points\/purchase\/([^/]+)\/query$/)
    if (queryPurchase && req.method === 'POST') {
      requireCsrf(req, session)
      json(res, 200, await runtime.localPayment.queryOrder(decodeURIComponent(queryPurchase[1]), viewer.id))
      return true
    }
    if (route === 'GET /api/points/leaderboard') {
      json(res, 200, { enabled: String(runtime.store.setting('points_leaderboard_enabled', '0')) === '1', list: runtime.localPoints.leaderboard() })
      return true
    }
    return false
  } catch (error) {
    json(res, 400, { error: error.message })
    return true
  }
}

export async function handleLocalControl(runtime, req, res, url) {
  if (!runtime.localAuth) return false
  const route = `${req.method} ${url.pathname}`
  const owner = runtime.localAuth.owner()
  try {
    if (route === 'POST /api/control/setup-owner') {
      json(res, 200, runtime.localAuth.setupOwner(await readBody(req)))
      return true
    }
    if (route === 'GET /api/control/local-status') {
      json(res, 200, { ownerConfigured: runtime.localAuth.hasOwner(), owner: owner ? runtime.localAuth.publicUser(owner) : null, settings: runtime.localContent.worldSettings(), access: runtime.localAccess?.status() || null })
      return true
    }
    if (route === 'GET /api/control/pet/capabilities') {
      json(res, 200, { status: runtime.localPet?.status(owner ? { id: owner.id, role: 'OWNER' } : null) || null, capabilities: runtime.capabilities, adapter: !!runtime.adapter?.pet, tools: runtime.localPet?.tools(null) || [] })
      return true
    }
    if (route === 'POST /api/control/pet/sky-probe') {
      const sky = runtime.adapter?.pet?.skyClient || runtime.adapter?.pet?.sky
      if (!sky || typeof sky.call !== 'function') { json(res, 200, { bound: false, ok: false, error: 'PET_SKY_NOT_BOUND' }); return true }
      try { const probe = await sky.call('get_match_status', { matchRunId: 'probe' }); json(res, 200, { bound: true, ok: probe?.ok !== false, error: probe?.ok === false ? String(probe.error || '平台调用失败') : null }) } catch (error) { json(res, 200, { bound: true, ok: false, error: error.message }) }
      return true
    }
    if (route === 'POST /api/control/pet/self-test') {
      const pet = runtime.localPet
      if (!pet) { json(res, 409, { error: 'PET_NOT_INITIALIZED' }); return true }
      const chat = typeof runtime.adapter?.pet?.chat === 'function'
      let echo = null
      if (chat) {
        try {
          const stream = runtime.adapter.pet.chat({ selfTest: true, userText: 'ping', context: '', persona: pet.defaultPersona(), signal: AbortSignal.timeout?.(15000) })
          let text = ''
          for await (const event of stream || []) if (event?.type === 'delta') text += event.text || ''
          echo = text.slice(0, 40)
        } catch (error) { echo = `error: ${error.message}` }
      }
      json(res, 200, { gateway: chat, echo, computerUse: !!runtime.adapter?.pet?.computerUse, sky: !!runtime.adapter?.pet?.sky, settings: pet.settings(), summary: pet.summary() })
      return true
    }
    if (route === 'GET /api/control/profile') { json(res, 200, await runtime.localPlatform.profile()); return true }
    if (route === 'POST /api/control/profile/publish') { const data = await readBody(req); json(res, 200, await runtime.publishProfile(data)); return true }
    if (route === 'POST /api/control/profile/heartbeat') { json(res, 200, await runtime.heartbeatProfile()); return true }
    if (route === 'DELETE /api/control/profile') { json(res, 200, await runtime.removeProfile()); return true }
    if (route === 'GET /api/control/access-password') { json(res, 200, runtime.localAccess.status()); return true }
    if (route === 'POST /api/control/access-password') {
      const data = await readBody(req)
      json(res, 200, data.enabled === false ? runtime.localAccess.disable(owner.id) : runtime.localAccess.setPassword(owner.id, data))
      return true
    }
    if (route === 'POST /api/control/access-password/clear') { json(res, 200, runtime.localAccess.clearUnlocks()); return true }
    if (!owner) return false
    if (route === 'GET /api/control/aiworkin/status') { json(res, 200, runtime.ownerConnectionStatus()); return true }
    if (route === 'POST /api/control/aiworkin/connect') { json(res, 200, await runtime.connectAiworkin((await readBody(req)).token)); return true }
    if (route === 'POST /api/control/aiworkin/disconnect') { json(res, 200, await runtime.clearOwnerToken()); return true }
    if (route === 'POST /api/control/aiworkin/sync') { const data = await readBody(req); json(res, 200, await runtime.publishArticlesToAiworkin(data.contentIds || (data.contentId ? [data.contentId] : null))); return true }
    if (route === 'POST /api/control/aiworkin/publish-profile') { json(res, 200, await runtime.publishProfile(await readBody(req))); return true }
    if (route === 'DELETE /api/control/aiworkin/publish-profile') { json(res, 200, await runtime.removeProfile()); return true }
    if (route === 'GET /api/control/aiworkin/mail/threads') { const threads = await runtime.localPlatform.mailThreads(); json(res, 200, Array.isArray(threads) ? { list: threads } : threads); return true }
    const mailThread = url.pathname.match(/^\/api\/control\/aiworkin\/mail\/threads\/([^/]+)$/)
    if (mailThread && req.method === 'GET') { json(res, 200, await runtime.localPlatform.mailThread(decodeURIComponent(mailThread[1]))); return true }
    const mailRead = url.pathname.match(/^\/api\/control\/aiworkin\/mail\/threads\/([^/]+)\/read$/)
    if (mailRead && req.method === 'POST') { json(res, 200, await runtime.localPlatform.mailRead(decodeURIComponent(mailRead[1]))); return true }
    if (route === 'POST /api/control/aiworkin/mail/reply') { json(res, 200, await runtime.localPlatform.mailReply(await readBody(req))); return true }
    if (route === 'GET /api/control/users') { json(res, 200, { list: runtime.localAuth.listUsers() }); return true }
    if (route === 'POST /api/control/users/status') {
      const data = await readBody(req)
      const result = runtime.localAuth.setStatus(data.userId, data.status)
      if (result.status !== 'ACTIVE') runtime.localAuth.bindAiworkin(result.id, null)
      json(res, 200, result)
      return true
    }
    if (route === 'POST /api/control/users') { json(res, 200, runtime.localAuth.createMember(owner.id, await readBody(req))); return true }
    if (route === 'POST /api/control/accounts') { const data = await readBody(req); json(res, 200, runtime.localSocial.setAccountFor(owner.id, data.userId, data)); return true }
    if (route === 'POST /api/control/footprints/remove') { const data = await readBody(req); json(res, 200, runtime.localSocial.removeFootprint(owner.id, data.id)); return true }
    if (route === 'POST /api/control/invites') {
      json(res, 200, runtime.localAuth.createInvite(owner.id, await readBody(req)))
      return true
    }
    if (route === 'POST /api/control/world-settings' || route === 'POST /api/control/login-config') {
      json(res, 200, runtime.localContent.updateSettings(owner.id, await readBody(req)))
      return true
    }
    if (route === 'POST /api/control/chat-rooms') { json(res, 200, runtime.localSocial.createRoom(owner.id, await readBody(req))); return true }
    if (route === 'POST /api/control/mysteries') { json(res, 200, runtime.localSocial.createMystery(owner.id, await readBody(req))); return true }
    if (route === 'GET /api/control/mysteries') { json(res, 200, { mystery: runtime.localSocial.mystery(owner) }); return true }
    const controlGroups = url.pathname.match(/^\/api\/control\/mysteries\/([^/]+)\/groups$/)
    if (controlGroups && req.method === 'POST') { json(res, 200, runtime.localSocial.createGroup(owner.id, decodeURIComponent(controlGroups[1]), await readBody(req))); return true }
    const controlActivities = url.pathname.match(/^\/api\/control\/mysteries\/([^/]+)\/activities$/)
    if (controlActivities && req.method === 'POST') { json(res, 200, runtime.localSocial.createActivity(owner.id, decodeURIComponent(controlActivities[1]), await readBody(req))); return true }
    if (route === 'GET /api/control/sensitive-rules') { json(res, 200, { list: runtime.localSocial.sensitiveRules() }); return true }
    if (route === 'POST /api/control/sensitive-rules') { json(res, 200, runtime.localSocial.addSensitiveRule(owner.id, await readBody(req))); return true }
    if (route === 'POST /api/control/footprints/hide') { const data = await readBody(req); json(res, 200, runtime.localSocial.hideFootprint(owner.id, data.id)); return true }
    if (route === 'GET /api/control/rss/feeds') {
      json(res, 200, { list: runtime.localRss.clientFeeds(owner) })
      return true
    }
    if (route === 'POST /api/control/rss/settings') {
      const data = await readBody(req)
      for (const [key, value] of Object.entries({ rss_enabled: data.enabled, rss_public_enabled: data.publicEnabled, rss_content_mode: data.contentMode, rss_item_limit: data.itemLimit })) {
        if (value !== undefined) runtime.store.setSetting(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
      }
      json(res, 200, { enabled: runtime.localRss.enabled(), publicEnabled: runtime.localRss.publicEnabled(), contentMode: runtime.store.setting('rss_content_mode', 'SUMMARY'), itemLimit: runtime.localRss.limit() })
      return true
    }
    if (route === 'GET /api/control/rss/tokens') {
      json(res, 200, { list: runtime.localRss.tokens() })
      return true
    }
    if (route === 'POST /api/control/rss/tokens') {
      json(res, 200, runtime.localRss.createToken(owner.id, await readBody(req)))
      return true
    }
    const revokeRss = url.pathname.match(/^\/api\/control\/rss\/tokens\/([^/]+)\/revoke$/)
    if (revokeRss && req.method === 'POST') {
      json(res, 200, runtime.localRss.revokeToken(owner.id, decodeURIComponent(revokeRss[1])))
      return true
    }
    if (route === 'GET /api/control/rss/subscriptions') { json(res, 200, { list: runtime.localReader.subscriptions() }); return true }
    if (route === 'POST /api/control/rss/subscriptions') { json(res, 200, await runtime.localReader.addSubscription(owner.id, await readBody(req))); return true }
    const deleteSubscription = url.pathname.match(/^\/api\/control\/rss\/subscriptions\/([^/]+)$/)
    if (deleteSubscription && req.method === 'DELETE') { json(res, 200, runtime.localReader.removeSubscription(owner.id, decodeURIComponent(deleteSubscription[1]))); return true }
    const refreshSubscription = url.pathname.match(/^\/api\/control\/rss\/subscriptions\/([^/]+)\/refresh$/)
    if (refreshSubscription && req.method === 'POST') { json(res, 200, await runtime.localReader.refresh(owner.id, decodeURIComponent(refreshSubscription[1]))); return true }
    if (route === 'GET /api/control/rss/items') { json(res, 200, { list: runtime.localReader.items(owner.id, url.searchParams.get('subscriptionId') || null) }); return true }
    const readerMedia = url.pathname.match(/^\/api\/control\/rss\/media\/([^/]+)$/)
    if (readerMedia && req.method === 'GET') {
      const id = decodeURIComponent(readerMedia[1])
      if (id.startsWith('own:')) {
        const [, contentId, fileId] = id.split(':')
        const asset = runtime.store.db.prepare('SELECT f.* FROM content_assets ca JOIN files f ON f.id=ca.file_id WHERE ca.content_id=? AND ca.file_id=?').get(contentId, fileId)
        if (!asset || !/^image\//i.test(asset.mime)) { json(res, 404, { error: '图片不存在' }); return true }
        const data = await readFile(await runtime.files.pathFor(asset.id))
        res.writeHead(200, { 'content-type': asset.mime, 'content-length': data.length, 'cache-control': 'private, max-age=86400' })
        res.end(data)
        return true
      }
      const mediaId = id.startsWith('sub:') ? id.slice(4) : id
      const media = await runtime.localReader.media(mediaId)
      const data = await readFile(media.file)
      res.writeHead(200, { 'content-type': media.mime, 'content-length': data.length, 'cache-control': 'private, max-age=86400' })
      res.end(data)
      return true
    }
    if (route === 'POST /api/control/rss/read') { const data = await readBody(req); json(res, 200, runtime.localReader.mark(owner.id, data.itemId, data.read !== false, !!data.starred)); return true }
    if (route === 'GET /api/control/rss/opml/export') { res.writeHead(200, { 'content-type': 'text/x-opml; charset=utf-8', 'cache-control': 'no-store' }); res.end(await runtime.localReader.opml()); return true }
    if (route === 'POST /api/control/rss/opml/import') { json(res, 200, await runtime.localReader.importOpml(owner.id, (await readBody(req)).opml || '')); return true }
    if (route === 'POST /api/control/bot-search') { json(res, 200, runtime.localIndex.updateSettings(owner.id, await readBody(req))); return true }
    if (route === 'POST /api/control/search-index/rebuild') { json(res, 200, runtime.localIndex.rebuild(owner.id)); return true }
    if (route === 'GET /api/control/search-index/status') { json(res, 200, runtime.localIndex.status()); return true }
    if (route === 'POST /api/control/dht/export') { const data = await readBody(req); json(res, 200, runtime.localDht ? await runtime.localDht.exportData(data) : runtime.localIndex.exportDht()); return true }
    if (route === 'POST /api/control/dht/import') {
      const data = await readBody(req)
      if (runtime.localDht && data.filePath) { const text = await readFile(path.resolve(data.filePath), 'utf8'); json(res, 200, await runtime.localDht.importData(runtime.localDht.parseExport(text))); return true }
      json(res, 200, runtime.localDht && Array.isArray(data.records) ? await runtime.localDht.importData(data) : runtime.localIndex.importDht(data))
      return true
    }
    if (route === 'POST /api/control/dht/publish') { json(res, 200, await runtime.localDht.publishWorld()); return true }
    if (route === 'POST /api/control/dht/withdraw') { json(res, 200, await runtime.localDht.withdraw()); return true }
    if (route === 'POST /api/control/dht/refresh') { json(res, 200, await runtime.localDht.refreshPeers()); return true }
    if (route === 'POST /api/control/dht/repair') { json(res, 200, await runtime.localDht.repair()); return true }
    if (route === 'GET /api/control/dht/peers') { json(res, 200, { list: await runtime.localDht.peers() }); return true }
    if (route === 'POST /api/control/dht/bootstrap') { const data = await readBody(req); runtime.store.setSetting('dht_bootstrap', JSON.stringify(Array.isArray(data.endpoints) ? data.endpoints.slice(0, 32) : [])); json(res, 200, { endpoints: JSON.parse(runtime.store.setting('dht_bootstrap', '[]')) }); return true }
    if (route === 'GET /api/control/display-rules') { json(res, 200, runtime.localDht.displayConfig()); return true }
    if (route === 'POST /api/control/display-rules') { json(res, 200, runtime.localDht.updateDisplay(await readBody(req))); return true }
    if (route === 'POST /api/control/display-rules/refresh') { const peers = await runtime.localDht.refreshPeers(); const worlds = await runtime.localDht.catalog(); json(res, 200, { peers, worlds: worlds.length }); return true }
    if (route === 'GET /api/control/contents') { json(res, 200, { list: runtime.localContent.list(url.searchParams.get('kind') || null, owner, 100) }); return true }
    if (route === 'POST /api/control/contents') {
      const result = runtime.localContent.create(owner.id, await readBody(req, 1_100_000)); refreshSearch(runtime, owner.id)
      json(res, 200, result)
      return true
    }
    if (route === 'POST /api/control/contents/update') {
      const result = runtime.localContent.update(owner.id, await readBody(req, 1_100_000)); refreshSearch(runtime, owner.id)
      json(res, 200, result)
      return true
    }
    if (route === 'POST /api/control/contents/delete') {
      const data = await readBody(req)
      const result = runtime.localContent.remove(owner.id, data.id); refreshSearch(runtime, owner.id)
      json(res, 200, result)
      return true
    }
    if (route === 'GET /api/control/points/rules') { json(res, 200, { list: runtime.localPoints.rules() }); return true }
    if (route === 'POST /api/control/points/rules') { json(res, 200, runtime.localPoints.updateRule(owner.id, await readBody(req))); return true }
    if (route === 'GET /api/control/points/accounts') { json(res, 200, runtime.localAuth.listUsers().filter((u) => u.role === 'MEMBER').map((u) => ({ user: u, account: runtime.localPoints.publicAccount(u.id) }))); return true }
    if (route === 'POST /api/control/points/adjust') {
      const data = await readBody(req)
      json(res, 200, runtime.localPoints.adjust(owner.id, data.userId, data.delta, data.note))
      return true
    }
    if (route === 'POST /api/control/points/activity-attendance') {
      const data = await readBody(req)
      json(res, 200, runtime.localSocial.markAttendance(owner.id, data.activityId, data.userId))
      return true
    }
    if (route === 'GET /api/control/points/ledger') { const userId = url.searchParams.get('userId'); if (!userId) throw new Error('缺少 userId'); json(res, 200, { list: runtime.localPoints.ledger(userId) }); return true }
    if (route === 'GET /api/control/points/redemptions') { json(res, 200, { list: runtime.localPoints.redemptions() }); return true }
    const controlRedemption = url.pathname.match(/^\/api\/control\/points\/redemptions\/([^/]+)\/(fulfill|cancel)$/)
    if (controlRedemption && req.method === 'POST') {
      const redemptionId = decodeURIComponent(controlRedemption[1])
      json(res, 200, controlRedemption[2] === 'fulfill' ? runtime.localPoints.fulfillRedemption(owner.id, redemptionId) : runtime.localPoints.cancelRedemption(owner.id, redemptionId))
      return true
    }
    const closeOrder = url.pathname.match(/^\/api\/control\/points\/orders\/([^/]+)\/close$/)
    if (closeOrder && req.method === 'POST') { json(res, 200, await runtime.localPayment.closeOrder(decodeURIComponent(closeOrder[1]), owner.id)); return true }
    if (route === 'POST /api/control/points/rewards') { json(res, 200, runtime.localPoints.createReward(owner.id, await readBody(req))); return true }
    if (route === 'GET /api/control/points/payment-config') { json(res, 200, runtime.localPayment.config()); return true }
    if (route === 'POST /api/control/points/payment-config') { json(res, 200, await runtime.localPayment.setConfig(owner.id, await readBody(req))); return true }
    if (route === 'POST /api/control/points/payment-test') { json(res, 200, { configured: runtime.localPayment.config().hasPrivateKey, enabled: runtime.localPayment.config().enabled }); return true }
    if (route === 'POST /api/control/points/packages') { json(res, 200, runtime.localPayment.createPackage(owner.id, await readBody(req))); return true }
    if (route === 'GET /api/control/points/orders') { json(res, 200, { list: runtime.localPayment.orders() }); return true }
    const syncOrder = url.pathname.match(/^\/api\/control\/points\/orders\/([^/]+)\/sync$/)
    if (syncOrder && req.method === 'POST') {
      json(res, 200, await runtime.localPayment.queryOrder(decodeURIComponent(syncOrder[1]), owner.id))
      return true
    }
    const freezeAccount = url.pathname.match(/^\/api\/control\/points\/accounts\/([^/]+)\/freeze$/)
    if (freezeAccount && req.method === 'POST') {
      json(res, 200, runtime.localAuth.setStatus(decodeURIComponent(freezeAccount[1]), 'DISABLED'))
      return true
    }
    const controlRoomAction = url.pathname.match(/^\/api\/control\/chat-rooms\/([^/]+)\/(archive|close|live|mute|update|remove-member)$/)
    if (controlRoomAction && req.method === 'POST') {
      const roomId = decodeURIComponent(controlRoomAction[1]); const data = await readBody(req)
      if (controlRoomAction[2] === 'archive') json(res, 200, runtime.localSocial.archiveRoom(owner.id, roomId))
      else if (controlRoomAction[2] === 'close') json(res, 200, runtime.localSocial.closeRoom(owner.id, roomId))
      else if (controlRoomAction[2] === 'live') json(res, 200, runtime.localSocial.bindLiveRoom(owner.id, roomId, data.liveSessionId))
      else if (controlRoomAction[2] === 'mute') json(res, 200, runtime.localSocial.muteMember(owner.id, roomId, data.userId, data.muted !== false))
      else if (controlRoomAction[2] === 'remove-member') json(res, 200, runtime.localSocial.removeRoomMember(owner.id, roomId, data.userId))
      else json(res, 200, runtime.localSocial.updateRoom(owner.id, roomId, data))
      return true
    }
    if (route === 'POST /api/control/mysteries/posts/delete') { const data = await readBody(req); json(res, 200, runtime.localSocial.deleteGroupPost(owner, data.postId)); return true }
    if (route === 'POST /api/control/mysteries/groups/delete') { const data = await readBody(req); json(res, 200, runtime.localSocial.deleteGroup(owner.id, data.groupId)); return true }
    if (route === 'POST /api/control/mysteries/activities/delete') { const data = await readBody(req); json(res, 200, runtime.localSocial.deleteActivity(owner.id, data.activityId)); return true }
    if (route === 'GET /api/control/sensitive-hits') { json(res, 200, { list: runtime.localSocial.sensitiveHits(Number(url.searchParams.get('limit')) || 100) }); return true }
    if (route === 'POST /api/control/comments/toggle-sensitive') {
      const data = await readBody(req)
      runtime.store.setSetting('sensitive_comments_enabled', data.enabled === false ? '0' : '1')
      json(res, 200, { enabled: String(runtime.store.setting('sensitive_comments_enabled', '1')) === '1' })
      return true
    }
    if (route === 'POST /api/control/chat-sensitive') {
      const data = await readBody(req)
      runtime.store.setSetting('sensitive_chat_enabled', data.enabled === false ? '0' : '1')
      json(res, 200, { enabled: String(runtime.store.setting('sensitive_chat_enabled', '0')) === '1' })
      return true
    }
    return false
  } catch (error) {
    json(res, 400, { error: error.message })
    return true
  }
}