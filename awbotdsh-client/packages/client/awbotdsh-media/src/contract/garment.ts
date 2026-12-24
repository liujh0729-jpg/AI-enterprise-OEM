/**
 * 3D 服装设计（Garment）契约：内置的版型 → 缝合 → 3D 试衣 → 布料模拟 → 渲染导出。
 *
 * 只含类型与常量，不含运行时逻辑。宿主（`src/garment/*`、`src/app/garment-service.ts`）
 * 与浏览器端（`src/client/garment/*`）都从这里取形状。
 *
 * 能力模型取自对 Style3D Studio / Atelier 与 Style3DSimulator 的逆向：
 * 纸样（Pattern）、缝合（Sewing）、面料（Fabric）、人体（Avatar）、
 * 试衣摆放（Arrangement）、布料模拟（Simulation）、快照与模型导出（Export）、排料（Marker）。
 * 这些能力全部由本插件自己实现，不依赖外部 Style3D 或 UE 安装。
 */

/** 服装文档 schema 版本。 */
export const GARMENT_SCHEMA_VERSION = 1

/** 内置人体体型预设（身高 cm、胸/腰/臀围 cm）。 */
export interface GarmentAvatarPreset {
  readonly id: string
  readonly heightCm: number
  readonly bustCm: number
  readonly waistCm: number
  readonly hipCm: number
}

/** 人体体型预设：参数决定绑定的试衣人体骨架比例。 */
export const GARMENT_AVATAR_PRESETS: readonly GarmentAvatarPreset[] = [
  { id: 'female-s', heightCm: 160, bustCm: 82, waistCm: 64, hipCm: 88 },
  { id: 'female-m', heightCm: 165, bustCm: 88, waistCm: 70, hipCm: 94 },
  { id: 'female-l', heightCm: 170, bustCm: 94, waistCm: 76, hipCm: 100 },
  { id: 'male-m', heightCm: 175, bustCm: 96, waistCm: 80, hipCm: 96 },
]

/** 版型（纸样）片区：二维轮廓 + 在人体上的放置。 */
export interface GarmentPatternPiece {
  readonly id: string
  readonly name: string
  /**
   * 覆盖区域：决定该片在绑定试衣阶段包裹人体的哪一段。
   * - `torso`：躯干（胸/腰/臀）
   * - `leftSleeve` / `rightSleeve`：左右袖
   * - `skirt`：下摆/裙片
   * - `free`：自由片，不参与包裹，只做平面展示
   */
  readonly region: GarmentPatternRegion
  /** 该片在人体包裹方向上的覆盖角度（度，360 为整圈；多片共享同一区域时分段）。 */
  readonly spanDeg: number
  /** 该片在人体上的起始高度（占对应区域高度的比例 0–1，从下往上）。 */
  readonly startRatio: number
  /** 该片在人体上的终止高度（占对应区域高度的比例 0–1，从下往上）。 */
  readonly endRatio: number
  /** 布料松量（米）：沿法线向外偏移，越大越宽松。 */
  readonly ease: number
  /** 纸样二维轮廓（归一化坐标 0–1，闭合多边形，至少 3 点）。 */
  readonly outline: readonly GarmentPoint[]
  /** 是否可见。 */
  readonly visible: boolean
}

/** 二维点（纸样平面，x 水平、y 垂直）。 */
export interface GarmentPoint {
  readonly x: number
  readonly y: number
}

/** 纸样片区可以包裹的人体区域。 */
export type GarmentPatternRegion = 'torso' | 'leftSleeve' | 'rightSleeve' | 'skirt' | 'free'

/** 缝合关系：两片之间沿各自边缘的缝线（用于展示缝线与约束）。 */
export interface GarmentSewing {
  readonly id: string
  readonly fromPieceId: string
  readonly toPieceId: string
  readonly fromEdge: 'start' | 'end' | 'left' | 'right'
  readonly toEdge: 'start' | 'end' | 'left' | 'right'
  readonly strength: number
}

