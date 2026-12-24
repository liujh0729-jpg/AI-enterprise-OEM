/**
 * 剪映风格「导出」设置面板：纯计算 + 纯渲染（不读写状态、不发请求）。
 *
 * 交互与默认值参照 macOS 开源剪辑器 Editroom 的 ExportSheet（MIT 协议），
 * 尺寸换算与码率估算复刻其 Engine/Exporter.swift:55-90：
 *   - 分辨率按短边缩放到目标高度，宽高一律取偶数；
 *   - 画幅：9:16 / 1:1 / 4:5 以最长边为高裁剪；
 *   - 码率按每像素比特（bpp）估算：高质量 0.2、网页 0.085，HEVC 再乘 0.62；
 *   - 估算大小：MP4 视频 + 可选 256kbps 音频，WAV 按 48kHz 双声道 24-bit（288000 B/s），
 *     FCPXML 只有文本，按 0 字节计。
 *
 * 由 panel/editor.js 调用：renderModal(ctx) 输出弹窗 HTML，readSettings(root) 读回表单，
 * renderSummary(settings, doc) 只输出右侧统计卡片用于局部刷新，exportCss() 返回样式文本。
 * 文件内文案经 ctx.t(key) 取词；取词函数返回 key 本身时用文件内 FALLBACK 中文兜底。
 */
