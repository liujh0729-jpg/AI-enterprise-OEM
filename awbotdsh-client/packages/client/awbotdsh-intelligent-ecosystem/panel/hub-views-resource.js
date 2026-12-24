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
  hub.text['hub.as.tab'] = { zh: '资产库', en: 'Asset library' }
  hub.text['hub.as.allGroups'] = { zh: '全部分组', en: 'All groups' }
  hub.text['hub.as.allKinds'] = { zh: '全部类型', en: 'All types' }
  hub.text['hub.as.image'] = { zh: '图片', en: 'Images' }
  hub.text['hub.as.video'] = { zh: '视频', en: 'Videos' }
  hub.text['hub.as.audio'] = { zh: '音频', en: 'Audio' }
  hub.text['hub.as.text'] = { zh: '文本', en: 'Text' }
  hub.text['hub.as.search'] = { zh: '按名称搜索', en: 'Search by name' }
  hub.text['hub.as.upload'] = { zh: '上传素材', en: 'Upload' }
  hub.text['hub.as.duplicate'] = { zh: '{name} 已存在（内容相同），未重复保存', en: '{name} already exists (same content), not saved twice' }
  hub.text['hub.as.newGroup'] = { zh: '新建分组', en: 'New group' }
  hub.text['hub.as.groupName'] = { zh: '分组名称', en: 'Group name' }
  hub.text['hub.as.groupSaved'] = { zh: '分组已保存', en: 'Group saved' }
  hub.text['hub.as.groupDeleted'] = { zh: '分组已删除', en: 'Group deleted' }
  hub.text['hub.as.deleteGroup'] = { zh: '删除当前分组', en: 'Delete current group' }
  hub.text['hub.as.deleteTitle'] = { zh: '删除素材', en: 'Delete assets' }
  hub.text['hub.as.deleteConfirm'] = { zh: '删除所选 {count} 个素材？此操作不可恢复。', en: 'Delete {count} selected assets? This cannot be undone.' }
  hub.text['hub.as.deleted'] = { zh: '已删除 {count} 个素材', en: 'Deleted {count} assets' }
  hub.text['hub.as.deleteSelected'] = { zh: '删除所选', en: 'Delete selected' }
  hub.text['hub.as.deleteGroupConfirm'] = { zh: '删除当前分组「{name}」？分组内的素材不会被删除，但会变为未分组。', en: 'Delete group "{name}"? Its assets are kept and become ungrouped.' }
  hub.text['hub.as.dlCleanConfirm'] = { zh: '清理所有已结束的下载任务（已完成 / 失败 / 已取消）？运行中的任务会保留。', en: 'Clear all finished download tasks (done / failed / cancelled)? Running tasks are kept.' }
  hub.text['hub.as.name'] = { zh: '名称', en: 'Name' }
  hub.text['hub.as.kind'] = { zh: '类型', en: 'Type' }
  hub.text['hub.as.size'] = { zh: '大小', en: 'Size' }
  hub.text['hub.as.group'] = { zh: '分组', en: 'Group' }
  hub.text['hub.as.created'] = { zh: '上传时间', en: 'Uploaded' }
  hub.text['hub.as.empty'] = { zh: '资产库还没有素材。', en: 'The asset library is empty.' }
  hub.text['hub.as.hint'] = { zh: '上传的素材按内容哈希去重，保存在本机数字资产仓库；先在设置里选择仓库目录。', en: 'Uploads are deduplicated by content hash and stored in the local asset repo; pick the repo folder in settings first.' }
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
  hub.text['hub.rd.sniffDeleteTitle'] = { zh: '删除嗅探资源', en: 'Delete sniffed resource' }
  hub.text['hub.rd.sniffDeleteConfirm'] = { zh: '删除资源「{name}」？', en: 'Delete resource "{name}"?' }
  hub.text['hub.rd.taskDeleteTitle'] = { zh: '删除下载任务', en: 'Delete download task' }
  hub.text['hub.rd.taskDeleteConfirm'] = { zh: '删除下载任务「{name}」？（本地文件不受影响）', en: 'Delete download task "{name}"? (Local files are kept)' }
  hub.text['hub.rd.clearConfirm'] = { zh: '清空全部嗅探资源列表？', en: 'Clear all sniffed resources?' }
  hub.text['hub.rd.pause'] = { zh: '暂停', en: 'Pause' }
  hub.text['hub.rd.cancel'] = { zh: '取消', en: 'Cancel' }
  hub.text['hub.rd.retry'] = { zh: '重试', en: 'Retry' }
  hub.text['hub.rd.cancelConfirm'] = { zh: '取消下载「{name}」？已经下载的部分会保留，可以稍后重试。', en: 'Cancel downloading "{name}"? The downloaded part is kept and can be retried later.' }
  hub.text['hub.rd.colon'] = { zh: '：', en: ': ' }
  hub.text['hub.rd.scanAdded'] = { zh: '已添加 {count} 个资源', en: 'Added {count} resources' }
  hub.text['hub.rd.done'] = { zh: '完成', en: 'Done' }
  hub.text['hub.rd.addedToQueue'] = { zh: '已加入下载队列', en: 'Added to download queue' }
  hub.text['hub.rd.resourceCount'] = { zh: '{count} 个资源', en: '{count} resources' }
  hub.text['hub.rd.colDomain'] = { zh: '域', en: 'Domain' }
  hub.text['hub.rd.colPlatform'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.rd.colDescription'] = { zh: '描述', en: 'Description' }
  hub.text['hub.rd.colStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.rd.colTitle'] = { zh: '标题', en: 'Title' }
  hub.text['hub.rd.colLocalFile'] = { zh: '本地文件', en: 'Local file' }
  hub.text['hub.rd.copyLink'] = { zh: '复制链接', en: 'Copy link' }
  hub.text['hub.rd.open'] = { zh: '打开', en: 'Open' }
  hub.text['hub.rd.prev'] = { zh: '上一页', en: 'Previous' }
  hub.text['hub.rd.next'] = { zh: '下一页', en: 'Next' }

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
      core.api('hub/sniff').then(function (data) { current.sniff = data }).catch(function (error) {
        current.sniff = { items: [] }
        core.reportError(t('common.error'), error)
      }).then(core.render)
    }
    if (!current.tasks) {
      core.api('hub/dl').then(function (data) { current.tasks = data }).catch(function (error) {
        current.tasks = { tasks: [], running: 0 }
        core.reportError(t('common.error'), error)
      }).then(function () {
        schedulePoll(core, current)
        core.render()
      })
    }
    if (!current.history) {
      core.api('hub/download').then(function (data) { current.history = data }).catch(function (error) {
        current.history = { records: [], assetRoot: '' }
        core.reportError(t('common.error'), error)
      }).then(core.render)
    }
    // 资产库：按分组/类型/关键词过滤；选中项可批量删除。
    if (!current.assets) {
      current.assets = { items: [], groups: [], groupId: 0, kind: '', keyword: '', selected: {}, uploading: false }
      var loadAssets = function () {
        var params = new URLSearchParams()
        if (current.assets.groupId) params.set('groupId', String(current.assets.groupId))
        if (current.assets.kind) params.set('kind', current.assets.kind)
        if (current.assets.keyword) params.set('keyword', current.assets.keyword)
        return core.api('hub/assets?' + params.toString()).then(function (data) {
          current.assets.items = (data && data.items) || []
          current.assets.groups = (data && data.groups) || []
        }).catch(function (error) { core.reportError(t('common.error'), error) }).then(core.render)
      }
      current.assets.reload = loadAssets
      loadAssets()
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
            core.toast(result.added ? t('hub.rd.scanAdded', { count: result.added }) : (result.hint || t('hub.rd.done')), 'ok')
            reload()
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, t('hub.rd.scan')),
        h('button', { class: 'btn', disabled: !selectedIds.length, onclick: function () {
          core.confirmDialog(t('hub.rd.batchDownload'), t('hub.rd.confirmDownload', { count: selectedIds.length })).then(function (yes) {
            if (!yes) return
            core.api('hub/dl/start', { ids: selectedIds }).then(function () { core.toast(t('hub.rd.addedToQueue'), 'ok'); current.selected = {}; reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.rd.batchDownload')),
        h('button', { class: 'btn', disabled: !items.length, onclick: function () { items.forEach(function (row) { current.selected[row.id] = true }); core.render() } }, t('hub.rd.selectAll')),
        h('button', { class: 'btn', disabled: !selectedIds.length, onclick: function () { current.selected = {}; core.render() } }, t('hub.rd.unselect')),
        h('button', { class: 'btn', onclick: function () {
          core.confirmDialog(t('hub.rd.clear'), t('hub.rd.clearConfirm')).then(function (yes) {
            if (!yes) return
            core.api('hub/sniff/clear', { keepRunning: true }).then(function () { core.toast(t('common.deleted'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.rd.clear')),
        h('div', { class: 'spacer' }),
        h('span', { class: 'muted' }, t('hub.rd.resourceCount', { count: items.length }))),
      items.length ? core.table([
        { title: '', render: function (row) { return h('input', { type: 'checkbox', 'aria-label': row.description || row.url || ('#' + row.id), checked: Boolean(current.selected[row.id]), onchange: function () { current.selected[row.id] = !current.selected[row.id]; core.render() } }) } },
        { title: t('hub.rd.colDomain'), render: function (row) { return row.domain } },
        { title: t('hub.as.kind'), render: function (row) { return h('span', { class: 'pill' }, row.type) } },
        { title: t('hub.rd.colPlatform'), render: function (row) { return row.platform || '—' } },
        { title: t('hub.rd.colDescription'), render: function (row) { return h('div', null, h('div', null, (row.description || '').slice(0, 48)), h('div', { class: 'muted' }, row.url.slice(0, 56))) } },
        { title: t('hub.rd.colStatus'), render: function (row) { return row.status } },
        { title: t('hub.as.size'), render: function (row) { return row.size ? Math.round(row.size / 1024) + ' KB' : '—' } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { core.copyText(row.url) } }, t('hub.rd.copyLink')),
            h('button', { class: 'btn small', onclick: function () { window.open(row.url, '_blank') } }, t('hub.rd.open')),
            h('button', { class: 'btn small danger', onclick: function () {
              core.confirmDialog(t('hub.rd.sniffDeleteTitle'), t('hub.rd.sniffDeleteConfirm', { name: row.description || row.url || ('#' + row.id) })).then(function (yes) {
                if (!yes) return
                core.api('hub/sniff/delete', { ids: [row.id] }).then(function () {
                  core.toast(t('common.deleted'), 'ok')
                  reload()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t('hub.rd.delete')))
        } }
      ], items) : h('div', { class: 'notice' }, h('div', null, t('hub.rd.emptySniff')), h('div', { class: 'muted' }, t('hub.rd.hint'))))
    var queue = h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn small', onclick: function () {
          core.confirmDialog(t('hub.rd.cleanDone'), t('hub.as.dlCleanConfirm')).then(function (yes) {
            if (!yes) return
            core.api('hub/dl/clear', {}).then(function () { core.toast(t('common.deleted'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.rd.cleanDone'))),
      tasks.length ? core.table([
        { title: t('hub.rd.colTitle'), render: function (row) { return (row.title || '').slice(0, 40) } },
        { title: t('hub.rd.colStatus'), render: function (row) {
          return h('div', null,
            h('div', null, row.status + ' · ' + Math.round(row.progress || 0) + '%'),
            h('div', { class: 'muted' }, row.status === 'RUNNING' ? Math.round(row.speed / 1024) + ' KB/s · ETA ' + Math.round(row.eta || 0) + 's' : (row.localPath || row.error || '')))
        } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
            row.status === 'RUNNING' ? h('button', { class: 'btn small', onclick: function () {
              core.api('hub/dl/pause', { id: row.id }).then(function () { core.toast(t('common.updated'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.rd.pause')) : null,
            row.status === 'RUNNING' || row.status === 'WAITING' ? h('button', { class: 'btn small', onclick: function () {
              core.confirmDialog(t('hub.rd.cancel'), t('hub.rd.cancelConfirm', { name: row.title || ('#' + row.id) })).then(function (yes) {
                if (!yes) return
                core.api('hub/dl/cancel', { id: row.id }).then(function () { core.toast(t('common.updated'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t('hub.rd.cancel')) : null,
            row.status === 'FAILED' || row.status === 'PAUSED' ? h('button', { class: 'btn small', onclick: function () {
              core.api('hub/dl/retry', { id: row.id }).then(function () { core.toast(t('common.updated'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.rd.retry')) : null,
            row.status !== 'RUNNING' && row.status !== 'WAITING' ? h('button', { class: 'btn small danger', onclick: function () {
              core.confirmDialog(t('hub.rd.taskDeleteTitle'), t('hub.rd.taskDeleteConfirm', { name: row.title || ('#' + row.id) })).then(function (yes) {
                if (!yes) return
                core.api('hub/dl/delete', { ids: [row.id] }).then(function () {
                  core.toast(t('common.deleted'), 'ok')
                  reload()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t('hub.rd.delete')) : null)
        } }
      ], tasks) : h('div', { class: 'notice' }, h('div', null, t('hub.rd.emptyQueue')), h('div', { class: 'muted' }, t('hub.rd.queueHint'))))
    var keyword = (current.keyword || '').toLowerCase()
    var filtered = records.filter(function (row) { return !keyword || (row.title + ' ' + row.url).toLowerCase().indexOf(keyword) >= 0 })
    var pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
    if (current.page > pages) current.page = pages
    var pageRows = filtered.slice((current.page - 1) * PAGE_SIZE, current.page * PAGE_SIZE)
    var history = h('div', null,
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('hub.rd.searchHistory'), 'aria-label': t('hub.rd.searchHistory'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); current.page = 1; core.render() } }),
        h('div', { class: 'spacer' }),
        h('span', { class: 'muted' }, t('hub.rd.storage') + t('hub.rd.colon') + (root ? t('hub.rd.storageOk') + root : t('hub.rd.storageMissing')))),
      pageRows.length ? core.table([
        { title: t('hub.rd.colTitle'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.title), h('div', { class: 'muted' }, row.url)) } },
        { title: t('hub.rd.colStatus'), render: function (row) { return row.status } },
        { title: t('hub.rd.colLocalFile'), render: function (row) { return row.localPath || row.note || '—' } },
        { title: t('common.time'), render: function (row) { return (row.createdAt || '').slice(0, 16).replace('T', ' ') } }
      ], pageRows) : h('div', { class: 'notice' }, t('hub.rd.emptyHistory')),
      h('div', { class: 'toolbar', style: 'margin-top:6px' },
        h('button', { class: 'btn small', disabled: current.page <= 1, onclick: function () { current.page -= 1; core.render() } }, t('hub.rd.prev')),
        h('span', { class: 'muted' }, t('hub.rd.page', { page: current.page, pages: pages })),
        h('button', { class: 'btn small', disabled: current.page >= pages, onclick: function () { current.page += 1; core.render() } }, t('hub.rd.next'))))
    var assetsState = current.assets
    var assetSelected = Object.keys(assetsState.selected).filter(function (id) { return assetsState.selected[id] }).map(Number)
    var uploadInput = h('input', {
      type: 'file', multiple: true, style: 'display:none', 'aria-label': t('hub.as.upload'),
      onchange: function (event) {
        var files = Array.prototype.slice.call(event.target.files || [])
        if (!files.length) return
        assetsState.uploading = true
        core.render()
        // 逐个上传：后端按 sha256 去重，重复文件返回 deduped，不重复写盘。
        files.reduce(function (chain, file) {
          return chain.then(function () {
            return new Promise(function (resolve) {
              var reader = new FileReader()
              reader.onload = function () {
                var data = String(reader.result || '')
                var comma = data.indexOf(',')
                core.api('hub/assets/upload', {
                  name: file.name, mime: file.type || 'application/octet-stream',
                  base64: comma >= 0 ? data.slice(comma + 1) : data, groupId: assetsState.groupId || 0,
                }).then(function (result) {
                  if (result && result.deduped) core.toast(t('hub.as.duplicate', { name: file.name }), 'ok')
                }).catch(function (error) { core.reportError(t('common.error'), error) }).then(resolve)
              }
              reader.onerror = function () { resolve() }
              reader.readAsDataURL(file)
            })
          })
        }, Promise.resolve()).then(function () {
          assetsState.uploading = false
          event.target.value = ''
          assetsState.reload()
        })
      }
    })
    var groupSelect = core.singleSelect([{ value: '0', label: t('hub.as.allGroups') }].concat(assetsState.groups.map(function (group) { return { value: String(group.id), label: group.name } })), String(assetsState.groupId || 0),
      function (value) { assetsState.groupId = Number(value) || 0; assetsState.reload() })
    groupSelect.setAttribute('aria-label', t('hub.as.group'))
    var kindSelect = core.singleSelect([{ value: '', label: t('hub.as.allKinds') }, { value: 'IMAGE', label: t('hub.as.image') }, { value: 'VIDEO', label: t('hub.as.video') }, { value: 'AUDIO', label: t('hub.as.audio') }, { value: 'TEXT', label: t('hub.as.text') }], assetsState.kind,
      function (value) { assetsState.kind = value; assetsState.reload() })
    kindSelect.setAttribute('aria-label', t('hub.as.kind'))
    var assets = h('div', null,
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        groupSelect,
        kindSelect,
        h('input', { type: 'search', placeholder: t('hub.as.search'), 'aria-label': t('hub.as.search'), value: assetsState.keyword, onchange: function (event) { assetsState.keyword = event.target.value.trim(); assetsState.reload() } }),
        h('button', { class: 'btn primary', disabled: assetsState.uploading, onclick: function () { uploadInput.click() } }, assetsState.uploading ? t('common.loading') : t('hub.as.upload')),
        h('button', { class: 'btn', onclick: function () {
          core.openForm({
            title: t('hub.as.newGroup'),
            submitText: t('common.save'),
            fields: [{ name: 'name', label: t('hub.as.groupName'), required: true }],
            onSubmit: function (values) {
              return core.api('hub/assets/group/save', { name: values.name }).then(function () {
                core.toast(t('hub.as.groupSaved'), 'ok')
                assetsState.reload()
              })
            },
          })
        } }, t('hub.as.newGroup')),
        assetsState.groupId
          ? h('button', { class: 'btn danger', onclick: function () {
            var group = assetsState.groups.filter(function (item) { return item.id === assetsState.groupId })[0]
            core.confirmDialog(t('hub.as.deleteGroup'), t('hub.as.deleteGroupConfirm', { name: (group && group.name) || ('#' + assetsState.groupId) }), { danger: true }).then(function (yes) {
              if (!yes) return
              core.api('hub/assets/group/delete', { id: assetsState.groupId }).then(function () {
                core.toast(t('hub.as.groupDeleted'), 'ok')
                assetsState.groupId = 0
                assetsState.reload()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            })
          } }, t('hub.as.deleteGroup'))
          : null,
        h('button', { class: 'btn danger', disabled: !assetSelected.length, onclick: function () {
          core.confirmDialog(t('hub.as.deleteTitle'), t('hub.as.deleteConfirm', { count: assetSelected.length })).then(function (yes) {
            if (!yes) return
            core.api('hub/assets/delete', { ids: assetSelected }).then(function (result) {
              core.toast(t('hub.as.deleted', { count: (result && result.deleted) || 0 }), 'ok')
              assetsState.selected = {}
              assetsState.reload()
            }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.as.deleteSelected')),
        uploadInput),
      assetsState.items.length ? core.table([
        { title: '', render: function (row) { return h('input', { type: 'checkbox', 'aria-label': row.name || ('#' + row.id), checked: !!assetsState.selected[row.id], onchange: function () { assetsState.selected[row.id] = !assetsState.selected[row.id]; core.render() } }) } },
        { title: t('hub.as.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, (row.path || '').slice(0, 64))) } },
        { title: t('hub.as.kind'), render: function (row) { return h('span', { class: 'pill' }, row.kind) } },
        { title: t('hub.as.size'), render: function (row) { return row.size ? Math.round(row.size / 1024) + ' KB' : '—' } },
        { title: t('hub.as.group'), render: function (row) { var group = assetsState.groups.filter(function (item) { return item.id === row.groupId })[0]; return group ? group.name : t('common.none') } },
        { title: t('hub.as.created'), render: function (row) { return (row.createdAt || '').slice(0, 16).replace('T', ' ') } }
      ], assetsState.items) : h('div', { class: 'notice' }, h('div', null, t('hub.as.empty')), h('div', { class: 'muted' }, t('hub.as.hint'))))
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 8px' }, t('hub.rd.title')),
      h('div', { class: 'tabs' },
        tabButton('sniff', t('hub.rd.sniffTab'), items.length),
        tabButton('queue', t('hub.rd.queueTab'), tasks.length),
        tabButton('history', t('hub.rd.historyTab'), records.length),
        tabButton('assets', t('hub.as.tab'), assetsState.items.length)),
      h('div', { style: 'margin-top:8px' }, current.tab === 'queue' ? queue : current.tab === 'history' ? history : current.tab === 'assets' ? assets : sniff))
  })
})(window)
