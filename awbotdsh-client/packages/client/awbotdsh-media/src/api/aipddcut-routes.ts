/**
 * AIPDDCut 域：AI 剪辑自动化的规划、运行、恢复、取消、预览，草稿与预设动作。
 * 全部落在 `/api/drama/aipddcut/*` 上。
 */
import { stat } from 'node:fs/promises'
import type { ApiContext } from './http.js'

export function registerAipddCutRoutes(api: ApiContext): void {
  const { send, service } = api
  // text 在接口上是方法签名：单独取别名会丢掉接收者，这里包一层保持调用点不变。
  const text = (value: unknown): string => api.text(value)

  api.get('aipddcut/automation', async (_req, res, url) => {
    const id = url.searchParams.get('id') || ''
    send(res, 200, id ? { automation: await service.aipddcutAutomation(id) } : { automations: await service.aipddcutAutomations() })
  })
  api.get('aipddcut/automation/preview', async (req, res, url) => {
    const file = await service.aipddcutAutomationPreview(url.searchParams.get('id') || '')
    await api.serveStoredFile(req, res, file, 'private, max-age=60')
  })
  api.get('aipddcut/library', async (_req, res) => { send(res, 200, await service.aipddcutLibrary()) })
  api.get('aipddcut/template/preview', async (req, res, url) => {
    const relative = service.aipddcutTemplatePreviewRelative(url.searchParams.get('id') || '')
    if (relative === null) {
      send(res, 404, { error: '模板预览不存在' })
      return
    }
    await api.servePackageFile(req, res, relative, 'public, max-age=86400')
  })
  api.get('aipddcut/draft/cover', async (req, res, url) => {
    const file = service.aipddcutDraftCover(url.searchParams.get('id') || '')
    await api.serveStoredFile(req, res, file, 'private, max-age=300')
  })
  api.get('aipddcut/template/cover', async (req, res, url) => {
    const cover = await service.aipddcutTemplateCover(url.searchParams.get('id') || '')
    if (!cover) {
      send(res, 404, { error: '模板封面不存在' })
      return
    }
    // 封面可能是视频或图片：按扩展名给内容类型，整文件响应不要求 Range。
    await api.serveStoredFile(req, res, cover.file, 'private, max-age=300')
  })

  api.postJson('aipddcut/automation/plan', async (_req, res, _url, body) => { send(res, 200, await service.planAipddCutAutomation(body)) })
  api.postJson('aipddcut/automation/replan', async (_req, res, _url, body) => { send(res, 200, await service.replanAipddCutSegment(body)) })
  api.postJson('aipddcut/automation/run', async (_req, res, _url, body) => { send(res, 200, await service.startAipddCutAutomation(body)) })
  api.postJson('aipddcut/automation/batch', async (_req, res, _url, body) => { send(res, 200, await service.batchAipddCutAutomation(body)) })
  api.postJson('aipddcut/automation/resume', async (_req, res, _url, body) => { send(res, 200, await service.resumeAipddCutAutomation(text(body.id))) })
  api.postJson('aipddcut/automation/open-editor', async (_req, res, _url, body) => { send(res, 200, await service.openAipddCutEditor(text(body.editor))) })
  api.postJson('aipddcut/automation/cancel', async (_req, res, _url, body) => { send(res, 200, await service.cancelAipddCutAutomation(text(body.id))) })
  api.postJson('aipddcut/drafts', async (_req, res, _url, body) => { send(res, 200, await service.aipddcutDraftAction(body)) })
  api.postJson('aipddcut/editor', async (_req, res, _url, body) => { send(res, 200, await service.aipddcutEditorAction(body)) })
  api.postJson('aipddcut/editor/polish', async (_req, res, _url, body) => { send(res, 200, await service.aipddcutEditorPolish(body)) })
  api.postJson('aipddcut/editor/agent', async (_req, res, _url, body) => { send(res, 200, await service.aipddcutEditorAgent(body)) })
  api.postJson('aipddcut/templates', async (_req, res, _url, body) => { send(res, 200, await service.aipddcutTemplateAction(body)) })
  api.postJson('aipddcut/presets', async (_req, res, _url, body) => { send(res, 200, await service.aipddcutPresetAction(body)) })
  api.postJson('aipddcut/nle-export', async (_req, res, _url, body) => { send(res, 200, await service.aipddcutNleExport(body)) })
  // 下载真实导出渲染的成品文件：documentId 与文件名都做白名单校验，防止路径逃逸。
  api.get('aipddcut/editor/export', async (req, res, url) => {
    const documentId = url.searchParams.get('documentId') || ''
    const file = url.searchParams.get('file') || ''
    const target = service.aipddcutEditorExportFile(documentId, file)
    if (target === null) {
      send(res, 404, { error: '导出文件不存在' })
      return
    }
    const info = await stat(target).catch(() => null)
    if (info === null || !info.isFile()) {
      send(res, 404, { error: '导出文件不存在' })
      return
    }
    const name = encodeURIComponent(file)
    res.setHeader('content-disposition', `attachment; filename*=UTF-8''${name}`)
    await api.serveStoredFile(req, res, target, 'private, no-store')
  })
  // 剪辑器预览用的本地媒体文件：仅接受媒体扩展名的本机绝对路径（宿主所有者可访问）。
  api.get('aipddcut/editor/media', async (req, res, url) => {
    const target = service.aipddcutEditorLocalMedia(url.searchParams.get('path') || '')
    if (target === null) {
      send(res, 404, { error: '媒体文件不存在' })
      return
    }
    const info = await stat(target).catch(() => null)
    if (info === null || !info.isFile()) {
      send(res, 404, { error: '媒体文件不存在' })
      return
    }
    await api.serveStoredFile(req, res, target, 'private, max-age=60')
  })
}
