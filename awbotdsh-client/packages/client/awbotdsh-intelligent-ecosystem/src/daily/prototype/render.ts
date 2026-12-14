/** 原型渲染：SVG、交互 HTML、Markdown 与文字稿。全部纯 TS，不依赖 DOM。 */
import { escapeXml, escapeHtml } from '../../shared/xml.ts'
import type { PrototypeAction, PrototypeDoc, PrototypeNode, PrototypePage, TextStyle } from './types.ts'

export interface RenderAsset {
  bytes: Uint8Array
  mime: string
}

export type AssetLookup = (assetId: string) => RenderAsset | undefined

const FONT_STACK = 'system-ui, "Microsoft YaHei", "Noto Sans SC", "PingFang SC", sans-serif'

function attr(value: string | number | undefined): string {
  return value === undefined ? '' : escapeXml(String(value))
}

function dataUrl(asset: RenderAsset): string {
  return `data:${asset.mime};base64,${Buffer.from(asset.bytes).toString('base64')}`
}

function charWidth(character: string): number {
  const code = character.codePointAt(0) ?? 0
  if (code === 0x20) return 0.3
  if (code >= 0x30 && code <= 0x39) return 0.6
  if (code < 0x80) return 0.55
  return 1
}

export function wrapText(text: string, width: number, fontSize: number): string[] {
  if (!text) return []
  const limit = Math.max(1, width / Math.max(1, fontSize))
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    if (!paragraph) {
      lines.push('')
      continue
    }
    let current = ''
    let used = 0
    for (const character of Array.from(paragraph)) {
      const units = charWidth(character)
      if (used + units > limit && current) {
        lines.push(current)
        current = character
        used = units
      } else {
        current += character
        used += units
      }
    }
    lines.push(current || '')
  }
  return lines
}

function textOfNode(node: PrototypeNode): string | undefined {
  return node.text && node.text.length ? node.text : undefined
}

function textStyleOf(node: PrototypeNode): Required<Pick<TextStyle, 'fontSize' | 'lineHeight'>> & TextStyle {
  return {
    ...node.textStyle,
    fontSize: safeNumber(node.textStyle?.fontSize, 14, 1, 500),
    lineHeight: safeNumber(node.textStyle?.lineHeight, 1.35, 0.5, 10),
  }
}

