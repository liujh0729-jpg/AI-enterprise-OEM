/**
 * 参考视频分析的 HTTP 面：`/api/drama/reverse` 下的一个动作。
 *
 * - `analyze`（POST）：对项目内的一段视频跑完整测量流水线，返回数字摘要与印样清单。
 *
 * 视频路径经 `CreationService.mediaFilePath()` 解析（它已做项目内越界校验）；
 * 领域逻辑全部在 `CreationService.harness().analyzeVideo()` 之后（ARCHITECTURE §2）。
 */
import { dirname } from 'node:path'
import type { ApiContext } from './http.js'

/** 允许分析的视频扩展名。 */
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi|flv|wmv|mpe?g)$/i

export function registerReverseRoutes (api: ApiContext): void {
  const { send, service } = api
  api.postJson('reverse/analyze', async (_req, res, _url, body) => {
    const projectId = api.text(body.projectId)
    const relative = api.text(body.relative)
    if (projectId === '') throw new Error('缺少 projectId')
    if (!VIDEO.test(relative)) throw new Error('只支持视频文件')
    // mediaFilePath 已校验路径在项目内且文件存在。
    const file = await service.mediaFilePath(projectId, relative)
    // 证据目录放在该视频所在项目的目录下，与产物同处一处。
    const workspace = dirname(file)
    const result = await service.harness().analyzeVideo(file, { workspace })
    // 界面需要的两种地址：证据目录（项目内相对）与每张印样的 /drama-media 地址。
    send(res, 200, {
      ...result,
      projectId,
      relative,
      evidenceRelative: result.evidenceDir.slice(workspace.length + 1).replace(/\\/g, '/'),
      sheetUrls: result.sheets.map(file => `/drama-media/${encodeURIComponent(projectId)}/${[result.sheetsDir ?? '', file].filter(Boolean).join('/').split('/').map(encodeURIComponent).join('/')}`),
    })
  })
}
