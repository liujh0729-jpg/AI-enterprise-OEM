/**
 * 「参考分析」节点：对一段参考视频做数值测量，先数字后画面。
 *
 * 与「视频拆解」互补：拆解用视觉模型写分镜剧本；参考分析只测量（切镜、节奏、
 * 响度、BPM），生成证据目录与接触印样，不调用任何模型、不产生模型费用。
 *
 * 接口：POST /api/drama/reverse/analyze {projectId, relative}
 * 源视频从项目资产 / 历史结果选择，也可上传本机文件（与视频拆解同一套上传接口）。
 * 结果目录由服务端决定（项目目录下的 reverse-evidence/ref-<时间>），本节点只显示。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'reference-analyze'
  var VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|flv|wmv|mpe?g)$/i

  /** 节点私有状态：源列表、分析中、结果与提示都留在这里。 */
  var st = {
    projectId: '',
    sources: null,
    listLoading: false,
    listError: '',
    busy: false,
    result: null,
    error: ''
  }

  function bag() {
    var configs = (DP.state && DP.state.configs) || {}
    var nodeBag = configs[NODE] || {}
    return nodeBag[NODE] || {}
  }

  function cfg(key) {
    var value = bag()[key]
    return value === undefined || value === null ? '' : String(value)
  }

  function store(key, value) {
    if (typeof DP.storeNodeConfig === 'function') DP.storeNodeConfig(NODE, key, value)
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function textOf(error) {
    return error && error.message ? error.message : String(error)
  }

  function esc(value) {
    return DP.esc(value === undefined || value === null ? '' : String(value))
  }

  /* ── 源视频：项目资产 + 历史结果里的视频 ───────────────────────── */

  function addSource(list, seen, relative, label) {
    var rel = String(relative || '')
    if (!rel || !VIDEO_EXT.test(rel) || seen[rel]) return
    seen[rel] = true
    list.push({ relative: rel, label: label || rel.split('/').pop() || rel })
  }

  function collect(value, list, seen, depth) {
    if (depth > 6 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(function (row) { collect(row, list, seen, depth + 1) })
      return
    }
    Object.keys(value).forEach(function (key) {
      var item = value[key]
      if (key === 'relative' && typeof item === 'string') addSource(list, seen, item, '')
      else if (item !== null && typeof item === 'object') collect(item, list, seen, depth + 1)
    })
  }

  function loadSources(project) {
    if (!project || st.listLoading) return
    st.listLoading = true
    st.listError = ''
    st.sources = null
    var projectId = project.id
    Promise.all([
      DP.api('/assets?id=' + encodeURIComponent(projectId)).catch(function () { return null }),
      DP.api('/tools/tasks?projectId=' + encodeURIComponent(projectId)).catch(function () { return { tasks: [] } })
    ]).then(function (rows) {
      st.listLoading = false
      if (st.projectId !== projectId) return
      var list = []
      var seen = {}
      collect(rows[0], list, seen, 0)
      collect((rows[1] && rows[1].tasks) || [], list, seen, 0)
      st.sources = list
      render()
    }).catch(function (error) {
      st.listLoading = false
      st.listError = textOf(error)
      render()
    })
  }

  function ensureProject(project) {
    if (!project || st.projectId === project.id) return
    st.projectId = project.id
    st.sources = null
    st.result = null
    st.error = ''
  }

  /* ── 分析 ─────────────────────────────────────────────────────── */

  function analyze() {
    var project = DP.projectOf ? DP.projectOf() : null
    var relative = cfg('source')
    if (!project || !relative || st.busy) return
    st.busy = true
    st.error = ''
    st.result = null
    render()
    DP.api('/reverse/analyze', { projectId: project.id, relative: relative })
      .then(function (result) {
        st.busy = false
        st.result = result
        render()
      })
      .catch(function (error) {
        st.busy = false
        st.error = textOf(error)
        render()
      })
  }

  function upload(file) {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project || !file || st.busy) return
    st.busy = true
    st.error = ''
    render()
    DP.upload('/tools/upload', file, {
      name: file.name || 'video.mp4',
      query: 'projectId=' + encodeURIComponent(project.id),
      contentType: 'application/octet-stream'
    }).then(function (saved) {
      st.busy = false
      if (!saved || !saved.relative) {
        st.error = DP.t('node.raUploadEmpty')
        render()
        return
      }
      store('source', saved.relative)
      if (!st.sources) st.sources = []
      st.sources.unshift({ relative: saved.relative, label: saved.name || saved.relative.split('/').pop() })
      render()
    }).catch(function (error) {
      st.busy = false
      st.error = DP.t('node.raUploadFailed', { error: textOf(error) })
      render()
    })
  }

  /* ── 渲染 ─────────────────────────────────────────────────────── */

  function number(value, digits) {
    var n = Number(value)
    return isFinite(n) ? n.toFixed(digits === undefined ? 2 : digits) : '—'
  }

  function resultHtml() {
    var result = st.result
    if (!result) return ''
    var rows = [
      [DP.t('node.raDuration'), number(result.duration) + ' s'],
      [DP.t('node.raSize'), esc(result.width) + '×' + esc(result.height) + ' @ ' + number(result.fps) + ' fps'],
      [DP.t('node.raShots'), esc(result.shotCount) + ' · ' + DP.t('node.raAverage', { seconds: number(result.averageShotSec) })],
      [DP.t('node.raMedian'), number(result.medianShotSec) + ' s'],
      [DP.t('node.raLoudness'), result.loudnessLufs === null || result.loudnessLufs === undefined ? '—' : number(result.loudnessLufs, 1) + ' LUFS'],
      [DP.t('node.raTempo'), result.tempoBpm === null || result.tempoBpm === undefined ? '—' : number(result.tempoBpm, 0) + ' BPM'],
      [DP.t('node.raEvidence'), esc(result.evidenceDir)]
    ]
    var urls = Array.isArray(result.sheetUrls) ? result.sheetUrls : []
    return '<div class="cv-preview" style="margin-top:6px"><strong>' + DP.t('node.raDone') + '</strong>' +
      '<table style="width:100%;font-size:12px;margin-top:4px">' +
      rows.map(function (row) { return '<tr><td style="opacity:.7;white-space:nowrap">' + row[0] + '</td><td>' + row[1] + '</td></tr>' }).join('') +
      '</table>' +
      (urls.length
        ? '<div style="font-size:12px;margin-top:6px">' + DP.t('node.raSheets', { count: urls.length }) + '</div>' +
          '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:6px;margin-top:4px">' +
          urls.map(function (url) {
            return '<a href="' + esc(url) + '" target="_blank" rel="noopener" title="' + esc(url) + '">' +
              '<img src="' + esc(url) + '" alt="" loading="lazy" style="width:100%;border-radius:6px;border:1px solid rgba(127,127,127,.25)" />' +
              '</a>'
          }).join('') + '</div>'
        : '<div style="font-size:12px;margin-top:6px;opacity:.7">' + DP.t('node.raNoSheets') + '</div>') +
      '<div style="font-size:12px;margin-top:4px;opacity:.7">' + DP.t('node.raNextStep') + '</div></div>'
  }

  function body(project) {
    if (!project) return '<div class="cv-preview">' + esc(DP.t('node.raNeedProject')) + '</div>'
    ensureProject(project)
    if (st.sources === null && !st.listLoading) loadSources(project)
    var rows = st.sources || []
    var source = cfg('source')
    var options = ['<option value="">' + esc(DP.t('node.raSourcePlaceholder')) + '</option>'].concat(rows.map(function (row) {
      return '<option value="' + esc(row.relative) + '"' + (row.relative === source ? ' selected' : '') + '>' + esc(row.label) + '</option>'
    }))
    return '<div style="display:flex;flex-direction:column;gap:8px">' +
      '<div style="display:flex;gap:6px;align-items:center">' +
      '<select class="dp-field-input" data-node-config="' + NODE + '" data-key="source" style="flex:1;min-width:0">' + options.join('') + '</select>' +
      '<label class="btn small" style="cursor:pointer">' + esc(DP.t('node.raUpload')) +
      '<input type="file" accept="video/*" data-ra-upload style="display:none" />' +
      '</label>' +
      '</div>' +
      '<div style="display:flex;gap:6px;align-items:center">' +
      '<button class="btn small primary" data-act="node:' + NODE + ':analyze"' + (source && !st.busy ? '' : ' disabled') + (st.busy ? ' aria-busy="true"' : '') + '>' + esc(st.busy ? DP.t('node.raRunning') : DP.t('node.raRun')) + '</button>' +
      '<span style="font-size:12px;opacity:.7">' + esc(DP.t('node.raHint')) + '</span>' +
      '</div>' +
      (st.listError ? '<div class="message error">' + esc(st.listError) + '</div>' : '') +
      (st.error ? '<div class="message error">' + esc(st.error) + '</div>' : '') +
      (st.busy ? '<div class="cv-preview" role="status" aria-live="polite"><span class="cv-running-dot"></span> ' + esc(DP.t('node.raBusy')) + '</div>' : resultHtml()) +
      '</div>'
  }

  /* ── 交互 ─────────────────────────────────────────────────────── */

  document.addEventListener('change', function (event) {
    var target = event.target
    if (!target || !target.matches) return
    if (target.matches('input[data-ra-upload]')) {
      var file = target.files && target.files[0]
      target.value = ''
      if (!file) return
      var type = String(file.type || '')
      var name = String(file.name || '')
      if ((type && type.indexOf('video/') !== 0) || (!type && !VIDEO_EXT.test(name))) {
        st.error = DP.t('node.raUnsupported', { name: name })
        render()
        return
      }
      upload(file)
      return
    }
    if (target.matches('select[data-node-config="' + NODE + '"]')) {
      store(target.getAttribute('data-key') || '', target.value)
      render()
    }
  })

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.referenceAnalyze',
      icon: NODE,
      x: 1700,
      y: 1240,
      w: 640,
      h: 420,
      surface: 'panel',
      order: 115
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17h4l3-9 4 13 3-8h4"/></svg>',
    body: body,
    fields: [
      { key: 'source', type: 'text', label: 'node.raSource', placeholder: 'node.raSourcePlaceholder' }
    ],
    actions: {
      analyze: analyze
    },
    locales: {
      zh: {
        'node.referenceAnalyze': '参考分析',
        'node.raSource': '视频源',
        'node.raSourcePlaceholder': '从项目资产 / 结果选择视频',
        'node.raUpload': '上传视频',
        'node.raUploadEmpty': '上传响应里没有文件路径',
        'node.raUploadFailed': '上传失败：{error}',
        'node.raUnsupported': '不支持的文件类型：{name}（只接受视频）',
        'node.raNeedProject': '请先在画布上选择项目',
        'node.raRun': '开始分析',
        'node.raRunning': '分析中…',
        'node.raHint': '只测量：切镜、节奏、响度、BPM，不调用模型、不产生模型费用',
        'node.raBusy': '正在测量视频，长视频可能需要几分钟…',
        'node.raDone': '分析完成',
        'node.raDuration': '时长',
        'node.raSize': '分辨率',
        'node.raShots': '镜头',
        'node.raAverage': '平均 {seconds}s/镜',
        'node.raMedian': '中位镜头长度',
        'node.raLoudness': '响度',
        'node.raTempo': '速度',
        'node.raEvidence': '证据目录',
        'node.raSheets': '已生成 {count} 张印样/概览图',
        'node.raNoSheets': '未生成印样（需要 ffmpeg；可到「应用设置 → 环境监测」安装）',
        'node.raNextStep': '下一步：用证据目录做拆解、查询或配方验证。'
      },
      en: {
        'node.referenceAnalyze': 'Reference analysis',
        'node.raSource': 'Video source',
        'node.raSourcePlaceholder': 'Pick a project asset or result',
        'node.raUpload': 'Upload video',
        'node.raUploadEmpty': 'Upload response has no file path',
        'node.raUploadFailed': 'Upload failed: {error}',
        'node.raUnsupported': 'Unsupported file type: {name} (video only)',
        'node.raNeedProject': 'Select a project on the canvas first',
        'node.raRun': 'Analyze',
        'node.raRunning': 'Analyzing…',
        'node.raHint': 'Measurement only: cuts, pace, loudness, BPM - no model calls, no model cost',
        'node.raBusy': 'Measuring the video; long videos can take a few minutes…',
        'node.raDone': 'Analysis complete',
        'node.raDuration': 'Duration',
        'node.raSize': 'Resolution',
        'node.raShots': 'Shots',
        'node.raAverage': 'avg {seconds}s/shot',
        'node.raMedian': 'Median shot length',
        'node.raLoudness': 'Loudness',
        'node.raTempo': 'Tempo',
        'node.raEvidence': 'Evidence folder',
        'node.raSheets': '{count} sheet/overview images generated',
        'node.raNoSheets': 'No sheets (ffmpeg is required; install it in Settings → Environment)',
        'node.raNextStep': 'Next: use the evidence folder for teardown, queries or a recipe.'
      }
    }
  })
})()
