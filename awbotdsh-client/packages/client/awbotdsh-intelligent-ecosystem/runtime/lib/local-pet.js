import { randomUUID } from 'node:crypto'
import { petToolRisk } from './pet-tools.js'

const ROLES = new Set(['COMPANION', 'STEWARD', 'WATCHER', 'ENVOY', 'ARTISAN'])
const STYLES = new Set(['WARM', 'COACH', 'TECH', 'PLAYFUL'])
const LANGUAGES = new Set(['zh-CN', 'en', 'vi', 'ja', 'ar', 'fr', 'es', 'ru'])
export const RISKS = ['R0', 'R1', 'R2', 'R3']
const MEMBER_CAP = ['R0', 'R1', 'R2', 'R3']
const DISPUTED = ['R0', 'R1', 'R2']
const DEFAULT_PERSONA_PROMPT = '你是用户自己小世界里的灵宠，说话简短、有温度、不啰嗦，中文回复。你能替主人查看本机状态、整理世界内容、找人、做内容。凡是要动键盘鼠标、对外发送、删除、花钱、把资料交给平台的动作，必须先请求主人批准，被拒绝时不得重试、不得改走别的路径。'

const NAME_RULES = [
  { pattern: /^awbotdsh_rpa_act$/, method: /.*/, risk: 'R3' },
  { pattern: /^awbotdsh_rpa_(observe|screenshot|windows)$/, method: /.*/, risk: 'R1' },
  { pattern: /^awbotdsh_browser_act$/, method: /.*/, risk: 'R3' },
  { pattern: /^awbotdsh_browser_(manage|read)$/, method: /.*/, risk: 'R2' },
  { pattern: /^awbotdsh_browser_screenshot$/, method: /.*/, risk: 'R1' },
  { pattern: /^cua_(click|typeText|pressKey|scroll|drag|paste|invoke|setValue|performAction|sendKeyEvent|mouseMove)$/, method: /.*/, risk: 'R3' },
  { pattern: /^cua_(getCapabilities|listApps|findApps|getApp|listWindows|getState|listActions)$/, method: /.*/, risk: 'R1' },
  { pattern: /^cua_(activate|show)$/, method: /.*/, risk: 'R2' },
  { pattern: /^aipdd_/, method: /.*/, risk: 'R2' },
  { pattern: /^schedule_(create|edit|remove)$/, method: /.*/, risk: 'R2' },
  { pattern: /^workspace_files_/, method: /.*/, risk: 'R2' },
]
const BUILT_IN_POLICY = [
  { pattern: /^(cua|computer_use)$/, method: /^(getCapabilities|systemStatus)$/, risk: 'R0' },
  { pattern: /^(cua|computer_use)$/, method: /^(listApps|findApps|getApp|listWindows|getState|listActions)$/, risk: 'R1' },
  { pattern: /^awbotdsh_rpa$/, method: /^(observe|screenshot|windows)$/, risk: 'R1' },
  { pattern: /^awbotdsh_browser$/, method: /^screenshot$/, risk: 'R1' },
  { pattern: /^cua$/, method: /^(activate|show)$/, risk: 'R2' },
  { pattern: /^awbotdsh_browser$/, method: /^(manage|read)$/, risk: 'R2' },
  { pattern: /^workspace_files$/, method: /^(write|import|delete)$/, risk: 'R2' },
  { pattern: /^aipdd$/, method: /^(image_generate|image_edit|video_generate|audio_speech|transcribe)$/, risk: 'R2' },
  { pattern: /^schedule$/, method: /^(create|edit|remove)$/, risk: 'R2' },
  { pattern: /^cua$/, method: /^(click|typeText|pressKey|scroll|drag|paste|invoke|setValue|performAction|sendKeyEvent|mouseMove)$/, risk: 'R3' },
  { pattern: /^awbotdsh_rpa$/, method: /^act$/, risk: 'R3' },
  { pattern: /^awbotdsh_browser$/, method: /^act$/, risk: 'R3' },
  { pattern: /^local_social$/, method: /^(sendDirect|muteMember|removeMember)$/, risk: 'R3' },
  { pattern: /^local_content$/, method: /^(publish|announce|remove)$/, risk: 'R3' },
  { pattern: /^local_payment$/, method: /^(createOrder|refund)$/, risk: 'R3' },
  { pattern: /^local_points$/, method: /^(redeem|adjust)$/, risk: 'R3' },
  { pattern: /^sky$/, method: /.*/, risk: 'R3' },
  ...NAME_RULES,
]

function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function json(value, fallback = null) {
  if (value === null || value === undefined) return fallback
  if (typeof value === 'object') return value
  try { return JSON.parse(String(value)) } catch { return fallback }
}
function num(value, fallback) { const n = Number(value); return Number.isFinite(n) ? n : fallback }

const PUBLIC_KEYS = {
  pet_enabled: ['enabled', '0'], pet_kill_switch: ['killSwitch', '0'], pet_auto_outbound: ['autoOutbound', '0'],
  pet_max_concurrent: ['maxConcurrent', '3'], pet_default_steps: ['defaultSteps', '12'], pet_ask_ttl_minutes: ['askTtlMinutes', '5'],
  pet_member_access: ['memberAccess', '0'], pet_member_risk_cap: ['memberRiskCap', 'R1'],
  pet_daily_token_budget: ['dailyTokenBudget', '0'], pet_per_user_daily_token_budget: ['perUserDailyTokenBudget', '0'],
  pet_points_per_1k: ['pointsPer1k', '0'], pet_language: ['language', ''], pet_sky_enabled: ['skyEnabled', '0'],
  pet_visit_enabled: ['visitEnabled', '0'], pet_visit_daily_quota: ['visitDailyQuota', '20'], pet_heartbeat_minutes: ['heartbeatMinutes', '3'],
}

const PERSONA_LIMIT = 5
const BOOLEAN_KEYS = new Set(['enabled', 'killSwitch', 'autoOutbound', 'memberAccess', 'skyEnabled', 'visitEnabled'])
const COUNT_KEYS = new Set(['maxConcurrent', 'defaultSteps', 'askTtlMinutes', 'dailyTokenBudget', 'perUserDailyTokenBudget', 'pointsPer1k', 'visitDailyQuota', 'heartbeatMinutes'])

