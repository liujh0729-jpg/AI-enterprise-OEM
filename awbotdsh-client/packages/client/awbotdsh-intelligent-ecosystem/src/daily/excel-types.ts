/**
 * AI Excel 的数据类型：单元格值、工作表模型、工作簿项目与 AI 操作清单。
 * 单元格模型只保留「值 + 公式」，样式交给前端预览，不参与往返读写。
 */
export type CellPrimitive = string | number | boolean | null;
/** 一个单元格：`formula` 存在时 `value` 是缓存的显示值。 */
export interface CellValue {
    value: CellPrimitive;
    /** A1 公式正文，不含前导 `=`。 */
    formula?: string;
}
/** 别名：1-based 行列矩形（含端点）。 */
export interface CellRange {
    startRow: number;
    startColumn: number;
    endRow: number;
    endColumn: number;
}
/** 工作表：矩形单元格网格 + 合并区域（A1:B2 记法）。 */
export interface ExcelSheet {
    name: string;
    rows: CellValue[][];
    merges: string[];
}
/** 读出的工作簿：工作表顺序与 workbook.xml 一致。 */
export interface XlsxReadResult {
    sheets: ExcelSheet[];
    meta: XlsxMeta;
}
export interface XlsxMeta {
    sheetCount: number;
    /** 共享字符串表条目数；只用内联字符串的包为 0。 */
    sharedStringCount: number;
    /** 包内是否带 VBA 工程（xlsm 或手工塞入的 vbaProject.bin）。 */
    hasMacros: boolean;
}
/** 一个 Excel 项目：导入的源文件快照 + 可编辑模型。 */
export interface ExcelProject {
    id: number;
    title: string;
    sourceName: string;
    sheets: ExcelSheet[];
    /** 每次落盘的操作轮次，用于前端判断是否过期。 */
    revision: number;
    model: string;
    createdAt: string;
    updatedAt: string;
}
/** AI 操作闭集：每个操作只改模型，不触碰文件系统。 */
export type ExcelOperation = {
    op: 'setCell';
    sheet: string;
    cell: string;
    value: CellPrimitive;
} | {
    op: 'setFormula';
    sheet: string;
    cell: string;
    formula: string;
} | {
    op: 'fillRange';
    sheet: string;
    range: string;
    value?: CellPrimitive;
    formula?: string;
} | {
    op: 'insertRow';
    sheet: string;
    at: number;
    count?: number;
} | {
    op: 'insertColumn';
    sheet: string;
    at: string;
    count?: number;
} | {
    op: 'renameSheet';
    sheet: string;
    name: string;
} | {
    op: 'addSheet';
    name: string;
};
/** 单次操作引起的单元格变化，供 dryRun 摘要与审计。 */
export interface CellChange {
    sheet: string;
    cell: string;
    before: CellValue | null;
    after: CellValue | null;
}
