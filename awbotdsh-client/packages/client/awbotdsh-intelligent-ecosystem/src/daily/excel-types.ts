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

/** 单元格批注。 */
export interface ExcelCellComment {
  text: string
  author?: string
  updatedAt?: string
}

/** 一个单元格：`formula` 存在时 `value` 是缓存的显示值。 */
export interface ExcelCell {
  value: CellPrimitive
  /** A1 公式正文，不含前导 `=`。 */
  formula?: string
  style?: CellStyle
  comment?: ExcelCellComment
}

/** 数据验证类型。 */
export type DataValidationType = 'list' | 'whole' | 'decimal' | 'textLength' | 'custom'

export type DataValidationOperator = 'between' | 'notBetween' | 'greaterThan' | 'lessThan' | 'greaterThanOrEqual' | 'lessThanOrEqual' | 'equal' | 'notEqual'

/** 一条数据验证：范围内输入不满足条件时拒绝写入并在检查结果里报出。 */
export interface ExcelDataValidation {
  range: string
  type: DataValidationType
  operator?: DataValidationOperator
  formula1?: string
  formula2?: string
  /** list 类型的候选值；写入 XLSX 时转成内联列表公式。 */
  values?: string[]
  allowBlank?: boolean
  error?: string
  prompt?: string
}

export type FilterOperator = 'equals' | 'notEquals' | 'contains' | 'greaterThan' | 'lessThan' | 'between' | 'notEmpty' | 'empty'

/** 单列筛选条件。 */
export interface ExcelFilterRule {
  column: string
  operator: FilterOperator
  value?: string | number
  value2?: string | number
}

/** 工作表筛选：按条件计算隐藏行；范围首行视为表头。 */
export interface ExcelFilterState {
  range: string
  rules: ExcelFilterRule[]
  hasHeader?: boolean
}

export type ExcelChartType = 'column' | 'bar' | 'line' | 'pie' | 'area' | 'scatter'

export interface ExcelChartSeries {
  name?: string
  /** 数值区域（A1 区域，如 B2:B10）。 */
  range: string
}

/** 工作表图表：由区域引用生成，面板可模拟绘制，导出为原生 DrawingML 图表。 */
export interface ExcelChart {
  id: string
  type: ExcelChartType
  title: string
  /** 分类轴区域（scatter 时为 X 轴）。 */
  categoryRange: string
  series: ExcelChartSeries[]
  x: number
  y: number
  w: number
  h: number
}

export type PivotAggregate = 'sum' | 'count' | 'avg' | 'max' | 'min'

export interface ExcelPivotValue {
  column: string
  aggregate: PivotAggregate
}

/** 数据透视表定义：源区域 + 行维度 + 列维度 + 汇总值；刷新时写到目标表。 */
export interface ExcelPivotTable {
  id: string
  name: string
  sourceSheet: string
  sourceRange: string
  rows: string[]
  columns: string[]
  values: ExcelPivotValue[]
  targetSheet: string
  targetCell: string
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

/** 条件格式的高亮样式（只支持填充、文字色、加粗）。 */
export interface ConditionalFormatStyle {
  fill?: string
  color?: string
  bold?: boolean
}

export type ConditionalFormatCondition = 'textContains' | 'cellGreater' | 'cellLess' | 'cellEqual' | 'between' | 'duplicate'

/** 一条条件格式：范围内满足条件的单元格应用高亮样式。 */
export interface ExcelConditionalFormat {
  range: string
  condition: ConditionalFormatCondition
  text?: string
  value?: number
  min?: number
  max?: number
  style: ConditionalFormatStyle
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
  /** 条件格式规则（最多 50 条）。 */
  conditionalFormats?: ExcelConditionalFormat[]
  /** 数据验证规则（最多 100 条）。 */
  validations?: ExcelDataValidation[]
  /** 自动筛选状态；隐藏行由筛选计算或手工设置。 */
  filter?: ExcelFilterState
  /** 隐藏行号（1-based）。 */
  hiddenRows?: number[]
  /** 工作表图表。 */
  charts?: ExcelChart[]
  /** 数据透视表定义。 */
  pivotTables?: ExcelPivotTable[]
}

/** 一个工作簿项目：多张工作表 + 当前活动表。 */
export interface ExcelWorkbook {
  /** 项目 id（库内自增）。 */
  id: number
  title: string
  sheets: ExcelSheet[]
  /** 当前活动工作表的 id。 */
  activeSheet: string
  /** 工作簿级定义名称：名称 → 引用（如 Sheet1!$A$1:$B$10）。 */
  definedNames?: Record<string, string>
  /** 每次成功落盘的操作轮次，用于前端判断是否过期。 */
  revision: number
  createdAt: string
  updatedAt: string
}

/** 读出的工作簿：工作表顺序与 workbook.xml 一致。 */
export interface XlsxReadResult {
  sheets: ExcelSheet[]
  meta: XlsxMeta
  definedNames?: Record<string, string>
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
  | { op: 'setCell'; sheet: string; cell: string; value: CellPrimitive; expectedValue?: CellPrimitive }
  | { op: 'setFormula'; sheet: string; cell: string; formula: string; expectedFormula?: string }
  | { op: 'fillRange'; sheet: string; range: string; value?: CellPrimitive; formula?: string }
  | { op: 'clearRange'; sheet: string; range: string }
  | { op: 'copyRange'; sheet: string; source: string; target: string }
  | { op: 'findReplace'; sheet?: string; find: string; replace: string; matchCase?: boolean; all?: boolean }
  | { op: 'sortRange'; sheet: string; range: string; byColumn: string; direction?: 'asc' | 'desc'; hasHeader?: boolean }
  | { op: 'setFreeze'; sheet: string; rows: number; columns: number }
  | {
    op: 'addConditionalFormat'
    sheet: string
    range: string
    condition: ConditionalFormatCondition
    text?: string
    value?: number
    min?: number
    max?: number
    style: ConditionalFormatStyle
  }
  | { op: 'clearConditionalFormats'; sheet: string; range?: string }
  | {
    op: 'setDataValidation'
    sheet: string
    range: string
    validationType: DataValidationType
    operator?: DataValidationOperator
    formula1?: string
    formula2?: string
    values?: string[]
    allowBlank?: boolean
    error?: string
    prompt?: string
  }
  | { op: 'clearDataValidations'; sheet: string; range?: string }
  | { op: 'setFilter'; sheet: string; range: string; rules: ExcelFilterRule[]; hasHeader?: boolean }
  | { op: 'clearFilter'; sheet: string }
  | { op: 'addChart'; sheet: string; chartType: ExcelChartType; title: string; categoryRange: string; series: ExcelChartSeries[]; x?: number; y?: number; w?: number; h?: number }
  | { op: 'removeChart'; sheet: string; chartId: string }
  | { op: 'addPivotTable'; sheet: string; name: string; sourceRange: string; rows?: string[]; columns?: string[]; values: ExcelPivotValue[]; targetSheet?: string; targetCell?: string }
  | { op: 'removePivotTable'; sheet: string; pivotId: string }
  | { op: 'setComment'; sheet: string; cell: string; text: string; author?: string }
  | { op: 'removeComment'; sheet: string; cell: string }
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

/** 工作簿检查结果中的一项问题。 */
export interface ExcelCheckIssue {
  id: string
  code: string
  level: 'error' | 'warning' | 'info'
  path: string
  message: string
  sheet?: string
  cell?: string
  range?: string
  suggest?: Record<string, unknown>
}

export interface ExcelCheckResult {
  issues: ExcelCheckIssue[]
  counts: Record<'error' | 'warning' | 'info', number>
  truncated?: string
}
