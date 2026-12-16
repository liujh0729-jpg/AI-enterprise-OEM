/**
 * AI Excel（v2）的数据模型：单元格与样式、工作表、工作簿，以及 AI 操作闭集。
 *
 * v2 是电子表格应用的数据面：工作表有自己的 id、列宽行高、合并区域与冻结窗格；
 * 单元格除「值 + 公式」外还可带样式。旧版（v1）项目文件不迁移，读取时整体忽略。
 */

/** 单元格标量值：文本、数字、布尔或空。 */
export type CellPrimitive = string | number | boolean | null

/** 单元格水平对齐。 */
export type CellAlign = 'left' | 'center' | 'right'

/** 单元格样式：只保留渲染需要的常见字段。 */
export interface CellStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  /** 文字颜色，`#RRGGBB`。 */
  color?: string
  /** 背景填充色，`#RRGGBB`。 */
  fill?: string
  align?: CellAlign
  /** Excel 数字格式代码，如 `0.00`、`#,##0`、`0%`。 */
  numberFormat?: string
}

/** 一个单元格：`formula` 存在时 `value` 是缓存的显示值。 */
export interface ExcelCell {
  value: CellPrimitive
  /** A1 公式正文，不含前导 `=`。 */
  formula?: string
  style?: CellStyle
}

/** 冻结窗格：顶部冻结的行数与左侧冻结的列数。 */
export interface FrozenPane {
  rows: number
  columns: number
}

/** 1-based 行列矩形（含端点）。 */
export interface CellRange {
  startRow: number
  startColumn: number
  endRow: number
  endColumn: number
}

/** 工作表：稀疏行数组 + 列宽 / 行高 / 合并区域 / 冻结窗格。 */
export interface ExcelSheet {
  /** 稳定的工作表 id（重命名不变）。 */
  id: string
  name: string
  rows: ExcelCell[][]
  /** 第 i 项对应第 i+1 列的宽度（Excel 字符单位）。 */
  columnWidths?: number[]
  /** 第 i 项对应第 i+1 行的高度（磅）。 */
  rowHeights?: number[]
  /** 合并区域，A1:B2 记法。 */
  merges: string[]
  frozen?: FrozenPane
}

/** 一个工作簿项目：多张工作表 + 当前活动表。 */
export interface ExcelWorkbook {
  /** 项目 id（库内自增）。 */
  id: number
  title: string
  sheets: ExcelSheet[]
  /** 当前活动工作表的 id。 */
  activeSheet: string
  /** 每次成功落盘的操作轮次，用于前端判断是否过期。 */
  revision: number
  createdAt: string
  updatedAt: string
}

/** 读出的工作簿：工作表顺序与 workbook.xml 一致。 */
export interface XlsxReadResult {
  sheets: ExcelSheet[]
  meta: XlsxMeta
}

/** 包级元信息。 */
export interface XlsxMeta {
  sheetCount: number
  /** 共享字符串表条目数；只用内联字符串的包为 0。 */
  sharedStringCount: number
  /** 包内是否带 VBA 工程（xlsm 或手工塞入的 vbaProject.bin）。 */
  hasMacros: boolean
}

/** AI 操作闭集：每个操作只改模型，不触碰文件系统。 */
export type ExcelOperation =
  | { op: 'setCell'; sheet: string; cell: string; value: CellPrimitive }
  | { op: 'setFormula'; sheet: string; cell: string; formula: string }
  | { op: 'fillRange'; sheet: string; range: string; value?: CellPrimitive; formula?: string }
  | { op: 'insertRow'; sheet: string; at: number; count?: number }
  | { op: 'insertColumn'; sheet: string; at: string; count?: number }
  | { op: 'deleteRow'; sheet: string; at: number; count?: number }
  | { op: 'deleteColumn'; sheet: string; at: string; count?: number }
  | { op: 'renameSheet'; sheet: string; name: string }
  | { op: 'addSheet'; name: string }
  | { op: 'mergeRange'; sheet: string; range: string }
  | { op: 'setStyle'; sheet: string; range: string; style: CellStyle }

/** 单次操作引起的单元格变化，供 dryRun 摘要与审计。 */
export interface CellChange {
  sheet: string
  cell: string
  before: ExcelCell | null
  after: ExcelCell | null
}
