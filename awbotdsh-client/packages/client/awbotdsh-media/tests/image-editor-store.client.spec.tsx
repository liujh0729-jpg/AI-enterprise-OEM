// @vitest-environment jsdom
/**
 * 组件交互回归：文档/选区/视图改为 editor-store 之后，缩放与撤销/重做入口
 * 仍由 store 驱动并回写到状态栏。图片加载与后端调用不在本组用例范围内，
 * 所以这里只挂载空编辑器并断言视图状态流转。
 */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ImageEditor } from '../src/client/editor/ImageEditor.tsx'

beforeEach(() => {
  // 挂载即拉模型/项目列表：离线桩让所有面板走失败兜底，不访问网络。
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  // jsdom 没有 canvas 实现；静默降级为“无 2d 上下文”，与绘制提前返回的路径一致。
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

function mount(): HTMLInputElement {
  render(createElement(ImageEditor, { locale: 'en', onBack: () => undefined }))
  return screen.getByLabelText('Zoom percentage') as HTMLInputElement
}

describe('ImageEditor store-backed view', () => {
  it('writes zoom presets into the store and redraws the status bar', () => {
    const zoomInput = mount()
    expect(zoomInput.value).toBe('100%')

    fireEvent.click(screen.getByLabelText('Zoom to 200%'))
    expect(zoomInput.value).toBe('200%')

    fireEvent.click(screen.getByLabelText('Zoom to 50%'))
    expect(zoomInput.value).toBe('50%')
  })

  it('zooms in and out from the toolbar and options bar', () => {
    const zoomInput = mount()

    fireEvent.click(screen.getByLabelText('Zoom'))
    fireEvent.click(screen.getByLabelText('Zoom in'))
    expect(zoomInput.value).toBe('125%')

    fireEvent.click(screen.getByLabelText('Zoom out'))
    expect(zoomInput.value).toBe('100%')
  })

  it('keeps undo/redo wired on an empty history without changing the document', () => {
    const zoomInput = mount()
    fireEvent.click(screen.getByLabelText('Undo'))
    fireEvent.click(screen.getByLabelText('Redo'))
    expect(screen.getByText('No image open')).toBeTruthy()
    expect(zoomInput.value).toBe('100%')
  })
})
