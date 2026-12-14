/**
 * 导图 SVG 栅格化：复用 shared/svg-raster，缺 sharp 时给导图域错误。
 */
import { rasterAvailable as rasterIsAvailable, rasterizeSvg as rasterize, type SvgRasterOptions } from '../../shared/svg-raster.ts'
import { MindMapError } from './types.ts'

export type RasterOptions = SvgRasterOptions

export const rasterAvailable = rasterIsAvailable

export function rasterizeSvg (svg: string, options: RasterOptions): Promise<Uint8Array> {
  return rasterize(svg, options, {
    density: 96,
    unavailable: () => new MindMapError(
      'raster_unavailable',
      '当前环境缺少图像渲染组件 sharp；请在桌面端使用界面里的“导出图片”，或先导出 SVG。',
      'raster',
    ),
  })
}