/** 面料：颜色 + 物理性质（会影响布料模拟的悬垂与刚度）。 */
export interface GarmentFabric {
  readonly id: string
  readonly name: string
  /** sRGB 十六进制颜色，如 `#8fa3c7`。 */
  readonly color: string
  /** 克拉尼/弯曲刚度系数 0–1：越大越挺括。 */
  readonly stiffness: number
  /** 真丝光泽 0–1。 */
  readonly sheen: number
  /** 透明度 0–1（1 为不透明）。 */
  readonly opacity: number
}

/** 试衣摆位参数（对应 Style3D 的 3D arrangement）。 */
export interface GarmentArrangement {
  /** 整体离地高度（米）。 */
  readonly offsetY: number
  /** 整体缩放（0.8–1.2）。 */
  readonly scale: number
  /** 旋转角度（度，绕竖轴）。 */
  readonly rotationDeg: number
  /** 是否显示人体。 */
  readonly showAvatar: boolean
}

/** 布料模拟参数（对应 Style3D 模拟与 Style3DSimulator 的 solveConfig）。 */
export interface GarmentSimulateOptions {
  /** 解算步数（20–300）。 */
  readonly iterations: number
  /** 重力强度（0–20）。 */
  readonly gravity: number
  /** 空气阻尼（0–1）。 */
  readonly airDamping: number
  /** 风力（0–10，0 为无风）。 */
  readonly wind: number
  /** 地面高度（米）。 */
  readonly groundHeight: number
  /** 摩擦系数（0–1）。 */
  readonly friction: number
}

/** 模拟参数的默认值。 */
export const GARMENT_SIMULATE_DEFAULTS: GarmentSimulateOptions = {
  iterations: 80,
  gravity: 9.8,
  airDamping: 0.25,
  wind: 0,
  groundHeight: 0,
  friction: 0.4,
}

/** 3D 服装设计的能力清单（入口页与工具描述，对应逆向出的 Style3D 能力域）。 */
export interface GarmentCapability {
  readonly id: string
  readonly title: string
  readonly detail: string
}

/** 导出格式。 */
export type GarmentExportFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'snapshot' | 'dxf' | 'patternJson' | 'previewVideo'

/** 3D 服装设计的产物记录（写入项目 `garment/` 目录并登记到款式文档）。 */
export interface GarmentArtifact {
  /** 相对项目根目录的文件路径，如 `garment/garment_xxx/export.glb`。 */
  readonly file: string
  /** 同源预览地址 `/drama-media/<projectId>/<file>`。 */
  readonly url: string
  readonly format: GarmentExportFormat
  /** 产物来源：导出格式、模拟渲染或版型导出。 */
  readonly source: string
  readonly createdAt: string
  /** 文件大小（字节）；未知时缺失。 */
  readonly bytes?: number
}

/** 一件服装设计（一个项目内的设计文档索引项）。 */
export interface GarmentSummary {
  readonly id: string
  readonly title: string
  readonly updatedAt: string
  /** 最近一次产物数量。 */
  readonly artifactCount: number
  /** 版型片数。 */
  readonly pieceCount?: number
}

/** 3D 服装设计的完整文档（持久化在项目 `garment/<garmentId>.json`）。 */
export interface GarmentDocument {
  readonly schemaVersion: 1
  readonly id: string
  readonly projectId: string
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  /** 设计说明/备注。 */
  readonly note?: string
  /** 选中的内置人体体型预设 id。 */
  readonly avatarPreset: string
  /** 版型片区列表。 */
  readonly pieces: readonly GarmentPatternPiece[]
  /** 缝合关系列表。 */
  readonly sewings: readonly GarmentSewing[]
  /** 面料列表。 */
  readonly fabrics: readonly GarmentFabric[]
  /** 默认面料 id（新建片区时使用）。 */
  readonly activeFabricId: string
  /** 试衣摆位。 */
  readonly arrangement: GarmentArrangement
  /** 最近一次布料模拟参数。 */
  readonly simulate: GarmentSimulateOptions
  /** 已生成的产物列表。 */
  readonly artifacts: readonly GarmentArtifact[]
  /** 图片生成 3D 得到的参考模型（在 3D 试衣视口里半透明叠加对比）；省略表示没有。 */
  readonly referenceModel?: GarmentArtifact
  /** 试衣人体外观类型：抽象人结构模型（默认）或真人模型。 */
  readonly avatarKind?: GarmentAvatarKind
  /** 3D 场景里放置的舞台物件（内置物体 / 导入模型）；省略表示没有。 */
  readonly stageProps?: readonly GarmentStageProp[]
}

