/**
 * 新媒体矩阵运营 · 矩阵数据与私信 视图。
 * 由 marketing-app.js 的 creatorHubShell 按导航 key 渲染；模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  var TEXT = {
    'hub.dm.tabCompare': { zh: '全矩阵账号对比', en: 'All accounts' },
    'hub.dm.tabWall': { zh: '全矩阵已发作品墙', en: 'Published works wall' },
    'hub.dm.tabWallAbnormal': { zh: '（{count} 异常）', en: ' ({count} abnormal)' },
    'hub.dm.tabDm': { zh: '全平台聚合私信', en: 'Aggregated DMs' },
    'hub.dm.tabAccount': { zh: '单账号精细管理', en: 'Single account' },
    'hub.dm.kpiFans': { zh: '汇总粉丝规模', en: 'Total followers' },
    'hub.dm.kpiFansHint': { zh: '覆盖 {count} 个自有账号', en: 'Across {count} owned accounts' },
    'hub.dm.kpiPlays': { zh: '已同步总播放', en: 'Synced plays' },
    'hub.dm.kpiPlaysHint': { zh: '累计作品 {count} 篇', en: '{count} works in total' },
    'hub.dm.kpiEngage': { zh: '累计获赞 / 评论', en: 'Likes / comments' },
    'hub.dm.kpiEngageHint': { zh: '基于已同步作品汇总', en: 'Summed from synced works' },
    'hub.dm.kpiAbnormal': { zh: '0播 / 异常预警作品', en: 'Zero-play / abnormal works' },
    'hub.dm.kpiUnreadHint': { zh: '未读私信 {count} 条', en: '{count} unread DMs' },
    'hub.dm.search': { zh: '搜账号备注 / 昵称 / 分组…', en: 'Search account, nickname, group…' },
    'hub.dm.allPlatforms': { zh: '全部平台', en: 'All platforms' },
    'hub.dm.allSorts': { zh: '排行方式', en: 'Sort' },
    'hub.dm.wallFilter': { zh: '作品筛选', en: 'Work filter' },
    'hub.dm.wallSort': { zh: '作品排序', en: 'Work sort' },
    'hub.dm.metric': { zh: '指标', en: 'Metric' },
    'hub.dm.range': { zh: '时间范围', en: 'Range' },
    'hub.dm.allStatuses': { zh: '全部状态', en: 'All statuses' },
    'hub.dm.allGroups': { zh: '全部矩阵组', en: 'All matrix groups' },
    'hub.dm.ungrouped': { zh: '未分组', en: 'Ungrouped' },
    'hub.dm.sortFans': { zh: '按粉丝量排行', en: 'Rank by followers' },
    'hub.dm.sortGrowth': { zh: '按涨粉净增排行', en: 'Rank by follower gain' },
    'hub.dm.sortPlays': { zh: '按总播放排行', en: 'Rank by plays' },
    'hub.dm.sortLikes': { zh: '按总点赞排行', en: 'Rank by likes' },
    'hub.dm.sortWorks': { zh: '按作品数排行', en: 'Rank by works' },
    'hub.dm.sortAbnormal': { zh: '异常预警优先', en: 'Abnormal first' },
    'hub.dm.sync': { zh: '一键同步各号作品', en: 'Sync all accounts' },
    'hub.dm.syncing': { zh: '正在同步作品…', en: 'Syncing works…' },
    'hub.dm.synced': { zh: '作品同步完成', en: 'Works synced' },
    'hub.dm.colAccount': { zh: '账号 / 矩阵分组', en: 'Account / group' },
    'hub.dm.colPlatform': { zh: '平台 / 角色', en: 'Platform / role' },
    'hub.dm.colFans': { zh: '粉丝数 (较前次)', en: 'Followers (vs last)' },
    'hub.dm.colWorks7d': { zh: '累计作品 (近7日)', en: 'Works (7d)' },
    'hub.dm.colPlays': { zh: '已同步总播放', en: 'Synced plays' },
    'hub.dm.colLikes': { zh: '已同步总获赞', en: 'Synced likes' },
    'hub.dm.colHealth': { zh: '作品健康度', en: 'Work health' },
    'hub.dm.abnormalBadge': { zh: '{count} 篇异常', en: '{count} abnormal' },
    'hub.dm.healthy': { zh: '正常', en: 'Healthy' },
    'hub.dm.emptyAccounts': { zh: '暂无匹配的已登录账号', en: 'No matching signed-in account' },
    'hub.dm.wallAll': { zh: '全部已发作品', en: 'All published works' },
    'hub.dm.wallAbnormal': { zh: '仅看 0播/状态异常', en: 'Zero-play / abnormal only' },
    'hub.dm.wallPersistent': { zh: '仅看持续 0 播预警', en: 'Persistent zero-play only' },
    'hub.dm.wallSortLatest': { zh: '最新发布优先', en: 'Newest first' },
    'hub.dm.wallSortPlays': { zh: '播放最高优先', en: 'Most plays first' },
    'hub.dm.wallSortLikes': { zh: '点赞最高优先', en: 'Most likes first' },
    'hub.dm.wallSortComments': { zh: '评论最多优先', en: 'Most comments first' },
    'hub.dm.emptyWall': { zh: '暂无匹配的自有已发作品', en: 'No matching published works' },
    'hub.dm.emptyWallHint': { zh: '点击「全矩阵账号对比 → 一键同步各号作品」，即可在此跨平台复盘爆款与 0 播作品。', en: 'Run Sync all accounts under All accounts to review hits and zero-play works across platforms.' },
    'hub.dm.unreadOnly': { zh: '仅看未读会话', en: 'Unread only' },
    'hub.dm.unreadChip': { zh: '{count} 未读', en: '{count} unread' },
    'hub.dm.colReceiver': { zh: '接收账号', en: 'Receiving account' },
    'hub.dm.colPeer': { zh: '对话方', en: 'Contact' },
    'hub.dm.colLastMessage': { zh: '最近一条消息', en: 'Last message' },
    'hub.dm.colTime': { zh: '时间', en: 'Time' },
    'hub.dm.colQuick': { zh: '快速处理', en: 'Quick actions' },
    'hub.dm.nonText': { zh: '（非文本消息）', en: '(non-text message)' },
    'hub.dm.unknownPeer': { zh: '未知用户', en: 'Unknown user' },
    'hub.dm.reply': { zh: '回复', en: 'Reply' },
    'hub.dm.browser': { zh: '浏览器', en: 'Browser' },
    'hub.dm.replyTitle': { zh: '回复私信', en: 'Reply to DM' },
    'hub.dm.replyField': { zh: '消息内容', en: 'Message' },
    'hub.dm.replyPlaceholder': { zh: '输入要发送的私信…', en: 'Type the message…' },
    'hub.dm.send': { zh: '发送', en: 'Send' },
    'hub.dm.threadMessages': { zh: '会话记录 {count} 条', en: '{count} messages in thread' },
    'hub.dm.threadEmpty': { zh: '还没有会话记录。', en: 'No thread history yet.' },
    'hub.dm.emptyDm': { zh: '暂无匹配的私信会话', en: 'No matching DM thread' },
    'hub.dm.errorHint': { zh: '接口失败：{message}。请确认账号已登录后重试。', en: 'Request failed: {message}. Check the account is signed in and retry.' },
    'hub.dm.retry': { zh: '重试', en: 'Retry' },
    'hub.dm.growth': { zh: '增长', en: 'Growth' },
    'hub.dm.detail': { zh: '明细', en: 'Details' },
    'hub.dm.colWork': { zh: '作品', en: 'Work' },
    'hub.dm.colPublished': { zh: '发布', en: 'Published' },
    'hub.dm.colWorkPlays': { zh: '播放', en: 'Plays' },
    'hub.dm.colWorkLikes': { zh: '点赞', en: 'Likes' },
    'hub.dm.colWorkComments': { zh: '评论', en: 'Comments' },
    'hub.dm.perAccountHint': { zh: '选一个账号查看作品明细，或单独同步它的作品。', en: 'Pick an account to inspect its works or sync it alone.' },
    'hub.dm.detailTitle': { zh: '账号明细', en: 'Account details' },
    'hub.dm.fans': { zh: '粉丝数', en: 'Followers' },
    'hub.dm.prevFans': { zh: '前次粉丝数', en: 'Previous followers' },
    'hub.dm.works': { zh: '作品数', en: 'Works' },
    'hub.dm.syncOne': { zh: '同步该号作品', en: 'Sync this account' },
    'hub.dm.viewWorks': { zh: '查看作品', en: 'View works' },
    'hub.dm.syncOneHint': { zh: '同步会打开该平台的登录页并拉取最新作品。', en: 'Syncing opens the platform page and pulls the latest works.' }
  }
  Object.keys(TEXT).forEach(function (key) { hub.text[key] = TEXT[key] })

  function num (value) {
    var n = Number(value || 0)
    return isNaN(n) ? '0' : n.toLocaleString('zh-CN')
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

  function stateOf (S) {
    if (!S.hub.matrix) {
      S.hub.matrix = {
        tab: 'compare', q: '', group: '', sort: 'fans',
        wallFilter: 'all', wallSort: 'latest', wallAccount: 0,
        unreadOnly: false, key: '', data: null, error: '', busy: ''
      }
    }
    return S.hub.matrix
  }

  function queryOf (st, platform) {
    var tab = st.tab === 'perAccount' ? 'compare' : st.tab
    var query = 'hub/matrix?tab=' + tab + '&platform=' + (platform === 'all' ? '' : platform)
    if (tab === 'dm' && st.unreadOnly) query += '&unreadOnly=true'
    return query
  }

  function load (core, st, platform) {
    var query = queryOf(st, platform)
    if (st.key === query) return
    st.key = query
    st.data = null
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

  function kpiCard (core, label, value, hint) {
    var h = core.h
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' }, String(value)),
      hint ? h('div', { class: 'hint' }, hint) : null)
  }

  function kpiGrid (core, kpi) {
    var h = core.h
    var t = core.t
    kpi = kpi || {}
    return h('div', { class: 'stat-grid' },
      kpiCard(core, t('hub.dm.kpiFans'), num(kpi.fans), t('hub.dm.kpiFansHint', { count: num(kpi.accounts) })),
      kpiCard(core, t('hub.dm.kpiPlays'), num(kpi.plays), t('hub.dm.kpiPlaysHint', { count: num(kpi.works) })),
      kpiCard(core, t('hub.dm.kpiEngage'), num(kpi.likes) + ' / ' + num(kpi.comments), t('hub.dm.kpiEngageHint')),
      kpiCard(core, t('hub.dm.kpiAbnormal'), num(kpi.abnormal), t('hub.dm.kpiUnreadHint', { count: num(kpi.unreadDm) })))
  }

  function tabsBar (core, st, kpi) {
    var h = core.h
    var t = core.t
    kpi = kpi || {}
    var items = [
      { key: 'compare', label: t('hub.dm.tabCompare') + ' ' + num(kpi.accounts) },
      { key: 'wall', label: t('hub.dm.tabWall') + (kpi.abnormal ? t('hub.dm.tabWallAbnormal', { count: num(kpi.abnormal) }) : '') },
      { key: 'dm', label: t('hub.dm.tabDm') + ' ' + num(kpi.unreadDm) }
    ]
    if (st.platform && st.platform !== 'all') items.push({ key: 'perAccount', label: t('hub.dm.tabAccount') })
    return h('div', { class: 'tabs' }, items.map(function (item) {
      return h('button', {
        class: 'tab' + (st.tab === item.key ? ' active' : ''),
        onclick: function () { st.tab = item.key; core.render() }
      }, item.label)
    }))
  }

  function toolbar (core, st, platform) {
    var h = core.h
    var t = core.t
    var S = core.S
    var sortOptions = [
      { value: 'fans', label: t('hub.dm.sortFans') },
      { value: 'growth', label: t('hub.dm.sortGrowth') },
      { value: 'plays', label: t('hub.dm.sortPlays') },
      { value: 'likes', label: t('hub.dm.sortLikes') },
      { value: 'works', label: t('hub.dm.sortWorks') },
      { value: 'abnormal', label: t('hub.dm.sortAbnormal') }
    ]
    var platformOptions = [{ value: 'all', label: t('hub.allPlatforms') }].concat(hub.PLATFORMS.map(function (item) {
      return { value: item.key, label: item.label }
    }))
    var groups = [{ value: '', label: t('hub.dm.allGroups') }, { value: '__none', label: t('hub.dm.ungrouped') }]
    var seen = {}
    ;((st.data && st.data.rows) || []).forEach(function (row) {
      var group = row.group || ''
      if (!group || seen[group]) return
      seen[group] = true
      groups.push({ value: group, label: group })
    })
    return h('div', { class: 'toolbar' },
      h('input', {
        type: 'search',
        placeholder: t('hub.dm.search'),
        'aria-label': t('hub.dm.search'),
        value: st.q,
        style: 'min-width:200px',
        onchange: function (event) { st.q = event.target.value; core.render() }
      }),
      (function () {
        var platformSelect = core.singleSelect(platformOptions, platform === 'all' ? 'all' : platform, function (value) {
          S.hub.platform = value
          core.render()
        })
        platformSelect.setAttribute('aria-label', t('hub.dm.allPlatforms'))
        return platformSelect
      })(),
      (function () {
        var groupSelect = core.singleSelect(groups, st.group, function (value) { st.group = value; core.render() })
        groupSelect.setAttribute('aria-label', t('hub.dm.allGroups'))
        return groupSelect
      })(),
      (function () {
        var sortSelect = core.singleSelect(sortOptions, st.sort, function (value) { st.sort = value; core.render() })
        sortSelect.setAttribute('aria-label', t('hub.dm.allSorts'))
        return sortSelect
      })(),
      h('div', { class: 'spacer' }),
      h('button', {
        class: 'btn primary',
        disabled: Boolean(st.busy),
        onclick: function () { sync(core, st, 0) }
      }, st.busy ? t('hub.dm.syncing') : t('hub.dm.sync')))
  }

  function sync (core, st, id) {
    if (st.busy) return
    st.busy = String(id || 'all')
    core.render()
    core.api('hub/matrix/sync', id ? { id: id } : {}).then(function (data) {
      st.busy = ''
      st.key = ''
      core.toast(core.t('hub.dm.synced'), 'ok')
      core.render()
      return data
    }).catch(function (error) {
      st.busy = ''
      core.render()
      core.reportError(core.t('common.error'), error)
    })
  }

  function matchesQuery (st, row) {
    var q = st.q.trim().toLowerCase()
    if (!q) return true
    var hay = [row.name, row.nickname, row.handle, row.group, row.remark].filter(Boolean).join(' ').toLowerCase()
    return hay.indexOf(q) >= 0
  }

  function matchesGroup (st, row) {
    if (!st.group) return true
    if (st.group === '__none') return !row.group
    return row.group === st.group
  }

  function sortAccounts (rows, sort) {
    var copy = rows.slice()
    var by = {
      fans: function (row) { return row.followers || 0 },
      growth: function (row) { return (row.followers || 0) - (row.prevFollowers || 0) },
      plays: function (row) { return row.plays || 0 },
      likes: function (row) { return row.likes || 0 },
      works: function (row) { return row.works7d || 0 },
      abnormal: function (row) { return row.abnormal || 0 }
    }
    var read = by[sort] || by.fans
    return copy.sort(function (a, b) { return read(b) - read(a) })
  }

  function accountDetail (core, st, row) {
    var t = core.t
    core.openForm({
      title: t('hub.dm.detailTitle') + ' · ' + (row.name || row.handle || ('#' + row.id)),
      notice: t('hub.dm.syncOneHint'),
      fields: [
        { name: 'platform', label: t('hub.dm.colPlatform'), value: platformLabel(row.platform) + (row.role ? ' · ' + row.role : '') },
        { name: 'fans', label: t('hub.dm.fans'), value: num(row.followers) },
        { name: 'prev', label: t('hub.dm.prevFans'), value: num(row.prevFollowers) },
        { name: 'works', label: t('hub.dm.works'), value: num(row.works7d) },
        { name: 'plays', label: t('hub.dm.colPlays'), value: num(row.plays) },
        { name: 'likes', label: t('hub.dm.colLikes'), value: num(row.likes) }
      ],
      submitText: t('hub.dm.syncOne'),
      onSubmit: function () {
        return core.api('hub/matrix/sync', { id: row.id }).then(function () {
          st.key = ''
          core.toast(t('hub.dm.synced'), 'ok')
        })
      }
    })
  }

  /**
   * 单账号精细管理页：我的作品 / 关注 / 粉丝 / 私信 / 数据 五个子页签，
   * 数据来自 hub/account/detail。作品可同步；私信可打开浏览器收发。
   */
  function accountDetailPage (core, st, accountId, onBack) {
    var h = core.h
    var t = core.t
    if (!st.detail || st.detail.accountId !== accountId) {
      core.api('hub/account/detail?id=' + accountId).then(function (detail) {
        st.detail = Object.assign({ accountId: accountId }, detail)
        st.detailTab = st.detailTab || 'works'
        core.render()
      }).catch(function (error) {
        st.detail = { accountId: accountId, error: error.message || String(error), tabs: [], works: [], dm: [], stats: {} }
        core.render()
      })
      return h('div', { class: 'notice' }, t('common.loading'))
    }
    var detail = st.detail
    if (detail.error) {
      return h('div', null,
        h('div', { class: 'notice error' }, detail.error),
        h('button', { class: 'btn small', onclick: onBack }, t('common.back') || '← 返回'))
    }
    var tab = st.detailTab || 'works'
    var content
    if (tab === 'works') {
      content = detail.works && detail.works.length
        ? core.table([
          { title: '作品', render: function (row) { return (row.title || '').slice(0, 50) } },
          { title: '赞', render: function (row) { return num(row.likes) } },
          { title: '评', render: function (row) { return num(row.comments) } },
          { title: '状态', render: function (row) { return row.downloadStatus } }
        ], detail.works)
        : h('div', { class: 'notice' }, '还没有同步的作品：点「同步作品」从平台读取。')
    } else if (tab === 'dm') {
      content = (detail.dm || []).length
        ? core.table([
          { title: '对话方', render: function (row) { return row.peerName || '未知用户' } },
          { title: '最近一条', render: function (row) { return row.lastMessage || '（非文本消息）' } },
          { title: '未读', render: function (row) { return num(row.unread) } },
          { title: '操作', render: function (row) { return h('button', { class: 'btn small', onclick: function () { core.api('hub/dm/open', { threadId: row.id }).then(function (result) { core.toast(result.hint || '已打开', 'ok') }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, '打开浏览器收发') } }
        ], detail.dm)
        : h('div', { class: 'notice' }, '暂无私信会话。')
    } else if (tab === 'stats') {
      var stats = detail.stats || {}
      content = h('div', { class: 'stat-grid' },
        core.statCard('粉丝', num(stats.followers)), core.statCard('较前次', String(num(stats.followers) - num(stats.prevFollowers))),
        core.statCard('播放', num(stats.plays)), core.statCard('点赞', num(stats.likes)), core.statCard('评论', num(stats.comments)))
    } else {
      content = h('div', { class: 'notice' }, tab === 'following' ? '关注列表需在浏览器里同步。' : '粉丝列表需在浏览器里同步。')
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn small', onclick: onBack }, '← 返回'),
        h('strong', null, (detail.account && (detail.account.name || detail.account.handle)) || ('#' + accountId)),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', disabled: tab !== 'works', onclick: function () {
          core.api('hub/matrix/sync', { id: accountId }).then(function () {
            st.detail = null
            core.toast(t('hub.dm.synced'), 'ok')
            core.render()
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, '同步作品')),
      h('div', { class: 'tabs' }, (detail.tabs || []).map(function (item) {
        return h('button', { class: 'tab' + (tab === item.key ? ' active' : ''), onclick: function () { st.detailTab = item.key; core.render() } }, item.label + (item.count !== undefined ? ' (' + item.count + ')' : ''))
      })),
      h('div', { style: 'margin-top:8px' }, content))
  }

  function compareView (core, st, rows, platform) {
    var h = core.h
    var t = core.t
    var visible = sortAccounts(rows.filter(function (row) { return matchesQuery(st, row) && matchesGroup(st, row) }), st.sort)
    if (!visible.length) return h('div', { class: 'empty' }, t('hub.dm.emptyAccounts'))
    return core.table([
      { title: t('hub.dm.colAccount'), render: function (row) {
        return h('div', null,
          h('strong', null, row.name || row.handle || ('#' + row.id)),
          h('div', { class: 'muted' }, row.group || t('hub.dm.ungrouped')))
      } },
      { title: t('hub.dm.colPlatform'), render: function (row) {
        return h('div', null,
          h('span', { class: 'badge' }, platformLabel(row.platform)),
          row.role ? h('div', { class: 'muted' }, row.role) : null)
      } },
      { title: t('hub.dm.colFans'), render: function (row) {
        var delta = (row.followers || 0) - (row.prevFollowers || 0)
        return h('div', null, num(row.followers), h('div', { class: 'muted' }, (delta >= 0 ? '+' : '') + num(delta)))
      } },
      { title: t('hub.dm.colWorks7d'), key: 'works7d', render: function (row) { return num(row.works7d) } },
      { title: t('hub.dm.colPlays'), render: function (row) { return num(row.plays) } },
      { title: t('hub.dm.colLikes'), render: function (row) { return num(row.likes) } },
      { title: t('hub.dm.colHealth'), render: function (row) {
        return row.abnormal ? core.badge(t('hub.dm.abnormalBadge', { count: num(row.abnormal) }), 'red') : core.badge(t('hub.dm.healthy'), 'green')
      } },
      { title: t('common.actions'), class: 'actions-cell', render: function (row) {
        return h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', onclick: function () { core.setHubNav('growth') } }, t('hub.dm.growth')),
          h('button', { class: 'btn small', onclick: function () { accountDetail(core, st, row) } }, t('hub.dm.detail')))
      } }
    ], visible)
  }

  function wallView (core, st, rows) {
    var h = core.h
    var t = core.t
    var now = Date.now()
    var list = rows.filter(function (row) {
      if (st.wallAccount && row.accountId !== st.wallAccount) return false
      if (st.wallFilter === 'abnormal') return !row.plays
      if (st.wallFilter === 'persistent') {
        var published = row.publishedAt ? new Date(row.publishedAt).getTime() : 0
        return !row.plays && published && now - published > 7 * 24 * 3600 * 1000
      }
      return true
    })
    var read = { plays: function (row) { return row.plays || 0 }, likes: function (row) { return row.likes || 0 }, comments: function (row) { return row.comments || 0 }, latest: function (row) { return new Date(row.publishedAt || 0).getTime() } }
    var sorter = read[st.wallSort] || read.latest
    list = list.slice().sort(function (a, b) { return sorter(b) - sorter(a) })
    var filters = [
      { value: 'all', label: t('hub.dm.wallAll') },
      { value: 'abnormal', label: t('hub.dm.wallAbnormal') },
      { value: 'persistent', label: t('hub.dm.wallPersistent') }
    ]
    var sorts = [
      { value: 'latest', label: t('hub.dm.wallSortLatest') },
      { value: 'plays', label: t('hub.dm.wallSortPlays') },
      { value: 'likes', label: t('hub.dm.wallSortLikes') },
      { value: 'comments', label: t('hub.dm.wallSortComments') }
    ]
    var controls = h('div', { class: 'toolbar' },
      (function () {
        var filterSelect = core.singleSelect(filters, st.wallFilter, function (value) { st.wallFilter = value; core.render() })
        filterSelect.setAttribute('aria-label', t('hub.dm.wallFilter'))
        return filterSelect
      })(),
      (function () {
        var sortSelect = core.singleSelect(sorts, st.wallSort, function (value) { st.wallSort = value; core.render() })
        sortSelect.setAttribute('aria-label', t('hub.dm.wallSort'))
        return sortSelect
      })(),
      st.wallAccount ? h('button', { class: 'btn small', onclick: function () { st.wallAccount = 0; core.render() } }, t('common.close')) : null)
    if (!list.length) {
      return h('div', null, controls,
        h('div', { class: 'empty' }, t('hub.dm.emptyWall'),
          h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.dm.emptyWallHint'))))
    }
    return h('div', null, controls, core.table([
      { title: t('hub.dm.colWork'), render: function (row) {
        return h('div', null,
          h('strong', null, row.title || row.workId || ('#' + row.id)),
          h('div', { class: 'muted' }, row.kind === 'GALLERY' ? '图文' : '视频'))
      } },
      { title: t('hub.dm.colPlatform'), render: function (row) {
        return h('div', null, h('span', { class: 'badge' }, platformLabel(row.platform)), h('div', { class: 'muted' }, row.author || '—'))
      } },
      { title: t('hub.dm.colWorkPlays'), render: function (row) {
        return row.plays ? num(row.plays) : core.badge('0', 'red')
      } },
      { title: t('hub.dm.colWorkLikes'), render: function (row) { return num(row.likes) } },
      { title: t('hub.dm.colWorkComments'), render: function (row) { return num(row.comments) } },
      { title: t('hub.dm.colPublished'), render: function (row) { return when(row.publishedAt) } }
    ], list))
  }

  function reply (core, st, row) {
    var t = core.t
    core.api('hub/dm/thread?id=' + row.id).then(function (data) {
      var thread = (data && data.thread) || row
      var messages = (data && data.messages) || []
      core.openForm({
        title: t('hub.dm.replyTitle') + ' · ' + (thread.peerName || t('hub.dm.unknownPeer')),
        notice: messages.length ? t('hub.dm.threadMessages', { count: messages.length }) : t('hub.dm.threadEmpty'),
        fields: [{ name: 'text', label: t('hub.dm.replyField'), type: 'textarea', required: true, full: true, placeholder: t('hub.dm.replyPlaceholder') }],
        submitText: t('hub.dm.send'),
        onSubmit: function (values) {
          return core.api('hub/dm/reply', { threadId: row.id, text: values.text }).then(function (res) {
            st.key = ''
            core.toast((res && res.hint) || t('common.saved'), 'ok')
          })
        }
      })
    }).catch(function (error) { core.reportError(t('common.error'), error) })
  }

  function openBrowser (core, row) {
    core.api('hub/dm/open', { threadId: row.id }).then(function (res) {
      core.toast((res && res.hint) || core.t('common.saved'), 'ok')
    }).catch(function (error) { core.reportError(core.t('common.error'), error) })
  }

  function dmView (core, st, threads) {
    var h = core.h
    var t = core.t
    var controls = h('div', { class: 'toolbar' },
      h('label', { class: 'check' },
        h('input', {
          type: 'checkbox',
          'aria-label': t('hub.dm.unreadOnly'),
          checked: st.unreadOnly,
          onchange: function (event) { st.unreadOnly = event.target.checked; st.key = ''; core.render() }
        }),
        t('hub.dm.unreadOnly')))
    var list = threads.filter(function (row) { return !st.unreadOnly || row.unread > 0 })
    if (!list.length) return h('div', null, controls, h('div', { class: 'empty' }, t('hub.dm.emptyDm')))
    return h('div', null, controls, core.table([
      { title: t('hub.dm.colReceiver'), render: function (row) { return row.account || row.accountName || ('#' + row.accountId) } },
      { title: t('hub.dm.colPeer'), render: function (row) {
        return h('div', null,
          h('strong', null, row.peerName || t('hub.dm.unknownPeer')),
          row.unread ? h('span', { class: 'badge orange', style: 'margin-left:6px' }, t('hub.dm.unreadChip', { count: num(row.unread) })) : null)
      } },
      { title: t('hub.dm.colLastMessage'), render: function (row) {
        var text = row.lastMessage
        if (!text) return h('span', { class: 'muted' }, t('hub.dm.nonText'))
        return h('div', { class: 'excerpt' }, text)
      } },
      { title: t('hub.dm.colTime'), render: function (row) { return when(row.updatedAt) } },
      { title: t('hub.dm.colQuick'), class: 'actions-cell', render: function (row) {
        return h('div', { class: 'toolbar' },
          h('button', { class: 'btn small primary', onclick: function () { reply(core, st, row) } }, t('hub.dm.reply')),
          h('button', { class: 'btn small', onclick: function () { openBrowser(core, row) } }, t('hub.dm.browser')))
      } }
    ], list))
  }

  function accountView (core, st, rows) {
    var h = core.h
    var t = core.t
    if (!rows.length) return h('div', { class: 'empty' }, t('hub.dm.emptyAccounts'))
    return h('div', null,
      h('div', { class: 'notice' }, t('hub.dm.perAccountHint')),
      core.table([
        { title: t('hub.dm.colAccount'), render: function (row) { return h('strong', null, row.name || row.handle || ('#' + row.id)) } },
        { title: t('hub.dm.colFans'), render: function (row) { return num(row.followers) } },
        { title: t('hub.dm.colWorks7d'), render: function (row) { return num(row.works7d) } },
        { title: t('hub.dm.colHealth'), render: function (row) {
          return row.abnormal ? core.badge(t('hub.dm.abnormalBadge', { count: num(row.abnormal) }), 'red') : core.badge(t('hub.dm.healthy'), 'green')
        } },
        { title: t('common.actions'), class: 'actions-cell', render: function (row) {
          return h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', onclick: function () { st.wallAccount = row.id; st.tab = 'wall'; core.render() } }, t('hub.dm.viewWorks')),
            h('button', { class: 'btn small', disabled: Boolean(st.busy), onclick: function () { sync(core, st, row.id) } }, st.busy === String(row.id) ? t('hub.dm.syncing') : t('hub.dm.syncOne')),
            h('button', { class: 'btn small', onclick: function () { accountDetail(core, st, row) } }, t('hub.dm.detail')),
            h('button', { class: 'btn small primary', onclick: function () { st.detailAccount = row.id; st.detail = null; core.render() } }, '精细管理'))
        } }
      ], rows))
  }

  hub.register('hub', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    var platform = (ctx && ctx.platform) || (S.hub && S.hub.platform) || 'all'
    var st = stateOf(S)
    st.platform = platform
    if (st.tab === 'perAccount' && platform === 'all') st.tab = 'compare'
    load(core, st, platform)
    var data = st.data
    var body
    if (st.error) {
      body = h('div', { class: 'notice error' },
        t('hub.dm.errorHint', { message: st.error }),
        h('div', { style: 'margin-top:8px' },
          h('button', { class: 'btn small', onclick: function () { st.key = ''; core.render() } }, t('hub.dm.retry'))))
    } else if (!data) {
      body = h('div', { class: 'notice' }, t('common.loading'))
    } else {
      var kpi = data.kpi || {}
      var rows = data.rows || []
      var content
      if (st.detailAccount) content = accountDetailPage(core, st, st.detailAccount, function () { st.detailAccount = 0; st.detail = null; core.render() })
      else if (st.tab === 'wall') content = wallView(core, st, rows)
      else if (st.tab === 'dm') content = dmView(core, st, data.dm || [])
      else if (st.tab === 'perAccount') content = accountView(core, st, rows)
      else content = compareView(core, st, rows, platform)
      body = h('div', null, kpiGrid(core, kpi), tabsBar(core, st, kpi), toolbar(core, st, platform), content)
    }
    return h('div', null, body)
  })

  // ---------------- 数据分析（analytics） ----------------
  hub.text['hub.an.title'] = { zh: '数据分析', en: 'Analytics' }
  hub.text['hub.an.tabAccount'] = { zh: '账号数据', en: 'Account' }
  hub.text['hub.an.tabWork'] = { zh: '作品数据', en: 'Work' }
  hub.text['hub.an.fetch'] = { zh: '拉取数据', en: 'Fetch data' }
  hub.text['hub.an.accountId'] = { zh: '账号 ID', en: 'Account ID' }
  hub.text['hub.an.workUrl'] = { zh: '作品链接', en: 'Work URL' }
  hub.text['hub.an.platform'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.an.metric'] = { zh: '指标', en: 'Metric' }
  hub.text['hub.an.range'] = { zh: '时间范围', en: 'Range' }
  hub.text['hub.an.days7'] = { zh: '近 7 天', en: '7 days' }
  hub.text['hub.an.days30'] = { zh: '近 30 天', en: '30 days' }
  hub.text['hub.an.empty'] = { zh: '还没有数据快照：先拉取一次数据', en: 'No snapshot yet: fetch once' }
  hub.text['hub.an.stale'] = { zh: '数据为上次快照', en: 'Showing the last snapshot' }
  hub.text['hub.an.export'] = { zh: '导出 CSV', en: 'Export CSV' }
  hub.text['hub.an.first'] = { zh: '首值', en: 'First' }
  hub.text['hub.an.last'] = { zh: '末值', en: 'Last' }
  hub.text['hub.an.delta'] = { zh: '差值', en: 'Delta' }
  hub.text['hub.an.daily'] = { zh: '日均', en: 'Daily avg' }

  /** 简单 SVG 折线：把点数组画进固定视野，带纵轴最大值与横轴首末日期刻度。 */
  function analyticsChart (h, points) {
    var width = 640
    var height = 200
    var values = points.map(function (point) { return Number(point.value) || 0 })
    var max = Math.max.apply(null, values.concat([1]))
    var ns = 'http://www.w3.org/2000/svg'
    var svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
    svg.setAttribute('width', '100%')
    var step = values.length > 1 ? (width - 20) / (values.length - 1) : 0
    var path = values.map(function (value, index) {
      var x = 10 + index * step
      var y = height - 10 - (value / max) * (height - 20)
      return (index ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)
    }).join(' ')
    var line = document.createElementNS(ns, 'path')
    line.setAttribute('d', path)
    line.setAttribute('fill', 'none')
    line.setAttribute('stroke', '#ff2442')
    line.setAttribute('stroke-width', '2')
    svg.appendChild(line)
    var tick = function (label, x, y, anchor) {
      var text = document.createElementNS(ns, 'text')
      text.setAttribute('x', String(x))
      text.setAttribute('y', String(y))
      text.setAttribute('font-size', '10')
      text.setAttribute('fill', '#999')
      text.setAttribute('text-anchor', anchor)
      text.textContent = label
      svg.appendChild(text)
    }
    tick(String(max), 2, 12, 'start')
    tick(String(Math.round(max / 2)), 2, Math.round(height / 2), 'start')
    tick('0', 2, height - 2, 'start')
    var first = points[0] && points[0].at ? String(points[0].at).slice(5, 10) : ''
    var last = points[points.length - 1] && points[points.length - 1].at ? String(points[points.length - 1].at).slice(5, 10) : ''
    if (first) tick(first, 10, height - 2, 'start')
    if (last) tick(last, width - 10, height - 2, 'end')
    return h('div', { class: 'panel' }, svg)
  }

  hub.register('analytics', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubAnalytics) S.hubAnalytics = { scope: 'ACCOUNT', platform: '', accountId: '', workUrl: '', metric: '', days: 7, data: null, trend: null, stale: '', loading: false }
    var state = S.hubAnalytics
    var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
    if (scope && state.platform !== scope) {
      state.platform = scope
      state.data = null
      state.trend = null
    }
    var fetchData = function () {
      state.loading = true
      core.render()
      var path = state.scope === 'ACCOUNT'
        ? 'hub/analytics/account?platform=' + encodeURIComponent(state.platform) + '&accountId=' + encodeURIComponent(state.accountId)
        : 'hub/analytics/work?platform=' + encodeURIComponent(state.platform) + '&workId=' + encodeURIComponent(state.workId || '') + '&url=' + encodeURIComponent(state.workUrl)
      core.api(path).then(function (data) {
        state.data = data
        state.stale = ''
        var metrics = Object.keys((data && data.metrics) || {})
        if (!state.metric && metrics.length) state.metric = metrics[0]
        return loadTrend(core, state)
      }).catch(function (error) {
        state.stale = error.message || String(error)
      }).then(function () {
        state.loading = false
        core.render()
      })
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.an.title')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'tab' + (state.scope === 'ACCOUNT' ? ' active' : ''), onclick: function () { state.scope = 'ACCOUNT'; core.render() } }, t('hub.an.tabAccount')),
        h('button', { class: 'tab' + (state.scope === 'WORK' ? ' active' : ''), onclick: function () { state.scope = 'WORK'; core.render() } }, t('hub.an.tabWork'))),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        (function () {
          var platformSelect = core.singleSelect([{ value: '', label: t('hub.an.platform') }].concat((hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })), scope || state.platform, function (value) { state.platform = value; state.data = null; state.trend = null; core.render() })
          platformSelect.setAttribute('aria-label', t('hub.an.platform'))
          return platformSelect
        })(),
        state.scope === 'ACCOUNT'
          ? h('input', { type: 'text', placeholder: t('hub.an.accountId'), 'aria-label': t('hub.an.accountId'), value: state.accountId, onchange: function (event) { state.accountId = event.target.value } })
          : h('input', { type: 'text', placeholder: t('hub.an.workUrl'), 'aria-label': t('hub.an.workUrl'), value: state.workUrl, style: 'min-width:240px', onchange: function (event) { state.workUrl = event.target.value } }),
        h('button', { class: 'btn primary', disabled: state.loading, onclick: fetchData }, state.loading ? t('common.loading') : t('hub.an.fetch'))),
      state.stale ? h('div', { class: 'notice warn' }, t('hub.an.stale') + '：' + state.stale) : null,
      state.data
        ? h('div', null,
          h('div', { class: 'stat-grid', style: 'margin-top:8px' }, Object.keys(state.data.metrics || {}).map(function (key) {
            return core.statCard(key, String(state.data.metrics[key]))
          })),
          h('div', { class: 'toolbar', style: 'margin-top:10px' },
            h('span', null, t('hub.an.metric') + '：'),
            (function () {
              var metricSelect = core.singleSelect(Object.keys(state.data.metrics || {}).map(function (key) { return { value: key, label: key } }), state.metric, function (value) { state.metric = value; loadTrend(core, state) })
              metricSelect.setAttribute('aria-label', t('hub.dm.metric'))
              return metricSelect
            })(),
            (function () {
              var rangeSelect = core.singleSelect([{ value: 7, label: t('hub.an.days7') }, { value: 30, label: t('hub.an.days30') }], state.days, function (value) { state.days = Number(value); loadTrend(core, state) })
              rangeSelect.setAttribute('aria-label', t('hub.dm.range'))
              return rangeSelect
            })(),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () {
              var rows = (state.trend && state.trend.points || []).map(function (point) { return [point.at, point.value] })
              core.downloadText('analytics.csv', [['时间', state.metric]].concat(rows).map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
            } }, t('hub.an.export'))),
          state.trend
            ? h('div', null,
              analyticsChart(h, state.trend.points || []),
              h('div', { class: 'toolbar' },
                h('span', { class: 'pill' }, t('hub.an.first') + ' ' + state.trend.first),
                h('span', { class: 'pill' }, t('hub.an.last') + ' ' + state.trend.last),
                h('span', { class: 'pill' }, t('hub.an.delta') + ' ' + (state.trend.delta >= 0 ? '+' : '') + state.trend.delta),
                h('span', { class: 'pill' }, t('hub.an.daily') + ' ' + state.trend.dailyAvg)))
            : h('div', { class: 'notice' }, t('hub.an.empty')))
        : h('div', { class: 'notice', style: 'margin-top:8px' }, t('hub.an.empty')),
      platformCompare(core, state)
    )
  })

  /** 平台对比小表：依次查各平台账号数据（失败跳过），按播放排序。 */
  function platformCompare (core, state) {
    var h = core.h
    var t = core.t
    if (state.compare === undefined) {
      state.compare = null
      var list = hub.PLATFORMS || []
      var results = []
      var next = function (index) {
        if (index >= list.length) {
          state.compare = results.sort(function (a, b) { return (b.plays || 0) - (a.plays || 0) })
          core.render()
          return
        }
        var item = list[index]
        core.api('hub/analytics/account?platform=' + item.key + '&accountId=0').then(function (data) {
          var metrics = (data && data.metrics) || {}
          results.push({ key: item.key, label: item.label, fans: metrics.fans || metrics.followers || 0, works: metrics.works || 0, plays: metrics.plays || 0, likes: metrics.likes || 0 })
        }).catch(function () { /* 该平台没有数据就跳过 */ }).then(function () { next(index + 1) })
      }
      next(0)
    }
    if (!state.compare) return h('div', { class: 'notice', style: 'margin-top:10px' }, t('common.loading'))
    if (!state.compare.length) return null
    return h('div', { style: 'margin-top:10px' },
      h('h4', { class: 'section-title' }, '平台对比'),
      core.table([
        { title: t('hub.an.platform'), render: function (row) { return row.label } },
        { title: '粉丝', render: function (row) { return String(row.fans) } },
        { title: '作品', render: function (row) { return String(row.works) } },
        { title: '播放', render: function (row) { return String(row.plays) } },
        { title: '点赞', render: function (row) { return String(row.likes) } }
      ], state.compare))
  }

  function loadTrend (core, state) {
    var scope = state.scope
    var refId = scope === 'ACCOUNT' ? state.accountId : state.workUrl
    if (!refId || !state.metric) return Promise.resolve()
    return core.api('hub/analytics/trend?scope=' + scope + '&refId=' + encodeURIComponent(refId) + '&metric=' + encodeURIComponent(state.metric) + '&days=' + state.days)
      .then(function (trend) { state.trend = trend }).catch(function () { state.trend = null })
  }

  // ---------------- 互动（engagement） ----------------
  hub.text['hub.en.title'] = { zh: '互动', en: 'Engagement' }
  hub.text['hub.en.new'] = { zh: '新建互动任务', en: 'New engagement task' }
  hub.text['hub.en.kind'] = { zh: '动作类型', en: 'Action' }
  hub.text['hub.en.target'] = { zh: '目标作品链接', en: 'Target URL' }
  hub.text['hub.en.content'] = { zh: '内容', en: 'Content' }
  hub.text['hub.en.model'] = { zh: '模型（AI 生成用）', en: 'Model (for AI)' }
  hub.text['hub.en.aiReply'] = { zh: 'AI 生成回复建议', en: 'AI reply suggestion' }
  hub.text['hub.en.commentText'] = { zh: '评论原文', en: 'Comment' }
  hub.text['hub.en.workTitle'] = { zh: '作品标题', en: 'Work title' }
  hub.text['hub.en.suggest'] = { zh: '生成建议', en: 'Suggest' }
  hub.text['hub.en.use'] = { zh: '采用', en: 'Use' }
  hub.text['hub.en.preview'] = { zh: '预览', en: 'Preview' }
  hub.text['hub.en.run'] = { zh: '执行', en: 'Run' }
  hub.text['hub.en.empty'] = { zh: '暂无互动任务', en: 'No engagement task yet' }
  hub.text['hub.en.colKind'] = { zh: '动作', en: 'Action' }
  hub.text['hub.en.colPlatform'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.en.colAccount'] = { zh: '账号', en: 'Account' }
  hub.text['hub.en.colTarget'] = { zh: '目标', en: 'Target' }
  hub.text['hub.en.colContent'] = { zh: '内容', en: 'Content' }
  hub.text['hub.en.colStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.en.colTime'] = { zh: '时间', en: 'Time' }
  hub.text['hub.en.colOps'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.en.confirm'] = { zh: '即将在 {platform} 执行「{kind}」，请确认。', en: 'About to run "{kind}" on {platform}. Confirm?' }
  hub.text['hub.en.reply'] = { zh: '回复', en: 'Reply' }
  hub.text['hub.en.comment'] = { zh: '评论', en: 'Comment' }
  hub.text['hub.en.like'] = { zh: '点赞', en: 'Like' }
  hub.text['hub.en.follow'] = { zh: '关注', en: 'Follow' }
  hub.text['hub.en.repost'] = { zh: '转发', en: 'Repost' }

  hub.register('engagement', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubEngagement) S.hubEngagement = { tasks: [], status: '', aiSuggestion: '', aiInput: { commentText: '', workTitle: '' }, loading: false }
    var state = S.hubEngagement
    var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
    var reload = function () {
      state.loading = true
      core.api('hub/engagement/tasks' + (state.status ? '?status=' + state.status : '')).then(function (data) {
        state.tasks = data.tasks || (Array.isArray(data) ? data : [])
      }).catch(function (error) {
        state.tasks = []
        core.reportError(t('common.error'), error)
      }).then(function () { state.loading = false; core.render() })
    }
    if (!state.loaded) {
      state.loaded = true
      reload()
    }
    var kindLabel = function (kind) {
      var map = { reply: 'hub.en.reply', comment: 'hub.en.comment', like: 'hub.en.like', follow: 'hub.en.follow', repost: 'hub.en.repost' }
      return t(map[kind] || kind)
    }
    var statusBadge = function (status) {
      var tone = status === 'DONE' ? 'green' : status === 'FAILED' ? 'orange' : status === 'RUNNING' ? 'sky' : 'gray'
      return core.badge(status, tone)
    }
    var newTask = function () {
      core.openForm({
        title: t('hub.en.new'),
        submitText: t('common.save'),
        fields: [
          { name: 'kind', label: t('hub.en.kind'), type: 'select', options: [['reply', t('hub.en.reply')], ['comment', t('hub.en.comment')], ['like', t('hub.en.like')], ['follow', t('hub.en.follow')], ['repost', t('hub.en.repost')]].map(function (item) { return { value: item[0], label: item[1] } }) },
          { name: 'platform', label: t('hub.en.colPlatform'), type: 'select', options: (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } }) },
          { name: 'accountId', label: t('hub.en.colAccount'), type: 'number' },
          { name: 'targetUrl', label: t('hub.en.target'), full: true, required: true },
          { name: 'content', label: t('hub.en.content'), type: 'textarea', full: true },
          core.modelField()
        ],
        onSubmit: function (values) {
          return core.api('hub/engagement/task/save', { kind: values.kind, platform: values.platform, accountId: Number(values.accountId) || 0, targetUrl: values.targetUrl, content: values.content, model: core.pickedModel(values) }).then(function () { reload() })
        }
      })
    }
    var runTask = function (task) {
      core.confirmDialog(t('hub.en.run'), t('hub.en.confirm', { platform: task.platform, kind: kindLabel(task.kind) })).then(function (yes) {
        if (!yes) return
        core.api('hub/engagement/task/run', { id: task.id, confirm: true }).then(function (result) {
          core.toast(result && result.ok ? t('common.saved') : ((result && result.preview) || '已提交，请查看浏览器窗口'), 'ok')
          reload()
        }).catch(function (error) { core.reportError(t('common.error'), error) })
      })
    }
    var tasks = (state.tasks || []).filter(function (row) {
      var platform = scope || state.platform
      return !platform || row.platform === platform
    })
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.en.title')),
        h('div', { class: 'spacer' }),
        (function () {
          var platformFilter = core.singleSelect([{ value: '', label: '全部平台' }].concat((hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })), scope || state.platform || '', function (value) { state.platform = value; core.render() })
          platformFilter.setAttribute('aria-label', t('hub.dm.allPlatforms'))
          return platformFilter
        })(),
        (function () {
          var statusFilter = core.singleSelect([{ value: '', label: '全部状态' }, { value: 'PENDING', label: '待执行' }, { value: 'RUNNING', label: '执行中' }, { value: 'DONE', label: '已完成' }, { value: 'FAILED', label: '失败' }], state.status, function (value) { state.status = value; reload() })
          statusFilter.setAttribute('aria-label', t('hub.dm.allStatuses'))
          return statusFilter
        })(),
        h('button', { class: 'btn primary', onclick: newTask }, t('hub.en.new'))),
      h('section', { class: 'panel', style: 'margin:10px 0' },
        h('h4', { style: 'margin:0 0 6px' }, t('hub.en.aiReply')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' }, h('label', { 'for': 'engagement-ai-comment' }, t('hub.en.commentText')), h('textarea', { id: 'engagement-ai-comment', rows: 2, 'aria-label': t('hub.en.commentText'), value: state.aiInput.commentText, oninput: function (event) { state.aiInput.commentText = event.target.value } })),
          h('div', { class: 'field' }, h('label', { 'for': 'engagement-ai-title' }, t('hub.en.workTitle')), h('input', { id: 'engagement-ai-title', type: 'text', 'aria-label': t('hub.en.workTitle'), value: state.aiInput.workTitle, onchange: function (event) { state.aiInput.workTitle = event.target.value } }))),
        h('div', { class: 'toolbar' },
          (function () {
            var modelSelect = core.inlineModelSelect()
            if (modelSelect && typeof modelSelect.setAttribute === 'function') modelSelect.setAttribute('aria-label', t('hub.en.model'))
            return modelSelect
          })(),
          h('button', { class: 'btn small', onclick: function () {
            if (!state.aiInput.commentText.trim()) { core.toast(t('modal.required'), 'error'); return }
            core.api('hub/engagement/ai-reply', { commentText: state.aiInput.commentText, workTitle: state.aiInput.workTitle, model: core.S.aiModel }).then(function (result) {
              state.aiSuggestion = result.reply
              core.render()
            }).catch(function (error) { core.reportError(t('common.error'), error) })
          } }, t('hub.en.suggest'))),
        state.aiSuggestion ? h('div', { class: 'notice', style: 'margin-top:6px' },
          h('div', null, state.aiSuggestion),
          h('button', { class: 'btn small', style: 'margin-top:6px', onclick: function () { state.aiInput.commentText = state.aiSuggestion; core.render() } }, t('hub.en.use'))) : null),
      tasks.length ? core.table([
        { title: t('hub.en.colKind'), render: function (row) { return kindLabel(row.kind) } },
        { title: t('hub.en.colPlatform'), render: function (row) { return (hub.platform(row.platform) || {}).label || row.platform } },
        { title: t('hub.en.colAccount'), render: function (row) { return '#' + row.accountId } },
        { title: t('hub.en.colTarget'), render: function (row) { return h('a', { href: core.safeHref(row.targetUrl), target: '_blank', rel: 'noreferrer' }, (row.targetUrl || '').slice(0, 40)) } },
        { title: t('hub.en.colContent'), render: function (row) { return (row.content || '').slice(0, 50) } },
        { title: t('hub.en.colStatus'), render: function (row) { return statusBadge(row.status) } },
        { title: t('hub.en.colTime'), render: function (row) { return (row.createdAt || '').slice(0, 16).replace('T', ' ') } },
        { title: t('hub.en.colOps'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { runTask(row) } }, t('hub.en.run')),
            h('button', { class: 'btn small', onclick: function () {
              // 预览：不带 confirm 调用，只显示后端返回的将执行动作。
              core.api('hub/engagement/task/run', { id: row.id }).then(function (result) {
                core.toast((result && (result.preview || result.hint)) || '将打开内置浏览器执行该动作', 'ok')
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.en.preview')))
        } }
      ], tasks) : h('div', { class: 'notice' }, t('hub.en.empty'))
    )
  })
})(window)
