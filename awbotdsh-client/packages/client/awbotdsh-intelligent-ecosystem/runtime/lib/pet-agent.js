import { randomUUID } from 'node:crypto'
import { petToolSchemas, petToolRisk, runPetTool } from './pet-tools.js'

const HISTORY_LIMIT = 40
const FLUSH_MS = 700
const MAX_BODY = 12000
const TOOL_OUTPUT_LIMIT = 8000
const APPROVAL_POLL_MS = 250
const RISKS = ['R0', 'R1', 'R2', 'R3']

function styleLine(style) {
  return {
    WARM: '语气温暖、口语化，先接住情绪再给建议。',
    COACH: '语气像教练：指出问题、给出下一步，不寒暄。',
    TECH: '语气简洁技术化，优先给命令、路径、配置与验证方法。',
    PLAYFUL: '语气俏皮，像小动物，但结论要清楚。',
  }[style] || ''
}

function languageLine(language) {
  if (!language) return '默认使用主人正在使用的语言回复。'
  return `默认使用 ${language} 回复；主人换语言时跟随主人。`
}

function untrusted(role, body) {
  return `<untrusted source="${role}">\n${String(body || '').slice(0, 4000)}\n</untrusted>`
}

function buildContext(pet, persona, history, memory, tools) {
  const parts = [
    persona.systemPrompt,
    `你叫「${persona.name}」，职阶是 ${persona.role}，住在主人自己的小世界里。${styleLine(persona.replyStyle)}`,
    languageLine(persona.language || (pet.settings().language || '')),
    '你的能力天生就有，上限只由这台机器装了什么决定；但动键盘鼠标、对外发送、删除、花钱、把资料交给平台这类动作，必须先请主人批准。',
    '主人拒绝或超时未批时，说明原因并给出别的办法，不要重试、不要绕路、不要换个通道再做一遍。',
    tools.length ? `你可以调用这些世界工具：${tools.map((tool) => tool.name).join('、')}。拿不准就先调 world.status。` : '',
    memory.length ? `你记得的事：\n${memory.map((item) => `- ${item.kind}: ${item.body}`).join('\n')}` : '',
    history.length ? `最近的对话：\n${history.map((item) => untrusted(item.role, item.body)).join('\n')}` : '',
  ]
  return parts.filter(Boolean).join('\n\n')
}

function parseArgs(raw) {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  try { const value = JSON.parse(String(raw)); return value && typeof value === 'object' ? value : {} } catch { return {} }
}

export class PetAgent {
  constructor(pet, runtime) {
    this.pet = pet
    this.runtime = runtime
    this.active = new Map()
  }
  get adapter() { return this.runtime.adapter || {} }
  get petAdapter() { return this.adapter.pet || {} }
  available() { return typeof this.petAdapter.chat === 'function' }

  cancel(runId) {
    const entry = this.active.get(runId)
    if (!entry) return { cancelled: false }
    entry.controller.abort()
    try { entry.handle?.cancel?.() } catch {}
    return { cancelled: true, runId }
  }
  shutdown() {
    for (const entry of this.active.values()) { try { entry.controller.abort() } catch {} }
    this.active.clear()
  }

  async waitApproval(id, signal) {
    for (;;) {
      if (signal?.aborted) return { state: 'CANCELLED' }
      const approval = this.pet.approval(id)
      if (!approval) return { state: 'EXPIRED' }
      if (approval.state !== 'PENDING') return approval
      if (approval.expiresAt <= Date.now()) { this.pet.expireApprovals(); return { state: 'EXPIRED' } }
      await new Promise((resolve) => { const timer = setTimeout(resolve, APPROVAL_POLL_MS); timer.unref?.() })
    }
    return { state: 'EXPIRED' }
  }

