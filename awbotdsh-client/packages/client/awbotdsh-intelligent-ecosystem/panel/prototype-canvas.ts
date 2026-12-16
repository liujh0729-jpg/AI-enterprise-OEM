// 原型画布编辑器：在预览 iframe 上做选中、拖动、缩放、对齐吸附、键盘微调与撤销重做。
// 所有改动都收敛为 prototype/apply 的 updateNode 操作，JSON 文档仍是唯一事实源。
// 面板以浏览器脚本加载（module: none），因此挂在 window 命名空间上供 prototype-views 取用。
if (!(window as any).AwbotdshProtoCanvas) (function () {
  'use strict'

  interface ProtoRect { x: number; y: number; w: number; h: number }

  interface ProtoEditHost {
    selectedNodeId(): string
    setSelectedNodeId(id: string): void
    commit(ops: unknown[]): Promise<boolean>
    changed(): void
    gridSize(): number
    /** 用户在画布上按下鼠标：用于关闭检查器浮层等旁路 UI。 */
    dismissed?(): void
  }

  interface DragState {
    kind: 'move' | 'resize'
    handle?: Handle
    nodeId: string
    startX: number
    startY: number
    rect: ProtoRect
    moved: boolean
  }

  interface HistoryEntry { nodeId: string; pageId: string; before: ProtoRect; after: ProtoRect }

  var MIN_SIZE = 4
  var HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
  type Handle = typeof HANDLES[number]

  function snap (value: number, grid: number): number {
    if (!grid || grid < 1) return Math.round(value)
    return Math.round(value / grid) * grid
  }

  function clampRect (rect: ProtoRect): ProtoRect {
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      w: Math.max(MIN_SIZE, Math.round(rect.w)),
      h: Math.max(MIN_SIZE, Math.round(rect.h)),
    }
  }

  class ProtoCanvasEditor {
    private readonly host: ProtoEditHost
    private frame: HTMLIFrameElement | null = null
    private drag: DragState | null = null
    private overlay: HTMLElement | null = null
    private keyHandler: ((event: KeyboardEvent) => void) | null = null
    private history: HistoryEntry[] = []
    private redoStack: HistoryEntry[] = []

    constructor (host: ProtoEditHost) {
      this.host = host
    }

    attach (frame: HTMLIFrameElement): void {
      this.detach()
      var doc = frame.contentDocument
      var win = frame.contentWindow
      if (!doc || !win) return
      this.frame = frame
      var overlay = doc.createElement('div')
      overlay.setAttribute('data-proto-overlay', '')
      overlay.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483000'
      // 挂在页面元素内：选中框/手柄用页面内坐标定位，页面居中或被滚动时也不会错位。
      var firstPage = doc.querySelector('.proto-page')
      ;(firstPage || doc.body).appendChild(overlay)
      this.overlay = overlay
      doc.addEventListener('mousedown', event => this.onMouseDown(event as MouseEvent), true)
      doc.addEventListener('mousemove', event => this.onMouseMove(event as MouseEvent), true)
      doc.addEventListener('mouseup', event => this.onMouseUp(event as MouseEvent), true)
      doc.addEventListener('click', event => this.onClick(event as MouseEvent), true)
      this.keyHandler = (event: KeyboardEvent) => this.onKey(event)
      win.addEventListener('keydown', this.keyHandler)
      // 焦点常在父面板上（工具栏按钮、检查器输入框），父文档也要能撤销/重做与微调。
      window.addEventListener('keydown', this.keyHandler)
      this.paintSelection()
    }

    detach (): void {
      if (this.frame && this.frame.contentWindow && this.keyHandler) this.frame.contentWindow.removeEventListener('keydown', this.keyHandler)
      if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler)
      this.frame = null
      this.overlay = null
      this.drag = null
      this.keyHandler = null
    }

    paintSelection (): void {
      var doc = this.frame ? this.frame.contentDocument : null
      var overlay = this.overlay
      if (!doc || !overlay) return
      overlay.innerHTML = ''
      var id = this.host.selectedNodeId()
      if (!id) return
      var el = doc.querySelector('[data-node-id="' + CSS.escape(id) + '"]') as HTMLElement | null
      var canvas = el ? el.closest('.proto-page') as HTMLElement | null : doc.querySelector('.proto-page') as HTMLElement | null
      if (!el || !canvas) return
      if (overlay.parentNode !== canvas) canvas.appendChild(overlay)
      var box = el.getBoundingClientRect()
      var origin = canvas.getBoundingClientRect()
      var left = box.left - origin.left + canvas.scrollLeft
      var top = box.top - origin.top + canvas.scrollTop
      var outline = doc.createElement('div')
      outline.style.cssText = 'position:absolute;left:' + left + 'px;top:' + top + 'px;width:' + box.width + 'px;height:' + box.height + 'px;border:1px solid #2563EB;pointer-events:none;box-sizing:border-box'
      overlay.appendChild(outline)
      var positions: Record<Handle, [number, number]> = {
        nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5],
      }
      var cursors: Record<Handle, string> = {
        nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
      }
      for (var i = 0; i < HANDLES.length; i += 1) {
        var handle = HANDLES[i]
        var dot = doc.createElement('div')
        dot.setAttribute('data-proto-handle', handle)
        var pos = positions[handle]
        dot.style.cssText = 'position:absolute;left:' + (left + box.width * pos[0] - 4) + 'px;top:' + (top + box.height * pos[1] - 4) + 'px;width:8px;height:8px;background:#fff;border:1px solid #2563EB;pointer-events:auto;cursor:' + cursors[handle] + ';box-sizing:border-box'
        overlay.appendChild(dot)
      }
    }

    private rectOf (el: HTMLElement): ProtoRect {
      return {
        x: parseFloat(el.style.left) || 0,
        y: parseFloat(el.style.top) || 0,
        w: parseFloat(el.style.width) || el.offsetWidth,
        h: parseFloat(el.style.height) || el.offsetHeight,
      }
    }

    private nodeEl (id: string): HTMLElement | null {
      var doc = this.frame ? this.frame.contentDocument : null
      return doc ? doc.querySelector('[data-node-id="' + CSS.escape(id) + '"]') as HTMLElement | null : null
    }

    private pageIdOf (el: HTMLElement): string {
      var page = el.closest('[data-page-id]') as HTMLElement | null
      return page ? page.getAttribute('data-page-id') ?? '' : ''
    }

    private onMouseDown (event: MouseEvent): void {
      if (event.button !== 0) return
      // 画布空白处按下也关闭旁路浮层，与点中元素一致。
      var blank = !(event.target as HTMLElement | null)?.closest?.('[data-node-id], [data-proto-handle]')
      if (blank && this.host.dismissed) this.host.dismissed()
      var target = event.target as HTMLElement | null
      var handle = target && target.getAttribute('data-proto-handle') as Handle | null
      var el: HTMLElement | null = null
      if (handle) {
        var selected = this.host.selectedNodeId()
        el = selected ? this.nodeEl(selected) : null
      } else if (target && target.closest) {
        el = target.closest('[data-node-id]') as HTMLElement | null
      }
      if (!el) return
      var id = el.getAttribute('data-node-id')
      if (!id) return
      event.preventDefault()
      event.stopPropagation()
      if (this.host.dismissed) this.host.dismissed()
      this.host.setSelectedNodeId(id)
      this.paintSelection()
      this.host.changed()
      this.drag = {
        kind: handle ? 'resize' : 'move',
        ...(handle ? { handle } : {}),
        nodeId: id,
        startX: event.clientX,
        startY: event.clientY,
        rect: this.rectOf(el),
        moved: false,
      }
    }

    private onMouseMove (event: MouseEvent): void {
      var drag = this.drag
      if (!drag) return
      event.preventDefault()
      var dx = event.clientX - drag.startX
      var dy = event.clientY - drag.startY
      if (!drag.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return
      drag.moved = true
      var grid = this.host.gridSize()
      var next: ProtoRect = { x: drag.rect.x, y: drag.rect.y, w: drag.rect.w, h: drag.rect.h }
      if (drag.kind === 'move') {
        next.x = snap(drag.rect.x + dx, grid)
        next.y = snap(drag.rect.y + dy, grid)
      } else {
        var handle = drag.handle as Handle
        if (handle.indexOf('e') >= 0) next.w = snap(drag.rect.w + dx, grid)
        if (handle.indexOf('s') >= 0) next.h = snap(drag.rect.h + dy, grid)
        if (handle.indexOf('w') >= 0) { next.x = snap(drag.rect.x + dx, grid); next.w = snap(drag.rect.w - dx, grid) }
        if (handle.indexOf('n') >= 0) { next.y = snap(drag.rect.y + dy, grid); next.h = snap(drag.rect.h - dy, grid) }
      }
      var clamped = clampRect(next)
      var el = this.nodeEl(drag.nodeId)
      if (el) {
        el.style.left = clamped.x + 'px'
        el.style.top = clamped.y + 'px'
        el.style.width = clamped.w + 'px'
        el.style.height = clamped.h + 'px'
      }
      this.paintSelection()
    }

    private onMouseUp (event: MouseEvent): void {
      var drag = this.drag
      this.drag = null
      if (!drag || !drag.moved) return
      event.preventDefault()
      var el = this.nodeEl(drag.nodeId)
      if (!el) return
      var after = this.rectOf(el)
      var pageId = this.pageIdOf(el)
      this.history.push({ nodeId: drag.nodeId, pageId: pageId, before: drag.rect, after: after })
      this.redoStack = []
      void this.host.commit([{ op: 'updateNode', pageId: pageId, nodeId: drag.nodeId, patch: after }])
    }

    private onClick (event: MouseEvent): void {
      if (this.drag) return
      var target = event.target as HTMLElement | null
      var el = target && target.closest ? target.closest('[data-node-id]') as HTMLElement | null : null
      var id = el ? el.getAttribute('data-node-id') ?? '' : ''
      if (id === this.host.selectedNodeId()) return
      this.host.setSelectedNodeId(id)
      this.paintSelection()
      this.host.changed()
    }

    private onKey (event: KeyboardEvent): void {
      var origin = event.target as HTMLElement | null
      var tag = origin && origin.tagName ? origin.tagName.toLowerCase() : ''
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (origin && origin.isContentEditable)) return
      var mod = event.ctrlKey || event.metaKey
      if (mod && event.key.toLowerCase() === 'z' && !event.shiftKey) { event.preventDefault(); void this.undo(); return }
      if (mod && (event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey))) { event.preventDefault(); void this.redo(); return }
      var id = this.host.selectedNodeId()
      if (!id) return
      var el = this.nodeEl(id)
      if (!el) return
      var step = event.shiftKey ? 10 : 1
      var rect = this.rectOf(el)
      var next: ProtoRect | null = null
      if (event.key === 'ArrowLeft') next = { x: rect.x - step, y: rect.y, w: rect.w, h: rect.h }
      else if (event.key === 'ArrowRight') next = { x: rect.x + step, y: rect.y, w: rect.w, h: rect.h }
      else if (event.key === 'ArrowUp') next = { x: rect.x, y: rect.y - step, w: rect.w, h: rect.h }
      else if (event.key === 'ArrowDown') next = { x: rect.x, y: rect.y + step, w: rect.w, h: rect.h }
      if (!next) return
      event.preventDefault()
      el.style.left = next.x + 'px'
      el.style.top = next.y + 'px'
      var pageId = this.pageIdOf(el)
      this.history.push({ nodeId: id, pageId: pageId, before: rect, after: next })
      this.redoStack = []
      this.paintSelection()
      void this.host.commit([{ op: 'updateNode', pageId: pageId, nodeId: id, patch: next }])
    }

    undo (): Promise<void> {
      var entry = this.history.pop()
      if (!entry) return Promise.resolve()
      this.redoStack.push(entry)
      return this.host.commit([{ op: 'updateNode', pageId: entry.pageId, nodeId: entry.nodeId, patch: entry.before }]).then(() => undefined)
    }

    redo (): Promise<void> {
      var entry = this.redoStack.pop()
      if (!entry) return Promise.resolve()
      this.history.push(entry)
      return this.host.commit([{ op: 'updateNode', pageId: entry.pageId, nodeId: entry.nodeId, patch: entry.after }]).then(() => undefined)
    }

    canUndo (): boolean { return this.history.length > 0 }
    canRedo (): boolean { return this.redoStack.length > 0 }
  }

  ;(window as any).AwbotdshProtoCanvas = { ProtoCanvasEditor: ProtoCanvasEditor }
})()
