/**
 * 剪映专业版 5.9 风格属性面板控件的 HTML 拼装层（纯字符串拼接，不碰 DOM 与状态）。
 *
 * 由 editor.js 调用：
 *   window.JianyingInspector.audioControlsHtml(ctx)
 *   window.JianyingInspector.videoControlsHtml(ctx)
 *   window.JianyingInspector.textControlsHtml(ctx)
 * ctx = { clip, doc, fps, t(key, params), sliderRow(options), toggleRow(options) }。
 * 交互一律输出 data-act="editor:*" 交给 editor.js 的 ACTIONS 分派。
 * 写法定格在 ES5（var / function），不依赖任何外部库。
 */
(function () {
  'use strict'

  /**
   * 兜底文案：ctx.t 返回空串或 key 本身时使用（主代理会把同样的 key 合并进 editor.js 的 locale 字典）。
   * key 与 editor.js 的 locale 字典一致，形如 'editor.inspEq'。
   */
  var FALLBACK_TEXT = {
    'editor.inspBasic': '基础',
    'editor.inspVolume': '音量',
    'editor.inspFadeIn': '淡入时长',
    'editor.inspFadeOut': '淡出时长',
    'editor.inspFadeInCurve': '淡入曲线',
    'editor.inspFadeOutCurve': '淡出曲线',
    'editor.fadeCurveLinear': '线性',
    'editor.fadeCurveEaseIn': '渐入',
    'editor.fadeCurveEaseOut': '渐出',
    'editor.fadeCurveSmooth': '平滑',
    'editor.inspLoudness': '响度统一',
    'editor.inspLoudnessHint': '开启后可统一所单选或多选的原片段响度',
    'editor.inspVoiceBeautify': '人声美化',
    'editor.inspVoiceBeautifyHint': '美化人声的音色与清晰度',
    'editor.inspVoiceBeautifyLevel': '美化强度',
    'editor.inspAudioTranslate': '音频翻译',
    'editor.inspEq': '均衡器',
    'editor.eqPresetClearerVoice': '清晰人声',
    'editor.eqPresetBackgroundMusic': '背景音乐',
    'editor.eqPresetPhoneCall': '电话音',
    'editor.eqPresetFuller': '更饱满',
    'editor.eqPresetCrisper': '更清脆',
    'editor.inspEqBass': '低频',
    'editor.inspEqMid': '中频',
    'editor.inspEqTreble': '高频',
    'editor.inspEqCutRumble': '降低低频噪音(80Hz)',
    'editor.inspPositionSize': '位置大小',
    'editor.inspScale': '缩放',
    'editor.inspUniformScale': '等比缩放',
    'editor.inspPosition': '位置',
    'editor.inspRotation': '旋转',
    'editor.inspRotate90': '顺时针旋转 90°',
    'editor.alignLeft': '左对齐',
    'editor.alignCenterX': '水平居中',
    'editor.alignRight': '右对齐',
    'editor.alignTop': '顶部对齐',
    'editor.alignCenterY': '垂直居中',
    'editor.alignBottom': '底部对齐',
    'editor.inspMix': '混合',
    'editor.inspOpacity': '不透明度',
    'editor.inspBlendMode': '混合模式',
    'editor.blendNormal': '正常',
    'editor.blendMultiply': '正片叠底',
    'editor.blendScreen': '滤色',
    'editor.blendOverlay': '叠加',
    'editor.blendDarken': '变暗',
    'editor.blendLighten': '变亮',
    'editor.blendColorDodge': '颜色减淡',
    'editor.blendColorBurn': '颜色加深',
    'editor.blendHardLight': '强光',
    'editor.blendSoftLight': '柔光',
    'editor.blendDifference': '差值',
    'editor.blendExclusion': '排除',
    'editor.blendHue': '色相',
    'editor.blendSaturation': '饱和度',
    'editor.blendColor': '颜色',
    'editor.blendLuminosity': '明度',
    'editor.blendPlusDarker': '加深',
    'editor.blendPlusLighter': '提亮',
    'editor.inspStabilize': '视频防抖',
    'editor.inspAdjust': '调节',
    'editor.inspExposure': '曝光',
    'editor.inspContrast': '对比度',
    'editor.inspSaturation': '饱和度',
    'editor.inspTemperature': '色温',
    'editor.inspTint': '色调',
    'editor.reset': '重置',
    'editor.toolKeyframe': '添加关键帧',
    'editor.inspTextContent': '文本内容',
    'editor.textPrompt': '输入文字',
    'editor.inspFontSize': '字号',
    'editor.inspBold': '加粗',
    'editor.inspTextColor': '颜色',
    'editor.inspOutlineColor': '描边颜色',
    'editor.inspOutlineWidth': '描边宽度',
    'editor.fieldStart': '开始',
    'editor.fieldDuration': '时长',
    'editor.fieldVolume': '音量'
  }

  /** 淡入淡出曲线：值与文案 key（顺序即下拉顺序）。 */
  var FADE_CURVES = [
    ['linear', 'fadeCurveLinear'],
    ['easeIn', 'fadeCurveEaseIn'],
    ['easeOut', 'fadeCurveEaseOut'],
    ['smooth', 'fadeCurveSmooth']
  ]

  /** 均衡器预设：名称与文案 key（参照 Editroom 的 5 个预设）。 */
  var EQ_PRESETS = [
    ['clearerVoice', 'eqPresetClearerVoice'],
    ['backgroundMusic', 'eqPresetBackgroundMusic'],
    ['phoneCall', 'eqPresetPhoneCall'],
    ['fuller', 'eqPresetFuller'],
    ['crisper', 'eqPresetCrisper']
  ]

  /** 18 种混合模式：值、中文文案 key、英文名（英文名用于 data 属性/提示）。 */
  var BLEND_MODES = [
    ['normal', 'blendNormal'],
    ['multiply', 'blendMultiply'],
    ['screen', 'blendScreen'],
    ['overlay', 'blendOverlay'],
    ['darken', 'blendDarken'],
    ['lighten', 'blendLighten'],
    ['colorDodge', 'blendColorDodge'],
    ['colorBurn', 'blendColorBurn'],
    ['hardLight', 'blendHardLight'],
    ['softLight', 'blendSoftLight'],
    ['difference', 'blendDifference'],
    ['exclusion', 'blendExclusion'],
    ['hue', 'blendHue'],
    ['saturation', 'blendSaturation'],
    ['color', 'blendColor'],
    ['luminosity', 'blendLuminosity'],
    ['plusDarker', 'blendPlusDarker'],
    ['plusLighter', 'blendPlusLighter']
  ]

  /** 对齐按钮：方向与文案 key（图标见 alignIcon）。 */
  var ALIGN_ITEMS = [
    ['left', 'alignLeft'],
    ['centerX', 'alignCenterX'],
    ['right', 'alignRight'],
    ['top', 'alignTop'],
    ['centerY', 'alignCenterY'],
    ['bottom', 'alignBottom']
  ]

  /**
   * 取文案：优先 ctx.t(key)；返回空串或 key 本身时退回 FALLBACK_TEXT。
   * @param ctx - 面板上下文（含 t 函数）。
   * @param key - 不带 editor. 前缀的 locale key（如 inspEq）。
   * @returns 文案字符串。
   */
  function t(ctx, key) {
    var full = key.indexOf('editor.') === 0 ? key : 'editor.' + key
    var value = ctx && typeof ctx.t === 'function' ? ctx.t(key) : ''
    // 未命中文案时 DP.t 会返回 key 本身：可能是裸 key（inspEq）也可能是带前缀的 key（editor.inspEq）。
    if (value === undefined || value === null || value === '' || value === key || value === full) {
      if (FALLBACK_TEXT[full] !== undefined) return FALLBACK_TEXT[full]
      if (FALLBACK_TEXT[key] !== undefined) return FALLBACK_TEXT[key]
      return value === undefined || value === null || value === '' ? key : value
    }
    return String(value)
  }

  /**
   * HTML 转义（& < > " '），与面板 core.js 的 DP.esc 一致。
   * @param value - 任意值；null/undefined 当空串。
   * @returns 转义后的字符串。
   */
  function esc(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  }

  /**
   * 读片段字段，缺省（undefined / null）用 fallback。
   * @param clip - 片段对象。
   * @param key - 字段名。
   * @param fallback - 缺省值。
   * @returns 字段值。
   */
  function field(clip, key, fallback) {
    return clip && clip[key] !== undefined && clip[key] !== null ? clip[key] : fallback
  }

  /** 分隔线。 */
  function divider() {
    return '<div class="jy-ed-divider"></div>'
  }

  /**
   * 分节标题行。
   * @param title - 已转义或原文标题（内部会转义）。
   * @param tools - 右侧工具区 HTML（按钮等）。
   * @param expand - 标题后的展开符号（'' 表示不显示）。
   * @returns HTML 字符串。
   */
  function sectionHead(title, tools, expand) {
    return '<div class="jy-ed-section-head">' +
      '<span class="jy-ed-section-title">' + esc(title) + (expand ? '<span class="jy-ed-expand">' + expand + '</span>' : '') + '</span>' +
      (tools ? '<span class="jy-ed-section-tools">' + tools + '</span>' : '') +
      '</div>'
  }

  /**
   * 分节标题里的迷你按钮（重置 / 关键帧）。
   * @param act - data-act 动作名（不含 editor: 前缀）。
   * @param fieldName - data-field 字段名（可为空）。
   * @param id - 片段 id。
   * @param title - 悬停提示。
   * @param content - 按钮内容（文字或 SVG）。
   * @returns HTML 字符串。
   */
  function miniButton(act, fieldName, id, title, content) {
    return '<button type="button" class="jy-ed-miniicon" data-act="editor:' + esc(act) + '"' +
      (fieldName ? ' data-field="' + esc(fieldName) + '"' : '') +
      ' data-id="' + esc(id) + '" title="' + esc(title) + '">' + content + '</button>'
  }

  /**
   * 对齐按钮图标：六种对齐方向的内联 SVG（颜色继承 currentColor）。
   * @param kind - left / centerX / right / top / centerY / bottom。
   * @returns SVG 字符串。
   */
  function alignIcon(kind) {
    var icons = {
      left: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 5v14M7 8h10M7 12h6M7 16h12"/></svg>',
      centerX: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M6 8h12M8 12h8M5 16h14"/></svg>',
      right: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M20 5v14M7 8h10M11 12h6M5 16h12"/></svg>',
      top: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 4h14M8 7v10M12 7v6M16 7v12"/></svg>',
      centerY: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M8 6v12M12 8v8M16 5v14"/></svg>',
      bottom: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 20h14M8 7v10M12 11v6M16 5v12"/></svg>'
    }
    return icons[kind] || ''
  }

  /**
   * 淡入 / 淡出曲线下拉行。
   * @param ctx - 面板上下文。
   * @param clip - 片段。
   * @param key - 'fadeInCurve' 或 'fadeOutCurve'。
   * @param labelKey - 行标签的 locale key。
   * @returns HTML 字符串。
   */
  function curveRow(ctx, clip, key, labelKey) {
    var id = clip.id
    var raw = field(clip, key, 'linear')
    // 未知曲线名一律回退到 linear，保证下拉总有选中项。
    var current = 'linear'
    var i
    for (i = 0; i < FADE_CURVES.length; i += 1) {
      if (FADE_CURVES[i][0] === raw) current = raw
    }
    var options = ''
    for (i = 0; i < FADE_CURVES.length; i += 1) {
      var value = FADE_CURVES[i][0]
      options += '<option value="' + esc(value) + '"' + (value === current ? ' selected' : '') + '>' + esc(t(ctx, FADE_CURVES[i][1])) + '</option>'
    }
    return '<div class="jy-ed-row">' +
      '<span class="jy-ed-row-label" title="' + esc(t(ctx, labelKey)) + '">' + esc(t(ctx, labelKey)) + '</span>' +
      '<div class="jy-ed-row-control">' +
      '<select class="jy-ed-select" data-act="editor:setClipCurve" data-field="' + esc(key) + '" data-id="' + esc(id) + '" title="' + esc(t(ctx, labelKey)) + '">' +
      options + '</select>' +
      '</div></div>'
  }

  /**
   * 音频 / 文字共用的「基础」音频控件：音量、淡入淡出、响度、人声美化、音频翻译、均衡器。
   * @param ctx - 面板上下文。
   * @returns HTML 字符串。
   */
  function audioControlsHtml(ctx) {
    var clip = ctx.clip || {}
    var id = clip.id
    var duration = clip.durationUs
    var volume = field(clip, 'volume', 1)
    var lr = ctx.sliderRow
    var tr = ctx.toggleRow
    var html = ''
    // 基础：音量 + 淡入淡出（时长 + 曲线）
    html += '<div class="jy-ed-section-head">' +
      '<label class="jy-ed-check-row"><input type="checkbox" class="jy-ed-check" checked disabled /><span class="jy-ed-check-label">' + esc(t(ctx, 'inspBasic')) + '</span><span class="jy-ed-expand">▴</span></label>' +
      '<span class="jy-ed-section-tools">' +
      miniButton('resetField', 'volume', id, t(ctx, 'reset'), '↺') +
      '</span></div>'
    html += lr({ label: t(ctx, 'inspVolume'), key: 'volume', id: id, value: volume, min: 0, max: 2, step: 0.01, displayKind: 'volume', title: t(ctx, 'inspVolume') })
    html += lr({ label: t(ctx, 'inspFadeIn'), key: 'fadeInUs', id: id, value: field(clip, 'fadeInUs', 0), min: 0, max: duration, step: 100000, displayKind: 'seconds', title: t(ctx, 'inspFadeIn') })
    html += lr({ label: t(ctx, 'inspFadeOut'), key: 'fadeOutUs', id: id, value: field(clip, 'fadeOutUs', 0), min: 0, max: duration, step: 100000, displayKind: 'seconds', title: t(ctx, 'inspFadeOut') })
    html += curveRow(ctx, clip, 'fadeInCurve', 'inspFadeInCurve')
    html += curveRow(ctx, clip, 'fadeOutCurve', 'inspFadeOutCurve')
    // 响度统一
    html += divider()
    html += tr({ label: t(ctx, 'inspLoudness'), key: 'loudnessNormalize', id: id, checked: field(clip, 'loudnessNormalize', false), expandable: true, help: true, helpText: t(ctx, 'inspLoudnessHint') })
    html += '<div class="jy-ed-hint">' + esc(t(ctx, 'inspLoudnessHint')) + '</div>'
    // 人声美化 + 强度
    html += divider()
    html += tr({ label: t(ctx, 'inspVoiceBeautify'), key: 'voiceBeautify', id: id, checked: field(clip, 'voiceBeautify', false), expandable: true, help: true, helpText: t(ctx, 'inspVoiceBeautifyHint') })
    html += lr({ label: t(ctx, 'inspVoiceBeautifyLevel'), key: 'voiceBeautifyLevel', id: id, value: field(clip, 'voiceBeautifyLevel', 50), min: 0, max: 100, step: 1, displayKind: 'percent', disabled: !field(clip, 'voiceBeautify', false), title: t(ctx, 'inspVoiceBeautifyLevel') })
    // 音频翻译
    html += divider()
    html += tr({ label: t(ctx, 'inspAudioTranslate'), key: 'audioTranslate', id: id, checked: field(clip, 'audioTranslate', false), badge: 'ai', expandable: true })
    // 均衡器：5 个预设 + 三段增益 + 低切
    html += divider()
    html += sectionHead(t(ctx, 'inspEq'), '', '▴')
    html += '<div class="jy-ed-eq-presets">'
    for (var i = 0; i < EQ_PRESETS.length; i += 1) {
      html += '<button type="button" class="jy-ed-eq-preset" data-act="editor:applyEqPreset" data-preset="' + esc(EQ_PRESETS[i][0]) + '" data-id="' + esc(id) + '">' + esc(t(ctx, EQ_PRESETS[i][1])) + '</button>'
    }
    html += '</div>'
    html += lr({ label: t(ctx, 'inspEqBass'), key: 'eqBass', id: id, value: field(clip, 'eqBass', 0), min: -12, max: 12, step: 0.5, displayKind: 'number', title: t(ctx, 'inspEqBass') })
    html += lr({ label: t(ctx, 'inspEqMid'), key: 'eqMid', id: id, value: field(clip, 'eqMid', 0), min: -12, max: 12, step: 0.5, displayKind: 'number', title: t(ctx, 'inspEqMid') })
    html += lr({ label: t(ctx, 'inspEqTreble'), key: 'eqTreble', id: id, value: field(clip, 'eqTreble', 0), min: -12, max: 12, step: 0.5, displayKind: 'number', title: t(ctx, 'inspEqTreble') })
    html += tr({ label: t(ctx, 'inspEqCutRumble'), key: 'eqCutRumble', id: id, checked: field(clip, 'eqCutRumble', false) })
    return html
  }

  /**
   * 视频 / 图片片段的画面控件：位置大小、混合、视频防抖、调节（调色）。
   * @param ctx - 面板上下文。
   * @returns HTML 字符串。
   */
  function videoControlsHtml(ctx) {
    var clip = ctx.clip || {}
    var id = clip.id
    var scale = field(clip, 'scale', 100)
    var opacity = field(clip, 'opacity', 1)
    var x = field(clip, 'positionX', 0)
    var y = field(clip, 'positionY', 0)
    var rotation = field(clip, 'rotation', 0)
    var lr = ctx.sliderRow
    var tr = ctx.toggleRow
    var html = ''
    // 位置大小
    html += sectionHead(t(ctx, 'inspPositionSize'),
      miniButton('resetField', 'scale', id, t(ctx, 'reset'), '↺'), '▴')
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspScale')) + '">' + esc(t(ctx, 'inspScale')) + '</span><div class="jy-ed-row-control">' +
      '<input type="range" class="jy-ed-slider" min="1" max="400" step="1" value="' + esc(scale) + '" data-act="editor:setClip" data-field="scale" data-id="' + esc(id) + '" data-kind="number" data-display="percent" title="' + esc(t(ctx, 'inspScale')) + '" />' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="1" max="1000" step="1" value="' + esc(scale) + '" data-act="editor:setClip" data-field="scale" data-id="' + esc(id) + '" data-kind="number" data-display="percent" data-value-for="scale" /><span class="jy-ed-num-suffix">%</span></span></div></div>'
    html += '<div class="jy-ed-row jy-ed-row-plain"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspUniformScale')) + '">' + esc(t(ctx, 'inspUniformScale')) + '</span><div class="jy-ed-row-control jy-ed-row-right">' +
      '<label class="jy-ed-switch" title="' + esc(t(ctx, 'inspUniformScale')) + '"><input type="checkbox" data-act="editor:setClipFlag" data-field="uniformScale" data-id="' + esc(id) + '"' + (field(clip, 'uniformScale', true) ? ' checked' : '') + ' /><span></span></label></div></div>'
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspPosition')) + '">' + esc(t(ctx, 'inspPosition')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox jy-ed-numbox-axis"><span class="jy-ed-axis">X</span><input type="number" class="jy-ed-num" min="-100" max="100" step="1" value="' + esc(x) + '" data-act="editor:setClip" data-field="positionX" data-id="' + esc(id) + '" data-kind="number" data-display="number" /></span>' +
      '<span class="jy-ed-numbox jy-ed-numbox-axis"><span class="jy-ed-axis">Y</span><input type="number" class="jy-ed-num" min="-100" max="100" step="1" value="' + esc(y) + '" data-act="editor:setClip" data-field="positionY" data-id="' + esc(id) + '" data-kind="number" data-display="number" /></span></div></div>'
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspRotation')) + '">' + esc(t(ctx, 'inspRotation')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox jy-ed-numbox-rotation"><input type="number" class="jy-ed-num" min="-3600" max="3600" step="1" value="' + esc(rotation) + '" data-act="editor:setClip" data-field="rotation" data-id="' + esc(id) + '" data-kind="number" data-display="degree" /><span class="jy-ed-num-suffix">°</span></span>' +
      '<button type="button" class="jy-ed-rotate-btn" data-act="editor:rotateClip" data-id="' + esc(id) + '" title="' + esc(t(ctx, 'inspRotate90')) + '">↻</button></div></div>'
    // 6 个对齐按钮
    html += '<div class="jy-ed-align-row">'
    for (var i = 0; i < ALIGN_ITEMS.length; i += 1) {
      var align = ALIGN_ITEMS[i][0]
      var alignTitle = t(ctx, ALIGN_ITEMS[i][1])
      html += '<button type="button" class="jy-ed-align-btn" data-act="editor:alignClip" data-align="' + esc(align) + '" data-id="' + esc(id) + '" title="' + esc(alignTitle) + '">' + alignIcon(align) + '</button>'
    }
    html += '</div>'
    // 混合：开关（opacity>0 勾选）+ 不透明度 + 混合模式
    html += divider()
    html += '<div class="jy-ed-section-head">' +
      '<label class="jy-ed-check-row"><input type="checkbox" class="jy-ed-check" data-act="editor:setClipFlag" data-field="mixEnabled" data-id="' + esc(id) + '"' + (opacity > 0 ? ' checked' : '') + ' /><span class="jy-ed-check-label">' + esc(t(ctx, 'inspMix')) + '</span><span class="jy-ed-expand">▾</span></label>' +
      '<span class="jy-ed-section-tools">' + miniButton('resetField', 'opacity', id, t(ctx, 'reset'), '↺') + '</span></div>'
    html += lr({ label: t(ctx, 'inspOpacity'), key: 'opacity', id: id, value: opacity, min: 0, max: 1, step: 0.01, displayKind: 'percent01', disabled: opacity <= 0, title: t(ctx, 'inspOpacity') })
    var rawBlend = field(clip, 'blendMode', 'normal')
    // 未知混合模式一律回退到 normal，保证下拉总有选中项。
    var blendMode = 'normal'
    var j
    for (j = 0; j < BLEND_MODES.length; j += 1) {
      if (BLEND_MODES[j][0] === rawBlend) blendMode = rawBlend
    }
    var blendOptions = ''
    for (j = 0; j < BLEND_MODES.length; j += 1) {
      var mode = BLEND_MODES[j][0]
      blendOptions += '<option value="' + esc(mode) + '"' + (mode === blendMode ? ' selected' : '') + '>' + esc(t(ctx, BLEND_MODES[j][1])) + '</option>'
    }
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspBlendMode')) + '">' + esc(t(ctx, 'inspBlendMode')) + '</span><div class="jy-ed-row-control">' +
      '<select class="jy-ed-select" data-act="editor:setClipBlend" data-field="blendMode" data-id="' + esc(id) + '" title="' + esc(t(ctx, 'inspBlendMode')) + '">' + blendOptions + '</select></div></div>'
    // 视频防抖
    html += divider()
    html += tr({ label: t(ctx, 'inspStabilize'), key: 'stabilize', id: id, checked: field(clip, 'stabilize', false), expandable: true })
    // 「调节」页签单独展示调色控件（adjustControlsHtml）。
    return html
  }

  /**
   * 调色控件：曝光、对比度、饱和度、色温、色调（视频「调节」页签；也出现在「画面」页底部）。
   * @param ctx - 面板上下文。
   * @returns HTML 字符串。
   */
  function adjustControlsHtml(ctx) {
    var clip = ctx.clip || {}
    var id = clip.id
    var lr = ctx.sliderRow
    var html = ''
    html += sectionHead(t(ctx, 'inspAdjust'), miniButton('resetField', 'exposure', id, t(ctx, 'reset'), '↺'), '▴')
    html += lr({ label: t(ctx, 'inspExposure'), key: 'exposure', id: id, value: field(clip, 'exposure', 0), min: -2, max: 2, step: 0.05, displayKind: 'number', title: t(ctx, 'inspExposure') })
    html += lr({ label: t(ctx, 'inspContrast'), key: 'contrast', id: id, value: field(clip, 'contrast', 0), min: -50, max: 50, step: 1, displayKind: 'number', title: t(ctx, 'inspContrast') })
    html += lr({ label: t(ctx, 'inspSaturation'), key: 'saturation', id: id, value: field(clip, 'saturation', 0), min: -100, max: 100, step: 1, displayKind: 'number', title: t(ctx, 'inspSaturation') })
    html += lr({ label: t(ctx, 'inspTemperature'), key: 'temperature', id: id, value: field(clip, 'temperature', 0), min: -50, max: 50, step: 1, displayKind: 'number', title: t(ctx, 'inspTemperature') })
    html += lr({ label: t(ctx, 'inspTint'), key: 'tint', id: id, value: field(clip, 'tint', 0), min: -50, max: 50, step: 1, displayKind: 'number', title: t(ctx, 'inspTint') })
    return html
  }

  /**
   * 文字片段的控件：文本内容、字号、加粗、颜色、描边、开始/时长、音量。
   * @param ctx - 面板上下文。
   * @returns HTML 字符串。
   */
  function textControlsHtml(ctx) {
    var clip = ctx.clip || {}
    var id = clip.id
    var lr = ctx.sliderRow
    var tr = ctx.toggleRow
    var color = field(clip, 'color', '#ffffff')
    var outlineColor = field(clip, 'outlineColor', '#000000')
    var html = ''
    // 文本内容
    html += '<div class="jy-ed-text-field"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspTextContent')) + '">' + esc(t(ctx, 'inspTextContent')) + '</span>' +
      '<textarea class="jy-ed-textarea" rows="3" data-act="editor:setClipText" data-id="' + esc(id) + '" placeholder="' + esc(t(ctx, 'textPrompt')) + '">' + esc(clip.text || '') + '</textarea></div>'
    // 字号 / 加粗 / 颜色 / 描边
    html += divider()
    html += lr({ label: t(ctx, 'inspFontSize'), key: 'fontSize', id: id, value: field(clip, 'fontSize', 60), min: 10, max: 600, step: 1, displayKind: 'number', title: t(ctx, 'inspFontSize') })
    html += tr({ label: t(ctx, 'inspBold'), key: 'bold', id: id, checked: field(clip, 'bold', false) })
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspTextColor')) + '">' + esc(t(ctx, 'inspTextColor')) + '</span><div class="jy-ed-row-control">' +
      '<input type="color" class="jy-ed-color" data-act="editor:setClipColor" data-field="color" data-id="' + esc(id) + '" value="' + esc(color) + '" />' +
      '<span class="jy-ed-color-value">' + esc(color) + '</span></div></div>'
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label" title="' + esc(t(ctx, 'inspOutlineColor')) + '">' + esc(t(ctx, 'inspOutlineColor')) + '</span><div class="jy-ed-row-control">' +
      '<input type="color" class="jy-ed-color" data-act="editor:setClipColor" data-field="outlineColor" data-id="' + esc(id) + '" value="' + esc(outlineColor) + '" />' +
      '<span class="jy-ed-color-value">' + esc(outlineColor) + '</span></div></div>'
    html += lr({ label: t(ctx, 'inspOutlineWidth'), key: 'outlineWidth', id: id, value: field(clip, 'outlineWidth', 6), min: 0, max: 40, step: 1, displayKind: 'number', title: t(ctx, 'inspOutlineWidth') })
    // 开始 / 时长（保留原有 ms 字段）
    html += divider()
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t(ctx, 'fieldStart')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="0" step="10" value="' + Math.round(clip.startUs / 1000) + '" data-act="editor:setClip" data-field="startUsMs" data-kind="ms" data-id="' + esc(id) + '" /><span class="jy-ed-num-suffix">ms</span></span></div></div>'
    html += '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t(ctx, 'fieldDuration')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="100" step="10" value="' + Math.round(clip.durationUs / 1000) + '" data-act="editor:setClip" data-field="durationUsMs" data-kind="ms" data-id="' + esc(id) + '" /><span class="jy-ed-num-suffix">ms</span></span></div></div>'
    // 音量
    html += divider()
    html += lr({ label: t(ctx, 'fieldVolume'), key: 'volume', id: id, value: field(clip, 'volume', 1), min: 0, max: 2, step: 0.01, displayKind: 'volume', title: t(ctx, 'fieldVolume') })
    return html
  }

  var API = {
    FALLBACK_TEXT: FALLBACK_TEXT,
    audioControlsHtml: audioControlsHtml,
    videoControlsHtml: videoControlsHtml,
    adjustControlsHtml: adjustControlsHtml,
    textControlsHtml: textControlsHtml
  }
  if (typeof window !== 'undefined') window.JianyingInspector = API
  if (typeof module !== 'undefined' && module.exports) module.exports = API
})()