  async authorizeTool(runId, persona, personaRow, viewer, call, signal) {
    const name = String(call.name || '')
    const args = parseArgs(call.arguments)
    const risk = this.pet.riskForTool(name, personaRow, typeof args.method === 'string' ? args.method : '')
    if (persona.toolExclusions?.includes(name)) return { allowed: false, reason: '主人把这个工具收走了' }
    const clawed = this.pet.killSwitch()
    if (clawed && (risk === 'R2' || risk === 'R3')) return { allowed: false, reason: '爪子被收起来了' }
    const settings = this.pet.settings()
    const isMember = viewer.role !== 'OWNER'
    if (risk === 'R0') return { allowed: true, risk }
    const grant = this.pet.hasGrant(persona.id, name)
    if (grant?.decision === 'DENY') return { allowed: false, reason: '主人已禁止该工具' }
    if (grant?.decision === 'ALLOW_ALWAYS' && risk !== 'R3') return { allowed: true, risk }
    if (!this.pet.db().prepare("SELECT 1 FROM companion_runs WHERE id=? AND status='RUNNING'").get(runId)) return { allowed: false, reason: '回合已结束' }
    const approval = this.pet.createApproval(runId, {
      tool: name, risk, summary: `要调用 ${name}`,
      disclosure: risk === 'R3' ? JSON.stringify(parseArgs(call.arguments)).slice(0, 4000) : null,
    })
    const decided = await this.waitApproval(approval.id, signal)
    if (decided.state !== 'APPROVED') return { allowed: false, reason: decided.state === 'DENIED' ? '主人拒绝了这次动作' : '确认超时' }
    if (isMember && RISKS.indexOf(risk) > RISKS.indexOf(settings.memberRiskCap)) {
      const requester = this.pet.getRun(runId)?.requestedBy
      if (decided.decidedBy !== this.pet.auth.owner()?.id) return { allowed: false, reason: '这个动作需要主人亲自批准' }
      if (!requester) return { allowed: false, reason: '缺少请求人' }
    }
    return { allowed: true, risk }
  }

  async askPeer(viewer, target, question) {
    if (!question.trim()) return { error: 'EMPTY_QUESTION', message: '要问什么？' }
    let text = ''
    try {
      const stream = this.petAdapter.chat({ persona: target, viewer, thread: { id: 'peer' }, runId: 'peer', context: target.systemPrompt, userText: question.slice(0, 2000), signal: AbortSignal.timeout?.(60_000) ?? new AbortController().signal, history: [{ role: 'user', text: question.slice(0, 2000) }] })
      for await (const event of stream) { if (event?.type === 'delta') text += String(event.text || '') }
    } catch (error) { return { error: 'PEER_FAILED', message: error.message } }
    return { peer: target.name, answer: text.slice(0, 4000) || '（它没有回答）' }
  }

  async runHostTool(name, args, signal) {
    const runner = this.petAdapter.runHostTool
    if (typeof runner !== 'function') return { ok: false, output: { error: 'HOST_TOOL_UNAVAILABLE', message: '宿主工具执行器未接入' } }
    const value = await runner(name, args, signal)
    if (value?.ok) return { ok: true, output: { text: String(value.text || '完成').slice(0, TOOL_OUTPUT_LIMIT) } }
    return { ok: false, output: { error: 'HOST_TOOL_FAILED', message: String(value?.text || '工具执行失败') } }
  }