function personaView(row) {
  return {
    id: row.id, slot: row.world_slot, name: row.name, role: row.role, species: row.species || null,
    palette: json(row.palette, null), avatarFileId: row.avatar_file_id || null, systemPrompt: row.system_prompt,
    replyStyle: row.reply_style, language: row.language || null, toolExclusions: json(row.tool_exclusions, []) || [],
    riskOverrides: json(row.risk_overrides, {}) || {}, askDefault: row.ask_default, maxSteps: row.max_steps,
    isDefault: !!row.default_slot, bornAt: row.born_at || null, createdAt: row.created_at, updatedAt: row.updated_at,
  }
}

function threadView(row) {
  return { id: row.id, personaId: row.persona_id, ownerId: row.world_user_id || null, title: row.title || null, lastSeq: row.last_seq, compactedThrough: row.compacted_through, createdAt: row.created_at, updatedAt: row.updated_at }
}

function messageView(row) {
  return { id: row.id, threadId: row.thread_id, seq: row.seq, role: row.role, body: row.body, card: json(row.card_json, null), toolName: row.tool_name || null, runId: row.run_id || null, createdAt: row.created_at }
}

function runView(row) {
  return { id: row.id, threadId: row.thread_id, personaId: row.persona_id, requestedBy: row.requested_by || null, lane: row.lane, riskPeak: row.risk_peak, steps: row.steps, status: row.status, errorCode: row.error_code || null, tokensIn: row.tokens_in, tokensOut: row.tokens_out, pointsCharged: row.points_charged, startedAt: row.started_at, finishedAt: row.finished_at || null }
}

function approvalView(row) {
  return { id: row.id, runId: row.run_id, tool: row.tool_name, risk: row.risk, lane: row.lane, summary: row.summary, disclosure: row.disclosure || null, state: row.state, decidedBy: row.decided_by || null, createdAt: row.created_at, decidedAt: row.decided_at || null, expiresAt: row.expires_at, grantable: DISPUTED.includes(row.risk) }
}

function memoryView(row) {
  return { id: row.id, personaId: row.persona_id, ownerId: row.world_user_id || null, kind: row.kind, body: row.body, publicVisible: !!row.public_visible, pinned: !!row.pinned, updatedAt: row.updated_at }
}