const COLOR_VALUE = /^(#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?([0-9.,%s/]+)|[a-zA-Z]+)$/
const FONT_VALUE = /^[a-z0-9,'"-]{1,200}$/i

function safeColor (value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  return raw && COLOR_VALUE.test(raw) ? raw : fallback
}

function safeFont (value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  return raw && FONT_VALUE.test(raw) ? raw : FONT_STACK
}

function safeNumber (value: unknown, fallback: number, min = 0, max = 100_000): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
}

function fillOf(node: PrototypeNode): string {
  return safeColor(node.style?.fill, 'transparent')
}

function strokeOf(node: PrototypeNode): string {
  return safeColor(node.style?.stroke, 'none')
}

function strokeWidthOf(node: PrototypeNode): number {
  return safeNumber(node.style?.strokeWidth ?? (node.style?.stroke ? 1 : 0), 0, 0, 100)
}

function radiusOf(node: PrototypeNode): number {
  return safeNumber(node.style?.radius, 0, 0, 10_000)
}

function transformOf(node: PrototypeNode): string | undefined {
  const rotation = safeNumber(node.rotation, 0, -360, 360)
  return rotation ? `rotate(${rotation} ${node.x + node.w / 2} ${node.y + node.h / 2})` : undefined
}

function activeState(node: PrototypeNode): { id: string; name: string; nodes: PrototypeNode[] } | undefined {
  if (!node.states?.length) return undefined
  return node.states.find(state => state.id === node.activeStateId) ?? node.states[0]
}

function svgText(node: PrototypeNode, x: number, y: number, maxWidth: number, maxHeight: number): string {
  const text = textOfNode(node)
  if (!text) return ''
  const style = textStyleOf(node)
  const lines = wrapText(text, Math.max(1, maxWidth), style.fontSize)
  const lineHeight = style.fontSize * style.lineHeight
  const align = style.align ?? 'left'
  const vertical = style.verticalAlign ?? 'top'
  const totalHeight = lines.length * lineHeight
  let startY = y
  if (vertical === 'middle') startY = y + Math.max(0, (maxHeight - totalHeight) / 2)
  else if (vertical === 'bottom') startY = y + Math.max(0, maxHeight - totalHeight)
  const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start'
  const textX = align === 'center' ? x + maxWidth / 2 : align === 'right' ? x + maxWidth : x
  const fill = style.color ?? '#111827'
  const weight = style.fontWeight ?? 400
  const italic = style.italic ? ' font-style="italic"' : ''
  const decoration = style.underline || style.strikethrough
    ? ` text-decoration="${[style.underline ? 'underline' : '', style.strikethrough ? 'line-through' : ''].filter(Boolean).join(' ')}"`
    : ''
  const tspans = lines.map((line, index) =>
    `<tspan x="${textX.toFixed(2)}" y="${(startY + index * lineHeight + style.fontSize * 0.8).toFixed(2)}">${escapeXml(line)}</tspan>`,
  ).join('')
  return `<text font-family="${attr(style.fontFamily ?? FONT_STACK)}" font-size="${style.fontSize.toFixed(2)}" font-weight="${weight}" fill="${attr(fill)}" text-anchor="${anchor}"${italic}${decoration}>${tspans}</text>`
}

function svgNode(node: PrototypeNode, assets: AssetLookup, depth = 0): string {
  if (node.hidden || depth > 40) return ''
  const transform = transformOf(node)
  const opacity = node.opacity === undefined ? '' : ` opacity="${node.opacity.toFixed(3)}"`
  const groupOpen = transform || opacity ? `<g${transform ? ` transform="${transform}"` : ''}${opacity}>` : ''
  const groupClose = groupOpen ? '</g>' : ''
  const parts: string[] = []
  const x = node.x, y = node.y, w = node.w, h = node.h
  const stroke = strokeOf(node), strokeWidth = strokeWidthOf(node)
  if (node.type === 'group') {
    parts.push(`<g transform="translate(${x} ${y})">${(node.children ?? []).map(child => svgNode(child, assets, depth + 1)).join('')}</g>`)
  } else if (node.type === 'panel') {
    const state = activeState(node)
    const clipId = `clip-${node.id.replace(/[^a-zA-Z0-9_-]/gu, '')}`
    const defs = node.clip ? `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${w}" height="${h}"/></clipPath></defs>` : ''
    const clip = node.clip ? ` clip-path="url(#${clipId})"` : ''
    parts.push(`${defs}<g transform="translate(${x} ${y})"${clip}>${(state?.nodes ?? []).map(child => svgNode(child, assets, depth + 1)).join('')}</g>`)
  } else if (node.type === 'line') {
    parts.push(`<line x1="${node.x1 ?? x}" y1="${node.y1 ?? y}" x2="${node.x2 ?? x + w}" y2="${node.y2 ?? y + h}" stroke="${attr(stroke === 'none' ? '#111827' : stroke)}" stroke-width="${strokeWidth || 1}"/>`)
    parts.push(svgText(node, x + 4, y + 2, w - 8, h - 4))
  } else if (node.type === 'image') {
    const asset = node.assetId ? assets(node.assetId) : undefined
    if (asset) {
      const fit = node.fit ?? 'fill'
      parts.push(`<image href="${dataUrl(asset)}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="${fit === 'contain' ? 'xMidYMid meet' : fit === 'cover' ? 'xMidYMid slice' : 'none'}"/>`)
    } else {
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#F3F4F6" stroke="#D1D5DB"/>`)
      parts.push(svgText({ ...node, text: node.name ?? '图片缺失', textStyle: { color: '#6B7280', fontSize: 12 } }, x + 4, y + 4, w - 8, h - 8))
    }
  } else if (node.type === 'input') {
    if (node.inputType === 'checkbox' || node.inputType === 'radio') {
      const size = Math.min(18, h - 4)
      if (node.inputType === 'radio') parts.push(`<circle cx="${x + 6 + size / 2}" cy="${y + h / 2}" r="${size / 2}" fill="${node.checked ? '#2563EB' : '#FFFFFF'}" stroke="#6B7280"/>`)
      else parts.push(`<rect x="${x + 6}" y="${y + (h - size) / 2}" width="${size}" height="${size}" rx="2" fill="${node.checked ? '#2563EB' : '#FFFFFF'}" stroke="#6B7280"/>`)
      parts.push(svgText({ ...node, text: node.text ?? node.value ?? '', textStyle: { ...node.textStyle, align: 'left' } }, x + 6 + size + 6, y + 2, w - size - 16, h - 4))
    } else {
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radiusOf(node)}" fill="${attr(fillOf(node) === 'transparent' ? '#FFFFFF' : fillOf(node))}" stroke="${attr(stroke === 'none' ? '#D1D5DB' : stroke)}" stroke-width="${strokeWidth || 1}"/>`)
      const text = node.value ?? node.placeholder ?? ''
      if (text) {
        parts.push(svgText({ ...node, text, textStyle: { ...node.textStyle, color: node.value ? (node.textStyle?.color ?? '#111827') : '#9CA3AF', verticalAlign: 'middle' } }, x + 6, y, w - 12, h))
      }
    }
  } else if (node.type === 'table') {
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fillOf(node) === 'transparent' ? '#FFFFFF' : fillOf(node)}" stroke="${attr(stroke === 'none' ? '#D1D5DB' : stroke)}" stroke-width="${strokeWidth || 1}"/>`)
    const rows = node.rows ?? []
    const rowHeight = rows.length ? h / rows.length : h
    rows.forEach((row, rowIndex) => {
      const colWidth = row.length ? w / row.length : w
      row.forEach((cell, colIndex) => {
        const cx = x + colIndex * colWidth
        const cy = y + rowIndex * rowHeight
        if (rowIndex > 0) parts.push(`<line x1="${x}" y1="${cy}" x2="${x + w}" y2="${cy}" stroke="#E5E7EB"/>`)
        if (colIndex > 0) parts.push(`<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy + rowHeight}" stroke="#E5E7EB"/>`)
        if (cell.text) {
          const textNode = { ...node, text: cell.text, textStyle: { ...node.textStyle, fontSize: node.textStyle?.fontSize ?? 12 } }
          parts.push(svgText(textNode, cx + 4, cy + 2, colWidth - 8, rowHeight - 4))
        }
      })
    })
  } else if (node.type === 'frame' || node.type === 'hotspot') {
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radiusOf(node)}" fill="${attr(node.type === 'hotspot' ? 'transparent' : fillOf(node) === 'transparent' ? '#F8FAFC' : fillOf(node))}" stroke="${attr(stroke === 'none' ? '#94A3B8' : stroke)}" stroke-width="${strokeWidth || 1}"${node.type === 'frame' ? ' stroke-dasharray="6 4"' : ''}/>`)
    parts.push(svgText({ ...node, text: node.text ?? (node.type === 'frame' ? node.name ?? '内嵌框架' : '') }, x + 6, y + 4, w - 12, h - 8))
  } else {
    const fill = fillOf(node)
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radiusOf(node)}" fill="${attr(fill)}" stroke="${attr(stroke === 'none' ? 'none' : stroke)}" stroke-width="${strokeWidth}"/>`)
    parts.push(svgText(node, x + 4, y + 4, w - 8, h - 8))
  }
  return `${groupOpen}${parts.join('')}${groupClose}`
}