/** 运行环境状态：内置引擎是否就绪（无需外部软件）。 */
export interface GarmentEnvReport {
  readonly checkedAt: string
  /** 内置版型引擎是否可用。 */
  readonly engineReady: boolean
  /** 内置 3D 试衣（WebGL/three.js）是否可用。 */
  readonly viewportReady: boolean
  /** 内置布料模拟是否可用。 */
  readonly simulationReady: boolean
  /** 运行说明（始终为空字符串表示无问题）。 */
  readonly detail: string
  /** 总就绪。 */
  readonly ready: boolean
}

/** 导出请求的输入。 */
export interface GarmentExportInput {
  readonly projectId: string
  readonly garmentId: string
  readonly format: GarmentExportFormat
  /** 快照/视频的帧号（模拟时间轴）。 */
  readonly frame?: number
  /** 大文件上传：base64 编码的内容（由浏览器端 3D 渲染后提交）。 */
  readonly base64?: string
  /** 文本内容（DXF / patternJson）。 */
  readonly text?: string
}

/** 宿主端布料模拟请求。 */
export interface GarmentSimulateInput {
  readonly projectId: string
  readonly garmentId: string
  readonly frames?: number
}

/** 宿主端布料模拟摘要。 */
export interface GarmentSimulateSummary {
  readonly ok: boolean
  readonly frames: number
  readonly pieces: number
  readonly vertices: number
}

/** 试衣人体外观类型：抽象人结构模型或真人模型。 */
export type GarmentAvatarKind = 'abstract' | 'human'

/** 人体外观类型选项（带中英展示名）。 */
export interface GarmentAvatarKindOption {
  readonly id: GarmentAvatarKind
  readonly labelZh: string
  readonly labelEn: string
}

/** 内置人体外观类型：抽象人结构模型（默认）与真人模型。 */
export const GARMENT_AVATAR_KINDS: readonly GarmentAvatarKindOption[] = [
  { id: 'abstract', labelZh: '抽象人结构模型', labelEn: 'Abstract body model' },
  { id: 'human', labelZh: '真人模型', labelEn: 'Human model' },
]

/** 舞台物件类型：内置程序化物体或导入的 3D 模型。 */
export type GarmentStagePropKind = 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'podest' | 'model'

/** 导入模型文件的引用（项目相对路径 + 同源预览地址 + 格式）。 */
export interface GarmentPropModel {
  readonly file: string
  readonly url: string
  readonly format: 'glb' | 'gltf' | 'fbx'
}

/** 3D 场景里放置的一个舞台物件。 */
export interface GarmentStageProp {
  readonly id: string
  readonly name: string
  readonly kind: GarmentStagePropKind
  /** sRGB 十六进制颜色，如 `#8fa3c7`。 */
  readonly color: string
  /** 位置（米，x 左右 / y 高度 / z 前后）。 */
  readonly position: readonly [number, number, number]
  /** 旋转（度）。 */
  readonly rotation: readonly [number, number, number]
  /** 缩放。 */
  readonly scale: readonly [number, number, number]
  /** 是否显示。 */
  readonly visible: boolean
  /** 锁定后不可编辑（保留字段）。 */
  readonly locked?: boolean
  /** 导入模型时的文件引用；省略表示内置物体。 */
  readonly model?: GarmentPropModel
}
