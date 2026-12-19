/**
 * 「导出设置」对话框：编辑渲染设置与导出设置的全部字段。
 *
 * 纯展示 + 本地草稿状态：设置与回调都由上层传入，组件不碰会话/网络，
 * 只把用户输入整理成一份草稿，确认时交给 `onConfirm`。不做合格判定。
 */

import { Fragment, createElement, useState, type ReactNode } from 'react'
import type {
  StageContainer,
  StageExportFormat,
  StageExportSettings,
  StageRenderSettings,
  StageResolutionPreset,
  StageVideoCodec,
  StageWhiteModelLevel,
} from '../../../contract/stage.ts'
import { DragNumberField, PanelBlock, Select, Toggle } from '../../blender-ui/index.ts'
import {
  BITRATE_RANGE,
  CODEC_LABELS,
  CODECS,
  CONTAINER_LABELS,
  EXPORT_FORMATS,
  FPS_RANGE,
  RESOLUTION_PRESETS,
  RESOLUTION_RANGE,
  WHITE_MODEL_LEVELS,
  containerOptionsFor,
  draftFromSettings,
  draftToSettings,
  expandFileNamePattern,
  formatBitrate,
  framesToSeconds,
  recommendedBitrateKbps,
  resolveResolution,
  validateFrameRange,
  type ExportDraft,
  type ExportDraftSettings,
} from './export-presets.ts'
import styles from './render.module.css'

export interface ExportDialogProps {
  readonly render: StageRenderSettings
  readonly exportSettings: StageExportSettings
  /** 时间轴总帧数：帧范围校验与钳制用。 */
  readonly timelineFrames: number
  /** 片名，用于文件名预览的 `{title}`。 */
  readonly title?: string
  /** 镜头名，用于文件名预览的 `{shot}`。 */
  readonly shotName?: string
  /** 今天的日期（YYYYMMDD），由上层给，组件不读时钟。 */
  readonly date?: string
  /** 确认：同时给出渲染设置与导出设置。 */
  readonly onConfirm: (settings: ExportDraftSettings) => void
  readonly onCancel: () => void
}

/** 一行「标签 + 控件」。 */
function field(label: string, control: ReactNode, extra?: ReactNode): ReactNode {
  return createElement('div', { className: styles.fieldRow },
    createElement('span', { className: styles.fieldLabel }, label),
    createElement('span', { className: styles.fieldControl }, control, extra),
  )
}

/** 原生文本输入（blender-ui 没有文本控件）。 */
function textInput(value: string, onChange: (value: string) => void, placeholder?: string): ReactNode {
  return createElement('input', {
    className: styles.textInput,
    type: 'text',
    value,
    placeholder,
    spellCheck: false,
    onChange: (event: { target: { value: string } }) => { onChange(event.target.value) },
  })
}

