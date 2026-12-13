import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import dgram from 'node:dgram'
import path from 'node:path'
import { isGlobalUnicastIPv6, normalizeIPv6 } from './network.js'

const ALIDNS_ENDPOINT = 'https://alidns.aliyuncs.com/'
const MIN_INTERVAL_SECONDS = 30
const MAX_INTERVAL_SECONDS = 3600
const VERIFY_INTERVAL_MS = 10 * 60 * 1000
const DOMAIN_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
const RR_PATTERN = /^(?:@|\*|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)$/i

function clamp(value, min, max, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback
}

function numberOrNull(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

function maskSecret(value) {
  if (typeof value !== 'string' || !value) return null
  return value.length <= 8 ? '****' : `${value.slice(0, 4)}****${value.slice(-4)}`
}

export function percentEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~')
    .replace(/[!'()]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

export function aliyunSignedUrl(parameters, accessKeySecret) {
  const canonical = Object.keys(parameters).sort().map((key) => `${percentEncode(key)}=${percentEncode(parameters[key])}`).join('&')
  const stringToSign = `GET&${percentEncode('/')}&${percentEncode(canonical)}`
  const signature = createHmac('sha1', `${accessKeySecret}&`).update(stringToSign).digest('base64')
  return `${ALIDNS_ENDPOINT}?${canonical}&Signature=${percentEncode(signature)}`
}

export async function detectPublicIPv6({ timeoutMs = 1500, fetchImpl = fetch } = {}) {
  const viaSocket = await new Promise((resolve) => {
    const socket = dgram.createSocket('udp6')
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      try { socket.close() } catch {}
      resolve(value)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    timer.unref?.()
    socket.once('error', () => { clearTimeout(timer); finish(null) })
    try {
      socket.connect(53, '2400:3200::1', () => {
        clearTimeout(timer)
        let address = null
        try { address = socket.address().address } catch {}
        finish(address)
      })
    } catch { clearTimeout(timer); finish(null) }
  })
  const normalized = viaSocket ? normalizeIPv6(viaSocket) : null
  if (normalized && isGlobalUnicastIPv6(normalized)) return normalized
  for (const url of ['https://api6.ipify.org', 'https://icanhazip.com']) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) continue
      const address = normalizeIPv6((await response.text()).trim())
      if (address && isGlobalUnicastIPv6(address)) return address
    } catch {}
  }
  return null
}

function hostOf(domain, rr) {
  if (!domain) return ''
  return !rr || rr === '@' ? domain : `${rr}.${domain}`
}

export class LocalDdns {
  constructor({ store, dataDir, fetchImpl = fetch, detectIpv6 = detectPublicIPv6, verifyIntervalMs = VERIFY_INTERVAL_MS }) {
    this.store = store
    this.dataDir = dataDir
    this.fetchImpl = fetchImpl
    this.detectIpv6 = detectIpv6
    this.verifyIntervalMs = verifyIntervalMs
    this.credentialFile = path.join(dataDir, 'keys', 'aliyun-ddns.json')
    this.timer = null
    this.running = null
  }

  config() {
    return {
      enabled: this.store.setting('ddns_enabled', '0') === '1',
      domain: this.store.setting('ddns_domain', '') || '',
      rr: this.store.setting('ddns_rr', '') || '',
      ttl: clamp(this.store.setting('ddns_ttl', '600'), 600, 86400, 600),
      intervalSeconds: clamp(this.store.setting('ddns_interval_seconds', '60'), MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS, 60),
    }
  }

  credentials() {
    try {
      const parsed = JSON.parse(readFileSync(this.credentialFile, 'utf8'))
      if (typeof parsed?.accessKeyId === 'string' && parsed.accessKeyId && typeof parsed?.accessKeySecret === 'string' && parsed.accessKeySecret) return parsed
    } catch {}
    return null
  }

  writeCredentials(accessKeyId, accessKeySecret) {
    mkdirSync(path.dirname(this.credentialFile), { recursive: true, mode: 0o700 })
    const temporary = `${this.credentialFile}.${randomBytes(6).toString('hex')}`
    writeFileSync(temporary, JSON.stringify({ accessKeyId, accessKeySecret }), { mode: 0o600 })
    try { chmodSync(temporary, 0o600) } catch {}
    renameSync(temporary, this.credentialFile)
  }

  clearCredentials() {
    rmSync(this.credentialFile, { force: true })
    this.store.setSetting('ddns_enabled', '0')
    this.store.setSetting('ddns_last_error', '')
    this.store.setSetting('ddns_last_dns', '')
    this.stop()
    return { ...this.publicState(), cleared: true }
  }

