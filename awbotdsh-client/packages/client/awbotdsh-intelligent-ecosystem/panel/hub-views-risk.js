/**
 * 新媒体矩阵运营 · 风控中心 视图。
 *
 * 复刻 CreatorHub 的风控页：六个统计块、账号风险态势表、风控规则
 * （总开关、快捷场景方案、分项规则开关、高级参数）。规则默认全部关闭。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.rk.title'] = { zh: '风控中心', en: 'Risk center' }
  hub.text['hub.rk.stat.normal'] = { zh: '正常账号', en: 'Normal accounts' }
  hub.text['hub.rk.stat.cooling'] = { zh: '冷却 · 暂停 · 熔断', en: 'Cooling / paused / cut' }
  hub.text['hub.rk.stat.recover'] = { zh: '渐进恢复', en: 'Recovering' }
  hub.text['hub.rk.stat.login'] = { zh: '登录 · 代理 · 验证', en: 'Login / proxy / verify' }
  hub.text['hub.rk.stat.blocked'] = { zh: '受阻任务', en: 'Blocked tasks' }
  hub.text['hub.rk.stat.events'] = { zh: '今日风险事件', en: 'Risk events today' }
  hub.text['hub.rk.situation'] = { zh: '账号风险态势 · 状态、原因、恢复进度与待执行任务', en: 'Account risk posture' }
  hub.text['hub.rk.policyOff'] = { zh: '风控规则默认未开启：当前所有任务直接按计划执行，不做额外拦截或冷却。', en: 'Risk rules are off by default: tasks run as planned with no extra blocking or cooldown.' }
  hub.text['hub.rk.adjust'] = { zh: '调整风控规则 →', en: 'Adjust rules →' }
  hub.text['hub.rk.search'] = { zh: '搜索账号或原因', en: 'Search account or reason' }
  hub.text['hub.rk.release'] = { zh: '解除风控', en: 'Release' }
  hub.text['hub.rk.refresh'] = { zh: '刷新状态', en: 'Refresh' }
  hub.text['hub.rk.rules'] = { zh: '风控规则 · 默认全部关闭', en: 'Risk rules · all off by default' }
  hub.text['hub.rk.rulesHero'] = { zh: '风控规则当前全部关闭', en: 'All risk rules are off' }
  hub.text['hub.rk.defaultNoBlock'] = { zh: '默认不拦截', en: 'No blocking by default' }
  hub.text['hub.rk.enable'] = { zh: '启用统一风控', en: 'Enable unified risk control' }
  hub.text['hub.rk.scenarios'] = { zh: '快捷场景方案', en: 'Quick scenarios' }
  hub.text['hub.rk.items'] = { zh: '分项规则开关', en: 'Individual rules' }
  hub.text['hub.rk.r1'] = { zh: '异常自动冷却与恢复', en: 'Auto cooldown and recovery' }
  hub.text['hub.rk.r2'] = { zh: '写操作频率与额度', en: 'Write rate and quota' }
  hub.text['hub.rk.r3'] = { zh: '读写防抖与连续休息', en: 'Read/write debounce' }
  hub.text['hub.rk.r4'] = { zh: '夜间休眠（活跃时段）', en: 'Night sleep (active hours)' }
  hub.text['hub.rk.r5'] = { zh: '同出口防连坐（并发与熔断）', en: 'Shared-egress protection' }
  hub.text['hub.rk.r6'] = { zh: '自动任务随机错峰', en: 'Random jitter' }
  hub.text['hub.rk.advanced'] = { zh: '高级与维护参数', en: 'Advanced parameters' }
  hub.text['hub.rk.writePerMinute'] = { zh: '每分钟写操作上限', en: 'Writes per minute' }
  hub.text['hub.rk.perAccountDaily'] = { zh: '每账号每日上限', en: 'Daily per account' }
  hub.text['hub.rk.cooldown'] = { zh: '冷却分钟数', en: 'Cooldown minutes' }
  hub.text['hub.rk.history'] = { zh: '查看变更记录', en: 'Change history' }
  hub.text['hub.rk.historyTitle'] = { zh: '当前风控配置摘要', en: 'Current risk configuration' }
  hub.text['hub.rk.historyConfig'] = { zh: '统一风控：{enabled} · 每分钟写操作上限 {writePerMinute} · 每账号每日上限 {perAccountDaily} · 冷却 {cooldownMinutes} 分钟', en: 'Unified risk control: {enabled} · writes/min {writePerMinute} · daily/account {perAccountDaily} · cooldown {cooldownMinutes} min' }
  hub.text['hub.rk.resetTitle'] = { zh: '恢复默认风控规则', en: 'Reset risk rules' }
  hub.text['hub.rk.resetConfirm'] = { zh: '会把风控规则恢复为默认（全部关闭），当前的自定义参数将被覆盖，确定继续？', en: 'This restores the default risk rules (all off) and overwrites custom settings. Continue?' }
  hub.text['hub.rk.reset'] = { zh: '恢复默认（全部关闭）', en: 'Reset to defaults' }
  hub.text['hub.rk.save'] = { zh: '保存并立即生效', en: 'Save and apply' }
  hub.text['hub.rk.tableAccount'] = { zh: '账号', en: 'Account' }
  hub.text['hub.rk.tableStatus'] = { zh: '状态 · 等级', en: 'Status · level' }
  hub.text['hub.rk.tableReason'] = { zh: '原因', en: 'Reason' }
  hub.text['hub.rk.tableEvents'] = { zh: '事件数', en: 'Events' }
  hub.text['hub.rk.tableActions'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.rk.events'] = { zh: '风险事件', en: 'Risk events' }
  hub.text['hub.rk.eventKind'] = { zh: '事件类型', en: 'Kind' }
  hub.text['hub.rk.eventLevel'] = { zh: '等级', en: 'Level' }
  hub.text['hub.rk.eventAt'] = { zh: '时间', en: 'Time' }
  hub.text['hub.rk.noEvents'] = { zh: '暂无风险事件。', en: 'No risk events.' }
  hub.text['hub.rk.historyEmpty'] = { zh: '变更记录保存在本地风控设置里，暂无新增记录。', en: 'Change history lives in local risk settings; nothing new.' }

  function state (S) {
    if (!S.hubRisk) S.hubRisk = { data: null, form: null, keyword: '', busy: false }
    return S.hubRisk
  }

  hub.register('risk', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    if (!current.data) {
      core.api('hub/risk').then(function (data) {
        current.data = data
        current.form = Object.assign({}, data.config || {})
        core.render()
      }).catch(function (error) {
        current.data = { config: {}, scenarios: [], accounts: [], stats: {} }
        current.form = {}
        core.reportError(t('common.error'), error)
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = current.data
    var form = current.form
    var set = function (key, value) { form[key] = value; core.render() }
    var accounts = (data.accounts || []).filter(function (row) {
      return !current.keyword || (row.name + ' ' + row.reason).indexOf(current.keyword) >= 0
    })
    var stats = data.stats || {}
    var statKeys = ['normal', 'cooling', 'recover', 'login', 'blocked', 'events']
    var save = function (action, body) {
      current.busy = true
      core.render()
      core.api(action, body).then(function (next) {
        current.form = Object.assign({}, next)
        current.data.config = next
        core.toast(t('common.saved'), 'ok')
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.busy = false
        core.render()
      })
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 8px' }, t('hub.rk.title')),
      h('div', { class: 'stat-grid' }, statKeys.map(function (key) {
        return core.statCard(t('hub.rk.stat.' + key), stats[key] || 0)
      })),
      h('h4', { class: 'section-title' }, t('hub.rk.situation')),
      h('div', { class: 'notice' }, form.enabled ? '' : t('hub.rk.policyOff'),
        h('div', { class: 'toolbar', style: 'margin-top:6px' },
          h('button', { class: 'btn small primary', onclick: function () {
            var rules = document.querySelector('.hub-risk-rules')
            if (rules && rules.scrollIntoView) rules.scrollIntoView({ behavior: 'smooth' })
          } }, t('hub.rk.adjust')))),
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('hub.rk.search'), 'aria-label': t('hub.rk.search'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { current.data = null; core.render() } }, t('hub.rk.refresh'))),
      accounts.length ? core.table([
        { title: t('hub.rk.tableAccount'), render: function (row) { return row.name } },
        { title: t('hub.rk.tableStatus'), render: function (row) { return row.status + ' · ' + (row.level || 'LOW') } },
        { title: t('hub.rk.tableReason'), render: function (row) { return row.reason || '—' } },
        { title: t('hub.rk.tableEvents'), render: function (row) { return String(row.eventCount || 0) } },
        { title: t('hub.rk.tableActions'), render: function (row) {
          return h('button', { class: 'btn small', disabled: current.busy, onclick: function () { save('hub/risk/release', { accountId: row.id }) } }, t('hub.rk.release'))
        } }
      ], accounts) : h('div', { class: 'notice' }, t('hub.acc.empty')),
      h('h4', { class: 'section-title' }, t('hub.rk.events')),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn small', onclick: function () { current.data = null; core.render() } }, t('hub.rk.refresh'))),
      h('details', { style: 'margin:4px 0 8px' },
        h('summary', { style: 'cursor:pointer' }, t('hub.rk.history')),
        h('div', { class: 'notice', style: 'margin-top:6px' },
          h('strong', null, t('hub.rk.historyTitle')),
          h('div', null, t('hub.rk.historyConfig', {
            enabled: form.enabled ? t('common.enable') : t('common.disable'),
            writePerMinute: form.writePerMinute === undefined ? 0 : form.writePerMinute,
            perAccountDaily: form.perAccountDaily === undefined ? 0 : form.perAccountDaily,
            cooldownMinutes: form.cooldownMinutes === undefined ? 0 : form.cooldownMinutes
          })),
          h('div', { class: 'muted' }, t('hub.rk.historyEmpty')))),
      (data.events || []).length ? core.table([
        { title: t('hub.rk.tableAccount'), render: function (row) { return row.accountName || ('#' + row.accountId) } },
        { title: t('hub.rk.eventKind'), render: function (row) { return row.kind } },
        { title: t('hub.rk.eventLevel'), render: function (row) { return core.badge(row.level || 'LOW', row.level === 'HIGH' ? 'orange' : 'gray') } },
        { title: t('hub.rk.tableReason'), render: function (row) { return row.detail } },
        { title: t('hub.rk.eventAt'), render: function (row) { return (row.at || '').slice(0, 19).replace('T', ' ') } },
        { title: t('hub.rk.tableActions'), render: function (row) {
          return h('button', { class: 'btn small', disabled: current.busy, onclick: function () { save('hub/risk/release', { accountId: row.accountId }) } }, t('hub.rk.release'))
        } }
      ], data.events) : h('div', { class: 'notice' }, t('hub.rk.noEvents')),
      h('div', { class: 'hub-risk-rules' },
        h('h4', { class: 'section-title' }, t('hub.rk.rules')),
        h('div', { class: 'hero', style: 'margin:0 0 8px' },
          h('h3', { style: 'margin:0' }, t('hub.rk.rulesHero')),
          h('span', { class: 'pill' }, t('hub.rk.defaultNoBlock')),
          h('label', { class: 'check', style: 'margin-top:8px' },
            h('input', { type: 'checkbox', checked: Boolean(form.enabled), onchange: function (event) { set('enabled', event.target.checked) } }),
            h('strong', null, t('hub.rk.enable')))),
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
          h('span', { class: 'muted' }, t('hub.rk.scenarios') + '：'),
          (data.scenarios || []).map(function (scenario) {
            return h('button', { class: 'btn small', disabled: current.busy, onclick: function () { save('hub/risk/scenario', { key: scenario.key }) } }, scenario.label)
          })),
        h('div', { class: 'check-list', style: 'margin:8px 0' },
          ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map(function (key) {
            return h('label', { class: 'check' },
              h('input', { type: 'checkbox', checked: Boolean(form[key]), onchange: function (event) { set(key, event.target.checked) } }),
              t('hub.rk.' + key))
          })),
        h('h5', null, t('hub.rk.advanced')),
        h('div', { class: 'form-grid' },
          [['writePerMinute', t('hub.rk.writePerMinute')], ['perAccountDaily', t('hub.rk.perAccountDaily')], ['cooldownMinutes', t('hub.rk.cooldown')]].map(function (pair) {
            var inputId = 'hub-risk-' + pair[0]
            return h('div', { class: 'field' },
              h('label', { for: inputId }, pair[1]),
              h('input', { id: inputId, type: 'number', min: 0, 'aria-label': pair[1], value: form[pair[0]] === undefined ? 0 : form[pair[0]], onchange: function (event) { set(pair[0], Number(event.target.value) || 0) } }))
          })),
        h('div', { class: 'toolbar', style: 'margin-top:10px' },
          h('button', { class: 'btn small', disabled: current.busy, onclick: function () {
            core.confirmDialog(t('hub.rk.resetTitle'), t('hub.rk.resetConfirm')).then(function (yes) {
              if (!yes) return
              save('hub/risk/reset', {})
            })
          } }, t('hub.rk.reset')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: current.busy, onclick: function () { save('hub/risk/save', form) } }, current.busy ? t('common.loading') : t('hub.rk.save'))))
    )
  })
})(window)
