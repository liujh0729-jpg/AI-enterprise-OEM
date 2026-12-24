/**
 * 新媒体矩阵运营 · 汇总预览库 视图。
 * 由 marketing-app.js 的 creatorHubShell 按导航 key 渲染；模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return
  // 汇总预览库：跨平台统一素材画廊，预览、提取文案、AI 拆解。
  hub.text['hub.mh.tabAll'] = { zh: '全部内容', en: 'All' }
  hub.text['hub.mh.tabMonitor'] = { zh: '主页作品监控', en: 'Profile monitor' }
  hub.text['hub.mh.tabKeyword'] = { zh: '关键词采集', en: 'Keyword' }
  hub.text['hub.mh.tabOwned'] = { zh: '自有已发', en: 'Owned' }
  hub.text['hub.mh.tabShare'] = { zh: '链接下载', en: 'Link download' }
  hub.text['hub.mh.tabLocal'] = { zh: '本地提取', en: 'Local extract' }
  hub.text['hub.mh.note'] = { zh: '点击作品进入拆解工作台 · 弹窗内 ← / → 连续翻页 · Esc 返回', en: 'Click a work to open the studio · ← / → to page · Esc to return' }
  hub.text['hub.mh.history'] = { zh: '历史素材库', en: 'History' }
  hub.text['hub.mh.search'] = { zh: '搜文案关键词 / 作者 / 监控备注 / 作品 ID…', en: 'Search text, author, note, work ID…' }
  hub.text['hub.mh.platform'] = { zh: '全部平台', en: 'All platforms' }
  hub.text['hub.mh.kind'] = { zh: '全部载体', en: 'All media' }
  hub.text['hub.mh.kindVideo'] = { zh: '视频', en: 'Video' }
  hub.text['hub.mh.kindImage'] = { zh: '图文 / 图集', en: 'Image / gallery' }
  hub.text['hub.mh.minLikes'] = { zh: '最低赞数', en: 'Min likes' }
  hub.text['hub.mh.downloadedOnly'] = { zh: '仅已下载', en: 'Downloaded only' }
  hub.text['hub.mh.transcriptOnly'] = { zh: '仅已提文案', en: 'With transcript' }
  hub.text['hub.mh.sortRecent'] = { zh: '最新抓取入库', en: 'Recently captured' }
  hub.text['hub.mh.sortNew'] = { zh: '最新发布时间', en: 'Newest published' }
  hub.text['hub.mh.sortLike'] = { zh: '点赞从高到低', en: 'Most liked' }
  hub.text['hub.mh.sortComment'] = { zh: '评论从高到低', en: 'Most commented' }
  hub.text['hub.mh.selectPage'] = { zh: '全选本页', en: 'Select page' }
  hub.text['hub.mh.unselectPage'] = { zh: '取消本页', en: 'Unselect page' }
  hub.text['hub.mh.localExtract'] = { zh: '本地文件提文案', en: 'Extract local files' }
  hub.text['hub.mh.exportTable'] = { zh: '导出文案表', en: 'Export transcript table' }
  hub.text['hub.mh.gallery'] = { zh: '画廊', en: 'Gallery' }
  hub.text['hub.mh.table'] = { zh: '表格', en: 'Table' }
  hub.text['hub.mh.selected'] = { zh: '已选 {count} 条素材', en: '{count} selected' }
  hub.text['hub.mh.preset'] = { zh: '批量分析预设模板', en: 'Analysis preset' }
  hub.text['hub.mh.batchExtract'] = { zh: '批量提取文案与拆解', en: 'Batch extract' }
  hub.text['hub.mh.exportSelected'] = { zh: '导出所选文案 (.xlsx)', en: 'Export selected (.xlsx)' }
  hub.text['hub.mh.batchDelete'] = { zh: '批量删除', en: 'Delete' }
  hub.text['hub.mh.clearSel'] = { zh: '清空选择', en: 'Clear' }
  hub.text['hub.mh.colPlatform'] = { zh: '平台 / 来源', en: 'Platform / source' }
  hub.text['hub.mh.colContent'] = { zh: '作品内容', en: 'Content' }
  hub.text['hub.mh.colAuthor'] = { zh: '作者 / 任务', en: 'Author / task' }
  hub.text['hub.mh.colMetrics'] = { zh: '互动指标', en: 'Metrics' }
  hub.text['hub.mh.colStatus'] = { zh: '媒体与文案状态', en: 'Media & transcript' }
  hub.text['hub.mh.colOps'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.mh.statusTranscript'] = { zh: '已提文案', en: 'Transcript ready' }
  hub.text['hub.mh.statusExtracting'] = { zh: '提取中…', en: 'Extracting…' }
  hub.text['hub.mh.statusFailed'] = { zh: '提取失败', en: 'Extract failed' }
  hub.text['hub.mh.statusLocal'] = { zh: '已存本地', en: 'Saved locally' }
  hub.text['hub.mh.statusOwned'] = { zh: '自有作品', en: 'Owned work' }
  hub.text['hub.mh.statusMeta'] = { zh: '仅元数据', en: 'Metadata only' }
  hub.text['hub.mh.empty'] = { zh: '没有匹配的内容记录', en: 'No matching content' }
  hub.text['hub.mh.emptyHint'] = { zh: '调整筛选条件，点击上方「本地文件提文案」，或前往「主页作品监控 / 关键词采集 / 链接下载」捕获新内容。', en: 'Adjust filters, extract local files, or capture content under monitor / keyword / link download.' }
  hub.text['hub.mh.loading'] = { zh: '正在汇聚多平台作品库…', en: 'Gathering the multi-platform library…' }
  hub.text['hub.mh.prev'] = { zh: '上一条', en: 'Previous' }
  hub.text['hub.mh.next'] = { zh: '下一条', en: 'Next' }
  hub.text['hub.mh.tabPolished'] = { zh: '精校文案', en: 'Polished' }
  hub.text['hub.mh.tabRaw'] = { zh: '逐字稿', en: 'Transcript' }
  hub.text['hub.mh.tabOriginal'] = { zh: '原稿', en: 'Original' }
  hub.text['hub.mh.tabVisual'] = { zh: '画面文字', en: 'On-screen' }
  hub.text['hub.mh.tabAnalysis'] = { zh: 'AI 拆解', en: 'AI breakdown' }
  hub.text['hub.mh.tabComments'] = { zh: '高赞评论', en: 'Top comments' }
  hub.text['hub.mh.extractOne'] = { zh: '一键提取', en: 'Extract' }
  hub.text['hub.mh.reExtract'] = { zh: '重新提取', en: 'Re-extract' }
  hub.text['hub.mh.debug'] = { zh: '调试详情', en: 'Debug' }
  hub.text['hub.mh.config'] = { zh: '接口配置', en: 'API config' }
  hub.text['hub.mh.toPublish'] = { zh: '带入群发', en: 'To publish' }
  hub.text['hub.mh.rawPublish'] = { zh: '原样群发', en: 'Publish as is' }
  hub.text['hub.mh.copyDesc'] = { zh: '复制描述', en: 'Copy caption' }
  hub.text['hub.mh.downloadCover'] = { zh: '下载封面', en: 'Download cover' }
  hub.text['hub.mh.locate'] = { zh: '定位文件', en: 'Locate file' }
  hub.text['hub.mh.origin'] = { zh: '原网页', en: 'Original page' }
  hub.text['hub.mh.delete'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.mh.uploadTitle'] = { zh: '本地音视频 / 图集文案提取', en: 'Local audio/video/gallery extraction' }
  hub.text['hub.mh.chooseFiles'] = { zh: '选择文件（可多选）', en: 'Choose files' }
  hub.text['hub.mh.chooseDir'] = { zh: '选择整个目录', en: 'Choose a folder' }
  hub.text['hub.mh.remark'] = { zh: '备注标题', en: 'Note title' }
  hub.text['hub.mh.template'] = { zh: '提取与拆解模板', en: 'Extraction template' }
  hub.text['hub.mh.uploadStart'] = { zh: '上传并开始提取', en: 'Upload and extract' }
  hub.text['hub.mh.noComments'] = { zh: '这条作品还没有高赞评论。', en: 'No top comments yet.' }
  hub.text['hub.mh.deleteTitle'] = { zh: '删除素材', en: 'Delete material' }
  hub.text['hub.mh.deleteConfirm'] = { zh: '删除素材「{title}」？此操作不可恢复。', en: 'Delete material "{title}"? This cannot be undone.' }
  hub.text['hub.mh.batchDeleteConfirm'] = { zh: '删除所选 {count} 条素材？此操作不可恢复。', en: 'Delete {count} selected materials? This cannot be undone.' }
  hub.text['hub.mh.historyHint'] = { zh: '已切换到全部来源并重置筛选条件', en: 'Switched to all sources and reset filters' }
  hub.text['hub.mh.select'] = { zh: '选择', en: 'Select' }
  hub.text['hub.mh.sort'] = { zh: '排序', en: 'Sort' }

  function mediaState (S) {
    if (!S.hubMedia) S.hubMedia = { data: null, source: 'all', keyword: '', platform: '', kind: '', minLikes: '', downloadedOnly: false, transcriptOnly: false, sort: 'recent', selected: {}, detail: null, detailTab: 'polished', error: '', loadedScope: null }
    return S.hubMedia
  }

  // 详情弹层的 Esc 监听：每次 render 都会重建弹层节点，所以用一个模块级变量保存当前 handler，
  // 弹层关闭或重新渲染时移除旧的监听，避免泄漏。
  var detailEscHandler = null
  function clearDetailEsc () {
    if (detailEscHandler) {
      document.removeEventListener('keydown', detailEscHandler)
      detailEscHandler = null
    }
  }

  hub.register('media-hub', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = mediaState(core.S)
    var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
    if (current.loadedScope !== scope) {
      current.loadedScope = scope
      current.data = null
    }
    var reload = function () { current.data = null; current.loadedScope = scope; core.render() }
    if (!current.data) {
      var params = new URLSearchParams()
      params.set('source', current.source)
      params.set('sort', current.sort)
      if (current.keyword) params.set('keyword', current.keyword)
      var effectivePlatform = scope || current.platform
      if (effectivePlatform) params.set('platform', effectivePlatform)
      if (current.kind) params.set('kind', current.kind)
      if (current.minLikes) params.set('minLikes', current.minLikes)
      if (current.downloadedOnly) params.set('downloadedOnly', 'true')
      if (current.transcriptOnly) params.set('transcriptOnly', 'true')
      core.api('hub/media?' + params.toString()).then(function (data) {
        current.data = data
        core.render()
      }).catch(function (error) {
        current.error = error.message || String(error)
        current.data = { items: [], total: 0 }
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('hub.mh.loading')))
    }
    var items = (current.data.items || [])
    var selectedIds = Object.keys(current.selected).filter(function (id) { return current.selected[id] }).map(Number)
    var tabs = [['all', 'hub.mh.tabAll'], ['monitor', 'hub.mh.tabMonitor'], ['keyword', 'hub.mh.tabKeyword'], ['owned', 'hub.mh.tabOwned'], ['share', 'hub.mh.tabShare'], ['local', 'hub.mh.tabLocal']]
    var statusLabel = function (row) {
      var map = { DONE: 'hub.mh.statusTranscript', RUNNING: 'hub.mh.statusExtracting', FAILED: 'hub.mh.statusFailed' }
      return t(map[row.transcriptStatus] || 'hub.mh.statusMeta')
    }
    var closeDetail = function () {
      clearDetailEsc()
      current.detail = null
      core.render()
    }
    if (!current.detail) clearDetailEsc()
    var openDetail = function (id) {
      core.api('hub/media?id=' + id).then(function (detail) {
        current.detail = detail
        core.render()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var detailModal = function () {
      if (!current.detail) return null
      var detail = current.detail
      var tab = current.detailTab
      var body = tab === 'analysis' ? (detail.analysis || t('common.none'))
        : tab === 'visual' ? (detail.visualText || t('common.none'))
          : tab === 'raw' ? (detail.rawText || detail.text || t('common.none'))
            : tab === 'comments' ? ((detail.comments || []).length ? (detail.comments || []).map(function (row) { return '[' + row.likes + '] ' + row.user + '：' + row.text }).join('\n') : t('hub.mh.noComments'))
              : (detail.text || t('common.none'))
      // 每次 render 都会重建弹层：先移除上一次的 Esc 监听，再绑定当前这份。
      clearDetailEsc()
      detailEscHandler = function (event) {
        if (event.key === 'Escape' || event.key === 'Esc') {
          event.preventDefault()
          closeDetail()
        }
      }
      document.addEventListener('keydown', detailEscHandler)
      return h('div', { class: 'modal-backdrop', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', onclick: function (event) { if (event.target === event.currentTarget) closeDetail() } },
        h('div', { class: 'modal', style: 'width:min(900px,96vw)' },
          h('div', { class: 'toolbar' },
            h('h3', { style: 'margin:0' }, detail.title || ('#' + detail.id)),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: closeDetail }, t('common.close'))),
          h('div', { class: 'tabs' },
            [['polished', 'hub.mh.tabPolished'], ['raw', 'hub.mh.tabRaw'], ['original', 'hub.mh.tabOriginal'], ['visual', 'hub.mh.tabVisual'], ['analysis', 'hub.mh.tabAnalysis'], ['comments', 'hub.mh.tabComments']].map(function (item) {
              return h('button', { class: 'tab' + (tab === item[0] ? ' active' : ''), onclick: function () { current.detailTab = item[0]; core.render() } }, t(item[1]))
            })),
          h('div', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:320px;overflow:auto;margin:8px 0' }, body),
          h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
            h('button', { class: 'btn small primary', onclick: function () {
              core.api('hub/media/extract', { id: detail.id, model: core.S.aiModel }).then(function () { closeDetail(); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.mh.extractOne')),
            h('button', { class: 'btn small', onclick: function () {
              core.api('hub/media/extract', { id: detail.id, model: core.S.aiModel }).then(function () { openDetail(detail.id) }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.mh.reExtract')),
            h('button', { class: 'btn small', onclick: function () { core.setHubNav('publish') } }, t('hub.mh.toPublish')),
            h('button', { class: 'btn small', onclick: function () {
              core.copyText(detail.text || '')
            } }, t('hub.mh.copyDesc')),
            detail.url ? h('a', { class: 'btn small', href: core.safeHref(detail.url), target: '_blank', rel: 'noreferrer' }, t('hub.mh.origin')) : null,
            h('button', { class: 'btn small danger', onclick: function () {
              core.confirmDialog(t('hub.mh.deleteTitle'), t('hub.mh.deleteConfirm', { title: detail.title || ('#' + detail.id) })).then(function (yes) {
                if (!yes) return
                core.api('hub/media/delete', { ids: [detail.id] }).then(function () {
                  core.toast(t('common.deleted'), 'ok')
                  closeDetail()
                  reload()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t('hub.mh.delete')),
            h('span', { class: 'spacer' }),
            ['TXT', 'SRT', 'MD', 'JSON'].map(function (format) {
              return h('button', { class: 'btn small', onclick: function () { core.downloadText('work-' + detail.id + '.' + format.toLowerCase(), format === 'JSON' ? JSON.stringify(detail, null, 2) : (detail.text || ''), 'text/plain') } }, format)
            }))))
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', { class: 'tab' + (current.source === item[0] ? ' active' : ''), onclick: function () { current.source = item[0]; reload() } }, t(item[1]))
      })),
      h('div', { class: 'muted', style: 'margin:6px 0' }, t('hub.mh.note')),
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        h('button', { class: 'btn small', onclick: function () {
          current.source = 'all'
          current.keyword = ''
          current.platform = ''
          current.kind = ''
          current.minLikes = ''
          current.downloadedOnly = false
          current.transcriptOnly = false
          current.sort = 'recent'
          core.toast(t('hub.mh.historyHint'), 'ok')
          reload()
        } }, t('hub.mh.history')),
        h('input', { type: 'search', placeholder: t('hub.mh.search'), 'aria-label': t('hub.mh.search'), value: current.keyword, style: 'min-width:220px', onchange: function (event) { current.keyword = event.target.value.trim(); reload() } }),
        (function () {
          var platformFilter = core.singleSelect([{ value: '', label: t('hub.mh.platform') }].concat((hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })), scope || current.platform, function (value) { current.platform = value; reload() })
          platformFilter.setAttribute('aria-label', t('hub.mh.platform'))
          return platformFilter
        })(),
        (function () {
          var kindFilter = core.singleSelect([{ value: '', label: t('hub.mh.kind') }, { value: 'VIDEO', label: t('hub.mh.kindVideo') }, { value: 'GALLERY', label: t('hub.mh.kindImage') }], current.kind, function (value) { current.kind = value; reload() })
          kindFilter.setAttribute('aria-label', t('hub.mh.kind'))
          return kindFilter
        })(),
        h('input', { type: 'number', min: 0, placeholder: t('hub.mh.minLikes'), 'aria-label': t('hub.mh.minLikes'), value: current.minLikes, style: 'width:96px', onchange: function (event) { current.minLikes = event.target.value; reload() } }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.mh.downloadedOnly'), checked: current.downloadedOnly, onchange: function (event) { current.downloadedOnly = event.target.checked; reload() } }), t('hub.mh.downloadedOnly')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.mh.transcriptOnly'), checked: current.transcriptOnly, onchange: function (event) { current.transcriptOnly = event.target.checked; reload() } }), t('hub.mh.transcriptOnly')),
        (function () {
          var sortFilter = core.singleSelect([{ value: 'recent', label: t('hub.mh.sortRecent') }, { value: 'new', label: t('hub.mh.sortNew') }, { value: 'like', label: t('hub.mh.sortLike') }, { value: 'comment', label: t('hub.mh.sortComment') }], current.sort, function (value) { current.sort = value; reload() })
          sortFilter.setAttribute('aria-label', t('hub.mh.sort'))
          return sortFilter
        })(),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { core.setHubNav('download') } }, t('hub.mh.localExtract')),
        h('button', { class: 'btn small', onclick: function () {
          core.downloadText('media-hub.csv', [['标题', '作者', '平台', '赞', '评']].concat(items.map(function (row) { return [row.title, row.author, row.platform, row.likes, row.comments] })).map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
        } }, t('hub.mh.exportTable'))),
      selectedIds.length ? h('div', { class: 'notice' },
        h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
          h('strong', null, t('hub.mh.selected', { count: selectedIds.length })),
          h('button', { class: 'btn small', onclick: function () { core.api('hub/media/batch', { ids: selectedIds, model: core.S.aiModel }).then(function () { current.selected = {}; reload() }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.mh.batchExtract')),
          h('button', { class: 'btn small', onclick: function () {
            core.downloadText('selected-transcripts.csv', items.filter(function (row) { return selectedIds.indexOf(row.id) >= 0 }).map(function (row) { return row.id + ',' + (row.title || '') }).join('\n'), 'text/csv')
          } }, t('hub.mh.exportSelected')),
          h('button', { class: 'btn small danger', onclick: function () {
            core.confirmDialog(t('hub.mh.deleteTitle'), t('hub.mh.batchDeleteConfirm', { count: selectedIds.length })).then(function (yes) {
              if (!yes) return
              core.api('hub/media/delete', { ids: selectedIds }).then(function () {
                core.toast(t('common.deleted'), 'ok')
                current.selected = {}
                reload()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            })
          } }, t('hub.mh.batchDelete')),
          h('button', { class: 'btn small', onclick: function () { current.selected = {}; core.render() } }, t('hub.mh.clearSel')))) : null,
      items.length ? core.table([
        { title: '', render: function (row) { return h('input', { type: 'checkbox', 'aria-label': t('hub.mh.select'), checked: Boolean(current.selected[row.id]), onchange: function () { current.selected[row.id] = !current.selected[row.id]; core.render() } }) } },
        { title: t('hub.mh.colPlatform'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, (hub.platform(row.platform) || {}).label || row.platform), h('div', { class: 'muted' }, row.source)) } },
        { title: t('hub.mh.colContent'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openDetail(row.id) } }, (row.title || '作品 #' + row.id).slice(0, 40)) } },
        { title: t('hub.mh.colAuthor'), render: function (row) { return (row.author || '') + (row.task ? ' · ' + row.task : '') } },
        { title: t('hub.mh.colMetrics'), render: function (row) { return '赞 ' + (row.likes || 0) + ' · 评 ' + (row.comments || 0) } },
        { title: t('hub.mh.colStatus'), render: function (row) { return h('div', null, h('span', { class: 'pill' }, statusLabel(row)), row.downloaded ? h('span', { class: 'pill' }, t('hub.mh.statusLocal')) : h('span', { class: 'pill' }, t('hub.mh.statusMeta'))) } },
        { title: t('hub.mh.colOps'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openDetail(row.id) } }, t('common.edit')) } }
      ], items) : h('div', { class: 'notice' }, h('div', null, t('hub.mh.empty')), h('div', { class: 'muted' }, t('hub.mh.emptyHint'))),
      detailModal())
  })

  // 选品：从已捕获的高互动作品里挑出可复用选题。
  hub.text['hub.pick.title'] = { zh: '选品', en: 'Content picks' }
  hub.text['hub.pick.hint'] = { zh: '按互动量排序已捕获作品，勾选后可复用素材或跟进增长。', en: 'Captured works ranked by engagement; select to reuse assets or track growth.' }
  hub.text['hub.pick.empty'] = { zh: '还没有可选的素材：先去「首页推荐流」或「关键词采集」捕获内容。', en: 'No material yet: capture content under Feed or Keyword collection first.' }
  hub.register('pick', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = core.S
    var picked = (state.hub && state.hub.picked) || {}
    var toggle = function (id) {
      if (!state.hub) return
      state.hub.picked = state.hub.picked || {}
      state.hub.picked[id] = !state.hub.picked[id]
      core.render()
    }
    var load = function () {
      if (state.hubPicks !== undefined) return
      state.hubPicks = null
      core.api('hub/media?source=all&sort=likes').then(function (data) {
        state.hubPicks = (data && data.items) || []
        core.render()
      }).catch(function (error) {
        state.hubPicks = []
        core.reportError(t('common.error'), error)
      })
    }
    if (state.hubPicks === undefined) { load(); return h('div', { class: 'notice' }, t('common.loading')) }
    var items = state.hubPicks || []
    var chosen = Object.keys(picked).filter(function (id) { return picked[id] })
    return h('div', null,
      h('h2', { style: 'margin:0 0 4px' }, t('hub.pick.title')),
      h('p', { class: 'muted', style: 'margin:0 0 12px' }, t('hub.pick.hint')),
      h('div', { class: 'toolbar' },
        h('span', { class: 'muted' }, '已选 ' + chosen.length),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', disabled: !chosen.length, onclick: function () { core.setHubNav('publish') } }, '去矩阵群发'),
        h('button', { class: 'btn small primary', disabled: !chosen.length, onclick: function () {
          core.api('hub/media/batch', { ids: chosen.map(Number) }).then(function () { core.toast(t('common.saved'), 'ok') }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, '批量提取文案')),
      items.length ? h('div', { class: 'grid' }, items.map(function (item) {
        return h('article', { class: 'panel', style: 'margin-bottom:8px' },
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', 'aria-label': t('hub.mh.select') + ' ' + (item.title || item.url || ('#' + item.id)), checked: Boolean(picked[item.id]), onchange: function () { toggle(item.id) } }),
            h('strong', null, item.title || item.url || ('#' + item.id))),
          h('div', { class: 'muted' }, [item.platform, item.author, '赞 ' + (item.likes || 0), '评 ' + (item.comments || 0)].filter(Boolean).join(' · ')))
      })) : h('div', { class: 'notice' }, t('hub.pick.empty')))
  })
})(window)
