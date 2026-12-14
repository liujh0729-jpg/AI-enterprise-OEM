import type { IncomingMessage } from 'node:http'
import { beatContextOf, patchBeats, reorderBeats, updateBeatContext } from '../story/beat-context.js'
import { listNodeAssets, removeNodeAsset, uploadNodeAsset } from '../library/node-assets.js'
import { loadProject } from '../store.js'
import { AppService } from './deps.js'

/** Story/Canvas 节点的 Beat 与节点产物接口。 */
export class BeatService extends AppService {
  /**
   * 通用节点接口：读一个 Beat 的上下文（文案 / 场景 / 时间 / 身份提示）。
   * @param id - 项目 id。
   * @param episode - 分集序号（与 `EpisodeState.index` 一致）。
   * @param beat - beat 序号（与 `Beat.index` 一致）。
   */
  async beatContextOf(id: string, episode: unknown, beat: unknown): Promise<Record<string, unknown>> {
    const project = await loadProject(this.workspaceDir, id)
    return { beatContext: beatContextOf(project, episode, beat) }
  }

  /** 通用节点接口：更新一个 Beat 的允许字段；只改该 beat，不动产物路径。 */
  async saveBeatContextOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return { beatContext: await updateBeatContext(this.workspaceDir, id, input) }
  }

  /**
   * 通用节点接口：批量写回多个 Beat。
   * 允许字段与单 Beat 一致，另加项目内相对产物路径（audioFile / frameFile / videoFile）；
   * 任一 patch 失败整批拒绝，错误里带 `patches[i]` 索引。
   */
  async patchBeatsOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return { ...await patchBeats(this.workspaceDir, id, input) }
  }

  /**
   * 通用节点接口：重排 / 删除一集的 Beat。
   * `order` 必须是本集现有 beat.index 的完整排列，删除项走 `removed`；成功后 beat.index 连续重编号。
   */
  async reorderBeatsOf(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return { ...await reorderBeats(this.workspaceDir, id, input) }
  }

  /** 通用节点接口：列出某个节点的产物（读 `node-assets/<nodeId>/index.json`）。 */
  async listNodeAssetsOf(projectId: string, nodeId: unknown): Promise<Record<string, unknown>> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    return { projectId: id, entries: await listNodeAssets(this.workspaceDir, id, nodeId) }
  }

  /** 通用节点接口：上传一个节点产物；原始请求体 + `x-file-name`，沿用资产上传限制。 */
  async uploadNodeAssetOf(
    req: IncomingMessage,
    projectId: string,
    nodeId: unknown,
    rawName: string,
  ): Promise<Record<string, unknown>> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    const entry = await uploadNodeAsset(req, this.workspaceDir, id, nodeId, rawName)
    return { projectId: id, entry }
  }

  /** 通用节点接口：删除一个节点产物记录与文件。 */
  async removeNodeAssetOf(projectId: string, nodeId: unknown, assetId: unknown): Promise<Record<string, unknown>> {
    const id = projectId.trim()
    if (!id) throw new Error('请先选择项目')
    return { projectId: id, ...await removeNodeAsset(this.workspaceDir, id, nodeId, assetId) }
  }
}
