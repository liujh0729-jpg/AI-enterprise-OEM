/**
 * 新媒体矩阵运营 · 线索池 视图。
 *
 * 与 AI 获客页的「线索智能」共用同一份线索池（hub/leads 后端动作），这里提供
 * 矩阵运营内的完整页面：筛选、详情、跟进推进、准/不准标注、CSV 导出。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.leadPool.kpi'] = { zh: '线索总数', en: 'Total leads' }
  hub.text['hub.leadPool.grade'] = { zh: 'A 级 / B 级 / C 级', en: 'A / B / C grade' }
  hub.text['hub.leadPool.contacted'] = { zh: '跟进中', en: 'In follow-up' }
  hub.text['hub.leadPool.won'] = { zh: '已成交', en: 'Won' }
  hub.text['hub.leadPool.empty'] = { zh: '线索池为空：在「AI 获客 → 线索智能」粘贴文本让 AI 提取，或在此导入。', en: 'The lead pool is empty: extract leads from text in AI acquisition → Lead intelligence, or import here.' }
  hub.text['hub.leadPool.import'] = { zh: '导入线索', en: 'Import leads' }
  hub.text['hub.leadPool.importHint'] = { zh: '粘贴 JSON 数组或带表头的 CSV / TSV（如：公司名称,产品,邮箱,国家,地区,阶段,金额）。', en: 'Paste a JSON array or header CSV / TSV (e.g. Company,Product,Email,Country,Region,Stage,Amount).' }
  hub.text['hub.leadPool.gradeFilter'] = { zh: '等级筛选', en: 'Grade filter' }
  hub.text['hub.leadPool.statusFilter'] = { zh: '状态筛选', en: 'Status filter' }

  var STATUS_LABELS = {
    NEW: { zh: '新线索', en: 'New' }, CONTACTED: { zh: '已触达', en: 'Contacted' },
    REPLIED: { zh: '已回复', en: 'Replied' }, QUALIFIED: { zh: '已合格', en: 'Qualified' },
    WON: { zh: '已成交', en: 'Won' }, LOST: { zh: '已流失', en: 'Lost' }, DROPPED: { zh: '已搁置', en: 'Dropped' }
  }
  var STATUS_FLOW = {
    NEW: ['CONTACTED', 'DROPPED'], CONTACTED: ['REPLIED', 'LOST', 'DROPPED'],
    REPLIED: ['QUALIFIED', 'LOST', 'DROPPED'], QUALIFIED: ['WON', 'LOST', 'DROPPED'],
    WON: [], LOST: ['CONTACTED'], DROPPED: ['CONTACTED']
  }
  var STATUS_OPTIONS = Object.keys(STATUS_LABELS)

  function statusLabel (status) {
    var entry = STATUS_LABELS[status]
    return entry ? entry.zh : status
  }

  function gradeTone (grade) {
    return grade === 'A' ? 'green' : grade === 'B' ? 'orange' : 'gray'
  }

  function state (S) {
    if (!S.hubLeadPool) S.hubLeadPool = { data: null, keyword: '', grade: '', status: '', detail: null, loading: false, importing: false, importText: '', importBusy: false }
    return S.hubLeadPool
  }

  // 支持 JSON 数组，或首行为表头的 CSV / TSV（带引号的字段也按 RFC 4180 处理）。
  function parseRows (text) {
    var trimmed = String(text || '').trim()
    if (!trimmed) return []
    if (trimmed.charAt(0) === '[') {
      var parsed = JSON.parse(trimmed)
      if (!Array.isArray(parsed)) throw new Error('JSON 必须是对象数组')
      return parsed.filter(function (row) { return row && typeof row === 'object' })
    }
    var delimiter = trimmed.indexOf('\t') !== -1 && trimmed.indexOf(',') === -1 ? '\t' : ','
    var records = []
    var fields = []
    var field = ''
    var quoted = false
    for (var i = 0; i < trimmed.length; i++) {
      var ch = trimmed.charAt(i)
      if (quoted) {
        if (ch === '"' && trimmed.charAt(i + 1) === '"') { field += '"'; i++ } else if (ch === '"') quoted = false
        else field += ch
      } else if (ch === '"') quoted = true
      else if (ch === delimiter) { fields.push(field); field = '' }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && trimmed.charAt(i + 1) === '\n') i++
        fields.push(field)
        records.push(fields)
        fields = []
        field = ''
      } else field += ch
    }
    if (field !== '' || fields.length) { fields.push(field); records.push(fields) }
    records = records.filter(function (record) { return record.some(function (cell) { return String(cell).trim() !== '' }) })
    if (records.length < 2) return []
    var header = records[0].map(function (cell) { return String(cell).trim() })
    return records.slice(1).map(function (record) {
      var row = {}
      header.forEach(function (key, index) { if (key) row[key] = record[index] === undefined ? '' : record[index] })
      return row
    })
  }

  hub.register('lead-pool', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)

    function load () {
      current.loading = true
      core.render()
      var params = new URLSearchParams()
      if (current.keyword) params.set('keyword', current.keyword)
      if (current.grade) params.set('grade', current.grade)
      if (current.status) params.set('status', current.status)
      // 后端分页：每页 20 条，页码从 1 起；不带 page 只能看到第一页。
      if (current.page && current.page > 1) params.set('page', String(current.page))
      core.api('hub/leads?' + params.toString()).then(function (data) {
        current.data = data
        // 删到末页为空时回退一页，避免停在空列表。
        var rowsNow = (data && data.rows) || []
        if (!rowsNow.length && current.page > 1) { current.page -= 1; current.data = null; load(); return }
      }).catch(function (error) {
        current.data = { rows: [], total: 0, summary: {} }
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.loading = false
        core.render()
      })
    }

    if (!current.data) {
      if (!current.loading) load()
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }

    function act (body, done) {
      core.api('hub/leads/update', body).then(function () {
        current.detail = null
        current.data = null
        if (done) done()
        load()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }

    function openDetail (id) {
      core.api('hub/leads/get?id=' + id).then(function (data) {
        current.detail = data
        core.render()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }

    function label (id, value) {
      core.api('hub/leads/feedback', { leadId: id, label: value }).then(function () {
        core.toast(t('hub.leads.saved'), 'ok')
        current.data = null
        load()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }

    var summary = current.data.summary || {}
    var byGrade = summary.byGrade || {}
    var byStatus = summary.byStatus || {}
    var followUp = (byStatus.CONTACTED || 0) + (byStatus.REPLIED || 0) + (byStatus.QUALIFIED || 0)

    var filters = h('div', { class: 'toolbar' },
      h('input', {
        type: 'search', placeholder: t('hub.leads.search'), 'aria-label': t('hub.leads.search'), value: current.keyword, style: 'flex:1;min-width:200px',
        onchange: function (event) { current.keyword = event.target.value.trim(); current.page = 1; current.data = null; core.render() }
      }),
      (function () {
        var gradeFilter = core.singleSelect([{ value: '', label: t('hub.leads.filterAll') }, { value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'C', label: 'C' }], current.grade,
          function (value) { current.grade = value; current.page = 1; current.data = null; core.render() })
        gradeFilter.setAttribute('aria-label', t('hub.leadPool.gradeFilter'))
        return gradeFilter
      })(),
      (function () {
        var statusFilter = core.singleSelect([{ value: '', label: t('hub.leads.filterAll') }].concat(STATUS_OPTIONS.map(function (status) { return { value: status, label: statusLabel(status) } })), current.status,
          function (value) { current.status = value; current.page = 1; current.data = null; core.render() })
        statusFilter.setAttribute('aria-label', t('hub.leadPool.statusFilter'))
        return statusFilter
      })(),
      h('button', { class: 'btn', onclick: function () { current.importing = !current.importing; core.render() } }, t('hub.leadPool.import')),
      h('button', { class: 'btn', onclick: function () {
        core.api('hub/leads/export').then(function (data) { core.downloadText(data.fileName, data.csv, 'text/csv') })
          .catch(function (error) { core.reportError(t('common.error'), error) })
      } }, t('hub.leads.export')))

    var importPanel = current.importing ? h('div', { class: 'panel', style: 'margin-top:12px' },
      h('div', { class: 'muted' }, t('hub.leadPool.importHint')),
      h('textarea', {
        rows: 6, style: 'width:100%;margin-top:6px', 'aria-label': t('hub.leadPool.import'), value: current.importText,
        oninput: function (event) { current.importText = event.target.value }
      }, current.importText),
      h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', disabled: current.importBusy, onclick: function () {
          var rows
          try { rows = parseRows(current.importText) } catch (error) { core.reportError(t('common.error'), error); return }
          if (!rows.length) { core.toast(t('common.none'), 'error'); return }
          current.importBusy = true
          core.render()
          core.api('hub/leads/import-rows', { rows: rows, industry: 'general', source: '手动导入' }).then(function (result) {
            core.toast('已导入线索池：新增 ' + result.created + '，合并 ' + result.merged, 'ok')
            current.importText = ''
            current.importing = false
            current.data = null
            load()
          }).catch(function (error) { core.reportError(t('common.error'), error) }).then(function () {
            current.importBusy = false
            core.render()
          })
        } }, current.importBusy ? t('common.loading') : t('hub.leadPool.import')))) : null

    var kpis = h('div', { class: 'stat-row' },
      core.statCard(t('hub.leadPool.kpi'), String(summary.total || 0)),
      core.statCard(t('hub.leadPool.grade'), (byGrade.A || 0) + ' / ' + (byGrade.B || 0) + ' / ' + (byGrade.C || 0)),
      core.statCard(t('hub.leadPool.contacted'), String(followUp)),
      core.statCard(t('hub.leadPool.won'), String(byStatus.WON || 0)))

    var rows = current.data.rows || []
    var pageNo = current.data.page || current.page || 1
    var pageSize = current.data.pageSize || 20
    var pageCount = Math.max(1, Math.ceil((current.data.total || 0) / pageSize))
    var pager = (current.data.total || 0) > pageSize
      ? h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', disabled: pageNo <= 1, onclick: function () { current.page = pageNo - 1; current.data = null; load() } }, t('hub.leads.prevPage')),
        h('span', { class: 'muted' }, pageNo + ' / ' + pageCount),
        h('button', { class: 'btn small', disabled: pageNo >= pageCount, onclick: function () { current.page = pageNo + 1; current.data = null; load() } }, t('hub.leads.nextPage')))
      : null
    var list = rows.length ? core.table([
      { title: t('hub.leads.grade'), render: function (row) { return core.badge(row.grade, gradeTone(row.grade)) } },
      { title: t('hub.leads.score'), render: function (row) { return h('strong', null, String(row.score)) } },
      { title: t('acq.nickname'), render: function (row) {
        return h('div', null, h('div', { class: 'cell-strong' }, row.name || row.contact || ('#' + row.id)),
          h('div', { class: 'muted' }, (row.industry || '') + (row.needType ? ' · ' + row.needType : '')))
      } },
      { title: t('hub.leads.quote'), render: function (row) { return h('div', { class: 'muted' }, row.quote || '—') } },
      { title: t('hub.leads.level'), render: function (row) { return core.badge(row.intentLevel, row.intentLevel === 'HIGH' ? 'green' : row.intentLevel === 'MEDIUM' ? 'orange' : 'gray') } },
      { title: t('hub.leads.status'), render: function (row) { return statusLabel(row.status) } },
      { title: t('common.actions'), render: function (row) {
        return h('div', { class: 'toolbar', style: 'margin:0' },
          h('button', { class: 'btn small primary', onclick: function () { openDetail(row.id) } }, t('hub.leads.detail')),
          h('button', { class: 'btn small', onclick: function () { label(row.id, 'GOOD') } }, t('hub.leads.good')),
          h('button', { class: 'btn small', onclick: function () { label(row.id, 'BAD') } }, t('hub.leads.bad')))
      } }
    ], rows) : h('div', { class: 'notice' }, t('hub.leadPool.empty'))

    var detail = null
    if (current.detail && current.detail.lead) {
      var lead = current.detail.lead
      var next = STATUS_FLOW[lead.status] || []
      detail = h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, (lead.name || lead.contact || ('#' + lead.id)) + ' · ' + lead.grade + ' · ' + lead.score),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { current.detail = null; core.render() } }, t('common.close'))),
        h('div', { class: 'muted' }, t('hub.leads.quote') + '：' + (lead.quote || '—')),
        lead.scoreReasons.length ? h('div', null, h('strong', null, t('hub.leads.reasons')), h('ul', null, lead.scoreReasons.map(function (reason) { return h('li', null, reason) }))) : null,
        h('div', { class: 'muted' }, t('hub.leads.words') + '：' + (lead.intentWords.join('、') || '—')),
        h('div', { class: 'muted' }, [lead.contact ? t('hub.leads.contact') + '：' + lead.contact : '', lead.region ? t('hub.leads.region') + '：' + lead.region : ''].filter(Boolean).join(' · ')),
        lead.angle ? h('div', null, h('strong', null, t('hub.leads.angle') + '：'), lead.angle) : null,
        h('div', { class: 'toolbar' },
          next.length ? h('span', { class: 'muted' }, t('hub.leads.next') + '：') : h('span', { class: 'muted' }, t('hub.leads.saved')),
          next.map(function (status) {
            return h('button', { class: 'btn small', onclick: function () { act({ id: lead.id, status: status }) } }, statusLabel(status))
          })),
        h('textarea', {
          placeholder: t('hub.leads.notes'), 'aria-label': t('hub.leads.notes'), style: 'width:100%;margin-top:8px',
          onchange: function (event) { act({ id: lead.id, notes: event.target.value }, function () { core.toast(t('hub.leads.saved'), 'ok') }) }
        }, lead.notes || ''))
    }

    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.leads.title')),
        h('div', { class: 'spacer' }),
        h('span', { class: 'muted' }, t('hub.leads.total', { count: current.data.total || 0 }))),
      filters, importPanel, kpis, list, pager, detail)
  })
})(window)
