/**
 * 3D 服装设计工作台的纯函数与常量：不依赖 React 与 three.js，便于测试。
 */
import type {
  GarmentAvatarKind,
  GarmentDocument,
  GarmentEnvReport,
  GarmentExportFormat,
  GarmentSimulateOptions,
} from '../../contract/garment.js'
import { GARMENT_AVATAR_KINDS, GARMENT_SIMULATE_DEFAULTS } from '../../contract/garment.js'

/** 环境一项状态。 */
export interface GarmentEnvItem {
  readonly id: string
  readonly label: string
  readonly ok: boolean
  readonly detail: string
}

type Translate = (zh: string, en: string) => string

/** 把环境报告拆成可展示的三项（内置版型引擎 / 3D 试衣视口 / 布料模拟）。 */
export function envItemsOf(report: GarmentEnvReport, L: Translate): GarmentEnvItem[] {
  const detail = report.detail || ''
  return [
    {
      id: 'engine',
      label: L('内置版型引擎', 'Built-in pattern engine'),
      ok: report.engineReady,
      detail: report.engineReady ? L('就绪', 'Ready') : detail || L('不可用', 'Unavailable'),
    },
    {
      id: 'viewport',
      label: L('3D 试衣视口', '3D fitting viewport'),
      ok: report.viewportReady,
      detail: report.viewportReady ? L('就绪', 'Ready') : detail || L('不可用', 'Unavailable'),
    },
    {
      id: 'simulation',
      label: L('布料模拟', 'Cloth simulation'),
      ok: report.simulationReady,
      detail: report.simulationReady ? L('就绪', 'Ready') : detail || L('不可用', 'Unavailable'),
    },
  ]
}

/** 根据环境报告给出缺失项提示（正常为空）。 */
export function envHintsOf(report: GarmentEnvReport, L: Translate): string[] {
  if (report.ready) return []
  const detail = report.detail || L('请刷新页面或重启客户端后重试', 'Reload the page or restart the client and retry')
  return [L(`内置引擎有不可用项：${detail}`, `Some built-in engine parts are unavailable: ${detail}`)]
}

/** 人体外观类型选项：抽象人结构模型 / 真人模型。 */
export const AVATAR_KINDS: readonly {
  readonly id: GarmentAvatarKind
  readonly labelZh: string
  readonly labelEn: string
}[] = GARMENT_AVATAR_KINDS

/** 文档的人体外观类型（缺省或非法时回落为抽象人结构模型）。 */
export function avatarKindOf(document: Pick<GarmentDocument, 'avatarKind'>): GarmentAvatarKind {
  return document.avatarKind === 'human' ? 'human' : 'abstract'
}

/** 模拟参数表单的默认值。 */
export const SIMULATE_DEFAULTS: GarmentSimulateOptions = { ...GARMENT_SIMULATE_DEFAULTS }

/** 模拟参数表单字段定义（顺序即界面顺序）。 */
export const SIMULATE_FIELDS: ReadonlyArray<{
  readonly key: keyof GarmentSimulateOptions
  readonly labelZh: string
  readonly labelEn: string
  readonly min: number
  readonly max: number
  readonly step: number
  readonly unit: string
}> = [
  { key: 'iterations', labelZh: '解算步数', labelEn: 'Iterations', min: 10, max: 300, step: 10, unit: '' },
  { key: 'gravity', labelZh: '重力', labelEn: 'Gravity', min: 0, max: 20, step: 0.1, unit: 'm/s²' },
  { key: 'airDamping', labelZh: '空气阻尼', labelEn: 'Air damping', min: 0, max: 1, step: 0.05, unit: '' },
  { key: 'wind', labelZh: '风力', labelEn: 'Wind', min: 0, max: 10, step: 0.5, unit: '' },
  { key: 'friction', labelZh: '摩擦', labelEn: 'Friction', min: 0, max: 1, step: 0.05, unit: '' },
  { key: 'groundHeight', labelZh: '地面高度', labelEn: 'Ground height', min: -2, max: 2, step: 0.05, unit: 'm' },
]

