import {
  AIPDD_ENDPOINTS,
  apiJsonWithMeta,
  extractUrl,
  isTerminalAipddStatus,
  outputsOfLogDetail,
  pollTask,
  taskIdOf,
  taskStatusOf,
} from '../gateway.js'
import { json, numberOr, object, output, tool, waitOf } from '../toolkit.js'
import { strOf } from '../toolkit.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

/** A call's trace ids, included in every account/media result so failures can be looked up. */
function traceFields(meta: { taskId: string; requestId: string }): Record<string, string> {
  return {
    ...(meta.taskId ? { callLogId: meta.taskId } : {}),
    ...(meta.requestId ? { requestId: meta.requestId } : {}),
  }
}

/** Query string with only the provided, non-empty values. */
function queryOf(entries: Record<string, string | number | undefined>): string {
  const pairs = Object.entries(entries)
    .filter(([, value]) => value !== undefined && String(value).trim() !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value).trim())}`)
  return pairs.length === 0 ? '' : `?${pairs.join('&')}`
}

/**
 * AIPDD 通用接口（余额、调用日志、视频列表、预设音色、异步语音任务）的工具面。
 * 接口与返回字段见 https://app.aipdd.work/docs/ ：
 * `GET /v1/balance`、`GET /v1/logs`、`GET /v1/logs/{id}`、`GET /v1/videos`、
 * `GET /v1/audio/speech/voices`、`POST|GET /v1/audio/speech/jobs`。
 */
export function accountAipddTools(ctx: Context): ToolDefinition[] {
  return [
    tool({
      name: 'aipdd_balance',
      description: '查询 AIPDD 网关 Key 额度与账户余额，GET /v1/balance：返回 key（limit/used/reserved/remaining/unlimited）与 account（available/reserved），每个金额是 {currency, amount}（CNY 十进制字符串），不限额 Key 的 remaining 为 null。余额不足时用它确认。',
      parameters: {},
      output,
      async execute(_args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const { body, meta } = await apiJsonWithMeta(ctx, '/balance', { method: 'GET', signal: exec.signal, timeoutMs: 30_000 })
        const data = object(object(body).data)
        return json({
          key: data.key ?? null,
          account: data.account ?? null,
          snapshotAt: data.snapshot_at ?? null,
          ...traceFields(meta),
          response: body,
        })
      },
    }),
    tool({
      name: 'aipdd_logs',
      description: '查询 AIPDD 调用日志，GET /v1/logs（分页、按状态/分类/时间筛选），传 id 时查询单次调用详情 GET /v1/logs/{id}（含输入输出、outputs[].url、费用）。用于核实超时/5xx 后上游是否已生成。',
      parameters: {
        id: { type: 'string', description: '调用记录 id（可从响应头 X-Task-ID 得到）；传了就查该次调用详情' },
        page: { type: 'number', description: '页码，从 1 开始，默认 1' },
        pageSize: { type: 'number', description: '每页数量 1-100，默认 25' },
        search: { type: 'string', description: '按调用记录 ID、请求 ID 或模型名称搜索' },
        category: { type: 'string', enum: ['text', 'image', 'video', 'audio', 'decision', 'embedding'], description: '能力分类' },
        status: { type: 'string', description: '调用状态：queued/running/succeeded/failed/cancelled/unknown' },
        kind: { type: 'string', enum: ['sync', 'stream', 'async'], description: '同步、流式或异步调用' },
        modelId: { type: 'string', description: '平台模型 UUID（官方 model_id 查询参数）' },
        from: { type: 'string', description: '起始时间，RFC 3339' },
        to: { type: 'string', description: '结束时间，RFC 3339' },
        timezone: { type: 'string', description: '统计时区，默认 Asia/Shanghai' },
        scope: { type: 'string', enum: ['key', 'account'], description: '查询范围：当前 Key 或账号全部 Key，默认 key' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const id = strOf(args.id).trim()
        if (id) {
          const path = `${AIPDD_ENDPOINTS.logs}/${encodeURIComponent(id)}`
          const { body, meta } = await apiJsonWithMeta(ctx, path, { method: 'GET', signal: exec.signal, timeoutMs: 30_000 })
          const data = object(object(body).data)
          const outputs = outputsOfLogDetail(body)
          return json({
            id: data.id ?? id,
            status: data.status ?? '',
            category: data.category ?? '',
            kind: data.kind ?? '',
            outputs: outputs.urls,
            content: data.content ?? null,
            usage: data.usage ?? [],
            fee: data.fee ?? null,
            feeState: data.fee_state ?? '',
            error: data.error ?? null,
            ...traceFields(meta),
            response: body,
          })
        }
        const page = Math.max(1, Math.round(numberOr(args.page, 1)))
        const pageSize = Math.max(1, Math.min(100, Math.round(numberOr(args.pageSize, 25))))
        const query = queryOf({
          page,
          page_size: pageSize,
          search: strOf(args.search),
          category: strOf(args.category),
          status: strOf(args.status),
          kind: strOf(args.kind),
          model_id: strOf(args.modelId),
          from: strOf(args.from),
          to: strOf(args.to),
          timezone: strOf(args.timezone),
          scope: strOf(args.scope),
        })
        const { body, meta } = await apiJsonWithMeta(ctx, `${AIPDD_ENDPOINTS.logs}${query}`, { method: 'GET', signal: exec.signal, timeoutMs: 30_000 })
        const data = object(object(body).data)
        const items = Array.isArray(data.items) ? data.items : []
        return json({
          items: items.map((item) => {
            const row = object(item)
            const outputs = outputsOfLogDetail({ data: row })
            return {
              id: row.id ?? '',
              status: row.status ?? '',
              category: row.category ?? '',
              kind: row.kind ?? '',
              modelName: row.model_name ?? '',
              publicId: row.public_id ?? '',
              createdAt: row.created_at ?? '',
              completedAt: row.completed_at ?? null,
              durationMs: row.duration_ms ?? null,
              outputs: outputs.urls,
              fee: row.fee ?? null,
              feeState: row.fee_state ?? '',
              error: row.error ?? null,
            }
          }),
          page: data.page ?? page,
          pageSize: data.page_size ?? pageSize,
          total: data.total ?? '0',
          summary: data.summary ?? null,
          ...traceFields(meta),
          response: body,
        })
      },
    }),
    tool({
      name: 'aipdd_video_list',
      description: '分页查询 AIPDD /v1/videos 视频任务，GET /v1/videos：返回每个任务的 id、status（queued/in_progress/completed/failed）、url、progress、seconds、size、error 等；把上一页 lastId 传入 after 取下一页。不包含 Seedance /api/v3 任务。',
      parameters: {
        after: { type: 'string', description: '翻页游标：上一页的 lastId' },
        limit: { type: 'number', description: '每页数量 1-100，默认 20' },
        order: { type: 'string', enum: ['asc', 'desc'], description: '排序：desc 最新在前（默认）' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const query = queryOf({
          after: strOf(args.after),
          limit: args.limit === undefined ? '' : Math.max(1, Math.min(100, Math.round(numberOr(args.limit, 20)))),
          order: strOf(args.order),
        })
        const { body, meta } = await apiJsonWithMeta(ctx, `${AIPDD_ENDPOINTS.videos}${query}`, { method: 'GET', signal: exec.signal, timeoutMs: 45_000 })
        const data = object(body).data
        const items = Array.isArray(data) ? data : []
        return json({
          items: items.map((item) => {
            const row = object(item)
            return {
              id: row.id ?? '',
              model: row.model ?? '',
              status: row.status ?? '',
              url: row.url ?? null,
              progress: row.progress ?? 0,
              seconds: row.seconds ?? '',
              size: row.size ?? '',
              createdAt: row.created_at ?? null,
              completedAt: row.completed_at ?? null,
              expiresAt: row.expires_at ?? null,
              error: row.error ?? null,
              lastFrameUrl: row.last_frame_url ?? null,
              draft: row.draft === true,
            }
          }),
          firstId: object(body).first_id ?? null,
          lastId: object(body).last_id ?? null,
          hasMore: object(body).has_more === true,
          ...traceFields(meta),
          response: body,
        })
      },
    }),
    tool({
      name: 'aipdd_speech_voices',
      description: '查询 IndexTTS 2.5 当前可用的预设音色，GET /v1/audio/speech/voices：返回 data[].voice_id、name、language。aipdd_audio_speech 与 aipdd_speech_job 的 voice 字段从这里取。',
      parameters: {},
      output,
      async execute(_args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const { body, meta } = await apiJsonWithMeta(ctx, `${AIPDD_ENDPOINTS.speech}/voices`, { method: 'GET', signal: exec.signal, timeoutMs: 30_000 })
        const data = object(body).data
        return json({
          voices: Array.isArray(data) ? data : [],
          ...traceFields(meta),
          response: body,
        })
      },
    }),
    tool({
      name: 'aipdd_speech_job',
      description: 'AIPDD 异步语音合成任务，POST /v1/audio/speech/jobs（action=create，需 input 1-2000 字、voice、model 默认 indextts2.5；必带 Idempotency-Key，可用 idempotencyKey 指定）与 GET /v1/audio/speech/jobs/{id}（action=query）。返回任务 id、status（submitting/queued/running/succeeded/failed/cancelled/unknown）与 url（WAV 地址）。',
      parameters: {
        action: { type: 'string', enum: ['create', 'query'], description: '操作：create 提交，query 查询，默认 create' },
        input: { type: 'string', description: 'create 时的正文（1–2000 字）' },
        voice: { type: 'string', description: 'create 时的预设音色 ID（可用 aipdd_speech_voices 查询）' },
        model: { type: 'string', description: 'create 时的模型，默认 indextts2.5' },
        language: { type: 'string', enum: ['ZH', 'EN', 'JA', 'ES', 'AR'], description: 'create 时的语言，默认 ZH' },
        idempotencyKey: { type: 'string', description: 'create 时的 Idempotency-Key（最长 128 字符）；省略自动生成' },
        taskId: { type: 'string', description: 'query 时的任务 id' },
        waitMs: { type: 'number', description: 'create 后最长等待毫秒，默认 0 只提交；等待时自动轮询到完成' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const action = strOf(args.action).trim() || 'create'
        if (action === 'query') {
          const taskId = strOf(args.taskId).trim()
          if (!taskId) throw new Error('请提供 taskId')
          const { body, meta } = await apiJsonWithMeta(ctx, `${AIPDD_ENDPOINTS.speech}/jobs/${encodeURIComponent(taskId)}`, { method: 'GET', signal: exec.signal, timeoutMs: 45_000 })
          return json({
            id: taskIdOf(body) ?? taskId,
            model: object(body).model ?? '',
            status: taskStatusOf(body),
            url: extractUrl(body) ?? null,
            terminal: isTerminalAipddStatus(body),
            ...traceFields(meta),
            response: body,
          })
        }
        if (action !== 'create') throw new Error('action 只能是 create 或 query')
        const input = strOf(args.input).trim()
        if (!input) throw new Error('请提供 input（1–2000 字）')
        if (input.length > 2000) throw new Error(`input 超过 2000 字符上限（当前 ${input.length} 字）`)
        const voice = strOf(args.voice).trim()
        if (!voice) throw new Error('请提供 voice（预设音色 ID）：可用 aipdd_speech_voices 查询')
        const model = strOf(args.model).trim() || 'indextts2.5'
        const language = strOf(args.language).trim() || 'ZH'
        const idempotencyKey = strOf(args.idempotencyKey).trim()
          || `awbotdsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
        const { body, meta } = await apiJsonWithMeta(ctx, `${AIPDD_ENDPOINTS.speech}/jobs`, {
          json: { model, input, voice, language },
          headers: { 'Idempotency-Key': idempotencyKey.slice(0, 128) },
          signal: exec.signal,
          timeoutMs: 60_000,
        })
        const taskId = taskIdOf(body) ?? ''
        let status = taskStatusOf(body)
        let url = extractUrl(body) ?? null
        const waitMs = waitOf(args.waitMs, 0)
        if (taskId !== '' && url === null && waitMs > 0) {
          const polled = await pollTask(ctx, `${AIPDD_ENDPOINTS.speech}/jobs`, taskId, exec.signal, waitMs)
          status = polled.status
          url = polled.url ?? null
        }
        return json({
          id: taskId,
          model,
          status,
          url,
          idempotencyKey,
          ...traceFields(meta),
          ...(url === null ? { response: body } : {}),
        })
      },
    }),
  ]
}
