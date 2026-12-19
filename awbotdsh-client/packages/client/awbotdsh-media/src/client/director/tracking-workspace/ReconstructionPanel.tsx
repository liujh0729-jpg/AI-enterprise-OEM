/**
 * 重建结果面板：解算统计、1~4 档开关、尺度锚点与来源信息。
 *
 * 纯展示：数据与回调都由上层（TrackingWorkspace）传入。
 */

import { createElement } from 'react'
import type { StageReconstruction } from '../../../contract/stage.ts'
import { DragNumberField, PanelBlock, Toggle } from '../../blender-ui/index.ts'
import styles from './tracking.module.css'

export interface ReconstructionPanelProps {
  readonly reconstruction: StageReconstruction | undefined
  readonly openPanels: readonly string[]
  readonly onTogglePanel: (id: string) => void
  readonly onToggleTier: (tier: 1 | 2 | 3 | 4, enabled: boolean) => void
  readonly onScaleDistance: (meters: number) => void
  /** 各档三角形数（本次会话的网格统计；重建结果来自文档时不显示）。 */
  readonly tierTriangles?: Readonly<Record<number, number>>
}

function stat(value: string, name: string): ReturnType<typeof createElement> {
  return createElement('div', { className: styles.stat },
    createElement('div', { className: styles.statValue }, value),
    createElement('div', { className: styles.statName }, name),
  )
}

/** 渲染重建面板。 */
export function ReconstructionPanel(props: ReconstructionPanelProps): ReturnType<typeof createElement> {
  const { reconstruction } = props
  const analysis = reconstruction?.analysis
  const solved = analysis?.cameraSolves.length ?? 0
  const points = analysis?.sparsePoints.length ?? 0
  const error = averageReprojectionError(reconstruction)
  return createElement('div', { className: styles.sidebar },
    createElement(PanelBlock, { id: 'recon-stats', title: '解算结果', open: props.openPanels.includes('recon-stats'), onToggle: props.onTogglePanel },
      createElement('div', { className: styles.stats },
        stat(String(solved), '已注册相机'),
        stat(String(points), '稀疏点'),
        stat(Number.isFinite(error) ? error.toFixed(2) : '—', '重投影误差(px)'),
        stat(String(analysis?.keyframes.length ?? 0), '关键帧'),
      ),
    ),
    createElement(PanelBlock, { id: 'recon-tiers', title: '白模档位', open: props.openPanels.includes('recon-tiers'), onToggle: props.onTogglePanel },
      createElement('div', { className: styles.tierList },
        ...(reconstruction?.tiers ?? []).map(tier =>
          createElement('label', { key: tier.tier, className: styles.tierRow },
            createElement(Toggle, {
              checked: tier.enabled,
              onChange: (enabled: boolean) => props.onToggleTier(tier.tier, enabled),
            }, `${tier.tier} 档 · ${tier.name}`),
            createElement('span', { className: styles.tierCount },
              props.tierTriangles?.[tier.tier] !== undefined ? `${props.tierTriangles[tier.tier]} 面` : tier.description ?? ''),
          ),
        ),
      ),
    ),
    createElement(PanelBlock, { id: 'recon-scale', title: '尺度锚点', open: props.openPanels.includes('recon-scale'), onToggle: props.onTogglePanel },
      createElement('div', { className: styles.row },
        createElement('span', null, '已知距离'),
        createElement(DragNumberField, {
          value: reconstruction?.scaleAnchor?.knownDistance ?? 1,
          min: 0.01,
          max: 1000,
          step: 0.1,
          unit: 'm',
          onChange: props.onScaleDistance,
        }),
      ),
      createElement('div', { className: styles.hint }, '单目解算只有相对尺度：填入场景中两点间的真实距离即可换算为米。'),
    ),
    createElement(PanelBlock, { id: 'recon-source', title: '来源', open: props.openPanels.includes('recon-source'), onToggle: props.onTogglePanel },
      createElement('div', { className: styles.hint },
        reconstruction?.video.fileName ?? reconstruction?.sourceAssetId ?? '尚未重建',
      ),
    ),
  )
}

/** 逐帧相机误差的均值；无解算时返回 Infinity。 */
export function averageReprojectionError(reconstruction: StageReconstruction | undefined): number {
  const solves = reconstruction?.analysis.cameraSolves ?? []
  if (solves.length === 0) return Number.POSITIVE_INFINITY
  const total = solves.reduce((sum, solve) => {
    const confidence = solve.confidence ?? 0
    return sum + (confidence > 0 ? 1 / confidence - 1 : Number.POSITIVE_INFINITY)
  }, 0)
  return total / solves.length
}
