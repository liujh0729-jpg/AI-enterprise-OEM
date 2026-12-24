/**
 * 新媒体矩阵运营 · 指挥概览 视图。
 *
 * 复刻 CreatorHub 的「指挥概览」：跨平台 KPI、未读私信提示、各平台矩阵态势卡。
 * 布局与按钮文字齐全，样式沿用营销面板；不显示 CreatorHub 的 logo。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.ov.title'] = { zh: '指挥概览', en: 'Command overview' }
  hub.text['hub.ov.desc'] = { zh: '跨平台查看账号健康态势、高赞内容快览与今日发布排期。', en: 'Cross-platform account health, top content and today\'s schedule.' }
  hub.text['hub.ov.refresh'] = { zh: '刷新当前页面', en: 'Refresh' }
  hub.text['hub.ov.massPublish'] = { zh: '矩阵多号群发', en: 'Matrix publish' }
  hub.text['hub.ov.dashboard'] = { zh: '全平台全局大盘', en: 'Global dashboard' }
  hub.text['hub.ov.balcony'] = { zh: '收纳空置平台', en: 'Idle platforms' }
  hub.text['hub.ov.accountMatrix'] = { zh: '账号矩阵', en: 'Account matrix' }
  hub.text['hub.ov.mediaHub'] = { zh: '汇总预览库', en: 'Media hub' }
  hub.text['hub.ov.exportReport'] = { zh: '导出监控报表', en: 'Export report' }
  hub.text['hub.ov.kpiOnline'] = { zh: '在线 / 总账号', en: 'Online / total accounts' }
  hub.text['hub.ov.kpiOnlineHint'] = { zh: '跨 {count} 个已接入平台', en: 'Across {count} platforms' }
  hub.text['hub.ov.kpiFans'] = { zh: '矩阵总粉丝', en: 'Total followers' }
  hub.text['hub.ov.kpiFansHint'] = { zh: '自有已发作品 {count} 篇', en: '{count} published works' }
  hub.text['hub.ov.kpiWorks'] = { zh: '捕获作品 / 已下载', en: 'Captured / downloaded' }
  hub.text['hub.ov.kpiWorksHint'] = { zh: '本地 {local} · 今日新抓 +{today} 条 · 运行监控 {running}', en: 'Local {local} · +{today} today · {running} monitors' }
  hub.text['hub.ov.kpiComments'] = { zh: '评论库 / 活跃任务', en: 'Comments / active tasks' }
  hub.text['hub.ov.kpiCommentsHint'] = { zh: '队列 {queue} · 今日新增评论 +{today} 条', en: 'Queue {queue} · +{today} comments today' }
  hub.text['hub.ov.unreadDm'] = { zh: '{count} 条未读私信待处理', en: '{count} unread DMs' }
  hub.text['hub.ov.openInbox'] = { zh: '打开跨平台收件箱 ›', en: 'Open inbox ›' }
  hub.text['hub.ov.smooth'] = { zh: '当前范围运行平稳', en: 'All quiet in this scope' }
  hub.text['hub.ov.platformTrend'] = { zh: '各平台矩阵态势', en: 'Per-platform matrix' }
  hub.text['hub.ov.platformHint'] = { zh: '点击任意平台卡片可聚焦该平台工作台，或直达其账号列表', en: 'Click a platform card to focus it or open its account list' }
  hub.text['hub.ov.online'] = { zh: '{on}/{total} 在线', en: '{on}/{total} online' }
  hub.text['hub.ov.fans'] = { zh: '粉丝', en: 'Fans' }
  hub.text['hub.ov.monitor'] = { zh: '监控', en: 'Monitors' }
  hub.text['hub.ov.today'] = { zh: '今日新抓', en: 'Today' }
  hub.text['hub.ov.dm'] = { zh: '{count} 私信', en: '{count} DMs' }
  hub.text['hub.ov.running'] = { zh: '{count} 运行中', en: '{count} running' }
  hub.text['hub.ov.empty'] = { zh: '还没有接入账号：去「账号矩阵」登录第一个平台账号。', en: 'No account yet: sign in one under Account matrix.' }

  function state (S) {
    if (!S.hubOverview) S.hubOverview = { data: null, error: '', platform: '' }
    return S.hubOverview
  }

  hub.register('overview', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    var platform = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
    if (current.platform !== platform) {
      current.platform = platform
      current.data = null
      current.error = ''
    }
    if (!current.data && !current.error) {
      core.api('hub/overview' + (platform ? '?platform=' + encodeURIComponent(platform) : '')).then(function (data) {
        current.data = data
        core.render()
      }).catch(function (error) {
        // 接口未就绪时也渲染完整骨架，用 0 值与空态，不编造数据。
        current.data = { online: 0, totalAccounts: 0, fans: 0, fansDelta: 0, published: 0, captured: 0, downloaded: 0, todayCaptured: 0, runningMonitors: 0, comments: 0, activeTasks: 0, unreadDm: 0, platforms: [] }
        current.error = error.message || String(error)
        core.render()
      })
      return h('div', { class: 'notice' }, t('common.loading'))
    }
    var data = current.data
    var go = function (nav) { core.setHubNav(nav) }
    var balcony = core.S.hub.balcony
    var platforms = data.platforms || []
    var shown = balcony ? platforms : platforms.filter(function (row) { return row.online || row.fans || row.monitors })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('h2', { style: 'margin:0' }, t('hub.ov.title')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { current.data = null; current.error = ''; current.platform = platform; core.render() } }, t('hub.ov.refresh')),
        h('button', { class: 'btn primary', onclick: function () { go('publish') } }, t('hub.ov.massPublish'))),
      h('p', { class: 'muted', style: 'margin:0 0 10px' }, t('hub.ov.desc')),
      h('div', { class: 'tabs' },
        h('button', { class: 'tab' + (!balcony ? ' active' : ''), onclick: function () { core.S.hub.balcony = false; core.render() } }, t('hub.ov.dashboard')),
        h('button', { class: 'tab' + (balcony ? ' active' : ''), onclick: function () { core.S.hub.balcony = true; core.render() } }, t('hub.ov.balcony'))),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('button', { class: 'btn small', onclick: function () { go('accounts') } }, t('hub.ov.accountMatrix')),
        h('button', { class: 'btn small', onclick: function () { go('media-hub') } }, t('hub.ov.mediaHub')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () {
          var rows = [['平台', '在线', '粉丝', '监控', '今日新抓']].concat(platforms.map(function (row) { return [row.label || row.key, row.online, row.fans, row.monitors, row.todayCaptured] }))
          core.downloadText('matrix-report.csv', rows.map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
        } }, t('hub.ov.exportReport'))),
      current.error ? h('div', { class: 'notice warn' }, t('common.error') + '：' + current.error) : null,
      h('div', { class: 'stat-grid' },
        core.statCard(t('hub.ov.kpiOnline'), (data.online || 0) + ' / ' + (data.totalAccounts || 0), t('hub.ov.kpiOnlineHint', { count: platforms.length })),
        core.statCard(t('hub.ov.kpiFans'), formatNumber(data.fans), t('hub.ov.kpiFansHint', { count: data.published || 0 }) + (data.fansDelta ? '  (+' + data.fansDelta + ')' : '')),
        core.statCard(t('hub.ov.kpiWorks'), (data.captured || 0) + ' / ' + (data.downloaded || 0), t('hub.ov.kpiWorksHint', { local: data.downloaded || 0, today: data.todayCaptured || 0, running: data.runningMonitors || 0 })),
        core.statCard(t('hub.ov.kpiComments'), (data.comments || 0) + ' / ' + (data.activeTasks || 0), t('hub.ov.kpiCommentsHint', { queue: data.activeTasks || 0, today: 0 }))),
      data.unreadDm
        ? h('div', { class: 'notice', style: 'margin-top:10px' },
          h('div', { class: 'toolbar', style: 'margin:0' },
            h('strong', null, t('hub.ov.unreadDm', { count: data.unreadDm })),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () { go('hub') } }, t('hub.ov.openInbox'))))
        : h('div', { class: 'notice', style: 'margin-top:10px' }, t('hub.ov.smooth')),
      h('section', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('hub.ov.platformTrend')),
          h('div', { class: 'spacer' }),
          h('span', { class: 'muted' }, t('hub.ov.platformHint'))),
        shown.length ? h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;margin-top:10px' }, shown.map(function (row) {
          return h('article', { class: 'panel', style: 'cursor:pointer', onclick: function () {
            core.setHubPlatform(row.key)
            // 跳转账号矩阵时同步它的页内平台筛选，直达该平台账号列表。
            if (core.S.hubAccounts) core.S.hubAccounts.platform = row.key
            go('accounts')
          } },
            h('div', { class: 'toolbar', style: 'margin:0' },
              h('strong', { style: 'color:' + (row.color || '#999') }, row.label || row.key),
              h('div', { class: 'spacer' }),
              h('span', { class: 'muted' }, t('hub.ov.online', { on: row.online || 0, total: row.total || 0 }))),
            h('div', { class: 'stat-grid', style: 'grid-template-columns:repeat(2,1fr);margin-top:6px' },
              h('div', null, h('div', { class: 'muted' }, t('hub.ov.fans')), h('strong', null, formatNumber(row.fans))),
              h('div', null, h('div', { class: 'muted' }, t('hub.ov.monitor')), h('strong', null, String(row.monitors || 0))),
              h('div', null, h('div', { class: 'muted' }, t('hub.ov.today')), h('strong', null, '+' + (row.todayCaptured || 0))),
              h('div', null, h('span', { class: 'pill' }, t('hub.ov.dm', { count: row.unreadDm || 0 })), row.running ? h('span', { class: 'pill' }, t('hub.ov.running', { count: row.running })) : null)))
        })) : h('div', { class: 'notice', style: 'margin-top:8px' }, t('hub.ov.empty')))
    )
  })

  function formatNumber (value) {
    var number = Number(value || 0)
    if (number >= 10000) return (Math.round(number / 1000) / 10) + 'w'
    if (number >= 1000) return (Math.round(number / 100) / 10) + 'k'
    return String(number)
  }
})(window)
