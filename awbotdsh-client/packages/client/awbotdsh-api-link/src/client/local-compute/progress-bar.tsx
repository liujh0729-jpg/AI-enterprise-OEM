/**
 * 简单进度条：下载/安装进度统一复用。不依赖宿主组件，颜色走 DSH 主题变量。
 */
import type { CSSProperties, ReactElement } from 'react'

/** 进度条属性。 */
export interface ProgressBarProps {
  /** 百分比 0-100；null 表示进度未知（显示不确定态）。 */
  readonly percent: number | null
  /** 无障碍名称。 */
  readonly label: string
  /** 是否紧凑高度（行内详情用）。 */
  readonly compact?: boolean
}

const track: CSSProperties = {
  width: '100%', height: 6, overflow: 'hidden', borderRadius: 999,
  background: 'var(--dsw-alias-bg-layer-3,#eef1f5)',
}

/**
 * 渲染进度条。
 * @param props - 百分比与标签。
 * @returns 进度条元素。
 */
export function ProgressBar({ percent, label, compact = false }: ProgressBarProps): ReactElement {
  const value = percent === null || !Number.isFinite(percent)
    ? null
    : Math.max(0, Math.min(100, Math.round(percent)))
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(value === null ? {} : { 'aria-valuenow': value })}
      style={{ ...track, ...(compact ? { height: 4 } : {}) }}
    >
      <div
        style={{
          height: '100%', borderRadius: 999,
          width: value === null ? '35%' : `${String(value)}%`,
          background: 'var(--dsw-alias-button-primary-fill,#1d4ed8)',
          transition: 'width .2s ease',
        }}
      />
    </div>
  )
}
