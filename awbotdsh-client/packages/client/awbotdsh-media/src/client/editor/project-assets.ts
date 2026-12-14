/**
 * 编辑器与创作项目资产库之间的桥。
 *
 * 网络与解析都在 `../api/assets.ts` 与 `../api/project.ts`；本模块只保留编辑器
 * 自己的导出名与格式清单（菜单顺序），避免编辑器代码跟着搬路径。
 */

import type { RasterFormat } from './raster-export.js'

export type {
  AssetUploadRequest,
  ProjectAssetImage,
  ProjectOption,
  SavedProjectAsset,
} from '../api/index.js'

export {
  assetMediaUrl,
  assetUploadRequest,
  fetchProjectAssetImages,
  fetchProjectOptions,
  parseProjectAssetImages,
  parseProjectOptions,
  saveProjectAsset,
} from '../api/index.js'

/** Formats the editor can hand to the project asset library. */
export type AssetExportFormat = RasterFormat | 'tiff' | 'pdf' | 'psd'

/** Formats offered by the editor's project-asset section, in menu order. */
export const ASSET_EXPORT_FORMATS: readonly AssetExportFormat[] = [
  'png', 'jpeg', 'webp', 'avif', 'tiff', 'pdf', 'psd',
]
