import { createHash } from 'node:crypto'

const TIMEOUT_MS = 15 * 60 * 1000
const BACKOFF_START = 3000
const BACKOFF_MAX = 60000

const OPS = {
  'sky.search_people': {
    op: 'search_users', risk: 'R3',
    description: '在 AIworkin 平台按关键词找人，返回公开资料摘要。名片不出境，只发关键词。',
    parameters: { type: 'object', properties: { q: { type: 'string', maxLength: 80 }, limit: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['q'], additionalProperties: false },
  },
  'sky.discover_suppliers': {
    op: 'discover_suppliers_for_demand', risk: 'R3',
    description: '按一段需求描述在平台供需市场找供应商。需求描述会离开本机。',
    parameters: { type: 'object', properties: { need: { type: 'string', maxLength: 2000 }, region: { type: 'string', maxLength: 40 } }, required: ['need'], additionalProperties: false },
  },
  'sky.start_match': {
    op: 'start_match', risk: 'R3', poll: 'get_match_status',
    description: '对一条已有需求发起平台匹配，返回匹配任务 id；之后可用 sky.match_status 查进度。',
    parameters: { type: 'object', properties: { demandId: { type: 'string', maxLength: 80 } }, required: ['demandId'], additionalProperties: false },
  },
  'sky.match_status': {
    op: 'get_match_status', risk: 'R3',
    description: '查询平台匹配任务进度。',
    parameters: { type: 'object', properties: { matchRunId: { type: 'string', maxLength: 80 } }, required: ['matchRunId'], additionalProperties: false },
  },
}

export function skyToolSchemas() {
  return Object.entries(OPS).map(([name, spec]) => ({ name, description: spec.description, parameters: spec.parameters }))
}

export function skyToolRisk(name) { return OPS[name]?.risk || null }

function hash(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
}

function preview(name, args) {
  const value = JSON.stringify(args)
  return `${name} ${value.length > 240 ? `${value.slice(0, 237)}…` : value}`
}

function skyAdapter(runtime) {
  const pet = runtime.adapter?.pet
  const sky = pet?.skyClient || pet?.sky
  return sky && typeof sky.call === 'function' ? sky : null
}

/**
 * Dispatch one Sky-lane operation. The audit row is written before the call so a
 * process crash leaves a QUEUED record rather than a silent outbound send.
 * @param runtime - world runtime with localPet and adapter.pet.sky.
 * @param viewer - requesting viewer.
 * @param runId - owning companion run.
 * @param name - sky tool name from {@link OPS}.
 * @param args - model arguments.
 * @returns tool-style result for the model loop.
 */
export async function runSkyTool(runtime, viewer, runId, name, args = {}) {
  const spec = OPS[name]
  if (!spec) return { ok: false, output: { error: 'UNKNOWN_TOOL', message: `没有这个工具：${name}` } }
  const sky = skyAdapter(runtime)
  if (!sky) return { ok: false, output: { error: 'PET_SKY_NOT_BOUND', message: '平台还没有绑定，天影线不可用' } }
  const dispatch = runtime.localPet.createDispatch(runId, {
    lane: 'SKY', endpoint: `sky:${spec.op}`, hash: hash(args), preview: preview(name, args),
    pollSpec: spec.poll ? { op: spec.poll, params: args } : null,
  })
  try {
    const reply = await sky.call(spec.op, args, { viewer, runId, dispatchId: dispatch.id })
    if (!reply || reply.ok === false) {
      runtime.localPet.updateDispatch(dispatch.id, { state: 'FAILED', error: reply?.error || '平台调用失败', attempts: 1 })
      return { ok: false, output: { error: 'PET_SKY_FAILED', message: reply?.error || '平台调用失败', dispatchId: dispatch.id } }
    }
    const data = reply.data ?? reply
    const remoteId = data?.matchRunId || data?.id || null
    const state = remoteId && spec.poll ? 'RUNNING' : 'DONE'
    runtime.localPet.updateDispatch(dispatch.id, {
      state, progress: spec.poll ? 0 : 100, attempts: 1, remoteId, result: data,
      nextPollAt: spec.poll && remoteId ? Date.now() + BACKOFF_START : null,
    })
    return { ok: true, output: { dispatchId: dispatch.id, state, data } }
  } catch (error) {
    runtime.localPet.updateDispatch(dispatch.id, { state: 'FAILED', error: error.message, attempts: 1 })
    return { ok: false, output: { error: 'PET_SKY_FAILED', message: error.message, dispatchId: dispatch.id } }
  }
}

/**
 * Poll every due Sky dispatch once. Backoff doubles per attempt up to a minute;
 * a dispatch older than 15 minutes expires rather than polling forever.
 * @param runtime - world runtime.
 * @returns the number of dispatches touched.
 */
export async function pollSkyOnce(runtime) {
  const pet = runtime.localPet
  if (!pet) return 0
  const due = pet.dispatchDue(10)
  let touched = 0
  for (const item of due) {
    const sky = skyAdapter(runtime)
    if (!sky || typeof sky.poll !== 'function') { pet.updateDispatch(item.id, { state: 'EXPIRED', error: 'PET_SKY_NOT_BOUND', nextPollAt: null }); touched += 1; continue }
    if (Date.now() - item.createdAt > TIMEOUT_MS) { pet.updateDispatch(item.id, { state: 'EXPIRED', error: 'TIMEOUT', nextPollAt: null }); touched += 1; continue }
    try {
      const spec = item.pollSpec || { op: OPS[item.endpoint?.replace(/^sky:/, '')]?.poll, params: {} }
      if (!spec.op) { pet.updateDispatch(item.id, { state: 'DONE', progress: 100, nextPollAt: null }); touched += 1; continue }
      const reply = await sky.poll(spec.op, item.remoteId, spec.params || {})
      const attempts = item.attempts + 1
      if (!reply) { pet.updateDispatch(item.id, { attempts, nextPollAt: Date.now() + Math.min(BACKOFF_MAX, BACKOFF_START * 2 ** attempts) }); touched += 1; continue }
      const state = reply.state === 'DONE' || reply.done ? 'DONE' : reply.state === 'FAILED' ? 'FAILED' : 'RUNNING'
      pet.updateDispatch(item.id, {
        state, progress: reply.progress ?? (state === 'DONE' ? 100 : item.progress), result: reply.data ?? item.result,
        attempts, error: reply.error || null,
        nextPollAt: state === 'RUNNING' ? Date.now() + Math.min(BACKOFF_MAX, BACKOFF_START * 2 ** attempts) : null,
      })
      touched += 1
    } catch (error) {
      const attempts = item.attempts + 1
      pet.updateDispatch(item.id, { attempts, error: error.message, nextPollAt: Date.now() + Math.min(BACKOFF_MAX, BACKOFF_START * 2 ** attempts) })
      touched += 1
    }
  }
  return touched
}