  publicState() {
    const config = this.config()
    const credentials = this.credentials()
    return {
      enabled: config.enabled,
      domain: config.domain,
      rr: config.rr,
      host: hostOf(config.domain, config.rr),
      ttl: config.ttl,
      intervalSeconds: config.intervalSeconds,
      hasCredentials: !!credentials,
      accessKeyIdMasked: maskSecret(credentials?.accessKeyId),
      ipv6: this.store.setting('ddns_last_ipv6', '') || null,
      dnsValue: this.store.setting('ddns_last_dns', '') || null,
      lastCheckAt: numberOrNull(this.store.setting('ddns_last_check_at', '')),
      lastSyncAt: numberOrNull(this.store.setting('ddns_last_sync_at', '')),
      lastError: this.store.setting('ddns_last_error', '') || null,
    }
  }

  async saveSettings(input = {}) {
    const enabled = input.enabled === true || input.enabled === 'true' || input.enabled === 'on'
    const domain = String(input.domain ?? '').trim().toLowerCase()
    const rr = String(input.rr ?? '').trim().toLowerCase()
    const ttl = clamp(input.ttl, 600, 86400, 600)
    const intervalSeconds = clamp(input.intervalSeconds, MIN_INTERVAL_SECONDS, MAX_INTERVAL_SECONDS, 60)
    const accessKeyId = String(input.accessKeyId ?? '').trim()
    const accessKeySecret = String(input.accessKeySecret ?? '').trim()
    if (domain && !DOMAIN_PATTERN.test(domain)) throw new Error('根域名格式不正确，例如 aiworkin.com')
    if (rr && !RR_PATTERN.test(rr)) throw new Error('主机记录格式不正确，例如 smallworld 或 @')
    if (!!domain !== !!rr) throw new Error('根域名与主机记录需要同时填写')
    if (accessKeyId || accessKeySecret) {
      if (!accessKeyId || !accessKeySecret) throw new Error('AccessKey ID 与 AccessKey Secret 需要同时填写')
      if (!/^[A-Za-z0-9]{16,64}$/.test(accessKeyId)) throw new Error('AccessKey ID 格式不正确')
      if (accessKeySecret.length < 8 || accessKeySecret.length > 128) throw new Error('AccessKey Secret 长度不正确')
    }
    if (enabled && (!domain || !rr)) throw new Error('开启自动同步前需要填写根域名与主机记录')
    if (enabled && !accessKeyId && !this.credentials()) throw new Error('开启自动同步前需要填写阿里云 AccessKey')
    if (accessKeyId) this.writeCredentials(accessKeyId, accessKeySecret)
    this.stop()
    if (this.running) { try { await this.running } catch {} }
    this.store.setSetting('ddns_domain', domain)
    this.store.setSetting('ddns_rr', rr)
    this.store.setSetting('ddns_enabled', enabled ? '1' : '0')
    this.store.setSetting('ddns_ttl', String(ttl))
    this.store.setSetting('ddns_interval_seconds', String(intervalSeconds))
    this.store.setSetting('ddns_last_error', '')
    if (!enabled) {
      this.stop()
      return { ...(await this.status({ lookup: false })), sync: null }
    }
    let sync
    try { sync = await this.sync() } catch (error) { sync = { error: error.message } }
    this.start()
    return { ...(await this.status({ lookup: false })), sync }
  }