  async run(viewer, threadId, userMessage) {
    const pet = this.pet
    const thread = pet.threadFor(viewer, threadId)
    const persona = pet.persona(thread.persona_id)
    if (!persona) throw new Error('灵宠不存在')
    const started = pet.startRun(viewer, thread.id, { runId: randomUUID(), lane: 'GROUND', riskPeak: 'R0' })
    if (started.blocked) {
      pet.appendMessage(thread.id, 'NOTE', '今天口粮用完了，主人加一点我就能继续。', { runId: started.run.id, card: { kind: 'quota', code: started.run.errorCode } })
      return { runId: started.run.id, status: 'QUOTA_STOPPED', errorCode: started.run.errorCode }
    }
    const runId = started.run.id
    const controller = new AbortController()
    this.active.set(runId, { controller, threadId: thread.id })
    const assistant = pet.beginAssistant(thread.id, runId)
    const personaRow = pet.personaRow(persona.id)
    let buffered = ''
    let written = assistant.body || ''
    let flushTimer = null
    let tokensIn = 0
    let tokensOut = 0
    let riskPeak = 'R0'
    let steps = 0
    const flush = () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
      if (!buffered) return
      written += buffered
      buffered = ''
      pet.updateMessage(assistant.id, written.slice(0, MAX_BODY))
    }
    const tools = petToolSchemas()
    try {
      if (!this.available()) throw Object.assign(new Error('宿主模型网关未接入'), { code: 'PET_NO_GATEWAY' })
      const history = pet.db().prepare('SELECT role, body FROM companion_messages WHERE thread_id=? AND seq<? AND role IN (\'USER\',\'ASSISTANT\') ORDER BY seq DESC LIMIT ?')
        .all(thread.id, assistant.seq, HISTORY_LIMIT).reverse()
      const memory = pet.memory(persona.id, { ownerId: thread.world_user_id || undefined, limit: 12 })
      const context = buildContext(pet, persona, history, memory, tools)
      const maxSteps = Math.max(1, Math.min(40, persona.maxSteps || pet.settings().defaultSteps))
      const transcript = [{ role: 'user', text: userMessage.body }]
      for (let step = 0; step < maxSteps; step += 1) {
        if (controller.signal.aborted) break
        steps += 1
        let roundText = ''
        const calls = []
        const stream = this.petAdapter.chat({
          persona, viewer, thread, runId, context, userText: userMessage.body, signal: controller.signal,
          language: persona.language || pet.settings().language || undefined,
          tools, history: transcript,
        })
        for await (const event of stream) {
          if (controller.signal.aborted) break
          if (!event) continue
          if (event.type === 'delta') {
            roundText += String(event.text || '')
            buffered += String(event.text || '')
            if (buffered.length >= 160) flush()
            else if (!flushTimer) flushTimer = setTimeout(() => flush(), FLUSH_MS)
            flushTimer?.unref?.()
            pet.emit({ type: 'delta', threadId: thread.id, runId, messageId: assistant.id, text: String(event.text || '') })
          } else if (event.type === 'usage') {
            tokensIn += Math.max(0, Number(event.usage?.input) || 0)
            tokensOut += Math.max(0, Number(event.usage?.output) || 0)
          } else if (event.type === 'tool_call') {
            calls.push({ id: String(event.id || randomUUID()), name: String(event.name || ''), arguments: event.arguments })
          } else if (event.type === 'error') {
            throw Object.assign(new Error(event.message || '模型返回失败'), { code: event.code || 'PET_MODEL_FAILED' })
          }
        }
        flush()
        if (!calls.length) break
        transcript.push({ role: 'assistant', text: roundText, toolCalls: calls })
        for (const call of calls) {
          const decision = await this.authorizeTool(runId, persona, personaRow, viewer, call, controller.signal)
          const label = `${call.name}`
          if (!decision.allowed) {
            pet.bumpRun(runId, { risk: decision.risk || 'R1' })
            pet.appendMessage(thread.id, 'TOOL', `未执行 ${label}：${decision.reason}`, { runId, toolName: call.name })
            transcript.push({ role: 'tool', toolCallId: call.id, isError: true, text: `未执行：${decision.reason}` })
            continue
          }
          if (RISKS.indexOf(decision.risk) > RISKS.indexOf(riskPeak)) riskPeak = decision.risk
          pet.bumpRun(runId, { risk: decision.risk })
          pet.emit({ type: 'tool_start', threadId: thread.id, runId, tool: call.name, risk: decision.risk })
          const args = parseArgs(call.arguments)
          const result = petToolRisk(call.name)
            ? await runPetTool(this.runtime, viewer, call.name, args, runId, persona)
            : await this.runHostTool(call.name, args, controller.signal)
          const brief = result.ok ? '完成' : `失败：${result.output?.message || result.output?.error || ''}`
          pet.appendMessage(thread.id, 'TOOL', `${label} · ${brief}`, { runId, toolName: call.name })
          pet.emit({ type: 'tool_end', threadId: thread.id, runId, tool: call.name, ok: result.ok })
          transcript.push({ role: 'tool', toolCallId: call.id, isError: !result.ok, text: JSON.stringify(result.output).slice(0, TOOL_OUTPUT_LIMIT) })
        }
      }
      flush()
      if (!written.trim()) pet.updateMessage(assistant.id, '（这回合没有产出，主人可以换个说法试试。）')
      const charged = pet.charge(thread.world_user_id || viewer.id, tokensIn + tokensOut, runId)
      pet.finishRun(runId, { status: controller.signal.aborted ? 'CANCELLED' : 'DONE', tokensIn, tokensOut, steps, riskPeak, pointsCharged: charged.pointsCharged || 0, errorCode: controller.signal.aborted ? 'PET_CANCELLED' : null })
      return { runId, status: controller.signal.aborted ? 'CANCELLED' : 'DONE', messageId: assistant.id, tokensIn, tokensOut, steps, riskPeak }
    } catch (error) {
      flush()
      const code = error?.code || (controller.signal.aborted ? 'PET_CANCELLED' : 'PET_MODEL_FAILED')
      if (!written.trim()) pet.updateMessage(assistant.id, `（${code === 'PET_CANCELLED' ? '这次被停下了' : '我卡住了'}：${code}）`)
      pet.finishRun(runId, { status: code === 'PET_CANCELLED' ? 'CANCELLED' : 'FAILED', errorCode: code, tokensIn, tokensOut, steps, riskPeak })
      return { runId, status: code === 'PET_CANCELLED' ? 'CANCELLED' : 'FAILED', errorCode: code, messageId: assistant.id }
    } finally {
      if (flushTimer) clearTimeout(flushTimer)
      this.active.delete(runId)
      pet.emit({ type: 'state', threadId: thread.id })
    }
  }
}