/** 渲染导出设置对话框。 */
export function ExportDialog(props: ExportDialogProps): ReturnType<typeof createElement> {
  const [draft, setDraft] = useState<ExportDraft>(() => draftFromSettings(props.render, props.exportSettings))
  // 只开最常用的三节，其余按需展开。
  const [openPanels, setOpenPanels] = useState<string[]>(['export-output', 'export-frames', 'export-naming'])

  const patch = (next: Partial<ExportDraft>): void => { setDraft(current => ({ ...current, ...next })) }

  const togglePanel = (id: string): void => {
    setOpenPanels(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]))
  }

  const panel = (id: string, title: string, ...children: ReactNode[]): ReactNode =>
    createElement(PanelBlock, { id, title, open: openPanels.includes(id), onToggle: togglePanel },
      createElement(Fragment, null, ...children))

  const resolution = resolveResolution(draft.preset, draft.width, draft.height)
  const containers = containerOptionsFor(draft.codec)
  const range = validateFrameRange(draft.frameStart, draft.frameEnd, props.timelineFrames)
  const suggested = recommendedBitrateKbps(resolution, draft.fps)
  const preview = expandFileNamePattern(draft.fileNamePattern, {
    title: props.title ?? '未命名',
    shot: props.shotName ?? 'shot',
    date: props.date ?? 'YYYYMMDD',
    frame: draft.frameStart,
    fps: draft.fps,
    width: resolution.width,
    height: resolution.height,
    codec: draft.codec,
    container: draft.container,
    ext: draft.container,
  })

  const toggleWhiteModel = (level: StageWhiteModelLevel, on: boolean): void => {
    patch({
      whiteModelLevels: on
        ? [...draft.whiteModelLevels.filter(item => item !== level), level]
        : draft.whiteModelLevels.filter(item => item !== level),
    })
  }

  const toggleFormat = (format: StageExportFormat, on: boolean): void => {
    patch({
      formats: on ? [...draft.formats.filter(item => item !== format), format] : draft.formats.filter(item => item !== format),
    })
  }

  return createElement('div', { className: styles.backdrop, role: 'presentation' },
    createElement('div', {
      className: styles.dialog,
      role: 'dialog',
      'aria-modal': true,
      'aria-label': '导出设置',
    },
    createElement('div', { className: styles.dialogHeader },
      createElement('span', { className: styles.dialogTitle }, '导出设置'),
      createElement('span', { className: styles.hint }, `${props.timelineFrames} 帧时间轴`),
    ),
    createElement('div', { className: styles.dialogBody },

      panel('export-output', '输出',
        field('分辨率预设', createElement(Select, {
          value: draft.preset,
          options: RESOLUTION_PRESETS.map(item => ({ value: item.preset, label: item.label })),
          onChange: (value: string) => {
            const preset = value as StageResolutionPreset
            const size = resolveResolution(preset, draft.width, draft.height)
            patch({ preset, width: size.width, height: size.height })
          },
        })),
        draft.preset === 'custom'
          ? field('自定义宽高',
            createElement(DragNumberField, {
              value: draft.width, min: RESOLUTION_RANGE.min, max: RESOLUTION_RANGE.max, step: 2, unit: ' px', label: '宽',
              onChange: (value: number) => { patch({ width: value }) },
            }),
            createElement(DragNumberField, {
              value: draft.height, min: RESOLUTION_RANGE.min, max: RESOLUTION_RANGE.max, step: 2, unit: ' px', label: '高',
              onChange: (value: number) => { patch({ height: value }) },
            }),
          )
          : field('最终像素', createElement('span', { className: styles.summaryValue }, `${resolution.width} × ${resolution.height}`)),
        field('帧率', createElement(DragNumberField, {
          value: draft.fps, min: FPS_RANGE.min, max: FPS_RANGE.max, step: 1, fineStep: 0.1, unit: ' fps',
          onChange: (value: number) => { patch({ fps: value }) },
        })),
        field('输出目录', textInput(draft.outputDir, (value) => { patch({ outputDir: value }) }, 'stage/render')),
      ),

      panel('export-video', '视频',
        field('编码', createElement(Select, {
          value: draft.codec,
          options: CODECS.map(codec => ({ value: codec, label: CODEC_LABELS[codec] })),
          onChange: (value: string) => {
            const codec = value as StageVideoCodec
            // 换编码时若当前封装不再合法，跟随推荐封装。
            const allowed = containerOptionsFor(codec)
            patch({ codec, container: allowed.includes(draft.container) ? draft.container : allowed[0] ?? 'mp4' })
          },
        })),
        field('封装', createElement(Select, {
          value: draft.container,
          options: containers.map(container => ({ value: container, label: CONTAINER_LABELS[container] })),
          onChange: (value: string) => { patch({ container: value as StageContainer }) },
        }), createElement('span', { className: styles.hint }, `推荐 ${CONTAINER_LABELS[containers[0] ?? 'mp4']}`)),
        field('码率', createElement(DragNumberField, {
          value: draft.bitrateKbps, min: BITRATE_RANGE.min, max: BITRATE_RANGE.max, step: 500, unit: ' kbps',
          onChange: (value: number) => { patch({ bitrateKbps: value }) },
        }), createElement('button', {
          type: 'button',
          className: styles.button,
          title: '按分辨率与帧率推荐',
          onClick: () => { patch({ bitrateKbps: suggested }) },
        }, `推荐 ${formatBitrate(suggested)}`)),
      ),

      panel('export-frames', '帧范围',
        field('起始帧', createElement(DragNumberField, {
          value: draft.frameStart, min: 0, max: Math.max(0, props.timelineFrames), step: 1,
          onChange: (value: number) => { patch({ frameStart: value }) },
        })),
        field('结束帧', createElement(DragNumberField, {
          value: draft.frameEnd, min: 0, max: Math.max(0, props.timelineFrames), step: 1,
          onChange: (value: number) => { patch({ frameEnd: value }) },
        })),
        field('时长', createElement('span', { className: styles.summaryValue },
          range.valid ? `${range.end - range.start} 帧 · ${framesToSeconds(range.end - range.start, draft.fps)} s` : '—')),
        range.valid
          ? null
          : createElement('div', { key: 'warn', className: styles.warn }, '起始帧必须小于结束帧。'),
        range.clamped
          ? createElement('div', { key: 'clamped', className: styles.hint }, `已超出时间轴，确认时会钳制到 0 ~ ${props.timelineFrames}。`)
          : null,
      ),

      panel('export-white-model', '白模档位（可多选）',
        createElement('div', { className: styles.checkGroup },
          WHITE_MODEL_LEVELS.map(level => createElement(Toggle, {
            key: level.value,
            checked: draft.whiteModelLevels.includes(level.value),
            onChange: (checked: boolean) => { toggleWhiteModel(level.value, checked) },
          }, level.label))),
      ),

      panel('export-extras', '附带产物',
        createElement('div', { className: styles.checkGroup },
          createElement(Toggle, { checked: draft.includeBlendProject, onChange: (checked: boolean) => { patch({ includeBlendProject: checked }) } }, 'Blender 工程'),
          createElement(Toggle, { checked: draft.includePrompt, onChange: (checked: boolean) => { patch({ includePrompt: checked }) } }, '提示词'),
          createElement(Toggle, { checked: draft.includeSourceModel, onChange: (checked: boolean) => { patch({ includeSourceModel: checked }) } }, '原始模型'),
        ),
        createElement('div', { className: styles.hint }, '导出格式（多选）'),
        createElement('div', { className: styles.checkGroup },
          EXPORT_FORMATS.map(format => createElement(Toggle, {
            key: format.value,
            checked: draft.formats.includes(format.value),
            onChange: (checked: boolean) => { toggleFormat(format.value, checked) },
          }, format.label))),
      ),

      panel('export-naming', '文件名',
        field('模板', textInput(draft.fileNamePattern, (value) => { patch({ fileNamePattern: value }) }, '{title}-{shot}-{date}')),
        field('可预览', createElement('span', { className: styles.preview, title: preview }, preview)),
        createElement('div', { className: styles.hint },
          '占位符：{title} {shot} {date} {frame} {fps} {width} {height} {codec} {container} {ext}'),
      ),
    ),
    createElement('div', { className: styles.dialogFooter },
      createElement('button', {
        type: 'button',
        className: styles.button,
        onClick: props.onCancel,
      }, '取消'),
      createElement('button', {
        type: 'button',
        className: `${styles.button} ${styles.buttonPrimary}`,
        onClick: () => { props.onConfirm(draftToSettings(draft, props.timelineFrames)) },
      }, '确定'),
    ),
    ),
  )
}
