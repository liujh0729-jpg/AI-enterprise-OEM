/**
 * 新媒体矩阵运营 · 关键词采集与主页/评论/弹幕监控 视图。
 * 由 marketing-app.js 的 creatorHubShell 按导航 key 渲染；模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.mon.collectTitle'] = { zh: '新建关键词采集 · 批量搜索作品并抓取评论', en: 'New keyword collection · batch search and comments' }
  hub.text['hub.mon.keywords'] = { zh: '关键词（必填 · 最多 20 个）', en: 'Keywords (required · up to 20)' }
  hub.text['hub.mon.keywordsHint'] = { zh: '换行或用逗号分隔，重复词只采集一次', en: 'One per line or comma separated; duplicates collected once' }
  hub.text['hub.mon.account'] = { zh: '使用账号', en: 'Account' }
  hub.text['hub.mon.maxWorks'] = { zh: '每词作品上限', en: 'Works per keyword' }
  hub.text['hub.mon.maxComments'] = { zh: '每条作品评论数', en: 'Comments per work' }
  hub.text['hub.mon.skipComments'] = { zh: '0 跳过', en: '0 skips' }
  hub.text['hub.mon.sort'] = { zh: '搜索排序', en: 'Sort' }
  hub.text['hub.mon.sortDefault'] = { zh: '综合', en: 'Relevance' }
  hub.text['hub.mon.sortLatest'] = { zh: '最新', en: 'Latest' }
  hub.text['hub.mon.sortLikes'] = { zh: '最多点赞', en: 'Most liked' }
  hub.text['hub.mon.timeRange'] = { zh: '发布时间', en: 'Published' }
  hub.text['hub.mon.timeAll'] = { zh: '不限', en: 'Any' }
  hub.text['hub.mon.time1d'] = { zh: '一天内', en: 'Past day' }
  hub.text['hub.mon.time1w'] = { zh: '一周内', en: 'Past week' }
  hub.text['hub.mon.time6m'] = { zh: '半年内', en: 'Past 6 months' }
  hub.text['hub.mon.kind'] = { zh: '内容类型', en: 'Content type' }
  hub.text['hub.mon.kindAll'] = { zh: '全部', en: 'All' }
  hub.text['hub.mon.kindVideo'] = { zh: '视频', en: 'Video' }
  hub.text['hub.mon.kindImage'] = { zh: '图文', en: 'Image' }
  hub.text['hub.mon.downloadMedia'] = { zh: '下载媒体', en: 'Download media' }
  hub.text['hub.mon.includeReplies'] = { zh: '包含二级评论', en: 'Include replies' }
  hub.text['hub.mon.more'] = { zh: '更多设置', en: 'More options' }
  hub.text['hub.mon.minLikes'] = { zh: '最低点赞', en: 'Min likes' }
  hub.text['hub.mon.minComments'] = { zh: '最低评论', en: 'Min comments' }
  hub.text['hub.mon.depth'] = { zh: '每词采集深度（1–40 页）', en: 'Depth (1–40 pages)' }
  hub.text['hub.mon.stopPages'] = { zh: '连续无新增停止（1–8 页）', en: 'Stop after empty (1–8 pages)' }
  hub.text['hub.mon.quality'] = { zh: '视频画质', en: 'Video quality' }
  hub.text['hub.mon.downloadDir'] = { zh: '下载目录', en: 'Download directory' }
  hub.text['hub.mon.start'] = { zh: '开始关键词采集', en: 'Start collection' }
  hub.text['hub.mon.wechatChannel'] = { zh: '配置本地微信通道', en: 'Configure WeChat channel' }
  hub.text['hub.mon.materials'] = { zh: '采集素材', en: 'Materials' }
  hub.text['hub.mon.selectAll'] = { zh: '全选', en: 'Select all' }
  hub.text['hub.mon.batchDelete'] = { zh: '批量删除', en: 'Delete' }
  hub.text['hub.mon.results'] = { zh: '采集结果', en: 'Results' }
  hub.text['hub.mon.kpiWorks'] = { zh: '已采作品', en: 'Works collected' }
  hub.text['hub.mon.kpiComments'] = { zh: '已采评论', en: 'Comments collected' }
  hub.text['hub.mon.viewAllComments'] = { zh: '查看全部', en: 'View all' }
  hub.text['hub.mon.kpiErrors'] = { zh: '异常记录', en: 'Errors' }
  hub.text['hub.mon.worksFiles'] = { zh: '作品与本地文件', en: 'Works and local files' }
  hub.text['hub.mon.searchWorks'] = { zh: '搜索标题 / 作者 / ID', en: 'Search title / author / ID' }
  hub.text['hub.mon.downloadStatus'] = { zh: '下载状态', en: 'Download status' }
  hub.text['hub.mon.reusePage'] = { zh: '复用本页素材', en: 'Reuse this page' }
  hub.text['hub.mon.allComments'] = { zh: '全部评论', en: 'All comments' }
  hub.text['hub.mon.downloadPage'] = { zh: '批量下载本页未下载', en: 'Download un-downloaded' }
  hub.text['hub.mon.emptyJobs'] = { zh: '还没有采集任务：在上面填关键词开始采集。', en: 'No collection yet: enter keywords above to start.' }
  hub.text['hub.mon.jobStatus'] = { zh: '状态', en: 'Status' }

  function collectState (S) {
    if (!S.hubCollect) {
      S.hubCollect = {
        data: null, loading: false, error: '',
        form: { platform: '', accountId: '', keywords: '', maxWorks: 20, maxComments: 0, sort: 'default', timeRange: 'all', kind: 'all', downloadMedia: true, includeReplies: false, more: false, minLikes: '', minComments: '', depth: 5, stopPages: 3, quality: 'original', downloadDir: '' },
      }
    }
    return S.hubCollect
  }

  hub.register('collect', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = collectState(core.S)
    if (!current.data) {
      if (!current.loading) {
        current.loading = true
        core.api('hub/collections').then(function (data) {
          current.data = data
        }).catch(function (error) {
          current.error = error.message || String(error)
          current.data = { jobs: [], kpi: { works: 0, comments: 0, errors: 0 } }
        }).then(function () {
          current.loading = false
          core.render()
        })
      }
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = current.data
    var kpi = data.kpi || {}
    var form = current.form
    var update = function (key, value) { form[key] = value; core.render() }
    var field = function (label, node, full) {
      return h('div', { class: 'field' + (full ? ' full' : '') }, h('label', null, label), node)
    }
    var start = function () {
      var keywords = form.keywords.split(/[\n,，]/).map(function (item) { return item.trim() }).filter(Boolean).slice(0, 20)
      if (!keywords.length) { core.toast(t('modal.required'), 'error'); return }
      core.api('hub/collections', {
        platform: form.platform, accountId: Number(form.accountId) || 0, keywords: keywords,
        maxWorks: form.maxWorks, maxComments: form.maxComments, sort: form.sort, timeRange: form.timeRange,
        kind: form.kind, downloadMedia: form.downloadMedia, includeReplies: form.includeReplies,
        depth: form.depth, stopPages: form.stopPages, minLikes: form.minLikes, minComments: form.minComments,
        quality: form.quality, downloadDir: form.downloadDir,
      }).then(function () {
        core.toast(t('common.saved'), 'ok')
        current.data = null
        core.render()
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      })
    }
    var platforms = (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('hub.mon.collectTitle')),
      h('div', { class: 'form-grid' },
        field(t('hub.mon.keywords'), h('textarea', { rows: 3, value: form.keywords, oninput: function (event) { form.keywords = event.target.value } }), true),
        h('div', { class: 'hint', style: 'margin:-6px 0 6px' }, t('hub.mon.keywordsHint')),
        field(t('hub.mon.account'), h('input', { type: 'text', placeholder: '账号 ID', value: form.accountId, onchange: function (event) { update('accountId', event.target.value) } })),
        field('平台', core.singleSelect([{ value: '', label: '自动（首个已登录账号）' }].concat(platforms), form.platform, function (value) { update('platform', value) })),
        field(t('hub.mon.maxWorks'), h('input', { type: 'number', min: 1, max: 200, value: form.maxWorks, onchange: function (event) { update('maxWorks', Number(event.target.value) || 20) } })),
        field(t('hub.mon.maxComments'), h('input', { type: 'number', min: 0, max: 200, value: form.maxComments, placeholder: t('hub.mon.skipComments'), onchange: function (event) { update('maxComments', Number(event.target.value) || 0) } })),
        field(t('hub.mon.sort'), core.singleSelect([{ value: 'default', label: t('hub.mon.sortDefault') }, { value: 'latest', label: t('hub.mon.sortLatest') }, { value: 'likes', label: t('hub.mon.sortLikes') }], form.sort, function (value) { update('sort', value) })),
        field(t('hub.mon.timeRange'), core.singleSelect([{ value: 'all', label: t('hub.mon.timeAll') }, { value: '1d', label: t('hub.mon.time1d') }, { value: '1w', label: t('hub.mon.time1w') }, { value: '6m', label: t('hub.mon.time6m') }], form.timeRange, function (value) { update('timeRange', value) })),
        field(t('hub.mon.kind'), core.singleSelect([{ value: 'all', label: t('hub.mon.kindAll') }, { value: 'video', label: t('hub.mon.kindVideo') }, { value: 'image', label: t('hub.mon.kindImage') }], form.kind, function (value) { update('kind', value) }))),
      h('div', { class: 'toolbar' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: form.downloadMedia, onchange: function (event) { update('downloadMedia', event.target.checked) } }), t('hub.mon.downloadMedia')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: form.includeReplies, onchange: function (event) { update('includeReplies', event.target.checked) } }), t('hub.mon.includeReplies')),
        h('button', { class: 'btn small', onclick: function () { update('more', !form.more) } }, t('hub.mon.more')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'settings'; core.render() } }, t('hub.mon.wechatChannel')),
        h('button', { class: 'btn primary', onclick: start }, t('hub.mon.start'))),
      form.more ? h('div', { class: 'form-grid', style: 'margin-top:8px' },
        field(t('hub.mon.minLikes'), h('input', { type: 'number', min: 0, value: form.minLikes, onchange: function (event) { update('minLikes', event.target.value) } })),
        field(t('hub.mon.minComments'), h('input', { type: 'number', min: 0, value: form.minComments, onchange: function (event) { update('minComments', event.target.value) } })),
        field(t('hub.mon.depth'), h('input', { type: 'number', min: 1, max: 40, value: form.depth, onchange: function (event) { update('depth', Number(event.target.value) || 5) } })),
        field(t('hub.mon.stopPages'), h('input', { type: 'number', min: 1, max: 8, value: form.stopPages, onchange: function (event) { update('stopPages', Number(event.target.value) || 3) } })),
        field(t('hub.mon.quality'), core.singleSelect([{ value: 'original', label: '原画' }, { value: '1080', label: '1080' }, { value: '720', label: '720' }], form.quality, function (value) { update('quality', value) })),
        field(t('hub.mon.downloadDir'), h('input', { type: 'text', placeholder: '默认：数字资产本地仓库', value: form.downloadDir, onchange: function (event) { update('downloadDir', event.target.value) } }))) : null,
      h('h4', { class: 'section-title' }, t('hub.mon.materials')),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn small', onclick: function () { core.toast(t('hub.mon.selectAll'), 'ok') } }, t('hub.mon.selectAll')),
        h('button', { class: 'btn small danger', onclick: function () {
          core.api('hub/collections/delete', { ids: [] }).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, t('hub.mon.batchDelete'))),
      (data.jobs || []).length ? (data.jobs || []).map(function (job) {
        return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
          h('div', { class: 'toolbar' },
            core.badge(job.status, job.status === 'DONE' ? 'green' : job.status === 'FAILED' ? 'orange' : 'sky'),
            h('strong', null, (job.keywords || []).join('、').slice(0, 50)),
            h('span', { class: 'muted' }, job.platform || ''),
            h('div', { class: 'spacer' }),
            h('span', { class: 'muted' }, t('hub.mon.kpiWorks') + ' ' + (job.foundWorks || 0) + ' · ' + t('hub.mon.kpiComments') + ' ' + (job.foundComments || 0))))
      }) : h('div', { class: 'notice' }, t('hub.mon.emptyJobs')),
      h('h4', { class: 'section-title' }, t('hub.mon.results')),
      h('div', { class: 'stat-grid' },
        core.statCard(t('hub.mon.kpiWorks'), String(kpi.works || 0)),
        core.statCard(t('hub.mon.kpiComments'), String(kpi.comments || 0), t('hub.mon.viewAllComments')),
        core.statCard(t('hub.mon.kpiErrors'), String(kpi.errors || 0))),
      current.error ? h('div', { class: 'notice error' }, current.error) : null)
  })

  // ---------------- 主页作品监控 ----------------
  hub.text['hub.mon.mTitle'] = { zh: '主页作品监控', en: 'Profile work monitor' }
  hub.text['hub.mon.mNew'] = { zh: '新建主页作品监控', en: 'New profile monitor' }
  hub.text['hub.mon.mNewHint'] = { zh: '定期检查主页更新，发现新作品时可自动下载。', en: 'Check profile updates and auto-download new works.' }
  hub.text['hub.mon.mTarget'] = { zh: '创作者主页 / 完整分享文案 / sec_uid', en: 'Profile / share text / sec_uid' }
  hub.text['hub.mon.mTargetHint'] = { zh: '支持完整分享文案、主页长链、平台短链或用户 ID', en: 'Share text, profile long link, short link or user ID' }
  hub.text['hub.mon.mIdentify'] = { zh: '识别', en: 'Detect' }
  hub.text['hub.mon.mBatchImport'] = { zh: '多行批量导入', en: 'Batch import' }
  hub.text['hub.mon.mFrequency'] = { zh: '检查频率', en: 'Frequency' }
  hub.text['hub.mon.mHistory'] = { zh: '首次查看历史作品', en: 'First-time history' }
  hub.text['hub.mon.mHistoryFollow'] = { zh: '跟随全局设置', en: 'Follow global' }
  hub.text['hub.mon.mHistoryNone'] = { zh: '不下载', en: 'Do not download' }
  hub.text['hub.mon.mHistory5'] = { zh: '最近 5 条', en: 'Latest 5' }
  hub.text['hub.mon.mHistory20'] = { zh: '最近 20 条', en: 'Latest 20' }
  hub.text['hub.mon.mHistoryAll'] = { zh: '尽可能全量', en: 'As much as possible' }
  hub.text['hub.mon.mScope'] = { zh: '自动下载范围', en: 'Download scope' }
  hub.text['hub.mon.mScopeAll'] = { zh: '全部作品', en: 'All works' }
  hub.text['hub.mon.mScopeVideo'] = { zh: '仅视频', en: 'Video only' }
  hub.text['hub.mon.mScopeImage'] = { zh: '仅图集', en: 'Gallery only' }
  hub.text['hub.mon.mScopeRecord'] = { zh: '仅记录，不下载', en: 'Record only' }
  hub.text['hub.mon.mNotify'] = { zh: '通知渠道与内容设置', en: 'Notify channels and content' }
  hub.text['hub.mon.mStart'] = { zh: '开始监控', en: 'Start monitoring' }
  hub.text['hub.mon.mSearch'] = { zh: '搜索监控对象', en: 'Search monitor' }
  hub.text['hub.mon.mExcel'] = { zh: '导出 Excel', en: 'Export Excel' }
  hub.text['hub.mon.mToggleOn'] = { zh: '启用', en: 'Enable' }
  hub.text['hub.mon.mToggleOff'] = { zh: '暂停', en: 'Pause' }
  hub.text['hub.mon.mDelete'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.mon.mColObject'] = { zh: '监控对象', en: 'Target' }
  hub.text['hub.mon.mColGroup'] = { zh: '分组 · 标签', en: 'Group · tags' }
  hub.text['hub.mon.mColCaptured'] = { zh: '已采记录', en: 'Captured' }
  hub.text['hub.mon.mColInterval'] = { zh: '检查间隔', en: 'Interval' }
  hub.text['hub.mon.mColPolicy'] = { zh: '抓取与下载策略', en: 'Policy' }
  hub.text['hub.mon.mColLast'] = { zh: '上次扫描', en: 'Last scan' }
  hub.text['hub.mon.mColStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.mon.mColOps'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.mon.mRecords'] = { zh: '作品记录', en: 'Work records' }
  hub.text['hub.mon.mGallery'] = { zh: '封面画廊', en: 'Gallery' }
  hub.text['hub.mon.mCompact'] = { zh: '紧凑表格', en: 'Compact table' }
  hub.text['hub.mon.mSearchWorks'] = { zh: '搜索作品描述 / ID（逗号分隔多词 OR 筛选）', en: 'Search description / ID (comma = OR)' }
  hub.text['hub.mon.mType'] = { zh: '类型', en: 'Type' }
  hub.text['hub.mon.mSort'] = { zh: '排序', en: 'Sort' }
  hub.text['hub.mon.mSortRecent'] = { zh: '最近抓取', en: 'Recent' }
  hub.text['hub.mon.mSortOld'] = { zh: '最早抓取', en: 'Oldest' }
  hub.text['hub.mon.mSortPubNew'] = { zh: '最新发布', en: 'Newest published' }
  hub.text['hub.mon.mSortPubOld'] = { zh: '最早发布', en: 'Oldest published' }
  hub.text['hub.mon.mSortLikes'] = { zh: '点赞最多', en: 'Most liked' }
  hub.text['hub.mon.mSortComments'] = { zh: '评论最多', en: 'Most commented' }
  hub.text['hub.mon.mSelectAll'] = { zh: '全选', en: 'Select all' }
  hub.text['hub.mon.mReuse'] = { zh: '复用所选', en: 'Reuse' }
  hub.text['hub.mon.mExtract'] = { zh: '批量提文案', en: 'Extract transcripts' }
  hub.text['hub.mon.mDownload'] = { zh: '批量下载', en: 'Download' }
  hub.text['hub.mon.mBatchDelete'] = { zh: '批量删除', en: 'Delete' }
  hub.text['hub.mon.mPage'] = { zh: '每页', en: 'Per page' }
  hub.text['hub.mon.mFirst'] = { zh: '第一页', en: 'First' }
  hub.text['hub.mon.mPrev'] = { zh: '上一页', en: 'Prev' }
  hub.text['hub.mon.mNext'] = { zh: '下一页', en: 'Next' }
  hub.text['hub.mon.mLast'] = { zh: '最后一页', en: 'Last' }
  hub.text['hub.mon.mJump'] = { zh: '跳至', en: 'Go to' }
  hub.text['hub.mon.mJumpGo'] = { zh: '确定', en: 'Go' }

  function monitorState (S) {
    if (!S.hubMonitor) S.hubMonitor = { data: null, total: 0, works: null, worksTotal: 0, view: 'list', form: false, gallery: true, keyword: '', page: 1, pageSize: 20, selected: {}, error: '' }
    return S.hubMonitor
  }

  hub.register('monitor', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = monitorState(core.S)
    var reload = function () { current.data = null; current.works = null; core.render() }
    if (!current.data) {
      core.api('hub/monitors?kind=PROFILE').then(function (data) {
        current.data = data.items || []
        current.total = data.total || 0
        core.render()
      }).catch(function (error) {
        current.data = []
        current.error = error.message || String(error)
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var list = current.data.filter(function (row) { return !current.keyword || (row.targetName + ' ' + row.target).indexOf(current.keyword) >= 0 })
    var works = current.works || []
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.mon.mTitle')),
        h('div', { class: 'spacer' }),
        h('input', { type: 'search', placeholder: t('hub.mon.mSearch'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } }),
        h('button', { class: 'btn small', onclick: function () {
          core.downloadText('monitors.csv', [['监控对象', '间隔', '已采']].concat(list.map(function (row) { return [row.targetName, row.frequency, row.downloaded] })).map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
        } }, t('hub.mon.mExcel')),
        h('button', { class: 'btn small primary', onclick: function () { monitorForm(core, reload); } }, t('hub.mon.mNew'))),
      current.error ? h('div', { class: 'notice error' }, current.error) : null,
      list.length ? core.table([
        { title: t('hub.mon.mColObject'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.targetName), h('div', { class: 'muted' }, (row.platform || '') + ' · ' + row.target)) } },
        { title: t('hub.mon.mColGroup'), render: function (row) { return [row.group, (row.tags || []).join('/')].filter(Boolean).join(' · ') || '—' } },
        { title: t('hub.mon.mColCaptured'), render: function (row) { return String(row.downloaded || 0) } },
        { title: t('hub.mon.mColInterval'), render: function (row) { return row.frequency } },
        { title: t('hub.mon.mColPolicy'), render: function (row) { return '自动下载' } },
        { title: t('hub.mon.mColLast'), render: function (row) { return (row.lastScanAt || '').slice(0, 16) || '—' } },
        { title: t('hub.mon.mColStatus'), render: function (row) { return core.badge(row.status === 'RUNNING' ? '运行中' : '已暂停', row.status === 'RUNNING' ? 'green' : 'gray') } },
        { title: t('hub.mon.mColOps'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { core.api('hub/monitors/toggle', { id: row.id }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, row.status === 'RUNNING' ? t('hub.mon.mToggleOff') : t('hub.mon.mToggleOn')),
            h('button', { class: 'btn small', onclick: function () { loadWorks(core, current, row.id) } }, t('hub.mon.mRecords')),
            h('button', { class: 'btn small danger', onclick: function () { core.api('hub/monitors/delete', { ids: [row.id] }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.mon.mDelete')))
        } }
      ], list) : h('div', { class: 'notice' }, t('hub.mon.emptyJobs')),
      h('h4', { class: 'section-title' }, t('hub.mon.mRecords')),
      h('div', { class: 'toolbar' },
        h('button', { class: 'tab' + (current.gallery ? ' active' : ''), onclick: function () { current.gallery = true; core.render() } }, t('hub.mon.mGallery')),
        h('button', { class: 'tab' + (!current.gallery ? ' active' : ''), onclick: function () { current.gallery = false; core.render() } }, t('hub.mon.mCompact')),
        h('input', { type: 'search', placeholder: t('hub.mon.mSearchWorks'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } })),
      works.length ? (current.gallery
        ? h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px' }, works.map(function (row) {
          return h('article', { class: 'panel' },
            h('strong', null, (row.title || '作品').slice(0, 40)),
            h('div', { class: 'muted' }, row.author + ' · 赞 ' + row.likes + ' · 评 ' + row.comments),
            h('div', { class: 'toolbar', style: 'margin-top:6px' },
              h('button', { class: 'btn small', onclick: function () { core.api('hub/works/download', { ids: [row.id] }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.mon.mDownload'))))
        }))
        : core.table([
          { title: '作品', render: function (row) { return (row.title || '').slice(0, 50) } },
          { title: '作者', render: function (row) { return row.author } },
          { title: '赞', render: function (row) { return String(row.likes) } },
          { title: '评', render: function (row) { return String(row.comments) } },
          { title: '状态', render: function (row) { return row.downloadStatus } }
        ], works)) : h('div', { class: 'notice' }, t('hub.mon.emptyJobs')))
  })

  function loadWorks (core, current, monitorId) {
    core.api('hub/works?monitorId=' + monitorId + '&page=1&pageSize=' + current.pageSize).then(function (data) {
      current.works = data.items || []
      current.worksTotal = data.total || 0
      core.render()
    }).catch(function (error) { core.reportError(core.t('common.error'), error) })
  }

  function monitorForm (core, done) {
    var t = core.t
    core.openForm({
      title: t('hub.mon.mNew'),
      notice: t('hub.mon.mNewHint'),
      submitText: t('hub.mon.mStart'),
      fields: [
        { name: 'target', label: t('hub.mon.mTarget'), required: true, hint: t('hub.mon.mTargetHint') },
        { name: 'platform', label: '平台', type: 'select', options: (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } }) },
        { name: 'accountId', label: t('hub.mon.account') },
        { name: 'frequency', label: t('hub.mon.mFrequency'), value: '每 5 分钟' },
        { name: 'history', label: t('hub.mon.mHistory'), type: 'select', value: 'follow', options: [
          { value: 'follow', label: t('hub.mon.mHistoryFollow') }, { value: 'none', label: t('hub.mon.mHistoryNone') },
          { value: '5', label: t('hub.mon.mHistory5') }, { value: '20', label: t('hub.mon.mHistory20') }, { value: 'all', label: t('hub.mon.mHistoryAll') }] },
        { name: 'downloadScope', label: t('hub.mon.mScope'), type: 'select', value: 'all', options: [
          { value: 'all', label: t('hub.mon.mScopeAll') }, { value: 'video', label: t('hub.mon.mScopeVideo') },
          { value: 'image', label: t('hub.mon.mScopeImage') }, { value: 'record', label: t('hub.mon.mScopeRecord') }] },
        { name: 'alias', label: '别名' },
        { name: 'group', label: '分组名' },
        { name: 'tags', label: '标签（逗号分隔）' },
      ],
      onSubmit: function (values) {
        return core.api('hub/monitors', {
          kind: 'PROFILE', platform: values.platform, accountId: Number(values.accountId) || 0,
          target: values.target, frequency: values.frequency, history: values.history,
          downloadScope: values.downloadScope, alias: values.alias, group: values.group,
          tags: String(values.tags || '').split(/[,，\s]+/).filter(Boolean),
        }).then(function () { core.toast(core.t('common.saved'), 'ok'); done() })
      },
    })
  }

  // ---------------- 评论监控 / 弹幕监控 ----------------
  hub.text['hub.mon.cNew'] = { zh: '添加评论监控 · 盯视频或账号的评论区', en: 'Add comment monitor' }
  hub.text['hub.mon.cNewD'] = { zh: '添加弹幕监控 · 监控视频内时间点弹幕，不是评论区评论', en: 'Add danmaku monitor · in-video timed danmaku, not comments' }
  hub.text['hub.mon.cTarget'] = { zh: '作品 / 创作者主页 / 完整分享文案 / ID', en: 'Work / profile / share text / ID' }
  hub.text['hub.mon.cObjectType'] = { zh: '监控对象类型', en: 'Target type' }
  hub.text['hub.mon.cAuto'] = { zh: '自动识别', en: 'Auto detect' }
  hub.text['hub.mon.cSingle'] = { zh: '单条视频·作品', en: 'Single work' }
  hub.text['hub.mon.cAccountRecent'] = { zh: '账号近期作品', en: 'Recent works' }
  hub.text['hub.mon.cSource'] = { zh: '评论来源', en: 'Comment source' }
  hub.text['hub.mon.cSourcePublic'] = { zh: '公开评论区', en: 'Public comments' }
  hub.text['hub.mon.cSourceCreator'] = { zh: '创作中心（抖音）', en: 'Creator center (Douyin)' }
  hub.text['hub.mon.cFrequency'] = { zh: '检查频率', en: 'Frequency' }
  hub.text['hub.mon.cRecentWorks'] = { zh: '近期作品数', en: 'Recent works' }
  hub.text['hub.mon.cWorkRange'] = { zh: '作品时间范围', en: 'Work time range' }
  hub.text['hub.mon.cDepth'] = { zh: '评论抓取深度', en: 'Comment depth' }
  hub.text['hub.mon.cDepthShallow'] = { zh: '浅', en: 'Shallow' }
  hub.text['hub.mon.cDepthNormal'] = { zh: '标准', en: 'Standard' }
  hub.text['hub.mon.cDepthDeep'] = { zh: '深度', en: 'Deep' }
  hub.text['hub.mon.cDepthMax'] = { zh: '最大', en: 'Max' }
  hub.text['hub.mon.cBaseline'] = { zh: '首次扫描策略', en: 'First scan' }
  hub.text['hub.mon.cBaselineHistory'] = { zh: '入库历史评论', en: 'Import history' }
  hub.text['hub.mon.cBaselineOnly'] = { zh: '仅建立基线', en: 'Baseline only' }
  hub.text['hub.mon.cFreshness'] = { zh: '评论发表时效', en: 'Comment freshness' }
  hub.text['hub.mon.cLevel'] = { zh: '评论层级', en: 'Comment level' }
  hub.text['hub.mon.cLevelAll'] = { zh: '全部', en: 'All' }
  hub.text['hub.mon.cLevel1'] = { zh: '仅一级', en: 'Top level' }
  hub.text['hub.mon.cLevel2'] = { zh: '仅二级', en: 'Replies' }
  hub.text['hub.mon.cExcludeAuthor'] = { zh: '排除作者本人评论/回复', en: 'Exclude author' }
  hub.text['hub.mon.cInclude'] = { zh: '必须包含关键词', en: 'Include keywords' }
  hub.text['hub.mon.cExclude'] = { zh: '排除关键词', en: 'Exclude keywords' }
  hub.text['hub.mon.cStart'] = { zh: '开始监控评论', en: 'Start comment monitor' }
  hub.text['hub.mon.dStart'] = { zh: '开始监控弹幕', en: 'Start danmaku monitor' }
  hub.text['hub.mon.dTip'] = { zh: '自己的抖音视频可选择「创作中心」；首次扫描会建立历史基线，后续只推送新增弹幕。', en: 'For your own Douyin videos choose Creator center; the first scan builds a baseline, later only new danmaku are pushed.' }
  hub.text['hub.mon.dSource'] = { zh: '弹幕来源', en: 'Danmaku source' }
  hub.text['hub.mon.dSourcePublic'] = { zh: '公开视频播放页', en: 'Public video page' }
  hub.text['hub.mon.dSourceCreator'] = { zh: '创作中心', en: 'Creator center' }
  hub.text['hub.mon.dPlayAccount'] = { zh: '播放页账号（可选）', en: 'Playback account (optional)' }
  hub.text['hub.mon.dRounds'] = { zh: '弹幕加载轮次', en: 'Load rounds' }
  hub.text['hub.mon.dStartSec'] = { zh: '视频内起点（秒）', en: 'Start (s)' }
  hub.text['hub.mon.dEndSec'] = { zh: '视频内终点（秒）', en: 'End (s)' }
  hub.text['hub.mon.dStep'] = { zh: '时间轴扫描步长', en: 'Scan step' }
  hub.text['hub.mon.dMinLikes'] = { zh: '最少点赞数', en: 'Min likes' }
  hub.text['hub.mon.dMinText'] = { zh: '最短文本长度', en: 'Min text length' }
  hub.text['hub.mon.dMaxText'] = { zh: '最长文本长度', en: 'Max text length' }
  hub.text['hub.mon.dPerRound'] = { zh: '单轮入库上限', en: 'Per round cap' }
  hub.text['hub.mon.dKeep'] = { zh: '总保留上限', en: 'Retention cap' }
  hub.text['hub.mon.cClear'] = { zh: '清空评论', en: 'Clear comments' }
  hub.text['hub.mon.dClear'] = { zh: '清空弹幕', en: 'Clear danmaku' }
  hub.text['hub.mon.cColComment'] = { zh: '评论', en: 'Comment' }
  hub.text['hub.mon.cColTask'] = { zh: '来源任务', en: 'Task' }
  hub.text['hub.mon.cColUser'] = { zh: '用户', en: 'User' }
  hub.text['hub.mon.cColLikes'] = { zh: '赞', en: 'Likes' }
  hub.text['hub.mon.cColTime'] = { zh: '抓取 · 评论时间', en: 'Captured · commented' }
  hub.text['hub.mon.dColText'] = { zh: '弹幕', en: 'Danmaku' }
  hub.text['hub.mon.dColPosition'] = { zh: '视频内时间', en: 'In-video time' }
  hub.text['hub.mon.dColChannel'] = { zh: '获取渠道', en: 'Channel' }
  hub.text['hub.mon.dColTime'] = { zh: '抓取 · 发送时间', en: 'Captured · sent' }
  hub.text['hub.mon.dSortAsc'] = { zh: '视频内时间正序', en: 'Time ascending' }
  hub.text['hub.mon.dSortDesc'] = { zh: '视频内时间倒序', en: 'Time descending' }

  function watchView (kind, key, titleKey, tipKey, startKey) {
    return function (ctx) {
      var core = window.__AWBHUB__.core
      var h = core.h
      var t = core.t
      var S = core.S
      var stateKey = 'hub' + kind
      if (!S[stateKey]) S[stateKey] = { data: null, form: false, records: [] }
      var current = S[stateKey]
      if (!current.data) {
        core.api('hub/' + key).then(function (data) {
          current.data = data.watches || []
          current.records = data.records || []
          core.render()
        }).catch(function (error) {
          current.data = []
          core.reportError(t('common.error'), error)
          core.render()
        })
        return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
      }
      var watches = current.data
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t(titleKey)),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small primary', onclick: function () { openWatchForm(core, kind, startKey, function () { current.data = null; core.render() }) } }, t(startKey))),
        kind === 'Danmaku' ? h('div', { class: 'notice' }, t(tipKey)) : null,
        watches.length ? core.table([
          { title: t('hub.mon.mColObject'), render: function (row) { return (row.targetName || row.target) + ' · ' + (row.platform || '') } },
          { title: t('hub.mon.mColInterval'), render: function (row) { return row.frequency } },
          { title: t('hub.mon.mColStatus'), render: function (row) { return row.status === 'RUNNING' ? '运行中' : '已暂停' } },
          { title: t('hub.mon.mColOps'), render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { core.api('hub/monitors/toggle', { id: row.id }).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, row.status === 'RUNNING' ? '暂停' : '启用'),
              h('button', { class: 'btn small danger', onclick: function () { core.api('hub/monitors/delete', { ids: [row.id] }).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, '删除'))
          } }
        ], watches) : h('div', { class: 'notice' }, t('common.none')),
        h('div', { class: 'toolbar', style: 'margin-top:10px' },
          h('button', { class: 'btn small danger', onclick: function () {
            core.api('hub/' + key + '/clear', {}).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
          } }, t(kind === 'Danmaku' ? 'hub.mon.dClear' : 'hub.mon.cClear')),
          kind === 'Danmaku' ? core.singleSelect([{ value: 'asc', label: t('hub.mon.dSortAsc') }, { value: 'desc', label: t('hub.mon.dSortDesc') }], 'asc', function () {}) : null))
    }
  }

  function openWatchForm (core, kind, startKey, done) {
    var t = core.t
    var fields = [
      { name: 'target', label: t('hub.mon.cTarget'), required: true },
      { name: 'platform', label: '平台', type: 'select', options: (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } }) },
      { name: 'accountId', label: t('hub.mon.account') },
      { name: 'frequency', label: t('hub.mon.cFrequency'), value: kind === 'Danmaku' ? '每 10 分钟' : '每 5 分钟' },
      { name: 'alias', label: '别名' },
      { name: 'group', label: '分组名' },
      { name: 'tags', label: '标签（逗号分隔）' },
    ]
    if (kind === 'Comment') {
      fields.push(
        { name: 'objectType', label: t('hub.mon.cObjectType'), type: 'select', value: 'auto', options: [{ value: 'auto', label: t('hub.mon.cAuto') }, { value: 'single', label: t('hub.mon.cSingle') }, { value: 'account', label: t('hub.mon.cAccountRecent') }] },
        { name: 'source', label: t('hub.mon.cSource'), type: 'select', value: 'public', options: [{ value: 'public', label: t('hub.mon.cSourcePublic') }, { value: 'creator', label: t('hub.mon.cSourceCreator') }] },
        { name: 'recentWorks', label: t('hub.mon.cRecentWorks'), value: '10' },
        { name: 'depth', label: t('hub.mon.cDepth'), type: 'select', value: 'normal', options: [{ value: 'shallow', label: t('hub.mon.cDepthShallow') }, { value: 'normal', label: t('hub.mon.cDepthNormal') }, { value: 'deep', label: t('hub.mon.cDepthDeep') }, { value: 'max', label: t('hub.mon.cDepthMax') }] },
        { name: 'baseline', label: t('hub.mon.cBaseline'), type: 'select', value: 'history', options: [{ value: 'history', label: t('hub.mon.cBaselineHistory') }, { value: 'only', label: t('hub.mon.cBaselineOnly') }] },
        { name: 'level', label: t('hub.mon.cLevel'), type: 'select', value: 'all', options: [{ value: 'all', label: t('hub.mon.cLevelAll') }, { value: '1', label: t('hub.mon.cLevel1') }, { value: '2', label: t('hub.mon.cLevel2') }] },
        { name: 'excludeAuthor', label: t('hub.mon.cExcludeAuthor'), type: 'checkbox', value: true },
        { name: 'include', label: t('hub.mon.cInclude') },
        { name: 'exclude', label: t('hub.mon.cExclude') })
    } else {
      fields.push(
        { name: 'objectType', label: t('hub.mon.cObjectType'), type: 'select', value: 'auto', options: [{ value: 'auto', label: t('hub.mon.cAuto') }, { value: 'single', label: t('hub.mon.cSingle') }, { value: 'account', label: t('hub.mon.cAccountRecent') }] },
        { name: 'source', label: t('hub.mon.dSource'), type: 'select', value: 'public', options: [{ value: 'public', label: t('hub.mon.dSourcePublic') }, { value: 'creator', label: t('hub.mon.dSourceCreator') }] },
        { name: 'rounds', label: t('hub.mon.dRounds'), value: '3' },
        { name: 'startSec', label: t('hub.mon.dStartSec'), value: '0' },
        { name: 'endSec', label: t('hub.mon.dEndSec'), value: '' },
        { name: 'minLikes', label: t('hub.mon.dMinLikes'), value: '0' },
        { name: 'minText', label: t('hub.mon.dMinText'), value: '1' },
        { name: 'maxText', label: t('hub.mon.dMaxText'), value: '120' },
        { name: 'perRound', label: t('hub.mon.dPerRound'), value: '200' },
        { name: 'keep', label: t('hub.mon.dKeep'), value: '2000' })
    }
    core.openForm({
      title: t(kind === 'Danmaku' ? 'hub.mon.cNewD' : 'hub.mon.cNew'),
      submitText: t(startKey),
      fields: fields,
      onSubmit: function (values) {
        return core.api('hub/monitors', Object.assign({ kind: kind === 'Danmaku' ? 'DANMAKU' : 'COMMENT', accountId: Number(values.accountId) || 0, tags: String(values.tags || '').split(/[,，\s]+/).filter(Boolean) }, values)).then(function () {
          core.toast(core.t('common.saved'), 'ok')
          done()
        })
      },
    })
  }

  hub.register('comments', watchView('Comment', 'comments', 'hub.mon.cNew', '', 'hub.mon.cStart'))
  hub.register('danmaku', watchView('Danmaku', 'danmaku', 'hub.mon.dColText', 'hub.mon.dTip', 'hub.mon.dStart'))
})(window)
