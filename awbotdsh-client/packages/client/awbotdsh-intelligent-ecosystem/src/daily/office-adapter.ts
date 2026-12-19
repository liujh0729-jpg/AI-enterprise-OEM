/**
 * 日常工作域到宿主 office-kit 的适配：把内存里的工作簿字节交给 LibreOffice 转换或重算，再读回结果。
 * office-kit 只在桌面端可用；缺省时 Excel 卡片保持原有“另存为 .xlsx”的提示。
 */
import { readFile } from 'node:fs/promises'

/** 宿主 office-kit 的最小结构；运行时按方法存在性探测，不把平台实现类型带进插件。 */
interface OfficeKitLike {
  convertTo(request: unknown, signal?: AbortSignal): Promise<{ path: string }>
  recalculate(request: unknown, signal?: AbortSignal): Promise<{ path: string }>
}

/** 工作簿转换与重算能力；字节进、字节出，输出文件由 office-kit 的保留目录管理。 */
export interface OfficeDocumentAdapter {
  /** 把 .xls 等旧格式转换为 .xlsx 字节。 */
  convertToXlsx(bytes: Uint8Array, filename: string): Promise<Uint8Array>
  /** 重算全部公式，返回带缓存值的新 .xlsx 字节。 */
  recalculateXlsx(bytes: Uint8Array): Promise<Uint8Array>
  /** 通用 Office 转换：旧版 doc/ppt/xls 或跨格式导出。 */
  convertOffice?(bytes: Uint8Array, filename: string, format: string): Promise<Uint8Array>
}

/**
 * 从宿主服务创建适配器。
 * @param kit - `ctx.get('officeKit')` 的返回值；缺失或不具备转换 / 重算方法时返回 undefined。
 * @returns 适配器，或当前宿主不支持 Office 引擎时的 undefined。
 */
export function createOfficeAdapter(kit: unknown): OfficeDocumentAdapter | undefined {
  if (!kit || typeof kit !== 'object') return undefined
  const candidate = kit as Partial<OfficeKitLike>
  if (typeof candidate.convertTo !== 'function' || typeof candidate.recalculate !== 'function') return undefined
  const convertTo = candidate.convertTo.bind(kit)
  const recalculate = candidate.recalculate.bind(kit)
  const outputName = (prefix: string, ext = 'xlsx'): string => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.${ext}`
  const sourceOf = (bytes: Uint8Array, version: string) => ({
    key: `intelligent-work:${outputName('source')}`,
    version,
    bytes: bytes.byteLength,
    read: () => Promise.resolve({ bytes, version }),
  })
  const convertOffice = async (bytes: Uint8Array, filename: string, format: string): Promise<Uint8Array> => {
    const extMatch = /\.([A-Za-z0-9]{1,10})$/.exec(filename.trim())
    const extension = (extMatch?.[1] ?? 'docx').toLowerCase()
    const result = await convertTo({
      extension,
      format,
      source: sourceOf(bytes, 'v1'),
      output: { owner: 'awbotdsh-ecosystem', name: outputName('converted', format) },
    })
    return readFile(result.path)
  }
  return {
    convertOffice,
    async convertToXlsx (bytes: Uint8Array, filename: string): Promise<Uint8Array> {
      return convertOffice(bytes, filename, 'xlsx')
    },
    async recalculateXlsx (bytes: Uint8Array): Promise<Uint8Array> {
      const result = await recalculate({
        extension: 'xlsx',
        format: 'xlsx',
        source: sourceOf(bytes, 'v1'),
        output: { owner: 'awbotdsh-ecosystem', name: outputName('recalculated') },
      })
      return readFile(result.path)
    },
  }
}

/**
 * 创建按调用解析宿主的适配器：插件可能先于 office-kit 加载，因此不在创建时缓存服务。
 * @param resolveKit - 每次调用时读取 `ctx.get('officeKit')`。
 * @returns 永远存在的适配器；宿主缺少引擎时以可行动错误拒绝。
 */
export function createLiveOfficeAdapter(resolveKit: () => unknown): OfficeDocumentAdapter {
  return {
    async convertOffice (bytes: Uint8Array, filename: string, format: string): Promise<Uint8Array> {
      const adapter = createOfficeAdapter(resolveKit())
      if (!adapter?.convertOffice) throw new Error('当前环境没有可用的 LibreOffice 引擎，无法转换旧版 Office 文件；请另存为新格式或使用桌面端')
      return adapter.convertOffice(bytes, filename, format)
    },
    async convertToXlsx (bytes: Uint8Array, filename: string): Promise<Uint8Array> {
      const adapter = createOfficeAdapter(resolveKit())
      if (!adapter) throw new Error('当前环境没有可用的 LibreOffice 引擎，请另存为 .xlsx 或使用桌面端')
      return adapter.convertToXlsx(bytes, filename)
    },
    async recalculateXlsx (bytes: Uint8Array): Promise<Uint8Array> {
      const adapter = createOfficeAdapter(resolveKit())
      if (!adapter) throw new Error('当前环境没有可用的 LibreOffice 引擎，无法重算公式')
      return adapter.recalculateXlsx(bytes)
    },
  }
}
