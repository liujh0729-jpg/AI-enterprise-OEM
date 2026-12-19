/**
 * 新媒体矩阵运营 · 报表与洞察 视图。
 *
 * 报表：按平台汇总近 7/30/90 天的作品与互动，可导出 CSV/JSON 并保存进数字资产仓库。
 * 洞察：话题效率榜、黑马作品、时长体裁分布、多账号推流重合。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.rp.title'] = { zh: '报表与洞察', en: 'Reports & insights' }
  hub.text['hub.rp.reportTab'] = { zh: '数据报表', en: 'Report' }
  hub.text['hub.rp.insightTab'] = { zh: '选题洞察', en: 'Insights' }
  hub.text['hub.rp.range'] = { zh: '时间范围', en: 'Range' }
  hub.text['hub.rp.export'] = { zh: '导出', en: 'Export' }
  hub.text['hub.rp.save'] = { zh: '保存到数字资产', en: 'Save to assets' }
  hub.text['hub.rp.platform'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.rp.accounts'] = { zh: '账号', en: 'Accounts' }
  hub.text['hub.rp.works'] = { zh: '作品', en: 'Works' }
  hub.text['hub.rp.plays'] = { zh: '播放', en: 'Plays' }
  hub.text['hub.rp.likes'] = { zh: '点赞', en: 'Likes' }
  hub.text['hub.rp.comments'] = { zh: '评论', en: 'Comments' }
  hub.text['hub.rp.topics'] = { zh: '话题效率榜', en: 'Topic ranking' }
  hub.text['hub.rp.horses'] = { zh: '高潜黑马与爆款信号', en: 'Dark horses' }
  hub.text['hub.rp.byKind'] = { zh: '体裁分布', en: 'Format distribution' }
  hub.text['hub.rp.byDuration'] = { zh: '时长分布', en: 'Duration distribution' }
  hub.text['hub.rp.overlap'] = { zh: '多账号推流重合', en: 'Account overlap' }
  hub.text['hub.rp.generated'] = { zh: '生成于 {at}', en: 'Generated {at}' }

  function state (S) {
    if (!S.hubReport) S.hubReport = { tab: 'report', range: '7d', report: null, insights: null, platform: '', exportContent: '', exportName: '' }
    return S.hubReport
  }

  hub.register('report', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    var reload = function () { current.report = null; current.insights = null; core.render() }
    if (!current.report) {
      core.api('hub/report?range=' + current.range).then(function (data) { current.report = data }).catch(function (error) { current.report = { rows: [], totals: {}, ranges: [] }; core.reportError(t('common.error'), error) }).then(core.render)
    }
    if (!current.insights) {
      core.api('hub/insights?platform=' + encodeURIComponent(current.platform || '')).then(function (data) { current.insights = data }).catch(function () { current.insights = { topics: [], horses: [], byKind: {}, byDuration: {}, overlap: { coOccurred: 0, pairs: [] } } }).then(core.render)
    }
    var report = current.report || {}
    var insights = current.insights || {}
    var totals = report.totals || {}
    var rangeSelect = core.singleSelect((report.ranges || [{ value: '7d', label: '近 7 天' }, { value: '30d', label: '近 30 天' }, { value: '90d', label: '近 90 天' }]).map(function (item) { return { value: item.value, label: item.label } }), current.range, function (value) { current.range = value; reload() })
    var reportView = h('div', null,
      h('div', { class: 'toolbar' },
        h('span', null, t('hub.rp.range') + '：'), rangeSelect,
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () {
          core.api('hub/report/export', { format: 'csv' }).then(function (data) {
            current.exportContent = data.content
            current.exportName = data.fileName
            core.downloadText(data.fileName, data.content, 'text/csv')
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, t('hub.rp.export')),
        h('button', { class: 'btn small primary', disabled: !current.exportContent, onclick: function () {
          core.api('hub/report/save', { fileName: current.exportName, content: current.exportContent }).then(function (result) {
            core.toast('已保存：' + result.path, 'ok')
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, t('hub.rp.save'))),
      h('div', { class: 'stat-grid', style: 'margin-top:8px' },
        core.statCard(t('hub.rp.works'), String(totals.works || 0)),
        core.statCard(t('hub.rp.plays'), String(totals.plays || 0)),
        core.statCard(t('hub.rp.likes'), String(totals.likes || 0)),
        core.statCard(t('hub.rp.comments'), String(totals.comments || 0))),
      (report.rows || []).length ? core.table([
        { title: t('hub.rp.platform'), render: function (row) { return (hub.platform(row.platform) || {}).label || row.platform } },
        { title: t('hub.rp.accounts'), render: function (row) { return String(row.accounts) } },
        { title: t('hub.rp.works'), render: function (row) { return String(row.works) } },
        { title: t('hub.rp.plays'), render: function (row) { return String(row.plays) } },
        { title: t('hub.rp.likes'), render: function (row) { return String(row.likes) } },
        { title: t('hub.rp.comments'), render: function (row) { return String(row.comments) } }
      ], report.rows) : h('div', { class: 'notice' }, t('common.none')),
      report.generatedAt ? h('div', { class: 'muted' }, t('hub.rp.generated', { at: report.generatedAt.slice(0, 19).replace('T', ' ') })) : null)
    var insightView = h('div', null,
      h('div', { class: 'toolbar' }, h('span', null, t('hub.rp.platform') + '：'),
        core.singleSelect([{ value: '', label: '全部平台' }].concat((hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })), current.platform, function (value) { current.platform = value; reload() })),
      h('h4', { class: 'section-title' }, t('hub.rp.topics')),
      (insights.topics || []).length ? core.table([
        { title: '话题', render: function (row) { return row.topic } },
        { title: '作品', render: function (row) { return String(row.count) } },
        { title: '播放', render: function (row) { return String(row.plays) } },
        { title: '效率分', render: function (row) { return String(row.score) } }
      ], insights.topics) : h('div', { class: 'notice' }, t('common.none')),
      h('h4', { class: 'section-title' }, t('hub.rp.horses')),
      (insights.horses || []).length ? core.table([
        { title: '作品', render: function (row) { return row.title } },
        { title: '平台', render: function (row) { return (hub.platform(row.platform) || {}).label || row.platform } },
        { title: '播放', render: function (row) { return String(row.plays) } },
        { title: '倍数', render: function (row) { return row.ratio + '×' } }
      ], insights.horses) : h('div', { class: 'notice' }, t('common.none')),
      h('div', { style: 'display:flex;gap:16px;margin-top:8px' },
        h('div', { style: 'flex:1' }, h('h4', { class: 'section-title' }, t('hub.rp.byKind')), distributionList(h, insights.byKind || {})),
        h('div', { style: 'flex:1' }, h('h4', { class: 'section-title' }, t('hub.rp.byDuration')), distributionList(h, insights.byDuration || {}))),
      h('h4', { class: 'section-title' }, t('hub.rp.overlap')),
      h('div', { class: 'muted' }, '多号共现作品：' + ((insights.overlap && insights.overlap.coOccurred) || 0)),
      (insights.overlap && insights.overlap.pairs || []).slice(0, 10).map(function (pair) {
        return h('div', { class: 'muted' }, pair.a + ' ↔ ' + pair.b + '：' + pair.count)
      }))
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 8px' }, t('hub.rp.title')),
      h('div', { class: 'tabs' },
        h('button', { class: 'tab' + (current.tab === 'report' ? ' active' : ''), onclick: function () { current.tab = 'report'; core.render() } }, t('hub.rp.reportTab')),
        h('button', { class: 'tab' + (current.tab === 'insight' ? ' active' : ''), onclick: function () { current.tab = 'insight'; core.render() } }, t('hub.rp.insightTab'))),
      h('div', { style: 'margin-top:8px' }, current.tab === 'insight' ? insightView : reportView))
  })

  function distributionList (h, map) {
    var keys = Object.keys(map)
    if (!keys.length) return h('div', { class: 'notice' }, '—')
    var max = Math.max.apply(null, keys.map(function (key) { return map[key] }))
    return h('div', null, keys.map(function (key) {
      return h('div', { style: 'display:flex;align-items:center;gap:6px;margin:2px 0' },
        h('span', { style: 'min-width:56px' }, key),
        h('div', { style: 'flex:1;background:#eee;border-radius:3px;height:8px' }, h('div', { style: 'width:' + Math.round(map[key] / max * 100) + '%;background:#ff2442;height:100%;border-radius:3px' })),
        h('span', { class: 'muted' }, map[key]))
    }))
  }
})(window)
