import {
  buildModelCatalog,
  mediaLegacyFields,
  modelsLegacyFields,
  type CapabilityCatalogPayload,
  type ModelCatalogPayload,
} from '../models/model-catalog.js'
import { AppService } from './deps.js'

/**
 * Models 上下文：宿主模型目录、能力目录与媒体模型选择器。
 *
 * 三个目录接口都从**同一份**单源目录（{@link buildModelCatalog}）投影：
 * 一次请求只遍历一次宿主目录，旧字段（`providers`/`defaults`/`media`/`selected`）
 * 只是叠加在统一响应上的兼容投影。
 */
export class ModelService extends AppService {
  /** 单源目录快照；能力、渠道与依据都只来自宿主「设置 → 模型」。 */
  private async directory(): Promise<CapabilityCatalogPayload> {
    return buildModelCatalog(this.ctx, this.currentSettings())
  }

  /** `GET /api/drama/models`：统一目录 + 旧字段 `providers`/`defaultSelection`/`selected`。 */
  async modelCatalog(): Promise<Record<string, unknown>> {
    const directory = await this.directory()
    return { ...directory, ...modelsLegacyFields(directory, this.currentSettings().textSelection ?? null) }
  }

  /**
   * 统一能力目录：宿主模型 + 媒体分类 + 渠道/badge/输入模态 + 目录默认建议
   * + 创作/全局默认。尺寸与质量建议一律标 `source: 'default'`。
   * @returns `GET /api/drama/model-catalog` 的响应体（旧字段 `defaults` 保留）。
   */
  async capabilityCatalog(): Promise<ModelCatalogPayload> {
    return this.directory()
  }

  /** `GET /api/drama/media-models`：统一目录 + 旧字段 `text`/`media.groups`/`selected`。 */
  async mediaModels(): Promise<Record<string, unknown>> {
    const directory = await this.directory()
    return { ...directory, ...mediaLegacyFields(directory, this.settingsSnapshot()) }
  }
}