  start() {
    this.stop()
    const config = this.config()
    if (!config.enabled || !config.domain || !config.rr || !this.credentials()) return
    this.timer = setInterval(() => { this.tick().catch((error) => this.fail(error)) }, config.intervalSeconds * 1000)
    this.timer.unref?.()
    this.tick().catch((error) => this.fail(error))
  }

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null }
  }

  async status({ lookup = true } = {}) {
    let ipv6 = null
    try { ipv6 = await this.detectIpv6() } catch {}
    const state = this.publicState()
    let dnsValue = state.dnsValue
    let error = state.lastError
    if (lookup && state.hasCredentials && state.domain && state.rr) {
      try {
        const record = await this.findRecord(state.domain, state.rr, 'AAAA', this.credentials())
        dnsValue = record?.Value || null
        error = null
        this.store.setSetting('ddns_last_dns', dnsValue || '')
      } catch (lookupError) { error = lookupError.message }
    }
    const localAddress = ipv6 ? normalizeIPv6(ipv6) : null
    const remoteAddress = dnsValue ? normalizeIPv6(dnsValue) : null
    const synced = !!(localAddress && remoteAddress && localAddress === remoteAddress)
    return { ...state, ipv6: ipv6 || state.ipv6, dnsValue, synced, lastError: error }
  }

  async sync() { return this.check(true) }

  async tick() { return this.check(false) }

  async check(force) {
    if (this.running) return this.running
    const run = this.execute(force)
    this.running = run
    try { return await run } finally { if (this.running === run) this.running = null }
  }

  async execute(force) {
    try {
      const config = this.config()
      if (!config.domain || !config.rr) throw new Error('尚未填写根域名与主机记录')
      const credentials = this.credentials()
      if (!credentials) throw new Error('尚未填写阿里云 AccessKey')
      const ipv6 = await this.detectIpv6()
      const now = Date.now()
      this.store.setSetting('ddns_last_check_at', String(now))
      if (!ipv6) throw new Error('未检测到公网 IPv6')
      if (!force) {
        const last = this.store.setting('ddns_last_ipv6', '')
        const verifiedAt = Number(this.store.setting('ddns_verified_at', '0')) || 0
        if (normalizeIPv6(last) === normalizeIPv6(ipv6) && now - verifiedAt < this.verifyIntervalMs) {
          return { changed: false, skipped: true, ipv6, host: hostOf(config.domain, config.rr) }
        }
      }
      const record = await this.findRecord(config.domain, config.rr, 'AAAA', credentials)
      if (record && normalizeIPv6(record.Value) === normalizeIPv6(ipv6)) {
        this.markSuccess(ipv6, record.Value || ipv6, now)
        return { changed: false, ipv6, host: hostOf(config.domain, config.rr), dnsValue: record.Value || ipv6 }
      }
      if (record) {
        await this.call('UpdateDomainRecord', { RecordId: record.RecordId, RR: config.rr, Type: 'AAAA', Value: ipv6, TTL: config.ttl }, credentials)
        this.markSuccess(ipv6, ipv6, now)
        return { changed: true, action: 'update', previous: record.Value, ipv6, host: hostOf(config.domain, config.rr) }
      }
      const conflict = await this.findRecord(config.domain, config.rr, 'CNAME', credentials)
      if (conflict) throw new Error(`主机记录 ${hostOf(config.domain, config.rr)} 已存在 CNAME，无法添加 AAAA；请先在阿里云 DNS 处理该记录`)
      await this.call('AddDomainRecord', { DomainName: config.domain, RR: config.rr, Type: 'AAAA', Value: ipv6, TTL: config.ttl }, credentials)
      this.markSuccess(ipv6, ipv6, now)
      return { changed: true, action: 'create', ipv6, host: hostOf(config.domain, config.rr) }
    } catch (error) {
      this.fail(error)
      throw error
    }
  }

  markSuccess(ipv6, dnsValue, now) {
    this.store.setSetting('ddns_last_ipv6', ipv6)
    this.store.setSetting('ddns_last_dns', dnsValue)
    this.store.setSetting('ddns_last_sync_at', String(now))
    this.store.setSetting('ddns_verified_at', String(now))
    this.store.setSetting('ddns_last_error', '')
  }

  fail(error) {
    this.store.setSetting('ddns_last_error', `${new Date().toISOString()} ${error?.message || String(error)}`.slice(0, 500))
  }

  async findRecord(domain, rr, type, credentials) {
    const parameters = { DomainName: domain, TypeKeyWord: type, PageSize: 500 }
    if (rr && rr !== '@') parameters.RRKeyWord = rr
    const data = await this.call('DescribeDomainRecords', parameters, credentials)
    const records = data?.DomainRecords?.Record
    const list = Array.isArray(records) ? records : []
    return list.find((record) => record.RR === rr && record.Type === type) || null
  }

  async call(action, parameters, credentials) {
    const common = {
      Action: action,
      Version: '2015-01-09',
      Format: 'JSON',
      AccessKeyId: credentials.accessKeyId,
      SignatureMethod: 'HMAC-SHA1',
      SignatureVersion: '1.0',
      SignatureNonce: randomUUID(),
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      ...parameters,
    }
    const response = await this.fetchImpl(aliyunSignedUrl(common, credentials.accessKeySecret), { signal: AbortSignal.timeout(15000) })
    let data = null
    try { data = await response.json() } catch {}
    if (!response.ok || data?.Code) {
      const code = data?.Code || `HTTP ${response.status}`
      const message = data?.Message || response.statusText || '阿里云 DNS 请求失败'
      throw new Error(`阿里云 DNS ${action} 失败：${code} ${message}`.trim())
    }
    return data || {}
  }
}