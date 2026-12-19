/**
 * 新媒体矩阵运营 · 资源下载 视图（嗅探资源 + 下载队列 + 下载历史 合为一页）。
 *
 * 资源来自内置 Chromium 页面扫描，下载落数字资产本地仓库。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.rd.title'] = { zh: '资源下载', en: 'Resource download' }
  hub.text['hub.rd.sniffTab'] = { zh: '嗅探资源', en: 'Sniffed' }
  hub.text['hub.rd.queueTab'] = { zh: '下载队列', en: 'Queue' }
  hub.text['hub.rd.historyTab'] = { zh: '下载历史', en: 'History' }
  hub.text['hub.rd.hint'] = { zh: '在内置浏览器打开页面后点「扫描当前页面」，勾选资源即可批量下载。', en: 'Open a page in the built-in browser, scan it, then select resources to download.' }
  hub.text['hub.rd.scan'] = { zh: '扫描当前页面', en: 'Scan current page' }
  hub.text['hub.rd.batchDownload'] = { zh: '批量下载', en: 'Download selected' }
  hub.text['hub.rd.selectAll'] = { zh: '全选', en: 'Select all' }
  hub.text['hub.rd.unselect'] = { zh: '取消勾选', en: 'Unselect' }
  hub.text['hub.rd.delete'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.rd.clear'] = { zh: '清空列表', en: 'Clear list' }
  hub.text['hub.rd.cleanDone'] = { zh: '清理已完成', en: 'Clear finished' }
  hub.text['hub.rd.storage'] = { zh: '存储空间', en: 'Storage' }
  hub.text['hub.rd.storageOk'] = { zh: '保存到数字资产本地仓库：', en: 'Saving to the digital asset repo: ' }
  hub.text['hub.rd.storageMissing'] = { zh: '未设置本地仓库：请到「数字资产 → 设置」选择目录。', en: 'No local repo set: choose one under Digital assets → Settings.' }
  hub.text['hub.rd.emptySniff'] = { zh: '还没有嗅探到资源。', en: 'No resource sniffed yet.' }
  hub.text['hub.rd.emptyQueue'] = { zh: '暂无下载任务', en: 'No download task' }
  hub.text['hub.rd.emptyHistory'] = { zh: '暂无下载记录', en: 'No download record' }
  hub.text['hub.rd.queueHint'] = { zh: '勾选资源后点「批量下载」添加任务', en: 'Select resources and click Download' }
  hub.text['hub.rd.searchHistory'] = { zh: '搜索标题或链接', en: 'Search title or link' }
  hub.text['hub.rd.page'] = { zh: '第 {page} / {pages} 页', en: 'Page {page} / {pages}' }
  hub.text['hub.rd.confirmDownload'] = { zh: '将下载 {count} 个资源到数字资产本地仓库，继续？', en: 'Download {count} resources into the local repo?' }

  var PAGE_SIZE = 20

  function state (S) {
    if (!S.hubResource) S.hubResource = { tab: 'sniff', sniff: null, tasks: null, history: null, selected: {}, keyword: '', page: 1, poll: 0 }
    return S.hubResource
  }

  /** 有运行中任务时每 2 秒刷新队列，全部结束即停止。 */
  function schedulePoll (core, current) {
    if (current.poll) { clearTimeout(current.poll); current.poll = 0 }
    var running = ((current.tasks && current.tasks.tasks) || []).some(function (row) { return row.status === 'RUNNING' || row.status === 'WAITING' })
    if (!running) return
    current.poll = setTimeout(function () {
      current.poll = 0
      if (!core.S.hub || core.S.hub.nav !== 'resource') return
      current.tasks = null
      core.render()
    }, 2000)
  }

  hub.register('resource', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    var reload = function () { current.sniff = null; current.tasks = null; current.history = null; core.render() }
    if (!current.sniff) {
      core.api('hub/sniff').then(function (data) { current.sniff = data }).catch(function () { current.sniff = { items: [] } }).then(core.render)
    }
    if (!current.tasks) {
      core.api('hub/dl').then(function (data) { current.tasks = data }).catch(function () { current.tasks = { tasks: [], running: 0 } }).then(function () {
        schedulePoll(core, current)
        core.render()
      })
    }
    if (!current.history) {
      core.api('hub/download').then(function (data) { current.history = data }).catch(function () { current.history = { records: [], assetRoot: '' } }).then(core.render)
    }
    var items = (current.sniff && current.sniff.items) || []
    var tasks = (current.tasks && current.tasks.tasks) || []
    var records = (current.history && current.history.records) || []
    var root = (current.history && current.history.assetRoot) || ''
    var selectedIds = Object.keys(current.selected).filter(function (id) { return current.selected[id] }).map(Number)
    var tabButton = function (key, label, count) {
      return h('button', { class: 'tab' + (current.tab === key ? ' active' : ''), onclick: function () { current.tab = key; core.render() } }, label + (count !== undefined ? ' (' + count + ')' : ''))
    }
    var sniff = h('div', null,
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        h('button', { class: 'btn primary', onclick: function () {
          core.api('hub/sniff/scan', {}).then(function (result) {
            core.toast(result.added ? '已添加 ' + result.added + ' 个资源' : (result.hint || '完成'), 'ok')
            reload()
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, t('hub.rd.scan')),
        h('button', { class: 'btn', disabled: !selectedIds.length, onclick: function () {
          core.confirmDialog(t('hub.rd.batchDownload'), t('hub.rd.confirmDownload', { count: selectedIds.length })).then(function (yes) {
            if (!yes) return
            core.api('hub/dl/start', { ids: selectedIds }).then(function () { core.toast('已加入下载队列', 'ok'); current.selected = {}; reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.rd.batchDownload')),
        h('button', { class: 'btn', disabled: !items.length, onclick: function () { items.forEach(function (row) { current.selected[row.id] = true }); core.render() } }, t('hub.rd.selectAll')),
        h('button', { class: 'btn', disabled: !selectedIds.length, onclick: function () { current.selected = {}; core.render() } }, t('hub.rd.unselect')),
        h('button', { class: 'btn', onclick: function () {
          core.confirmDialog(t('hub.rd.clear'), t('hub.rd.clear')).then(function (yes) {
            if (yes) core.api('hub/sniff/clear', { keepRunning: true }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.rd.clear')),
        h('div', { class: 'spacer' }),
        h('span', { class: 'muted' }, items.length + ' 个资源')),
      items.length ? core.table([
        { title: '', render: function (row) { return h('input', { type: 'checkbox', checked: Boolean(current.selected[row.id]), onchange: function () { current.selected[row.id] = !current.selected[row.id]; core.render() } }) } },
        { title: '域', render: function (row) { return row.domain } },
        { title: '类型', render: function (row) { return h('span', { class: 'pill' }, row.type) } },
        { title: '平台', render: function (row) { return row.platform || '—' } },
        { title: '描述', render: function (row) { return h('div', null, h('div', null, (row.description || '').slice(0, 48)), h('div', { class: 'muted' }, row.url.slice(0, 56))) } },
        { title: '状态', render: function (row) { return row.status } },
        { title: '大小', render: function (row) { return row.size ? Math.round(row.size / 1024) + ' KB' : '—' } },
        { title: '操作', render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { if (navigator.clipboard) navigator.clipboard.writeText(row.url).then(function () { core.toast(t('common.saved'), 'ok') }).catch(function () {}) } }, '复制链接'),
            h('button', { class: 'btn small', onclick: function () { window.open(row.url, '_blank') } }, '打开'),
            h('button', { class: 'btn small danger', onclick: function () { core.api('hub/sniff/delete', { ids: [row.id] }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.rd.delete')))
        } }
      ], items) : h('div', { class: 'notice' }, h('div', null, t('hub.rd.emptySniff')), h('div', { class: 'muted' }, t('hub.rd.hint'))))
    var queue = h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn small', onclick: function () { core.api('hub/dl/clear', {}).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.rd.cleanDone'))),
      tasks.length ? core.table([
        { title: '标题', render: function (row) { return (row.title || '').slice(0, 40) } },
        { title: '状态', render: function (row) {
          return h('div', null,
            h('div', null, row.status + ' · ' + Math.round(row.progress || 0) + '%'),
            h('div', { class: 'muted' }, row.status === 'RUNNING' ? Math.round(row.speed / 1024) + ' KB/s · ETA ' + Math.round(row.eta || 0) + 's' : (row.localPath || row.error || '')))
        } },
        { title: '操作', render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
            row.status === 'RUNNING' ? h('button', { class: 'btn small', onclick: function () { core.api('hub/dl/pause', { id: row.id }).then(reload) } }, '暂停') : null,
            row.status === 'RUNNING' || row.status === 'WAITING' ? h('button', { class: 'btn small', onclick: function () { core.api('hub/dl/cancel', { id: row.id }).then(reload) } }, '取消') : null,
            row.status === 'FAILED' || row.status === 'PAUSED' ? h('button', { class: 'btn small', onclick: function () { core.api('hub/dl/retry', { id: row.id }).then(reload) } }, '重试') : null,
            row.status !== 'RUNNING' && row.status !== 'WAITING' ? h('button', { class: 'btn small danger', onclick: function () { core.api('hub/dl/delete', { ids: [row.id] }).then(reload) } }, t('hub.rd.delete')) : null)
        } }
      ], tasks) : h('div', { class: 'notice' }, h('div', null, t('hub.rd.emptyQueue')), h('div', { class: 'muted' }, t('hub.rd.queueHint'))))
    var keyword = (current.keyword || '').toLowerCase()
    var filtered = records.filter(function (row) { return !keyword || (row.title + ' ' + row.url).toLowerCase().indexOf(keyword) >= 0 })
    var pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
    if (current.page > pages) current.page = pages
    var pageRows = filtered.slice((current.page - 1) * PAGE_SIZE, current.page * PAGE_SIZE)
    var history = h('div', null,
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('hub.rd.searchHistory'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); current.page = 1; core.render() } }),
        h('div', { class: 'spacer' }),
        h('span', { class: 'muted' }, t('hub.rd.storage') + '：' + (root ? t('hub.rd.storageOk') + root : t('hub.rd.storageMissing')))),
      pageRows.length ? core.table([
        { title: '标题', render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.title), h('div', { class: 'muted' }, row.url)) } },
        { title: '状态', render: function (row) { return row.status } },
        { title: '本地文件', render: function (row) { return row.localPath || row.note || '—' } },
        { title: '时间', render: function (row) { return (row.createdAt || '').slice(0, 16).replace('T', ' ') } }
      ], pageRows) : h('div', { class: 'notice' }, t('hub.rd.emptyHistory')),
      h('div', { class: 'toolbar', style: 'margin-top:6px' },
        h('button', { class: 'btn small', disabled: current.page <= 1, onclick: function () { current.page -= 1; core.render() } }, '上一页'),
        h('span', { class: 'muted' }, t('hub.rd.page', { page: current.page, pages: pages })),
        h('button', { class: 'btn small', disabled: current.page >= pages, onclick: function () { current.page += 1; core.render() } }, '下一页')))
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 8px' }, t('hub.rd.title')),
      h('div', { class: 'tabs' },
        tabButton('sniff', t('hub.rd.sniffTab'), items.length),
        tabButton('queue', t('hub.rd.queueTab'), tasks.length),
        tabButton('history', t('hub.rd.historyTab'), records.length)),
      h('div', { style: 'margin-top:8px' }, current.tab === 'queue' ? queue : current.tab === 'history' ? history : sniff))
  })
})(window)