export class LocalPet {
  constructor(store, auth, options = {}) {
    this.store = store
    this.auth = auth
    this.adapter = options.adapter || {}
    this.localPoints = options.points || null
    this.listeners = new Set()
  }
  bindAdapter(adapter) { this.adapter = adapter || {}; return this }
  // ---------- 事件 ----------
  on(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  emit(event) { for (const listener of [...this.listeners]) { try { listener(event) } catch {} } }
  now() { return Date.now() }
  db() { return this.store.db }

  // ---------- 配置 ----------
  settings() {
    const result = {}
    for (const [key, [name, fallback]] of Object.entries(PUBLIC_KEYS)) {
      const raw = this.store.setting(key, fallback) ?? fallback
      if (BOOLEAN_KEYS.has(name)) result[name] = String(raw) === '1'
      else if (COUNT_KEYS.has(name)) result[name] = Math.max(0, Math.floor(num(raw, num(fallback, 0))))
      else result[name] = String(raw)
    }
    result.memberRiskCap = MEMBER_CAP.includes(result.memberRiskCap) ? result.memberRiskCap : 'R1'
    return result
  }
  flag(name) { return String(this.store.setting(`pet_${name}`, '0')) === '1' }
  enabled() { return this.flag('enabled') }
  killSwitch() { return this.flag('kill_switch') }
  updateSettings(ownerId, input = {}) {
    const owner = this.auth.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可修改灵宠设置')
    const mapping = {
      enabled: 'pet_enabled', killSwitch: 'pet_kill_switch', autoOutbound: 'pet_auto_outbound', maxConcurrent: 'pet_max_concurrent',
      defaultSteps: 'pet_default_steps', askTtlMinutes: 'pet_ask_ttl_minutes', memberAccess: 'pet_member_access', memberRiskCap: 'pet_member_risk_cap',
      dailyTokenBudget: 'pet_daily_token_budget', perUserDailyTokenBudget: 'pet_per_user_daily_token_budget', pointsPer1k: 'pet_points_per_1k',
      language: 'pet_language', skyEnabled: 'pet_sky_enabled', visitEnabled: 'pet_visit_enabled', visitDailyQuota: 'pet_visit_daily_quota', heartbeatMinutes: 'pet_heartbeat_minutes',
    }
    const at = this.now()
    this.store.transaction(() => {
      for (const [key, value] of Object.entries(input)) {
        const column = mapping[key]
        if (!column || value === undefined) continue
        let stored = value
        if (typeof value === 'boolean') stored = value ? '1' : '0'
        if (key === 'memberRiskCap' && !MEMBER_CAP.includes(String(value))) throw new Error('成员风险上限无效')
        if (['maxConcurrent', 'defaultSteps', 'askTtlMinutes', 'dailyTokenBudget', 'perUserDailyTokenBudget', 'pointsPer1k', 'visitDailyQuota', 'heartbeatMinutes'].includes(key)) {
          stored = String(Math.max(0, Math.floor(num(value, 0))))
        }
        this.store.setSetting(column, stored)
      }
      this.store.setSetting('pet_updated_at', String(at))
    })
    const snapshot = this.settings()
    this.emit({ type: 'settings', settings: snapshot })
    return snapshot
  }

  // ---------- 风险目录（天生满配，只定义确认频率）----------
  baseRisk(tool, method) {
    const name = String(tool || '')
    const action = String(method || '')
    for (const entry of BUILT_IN_POLICY) {
      if (entry.pattern.test(name) && entry.method.test(action)) return entry.risk
    }
    return 'R2'
  }
  riskFor(tool, method, persona = null) {
    const key = method ? `${tool}.${method}` : String(tool || '')
    return this.raiseRisk(this.baseRisk(tool, method), key, persona)
  }
  riskForTool(tool, persona = null, method = '') {
    return this.raiseRisk(petToolRisk(tool) || this.baseRisk(tool, method || null), String(tool || ''), persona)
  }
  raiseRisk(base, key, persona = null) {
    const overrides = persona ? json(persona.risk_overrides, {}) || {} : {}
    const override = overrides[key]
    // 只允许上调风险级（更谨慎），不允许下调，且灵宠无法写入本表
    if (override && RISKS.indexOf(override) > RISKS.indexOf(base)) return override
    return base
  }
  policy(viewer = null) {
    const settings = this.settings()
    const exclusions = new Set(this.listPersonas(viewer).flatMap((persona) => persona.toolExclusions))
    return {
      memberRiskCap: settings.memberRiskCap, killSwitch: this.killSwitch(), autoOutbound: settings.autoOutbound,
      exclusions: [...exclusions], nonGrantable: ['R3'],
      catalog: BUILT_IN_POLICY.map((entry) => ({ tool: entry.pattern.source, method: entry.method.source, risk: entry.risk })),
    }
  }

  // ---------- 人设 ----------
  listPersonas() {
    return this.db().prepare('SELECT * FROM companion_personas ORDER BY default_slot DESC, created_at').all().map(personaView)
  }
  personaRow(id) { return this.db().prepare('SELECT * FROM companion_personas WHERE id=?').get(id) || null }
  persona(id) { const row = this.personaRow(id); return row ? personaView(row) : null }
  defaultPersona() {
    const row = this.db().prepare('SELECT * FROM companion_personas ORDER BY default_slot DESC, created_at LIMIT 1').get()
    return row ? personaView(row) : null
  }
  createPersona(ownerId, input = {}) {
    const owner = this.auth.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可创建灵宠')
    if (!this.enabled()) throw new Error('灵宠未开启')
    const count = this.db().prepare('SELECT COUNT(*) AS n FROM companion_personas').get().n
    if (count >= PERSONA_LIMIT) throw new Error(`最多同时养 ${PERSONA_LIMIT} 只灵宠`)
    const name = text(input.name, 32)
    if (!name) throw new Error('灵宠需要名字')
    const role = text(input.role, 16).toUpperCase() || 'COMPANION'
    if (!ROLES.has(role)) throw new Error('未知的职阶')
    const replyStyle = text(input.replyStyle, 12).toUpperCase() || 'WARM'
    if (!STYLES.has(replyStyle)) throw new Error('未知的性格')
    const language = text(input.language, 8) || null
    if (language && !LANGUAGES.has(language)) throw new Error('未知的语言')
    const at = this.now()
    const id = randomUUID()
    const slot = (this.db().prepare('SELECT COALESCE(MAX(world_slot), -1) + 1 AS n FROM companion_personas').get().n)
    const overrides = {}
    if (input.riskOverrides && typeof input.riskOverrides === 'object') {
      for (const [key, value] of Object.entries(input.riskOverrides)) {
        const risk = String(value).toUpperCase()
        if (RISKS.includes(risk)) overrides[text(key, 96)] = risk
      }
    }
    this.store.transaction(() => {
      this.db().prepare('INSERT INTO companion_personas(id,world_slot,name,role,species,palette,system_prompt,reply_style,language,tool_exclusions,risk_overrides,ask_default,max_steps,default_slot,born_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, slot, name, role, text(input.species, 32) || null, input.palette ? JSON.stringify(input.palette) : null,
          text(input.systemPrompt, 4000) || DEFAULT_PERSONA_PROMPT, replyStyle, language,
          JSON.stringify(Array.isArray(input.toolExclusions) ? input.toolExclusions.slice(0, 64).map((v) => text(v, 80)).filter(Boolean) : []),
          JSON.stringify(overrides), input.askDefault === 'DAY' ? 'DAY' : 'SESSION',
          Math.min(40, Math.max(1, num(input.maxSteps, this.settings().defaultSteps))), count === 0 ? 1 : 0, at, at, at)
      this.store.setSetting('pet_born_at', String(at))
    })
    const persona = this.persona(id)
    this.emit({ type: 'persona', action: 'created', persona })
    return persona
  }
  updatePersona(ownerId, id, input = {}) {
    const owner = this.auth.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可修改灵宠')
    const row = this.personaRow(id)
    if (!row) throw new Error('灵宠不存在')
    const fields = {}
    if (input.name !== undefined) { const v = text(input.name, 32); if (!v) throw new Error('灵宠需要名字'); fields.name = v }
    if (input.role !== undefined) { const v = text(input.role, 16).toUpperCase(); if (!ROLES.has(v)) throw new Error('未知的职阶'); fields.role = v }
    if (input.replyStyle !== undefined) { const v = text(input.replyStyle, 12).toUpperCase(); if (!STYLES.has(v)) throw new Error('未知的性格'); fields.reply_style = v }
    if (input.language !== undefined) { const v = text(input.language, 8) || null; if (v && !LANGUAGES.has(v)) throw new Error('未知的语言'); fields.language = v }
    if (input.species !== undefined) fields.species = text(input.species, 32) || null
    if (input.palette !== undefined) fields.palette = input.palette ? JSON.stringify(input.palette) : null
    if (input.systemPrompt !== undefined) fields.system_prompt = text(input.systemPrompt, 4000) || DEFAULT_PERSONA_PROMPT
    if (input.askDefault !== undefined) fields.ask_default = input.askDefault === 'DAY' ? 'DAY' : 'SESSION'
    if (input.maxSteps !== undefined) fields.max_steps = Math.min(40, Math.max(1, num(input.maxSteps, row.max_steps)))
    if (input.toolExclusions !== undefined) {
      if (!Array.isArray(input.toolExclusions)) throw new Error('排除的工具需为数组')
      fields.tool_exclusions = JSON.stringify(input.toolExclusions.slice(0, 64).map((v) => text(v, 80)).filter(Boolean))
    }
    if (input.riskOverrides !== undefined) {
      if (typeof input.riskOverrides !== 'object' || input.riskOverrides === null) throw new Error('风险覆盖需为对象')
      const clean = {}
      for (const [key, value] of Object.entries(input.riskOverrides)) {
        const risk = String(value).toUpperCase()
        if (!RISKS.includes(risk)) throw new Error('未知的风险级')
        clean[text(key, 96)] = risk
      }
      fields.risk_overrides = JSON.stringify(clean)
    }
    const keys = Object.keys(fields)
    if (!keys.length) return personaView(row)
    const at = this.now()
    this.db().prepare(`UPDATE companion_personas SET ${keys.map((k) => `${k}=?`).join(',')} , updated_at=? WHERE id=?`).run(...keys.map((k) => fields[k]), at, id)
    const persona = this.persona(id)
    this.emit({ type: 'persona', action: 'updated', persona })
    return persona
  }
  removePersona(ownerId, id) {
    const owner = this.auth.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可送走灵宠')
    if (this.db().prepare('SELECT COUNT(*) AS n FROM companion_personas').get().n <= 1) throw new Error('至少留一只灵宠，可先关闭灵宠总开关')
    this.store.transaction(() => {
      this.db().prepare('DELETE FROM companion_personas WHERE id=?').run(id)
      this.db().prepare('INSERT OR IGNORE INTO world_point_rules(id,event_type,points,daily_limit,per_ref_limit,enabled,config_json,updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run('rule:PET_EARN', 'PET_EARN', 5, null, 1, 1, '{}', at)
      this.db().prepare('UPDATE companion_personas SET default_slot=1 WHERE id=(SELECT id FROM companion_personas ORDER BY created_at LIMIT 1)').run()
    })
    this.emit({ type: 'persona', action: 'removed', personaId: id })
    return { removed: true, id }
  }

  // ---------- 线程与消息 ----------
  canUse(viewer) {
    if (!viewer) return false
    if (viewer.role === 'OWNER') return true
    return this.settings().memberAccess
  }
  assertViewer(viewer) {
    if (!this.enabled()) throw new Error('灵宠还没被叫醒')
    if (!this.canUse(viewer)) throw new Error('主人尚未向成员开放灵宠')
  }
  ensureThread(viewer, personaId = null, input = {}) {
    this.assertViewer(viewer)
    const persona = personaId ? this.persona(personaId) : this.defaultPersona()
    if (!persona) throw new Error('还没有灵宠')
    const userId = viewer.role === 'OWNER' ? (input.ownerId || viewer.id) : viewer.id
    const existing = this.db().prepare('SELECT * FROM companion_threads WHERE persona_id=? AND world_user_id IS ?').get(persona.id, userId)
    if (existing) return threadView(existing)
    const at = this.now()
    const id = randomUUID()
    this.db().prepare('INSERT INTO companion_threads(id,persona_id,world_user_id,title,last_seq,compacted_through,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, persona.id, userId, text(input.title, 80) || null, 0, 0, at, at)
    return threadView(this.db().prepare('SELECT * FROM companion_threads WHERE id=?').get(id))
  }
  listThreads(viewer) {
    this.assertViewer(viewer)
    const rows = viewer.role === 'OWNER'
      ? this.db().prepare('SELECT * FROM companion_threads ORDER BY updated_at DESC LIMIT 100').all()
      : this.db().prepare('SELECT * FROM companion_threads WHERE world_user_id=? ORDER BY updated_at DESC LIMIT 100').all(viewer.id)
    return rows.map((row) => ({ ...threadView(row), persona: this.persona(row.persona_id) }))
  }
  threadFor(viewer, threadId) {
    const row = this.db().prepare('SELECT * FROM companion_threads WHERE id=?').get(threadId)
    if (!row) throw new Error('会话不存在')
    if (viewer.role !== 'OWNER' && row.world_user_id !== viewer.id) throw new Error('无权访问该会话')
    return row
  }
  messages(viewer, threadId, afterSeq = 0, limit = 200) {
    const row = this.threadFor(viewer, threadId)
    const since = Math.max(0, num(afterSeq, 0))
    return this.db().prepare('SELECT * FROM companion_messages WHERE thread_id=? AND seq>? ORDER BY seq LIMIT ?').all(row.id, since, Math.min(500, Math.max(1, num(limit, 200)))).map(messageView)
  }
  appendMessage(threadId, role, body, extra = {}) {
    const at = this.now()
    const id = extra.id || randomUUID()
    const seq = this.store.transaction(() => {
      const thread = this.db().prepare('SELECT last_seq FROM companion_threads WHERE id=?').get(threadId)
      const next = (thread?.last_seq || 0) + 1
      this.db().prepare('INSERT INTO companion_messages(id,thread_id,seq,role,body,card_json,tool_name,run_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, threadId, next, role, String(body ?? ''), extra.card ? JSON.stringify(extra.card) : null, extra.toolName || null, extra.runId || null, at)
      this.db().prepare('UPDATE companion_threads SET last_seq=?, updated_at=? WHERE id=?').run(next, at, threadId)
      return next
    })
    const message = messageView(this.db().prepare('SELECT * FROM companion_messages WHERE thread_id=? AND seq=?').get(threadId, seq))
    this.emit({ type: 'message', threadId, message })
    return message
  }
  appendUser(viewer, threadId, body) {
    const thread = this.threadFor(viewer, threadId)
    return this.appendMessage(thread.id, 'USER', text(body, 8000))
  }
  renameThread(viewer, threadId, title) {
    const thread = this.threadFor(viewer, threadId)
    this.db().prepare('UPDATE companion_threads SET title=?, updated_at=? WHERE id=?').run(text(title, 80) || null, this.now(), thread.id)
    return threadView(this.db().prepare('SELECT * FROM companion_threads WHERE id=?').get(thread.id))
  }
  updateMessage(messageId, body, extra = {}) {
    const row = this.db().prepare('SELECT * FROM companion_messages WHERE id=?').get(messageId)
    if (!row) return null
    this.db().prepare('UPDATE companion_messages SET body=?, card_json=COALESCE(?, card_json) WHERE id=?')
      .run(String(body ?? ''), extra.card ? JSON.stringify(extra.card) : null, messageId)
    const message = messageView(this.db().prepare('SELECT * FROM companion_messages WHERE id=?').get(messageId))
    this.emit({ type: 'message', threadId: message.threadId, message, update: true })
    return message
  }
  beginAssistant(threadId, runId) {
    return this.appendMessage(threadId, 'ASSISTANT', '', { runId })
  }

  // ---------- 回合 ----------
  startRun(viewer, threadId, input = {}) {
    const thread = this.threadFor(viewer, threadId)
    const persona = this.persona(thread.persona_id)
    if (!persona) throw new Error('灵宠不存在')
    const settings = this.settings()
    const active = this.db().prepare("SELECT COUNT(*) AS n FROM companion_runs WHERE thread_id=? AND status IN ('RUNNING','PENDING_APPROVAL')").get(thread.id).n
    if (active >= Math.max(1, settings.maxConcurrent)) throw new Error('灵宠正在忙，稍后再说')
    if (this.killSwitch() && ['R2', 'R3'].includes(input.riskPeak || 'R0')) throw new Error('爪子被收起来了')
    const quota = this.quotaStatus(thread.world_user_id || viewer.id)
    if (!quota.allowed) {
      const blocked = this.newRunRow(thread, persona, viewer, { ...input, status: 'QUOTA_STOPPED', errorCode: quota.error })
      this.emit({ type: 'run', action: 'quota', run: blocked })
      return { run: blocked, blocked: true }
    }
    const run = this.newRunRow(thread, persona, viewer, input)
    this.emit({ type: 'run', action: 'started', run })
    return { run, blocked: false }
  }
  newRunRow(thread, persona, viewer, input) {
    const id = input.runId || randomUUID()
    const at = this.now()
    const lane = ['GROUND', 'SKY', 'VISIT', 'MIXED'].includes(input.lane) ? input.lane : 'GROUND'
    const riskPeak = RISKS.includes(input.riskPeak) ? input.riskPeak : 'R0'
    const status = ['RUNNING', 'PENDING_APPROVAL', 'DONE', 'FAILED', 'CANCELLED', 'QUOTA_STOPPED', 'CLAWED'].includes(input.status) ? input.status : 'RUNNING'
    this.db().prepare('INSERT INTO companion_runs(id,thread_id,persona_id,requested_by,lane,risk_peak,steps,status,error_code,tokens_in,tokens_out,points_charged,started_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, thread.id, persona.id, viewer.id, lane, riskPeak, 0, status, input.errorCode || null, 0, 0, 0, at, status === 'RUNNING' ? null : at)
    return runView(this.db().prepare('SELECT * FROM companion_runs WHERE id=?').get(id))
  }
  getRun(runId) { const row = this.db().prepare('SELECT * FROM companion_runs WHERE id=?').get(runId); return row ? runView(row) : null }
  bumpRun(runId, patch = {}) {
    const row = this.db().prepare('SELECT * FROM companion_runs WHERE id=?').get(runId)
    if (!row) return null
    const risk = RISKS.includes(patch.risk) && RISKS.indexOf(patch.risk) > RISKS.indexOf(row.risk_peak) ? patch.risk : row.risk_peak
    this.db().prepare('UPDATE companion_runs SET steps=steps+1, risk_peak=?, tokens_in=tokens_in+?, tokens_out=tokens_out+? WHERE id=?')
      .run(risk, Math.max(0, num(patch.tokensIn, 0)), Math.max(0, num(patch.tokensOut, 0)), runId)
    return this.getRun(runId)
  }
  finishRun(runId, patch = {}) {
    const row = this.db().prepare('SELECT * FROM companion_runs WHERE id=?').get(runId)
    if (!row) return null
    const status = ['RUNNING', 'PENDING_APPROVAL', 'DONE', 'FAILED', 'CANCELLED', 'QUOTA_STOPPED', 'CLAWED'].includes(patch.status) ? patch.status : 'DONE'
    const at = this.now()
    this.db().prepare('UPDATE companion_runs SET status=?, error_code=?, risk_peak=?, steps=?, tokens_in=?, tokens_out=?, points_charged=?, finished_at=? WHERE id=?')
      .run(status, patch.errorCode || null,
        RISKS.includes(patch.riskPeak) ? patch.riskPeak : row.risk_peak,
        Math.max(0, num(patch.steps, row.steps)), Math.max(0, num(patch.tokensIn, row.tokens_in)), Math.max(0, num(patch.tokensOut, row.tokens_out)),
        Math.max(0, num(patch.pointsCharged, row.points_charged)), status === 'RUNNING' ? null : at, runId)
    const run = this.getRun(runId)
    this.emit({ type: 'run', action: 'finished', run })
    return run
  }
  cancelRun(viewer, runId) {
    const run = this.getRun(runId)
    if (!run) throw new Error('回合不存在')
    if (viewer.role !== 'OWNER' && run.requestedBy !== viewer.id) throw new Error('无权取消该回合')
    const finished = this.finishRun(runId, { status: 'CANCELLED', errorCode: 'PET_CANCELLED', steps: run.steps })
    this.expireApprovals(runId)
    this.emit({ type: 'state', threadId: run.threadId })
    return finished
  }

  // ---------- 审批与放行 ----------
  createApproval(runId, input = {}) {
    const run = this.getRun(runId)
    if (!run) throw new Error('回合不存在')
    const risk = RISKS.includes(input.risk) ? input.risk : 'R2'
    const settings = this.settings()
    const ttl = Math.max(1, settings.askTtlMinutes) * 60 * 1000
    const id = randomUUID()
    const at = this.now()
    this.db().prepare('INSERT INTO companion_approvals(id,run_id,tool_name,risk,lane,summary,disclosure,state,decided_by,created_at,decided_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, runId, text(input.tool, 96), risk, ['GROUND', 'SKY', 'VISIT'].includes(input.lane) ? input.lane : 'GROUND',
        text(input.summary, 300) || '需要主人点头', risk === 'R3' ? text(input.disclosure, 4000) || null : text(input.disclosure, 2000) || null, 'PENDING', null, at, null, at + ttl)
    this.db().prepare("UPDATE companion_runs SET status='PENDING_APPROVAL', risk_peak=? WHERE id=? AND status='RUNNING'").run(risk, runId)
    const approval = approvalView(this.db().prepare('SELECT * FROM companion_approvals WHERE id=?').get(id))
    this.emit({ type: 'approval', action: 'required', approval })
    return approval
  }
  approval(id) { const row = this.db().prepare('SELECT * FROM companion_approvals WHERE id=?').get(id); return row ? approvalView(row) : null }
  pendingApprovals(viewer, threadId = null) {
    if (!viewer) return []
    const rows = viewer.role === 'OWNER'
      ? this.db().prepare("SELECT a.* FROM companion_approvals a JOIN companion_runs r ON r.id=a.run_id WHERE a.state='PENDING' AND a.expires_at>? ORDER BY a.created_at DESC LIMIT 200").all(this.now())
      : this.db().prepare("SELECT a.* FROM companion_approvals a JOIN companion_runs r ON r.id=a.run_id WHERE a.state='PENDING' AND r.requested_by=? AND a.expires_at>? ORDER BY a.created_at DESC LIMIT 50").all(viewer.id, this.now())
    return rows.map(approvalView).filter((item) => !threadId || this.getRun(item.runId)?.threadId === threadId)
  }
  decideApproval(viewer, id, decision) {
    const row = this.db().prepare('SELECT * FROM companion_approvals WHERE id=?').get(id)
    if (!row) throw new Error('待审已消失')
    const run = this.getRun(row.run_id)
    if (!run) throw new Error('回合不存在')
    const requester = run.requestedBy ? this.auth.userById(run.requestedBy) : null
    const requesterIsOwner = requester?.role === 'OWNER'
    const cap = this.settings().memberRiskCap
    const ownerOnly = !requesterIsOwner && RISKS.indexOf(row.risk) > RISKS.indexOf(cap)
    if (viewer.role !== 'OWNER') {
      if (run.requestedBy !== viewer.id) throw new Error('无权处理该待审')
      if (ownerOnly) throw new Error('这个动作需要主人亲自批准')
    }
    if (row.state !== 'PENDING') return approvalView(row)
    if (row.expires_at <= this.now()) {
      this.db().prepare("UPDATE companion_approvals SET state='EXPIRED', decided_at=? WHERE id=? AND state='PENDING'").run(this.now(), id)
      return this.approval(id)
    }
    const normalized = String(decision ?? '').toUpperCase()
    const approved = ['APPROVE', 'ALLOW_ONCE', 'ALLOW_ALWAYS', 'TRUE'].includes(normalized) || decision === true
    if (!approved && !['DENY', 'FALSE'].includes(normalized) && decision !== false) throw new Error('未知的决定')
    const always = approved && normalized === 'ALLOW_ALWAYS'
    if (always && row.risk === 'R3') throw new Error('R3 动作不可永久放行，只能逐次批准')
    if (approved && this.killSwitch() && row.risk === 'R3') throw new Error('收爪状态下不能批准 R3 动作')
    const at = this.now()
    this.store.transaction(() => {
      this.db().prepare("UPDATE companion_approvals SET state=?, decided_by=?, decided_at=? WHERE id=? AND state='PENDING'").run(approved ? 'APPROVED' : 'DENIED', viewer.id, at, id)
      if (always) {
        const persona = this.personaRow(run.personaId)
        const scope = persona?.ask_default === 'DAY' ? 'DAY' : 'SESSION'
        const ttl = scope === 'DAY' ? at + 24 * 60 * 60 * 1000 : at + 12 * 60 * 60 * 1000
        this.db().prepare('INSERT INTO companion_tool_grants(persona_id,tool_name,risk,lane,decision,scope,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(persona_id,tool_name) DO UPDATE SET risk=excluded.risk,lane=excluded.lane,decision=excluded.decision,scope=excluded.scope,expires_at=excluded.expires_at')
          .run(run.personaId, row.tool_name, row.risk, row.lane, 'ALLOW_ALWAYS', scope, ttl, at)
      }
      const pending = this.db().prepare("SELECT COUNT(*) AS n FROM companion_approvals WHERE run_id=? AND state='PENDING'").get(row.run_id).n
      if (!pending) this.db().prepare("UPDATE companion_runs SET status='RUNNING' WHERE id=? AND status='PENDING_APPROVAL'").run(row.run_id)
    })
    const approval = this.approval(id)
    this.emit({ type: 'approval', action: approved ? 'approved' : 'denied', approval })
    return approval
  }
  expireApprovals(runId = null) {
    const at = this.now()
    const sql = runId
      ? "UPDATE companion_approvals SET state='EXPIRED', decided_at=? WHERE state='PENDING' AND run_id=?"
      : "UPDATE companion_approvals SET state='EXPIRED', decided_at=? WHERE state='PENDING' AND expires_at<=?"
    const info = runId ? this.db().prepare(sql).run(at, runId) : this.db().prepare(sql).run(at)
    return info?.changes || 0
  }
  hasGrant(personaId, toolName, nowTs = this.now()) {
    const row = this.db().prepare('SELECT * FROM companion_tool_grants WHERE persona_id=? AND tool_name=?').get(personaId, String(toolName || ''))
    if (!row) return null
    if (row.expires_at && row.expires_at <= nowTs) {
      this.db().prepare('DELETE FROM companion_tool_grants WHERE persona_id=? AND tool_name=?').run(personaId, String(toolName || ''))
      return null
    }
    return { tool: row.tool_name, risk: row.risk, lane: row.lane, decision: row.decision, scope: row.scope, expiresAt: row.expires_at || null }
  }
  grant(viewer, personaId, input = {}) {
    const persona = this.persona(personaId)
    if (!persona) throw new Error('灵宠不存在')
    if (viewer.role !== 'OWNER' && viewer.id !== personaId && !this.isThreadOwner(viewer, personaId)) throw new Error('无权设置放行')
    const tool = text(input.tool, 96)
    if (!tool) throw new Error('需要工具名')
    const risk = RISKS.includes(input.risk) ? input.risk : this.baseRisk(tool, input.method)
    if (risk === 'R3') throw new Error('R3 动作不可永久放行，只能逐次批准')
    const decision = input.decision === 'DENY' ? 'DENY' : 'ALLOW_ALWAYS'
    const scope = ['SESSION', 'DAY', 'PERMANENT'].includes(input.scope) ? input.scope : 'DAY'
    const ttl = scope === 'PERMANENT' ? null : scope === 'DAY' ? this.now() + 24 * 60 * 60 * 1000 : null
    this.db().prepare('INSERT INTO companion_tool_grants(persona_id,tool_name,risk,lane,decision,scope,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(persona_id,tool_name) DO UPDATE SET risk=excluded.risk,lane=excluded.lane,decision=excluded.decision,scope=excluded.scope,expires_at=excluded.expires_at')
      .run(personaId, tool, risk, ['GROUND', 'SKY', 'VISIT'].includes(input.lane) ? input.lane : 'GROUND', decision, scope, ttl, this.now())
    const grants = this.grants(personaId)
    this.emit({ type: 'grants', personaId, grants })
    return { grants }
  }
  isThreadOwner(viewer, personaId) {
    return !!this.db().prepare('SELECT 1 AS ok FROM companion_threads WHERE persona_id=? AND world_user_id=?').get(personaId, viewer.id)
  }
  revokeGrant(viewer, personaId, toolName) {
    if (viewer.role !== 'OWNER') throw new Error('仅主人可撤销放行')
    this.db().prepare('DELETE FROM companion_tool_grants WHERE persona_id=? AND tool_name=?').run(personaId, text(toolName, 96))
    return { grants: this.grants(personaId) }
  }
  grants(personaId) {
    return this.db().prepare('SELECT * FROM companion_tool_grants WHERE persona_id=? ORDER BY created_at DESC').all(personaId).map((row) => ({ tool: row.tool_name, risk: row.risk, lane: row.lane, decision: row.decision, scope: row.scope, expiresAt: row.expires_at || null }))
  }

  // ---------- 天影任务 ----------
  createDispatch(runId, input = {}) {
    const id = randomUUID()
    const at = this.now()
    this.db().prepare('INSERT INTO companion_dispatch(id,run_id,lane,endpoint,remote_id,payload_hash,payload_preview,state,progress,attempts,next_poll_at,cursor,result_json,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, runId, input.lane === 'VISIT' ? 'VISIT' : 'SKY', text(input.endpoint, 120), input.remoteId || null,
        text(input.hash, 64), text(input.preview, 300), 'QUEUED', 0, 0, at, input.pollSpec ? JSON.stringify(input.pollSpec) : null, null, null, at, at)
    const dispatch = this.dispatch(id)
    this.emit({ type: 'dispatch', action: 'queued', dispatch })
    return dispatch
  }
  dispatch(id) {
    const row = this.db().prepare('SELECT * FROM companion_dispatch WHERE id=?').get(id)
    if (!row) return null
    return { id: row.id, runId: row.run_id, lane: row.lane, endpoint: row.endpoint, remoteId: row.remote_id || null, preview: row.payload_preview, state: row.state, progress: row.progress, attempts: row.attempts, nextPollAt: row.next_poll_at || null, pollSpec: row.cursor ? JSON.parse(row.cursor) : null, result: json(row.result_json, null), error: row.error || null, createdAt: row.created_at }
  }
  updateDispatch(id, patch = {}) {
    const row = this.db().prepare('SELECT * FROM companion_dispatch WHERE id=?').get(id)
    if (!row) return null
    this.db().prepare('UPDATE companion_dispatch SET state=?, progress=?, attempts=?, remote_id=COALESCE(?, remote_id), next_poll_at=?, result_json=?, error=?, updated_at=? WHERE id=?')
      .run(patch.state || row.state, Math.max(0, num(patch.progress, row.progress)), Math.max(0, num(patch.attempts, row.attempts)),
        patch.remoteId || null,
        patch.nextPollAt === null ? null : num(patch.nextPollAt, row.next_poll_at), patch.result !== undefined ? JSON.stringify(patch.result) : row.result_json,
        patch.error !== undefined ? patch.error : row.error, this.now(), id)
    const dispatch = this.dispatch(id)
    this.emit({ type: 'dispatch', action: dispatch.state.toLowerCase(), dispatch })
    return dispatch
  }
  dispatchDue(limit = 10) {
    return this.db().prepare("SELECT * FROM companion_dispatch WHERE state IN ('QUEUED','RUNNING') AND (next_poll_at IS NULL OR next_poll_at<=?) ORDER BY created_at LIMIT ?")
      .all(this.now(), Math.max(1, Math.min(50, num(limit, 10)))).map((row) => ({ ...this.dispatch(row.id), createdAt: row.created_at }))
  }
  dispatches(limit = 50) {
    return this.db().prepare('SELECT * FROM companion_dispatch ORDER BY created_at DESC LIMIT ?').all(Math.max(1, Math.min(200, num(limit, 50)))).map((row) => this.dispatch(row.id))
  }

  // ---------- 记忆 ----------
  remember(personaId, input = {}) {
    const persona = this.persona(personaId)
    if (!persona) throw new Error('灵宠不存在')
    const kind = ['FACT', 'PREFERENCE', 'SUMMARY', 'TASK', 'PUBLIC_CARD'].includes(input.kind) ? input.kind : 'FACT'
    const body = text(input.body, 4000)
    if (!body) throw new Error('记忆内容为空')
    const publicVisible = kind === 'PUBLIC_CARD' && input.publicVisible === true ? 1 : 0
    const at = this.now()
    const id = randomUUID()
    this.db().prepare('INSERT INTO companion_memory(id,persona_id,world_user_id,kind,body,public_visible,source_thread_id,pinned,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, personaId, input.ownerId || null, kind, body, publicVisible, input.threadId || null, input.pinned ? 1 : 0, at, at)
    return memoryView(this.db().prepare('SELECT * FROM companion_memory WHERE id=?').get(id))
  }
  memory(personaId, options = {}) {
    const limit = Math.min(200, Math.max(1, num(options.limit, 50)))
    const rows = this.db().prepare('SELECT * FROM companion_memory WHERE persona_id=? AND (? IS NULL OR world_user_id IS ? OR world_user_id IS NULL) ORDER BY pinned DESC, updated_at DESC LIMIT ?')
      .all(personaId, options.ownerId || null, options.ownerId || null, limit)
    return rows.map(memoryView)
  }
  publicCard(personaId) {
    const row = this.db().prepare("SELECT * FROM companion_memory WHERE persona_id=? AND kind='PUBLIC_CARD' AND public_visible=1 ORDER BY updated_at DESC LIMIT 1").get(personaId)
    return row ? memoryView(row) : null
  }
  forget(viewer, id) {
    const row = this.db().prepare('SELECT * FROM companion_memory WHERE id=?').get(id)
    if (!row) return { forgotten: false }
    if (viewer.role !== 'OWNER') throw new Error('仅主人可删除记忆')
    this.db().prepare('DELETE FROM companion_memory WHERE id=?').run(id)
    return { forgotten: true, id }
  }
  forgetAll(viewer, personaId) {
    if (viewer.role !== 'OWNER') throw new Error('仅主人可清空记忆')
    const info = this.db().prepare('DELETE FROM companion_memory WHERE persona_id=?').run(personaId)
    return { forgotten: info?.changes || 0, personaId }
  }

  // ---------- 口粮（纯资源，不解锁任何东西）----------
  dayKey() { return new Date().toISOString().slice(0, 10) }
  usageTotal(scope) {
    const row = this.db().prepare("SELECT COALESCE(SUM(tokens_in + tokens_out),0) AS n FROM companion_runs WHERE started_at>=? AND (? IS NULL OR requested_by=?)").get(new Date(`${this.dayKey()}T00:00:00Z`).getTime(), scope, scope)
    return row.n
  }
  quotaStatus(userId) {
    const settings = this.settings()
    const total = this.usageTotal(null)
    const own = userId ? this.usageTotal(userId) : 0
    if (settings.dailyTokenBudget > 0 && total >= settings.dailyTokenBudget) return { allowed: false, error: 'PET_QUOTA_EXCEEDED', scope: 'WORLD', used: total, budget: settings.dailyTokenBudget }
    if (userId && settings.perUserDailyTokenBudget > 0 && own >= settings.perUserDailyTokenBudget) return { allowed: false, error: 'PET_QUOTA_EXCEEDED', scope: 'USER', used: own, budget: settings.perUserDailyTokenBudget }
    const remaining = settings.dailyTokenBudget > 0 ? Math.max(0, settings.dailyTokenBudget - total) : null
    return {
      allowed: true, used: total, own, budget: settings.dailyTokenBudget, remaining,
      low: remaining !== null && remaining > 0 && remaining / settings.dailyTokenBudget < 0.1,
      pointsPer1k: settings.pointsPer1k,
    }
  }
  charge(userId, tokens, runId) {
    const settings = this.settings()
    const points = settings.pointsPer1k > 0 ? Math.ceil(Math.max(0, num(tokens, 0)) / 1000 * settings.pointsPer1k) : 0
    if (!points || !userId) return { pointsCharged: 0 }
    if (!this.localPoints) return { pointsCharged: 0, skipped: 'NO_POINTS_MODULE' }
    try {
      this.localPoints.add(userId, -points, 'PET_RUN', { idempotencyKey: runId, note: '灵宠口粮' })
      return { pointsCharged: points }
    } catch (error) {
      return { pointsCharged: 0, error: error.message }
    }
  }
  refund(userId, points, runId) {
    if (!userId || points <= 0 || !this.localPoints) return { refunded: 0 }
    try {
      this.localPoints.add(userId, points, 'PET_REFUND', { idempotencyKey: `${runId}:refund`, note: '灵宠回合未完成冲回' })
      return { refunded: points }
    } catch { return { refunded: 0 } }
  }

  // ---------- 状态派生（无养成）----------
  status(viewer) {
    const settings = this.settings()
    const personas = this.listPersonas()
    const running = this.db().prepare("SELECT COUNT(*) AS n FROM companion_runs WHERE status IN ('RUNNING','PENDING_APPROVAL')").get().n
    const pending = this.db().prepare("SELECT COUNT(*) AS n FROM companion_approvals WHERE state='PENDING' AND expires_at>?").get(this.now()).n
    const quota = this.quotaStatus(viewer?.role === 'OWNER' ? null : viewer?.id)
    const caps = this.adapterCapabilities()
    const state = this.killSwitch() ? 'CLAWED'
      : !settings.enabled ? 'OFF'
        : quota.allowed === false ? 'HUNGRY'
          : pending > 0 ? 'WAITING'
            : running > 0 ? 'BUSY' : 'IDLE'
    return {
      enabled: settings.enabled, state, killSwitch: this.killSwitch(), autoOutbound: settings.autoOutbound,
      memberAccess: settings.memberAccess, memberRiskCap: settings.memberRiskCap,
      personas: viewer ? personas : [], defaultPersona: personas[0] || null,
      quota: { used: quota.used || 0, budget: settings.dailyTokenBudget, remaining: quota.remaining ?? null, low: !!quota.low, pointsPer1k: settings.pointsPer1k },
      counters: { running, pending, dispatch: this.db().prepare("SELECT COUNT(*) AS n FROM companion_dispatch WHERE state IN ('QUEUED','RUNNING')").get().n, messages: this.db().prepare('SELECT COUNT(*) AS n FROM companion_messages').get().n },
      capabilities: caps,
    }
  }
  adapterCapabilities() {
    const adapter = this.adapter || {}
    const pet = adapter.pet || {}
    return {
      chat: !!pet.chat, tools: !!pet.listTools, approvals: !!pet.askApproval, computerUse: !!pet.computerUse,
      sky: !!(pet.skyClient || pet.sky), schedule: !!pet.schedule, files: !!pet.files, skills: !!pet.listSkills,
    }
  }
  tools(viewer) {
    const pet = (this.adapter || {}).pet || {}
    const list = typeof pet.listTools === 'function' ? pet.listTools(viewer) : []
    const exclusions = new Set(this.listPersonas().flatMap((p) => p.toolExclusions))
    return (Array.isArray(list) ? list : []).map((tool) => {
      const name = typeof tool === 'string' ? tool : tool.name
      const risk = this.baseRisk(name, tool?.method)
      return { name, label: typeof tool === 'object' ? tool.description || null : null, risk, excluded: exclusions.has(name) }
    })
  }
  summary() {
    return {
      personas: this.db().prepare('SELECT COUNT(*) AS n FROM companion_personas').get().n,
      threads: this.db().prepare('SELECT COUNT(*) AS n FROM companion_threads').get().n,
      messages: this.db().prepare('SELECT COUNT(*) AS n FROM companion_messages').get().n,
      runs: this.db().prepare('SELECT COUNT(*) AS n FROM companion_runs').get().n,
      pending: this.db().prepare("SELECT COUNT(*) AS n FROM companion_approvals WHERE state='PENDING'").get().n,
      dispatch: this.db().prepare('SELECT COUNT(*) AS n FROM companion_dispatch').get().n,
      memory: this.db().prepare('SELECT COUNT(*) AS n FROM companion_memory').get().n,
      tokens: this.db().prepare('SELECT COALESCE(SUM(tokens_in + tokens_out),0) AS n FROM companion_runs').get().n,
      enabled: this.enabled(), killSwitch: this.killSwitch(),
    }
  }
}
