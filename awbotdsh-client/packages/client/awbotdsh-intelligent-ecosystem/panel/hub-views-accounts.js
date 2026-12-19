/**
 * 新媒体矩阵运营 · 账号矩阵 视图。
 *
 * 复刻 CreatorHub 的 account-matrix：快速接入、健康快筛、搜索筛选、三种视图
 * （矩阵分组 / 高密表格 / 浏览器墙）、批量运维、归类与角色设置、新建矩阵组。
 * 登录复用内置 Chromium：打开平台登录页，扫码后登录态由浏览器 profile 保留。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.acc.quickAdd'] = { zh: '快速接入新账号', en: 'Add a new account' }
  hub.text['hub.acc.connect'] = { zh: '扫码 / 网页登录', en: 'QR / web login' }
  hub.text['hub.acc.creatorLogin'] = { zh: '创作者中心登录', en: 'Creator center login' }
  hub.text['hub.acc.cookieImport'] = { zh: 'Cookie / Token 导入', en: 'Import Cookie / Token' }
  hub.text['hub.acc.reloginAll'] = { zh: '逐个补登 {count} 个账号', en: 'Re-login {count} accounts' }
  hub.text['hub.acc.newGroup'] = { zh: '新建矩阵组', en: 'New matrix group' }
  hub.text['hub.acc.health.all'] = { zh: '全部账号', en: 'All accounts' }
  hub.text['hub.acc.health.pending'] = { zh: '待登录 / 授权', en: 'Pending login' }
  hub.text['hub.acc.health.proxyError'] = { zh: '代理故障', en: 'Proxy error' }
  hub.text['hub.acc.health.shared'] = { zh: '共用代理提醒', en: 'Shared proxy' }
  hub.text['hub.acc.health.direct'] = { zh: '直连风险提醒', en: 'Direct risk' }
  hub.text['hub.acc.health.risk'] = { zh: '风控冷却', en: 'Risk cooldown' }
  hub.text['hub.acc.health.unread'] = { zh: '有未读私信', en: 'Unread DMs' }
  hub.text['hub.acc.health.healthy'] = { zh: '健康可用', en: 'Healthy' }
  hub.text['hub.acc.status.ACTIVE'] = { zh: '健康正常', en: 'Healthy' }
  hub.text['hub.acc.status.EXPIRED'] = { zh: '登录失效', en: 'Login expired' }
  hub.text['hub.acc.status.RISK'] = { zh: '风控/冷却', en: 'Risk / cooldown' }
  hub.text['hub.acc.status.LOGGED_OUT'] = { zh: '未登录', en: 'Logged out' }
  hub.text['hub.acc.sharedProxy'] = { zh: '共用代理提醒', en: 'Shared proxy' }
  hub.text['hub.acc.direct'] = { zh: '本机直连提醒', en: 'Direct connection' }
  hub.text['hub.acc.search'] = { zh: '搜备注名 / 昵称 / 平台号 / 分组 / 标签 / 出口 IP…', en: 'Search name / handle / group / tag / IP…' }
  hub.text['hub.acc.allPlatforms'] = { zh: '全部平台', en: 'All platforms' }
  hub.text['hub.acc.allGroups'] = { zh: '全部矩阵组', en: 'All groups' }
  hub.text['hub.acc.ungrouped'] = { zh: '未分组账号', en: 'Ungrouped' }
  hub.text['hub.acc.allRoles'] = { zh: '全部角色', en: 'All roles' }
  hub.text['hub.acc.viewGroups'] = { zh: '矩阵分组', en: 'Groups' }
  hub.text['hub.acc.viewTable'] = { zh: '高密表格', en: 'Table' }
  hub.text['hub.acc.viewWall'] = { zh: '浏览器墙', en: 'Browser wall' }
  hub.text['hub.acc.selected'] = { zh: '已勾选 {count} 个账号', en: '{count} selected' }
  hub.text['hub.acc.selectAll'] = { zh: '全选筛选结果 ({count})', en: 'Select all ({count})' }
  hub.text['hub.acc.clearSel'] = { zh: '清空选择', en: 'Clear' }
  hub.text['hub.acc.setGroup'] = { zh: '设矩阵组', en: 'Set group' }
  hub.text['hub.acc.setRole'] = { zh: '设职能角色', en: 'Set role' }
  hub.text['hub.acc.tag'] = { zh: '打标签', en: 'Tag' }
  hub.text['hub.acc.autoProxy'] = { zh: '自动配代理', en: 'Auto proxy' }
  hub.text['hub.acc.clearProxy'] = { zh: '清除代理(直连)', en: 'Clear proxy' }
  hub.text['hub.acc.switchKernel'] = { zh: '切内核', en: 'Switch kernel' }
  hub.text['hub.acc.testProxy'] = { zh: '批量测代理', en: 'Test proxies' }
  hub.text['hub.acc.refreshProfile'] = { zh: '批量刷资料', en: 'Refresh profiles' }
  hub.text['hub.acc.toMass'] = { zh: '去多号群发', en: 'Mass publish' }
  hub.text['hub.acc.batchDelete'] = { zh: '批量删除', en: 'Delete' }
  hub.text['hub.acc.empty'] = { zh: '尚未接入任何平台账号', en: 'No platform account yet' }
  hub.text['hub.acc.emptyFilter'] = { zh: '没有符合当前筛选条件的账号，可点击上方「全部账号」重置筛选。', en: 'No account matches the filter; click "All accounts" to reset.' }
  hub.text['hub.acc.loginHint'] = { zh: '已在内置浏览器打开登录页，请在窗口里完成扫码登录；登录态会自动保留。', en: 'Login page opened in the built-in browser; finish the QR login there and the session is kept.' }
  hub.text['hub.acc.groupCount'] = { zh: '{count} 个账号', en: '{count} accounts' }
  hub.text['hub.acc.groupHealth'] = { zh: '{healthy}/{total} 健康 · 共 {fans} 粉丝', en: '{healthy}/{total} healthy · {fans} fans' }
  hub.text['hub.acc.selectGroup'] = { zh: '全选本组', en: 'Select group' }
  hub.text['hub.acc.unselectGroup'] = { zh: '取消本组', en: 'Unselect' }
  hub.text['hub.acc.groupMass'] = { zh: '本组群发', en: 'Group publish' }
  hub.text['hub.acc.settings'] = { zh: '设置', en: 'Settings' }
  hub.text['hub.acc.metaTitle'] = { zh: '账号矩阵归类与角色设置', en: 'Account group and role' }
  hub.text['hub.acc.alias'] = { zh: '内部备注别名', en: 'Internal alias' }
  hub.text['hub.acc.belongGroup'] = { zh: '所属跨平台矩阵组', en: 'Matrix group' }
  hub.text['hub.acc.role'] = { zh: '账号职能角色', en: 'Account role' }
  hub.text['hub.acc.tags'] = { zh: '多维标签', en: 'Tags' }
  hub.text['hub.acc.pinned'] = { zh: '置顶此账号', en: 'Pin this account' }
  hub.text['hub.acc.groupTitle'] = { zh: '新建跨平台矩阵分组', en: 'New matrix group' }
  hub.text['hub.acc.groupName'] = { zh: '分组名称', en: 'Group name' }
  hub.text['hub.acc.groupColor'] = { zh: '视觉色标', en: 'Color' }
  hub.text['hub.acc.groupRegion'] = { zh: '期望代理地区代码', en: 'Proxy region code' }
  hub.text['hub.acc.groupNote'] = { zh: '运营备注 / 人设说明', en: 'Note / persona' }
  hub.text['hub.acc.douyinCli'] = { zh: '抖音官方 CLI', en: 'Douyin official CLI' }
  hub.text['hub.acc.douyinCliInstalled'] = { zh: '已安装 {version} · {login}', en: 'Installed {version} · {login}' }
  hub.text['hub.acc.douyinCliMissing'] = { zh: '未安装：安装包内置时点「安装内置 CLI」，否则按官方指南安装。', en: 'Not installed: install the bundled CLI or follow the official guide.' }
  hub.text['hub.acc.douyinCliLogin'] = { zh: '扫码授权', en: 'Authorize' }
  hub.text['hub.acc.douyinCliLoggedIn'] = { zh: '已授权', en: 'Authorized' }
  hub.text['hub.acc.douyinCliLoggedOut'] = { zh: '未授权', en: 'Not authorized' }
  hub.text['hub.acc.douyinInstall'] = { zh: '安装内置 CLI', en: 'Install bundled CLI' }
  hub.text['hub.acc.douyinUpgrade'] = { zh: '有新版本 {version}', en: 'Update {version} available' }
  hub.text['hub.acc.douyinStatus'] = { zh: '授权状态', en: 'Authorization' }
  hub.text['hub.acc.douyinNotInstalled'] = { zh: '未安装', en: 'Not installed' }
  hub.text['hub.acc.douyinExpires'] = { zh: '有效期至 {at}', en: 'Expires {at}' }
  hub.text['hub.acc.douyinQr'] = { zh: '二维码文件：{path}', en: 'QR file: {path}' }
  hub.text['hub.acc.douyinQrMissing'] = { zh: '未返回二维码路径', en: 'No QR path returned' }
  hub.text['hub.acc.douyinVerify'] = { zh: '验证链接', en: 'Verification link' }
  hub.text['hub.acc.douyinRetry'] = { zh: '重试', en: 'Retry' }
  hub.text['hub.acc.douyinPolling'] = { zh: '等待扫码授权中…（{seconds}s 后超时）', en: 'Waiting for QR authorization… ({seconds}s left)' }
  hub.text['hub.acc.douyinTimeout'] = { zh: '扫码授权超时（60 秒），请重试', en: 'Authorization timed out after 60s; retry' }
  hub.text['hub.acc.douyinAuthorized'] = { zh: '授权成功', en: 'Authorized' }
  hub.text['hub.acc.douyinLogout'] = { zh: '退出授权', en: 'Sign out' }
  hub.text['hub.acc.douyinRefresh'] = { zh: '刷新状态', en: 'Refresh status' }
  hub.text['hub.acc.syncWorks'] = { zh: '同步作品', en: 'Sync works' }
  hub.text['hub.acc.syncAll'] = { zh: '批量同步作品 ({count})', en: 'Sync works ({count})' }
  hub.text['hub.acc.syncDone'] = { zh: '同步完成：成功 {ok}，失败 {fail}', en: 'Sync done: {ok} ok, {fail} failed' }

  function viewState (S) {
    if (!S.hubAccounts) {
      S.hubAccounts = {
        data: null, loading: false, error: '', view: 'groups', health: 'all', keyword: '', platform: '', group: '', role: '',
        sort: 'pinned', selected: {},
      }
    }
    return S.hubAccounts
  }

  function filtered (state) {
    var rows = (state.data && state.data.accounts) || []
    var keyword = state.keyword.toLowerCase()
    return rows.filter(function (row) {
      if (state.platform && row.platform !== state.platform) return false
      if (state.group && (row.group || '') !== state.group) return false
      if (state.role && row.role !== state.role) return false
      if (state.health === 'pending' && row.status !== 'EXPIRED' && row.status !== 'LOGGED_OUT') return false
      if (state.health === 'risk' && row.status !== 'RISK') return false
      if (state.health === 'direct' && !row.direct) return false
      if (state.health === 'shared' && !row.sharedProxy) return false
      if (state.health === 'unread' && !row.unreadDm) return false
      if (state.health === 'healthy' && row.status !== 'ACTIVE') return false
      if (keyword && [row.name, row.handle, row.group, row.proxy, (row.tags || []).join(' ')].join(' ').toLowerCase().indexOf(keyword) < 0) return false
      return true
    }).sort(function (left, right) {
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
      if (state.sort === 'followers') return right.followers - left.followers
      if (state.sort === 'unread') return right.unreadDm - left.unreadDm
      return right.id - left.id
    })
  }

  hub.register('accounts', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = viewState(core.S)
    if (!state.data) {
      if (!state.loading) {
        state.loading = true
        core.api('hub/accounts').then(function (data) {
          state.data = data
        }).catch(function (error) {
          state.error = error.message || String(error)
          state.data = { accounts: [], groups: [], roles: [], platforms: {}, health: {} }
        }).then(function () {
          state.loading = false
          core.render()
        })
      }
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = state.data
    var rows = filtered(state)
    var selectedIds = Object.keys(state.selected).filter(function (id) { return state.selected[id] }).map(Number)
    var platforms = data.platforms || {}
    var platformKeys = Object.keys(platforms)
    var currentPlatform = state.platform || platformKeys[0] || ''
    var reload = function () {
      state.data = null
      core.render()
    }
    var batch = function (action, value) {
      if (!selectedIds.length) { core.toast(t('modal.required'), 'error'); return }
      core.api('hub/accounts/batch', { action: action, ids: selectedIds, value: value || '' }).then(function () {
        state.selected = {}
        core.toast(t('common.saved'), 'ok')
        reload()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var login = function () {
      core.api('hub/accounts/login', { platform: currentPlatform }).then(function (result) {
        core.toast(t('hub.acc.loginHint'), 'ok')
        if (result && result.detail) core.S.hubLoginDetail = result.detail
        core.render()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    // 扫码授权：发起后每 3 秒轮询一次，成功或 60 秒超时即停止。
    var loginState = function () {
      if (!core.S.hubDouyinLogin) {
        core.S.hubDouyinLogin = { busy: false, qrPath: '', verificationUrl: '', deadline: 0, polling: false, result: '', timer: 0 }
      }
      return core.S.hubDouyinLogin
    }
    var stopDouyinPoll = function (session) {
      if (session.timer) { clearTimeout(session.timer); session.timer = 0 }
      session.polling = false
    }
    var pollDouyin = function () {
      var session = loginState()
      if (!session.polling) return
      if (Date.now() >= session.deadline) {
        stopDouyinPoll(session)
        session.result = 'timeout'
        core.toast(t('hub.acc.douyinTimeout'), 'error')
        core.render()
        return
      }
      core.api('hub/douyin/login/complete', { accountId: 0 }).then(function (result) {
        if (!session.polling) return
        if (result && result.ok) {
          stopDouyinPoll(session)
          session.result = 'ok'
          core.S.hubDouyinStatus = undefined
          core.toast(t('hub.acc.douyinAuthorized'), 'ok')
          core.render()
          return
        }
        session.timer = setTimeout(pollDouyin, Math.max(1, Number(result && result.retryAfterSeconds) || 3) * 1000)
        core.render()
      }).catch(function (error) {
        stopDouyinPoll(session)
        session.result = 'error'
        core.reportError(t('common.error'), error)
        core.render()
      })
    }
    var beginDouyinLogin = function () {
      var session = loginState()
      stopDouyinPoll(session)
      session.busy = true
      session.result = ''
      session.qrPath = ''
      session.verificationUrl = ''
      core.render()
      core.api('hub/douyin/login/begin', { accountId: 0 }).then(function (result) {
        session.busy = false
        session.qrPath = (result && result.qrPath) || ''
        session.verificationUrl = (result && result.verificationUrl) || ''
        session.deadline = Date.now() + 60000
        session.polling = true
        core.render()
        session.timer = setTimeout(pollDouyin, Math.max(1, Number(result && result.retryAfterSeconds) || 3) * 1000)
      }).catch(function (error) {
        session.busy = false
        core.reportError(t('common.error'), error)
        core.render()
      })
    }
    // 同步作品：按账号逐个调用，结束后汇总成功 / 失败数。
    if (!state.syncBusy) state.syncBusy = {}
    var syncBusy = state.syncBusy
    var syncWorks = function (ids) {
      if (!ids.length) return
      ids.forEach(function (id) { syncBusy[id] = true })
      core.render()
      var ok = 0
      var fail = 0
      var next = function (index) {
        if (index >= ids.length) {
          core.toast(t('hub.acc.syncDone', { ok: ok, fail: fail }), fail ? 'error' : 'ok')
          reload()
          return
        }
        var id = ids[index]
        core.api('hub/accounts/sync-works', { id: id }).then(function () {
          ok += 1
        }).catch(function () {
          fail += 1
        }).then(function () {
          delete syncBusy[id]
          core.render()
          next(index + 1)
        })
      }
      next(0)
    }
    var openMeta = function (row) {
      core.openForm({
        title: t('hub.acc.metaTitle'),
        submitText: t('common.save'),
        fields: [
          { name: 'name', label: t('hub.acc.alias'), value: row.name },
          { name: 'group', label: t('hub.acc.belongGroup'), value: row.group },
          { name: 'role', label: t('hub.acc.role'), type: 'select', value: row.role, options: (data.roles || []).map(function (item) { return { value: item.value, label: item.label } }) },
          { name: 'tags', label: t('hub.acc.tags'), value: (row.tags || []).join(',') },
          { name: 'pinned', label: t('hub.acc.pinned'), type: 'checkbox', value: Boolean(row.pinned) }
        ],
        onSubmit: function (values) {
          return core.api('hub/accounts/meta', { id: row.id, name: values.name, group: values.group, role: values.role, tags: String(values.tags || '').split(/[,，\s]+/).filter(Boolean), pinned: Boolean(values.pinned) }).then(function () {
            core.toast(t('common.saved'), 'ok')
            reload()
          })
        }
      })
    }
    var openGroup = function () {
      core.openForm({
        title: t('hub.acc.groupTitle'),
        submitText: t('common.save'),
        fields: [
          { name: 'name', label: t('hub.acc.groupName'), required: true },
          { name: 'color', label: t('hub.acc.groupColor') },
          { name: 'region', label: t('hub.acc.groupRegion') },
          { name: 'note', label: t('hub.acc.groupNote'), type: 'textarea', full: true }
        ],
        onSubmit: function (values) {
          return core.api('hub/accounts/batch', { action: 'group', ids: [], value: values.name }).then(function () {
            core.toast(t('common.saved'), 'ok')
            reload()
          })
        }
      })
    }
    var healthPills = [
      ['all', t('hub.acc.health.all')], ['pending', t('hub.acc.health.pending')], ['proxyError', t('hub.acc.health.proxyError')],
      ['shared', t('hub.acc.health.shared')], ['direct', t('hub.acc.health.direct')], ['risk', t('hub.acc.health.risk')],
      ['unread', t('hub.acc.health.unread')], ['healthy', t('hub.acc.health.healthy')]
    ]
    var statusBadge = function (row) {
      return core.badge(t('hub.acc.status.' + row.status) || row.status, row.status === 'ACTIVE' ? 'green' : row.status === 'RISK' ? 'orange' : 'gray')
    }
    var accountCard = function (row) {
      return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(state.selected[row.id]), onchange: function () { state.selected[row.id] = !state.selected[row.id]; core.render() } }),
          h('strong', null, row.name), h('span', { class: 'muted' }, ' · ' + (platforms[row.platform] ? platforms[row.platform].name : row.platform))),
        h('div', { class: 'toolbar', style: 'margin:6px 0 0;flex-wrap:wrap' },
          statusBadge(row),
          h('span', { class: 'pill' }, '粉丝 ' + row.followers),
          h('span', { class: 'pill' }, '作品 ' + (row.works || 0)),
          row.unreadDm ? h('span', { class: 'pill' }, row.unreadDm + ' 未读') : null,
          row.group ? h('span', { class: 'pill' }, row.group) : null,
          row.proxy ? h('span', { class: 'pill' }, '代理 ' + row.proxy) : h('span', { class: 'pill' }, '⚠️ ' + t('hub.acc.direct')),
          row.sharedProxy ? h('span', { class: 'pill' }, '⚠️ ' + t('hub.acc.sharedProxy')) : null),
        h('div', { class: 'toolbar', style: 'margin-top:6px' },
          h('button', { class: 'btn small', onclick: function () { openMeta(row) } }, t('hub.acc.setGroup')),
          h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'hub'; core.render() } }, '数据/私信'),
          h('button', { class: 'btn small', onclick: login }, '打开登录'),
          h('button', { class: 'btn small', disabled: Boolean(syncBusy[row.id]), onclick: function () { syncWorks([row.id]) } }, syncBusy[row.id] ? t('common.loading') : t('hub.acc.syncWorks'))))
    }
    var body
    if (!rows.length) {
      body = h('div', { class: 'notice' }, data.accounts.length ? t('hub.acc.emptyFilter') : t('hub.acc.empty'))
    } else if (state.view === 'table') {
      body = core.table([
        { title: '平台 / 账号身份', render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, (platforms[row.platform] ? platforms[row.platform].name : row.platform) + (row.handle ? ' · ' + row.handle : ''))) } },
        { title: '矩阵分组 / 角色', render: function (row) { return (row.group || '未分组') + ' · ' + ((data.roles || []).find(function (item) { return item.value === row.role }) || {}).label } },
        { title: '健康与风控状态', render: function (row) { return statusBadge(row) } },
        { title: '代理与网络环境', render: function (row) { return row.proxy || '⚠️ ' + t('hub.acc.direct') } },
        { title: '粉丝 / 负载 / 私信', render: function (row) { return row.followers + ' / ' + (row.works || 0) + ' / ' + row.unreadDm } },
        { title: '快捷运维', render: function (row) { return h('div', { class: 'toolbar', style: 'margin:0' }, h('button', { class: 'btn small', onclick: function () { openMeta(row) } }, t('hub.acc.settings')), h('button', { class: 'btn small', onclick: login }, '登录'), h('button', { class: 'btn small', disabled: Boolean(syncBusy[row.id]), onclick: function () { syncWorks([row.id]) } }, syncBusy[row.id] ? t('common.loading') : t('hub.acc.syncWorks'))) } }
      ], rows)
    } else if (state.view === 'wall') {
      body = h('div', { class: 'grid' }, rows.map(function (row) {
        return h('article', { class: 'panel', style: 'min-height:120px' },
          h('strong', null, row.name),
          h('div', { class: 'muted' }, platforms[row.platform] ? platforms[row.platform].name : row.platform),
          h('div', null, statusBadge(row), row.proxy ? h('span', { class: 'pill' }, '代理') : h('span', { class: 'pill' }, '直连')))
      }))
    } else {
      var groups = {}
      for (var index = 0; index < rows.length; index += 1) {
        var key = rows[index].group || t('hub.acc.ungrouped')
        ;(groups[key] = groups[key] || []).push(rows[index])
      }
      body = h('div', null, Object.keys(groups).map(function (name) {
        var members = groups[name]
        var healthy = members.filter(function (row) { return row.status === 'ACTIVE' }).length
        var fans = members.reduce(function (sum, row) { return sum + row.followers }, 0)
        return h('section', { class: 'card-group', style: 'margin-bottom:12px' },
          h('div', { class: 'toolbar' },
            h('strong', null, name + ' · ' + t('hub.acc.groupCount', { count: members.length })),
            h('span', { class: 'muted' }, t('hub.acc.groupHealth', { healthy: healthy, total: members.length, fans: fans })),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () { members.forEach(function (row) { state.selected[row.id] = true }); core.render() } }, t('hub.acc.selectGroup')),
            h('button', { class: 'btn small', onclick: function () { members.forEach(function (row) { state.selected[row.id] = false }); core.render() } }, t('hub.acc.unselectGroup')),
            h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'publish'; core.render() } }, t('hub.acc.groupMass'))),
          members.map(accountCard))
      }))
    }
    var health = data.health || {}
    // 抖音官方 CLI：授权状态 + 安装内置 CLI + 扫码授权（二维码 / 验证链接 / 轮询）。
    var douyinStatus = core.S.hubDouyinStatus
    var loadDouyinStatus = function () {
      core.S.hubDouyinStatus = undefined
      core.render()
    }
    if (douyinStatus === undefined) {
      core.S.hubDouyinStatus = null
      core.api('hub/douyin/status?accountId=0').then(function (status) {
        core.S.hubDouyinStatus = status
        core.render()
      }).catch(function () {
        core.S.hubDouyinStatus = { installed: false }
        core.render()
      })
      douyinStatus = null
    }
    var loginSession = loginState()
    var douyinStatusLine = function (status) {
      if (!status) return h('span', { class: 'muted' }, t('common.loading'))
      if (!status.installed) return h('span', null, core.badge(t('hub.acc.douyinNotInstalled'), 'gray'))
      if (!status.loggedIn) return h('span', null, core.badge(t('hub.acc.douyinCliLoggedOut'), 'orange'))
      return h('span', null,
        core.badge(t('hub.acc.douyinCliLoggedIn'), 'green'),
        status.expiresAt ? h('span', { class: 'muted', style: 'margin-left:6px' }, t('hub.acc.douyinExpires', { at: String(status.expiresAt).slice(0, 19).replace('T', ' ') })) : null)
    }
    var qrView = function (path) {
      if (!path) return h('div', { class: 'muted' }, t('hub.acc.douyinQrMissing'))
      var img = h('img', { src: path, alt: 'QR', style: 'width:180px;height:180px;display:block;border:1px solid var(--line,#ddd);image-rendering:pixelated' })
      var fallback = h('div', { class: 'muted', style: 'display:none;word-break:break-all' }, t('hub.acc.douyinQr', { path: path }))
      img.addEventListener('error', function () {
        img.style.display = 'none'
        fallback.style.display = ''
      })
      return h('div', null, img, fallback)
    }
    var retryable = loginSession.result === 'timeout' || loginSession.result === 'error'
    var douyinPanel = currentPlatform === 'douyin' || !state.platform
      ? h('div', { class: 'notice', style: 'margin:8px 0' },
        h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
          h('strong', null, t('hub.acc.douyinCli')),
          douyinStatusLine(douyinStatus),
          douyinStatus && douyinStatus.installed && douyinStatus.version ? h('span', { class: 'muted' }, 'v' + douyinStatus.version) : null,
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: loadDouyinStatus }, t('hub.acc.douyinRefresh')),
          douyinStatus && !douyinStatus.installed
            ? h('button', { class: 'btn small primary', onclick: function () {
              core.api('hub/douyin/install', {}).then(function () {
                core.toast(t('common.saved'), 'ok')
                loadDouyinStatus()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.acc.douyinInstall'))
            : null,
          h('button', { class: 'btn small' + (retryable ? '' : ' primary'), disabled: loginSession.busy || loginSession.polling, onclick: beginDouyinLogin },
            loginSession.busy ? t('common.loading') : (retryable ? t('hub.acc.douyinRetry') : t('hub.acc.douyinCliLogin'))),
          douyinStatus && douyinStatus.loggedIn
            ? h('button', { class: 'btn small', onclick: function () {
              core.api('hub/douyin/logout', { accountId: 0 }).then(function () { loadDouyinStatus() }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.acc.douyinLogout'))
            : null,
          douyinStatus && douyinStatus.guide ? h('a', { class: 'btn small', href: douyinStatus.guide, target: '_blank', rel: 'noreferrer' }, '官方指南') : null),
        douyinStatus && !douyinStatus.installed ? h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.acc.douyinCliMissing')) : null,
        loginSession.qrPath || loginSession.verificationUrl || loginSession.polling
          ? h('div', { class: 'toolbar', style: 'margin-top:8px;align-items:flex-start;gap:12px' },
            qrView(loginSession.qrPath),
            h('div', null,
              loginSession.verificationUrl
                ? h('div', null, t('hub.acc.douyinVerify') + '：', h('a', { href: loginSession.verificationUrl, target: '_blank', rel: 'noreferrer', style: 'word-break:break-all' }, loginSession.verificationUrl))
                : null,
              loginSession.polling
                ? h('div', { class: 'muted', style: 'margin-top:4px' }, t('hub.acc.douyinPolling', { seconds: Math.max(0, Math.ceil((loginSession.deadline - Date.now()) / 1000)) }))
                : null))
          : null,
        douyinStatus && douyinStatus.error ? h('div', { class: 'muted', style: 'margin-top:6px' }, douyinStatus.error) : null)
      : null
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.acc.quickAdd')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: login }, t('hub.acc.connect')),
        h('button', { class: 'btn', onclick: login }, t('hub.acc.creatorLogin')),
        h('button', { class: 'btn', onclick: function () { core.toast('请在浏览器导入 Cookie 后用「账号矩阵归类」补充账号信息', 'ok') } }, t('hub.acc.cookieImport')),
        h('button', { class: 'btn', onclick: openGroup }, t('hub.acc.newGroup')),
        rows.length ? h('button', { class: 'btn', onclick: function () { syncWorks(rows.map(function (row) { return row.id })) } }, t('hub.acc.syncAll', { count: rows.length })) : null),
      douyinPanel,
      h('div', { class: 'tabs', style: 'margin-top:8px' }, healthPills.map(function (item) {
        return h('button', { class: 'tab' + (state.health === item[0] ? ' active' : ''), onclick: function () { state.health = item[0]; core.render() } }, item[1] + (health[item[0]] !== undefined ? ' ' + health[item[0]] : ''))
      })),
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('hub.acc.search'), value: state.keyword, style: 'min-width:220px', onchange: function (event) { state.keyword = event.target.value.trim(); core.render() } }),
        core.singleSelect([{ value: '', label: t('hub.acc.allPlatforms') }].concat(Object.keys(platforms).map(function (key) { return { value: key, label: platforms[key].name } })), state.platform, function (value) { state.platform = value; core.render() }),
        core.singleSelect([{ value: '', label: t('hub.acc.allGroups') }].concat((data.groups || []).map(function (item) { return { value: item.name, label: item.name } })), state.group, function (value) { state.group = value; core.render() }),
        core.singleSelect([{ value: '', label: t('hub.acc.allRoles') }].concat((data.roles || []).map(function (item) { return { value: item.value, label: item.label } })), state.role, function (value) { state.role = value; core.render() })),
      h('div', { class: 'tabs' },
        h('button', { class: 'tab' + (state.view === 'groups' ? ' active' : ''), onclick: function () { state.view = 'groups'; core.render() } }, t('hub.acc.viewGroups')),
        h('button', { class: 'tab' + (state.view === 'table' ? ' active' : ''), onclick: function () { state.view = 'table'; core.render() } }, t('hub.acc.viewTable')),
        h('button', { class: 'tab' + (state.view === 'wall' ? ' active' : ''), onclick: function () { state.view = 'wall'; core.render() } }, t('hub.acc.viewWall') + ' (' + rows.length + ')')),
      selectedIds.length ? h('div', { class: 'notice', style: 'margin:8px 0' },
        h('div', { class: 'toolbar' },
          h('strong', null, t('hub.acc.selected', { count: selectedIds.length })),
          h('button', { class: 'btn small', onclick: function () { rows.forEach(function (row) { state.selected[row.id] = true }); core.render() } }, t('hub.acc.selectAll', { count: rows.length })),
          h('button', { class: 'btn small', onclick: function () { state.selected = {}; core.render() } }, t('hub.acc.clearSel')),
          h('button', { class: 'btn small', onclick: function () { batch('group', core.S.hubAccounts.group) } }, t('hub.acc.setGroup')),
          h('button', { class: 'btn small', onclick: function () { batch('role', 'MAIN') } }, t('hub.acc.setRole')),
          h('button', { class: 'btn small', onclick: function () { batch('proxy', '') } }, t('hub.acc.autoProxy')),
          h('button', { class: 'btn small', onclick: function () { batch('direct') } }, t('hub.acc.clearProxy')),
          h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'publish'; core.render() } }, t('hub.acc.toMass')),
          h('button', { class: 'btn small danger', onclick: function () { batch('delete') } }, t('hub.acc.batchDelete')))) : null,
      state.error ? h('div', { class: 'notice error' }, state.error) : null,
      core.S.hubLoginDetail ? h('div', { class: 'notice', style: 'margin:8px 0' }, core.S.hubLoginDetail) : null,
      h('div', { style: 'margin-top:10px' }, body))
  })

  // ---------------- 平台授权（凭证） ----------------
  hub.text['hub.cr.title'] = { zh: '平台授权', en: 'Platform authorization' }
  hub.text['hub.cr.hint'] = { zh: 'token 只保存到本机，不会显示在界面上。', en: 'Tokens are stored locally and never shown.' }
  hub.text['hub.cr.total'] = { zh: '凭证总数', en: 'Total' }
  hub.text['hub.cr.active'] = { zh: '有效', en: 'Active' }
  hub.text['hub.cr.expiring'] = { zh: '快过期', en: 'Expiring' }
  hub.text['hub.cr.expired'] = { zh: '已过期', en: 'Expired' }
  hub.text['hub.cr.revoked'] = { zh: '已吊销', en: 'Revoked' }
  hub.text['hub.cr.add'] = { zh: '新增授权', en: 'Add authorization' }
  hub.text['hub.cr.empty'] = { zh: '还没有授权任何平台：新增授权后，采集与发布才能使用对应账号。', en: 'No platform authorized yet.' }
  hub.text['hub.cr.colPlatform'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.cr.colAccount'] = { zh: '绑定账号', en: 'Account' }
  hub.text['hub.cr.colStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.cr.colExpire'] = { zh: '过期时间', en: 'Expires' }
  hub.text['hub.cr.colScope'] = { zh: '权限范围', en: 'Scope' }
  hub.text['hub.cr.colOps'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.cr.hasToken'] = { zh: '已配置', en: 'Configured' }
  hub.text['hub.cr.noToken'] = { zh: '未配置', en: 'Missing' }
  hub.text['hub.cr.refresh'] = { zh: '刷新', en: 'Refresh' }
  hub.text['hub.cr.invalid'] = { zh: '标记失效', en: 'Mark invalid' }
  hub.text['hub.cr.delete'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.cr.accessToken'] = { zh: 'access token', en: 'Access token' }
  hub.text['hub.cr.refreshToken'] = { zh: 'refresh token（可选）', en: 'Refresh token (optional)' }
  hub.text['hub.cr.expiresAt'] = { zh: '过期时间（如 2026-12-31T23:59:59Z）', en: 'Expires at' }
  hub.text['hub.cr.scope'] = { zh: '权限范围', en: 'Scope' }
  hub.text['hub.cr.accountId'] = { zh: '绑定账号 ID', en: 'Account ID' }
  hub.text['hub.cr.savedHint'] = { zh: 'token 已保存到本机；如需重新登录请打开平台授权页。', en: 'Token saved locally; re-login on the platform page if needed.' }

  hub.register('credentials', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubCredentials) S.hubCredentials = { data: null, platform: '', loading: false }
    var state = S.hubCredentials
    var reload = function () { state.data = null; core.render() }
    if (!state.data) {
      if (!state.loading) {
        state.loading = true
        core.api('hub/credentials?platform=' + encodeURIComponent(state.platform || '')).then(function (data) {
          state.data = data
        }).catch(function (error) {
          state.data = { items: [], health: { total: 0, active: 0, expiring: 0, expired: 0, revoked: 0 } }
          core.reportError(t('common.error'), error)
        }).then(function () { state.loading = false; core.render() })
      }
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = state.data
    var health = data.health || {}
    var statusBadge = function (status) {
      return core.badge(status, status === 'ACTIVE' ? 'green' : status === 'EXPIRED' ? 'orange' : 'gray')
    }
    var openAdd = function () {
      core.openForm({
        title: t('hub.cr.add'),
        notice: t('hub.cr.hint'),
        submitText: t('common.save'),
        fields: [
          { name: 'platform', label: t('hub.cr.colPlatform'), type: 'select', options: (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } }) },
          { name: 'accountId', label: t('hub.cr.accountId'), type: 'number' },
          { name: 'accessToken', label: hub.cr.accessToken, type: 'password', required: true, full: true },
          { name: 'refreshToken', label: hub.cr.refreshToken, type: 'password', full: true },
          { name: 'expiresAt', label: hub.cr.expiresAt, full: true },
          { name: 'scope', label: hub.cr.scope, full: true }
        ],
        onSubmit: function (values) {
          return core.api('hub/credentials/save', values).then(function () { core.toast(t('hub.cr.savedHint'), 'ok'); reload() })
        }
      })
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.cr.title')),
        h('div', { class: 'spacer' }),
        core.singleSelect([{ value: '', label: '全部平台' }].concat((hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })), state.platform, function (value) { state.platform = value; reload() }),
        h('button', { class: 'btn primary', onclick: openAdd }, t('hub.cr.add'))),
      h('div', { class: 'stat-grid', style: 'margin-top:8px' },
        core.statCard(t('hub.cr.total'), String(health.total || 0)),
        core.statCard(t('hub.cr.active'), String(health.active || 0)),
        core.statCard(t('hub.cr.expiring'), String(health.expiring || 0)),
        core.statCard(t('hub.cr.expired'), String(health.expired || 0)),
        core.statCard(t('hub.cr.revoked'), String(health.revoked || 0))),
      (data.items || []).length ? core.table([
        { title: t('hub.cr.colPlatform'), render: function (row) { return (hub.platform(row.platform) || {}).label || row.platform } },
        { title: t('hub.cr.colAccount'), render: function (row) { return '#' + row.accountId } },
        { title: t('hub.cr.colStatus'), render: function (row) { return statusBadge(row.status) } },
        { title: t('hub.cr.colExpire'), render: function (row) { return (row.expiresAt || '—').slice(0, 19).replace('T', ' ') } },
        { title: t('hub.cr.colScope'), render: function (row) { return (row.hasAccess ? t('hub.cr.hasToken') : t('hub.cr.noToken')) + (row.scope ? ' · ' + row.scope.slice(0, 30) : '') } },
        { title: t('hub.cr.colOps'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { core.api('hub/credentials/refresh', { id: row.id }).then(function (result) { core.toast(result.hint || t('common.saved'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.cr.refresh')),
            h('button', { class: 'btn small', onclick: function () { core.api('hub/credentials/mark-invalid', { id: row.id }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.cr.invalid')),
            h('button', { class: 'btn small danger', onclick: function () { core.confirmDialog(t('hub.cr.delete'), row.platform + ' #' + row.accountId).then(function (yes) { if (!yes) return; core.api('hub/credentials/delete', { id: row.id }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) }) } }, t('hub.cr.delete')))
        } }
      ], data.items) : h('div', { class: 'notice', style: 'margin-top:8px' }, t('hub.cr.empty')))
  })

  // ---------------- 技能库 ----------------
  hub.text['hub.sk.title'] = { zh: '技能库', en: 'Skill library' }
  hub.text['hub.sk.search'] = { zh: '搜索技能…', en: 'Search skills…' }
  hub.text['hub.sk.empty'] = { zh: '暂无可用技能', en: 'No skills available' }
  hub.text['hub.sk.generate'] = { zh: '生成提示词', en: 'Generate prompt' }
  hub.text['hub.sk.copy'] = { zh: '复制', en: 'Copy' }
  hub.text['hub.sk.result'] = { zh: '生成的提示词', en: 'Generated prompt' }

  hub.register('skills', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubSkills) S.hubSkills = { list: null, selected: '', detail: null, inputs: {}, output: '', keyword: '' }
    var state = S.hubSkills
    if (!state.list) {
      core.api('hub/hub-skills').then(function (data) {
        state.list = data.skills || []
        core.render()
      }).catch(function (error) {
        state.list = []
        core.reportError(t('common.error'), error)
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var keyword = state.keyword.toLowerCase()
    var skills = state.list.filter(function (item) { return !keyword || (item.name + item.description).toLowerCase().indexOf(keyword) >= 0 })
    var select = function (skill) {
      state.selected = skill.key
      state.inputs = {}
      state.output = ''
      core.api('hub/hub-skills/get?key=' + encodeURIComponent(skill.key)).then(function (detail) {
        state.detail = detail
        core.render()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var detail = state.detail && state.detail.key === state.selected ? state.detail : null
    return h('div', { style: 'display:flex;gap:16px;align-items:flex-start' },
      h('aside', { style: 'min-width:220px;flex:0 0 auto' },
        h('input', { type: 'search', placeholder: t('hub.sk.search'), value: state.keyword, style: 'width:100%;margin-bottom:8px', onchange: function (event) { state.keyword = event.target.value.trim(); core.render() } }),
        skills.length ? skills.map(function (skill) {
          return h('button', {
            class: 'btn' + (state.selected === skill.key ? ' primary' : ''),
            style: 'display:block;width:100%;text-align:left;margin:2px 0',
            onclick: function () { select(skill) }
          }, skill.name)
        }) : h('div', { class: 'muted' }, t('hub.sk.empty'))),
      h('div', { class: 'panel', style: 'flex:1;min-width:0' },
        detail ? h('div', null,
          h('h3', { style: 'margin:0 0 4px' }, detail.name),
          h('p', { class: 'muted', style: 'margin:0 0 10px' }, detail.description),
          h('div', { class: 'form-grid' }, (detail.inputs || []).map(function (input) {
            var missing = input.required && !String(state.inputs[input.name] || '').trim()
            return h('div', { class: 'field' },
              h('label', { style: missing && state.tried ? 'color:#c0392b' : '' }, input.label + (input.required ? ' *' : '')),
              h('input', {
                type: 'text',
                style: missing && state.tried ? 'border-color:#c0392b' : '',
                value: state.inputs[input.name] || '',
                onchange: function (event) { state.inputs[input.name] = event.target.value; core.render() }
              }))
          })),
          h('div', { class: 'toolbar', style: 'margin-top:8px' },
            h('button', { class: 'btn primary', onclick: function () {
              state.tried = true
              var missing = (detail.inputs || []).filter(function (input) { return input.required && !String(state.inputs[input.name] || '').trim() })
              if (missing.length) { core.toast('请先填写：' + missing.map(function (input) { return input.label }).join('、'), 'error'); core.render(); return }
              core.api('hub/hub-skills/prompt', { key: detail.key, inputs: state.inputs }).then(function (result) {
                state.output = result.prompt
                state.recent = [{ at: new Date().toISOString(), skill: detail.name, prompt: result.prompt }].concat(state.recent || []).slice(0, 5)
                core.render()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.sk.generate'))),
          state.output ? h('div', null,
            h('h4', { class: 'section-title' }, t('hub.sk.result')),
            h('pre', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:320px;overflow:auto' }, state.output),
            h('button', { class: 'btn small', onclick: function () { if (navigator.clipboard) navigator.clipboard.writeText(state.output).then(function () { core.toast(t('common.saved'), 'ok') }).catch(function () {}) } }, t('hub.sk.copy'))) : null,
          (state.recent || []).length ? h('div', null,
            h('h4', { class: 'section-title' }, '最近生成'),
            h('div', { class: 'tags' }, state.recent.map(function (row, index) {
              return h('button', {
                class: 'pill', title: row.prompt.slice(0, 120),
                onclick: function () { state.output = row.prompt; core.render() }
              }, (row.skill || '') + ' · ' + row.at.slice(11, 16))
            }))) : null,
          h('h4', { class: 'section-title' }, '技能说明'),
          h('pre', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:260px;overflow:auto' }, detail.body)) : h('div', { class: 'notice' }, t('hub.sk.empty')))
    )
  })
})(window)
