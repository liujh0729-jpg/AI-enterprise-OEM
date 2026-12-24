import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AutomationAsset } from './automation.js'
import { runProcess } from './process.js'

/** 一次素材理解可追加的描述上限，避免提示词被长描述淹没。 */
export const MAX_ASSET_DESCRIPTIONS = 20
const FRAME_TIMEOUT_MS = 60_000

/**
 * 用 ffmpeg 从视频的中间位置抽一帧，输出为 PNG。
 * @param path - 本机视频绝对路径。
 * @param durationMs - 已知时长；用于取中间帧，0 时取首帧。
 * @param signal - 取消信号。
 * @returns PNG 字节与媒体类型。
 */
export async function extractVideoFrame(
  path: string,
  durationMs: number,
  signal: AbortSignal,
  ffmpeg = 'ffmpeg',
): Promise<{ data: Uint8Array; mediaType: 'image/png' }> {
  const dir = await mkdtemp(join(tmpdir(), 'awbotdsh-frame-'))
  try {
    const output = join(dir, 'frame.png')
    const seek = durationMs > 0 ? ['-ss', (durationMs / 2000).toFixed(3)] : []
    const result = await runProcess(ffmpeg, [
      '-y', ...seek, '-i', path, '-frames:v', '1', '-vf', 'scale=512:-2', output,
    ], signal, FRAME_TIMEOUT_MS)
    if (result.code !== 0) throw new Error(`抽帧失败：${result.stderr.slice(-300) || `ffmpeg 退出码 ${result.code}`}`)
    return { data: new Uint8Array(await readFile(output)), mediaType: 'image/png' }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * 读取图片素材的原始字节，作为多模态输入。
 * @param path - 本机图片绝对路径。
 * @returns 字节与按扩展名推断的媒体类型。
 */
export async function readImageBytes(path: string): Promise<{ data: Uint8Array; mediaType: 'image/png' | 'image/jpeg' | 'image/webp' }> {
  const data = new Uint8Array(await readFile(path))
  const lower = path.toLowerCase()
  const mediaType = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
    ? 'image/jpeg'
    : lower.endsWith('.webp') ? 'image/webp' : 'image/png'
  return { data, mediaType }
}

/** 把素材描述拼进规划提示词：编号与素材清单一一对应。 */
export function assetDescriptionLines(descriptions: readonly { index: number; text: string }[]): string {
  if (descriptions.length === 0) return ''
  return [
    '素材内容描述（由视觉模型看图得出；请按语义把镜头配到对应素材）：',
    ...descriptions.slice(0, MAX_ASSET_DESCRIPTIONS).map(item => `素材 ${item.index}：${item.text}`),
  ].join('\n')
}

/** 过滤出需要看图理解的素材（图片与视频，最多 MAX_ASSET_DESCRIPTIONS 条）。 */
export function describableAssets(assets: readonly AutomationAsset[]): AutomationAsset[] {
  return assets.filter(asset => asset.kind === 'image' || asset.kind === 'video').slice(0, MAX_ASSET_DESCRIPTIONS)
}

/** 常用语义同义词：查询词任一命中就把整组都算作匹配词。 */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  食物: ['美食', '菜品', '餐厅', '咖啡', '蛋糕'],
  美食: ['食物', '菜品', '餐厅', '咖啡', '蛋糕'],
  人物: ['人', '女生', '男生', '孩子', '脸', '人物'],
  风景: ['海边', '山', '天空', '城市', '街', '旅行'],
  产品: ['商品', '包装', '杯子', '手机', '物品'],
  室内: ['房间', '办公室', '家里', '客厅', '店铺'],
  夜晚: ['夜', '灯光', '霓虹', '夜景'],
}

/** 把查询拆成词并做同义词扩写（小写、去重）。 */
export function expandQuery(query: string): string[] {
  const terms = new Set(query.toLowerCase().split(/[\s,，、;；]+/).filter(item => item !== ''))
  for (const term of [...terms]) {
    for (const [key, values] of Object.entries(SYNONYMS)) {
      if (term === key || term.includes(key) || key.includes(term)) {
        terms.add(key)
        for (const value of values) terms.add(value)
      }
    }
  }
  return [...terms]
}

/**
 * 素材语义检索：按看图中的描述（或文件名兜底）给每个素材打分，命中一个查询词 +1。
 * 连续两次同一查询只算一次，避免“咖啡 咖啡”这类重复词虚增分数。
 * @param assets - 素材及其描述文本，描述为空时退回文件名。
 * @param query - 用户查询，如“咖啡相关的画面”。
 * @returns 得分大于 0 的素材，按分数降序、同分按原顺序。
 */
export function searchAssets(
  assets: ReadonlyArray<{ path: string; name: string; description: string }>,
  query: string,
): Array<{ path: string; name: string; score: number }> {
  const terms = [...new Set(expandQuery(query))]
  if (terms.length === 0) return []
  return assets
    .map((asset, order) => {
      const haystack = `${asset.description} ${asset.name}`.toLowerCase()
      const score = terms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0)
      return { path: asset.path, name: asset.name, score, order }
    })
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .map(({ path, name, score }) => ({ path, name, score }))
}
