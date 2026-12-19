/**
 * 渲染工作区：渲染设置摘要、进度条与导出历史。
 *
 * 纯展示 + 两个回调：导出按钮把当前设置交给 `onExport`，
 * 「打开导出设置」交给 `onOpenSettings` 去弹对话框。组件不碰会话、不读文档。
 */

import { Fragment, createElement, useState, type ReactNode } from 'react'
import type { StageExportSettings, StageRenderSettings } from '../../../contract/stage.ts'
import { PanelBlock } from '../../blender-ui/index.ts'
import {
  CODEC_LABELS,
  CONTAINER_LABELS,
  expandFileNamePattern,
  formatBitrate,
  framesToSeconds,
  validateFrameRange,
  draftFromSettings,
  draftToSettings,
  type ExportDraftSettings,
} from './export-presets.ts'
import styles from './render.module.css'

/** 一条导出历史。 */
export interface RenderHistoryEntry {
  readonly id: string
  readonly fileName: string
  /** 生成时间（显示用文本，由上层格式化）。 */
  readonly createdAt: string
  /** done 完成 / failed 失败 / running 进行中。 */
  readonly status: 'done' | 'failed' | 'running'
  readonly frames?: number
  /** 体积等补充信息（如 `12.3 MB`）。 */
  readonly sizeLabel?: string
}

/** 渲染进度：已完成帧 / 总帧数。 */
export interface RenderProgress {
  readonly done: number
  readonly total: number
}

export interface RenderWorkspaceProps {
  readonly render: StageRenderSettings
  readonly exportSettings: StageExportSettings
  /** 时间轴总帧数：帧范围校验用。 */
  readonly timelineFrames: number
  /** 渲染中传入进度；空闲时省略。 */
  readonly progress?: RenderProgress | null
  /** 导出历史（上层持有）。 */
  readonly history?: readonly RenderHistoryEntry[]
  /** 是否正在渲染：按钮禁用、进度条可见。 */
  readonly busy?: boolean
  /** 状态行文本（错误或提示）。 */
  readonly message?: string
  readonly title?: string
  readonly shotName?: string
  readonly date?: string
  readonly onExport: (settings: ExportDraftSettings) => void
  readonly onOpenSettings: () => void
  readonly onCancel?: () => void
}

const STATUS_LABELS: Readonly<Record<RenderHistoryEntry['status'], string>> = {
  done: '完成',
  failed: '失败',
  running: '进行中',
}

const STATUS_CLASSES: Readonly<Record<RenderHistoryEntry['status'], string>> = {
  done: 'statusDone',
  failed: 'statusFailed',
  running: 'statusRunning',
}

/** 一行摘要。 */
function summaryItem(name: string, value: string): ReactNode {
  return createElement('div', { className: styles.summaryItem, key: name },
    createElement('div', { className: styles.summaryName }, name),
    createElement('div', { className: styles.summaryValue, title: value }, value),
  )
}

/** 渲染工作区。 */
export function RenderWorkspace(props: RenderWorkspaceProps): ReturnType<typeof createElement> {
  const [openPanels, setOpenPanels] = useState<string[]>(['render-settings', 'render-history'])
  const togglePanel = (id: string): void => {
    setOpenPanels(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]))
  }
  const panel = (id: string, title: string, ...children: ReactNode[]): ReactNode =>
    createElement(PanelBlock, { id, title, open: openPanels.includes(id), onToggle: togglePanel },
      createElement(Fragment, null, ...children))

  const settings = draftToSettings(draftFromSettings(props.render, props.exportSettings), props.timelineFrames)
  const range = validateFrameRange(props.render.frameStart, props.render.frameEnd, props.timelineFrames)
  const progress = props.progress ?? null
  const ratio = progress && progress.total > 0 ? Math.min(1, Math.max(0, progress.done / progress.total)) : 0
  const fileName = expandFileNamePattern(props.render.fileNamePattern, {
    title: props.title ?? '未命名',
    shot: props.shotName ?? 'shot',
    date: props.date ?? 'YYYYMMDD',
    ext: props.render.container,
  })
  const history = props.history ?? []

  return createElement('div', { className: styles.root },
    createElement('div', { className: styles.main },
      createElement('div', { className: styles.toolbar },
        createElement('button', {
          type: 'button',
          className: `${styles.button} ${styles.buttonPrimary}`,
          disabled: props.busy,
          onClick: () => { props.onExport(settings) },
        }, '导出'),
        createElement('button', {
          type: 'button',
          className: styles.button,
          onClick: props.onOpenSettings,
        }, '打开导出设置'),
        props.busy && props.onCancel
          ? createElement('button', { type: 'button', className: styles.button, onClick: props.onCancel }, '取消渲染')
          : null,
        createElement('span', { className: styles.spacer }),
        createElement('span', { className: styles.hint }, props.message ?? (props.busy ? '渲染中…' : '就绪')),
      ),

      progress
        ? createElement('div', { className: styles.progressRow },
          createElement('div', {
            className: styles.progressBar,
            role: 'progressbar',
            'aria-valuemin': 0,
            'aria-valuemax': progress.total,
            'aria-valuenow': progress.done,
          }, createElement('div', { className: styles.progressFill, style: { width: `${Math.round(ratio * 100)}%` } })),
          createElement('span', { className: styles.progressLabel }, `${progress.done}/${progress.total}`),
        )
        : null,

      panel('render-settings', '渲染设置',
        createElement('div', { className: styles.summary },
          summaryItem('分辨率', `${props.render.resolution.width} × ${props.render.resolution.height}`),
          summaryItem('帧率', `${props.render.fps} fps`),
          summaryItem('编码 / 封装', `${CODEC_LABELS[props.render.codec]} / ${CONTAINER_LABELS[props.render.container]}`),
          summaryItem('码率', formatBitrate(props.render.bitrateKbps)),
          summaryItem('帧范围', range.valid
            ? `${range.start} ~ ${range.end}（${range.end - range.start} 帧 · ${framesToSeconds(range.end - range.start, props.render.fps)} s）`
            : '无效：起始帧须小于结束帧'),
          summaryItem('白模档位', props.render.whiteModelLevels.length ? props.render.whiteModelLevels.join('、') : '无'),
          summaryItem('附带产物', [
            props.render.includeBlendProject ? 'Blender 工程' : '',
            props.render.includePrompt ? '提示词' : '',
            props.render.includeSourceModel ? '原始模型' : '',
          ].filter(Boolean).join('、') || '无'),
          summaryItem('输出格式', props.exportSettings.formats.length ? props.exportSettings.formats.join('、') : '无'),
          summaryItem('文件名', fileName),
          summaryItem('输出目录', props.render.outputDir),
        ),
      ),

      panel('render-history', `导出历史（${history.length}）`,
        history.length
          ? createElement('div', { className: styles.historyList },
            history.map(entry => createElement('div', { className: styles.historyRow, key: entry.id },
              createElement('span', { className: styles.historyName, title: entry.fileName }, entry.fileName),
              createElement('span', { className: styles.historyMeta },
                [entry.createdAt, entry.frames === undefined ? '' : `${entry.frames} 帧`, entry.sizeLabel ?? ''].filter(Boolean).join(' · ')),
              createElement('span', { className: `${styles.status} ${styles[STATUS_CLASSES[entry.status]] ?? ''}` }, STATUS_LABELS[entry.status]),
            )),
          )
          : createElement('div', { className: styles.empty }, '还没有导出记录。'),
      ),
    ),
  )
}
