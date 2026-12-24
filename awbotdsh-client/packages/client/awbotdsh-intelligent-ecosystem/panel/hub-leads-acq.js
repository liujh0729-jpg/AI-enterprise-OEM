/**
 * AI 获客 · 线索智能：意向词分层评分、去重合并、跟进状态机与 CSV 导出。
 *
 * 与新媒体矩阵运营共用同一份线索池（hub/leads 后端动作），这里只是 AI 获客页的入口：
 * - 粘贴文本 → 模型抽取候选线索（需先选模型）；
 * - 规则层本地评分（命中词/联系方式/地区/金额/采购阶段），每条加分都可解释；
 * - 准/不准标注会修正后续同词权重；
 * - 跟进状态只允许按状态机推进。
 *
 * 无构建步骤，保持 ES5 风格（var / function）。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.leads.title'] = { zh: '线索智能', en: 'Lead intelligence' }
  hub.text['hub.leads.hint'] = { zh: '粘贴评论文本、私信或网页内容，AI 按意向词分层提取线索；评分规则在本地可解释，准/不准标注会修正同词权重。', en: 'Paste comments, DMs or a page; AI extracts leads by intent tiers. Scoring is local and explainable, and good/bad labels adjust word weights.' }
  hub.text['hub.leads.total'] = { zh: '共 {count} 条', en: '{count} leads' }
  hub.text['hub.leads.prevPage'] = { zh: '上一页', en: 'Previous' }
  hub.text['hub.leads.nextPage'] = { zh: '下一页', en: 'Next' }
  hub.text['hub.leads.grade'] = { zh: '等级', en: 'Grade' }
  hub.text['hub.leads.score'] = { zh: '分数', en: 'Score' }
  hub.text['hub.leads.level'] = { zh: '意向', en: 'Intent' }
  hub.text['hub.leads.status'] = { zh: '状态', en: 'Status' }
  hub.text['hub.leads.industry'] = { zh: '行业词包', en: 'Industry pack' }
  hub.text['hub.leads.needType'] = { zh: '需求', en: 'Need' }
  hub.text['hub.leads.quote'] = { zh: '原话', en: 'Quote' }
  hub.text['hub.leads.reasons'] = { zh: '评分理由', en: 'Why this score' }
  hub.text['hub.leads.words'] = { zh: '命中词', en: 'Matched words' }
  hub.text['hub.leads.contact'] = { zh: '联系方式', en: 'Contact' }
  hub.text['hub.leads.region'] = { zh: '地区', en: 'Region' }
  hub.text['hub.leads.notes'] = { zh: '备注', en: 'Notes' }
  hub.text['hub.leads.angle'] = { zh: '切入建议', en: 'Angle' }
  hub.text['hub.leads.detail'] = { zh: '详情', en: 'Details' }
  hub.text['hub.leads.next'] = { zh: '推进到', en: 'Move to' }
  hub.text['hub.leads.good'] = { zh: '准', en: 'Good' }
  hub.text['hub.leads.bad'] = { zh: '不准', en: 'Not useful' }
  hub.text['hub.leads.export'] = { zh: '导出 CSV', en: 'Export CSV' }
  hub.text['hub.leads.search'] = { zh: '搜索名称 / 原话 / 联系方式', en: 'Search name, quote or contact' }
  hub.text['hub.leads.empty'] = { zh: '还没有线索：粘贴一段文本让 AI 提取。', en: 'No leads yet: paste text and let AI extract them.' }
  hub.text['hub.leads.openMatrix'] = { zh: '在矩阵运营中打开完整线索页', en: 'Open the full lead page in Matrix operations' }
  hub.text['hub.leads.filterAll'] = { zh: '全部', en: 'All' }
  hub.text['hub.leads.saved'] = { zh: '已保存', en: 'Saved' }
  hub.text['hub.leads.extractTitle'] = { zh: 'AI 提取线索', en: 'Extract leads with AI' }
  hub.text['hub.leads.extractSubmit'] = { zh: '提取并导入', en: 'Extract and import' }
  hub.text['hub.leads.text'] = { zh: '要分析的文本', en: 'Text to analyze' }
  hub.text['hub.leads.textPlaceholder'] = { zh: '例如：一段评论区、私信记录或网页正文……', en: 'e.g. a comment section, DM log or page text…' }
  hub.text['hub.leads.importTitle'] = { zh: '线索详情', en: 'Lead details' }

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

  function state (S) {
    if (!S.hubLeads) S.hubLeads = { data: null, packs: null, keyword: '', grade: '', status: '', detail: null, loading: false }
    return S.hubLeads
  }

  function statusLabel (status) {
    var entry = STATUS_LABELS[status]
    return entry ? entry.zh : status
  }

  function gradeTone (grade) {
    return grade === 'A' ? 'green' : grade === 'B' ? 'orange' : 'gray'
  }

  /**
   * AI 获客页的线索智能面板。core 来自 window.__AWBHUB__.core（marketing-app 注入）。
   */

  /** 渲染入口：marketing-app 在 acqView === 'intel' 时调用。 */
  hub.renderAcqIntel = function (core) {
    var h = core.h
    var t = core.t
    var S = core.S
    var current = state(S)

    function load () {
      current.loading = true
      core.render()
      var params = new URLSearchParams()
      if (current.keyword) params.set('keyword', current.keyword)
      if (current.grade) params.set('grade', current.grade)
      if (current.status) params.set('status', current.status)
      core.api('hub/leads?' + params.toString()).then(function (data) {
        current.data = data
      }).catch(function (error) {
        current.data = { rows: [], total: 0, summary: {} }
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.loading = false
        core.render()
      })
    }

    if (!current.packs) {
      core.api('hub/leads/packs').then(function (data) {
        current.packs = data.packs || []
        core.render()
      }).catch(function () { current.packs = [] })
    }
    if (!current.data) {
      if (!current.loading) load()
      return h('div', { class: 'notice' }, t('common.loading'))
    }

    function openExtract () {
      core.openForm({
        title: t('hub.leads.extractTitle'),
        submitText: t('hub.leads.extractSubmit'),
        fields: [
          { name: 'text', label: t('hub.leads.text'), type: 'textarea', full: true, required: true, placeholder: t('hub.leads.textPlaceholder') },
          { name: 'industry', label: t('hub.leads.industry'), type: 'select', value: 'general', options: (current.packs || []).map(function (pack) { return { value: pack.key, label: pack.name } }) },
          { name: 'max', label: t('acq.importCount'), type: 'number', value: 10, min: 1, max: 30 },
          core.modelField()
        ],
        onSubmit: async function (values) {
          var model = core.pickedModel(values)
          if (!model) throw new Error(t('ai.modelMissing'))
          await core.api('hub/leads/extract', { text: values.text, industry: values.industry, max: values.max || 10, model: model })
          current.data = null
          load()
          core.toast(t('hub.leads.saved'), 'ok')
        }
      })
    }

    function openDetail (id) {
      core.api('hub/leads/get?id=' + id).then(function (data) {
        current.detail = data
        core.render()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }

    var summary = current.data.summary || {}
    var byGrade = summary.byGrade || {}
    var toolbar = h('div', { class: 'toolbar' },
      h('button', { class: 'btn primary', onclick: openExtract }, '✦ ' + t('hub.leads.extractTitle')),
      h('input', {
        type: 'search', placeholder: t('hub.leads.search'), 'aria-label': t('hub.leads.search'), value: current.keyword, style: 'flex:1;min-width:200px',
        onchange: function (event) { current.keyword = event.target.value.trim(); current.data = null; core.render() }
      }),
      h('button', { class: 'btn', onclick: function () {
        core.api('hub/leads/export').then(function (data) {
          core.downloadText(data.fileName, data.csv, 'text/csv')
        }).catch(function (error) { core.reportError(t('common.error'), error) })
      } }, t('hub.leads.export')))

    var kpis = h('div', { class: 'stat-row' },
      core.statCard(t('hub.leads.total', { count: summary.total || 0 }), ''),
      core.statCard('A', String(byGrade.A || 0)),
      core.statCard('B', String(byGrade.B || 0)),
      core.statCard('C', String(byGrade.C || 0)))

    var rows = current.data.rows || []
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
    ], rows) : h('div', { class: 'notice' }, t('hub.leads.empty'))

    function label (id, value) {
      core.api('hub/leads/feedback', { leadId: id, label: value }).then(function () {
        core.toast(t('hub.leads.saved'), 'ok')
        current.data = null
        load()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }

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
            return h('button', { class: 'btn small', onclick: function () {
              core.api('hub/leads/update', { id: lead.id, status: status }).then(function () {
                current.detail = null
                current.data = null
                load()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, statusLabel(status))
          })),
        h('textarea', {
          placeholder: t('hub.leads.notes'), 'aria-label': t('hub.leads.notes'), style: 'width:100%;margin-top:8px',
          onchange: function (event) {
            core.api('hub/leads/update', { id: lead.id, notes: event.target.value }).then(function () {
              core.toast(t('hub.leads.saved'), 'ok')
            }).catch(function (error) { core.reportError(t('common.error'), error) })
          }
        }, lead.notes || ''))
    }

    return h('div', null, toolbar, kpis, list, detail)
  }
})(window)