/** 导出格式选项（带中英展示名）。 */
export const EXPORT_FORMATS: ReadonlyArray<{
  readonly value: GarmentExportFormat
  readonly labelZh: string
  readonly labelEn: string
  readonly needsRender?: boolean
}> = [
  { value: 'glb', labelZh: 'GLB 模型', labelEn: 'GLB model' },
  { value: 'gltf', labelZh: 'GLTF 模型', labelEn: 'GLTF model' },
  { value: 'obj', labelZh: 'OBJ 模型', labelEn: 'OBJ model' },
  { value: 'stl', labelZh: 'STL 模型', labelEn: 'STL model' },
  { value: 'dxf', labelZh: 'DXF 纸样', labelEn: 'DXF pattern' },
  { value: 'patternJson', labelZh: '版型 JSON', labelEn: 'Pattern JSON' },
  { value: 'snapshot', labelZh: '3D 快照', labelEn: '3D snapshot', needsRender: true },
  { value: 'previewVideo', labelZh: '预览视频', labelEn: 'Preview video', needsRender: true },
]

/** 功能页签定义。 */
export type GarmentTab = 'design' | 'pattern' | 'fabric' | 'simulate' | 'export' | 'artifacts'

/** 六个功能页签（顺序即界面顺序）。 */
export const GARMENT_TABS: ReadonlyArray<{ readonly id: GarmentTab; readonly labelZh: string; readonly labelEn: string }> = [
  { id: 'design', labelZh: '试衣', labelEn: 'Fitting' },
  { id: 'pattern', labelZh: '版型', labelEn: 'Pattern' },
  { id: 'fabric', labelZh: '面料', labelEn: 'Fabric' },
  { id: 'simulate', labelZh: '模拟', labelEn: 'Simulate' },
  { id: 'export', labelZh: '导出', labelEn: 'Export' },
  { id: 'artifacts', labelZh: '产物', labelEn: 'Artifacts' },
]

/** 3D 视口相机视角。 */
export type CameraView = 'front' | 'back' | 'left' | 'right' | 'top' | 'threeQuarter'

/** 视角按钮定义。 */
export const CAMERA_VIEWS: ReadonlyArray<{ readonly id: CameraView; readonly labelZh: string; readonly labelEn: string }> = [
  { id: 'threeQuarter', labelZh: '3/4 视角', labelEn: '3/4 view' },
  { id: 'front', labelZh: '正面', labelEn: 'Front' },
  { id: 'back', labelZh: '背面', labelEn: 'Back' },
  { id: 'left', labelZh: '左侧', labelEn: 'Left' },
  { id: 'right', labelZh: '右侧', labelEn: 'Right' },
  { id: 'top', labelZh: '俯视', labelEn: 'Top' },
]

/** 格式化成可读时间；无效或为空时返回空串。 */
export function formatTime(value: string): string {
  if (value.trim() === '') return ''
  const time = Date.parse(value)
  if (!Number.isFinite(time)) return value
  return new Date(time).toLocaleString()
}

/** 字节数格式化（KB/MB/GB）。 */
export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/** 产物是否是可显示的图片。 */
export function isImageArtifact(format: string, url: string): boolean {
  if (format === 'snapshot') return true
  return /\.(?:png|jpe?g|webp|gif)(?:\?.*)?$/iu.test(url)
}

/** 产物是否是可播放的视频。 */
export function isVideoArtifact(format: string, url: string): boolean {
  if (format === 'previewVideo') return true
  return /\.(?:mp4|webm|mov)(?:\?.*)?$/iu.test(url)
}

/** 计数版型片区统计（供顶栏/状态栏显示）。 */
export function garmentSummaryText(document: GarmentDocument, L: Translate): string {
  return L(
    `${document.pieces.length} 个版片 · ${document.sewings.length} 条缝合 · ${document.fabrics.length} 种面料`,
    `${document.pieces.length} pieces · ${document.sewings.length} seams · ${document.fabrics.length} fabrics`,
  )
}