export function renderSvg(doc: PrototypeDoc, page: PrototypePage, assets: AssetLookup): string {
  const background = page.background ?? doc.canvas.background
  const nodes = page.nodes.map(node => svgNode(node, assets)).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width}" height="${page.height}" viewBox="0 0 ${page.width} ${page.height}"><rect width="100%" height="100%" fill="${attr(background)}"/>${nodes}</svg>`
}

function cssText(node: PrototypeNode): string {
  const style = node.textStyle ?? {}
  const parts = [
    `font-size:${safeNumber(style.fontSize ?? 14, 14, 1, 500)}px`,
    `line-height:${safeNumber(style.lineHeight ?? 1.35, 1.35, 0.5, 10)}`,
    `color:${safeColor(style.color, '#111827')}`,
    `font-family:${safeFont(style.fontFamily)}`,
    `font-weight:${safeNumber(style.fontWeight ?? 400, 400, 100, 900)}`,
    `font-style:${style.italic ? 'italic' : 'normal'}`,
    `text-align:${style.align === 'center' || style.align === 'right' || style.align === 'justify' ? style.align : 'left'}`,
    `justify-content:${style.align === 'center' ? 'center' : style.align === 'right' ? 'flex-end' : 'flex-start'}`,
    `align-items:${style.verticalAlign === 'middle' ? 'center' : style.verticalAlign === 'bottom' ? 'flex-end' : 'flex-start'}`,
    'white-space:pre-wrap',
    'overflow:hidden',
    'width:100%',
    'height:100%',
    'display:flex',
    'padding:4px',
    'box-sizing:border-box',
    `text-decoration:${[style.underline ? 'underline' : '', style.strikethrough ? 'line-through' : ''].filter(Boolean).join(' ') || 'none'}`,
  ]
  return parts.join(';')
}

