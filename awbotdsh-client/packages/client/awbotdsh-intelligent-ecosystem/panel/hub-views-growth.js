/**
 * 新媒体矩阵运营 · 增长监控 视图。
 *
 * 复刻 CreatorHub 的 growth-monitor：四 KPI、四个 Tab（监控任务 / 数据与趋势 /
 * 账号健康 / 预警记录）、新建/编辑监控与趋势图。采样由后端打开作品页读取。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.gr.title'] = { zh: '增长监控', en: 'Growth monitor' }
  hub.text['hub.gr.kpiRunning'] = { zh: '运行中任务', en: 'Running tasks' }
  hub.text['hub.gr.kpiRunningHint'] = { zh: '共 {total} 个 · 暂停 {paused}', en: '{total} total · {paused} paused' }
  hub.text['hub.gr.kpiTracked'] = { zh: '追踪作品数', en: 'Tracked works' }
  hub.text['hub.gr.kpiTrackedHint'] = { zh: '{errors} 个任务最近采集有报错', en: '{errors} tasks errored recently' }
  hub.text['hub.gr.kpiNoDirty'] = { zh: '采集失败不写脏点', en: 'Failed samples are not stored' }
  hub.text['hub.gr.kpiSnapshots'] = { zh: '历史有效快照', en: 'Valid snapshots' }
  hub.text['hub.gr.kpiSnapshotsHint'] = { zh: '自动保留近 90 天记录', en: 'Keeps 90 days' }
  hub.text['hub.gr.kpiAlerts'] = { zh: '近 24 小时预警', en: 'Alerts in 24h' }
  hub.text['hub.gr.kpiAlertsHint'] = { zh: '飞书 / 钉钉 / Bark / TG', en: 'Feishu / DingTalk / Bark / TG' }
  hub.text['hub.gr.tabTasks'] = { zh: '监控任务', en: 'Tasks' }
  hub.text['hub.gr.tabTrends'] = { zh: '数据与趋势', en: 'Data & trends' }
  hub.text['hub.gr.tabHealth'] = { zh: '账号健康', en: 'Account health' }
  hub.text['hub.gr.tabAlerts'] = { zh: '预警记录', en: 'Alerts' }
  hub.text['hub.gr.search'] = { zh: '搜索任务 / 账号', en: 'Search tasks' }
  hub.text['hub.gr.export'] = { zh: '导出', en: 'Export' }
  hub.text['hub.gr.refresh'] = { zh: '刷新状态', en: 'Refresh' }
  hub.text['hub.gr.empty'] = { zh: '还没有作品增长监控任务', en: 'No growth monitor yet' }
  hub.text['hub.gr.emptyHint'] = { zh: '新建监控后，插件会按间隔读取作品播放 / 点赞，按滑动窗口规则预警。', en: 'After creating a monitor, the plugin samples plays and likes and alerts on sliding-window rules.' }
  hub.text['hub.gr.newFirst'] = { zh: '新建第一个增长监控', en: 'Create the first monitor' }
  hub.text['hub.gr.runNow'] = { zh: '立即执行一次实时采集', en: 'Run a live sample now' }
  hub.text['hub.gr.edit'] = { zh: '编辑', en: 'Edit' }
  hub.text['hub.gr.delete'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.gr.deleteTitle'] = { zh: '删除增长监控任务', en: 'Delete growth monitor' }
  hub.text['hub.gr.deleteConfirm'] = { zh: '删除增长监控任务「{name}」？此操作不可恢复。', en: 'Delete growth monitor "{name}"? This cannot be undone.' }
  hub.text['hub.gr.pause'] = { zh: '暂停', en: 'Pause' }
  hub.text['hub.gr.resume'] = { zh: '恢复', en: 'Resume' }
  hub.text['hub.gr.newWatch'] = { zh: '新建增长监控', en: 'New growth monitor' }
  hub.text['hub.gr.workUrl'] = { zh: '目标作品链接', en: 'Target work URL' }
  hub.text['hub.gr.interval'] = { zh: '检查频率', en: 'Interval' }
  hub.text['hub.gr.ruleMetric'] = { zh: '指标', en: 'Metric' },
  hub.text['hub.gr.ruleCondition'] = { zh: '条件', en: 'Condition' }
  hub.text['hub.gr.ruleThreshold'] = { zh: '阈值', en: 'Threshold' }
  hub.text['hub.gr.ruleWindow'] = { zh: '滑动窗口（分钟）', en: 'Window (min)' }
  hub.text['hub.gr.addRule'] = { zh: '添加规则', en: 'Add rule' }
  hub.text['hub.gr.save'] = { zh: '保存监控', en: 'Save monitor' }
  hub.text['hub.gr.trendCompare'] = { zh: '多作品同屏趋势对比（已选 {count} 条）', en: 'Multi-work trend ({count} selected)' }
  hub.text['hub.gr.range'] = { zh: '时间范围', en: 'Range' }
  hub.text['hub.gr.exportCsv'] = { zh: '导出单作品 CSV', en: 'Export work CSV' }
  hub.text['hub.gr.exportExcel'] = { zh: '导出 Excel 报表', en: 'Export Excel' }
  hub.text['hub.gr.noData'] = { zh: '暂无快照：运行一次采集后出现趋势。', en: 'No snapshot yet: run a sample to see the trend.' }
  hub.text['hub.gr.colAt'] = { zh: '时间', en: 'Time' }
  hub.text['hub.gr.colMetric'] = { zh: '指标', en: 'Metric' }
  hub.text['hub.gr.colDetail'] = { zh: '详情', en: 'Detail' }
  hub.text['hub.gr.colPushed'] = { zh: '已推送', en: 'Pushed' }
  hub.text['hub.gr.bindAccount'] = { zh: '绑定账号', en: 'Bind account' }

  function state (S) {
    if (!S.hubGrowth) S.hubGrowth = { data: null, tab: 'tasks', keyword: '', platform: '', status: '', form: false, rules: [{ metric: 'plays', condition: 'deltaOver', threshold: 1000, windowMinutes: 60 }], selected: {} }
    return S.hubGrowth
  }

  hub.register('growth', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    var reload = function () { current.data = null; core.render() }
    if (!current.data) {
      core.api('hub/growth?tab=' + current.tab).then(function (data) {
        current.data = data
        core.render()
      }).catch(function (error) {
        current.data = { kpi: {}, metrics: [], conditions: [], tasks: [], snapshots: [], alerts: [], health: [] }
        core.reportError(t('common.error'), error)
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = current.data
    var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
    var kpi = data.kpi || {}
    var tasks = (data.tasks || []).filter(function (row) {
      if (scope && row.platform !== scope) return false
      if (current.platform && row.platform !== current.platform) return false
      if (current.status && row.status !== current.status) return false
      if (current.keyword && (row.title + ' ' + row.workUrl).indexOf(current.keyword) < 0) return false
      return true
    })
    var tab = function (key, label) {
      return h('button', { class: 'tab' + (current.tab === key ? ' active' : ''), onclick: function () { current.tab = key; reload() } }, label)
    }
    var runAction = function (action, body) {
      core.api(action, body).then(reload).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var tasksView = function () {
      if (!tasks.length) {
        return h('div', { class: 'notice' },
          h('strong', null, t('hub.gr.empty')),
          h('div', { class: 'muted' }, t('hub.gr.emptyHint')),
          h('div', { class: 'toolbar', style: 'margin-top:6px' },
            h('button', { class: 'btn small primary', onclick: function () { current.form = true; core.render() } }, t('hub.gr.newFirst'))))
      }
      return h('div', null, tasks.map(function (task) {
        return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
          h('div', { class: 'toolbar' },
            core.badge(task.status === 'RUNNING' ? '运行中' : '已暂停', task.status === 'RUNNING' ? 'green' : 'gray'),
            h('strong', null, task.title || task.workUrl),
            h('span', { class: 'muted' }, task.interval),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () {
              // 立即采集：显示采样结果（播放/点赞/评论）或失败原因。
              core.api('hub/growth/run', { id: task.id }).then(function (result) {
                if (result && result.sampled) {
                  core.toast('已采样：播放 ' + result.plays + ' · 点赞 ' + result.likes + ' · 评论 ' + result.comments + ((result.alerts || []).length ? ' · 触发 ' + result.alerts.length + ' 条预警' : ''), 'ok')
                } else {
                  core.toast((result && result.hint) || '没有读到数据', 'error')
                }
                reload()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.gr.runNow')),
            h('button', { class: 'btn small', onclick: function () { current.form = true; core.S.hubGrowthUrl = task.workUrl; core.render() } }, t('hub.gr.edit')),
            h('button', { class: 'btn small', onclick: function () { runAction('hub/growth/toggle', { id: task.id }) } }, task.status === 'RUNNING' ? t('hub.gr.pause') : t('hub.gr.resume')),
            h('button', { class: 'btn small danger', onclick: function () {
              core.confirmDialog(t('hub.gr.deleteTitle'), t('hub.gr.deleteConfirm', { name: task.title || task.workUrl || ('#' + task.id) })).then(function (yes) {
                if (!yes) return
                core.api('hub/growth/delete', { id: task.id }).then(function () {
                  core.toast(t('common.deleted'), 'ok')
                  reload()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t('hub.gr.delete'))),
          h('div', { class: 'muted', style: 'margin-top:4px' }, t('hub.gr.colAt') + ' ' + ((task.lastRunAt || '').slice(0, 16) || '—') + ' · ' + (task.rules || []).length + ' 条规则'))
      }))
    }
    var trendsView = function () {
      var snapshots = data.snapshots || []
      return h('div', null,
        h('div', { class: 'toolbar' },
          h('span', { class: 'muted' }, t('hub.gr.trendCompare', { count: Object.keys(current.selected).filter(function (key) { return current.selected[key] }).length })),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { exportCsv(core, snapshots, 'growth.csv') } }, t('hub.gr.exportCsv')),
          h('button', { class: 'btn small', onclick: function () { exportCsv(core, snapshots, 'growth-report.csv') } }, t('hub.gr.exportExcel'))),
        snapshots.length ? trendChart(h, t, snapshots) : h('div', { class: 'notice' }, t('hub.gr.noData')))
    }
    var healthView = function () {
      return h('div', null,
        h('div', { class: 'toolbar' }, h('button', { class: 'btn small', onclick: reload }, t('hub.gr.refresh'))),
        (data.health || []).length ? core.table([
          { title: '任务', render: function (row) { return row.title } },
          { title: '平台', render: function (row) { return row.platform || '—' } },
          { title: '状态', render: function (row) { return row.status } },
          { title: t('hub.gr.colAt'), render: function (row) { return (row.lastRunAt || '').slice(0, 16) || '—' } }
        ], data.health) : h('div', { class: 'notice' }, t('common.none')))
    }
    var alertsView = function () {
      var alerts = data.alerts || []
      return alerts.length ? core.table([
        { title: t('hub.gr.colAt'), render: function (row) { return (row.at || '').slice(0, 19).replace('T', ' ') } },
        { title: t('hub.gr.colMetric'), render: function (row) { return row.metric } },
        { title: t('hub.gr.colDetail'), render: function (row) { return row.detail } },
        { title: t('hub.gr.colPushed'), render: function (row) { return (row.pushed || []).join('、') || '—' } }
      ], alerts) : h('div', { class: 'notice' }, t('common.none'))
    }
    var formView = function () {
      if (!current.form) return null
      var rule = current.rules[0]
      var setRule = function (key, value) { rule[key] = value; core.render() }
      var workUrl = core.S.hubGrowthUrl || ''
      return h('div', { class: 'panel', style: 'margin-top:10px' },
        h('h3', { style: 'margin:0 0 8px' }, t('hub.gr.newWatch')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field full' }, h('label', { 'for': 'growth-work-url' }, t('hub.gr.workUrl')),
            h('input', { id: 'growth-work-url', type: 'text', 'aria-label': t('hub.gr.workUrl'), value: workUrl, onchange: function (event) { core.S.hubGrowthUrl = event.target.value } })),
          h('div', { class: 'field' }, h('label', { 'for': 'growth-interval' }, t('hub.gr.interval')),
            h('input', { id: 'growth-interval', type: 'text', 'aria-label': t('hub.gr.interval'), value: core.S.hubGrowthInterval || '每 30 分钟', onchange: function (event) { core.S.hubGrowthInterval = event.target.value } })),
          h('div', { class: 'field' }, h('label', { 'for': 'growth-rule-metric' }, t('hub.gr.ruleMetric')),
            (function () {
              var metricSelect = core.singleSelect((data.metrics || []).map(function (item) { return { value: item.value, label: item.label } }), rule.metric, function (value) { setRule('metric', value) })
              metricSelect.id = 'growth-rule-metric'
              metricSelect.setAttribute('aria-label', t('hub.gr.ruleMetric'))
              return metricSelect
            })()),
          h('div', { class: 'field' }, h('label', { 'for': 'growth-rule-condition' }, t('hub.gr.ruleCondition')),
            (function () {
              var conditionSelect = core.singleSelect((data.conditions || []).map(function (item) { return { value: item.value, label: item.label } }), rule.condition, function (value) { setRule('condition', value) })
              conditionSelect.id = 'growth-rule-condition'
              conditionSelect.setAttribute('aria-label', t('hub.gr.ruleCondition'))
              return conditionSelect
            })()),
          h('div', { class: 'field' }, h('label', { 'for': 'growth-rule-threshold' }, t('hub.gr.ruleThreshold')),
            h('input', { id: 'growth-rule-threshold', type: 'number', 'aria-label': t('hub.gr.ruleThreshold'), min: 0, value: rule.threshold, onchange: function (event) { setRule('threshold', Number(event.target.value) || 0) } })),
          h('div', { class: 'field' }, h('label', { 'for': 'growth-rule-window' }, t('hub.gr.ruleWindow')),
            h('input', { id: 'growth-rule-window', type: 'number', 'aria-label': t('hub.gr.ruleWindow'), min: 1, value: rule.windowMinutes, onchange: function (event) { setRule('windowMinutes', Number(event.target.value) || 60) } }))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' },
          h('button', { class: 'btn small', onclick: function () { current.form = false; core.render() } }, t('common.cancel')),
          h('button', { class: 'btn primary', onclick: function () {
            var url = core.S.hubGrowthUrl || ''
            if (!url.trim()) { core.toast(t('modal.required'), 'error'); return }
            core.api('hub/growth/watch', { platform: core.S.hub.platform === 'all' ? '' : core.S.hub.platform, workUrl: url, title: url.slice(0, 60), interval: core.S.hubGrowthInterval || '每 30 分钟', rules: current.rules }).then(function () {
              current.form = false
              core.toast(t('common.saved'), 'ok')
              reload()
            }).catch(function (error) { core.reportError(t('common.error'), error) })
          } }, t('hub.gr.save'))))
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.gr.title')),
        h('div', { class: 'spacer' }),
        h('input', { type: 'search', placeholder: t('hub.gr.search'), 'aria-label': t('hub.gr.search'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } }),
        h('button', { class: 'btn small primary', onclick: function () { current.form = true; core.render() } }, t('hub.gr.newWatch'))),
      h('div', { class: 'stat-grid' },
        core.statCard(t('hub.gr.kpiRunning'), String(kpi.running || 0), t('hub.gr.kpiRunningHint', { total: kpi.tracked || 0, paused: kpi.paused || 0 })),
        core.statCard(t('hub.gr.kpiTracked'), String(kpi.tracked || 0), t('hub.gr.kpiTrackedHint', { errors: kpi.errors || 0 })),
        core.statCard(t('hub.gr.kpiSnapshots'), String(kpi.snapshots || 0), t('hub.gr.kpiSnapshotsHint')),
        core.statCard(t('hub.gr.kpiAlerts'), String(kpi.alerts24h || 0), t('hub.gr.kpiAlertsHint'))),
      h('div', { class: 'tabs', style: 'margin-top:10px' },
        tab('tasks', t('hub.gr.tabTasks')), tab('trends', t('hub.gr.tabTrends')), tab('health', t('hub.gr.tabHealth')), tab('alerts', t('hub.gr.tabAlerts'))),
      h('div', { style: 'margin-top:8px' }, current.tab === 'trends' ? trendsView() : current.tab === 'health' ? healthView() : current.tab === 'alerts' ? alertsView() : tasksView()),
      formView())
  })

  /** 简单的 SVG 折线：横轴时间，纵轴播放量（多条作品按颜色区分）。 */
  function trendChart (h, t, snapshots) {
    var width = 640
    var height = 220
    var series = {}
    snapshots.forEach(function (row) {
      (series[row.watchId] = series[row.watchId] || []).push(row.plays || 0)
    })
    var keys = Object.keys(series)
    var max = 1
    keys.forEach(function (key) { series[key].forEach(function (value) { if (value > max) max = value }) })
    var colors = ['#ff2442', '#1d9bf0', '#07c160', '#ff7902', '#7c3aed', '#e1306c']
    var ns = 'http://www.w3.org/2000/svg'
    var svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
    svg.setAttribute('width', '100%')
    svg.setAttribute('role', 'img')
    keys.forEach(function (key, index) {
      var points = series[key]
      var step = points.length > 1 ? (width - 20) / (points.length - 1) : 0
      var d = points.map(function (value, i) {
        var x = 10 + i * step
        var y = height - 10 - (value / max) * (height - 20)
        return (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)
      }).join(' ')
      var path = document.createElementNS(ns, 'path')
      path.setAttribute('d', d)
      path.setAttribute('fill', 'none')
      path.setAttribute('stroke', colors[index % colors.length])
      path.setAttribute('stroke-width', '2')
      svg.appendChild(path)
    })
    return h('div', { class: 'panel' }, svg, h('div', { class: 'muted' }, keys.length + ' 条作品 · 最高播放 ' + max))
  }

  function exportCsv (core, rows, fileName) {
    var lines = [['watchId', 'at', 'plays', 'likes', 'comments']].concat(rows.map(function (row) { return [row.watchId, row.at, row.plays, row.likes, row.comments] }))
    core.downloadText(fileName, lines.map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
  }

  // ---------------- 矩阵计划（matrix-plan） ----------------
  hub.text['hub.mp.title'] = { zh: '矩阵发布计划', en: 'Matrix publish plans' }
  hub.text['hub.mp.new'] = { zh: '新建计划', en: 'New plan' }
  hub.text['hub.mp.kpiTotal'] = { zh: '计划总数', en: 'Total' }
  hub.text['hub.mp.kpiActive'] = { zh: '进行中', en: 'Active' }
  hub.text['hub.mp.kpiPaused'] = { zh: '已暂停', en: 'Paused' }
  hub.text['hub.mp.kpiDone'] = { zh: '已完成', en: 'Done' }
  hub.text['hub.mp.byPlatform'] = { zh: '按平台汇总', en: 'By platform' }
  hub.text['hub.mp.colName'] = { zh: '名称', en: 'Name' }
  hub.text['hub.mp.colStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.mp.colAccounts'] = { zh: '绑定账号', en: 'Accounts' }
  hub.text['hub.mp.colSupply'] = { zh: '草稿供给', en: 'Draft supply' }
  hub.text['hub.mp.colOps'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.mp.empty'] = { zh: '暂无矩阵发布计划', en: 'No matrix plan yet' }
  hub.text['hub.mp.emptyHint'] = { zh: '从草稿箱创建，或新建一个计划。', en: 'Create one from the draft box or start a new plan.' }
  hub.text['hub.mp.name'] = { zh: '计划名称', en: 'Plan name' }
  hub.text['hub.mp.accounts'] = { zh: '绑定账号', en: 'Accounts' }
  hub.text['hub.mp.supply'] = { zh: '草稿供给策略', en: 'Draft supply' }
  hub.text['hub.mp.supplyConsume'] = { zh: '消费草稿（每条只用一次）', en: 'Consume (each used once)' }
  hub.text['hub.mp.supplyReuse'] = { zh: '复用草稿', en: 'Reuse' }
  hub.text['hub.mp.enable'] = { zh: '启用', en: 'Enable' }
  hub.text['hub.mp.pause'] = { zh: '暂停', en: 'Pause' }
  hub.text['hub.mp.supplyBtn'] = { zh: '生成发布记录', en: 'Generate records' }
  hub.text['hub.mp.delete'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.mp.detail'] = { zh: '详情', en: 'Details' }
  hub.text['hub.mp.validate'] = { zh: '校验账号', en: 'Validate accounts' }
  hub.text['hub.mp.valid'] = { zh: '可用', en: 'Available' }
  hub.text['hub.mp.invalid'] = { zh: '不可用：{reason}', en: 'Unavailable: {reason}' }
  hub.text['hub.mp.generated'] = { zh: '已生成 {count} 条发布记录', en: '{count} publish records created' }
  hub.text['hub.mp.deleteConfirm'] = { zh: '确定删除计划「{name}」？', en: 'Delete plan "{name}"?' }
  hub.text['hub.mp.deleted'] = { zh: '计划已删除', en: 'Plan deleted' }
  hub.text['hub.mp.boundAccounts'] = { zh: '已绑定账号', en: 'Bound accounts' }
  hub.text['hub.mp.noBound'] = { zh: '还没有绑定账号。', en: 'No accounts bound yet.' }
  hub.text['hub.mp.unbind'] = { zh: '解绑', en: 'Unbind' }
  hub.text['hub.mp.unbound'] = { zh: '已解绑', en: 'Unbound' }
  hub.text['hub.mp.unbindConfirm'] = { zh: '把账号「{name}」从本矩阵计划解绑？已生成的发布记录不受影响。', en: 'Unbind account "{name}" from this matrix plan? Existing publish records are kept.' }
  hub.text['hub.mp.noCandidates'] = { zh: '没有可绑定的账号：先在账号矩阵里接入账号。', en: 'No accounts to bind: add accounts in the account matrix first.' }
  hub.text['hub.mp.bindSelected'] = { zh: '绑定所选', en: 'Bind selected' }
  hub.text['hub.mp.bound'] = { zh: '已绑定', en: 'Bound' }

  hub.register('matrix-plan', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubMatrixPlan) S.hubMatrixPlan = { list: null, overview: null, detail: null, accounts: [], loading: false }
    var state = S.hubMatrixPlan
    var reload = function () {
      state.loading = true
      Promise.all([core.api('hub/matrix-plan'), core.api('hub/matrix-plan/overview'), core.api('hub/accounts').catch(function () { return { accounts: [] } })]).then(function (all) {
        state.list = all[0].plans || all[0] || []
        state.overview = all[1]
        state.accounts = all[2].accounts || []
      }).catch(function (error) {
        state.list = []
        state.overview = null
        core.reportError(t('common.error'), error)
      }).then(function () { state.loading = false; core.render() })
    }
    if (!state.list) {
      if (!state.loading) reload()
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var statusBadge = function (status) {
      return core.badge(status, status === 'ACTIVE' ? 'green' : status === 'PAUSED' ? 'orange' : status === 'DONE' ? 'sky' : 'gray')
    }
    var setStatus = function (id, status) {
      core.api('hub/matrix-plan/status', { id: id, status: status }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var openForm = function () {
      core.openForm({
        title: t('hub.mp.title'),
        submitText: t('common.save'),
        fields: [
          { name: 'name', label: t('hub.mp.name'), required: true },
          { name: 'accountIds', label: t('hub.mp.accounts'), type: 'multiselect', options: state.accounts.map(function (item) { return { value: item.id, label: item.name + ' · ' + ((hub.platform(item.platform) || {}).label || item.platform) } }) },
          { name: 'draftSupply', label: t('hub.mp.supply'), type: 'select', options: [{ value: 'CONSUME', label: t('hub.mp.supplyConsume') }, { value: 'REUSE', label: t('hub.mp.supplyReuse') }] }
        ],
        onSubmit: function (values) {
          return core.api('hub/matrix-plan/save', { name: values.name, accountIds: (values.accountIds || []).map(Number), draftSupply: values.draftSupply }).then(reload)
        }
      })
    }
    var plans = state.list || []
    var overview = state.overview || {}
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.mp.title')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: openForm }, t('hub.mp.new'))),
      h('div', { class: 'stat-grid', style: 'margin-top:8px' },
        core.statCard(t('hub.mp.kpiTotal'), String(plans.length)),
        core.statCard(t('hub.mp.kpiActive'), String(plans.filter(function (item) { return item.status === 'ACTIVE' }).length)),
        core.statCard(t('hub.mp.kpiPaused'), String(plans.filter(function (item) { return item.status === 'PAUSED' }).length)),
        core.statCard(t('hub.mp.kpiDone'), String(plans.filter(function (item) { return item.status === 'DONE' }).length))),
      (overview.byPlatform || []).length ? h('div', { style: 'margin-top:10px' },
        h('h4', { class: 'section-title' }, t('hub.mp.byPlatform')),
        core.table([
          { title: t('hub.en.colPlatform'), render: function (row) { return row.platform } },
          { title: '计划数', render: function (row) { return String(row.plans) } },
          { title: '记录数', render: function (row) { return String(row.records) } }
        ], overview.byPlatform)) : null,
      plans.length ? core.table([
        { title: t('hub.mp.colName'), render: function (row) { return row.name } },
        { title: t('hub.mp.colStatus'), render: function (row) { return statusBadge(row.status) } },
        { title: t('hub.mp.colAccounts'), render: function (row) { return String((row.accountIds || []).length) } },
        { title: t('hub.mp.colSupply'), render: function (row) { return row.draftSupply === 'REUSE' ? t('hub.mp.supplyReuse') : t('hub.mp.supplyConsume') } },
        { title: t('hub.mp.colOps'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
            h('button', { class: 'btn small', onclick: function () { setStatus(row.id, 'ACTIVE') } }, t('hub.mp.enable')),
            h('button', { class: 'btn small', onclick: function () { setStatus(row.id, 'PAUSED') } }, t('hub.mp.pause')),
            h('button', { class: 'btn small', onclick: function () {
              core.api('hub/matrix-plan/draft-supply', { id: row.id }).then(function (result) {
                core.toast(t('hub.mp.generated', { count: (result && result.created) || 0 }), 'ok')
                reload()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.mp.supplyBtn')),
            h('button', { class: 'btn small', onclick: function () {
              core.api('hub/matrix-plan/get?id=' + row.id).then(function (detail) {
                state.detail = detail
                state.bindPick = {}
                core.render()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.mp.detail')),
            h('button', { class: 'btn small danger', onclick: function () {
              core.confirmDialog(t('common.delete'), t('hub.mp.deleteConfirm', { name: row.name || ('#' + row.id) }), { confirmLabel: t('common.delete'), danger: true }).then(function (yes) {
                if (!yes) return
                return core.api('hub/matrix-plan/delete', { id: row.id }).then(function () {
                  if (state.detail && state.detail.plan && state.detail.plan.id === row.id) state.detail = null
                  core.toast(t('hub.mp.deleted'), 'ok')
                  reload()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t('hub.mp.delete')))
        } }
      ], plans) : h('div', { class: 'notice', style: 'margin-top:8px' }, h('div', null, t('hub.mp.empty')), h('div', { class: 'muted' }, t('hub.mp.emptyHint'))),
      state.detail ? h('div', { class: 'notice', style: 'margin-top:8px' },
        h('strong', null, (state.detail.plan || {}).name || ''),
        h('div', { class: 'muted' }, JSON.stringify(state.detail.overview || {}).slice(0, 300)),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', onclick: function () {
            core.api('hub/matrix-plan/validate', { id: (state.detail.plan || {}).id }).then(function (result) {
              state.detail.validation = result
              core.render()
            }).catch(function (error) { core.reportError(t('common.error'), error) })
          } }, t('hub.mp.validate')),
          h('button', { class: 'btn small', onclick: function () { state.detail = null; core.render() } }, t('common.close'))),
        state.detail.validation
          ? h('div', null, ((state.detail.validation.accounts) || []).map(function (row) {
            return h('div', { class: 'muted' }, row.name + '：' + (row.valid ? t('hub.mp.valid') : t('hub.mp.invalid', { reason: row.reason || '未知' })))
          }))
          : null,
        // 已绑定账号：逐个解绑；下方按平台列出未绑定账号，勾选后一次绑定。
        h('div', { style: 'margin-top:8px' },
          h('h4', { class: 'section-title' }, t('hub.mp.boundAccounts')),
          (state.detail.accounts || []).length
            ? h('div', null, (state.detail.accounts || []).map(function (account) {
              return h('div', { class: 'row-between', style: 'padding:2px 0' },
                h('span', null, account.name || ('#' + account.id) + (account.platform ? ' · ' + account.platform : '')),
                h('button', { class: 'btn small danger', onclick: function () {
                  core.confirmDialog(t('hub.mp.unbind'), t('hub.mp.unbindConfirm', { name: account.name || ('#' + account.id) })).then(function (yes) {
                    if (!yes) return
                    core.api('hub/matrix-plan/unbind', { id: state.detail.plan.id, accountId: account.id }).then(function (result) {
                      core.toast(t('hub.mp.unbound'), 'ok')
                      core.api('hub/matrix-plan/get?id=' + result.id).then(function (detail) { state.detail = detail; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
                    }).catch(function (error) { core.reportError(t('common.error'), error) })
                  })
                } }, t('hub.mp.unbind')))
            }))
            : h('div', { class: 'muted' }, t('hub.mp.noBound')),
          (function () {
            var bound = {};
            (state.detail.accounts || []).forEach(function (account) { bound[account.id] = true })
            var candidates = (state.accounts || []).filter(function (account) { return !bound[account.id] })
            if (!candidates.length) return h('div', { class: 'muted' }, t('hub.mp.noCandidates'))
            if (!state.bindPick) state.bindPick = {}
            var picked = Object.keys(state.bindPick).filter(function (id) { return state.bindPick[id] })
            return h('div', { style: 'margin-top:6px' },
              h('div', null, candidates.map(function (account) {
                return h('label', { class: 'check', style: 'margin-right:10px' },
                  h('input', { type: 'checkbox', 'aria-label': t('hub.gr.bindAccount') + ' ' + (account.name || ('#' + account.id)), checked: !!state.bindPick[account.id], onchange: function (event) { state.bindPick[account.id] = event.target.checked } }),
                  account.name || ('#' + account.id) + (account.platform ? ' · ' + account.platform : ''))
              })),
              h('button', { class: 'btn small primary', disabled: !picked.length, onclick: function () {
                core.api('hub/matrix-plan/bind', { id: state.detail.plan.id, accountIds: picked.map(Number) }).then(function (result) {
                  core.toast(t('hub.mp.bound'), 'ok')
                  core.api('hub/matrix-plan/get?id=' + result.id).then(function (detail) { state.detail = detail; state.bindPick = {}; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              } }, t('hub.mp.bindSelected')))
          })()))
      : null
    )
  })
})(window)
