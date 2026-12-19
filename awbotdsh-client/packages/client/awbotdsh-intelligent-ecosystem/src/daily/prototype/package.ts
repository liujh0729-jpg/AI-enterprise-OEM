/**
 * 原型 HTML 文件包：项目以「index.html + prototype.json + assets/ + README.txt」的 zip 包读写。
 * index.html 是可交付的设计稿，prototype.json 保存结构化文档，assets/ 存图片原件。
 */
import { renderHtml, type RenderAsset } from './render.ts'
import { designTokensOf } from './library.ts'
import { normalizeDoc } from './validate.ts'
import { readZip, writeZip } from '../mindmap/xmind/zip.ts'
import { PROTOTYPE_LIMITS, PrototypeError, type PrototypeDoc } from './types.ts'

export const PACKAGE_INDEX = 'index.html'
export const PACKAGE_DOC = 'prototype.json'
export const PACKAGE_README = 'README.txt'
export const PACKAGE_ASSETS = 'assets/'

const README = [
  'AWBotDSH 原型 HTML 文件包',
  '',
  'index.html      设计稿（含交互运行时，可直接在浏览器打开）',
  'prototype.json  结构化文档（页面、元素、交互、变量）',
  'assets/         图片资源（按 sha256 命名）',
  '',
  '重新导入时只需要这个 zip 包本身。',
].join('\n')

export interface PrototypePackage {
  files: Map<string, Uint8Array>
  names: string[]
}

/** 生成 HTML 文件包的条目（未压缩的 zip 内容）。 */
export function buildPackage(doc: PrototypeDoc, assets: (assetId: string) => RenderAsset | undefined): PrototypePackage {
  const html = renderHtml(doc, assets, { designTokens: designTokensOf(doc) })
  const files = new Map<string, Uint8Array>()
  files.set(PACKAGE_INDEX, new Uint8Array(Buffer.from(html, 'utf8')))
  files.set(PACKAGE_DOC, new Uint8Array(Buffer.from(JSON.stringify(doc, null, 2), 'utf8')))
  files.set(PACKAGE_README, new Uint8Array(Buffer.from(README, 'utf8')))
  for (const name of Object.keys(doc.assets)) {
    const asset = assets(name)
    if (asset) files.set(PACKAGE_ASSETS + name, asset.bytes)
  }
  return { files, names: [...files.keys()] }
}

/** 把 HTML 文件包写成 zip 字节。 */
export function packPackage(doc: PrototypeDoc, assets: (assetId: string) => RenderAsset | undefined): Uint8Array {
  const built = buildPackage(doc, assets)
  return writeZip([...built.files].map(([name, data]) => ({ name, data })))
}

export interface ReadPackageResult {
  doc: PrototypeDoc
  assets: Map<string, { bytes: Uint8Array; mime: string }>
}

const ASSET_NAME = /^[a-f0-9]{64}\.(png|jpg)$/u

/**
 * 读取 HTML 文件包：必须含 prototype.json；index.html 存在但结构不符时以 JSON 为准，
 * assets/ 下的图片按扩展名校验后还原。文档 id 沿用调用方给的 id（导入即新建一份）。
 */
export function readPackage(bytes: Uint8Array, options: { id: string; title?: string }): ReadPackageResult {
  if (!bytes.byteLength) throw new PrototypeError('empty_file', '文件为空', 'import')
  if (bytes.byteLength > PROTOTYPE_LIMITS.fileBytes) throw new PrototypeError('file_too_large', '文件超过 200MB', 'import')
  let zip
  try {
    zip = readZip(bytes)
  } catch (error) {
    throw new PrototypeError('zip_invalid', `不是有效的 HTML 文件包：${error instanceof Error ? error.message : String(error)}`, 'zip')
  }
  const raw = zip.files.get(PACKAGE_DOC)
  if (!raw) throw new PrototypeError('package_missing_doc', `HTML 文件包缺少 ${PACKAGE_DOC}`, 'import')
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw).toString('utf8'))
  } catch (error) {
    throw new PrototypeError('json_invalid', `${PACKAGE_DOC} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`, 'json')
  }
  const doc = normalizeDoc(parsed, { id: options.id })
  if (options.title?.trim()) doc.title = options.title.trim().slice(0, PROTOTYPE_LIMITS.title)
  const assets = new Map<string, { bytes: Uint8Array; mime: string }>()
  for (const [name, data] of zip.files) {
    if (!name.startsWith(PACKAGE_ASSETS)) continue
    const base = name.slice(PACKAGE_ASSETS.length)
    if (!ASSET_NAME.test(base)) continue
    assets.set(base, { bytes: data, mime: base.endsWith('.png') ? 'image/png' : 'image/jpeg' })
  }
  return { doc, assets }
}
