/**
 * 生成域：分集/故事/剧本/提示词/媒体的任务启动、阶段查询与取消，
 * 以及本机工具箱的目录、任务与上传动作。全部落在 `/api/drama` 上。
 */
import type { ApiContext } from './http.js'

export function registerGenerationRoutes(api: ApiContext): void {
  const { send, service } = api
  // text 在接口上是方法签名：单独取别名会丢掉接收者，这里包一层保持调用点不变。
  const text = (value: unknown): string => api.text(value)

  api.get('tools/catalog', (_req, res) => { send(res, 200, service.toolboxCatalog()) })
  api.get('tools/models', async (_req, res) => { send(res, 200, await service.toolboxModels()) })
  api.get('tools/tasks', (_req, res, url) => { send(res, 200, service.toolboxTasks(url.searchParams.get('projectId') || undefined)) })
  api.get('tools/task', (_req, res, url) => { send(res, 200, service.toolboxTask(url.searchParams.get('id') || '')) })
  api.get('status', (_req, res, url) => { send(res, 200, service.status(url.searchParams.get('projectId') || undefined, url.searchParams.get('jobId') || undefined)) })

  api.post('tools/upload', async (req, res, url) => {
    const header = req.headers['x-file-name']
    const rawName = Array.isArray(header) ? header[0] : header
    send(res, 200, await service.toolboxUpload(req, url.searchParams.get('projectId') || '', rawName ? decodeURIComponent(rawName) : 'upload'))
  })

  api.postJson('ingest', (_req, res, _url, body) => { send(res, 200, { job: service.startIngest(text(body.projectId)) }) })
  api.postJson('episodes', (_req, res, _url, body) => { send(res, 200, { job: service.startEpisodes(text(body.projectId), Number(body.count) || undefined) }) })
  api.postJson('story', (_req, res, _url, body) => { send(res, 200, { job: service.startStory(text(body.projectId), Number(body.episode) || undefined, text(body.notes) || undefined) }) })
  api.postJson('saveStory', async (_req, res, _url, body) => { send(res, 200, await service.saveStoryText(text(body.projectId), Number(body.episode) || 0, text(body.story))) })
  api.postJson('script', (_req, res, _url, body) => { send(res, 200, { job: service.startScript(text(body.projectId), Number(body.episode) || undefined, Number(body.beats) || undefined) }) })
  api.postJson('plan', (_req, res, _url, body) => {
    const kind = text(body.kind) || 'characters'
    if (kind !== 'characters' && kind !== 'scenes' && kind !== 'props') throw new Error('kind 只能是 characters / scenes / props')
    send(res, 200, { job: service.startPlan(text(body.projectId), kind) })
  })
  api.postJson('prompts', (_req, res, _url, body) => { send(res, 200, { job: service.startPrompts(text(body.projectId)) }) })
  api.postJson('media', (_req, res, _url, body) => {
    send(res, 200, {
      job: service.startMedia(text(body.projectId), text(body.kind), {
        ...(Number(body.episode) ? { episode: Number(body.episode) } : {}),
        ...(body.force === true ? { force: true } : {}),
        ...(typeof body.resolution === 'string' && body.resolution.trim() ? { resolution: body.resolution.trim() } : {}),
        ...(body.engine === 'auto' || body.engine === 'volc' || body.engine === 'local' ? { engine: body.engine } : {}),
        ...(body.params && typeof body.params === 'object' ? { params: body.params as Record<string, unknown> } : {}),
      }),
    })
  })
  api.postJson('run', (_req, res, _url, body) => {
    const through = text(body.through) || 'text'
    if (through !== 'text' && through !== 'media' && through !== 'final') throw new Error('through 只能是 text / media / final')
    send(res, 200, {
      job: service.startRun(text(body.projectId), {
        through,
        ...(body.force === true ? { force: true } : {}),
        ...(Number(body.targetEpisodes) ? { targetEpisodes: Number(body.targetEpisodes) } : {}),
        ...(Number(body.targetBeats) ? { targetBeats: Number(body.targetBeats) } : {}),
      }),
    })
  })
  api.postJson('research', async (_req, res, _url, body) => { send(res, 200, await service.researchOf(body)) })
  api.postJson('tools/submit', (_req, res, _url, body) => { send(res, 200, service.toolboxSubmit(
    text(body.projectId),
    body.kind,
    body.input,
  )) })
  api.postJson('tools/cancel', (_req, res, _url, body) => { send(res, 200, service.toolboxCancel(text(body.id))) })
  // 提示词助手：优化 / 反向词 / 平台适配，规则来自随包 prompt-master 技能。
  api.postJson('tools/prompt-assist', async (_req, res, _url, body) => {
    const action = text(body.action)
    if (action !== 'optimize' && action !== 'negative' && action !== 'adapt') throw new Error('action 只能是 optimize / negative / adapt')
    send(res, 200, await service.promptAssist({
      action,
      text: text(body.text),
      ...(text(body.platform) ? { platform: text(body.platform) } : {}),
      ...(text(body.style) ? { style: text(body.style) } : {}),
    }))
  })
  api.postJson('cancel', (_req, res, _url, body) => { send(res, 200, service.cancelJob(text(body.jobId))) })
}
