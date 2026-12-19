/**
 * 新媒体矩阵运营 · 首页推荐流 视图。
 *
 * 复刻 CreatorHub 的 feed-collections：KPI、筛选工具条、作品画廊/表格、
 * 选题洞察与采集任务卡。采集由内置 Chromium 在已登录账号上执行。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.fd.title'] = { zh: '首页推荐流', en: 'Home feed' }
  hub.text['hub.fd.tabResults'] = { zh: '推荐结果', en: 'Results' }
  hub.text['hub.fd.tabInsights'] = { zh: '选题洞察', en: 'Insights' }
  hub.text['hub.fd.tabTasks'] = { zh: '采集任务', en: 'Tasks' }
  hub.text['hub.fd.kpiActive'] = { zh: '活跃推荐流任务', en: 'Active feed tasks' }
  hub.text['hub.fd.kpiActiveHint'] = { zh: '独立调度 · 风控自保开启', en: 'Independent schedule · risk guard on' }
  hub.text['hub.fd.kpiRisk'] = { zh: '{count} 个触发风控自动暂停', en: '{count} auto-paused by risk' }
  hub.text['hub.fd.kpiDedup'] = { zh: '去重推荐作品', en: 'Deduplicated works' }
  hub.text['hub.fd.kpiDedupHint'] = { zh: '累计发现 {count} 条记录', en: '{count} records found' }
  hub.text['hub.fd.kpiCo'] = { zh: '多账号共现作品', en: 'Multi-account works' }
  hub.text['hub.fd.kpiCoHint'] = { zh: '≥ 2 账号同时刷到 · 点此筛选', en: 'Seen by ≥ 2 accounts · click to filter' }
  hub.text['hub.fd.kpiDownloaded'] = { zh: '按需已下载媒体', en: 'Downloaded media' }
  hub.text['hub.fd.kpiDownloadedHint'] = { zh: '仅存元数据 · 勾选错峰下载', en: 'Metadata only · select to download' }
  hub.text['hub.fd.channelsNote'] = { zh: '微信视频号 · 本机桌面微信通道', en: 'WeChat Channels · desktop WeChat channel' }
  hub.text['hub.fd.configureChannel'] = { zh: '配置微信通道', en: 'Configure WeChat' }
  hub.text['hub.fd.ipRisk'] = { zh: '同出口 IP 关联风险提醒', en: 'Shared egress IP risk' }
  hub.text['hub.fd.localOnly'] = { zh: '纯本地数据分析 · 零额外风控请求', en: 'Local analysis only · no extra risk requests' }
  hub.text['hub.fd.export'] = { zh: '导出 Excel', en: 'Export Excel' }
  hub.text['hub.fd.search'] = { zh: '搜索作品标题、#话题、作者或作品 ID', en: 'Search title, #topic, author or ID' }
  hub.text['hub.fd.quickAll'] = { zh: '全部作品', en: 'All' }
  hub.text['hub.fd.quick72'] = { zh: '72h 新发', en: 'New 72h' }
  hub.text['hub.fd.quickSave'] = { zh: '高收藏干货', en: 'High saves' }
  hub.text['hub.fd.quickComment'] = { zh: '高评论热议', en: 'High comments' }
  hub.text['hub.fd.quickCo'] = { zh: '多号共现', en: 'Multi-account' }
  hub.text['hub.fd.sortRecent'] = { zh: '最近采集', en: 'Recent' }
  hub.text['hub.fd.sortFirst'] = { zh: '首次发现', en: 'First found' }
  hub.text['hub.fd.sortCo'] = { zh: '多账号共现最多', en: 'Most shared' }
  hub.text['hub.fd.sortLike'] = { zh: '点赞最高', en: 'Most likes' }
  hub.text['hub.fd.sortSave'] = { zh: '收藏最高', en: 'Most saves' }
  hub.text['hub.fd.sortComment'] = { zh: '评论最高', en: 'Most comments' }
  hub.text['hub.fd.sortNew'] = { zh: '最新发布', en: 'Newest' }
  hub.text['hub.fd.statusMeta'] = { zh: '仅元数据', en: 'Metadata only' }
  hub.text['hub.fd.statusQueued'] = { zh: '排队下载', en: 'Queued' }
  hub.text['hub.fd.statusDownloading'] = { zh: '下载中', en: 'Downloading' }
  hub.text['hub.fd.statusDone'] = { zh: '已下载', en: 'Downloaded' }
  hub.text['hub.fd.statusFailed'] = { zh: '下载失败', en: 'Failed' }
  hub.text['hub.fd.selected'] = { zh: '已勾选 {count} 条作品', en: '{count} selected' }
  hub.text['hub.fd.reuse'] = { zh: '复用所选', en: 'Reuse' }
  hub.text['hub.fd.batchDownload'] = { zh: '批量下载所选', en: 'Download selected' }
  hub.text['hub.fd.delete'] = { zh: '删除记录', en: 'Delete' }
  hub.text['hub.fd.unselect'] = { zh: '取消勾选', en: 'Unselect' }
  hub.text['hub.fd.pager'] = { zh: '共 {total} 条去重作品 · 第 {page} / {pages} 页', en: '{total} works · page {page}/{pages}' }
  hub.text['hub.fd.empty'] = { zh: '还没有采集到首页推荐流作品', en: 'No feed works yet' }
  hub.text['hub.fd.emptyFilter'] = { zh: '当前筛选条件下暂无匹配作品', en: 'No work matches the filter' }
  hub.text['hub.fd.emptyHint'] = { zh: '绑定「采集号 / 混合号」（主号受风控隔离保护），即可手动或定时采集账号真实的个性化首页推荐；微信视频号开启本机代理后支持边刷边采。', en: 'Bind a collection account to capture real personalized feeds manually or on schedule; WeChat Channels supports capture while browsing with a local proxy.' }
  hub.text['hub.fd.newTask'] = { zh: '新建推荐流任务', en: 'New feed task' }
  hub.text['hub.fd.viewTasks'] = { zh: '查看已有任务', en: 'View tasks' }
  hub.text['hub.fd.resetFilter'] = { zh: '重置全部筛选', en: 'Reset filters' }
  hub.text['hub.fd.reuseOne'] = { zh: '复用素材', en: 'Reuse' }
  hub.text['hub.fd.locate'] = { zh: '定位文件', en: 'Locate' }
  hub.text['hub.fd.download'] = { zh: '下载媒体', en: 'Download' }
  hub.text['hub.fd.track'] = { zh: '追增长', en: 'Track' }
  hub.text['hub.fd.tracked'] = { zh: '已追', en: 'Tracked' }
  hub.text['hub.fd.origin'] = { zh: '原链', en: 'Origin' }
  hub.text['hub.fd.colWork'] = { zh: '作品 / 平台', en: 'Work / platform' }
  hub.text['hub.fd.colAuthor'] = { zh: '作者', en: 'Author' }
  hub.text['hub.fd.colMetrics'] = { zh: '互动数据', en: 'Metrics' }
  hub.text['hub.fd.colAccount'] = { zh: '发现账号', en: 'Account' }
  hub.text['hub.fd.colRecent'] = { zh: '最近采集', en: 'Captured' }
  hub.text['hub.fd.colStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.fd.colOps'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.fd.insightTopics'] = { zh: '热门话题与关键词效率榜', en: 'Trending topics' }
  hub.text['hub.fd.insightHorses'] = { zh: '高潜黑马与爆款信号榜', en: 'Dark horses and hits' }
  hub.text['hub.fd.insightOverlap'] = { zh: '多账号推流画像与重合对比', en: 'Account overlap' }
  hub.text['hub.fd.insightDuration'] = { zh: '时长与体裁流量分布', en: 'Duration and format' }
  hub.text['hub.fd.taskStatusRunning'] = { zh: '定时运行中', en: 'Scheduled' }
  hub.text['hub.fd.taskStatusReady'] = { zh: '手动就绪', en: 'Manual ready' }
  hub.text['hub.fd.taskStatusRisk'] = { zh: '风控已暂停', en: 'Risk paused' }
  hub.text['hub.fd.taskStatusPaused'] = { zh: '已暂停', en: 'Paused' }
  hub.text['hub.fd.runNow'] = { zh: '立即采集', en: 'Run now' }
  hub.text['hub.fd.pause'] = { zh: '暂停', en: 'Pause' }
  hub.text['hub.fd.resume'] = { zh: '恢复', en: 'Resume' }
  hub.text['hub.fd.edit'] = { zh: '编辑', en: 'Edit' }
  hub.text['hub.fd.deleteTask'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.fd.toAccounts'] = { zh: '前往账号矩阵', en: 'Account matrix' }
  hub.text['hub.fd.toRisk'] = { zh: '前往风控中心', en: 'Risk center' }
  hub.text['hub.fd.openEnv'] = { zh: '打开账号环境', en: 'Open environment' }
  hub.text['hub.fd.taskAccount'] = { zh: '账号', en: 'Account' }
  hub.text['hub.fd.taskChannel'] = { zh: '频道', en: 'Channel' }
  hub.text['hub.fd.taskFrequency'] = { zh: '频率', en: 'Frequency' }
  hub.text['hub.fd.taskLimit'] = { zh: '单次上限', en: 'Per run' }
  hub.text['hub.fd.taskQuota'] = { zh: '今日配额', en: 'Today quota' }
  hub.text['hub.fd.taskFound'] = { zh: '累计发现', en: 'Total found' }
  hub.text['hub.fd.taskLast'] = { zh: '上次采集', en: 'Last run' }
  hub.text['hub.fd.taskNext'] = { zh: '下次定时', en: 'Next run' }
  hub.text['hub.fd.drawerTitle'] = { zh: '新建首页推荐流采集任务', en: 'New feed task' }
  hub.text['hub.fd.step1'] = { zh: '1. 目标平台与执行账号', en: '1. Platform and account' }
  hub.text['hub.fd.step2'] = { zh: '2. 采集节奏与风控上限', en: '2. Pace and limits' }
  hub.text['hub.fd.targetPlatform'] = { zh: '目标平台', en: 'Platform' }
  hub.text['hub.fd.execAccount'] = { zh: '执行登录账号', en: 'Account' }
  hub.text['hub.fd.channel'] = { zh: '推荐流频道', en: 'Channel' }
  hub.text['hub.fd.taskName'] = { zh: '任务名称', en: 'Task name' }
  hub.text['hub.fd.trigger'] = { zh: '采集触发方式', en: 'Trigger' }
  hub.text['hub.fd.triggerManual'] = { zh: '仅手动启动（推荐）', en: 'Manual (recommended)' }
  hub.text['hub.fd.triggerScheduled'] = { zh: '定时自动采集', en: 'Scheduled' }
  hub.text['hub.fd.frequency'] = { zh: '定时频率', en: 'Frequency' }
  hub.text['hub.fd.limit'] = { zh: '单次采集数量上限', en: 'Per-run limit' }
  hub.text['hub.fd.downloadPref'] = { zh: '按需下载默认偏好', en: 'Download defaults' }
  hub.text['hub.fd.quality'] = { zh: '画质偏好', en: 'Quality' }
  hub.text['hub.fd.downloadDir'] = { zh: '自定义下载目录', en: 'Download directory' }
  hub.text['hub.fd.create'] = { zh: '创建任务', en: 'Create task' }
  hub.text['hub.fd.insPlatform'] = { zh: '洞察平台', en: 'Platform' }
  hub.text['hub.fd.insAllPlatforms'] = { zh: '全部平台', en: 'All platforms' }
  hub.text['hub.fd.insRefresh'] = { zh: '刷新洞察', en: 'Refresh' }
  hub.text['hub.fd.insWorksTotal'] = { zh: '参与分析作品', en: 'Works analyzed' }
  hub.text['hub.fd.insCoTotal'] = { zh: '多账号共现作品', en: 'Multi-account works' }
  hub.text['hub.fd.insHorsesTotal'] = { zh: '高潜黑马作品', en: 'Dark horses' }
  hub.text['hub.fd.insLoading'] = { zh: '正在计算洞察…', en: 'Computing insights…' }
  hub.text['hub.fd.insEmpty'] = { zh: '暂无数据', en: 'No data' }
  hub.text['hub.fd.insEmptyHint'] = { zh: '采集到首页推荐流作品后，这里会自动生成话题效率、黑马与推流重合分析。', en: 'Topics, dark horses and overlap appear here after feed works are captured.' }
  hub.text['hub.fd.insTopic'] = { zh: '话题', en: 'Topic' }
  hub.text['hub.fd.insWorks'] = { zh: '作品', en: 'Works' }
  hub.text['hub.fd.insPlays'] = { zh: '播放', en: 'Plays' }
  hub.text['hub.fd.insScore'] = { zh: '效率分', en: 'Score' }
  hub.text['hub.fd.insWork'] = { zh: '作品', en: 'Work' }
  hub.text['hub.fd.insPlatformCol'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.fd.insRatio'] = { zh: '倍数', en: 'Ratio' }
  hub.text['hub.fd.insByKind'] = { zh: '体裁分布', en: 'By format' }
  hub.text['hub.fd.insByDuration'] = { zh: '时长分布', en: 'By duration' }
  hub.text['hub.fd.insCoOccurred'] = { zh: '多账号共现作品：{count}', en: 'Multi-account works: {count}' }
  hub.text['hub.fd.insPairs'] = { zh: '账号两两重合（前 10 对）', en: 'Account pairs (top 10)' }
  hub.text['hub.fd.insPair'] = { zh: '账号对', en: 'Account pair' }
  hub.text['hub.fd.insCoCount'] = { zh: '共现次数', en: 'Co-occurrences' }
  hub.text['hub.fd.insPairNone'] = { zh: '暂无账号共现，多绑定几个采集号后可见推流重合。', en: 'No account overlap yet; bind more collection accounts.' }
  hub.text['hub.fd.tasksEmpty'] = { zh: '还没有首页推荐流采集任务', en: 'No feed tasks yet' }
  hub.text['hub.fd.tasksEmptyHint'] = { zh: '新建任务后可按平台、账号与频率采集个性化推荐流，并自动去重入库。', en: 'Create a task to collect personalized feeds by platform, account and frequency with automatic dedup.' }
  hub.text['hub.fd.runHint'] = { zh: '已触发采集，最近运行 {at}', en: 'Collection triggered, last run {at}' }
  hub.text['hub.fd.paused'] = { zh: '任务已暂停', en: 'Task paused' }
  hub.text['hub.fd.resumed'] = { zh: '任务已恢复', en: 'Task resumed' }
  hub.text['hub.fd.deleteTaskConfirm'] = { zh: '确认删除任务「{name}」？删除后不再采集，且不可恢复。', en: 'Delete task "{name}"? Collection stops and cannot be undone.' }

  function state (S) {
    if (!S.hubFeed) {
      S.hubFeed = {
        data: null, view: 'results', selected: {}, keyword: '', quick: 'all', sort: 'recent', platform: '', error: '',
        insights: null, insightLoading: false,
        drawer: false, form: { platform: '', accountId: '', channel: '推荐', name: '', trigger: 'manual', frequency: '每 30 分钟', limit: 50, quality: 'original', downloadDir: '' },
      }
    }
    return S.hubFeed
  }

  function workRows (state) {
    var items = (state.data && state.data.items) || []
    var keyword = state.keyword.toLowerCase()
    var now = Date.now()
    var rows = items.filter(function (row) {
      if (state.platform && row.platform !== state.platform) return false
      if (state.quick === 'co' && !(row.accounts && row.accounts.length > 1)) return false
      if (state.quick === '72') {
        var at = Date.parse(row.capturedAt || row.publishedAt || '')
        if (!Number.isFinite(at) || now - at > 72 * 3600_000) return false
      }
      if (state.quick === 'save' && (row.saves || 0) < 100) return false
      if (state.quick === 'comment' && (row.comments || 0) < 100) return false
      if (keyword && [row.title, row.author, row.workId].join(' ').toLowerCase().indexOf(keyword) < 0) return false
      return true
    })
    var sort = state.sort
    return rows.sort(function (a, b) {
      if (sort === 'like') return (b.likes || 0) - (a.likes || 0)
      if (sort === 'save') return (b.saves || 0) - (a.saves || 0)
      if (sort === 'comment') return (b.comments || 0) - (a.comments || 0)
      if (sort === 'co') return ((b.accounts || []).length) - ((a.accounts || []).length)
      if (sort === 'new') return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''))
      if (sort === 'first') return String(a.capturedAt || '').localeCompare(String(b.capturedAt || ''))
      return String(b.capturedAt || '').localeCompare(String(a.capturedAt || ''))
    })
  }

  hub.register('feed', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    var loadInsights = function (force) {
      if (current.insightLoading) return
      if (current.insights && !force && current.insights.platform === current.platform) return
      var platform = current.platform
      current.insightLoading = true
      core.api('hub/insights?platform=' + encodeURIComponent(platform)).then(function (data) {
        data.platform = platform
        current.insights = data
      }).catch(function (error) {
        current.insights = { platform: platform, works: 0, topics: [], horses: [], byKind: {}, byDuration: {}, overlap: { coOccurred: 0, pairs: [] } }
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.insightLoading = false
        core.render()
      })
    }
    if (current.view === 'insights') loadInsights(false)
    if (!current.data) {
      if (!current.loading) {
        current.loading = true
        core.api('hub/feed?view=results&platform=' + encodeURIComponent(current.platform)).then(function (data) {
          current.data = data
        }).catch(function (error) {
          current.error = error.message || String(error)
          current.data = { kpi: {}, tasks: [], items: [] }
        }).then(function () {
          current.loading = false
          core.render()
        })
      }
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = current.data
    var kpi = data.kpi || {}
    var tasks = data.tasks || []
    var rows = workRows(current)
    var platforms = (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })
    var reload = function () { current.data = null; core.render() }
    var download = function (ids) {
      core.api('hub/feed/download', { ids: ids }).then(function () { core.toast(t('common.saved'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var statusLabel = function (status) {
      var map = { PENDING: 'hub.fd.statusMeta', DOWNLOADING: 'hub.fd.statusDownloading', DONE: 'hub.fd.statusDone', FAILED: 'hub.fd.statusFailed' }
      return t(map[status] || 'hub.fd.statusMeta')
    }
    var selectedIds = Object.keys(current.selected).filter(function (id) { return current.selected[id] }).map(Number)
    var tab = function (key, label) {
      return h('button', { class: 'tab' + (current.view === key ? ' active' : ''), onclick: function () { current.view = key; core.render() } }, label)
    }
    var resultsView = function () {
      return h('div', null,
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
          h('input', { type: 'search', placeholder: t('hub.fd.search'), value: current.keyword, style: 'min-width:220px', onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } }),
          [['all', 'hub.fd.quickAll'], ['72', 'hub.fd.quick72'], ['save', 'hub.fd.quickSave'], ['comment', 'hub.fd.quickComment'], ['co', 'hub.fd.quickCo']].map(function (item) {
            return h('button', { class: 'pill' + (current.quick === item[0] ? ' active' : ''), onclick: function () { current.quick = item[0]; core.render() } }, t(item[1]))
          }),
          core.singleSelect([{ value: '', label: '全部平台' }].concat(platforms), current.platform, function (value) { current.platform = value; core.render() }),
          core.singleSelect([
            { value: 'recent', label: t('hub.fd.sortRecent') }, { value: 'first', label: t('hub.fd.sortFirst') }, { value: 'co', label: t('hub.fd.sortCo') },
            { value: 'like', label: t('hub.fd.sortLike') }, { value: 'save', label: t('hub.fd.sortSave') }, { value: 'comment', label: t('hub.fd.sortComment') }, { value: 'new', label: t('hub.fd.sortNew') }
          ], current.sort, function (value) { current.sort = value; core.render() })),
        h('div', { class: 'toolbar' },
          h('span', { class: 'muted' }, t('hub.fd.localOnly')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () {
            core.downloadText('feed-works.csv', [['标题', '作者', '平台', '点赞', '收藏', '评论']].concat(rows.map(function (row) { return [row.title, row.author, row.platform, row.likes, row.saves, row.comments] })).map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
          } }, t('hub.fd.export'))),
        selectedIds.length ? h('div', { class: 'notice' },
          h('div', { class: 'toolbar', style: 'margin:0' },
            h('strong', null, t('hub.fd.selected', { count: selectedIds.length })),
            h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'publish'; core.render() } }, t('hub.fd.reuse')),
            h('button', { class: 'btn small', onclick: function () { download(selectedIds) } }, t('hub.fd.batchDownload')),
            h('button', { class: 'btn small danger', onclick: function () {
              core.api('hub/feed/delete', { ids: selectedIds }).then(function () { current.selected = {}; reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.fd.delete')),
            h('button', { class: 'btn small', onclick: function () { current.selected = {}; core.render() } }, t('hub.fd.unselect')))) : null,
        rows.length ? h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;margin-top:8px' }, rows.map(function (row) {
          return h('article', { class: 'panel' },
            h('label', { class: 'check' },
              h('input', { type: 'checkbox', checked: Boolean(current.selected[row.id]), onchange: function () { current.selected[row.id] = !current.selected[row.id]; core.render() } }),
              h('strong', null, (row.title || '未命名作品').slice(0, 40))),
            h('div', { class: 'muted' }, row.author + ' · ' + row.platform),
            h('div', { class: 'toolbar', style: 'margin:6px 0 0;flex-wrap:wrap' },
              h('span', { class: 'pill' }, '赞 ' + (row.likes || 0)),
              h('span', { class: 'pill' }, '藏 ' + (row.saves || 0)),
              h('span', { class: 'pill' }, '评 ' + (row.comments || 0)),
              h('span', { class: 'pill' }, statusLabel(row.downloadStatus))),
            h('div', { class: 'toolbar', style: 'margin-top:6px' },
              h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'media-hub'; core.render() } }, t('hub.fd.reuseOne')),
              h('button', { class: 'btn small', onclick: function () { download([row.id]) } }, t('hub.fd.download')),
              h('button', { class: 'btn small', onclick: function () { core.api('hub/feed/track-growth', { id: row.id }).then(function () { core.toast(t('common.saved'), 'ok') }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.fd.track')),
              row.url ? h('a', { class: 'btn small', href: core.safeHref(row.url), target: '_blank', rel: 'noreferrer' }, t('hub.fd.origin')) : null))
        })) : h('div', { class: 'notice' },
          h('div', null, current.keyword || current.platform || current.quick !== 'all' ? t('hub.fd.emptyFilter') : t('hub.fd.empty')),
          h('div', { class: 'muted' }, t('hub.fd.emptyHint')),
          h('div', { class: 'toolbar', style: 'margin-top:6px' },
            h('button', { class: 'btn small primary', onclick: function () { current.drawer = true; core.render() } }, t('hub.fd.newTask')),
            h('button', { class: 'btn small', onclick: function () { current.view = 'tasks'; core.render() } }, t('hub.fd.viewTasks')),
            h('button', { class: 'btn small', onclick: function () { current.keyword = ''; current.platform = ''; current.quick = 'all'; core.render() } }, t('hub.fd.resetFilter')))),
        h('div', { class: 'muted', style: 'margin-top:8px' }, t('hub.fd.pager', { total: rows.length, page: 1, pages: 1 })))
    }
    var barList = function (map) {
      var keys = Object.keys(map || {})
      if (!keys.length) return h('div', { class: 'notice' }, t('common.none'))
      var max = Math.max.apply(null, keys.map(function (key) { return Number(map[key]) || 0 })) || 1
      return h('div', null, keys.map(function (key) {
        return h('div', { style: 'display:flex;align-items:center;gap:6px;margin:2px 0' },
          h('span', { style: 'min-width:56px' }, key),
          h('div', { style: 'flex:1;background:#eee;border-radius:3px;height:8px' },
            h('div', { style: 'width:' + Math.round((Number(map[key]) || 0) / max * 100) + '%;background:#ff2442;height:100%;border-radius:3px' })),
          h('span', { class: 'muted' }, String(map[key])))
      }))
    }
    var insightsView = function () {
      var data = current.insights
      var platformSelect = core.singleSelect([{ value: '', label: t('hub.fd.insAllPlatforms') }].concat(platforms), current.platform, function (value) {
        current.platform = value
        loadInsights(true)
      })
      if (!data || data.platform !== current.platform) {
        return h('div', { class: 'panel' },
          h('div', { class: 'toolbar' }, h('span', null, t('hub.fd.insPlatform') + '：'), platformSelect),
          h('div', { class: 'notice' }, t('hub.fd.insLoading')))
      }
      var overlap = data.overlap || { coOccurred: 0, pairs: [] }
      return h('div', null,
        h('div', { class: 'toolbar' },
          h('span', null, t('hub.fd.insPlatform') + '：'), platformSelect,
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', disabled: current.insightLoading, onclick: function () { loadInsights(true) } }, t('hub.fd.insRefresh'))),
        h('div', { class: 'stat-grid', style: 'margin-top:8px' },
          core.statCard(t('hub.fd.insWorksTotal'), String(data.works || 0)),
          core.statCard(t('hub.fd.insCoTotal'), String(overlap.coOccurred || 0)),
          core.statCard(t('hub.fd.insTopic'), String((data.topics || []).length)),
          core.statCard(t('hub.fd.insRatio'), String((data.horses || []).length))),
        (data.topics || []).length ? h('section', { class: 'panel', style: 'margin-top:8px' },
          h('h4', { class: 'section-title' }, t('hub.fd.insightTopics')),
          core.table([
            { title: t('hub.fd.insTopic'), render: function (row) { return row.topic } },
            { title: t('hub.fd.insWorks'), render: function (row) { return String(row.count) } },
            { title: t('hub.fd.insPlays'), render: function (row) { return String(row.plays) } },
            { title: t('hub.fd.insScore'), render: function (row) { return String(row.score) } }
          ], data.topics)) : h('div', { class: 'notice', style: 'margin-top:8px' },
          h('div', null, t('hub.fd.insEmpty')),
          h('div', { class: 'muted' }, t('hub.fd.insEmptyHint'))),
        (data.horses || []).length ? h('section', { class: 'panel', style: 'margin-top:8px' },
          h('h4', { class: 'section-title' }, t('hub.fd.insightHorses')),
          core.table([
            { title: t('hub.fd.insWork'), render: function (row) { return row.title || '未命名作品' } },
            { title: t('hub.fd.insPlatformCol'), render: function (row) { return (hub.platform(row.platform) || {}).label || row.platform } },
            { title: t('hub.fd.insPlays'), render: function (row) { return String(row.plays) } },
            { title: t('hub.fd.insRatio'), render: function (row) { return row.ratio + '×' } }
          ], data.horses)) : null,
        h('section', { class: 'panel', style: 'margin-top:8px' },
          h('h4', { class: 'section-title' }, t('hub.fd.insightDuration')),
          h('div', { style: 'display:flex;gap:16px' },
            h('div', { style: 'flex:1' }, h('div', { class: 'muted' }, t('hub.fd.insByKind')), barList(data.byKind)),
            h('div', { style: 'flex:1' }, h('div', { class: 'muted' }, t('hub.fd.insByDuration')), barList(data.byDuration)))),
        h('section', { class: 'panel', style: 'margin-top:8px' },
          h('h4', { class: 'section-title' }, t('hub.fd.insightOverlap')),
          h('div', { class: 'muted' }, t('hub.fd.insCoOccurred', { count: overlap.coOccurred || 0 })),
          (overlap.pairs || []).length
            ? h('div', null,
              h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.fd.insPairs')),
              core.table([
                { title: t('hub.fd.insPair'), render: function (row) { return row.a + ' ↔ ' + row.b } },
                { title: t('hub.fd.insCoCount'), render: function (row) { return String(row.count) } }
              ], (overlap.pairs || []).slice(0, 10)))
            : h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.fd.insPairNone'))))
    }
    var tasksView = function () {
      return h('div', null,
        h('div', { class: 'toolbar' }, h('button', { class: 'btn small primary', onclick: function () { current.drawer = true; core.render() } }, t('hub.fd.newTask'))),
        tasks.length ? tasks.map(function (task) {
          var running = task.status === 'RUNNING'
          return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
            h('div', { class: 'toolbar' },
              core.badge(running ? t('hub.fd.taskStatusRunning') : t('hub.fd.taskStatusPaused'), running ? 'green' : 'gray'),
              h('strong', null, task.title || '推荐流任务'),
              h('div', { class: 'spacer' }),
              h('button', { class: 'btn small primary', onclick: function () {
                core.api('hub/feed/task/run', { id: task.id }).then(function (result) {
                  core.toast((result && result.hint) || t('common.saved'), 'ok')
                  reload()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              } }, t('hub.fd.runNow')),
              h('button', { class: 'btn small', onclick: function () { core.api('hub/feed/task/toggle', { id: task.id }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, running ? t('hub.fd.pause') : t('hub.fd.resume')),
              h('button', { class: 'btn small danger', onclick: function () {
                core.confirmDialog(t('hub.fd.deleteTask'), task.title || '').then(function (yes) {
                  if (!yes) return
                  core.api('hub/feed/task/delete', { id: task.id }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) })
                })
              } }, t('hub.fd.deleteTask'))),
            h('div', { class: 'toolbar', style: 'margin-top:6px;flex-wrap:wrap' },
              h('span', { class: 'pill' }, t('hub.fd.taskAccount') + ' ' + (task.accountId || '—')),
              h('span', { class: 'pill' }, t('hub.fd.taskFrequency') + ' ' + (task.interval || '—')),
              h('span', { class: 'pill' }, t('hub.fd.taskQuota') + ' ' + (task.collectedToday || 0) + '/' + (task.dailyLimit || 0)),
              h('span', { class: 'pill' }, t('hub.fd.taskLast') + ' ' + ((task.lastRunAt || '').slice(0, 16) || '—'))),
            h('div', { class: 'toolbar', style: 'margin-top:6px' },
              h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'accounts'; core.render() } }, t('hub.fd.toAccounts')),
              h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'risk'; core.render() } }, t('hub.fd.toRisk')),
              h('button', { class: 'btn small', onclick: function () { core.api('hub/accounts/login', { platform: task.platform || '' }).then(function () { core.toast(t('hub.acc.loginHint'), 'ok') }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.fd.openEnv'))))
        }) : h('div', { class: 'notice' }, t('hub.fd.empty')))
    }
    var drawer = function () {
      if (!current.drawer) return null
      var form = current.form
      var update = function (key, value) { form[key] = value; core.render() }
      return h('div', { class: 'modal-backdrop', onclick: function (event) { if (event.target === event.currentTarget) { current.drawer = false; core.render() } } },
        h('div', { class: 'modal', style: 'width:min(560px,94vw)' },
          h('h3', null, t('hub.fd.drawerTitle')),
          h('h4', { class: 'section-title' }, t('hub.fd.step1')),
          h('div', { class: 'form-grid' },
            h('div', { class: 'field' }, h('label', null, t('hub.fd.targetPlatform')),
              core.singleSelect(platforms, form.platform, function (value) { update('platform', value) })),
            h('div', { class: 'field' }, h('label', null, t('hub.fd.execAccount')),
              h('input', { type: 'text', value: form.accountId, placeholder: '账号 ID', onchange: function (event) { update('accountId', event.target.value) } })),
            h('div', { class: 'field' }, h('label', null, t('hub.fd.channel')), h('input', { type: 'text', value: form.channel, onchange: function (event) { update('channel', event.target.value) } })),
            h('div', { class: 'field' }, h('label', null, t('hub.fd.taskName')), h('input', { type: 'text', value: form.name, onchange: function (event) { update('name', event.target.value) } }))),
          h('h4', { class: 'section-title' }, t('hub.fd.step2')),
          h('div', { class: 'toolbar' },
            h('button', { class: 'tab' + (form.trigger === 'manual' ? ' active' : ''), onclick: function () { update('trigger', 'manual') } }, t('hub.fd.triggerManual')),
            h('button', { class: 'tab' + (form.trigger === 'scheduled' ? ' active' : ''), onclick: function () { update('trigger', 'scheduled') } }, t('hub.fd.triggerScheduled'))),
          h('div', { class: 'form-grid' },
            h('div', { class: 'field' }, h('label', null, t('hub.fd.frequency')), h('input', { type: 'text', value: form.frequency, onchange: function (event) { update('frequency', event.target.value) } })),
            h('div', { class: 'field' }, h('label', null, t('hub.fd.limit')), h('input', { type: 'number', min: 1, max: 200, value: form.limit, onchange: function (event) { update('limit', Number(event.target.value) || 50) } }))),
          h('div', { class: 'modal-actions' },
            h('button', { class: 'btn', onclick: function () { current.drawer = false; core.render() } }, t('common.cancel')),
            h('button', { class: 'btn primary', onclick: function () {
              if (!form.platform) { core.toast(t('modal.required'), 'error'); return }
              core.api('hub/feed/task', form).then(function () {
                current.drawer = false
                core.toast(t('common.saved'), 'ok')
                reload()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.fd.create')))))
    }
    return h('div', { class: 'panel' },      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.fd.title')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { current.drawer = true; core.render() } }, t('hub.fd.newTask'))),
      current.error ? h('div', { class: 'notice warn' }, current.error) : null,
      h('div', { class: 'notice' }, t('hub.fd.channelsNote') + ' · ' + t('hub.fd.ipRisk')),
      h('div', { class: 'stat-grid' },
        core.statCard(t('hub.fd.kpiActive'), String(kpi.activeTasks || 0), t('hub.fd.kpiActiveHint') + (kpi.riskPaused ? ' · ' + t('hub.fd.kpiRisk', { count: kpi.riskPaused }) : '')),
        core.statCard(t('hub.fd.kpiDedup'), String(kpi.dedupWorks || 0), t('hub.fd.kpiDedupHint', { count: kpi.totalFound || 0 })),
        core.statCard(t('hub.fd.kpiCo'), String(kpi.coOccurred || 0), t('hub.fd.kpiCoHint')),
        core.statCard(t('hub.fd.kpiDownloaded'), String(kpi.downloaded || 0), t('hub.fd.kpiDownloadedHint'))),
      h('div', { class: 'tabs', style: 'margin-top:10px' },
        tab('results', t('hub.fd.tabResults') + ' (' + ((data.items || []).length) + ')'),
        tab('insights', t('hub.fd.tabInsights')),
        tab('tasks', t('hub.fd.tabTasks') + ' (' + tasks.length + ')')),
      h('div', { style: 'margin-top:8px' }, current.view === 'insights' ? insightsView() : current.view === 'tasks' ? tasksView() : resultsView()),
      drawer())
  })
})(window)