function htmlBox(node: PrototypeNode): string {
  const style = node.style ?? {}
  return [
    'position:absolute',
    `left:${safeNumber(node.x, 0, -1_000_000, 1_000_000)}px`,
    `top:${safeNumber(node.y, 0, -1_000_000, 1_000_000)}px`,
    `width:${safeNumber(node.w, 0, 0, 100_000)}px`,
    `height:${safeNumber(node.h, 0, 0, 100_000)}px`,
    `background:${safeColor(style.fill, 'transparent')}`,
    `border:${style.stroke ? `${safeNumber(style.strokeWidth ?? 1, 1, 0, 100)}px solid ${safeColor(style.stroke, 'none')}` : 'none'}`,
    `border-radius:${safeNumber(style.radius, 0, 0, 10_000)}px`,
    ...(node.rotation ? [`transform:rotate(${safeNumber(node.rotation, 0, -360, 360)}deg)`, 'transform-origin:center'] : []),
    ...(node.opacity !== undefined ? [`opacity:${safeNumber(node.opacity, 1, 0, 1)}`] : []),
    'box-sizing:border-box',
    'overflow:hidden',
  ].join(';')
}

function htmlText(node: PrototypeNode, text: string | undefined): string {
  if (!text) return ''
  return `<div class="txt" style="${cssText(node)}">${escapeHtml(text)}</div>`
}

