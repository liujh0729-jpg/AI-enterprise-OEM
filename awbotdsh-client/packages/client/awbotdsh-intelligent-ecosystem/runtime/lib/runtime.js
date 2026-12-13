import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmod, cp, mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Store } from './storage.js'
import { FileStore } from './files.js'
import { ControlPlane } from './control-plane.js'
import { detectHostCapabilities, MediaRoom } from './media.js'
import { createBackup, inspectBackup, restoreBackup } from './backup.js'
import { sourceState } from './source.js'
import { inspectIPv6, previewRepair, applyRepair, rollbackRepair } from './repair.js'
import { expandIPv6, isGlobalUnicastIPv6 } from './network.js'
import { createLocalServer } from './http.js'
import { createContent, updateContent, importAsset, manageChannel, listChats, exportSource } from './management.js'
import { LocalAuth } from './local-auth.js'
import { LocalContent } from './local-content.js'
import { LocalPoints } from './local-points.js'
import { LocalRss } from './local-rss.js'
import { LocalPayment } from './local-payment.js'
import { LocalPaidAccess } from './local-paid.js'
import { LocalAccess } from './local-access.js'
import { LocalSocial } from './local-social.js'
import { LocalReader } from './local-reader.js'
import { LocalAi } from './local-ai.js'
import { LocalEvents } from './local-events.js'
import { LocalChannels } from './local-channels.js'
import { LocalIndex } from './local-index.js'
import { LocalDht } from './local-dht.js'
import { LocalPlatform } from './local-platform.js'
import { LocalFeed } from './local-feed.js'
import { MediaArchive } from './media-archive.js'
import { LocalPet } from './local-pet.js'
import { LocalDdns } from './local-ddns.js'
import { PetAgent } from './pet-agent.js'
import { pollSkyOnce } from './pet-sky.js'
import { SocialService } from './social.js'
import { getThemeState, importTheme, setTheme, getThemeTemplate } from './themes.js'
import { LiveSignaling, WhipIngest } from './live.js'

const DATA_DIR = process.env.AWBOT_SMALL_WORLD_DATA_DIR || path.join(process.env.APPDATA || process.env.HOME || process.cwd(), 'AWBotDSH', 'data', 'plugins', 'xiaoshijie')
const SOURCE_DIR = fileURLToPath(new URL('..', import.meta.url))

