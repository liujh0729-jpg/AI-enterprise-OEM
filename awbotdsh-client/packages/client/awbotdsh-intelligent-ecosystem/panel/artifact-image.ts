// 产物工作台·图片：图片查看器（缩放 / 拖拽 / 旋转 / 翻转）与 Canvas 标注编辑器
// （裁剪 / 画笔 / 直线 / 箭头 / 矩形 / 椭圆 / 文字 / 马赛克，撤销 / 重做 / 清空，另存为新图片）。
// 独立脚本；由 panel/artifact-preview.ts 通过 `window.AwbotdshInsightArtifactImage.install(kit, host)` 组合。
if (!(window as any).AwbotdshInsightArtifactImage) (function () {
  'use strict'

  /**
   * @param kit - 面板能力包（h / t / toast / api / formatTime）。
   * @param host - 由产物工作台注入的协作接口：共享状态、重绘、列表与打开产物。
   */
  function install (kit: import('./types/kit.ts').PanelKit, host: {
    state: any
    refresh: () => void
    itemList: () => any[]
    loadArtifacts: (options?: { keepSelection?: boolean }) => Promise<void>
    openArtifact: (kind: string, rawId: any, options?: { reveal?: boolean }) => void
    atomically: (fn: () => Promise<any>, done?: (value: any) => void) => Promise<any>
  }) {
    var h = kit.h
    var t = kit.t
    var toast = kit.toast
    var S = host.state
    var refreshIfVisible = host.refresh

    function imageUrlOf (item: any): string {
      return item && item.previewUrl ? String(item.previewUrl) : (item && item.downloadUrl ? String(item.downloadUrl) : '')
    }

    function resetTransform (): void {
      S.zoom = 1
      S.rotate = 0
      S.flip = false
      S.tx = 0
      S.ty = 0
    }

    function imageNeighbors (item: any): { prev: any; next: any } {
      var images = host.itemList().filter(function (entry: any) { return entry.kind === 'image' })
      var index = images.findIndex(function (entry: any) { return entry.id === item.id })
      if (index < 0) return { prev: null, next: null }
      return { prev: images[index - 1] || null, next: images[index + 1] || null }
    }

    function imageTransformStyle (): string {
      return 'translate(' + S.tx + 'px, ' + S.ty + 'px) rotate(' + S.rotate + 'deg) scale(' + S.zoom + ') scaleX(' + (S.flip ? -1 : 1) + ')'
    }

    /** 图片查看器：支持滚轮/按钮缩放、拖拽平移、旋转、翻转、1:1、适应窗口与上一张/下一张。 */
    function viewer (item: any): any {
      var url = imageUrlOf(item)
      var neighbors = imageNeighbors(item)
      var stage: any = h('div', {
        class: 'art-image-stage',
        onwheel: function (event: any) {
          event.preventDefault()
          var next = S.zoom + (event.deltaY < 0 ? 0.1 : -0.1)
          S.zoom = Math.min(8, Math.max(0.1, Math.round(next * 100) / 100))
          var img: any = document.querySelector('.art-image-stage img')
          if (img) img.style.transform = imageTransformStyle()
        },
        onpointerdown: function (event: any) {
          var target: any = event.currentTarget
          target.__drag = { x: event.clientX, y: event.clientY, tx: S.tx, ty: S.ty }
          if (target.setPointerCapture) target.setPointerCapture(event.pointerId)
        },
        onpointermove: function (event: any) {
          var target: any = event.currentTarget
          if (!target.__drag) return
          S.tx = target.__drag.tx + (event.clientX - target.__drag.x)
          S.ty = target.__drag.ty + (event.clientY - target.__drag.y)
          var img: any = document.querySelector('.art-image-stage img')
          if (img) img.style.transform = imageTransformStyle()
        },
        onpointerup: function (event: any) {
          var target: any = event.currentTarget
          target.__drag = null
        },
      },
      h('img', {
        src: url, alt: item.title || 'image', draggable: 'false',
        style: 'transform:' + imageTransformStyle(),
      }))
      var controls = h('div', { class: 'art-image-controls' },
        h('button', {
          class: 'btn small', type: 'button', 'aria-label': t('art.zoomOut'), title: t('art.zoomOut'),
          onclick: function () { S.zoom = Math.max(0.1, Math.round((S.zoom - 0.1) * 100) / 100); refreshIfVisible() },
        }, '−'),
        h('span', { class: 'art-image-zoom' }, Math.round(S.zoom * 100) + '%'),
        h('button', {
          class: 'btn small', type: 'button', 'aria-label': t('art.zoomIn'), title: t('art.zoomIn'),
          onclick: function () { S.zoom = Math.min(8, Math.round((S.zoom + 0.1) * 100) / 100); refreshIfVisible() },
        }, '+'),
        h('button', {
          class: 'btn small', type: 'button', 'aria-label': t('art.fit'), title: t('art.fit'),
          onclick: function () { resetTransform(); refreshIfVisible() },
        }, t('art.fit')),
        h('button', {
          class: 'btn small', type: 'button', 'aria-label': t('art.actualSize'), title: t('art.actualSize'),
          onclick: function () { S.zoom = 1; S.tx = 0; S.ty = 0; refreshIfVisible() },
        }, '1:1'),
        h('button', {
          class: 'btn small', type: 'button', 'aria-label': t('art.rotate'), title: t('art.rotate'),
          onclick: function () { S.rotate = (S.rotate + 90) % 360; refreshIfVisible() },
        }, '⟳'),
        h('button', {
          class: 'btn small', type: 'button', 'aria-label': t('art.flip'), title: t('art.flip'),
          onclick: function () { S.flip = !S.flip; refreshIfVisible() },
        }, '⇋'),
        h('button', {
          class: 'btn small', type: 'button', disabled: !neighbors.prev,
          'aria-label': t('art.prevImage'), title: t('art.prevImage'),
          onclick: function () { if (neighbors.prev) host.openArtifact(neighbors.prev.kind, neighbors.prev.rawId) },
        }, '‹'),
        h('button', {
          class: 'btn small', type: 'button', disabled: !neighbors.next,
          'aria-label': t('art.nextImage'), title: t('art.nextImage'),
          onclick: function () { if (neighbors.next) host.openArtifact(neighbors.next.kind, neighbors.next.rawId) },
        }, '›'))
      return h('div', { class: 'art-image-viewer' }, stage, controls)
    }

    /** 图片标注编辑器：Canvas 叠加层，支持画笔 / 直线 / 箭头 / 矩形 / 椭圆 / 文字 / 马赛克 / 裁剪。 */
    function editor (item: any): any {
      var tools: Array<[string, string]> = [
        ['crop', t('art.tool.crop')], ['pen', t('art.tool.pen')], ['line', t('art.tool.line')],
        ['arrow', t('art.tool.arrow')], ['rect', t('art.tool.rect')], ['ellipse', t('art.tool.ellipse')],
        ['text', t('art.tool.text')], ['mosaic', t('art.tool.mosaic')],
      ]
      var colors = ['#e11d48', '#2563eb', '#059669', '#111111', '#ffffff']
      var canvas = h('canvas', { class: 'art-image-canvas', id: 'art-image-canvas' })
      queueMicrotask(function () { mountEditor(canvas as HTMLCanvasElement, item) })
      return h('div', { class: 'art-image-editor' },
        h('div', { class: 'art-editor-tools', role: 'toolbar', 'aria-label': t('art.tools') },
          tools.map(function (tool: any) {
            return h('button', {
              class: 'btn small' + (S.editTool === tool[0] ? ' primary' : ''), type: 'button',
              'aria-pressed': S.editTool === tool[0] ? 'true' : 'false',
              onclick: function () { S.editTool = tool[0]; refreshIfVisible() },
            }, tool[1])
          }),
          h('span', { class: 'art-tool-sep' }),
          colors.map(function (color: string) {
            return h('button', {
              class: 'art-color-dot' + (S.editColor === color ? ' active' : ''), type: 'button',
              style: 'background:' + color, 'aria-label': color,
              onclick: function () { S.editColor = color; refreshIfVisible() },
            })
          }),
          h('span', { class: 'art-tool-sep' }),
          [2, 3, 5].map(function (width: number) {
            return h('button', {
              class: 'btn small' + (S.editWidth === width ? ' primary' : ''), type: 'button',
              onclick: function () { S.editWidth = width; refreshIfVisible() },
            }, String(width))
          })),
        h('div', { class: 'art-editor-stage' }, canvas),
        h('div', { class: 'art-editor-actions' },
          h('button', { class: 'btn small', type: 'button', id: 'art-editor-undo', onclick: function () { undoEdit() } }, t('art.undo')),
          h('button', { class: 'btn small', type: 'button', id: 'art-editor-redo', onclick: function () { redoEdit() } }, t('art.redo')),
          h('button', { class: 'btn small', type: 'button', id: 'art-editor-clear', onclick: function () { clearEdit() } }, t('art.clear')),
          h('span', { class: 'spacer' }),
          h('button', {
            class: 'btn small', type: 'button',
            onclick: function () { S.editingImage = false; refreshIfVisible() },
          }, t('common.cancel')),
          h('button', {
            class: 'btn small primary', type: 'button', id: 'art-editor-save',
            onclick: function () { saveEdit(item) },
          }, t('art.saveAsNew'))))
    }

    /** 编辑器的内部上下文：底图、操作列表、撤销栈；挂在闭包里，不在模块级共享。 */
    var editCtx: {
      base: HTMLImageElement
      ops: any[]
      redo: any[]
      drawing: any
      canvas: HTMLCanvasElement | null
    } = { base: null as any, ops: [], redo: [], drawing: null, canvas: null }

    function mountEditor (canvas: HTMLCanvasElement, item: any): void {
      var img = new Image()
      img.crossOrigin = 'use-credentials'
      img.onload = function () {
        if (!document.body.contains(canvas)) return
        canvas.width = img.naturalWidth || 800
        canvas.height = img.naturalHeight || 600
        editCtx.base = img
        editCtx.ops = []
        editCtx.redo = []
        editCtx.canvas = canvas
        drawEditor(canvas)
        canvas.onpointerdown = function (event: any) { editorDown(canvas, event) }
        canvas.onpointermove = function (event: any) { editorMove(canvas, event) }
        canvas.onpointerup = function (event: any) { editorUp(canvas, event) }
      }
      img.onerror = function () { toast(t('art.imageLoadFailed'), 'error') }
      img.src = imageUrlOf(item)
    }

    function drawEditor (canvas: HTMLCanvasElement): void {
      var ctx = canvas.getContext('2d')
      var base = editCtx.base
      if (!ctx || !base) return
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(base, 0, 0, canvas.width, canvas.height)
      var ops = editCtx.ops.slice()
      if (editCtx.drawing) ops.push(editCtx.drawing)
      for (var index = 0; index < ops.length; index += 1) drawOp(ctx, ops[index], canvas)
    }

    function drawOp (ctx: any, op: any, canvas: HTMLCanvasElement): void {
      if (!op) return
      if (op.tool === 'pen') {
        ctx.strokeStyle = op.color
        ctx.lineWidth = op.width
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.beginPath()
        op.points.forEach(function (point: any, index: number) {
          if (index === 0) ctx.moveTo(point.x, point.y)
          else ctx.lineTo(point.x, point.y)
        })
        ctx.stroke()
      } else if (op.tool === 'line' || op.tool === 'arrow') {
        ctx.strokeStyle = op.color
        ctx.fillStyle = op.color
        ctx.lineWidth = op.width
        ctx.beginPath()
        ctx.moveTo(op.x1, op.y1)
        ctx.lineTo(op.x2, op.y2)
        ctx.stroke()
        if (op.tool === 'arrow') {
          var angle = Math.atan2(op.y2 - op.y1, op.x2 - op.x1)
          var head = Math.max(10, op.width * 4)
          ctx.beginPath()
          ctx.moveTo(op.x2, op.y2)
          ctx.lineTo(op.x2 - head * Math.cos(angle - Math.PI / 6), op.y2 - head * Math.sin(angle - Math.PI / 6))
          ctx.lineTo(op.x2 - head * Math.cos(angle + Math.PI / 6), op.y2 - head * Math.sin(angle + Math.PI / 6))
          ctx.closePath()
          ctx.fill()
        }
      } else if (op.tool === 'rect') {
        ctx.strokeStyle = op.color
        ctx.lineWidth = op.width
        ctx.strokeRect(op.x1, op.y1, op.x2 - op.x1, op.y2 - op.y1)
      } else if (op.tool === 'ellipse') {
        ctx.strokeStyle = op.color
        ctx.lineWidth = op.width
        ctx.beginPath()
        ctx.ellipse(
          (op.x1 + op.x2) / 2, (op.y1 + op.y2) / 2,
          Math.abs(op.x2 - op.x1) / 2, Math.abs(op.y2 - op.y1) / 2,
          0, 0, Math.PI * 2,
        )
        ctx.stroke()
      } else if (op.tool === 'text') {
        ctx.fillStyle = op.color
        ctx.font = 'bold ' + Math.max(16, op.width * 6) + 'px sans-serif'
        ctx.textBaseline = 'top'
        ctx.fillText(op.text || '', op.x1, op.y1)
      } else if (op.tool === 'mosaic') {
        drawMosaic(ctx, op, canvas)
      }
    }

    /** 对矩形区域按 8px 网格做像素化；无法读取像素时跳过，不中断整次重绘。 */
    function drawMosaic (ctx: any, op: any, canvas: HTMLCanvasElement): void {
      var size = 8
      var x = Math.max(0, Math.min(op.x1, op.x2))
      var y = Math.max(0, Math.min(op.y1, op.y2))
      var w = Math.min(canvas.width, Math.max(op.x1, op.x2)) - x
      var hgt = Math.min(canvas.height, Math.max(op.y1, op.y2)) - y
      if (w <= 0 || hgt <= 0) return
      var data
      try {
        data = ctx.getImageData(x, y, w, hgt)
      } catch (error) {
        // 跨域或受保护图片无法读取像素：跳过这一块马赛克，不中断整次重绘。
        if (typeof console !== 'undefined' && console.warn) console.warn('mosaic skipped:', error)
        return
      }
      for (var by = 0; by < hgt; by += size) {
        for (var bx = 0; bx < w; bx += size) {
          var r = 0, g = 0, b = 0, count = 0
          for (var dy = 0; dy < size && by + dy < hgt; dy += 1) {
            for (var dx = 0; dx < size && bx + dx < w; dx += 1) {
              var offset = ((by + dy) * w + (bx + dx)) * 4
              r += data.data[offset]
              g += data.data[offset + 1]
              b += data.data[offset + 2]
              count += 1
            }
          }
          r = Math.round(r / count); g = Math.round(g / count); b = Math.round(b / count)
          for (var dy2 = 0; dy2 < size && by + dy2 < hgt; dy2 += 1) {
            for (var dx2 = 0; dx2 < size && bx + dx2 < w; dx2 += 1) {
              var offset2 = ((by + dy2) * w + (bx + dx2)) * 4
              data.data[offset2] = r
              data.data[offset2 + 1] = g
              data.data[offset2 + 2] = b
            }
          }
        }
      }
      ctx.putImageData(data, x, y)
    }

    function canvasPoint (canvas: HTMLCanvasElement, event: any): { x: number; y: number } {
      var rect = canvas.getBoundingClientRect()
      var scaleX = rect.width > 0 ? canvas.width / rect.width : 1
      var scaleY = rect.height > 0 ? canvas.height / rect.height : 1
      return { x: (event.clientX - rect.left) * scaleX, y: (event.clientY - rect.top) * scaleY }
    }

    function editorDown (canvas: HTMLCanvasElement, event: any): void {
      if (event && typeof event.preventDefault === 'function') event.preventDefault()
      var point = canvasPoint(canvas, event)
      var tool = S.editTool
      if (tool === 'text') {
        if (editCtx.drawing) return
        // 占位：弹窗期间忽略指针事件，直到用户确认或取消。
        editCtx.drawing = { tool: 'text', pending: true }
        var input = h('input', { type: 'text', class: 'grow-input', placeholder: t('art.textPlaceholder') })
        kit.showModal(t('art.tool.text'), h('div', { class: 'art-modal-form' }, input), [
          {
            label: t('common.ok'), kind: 'primary', onClick: function (close: () => void) {
              editCtx.drawing = null
              var value = String((input as HTMLInputElement).value || '').trim()
              if (value) {
                editCtx.ops.push({ tool: 'text', text: value, x1: point.x, y1: point.y, color: S.editColor, width: S.editWidth })
                editCtx.redo = []
                drawEditor(canvas)
              }
              close()
            },
          },
        ])
        return
      }
      editCtx.drawing = tool === 'pen'
        ? { tool: 'pen', color: S.editColor, width: S.editWidth, points: [point] }
        : { tool: tool, color: S.editColor, width: S.editWidth, x1: point.x, y1: point.y, x2: point.x, y2: point.y }
      drawEditor(canvas)
    }

    function editorMove (canvas: HTMLCanvasElement, event: any): void {
      var drawing = editCtx.drawing
      if (!drawing || drawing.pending) return
      var point = canvasPoint(canvas, event)
      if (drawing.tool === 'pen') drawing.points.push(point)
      else { drawing.x2 = point.x; drawing.y2 = point.y }
      drawEditor(canvas)
    }

    function editorUp (canvas: HTMLCanvasElement, event: any): void {
      var drawing = editCtx.drawing
      if (!drawing || drawing.pending) return
      editCtx.drawing = null
      if (drawing.tool === 'crop') {
        // 裁剪：把选区内容作为新底图，清空操作。
        var x = Math.max(0, Math.min(drawing.x1, drawing.x2))
        var y = Math.max(0, Math.min(drawing.y1, drawing.y2))
        var w = Math.min(canvas.width, Math.max(drawing.x1, drawing.x2)) - x
        var hgt = Math.min(canvas.height, Math.max(drawing.y1, drawing.y2)) - y
        if (w > 4 && hgt > 4) {
          var temp = document.createElement('canvas')
          temp.width = w
          temp.height = hgt
          var tctx = temp.getContext('2d')
          if (tctx) {
            tctx.drawImage(editCtx.base, x, y, w, hgt, 0, 0, w, hgt)
            var nextImg = new Image()
            nextImg.onload = function () {
              canvas.width = w
              canvas.height = hgt
              editCtx.base = nextImg
              editCtx.ops = []
              editCtx.redo = []
              drawEditor(canvas)
            }
            nextImg.src = temp.toDataURL('image/png')
          }
        }
        drawEditor(canvas)
        return
      }
      editCtx.ops.push(drawing)
      editCtx.redo = []
      drawEditor(canvas)
    }

    function undoEdit (): void {
      var op = editCtx.ops.pop()
      if (op && editCtx.canvas) { editCtx.redo.push(op); drawEditor(editCtx.canvas) }
    }

    function redoEdit (): void {
      var op = editCtx.redo.pop()
      if (op && editCtx.canvas) { editCtx.ops.push(op); drawEditor(editCtx.canvas) }
    }

    function clearEdit (): void {
      editCtx.ops = []
      editCtx.redo = []
      if (editCtx.canvas) drawEditor(editCtx.canvas)
    }

    /** 把底图 + 全部操作重绘到离屏画布并另存为新图片（source=annotate）。 */
    function saveEdit (item: any): void {
      var canvas = editCtx.canvas
      if (!canvas) return
      var output = document.createElement('canvas')
      output.width = canvas.width
      output.height = canvas.height
      var octx = output.getContext('2d')
      if (!octx) return
      octx.drawImage(editCtx.base, 0, 0, output.width, output.height)
      editCtx.ops.forEach(function (op: any) { drawOp(octx, op, output) })
      var baseName = String(item.title || 'image').replace(/\.[^.]+$/, '') || 'image'
      var name = baseName + '-annotated.png'
      try {
        var base64 = output.toDataURL('image/png').split(',')[1] || ''
        if (!base64) { toast(t('art.saveFailed'), 'error'); return }
        void host.atomically(function () {
          return kit.api('daily/image/save', { name: name, base64: base64, source: 'annotate' })
        }).then(function (created: any) {
          toast(t('art.savedNewImage'), 'ok')
          S.editingImage = false
          return host.loadArtifacts({ keepSelection: true }).then(function () {
            if (created && created.kind && created.rawId !== undefined) host.openArtifact(created.kind, created.rawId)
          })
        }).catch(function () { /* 已报错。 */ })
      } catch (error) {
        toast(t('art.saveFailed'), 'error')
      }
    }

    return { viewer: viewer, editor: editor, resetTransform: resetTransform }
  }

  ;(window as any).AwbotdshInsightArtifactImage = { install: install }
})()