function htmlInput(node: PrototypeNode): string {
  const base = 'width:100%;height:100%;box-sizing:border-box;font:inherit;color:inherit;background:#fff;border:1px solid #D1D5DB;border-radius:4px;padding:4px 6px;pointer-events:none'
  if (node.inputType === 'checkbox' || node.inputType === 'radio') {
    const checked = node.checked ? ' checked' : ''
    const type = node.inputType
    const label = node.value ?? node.text ?? ''
    return `<label style="${cssText({ ...node, textStyle: { ...node.textStyle, fontSize: node.textStyle?.fontSize ?? 13, align: 'left', verticalAlign: 'middle' } })}"><input type="${type}"${checked} disabled style="pointer-events:none;margin-right:6px"/>${escapeHtml(label)}</label>`
  }
  if (node.inputType === 'select') {
    const options = (node.options ?? []).map(option => `<option${option.selected ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join('')
    return `<select disabled style="${base}">${options}</select>`
  }
  if (node.inputType === 'textarea') {
    return `<textarea readonly style="${base};resize:none">${escapeHtml(node.value ?? '')}</textarea>`
  }
  const value = node.value ?? ''
  return `<input readonly value="${attr(value)}" placeholder="${attr(node.placeholder ?? '')}" style="${base}"/>`
}

function htmlNode(node: PrototypeNode, assets: AssetLookup, depth = 0): string {
  if (node.hidden || depth > 40) return ''
  const data = ` data-node-id="${attr(node.id)}"`
  const style = htmlBox(node)
  if (node.type === 'panel') {
    const states = (node.states ?? []).map((state) => {
      const active = state.id === (node.activeStateId ?? node.states?.[0]?.id)
      const children = state.nodes.map(child => htmlNode(child, assets, depth + 1)).join('')
      return `<div data-panel-state="${attr(state.id)}" style="position:absolute;left:0;top:0;right:0;bottom:0;${active ? '' : 'display:none'}">${children}</div>`
    }).join('')
    return `<div${data} data-panel-id="${attr(node.id)}" style="${style}">${states}</div>`
  }
  if (node.type === 'group') {
    return `<div${data} style="${style}">${(node.children ?? []).map(child => htmlNode(child, assets, depth + 1)).join('')}</div>`
  }
  if (node.type === 'image') {
    const asset = node.assetId ? assets(node.assetId) : undefined
    if (!asset) {
      return `<div${data} style="${style};background:#F3F4F6"><div class="txt" style="${cssText({ ...node, text: '图片缺失', textStyle: { color: '#6B7280', fontSize: 12 } })}">图片缺失</div></div>`
    }
    const fit = node.fit ?? 'fill'
    return `<div${data} style="${style}"><img src="${dataUrl(asset)}" alt="" style="width:100%;height:100%;object-fit:${fit};display:block"/></div>`
  }
  if (node.type === 'input') {
    return `<div${data} style="${style}">${htmlInput(node)}</div>`
  }
  if (node.type === 'line') {
    const x1 = node.x1 ?? node.x, y1 = node.y1 ?? node.y
    const x2 = node.x2 ?? node.x + node.w, y2 = node.y2 ?? node.y + node.h
    const left = Math.min(x1, x2), top = Math.min(y1, y2)
    const width = Math.max(1, Math.abs(x2 - x1)), height = Math.max(1, Math.abs(y2 - y1))
    const line = `<svg width="${width}" height="${height}" style="position:absolute;left:${left}px;top:${top}px;overflow:visible"><line x1="${x1 - left}" y1="${y1 - top}" x2="${x2 - left}" y2="${y2 - top}" stroke="${attr(node.style?.stroke ?? '#111827')}" stroke-width="${node.style?.strokeWidth ?? 1}"/></svg>`
    return `<div${data} style="position:absolute;left:0;top:0;width:0;height:0">${line}</div>`
  }
  if (node.type === 'table') {
    const rows = (node.rows ?? []).map(row => `<tr>${row.map(cell => `<td style="border:1px solid #E5E7EB;padding:4px;font-size:${node.textStyle?.fontSize ?? 12}px">${escapeHtml(cell.text ?? '')}</td>`).join('')}</tr>`).join('')
    return `<div${data} style="${style}"><table style="border-collapse:collapse;width:100%;height:100%">${rows}</table></div>`
  }
  if (node.type === 'frame' || node.type === 'hotspot') {
    return `<div${data} style="${style};${node.type === 'frame' ? 'border-style:dashed;background:#F8FAFC;' : 'background:transparent;'}">${htmlText(node, node.text ?? (node.type === 'frame' ? node.name ?? '内嵌框架' : undefined))}</div>`
  }
  return `<div${data} style="${style}">${htmlText(node, node.text)}</div>`
}

function collectActions(doc: PrototypeDoc): { pages: Record<string, PrototypeAction[]>; nodes: Record<string, PrototypeAction[]> } {
  const pages: Record<string, PrototypeAction[]> = {}
  const nodes: Record<string, PrototypeAction[]> = {}
  const flatten = (interactions: PrototypeNode['interactions']  ): PrototypeAction[] =>
    (interactions ?? []).flatMap(interaction => interaction.cases.flatMap(entry => entry.actions))
  const walk = (list: PrototypeNode[]): void => {
    for (const node of list) {
      const actions = flatten(node.interactions)
      if (actions.length) nodes[node.id] = actions
      if (node.children) walk(node.children)
      for (const state of node.states ?? []) walk(state.nodes)
    }
  }
  for (const page of doc.pages) {
    const actions = flatten(page.interactions)
    if (actions.length) pages[page.id] = actions
    walk(page.nodes)
  }
  return { pages, nodes }
}

export interface HtmlOptions {
  pageId?: string
  title?: string
}

export function renderHtml(doc: PrototypeDoc, assets: AssetLookup, options: HtmlOptions = {}): string {
  const initial = options.pageId && doc.pages.some(page => page.id === options.pageId) ? options.pageId : doc.pages[0]?.id
  const tabs = doc.pages.map(page => `<button data-page-target="${attr(page.id)}"${page.id === initial ? ' class="active"' : ''}>${escapeHtml(page.name)}</button>`).join('')
  const sections = doc.pages.map((page) => {
    const active = page.id === initial
    return `<section class="proto-page" data-page-id="${attr(page.id)}" style="width:${safeNumber(page.width, 0, 0, 100_000)}px;height:${safeNumber(page.height, 0, 0, 100_000)}px;background:${attr(page.background ?? doc.canvas.background)};${active ? '' : 'display:none'}">${page.nodes.map(node => htmlNode(node, assets)).join('')}</section>`
  }).join('')
  const actions = JSON.stringify(collectActions(doc)).replace(/</gu, '\\u003c')
  const title = escapeHtml(options.title ?? doc.title)
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${title}</title>
<style>
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#E5E7EB;font-family:${FONT_STACK}}
#proto-bar{position:sticky;top:0;z-index:20;display:flex;gap:6px;padding:8px 12px;background:#111827;color:#F9FAFB;overflow:auto}
#proto-bar button{border:0;border-radius:6px;padding:6px 12px;background:#374151;color:#F9FAFB;cursor:pointer;font-size:13px}
#proto-bar button.active{background:#2563EB}
#proto-stage{min-height:100vh;padding:16px;display:flex;justify-content:center}
.proto-page{position:relative;overflow:hidden;flex:none;box-shadow:0 8px 30px rgba(15,23,42,.18)}
.proto-page .txt{overflow:hidden}
[hidden]{display:none!important}
</style></head>
<body>
<div id="proto-bar">${tabs}</div>
<div id="proto-stage">${sections}</div>
<script>window.__PROTO_ACTIONS__=${actions};</script>
<script>
(function(){
  var data = window.__PROTO_ACTIONS__ || {pages:{},nodes:{}};
  function pageEl(id){return document.querySelector('.proto-page[data-page-id="'+id+'"]')}
  function showPage(id){
    if(!pageEl(id)) return;
    document.querySelectorAll('.proto-page').forEach(function(el){el.style.display = el.getAttribute('data-page-id')===id ? '' : 'none'});
    document.querySelectorAll('#proto-bar button').forEach(function(btn){btn.classList.toggle('active', btn.getAttribute('data-page-target')===id)});
    var list = data.pages[id] || []; run(list);
  }
  function nodeEl(id){return document.querySelector('[data-node-id="'+id+'"]')}
  function run(list){
    (list||[]).forEach(function(action){
      if(!action) return;
      if(action.type==='navigate' && action.pageId){ showPage(action.pageId); return; }
      if(action.type==='openLink' && action.url){ if(action.target==='_blank') window.open(action.url,'_blank','noopener'); else window.location.href=action.url; return; }
      if(action.type==='show' || action.type==='hide' || action.type==='toggle'){
        (action.targetIds||[]).forEach(function(id){var el=nodeEl(id); if(!el) return; if(action.type==='show') el.hidden=false; else if(action.type==='hide') el.hidden=true; else el.hidden=!el.hidden;});
        return;
      }
      if(action.type==='setPanelState'){
        var panel=document.querySelector('[data-panel-id="'+action.panelId+'"]'); if(!panel) return;
        var states=Array.prototype.slice.call(panel.querySelectorAll(':scope > [data-panel-state]')); if(!states.length) return;
        var target=states.find(function(el){return el.getAttribute('data-panel-state')===action.stateId});
        if(!target && action.stateId==='next'){var i=states.findIndex(function(el){return !el.hidden}); target=states[(i+1)%states.length];}
        if(!target && action.stateId==='prev'){var j=states.findIndex(function(el){return !el.hidden}); target=states[(j-1+states.length)%states.length];}
        if(!target && action.stateId==='last') target=states[states.length-1];
        if(!target && (action.stateId==='first' || action.stateId==='')) target=states[0];
        if(target){ states.forEach(function(el){el.hidden = el!==target}); }
      }
    });
  }
  document.addEventListener('click', function(event){
    var tab = event.target.closest && event.target.closest('[data-page-target]');
    if(tab){ showPage(tab.getAttribute('data-page-target')); return; }
    var node = event.target.closest && event.target.closest('[data-node-id]');
    if(!node) return;
    var list = data.nodes[node.getAttribute('data-node-id')] || [];
    if(list.length){ event.preventDefault(); run(list); }
  });
  var initial = ${JSON.stringify(initial ?? null)};
  if(initial) showPage(initial);
})();
</script></body></html>`
}

export interface MarkdownOptions {
  includeNotes?: boolean
  includeInteractions?: boolean
  includePositions?: boolean
}

function cell(value: string | undefined): string {
  return (value ?? '').replace(/\|/gu, '\\|').replace(/\r?\n/gu, '<br/>').slice(0, 4_000)
}

function actionText(action: PrototypeAction, pageNames: Map<string, string>): string {
  if (action.type === 'navigate') return `跳转页面 ${pageNames.get(action.pageId ?? '') ?? action.pageId ?? '?'}`
  if (action.type === 'openLink') return `打开链接 ${action.url ?? ''}${action.target === '_blank' ? '（新窗口）' : ''}`
  if (action.type === 'show') return `显示 ${(action.targetIds ?? []).join('、')}`
  if (action.type === 'hide') return `隐藏 ${(action.targetIds ?? []).join('、')}`
  if (action.type === 'toggle') return `切换显示 ${(action.targetIds ?? []).join('、')}`
  if (action.type === 'setPanelState') return `设置面板 ${action.panelId ?? ''} 状态 ${action.stateId ?? ''}`
  if (action.type === 'setText') return `设置文本 ${action.targetId ?? ''}`
  return `未支持动作${action.nativeType ? `（${action.nativeType}）` : ''}${action.detail ? `：${action.detail}` : ''}`
}

function interactionLines(node: PrototypeNode, pageNames: Map<string, string>): string[] {
  const lines: string[] = []
  for (const interaction of node.interactions ?? []) {
    for (const entry of interaction.cases) {
      const actions = entry.actions.map(action => actionText(action, pageNames)).join('；')
      lines.push(`- ${node.name || node.id}：${interaction.event} → ${actions}${entry.condition ? '（有条件）' : ''}`)
    }
  }
  return lines
}

export function renderMarkdown(doc: PrototypeDoc, options: MarkdownOptions = {}): string {
  const pageNames = new Map(doc.pages.map(page => [page.id, page.name]))
  const lines: string[] = [`# ${doc.title}`, '']
  const source = doc.source
  if (source) {
    const version = source.axureVersion ? ` · Axure RP ${source.axureVersion}` : ''
    lines.push(`> 来源：${source.fileName ?? '新建'}${version}${source.sha256 ? ` · ${source.sha256.slice(0, 12)}` : ''}`)
  }
  const report = doc.importReport
  if (report) {
    lines.push(`> 导入：${report.createdAt} · 页面 ${report.counts.pages} · 控件 ${report.counts.widgets} · 交互 ${report.counts.interactions}`)
  }
  lines.push('', '## 站点地图')
  for (const page of doc.pages) {
    lines.push(`- ${(page.folder ?? []).map(item => `${item} / `).join('')}${page.name}`)
  }
  for (const page of doc.pages) {
    lines.push('', `## 页面：${page.name}`)
    if (options.includeNotes !== false && page.notes) lines.push('', '### 说明', '', page.notes)
    lines.push('', '### 控件')
    lines.push(options.includePositions === false
      ? '| 层级 | ID | 名称 | 类型 | 文本 | 备注 |'
      : '| 层级 | ID | 名称 | 类型 | 位置/尺寸 | 文本 | 备注 |')
    lines.push(options.includePositions === false ? '|---|---|---|---|---|---|' : '|---|---|---|---|---|---|---|')
    const walk = (nodes: PrototypeNode[], depth: number): void => {
      for (const node of nodes) {
        const name = node.name ?? ''
        const position = `${Math.round(node.x)},${Math.round(node.y)} · ${Math.round(node.w)}×${Math.round(node.h)}`
        lines.push(options.includePositions === false
          ? `| ${'·'.repeat(depth)}${depth ? ' ' : ''} | ${cell(node.id)} | ${cell(name)} | ${cell(node.type)} | ${cell(node.text)} | ${cell(node.note)} |`
          : `| ${'·'.repeat(depth)}${depth ? ' ' : ''} | ${cell(node.id)} | ${cell(name)} | ${cell(node.type)} | ${cell(position)} | ${cell(node.text)} | ${cell(node.note)} |`)
        if (node.children) walk(node.children, depth + 1)
        for (const state of node.states ?? []) walk(state.nodes, depth + 1)
      }
    }
    walk(page.nodes, 0)
    if (options.includeInteractions !== false) {
      const interactions: string[] = []
      for (const interaction of page.interactions ?? []) {
        for (const entry of interaction.cases) interactions.push(`- 页面：${interaction.event} → ${entry.actions.map(action => actionText(action, pageNames)).join('；')}`)
      }
      const walkInteractions = (nodes: PrototypeNode[]): void => {
        for (const node of nodes) {
          interactions.push(...interactionLines(node, pageNames))
          if (node.children) walkInteractions(node.children)
          for (const state of node.states ?? []) walkInteractions(state.nodes)
        }
      }
      walkInteractions(page.nodes)
      if (interactions.length) lines.push('', '### 交互', '', ...interactions)
    }
    const panels: string[] = []
    const walkPanels = (nodes: PrototypeNode[]): void => {
      for (const node of nodes) {
        if (node.type === 'panel' && node.states?.length) panels.push(`- ${node.name || node.id}：${node.states.map(state => state.name).join(' / ')}`)
        if (node.children) walkPanels(node.children)
        for (const state of node.states ?? []) walkPanels(state.nodes)
      }
    }
    walkPanels(page.nodes)
    if (panels.length) lines.push('', '### 面板状态', '', ...panels)
  }
  if (doc.variables?.length) {
    lines.push('', '## 全局变量', '', '| 名称 | 初值 |', '|---|---|')
    for (const variable of doc.variables) lines.push(`| ${cell(variable.name)} | ${cell(variable.value)} |`)
  }
  if (doc.importReport?.unsupported.length) {
    lines.push('', '## 导入限制', '')
    const grouped = new Map<string, string[]>()
    for (const item of doc.importReport.unsupported) {
      const key = item.kind
      const detail = `${item.page ? `${item.page}：` : ''}${item.detail ?? ''}`
      const list = grouped.get(key)
      if (list) list.push(detail)
      else grouped.set(key, [detail])
    }
    for (const [kind, details] of grouped) {
      lines.push(`- ${kind}（${details.length}）`)
      for (const detail of details.slice(0, 20)) lines.push(`  - ${detail}`)
      if (details.length > 20) lines.push(`  - 另有 ${details.length - 20} 条`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

export function renderTextSheet(doc: PrototypeDoc): string {
  const lines = ['| nodeId | 页面 | 名称 | 类型 | 文本 | 备注 |', '|---|---|---|---|---|---|']
  for (const page of doc.pages) {
    const walk = (nodes: PrototypeNode[]): void => {
      for (const node of nodes) {
        lines.push(`| ${cell(node.id)} | ${cell(page.name)} | ${cell(node.name)} | ${cell(node.type)} | ${cell(node.text)} | ${cell(node.note)} |`)
        if (node.children) walk(node.children)
        for (const state of node.states ?? []) walk(state.nodes)
      }
    }
    walk(page.nodes)
  }
  return lines.join('\n') + '\n'
}

