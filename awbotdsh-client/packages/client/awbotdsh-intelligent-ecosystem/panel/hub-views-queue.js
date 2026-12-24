/**
 * 新媒体矩阵运营 · 任务队列 视图。
 * 由 marketing-app.js 的 creatorHubShell 按导航 key 渲染；模块只依赖 window.__AWBHUB__。
 *
 * 统一查看采集、发布、评论、账号动作与下载任务：五个可点统计块做快捷筛选，
 * 明细表支持平台范围、队列类型、任务状态与关键词检索，以及停止 / 删除 / 清理。
 * 接口：hub/queue、hub/queue/stop、hub/queue/delete、hub/queue/clean。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  function L (zh, en) { return { zh: zh, en: en } }

  var TEXT = {
    'hub.q.title': L('任务队列', 'Task queue'),
    'hub.q.stat.running': L('处理中 / 等待中', 'Processing / waiting'),
    'hub.q.stat.waiting': L('等待执行', 'Waiting'),
    'hub.q.stat.exec': L('正在执行', 'Running'),
    'hub.q.stat.risk': L('风控延后', 'Risk delayed'),
    'hub.q.stat.failed': L('失败 / 待处理', 'Failed / pending'),
    'hub.q.detail': L('任务明细 · 统一查看采集、发布、评论、账号动作和下载任务', 'Task detail · collect, publish, comment, account and download tasks'),
    'hub.q.refresh': L('刷新', 'Refresh'),
    'hub.q.stopSel': L('停止所选', 'Stop selected'),
    'hub.q.deleteSel': L('删除所选', 'Delete selected'),
    'hub.q.clean': L('一键清理', 'Clean all'),
    'hub.q.cleanConfirm': L('清理全部已完成 / 失败的任务？此操作不可恢复。', 'Remove every finished or failed task? This cannot be undone.'),
    'hub.q.stopConfirm': L('停止 {n} 个任务？正在执行的任务会被标记为失败。', 'Stop {n} tasks? Running ones are marked failed.'),
    'hub.q.deleteConfirm': L('删除 {n} 个任务？此操作不可恢复。', 'Delete {n} tasks? This cannot be undone.'),
    'hub.q.platform': L('平台范围', 'Platform'),
    'hub.q.kind': L('队列类型', 'Queue type'),
    'hub.q.status': L('任务状态', 'Task status'),
    'hub.q.search': L('搜任务名称 / 详情 / 账号…', 'Search label, detail, account…'),
    'hub.q.kindAll': L('全部', 'All'),
    'hub.q.kind.collect': L('关键词采集', 'Keyword collect'),
    'hub.q.kind.publish': L('内容发布', 'Content publish'),
    'hub.q.kind.comment': L('自动评论', 'Auto comment'),
    'hub.q.kind.account': L('账号动作', 'Account action'),
    'hub.q.kind.monitor': L('监控下载', 'Monitor download'),
    'hub.q.kind.download': L('采集下载', 'Collect download'),
    'hub.q.status.active': L('活动', 'Active'),
    'hub.q.status.waiting': L('等待', 'Waiting'),
    'hub.q.status.running': L('执行中', 'Running'),
    'hub.q.status.risk': L('风控延后', 'Risk delayed'),
    'hub.q.status.failed': L('失败', 'Failed'),
    'hub.q.status.done': L('已完成', 'Done'),
    'hub.q.status.all': L('全部', 'All'),
    'hub.q.col.task': L('任务与平台', 'Task and platform'),
    'hub.q.col.account': L('账号', 'Account'),
    'hub.q.col.status': L('状态与详情', 'Status and detail'),
    'hub.q.col.time': L('时间', 'Time'),
    'hub.q.col.actions': L('操作', 'Actions'),
    'hub.q.action.stop': L('停止', 'Stop'),
    'hub.q.action.delete': L('删除', 'Delete'),
    'hub.q.selected': L('已选 {n} 个任务', '{n} tasks selected'),
    'hub.q.clearSel': L('清空选择', 'Clear'),
    'hub.q.empty': L('当前筛选下没有任务。', 'No task matches the filters.'),
    'hub.q.error': L('接口失败：{message}。请稍后重试。', 'Request failed: {message}. Retry later.'),
    'hub.q.retry': L('重试', 'Retry'),
    'hub.q.progress': L('进度 {n}%', '{n}% done'),
    'hub.q.select': L('选择', 'Select')
  }
  Object.keys(TEXT).forEach(function (key) { hub.text[key] = TEXT[key] })

  function state (S) {
    if (!S.hubQueue) {
      S.hubQueue = {
        key: '',
        data: null,
        error: '',
        busy: '',
        selected: {},
        filter: { platform: 'all', kind: '', status: 'active', keyword: '' }
      }
    }
    return S.hubQueue
  }

  // 面板里的状态键 → 接口的状态值；active / all 不传给接口，在本地过滤。
  var STATUS_QUERY = { waiting: 'WAITING', running: 'RUNNING', risk: 'RISK_DELAY', failed: 'FAILED', done: 'DONE' }

  function queryOf (st) {
    var f = st.filter
    return 'hub/queue?kind=' + encodeURIComponent(f.kind || '') +
      '&status=' + encodeURIComponent(STATUS_QUERY[f.status] || '') +
      '&keyword=' + encodeURIComponent(f.keyword || '') +
      '&platform=' + encodeURIComponent(f.platform && f.platform !== 'all' ? f.platform : '')
  }

  function load (core, st) {
    var query = queryOf(st)
    if (st.key === query && (st.data || st.error)) return
    st.key = query
    st.error = ''
    core.api(query).then(function (data) {
      if (st.key !== query) return
      st.data = data || {}
      core.render()
    }).catch(function (error) {
      if (st.key !== query) return
      st.error = error && error.message ? error.message : String(error)
      core.render()
    })
  }

  function selectedIds (st) {
    return Object.keys(st.selected).filter(function (id) { return st.selected[id] }).map(Number)
  }

  function when (value) {
    if (!value) return '—'
    var date = new Date(value)
    return isNaN(date.getTime()) ? String(value) : date.toLocaleString()
  }

  function platformLabel (key) {
    var item = hub.platform(key)
    return item ? item.label : (key || '—')
  }

  var STATUS_TONE = { WAITING: 'gray', RUNNING: 'sky', RISK_DELAY: 'orange', FAILED: 'red', DONE: 'green' }
  var STATUS_KEY = { WAITING: 'waiting', RUNNING: 'running', RISK_DELAY: 'risk', FAILED: 'failed', DONE: 'done' }

  function kindLabel (t, kind) {
    var map = {
      '关键词采集': 'collect',
      '内容发布': 'publish',
      '自动评论': 'comment',
      '账号动作': 'account',
      '监控下载': 'monitor',
      '采集下载': 'download'
    }
    var key = map[kind]
    return key ? t('hub.q.kind.' + key) : (kind || '—')
  }

  function statCards (core, st, stats) {
    var h = core.h
    var t = core.t
    stats = stats || {}
    var pending = Number(stats.pending || 0) + Number(stats.waiting || 0)
    var items = [
      { key: 'active', label: t('hub.q.stat.running'), value: pending, hint: t('hub.q.stat.waiting') + ' ' + Number(stats.waiting || 0) },
      { key: 'waiting', label: t('hub.q.stat.waiting'), value: stats.waiting || 0 },
      { key: 'running', label: t('hub.q.stat.exec'), value: stats.running || 0 },
      { key: 'risk', label: t('hub.q.stat.risk'), value: stats.riskDelayed || 0 },
      { key: 'failed', label: t('hub.q.stat.failed'), value: stats.failed || 0 }
    ]
    return h('div', { class: 'stat-grid' }, items.map(function (item) {
      var active = st.filter.status === item.key
      return h('button', {
        class: 'stat' + (active ? ' active' : ''),
        style: 'text-align:left;cursor:pointer' + (active ? ';outline:2px solid var(--in-accent)' : ''),
        onclick: function () {
          st.filter.status = active ? 'active' : item.key
          st.selected = {}
          core.render()
        }
      },
        h('div', { class: 'label' }, item.label),
        h('div', { class: 'value' }, String(item.value)),
        item.hint ? h('div', { class: 'hint' }, item.hint) : null)
    }))
  }

  function taskRow (core, st, row, reload) {
    var h = core.h
    var t = core.t
    return h('tr', null,
      h('td', null, h('label', { class: 'check' },
        h('input', { type: 'checkbox', 'aria-label': t('hub.q.select') + ' ' + (row.label || ('#' + row.id)), checked: Boolean(st.selected[row.id]), onchange: function (event) { st.selected[row.id] = event.target.checked; core.render() } }),
        h('div', null,
          h('div', { class: 'cell-strong' }, row.label || ('#' + row.id)),
          h('div', { class: 'muted' }, platformLabel(row.platform) + ' · ' + kindLabel(t, row.kind))))),
      h('td', null, row.account || (row.accountId ? '#' + row.accountId : '—')),
      h('td', null,
        core.badge(t('hub.q.status.' + (STATUS_KEY[row.status] || 'waiting')), STATUS_TONE[row.status] || 'gray'),
        h('div', { class: 'muted' }, (row.detail || '') + (row.progress ? ' · ' + t('hub.q.progress', { n: row.progress }) : ''))),
      h('td', null, h('div', null, when(row.createdAt)), h('div', { class: 'muted' }, when(row.updatedAt))),
      h('td', { class: 'actions-cell' }, h('div', { class: 'toolbar', style: 'margin:0' },
        row.status === 'WAITING' || row.status === 'RUNNING' || row.status === 'RISK_DELAY'
          ? h('button', { class: 'btn small', onclick: function () { act(core, st, 'hub/queue/stop', [row.id], 'hub.q.stopConfirm', reload) } }, t('hub.q.action.stop'))
          : null,
        h('button', { class: 'btn small', onclick: function () { showLog(core, row) } }, '日志'),
        h('button', { class: 'btn small danger', onclick: function () { act(core, st, 'hub/queue/delete', [row.id], 'hub.q.deleteConfirm', reload) } }, t('hub.q.action.delete')))))
  }

  /** 任务日志：展示任务完整字段，可一键复制为 JSON。 */
  function showLog (core, row) {
    var h = core.h
    var t = core.t
    var json = JSON.stringify(row, null, 2)
    var modal = null
    var close = function () { if (modal) modal.close() }
    var content = h('div', null,
      h('div', { class: 'toolbar' }, h('strong', null, (row.label || '#' + row.id) + ' · 日志'), h('div', { class: 'spacer' }), h('button', { class: 'btn small', onclick: close }, t('common.close'))),
      h('pre', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:320px;overflow:auto' }, json),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn small', onclick: function () { core.copyText(json) } }, '复制日志')))
    modal = core.openModal({ content: content, width: 'min(560px,94vw)' })
  }

  /** 带二次确认的批量动作；成功后清空选择并重新拉取。 */
  function act (core, st, action, ids, confirmKey, reload) {
    var t = core.t
    if (!ids.length) return
    core.confirmDialog(t('common.confirm'), t(confirmKey, { n: ids.length })).then(function (ok) {
      if (!ok) return
      st.busy = action
      core.render()
      core.api(action, { ids: ids }).then(function () {
        st.selected = {}
        core.toast(t('common.updated'), 'ok')
        reload()
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        st.busy = ''
        core.render()
      })
    })
  }

  hub.register('queue', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var st = state(core.S)
    load(core, st)
    // 有运行中的任务时每 3 秒自动刷新；全部结束就停止，避免常驻请求。
    if (st.data && (st.data.tasks || []).some(function (row) { return row.status === 'RUNNING' })) {
      if (st.poll) clearTimeout(st.poll)
      st.poll = setTimeout(function () {
        st.poll = 0
        if (!core.S.hub || core.S.hub.nav !== 'queue') return
        st.key = ''
        core.render()
      }, 3000)
    }
    var reload = function () { st.key = ''; core.render() }
    var head = h('div', null,
      h('h3', { style: 'margin:0 0 8px' }, t('hub.q.title')),
      st.data ? statCards(core, st, st.data.stats) : null)
    if (st.error) {
      return h('div', { class: 'panel' }, head,
        h('div', { class: 'notice error' },
          t('hub.q.error', { message: st.error }),
          h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn small', onclick: reload }, t('hub.q.retry')))))
    }
    if (!st.data) return h('div', { class: 'panel' }, head, h('div', { class: 'notice' }, t('common.loading')))
    var f = st.filter
    var tasks = (st.data.tasks || []).filter(function (row) {
      if (f.platform !== 'all' && row.platform !== f.platform) return false
      return true
    })
    var ids = selectedIds(st)
    var kindOptions = [
      { value: '', label: t('hub.q.kindAll') },
      { value: '关键词采集', label: t('hub.q.kind.collect') },
      { value: '内容发布', label: t('hub.q.kind.publish') },
      { value: '自动评论', label: t('hub.q.kind.comment') },
      { value: '账号动作', label: t('hub.q.kind.account') },
      { value: '监控下载', label: t('hub.q.kind.monitor') },
      { value: '采集下载', label: t('hub.q.kind.download') }
    ]
    var statusOptions = [
      { value: 'active', label: t('hub.q.status.active') },
      { value: 'waiting', label: t('hub.q.status.waiting') },
      { value: 'running', label: t('hub.q.status.running') },
      { value: 'risk', label: t('hub.q.status.risk') },
      { value: 'failed', label: t('hub.q.status.failed') },
      { value: 'done', label: t('hub.q.status.done') },
      { value: 'all', label: t('hub.q.status.all') }
    ]
    return h('div', { class: 'panel' },
      head,
      h('h4', { class: 'section-title' }, t('hub.q.detail')),
      h('div', { class: 'toolbar' },
        (function () {
          var platformSelect = core.singleSelect([{ value: 'all', label: t('hub.q.kindAll') }].concat(hub.PLATFORMS.map(function (item) { return { value: item.key, label: item.label } })), f.platform, function (value) {
            f.platform = value
            core.render()
          })
          platformSelect.setAttribute('aria-label', t('hub.q.platform'))
          return platformSelect
        })(),
        (function () {
          var kindSelect = core.singleSelect(kindOptions, f.kind, function (value) { f.kind = value; reload() })
          kindSelect.setAttribute('aria-label', t('hub.q.kind'))
          return kindSelect
        })(),
        (function () {
          var statusSelect = core.singleSelect(statusOptions, f.status, function (value) { f.status = value; reload() })
          statusSelect.setAttribute('aria-label', t('hub.q.status'))
          return statusSelect
        })(),
        h('input', {
          type: 'search',
          placeholder: t('hub.q.search'),
          'aria-label': t('hub.q.search'),
          value: f.keyword,
          style: 'min-width:180px',
          onchange: function (event) { f.keyword = event.target.value; st.key = ''; core.render() }
        }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small primary', onclick: function () {
          core.api('hub/queue/run', {}).then(function (result) {
            core.toast(result && result.done ? '队列已清空' : '已执行一条发布任务（已打开创作中心）', 'ok')
            reload()
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, '执行下一条'),
        h('button', { class: 'btn small', onclick: reload }, t('hub.q.refresh')),
        h('button', { class: 'btn small', disabled: !ids.length, onclick: function () { act(core, st, 'hub/queue/stop', ids, 'hub.q.stopConfirm', reload) } }, t('hub.q.stopSel')),
        h('button', { class: 'btn small danger', disabled: !ids.length, onclick: function () { act(core, st, 'hub/queue/delete', ids, 'hub.q.deleteConfirm', reload) } }, t('hub.q.deleteSel')),
        h('button', { class: 'btn small', onclick: function () {
          core.confirmDialog(t('hub.q.clean'), t('hub.q.cleanConfirm')).then(function (ok) {
            if (!ok) return
            core.api('hub/queue/clean', {}).then(function () {
              core.toast(t('common.deleted'), 'ok')
              st.selected = {}
              reload()
            }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.q.clean'))),
      ids.length ? h('div', { class: 'toolbar notice', style: 'align-items:center' },
        h('span', null, t('hub.q.selected', { n: ids.length })),
        h('button', { class: 'btn small', onclick: function () { st.selected = {}; core.render() } }, t('hub.q.clearSel'))) : null,
      tasks.length ? h('div', { class: 'table-wrap' },
        h('table', { class: 'tbl' },
          h('thead', null, h('tr', null, [t('hub.q.col.task'), t('hub.q.col.account'), t('hub.q.col.status'), t('hub.q.col.time'), t('hub.q.col.actions')].map(function (label) { return h('th', null, label) }))),
          h('tbody', null, tasks.map(function (row) { return taskRow(core, st, row, reload) }))))
        : h('div', { class: 'empty' }, t('hub.q.empty')))
  })
})(window)