export class Runtime {
  constructor(options = {}) {
    this.options = options
    this.dataDir = options.dataDir || DATA_DIR
    this.sourceDir = options.sourceDir || SOURCE_DIR
    this.adapter = options.adapter || {}
    this.capabilities = options.capabilities || detectHostCapabilities(options.ctx || {})
    this.store = null; this.files = null; this.platform = null; this.room = null; this.live = null; this.socialService = null
    this.localAuth = null; this.localContent = null; this.localPoints = null; this.localRss = null; this.localPayment = null; this.localPaid = null; this.localAccess = null; this.localSocial = null; this.localReader = null; this.localIndex = null; this.localDht = null; this.localPlatform = null; this.mediaArchive = null; this.localFeed = null; this.localPet = null; this.localDdns = null; this.petAgent = null
    this.open = false; this.server = null; this.controlServer = null; this.heartbeatTimer = null; this.dhtTimer = null; this.skyTimer = null
    this.tokenFile = path.join(this.dataDir, 'keys', 'device-token')
    this.controlTokenFile = path.join(this.dataDir, 'keys', 'control-session')
    this.ownerTokenFile = path.join(this.dataDir, 'keys', 'aiworkin-owner-token')
    this.lastError = null; this.lastHeartbeat = null
    this.repairs = new Map()
  }
  async init() {
    await mkdir(path.join(this.dataDir, 'keys'), { recursive: true, mode: 0o700 })
    this.store = new Store(this.dataDir)
    this.live = new LiveSignaling(this.store)
    this.whip = new WhipIngest(this.store, (value) => createHash('sha256').update(String(value)).digest('hex'), {
      iceServers: () => this.liveIceServers(),
      PeerConnection: this.options.PeerConnection || null,
    })
    this.socialService = new SocialService(this.store, this.adapter)
    // 文件库仍供内容附件与媒体归档使用；云盘台账已迁至智慧工作。
    this.files = await new FileStore(path.join(this.dataDir, 'files'), this.store).init()
    this.mediaArchive = new MediaArchive(this.store, this.files)
    this.localAuth = new LocalAuth(this.store)
    this.localContent = new LocalContent(this.store, this.localAuth)
    this.localPoints = new LocalPoints(this.store, this.localAuth)
    this.localRss = new LocalRss(this.store, this.localAuth, this.localContent, () => this.open ? `http://[${this.address()}]:${this.store.setting('port', '17630')}` : '')
    this.localPayment = new LocalPayment(this.store, this.localAuth, this.localPoints, this.dataDir)
    this.localPaid = new LocalPaidAccess(this.store, this.localAuth, this.localPoints)
    this.localAccess = new LocalAccess(this.store, this.localAuth)
    this.localSocial = new LocalSocial(this.store, this.localAuth, this.localContent, this.localPoints, (event) => this.notifySocial(event))
    this.localReader = new LocalReader(this.store, this.localAuth, this.dataDir)
    this.localAi = new LocalAi(this.store, this.localAuth, this.localSocial)
    this.localEvents = new LocalEvents(this.store)
    this.localChannels = new LocalChannels(this.store, this.localAuth, this.socialService)
    this.localIndex = new LocalIndex(this.store, this.localAuth, this.localContent, () => this.open ? `http://[${this.address()}]:${this.store.setting('port', '17630')}` : '')
    this.localDht = new LocalDht({
      store: this.store, auth: this.localAuth, content: this.localContent, social: this.localSocial, index: this.localIndex, dataDir: this.dataDir,
      baseUrl: () => this.open ? `http://[${this.address()}]:${this.store.setting('port', '17630')}` : '',
      worldCard: () => this.dhtCard(),
      liveStatus: () => ({ active: this.room?.active?.mode === 'LIVE', sessionId: this.room?.active?.sessionId || null, title: this.room?.active?.title || '直播' }),
      allowPrivate: this.options.allowPrivateDht === true,
    })
    this.localIndex.dht = this.localDht
    this.localFeed = new LocalFeed(this.store, this.localAuth, this.localContent)
    this.localPet = new LocalPet(this.store, this.localAuth, { adapter: this.adapter, points: this.localPoints })
    this.localDdns?.stop()
    this.localDdns = new LocalDdns({ store: this.store, dataDir: this.dataDir, fetchImpl: this.options.fetchImpl, detectIpv6: this.options.detectIpv6 })
    this.localDdns.start()
    this.petAgent = new PetAgent(this.localPet, this)
    if (this.adapter?.pet?.skyClient || this.adapter?.pet?.sky) {
      const minutes = Math.max(1, Number(this.store.setting('pet_heartbeat_minutes', '3')) || 3)
      this.skyTimer = setInterval(() => { pollSkyOnce(this).catch(() => {}) }, minutes * 60 * 1000)
      this.skyTimer.unref?.()
    }
    this.baseUrl = (this.options.baseUrl || process.env.AIWORKIN_BASE_URL || 'https://api.aiworkin.com').replace(/\/$/, '')
    this.localPlatform = new LocalPlatform(this.baseUrl, async () => this.getToken(), fetch, async () => this.getOwnerToken())
    this.platform = new ControlPlane(this.baseUrl, async () => this.getToken())
    const devicePeerId = this.store.get('device_peer_id')
    if (devicePeerId) this.platform.deviceId = devicePeerId
    this.room = new MediaRoom(this.store, this.platform, this.adapter)
    await this.startControl()
    return this
  }
  async ensureControlToken() {
    try { const token = (await readFile(this.controlTokenFile, 'utf8')).trim(); if (token.length >= 32) return token } catch {}
    const token = randomBytes(32).toString('base64url')
    await writeFile(this.controlTokenFile, token, { mode: 0o600 }); await chmod(this.controlTokenFile, 0o600)
    return token
  }
  async getToken() {
    if (this.adapter.getCredential) return this.adapter.getCredential('small-world-device-token')
    try { return (await readFile(this.tokenFile, 'utf8')).trim() || null } catch { return null }
  }
  async setToken(token) {
    if (!token) throw new Error('missing token')
    if (this.adapter.setCredential) await this.adapter.setCredential('small-world-device-token', token)
    else { const temp = `${this.tokenFile}.${randomBytes(6).toString('hex')}`; await writeFile(temp, token, { mode: 0o600 }); await chmod(temp, 0o600); await rename(temp, this.tokenFile) }
    this.store.set('device_peer_id', `device:${this.store.get('device_id')}`)
  }
  async getOwnerToken() {
    if (this.adapter.getCredential) {
      const value = await this.adapter.getCredential('small-world-aiworkin-token')
      if (value) return value
    }
    try { return (await readFile(this.ownerTokenFile, 'utf8')).trim() || null } catch { return null }
  }
  async setOwnerToken(token) {
    const value = String(token || '').trim()
    if (!value) throw new Error('AIworkin 主人连接凭据不能为空')
    if (this.adapter.setCredential) await this.adapter.setCredential('small-world-aiworkin-token', value)
    else { const temp = `${this.ownerTokenFile}.${randomBytes(6).toString('hex')}`; await writeFile(temp, value, { mode: 0o600 }); await chmod(temp, 0o600); await rename(temp, this.ownerTokenFile) }
    const at = Date.now()
    this.store.db.prepare("INSERT INTO owner_aiworkin_connection(id,credential_ref,key_suffix,status,created_at,updated_at) VALUES(1,'small-world-aiworkin-token',?,'ACTIVE',?,?) ON CONFLICT(id) DO UPDATE SET credential_ref='small-world-aiworkin-token',key_suffix=excluded.key_suffix,status='ACTIVE',updated_at=excluded.updated_at")
      .run(value.slice(-4), at, at)
  }
  async clearOwnerToken() {
    if (this.adapter.setCredential) await this.adapter.setCredential('small-world-aiworkin-token', '')
    else await rm(this.ownerTokenFile, { force: true })
    this.store.db.prepare("UPDATE owner_aiworkin_connection SET credential_ref=NULL,key_suffix=NULL,status='DISABLED',updated_at=? WHERE id=1").run(Date.now())
    return { connected: false }
  }
  ownerConnectionStatus() {
    const row = this.store.db.prepare('SELECT * FROM owner_aiworkin_connection WHERE id=1').get()
    return { connected: !!row?.credential_ref && row.status === 'ACTIVE', keySuffix: row?.key_suffix || null, status: row?.status || 'DISABLED', updatedAt: row?.updated_at || null }
  }
  async connectAiworkin(token) {
    const value = String(token || '').trim()
    if (!value) throw new Error('请填写 AIworkin 主人连接凭据')
    const probe = new LocalPlatform(this.baseUrl, async () => null, fetch, async () => value)
    let threads = []
    try { threads = await probe.mailThreads() } catch { await probe.ownerMine() }
    await this.setOwnerToken(value)
    return { connected: true, threadCount: Array.isArray(threads) ? threads.length : (threads?.list?.length || 0), keySuffix: value.slice(-4) }
  }
  async publishArticlesToAiworkin(contentIds = null) {
    const rows = Array.isArray(contentIds) && contentIds.length
      ? contentIds.slice(0, 50).map((id) => this.localContent.ensureContent(id))
      : this.store.db.prepare("SELECT * FROM contents WHERE kind='blog' AND status='PUBLISHED' AND deleted_at IS NULL AND visibility='PUBLIC' ORDER BY updated_at DESC LIMIT 50").all()
    const results = []
    for (const row of rows) {
      if (!['blog', 'page'].includes(row.kind)) continue
      const link = this.store.db.prepare('SELECT * FROM publish_links WHERE content_id=?').get(row.id)
      const payload = { title: row.title, body: row.body, status: 'PUBLISHED', visibility: 'PUBLIC', category: '小世界', summary: String(row.body || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120), images: [] }
      const result = await this.localPlatform.publishArticle(payload, link?.remote_article_id || null)
      const remoteId = String(result?.id || result?.articleId || result?.article?.id || link?.remote_article_id || '')
      if (!remoteId) throw new Error('平台未返回文章 ID')
      this.store.db.prepare("INSERT INTO publish_links(content_id,remote_article_id,status,last_published_at,created_at,updated_at) VALUES(?,?,'PUBLISHED',?,?,?) ON CONFLICT(content_id) DO UPDATE SET remote_article_id=excluded.remote_article_id,status='PUBLISHED',last_published_at=excluded.last_published_at,updated_at=excluded.updated_at")
        .run(row.id, remoteId, Date.now(), link?.created_at || Date.now(), Date.now())
      results.push({ contentId: row.id, remoteArticleId: remoteId, updated: !!link })
    }
    return { published: results.length, results }
  }
  async pair(code, name) {
    if (!/^\d{6}$/.test(code || '')) throw new Error('配对码必须是六位数字')
    const result = await this.platform.pair(code, String(name || 'AWBotDSH').slice(0, 80))
    await this.setToken(result.token)
    if (result.devicePeerId) this.store.set('device_peer_id', result.devicePeerId)
    await this.fetchPlatformConfig()
    return { paired: true, tokenStored: true, devicePeerId: result.devicePeerId || this.store.get('device_peer_id') }
  }
  async fetchPlatformConfig() {
    const config = await this.platform.config()
    this.platformConfig = {
      keyId: config.keyId, algorithm: 'Ed25519', publicKey: config.publicKey,
      ticketTtlSeconds: 120, heartbeatSeconds: 10, onlineTtlSeconds: 30,
      baseUrl: this.baseUrl,
    }
    if (config.worldOwnerUserId) this.store.set('world_owner_user_id', config.worldOwnerUserId)
    if (config.worldId) this.store.set('world_id', config.worldId)
    if (config.devicePeerId) { this.store.set('device_peer_id', config.devicePeerId); this.platform.deviceId = config.devicePeerId }
    if (config.visibilityVersion !== undefined) this.store.setSetting('visibility_version', config.visibilityVersion)
    this.store.db.prepare('INSERT OR REPLACE INTO access_cache(key,value) VALUES(?,?)').run('platform_config', JSON.stringify(this.platformConfig))
    return this.publicConfig()
  }
  publicConfig() { return this.platformConfig || JSON.parse(this.store.db.prepare("SELECT value FROM access_cache WHERE key='platform_config'").get()?.value || 'null') }
  getConfig() { return { paired: !!this.store.get('device_peer_id'), ...(this.publicConfig() || {}) } }
  async setVisibility(value) {
    if (!['PUBLIC', 'FOLLOWERS', 'FRIENDS'].includes(value)) throw new Error('unsupported visibility')
    const data = await this.platform.setVisibility(value)
    this.store.setSetting('visibility', data.visibility)
    this.store.setSetting('visibility_version', data.visibilityVersion)
    this.store.db.prepare('DELETE FROM local_sessions').run()
    return { visibility: data.visibility, visibilityVersion: data.visibilityVersion }
  }
  createContent(input) { return createContent(this.store, input) }
  updateContent(input) { return updateContent(this.store, input) }
  async importAsset(input) {
    const result = await importAsset(this.store, this.files, input)
    try {
      const content = input?.contentId ? this.store.getContent(input.contentId) : null
      const mime = String(result?.mime || '')
      if (content?.kind === 'video' && !mime.startsWith('video/')) throw new Error('视频内容只能附加视频文件')
      if (content?.kind === 'video' && result.size > 80 * 1024 * 1024) throw new Error('视频超过 80MB，请压缩后再传')
    } catch (error) {
      try { this.store.db.prepare('DELETE FROM content_assets WHERE file_id=?').run(result.id) } catch {}
      await this.files.remove(result.id).catch(() => {})
      throw error
    }
    if (result?.id && String(result.mime || '').startsWith('video/') && Number(input?.duration) > 0) {
      this.store.db.prepare('INSERT OR REPLACE INTO media_files(id,file_id,kind,duration) VALUES(?,?,?,?)').run('mf:' + result.id, result.id, 'video', Number(input.duration))
    }
    return result
  }
  manageChannel(input) { return manageChannel(this.store, input) }
  refreshSearchIndex() {
    try {
      const owner = this.localAuth?.owner?.()
      if (owner && this.localIndex?.settings?.().enabled) this.localIndex.rebuild(owner.id)
    } catch {
      // A failed re-index must not roll back the write the owner just performed.
    }
  }
  listChats(input) { return listChats(this.store, input) }
  /** 待审评论只给任务桥做提醒用；正文仍留在社交模块里管理。 */
  listPendingComments() { return this.store.db.prepare("SELECT id,content_id,created_at FROM social_comments WHERE status='PENDING' ORDER BY created_at").all() }
  social(action, input = {}) { return this.socialService.dispatch(action, input) }
  themes() { return getThemeState(this.store) }
  theme() { return getThemeState(this.store).theme }
  setTheme(id) { return setTheme(this.store, id) }
  importTheme(content) { return importTheme(this.store, content) }
  themeTemplate() { return getThemeTemplate() }
  mailbox(action, input = {}) { return this.platform.mailbox(action, input) }
  async liveAccess() { return { token: await this.ensureControlToken(), port: Number(this.store.setting('control_port', '17631')) } }
  async startLive(options = {}) {
    if (!this.open) throw new Error('请先开放上线')
    const title = String(options.title || '').trim().slice(0, 120)
    if (!title) throw new Error('请填写直播标题')
    const session = await this.platform.startLive({ title, bitrateKbps: Number(options.bitrateKbps) || 2500, upstreamKbps: Number(options.upstreamKbps) || 1000000 })
    return this.live.start(session)
  }
  async stopLive(sessionId) {
    const activeId = sessionId || this.live.status().sessionId
    const local = this.live.stop(activeId)
    if (activeId) await this.platform.stopLive(activeId)
    return local
  }
  exportSource(destination) { return exportSource(this.sourceDir, destination) }
  // 推流地址默认使用探测到的 IPv6；跨机器推流时可填写对外可达的域名或 IP，留空恢复默认。
  effectiveObsHost() {
    const saved = String(this.store.setting('live_host', '')).trim()
    return saved || String(this.address() || '').trim()
  }
  resolveObsHost(requested) {
    if (requested === undefined) return this.effectiveObsHost()
    const host = String(requested).trim().replace(/^\[|\]$/g, '')
    if (!host) {
      this.store.setSetting('live_host', '')
      return this.effectiveObsHost()
    }
    const ipv6 = host.includes(':') && host.length <= 45 && expandIPv6(host)
    const dns = !host.includes(':') && host.length <= 253 && /^[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$/.test(host)
    if (!ipv6 && !dns) throw new Error('推流主机只接受域名或 IP，不要带 http:// 前缀和端口。')
    this.store.setSetting('live_host', host)
    return host
  }
  obsSetup(input = {}) {
    const host = this.resolveObsHost(input.host === undefined ? undefined : String(input.host))
    if (!host) throw new Error('还没有可用的对外地址：先在「设置 → 小世界」运行一次 IPv6 诊断，或在此填写对外可达的域名 / IP。')
    const port = Number(this.store.setting('port', '17630'))
    const token = randomBytes(24).toString('hex')
    const base = `http://${host.includes(':') ? `[${host}]` : host}:${port}`
    return { whipUrl: `${base}/api/live/whip?token=${token}`, viewerUrl: `${base}/`, host, port, token, active: this.whipState() }
  }
  whipState() { return this.whip?.info?.() || { active: false, sessionId: null } }
  whipStop() { return this.whip?.stop?.() || { stopped: true } }
  async startMedia(mode, options) {
    const result = await this.room.start(mode, options)
    this.localDht?.publishLists?.().catch(() => {})
    return result
  }
  async stopMedia(mode) {
    if (mode && this.room.active && this.room.active.mode !== mode) throw new Error(`current media mode is ${this.room.active.mode}`)
    const result = await this.room.stop()
    if (result.mode === 'LIVE' && String(this.store.setting('live_chat_archive_on_end', '0')) === '1') {
      const room = this.localSocial?.activeLiveRoom?.()
      const owner = this.localAuth?.owner()
      if (room && owner) this.localSocial.archiveRoom(owner.id, room.id)
    }
    this.localDht?.publishLists?.().catch(() => {})
    return result
  }
  address() { return this.store.setting('ipv6') }
  async startControl() {
    if (this.controlServer) return
    const token = await this.ensureControlToken()
    this.controlServer = await createLocalServer(this, { host: '127.0.0.1', port: Number(this.store.setting('control_port', '17631')), control: true, token })
  }
  async open() {
    if (this.open) return this.status()
    const address = this.address()
    if (!isGlobalUnicastIPv6(address)) throw new Error('未检测到全球单播 IPv6，请先诊断并配置')
    const port = Number(this.store.setting('port', '17630'))
    const token = await this.ensureControlToken()
    this.server = await createLocalServer(this, { host: address, port })
    await this.startControl()
    this.open = true
    this.localDht?.publishWorld?.().then(() => this.localDht?.publishSearch?.()).then(() => this.localDht?.publishAssets?.()).catch((error) => { this.lastError = error.message })
    this.startDhtMaintenance()
    // Local-first worlds open without AIworkin. The platform heartbeat is optional and must not block local use.
    const hasPlatform = !!this.store.get('device_peer_id') || !!this.store.setting('heartbeat_enabled', '0')
    if (hasPlatform) {
      try { await this.heartbeat() } catch (error) { this.lastError = error.message }
      this.heartbeatTimer = setInterval(() => this.heartbeat().catch((e) => { this.lastError = e.message }), 10000)
      this.heartbeatTimer.unref?.()
    } else {
      this.store.setSetting('online', true)
    }
    return this.status()
  }
  async heartbeat() {
    if (!this.open) throw new Error('not open')
    const config = await this.fetchPlatformConfig()
    const body = { online: true, ipv6: this.address(), port: Number(this.store.setting('port', '17630')), name: this.store.setting('name', 'AWBotDSH'), upstreamKbps: Number(this.store.setting('upstream_kbps', '0')), worldId: this.store.get('world_id'), devicePeerId: this.store.get('device_peer_id'), capabilities: this.capabilities }
    const data = await this.platform.heartbeat(body)
    if (data?.worldOwnerUserId) this.store.set('world_owner_user_id', data.worldOwnerUserId)
    const version = data?.visibilityVersion
    if (version !== undefined && String(version) !== this.store.setting('visibility_version', '1')) {
      this.store.setSetting('visibility_version', version); this.store.db.prepare('DELETE FROM local_sessions').run()
    }
    if (data?.visibility) this.store.setSetting('visibility', data.visibility)
    this.store.setSetting('online', true)
    if (data?.publicKey && data.publicKey !== config.publicKey) { config.publicKey = data.publicKey; this.store.db.prepare('UPDATE access_cache SET value=? WHERE key=?').run(JSON.stringify(config), 'platform_config') }
    this.lastHeartbeat = Date.now()
    return { ok: true, onlineTtlSeconds: 30 }
  }
  closeServer(server) {
    if (!server) return Promise.resolve()
    return new Promise((resolve) => {
      try { server.closeAllConnections?.(); server.close(() => resolve()) } catch { resolve() }
    })
  }
  startDhtMaintenance() {
    clearInterval(this.dhtTimer)
    this.dhtTimer = setInterval(() => {
      if (!this.open || !this.localDht) return
      this.localDht.refreshPeers().then(() => this.localDht.repair()).then(() => this.localDht.publishAssets?.()).catch(() => {})
    }, 5 * 60 * 1000)
    this.dhtTimer.unref?.()
  }
  async close() {
    clearInterval(this.heartbeatTimer); this.heartbeatTimer = null
    clearInterval(this.dhtTimer); this.dhtTimer = null
    await this.localDht?.withdraw?.().catch(() => {})
    const liveSessionId = this.live?.status?.().sessionId
    if (liveSessionId) { this.live.stop(liveSessionId); await this.platform?.stopLive?.(liveSessionId).catch(() => {}) }
    await this.room?.stop().catch(() => {})
    if (this.platform) await this.platform.close().catch(() => {})
    await Promise.all([this.closeServer(this.server), this.closeServer(this.controlServer)]); this.server = null; this.open = false
    this.store?.setSetting('online', false)
    return { ok: true }
  }
  profilePayload() {
    const owner = this.localAuth?.owner()
    if (!owner) throw new Error('尚未创建主人')
    const world = this.localContent.world(owner)
    const mystery = this.localSocial?.mystery(owner)
    const sessions = this.store.db.prepare('SELECT COUNT(*) AS n FROM world_sessions WHERE expires_at>?').get(Date.now()).n
    return {
      worldName: world.name,
      openStatus: this.open ? 'OPEN' : 'CLOSED',
      blogEnabled: true,
      galleryEnabled: true,
      assetsEnabled: true,
      chatRoomOpen: !!this.localSocial?.rooms(owner).length,
      onlineUserCount: Math.min(65535, sessions),
      mysteryEnabled: !!mystery,
      entryUrl: this.store.setting('public_entry_url', '') || (this.open ? `http://[${this.address()}]:${this.store.setting('port', '17630')}` : null),
      publishRegion: String(this.store.setting('publish_region_enabled', '0')) === '1',
      publicMystery: mystery ? { publicKey: mystery.id, name: mystery.name, summary: mystery.summary, status: mystery.status, entryUrl: this.store.setting('public_entry_url', '') || null } : null,
      liveActive: this.room?.active?.mode === 'LIVE',
    }
  }
  cardVersion(payload) {
    const stable = { ...payload, onlineUserCount: 0, liveActive: false }
    return createHash('sha256').update(JSON.stringify(stable)).digest('hex').slice(0, 24)
  }
  async fanoutHeartbeat(payload, cardVersion, seq) {
    if (!this.localDht) return { sent: 0 }
    const peers = (await this.localDht.peers()).filter((endpoint) => endpoint).sort(() => Math.random() - 0.5).slice(0, 5)
    if (!peers.length) return { sent: 0 }
    const peerPayload = { ...payload, worldId: this.store.get('world_id'), cardVersion, seq, expiresAt: Date.now() + 1000 }
    const publicKey = (await this.localDht.identity()).publicKey
    const signature = await this.localDht.sign(peerPayload)
    const results = await Promise.allSettled(peers.map((endpoint) => fetch(`${endpoint}/api/peer/heartbeat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ publicKey, payload: peerPayload, signature }), signal: AbortSignal.timeout(3000) })))
    return { sent: results.filter((result) => result.status === 'fulfilled' && result.value.ok).length }
  }
  dhtCard() {
    const owner = this.localAuth?.owner(); if (!owner) return {}
    const world = this.localContent.world(owner)
    const mystery = this.localSocial?.mystery(owner)
    const sessions = this.store.db.prepare('SELECT COUNT(*) AS n FROM world_sessions WHERE expires_at>?').get(Date.now()).n
    const rooms = this.localSocial?.rooms(owner) || []
    let tags = []
    try { tags = JSON.parse(this.store.setting('publish_tags', '[]')) } catch { tags = [] }
    return {
      name: world.name, tagline: this.store.setting('tagline', ''), openStatus: this.open ? 'OPEN' : 'CLOSED',
      preset: ['SOLO', 'SNS', 'SHOP', 'STAGE'].includes(this.store.setting('world_preset', 'SNS')) ? this.store.setting('world_preset', 'SNS') : 'SNS',
      template: this.store.setting('world_template', 'social'),
      theme: this.store.setting('theme', 'forest'),
      langs: [this.store.setting('default_language', 'zh-CN')],
      tags: Array.isArray(tags) ? tags.slice(0, 12).map((tag) => String(tag).slice(0, 24)) : [],
      features: { blog: true, gallery: true, assets: true, chat: rooms.some((room) => room.visibility === 'PUBLIC_READ'), mystery: !!mystery, stories: this.store.setting('world_stories_enabled', '1') === '1' },
      onlineUserCount: Math.min(65535, sessions),
      publicMystery: mystery ? { publicKey: mystery.id, name: mystery.name, status: mystery.status } : null,
      region: String(this.store.setting('publish_region_enabled', '0')) === '1' ? this.store.setting('publish_region', '') : '',
      cardVersion: Number(this.store.setting('dht_card_version', '1')),
    }
  }
  async bindAiworkin(user, code) {
    const worldId = this.store.get('world_id')
    if (!worldId) throw new Error('请先配对 AIworkin 设备')
    const value = String(code || '').trim()
    if (!value) throw new Error('请输入 AIworkin 绑定码')
    const result = await this.localPlatform.redeemBindCode({
      code: value,
      worldId,
      memberUserId: user.id,
      memberName: user.displayName || user.username,
    })
    if (!result?.userId || !result?.bindProof) throw new Error('平台未返回绑定凭证')
    return this.localAuth.bindAiworkin(user.id, result)
  }
  unbindAiworkin(user) { return this.localAuth.bindAiworkin(user.id, null) }
  aiBinding(user) {
    const row = this.localAuth.userById(user.id)
    if (!row?.aiworkin_user_id || !row?.aiworkin_bind_proof) throw new Error('请先在账号页绑定 AIworkin 身份')
    const worldId = this.store.get('world_id')
    if (!worldId) throw new Error('请先配对 AIworkin 设备')
    return { worldId, memberUserId: row.id, proof: row.aiworkin_bind_proof }
  }
  aiModels(user) { return this.localPlatform.aiModels(this.aiBinding(user)) }
  async aiChat(user, input = {}) {
    const binding = this.aiBinding(user)
    const task = String(input.task || 'CHAT').toUpperCase()
    const message = String(input.message || '').trim()
    if (!message) throw new Error('请输入想让 AI 处理的内容')
    const scopes = input.scopes && typeof input.scopes === 'object' ? input.scopes : {}
    const context = this.localAi.buildContext(user, scopes)
    const meta = this.localAi.meta(context)
    const sessionId = this.localAi.createSession(user, task, message.slice(0, 40))
    this.localAi.append(sessionId, 'USER', message)
    try {
      const result = await this.localPlatform.aiChat({
        ...binding,
        operationId: randomUUID().replace(/-/g, ''),
        task,
        messages: [{ role: 'user', content: message }],
        context,
        selection: input.selection || undefined,
      })
      this.localAi.append(sessionId, 'ASSISTANT', String(result?.text || ''))
      return { sessionId, text: String(result?.text || ''), usage: result?.usage || null, context: meta }
    } catch (error) {
      this.localAi.deleteSession(user, sessionId)
      throw error
    }
  }
  async aiWeekly(user, input = {}) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可生成世界周刊')
    const worldId = this.store.get('world_id')
    if (!worldId) throw new Error('请先配对 AIworkin 设备')
    const rows = this.store.db.prepare("SELECT kind,title,body FROM contents WHERE status='PUBLISHED' AND deleted_at IS NULL AND visibility='PUBLIC' ORDER BY updated_at DESC LIMIT 100").all()
    const items = rows.map((row) => ({
      kind: row.kind,
      title: String(row.title || '').slice(0, 200),
      summary: String(row.body || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500),
    }))
    if (!items.length) throw new Error('还没有可汇总的公开内容')
    return this.localPlatform.aiWeekly({
      worldId,
      operationId: randomUUID().replace(/-/g, ''),
      worldName: this.store.setting('name', '小世界'),
      style: input.style === 'magazine' ? 'magazine' : 'brief',
      items,
      selection: input.selection || undefined,
    })
  }
  aiSessions(user) { return this.localAi.sessions(user) }
  aiSession(user, sessionId) { return this.localAi.session(user, sessionId) }
  aiDeleteSession(user, sessionId) { return this.localAi.deleteSession(user, sessionId) }
  async syncWorldEvents() {
    const worldId = this.store.get('world_id')
    if (!worldId) throw new Error('请先配对 AIworkin 设备')
    const after = Number(this.store.get('world_events_cursor') || 0)
    const page = await this.localPlatform.worldEvents(worldId, after)
    const added = this.localEvents.upsertMany(page?.list)
    const next = Math.max(after, Number(page?.nextCursor) || 0)
    if (next > after) this.store.set('world_events_cursor', next)
    return { added, nextCursor: next }
  }
  async createJointEvent(user, input = {}) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可发起联合活动')
    const worldId = this.store.get('world_id')
    if (!worldId) throw new Error('请先配对 AIworkin 设备')
    const title = String(input.title || '').trim().slice(0, 120)
    const startAt = Number(input.startAt)
    if (!title) throw new Error('活动标题不能为空')
    if (!Number.isFinite(startAt)) throw new Error('活动开始时间不正确')
    const endAt = input.endAt == null || input.endAt === '' ? null : Number(input.endAt)
    if (endAt != null && (!Number.isFinite(endAt) || endAt <= startAt)) throw new Error('活动结束时间必须晚于开始时间')
    const identity = await this.socialService.ensure()
    const payload = {
      type: 'small-world-event',
      hostWorldId: worldId,
      title,
      summary: String(input.summary || '').trim().slice(0, 500),
      startAt,
      endAt,
      capacity: Math.max(0, Math.min(Number(input.capacity) || 0, 10000)),
      entryUrl: input.entryUrl ? String(input.entryUrl).trim().slice(0, 500) : null,
      createdAt: Date.now(),
    }
    const event = await this.localPlatform.createEvent({
      payload,
      publicKey: identity.public_key,
      signature: this.socialService.signPayload(payload),
    })
    this.localEvents.upsertPublicEvents([event])
    return event
  }
  async syncJointEvents() {
    const page = await this.localPlatform.listEvents()
    const list = Array.isArray(page?.list) ? page.list : []
    this.localEvents.upsertPublicEvents(list)
    return { count: list.length }
  }
  jointEvents(user) { return this.localEvents.listPublicEvents(user) }
  async joinJointEvent(user, eventId) {
    const row = this.localEvents.publicEvent(eventId)
    if (!row) throw new Error('活动不存在')
    let payload
    try { payload = JSON.parse(row.payload_json) } catch { throw new Error('活动签名负载无效') }
    if (!this.socialService.verifyPayload(row.public_key, payload, row.signature)) throw new Error('活动签名无效')
    if (row.end_at && row.end_at < Date.now()) throw new Error('活动已结束')
    const identity = await this.socialService.ensure()
    const account = this.localAuth.userById(user.id)?.aiworkin_user_id || null
    const ticketPayload = {
      type: 'small-world-event-ticket',
      eventId: row.id,
      hostWorldId: row.host_world_id,
      attendeeWorldId: this.store.get('world_id'),
      attendeeUserId: user.id,
      attendeeName: user.display_name || user.username,
      attendeeAccount: account,
      issuedAt: Date.now(),
      nonce: randomUUID(),
    }
    const ticket = { payload: ticketPayload, publicKey: identity.public_key, signature: this.socialService.signPayload(ticketPayload) }
    this.localEvents.saveSignup(user, row.id, ticket)
    return ticket
  }
  jointTicket(user, eventId) { return this.localEvents.signupTicket(user, eventId) }
  verifyJointTicket(ticket) {
    if (!ticket || typeof ticket !== 'object' || !ticket.payload || !ticket.publicKey || !ticket.signature) throw new Error('票据格式不正确')
    if (!this.socialService.verifyPayload(ticket.publicKey, ticket.payload, ticket.signature)) throw new Error('票据签名无效')
    if (ticket.payload.type !== 'small-world-event-ticket') throw new Error('票据类型不正确')
    return ticket.payload
  }
  async cancelJointEvent(user, eventId) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可取消联合活动')
    await this.localPlatform.cancelEvent(eventId)
    this.localEvents.removePublicEvent(eventId)
    return { cancelled: true, id: eventId }
  }
  async channelFetch(url, init = {}) {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(10000),
      headers: { accept: 'application/json', ...(init.headers || {}) },
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) throw new Error(payload?.error || `频道节点返回 ${response.status}`)
    return payload
  }
  createPrivateChannel(user, input = {}) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可创建私有频道')
    const entryUrl = String(input.entryUrl || (this.open ? `http://[${this.address()}]:${this.store.setting('port', '17630')}` : '')).replace(/\/$/, '')
    if (!entryUrl) throw new Error('请先开放小世界或填写频道入口')
    return this.localChannels.create(user.id, { ...input, entryUrl })
  }
  privateChannels(user) { return this.localChannels.list(user) }
  createPrivateChannelInvite(user, channelId) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可创建频道邀请码')
    return this.localChannels.createInvite(user.id, channelId)
  }
  async publishPrivateChannelCard(user, channelId) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可发布频道卡')
    const channel = this.localChannels.get(channelId)
    const identity = await this.socialService.ensure()
    const payload = {
      type: 'small-world-channel',
      hostWorldId: this.store.get('world_id'),
      roomId: channel.roomId,
      title: channel.name,
      summary: channel.summary,
      entryUrl: channel.entryUrl,
      createdAt: Date.now(),
    }
    const card = await this.localPlatform.createChannelCard({
      payload,
      publicKey: identity.public_key,
      signature: this.socialService.signPayload(payload),
    })
    this.localChannels.upsertCards([card])
    return card
  }
  redeemPrivateChannelInvite(channelId, body = {}) {
    return this.localChannels.redeem(channelId, body.code, {
      worldId: body.subscriberWorldId,
      name: body.subscriberName,
      publicKey: body.subscriberPublicKey,
      encryptionPublicKey: body.subscriberEncryptionPublicKey,
    })
  }
  async privateChannelFeed(channelId, token) {
    const plain = this.localChannels.feed(channelId, token)
    const identity = await this.socialService.ensure()
    const issuedAt = Date.now()
    const envelope = this.localChannels.encryptFeed(channelId, plain, issuedAt)
    const payload = {
      type: 'private-channel-feed',
      channelId,
      issuedAt,
      nonce: envelope.nonce,
      ciphertext: envelope.ciphertext,
      tag: envelope.tag,
    }
    return { feed: envelope, publicKey: identity.public_key, signature: this.socialService.signPayload(payload) }
  }
  async syncChannelCards() {
    const page = await this.localPlatform.listChannelCards()
    const list = Array.isArray(page?.list) ? page.list : []
    this.localChannels.upsertCards(list)
    return { count: list.length }
  }
  channelCards() { return this.localChannels.cards() }
  channelSubscriptions() { return this.localChannels.subscriptions() }
  privateChannelMessages(user, channelId) { return this.localChannels.messages(channelId) }
  async joinPrivateChannel(user, input = {}) {
    const card = this.localChannels.cards().find((item) => item.id === input.cardId)
    if (!card) throw new Error('频道卡不存在，请先同步')
    if (!this.socialService.verifyPayload(card.publicKey, card.payload, card.signature)) throw new Error('频道卡签名无效')
    const identity = await this.socialService.ensure()
    const guestKey = this.localChannels.guestKeypair()
    const result = await this.channelFetch(`${card.entryUrl}/api/private-channel/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channelId: card.id,
        code: String(input.code || '').trim(),
        subscriberWorldId: this.store.get('world_id'),
        subscriberName: user.display_name || user.username,
        subscriberPublicKey: identity.public_key,
        subscriberEncryptionPublicKey: guestKey.publicKey,
      }),
    })
    if (!result?.token) throw new Error('频道节点未返回订阅凭证')
    if (!result.keyWrap) throw new Error('频道节点未返回加密密钥')
    const channelKey = this.localChannels.unwrapChannelKey(result.keyWrap, guestKey.privateKey)
    this.localChannels.saveSubscription(card, result.token, channelKey)
    return { channelId: card.id, token: result.token, expiresAt: result.expiresAt || null }
  }
  async syncPrivateChannel(user, channelId) {
    const subscription = this.localChannels.subscriptions().find((item) => item.channelId === channelId)
    if (!subscription) throw new Error('尚未订阅该频道')
    const result = await this.channelFetch(`${subscription.entryUrl}/api/private-channel/feed?channelId=${encodeURIComponent(channelId)}&token=${encodeURIComponent(subscription.token)}`)
    const envelope = result?.feed
    if (!envelope || !result.signature) throw new Error('频道返回不正确')
    const payload = {
      type: 'private-channel-feed',
      channelId,
      issuedAt: envelope.issuedAt,
      nonce: envelope.nonce,
      ciphertext: envelope.ciphertext,
      tag: envelope.tag,
    }
    if (!this.socialService.verifyPayload(subscription.card.publicKey, payload, result.signature)) throw new Error('频道签名无效')
    const feed = this.localChannels.decryptFeed(subscription, envelope)
    this.localChannels.upsertMessages(channelId, feed.messages)
    return { channelId, messages: this.localChannels.messages(channelId).length }
  }
  worldEvents(user) { return this.localEvents.list(user) }
  worldEventUnread(user) { return this.localEvents.unreadCount(user) }
  readWorldEvent(user, eventId) { return this.localEvents.markRead(user, eventId) }
  async aiContent(user, input = {}) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可润色世界内容')
    const worldId = this.store.get('world_id')
    if (!worldId) throw new Error('请先配对 AIworkin 设备')
    const source = String(input.text || '').trim()
    if (!source) throw new Error('请输入要处理的内容')
    return this.localPlatform.aiContent({
      worldId,
      operationId: randomUUID().replace(/-/g, ''),
      task: String(input.task || 'POLISH').toUpperCase(),
      text: source,
      selection: input.selection || undefined,
    })
  }
  async importAiworkinArticles(user) {
    if (user?.role !== 'OWNER') throw new Error('仅主人可导入 AIworkin 文章')
    const page = await this.localPlatform.ownerArticles(1, 20)
    const list = Array.isArray(page?.list) ? page.list : []
    const imported = []
    for (const article of list) {
      const remoteId = String(article?.id || '')
      if (!remoteId) continue
      const existing = this.store.db.prepare('SELECT content_id FROM aiworkin_imported_articles WHERE remote_article_id=?').get(remoteId)
      if (existing) continue
      const title = String(article.title || '').trim() || '未命名文章'
      const body = String(article.body || article.excerpt || '')
      const local = this.localContent.create(user.id, {
        kind: 'blog',
        title,
        body,
        visibility: article.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC',
      })
      this.store.db.prepare('INSERT INTO aiworkin_imported_articles(remote_article_id,content_id,imported_at) VALUES(?,?,?)').run(remoteId, local.id, Date.now())
      imported.push({ remoteId, contentId: local.id, title })
    }
    return { imported: imported.length, skipped: list.length - imported.length, items: imported }
  }
  async notifySocial(event = {}) {
    if (!this.localPlatform) return null
    const worldId = this.store.get('world_id')
    const base = this.open ? `http://[${this.address()}]:${this.store.setting('port', '17630')}` : ''
    if (!worldId || !base) return null
    const path = String(event.path || '/')
    return this.localPlatform.notifySocial({
      worldId,
      worldName: this.store.setting('name', '小世界'),
      eventType: event.eventType,
      eventId: event.eventId,
      targetType: event.targetType || 'OWNER',
      targetUserId: event.targetUserId || null,
      targetMemberId: event.targetMemberId || null,
      targetProof: event.targetProof || null,
      actorName: event.actorName || null,
      url: `${base}${path.startsWith('/') ? path : `/${path}`}`,
    })
  }
  async publishProfile(extra = {}) { const result = await this.localPlatform.publish({ ...this.profilePayload(), ...extra }); await this.localDht?.publishWorld?.().catch(() => {}); return result }
  async heartbeatProfile() {
    const payload = this.profilePayload()
    const cardVersion = this.cardVersion(payload)
    const baseSeq = Number(this.store.setting('profile_base_seq', '0'))
    const previousVersion = this.store.setting('profile_card_version', '')
    let previous = {}
    try { previous = JSON.parse(this.store.setting('profile_snapshot', '{}')) } catch { previous = {} }
    const seq = Number(this.store.setting('profile_heartbeat_seq', '0')) + 1
    const full = !baseSeq || cardVersion !== previousVersion
    const changes = {}
    if (!full) for (const [key, value] of Object.entries(payload)) if (JSON.stringify(value) !== JSON.stringify(previous[key])) changes[key] = value
    const body = { sentAt: Date.now(), seq, idempotencyKey: `profile:${seq}:${Date.now()}`, full, cardVersion, changes: full ? payload : changes }
    if (!full) body.baseSeq = baseSeq
    let result
    try { result = await this.localPlatform.heartbeat(body) } catch (error) {
      if (error.status === 409 || /BASE_MISMATCH|baseSeq/i.test(error.message || '')) result = await this.localPlatform.heartbeat({ ...body, full: true, baseSeq: undefined, changes: payload })
      else throw error
    }
    const ackSeq = Number(result?.seq) || seq
    this.store.setSetting('profile_heartbeat_seq', seq)
    this.store.setSetting('profile_base_seq', ackSeq)
    this.store.setSetting('profile_card_version', cardVersion)
    this.store.setSetting('profile_snapshot', JSON.stringify(payload))
    this.store.setSetting('profile_last_heartbeat_at', Date.now())
    this.fanoutHeartbeat(payload, cardVersion, seq).catch(() => {})
    if (seq % 6 === 0) await this.localDht?.publishWorld?.().catch(() => {})
    return result
  }
  async removeProfile() { return this.localPlatform.remove() }
  status() {
    return { open: this.open, state: this.open ? (this.lastError ? 'restricted' : 'open') : 'closed', ipv6: this.address(), port: Number(this.store.setting('port', '17630')), baseUrl: this.open ? `http://[${this.address()}]:${this.store.setting('port', '17630')}` : null, dataDir: this.dataDir, capabilities: this.capabilities, menuNotice: this.capabilities.menu ? '已检测到 features 面板；顶级左侧菜单需宿主注册适配。' : '未检测到 dshGo.panel；请宿主加载 Cordis 插件并注册 features 面板。', media: this.room?.status, lastHeartbeat: this.lastHeartbeat, lastError: this.lastError, ddns: this.localDdns?.publicState?.() || null, paired: !!this.store.get('device_peer_id'), ownerConfigured: !!this.localAuth?.hasOwner(), dht: this.localDht ? { worldSeq: Number(this.store.setting('dht_world_seq', '0')), publishAckAt: Number(this.store.setting('dht_publish_ack_at', '0')) || null, records: this.store.db.prepare('SELECT COUNT(*) AS n FROM dht_records').get().n, peers: this.store.db.prepare('SELECT COUNT(*) AS n FROM dht_peers WHERE expires_at>?').get(Date.now()).n, replicaWarning: this.store.db.prepare('SELECT COUNT(*) AS n FROM dht_peers WHERE expires_at>?').get(Date.now()).n < 3 } : null, pet: this.localPet ? { enabled: this.localPet.enabled(), killSwitch: this.localPet.killSwitch(), chat: !!this.petAgent?.available(), personas: this.store.db.prepare('SELECT COUNT(*) AS n FROM companion_personas').get().n, pending: this.store.db.prepare("SELECT COUNT(*) AS n FROM companion_approvals WHERE state='PENDING' AND expires_at>?").get(Date.now()).n } : null }
  }
  async network() {
    const report = typeof this.adapter.inspectNetwork === 'function' ? await this.adapter.inspectNetwork() : inspectIPv6()
    return { ...report, repairSupported: this.capabilities.structuredRepair, hint: report.usable === true ? '全球 IPv6 与默认路由可用；仍需端口与防火墙实测。' : report.usable === null ? '已读取网卡地址；默认路由、防火墙与端口需宿主诊断适配器。' : '无全球单播 IPv6 或默认路由；请使用 IPv6 修复预览。' }
  }
  repairPreview(plan) { return previewRepair(plan) }
  async repairApply(id, confirmation) { return applyRepair(this.repairs.get(id) || { ...this.repairs.get(id) }, this.adapter, confirmation) }
  liveIceServers() {
    let value = []
    try { value = JSON.parse(readFileSync(path.join(this.dataDir, 'keys', 'live-ice.json'), 'utf8')) } catch { try { value = JSON.parse(this.store.setting('live_ice_servers', '[]')) } catch { value = [] } }
    if (!Array.isArray(value)) return []
    return value.slice(0, 8).map((entry) => {
      const urls = Array.isArray(entry?.urls) ? entry.urls : typeof entry?.urls === 'string' ? entry.urls.split(',') : []
      const valid = urls.map((url) => String(url).trim()).filter((url) => /^(stun|turn|turns):/i.test(url)).slice(0, 4)
      return valid.length ? { urls: valid, username: entry.username ? String(entry.username).slice(0, 120) : undefined, credential: entry.credential ? String(entry.credential).slice(0, 240) : undefined } : null
    }).filter(Boolean)
  }
  setLiveIceServers(value) {
    const list = Array.isArray(value) ? value.slice(0, 8) : []
    const target = path.join(this.dataDir, 'keys', 'live-ice.json')
    writeFileSync(target, JSON.stringify(list, null, 2), { mode: 0o600 })
    this.store.setSetting('live_ice_servers', JSON.stringify(list.map((entry) => ({ urls: entry?.urls }))))
    return this.liveIceServers()
  }
  async exportData(destination) {
    if (typeof destination !== 'string' || !destination || destination.includes('\0')) throw new Error('export destination is required')
    const target = path.resolve(destination)
    if (target === this.dataDir || target.startsWith(this.dataDir + path.sep)) throw new Error('export destination must be outside the data directory')
    await mkdir(target, { recursive: true, mode: 0o700 })
    this.store.snapshot(path.join(target, 'world.sqlite'))
    if (this.files?.root) await cp(this.files.root, path.join(target, 'files'), { recursive: true, force: true })
    const manifest = { worldId: this.store.get('world_id'), schemaVersion: this.store.get('schema_version'), exportedAt: Date.now(), files: true }
    await writeFile(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 })
    return { destination: target, worldId: manifest.worldId, exportedAt: manifest.exportedAt }
  }
  async deleteWorld(confirmation) {
    const worldId = this.store.get('world_id')
    if (confirmation !== `DELETE:${worldId}`) throw new Error(`删除需要确认：DELETE:${worldId}`)
    const stamp = Date.now(); const backupDir = path.join(this.dataDir, 'backups', `deleted-${stamp}`)
    await mkdir(backupDir, { recursive: true, mode: 0o700 })
    await this.close()
    if (this.store?.db) { this.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); this.store.db.close() }
    await rename(this.store.dbPath, path.join(backupDir, 'world.sqlite')).catch(() => {})
    await rm(`${this.store.dbPath}-wal`, { force: true }); await rm(`${this.store.dbPath}-shm`, { force: true })
    if (this.files?.root) await rename(this.files.root, path.join(backupDir, 'files')).catch(() => {})
    await rename(path.join(this.dataDir, 'keys'), path.join(backupDir, 'keys')).catch(() => {})
    return { deleted: true, worldId, backupDir, restartRequired: true }
  }
  async backup(destination, password) {
    if (typeof destination !== 'string' || !destination) throw new Error('backup destination is required')
    if (typeof password !== 'string' || password.length < 10) throw new Error('backup password must be at least 10 characters')
    return createBackup(this.store, this.files, path.resolve(destination), password)
  }
  async restoreInspect(filename, password) {
    if (typeof filename !== 'string' || !filename) throw new Error('backup filename is required')
    if (typeof password !== 'string' || password.length < 10) throw new Error('backup password must be at least 10 characters')
    return inspectBackup(this.store, this.files, path.resolve(filename), password)
  }
  async restore(filename, password, confirmation) {
    const info = await this.restoreInspect(filename, password)
    if (confirmation !== `RESTORE:${info.worldId}:${info.fileCount}`) throw new Error('恢复需要确认世界 ID 和文件数量')
    await this.close(); const plan = await restoreBackup(this.store, this.files, filename, password)
    this.store.db.close()
    const stamp = Date.now(), previousDb = path.join(this.dataDir, 'backups', `previous-world-${stamp}.sqlite`), previousFiles = path.join(this.dataDir, 'backups', `previous-files-${stamp}`)
    await rename(this.store.dbPath, previousDb)
    await rm(`${this.store.dbPath}-wal`, { force: true }); await rm(`${this.store.dbPath}-shm`, { force: true })
    let filesMoved = false
    try {
      await rename(this.files.root, previousFiles); filesMoved = true
      await rename(plan.fileStaging, this.files.root)
      await rename(plan.staging, this.store.dbPath)
    } catch (error) {
      if (filesMoved) { await rename(this.files.root, plan.fileStaging).catch(() => {}); await rename(previousFiles, this.files.root).catch(() => {}) }
      await rename(previousDb, this.store.dbPath).catch(() => {})
      throw error
    }
    await this.init()
    return { restored: true, ...info }
  }
  async shutdown() { if (this.skyTimer) clearInterval(this.skyTimer); this.skyTimer = null; this.localDdns?.stop(); this.petAgent?.shutdown(); await this.close(); await this.room?.stop().catch(() => {}); if (this.controlServer) { this.controlServer.closeAllConnections?.(); await new Promise((resolve) => this.controlServer.close(resolve)); this.controlServer = null } this.store?.close() }
}
