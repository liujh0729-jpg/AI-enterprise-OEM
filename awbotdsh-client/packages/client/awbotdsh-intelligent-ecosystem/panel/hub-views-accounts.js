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
  hub.text['hub.acc.batchDeleteTitle'] = { zh: '批量删除账号', en: 'Delete accounts' }
  hub.text['hub.acc.batchDeleteConfirm'] = { zh: '删除所选 {count} 个账号？会同时移除本地账号记录（凭据引用不会显示），此操作不可恢复。', en: 'Delete {count} selected accounts? Local account records are removed too (credential references are not shown). This cannot be undone.' }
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
  hub.text['hub.acc.douyinLogoutConfirm'] = { zh: '退出抖音官方 CLI 的授权？退出后扫码授权需要重新完成。', en: 'Sign out of the Douyin official CLI? You will need to scan the QR code again.' }
  hub.text['hub.acc.douyinRefresh'] = { zh: '刷新状态', en: 'Refresh status' }
  hub.text['hub.acc.syncWorks'] = { zh: '同步作品', en: 'Sync works' }
  hub.text['hub.acc.syncAll'] = { zh: '批量同步作品 ({count})', en: 'Sync works ({count})' }
  hub.text['hub.acc.syncDone'] = { zh: '同步完成：成功 {ok}，失败 {fail}', en: 'Sync done: {ok} ok, {fail} failed' }
  hub.text['hub.acc.connectTitle'] = { zh: '接入平台账号', en: 'Connect a platform account' }
  hub.text['hub.acc.connectNotice'] = { zh: '第 1 步：选择平台与打开方式 → 在内置浏览器里完成登录 → 第 2 步：回到这里点「我已登录，检测并建档」。', en: 'Step 1: pick the platform and how to open it → sign in inside the built-in browser → Step 2: come back and click "I signed in, detect and save".' }
  hub.text['hub.acc.connectPlatform'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.acc.connectEntry'] = { zh: '打开方式', en: 'Entry' }
  hub.text['hub.acc.entryLogin'] = { zh: '登录页 / 主页（扫码或网页登录）', en: 'Login page / home (QR or web sign-in)' }
  hub.text['hub.acc.entryStudio'] = { zh: '创作者中心（发布后台登录）', en: 'Creator studio (publishing backend)' }
  hub.text['hub.acc.openBrowser'] = { zh: '打开内置浏览器', en: 'Open built-in browser' }
  hub.text['hub.acc.guideTitle'] = { zh: '正在接入「{platform}」：请在内置浏览器完成登录，然后：', en: 'Connecting "{platform}": finish signing in inside the built-in browser, then:' }
  hub.text['hub.acc.detectBtn'] = { zh: '我已登录，检测并建档', en: 'I signed in — detect and save' }
  hub.text['hub.acc.manualBtn'] = { zh: '手动补充账号信息', en: 'Fill account info manually' }
  hub.text['hub.acc.guideCancel'] = { zh: '取消接入', en: 'Cancel' }
  hub.text['hub.acc.detecting'] = { zh: '正在读取当前页面识别账号…', en: 'Reading the current page to detect the account…' }
  hub.text['hub.acc.detectedSaved'] = { zh: '已识别并建档：{name}', en: 'Detected and saved: {name}' }
  hub.text['hub.acc.addTitle'] = { zh: '补充账号信息', en: 'Account information' }
  hub.text['hub.acc.addNotice'] = { zh: '账号归属哪个矩阵组、职能角色与标签可以之后在「账号矩阵归类」里再改。', en: 'Group, role and tags can be edited later under account group and role.' }
  hub.text['hub.acc.name'] = { zh: '账号昵称 / 备注', en: 'Display name / alias' }
  hub.text['hub.acc.handle'] = { zh: '平台号 / 主页 ID', en: 'Handle / profile ID' }
  hub.text['hub.acc.homeUrl'] = { zh: '主页链接（可选）', en: 'Profile URL (optional)' }
  hub.text['hub.acc.proxy'] = { zh: '代理（可选，例如 socks5://127.0.0.1:1080）', en: 'Proxy (optional)' }
  hub.text['hub.acc.tagsField'] = { zh: '标签（逗号分隔，可选）', en: 'Tags (comma separated, optional)' }
  hub.text['hub.acc.roleField'] = { zh: '职能角色', en: 'Role' }
  hub.text['hub.acc.groupField'] = { zh: '矩阵组（可选）', en: 'Matrix group (optional)' }
  hub.text['hub.acc.importTitle'] = { zh: 'Cookie / Token 导入', en: 'Import Cookie / Token' }
  hub.text['hub.acc.importNotice'] = { zh: '凭据只保存到宿主凭据服务，不写入本地状态库也不回显。适用于已登录浏览器里复制出来的 Cookie 或平台 Access Token；保存后账号标记为健康可用。', en: 'Credentials go to the host credential service only — never stored in the local state file nor echoed. Paste a Cookie or platform access token copied from a signed-in browser; the account is marked healthy after saving.' }
  hub.text['hub.acc.importKind'] = { zh: '凭据类型', en: 'Credential kind' }
  hub.text['hub.acc.importKindCookie'] = { zh: 'Cookie（整段 Cookie 字符串）', en: 'Cookie (full cookie string)' }
  hub.text['hub.acc.importKindToken'] = { zh: 'Access Token', en: 'Access token' }
  hub.text['hub.acc.importSecret'] = { zh: 'Cookie 或 Token 内容', en: 'Cookie or token value' }
  hub.text['hub.acc.importSecretHint'] = { zh: '粘贴后提交即可，内容不会再显示；要更新请重新导入或删除账号后重建。', en: 'Paste and submit; the value will not be shown again. Re-import to update.' }
  hub.text['hub.acc.import'] = { zh: '导入并建档', en: 'Import and save' }
  hub.text['hub.acc.imported'] = { zh: '账号已接入：{name}（凭据已保存到宿主凭据服务）', en: 'Account connected: {name} (credential saved to host credential service)' }
  hub.text['hub.acc.credCookie'] = { zh: 'Cookie 导入', en: 'Cookie' }
  hub.text['hub.acc.credToken'] = { zh: 'Token 导入', en: 'Token' }
  hub.text['hub.acc.credQr'] = { zh: '扫码登录', en: 'QR login' }
  hub.text['hub.acc.relogin'] = { zh: '重新登录', en: 'Re-login' }
  hub.text['hub.acc.groupSaved'] = { zh: '矩阵组已保存', en: 'Group saved' }
  hub.text['hub.acc.ariaSelectAccount'] = { zh: '选择账号', en: 'Select account' }

  hub.text['hub.acc.matrixTitle'] = { zh: '账号矩阵', en: 'Account matrix' }
  hub.text['hub.acc.groupStepTitle'] = { zh: '第 1 步：先新建矩阵组', en: 'Step 1: create a matrix group first' }
  hub.text['hub.acc.groupStepHint'] = { zh: '账号都归属到矩阵组。先建一个矩阵组（例如「华东矩阵」），再进到组里接入平台账号。', en: 'Accounts belong to matrix groups. Create one first (e.g. "East China"), then connect accounts inside it.' }
  hub.text['hub.acc.groupTabs'] = { zh: '矩阵组', en: 'Matrix groups' }
  hub.text['hub.acc.groupEmpty'] = { zh: '本组还没有账号：点「接入新账号」选择平台和绑定方式。', en: 'No account in this group yet: click "Add account" to pick a platform and binding method.' }
  hub.text['hub.acc.boundHint'] = { zh: '请先新建矩阵组，再在矩阵组里接入账号。', en: 'Create a matrix group first, then connect accounts inside it.' }
  hub.text['hub.acc.pickPlatformHint'] = { zh: '矩阵组：{group} · 先选择要绑定的平台，下一步再选择绑定方式。', en: 'Matrix group: {group} · pick the platform to bind, then choose a binding method.' }
  hub.text['hub.acc.bindTitle'] = { zh: '绑定「{platform}」账号', en: 'Bind "{platform}" account' }
  hub.text['hub.acc.bindHint'] = { zh: '矩阵组：{group} · 选择绑定方式。', en: 'Matrix group: {group} · choose a binding method.' }
  hub.text['hub.acc.methodLogin'] = { zh: '登录', en: 'Sign in' }
  hub.text['hub.acc.methodLoginDesc'] = { zh: '打开平台登录页，在内置浏览器里完成登录，登录态自动保留。', en: 'Open the platform login page in the built-in browser; the session is kept.' }
  hub.text['hub.acc.methodQr'] = { zh: '二维码扫码', en: 'QR code scan' }
  hub.text['hub.acc.methodQrDesc'] = { zh: '打开登录页用手机 App 扫码登录。', en: 'Open the login page and scan the QR code with the mobile app.' }
  hub.text['hub.acc.methodQrDouyinDesc'] = { zh: '使用抖音官方 CLI 扫码授权（抖音专用）。', en: 'Use the official Douyin CLI QR authorization (Douyin only).' }
  hub.text['hub.acc.methodCookie'] = { zh: 'Cookie / Token 导入', en: 'Cookie / Token import' }
  hub.text['hub.acc.methodCookieDesc'] = { zh: '从已登录浏览器复制 Cookie 或平台 Access Token，只保存到宿主凭据服务。', en: 'Paste a Cookie or access token copied from a signed-in browser; stored only in the host credential service.' }
  hub.text['hub.acc.back'] = { zh: '返回上一步', en: 'Back' }
  hub.text['hub.acc.useThis'] = { zh: '使用此方式', en: 'Use this' }
  hub.text['hub.acc.cliTitle'] = { zh: '抖音官方 CLI 扫码授权', en: 'Douyin official CLI QR authorization' }
  hub.text['hub.acc.cliBack'] = { zh: '返回绑定方式', en: 'Back to methods' }
  hub.text['hub.acc.cliDone'] = { zh: '抖音官方 CLI 已授权：请补充这个抖音账号的信息', en: "Douyin CLI authorized: fill in this account's info" }
  hub.text['hub.acc.reloginHint'] = { zh: '已在内置浏览器打开登录页，请在窗口里完成登录；登录态会自动保留。', en: 'Login page opened in the built-in browser; finish signing in there and the session is kept.' }
  function viewState (S) {
    if (!S.hubAccounts) {
      S.hubAccounts = {
        data: null, loading: false, error: '', view: 'groups', health: 'all', keyword: '', platform: '', role: '',
        sort: 'pinned', selected: {}, guide: null, detecting: false,
        activeGroup: null, wizard: null,
      }
    }
    if (S.hubAccounts.guide === undefined) S.hubAccounts.guide = null
    if (S.hubAccounts.detecting === undefined) S.hubAccounts.detecting = false
    if (S.hubAccounts.activeGroup === undefined) S.hubAccounts.activeGroup = null
    if (S.hubAccounts.wizard === undefined) S.hubAccounts.wizard = null
    return S.hubAccounts
  }

  /** 行筛选：只保留指定矩阵组（'' 表示未分组）里满足平台 / 健康 / 角色 / 关键词条件的账号。 */
  function filtered (state, groupName) {
    var rows = (state.data && state.data.accounts) || []
    var keyword = state.keyword.toLowerCase()
    return rows.filter(function (row) {
      if ((row.group || '') !== groupName) return false
      if (state.platform && row.platform !== state.platform) return false
      if (state.role && row.role !== state.role) return false
      if (state.health === 'pending' && row.status !== 'EXPIRED' && row.status !== 'LOGGED_OUT') return false
      if (state.health === 'risk' && row.status !== 'RISK') return false
      if (state.health === 'direct' && row.proxy) return false
      if (state.health === 'shared' && !row.sharedProxy) return false
      if (state.health === 'unread' && !row.unreadDm) return false
      if (state.health === 'healthy' && row.status !== 'ACTIVE') return false
      if (keyword && [row.name, row.handle, row.group, row.proxy, (row.tags || []).join(' ')].join(' ').toLowerCase().indexOf(keyword) < 0) return false
      return true
    }).sort(function (left, right) {
      if (Boolean(left.pinned) !== Boolean(right.pinned)) return left.pinned ? -1 : 1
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
    var accounts = data.accounts || []
    var platforms = data.platforms || {}
    var platformOptions = Object.keys(platforms).length
      ? Object.keys(platforms).map(function (key) { return { value: key, label: platforms[key].name || key } })
      : (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })
    var platformName = function (key) {
      if (platforms[key] && platforms[key].name) return platforms[key].name
      var item = hub.platform(key)
      return item ? item.label : key
    }
    var namedGroups = (data.groups || []).filter(function (item) { return item.name })
    var namedGroupNames = namedGroups.map(function (item) { return item.name })
    var ungroupedAccounts = accounts.filter(function (row) { return !row.group })
    var availableGroups = namedGroupNames.concat(ungroupedAccounts.length ? [''] : [])
    if (state.activeGroup === null || state.activeGroup === undefined || availableGroups.indexOf(state.activeGroup) < 0) {
      state.activeGroup = namedGroupNames.length ? namedGroupNames[0] : (ungroupedAccounts.length ? '' : null)
    }
    var activeGroup = state.activeGroup
    var roleOptions = (data.roles || []).map(function (item) { return { value: item.value, label: item.label } })
    var groupOptions = namedGroups.map(function (item) { return { value: item.name, label: item.name + (item.count ? ' (' + item.count + ')' : '') } })
    var reload = function () {
      state.data = null
      core.render()
    }
    var refreshGroup = function () {
      state.selected = {}
      state.wizard = null
      reload()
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
          return core.api('hub/accounts/group/save', { name: values.name, color: values.color, region: values.region, note: values.note }).then(function () {
            state.activeGroup = values.name
            state.wizard = null
            state.selected = {}
            core.toast(t('hub.acc.groupSaved'), 'ok')
            reload()
          })
        }
      })
    }

    // ---------- 第 1 步：矩阵组 ----------
    if (!availableGroups.length) {
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('hub.acc.matrixTitle')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: openGroup }, t('hub.acc.newGroup'))),
        h('div', { class: 'notice', style: 'margin-top:8px' },
          h('strong', null, t('hub.acc.groupStepTitle')),
          h('div', { class: 'muted', style: 'margin-top:4px' }, t('hub.acc.groupStepHint'))))
    }

    var groupAccounts = accounts.filter(function (row) { return (row.group || '') === activeGroup })
    var health = {
      all: groupAccounts.length,
      pending: groupAccounts.filter(function (row) { return row.status === 'EXPIRED' || row.status === 'LOGGED_OUT' }).length,
      proxyError: groupAccounts.filter(function (row) { return row.status === 'RISK' && /代理/.test(row.proxy) }).length,
      shared: groupAccounts.filter(function (row) { return row.proxy && groupAccounts.filter(function (other) { return other.proxy === row.proxy }).length > 1 }).length,
      direct: groupAccounts.filter(function (row) { return !row.proxy }).length,
      risk: groupAccounts.filter(function (row) { return row.status === 'RISK' }).length,
      unread: groupAccounts.reduce(function (sum, row) { return sum + (row.unreadDm || 0) }, 0),
      healthy: groupAccounts.filter(function (row) { return row.status === 'ACTIVE' }).length,
    }
    var rows = filtered(state, activeGroup)
    var selectedIds = Object.keys(state.selected).filter(function (id) { return state.selected[id] }).map(Number)
    var batch = function (action, value) {
      if (!selectedIds.length) { core.toast(t('modal.required'), 'error'); return }
      var run = function () {
        return core.api('hub/accounts/batch', { action: action, ids: selectedIds, value: value || '' }).then(function () {
          state.selected = {}
          core.toast(action === 'delete' ? t('common.deleted') : t('common.saved'), 'ok')
          reload()
        }).catch(function (error) { core.reportError(t('common.error'), error) })
      }
      if (action !== 'delete') { run(); return }
      core.confirmDialog(t('hub.acc.batchDeleteTitle'), t('hub.acc.batchDeleteConfirm', { count: selectedIds.length }), { danger: true }).then(function (yes) {
        if (!yes) return
        run()
      })
    }
    var groupLabel = function (name) { return name === '' ? t('hub.acc.ungrouped') : name }

    // ---------- 账号接入表单与检测 ----------
    var openAddAccount = function (platform, prefill) {
      var draft = prefill || {}
      if (draft.group !== undefined) state.activeGroup = draft.group
      var targetGroup = draft.group !== undefined ? draft.group : activeGroup
      var fixedPlatform = platform || draft.platform || 'douyin'
      core.openForm({
        title: t('hub.acc.addTitle'),
        notice: draft.hint || t('hub.acc.addNotice'),
        submitText: t('common.save'),
        fields: [
          { name: 'platform', label: t('hub.acc.connectPlatform'), type: 'select', value: fixedPlatform, options: [{ value: fixedPlatform, label: platformName(fixedPlatform) }] },
          { name: 'name', label: t('hub.acc.name'), value: draft.name || '', required: true },
          { name: 'handle', label: t('hub.acc.handle'), value: draft.handle || '' },
          { name: 'homeUrl', label: t('hub.acc.homeUrl'), value: draft.homeUrl || '', full: true },
          { name: 'group', label: t('hub.acc.groupField'), type: 'select', value: targetGroup, options: groupOptions },
          { name: 'role', label: t('hub.acc.roleField'), type: 'select', value: draft.role || 'GENERAL', options: roleOptions },
          { name: 'proxy', label: t('hub.acc.proxy'), value: draft.proxy || '' },
          { name: 'tags', label: t('hub.acc.tagsField'), value: (draft.tags || []).join(',') }
        ],
        onSubmit: function (values) {
          var tags = String(values.tags || '').split(/[,，\s]+/).filter(Boolean)
          return core.api('hub/accounts/add', {
            platform: values.platform, name: values.name, handle: values.handle, homeUrl: values.homeUrl,
            group: values.group, role: values.role, proxy: values.proxy, tags: tags,
            credentialKind: draft.credentialKind || 'qr',
          }).then(function (account) {
            state.guide = null
            state.activeGroup = values.group
            core.toast(t('hub.acc.imported', { name: (account && account.name) || values.name }), 'ok')
            reload()
          })
        }
      })
    }
    var detectAndAdd = function (platform, groupName) {
      if (state.detecting) return
      state.detecting = true
      core.render()
      core.api('hub/accounts/detect', { platform: platform }).then(function (result) {
        state.detecting = false
        if (result && result.detected) {
          return core.api('hub/accounts/add', {
            platform: platform, name: result.name, handle: result.handle, homeUrl: result.homeUrl, credentialKind: 'qr',
            group: groupName, role: 'GENERAL',
          }).then(function () {
            state.guide = null
            core.toast(t('hub.acc.detectedSaved', { name: result.name }), 'ok')
            reload()
          })
        }
        state.guide = null
        openAddAccount(platform, { name: '', handle: '', homeUrl: result && result.homeUrl, group: groupName, hint: (result && result.hint) || t('hub.acc.addNotice'), credentialKind: 'qr' })
      }).catch(function (error) {
        state.detecting = false
        core.reportError(t('common.error'), error)
        state.guide = null
        openAddAccount(platform, { name: '', handle: '', group: groupName, hint: t('hub.acc.addNotice'), credentialKind: 'qr' })
      }).then(function () {
        core.render()
      })
    }
    var openLoginFor = function (platform, entry, withGuide) {
      core.api('hub/accounts/login', { platform: platform, entry: entry || 'login' }).then(function (result) {
        if (withGuide !== false) state.guide = { platform: platform, group: activeGroup }
        state.wizard = null
        core.toast(result && result.hint ? result.hint : t('hub.acc.loginHint'), 'ok')
        if (result && result.detail) core.S.hubLoginDetail = result.detail
        core.render()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var openImport = function (platform, groupName) {
      var targetPlatform = platform || 'douyin'
      var targetGroup = groupName !== undefined ? groupName : activeGroup
      core.openForm({
        title: t('hub.acc.importTitle'),
        notice: t('hub.acc.importNotice') + ' · ' + platformName(targetPlatform) + ' · ' + groupLabel(targetGroup),
        submitText: t('hub.acc.import'),
        fields: [
          { name: 'kind', label: t('hub.acc.importKind'), type: 'select', value: 'cookie', options: [
            { value: 'cookie', label: t('hub.acc.importKindCookie') }, { value: 'token', label: t('hub.acc.importKindToken') }
          ] },
          { name: 'name', label: t('hub.acc.name'), value: '' },
          { name: 'handle', label: t('hub.acc.handle'), value: '' },
          { name: 'secret', label: t('hub.acc.importSecret'), type: 'textarea', full: true, required: true, placeholder: 'sessionid=...; ... 或 access_token', hint: t('hub.acc.importSecretHint') },
          { name: 'group', label: t('hub.acc.groupField'), type: 'select', value: targetGroup, options: groupOptions },
          { name: 'role', label: t('hub.acc.roleField'), type: 'select', value: 'GENERAL', options: roleOptions },
          { name: 'proxy', label: t('hub.acc.proxy'), value: '' }
        ],
        onSubmit: function (values) {
          return core.api('hub/accounts/import', {
            platform: targetPlatform, kind: values.kind, secret: values.secret,
            name: values.name, handle: values.handle, group: values.group, role: values.role, proxy: values.proxy,
          }).then(function (result) {
            state.wizard = null
            state.activeGroup = values.group
            core.toast(t('hub.acc.imported', { name: (result.account && result.account.name) || values.name || values.handle }), 'ok')
            reload()
          })
        }
      })
    }
    var login = function (platform) {
      openLoginFor(platform || activeGroup, 'login', false)
    }

    // ---------- 抖音官方 CLI 扫码授权（仅在选择抖音 + 二维码扫码时出现） ----------
    var loginState = function () {
      if (!core.S.hubDouyinLogin) {
        core.S.hubDouyinLogin = { busy: false, qrPath: '', qrDataUrl: '', verificationUrl: '', deadline: 0, polling: false, result: '', timer: 0, platform: '', group: '' }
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
          var group = session.group
          state.wizard = null
          core.toast(t('hub.acc.douyinAuthorized'), 'ok')
          openAddAccount('douyin', { name: '', handle: '', group: group, hint: t('hub.acc.cliDone'), credentialKind: 'qr' })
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
      session.qrDataUrl = ''
      session.verificationUrl = ''
      session.platform = 'douyin'
      session.group = activeGroup
      core.render()
      core.api('hub/douyin/login/begin', { accountId: 0 }).then(function (result) {
        session.busy = false
        session.qrPath = (result && result.qrPath) || ''
        session.qrDataUrl = (result && result.qrDataUrl) || ''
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

    // ---------- 同步作品 ----------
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
          { name: 'group', label: t('hub.acc.belongGroup'), type: 'select', value: row.group, options: [{ value: '', label: t('hub.acc.ungrouped') }].concat(groupOptions) },
          { name: 'role', label: t('hub.acc.role'), type: 'select', value: row.role, options: roleOptions },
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
    // ---------- 逐级绑定向导：平台 → 绑定方式 ----------
    var renderWizard = function () {
      var wizard = state.wizard
      var currentGroupLabel = groupLabel(activeGroup)
      if (wizard.step === 'platform') {
        return h('div', { class: 'panel', style: 'margin-top:12px' },
          h('div', { class: 'toolbar' },
            h('h3', { style: 'margin:0' }, t('hub.acc.quickAdd')),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () { state.wizard = null; core.render() } }, t('common.cancel'))),
          h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.acc.pickPlatformHint', { group: currentGroupLabel })),
          h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px' },
            (hub.PLATFORMS || []).map(function (item) {
              return h('button', {
                class: 'btn', style: 'justify-content:flex-start;border-left:3px solid ' + (item.color || '#999'),
                onclick: function () { state.wizard = { step: 'method', platform: item.key }; core.render() }
              }, item.label)
            })))
      }
      var platform = wizard.platform
      if (wizard.step === 'method') {
        var isDouyin = platform === 'douyin'
        var methodCard = function (title, desc, actionLabel, onclick) {
          return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
            h('div', { class: 'toolbar', style: 'margin:0' },
              h('strong', null, title),
              h('div', { class: 'spacer' }),
              h('button', { class: 'btn primary small', onclick: onclick }, actionLabel)),
            h('div', { class: 'muted', style: 'margin-top:4px' }, desc))
        }
        return h('div', { class: 'panel', style: 'margin-top:12px' },
          h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
            h('button', { class: 'btn small', onclick: function () { state.wizard = { step: 'platform', platform: '' }; core.render() } }, '← ' + t('hub.acc.back')),
            h('h3', { style: 'margin:0' }, t('hub.acc.bindTitle', { platform: platformName(platform) })),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () { state.wizard = null; core.render() } }, t('common.cancel'))),
          h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.acc.bindHint', { group: currentGroupLabel })),
          methodCard(t('hub.acc.methodLogin'), t('hub.acc.methodLoginDesc'), t('hub.acc.useThis'), function () { openLoginFor(platform, 'login', true) }),
          methodCard(t('hub.acc.methodQr'), isDouyin ? t('hub.acc.methodQrDouyinDesc') : t('hub.acc.methodQrDesc'), t('hub.acc.useThis'), function () {
            if (isDouyin) { state.wizard = { step: 'douyin-cli', platform: platform }; core.render() }
            else openLoginFor(platform, 'login', true)
          }),
          methodCard(t('hub.acc.methodCookie'), t('hub.acc.methodCookieDesc'), t('hub.acc.useThis'), function () { state.wizard = null; openImport(platform, activeGroup) }))
      }
      if (wizard.step === 'douyin-cli') {
        var session = loginState()
        var status = core.S.hubDouyinStatus
        if (status === undefined) {
          core.S.hubDouyinStatus = null
          core.api('hub/douyin/status?accountId=0').then(function (value) {
            core.S.hubDouyinStatus = value
            core.render()
          }).catch(function () {
            core.S.hubDouyinStatus = { installed: false }
            core.render()
          })
          status = null
        }
        var statusLine = function (value) {
          if (!value) return h('span', { class: 'muted' }, t('common.loading'))
          if (!value.installed) return core.badge(t('hub.acc.douyinNotInstalled'), 'gray')
          if (!value.loggedIn) return core.badge(t('hub.acc.douyinCliLoggedOut'), 'orange')
          return h('span', null,
            core.badge(t('hub.acc.douyinCliLoggedIn'), 'green'),
            value.expiresAt ? h('span', { class: 'muted', style: 'margin-left:6px' }, t('hub.acc.douyinExpires', { at: String(value.expiresAt).slice(0, 19).replace('T', ' ') })) : null)
        }
        var qrView = function (dataUrl) {
          if (!dataUrl) return h('div', { class: 'muted' }, t('hub.acc.douyinQrMissing'))
          var img = h('img', { src: dataUrl, alt: 'QR', style: 'width:200px;height:200px;display:block;border:1px solid var(--line,#ddd);image-rendering:pixelated;background:#fff;padding:6px' })
          var fallback = h('div', { class: 'muted', style: 'display:none' }, t('hub.acc.qrLoadFailed'))
          img.addEventListener('error', function () {
            img.style.display = 'none'
            fallback.style.display = ''
          })
          return h('div', null, img, fallback)
        }
        var retryable = session.result === 'timeout' || session.result === 'error'
        return h('div', { class: 'panel', style: 'margin-top:12px' },
          h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
            h('button', { class: 'btn small', onclick: function () { state.wizard = { step: 'method', platform: 'douyin' }; core.render() } }, '← ' + t('hub.acc.cliBack')),
            h('h3', { style: 'margin:0' }, t('hub.acc.cliTitle')),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () { state.wizard = null; core.render() } }, t('common.cancel'))),
          h('div', { class: 'notice', style: 'margin:8px 0' },
            h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
              h('strong', null, t('hub.acc.douyinCli')),
              statusLine(status),
              status && status.installed && status.version ? h('span', { class: 'muted' }, 'v' + status.version) : null,
              h('div', { class: 'spacer' }),
              h('button', { class: 'btn small', onclick: function () { core.S.hubDouyinStatus = undefined; core.render() } }, t('hub.acc.douyinRefresh')),
              status && !status.installed
                ? h('button', { class: 'btn small primary', onclick: function () {
                  core.api('hub/douyin/install', {}).then(function () {
                    core.toast(t('common.saved'), 'ok')
                    core.S.hubDouyinStatus = undefined
                    core.render()
                  }).catch(function (error) { core.reportError(t('common.error'), error) })
                } }, t('hub.acc.douyinInstall'))
                : null,
              h('button', { class: 'btn small' + (retryable ? '' : ' primary'), disabled: session.busy || session.polling, onclick: beginDouyinLogin },
                session.busy ? t('common.loading') : (retryable ? t('hub.acc.douyinRetry') : t('hub.acc.douyinCliLogin'))),
              status && status.loggedIn
                ? h('button', { class: 'btn small', onclick: function () {
                  core.confirmDialog(t('hub.acc.douyinLogout'), t('hub.acc.douyinLogoutConfirm')).then(function (yes) {
                    if (!yes) return
                    core.api('hub/douyin/logout', { accountId: 0 }).then(function () { core.S.hubDouyinStatus = undefined; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
                  })
                } }, t('hub.acc.douyinLogout'))
                : null,
              status && status.guide ? h('a', { class: 'btn small', href: status.guide, target: '_blank', rel: 'noreferrer' }, '官方指南') : null),
            status && !status.installed ? h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.acc.douyinCliMissing')) : null,
            session.qrDataUrl || session.verificationUrl || session.polling
              ? h('div', { class: 'toolbar', style: 'margin-top:8px;align-items:flex-start;gap:12px' },
                qrView(session.qrDataUrl),
                h('div', null,
                  session.verificationUrl
                    ? h('div', null, t('hub.acc.douyinVerify') + '：', h('a', { href: session.verificationUrl, target: '_blank', rel: 'noreferrer', style: 'word-break:break-all' }, session.verificationUrl))
                    : null,
                  session.polling
                    ? h('div', { class: 'muted', style: 'margin-top:4px' }, t('hub.acc.douyinPolling', { seconds: Math.max(0, Math.ceil((session.deadline - Date.now()) / 1000)) }))
                    : null))
              : null,
            status && status.error ? h('div', { class: 'muted', style: 'margin-top:6px' }, status.error) : null))
      }
      return null
    }

    // ---------- 列表与批量操作（当前矩阵组内） ----------
    var statusBadge = function (row) {
      return core.badge(t('hub.acc.status.' + row.status) || row.status, row.status === 'ACTIVE' ? 'green' : row.status === 'RISK' ? 'orange' : 'gray')
    }
    var accountCard = function (row) {
      return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.acc.ariaSelectAccount') + ' ' + (row.name || ''), checked: Boolean(state.selected[row.id]), onchange: function () { state.selected[row.id] = !state.selected[row.id]; core.render() } }),
          h('strong', null, row.name), h('span', { class: 'muted' }, ' · ' + platformName(row.platform))),
        h('div', { class: 'toolbar', style: 'margin:6px 0 0;flex-wrap:wrap' },
          statusBadge(row),
          h('span', { class: 'pill' }, '粉丝 ' + row.followers),
          h('span', { class: 'pill' }, '作品 ' + (row.works || 0)),
          row.unreadDm ? h('span', { class: 'pill' }, row.unreadDm + ' 未读') : null,
          row.credentialKind === 'cookie' ? h('span', { class: 'pill' }, t('hub.acc.credCookie')) : row.credentialKind === 'token' ? h('span', { class: 'pill' }, t('hub.acc.credToken')) : null,
          (row.tags || []).map(function (tag) { return h('span', { class: 'pill' }, '#' + tag) }),
          row.proxy ? h('span', { class: 'pill' }, '代理 ' + row.proxy) : h('span', { class: 'pill' }, '⚠️ ' + t('hub.acc.direct')),
          row.sharedProxy ? h('span', { class: 'pill' }, '⚠️ ' + t('hub.acc.sharedProxy')) : null),
        h('div', { class: 'toolbar', style: 'margin-top:6px' },
          h('button', { class: 'btn small', onclick: function () { openMeta(row) } }, t('hub.acc.setGroup')),
          h('button', { class: 'btn small', onclick: function () { core.setHubNav('hub') } }, '数据/私信'),
          h('button', { class: 'btn small', onclick: function () { login(row.platform) } }, t('hub.acc.relogin')),
          h('button', { class: 'btn small', disabled: Boolean(syncBusy[row.id]), onclick: function () { syncWorks([row.id]) } }, syncBusy[row.id] ? t('common.loading') : t('hub.acc.syncWorks'))))
    }
    var body = null
    if (state.wizard) {
      body = renderWizard()
    } else if (!groupAccounts.length) {
      body = h('div', { class: 'notice' }, t('hub.acc.groupEmpty'))
    } else if (!rows.length) {
      body = h('div', { class: 'notice' }, t('hub.acc.emptyFilter'))
    } else if (state.view === 'table') {
      body = core.table([
        { title: '平台 / 账号身份', render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, platformName(row.platform) + (row.handle ? ' · ' + row.handle : ''))) } },
        { title: '矩阵组 / 角色', render: function (row) { return groupLabel(row.group || '') + ' · ' + (((data.roles || []).find(function (item) { return item.value === row.role }) || {}).label || '') } },
        { title: '健康与风控状态', render: function (row) { return statusBadge(row) } },
        { title: '代理与网络环境', render: function (row) { return row.proxy || '⚠️ ' + t('hub.acc.direct') } },
        { title: '粉丝 / 负载 / 私信', render: function (row) { return row.followers + ' / ' + (row.works || 0) + ' / ' + row.unreadDm } },
        { title: '快捷运维', render: function (row) { return h('div', { class: 'toolbar', style: 'margin:0' }, h('button', { class: 'btn small', onclick: function () { openMeta(row) } }, t('hub.acc.settings')), h('button', { class: 'btn small', onclick: function () { login(row.platform) } }, t('hub.acc.relogin')), h('button', { class: 'btn small', disabled: Boolean(syncBusy[row.id]), onclick: function () { syncWorks([row.id]) } }, syncBusy[row.id] ? t('common.loading') : t('hub.acc.syncWorks'))) } }
      ], rows)
    } else if (state.view === 'wall') {
      body = h('div', { class: 'grid' }, rows.map(function (row) {
        return h('article', { class: 'panel', style: 'min-height:120px' },
          h('strong', null, row.name),
          h('div', { class: 'muted' }, platformName(row.platform)),
          h('div', null, statusBadge(row), row.proxy ? h('span', { class: 'pill' }, '代理') : h('span', { class: 'pill' }, '直连')))
      }))
    } else {
      var healthy = groupAccounts.filter(function (row) { return row.status === 'ACTIVE' }).length
      var fans = groupAccounts.reduce(function (sum, row) { return sum + row.followers }, 0)
      body = h('section', { class: 'card-group', style: 'margin-bottom:12px' },
        rows.map(accountCard),
        h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.acc.groupHealth', { healthy: healthy, total: groupAccounts.length, fans: fans })))
    }

    var healthPills = [
      ['all', t('hub.acc.health.all')], ['pending', t('hub.acc.health.pending')], ['proxyError', t('hub.acc.health.proxyError')],
      ['shared', t('hub.acc.health.shared')], ['direct', t('hub.acc.health.direct')], ['risk', t('hub.acc.health.risk')],
      ['unread', t('hub.acc.health.unread')], ['healthy', t('hub.acc.health.healthy')]
    ]
    var activeGroupInfo = namedGroups.find(function (item) { return item.name === activeGroup })
    return h('div', { class: 'panel' },
      // 第 1 层：矩阵组（先选组，再在组内接入与管理账号）
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        h('h3', { style: 'margin:0' }, t('hub.acc.matrixTitle')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: openGroup }, t('hub.acc.newGroup')),
        groupAccounts.length ? h('button', { class: 'btn', onclick: function () { syncWorks(groupAccounts.map(function (row) { return row.id })) } }, t('hub.acc.syncAll', { count: groupAccounts.length })) : null),
      h('div', { class: 'toolbar', style: 'margin-top:6px;flex-wrap:wrap' },
        h('span', { class: 'muted' }, t('hub.acc.groupTabs') + '：'),
        namedGroups.map(function (group) {
          return h('button', {
            class: 'tab' + (activeGroup === group.name ? ' active' : ''),
            onclick: function () { state.activeGroup = group.name; state.selected = {}; state.wizard = null; state.guide = null; core.render() }
          }, group.name + ' (' + (group.count || 0) + ')')
        }),
        ungroupedAccounts.length
          ? h('button', {
            class: 'tab' + (activeGroup === '' ? ' active' : ''),
            onclick: function () { state.activeGroup = ''; state.selected = {}; state.wizard = null; state.guide = null; core.render() }
          }, t('hub.acc.ungrouped') + ' (' + ungroupedAccounts.length + ')')
          : null),
      h('div', { class: 'toolbar', style: 'margin-top:6px;flex-wrap:wrap' },
        h('strong', null, groupLabel(activeGroup)),
        h('span', { class: 'muted' }, t('hub.acc.groupCount', { count: groupAccounts.length }) + ' · ' + t('hub.acc.groupHealth', { healthy: health.healthy, total: groupAccounts.length, fans: groupAccounts.reduce(function (sum, row) { return sum + row.followers }, 0) })),
        activeGroupInfo && activeGroupInfo.note ? h('span', { class: 'muted' }, '· ' + activeGroupInfo.note) : null,
        h('div', { class: 'spacer' }),
        activeGroup !== '' && !state.wizard
          ? h('button', { class: 'btn primary', onclick: function () { state.wizard = { step: 'platform', platform: '' }; state.guide = null; core.render() } }, '＋ ' + t('hub.acc.quickAdd'))
          : null,
        activeGroup === ''
          ? h('button', { class: 'btn primary', onclick: openGroup }, t('hub.acc.newGroup'))
          : null),
      activeGroup === '' ? h('div', { class: 'muted', style: 'margin:4px 0 8px' }, t('hub.acc.boundHint')) : null,
      // 接入引导条：打开登录页后出现，提供一键检测建档与手动补充。
      state.guide
        ? h('div', { class: 'notice', style: 'margin:8px 0' },
          h('strong', null, t('hub.acc.guideTitle', { platform: platformName(state.guide.platform) })),
          state.detecting ? h('div', { class: 'muted' }, t('hub.acc.detecting')) : null,
          h('div', { class: 'toolbar', style: 'margin-top:6px;flex-wrap:wrap' },
            h('button', { class: 'btn small primary', disabled: state.detecting, onclick: function () { detectAndAdd(state.guide.platform, state.guide.group) } }, state.detecting ? t('common.loading') : t('hub.acc.detectBtn')),
            h('button', { class: 'btn small', disabled: state.detecting, onclick: function () { var guide = state.guide; state.guide = null; openAddAccount(guide.platform, { name: '', handle: '', group: guide.group, hint: t('hub.acc.addNotice'), credentialKind: 'qr' }) } }, t('hub.acc.manualBtn')),
            h('button', { class: 'btn small', onclick: function () { state.guide = null; core.render() } }, t('hub.acc.guideCancel'))))
        : null,
      body,
      state.wizard ? null : h('div', null,
        h('div', { class: 'tabs', style: 'margin-top:8px' }, healthPills.map(function (item) {
          return h('button', { class: 'tab' + (state.health === item[0] ? ' active' : ''), onclick: function () { state.health = item[0]; core.render() } }, item[1] + (health[item[0]] !== undefined ? ' ' + health[item[0]] : ''))
        })),
        h('div', { class: 'toolbar' },
          h('input', { type: 'search', placeholder: t('hub.acc.search'), 'aria-label': t('hub.acc.search'), value: state.keyword, style: 'min-width:220px', onchange: function (event) { state.keyword = event.target.value.trim(); core.render() } }),
          (function () {
            var platformFilter = core.singleSelect([{ value: '', label: t('hub.acc.allPlatforms') }].concat(platformOptions), state.platform, function (value) { state.platform = value; core.render() })
            platformFilter.setAttribute('aria-label', t('hub.acc.allPlatforms'))
            return platformFilter
          })(),
          (function () {
            var roleFilter = core.singleSelect([{ value: '', label: t('hub.acc.allRoles') }].concat(roleOptions), state.role, function (value) { state.role = value; core.render() })
            roleFilter.setAttribute('aria-label', t('hub.acc.allRoles'))
            return roleFilter
          })()),
        h('div', { class: 'tabs' },
          h('button', { class: 'tab' + (state.view === 'groups' ? ' active' : ''), onclick: function () { state.view = 'groups'; core.render() } }, t('hub.acc.viewGroups')),
          h('button', { class: 'tab' + (state.view === 'table' ? ' active' : ''), onclick: function () { state.view = 'table'; core.render() } }, t('hub.acc.viewTable')),
          h('button', { class: 'tab' + (state.view === 'wall' ? ' active' : ''), onclick: function () { state.view = 'wall'; core.render() } }, t('hub.acc.viewWall') + ' (' + rows.length + ')')),
        selectedIds.length ? h('div', { class: 'notice', style: 'margin:8px 0' },
          h('div', { class: 'toolbar' },
            h('strong', null, t('hub.acc.selected', { count: selectedIds.length }) + ' · ' + groupLabel(activeGroup)),
            h('button', { class: 'btn small', onclick: function () { rows.forEach(function (row) { state.selected[row.id] = true }); core.render() } }, t('hub.acc.selectAll', { count: rows.length })),
            h('button', { class: 'btn small', onclick: function () { state.selected = {}; core.render() } }, t('hub.acc.clearSel')),
            h('button', { class: 'btn small', onclick: function () { batch('role', 'MAIN') } }, t('hub.acc.setRole')),
            h('button', { class: 'btn small', onclick: function () { batch('proxy', '') } }, t('hub.acc.autoProxy')),
            h('button', { class: 'btn small', onclick: function () { batch('direct') } }, t('hub.acc.clearProxy')),
            h('button', { class: 'btn small', onclick: function () { core.setHubNav('publish') } }, t('hub.acc.toMass')),
            h('button', { class: 'btn small danger', onclick: function () { batch('delete') } }, t('hub.acc.batchDelete')))) : null,
        state.error ? h('div', { class: 'notice error' }, state.error) : null,
        core.S.hubLoginDetail ? h('div', { class: 'notice', style: 'margin:8px 0' }, core.S.hubLoginDetail) : null))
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
        (function () {
          var platformFilter = core.singleSelect([{ value: '', label: t('hub.acc.allPlatforms') }].concat((hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })), state.platform, function (value) { state.platform = value; reload() })
          platformFilter.setAttribute('aria-label', t('hub.acc.allPlatforms'))
          return platformFilter
        })(),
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

  // ---------------- 渠道连接（原营销首页「渠道连接」卡片的业务能力，迁入矩阵运营） ----------------
  function capabilitiesState (S) {
    if (!S.hubCapabilities) S.hubCapabilities = { rows: null, loading: false }
    return S.hubCapabilities
  }

  hub.register('capabilities', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = capabilitiesState(core.S)
    if (!state.rows) {
      if (!state.loading) {
        state.loading = true
        core.api('skills').then(function (data) {
          state.rows = (data && data.capabilities) || []
        }).catch(function (error) {
          state.rows = []
          core.reportError(t('common.error'), error)
        }).then(function () {
          state.loading = false
          core.render()
        })
      }
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var reload = function () {
      state.rows = null
      core.render()
    }
    var openCapabilityForm = function (row) {
      core.openForm({
        title: row ? t('common.edit') : t('skills.connect'),
        submitText: t('common.save'),
        fields: [
          { name: 'key', label: t('skills.capKey'), value: row ? row.key : '', required: true },
          { name: 'name', label: t('skills.capName'), value: row ? row.name : '' },
          { name: 'accountName', label: t('skills.capAccount'), value: row ? row.accountName : '', required: true },
          { name: 'credential', label: t('skills.capCredential'), type: 'password', placeholder: t('skills.capCredentialHint') },
          { name: 'note', label: t('skills.capNote'), value: row ? row.note : '' }
        ],
        onSubmit: function (values) {
          return core.api('capability/connect', values).then(function () {
            core.toast(t('common.saved'), 'ok')
            reload()
          })
        }
      })
    }
    var disconnectCapability = function (row) {
      core.confirmDialog(t('skills.disconnect'), t('skills.disconnectConfirm', { name: row.name }), { confirmLabel: t('skills.disconnect') }).then(function (yes) {
        if (!yes) return
        core.api('capability/disconnect', { key: row.key }).then(function () {
          core.toast(t('common.saved'), 'ok')
          reload()
        }).catch(function (error) { core.reportError(t('common.error'), error) })
      })
    }
    var rows = state.rows
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('skills.capabilities')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openCapabilityForm(null) } }, '＋ ' + t('skills.connect'))),
      h('div', { class: 'notice', style: 'margin-top:8px' }, t('skills.capabilitiesHint')),
      rows.length ? core.table([
        { title: t('skills.capName'), key: 'name', class: 'cell-strong' },
        { title: t('skills.capAccount'), key: 'accountName' },
        { title: t('skills.capState'), render: function (row) { return row.connected ? core.badge(t('skills.connected'), 'green') : core.badge(t('skills.disconnected'), 'gray') } },
        { title: t('skills.capSync'), render: function (row) { return row.lastSyncAt ? new Date(row.lastSyncAt).toLocaleString() : '—' } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openCapabilityForm(row) } }, t('common.edit')),
              row.connected ? h('button', { class: 'btn small danger', onclick: function () { disconnectCapability(row) } }, t('skills.disconnect')) : null
            )
          }
        }
      ], rows) : h('div', { class: 'notice', style: 'margin-top:8px' }, t('skills.noCapabilities'))
    )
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
        h('input', { type: 'search', placeholder: t('hub.sk.search'), 'aria-label': t('hub.sk.search'), value: state.keyword, style: 'width:100%;margin-bottom:8px', onchange: function (event) { state.keyword = event.target.value.trim(); core.render() } }),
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
            var inputId = 'skill-input-' + detail.key + '-' + String(input.name || '').replace(/[^A-Za-z0-9_-]/g, '_')
            return h('div', { class: 'field' },
              h('label', { 'for': inputId, style: missing && state.tried ? 'color:#c0392b' : '' }, input.label + (input.required ? ' *' : '')),
              h('input', {
                id: inputId,
                type: 'text',
                'aria-label': input.label + (input.required ? ' *' : ''),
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
            h('button', { class: 'btn small', onclick: function () { core.copyText(state.output) } }, t('hub.sk.copy'))) : null,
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
