/**
 * VectCut 域：AI 剪辑自动化的规划、运行、恢复、取消、预览，草稿与预设动作。
 * 全部落在 `/api/drama/vectcut/*` 上。
 */
import { stat } from 'node:fs/promises'
import type { ApiContext } from './http.js'

export function registerVectcutRoutes(api: ApiContext): void {
  const { send, service } = api
  // text 在接口上是方法签名：单独取别名会丢掉接收者，这里包一层保持调用点不变。
  const text = (value: unknown): string => api.text(value)

  api.get('vectcut/automation', async (_req, res, url) => {
    const id = url.searchParams.get('id') || ''
    send(res, 200, id ? { automation: await service.vectcutAutomation(id) } : { automations: await service.vectcutAutomations() })
  })
  api.get('vectcut/automation/preview', async (req, res, url) => {
    const file = await service.vectcutAutomationPreview(url.searchParams.get('id') || '')
    await api.serveStoredFile(req, res, file, 'private, max-age=60')
  })
  api.get('vectcut/library', async (_req, res) => { send(res, 200, await service.vectcutLibrary()) })
  api.get('vectcut/template/preview', async (req, res, url) => {
    const relative = service.vectcutTemplatePreviewRelative(url.searchParams.get('id') || '')
    if (relative === null) {
      send(res, 404, { error: '模板预览不存在' })
      return
    }
    await api.servePackageFile(req, res, relative, 'public, max-age=86400')
  })
  api.get('vectcut/draft/cover', async (req, res, url) => {
    const file = service.vectcutDraftCover(url.searchParams.get('id') || '')
    await api.serveStoredFile(req, res, file, 'private, max-age=300')
  })
  api.get('vectcut/template/cover', async (req, res, url) => {
    const cover = await service.vectcutTemplateCover(url.searchParams.get('id') || '')
    if (!cover) {
      send(res, 404, { error: '模板封面不存在' })
      return
    }
    // 封面可能是视频或图片：按扩展名给内容类型，整文件响应不要求 Range。
    await api.serveStoredFile(req, res, cover.file, 'private, max-age=300')
  })

  api.postJson('vectcut/automation/plan', async (_req, res, _url, body) => { send(res, 200, await service.planVectcutAutomation(body)) })
  api.postJson('vectcut/automation/replan', async (_req, res, _url, body) => { send(res, 200, await service.replanVectcutSegment(body)) })
  api.postJson('vectcut/automation/run', async (_req, res, _url, body) => { send(res, 200, await service.startVectcutAutomation(body)) })
  api.postJson('vectcut/automation/batch', async (_req, res, _url, body) => { send(res, 200, await service.batchVectcutAutomation(body)) })
  api.postJson('vectcut/automation/resume', async (_req, res, _url, body) => { send(res, 200, await service.resumeVectcutAutomation(text(body.id))) })
  api.postJson('vectcut/automation/open-editor', async (_req, res, _url, body) => { send(res, 200, await service.openVectcutEditor(text(body.editor))) })
  api.postJson('vectcut/automation/cancel', async (_req, res, _url, body) => { send(res, 200, await service.cancelVectcutAutomation(text(body.id))) })
  api.postJson('vectcut/drafts', async (_req, res, _url, body) => { send(res, 200, await service.vectcutDraftAction(body)) })
  api.postJson('vectcut/editor', async (_req, res, _url, body) => { send(res, 200, await service.vectcutEditorAction(body)) })
  api.postJson('vectcut/editor/polish', async (_req, res, _url, body) => { send(res, 200, await service.vectcutEditorPolish(body)) })
  api.postJson('vectcut/editor/agent', async (_req, res, _url, body) => { send(res, 200, await service.vectcutEditorAgent(body)) })
  api.postJson('vectcut/templates', async (_req, res, _url, body) => { send(res, 200, await service.vectcutTemplateAction(body)) })
  api.postJson('vectcut/presets', async (_req, res, _url, body) => { send(res, 200, await service.vectcutPresetAction(body)) })
  api.postJson('vectcut/nle-export', async (_req, res, _url, body) => { send(res, 200, await service.vectcutNleExport(body)) })
  // 下载真实导出渲染的成品文件：documentId 与文件名都做白名单校验，防止路径逃逸。
  api.get('vectcut/editor/export', async (req, res, url) => {
    const documentId = url.searchParams.get('documentId') || ''
    const file = url.searchParams.get('file') || ''
    const target = service.vectcutEditorExportFile(documentId, file)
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
  api.get('vectcut/editor/media', async (req, res, url) => {
    const target = service.vectcutEditorLocalMedia(url.searchParams.get('path') || '')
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
