/**
 * 原型 SVG 栅格化：复用 shared/svg-raster，缺 sharp 时给原型域错误。
 */
import { rasterAvailable as rasterIsAvailable, rasterizeSvg as rasterize, type SvgRasterOptions } from '../../shared/svg-raster.ts'
import { PrototypeError } from './types.ts'

export type RasterOptions = SvgRasterOptions

export const rasterAvailable = rasterIsAvailable

export function rasterizeSvg (svg: string, options: RasterOptions): Promise<Uint8Array> {
  return rasterize(svg, options, {
    density: 72,
    unavailable: () => new PrototypeError(
      'raster_unavailable',
      '当前环境缺少图像渲染组件 sharp；请先导出 SVG，或在桌面端启用图像组件后重试。',
      'raster',
    ),
  })
}