(function () {
  'use strict'

  /** 与 defaults() 同形状的导出设置；Editroom ExportSheet 的默认值。 */
  var DEFAULTS = {
    format: 'mp4',
    resolution: 'source',
    shape: 'original',
    codec: 'h264',
    quality: 'high',
    includeAudio: true,
    loudness: 'none',
    rangeOnly: false,
    filename: ''
  }

  /** 兜底文案：ctx.t(key) 返回 key 本身时使用（中文）。 */
  var FALLBACK = {
    'editor.exportTitle': '导出',
    'editor.exportClose': '关闭',
    'editor.exportFilename': '文件名',
    'editor.exportFilenamePlaceholder': '项目名称',
    'editor.exportFormat': '格式',
    'editor.exportFormatMp4': '视频（MP4）',
    'editor.exportFormatWav': '音频（WAV）',
    'editor.exportFormatFcpxml': 'FCPXML 时间线',
    'editor.exportResolution': '分辨率',
    'editor.exportResolutionSource': '原始尺寸',
    'editor.exportResolution2160': '4K (2160)',
    'editor.exportResolution1440': '1440p',
    'editor.exportResolution1080': '1080p',
    'editor.exportResolution720': '720p',
    'editor.exportShape': '画幅',
    'editor.exportShapeOriginal': '原始比例',
    'editor.exportShape916': '9:16',
    'editor.exportShape11': '1:1',
    'editor.exportShape45': '4:5',
    'editor.exportCodec': '编码',
    'editor.exportCodecH264': 'H.264',
    'editor.exportCodecHevc': 'HEVC',
    'editor.exportQuality': '质量',
    'editor.exportQualityHigh': '高质量',
    'editor.exportQualityWeb': '网页（小体积）',
    'editor.exportAudio': '音频',
    'editor.exportIncludeAudio': '包含音频',
    'editor.exportLoudness': '音频响度',
    'editor.exportLoudnessNone': '保持混音',
    'editor.exportLoudness14': '-14 LUFS（网页、YouTube）',
    'editor.exportLoudness16': '-16 LUFS（播客）',
    'editor.exportLoudness23': '-23 LUFS（广播）',
    'editor.exportRange': '范围',
    'editor.exportRangeOnly': '只导出入出点范围',
    'editor.exportRangeUnavailable': '文档没有入出点，导出整条时间线',
    'editor.exportSummary': '导出概览',
    'editor.exportOutputSize': '输出尺寸',
    'editor.exportFps': '帧率',
    'editor.exportDuration': '时长',
    'editor.exportEstimatedSize': '估算大小',
    'editor.exportCancel': '取消',
    'editor.exportConfirm': '导出',
    'editor.exportEmptyTimeline': '时间线为空，先添加素材',
    'editor.exportNoAudio': '没有音频片段，无法导出 WAV'
  }

  /**
   * 取词：key 是完整字典键（如 'editor.exportTitle'），交给 ctx.t 时去掉 'editor.' 前缀
   * （editor.js 的 t 会自动补前缀）。ctx.t 返回 key 本身（含带前缀/不带前缀）或空串时用中文兜底。
   */
  function label(ctx, key) {
    var short = key.indexOf('editor.') === 0 ? key.slice('editor.'.length) : key
    var text = ''
    if (ctx && typeof ctx.t === 'function') {
      try { text = ctx.t(short) } catch (error) { text = '' }
    }
    if (text === undefined || text === null || text === '' || text === short || text === key) return FALLBACK[key] || key
    return String(text)
  }

  /** 校验错误文案取词：错误是 FALLBACK 里的中文时按 key 翻译，否则原样返回。 */
  function errorLabel(ctx, message) {
    var text = message === undefined || message === null ? '' : String(message)
    var keys = Object.keys(FALLBACK)
    for (var i = 0; i < keys.length; i += 1) {
      if (FALLBACK[keys[i]] === text) return label(ctx, keys[i])
    }
    return text
  }

  /** 转义：优先用 ctx.esc，否则内置最小转义。 */
  function escapeHtml(ctx, value) {
    if (ctx && typeof ctx.esc === 'function') return String(ctx.esc(value))
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  }

  /** 默认导出设置（Editroom ExportSheet 默认值）。 */
  function defaults() {
    return {
      format: DEFAULTS.format,
      resolution: DEFAULTS.resolution,
      shape: DEFAULTS.shape,
      codec: DEFAULTS.codec,
      quality: DEFAULTS.quality,
      includeAudio: DEFAULTS.includeAudio,
      loudness: DEFAULTS.loudness,
      rangeOnly: DEFAULTS.rangeOnly,
      filename: DEFAULTS.filename
    }
  }

  /** 取偶：四舍五入到最近的偶数，至少为 2。 */
  function even(value) {
    return Math.max(2, Math.round(value / 2) * 2)
  }

  /**
   * 计算输出尺寸：先按分辨率把短边缩到目标值，再按画幅裁剪（最长边为高）。
   * @param {number} width - 文档宽度（像素）。
   * @param {number} height - 文档高度（像素）。
   * @param {string} resolution - 'source' | '2160' | '1440' | '1080' | '720'。
   * @param {string} shape - 'original' | '9:16' | '1:1' | '4:5'。
   * @returns {{ width: number, height: number }}
   */
  function outputSize(width, height, resolution, shape) {
    var w = Math.max(1, Math.round(Number(width) || 0))
    var h = Math.max(1, Math.round(Number(height) || 0))
    var target = Number(resolution)
    if (resolution !== 'source' && isFinite(target) && target > 0) {
      var scale = target / Math.min(w, h)
      w = w * scale
      h = h * scale
    }
    w = even(w)
    h = even(h)
    var kind = shape || 'original'
    if (kind === '9:16' || kind === '4:5') {
      // 以最长边为高：竖屏取高，横屏取宽。
      var longest = h >= w ? h : w
      var ratio = kind === '9:16' ? 9 / 16 : 4 / 5
      w = even(longest * ratio)
      h = even(longest)
    } else if (kind === '1:1') {
      var side = Math.min(w, h)
      w = even(side)
      h = even(side)
    }
    return { width: Math.max(2, w), height: Math.max(2, h) }
  }

  /**
   * 估算视频码率（bps）：bpp = 高质量 0.2 / 网页 0.085，HEVC 再乘 0.62，帧率上限 60。
   * @param {number} width
   * @param {number} height
   * @param {number} fps
   * @param {string} codec - 'h264' | 'hevc'
   * @param {string} quality - 'high' | 'web'
   * @returns {number}
   */
  function estimateBitrate(width, height, fps, codec, quality) {
    var bpp = quality === 'high' ? 0.2 : 0.085
    if (codec === 'hevc') bpp *= 0.62
    var rate = Math.min(Number(fps) || 0, 60)
    return Number(width) * Number(height) * rate * bpp
  }

  /** 时间线总时长（微秒）：最晚片段的结束点；无片段为 0。 */
  function documentDurationUs(doc) {
    var clips = doc && Array.isArray(doc.clips) ? doc.clips : []
    var end = 0
    for (var i = 0; i < clips.length; i += 1) {
      var clip = clips[i] || {}
      var clipEnd = (Number(clip.startUs) || 0) + (Number(clip.durationUs) || 0)
      if (clipEnd > end) end = clipEnd
    }
    return end
  }

  /** 文档是否有可用的入出点区间（inUs < outUs）。 */
  function hasRange(doc) {
    if (!doc) return false
    var inUs = Number(doc.inUs)
    var outUs = Number(doc.outUs)
    return isFinite(inUs) && isFinite(outUs) && inUs >= 0 && outUs > inUs
  }

  /** 本次导出的时长（微秒）：rangeOnly 且有 inUs/outUs 时只算区间，否则整条时间线。 */
  function exportDurationUs(settings, doc) {
    var total = documentDurationUs(doc)
    if (settings && settings.rangeOnly && hasRange(doc)) {
      var inUs = Number(doc.inUs)
      var outUs = Number(doc.outUs)
      var end = total > 0 && outUs > total ? total : outUs
      return Math.max(0, end - inUs)
    }
    return total
  }

  /**
   * 估算导出文件大小（字节）：WAV 288000 B/s；FCPXML 0；MP4 视频码率 + 256kbps 音频。
   * @param {object} settings - 导出设置。
   * @param {object} doc - 剪辑文档。
   * @returns {number}
   */
  function estimateSizeBytes(settings, doc) {
    var current = settings || defaults()
    var seconds = exportDurationUs(current, doc) / 1000000
    if (seconds <= 0) return 0
    if (current.format === 'fcpxml') return 0
    if (current.format === 'wav') return 48000 * 2 * 3 * seconds
    var width = doc && doc.width ? Number(doc.width) : 0
    var height = doc && doc.height ? Number(doc.height) : 0
    var fps = doc && doc.fps ? Number(doc.fps) : 30
    var size = outputSize(width, height, current.resolution, current.shape)
    var video = estimateBitrate(size.width, size.height, fps, current.codec, current.quality) / 8 * seconds
    var audio = current.includeAudio ? 256000 / 8 * seconds : 0
    return video + audio
  }

  /**
   * 字节 → 人类可读文本：0 → '0 B'；≥1GB 'X.X GB'；≥1MB 'X.X MB'；≥1KB 'X.X KB'；否则 'N B'。
   * @param {number} bytes
   * @returns {string}
   */
  function formatSize(bytes) {
    var value = Number(bytes)
    if (!isFinite(value) || value <= 0) return '0 B'
    if (value >= 1073741824) return (value / 1073741824).toFixed(1) + ' GB'
    if (value >= 1048576) return (value / 1048576).toFixed(1) + ' MB'
    if (value >= 1024) return (value / 1024).toFixed(1) + ' KB'
    return Math.round(value) + ' B'
  }

  /**
   * 微秒 → mm:ss（≥1 小时为 h:mm:ss）。
   * @param {number} us
   * @returns {string}
   */
  function formatDuration(us) {
    var total = Math.max(0, Math.round((Number(us) || 0) / 1000000))
    var h = Math.floor(total / 3600)
    var m = Math.floor((total % 3600) / 60)
    var s = total % 60
    var pad = function (n) { return n < 10 ? '0' + n : String(n) }
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s)
  }

  /**
   * 校验当前设置是否可导出。
   * @param {object} settings
   * @param {object} doc
   * @returns {{ ok: boolean, error: string }}
   */
  function validate(settings, doc) {
    var clips = doc && Array.isArray(doc.clips) ? doc.clips : []
    if (clips.length === 0 || documentDurationUs(doc) <= 0) {
      return { ok: false, error: FALLBACK['editor.exportEmptyTimeline'] }
    }
    if (settings && settings.format === 'wav') {
      var hasAudio = clips.some(function (clip) { return clip && clip.kind === 'audio' })
      if (!hasAudio) return { ok: false, error: FALLBACK['editor.exportNoAudio'] }
    }
    return { ok: true, error: '' }
  }

  /** 文件名清洗：去掉非法字符 /\\:*?"<>| 与控制字符，合并空白并去首尾点。 */
  function sanitizeName(value) {
    var raw = value === undefined || value === null ? '' : String(value)
    var cleaned = raw.replace(/[\/\\:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim()
    cleaned = cleaned.replace(/^\.+/, '').replace(/\.+$/, '').trim()
    return cleaned
  }

  /**
   * 整合导出请求：名字、格式、分辨率、画幅、编码、质量、音频、响度、范围、输出尺寸、码率与估算大小。
   * @param {object} settings
   * @param {object} doc
   * @returns {object}
   */
  function toRequest(settings, doc) {
    var current = settings || defaults()
    var width = doc && doc.width ? Number(doc.width) : 0
    var height = doc && doc.height ? Number(doc.height) : 0
    var fps = doc && doc.fps ? Number(doc.fps) : 30
    var size = outputSize(width, height, current.resolution, current.shape)
    var custom = current.filename !== undefined && current.filename !== null && String(current.filename).trim() !== ''
    var rawName = custom ? current.filename : (doc && doc.name ? doc.name : 'project')
    var name = sanitizeName(rawName) || 'project'
    return {
      name: name,
      format: current.format,
      resolution: current.resolution,
      shape: current.shape,
      codec: current.codec,
      quality: current.quality,
      includeAudio: current.includeAudio !== false,
      loudness: current.loudness,
      rangeOnly: Boolean(current.rangeOnly),
      width: size.width,
      height: size.height,
      bitrate: estimateBitrate(size.width, size.height, fps, current.codec, current.quality),
      estimatedBytes: estimateSizeBytes(current, doc)
    }
  }

  /** 单个 <option>。 */
  function option(value, text, selected) {
    var safeValue = String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    return '<option value="' + safeValue + '"' + (selected ? ' selected' : '') + '>' + text + '</option>'
  }

  /** 一行 <select> 表单控件。 */
  function selectField(ctx, field, labelKey, options, current) {
    var items = options.map(function (item) {
      return option(item[0], escapeHtml(ctx, label(ctx, item[1])), current === item[0])
    }).join('')
    return '<label class="jy-ex-row"><span class="jy-ex-label">' + escapeHtml(ctx, label(ctx, labelKey)) + '</span>' +
      '<select class="jy-ex-select" data-ex-field="' + field + '">' + items + '</select></label>'
  }

  /** 统计卡片内部渲染；ctx 可选，用于文案取词。 */
  function summaryHtml(settings, doc, ctx, override) {
    var current = settings || defaults()
    var width = doc && doc.width ? Number(doc.width) : 0
    var height = doc && doc.height ? Number(doc.height) : 0
    var fps = doc && doc.fps ? Number(doc.fps) : 30
    var size = outputSize(width, height, current.resolution, current.shape)
    var bytes = estimateSizeBytes(current, doc)
    var duration = exportDurationUs(current, doc)
    var shownWidth = override && override.width !== undefined ? override.width : size.width
    var shownHeight = override && override.height !== undefined ? override.height : size.height
    var shownBytes = override && override.bytes !== undefined ? override.bytes : bytes
    var shownDuration = override && override.durationText !== undefined ? override.durationText : formatDuration(duration)
    return '<div class="jy-ex-summary" data-ex-summary>' +
      '<div class="jy-ex-summary-title">' + escapeHtml(ctx, label(ctx, 'editor.exportSummary')) + '</div>' +
      '<div class="jy-ex-stat"><span class="jy-ex-stat-label">' + escapeHtml(ctx, label(ctx, 'editor.exportOutputSize')) + '</span>' +
      '<span class="jy-ex-stat-value" data-ex-summary="size">' + escapeHtml(ctx, shownWidth + ' × ' + shownHeight) + '</span></div>' +
      '<div class="jy-ex-stat"><span class="jy-ex-stat-label">' + escapeHtml(ctx, label(ctx, 'editor.exportFps')) + '</span>' +
      '<span class="jy-ex-stat-value" data-ex-summary="fps">' + escapeHtml(ctx, fps + ' fps') + '</span></div>' +
      '<div class="jy-ex-stat"><span class="jy-ex-stat-label">' + escapeHtml(ctx, label(ctx, 'editor.exportDuration')) + '</span>' +
      '<span class="jy-ex-stat-value" data-ex-summary="duration">' + escapeHtml(ctx, shownDuration) + '</span></div>' +
      '<div class="jy-ex-stat"><span class="jy-ex-stat-label">' + escapeHtml(ctx, label(ctx, 'editor.exportEstimatedSize')) + '</span>' +
      '<span class="jy-ex-stat-value" data-ex-summary="bytes">' + escapeHtml(ctx, formatSize(shownBytes)) + '</span></div>' +
      '</div>'
  }

  /**
   * 只输出右侧统计卡片 HTML（用于表单变更时局部刷新）。
   * @param {object} settings
   * @param {object} doc
   * @param {object} [ctx] - 可选的取词上下文（{ t, esc }），不传时用中文兜底文案。
   * @returns {string}
   */
  function renderSummary(settings, doc, ctx) {
    return summaryHtml(settings, doc, ctx || null, null)
  }

  /**
   * 渲染导出弹窗 HTML。
   * @param {object} input - { settings, doc, t, esc, estimate?, validation? }
   * @returns {string}
   */
  function renderModal(input) {
    var ctx = input || {}
    var doc = ctx.doc || {}
    var settings = ctx.settings || defaults()
    var validation = ctx.validation || validate(settings, doc)
    var estimate = ctx.estimate || null
    // busy 时禁用确认按钮，避免连点并发导出。
    var busy = ctx.busy === true
    var esc = function (value) { return escapeHtml(ctx, value) }
    var summary = summaryHtml(settings, doc, ctx, estimate)
    var rangeAvailable = hasRange(doc)
    var rangeInput = '<input type="checkbox" class="jy-ex-check" data-ex-field="rangeOnly"' +
      (settings.rangeOnly ? ' checked' : '') + (rangeAvailable ? '' : ' disabled') + ' />'
    var errorHtml = validation && validation.ok === false
      ? '<div class="jy-ex-error" role="alert">' + esc(errorLabel(ctx, validation.error)) + '</div>'
      : ''
    return '<div class="jy-ex-mask" data-jy-export-mask>' +
      '<div class="jy-ex-dialog" role="dialog" aria-modal="true" aria-label="' + esc(label(ctx, 'editor.exportTitle')) + '">' +
      '<div class="jy-ex-head">' +
      '<div class="jy-ex-title">' + esc(label(ctx, 'editor.exportTitle')) + '</div>' +
      '<button type="button" class="jy-ex-close" data-act="editor:closeExport" title="' + esc(label(ctx, 'editor.exportClose')) + '">×</button>' +
      '</div>' +
      '<div class="jy-ex-body">' +
      '<div class="jy-ex-form">' +
      '<label class="jy-ex-row"><span class="jy-ex-label">' + esc(label(ctx, 'editor.exportFilename')) + '</span>' +
      '<input type="text" class="jy-ex-input" data-ex-field="filename" value="' + esc(settings.filename || '') + '" placeholder="' + esc(label(ctx, 'editor.exportFilenamePlaceholder')) + '" /></label>' +
      selectField(ctx, 'format', 'editor.exportFormat', [
        ['mp4', 'editor.exportFormatMp4'],
        ['wav', 'editor.exportFormatWav'],
        ['fcpxml', 'editor.exportFormatFcpxml']
      ], settings.format) +
      selectField(ctx, 'resolution', 'editor.exportResolution', [
        ['source', 'editor.exportResolutionSource'],
        ['2160', 'editor.exportResolution2160'],
        ['1440', 'editor.exportResolution1440'],
        ['1080', 'editor.exportResolution1080'],
        ['720', 'editor.exportResolution720']
      ], settings.resolution) +
      selectField(ctx, 'shape', 'editor.exportShape', [
        ['original', 'editor.exportShapeOriginal'],
        ['9:16', 'editor.exportShape916'],
        ['1:1', 'editor.exportShape11'],
        ['4:5', 'editor.exportShape45']
      ], settings.shape) +
      selectField(ctx, 'codec', 'editor.exportCodec', [
        ['h264', 'editor.exportCodecH264'],
        ['hevc', 'editor.exportCodecHevc']
      ], settings.codec) +
      selectField(ctx, 'quality', 'editor.exportQuality', [
        ['high', 'editor.exportQualityHigh'],
        ['web', 'editor.exportQualityWeb']
      ], settings.quality) +
      '<label class="jy-ex-row jy-ex-row-check"><span class="jy-ex-label">' + esc(label(ctx, 'editor.exportAudio')) + '</span>' +
      '<span class="jy-ex-check-wrap"><input type="checkbox" class="jy-ex-check" data-ex-field="includeAudio"' + (settings.includeAudio !== false ? ' checked' : '') + ' /> ' +
      '<span>' + esc(label(ctx, 'editor.exportIncludeAudio')) + '</span></span></label>' +
      selectField(ctx, 'loudness', 'editor.exportLoudness', [
        ['none', 'editor.exportLoudnessNone'],
        ['-14', 'editor.exportLoudness14'],
        ['-16', 'editor.exportLoudness16'],
        ['-23', 'editor.exportLoudness23']
      ], settings.loudness) +
      '<label class="jy-ex-row jy-ex-row-check"><span class="jy-ex-label">' + esc(label(ctx, 'editor.exportRange')) + '</span>' +
      '<span class="jy-ex-check-wrap"' + (rangeAvailable ? '' : ' title="' + esc(label(ctx, 'editor.exportRangeUnavailable')) + '"') + '>' + rangeInput + ' ' +
      '<span>' + esc(label(ctx, 'editor.exportRangeOnly')) + '</span></span></label>' +
      '</div>' +
      summary +
      '</div>' +
      errorHtml +
      '<div class="jy-ex-foot">' +
      '<button type="button" class="jy-ex-btn" data-act="editor:closeExport">' + esc(label(ctx, 'editor.exportCancel')) + '</button>' +
      '<button type="button" class="jy-ex-btn is-primary" data-act="editor:confirmExport"' + (validation && validation.ok && !busy ? '' : ' disabled') + '>' + esc(label(ctx, 'editor.exportConfirm')) + '</button>' +
      '</div>' +
      '</div></div>'
  }

  /**
   * 从已渲染的弹窗 DOM 读回表单值。
   * @param {HTMLElement} root
   * @returns {object} 与 defaults() 同形状的设置对象。
   */
  function readSettings(root) {
    var result = defaults()
    if (!root || typeof root.querySelector !== 'function') return result
    var read = function (field) { return root.querySelector('[data-ex-field="' + field + '"]') }
    var filename = read('filename')
    if (filename) result.filename = String(filename.value || '')
    var format = read('format')
    if (format) result.format = String(format.value || DEFAULTS.format)
    var resolution = read('resolution')
    if (resolution) result.resolution = String(resolution.value || DEFAULTS.resolution)
    var shape = read('shape')
    if (shape) result.shape = String(shape.value || DEFAULTS.shape)
    var codec = read('codec')
    if (codec) result.codec = String(codec.value || DEFAULTS.codec)
    var quality = read('quality')
    if (quality) result.quality = String(quality.value || DEFAULTS.quality)
    var includeAudio = read('includeAudio')
    if (includeAudio) result.includeAudio = Boolean(includeAudio.checked)
    var loudness = read('loudness')
    if (loudness) result.loudness = String(loudness.value || DEFAULTS.loudness)
    var rangeOnly = read('rangeOnly')
    if (rangeOnly) result.rangeOnly = Boolean(rangeOnly.checked)
    return result
  }

  /**
   * 弹窗样式：剪映暗色（遮罩 rgba(0,0,0,.55)、对话框 #1b1b1c、边框 #2f2f33、
   * 圆角 10px、宽 560px、主按钮 #00c0cc 白字、输入框 #29292d、文字 #e8e8e8）。
   * @returns {string}
   */
  function exportCss() {
    return '' +
      '.jy-ex-mask { position: fixed; inset: 0; z-index: 1200; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.55); padding: 24px; box-sizing: border-box; }' +
      '.jy-ex-dialog { width: 560px; max-width: 100%; max-height: 90vh; overflow: auto; background: #1b1b1c; color: #e8e8e8; border: 1px solid #2f2f33; border-radius: 10px; box-shadow: 0 18px 48px rgba(0,0,0,.55); font-size: 13px; line-height: 1.45; font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Inter", sans-serif; }' +
      '.jy-ex-head { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px 10px; }' +
      '.jy-ex-title { font-size: 15px; font-weight: 600; color: #f2f2f2; }' +
      '.jy-ex-close { width: 26px; height: 26px; border: 0; border-radius: 6px; background: transparent; color: #8e8e90; font-size: 18px; line-height: 1; cursor: pointer; }' +
      '.jy-ex-close:hover { background: #2a2a2e; color: #fff; }' +
      '.jy-ex-body { display: flex; gap: 18px; padding: 4px 18px 12px; align-items: flex-start; }' +
      '.jy-ex-form { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 10px; }' +
      '.jy-ex-row { display: flex; align-items: center; gap: 10px; min-height: 30px; }' +
      '.jy-ex-label { flex: 0 0 76px; color: #a8a8ab; font-size: 12px; }' +
      '.jy-ex-input, .jy-ex-select { flex: 1 1 auto; min-width: 0; height: 30px; padding: 0 10px; background: #29292d; color: #e8e8e8; border: 1px solid #3a3a3f; border-radius: 6px; font-size: 13px; outline: none; box-sizing: border-box; }' +
      '.jy-ex-input:focus, .jy-ex-select:focus { border-color: #00c0cc; }' +
      '.jy-ex-input::placeholder { color: #77777a; }' +
      '.jy-ex-check-wrap { display: inline-flex; align-items: center; gap: 6px; color: #e8e8e8; }' +
      '.jy-ex-check { accent-color: #00c0cc; width: 14px; height: 14px; }' +
      '.jy-ex-summary { flex: 0 0 168px; padding: 12px; background: #232326; border: 1px solid #2f2f33; border-radius: 8px; display: flex; flex-direction: column; gap: 8px; }' +
      '.jy-ex-summary-title { font-size: 12px; color: #8e8e90; margin-bottom: 2px; }' +
      '.jy-ex-stat { display: flex; flex-direction: column; gap: 1px; }' +
      '.jy-ex-stat-label { font-size: 11px; color: #8e8e90; }' +
      '.jy-ex-stat-value { font-size: 14px; color: #f2f2f2; font-variant-numeric: tabular-nums; }' +
      '.jy-ex-error { margin: 0 18px 10px; padding: 8px 10px; border-radius: 6px; background: rgba(245, 76, 76, .14); border: 1px solid rgba(245, 76, 76, .45); color: #ff8a80; font-size: 12px; }' +
      '.jy-ex-foot { display: flex; justify-content: flex-end; gap: 10px; padding: 10px 18px 16px; }' +
      '.jy-ex-btn { min-width: 84px; height: 32px; padding: 0 16px; border-radius: 6px; border: 1px solid #2f2f33; background: #29292d; color: #e8e8e8; font-size: 13px; cursor: pointer; }' +
      '.jy-ex-btn:hover { background: #34343a; }' +
      '.jy-ex-btn.is-primary { background: #00c0cc; border-color: #00c0cc; color: #fff; font-weight: 600; }' +
      '.jy-ex-btn.is-primary:hover { background: #12d0dc; }' +
      '.jy-ex-btn:disabled { opacity: .45; cursor: not-allowed; }' +
      '@media (max-width: 640px) { .jy-ex-body { flex-direction: column; } .jy-ex-summary { flex: 1 1 auto; width: 100%; box-sizing: border-box; } }'
  }

  window.JianyingExport = {
    defaults: defaults,
    outputSize: outputSize,
    estimateBitrate: estimateBitrate,
    estimateSizeBytes: estimateSizeBytes,
    formatSize: formatSize,
    formatDuration: formatDuration,
    validate: validate,
    toRequest: toRequest,
    renderModal: renderModal,
    readSettings: readSettings,
    renderSummary: renderSummary,
    exportCss: exportCss
  }

  // 浏览器里首次加载时把导出弹窗样式注入 <head>；测试/无 DOM 环境跳过。
  if (typeof document !== 'undefined' && document.head && !document.getElementById('jy-export-css')) {
    var style = document.createElement('style')
    style.id = 'jy-export-css'
    style.textContent = exportCss()
    document.head.appendChild(style)
  }
})()
