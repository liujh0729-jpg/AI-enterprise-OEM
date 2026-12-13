(function () {
  'use strict'

  var LOCALES = window.MarketingLocales || { zh: {}, en: {} }
  var SEO_PROSPECT_LABELS = { NEW: '新线索', CONTACTED: '已联系', REPLIED: '已回复', WON: '已获得', REJECTED: '已放弃' }
  var IS_SETTINGS = window.location.pathname === '/marketing/settings'
  var S = {
    locale: 'zh',
    hostTheme: 'dark',
    appearance: 'follow',
    view: 'overview',
    feature: 'geo',
    geoView: 'report',
    skillsView: 'library',
    skillsData: null,
    articleData: null,
    articleQuery: '',
    articleStatus: '',
    // 设置页左侧目录当前选中项：general 或某个功能卡片 id。
    settingsSection: 'general',
    settingsInitFor: '',
    seoData: null,
    seoView: 'overview',
    seoQuery: '',
    seoCompetitorResult: null,
    seoBacklinkResult: null,
    seoSchemaResult: null,
    acqData: null,
    acqView: 'leads',
    scrmData: null,
    scrmView: 'contacts',
    scrmCheckResult: null,
    navData: null,
    navQuery: '',
    navManage: false,
    distributionData: null,
    distributionQuery: '',
    distributionMedia: '',
    distributionStatus: '',
    wechat: { data: null, loading: false, error: '', busy: false, busyId: 0 },
    objection: { data: null, view: 'diagnose', busy: false, query: '', objection: '', product: '', chatText: '' },
    growth: { KOL: null, GOOGLE: null },
    growthQuery: '',
    growthLevel: '',
    growthStatus: '',
    growthPlatform: '',
    growthCategory: '',
    googleResults: null,
    googleLoading: false,
    googleMax: 10,
    googleQuery: '',
    serpKeyInput: '',
    serpSaving: false,
    conn: {
      meta: null,
      list: null,
      total: 0,
      page: 1,
      pageSize: 9,
      loading: false,
      error: '',
      category: 'marketing',
      keyword: '',
      province: '',
      city: '',
      filtersOpen: false,
      filters: {
        channels: [],
        talentCategories: [],
        talentTypes: [],
        serviceScenarios: [],
        identityTypes: [],
        associationTypes: [],
        categoryKeys: [],
        minFollowers: '',
        maxFollowers: '',
        minScore: '',
        minMembers: '',
        maxMembers: '',
        sort: 'latest'
      },
      detail: null
    },
    aiModel: '',
    state: null,
    projectId: null,
    projectData: null,
    report: null,
    observations: [],
    batchId: 0,
    error: '',
    busy: false
  }
  var app = document.getElementById('app')

  function t (key, vars) {
    var dict = LOCALES[S.locale] || {}
    var fallback = LOCALES.zh || {}
    var value = dict[key] || fallback[key] || key
    if (vars) {
      Object.keys(vars).forEach(function (name) {
        value = value.split('{' + name + '}').join(String(vars[name]))
      })
    }
    return value
  }

  function h (tag, attrs) {
    var node = document.createElement(tag)
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key]
        if (value === undefined || value === null || value === false) return
        if (key === 'class') node.className = value
        else if (key === 'text') node.textContent = String(value)
        else if (key === 'onclick') node.addEventListener('click', value)
        else if (key === 'onchange') node.addEventListener('change', value)
        else if (key === 'oninput') node.addEventListener('input', value)
        else if (key === 'value') node.value = value
        else if (key === 'checked') node.checked = Boolean(value)
        else if (key === 'disabled') node.disabled = Boolean(value)
        else if (key === 'multiple') node.multiple = Boolean(value)
        else node.setAttribute(key, String(value))
      })
    }
    for (var i = 2; i < arguments.length; i += 1) append(node, arguments[i])
    return node
  }

  function append (node, child) {
    if (child === null || child === undefined || child === false) return
    if (Array.isArray(child)) {
      child.forEach(function (item) { append(node, item) })
      return
    }
    if (child instanceof Node) node.appendChild(child)
    else node.appendChild(document.createTextNode(String(child)))
  }

  function clear (node) { node.replaceChildren() }

  function badge (text, tone) { return h('span', { class: 'badge ' + (tone || 'gray') }, text) }

  async function api (action, body) {
    var options = body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    var response = await fetch('/api/marketing/' + action, options)
    var data = null
    try { data = await response.json() } catch (error) { data = null }
    if (!response.ok) throw new Error((data && data.error) || ('HTTP ' + response.status))
    return data
  }

  function toast (message, kind) {
    var root = document.getElementById('toast-root')
    var item = h('div', { class: 'toast ' + (kind || '') }, message)
    root.appendChild(item)
    setTimeout(function () { item.remove() }, 4200)
  }

  function reportError (prefix, error) {
    toast(prefix + ': ' + (error && error.message ? error.message : String(error)), 'error')
  }

  function downloadText (filename, content, type) {
    var blob = new Blob([content], { type: type })
    var url = URL.createObjectURL(blob)
    var link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  function csvCell (value) {
    return '"' + String(value === null || value === undefined ? '' : value).replace(/"/g, '""') + '"'
  }

  function csvText (rows) {
    return '\ufeff' + rows.map(function (row) { return row.map(csvCell).join(',') }).join('\n')
  }

  async function loadState () {
    try {
      setState(await api('state'))
      if (!S.projectId && S.state.projects.length) S.projectId = S.state.projects[0].id
      if (S.projectId) await loadProject()
      render()
    } catch (error) {
      S.error = t('error.loadState', { message: error.message || String(error) })
      render()
    }
  }

  async function loadSkills () {
    try {
      S.skillsData = await api('skills')
    } catch (error) {
      reportError(t('common.error'), error)
      S.skillsData = { skills: [], categories: [], context: null, runs: [], artifacts: [], loadError: true }
    }
  }

  async function loadArticles () {
    try {
      S.articleData = await api('articles')
    } catch (error) {
      reportError(t('common.error'), error)
      S.articleData = { articles: [], logs: [], platforms: [], meta: {}, loadError: true }
    }
  }

  async function loadScrm () {
    try {
      S.scrmData = await api('scrm')
    } catch (error) {
      reportError(t('common.error'), error)
      S.scrmData = { contacts: [], tags: [], codes: [], welcomes: [], mass: [], sops: [], sensitiveWords: [], materials: [], stats: {}, meta: {}, loadError: true }
    }
  }

  async function loadAcq () {
    try {
      S.acqData = await api('acq')
    } catch (error) {
      reportError(t('common.error'), error)
      S.acqData = { leads: [], outreach: [], profiles: [], playbooks: [], followUps: [], qcReviews: [], dashboard: null, meta: {}, loadError: true }
    }
  }

  async function loadSeo () {
    try {
      S.seoData = await api('seo')
    } catch (error) {
      reportError(t('common.error'), error)
      S.seoData = { projects: [], project: null, overview: null, meta: { views: [] }, loadError: true }
    }
  }

  async function loadNav () {
    try {
      S.navData = await api('nav')
    } catch (error) {
      reportError(t('common.error'), error)
      S.navData = { categories: [], items: [], loadError: true }
    }
  }

  async function loadDistribution () {
    try {
      S.distributionData = await api('distribution')
    } catch (error) {
      reportError(t('common.error'), error)
      S.distributionData = { meta: { platforms: [], mediaTypes: [], logStatuses: [], contentStatuses: [] }, contents: [], loadError: true }
    }
  }

  async function loadGrowth (type) {
    try {
      S.growth[type] = await api('growth?type=' + type)
    } catch (error) {
      reportError(t('common.error'), error)
      S.growth[type] = {
        meta: { statuses: [], levels: [], channels: [], outreachStatuses: [], types: [] },
        leads: [],
        outreach: [],
        followUps: [],
        stats: { total: 0, hot: 0, contacted: 0, qualified: 0, pendingFollowUps: 0 },
        loadError: true
      }
    }
  }

  async function openFeature (id) {
    S.view = 'feature'
    S.feature = id
    if (id === 'geo') {
      if (S.projectId) await loadProject()
    } else if (id === 'skills') {
      S.skillsView = 'library'
      await loadSkills()
      await loadArticles()
    } else if (id === 'scrm') {
      S.scrmView = 'contacts'
      await loadScrm()
    } else if (id === 'acq') {
      S.acqView = 'leads'
      await loadAcq()
    } else if (id === 'seo') {
      S.seoView = 'overview'
      await loadSeo()
    } else if (id === 'nav') {
      await loadNav()
    } else if (id === 'distribution') {
      await loadDistribution()
    } else if (id === 'wechat-mp') {
      await loadWechat()
    } else if (id === 'kol') {
      S.growthLevel = ''; S.growthStatus = ''; S.growthPlatform = ''; S.growthCategory = ''; S.growthQuery = ''
      await loadGrowth('KOL')
      await loadConnectionsMeta()
      await loadConnections()
    } else if (id === 'google-leads') {
      S.growthLevel = ''; S.growthStatus = ''; S.growthPlatform = ''; S.growthCategory = ''
      await loadGrowth('GOOGLE')
    } else if (id === 'objection') {
      S.objection.view = 'diagnose'
      await loadObjection()
    }
    render()
  }

  function featureShell () {
    if (!S.state) return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    if (S.feature === 'skills') return skillsShell()
    if (S.feature === 'scrm') return scrmShell()
    if (S.feature === 'acq') return acqShell()
    if (S.feature === 'seo') return seoShell()
    if (S.feature === 'nav') return navShell()
    if (S.feature === 'distribution') return distributionShell()
    if (S.feature === 'wechat-mp') return wechatShell()
    if (S.feature === 'kol') return growthShell('KOL')
    if (S.feature === 'google-leads') return growthShell('GOOGLE')
    if (S.feature === 'objection') return objectionShell()
    return geoShell()
  }

  async function loadObjection () {
    try {
      S.objection.data = await api('objection')
    } catch (error) {
      reportError(t('common.error'), error)
      S.objection.data = { presets: [], groups: [], records: [], push: null, loadError: true }
    }
  }

  function objectionShell () {
    var data = S.objection.data
    if (!data) return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    var tabs = [['diagnose', t('obj.diagnose')], ['records', t('obj.records')], ['presets', t('obj.presets')], ['push', t('obj.pushSettings')]]
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('obj.title') }),
        h('p', { text: t('obj.hint') })
      ),
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', {
          class: 'tab' + (S.objection.view === item[0] ? ' active' : ''),
          onclick: function () { S.objection.view = item[0]; render() }
        }, item[1])
      })),
      S.objection.view === 'records'
        ? objectionRecordsView()
        : S.objection.view === 'presets'
          ? objectionPresetsView()
          : S.objection.view === 'push'
            ? objectionPushView()
            : objectionDiagnoseView()
    )
  }

  function objectionDiagnoseView () {
    var data = S.objection.data
    var enabled = (data.presets || []).filter(function (item) { return item.enabled })
    return h('div', { class: 'panel' },
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' },
          h('label', null, t('obj.objection')),
          singleSelect(enabled.map(function (item) { return { value: item.label, label: item.group + ' · ' + item.label } }), S.objection.objection, function (value) { S.objection.objection = value })
        ),
        h('div', { class: 'field' },
          h('label', null, t('obj.product')),
          h('input', { type: 'text', value: S.objection.product, onchange: function (event) { S.objection.product = event.target.value } })
        ),
        h('div', { class: 'field full' },
          h('label', null, t('obj.chatText')),
          h('textarea', { placeholder: t('obj.chatHint'), rows: 8, onchange: function (event) { S.objection.chatText = event.target.value } }, S.objection.chatText)
        ),
        h('div', { class: 'field full' },
          h('label', null, t('obj.screenshots')),
          h('div', { class: 'hint' }, t('obj.screenshotsHint'))
        )
      ),
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        inlineModelSelect(),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', disabled: S.objection.busy, onclick: function () { void runObjectionDiagnose() } },
          S.objection.busy ? t('skills.runningHint') : t('obj.diagnose'))
      )
    )
  }

  async function runObjectionDiagnose () {
    S.objection.busy = true
    render()
    try {
      var record = await api('objection/diagnose', {
        objection: S.objection.objection,
        product: S.objection.product,
        chatText: S.objection.chatText,
        model: S.aiModel
      })
      await loadObjection()
      S.objection.view = 'records'
      S.objection.chatText = ''
      toast(t('common.saved'), 'ok')
      render()
      if (record) openObjectionDetail(record.id)
    } catch (error) {
      reportError(t('common.error'), error)
    } finally {
      S.objection.busy = false
      render()
    }
  }

  function objectionRecordOf (id) {
    return ((S.objection.data && S.objection.data.records) || []).filter(function (row) { return row.id === id })[0] || null
  }

  function objectionRecordsView () {
    var rows = ((S.objection.data && S.objection.data.records) || []).filter(function (row) {
      var q = S.objection.query.trim().toLowerCase()
      if (!q) return true
      return [row.customer, row.objection, row.diagnosis, row.script, (row.tags || []).join(' ')].join('\n').toLowerCase().indexOf(q) >= 0
    })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search', placeholder: t('obj.searchPlaceholder'), value: S.objection.query, style: 'flex:1;min-width:240px',
          onchange: function (event) { S.objection.query = event.target.value; render() }
        })
      ),
      rows.length ? table([
        { title: t('obj.customer'), key: 'customer', class: 'cell-wrap cell-strong' },
        { title: t('obj.stage'), key: 'stage' },
        { title: t('obj.objection'), key: 'objection', class: 'cell-wrap' },
        { title: t('obj.tag'), render: function (row) { return (row.tags || []).join('、') } },
        { title: t('skills.createdAt'), render: function (row) { return row.createdAt ? new Date(row.createdAt).toLocaleString() : '—' } },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openObjectionDetail(row.id) } }, t('skills.view')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteObjectionRecord(row) } }, t('common.delete'))
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('obj.noRecords'))
    )
  }

  function openObjectionDetail (id) {
    var row = objectionRecordOf(id)
    if (!row) return
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var body = function (label, value) {
      return value ? h('div', { style: 'margin-top:10px' }, h('strong', null, label), h('div', { class: 'excerpt', style: 'white-space:pre-wrap' }, value)) : null
    }
    var openId = h('input', { type: 'text', placeholder: t('obj.openId') })
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal' },
        h('h3', null, row.customer || t('obj.title')),
        h('div', { class: 'muted' }, row.stage + ' · ' + row.objection),
        body(t('obj.diagnosis'), row.diagnosis),
        body(t('obj.script'), row.script),
        body(t('obj.evidence'), row.evidence),
        body(t('obj.followUp'), row.followUp),
        h('div', { class: 'field', style: 'margin-top:12px' }, h('label', null, t('obj.openId')), openId),
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn', onclick: function () { void pushObjection(row, 'wecom') } }, t('obj.pushWecom')),
          h('button', { class: 'btn', onclick: function () { void pushObjection(row, 'wechat', openId.value) } }, t('obj.pushWechat')),
          h('button', { class: 'btn primary', onclick: close }, t('common.close'))
        )
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  async function pushObjection (row, channel, openId) {
    try {
      var result = await api('objection/push', { id: row.id, channel: channel, openId: openId || '' })
      toast((result && result.note) || t('common.saved'), result && result.ok ? 'ok' : 'error')
      await loadObjection()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteObjectionRecord (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('obj.deleteRecordConfirm')))) return
    try {
      await api('objection/delete', { id: row.id })
      await loadObjection()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function objectionPresetsView () {
    var presets = ((S.objection.data && S.objection.data.presets) || [])
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('span', { class: 'muted' }, t('obj.presets')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: openObjectionPresetForm }, '＋ ' + t('obj.addPreset'))
      ),
      presets.length ? table([
        { title: t('obj.presetLabel'), key: 'label' },
        { title: t('obj.presetGroup'), key: 'group' },
        { title: t('skills.kind'), render: function (row) { return badge(row.enabled ? (row.builtin ? t('obj.builtin') : t('skills.custom')) : t('obj.disabled'), row.enabled ? (row.builtin ? 'sky' : 'green') : 'gray') } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: async function () {
                try { await api('objection/preset', { key: row.key, enabled: !row.enabled }); await loadObjection(); render() } catch (error) { reportError(t('common.error'), error) }
              } }, row.enabled ? t('common.disable') : t('common.enable')),
              row.builtin ? null : h('button', { class: 'btn small danger', onclick: async function () {
                if (!(await confirmDialog(t('confirm.deleteTitle'), t('obj.deletePresetConfirm', { label: row.label })))) return
                try { await api('objection/preset/delete', { key: row.key }); await loadObjection(); render() } catch (error) { reportError(t('common.error'), error) }
              } }, t('common.delete'))
            )
          }
        }
      ], presets) : h('div', { class: 'notice' }, t('common.none'))
    )
  }

  function openObjectionPresetForm () {
    var groups = ((S.objection.data && S.objection.data.groups) || []).map(function (group) { return { value: group, label: group } })
    openForm({
      title: t('obj.addPreset'),
      submitText: t('common.save'),
      fields: [
        { name: 'label', label: t('obj.presetLabel'), required: true },
        { name: 'group', label: t('obj.presetGroup'), type: 'select', options: groups, value: groups[0] ? groups[0].value : '' }
      ],
      onSubmit: async function (values) {
        await api('objection/preset', { label: values.label, group: values.group })
        await loadObjection()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function objectionPushView () {
    var push = (S.objection.data && S.objection.data.push) || {}
    var wecom = push.wecom || {}
    var wechat = push.wechat || {}
    var input = h('input', { type: 'text', placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…', style: 'flex:1;min-width:280px' })
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('obj.pushWecom')),
      h('div', { class: 'muted' }, wecom.configured ? (t('obj.wecomSaved') + ' · ' + (wecom.masked || '')) : t('obj.wecomWebhook')),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        input,
        h('button', { class: 'btn primary', onclick: async function () {
          try { await api('objection/push-config', { webhook: input.value }); await loadObjection(); toast(t('obj.wecomSaved'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
        } }, t('common.save')),
        wecom.configured ? h('button', { class: 'btn danger', onclick: async function () {
          try { await api('objection/push-config', { clear: true }); await loadObjection(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
        } }, t('common.delete')) : null
      ),
      h('h3', { style: 'margin:18px 0 6px' }, t('obj.pushWechat')),
      h('div', { class: 'muted' }, t('obj.wechatHint')),
      h('div', { class: 'muted', style: 'margin-top:6px' },
        (wechat.appConfigured ? 'AppID ' + t('common.saved') : 'AppID ' + t('common.none')) + ' · ' +
        (wechat.secret && wechat.secret.configured ? 'AppSecret ' + (wechat.secret.masked || t('common.saved')) : 'AppSecret ' + t('common.none')))
    )
  }

  async function loadProject () {
    if (!S.projectId) { S.projectData = null; S.report = null; return }
    try {
      S.projectData = await api('project?id=' + S.projectId)
      S.auto = S.projectData.auto || null
      S.report = await api('report?projectId=' + S.projectId + '&batchId=' + (S.batchId || 0))
      if (S.geoView === 'batchDetail') await loadObservations(S.batchId)
    } catch (error) {
      reportError(t('error.loadProject', { message: error.message || String(error) }), error)
    }
  }

  async function loadReport (batchId) {
    if (!S.projectId) return
    S.batchId = batchId || 0
    try {
      S.report = await api('report?projectId=' + S.projectId + '&batchId=' + S.batchId)
      render()
    } catch (error) { reportError(t('error.loadProject', { message: error.message || String(error) }), error) }
  }

  async function loadObservations (batchId) {
    if (!batchId) { S.observations = []; return }
    try {
      S.observations = await api('observations?batchId=' + batchId)
      render()
    } catch (error) { reportError(t('error.loadProject', { message: error.message || String(error) }), error) }
  }

  async function selectProject (id) {
    S.projectId = Number(id)
    S.batchId = 0
    S.projectData = null
    S.report = null
    S.observations = []
    await loadProject()
    render()
  }

  function currentFeature () {
    return ((S.state && S.state.features) || []).filter(function (feature) { return feature.id === S.feature })[0] || null
  }

  function backToOverview () {
    S.view = 'overview'
    if (IS_SETTINGS) window.history.replaceState({}, '', '/marketing')
    render()
  }

  function header () {
    var feature = currentFeature()
    var inSettings = S.view === 'settings'
    return h('header', { class: 'topbar' },
      h('div', { class: 'brand' },
        h('div', { class: 'logo' }, 'M'),
        h('div', null, h('h1', { text: t('title') }), h('p', { text: inSettings ? t('settings.title') : t('subtitle') }))
      ),
      h('div', { class: 'topnav' },
        S.view === 'feature' && feature && !inSettings ? h('span', { class: 'muted' }, feature.name) : null,
        (S.view === 'feature' || S.view === 'settings')
          ? h('button', { class: 'btn small', onclick: backToOverview }, '← ' + t('common.back'))
          : null,
        h('button', {
          class: 'btn small' + (inSettings ? ' primary' : ''),
          'aria-current': inSettings ? 'page' : undefined,
          onclick: openSettingsView
        }, t('nav.settings'))
      )
    )
  }

  function overview () {
    var features = (S.state && S.state.features) || []
    var groups = [
      { key: 'acquisition', label: t('group.acquisition'), desc: t('group.acquisitionDesc') },
      { key: 'content', label: t('group.content'), desc: t('group.contentDesc') },
      { key: 'data', label: t('group.data'), desc: t('group.dataDesc') },
      { key: 'touch', label: t('group.touch'), desc: t('group.touchDesc') }
    ]
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('overview.heroTitle') }),
        h('p', { text: t('overview.heroDesc') }),
        h('div', { class: 'meta' },
          h('span', { class: 'pill' }, t('overview.standalone')),
          h('span', { class: 'pill' }, t('overview.local') + ': ' + ((S.state && S.state.meta && S.state.meta.dataDir) || '—'))
        )
      ),
      h('div', { class: 'card-groups' }, groups.map(function (group) {
        var rows = features.filter(function (feature) { return (feature.group || 'content') === group.key })
        var collapsed = !!MKT_GROUP_COLLAPSED[group.key]
        return h('section', { key: group.key, class: 'card-group' },
          h('button', { class: 'group-head', onclick: function () { toggleMktGroup(group.key) } },
            h('span', { class: 'group-caret' }, collapsed ? '▸' : '▾'),
            h('span', { class: 'group-title' }, group.label),
            h('span', { class: 'group-count' }, String(rows.length)),
            h('span', { class: 'muted', style: 'margin-left:2px' }, group.desc)
          ),
          collapsed ? null : rows.length
            ? h('div', { class: 'feature-grid' }, rows.map(function (feature) {
              return h('article', { class: 'feature-card' },
                h('div', { class: 'tagline' }, feature.status === 'ready' ? 'READY' : feature.status),
                h('h3', { text: feature.name }),
                h('p', { text: feature.description }),
                h('div', { class: 'tags' }, (feature.tags || []).map(function (tag) { return h('span', { class: 'pill' }, tag) })),
                h('div', { class: 'actions' },
                  h('button', {
                    class: 'btn primary',
                    onclick: function () { void openFeature(feature.id) }
                  }, t('overview.open'))
                )
              )
            }))
            : h('div', { class: 'notice' }, t('group.empty'))
        )
      }))
    )
  }

  // 分组折叠状态（本机记忆），与智慧分析的折叠交互一致。
  var MKT_GROUP_COLLAPSED = (function () {
    try { return JSON.parse(window.localStorage.getItem('marketing.groups.collapsed') || '{}') } catch (error) { return {} }
  })()
  function toggleMktGroup (key) {
    MKT_GROUP_COLLAPSED[key] = !MKT_GROUP_COLLAPSED[key]
    try { window.localStorage.setItem('marketing.groups.collapsed', JSON.stringify(MKT_GROUP_COLLAPSED)) } catch (error) { /* 隐私模式下只影响记忆 */ }
    render()
  }

  function projectToolbar () {
    var projects = (S.state && S.state.projects) || []
    return h('div', { class: 'toolbar' },
      h('label', { class: 'muted' }, t('geo.projects')),
      h('select', {
        value: S.projectId || '',
        onchange: function (event) { void selectProject(event.target.value) }
      }, projects.map(function (project) {
        return h('option', { value: project.id, selected: project.id === S.projectId }, project.brand + (project.industry ? '（' + project.industry + '）' : ''))
      })),
      h('button', { class: 'btn primary', onclick: function () { openProjectForm(null) } }, '＋ ' + t('geo.newProject')),
      S.projectData ? h('button', { class: 'btn', onclick: function () { openProjectForm(S.projectData.project) } }, t('geo.projectSettings')) : null,
      S.projectData ? h('button', { class: 'btn danger', onclick: function () { deleteProject() } }, t('geo.deleteProject')) : null
    )
  }

  function geoSummary () {
    var project = S.projectData && S.projectData.project
    if (!project) return null
    return h('div', { class: 'notice' },
      t('geo.summary', {
        brand: project.brand,
        industry: project.industry || t('geo.noIndustry'),
        competitors: (project.competitors || []).join(' / ') || t('geo.noCompetitors'),
        platforms: (project.platforms || []).join(' / ') || t('geo.noPlatforms')
      })
    )
  }

  function geoShell () {
    if (!S.state) return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    if (!(S.state.projects || []).length) {
      return h('main', { class: 'page' },
        projectToolbar(),
        h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('geo.noProject')))
      )
    }
    return h('main', { class: 'page' },
      projectToolbar(),
      geoSummary(),
      h('div', { class: 'tabs' }, [
        ['report', t('geo.report')], ['questions', t('geo.questions')], ['batches', t('geo.batches')],
        ['topics', t('geo.topics')], ['press', t('geo.press')]
      ].map(function (item) {
        return h('button', {
          class: 'tab' + (S.geoView === item[0] || (S.geoView === 'batchDetail' && item[0] === 'batches') ? ' active' : ''),
          onclick: function () {
            S.geoView = item[0]
            if (item[0] === 'report') void loadReport(S.batchId)
            else render()
          }
        }, item[1])
      })),
      geoViewContent()
    )
  }

  function geoViewContent () {
    if (!S.projectData) return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('common.loading')))
    if (S.geoView === 'report') return reportView()
    if (S.geoView === 'questions') return questionsView()
    if (S.geoView === 'batches') return batchesView()
    if (S.geoView === 'batchDetail') return batchDetailView()
    if (S.geoView === 'topics') return topicsView()
    if (S.geoView === 'press') return pressView()
    return h('div')
  }

  function stat (label, value, hint) {
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' }, value),
      hint ? h('div', { class: 'hint' }, hint) : null
    )
  }

  function table (columns, rows) {
    var head = h('tr', null, columns.map(function (column) { return h('th', null, column.title) }))
    var body = rows.length
      ? rows.map(function (row, index) {
        return h('tr', null, columns.map(function (column) {
          var value = column.render ? column.render(row, index) : row[column.key]
          return h('td', { class: column.class || '' }, value === null || value === undefined || value === '' ? t('common.none') : value)
        }))
      })
      : [h('tr', null, h('td', { class: 'empty', colspan: columns.length }, t('common.none')))]
    return h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('thead', null, head), h('tbody', null, body)))
  }

  function pct (value) {
    if (value === null || value === undefined) return '—'
    return (value * 100).toFixed(1) + '%'
  }

  function score (value) {
    if (value === null || value === undefined) return '—'
    return Number(value).toFixed(1)
  }

  function tierTone (tier) {
    if (tier === '优') return 'green'
    if (tier === '良') return 'sky'
    if (tier === '中') return 'orange'
    return 'red'
  }

  function priorityTone (priority) {
    if (priority === 'P0') return 'red'
    if (priority === 'P1') return 'orange'
    return 'gray'
  }

  function reportView () {
    if (!S.report) return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('report.loading')))
    var report = S.report
    if (!report.current) {
      return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('report.noBatch')))
    }
    var current = report.current
    var m = report.metrics
    var prev = report.prevMetrics
    var simulated = current.dataNature !== 'real'
    var batchBar = h('div', { class: 'toolbar' },
      h('span', { class: 'muted' }, t('report.batch')),
      h('select', {
        value: current.id,
        onchange: function (event) { void loadReport(Number(event.target.value)) }
      }, report.batches.map(function (batch) {
        return h('option', {
          value: batch.id,
          selected: batch.id === current.id
        }, batch.periodLabel + '（' + (batch.dataNature === 'real' ? t('batch.real') : t('batch.simulated')) + ' · ' + (batch.observationCount || 0) + '）')
      })),
      badge(simulated ? t('batch.simulated') : t('batch.real'), simulated ? 'orange' : 'green'),
      h('span', { class: 'muted' }, report.baseline && report.baseline.id !== current.id
        ? t('report.baseline') + ': ' + report.baseline.periodLabel
        : t('report.firstBaseline')),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', disabled: !m || !m.total, onclick: function () { void copyReport() } }, t('report.copy')),
      h('button', { class: 'btn', onclick: function () { exportGeoReportJson() } }, t('report.exportJson')),
      h('button', { class: 'btn', disabled: !(report.gaps || []).length, onclick: function () { exportGeoReportCsv() } }, t('report.exportCsv'))
    )
    if (!m || !m.total) {
      return h('div', null,
        batchBar,
        h('div', { class: 'notice warn' }, t('report.noObservation')),
        h('button', { class: 'btn primary', onclick: function () { S.geoView = 'batches'; render() } }, '＋ ' + t('report.goRecord'))
      )
    }
    return h('div', null,
      batchBar,
      h('div', { class: 'notice' + (simulated ? ' warn' : '') },
        h('strong', null, t('report.summary')),
        h('ol', { class: 'summary-list' }, (report.summary || []).map(function (line) { return h('li', null, line) }))
      ),
      h('div', { class: 'stat-grid' },
        stat(t('report.exposure'), h('span', null, score(m.exposureScore) + ' ', badge(m.tier, tierTone(m.tier))), t('report.metricHint')),
        stat(t('report.mentionRate'), pct(m.mentionRate), prev ? t('report.prev', { value: pct(prev.mentionRate) }) : t('report.firstBaseline')),
        stat(t('report.listRate'), pct(m.listRate), prev ? t('report.prev', { value: pct(prev.listRate) }) : t('report.firstBaseline')),
        stat(t('report.avgRank'), m.avgRank === null ? t('report.noRank') : t('report.rankValue', { value: score(m.avgRank) }), prev && prev.avgRank !== null ? t('report.prev', { value: t('report.rankValue', { value: score(prev.avgRank) }) }) : ''),
        stat(t('report.citationQuality'), score(m.citationQuality), '报告/官网/百科=100，评测/社区=60，无引用=30'),
        stat(t('report.samples'), m.total + ' ' + t('unit.items'), '点名 ' + m.mentioned + ' · 负面 ' + m.negative)
      ),
      h('h3', { class: 'section-title' }, t('report.platformTable')),
      table([
        { title: t('report.platform'), key: 'platform', class: 'cell-strong' },
        { title: t('report.total'), key: 'total' },
        { title: t('report.mentioned'), key: 'mentioned' },
        { title: t('report.listed'), key: 'listed' },
        { title: t('report.avgRank'), render: function (row) { return row.avgRank === null ? t('report.noRank') : score(row.avgRank) } },
        { title: t('report.topCitation'), key: 'topCitation' },
        { title: t('report.note'), render: function (row) { return row.tip ? badge(row.tip, 'orange') : '—' } }
      ], report.platforms || []),
      h('h3', { class: 'section-title' }, t('report.competitorTable')),
      (report.competitors || []).length
        ? table([
          { title: t('report.competitor'), key: 'name', class: 'cell-strong' },
          { title: t('report.mentionRate'), render: function (row) { return row.mentionRate + '%' } },
          { title: t('report.coverGap'), render: function (row) { return row.coverGap ? badge(row.coverGap, 'red') : '0' } }
        ], report.competitors)
        : h('div', { class: 'notice' }, t('report.noCompetitors')),
      h('h3', { class: 'section-title' }, t('report.gaps')),
      h('p', { class: 'muted' }, t('report.gapHint')),
      (report.gaps || []).length
        ? table([
          { title: t('report.priority'), render: function (row) { return badge(row.priority, priorityTone(row.priority)) } },
          { title: t('report.gapType'), key: 'gapType' },
          { title: t('report.question'), key: 'text', class: 'cell-wrap' },
          { title: t('report.questionType'), key: 'type' },
          { title: t('report.platforms'), render: function (row) { return (row.platforms || []).join(' / ') } },
          { title: t('report.detail'), key: 'detail', class: 'cell-wrap' },
          { title: t('report.suggestForm'), key: 'suggestForm' },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('button', { class: 'btn small primary', onclick: function () { addTopicFromGap(row) } }, t('report.addTopic'))
            }
          }
        ], report.gaps)
        : h('div', { class: 'notice ok' }, t('report.noGaps')),
      h('h3', { class: 'section-title' }, t('report.actions')),
      table([
        { title: t('report.priority'), render: function (row) { return badge(row.priority, priorityTone(row.priority)) } },
        { title: t('report.action'), key: 'action', class: 'cell-wrap' },
        { title: t('report.skill'), key: 'skill' },
        { title: t('report.owner'), key: 'owner' },
        { title: t('report.due'), key: 'due' }
      ], report.actions || [])
    )
  }

  function reportMarkdown () {
    var report = S.report
    if (!report || !report.current) return ''
    var m = report.metrics
    var lines = [
      '# GEO 效果报告 · ' + report.project.brand,
      '',
      '- 采集批次：' + report.current.periodLabel,
      '- 回答样本：' + m.total + ' 条（点名 ' + m.mentioned + ' 条）',
      '',
      '## 核心指标',
      '- 曝光效果分数：' + score(m.exposureScore) + '（' + m.tier + '）',
      '- 提及率：' + pct(m.mentionRate),
      '- 上榜率：' + pct(m.listRate),
      '- 平均排名：' + (m.avgRank === null ? '无上榜样本' : '第 ' + score(m.avgRank) + ' 位'),
      '- 引用质量得分：' + score(m.citationQuality),
      '- 负面提及率：' + pct(m.negativeRate),
      '',
      '## 结论摘要'
    ]
    ;(report.summary || []).forEach(function (line, index) { lines.push((index + 1) + '. ' + line) })
    lines.push('', '## 分平台摘要', '| 平台 | 回答条数 | 点名条数 | 上榜条数 | 平均排名 | 主要引用题材 |', '| --- | --- | --- | --- | --- | --- |')
    ;(report.platforms || []).forEach(function (row) {
      lines.push('| ' + row.platform + ' | ' + row.total + ' | ' + row.mentioned + ' | ' + row.listed + ' | ' + (row.avgRank === null ? '—' : score(row.avgRank)) + ' | ' + row.topCitation + ' |')
    })
    lines.push('', '## 可见度缺口与机会点', '| 优先级 | 缺口类型 | 监控问题 | 缺口说明 | 建议内容形态 |', '| --- | --- | --- | --- | --- |')
    if ((report.gaps || []).length) {
      report.gaps.forEach(function (row) { lines.push('| ' + row.priority + ' | ' + row.gapType + ' | ' + row.text + ' | ' + row.detail + ' | ' + row.suggestForm + ' |') })
    } else lines.push('| — | — | — | 本轮未发现明显缺口 | — |')
    lines.push('', '## 下一步动作清单', '| 优先级 | 动作 | 负责角色 | 建议时限 |', '| --- | --- | --- | --- |')
    ;(report.actions || []).forEach(function (row) { lines.push('| ' + row.priority + ' | ' + row.action + ' | ' + row.owner + ' | ' + row.due + ' |') })
    return lines.join('\n')
  }

  function exportGeoReportJson () {
    if (!S.report) return
    downloadText('geo-report.json', JSON.stringify(S.report, null, 2), 'application/json')
  }

  function exportGeoReportCsv () {
    if (!S.report) return
    var rows = [[
      t('report.priority'), t('report.gapType'), t('report.question'), t('report.questionType'),
      t('report.platforms'), t('report.detail'), t('report.suggestForm')
    ]]
    ;(S.report.gaps || []).forEach(function (gap) {
      rows.push([gap.priority, gap.gapType, gap.text, gap.type, (gap.platforms || []).join(' / '), gap.detail, gap.suggestForm])
    })
    downloadText('geo-gaps.csv', csvText(rows), 'text/csv;charset=utf-8')
  }

  async function copyReport () {
    try {
      await navigator.clipboard.writeText(reportMarkdown())
      toast(t('report.copied'), 'ok')
    } catch (error) { toast(t('report.copyFailed'), 'error') }
  }

  function openProjectForm (project) {
    var meta = (S.state && S.state.meta) || {}
    openForm({
      title: project ? t('geo.projectSettings') : t('geo.newProject'),
      submitText: t('common.save'),
      fields: [
        { name: 'brand', label: '品牌名称 *', value: project ? project.brand : '', required: true },
        { name: 'brand_aliases', label: '品牌别名（逗号分隔）', value: project ? project.brandAliases : '' },
        { name: 'industry', label: '所属行业', value: project ? project.industry : '' },
        { name: 'competitors', label: '竞品名称（逗号分隔）', value: project ? (project.competitors || []).join(',') : '' },
        { name: 'platforms', label: '监控平台', type: 'multiselect', value: project ? project.platforms : (meta.platforms || []), options: (meta.platforms || []).map(function (item) { return { value: item, label: item } }) },
        { name: 'note', label: '备注', type: 'textarea', value: project ? project.note : '' }
      ],
      onSubmit: async function (values) {
        if (project) await api('project/update', Object.assign({ id: project.id }, values))
        else {
          var created = await api('project/create', values)
          S.projectId = created.id
        }
        setState(await api('state'))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteProject () {
    var project = S.projectData && S.projectData.project
    if (!project) return
    var ok = await confirmDialog(t('confirm.deleteTitle'), '确认删除项目「' + project.brand + '」？其问题、批次、观测与选题一并删除，且不可恢复。')
    if (!ok) return
    try {
      await api('project/delete', { id: project.id })
      S.projectId = null
      S.projectData = null
      S.report = null
      setState(await api('state'))
      if (S.state.projects.length) S.projectId = S.state.projects[0].id
      if (S.projectId) await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function questionsView () {
    var data = S.projectData
    var rows = data.questions || []
    var meta = S.state.meta || {}
    var quota = (meta.questionTypes || []).map(function (item) {
      var count = rows.filter(function (row) { return row.type === item.type }).length
      return item.type + ' ' + count + '/' + item.target + '（' + item.share + '%）'
    }).join(' · ')
    return h('div', null,
      h('div', { class: 'notice' }, t('question.quota', { quota: quota })),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openQuestionForm(null) } }, '＋ ' + t('question.add')),
        h('span', { class: 'muted' }, t('question.count', { count: rows.length }))
      ),
      table([
        { title: t('question.seq'), key: 'seq' },
        { title: t('question.text'), key: 'text', class: 'cell-wrap' },
        { title: t('question.type'), key: 'type' },
        { title: t('question.scenario'), key: 'scenario' },
        { title: t('question.expectedForm'), key: 'expectedAnswerForm' },
        { title: t('question.priority'), render: function (row) { return badge(row.priority, priorityTone(row.priority)) } },
        {
          title: t('question.status'),
          render: function (row) { return row.status === 'ACTIVE' ? badge(t('question.active'), 'green') : badge(t('question.retired'), 'gray') }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openQuestionForm(row) } }, t('common.edit')),
              h('button', {
                class: 'btn small',
                onclick: function () { void toggleQuestion(row) }
              }, row.status === 'ACTIVE' ? t('question.retire') : t('question.enable')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteQuestion(row) } }, t('common.delete'))
            )
          }
        }
      ], rows)
    )
  }

  function openQuestionForm (question) {
    var meta = S.state.meta || {}
    openForm({
      title: question ? t('common.edit') : t('question.add'),
      submitText: t('common.save'),
      fields: [
        { name: 'text', label: t('question.text') + ' *', value: question ? question.text : '', required: true },
        { name: 'type', label: t('question.type'), type: 'select', value: question ? question.type : '品类词', options: (meta.questionTypes || []).map(function (item) { return { value: item.type, label: item.type } }) },
        { name: 'priority', label: t('question.priority'), type: 'select', value: question ? question.priority : 'P1', options: ['P0', 'P1', 'P2'].map(function (item) { return { value: item, label: item } }) },
        { name: 'scenario', label: t('question.scenario'), value: question ? question.scenario : '' },
        { name: 'expected_answer_form', label: t('question.expectedForm'), value: question ? question.expectedAnswerForm : '' }
      ],
      onSubmit: async function (values) {
        if (question) await api('question/update', Object.assign({ id: question.id }, values))
        else await api('question/create', Object.assign({ projectId: S.projectId }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function toggleQuestion (question) {
    var retiring = question.status === 'ACTIVE'
    var ok = await confirmDialog(
      retiring ? t('question.retire') : t('question.enable'),
      t(retiring ? 'question.retireConfirm' : 'question.enableConfirm', { text: question.text })
    )
    if (!ok) return
    try {
      await api('question/update', { id: question.id, status: retiring ? 'RETIRED' : 'ACTIVE' })
      await loadProject()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteQuestion (question) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('question.deleteConfirm', { text: question.text })))) return
    try {
      await api('question/delete', { id: question.id })
      await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function autoCard () {
    var auto = S.auto
    if (!auto) return null
    var run = auto.currentRun
    return h('div', { class: 'auto-card' },
      h('div', { class: 'row' },
        h('strong', null, auto.enabled ? t('batch.autoOn', { week: auto.weekLabel }) : t('batch.autoOff')),
        badge(auto.enabled ? t('question.active') : t('common.none'), auto.enabled ? 'green' : 'gray'),
        h('div', { class: 'spacer' }),
        h('button', {
          class: 'btn' + (auto.enabled ? ' danger' : ' primary'),
          onclick: function () { void toggleAuto(!auto.enabled) }
        }, auto.enabled ? t('batch.autoDisable') : t('batch.autoEnable')),
        h('button', { class: 'btn', onclick: function () { void collectNow() } }, t('batch.collectNow')),
        auto.enabled && run && (run.status === 'PENDING' || run.status === 'RUNNING')
          ? h('button', { class: 'btn danger', onclick: function () { void cancelRun(run.id) } }, t('batch.cancel'))
          : null
      ),
      h('div', { class: 'muted', style: 'margin-top:8px' }, t('batch.autoHint')),
      h('div', { class: 'muted', style: 'margin-top:6px' },
        t('batch.plan') + ': ' + auto.questionCount + ' × ' + auto.usablePlatforms.length + ' = ' + auto.plannedPerRun + ' ' + t('unit.items')
        + ' · ' + t('batch.window') + ': ' + (auto.windowStart ? new Date(auto.windowStart).toLocaleString() : t('common.none'))
      ),
      auto.usablePlatforms.length
        ? h('div', { class: 'muted' }, t('batch.usable', { value: auto.usablePlatforms.join(' / ') }) + (auto.skippedPlatforms.length ? ' · ' + t('batch.skipped', { value: auto.skippedPlatforms.join('、') }) : ''))
        : h('div', { class: 'notice warn', style: 'margin-top:8px' }, t('batch.needBind')),
      run ? h('div', { class: 'progress' },
        badge(t('batch.currentRun') + ': ' + run.periodLabel, run.status === 'RUNNING' ? 'sky' : 'gray'),
        badge(t('batch.plan') + ' ' + run.planned, 'gray'),
        badge(t('batch.done') + ' ' + run.done, 'green'),
        badge(t('batch.failed') + ' ' + run.failed, 'red'),
        badge(t('batch.pending') + ' ' + run.pending, 'orange'),
        run.lastError ? h('span', { class: 'muted' }, run.lastError) : null
      ) : null
    )
  }

  async function toggleAuto (enabled) {
    if (enabled && !(await confirmDialog(t('batch.autoEnable'), t('batch.startConfirm')))) return
    try {
      S.auto = await api('project/auto', { id: S.projectId, enabled: enabled })
      await loadProject()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('error.collect', { message: error.message || String(error) }), error) }
  }

  async function collectNow () {
    if (!(await confirmDialog(t('batch.collectNow'), t('batch.collectConfirm')))) return
    try {
      S.auto = await api('project/collect', { id: S.projectId })
      toast(t('common.saved'), 'ok')
      render()
      setTimeout(function () { void loadProject().then(render) }, 2500)
    } catch (error) { reportError(t('error.collect', { message: error.message || String(error) }), error) }
  }

  async function cancelRun (runId) {
    try {
      await api('collect/cancel', { runId: runId })
      await loadProject()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('error.collect', { message: error.message || String(error) }), error) }
  }

  function batchesView () {
    var data = S.projectData
    var rows = data.batches || []
    return h('div', null,
      autoCard(),
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('button', { class: 'btn primary', onclick: function () { openBatchForm(null) } }, '＋ ' + t('batch.add')),
        h('span', { class: 'muted' }, t('batch.count', { count: rows.length }))
      ),
      table([
        { title: t('batch.period'), key: 'periodLabel', class: 'cell-strong' },
        { title: t('batch.channel'), render: function (row) { return badge(row.channel === 'C' ? t('batch.channelC') : row.channel === 'B' ? t('batch.channelB') : t('batch.channelA'), row.channel === 'C' ? 'sky' : 'gray') } },
        { title: t('batch.nature'), render: function (row) { return badge(row.dataNature === 'real' ? t('batch.real') : t('batch.simulated'), row.dataNature === 'real' ? 'green' : 'orange') } },
        { title: t('batch.platforms'), render: function (row) { return (row.platforms || []).join(' / ') } },
        { title: t('batch.observations'), key: 'observationCount' },
        { title: t('batch.note'), key: 'note', class: 'cell-wrap' },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small primary', onclick: function () { enterBatch(row) } }, t('batch.record')),
              h('button', { class: 'btn small', onclick: function () { openBatchForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteBatch(row) } }, t('common.delete'))
            )
          }
        }
      ], rows)
    )
  }

  function openBatchForm (batch) {
    var meta = S.state.meta || {}
    openForm({
      title: batch ? t('common.edit') : t('batch.add'),
      submitText: t('common.save'),
      fields: [
        { name: 'period_label', label: t('batch.period') + ' *', value: batch ? batch.periodLabel : '', placeholder: t('batch.periodPlaceholder'), required: true },
        { name: 'channel', label: t('batch.channel'), type: 'select', value: batch ? batch.channel : 'A', options: [{ value: 'A', label: t('batch.channelA') }, { value: 'B', label: t('batch.channelB') }, { value: 'C', label: t('batch.channelC') }] },
        { name: 'data_nature', label: t('batch.nature'), type: 'select', value: batch ? batch.dataNature : 'simulated', options: [{ value: 'simulated', label: t('batch.simulated') }, { value: 'real', label: t('batch.real') }] },
        { name: 'platforms', label: t('batch.platforms'), type: 'multiselect', value: batch ? batch.platforms : (meta.platforms || []), options: (meta.platforms || []).map(function (item) { return { value: item, label: item } }) },
        { name: 'note', label: t('batch.note'), type: 'textarea', value: batch ? batch.note : '' }
      ],
      onSubmit: async function (values) {
        if (batch) await api('batch/update', Object.assign({ id: batch.id }, values))
        else await api('batch/create', Object.assign({ projectId: S.projectId }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteBatch (batch) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('batch.deleteConfirm', { period: batch.periodLabel, count: batch.observationCount || 0 })))) return
    try {
      await api('batch/delete', { id: batch.id })
      await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function enterBatch (batch) {
    S.batchId = batch.id
    S.geoView = 'batchDetail'
    void loadObservations(batch.id)
  }

  function batchDetailView () {
    var data = S.projectData
    var batch = (data.batches || []).find(function (item) { return item.id === S.batchId })
    if (!batch) { S.geoView = 'batches'; return batchesView() }
    var questions = data.questions || []
    var active = questions.filter(function (item) { return item.status === 'ACTIVE' })
    var platforms = batch.platforms.length ? batch.platforms : ((S.state.meta && S.state.meta.platforms) || [])
    var coveredQuestions = new Set(S.observations.map(function (row) { return row.questionId })).size
    var coveredPlatforms = new Set(S.observations.map(function (row) { return row.platform })).size
    var recorded = new Set(S.observations.map(function (row) { return row.questionId + '|' + row.platform }))
    var pending = 0
    active.forEach(function (question) {
      platforms.forEach(function (platform) { if (!recorded.has(question.id + '|' + platform)) pending += 1 })
    })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', onclick: function () { S.geoView = 'batches'; render() } }, '← ' + t('common.back')),
        badge(batch.periodLabel, 'gray'),
        badge(batch.dataNature === 'real' ? t('batch.real') : t('batch.simulated'), batch.dataNature === 'real' ? 'green' : 'orange'),
        h('button', { class: 'btn primary', onclick: function () { openObservationForm(batch, null) } }, '＋ ' + t('batch.addObservation')),
        h('span', { class: 'muted' }, t('batch.coverage', { rows: S.observations.length, questions: coveredQuestions + '/' + active.length, platforms: coveredPlatforms + '/' + platforms.length })),
        pending ? h('span', { class: 'muted' }, t('batch.pendingGroups', { count: pending })) : h('span', { class: 'muted' }, t('batch.fullyCovered'))
      ),
      table([
        { title: t('observation.question'), key: 'questionText', class: 'cell-wrap' },
        { title: t('observation.platform'), key: 'platform' },
        { title: t('observation.mentioned'), render: function (row) { return row.brandMentioned ? badge(t('observation.mentionedYes'), 'green') : badge(t('observation.mentionedNo'), 'gray') } },
        { title: t('observation.rank'), render: function (row) { return row.rankPosition ? '#' + row.rankPosition : '—' } },
        { title: t('observation.sentiment'), key: 'sentiment' },
        { title: t('observation.citationGenre'), key: 'citationGenre' },
        { title: t('observation.citationDomains'), key: 'citationDomains' },
        { title: t('observation.modelVersion'), key: 'modelVersion' },
        {
          title: t('observation.excerpt'),
          class: 'cell-wrap',
          render: function (row) {
            if (!row.answerExcerpt) return '—'
            return h('details', null, h('summary', { class: 'muted' }, '查看'), h('div', { class: 'excerpt' }, row.answerExcerpt))
          }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openObservationForm(batch, row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteObservation(row) } }, t('common.delete'))
            )
          }
        }
      ], S.observations)
    )
  }

  function observationFormFields (batch, row) {
    var meta = S.state.meta || {}
    var questions = (S.projectData.questions || []).filter(function (item) { return item.status === 'ACTIVE' || (row && item.id === row.questionId) })
    var platforms = batch.platforms.length ? batch.platforms : (meta.platforms || [])
    return [
      { name: 'question_id', label: t('observation.question') + ' *', type: 'select', value: row ? row.questionId : '', required: true, options: questions.map(function (item) { return { value: item.id, label: item.type + '｜' + item.text } }) },
      { name: 'platform', label: t('observation.platform') + ' *', type: 'select', value: row ? row.platform : '', required: true, options: platforms.map(function (item) { return { value: item, label: item } }) },
      { name: 'brand_mentioned', label: t('observation.mentioned'), type: 'select', value: row ? String(row.brandMentioned) : '0', options: [{ value: '1', label: t('observation.mentionedYes') }, { value: '0', label: t('observation.mentionedNo') }] },
      { name: 'rank_position', label: t('observation.rank'), type: 'number', value: row && row.rankPosition ? row.rankPosition : '', min: 1 },
      { name: 'sentiment', label: t('observation.sentiment'), type: 'select', value: row ? row.sentiment : '中性', options: (meta.sentiments || []).map(function (item) { return { value: item, label: item } }) },
      { name: 'citation_genre', label: t('observation.citationGenre'), type: 'select', value: row ? row.citationGenre : '无', options: (meta.citationGenres || []).map(function (item) { return { value: item, label: item } }) },
      { name: 'citation_domains', label: t('observation.citationDomains'), value: row ? row.citationDomains : '' },
      { name: 'model_version', label: t('observation.modelVersion'), value: row ? row.modelVersion : '' },
      { name: 'answer_excerpt', label: t('observation.excerpt'), type: 'textarea', value: row ? row.answerExcerpt : '', full: true }
    ]
  }

  function openObservationForm (batch, row) {
    openForm({
      title: row ? t('observation.edit') : t('observation.add'),
      submitText: t('common.save'),
      fields: observationFormFields(batch, row),
      onSubmit: async function (values) {
        if (row) await api('observation/update', Object.assign({ id: row.id }, values))
        else await api('observation/create', Object.assign({ batchId: batch.id }, values))
        await loadProject()
        await loadObservations(batch.id)
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteObservation (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('observation.deleteConfirm', { question: row.questionText, platform: row.platform })))) return
    try {
      await api('observation/delete', { id: row.id })
      await loadProject()
      await loadObservations(S.batchId)
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function addTopicFromGap (gap) {
    S.geoView = 'topics'
    render()
    setTimeout(function () {
      openTopicForm({
        title: gap.text,
        gapType: gap.gapType,
        questionId: gap.questionId,
        platformCount: (gap.platforms || []).length,
        gapScore: gap.gapType === '引用真空点' || gap.gapType === '品牌被错误描述点' ? 9 : gap.gapType === '竞品覆盖点' ? 7 : gap.gapType === '名次缺口' ? 5 : 4,
        citableScore: 8,
        businessScore: gap.type === '品牌词' ? 4 : gap.type === '竞品对比词' ? 7 : 9,
        supplyScore: 6,
        styleBonus: 0,
        status: 'CANDIDATE',
        blacklisted: false,
        note: '由「' + gap.gapType + '」缺口生成：' + gap.detail + '（涉及 ' + (gap.platforms || []).join(' / ') + '）'
      }, true)
    }, 0)
  }

  function topicsView () {
    var rows = S.projectData.topics || []
    var questions = S.projectData.questions || []
    return h('div', null,
      h('div', { class: 'notice' }, t('topic.formula')),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openTopicForm(null, false) } }, '＋ ' + t('topic.add')),
        h('span', { class: 'muted' }, t('topic.count', { count: rows.length }))
      ),
      table([
        { title: t('topic.title'), key: 'title', class: 'cell-wrap cell-strong' },
        { title: t('topic.gapType'), key: 'gapType' },
        {
          title: t('topic.questionLink'),
          render: function (row) {
            var question = questions.find(function (item) { return item.id === row.questionId })
            return question ? question.text : '—'
          }
        },
        { title: t('topic.platformCount'), key: 'platformCount' },
        { title: t('topic.scores'), render: function (row) { return row.gapScore + ' / ' + row.citableScore + ' / ' + row.businessScore + ' / ' + row.supplyScore } },
        { title: t('topic.styleBonus'), key: 'styleBonus' },
        { title: t('topic.total'), render: function (row) { return row.blacklisted ? badge('0', 'red') : h('strong', null, score(row.totalScore)) } },
        {
          title: t('topic.status'),
          render: function (row) {
            var tone = row.status === 'SELECTED' ? 'green' : row.status === 'REJECTED' ? 'red' : 'gray'
            var label = row.status === 'SELECTED' ? t('topic.selected') : row.status === 'REJECTED' ? t('topic.rejected') : t('topic.candidate')
            return badge(label, tone)
          }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openTopicForm(row, false) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteTopic(row) } }, t('common.delete'))
            )
          }
        }
      ], rows)
    )
  }

  function openTopicForm (source, preset) {
    var meta = S.state.meta || {}
    var row = source && source.id ? source : null
    var value = source || {}
    var questions = S.projectData.questions || []
    openForm({
      title: row ? t('common.edit') : t('topic.add'),
      submitText: t('common.save'),
      notice: preset ? t('topic.presetNotice') : '',
      fields: [
        { name: 'title', label: t('topic.title') + ' *', value: value.title || '', required: true, full: true },
        { name: 'gap_type', label: t('topic.gapType'), type: 'select', value: value.gapType || '引用真空点', options: (meta.gapTypes || []).map(function (item) { return { value: item, label: item } }) },
        { name: 'question_id', label: t('topic.questionLink') + '（' + t('topic.questionOptional') + '）', type: 'select', value: value.questionId || '', options: [{ value: '', label: t('common.none') }].concat(questions.map(function (item) { return { value: item.id, label: item.type + '｜' + item.text } })) },
        { name: 'gap_score', label: t('topic.gapScore'), type: 'number', value: value.gapScore || 0, min: 0, max: 10 },
        { name: 'citable_score', label: t('topic.citableScore'), type: 'number', value: value.citableScore || 0, min: 0, max: 10 },
        { name: 'business_score', label: t('topic.businessScore'), type: 'number', value: value.businessScore || 0, min: 0, max: 10 },
        { name: 'supply_score', label: t('topic.supplyScore'), type: 'number', value: value.supplyScore || 0, min: 0, max: 10 },
        { name: 'platform_count', label: t('topic.platformCount'), type: 'number', value: value.platformCount || 0, min: 0 },
        { name: 'style_bonus', label: t('topic.styleBonus'), type: 'number', value: value.styleBonus || 0, min: 0, max: 2 },
        { name: 'status', label: t('topic.status'), type: 'select', value: value.status || 'CANDIDATE', options: [{ value: 'CANDIDATE', label: t('topic.candidate') }, { value: 'SELECTED', label: t('topic.selected') }, { value: 'REJECTED', label: t('topic.rejected') }] },
        { name: 'blacklisted', label: t('topic.blacklist'), type: 'checkbox', value: Boolean(value.blacklisted) },
        { name: 'note', label: t('topic.note'), type: 'textarea', value: value.note || '', full: true }
      ],
      onSubmit: async function (values) {
        values.blacklisted = values.blacklisted ? 1 : 0
        if (row) await api('topic/update', Object.assign({ id: row.id }, values))
        else await api('topic/create', Object.assign({ projectId: S.projectId }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteTopic (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('topic.deleteConfirm', { title: row.title })))) return
    try {
      await api('topic/delete', { id: row.id })
      await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function pressView () {
    var meta = S.state.meta || {}
    var filters = S.pressFilters || (S.pressFilters = { pricing: 'all', language: 'all' })
    var labels = {}
    ;(meta.pressLanguages || []).forEach(function (item) { labels[item.value] = item.label })
    var rows = (meta.pressPlatforms || []).filter(function (item) {
      return (filters.pricing === 'all' || item.pricing === filters.pricing)
        && (filters.language === 'all' || (item.languages || []).indexOf(filters.language) >= 0)
    })
    return h('div', null,
      h('div', { class: 'notice' }, t('press.desc')),
      h('div', { class: 'toolbar' },
        h('select', {
          value: filters.pricing,
          onchange: function (event) { filters.pricing = event.target.value; render() }
        }, [{ value: 'all', label: t('common.all') }].concat((meta.pressPricing || []).map(function (item) { return { value: item.value, label: item.label } })).map(function (item) {
          return h('option', { value: item.value, selected: item.value === filters.pricing }, item.label)
        })),
        h('select', {
          value: filters.language,
          onchange: function (event) { filters.language = event.target.value; render() }
        }, [{ value: 'all', label: t('common.all') }].concat(meta.pressLanguages || []).map(function (item) {
          return h('option', { value: item.value, selected: item.value === filters.language }, item.label)
        })),
        h('span', { class: 'muted' }, t('press.count', { count: rows.length }))
      ),
      table([
        { title: t('press.name'), key: 'name', class: 'cell-strong' },
        { title: t('press.type'), render: function (row) { return badge(row.pricing === 'paid' ? t('press.paid') : t('press.free'), row.pricing === 'paid' ? 'orange' : 'green') } },
        { title: t('press.languages'), render: function (row) { return (row.languages || []).map(function (key) { return labels[key] || key }).join(' / ') } },
        { title: t('press.intro'), key: 'intro', class: 'cell-wrap' },
        { title: t('press.url'), render: function (row) { return h('a', { href: row.url, target: '_blank', rel: 'noreferrer', class: 'muted' }, row.url) } }
      ], rows)
    )
  }

  function ensureBindingDraft () {
    if (S.bindingDraft) return
    var settings = (S.state && S.state.settings) || {}
    S.bindingDraft = {}
    Object.keys(settings.modelBindings || {}).forEach(function (platform) {
      S.bindingDraft[platform] = { provider: settings.modelBindings[platform].provider, model: settings.modelBindings[platform].model }
    })
    S.parserValue = settings.parserSelection ? settings.parserSelection.provider + '::' + settings.parserSelection.model : ''
  }

  function resetBindingDraft () { S.bindingDraft = null; S.parserValue = '' }

  function providerOptions () {
    var catalog = (S.state && S.state.modelCatalog) || {}
    return (catalog.providers || [])
      .filter(function (provider) { return provider.source === 'platform' })
      .map(function (provider) { return { value: provider.id, label: provider.name || provider.id } })
  }

  function platformProviders () {
    var catalog = (S.state && S.state.modelCatalog) || {}
    return (catalog.providers || []).filter(function (provider) { return provider.source === 'platform' })
  }

  function modelOptions (providerId) {
    var catalog = (S.state && S.state.modelCatalog) || {}
    var provider = (catalog.providers || []).find(function (item) { return item.id === providerId })
    return (provider && provider.models ? provider.models : []).map(function (model) { return { value: model.id, label: model.name || model.id } })
  }

  function settingsPageView () {
    ensureBindingDraft()
    var features = (S.state && S.state.features) || []
    var sections = [{ key: 'general', label: t('settings.general') }].concat(features.map(function (feature) {
      return { key: feature.id, label: feature.name }
    }))
    if (!sections.some(function (item) { return item.key === S.settingsSection })) S.settingsSection = 'general'
    return h('div', { class: 'settings-layout' },
      h('aside', { class: 'settings-nav' },
        h('div', { class: 'settings-nav-title' }, t('settings.catalog')),
        sections.map(function (item) {
          return h('button', {
            class: 'settings-nav-item' + (S.settingsSection === item.key ? ' active' : ''),
            onclick: function () { S.settingsSection = item.key; render() }
          }, item.label)
        })
      ),
      h('div', { class: 'settings-body' }, settingsSectionContent(features))
    )
  }

  function settingsSectionContent (features) {
    if (S.settingsSection === 'general') return settingsGeneralSection()
    if (S.settingsSection === 'geo') return settingsGeoSection()
    if (S.settingsSection === 'google-leads') return serpSettingsPanel()
    var feature = features.filter(function (item) { return item.id === S.settingsSection })[0]
    return h('div', { class: 'panel' },
      h('h3', null, feature ? feature.name : ''),
      h('p', { class: 'muted' }, t('settings.noConfig'))
    )
  }

  /** 通用分区：外观主题与数据目录。 */
  function settingsGeneralSection () {
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('settings.appearance')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field full' },
            h('label', null, t('settings.appearance')),
            h('select', { id: 'set-appearance', onchange: function (event) {
              S.appearance = event.target.value
              applyTheme()
            } }, ['follow', 'light', 'dark'].map(function (value) {
              return h('option', { value: value, selected: ((S.state.settings || {}).appearance || 'follow') === value }, t('appearance.' + value))
            })),
            h('div', { class: 'muted' }, t('settings.appearanceHint'))))
      ),
      h('div', { class: 'notice', style: 'margin-top:12px' },
        t('settings.dataDir') + ': ' + (((S.state.meta || {}).dataDir) || '—'))
    )
  }

  /** GEO 分区：平台「模型设置」同步状态与监控平台绑定。 */
  function settingsGeoSection () {
    var meta = S.state.meta || {}
    var providers = platformProviders()
    var platforms = meta.platforms || []
    var sync = S.state.platformSync || {}
    void providers
    var parserOptions = [{ value: '', label: t('settings.followDefault') }]
    platformProviders().forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        parserOptions.push({ value: provider.id + '::' + model.id, label: provider.name + ' / ' + (model.name || model.id) })
      })
    })
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('settings.parser')),
        h('p', { class: 'muted' }, t('settings.parserHint')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field full' },
            h('label', null, t('settings.parser')),
            singleSelect(parserOptions, S.parserValue, function (value) { S.parserValue = value })
          )
        )
      ),
      h('div', { class: 'notice', style: 'margin-top:12px' }, t('settings.bindHint')),
      sync.error
        ? h('div', { class: 'notice error' }, t('settings.syncError', { message: sync.error }))
        : platformProviders().length
          ? h('div', { class: 'notice' }, t('settings.syncOk', { count: (sync.providers || []).length, time: sync.syncedAt }))
          : h('div', { class: 'notice warn' }, t('settings.syncMissing')),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('settings.bindings')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { void syncPlatformModels() } }, t('settings.sync')),
          h('button', { class: 'btn', onclick: function () { autoMatchBindings() } }, t('settings.autoMatch')),
          h('button', { class: 'btn primary', onclick: function () { void saveBindings() } }, t('settings.save'))
        ),
        h('div', { class: 'bind-grid' }, platforms.map(function (platform) {
          var binding = S.bindingDraft[platform] || { provider: '', model: '' }
          return h('div', { class: 'bind-row' },
            h('div', { class: 'name' }, platform),
            singleSelect([{ value: '', label: t('settings.unbound') }].concat(providerOptions()), binding.provider, function (value) {
              S.bindingDraft[platform] = { provider: value, model: value ? ((modelOptions(value)[0] || {}).value || '') : '' }
              render()
            }),
            singleSelect(modelOptions(binding.provider), binding.model, function (value) {
              S.bindingDraft[platform] = { provider: binding.provider, model: value }
            })
          )
        }))
      )
    )
  }

  function serpSettingsPanel () {
    var serp = (S.state && S.state.serpKey) || {}
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.serp')),
      h('p', { class: 'muted' }, t('settings.serpHint')),
      h('div', { class: serp.configured ? 'notice' : 'notice warn' },
        serp.configured ? t('settings.serpReady', { masked: serp.masked || '' }) : t('settings.serpMissing')),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field full' },
          h('label', null, t('settings.serpKey')),
          h('input', {
            type: 'password',
            autocomplete: 'off',
            placeholder: t('settings.serpPlaceholder'),
            value: S.serpKeyInput,
            oninput: function (event) { S.serpKeyInput = event.target.value }
          })),
        h('div', { class: 'field full' },
          h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn primary', disabled: S.serpSaving, onclick: function () { void saveSerpKey(false) } }, t('common.save')),
            h('button', { class: 'btn', disabled: S.serpSaving || !serp.configured, onclick: function () { void saveSerpKey(true) } }, t('settings.serpClear')),
            h('a', { class: 'btn', href: 'https://serpapi.com/manage-api-key', target: '_blank', rel: 'noreferrer' }, t('growth.serpOpenSite'))))
      )
    )
  }

  async function saveSerpKey (clear) {
    S.serpSaving = true
    try {
      await api('serp/key', clear ? { clear: true } : { key: S.serpKeyInput })
      S.serpKeyInput = ''
      setState(await api('state'))
      toast(t('settings.serpSaved'), 'ok')
      render()
    } catch (error) {
      reportError(t('error.save', { message: error.message || String(error) }), error)
    } finally {
      S.serpSaving = false
    }
  }

  function autoMatchBindings () {
    ensureBindingDraft()
    var providers = platformProviders()
    var rules = [
      ['DeepSeek', /deepseek/i],
      ['豆包', /doubao|volc|ark/i],
      ['元宝', /hunyuan|yuanbao|tencent/i],
      ['Kimi', /kimi|moonshot/i],
      ['千问', /qwen|dashscope|tongyi|aliyun/i],
      ['GLM', /glm|zhipu|bigmodel/i],
      ['MiMo', /mimo|xiaomi/i],
      ['MiniMax', /minimax/i],
      ['GPT', /openai|gpt/i],
      ['Claude', /anthropic|claude/i],
      ['Gemini', /google|gemini/i],
      ['Grok', /xai|grok/i]
    ]
    var count = 0
    rules.forEach(function (rule) {
      var provider = providers.find(function (item) { return rule[1].test(item.id + ' ' + item.name) })
      if (!provider || !(provider.models || []).length) return
      S.bindingDraft[rule[0]] = { provider: provider.id, model: provider.models[0].id }
      count += 1
    })
    toast(t('settings.autoMatched', { count: count }), 'ok')
    render()
  }

  async function syncPlatformModels () {
    try {
      await api('models/sync', {})
      setState(await api('state'))
      resetBindingDraft()
      var count = ((S.state.platformSync && S.state.platformSync.providers) || []).length
      toast(t('settings.synced', { count: count }), 'ok')
      render()
    } catch (error) { reportError(t('error.save', { message: error.message || String(error) }), error) }
  }

  async function saveBindings () {
    ensureBindingDraft()
    var bindings = {}
    Object.keys(S.bindingDraft).forEach(function (platform) {
      var binding = S.bindingDraft[platform]
      if (binding && binding.provider && binding.model) bindings[platform] = { provider: binding.provider, model: binding.model }
    })
    var parserSelection = null
    if (S.parserValue) {
      var parts = S.parserValue.split('::')
      if (parts[0] && parts[1]) parserSelection = { provider: parts[0], model: parts[1] }
    }
    try {
      var appearanceSelect = document.getElementById('set-appearance')
      var appearance = appearanceSelect ? appearanceSelect.value : S.appearance
      await api('settings', { appearance: appearance, modelBindings: bindings, parserSelection: parserSelection })
      setState(await api('state'))
      resetBindingDraft()
      if (S.projectId) await loadProject()
      toast(t('settings.saved'), 'ok')
      render()
    } catch (error) { reportError(t('error.save', { message: error.message || String(error) }), error) }
  }

  function singleSelect (options, value, onChange) {
    var select = h('select', onChange ? { onchange: function (event) { onChange(event.target.value) } } : {})
    ;(options || []).forEach(function (option) {
      select.appendChild(h('option', { value: option.value }, option.label))
    })
    var target = value === undefined || value === null ? '' : String(value)
    select.value = target
    if (select.value !== target && options && options.length) select.selectedIndex = 0
    return select
  }

  function openForm (options) {
    var root = document.getElementById('modal-root')
    clear(root)
    var getters = {}
    var grid = h('div', { class: 'form-grid' })
    var errorBox = h('div', { class: 'notice error', style: 'display:none' })

    ;(options.fields || []).forEach(function (field) {
      var wrap = h('div', { class: 'field' + (field.full ? ' full' : '') })
      wrap.appendChild(h('label', null, field.label))
      var input
      var getter
      if (field.type === 'textarea') {
        input = h('textarea', { placeholder: field.placeholder || '' })
        input.value = field.value === undefined || field.value === null ? '' : String(field.value)
        getter = function () { return input.value }
      } else if (field.type === 'number') {
        input = h('input', { type: 'number', placeholder: field.placeholder || '' })
        if (field.min !== undefined) input.setAttribute('min', String(field.min))
        if (field.max !== undefined) input.setAttribute('max', String(field.max))
        input.value = field.value === undefined || field.value === null ? '' : String(field.value)
        getter = function () { return input.value === '' ? null : Number(input.value) }
      } else if (field.type === 'select') {
        input = singleSelect(field.options || [], field.value, null)
        getter = function () { return input.value }
      } else if (field.type === 'multiselect') {
        var selected = Array.isArray(field.value) ? field.value.map(String) : []
        var boxes = {}
        input = h('div', { class: 'check-list' }, (field.options || []).map(function (option) {
          var box = h('input', { type: 'checkbox', checked: selected.indexOf(option.value) >= 0 })
          boxes[option.value] = box
          return h('label', { class: 'check' }, box, option.label)
        }))
        getter = function () {
          return Object.keys(boxes).filter(function (value) { return boxes[value].checked })
        }
      } else if (field.type === 'checkbox') {
        input = h('input', { type: 'checkbox', checked: Boolean(field.value) })
        getter = function () { return input.checked }
        wrap.appendChild(h('label', { class: 'check' }, input, field.placeholder || ''))
        grid.appendChild(wrap)
        getters[field.name] = getter
        return
      } else {
        input = h('input', { type: 'text', placeholder: field.placeholder || '' })
        input.value = field.value === undefined || field.value === null ? '' : String(field.value)
        getter = function () { return input.value }
      }
      wrap.appendChild(input)
      if (field.hint) wrap.appendChild(h('div', { class: 'hint' }, field.hint))
      grid.appendChild(wrap)
      getters[field.name] = getter
    })

    var submit = h('button', { class: 'btn primary' }, options.submitText || t('common.save'))
    var cancel = h('button', { class: 'btn' }, t('common.cancel'))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal' },
        h('h3', null, options.title || ''),
        options.notice ? h('div', { class: 'notice' }, options.notice) : null,
        errorBox,
        grid,
        h('div', { class: 'modal-actions' }, cancel, submit)
      )
    )
    backdrop.addEventListener('click', function (event) {
      if (event.target === backdrop) close()
    })
    cancel.addEventListener('click', close)
    submit.addEventListener('click', function () {
      var values = {}
      var missing = false
      ;(options.fields || []).forEach(function (field) {
        var value = getters[field.name] ? getters[field.name]() : ''
        if (field.required && (value === null || value === undefined || String(value).trim() === '')) missing = true
        values[field.name] = value
      })
      if (missing) {
        errorBox.textContent = t('modal.required')
        errorBox.style.display = ''
        return
      }
      submit.disabled = true
      cancel.disabled = true
      Promise.resolve(options.onSubmit(values)).then(function () {
        close()
      }).catch(function (error) {
        errorBox.textContent = error && error.message ? error.message : String(error)
        errorBox.style.display = ''
        submit.disabled = false
        cancel.disabled = false
      })
    })
    function close () { clear(root) }
    root.appendChild(backdrop)
    var first = grid.querySelector('input, textarea, select')
    if (first) first.focus()
  }

  function confirmDialog (title, message) {
    return new Promise(function (resolve) {
      var root = document.getElementById('modal-root')
      clear(root)
      var done = function (value) {
        clear(root)
        resolve(value)
      }
      var cancel = h('button', { class: 'btn' }, t('common.cancel'))
      var ok = h('button', { class: 'btn primary' }, t('common.confirm'))
      var backdrop = h('div', { class: 'modal-backdrop' },
        h('div', { class: 'modal', style: 'max-width:520px' },
          h('h3', null, title),
          h('div', { class: 'confirm-body' }, message),
          h('div', { class: 'modal-actions' }, cancel, ok)
        )
      )
      backdrop.addEventListener('click', function (event) { if (event.target === backdrop) done(false) })
      cancel.addEventListener('click', function () { done(false) })
      ok.addEventListener('click', function () { done(true) })
      root.appendChild(backdrop)
      ok.focus()
    })
  }

  function skillCategoryLabel (key) {
    var categories = (S.skillsData && S.skillsData.categories) || []
    var hit = categories.find(function (item) { return item.key === key })
    return hit ? hit.label : key
  }

  function skillsShell () {
    if (!S.skillsData) {
      if (!S.busy) {
        S.busy = true
        void loadSkills().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var tabs = [
      ['library', t('skills.library')],
      ['articles', t('skills.articles')],
      ['artifacts', t('skills.artifacts')],
      ['context', t('skills.context')],
      ['capabilities', t('skills.capabilities')],
      ['loops', t('skills.loops')]
    ]
    return h('main', { class: 'page' },
      S.skillsData.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('skills.title') }),
        h('p', { text: t('skills.libraryHint') })
      ),
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', {
          class: 'tab' + (S.skillsView === item[0] ? ' active' : ''),
          onclick: function () { S.skillsView = item[0]; render() }
        }, item[1])
      })),
      S.skillsView === 'articles'
        ? articlesView()
        : S.skillsView === 'artifacts'
          ? skillsArtifactsView()
          : S.skillsView === 'context'
            ? skillsContextView()
            : S.skillsView === 'capabilities'
              ? capabilitiesView()
              : S.skillsView === 'loops'
                ? loopsView()
                : skillsLibraryView()
    )
  }

  function skillsLibraryView () {
    var data = S.skillsData
    var groups = (data.categories || []).map(function (category) {
      return {
        category: category,
        rows: (data.skills || []).filter(function (skill) { return skill.category === category.key })
      }
    }).filter(function (group) { return group.rows.length })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('span', { class: 'muted' }, t('skills.libraryHint')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openCustomSkillForm(null) } }, '＋ ' + t('skills.customAdd'))
      ),
      groups.length ? groups.map(function (group) {
        return h('div', { key: group.category.key },
          h('h3', { class: 'section-title' }, group.category.label),
          h('div', { class: 'feature-grid' }, group.rows.map(function (skill) {
            return h('article', { class: 'feature-card' },
              h('div', { class: 'tagline' }, skill.channel || skillCategoryLabel(skill.category)),
              h('h3', null, skill.name + ' ',
                badge(skill.builtin ? t('skills.builtin') : t('skills.custom'), skill.builtin ? 'sky' : 'green')),
              h('p', { text: skill.description }),
              h('div', { class: 'tags' },
                h('span', { class: 'pill' }, t('skills.runs', { count: skill.runCount || 0 })),
                skill.outputFormat ? h('span', { class: 'pill' }, skill.outputFormat) : null
              ),
              h('div', { class: 'actions' },
                h('button', { class: 'btn primary', onclick: function () { openSkillRun(skill) } }, t('skills.run')),
                skill.builtin
                  ? null
                  : h('button', { class: 'btn small', onclick: function () { openCustomSkillForm(skill) } }, t('common.edit')),
                skill.builtin
                  ? null
                  : h('button', { class: 'btn small danger', onclick: function () { void deleteCustomSkill(skill) } }, t('common.delete'))
              )
            )
          }))
        )
      }) : h('div', { class: 'notice' }, t('skills.noSkills'))
    )
  }

  // ---------- 文章工作台（长文创作）：富文本编辑 + 文章列表 + 修改 + 多平台发布 ----------

  function articleStatusBadge (row) {
    if (row.status === 'PUBLISHED') return badge(t('article.published'), 'green')
    if (row.reviewStatus === 'APPROVED') return badge(t('article.approved'), 'sky')
    if (row.reviewStatus === 'PENDING') return badge(t('article.pending'), 'orange')
    return badge(t('article.draft'), 'gray')
  }

  function articlesView () {
    var data = S.articleData || { articles: [], logs: [] }
    var query = (S.articleQuery || '').toLowerCase()
    var rows = (data.articles || []).filter(function (row) {
      if (S.articleStatus && row.status !== S.articleStatus) return false
      if (!query) return true
      return ((row.title || '') + ' ' + (row.tags || []).join(' ') + ' ' + (row.summary || '')).toLowerCase().indexOf(query) >= 0
    })
    return h('div', null,
      h('div', { class: 'notice' }, t('article.hint')),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('article.search'),
          value: S.articleQuery,
          style: 'min-width:200px',
          onchange: function (event) { S.articleQuery = event.target.value.trim(); render() }
        }),
        singleSelect([
          { value: '', label: t('article.allStatuses') },
          { value: 'DRAFT', label: t('article.draft') },
          { value: 'READY', label: t('article.ready') },
          { value: 'PUBLISHED', label: t('article.published') }
        ], S.articleStatus, function (value) { S.articleStatus = value; render() }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openArticleEditor(null) } }, '＋ ' + t('article.new'))
      ),
      rows.length ? table([
        { title: t('article.titleCol'), key: 'title', class: 'cell-wrap cell-strong' },
        { title: t('article.status'), render: articleStatusBadge },
        { title: t('article.words'), render: function (row) { return row.wordCount || 0 } },
        { title: t('article.platformsCol'), render: function (row) { return (row.publishedPlatforms || []).length ? String((row.publishedPlatforms || []).length) : '—' } },
        { title: t('article.updatedAt'), render: function (row) { return row.updatedAt ? new Date(row.updatedAt).toLocaleString() : '—' } },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small primary', onclick: function () { openArticleEditor(row) } }, t('common.edit')),
              h('button', { class: 'btn small', onclick: function () { openArticlePublish(row) } }, t('article.publish')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteArticle(row) } }, t('common.delete'))
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('article.empty'))
    )
  }

  async function deleteArticle (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('article.deleteConfirm', { title: row.title })))) return
    try {
      await api('article/delete', { id: row.id })
      await loadArticles()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  /** 文章编辑器：新建时先填生成表单，已有文章直接编辑富文本。 */
  function openArticleEditor (row) {
    if (!row) { openArticleGenerateForm(); return }
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var title = h('input', { type: 'text' })
    title.value = row.title || ''
    var summary = h('input', { type: 'text' })
    summary.value = row.summary || ''
    var tags = h('input', { type: 'text' })
    tags.value = (row.tags || []).join(',')
    var editor = richTextEditor(row.htmlBody || '', 240)
    var save = h('button', { class: 'btn primary' }, t('common.save'))
    save.addEventListener('click', async function () {
      save.disabled = true
      try {
        await api('article/save', {
          id: row.id,
          title: title.value,
          summary: summary.value,
          tags: tags.value,
          htmlBody: editor.value()
        })
        await loadArticles()
        toast(t('common.saved'), 'ok')
        close()
        render()
      } catch (error) {
        reportError(t('common.error'), error)
      } finally { save.disabled = false }
    })
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'width:min(1000px,96vw)' },
        h('h3', null, t('article.edit')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' }, h('label', null, t('article.titleCol')), title),
          h('div', { class: 'field' }, h('label', null, t('article.summary')), summary),
          h('div', { class: 'field' }, h('label', null, t('article.tags')), tags)
        ),
        h('div', { class: 'field full', style: 'margin-top:10px' }, h('label', null, t('article.body')), editor.node),
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn', onclick: close }, t('common.cancel')),
          save
        )
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  /** AI 生成表单：主题、读者必填，其余可选（对齐长文创作技能输入）。 */
  function openArticleGenerateForm () {
    openForm({
      title: t('article.generateTitle'),
      submitText: t('article.generate'),
      notice: t('skills.runningHint'),
      fields: [
        { name: 'topic', label: t('article.topic'), required: true, full: true, placeholder: '例如：中小企业如何做年度内容规划' },
        { name: 'audience', label: t('article.audience'), required: true, placeholder: '例如：市场负责人' },
        { name: 'words', label: t('article.wordsInput'), type: 'number', value: 1500 },
        { name: 'tone', label: t('article.tone'), type: 'select', value: '', options: ['', '专业理性', '亲切口语', '犀利观点', '故事化'].map(function (item) { return { value: item, label: item || t('common.none') } }) },
        { name: 'keywords', label: t('article.keywords'), placeholder: '逗号分隔' },
        { name: 'structure', label: t('article.structure'), type: 'textarea', full: true, placeholder: '例如：总分总 + 3 个小标题' },
        modelField()
      ],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        var payload = Object.assign({}, values, { model: model })
        delete payload.model
        payload.model = model
        var article = await api('article/create', payload)
        await loadArticles()
        toast(t('common.saved'), 'ok')
        render()
        if (article) setTimeout(function () { openArticleEditor(article) }, 0)
      }
    })
  }

  /**
   * 受限 HTML 的 contenteditable 富文本编辑器。
   * 工具栏对齐平台编辑器（行内样式、标题/引用、列表、颜色、链接、清除格式）；
   * 进入编辑区前先过白名单，粘贴同样清洗，保存由服务端再清洗一次。
   */
  function richTextEditor (initialHtml, minHeight) {
    var editor = h('div', {
      contenteditable: 'true',
      class: 'rt-editor',
      style: 'min-height:' + (minHeight || 200) + 'px;overflow:auto;padding:10px 12px;border:1px solid var(--mk-border-strong);border-radius:0 0 8px 8px;background:var(--mk-field);outline:none'
    })
    editor.innerHTML = sanitizeHtml(initialHtml || '')
    var buttons = []
    function exec (command, arg) {
      editor.focus()
      document.execCommand(command, false, arg)
      sync()
    }
    function sync () {
      var empty = !editor.textContent || !editor.textContent.trim()
      buttons.forEach(function (item) { if (item.dataset.requiresSelection) item.disabled = empty && item.dataset.requiresSelection === '1' })
    }
    editor.addEventListener('input', sync)
    editor.addEventListener('paste', function (event) {
      event.preventDefault()
      var html = event.clipboardData.getData('text/html')
      var text = event.clipboardData.getData('text/plain')
      if (html) document.execCommand('insertHTML', false, sanitizeHtml(html))
      else document.execCommand('insertText', false, text)
    })
    editor.addEventListener('blur', function () {
      var clean = sanitizeHtml(editor.innerHTML)
      if (clean !== editor.innerHTML) editor.innerHTML = clean
    })
    var tool = function (label, title, onClick, requiresSelection) {
      var button = h('button', { class: 'btn small', title: title }, label)
      if (requiresSelection) button.dataset.requiresSelection = '1'
      button.addEventListener('mousedown', function (event) { event.preventDefault() })
      button.addEventListener('click', onClick)
      buttons.push(button)
      return button
    }
    var headingSelect = singleSelect([
      { value: 'p', label: t('rt.paragraph') },
      { value: 'h2', label: t('rt.h2') },
      { value: 'h3', label: t('rt.h3') },
      { value: 'blockquote', label: t('rt.quote') }
    ], 'p', function (value) { exec('formatBlock', value === 'p' ? '<p>' : '<' + value + '>') })
    var colorSelect = singleSelect([
      { value: '', label: t('rt.defaultColor') },
      { value: '#f5222d', label: '红' },
      { value: '#fa8c16', label: '橙' },
      { value: '#52c41a', label: '绿' },
      { value: '#1677ff', label: '蓝' },
      { value: '#722ed1', label: '紫' }
    ], '', function (value) { if (value) exec('foreColor', value) })
    var linkUrl = h('input', { type: 'text', placeholder: 'https://', style: 'width:160px' })
    var toolbar = h('div', { class: 'rt-toolbar' },
      tool('B', t('rt.bold'), function () { exec('bold') }, 1),
      tool('I', t('rt.italic'), function () { exec('italic') }, 1),
      tool('U', t('rt.underline'), function () { exec('underline') }, 1),
      tool('S', t('rt.strike'), function () { exec('strikeThrough') }, 1),
      headingSelect,
      tool('• ' + t('rt.ul'), t('rt.ul'), function () { exec('insertUnorderedList') }),
      tool('1. ' + t('rt.ol'), t('rt.ol'), function () { exec('insertOrderedList') }),
      colorSelect,
      linkUrl,
      tool(t('rt.link'), t('rt.link'), function () {
        var url = linkUrl.value.trim()
        if (!url) return
        exec('createLink', /^(https?:\/\/|mailto:)/i.test(url) ? url : 'https://' + url)
        linkUrl.value = ''
      }, 1),
      tool(t('rt.clear'), t('rt.clear'), function () { exec('removeFormat') })
    )
    var count = h('div', { class: 'muted', style: 'margin-top:4px;text-align:right' })
    function updateCount () {
      var text = editor.textContent || ''
      count.textContent = t('rt.count', { count: text.length, max: 20000 })
    }
    editor.addEventListener('input', updateCount)
    updateCount()
    sync()
    return {
      node: h('div', null, toolbar, editor, count),
      value: function () { return editor.innerHTML }
    }
  }

  /** 前端白名单清洗：与宿主/平台同口径的简化版，最终以服务端清洗为准。 */
  function sanitizeHtml (html) {
    var allowed = {
      p: [], div: [], br: [], span: ['style'], b: [], strong: [], i: [], em: [], u: [], s: [],
      strike: [], del: [], sub: [], sup: [], mark: [], h2: [], h3: [], h4: [], ul: [], ol: [],
      li: [], blockquote: [], a: ['href'], code: [], pre: [], font: ['color']
    }
    var doc = document.createElement('div')
    doc.innerHTML = String(html || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|iframe|object|embed|form|input|textarea|select|option|button|link|meta|base|audio|video|canvas)[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<(script|style|iframe|object|embed|form|input|textarea|select|option|button|link|meta|base|audio|video|canvas)\b[^>]*\/?>/gi, '')
    function walk (node) {
      var children = Array.prototype.slice.call(node.childNodes)
      children.forEach(function (child) {
        if (child.nodeType === 3) return
        if (child.nodeType !== 1) { child.remove(); return }
        var tag = child.tagName.toLowerCase()
        walk(child)
        if (!allowed[tag]) {
          var parent = child.parentNode
          while (child.firstChild) parent.insertBefore(child.firstChild, child)
          child.remove()
          return
        }
        Array.prototype.slice.call(child.attributes).forEach(function (attr) {
          var name = attr.name.toLowerCase()
          if (allowed[tag].indexOf(name) < 0) { child.removeAttribute(attr.name); return }
          if (name === 'href' && !/^(https?:|mailto:|[#/?.])/i.test(attr.value.trim())) child.removeAttribute(attr.name)
          if (name === 'style' && /url\(|expression|javascript:/i.test(attr.value)) child.removeAttribute(attr.name)
        })
      })
    }
    walk(doc)
    return doc.innerHTML
  }

  /** 文章多平台发布：选平台 → 逐平台接口优先、否则半自动 → 回写结果。 */
  function openArticlePublish (row) {
    var platforms = (S.articleData && S.articleData.platforms) || []
    var logs = ((S.articleData && S.articleData.logs) || []).filter(function (log) { return log.articleId === row.id })
    var boxes = {}
    var picker = h('div', { class: 'check-list' }, platforms.map(function (platform) {
      var box = h('input', { type: 'checkbox' })
      boxes[platform.code] = box
      return h('label', { class: 'check' }, box, platform.name + '（' + (platform.mediaType === 'ARTICLE' ? t('article.kindArticle') : t('article.kindMoment')) + '）')
    }))
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var copied = []
    var copySelected = h('button', { class: 'btn' }, t('article.copySelected'))
    copySelected.addEventListener('click', async function () {
      copied = Object.keys(boxes).filter(function (code) { return boxes[code].checked })
      if (!copied.length) { toast(t('article.pickFirst'), 'error'); return }
      var text = row.title + '\n\n' + (row.plainText || '')
      try { await navigator.clipboard.writeText(text); toast(t('dist.copied'), 'ok') } catch (error) { toast(t('report.copyFailed'), 'error') }
    })
    var openPlatforms = h('button', { class: 'btn primary' }, t('article.openSelected'))
    openPlatforms.addEventListener('click', function () {
      var selected = Object.keys(boxes).filter(function (code) { return boxes[code].checked })
      if (!selected.length) { toast(t('article.pickFirst'), 'error'); return }
      selected.forEach(function (code) {
        var platform = platforms.find(function (item) { return item.code === code })
        if (platform && platform.publishUrl) window.open(platform.publishUrl, '_blank', 'noopener,noreferrer')
      })
    })
    var logTable = logs.length ? table([
      { title: t('dist.platform'), key: 'platformName' },
      { title: t('dist.logStatus'), render: function (log) { return log.status === 'SUCCESS' ? badge(t('dist.success'), 'green') : log.status === 'FILLED' ? badge(t('dist.filled'), 'sky') : badge(t('dist.failed'), 'red') } },
      { title: t('dist.metrics'), render: function (log) { return log.views + ' / ' + log.likes + ' / ' + log.comments } },
      {
        title: t('common.actions'),
        render: function (log) {
          return h('button', { class: 'btn small', onclick: function () { openArticleLogForm(row, log) } }, t('article.recordResult'))
        }
      }
    ], logs) : h('div', { class: 'notice' }, t('article.noLogs'))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'width:min(960px,96vw)' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('article.publishTitle') + ' · ' + row.title),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: close }, t('common.close'))
        ),
        h('div', { class: 'notice' }, t('article.publishHint')),
        h('div', { class: 'field full' }, h('label', null, t('article.platforms')), picker),
        h('div', { class: 'toolbar' },
          copySelected,
          openPlatforms
        ),
        h('h3', { class: 'section-title' }, t('article.publishLogs')),
        logTable
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  function openArticleLogForm (article, log) {
    var platforms = (S.articleData && S.articleData.platforms) || []
    openForm({
      title: t('article.recordResult') + ' · ' + (log ? log.platformName : ''),
      submitText: t('common.save'),
      fields: [
        { name: 'platformCode', label: t('dist.platform'), type: 'select', value: log ? log.platformCode : '', options: platforms.map(function (item) { return { value: item.code, label: item.name } }) },
        { name: 'status', label: t('dist.logStatus'), type: 'select', value: log ? log.status : 'SUCCESS', options: [{ value: 'SUCCESS', label: t('dist.success') }, { value: 'FILLED', label: t('dist.filled') }, { value: 'FAILED', label: t('dist.failed') }] },
        { name: 'publishedUrl', label: t('dist.publishedUrl'), value: log ? log.publishedUrl : '' },
        { name: 'views', label: t('dist.views'), type: 'number', value: log ? log.views : 0 },
        { name: 'likes', label: t('dist.likes'), type: 'number', value: log ? log.likes : 0 },
        { name: 'comments', label: t('dist.comments'), type: 'number', value: log ? log.comments : 0 },
        { name: 'errorMsg', label: t('dist.errorMsg'), value: log ? log.errorMsg : '' }
      ],
      onSubmit: async function (values) {
        await api('article/publish-log', Object.assign({ articleId: article.id, metricsSource: 'MANUAL' }, values))
        await loadArticles()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  // ---------- 渠道连接 / 定时任务（对齐平台技能库的同名视图） ----------

  function capabilitiesView () {
    var rows = (S.skillsData && S.skillsData.capabilities) || []
    return h('div', null,
      h('div', { class: 'notice' }, t('skills.capabilitiesHint')),
      h('div', { class: 'toolbar' },
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openCapabilityForm(null) } }, '＋ ' + t('skills.connect'))
      ),
      rows.length ? table([
        { title: t('skills.capName'), key: 'name', class: 'cell-strong' },
        { title: t('skills.capAccount'), key: 'accountName' },
        { title: t('skills.capState'), render: function (row) { return row.connected ? badge(t('skills.connected'), 'green') : badge(t('skills.disconnected'), 'gray') } },
        { title: t('skills.capSync'), render: function (row) { return row.lastSyncAt ? new Date(row.lastSyncAt).toLocaleString() : '—' } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openCapabilityForm(row) } }, t('common.edit')),
              row.connected ? h('button', { class: 'btn small danger', onclick: function () { void disconnectCapability(row) } }, t('skills.disconnect')) : null
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('skills.noCapabilities'))
    )
  }

  function openCapabilityForm (row) {
    openForm({
      title: row ? t('common.edit') : t('skills.connect'),
      submitText: t('common.save'),
      fields: [
        { name: 'key', label: t('skills.capKey'), value: row ? row.key : '', required: true },
        { name: 'name', label: t('skills.capName'), value: row ? row.name : '' },
        { name: 'accountName', label: t('skills.capAccount'), value: row ? row.accountName : '', required: true },
        { name: 'credential', label: t('skills.capCredential'), placeholder: t('skills.capCredentialHint') },
        { name: 'note', label: t('skills.capNote'), value: row ? row.note : '' }
      ],
      onSubmit: async function (values) {
        await api('capability/connect', values)
        await loadSkills()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function disconnectCapability (row) {
    if (!(await confirmDialog(t('skills.disconnect'), t('skills.disconnectConfirm', { name: row.name })))) return
    try {
      await api('capability/disconnect', { key: row.key })
      await loadSkills()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function loopsView () {
    var rows = (S.skillsData && S.skillsData.loops) || []
    return h('div', null,
      h('div', { class: 'notice' }, t('skills.loopsHint')),
      h('div', { class: 'toolbar' },
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openLoopForm(null) } }, '＋ ' + t('skills.newLoop'))
      ),
      rows.length ? table([
        { title: t('skills.loopName'), key: 'name', class: 'cell-strong' },
        { title: t('skills.loopSkill'), key: 'skillName' },
        { title: t('skills.loopCron'), key: 'cron' },
        { title: t('skills.loopEnabled'), render: function (row) { return row.enabled ? badge(t('skills.enabled'), 'green') : badge(t('skills.disabled'), 'gray') } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openLoopForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteLoop(row) } }, t('common.delete'))
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('skills.noLoops'))
    )
  }

  function openLoopForm (row) {
    var skills = ((S.skillsData && S.skillsData.skills) || []).map(function (skill) { return { value: skill.key, label: skill.name } })
    openForm({
      title: row ? t('common.edit') : t('skills.newLoop'),
      submitText: t('common.save'),
      fields: [
        { name: 'skillKey', label: t('skills.loopSkill'), type: 'select', value: row ? row.skillKey : '', options: skills, required: true },
        { name: 'name', label: t('skills.loopName'), value: row ? row.name : '', required: true },
        { name: 'cron', label: t('skills.loopCron'), value: row ? row.cron : '0 9 * * *', required: true, hint: t('skills.loopCronHint') },
        { name: 'enabled', label: t('skills.loopEnabled'), type: 'checkbox', value: row ? row.enabled : true }
      ],
      onSubmit: async function (values) {
        await api('loop/save', Object.assign({ id: row ? row.id : 0 }, values))
        await loadSkills()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteLoop (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('skills.loopDeleteConfirm', { name: row.name })))) return
    try {
      await api('loop/delete', { id: row.id })
      await loadSkills()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function openSkillRun (skill) {
    var fields = (skill.inputs || []).map(function (field) {
      var type = field.type === 'TEXTAREA'
        ? 'textarea'
        : field.type === 'NUMBER'
          ? 'number'
          : field.type === 'SELECT'
            ? 'select'
            : 'text'
      return {
        name: field.key,
        label: field.label + (field.required ? ' *' : ''),
        type: type,
        required: Boolean(field.required),
        placeholder: field.placeholder || '',
        options: (field.options || []).map(function (option) { return { value: option, label: option } }),
        full: field.type === 'TEXTAREA'
      }
    })
    openForm({
      title: skill.name,
      submitText: t('skills.run'),
      notice: t('skills.runningHint'),
      fields: fields.concat([modelField()]),
      onSubmit: async function (values) {
        var model = pickedModel(values)
        var inputs = Object.assign({}, values)
        delete inputs.model
        if (skill.key === 'content-blog') {
          var article = await api('article/create', Object.assign({ model: model }, inputs))
          await loadArticles()
          S.skillsView = 'articles'
          toast(t('common.saved'), 'ok')
          render()
          if (article) setTimeout(function () { openArticleEditor(article) }, 0)
          return
        }
        var result = await api('skill/run', { skillKey: skill.key, inputs: inputs, model: model })
        await loadSkills()
        S.skillsView = 'artifacts'
        toast(t('common.saved'), 'ok')
        render()
        if (result && result.artifact) setTimeout(function () { openArtifactModal(result.artifact) }, 0)
      }
    })
  }

  function openArtifactModal (artifact) {
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var copy = h('button', {
      class: 'btn',
      onclick: async function () {
        try {
          await navigator.clipboard.writeText(artifact.body || '')
          toast(t('skills.copied'), 'ok')
        } catch (error) { toast(t('report.copyFailed'), 'error') }
      }
    }, t('skills.copy'))
    var imageBox = h('div', { style: 'margin-top:10px' })
    var imageBtn = h('button', {
      class: 'btn',
      onclick: function () {
        imageBox.replaceChildren(h('div', { class: 'field' },
          h('label', null, t('skills.imagePrompt')),
          h('textarea', { rows: 3, placeholder: t('skills.imagePromptHint'), id: 'mkt-image-prompt' }, (artifact.title || '') + '：' + String(artifact.body || '').slice(0, 600)),
          h('div', { class: 'hint' }, t('skills.imageMaterialHint')),
          h('div', { class: 'toolbar', style: 'margin-top:8px' },
            h('button', { class: 'btn primary', onclick: function () { void runArtifactImage(artifact, imageBox) } }, t('skills.imageGenerate'))
          )
        ))
      }
    }, t('skills.imageAction'))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal' },
        h('h3', null, artifact.title || ''),
        h('div', { class: 'muted', style: 'margin-bottom:8px' }, (artifact.kind || '') + ' · ' + (artifact.createdAt || '')),
        h('div', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:60vh;overflow:auto' }, artifact.body || ''),
        imageBox,
        h('div', { class: 'modal-actions' }, imageBtn, copy, h('button', { class: 'btn primary', onclick: close }, t('common.close')))
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  async function runArtifactImage (artifact, box) {
    var input = document.getElementById('mkt-image-prompt')
    var prompt = input ? input.value.trim() : ''
    if (!prompt) { toast(t('skills.imagePrompt'), 'error'); return }
    var material = window.prompt ? window.prompt(t('skills.imageMaterialInput'), '') : ''
    var images = String(material || '').split(/\n+/).map(function (item) { return item.trim() }).filter(Boolean)
    box.appendChild(h('div', { class: 'notice' }, t('skills.runningHint')))
    try {
      var result = await api('image/generate', { prompt: prompt, images: images })
      var list = (result && result.images) || []
      box.replaceChildren(h('div', { class: 'notice' },
        (result && result.mode === 'edit' ? t('skills.imageEdited') : t('skills.imageGenerated')) + ' · ' + ((result && result.model) || ''),
        list.length ? h('div', { style: 'margin-top:6px;word-break:break-all' }, list.map(function (image) { return image.url || image.path }).join('\n')) : null
      ))
      toast(t('common.saved'), 'ok')
    } catch (error) {
      box.replaceChildren(h('div', { class: 'notice error' }, error && error.message ? error.message : String(error)))
    }
  }

  function skillsArtifactsView () {
    var rows = S.skillsData.artifacts || []
    return h('div', null,
      h('div', { class: 'notice' }, t('skills.artifactsHint')),
      rows.length ? table([
        { title: t('skills.artifactTitle'), key: 'title', class: 'cell-wrap cell-strong' },
        { title: t('skills.kind'), key: 'kind' },
        { title: t('skills.createdAt'), render: function (row) { return row.createdAt ? new Date(row.createdAt).toLocaleString() : '—' } },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openArtifactModal(row) } }, t('skills.view')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteArtifact(row) } }, t('common.delete'))
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('skills.noArtifacts'))
    )
  }

  async function deleteArtifact (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('topic.deleteConfirm', { title: row.title })))) return
    try {
      await api('artifact/delete', { id: row.id })
      await loadSkills()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function skillsContextView () {
    var context = S.skillsData.context || {}
    return h('div', null,
      h('div', { class: 'notice' }, t('skills.contextHint')),
      h('div', { class: 'panel' },
        h('div', { class: 'form-grid' },
          contextField(t('skills.brandName'), 'brandName', context.brandName),
          contextField(t('skills.industry'), 'industry', context.industry),
          contextField(t('skills.tone'), 'tone', context.tone),
          contextField(t('skills.positioning'), 'positioning', context.positioning, true),
          contextField(t('skills.audiences'), 'audiences', (context.audiences || []).join(',')),
          contextField(t('skills.keywords'), 'keywords', (context.keywords || []).join(',')),
          contextField(t('skills.competitors'), 'competitors', (context.competitors || []).join(','))
        ),
        h('div', { class: 'toolbar', style: 'margin-top:12px' },
          h('button', {
            class: 'btn primary',
            onclick: async function () {
              var values = {}
              Array.prototype.forEach.call(document.querySelectorAll('[data-context-field]'), function (input) {
                values[input.getAttribute('data-context-field')] = input.value
              })
              try {
                await api('skill/context', values)
                await loadSkills()
                toast(t('skills.contextSaved'), 'ok')
                render()
              } catch (error) { reportError(t('common.error'), error) }
            }
          }, t('common.save'))
        )
      )
    )
  }

  function contextField (label, name, value, textarea) {
    var input = textarea
      ? h('textarea', { 'data-context-field': name })
      : h('input', { type: 'text', 'data-context-field': name })
    input.value = value || ''
    return h('div', { class: 'field' + (textarea ? ' full' : '') }, h('label', null, label), input)
  }

  function openCustomSkillForm (skill) {
    var data = S.skillsData
    var categories = (data.categories || []).map(function (item) { return { value: item.key, label: item.label } })
    openForm({
      title: skill ? t('common.edit') : t('skills.customTitle'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('skills.customName'), value: skill ? skill.name : '', required: true },
        { name: 'category', label: t('skills.customCategory'), type: 'select', value: skill ? skill.category : 'CONTENT', options: categories },
        { name: 'description', label: t('skills.customDesc'), value: skill ? skill.description : '' },
        { name: 'channel', label: t('skills.customChannel'), value: skill ? skill.channel : '' },
        { name: 'outputFormat', label: t('skills.customFormat'), type: 'select', value: skill ? skill.outputFormat : 'MARKDOWN', options: [{ value: 'MARKDOWN', label: 'MARKDOWN' }, { value: 'BRIEF', label: 'BRIEF' }, { value: 'TEXT', label: 'TEXT' }] },
        { name: 'promptTemplate', label: t('skills.customPrompt'), type: 'textarea', value: skill ? skill.promptTemplate : '', required: true, full: true },
        { name: 'inputs', label: t('skills.customInputs'), type: 'textarea', value: skill ? JSON.stringify(skill.inputs || [], null, 2) : '[]', hint: t('skills.customInputsHint'), full: true }
      ],
      onSubmit: async function (values) {
        var inputs
        try {
          inputs = JSON.parse(values.inputs || '[]')
        } catch (error) {
          throw new Error(t('skills.customInvalidJson'))
        }
        if (!Array.isArray(inputs)) throw new Error(t('skills.customInvalidJson'))
        await api('skill/save', {
          id: skill && skill.id > 0 ? skill.id : 0,
          name: values.name,
          category: values.category,
          description: values.description,
          channel: values.channel,
          outputFormat: values.outputFormat,
          promptTemplate: values.promptTemplate,
          inputs: inputs
        })
        await loadSkills()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteCustomSkill (skill) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('skills.deleteConfirm', { name: skill.name })))) return
    try {
      await api('skill/delete', { id: skill.id })
      await loadSkills()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  // ---------- 企微 SCRM（字段对齐平台 packages/contracts/src/wecom-scrm.ts） ----------

  function scrmShell () {
    if (!S.scrmData) {
      if (!S.busy) {
        S.busy = true
        void loadScrm().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.scrmData
    var tabs = [
      ['contacts', t('scrm.contacts')],
      ['codes', t('scrm.codes')],
      ['mass', t('scrm.mass')],
      ['sops', t('scrm.sops')],
      ['compliance', t('scrm.compliance')],
      ['materials', t('scrm.materials')]
    ]
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('scrm.title') }),
        h('p', { text: t('scrm.hint') })
      ),
      h('div', { class: 'stat-grid' },
        stat(t('scrm.contactCount'), (data.stats && data.stats.contacts) || 0),
        stat(t('scrm.todayAdded'), (data.stats && data.stats.todayAdded) || 0),
        stat(t('scrm.lost'), (data.stats && data.stats.lost) || 0),
        stat(t('scrm.activeStaff'), (data.stats && data.stats.activeStaff) || 0)
      ),
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', {
          class: 'tab' + (S.scrmView === item[0] ? ' active' : ''),
          onclick: function () { S.scrmView = item[0]; render() }
        }, item[1])
      })),
      S.scrmView === 'codes'
        ? scrmCodesView(data)
        : S.scrmView === 'mass'
          ? scrmMassView(data)
          : S.scrmView === 'sops'
            ? scrmSopsView(data)
            : S.scrmView === 'compliance'
              ? scrmComplianceView(data)
              : S.scrmView === 'materials'
                ? scrmMaterialsView(data)
                : scrmContactsView(data)
    )
  }

  function scrmContactsView (data) {
    var rows = data.contacts || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openScrmContactForm(data, null) } }, '＋ ' + t('scrm.addContact')),
        h('button', { class: 'btn', onclick: function () { openScrmTagForm(null) } }, '＋ ' + t('scrm.addTag'))
      ),
      (data.tags || []).length ? h('div', { class: 'tags', style: 'margin:8px 0' }, data.tags.map(function (tag) { return h('span', { class: 'pill', key: tag.id }, tag.name) })) : null,
      rows.length ? table([
        { title: t('scrm.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, row.externalUserId)) } },
        { title: t('scrm.status'), render: function (row) { return badge(row.status === 'ACTIVE' ? t('scrm.active') : t('scrm.lostBadge'), row.status === 'ACTIVE' ? 'green' : 'gray') } },
        { title: t('scrm.tags'), render: function (row) { return (row.tags || []).map(function (tag) { return tag.name }).join(' / ') || '—' } },
        { title: t('scrm.region'), key: 'region' },
        { title: t('scrm.addedAt'), render: function (row) { return row.addedAt ? new Date(row.addedAt).toLocaleString() : '—' } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openScrmContactForm(data, row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteScrmContact(row) } }, t('common.delete')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noContacts'))
    )
  }

  function openScrmContactForm (data, row) {
    var tagOptions = (data.tags || []).map(function (tag) { return { value: tag.id, label: tag.name } })
    openForm({
      title: row ? t('common.edit') : t('scrm.addContact'),
      submitText: t('common.save'),
      fields: [
        { name: 'externalUserId', label: t('scrm.externalId') + ' *', value: row ? row.externalUserId : '', required: true },
        { name: 'name', label: t('scrm.name'), value: row ? row.name : '' },
        { name: 'region', label: t('scrm.region'), value: row ? row.region : '' },
        { name: 'remark', label: t('scrm.remark'), value: row ? row.remark : '' },
        { name: 'status', label: t('scrm.status'), type: 'select', value: row ? row.status : 'ACTIVE', options: (data.meta.contactStatuses || []) },
        { name: 'tagIds', label: t('scrm.tags'), type: 'multiselect', value: row ? (row.tags || []).map(function (tag) { return tag.id }) : [], options: tagOptions }
      ],
      onSubmit: async function (values) {
        if (row) await api('scrm/contact/update', { id: row.id, status: values.status, remark: values.remark, tagIds: values.tagIds })
        else await api('scrm/contact', values)
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openScrmTagForm (row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.addTag'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.tagName') + ' *', value: row ? row.name : '', required: true },
        { name: 'groupName', label: t('scrm.tagGroup'), value: row ? row.groupName : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/tag', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteScrmContact (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('scrm.deleteContactConfirm', { name: row.name })))) return
    try { await api('scrm/contact/delete', { id: row.id }); await loadScrm(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function scrmCodesView (data) {
    var rows = data.codes || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openScrmCodeForm(data, null) } }, '＋ ' + t('scrm.newCode')),
        h('button', { class: 'btn', onclick: function () { openScrmWelcomeForm(null) } }, '＋ ' + t('scrm.newWelcome'))
      ),
      h('h3', { class: 'section-title' }, t('scrm.codes')),
      rows.length ? table([
        { title: t('scrm.codeName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.staffStrategy'), render: function (row) { return row.staffStrategy } },
        { title: t('scrm.dailyLimit'), key: 'dailyLimit' },
        { title: t('scrm.scannedAdded'), render: function (row) { return row.scanned + ' / ' + row.added } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openScrmCodeForm(data, row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteScrmCode(row) } }, t('common.delete')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noCodes')),
      h('h3', { class: 'section-title' }, t('scrm.welcomes')),
      (data.welcomes || []).length ? table([
        { title: t('scrm.welcomeName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.scope'), key: 'scope' },
        { title: t('scrm.text'), key: 'text', class: 'cell-wrap' }
      ], data.welcomes) : h('div', { class: 'notice' }, t('scrm.noWelcomes'))
    )
  }

  function openScrmCodeForm (data, row) {
    var tagOptions = (data.tags || []).map(function (tag) { return { value: tag.id, label: tag.name } })
    openForm({
      title: row ? t('common.edit') : t('scrm.newCode'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.codeName') + ' *', value: row ? row.name : '', required: true },
        { name: 'groupName', label: t('scrm.groupName'), value: row ? row.groupName : '' },
        { name: 'staffStrategy', label: t('scrm.staffStrategy'), type: 'select', value: row ? row.staffStrategy : 'ROUND_ROBIN', options: (data.meta.staffStrategies || []) },
        { name: 'dailyLimit', label: t('scrm.dailyLimit'), type: 'number', value: row ? row.dailyLimit : 0, min: 0 },
        { name: 'tagIds', label: t('scrm.tags'), type: 'multiselect', value: row ? row.tagIds : [], options: tagOptions }
      ],
      onSubmit: async function (values) {
        await api('scrm/code', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openScrmWelcomeForm (row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newWelcome'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.welcomeName') + ' *', value: row ? row.name : '', required: true },
        { name: 'scope', label: t('scrm.scope'), type: 'select', value: row ? row.scope : 'ALL', options: [{ value: 'ALL', label: '全部' }, { value: 'STAFF', label: '按员工' }, { value: 'CHAT', label: '按群聊' }] },
        { name: 'text', label: t('scrm.text'), type: 'textarea', value: row ? row.text : '', full: true }
      ],
      onSubmit: async function (values) {
        await api('scrm/welcome', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteScrmCode (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('scrm.deleteCodeConfirm', { name: row.name })))) return
    try { await api('scrm/code/delete', { id: row.id }); await loadScrm(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function scrmMassView (data) {
    var rows = data.mass || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openScrmMassForm(data, null) } }, '＋ ' + t('scrm.newMass')),
        h('span', { class: 'muted' }, t('scrm.massConfirmHint'))
      ),
      rows.length ? table([
        { title: t('scrm.massName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.type'), render: function (row) { return scrmLabel(data.meta.massTypes, row.type) } },
        { title: t('scrm.status'), render: function (row) { return badge(scrmLabel(data.meta.massStatuses, row.status), row.status === 'DONE' ? 'green' : row.status === 'REJECTED' || row.status === 'FAILED' ? 'red' : 'sky') } },
        { title: t('scrm.targets'), key: 'total' },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            row.status === 'PENDING_REVIEW' ? h('button', { class: 'btn small', onclick: function () { void reviewScrmMass(row, 'approve') } }, t('scrm.approve')) : null,
            row.status === 'PENDING_REVIEW' ? h('button', { class: 'btn small danger', onclick: function () { void reviewScrmMass(row, 'reject') } }, t('scrm.reject')) : null,
            h('button', { class: 'btn small', onclick: function () { openScrmMassForm(data, row) } }, t('common.edit')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noMass'))
    )
  }

  function scrmLabel (list, value) {
    var item = (list || []).find(function (row) { return row.value === value })
    return item ? item.label : value
  }

  function openScrmMassForm (data, row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newMass'),
      submitText: t('common.save'),
      notice: t('scrm.massConfirmHint'),
      fields: [
        { name: 'name', label: t('scrm.massName') + ' *', value: row ? row.name : '', required: true },
        { name: 'type', label: t('scrm.type'), type: 'select', value: row ? row.type : 'CONTACT', options: (data.meta.massTypes || []) },
        { name: 'text', label: t('scrm.text'), type: 'textarea', value: row ? row.content.text : '', full: true },
        { name: 'linkUrl', label: t('scrm.linkUrl'), value: row ? row.content.linkUrl : '' },
        { name: 'linkTitle', label: t('scrm.linkTitle'), value: row ? row.content.linkTitle : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/mass', {
          id: row ? row.id : 0,
          name: values.name,
          type: values.type,
          content: { text: values.text, linkUrl: values.linkUrl, linkTitle: values.linkTitle }
        })
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function reviewScrmMass (row, decision) {
    try { await api('scrm/mass/review', { id: row.id, decision: decision }); await loadScrm(); toast(t('common.saved'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function scrmSopsView (data) {
    var rows = data.sops || []
    return h('div', null,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { openScrmSopForm(data, null) } }, '＋ ' + t('scrm.newSop'))),
      rows.length ? table([
        { title: t('scrm.sopName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.trigger'), render: function (row) { return scrmLabel(data.meta.sopTriggers, row.trigger) } },
        { title: t('scrm.actions'), render: function (row) { return (row.actions || []).map(function (action) { return scrmLabel(data.meta.sopActions, action.kind) }).join(' → ') } },
        { title: t('scrm.version'), key: 'version' },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openScrmSopForm(data, row) } }, t('common.edit')) } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noSops'))
    )
  }

  function openScrmSopForm (data, row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newSop'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.sopName') + ' *', value: row ? row.name : '', required: true },
        { name: 'trigger', label: t('scrm.trigger'), type: 'select', value: row ? row.trigger : 'JOIN', options: (data.meta.sopTriggers || []) },
        { name: 'actions', label: t('scrm.actionKinds'), type: 'multiselect', value: row ? row.actions.map(function (action) { return action.kind }) : [], options: (data.meta.sopActions || []) },
        { name: 'enabled', label: t('scrm.enabled'), type: 'checkbox', value: row ? row.enabled : true }
      ],
      onSubmit: async function (values) {
        await api('scrm/sop', {
          id: row ? row.id : 0,
          name: values.name,
          trigger: values.trigger,
          actions: (values.actions || []).map(function (kind) { return { kind: kind, config: {} } }),
          enabled: Boolean(values.enabled)
        })
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function scrmComplianceView (data) {
    var words = data.sensitiveWords || []
    var check = S.scrmCheckResult
    return h('div', null,
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { class: 'section-title', style: 'margin:0' }, t('scrm.sensitiveWords')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: function () { openScrmSensitiveForm(null) } }, '＋ ' + t('scrm.addWord'))
        ),
        words.length ? table([
          { title: t('scrm.word'), key: 'word', class: 'cell-strong' },
          { title: t('scrm.group'), key: 'group' },
          { title: t('scrm.action'), render: function (row) { return scrmLabel(data.meta.sensitiveActions, row.action) } },
          { title: t('scrm.direction'), render: function (row) { return scrmLabel(data.meta.sensitiveDirections, row.direction) } },
          { title: t('scrm.enabled'), render: function (row) { return row.enabled ? badge(t('scrm.yes'), 'green') : badge(t('scrm.no'), 'gray') } },
          { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openScrmSensitiveForm(row) } }, t('common.edit')) } }
        ], words) : h('div', { class: 'notice' }, t('scrm.noWords'))
      ),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h3', { class: 'section-title' }, t('scrm.checkText')),
        h('div', { field: 'text' }, h('textarea', { id: 'scrm-check-text', rows: 3, style: 'width:100%' })),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: async function () {
            var node = document.getElementById('scrm-check-text')
            try { S.scrmCheckResult = await api('scrm/check', { text: node ? node.value : '' }); render() } catch (error) { reportError(t('common.error'), error) }
          } }, t('scrm.runCheck'))
        ),
        check ? h('div', null,
          h('div', null, check.blocked ? badge(t('scrm.blocked'), 'red') : badge(t('scrm.passed'), 'green')),
          h('div', { class: 'excerpt', style: 'margin-top:6px;white-space:pre-wrap' }, check.replaced),
          (check.hits || []).length ? h('div', { class: 'tags' }, check.hits.map(function (hit, index) { return h('span', { class: 'pill', key: index }, hit.word + ' · ' + hit.action) })) : null
        ) : null
      )
    )
  }

  function openScrmSensitiveForm (row) {
    var data = S.scrmData
    openForm({
      title: row ? t('common.edit') : t('scrm.addWord'),
      submitText: t('common.save'),
      fields: [
        { name: 'word', label: t('scrm.word') + ' *', value: row ? row.word : '', required: true },
        { name: 'group', label: t('scrm.group'), value: row ? row.group : '' },
        { name: 'action', label: t('scrm.action'), type: 'select', value: row ? row.action : 'BLOCK', options: (data.meta.sensitiveActions || []) },
        { name: 'direction', label: t('scrm.direction'), type: 'select', value: row ? row.direction : 'OUTBOUND', options: (data.meta.sensitiveDirections || []) },
        { name: 'replacement', label: t('scrm.replacement'), value: row ? row.replacement : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/sensitive', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function scrmMaterialsView (data) {
    var rows = data.materials || []
    return h('div', null,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { openScrmMaterialForm(null) } }, '＋ ' + t('scrm.newMaterial'))),
      rows.length ? table([
        { title: t('scrm.materialTitle'), key: 'title', class: 'cell-strong' },
        { title: t('scrm.type'), render: function (row) { return scrmLabel(data.meta.materialTypes, row.type) } },
        { title: t('scrm.text'), key: 'content', class: 'cell-wrap' },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openScrmMaterialForm(row) } }, t('common.edit')) } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noMaterials'))
    )
  }

  function openScrmMaterialForm (row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newMaterial'),
      submitText: t('common.save'),
      fields: [
        { name: 'title', label: t('scrm.materialTitle') + ' *', value: row ? row.title : '', required: true },
        { name: 'type', label: t('scrm.type'), type: 'select', value: row ? row.type : 'TEXT', options: (S.scrmData.meta.materialTypes || []) },
        { name: 'content', label: t('scrm.text'), type: 'textarea', value: row ? row.content : '', full: true },
        { name: 'link', label: t('scrm.linkUrl'), value: row ? row.link : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/material', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  // ---------- AI 获客（字段对齐平台 packages/contracts/src/acquisition.ts） ----------

  function acqShell () {
    if (!S.acqData) {
      if (!S.busy) {
        S.busy = true
        void loadAcq().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.acqData
    var tabs = [
      ['leads', t('acq.leads')],
      ['outreach', t('acq.outreach')],
      ['profiles', t('acq.profiles')],
      ['playbooks', t('acq.playbooks')],
      ['followups', t('acq.followups')],
      ['insights', t('acq.insights')]
    ]
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('acq.title') }),
        h('p', { text: t('acq.hint') })
      ),
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', {
          class: 'tab' + (S.acqView === item[0] ? ' active' : ''),
          onclick: function () { S.acqView = item[0]; render() }
        }, item[1])
      })),
      S.acqView === 'outreach'
        ? acqOutreachView(data)
        : S.acqView === 'profiles'
          ? acqProfilesView(data)
          : S.acqView === 'playbooks'
            ? acqPlaybooksView(data)
            : S.acqView === 'followups'
              ? acqFollowUpsView(data)
              : S.acqView === 'insights'
                ? acqInsightsView(data)
                : acqLeadsView(data)
    )
  }

  function acqLeadsView (data) {
    var leads = data.leads || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openAcqImportForm() } }, '＋ ' + t('acq.importLeads'))
      ),
      leads.length ? table([
        { title: t('acq.nickname'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.nickname), h('div', { class: 'muted' }, row.platform || row.profileUrl || '—')) } },
        { title: t('acq.score'), render: function (row) { return h('strong', null, String(row.intentScore || 0) + ' ') } },
        { title: t('acq.level'), render: function (row) { return growthLevelBadge(row.intentLevel) } },
        { title: t('acq.status'), render: function (row) { return badge(acqStatusLabel(data, row.status), row.status === 'CONVERTED' ? 'green' : row.status === 'IGNORED' ? 'gray' : 'sky') } },
        { title: t('acq.evidence'), render: function (row) { return row.evidenceCount || 0 } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small primary', onclick: function () { void openAcqLeadDetail(row.id) } }, t('acq.detail')),
            h('button', { class: 'btn small', onclick: function () { void scoreAcqLead(row.id) } }, t('acq.aiScore')))
        } }
      ], leads) : h('div', { class: 'notice' }, t('acq.noLeads'))
    )
  }

  function acqStatusLabel (data, status) {
    var item = ((data.meta && data.meta.leadStatuses) || []).find(function (row) { return row.value === status })
    return item ? item.label : status
  }

  function openAcqImportForm () {
    openForm({
      title: t('acq.importLeads'),
      submitText: t('common.save'),
      fields: [{
        name: 'json',
        label: t('acq.importHint'),
        type: 'textarea',
        full: true,
        placeholder: '[{"nickname":"某某","platform":"小红书","profileUrl":"https://…","excerpt":"…","contacts":[{"field":"wechat","value":"abc"}]}]'
      }],
      onSubmit: async function (values) {
        var parsed
        try { parsed = JSON.parse(values.json || '[]') } catch (error) { throw new Error(t('acq.importBadJson')) }
        if (!Array.isArray(parsed) || !parsed.length) throw new Error(t('acq.importBadJson'))
        var result = await api('acq/lead/import', { leads: parsed })
        await loadAcq()
        toast(t('acq.imported', { created: result.created || 0, duplicate: result.duplicate || 0 }), 'ok')
        render()
      }
    })
  }

  async function scoreAcqLead (id) {
    try {
      if (!S.aiModel) { toast(t('ai.modelMissing'), 'error'); return }
      await api('acq/lead/score', { id: id, model: S.aiModel })
      await loadAcq()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function openAcqLeadDetail (id) {
    try {
      var detail = await api('acq/lead?id=' + id)
      acqLeadDetailModal(detail)
    } catch (error) { reportError(t('common.error'), error) }
  }

  function acqLeadDetailModal (lead) {
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'width:min(900px,96vw)' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, lead.nickname),
          growthLevelBadge(lead.intentLevel),
          h('span', { class: 'muted' }, lead.platform),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: close }, t('common.close'))
        ),
        lead.scoreReason ? h('div', { class: 'notice' }, lead.scoreReason) : null,
        h('h4', { class: 'section-title' }, t('acq.contacts')),
        (lead.contacts || []).length ? h('div', { class: 'tags' }, lead.contacts.map(function (contact, index) { return h('span', { class: 'pill', key: index }, contact.field + ': ' + contact.value + (contact.visibility === 'BIO_PUBLIC' ? '（简介公开）' : '（主页公开）')) })) : h('p', { class: 'muted' }, t('common.none')),
        h('h4', { class: 'section-title' }, t('acq.evidence')),
        h('div', { class: 'excerpt', style: 'max-height:240px;overflow:auto' },
          (lead.evidence || []).map(function (item, index) {
            return h('div', { key: index, style: 'margin-bottom:8px' }, h('div', { class: 'muted' }, item.sourceType + ' · ' + item.url), h('div', null, item.excerpt || item.summary || '—'))
          })),
        h('h4', { class: 'section-title' }, t('acq.outreachHistory')),
        (lead.outreach || []).length ? table([
          { title: t('acq.channel'), key: 'channel' },
          { title: t('acq.status'), key: 'status' },
          { title: t('acq.receipt'), key: 'receiptStatus' },
          { title: t('acq.message'), key: 'finalText', class: 'cell-wrap' }
        ], lead.outreach) : h('p', { class: 'muted' }, t('common.none')),
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn', onclick: function () { openAcqOutreachForm(lead) } }, t('acq.createOutreach')),
          h('button', { class: 'btn', onclick: function () { void promoteAcqLead(lead) } }, t('acq.promote')),
          h('button', { class: 'btn primary', onclick: close }, t('common.close'))
        )
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  function openAcqOutreachForm (lead) {
    var channels = ((S.acqData && S.acqData.meta && S.acqData.meta.channels) || [])
    openForm({
      title: t('acq.createOutreach') + ' · ' + lead.nickname,
      submitText: t('acq.generateDraft'),
      fields: [
        { name: 'channel', label: t('acq.channel'), type: 'select', value: 'WECHAT', options: channels },
        { name: 'goal', label: t('acq.goal'), value: '' },
        { name: 'text', label: t('acq.message'), type: 'textarea', full: true, hint: t('acq.messageHint') }
      ],
      onSubmit: async function (values) {
        await api('acq/outreach', { leadId: lead.id, channel: values.channel, goal: values.goal, text: values.text, model: S.aiModel })
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function promoteAcqLead (lead) {
    try {
      await api('acq/profile/promote', { leadId: lead.id, displayName: lead.nickname })
      await loadAcq()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function acqOutreachView (data) {
    var rows = data.outreach || []
    return rows.length ? table([
      { title: t('acq.lead'), key: 'leadNickname', class: 'cell-strong' },
      { title: t('acq.channel'), key: 'channel' },
      { title: t('acq.status'), render: function (row) { return badge(row.status, row.status === 'SENT' || row.status === 'REPLIED' ? 'green' : row.status === 'FAILED' || row.status === 'BLOCKED' ? 'red' : 'sky') } },
      { title: t('acq.receipt'), key: 'receiptStatus' },
      { title: t('acq.message'), render: function (row) { return h('div', { class: 'excerpt' }, row.finalText || row.draft) } },
      { title: t('common.actions'), render: function (row) {
        return h('div', { class: 'toolbar', style: 'margin:0' },
          h('button', { class: 'btn small', onclick: function () { void updateAcqOutreach(row, 'SENT') } }, t('acq.markSent')),
          h('button', { class: 'btn small', onclick: function () { void updateAcqOutreach(row, 'REPLIED') } }, t('acq.markReplied')))
      } }
    ], rows) : h('div', { class: 'notice' }, t('acq.noOutreach'))
  }

  async function updateAcqOutreach (row, status) {
    try { await api('acq/outreach/update', { id: row.id, status: status }); await loadAcq(); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function acqProfilesView (data) {
    var rows = data.profiles || []
    return rows.length ? table([
      { title: t('acq.customer'), key: 'displayName', class: 'cell-strong' },
      { title: t('acq.businessStatus'), render: function (row) { return badge(row.businessStatus, row.businessStatus === 'WON' ? 'green' : row.businessStatus === 'LOST' ? 'gray' : 'sky') } },
      { title: t('acq.purpose'), key: 'purpose' },
      { title: t('acq.health'), key: 'healthScore' },
      { title: t('acq.tags'), render: function (row) { return (row.tags || []).join(' / ') || '—' } },
      { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openAcqProfileForm(row) } }, t('common.edit')) } }
    ], rows) : h('div', { class: 'notice' }, t('acq.noProfiles'))
  }

  function openAcqProfileForm (profile) {
    var statuses = (S.acqData.meta.businessStatuses) || []
    openForm({
      title: t('common.edit'),
      submitText: t('common.save'),
      fields: [
        { name: 'displayName', label: t('acq.customer'), value: profile.displayName },
        { name: 'businessStatus', label: t('acq.businessStatus'), type: 'select', value: profile.businessStatus, options: statuses },
        { name: 'purpose', label: t('acq.purpose'), value: profile.purpose },
        { name: 'budget', label: t('acq.budget'), value: profile.budget },
        { name: 'timeline', label: t('acq.timeline'), value: profile.timeline },
        { name: 'decisionRole', label: t('acq.decisionRole'), value: profile.decisionRole },
        { name: 'tags', label: t('acq.tags'), value: (profile.tags || []).join(',') }
      ],
      onSubmit: async function (values) {
        await api('acq/profile/update', Object.assign({ id: profile.id }, values))
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function acqPlaybooksView (data) {
    var rows = data.playbooks || []
    return h('div', null,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { openAcqPlaybookForm(data.playbooks || [], null) } }, '＋ ' + t('acq.newPlaybook'))),
      rows.length ? table([
        { title: t('acq.playbookName'), key: 'name', class: 'cell-strong' },
        { title: t('acq.goal'), key: 'goal' },
        { title: t('acq.status'), render: function (row) { return badge(row.status, row.status === 'PUBLISHED' ? 'green' : row.status === 'ARCHIVED' ? 'gray' : 'sky') } },
        { title: t('acq.version'), key: 'currentVersion' },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openAcqPlaybookForm(rows, row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteAcqPlaybook(row) } }, t('common.delete')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('acq.noPlaybooks'))
    )
  }

  function openAcqPlaybookForm (all, row) {
    openForm({
      title: row ? t('common.edit') : t('acq.newPlaybook'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('acq.playbookName') + ' *', value: row ? row.name : '', required: true },
        { name: 'goal', label: t('acq.goal'), value: row ? row.goal : '' },
        { name: 'status', label: t('acq.status'), type: 'select', value: row ? row.status : 'DRAFT', options: [{ value: 'DRAFT', label: '草稿' }, { value: 'PUBLISHED', label: '已发布' }, { value: 'ARCHIVED', label: '已归档' }] },
        { name: 'personaAlias', label: t('acq.personaAlias'), value: row ? row.persona.alias : '' },
        { name: 'personaTone', label: t('acq.personaTone'), value: row ? row.persona.tone : '' },
        { name: 'threshold', label: t('acq.escalationTriggers'), value: row ? row.escalation.triggers.join(',') : '', hint: t('seo.commaHint') }
      ],
      onSubmit: async function (values) {
        await api('acq/playbook', {
          id: row ? row.id : 0,
          name: values.name,
          goal: values.goal,
          status: values.status,
          persona: { alias: values.personaAlias, tone: values.personaTone },
          escalation: { triggers: values.threshold }
        })
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
    void all
  }

  async function deleteAcqPlaybook (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('acq.deletePlaybookConfirm', { name: row.name })))) return
    try { await api('acq/playbook/delete', { id: row.id }); await loadAcq(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function acqFollowUpsView (data) {
    var rows = data.followUps || []
    return rows.length ? table([
      { title: t('acq.customer'), key: 'profileName', class: 'cell-strong' },
      { title: t('acq.followUpAt'), render: function (row) { return row.followUpAt ? new Date(row.followUpAt).toLocaleString() : '—' } },
      { title: t('acq.reason'), key: 'reason', class: 'cell-wrap' },
      { title: t('acq.status'), render: function (row) { return badge(row.status, row.status === 'DONE' ? 'green' : row.status === 'PENDING' ? 'sky' : 'gray') } },
      { title: t('common.actions'), render: function (row) {
        return h('div', { class: 'toolbar', style: 'margin:0' },
          h('button', { class: 'btn small', onclick: function () { void updateAcqFollowUp(row, 'DONE') } }, t('acq.done')),
          h('button', { class: 'btn small danger', onclick: function () { void updateAcqFollowUp(row, 'CANCELLED') } }, t('acq.cancel')))
      } }
    ], rows) : h('div', { class: 'notice' }, t('acq.noFollowUps'))
  }

  async function updateAcqFollowUp (row, status) {
    try { await api('acq/followup/update', { id: row.id, status: status }); await loadAcq(); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function acqInsightsView (data) {
    var dashboard = data.dashboard || { funnel: [], channels: [] }
    var reviews = data.qcReviews || []
    return h('div', null,
      h('div', { class: 'stat-grid' }, (dashboard.funnel || []).map(function (item) {
        return stat(item.label, item.count, t('acq.rate', { rate: Math.round((item.rate || 0) * 100) + '%' }))
      })),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h3', { class: 'section-title' }, t('acq.channelConversion')),
        (dashboard.channels || []).length ? table([
          { title: t('acq.channel'), key: 'label' },
          { title: t('acq.leads'), key: 'leads' },
          { title: t('acq.contactedShort'), key: 'contacted' },
          { title: t('acq.repliedShort'), key: 'replied' },
          { title: t('acq.qualifiedShort'), key: 'qualified' },
          { title: t('acq.conversion'), render: function (row) { return Math.round((row.conversionRate || 0) * 100) + '%' } }
        ], dashboard.channels) : h('p', { class: 'muted' }, t('common.none'))
      ),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h3', { class: 'section-title', style: 'margin:0' }, t('acq.qcTitle')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: function () { openAcqQcForm(data.playbooks || []) } }, t('acq.runQc'))
        ),
        reviews.length ? table([
          { title: '#', key: 'id' },
          { title: t('acq.score'), key: 'score' },
          { title: t('acq.dimensions'), render: function (row) { return (row.dimensions || []).map(function (dim) { return dim.name + ' ' + dim.score }).join(' / ') } },
          { title: t('acq.suggestions'), render: function (row) { return (row.suggestions || []).join('；') } }
        ], reviews) : h('p', { class: 'muted' }, t('acq.noQc'))
      )
    )
  }

  function openAcqQcForm (playbooks) {
    openForm({
      title: t('acq.runQc'),
      submitText: t('acq.runQc'),
      fields: [
        { name: 'playbookId', label: t('acq.playbookName'), type: 'select', value: '', options: [{ value: '', label: t('common.none') }].concat(playbooks.map(function (row) { return { value: row.id, label: row.name } })) },
        { name: 'text', label: t('acq.qcText'), type: 'textarea', full: true, required: true }
      ],
      onSubmit: async function (values) {
        await api('acq/qc', { playbookId: values.playbookId, text: values.text, model: S.aiModel })
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  // ---------- SEO 优化（字段对齐平台 packages/contracts/src/seo.ts） ----------

  function seoShell () {
    if (!S.seoData) {
      if (!S.busy) {
        S.busy = true
        void loadSeo().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.seoData
    var views = (data.meta && data.meta.views) || []
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('seo.title') }),
        h('p', { text: t('seo.hint') })
      ),
      seoProjectBar(data),
      data.project
        ? h('div', { class: 'tabs' }, views.map(function (view) {
          return h('button', {
            class: 'tab' + (S.seoView === view.value ? ' active' : ''),
            onclick: function () { S.seoView = view.value; render() }
          }, view.label)
        }))
        : h('div', { class: 'notice' }, t('seo.noProject')),
      data.project ? seoViewContent(data) : null
    )
  }

  function seoProjectBar (data) {
    var projects = data.projects || []
    return h('div', { class: 'toolbar' },
      projects.length ? singleSelect(projects.map(function (item) { return { value: item.id, label: item.domain + (item.brandName ? '（' + item.brandName + '）' : '') } }), data.project ? data.project.id : '', function (value) { void selectSeoProject(Number(value)) }) : null,
      h('button', { class: 'btn primary', onclick: function () { openSeoProjectForm(null) } }, '＋ ' + t('seo.newProject')),
      data.project ? h('button', { class: 'btn', onclick: function () { openSeoProjectForm(data.project) } }, t('seo.projectSettings')) : null,
      data.project ? h('button', { class: 'btn danger', onclick: function () { void deleteSeoProject(data.project) } }, t('seo.deleteProject')) : null
    )
  }

  async function selectSeoProject (id) {
    if (S.seoData) S.seoData.project = (S.seoData.projects || []).find(function (item) { return item.id === id }) || null
    render()
  }

  function seoViewContent (data) {
    if (S.seoView === 'audit') return seoAuditView(data)
    if (S.seoView === 'keywords') return seoKeywordsView(data)
    if (S.seoView === 'rank') return seoRankView(data)
    if (S.seoView === 'competitors') return seoCompetitorsView(data)
    if (S.seoView === 'backlinks') return seoBacklinksView(data)
    if (S.seoView === 'local') return seoLocalView(data)
    if (S.seoView === 'programmatic') return seoProgrammaticView(data)
    if (S.seoView === 'schema') return seoSchemaView(data)
    if (S.seoView === 'reports') return seoReportsView(data)
    return seoOverviewView(data)
  }

  function seoOverviewView (data) {
    var overview = data.overview
    if (!overview) return h('div', { class: 'notice' }, t('seo.noProject'))
    return h('div', null,
      h('div', { class: 'stat-grid' },
        stat(t('seo.health'), overview.healthScore === null ? '—' : overview.healthScore),
        stat(t('seo.keywordCount'), overview.keywordCount),
        stat(t('seo.trackers'), overview.trackerCount),
        stat(t('seo.audits'), overview.auditCount)
      ),
      h('div', { class: 'panel' },
        h('h3', { class: 'section-title' }, t('seo.setup')),
        overview.setup.map(function (item) {
          return h('div', { class: 'toolbar', key: item.key },
            badge(item.done ? '✓' : '○', item.done ? 'green' : 'gray'),
            h('span', null, item.label)
          )
        })
      )
    )
  }

  function seoAuditView (data) {
    var audits = data.audits || []
    var pages = data.pages || []
    var issues = data.issues || []
    var last = audits.slice().sort(function (a, b) { return b.id - a.id })[0]
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoAuditForm(data.project) } }, t('seo.runAudit')),
        h('span', { class: 'muted' }, t('seo.auditHint'))
      ),
      last ? h('div', { class: 'notice' },
        t('seo.lastAudit', { url: last.startUrl, pages: last.pageCount, issues: last.issueCount, score: last.healthScore === null ? '—' : last.healthScore }),
        ' ',
        badge(last.status === 'DONE' ? t('seo.done') : last.status, last.status === 'DONE' ? 'green' : 'orange')
      ) : null,
      issues.length ? h('div', null,
        h('h3', { class: 'section-title' }, t('seo.issues')),
        table([
          { title: t('seo.issueType'), key: 'typeLabel' },
          { title: t('seo.severity'), render: function (row) { return badge(row.severity, row.severity === 'CRITICAL' ? 'red' : row.severity === 'WARNING' ? 'orange' : 'gray') } },
          { title: t('seo.page'), key: 'url', class: 'cell-wrap' },
          { title: t('seo.detail'), key: 'detail' },
          { title: t('seo.fixHint'), key: 'fixHint', class: 'cell-wrap' }
        ], issues)
      ) : null,
      pages.length ? h('div', null,
        h('h3', { class: 'section-title' }, t('seo.pages')),
        table([
          { title: 'URL', key: 'url', class: 'cell-wrap' },
          { title: t('seo.titleTag'), key: 'title', class: 'cell-wrap' },
          { title: t('seo.words'), key: 'wordCount' },
          { title: 'H1', render: function (row) { return (row.h1 || []).length } },
          { title: t('seo.imagesAlt'), render: function (row) { return (row.imageCount || 0) + ' / ' + (row.imagesMissingAlt || 0) } },
          { title: t('seo.fetch'), render: function (row) { return badge(row.fetchStatus, row.fetchStatus === 'OK' ? 'green' : 'red') } }
        ], pages)
      ) : null
    )
  }

  function openSeoAuditForm (project) {
    openForm({
      title: t('seo.runAudit'),
      submitText: t('seo.runAudit'),
      notice: t('seo.auditRunningHint'),
      fields: [
        { name: 'startUrl', label: t('seo.startUrl'), value: 'https://' + project.domain + '/', full: true },
        { name: 'maxPages', label: t('seo.maxPages'), type: 'number', value: 30, min: 1 }
      ],
      onSubmit: async function (values) {
        await api('seo/audit', { projectId: project.id, startUrl: values.startUrl, maxPages: values.maxPages })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function seoKeywordsView (data) {
    var keywords = data.keywords || []
    var clusters = data.clusters || []
    var query = (S.seoQuery || '').toLowerCase()
    var rows = keywords.filter(function (row) { return !query || row.keyword.toLowerCase().indexOf(query) >= 0 })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('seo.searchKeyword'), value: S.seoQuery, style: 'min-width:200px', onchange: function (event) { S.seoQuery = event.target.value.trim(); render() } }),
        h('button', { class: 'btn primary', onclick: function () { openSeoResearchForm(data.project) } }, t('seo.aiResearch')),
        h('button', { class: 'btn', onclick: function () { openSeoKeywordForm(data.project) } }, '＋ ' + t('seo.addKeyword')),
        h('button', { class: 'btn', disabled: !keywords.length, onclick: function () { void clusterSeo(data.project) } }, t('seo.cluster')),
        h('button', { class: 'btn', disabled: !keywords.length, onclick: function () { void refreshSeoMetrics(data.project) } }, t('seo.refreshMetrics'))
      ),
      clusters.length ? h('div', { class: 'tags', style: 'margin:10px 0' }, clusters.map(function (cluster) { return h('span', { class: 'pill', key: cluster.id }, cluster.name + ' · ' + cluster.keywordCount) })) : null,
      rows.length ? table([
        { title: t('seo.keyword'), key: 'keyword', class: 'cell-strong' },
        { title: t('seo.volume'), render: function (row) { return row.volume === null ? '—' : row.volume } },
        { title: 'CPC', render: function (row) { return row.cpc === null ? '—' : row.cpc } },
        { title: t('seo.difficulty'), render: function (row) { return row.difficulty === null ? '—' : row.difficulty } },
        { title: t('seo.intent'), key: 'intent' },
        { title: t('seo.source'), key: 'source' },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small danger', onclick: function () { void deleteSeoKeyword(row) } }, t('common.delete')) } }
      ], rows) : h('div', { class: 'notice' }, t('seo.noKeywords'))
    )
  }

  function openSeoResearchForm (project) {
    openForm({
      title: t('seo.aiResearch'),
      submitText: t('seo.research'),
      notice: t('skills.runningHint'),
      fields: [
        { name: 'seed', label: t('seo.seed'), required: true, full: true },
        { name: 'region', label: t('seo.region'), value: '中文' },
        modelField()
      ],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        await api('seo/keywords/research', { projectId: project.id, seed: values.seed, region: values.region, model: model })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openSeoKeywordForm (project) {
    openForm({
      title: t('seo.addKeyword'),
      submitText: t('common.save'),
      fields: [
        { name: 'keywords', label: t('seo.keywordList'), type: 'textarea', full: true, placeholder: t('seo.keywordListHint') }
      ],
      onSubmit: async function (values) {
        var list = String(values.keywords || '').split(/[\n,，、]+/).map(function (item) { return item.trim() }).filter(Boolean).map(function (keyword) { return { keyword: keyword, source: 'AI' } })
        if (!list.length) throw new Error(t('modal.required'))
        await api('seo/keywords', { projectId: project.id, keywords: list })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function clusterSeo (project) {
    try { await api('seo/cluster', { projectId: project.id }); await loadSeo(); toast(t('common.saved'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  async function refreshSeoMetrics (project) {
    try {
      var count = await api('seo/keywords/metrics', { projectId: project.id })
      await loadSeo()
      toast(t('seo.metricsUpdated', { count: count || 0 }), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteSeoKeyword (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteKeywordConfirm', { keyword: row.keyword })))) return
    try { await api('seo/keyword/delete', { id: row.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function seoRankView (data) {
    var trackers = data.trackers || []
    var rankKeywords = data.rankKeywords || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoRankTrackerForm(data.project, null) } }, '＋ ' + t('seo.newTracker'))
      ),
      trackers.length ? trackers.map(function (tracker) {
        var rows = rankKeywords.filter(function (row) { return row.trackerId === tracker.id })
        return h('article', { class: 'feature-card', key: tracker.id, style: 'margin-bottom:12px' },
          h('div', { class: 'tagline' }, (data.meta.devices || []).map(function (item) { return item.value === tracker.device ? item.label : '' }).join('') || tracker.device),
          h('h3', null, tracker.domain + ' ', badge(tracker.frequency, 'sky')),
          h('p', { class: 'muted' }, t('seo.trackerSummary', { count: tracker.keywordCount, reads: tracker.reads, position: tracker.lastPosition === null ? '—' : tracker.lastPosition })),
          rows.length ? h('div', { class: 'tags' }, rows.map(function (row) { return h('span', { class: 'pill', key: row.id }, row.keyword + '：' + (row.lastPosition === null ? '未排名' : '#' + row.lastPosition)) })) : h('p', { class: 'muted' }, t('seo.noRankKeywords')),
          h('div', { class: 'actions' },
            h('button', { class: 'btn small', onclick: function () { openSeoRankKeywordsForm(tracker) } }, t('seo.addKeywords')),
            h('button', { class: 'btn small primary', onclick: function () { void runSeoRank(tracker) } }, t('seo.runCheck')),
            h('button', { class: 'btn small', onclick: function () { openSeoRankTrackerForm(data.project, tracker) } }, t('common.edit'))
          )
        )
      }) : h('div', { class: 'notice' }, t('seo.noTrackers'))
    )
  }

  function openSeoRankTrackerForm (project, tracker) {
    openForm({
      title: tracker ? t('common.edit') : t('seo.newTracker'),
      submitText: t('common.save'),
      fields: [
        { name: 'device', label: t('seo.device'), type: 'select', value: tracker ? tracker.device : 'DESKTOP', options: (S.seoData.meta.devices || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'frequency', label: t('seo.frequency'), type: 'select', value: tracker ? tracker.frequency : 'WEEKLY', options: (S.seoData.meta.frequencies || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'depth', label: t('seo.depth'), type: 'number', value: tracker ? tracker.depth : 20, min: 10, max: 100 }
      ],
      onSubmit: async function (values) {
        await api('seo/tracker', Object.assign({ id: tracker ? tracker.id : 0, projectId: project.id }, values))
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openSeoRankKeywordsForm (tracker) {
    openForm({
      title: t('seo.addKeywords'),
      submitText: t('common.save'),
      fields: [{ name: 'keywords', label: t('seo.keywordList'), type: 'textarea', full: true, placeholder: t('seo.keywordListHint') }],
      onSubmit: async function (values) {
        await api('seo/tracker/keywords', { trackerId: tracker.id, keywords: values.keywords })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function runSeoRank (tracker) {
    try {
      await api('seo/tracker/run', { trackerId: tracker.id })
      await loadSeo()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function seoCompetitorsView (data) {
    var result = S.seoCompetitorResult
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { void runSeoCompetitors(data.project) } }, t('seo.runCompare')),
        h('span', { class: 'muted' }, t('seo.compareHint'))
      ),
      result && result.pages ? table([
        { title: t('seo.domain'), key: 'domain', class: 'cell-strong' },
        { title: t('seo.titleTag'), key: 'title', class: 'cell-wrap' },
        { title: t('seo.words'), key: 'wordCount' },
        { title: 'H1', key: 'h1' },
        { title: t('seo.internalLinks'), key: 'internalLinks' },
        { title: t('seo.images'), key: 'images' },
        { title: 'JSON-LD', render: function (row) { return row.hasJsonLd ? badge('✓', 'green') : badge('✗', 'gray') } }
      ], result.pages) : null,
      result && result.aiAnalysis ? h('div', { class: 'panel', style: 'margin-top:12px' }, h('h3', { class: 'section-title' }, t('seo.aiAnalysis')), h('div', { style: 'white-space:pre-wrap' }, result.aiAnalysis)) : null
    )
  }

  async function runSeoCompetitors (project) {
    try {
      if (!S.aiModel) { toast(t('ai.modelMissing'), 'error'); return }
      S.seoCompetitorResult = await api('seo/competitors', { projectId: project.id, model: S.aiModel })
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function seoBacklinksView (data) {
    var prospects = data.prospects || []
    var result = S.seoBacklinkResult
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', onclick: function () { void runSeoBacklinks(data.project) } }, t('seo.queryBacklinks')),
        h('button', { class: 'btn primary', onclick: function () { openSeoProspectForm(data.project) } }, '＋ ' + t('seo.addProspect'))
      ),
      result ? h('div', { class: 'notice' }, result.available ? t('seo.backlinksSummary', { total: result.totalBacklinks, domains: result.referringDomains }) : (result.note || t('seo.backlinksUnavailable'))) : null,
      prospects.length ? table([
        { title: t('seo.domain'), key: 'domain', class: 'cell-strong' },
        { title: 'URL', key: 'url', class: 'cell-wrap' },
        { title: t('seo.contactEmail'), key: 'contactEmail' },
        { title: t('seo.status'), render: function (row) { return badge((SEO_PROSPECT_LABELS[row.status]) || row.status, row.status === 'WON' ? 'green' : row.status === 'REJECTED' ? 'gray' : 'sky') } },
        { title: t('common.actions'), render: function (row) { return h('div', { class: 'toolbar', style: 'margin:0' }, h('button', { class: 'btn small', onclick: function () { void advanceProspect(row) } }, t('seo.advance')), h('button', { class: 'btn small danger', onclick: function () { void deleteProspect(row) } }, t('common.delete'))) } }
      ], prospects) : h('div', { class: 'notice' }, t('seo.noProspects'))
    )
  }

  async function runSeoBacklinks (project) {
    try { S.seoBacklinkResult = await api('seo/backlinks', { projectId: project.id }); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function openSeoProspectForm (project) {
    openForm({
      title: t('seo.addProspect'),
      submitText: t('common.save'),
      fields: [
        { name: 'url', label: 'URL *', required: true, placeholder: 'https://' },
        { name: 'domain', label: t('seo.domain') },
        { name: 'contactEmail', label: t('seo.contactEmail') },
        { name: 'contactUrl', label: t('seo.contactUrl') },
        { name: 'outreachAngle', label: t('seo.outreachAngle'), type: 'textarea', full: true },
        { name: 'note', label: t('seo.note'), type: 'textarea', full: true }
      ],
      onSubmit: async function (values) {
        await api('seo/prospect', Object.assign({ projectId: project.id }, values))
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function advanceProspect (row) {
    var order = ['NEW', 'CONTACTED', 'REPLIED', 'WON']
    var next = order[Math.min(order.length - 1, order.indexOf(row.status) + 1)]
    try { await api('seo/prospect/update', { id: row.id, status: next }); await loadSeo(); render() } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteProspect (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteProspectConfirm', { domain: row.domain })))) return
    try { await api('seo/prospect/delete', { id: row.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function seoLocalView (data) {
    return h('div', { class: 'panel' },
      h('h3', { class: 'section-title' }, t('seo.localTitle')),
      h('p', { class: 'muted' }, t('seo.localHint')),
      h('p', { class: 'muted' }, t('seo.localData', { domain: data.project ? data.project.domain : '' }))
    )
  }

  function seoProgrammaticView (data) {
    var runs = data.programmaticRuns || []
    var pages = data.programmaticPages || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoProgrammaticForm(data.project) } }, t('seo.generatePages'))
      ),
      runs.length ? runs.map(function (run) {
        var runPages = pages.filter(function (page) { return page.runId === run.id })
        return h('article', { class: 'feature-card', key: run.id, style: 'margin-bottom:12px' },
          h('h3', null, run.keywordPattern + ' ', badge(run.rowCount + ' 页', 'sky')),
          h('p', { class: 'muted' }, new Date(run.createdAt).toLocaleString()),
          h('div', { class: 'tags' }, runPages.slice(0, 8).map(function (page) { return h('span', { class: 'pill', key: page.id }, page.slug) })),
          h('div', { class: 'actions' },
            h('button', { class: 'btn small', onclick: function () { exportProgrammatic(run, runPages) } }, t('seo.exportJson')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteSeoProgrammatic(run) } }, t('common.delete'))
          )
        )
      }) : h('div', { class: 'notice' }, t('seo.noProgrammatic'))
    )
  }

  function openSeoProgrammaticForm (project) {
    openForm({
      title: t('seo.generatePages'),
      submitText: t('seo.generate'),
      notice: t('skills.runningHint'),
      fields: [
        { name: 'keywordPattern', label: t('seo.pagePattern'), value: '{keyword}', full: true },
        { name: 'keywords', label: t('seo.keywordList'), type: 'textarea', full: true, placeholder: t('seo.keywordListHint') },
        modelField()
      ],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        await api('seo/programmatic', { projectId: project.id, keywordPattern: values.keywordPattern, keywords: values.keywords, model: model })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function exportProgrammatic (run, pages) {
    downloadText('seo-' + run.id + '.json', JSON.stringify(pages, null, 2), 'application/json')
  }

  async function deleteSeoProgrammatic (run) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteProgrammaticConfirm', { name: run.keywordPattern })))) return
    try { await api('seo/programmatic/delete', { id: run.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function seoSchemaView (data) {
    var result = S.seoSchemaResult
    var indexnow = data.indexnow || []
    var baidu = data.baidu || []
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', { class: 'section-title' }, t('seo.schemaTitle')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', onclick: function () { openSeoSchemaForm(data.project) } }, t('seo.generateSchema'))
        ),
        result ? h('div', { style: 'margin-top:10px' },
          h('div', { class: 'toolbar' }, badge(result.mode === 'llm' ? 'AI' : t('seo.ruleMode'), result.mode === 'llm' ? 'sky' : 'gray'), badge(result.valid ? t('seo.valid') : t('seo.invalid'), result.valid ? 'green' : 'red')),
          result.issues && result.issues.length ? h('div', { class: 'notice warn' }, result.issues.join('；')) : null,
          h('pre', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:240px;overflow:auto' }, result.jsonLd)
        ) : null
      ),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h3', { class: 'section-title' }, t('seo.indexingTitle')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: function () { openSeoSubmitForm('indexnow') } }, t('seo.submitIndexnow')),
          h('button', { class: 'btn', onclick: function () { openSeoSubmitForm('baidu') } }, t('seo.submitBaidu'))
        ),
        indexnow.length || baidu.length ? table([
          { title: t('seo.channel'), render: function (row) { return row.channel } },
          { title: t('seo.urlCount'), render: function (row) { return (row.urls || []).length } },
          { title: t('seo.submittedAt'), render: function (row) { return new Date(row.createdAt).toLocaleString() } }
        ], indexnow.map(function (row) { return Object.assign({ channel: 'IndexNow' }, row) }).concat(baidu.map(function (row) { return Object.assign({ channel: '百度' }, row) }))) : h('p', { class: 'muted' }, t('seo.noSubmissions'))
      )
    )
  }

  function openSeoSchemaForm (project) {
    var types = (S.seoData.meta.schemaTypes || [])
    openForm({
      title: t('seo.generateSchema'),
      submitText: t('seo.generate'),
      fields: [
        { name: 'type', label: t('seo.schemaType'), type: 'select', value: 'ARTICLE', options: types },
        { name: 'name', label: t('seo.schemaName'), required: true },
        { name: 'url', label: 'URL', value: project ? 'https://' + project.domain + '/' : '', required: true },
        { name: 'description', label: t('seo.description'), type: 'textarea', full: true },
        { name: 'useAi', label: t('seo.useAi'), type: 'checkbox', value: true },
        modelField()
      ],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        S.seoSchemaResult = await api('seo/schema', Object.assign({ model: model }, values))
        render()
      }
    })
  }

  function openSeoSubmitForm (channel) {
    openForm({
      title: channel === 'indexnow' ? t('seo.submitIndexnow') : t('seo.submitBaidu'),
      submitText: t('common.save'),
      notice: t('seo.submitHint'),
      fields: [{ name: 'urls', label: t('seo.urls'), type: 'textarea', full: true, placeholder: 'https://example.com/a\nhttps://example.com/b' }],
      onSubmit: async function (values) {
        await api(channel === 'indexnow' ? 'seo/indexnow' : 'seo/baidu', { urls: values.urls })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function seoReportsView (data) {
    var reports = data.reports || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoReportForm(data.project) } }, t('seo.generateReport'))
      ),
      reports.length ? table([
        { title: t('seo.reportTitle'), key: 'title', class: 'cell-strong' },
        { title: t('seo.createdAt'), render: function (row) { return new Date(row.createdAt).toLocaleString() } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openReportModal(row) } }, t('skills.view')),
            h('button', { class: 'btn small', onclick: function () { downloadText('seo-report-' + row.id + '.md', row.body || '', 'text/markdown') } }, t('seo.download')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteSeoReport(row) } }, t('common.delete')))
        } }
      ], reports) : h('div', { class: 'notice' }, t('seo.noReports'))
    )
  }

  function openSeoReportForm (project) {
    openForm({
      title: t('seo.generateReport'),
      submitText: t('seo.generate'),
      notice: t('skills.runningHint'),
      fields: [modelField()],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        await api('seo/report', { projectId: project.id, model: model })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openReportModal (report) {
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'width:min(900px,96vw)' },
        h('h3', null, report.title),
        h('div', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:65vh;overflow:auto' }, report.body || ''),
        h('div', { class: 'modal-actions' }, h('button', { class: 'btn primary', onclick: close }, t('common.close')))
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  async function deleteSeoReport (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteReportConfirm', { title: row.title })))) return
    try { await api('seo/report/delete', { id: row.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function openSeoProjectForm (project) {
    var roles = (S.seoData && S.seoData.meta && S.seoData.meta.keyPageRoles) || []
    openForm({
      title: project ? t('seo.projectSettings') : t('seo.newProject'),
      submitText: t('common.save'),
      fields: [
        { name: 'domain', label: t('seo.domain') + ' *', value: project ? project.domain : '', required: true, placeholder: 'example.com' },
        { name: 'brandName', label: t('seo.brandName'), value: project ? project.brandName : '' },
        { name: 'languageCode', label: t('seo.language'), value: project ? project.languageCode : 'zh' },
        { name: 'locationCode', label: t('seo.location'), type: 'number', value: project ? project.locationCode : 2840 },
        { name: 'competitors', label: t('seo.competitors'), value: project ? (project.competitors || []).join(',') : '', hint: t('seo.commaHint') },
        { name: 'note', label: t('seo.note'), type: 'textarea', value: project ? project.note : '', full: true }
      ],
      onSubmit: async function (values) {
        await api('seo/project', Object.assign({ id: project ? project.id : 0 }, values))
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteSeoProject (project) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteProjectConfirm', { domain: project.domain })))) return
    try { await api('seo/project/delete', { id: project.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function navShell () {
    if (!S.navData) {
      if (!S.busy) {
        S.busy = true
        void loadNav().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.navData
    var categories = (data.categories || []).slice().sort(function (left, right) {
      return left.sortOrder - right.sortOrder || left.id - right.id
    })
    var byId = {}
    categories.forEach(function (category) { byId[category.id] = category })
    var query = S.navQuery.toLowerCase()
    var items = (data.items || []).filter(function (item) {
      if (!S.navManage && !item.visible) return false
      if (!query) return true
      return (item.title + ' ' + item.description).toLowerCase().indexOf(query) >= 0
    })
    var sections = categories.filter(function (category) { return category.parentId === null }).map(function (category) {
      var children = categories.filter(function (item) { return item.parentId === category.id }).map(function (child) {
        return { category: child, rows: items.filter(function (item) { return item.categoryId === child.id }) }
      })
      return {
        category: category,
        rows: items.filter(function (item) { return item.categoryId === category.id }),
        children: children
      }
    }).filter(function (section) {
      return S.navManage || section.rows.length || section.children.some(function (child) { return child.rows.length })
    })
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('nav.title') }),
        h('p', { text: t('nav.hint') })
      ),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('nav.searchPlaceholder'),
          value: S.navQuery,
          style: 'min-width:240px',
          onchange: function (event) { S.navQuery = event.target.value.trim(); render() }
        }),
        h('button', { class: 'btn', onclick: function () { S.navQuery = ''; render() } }, t('common.all')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { exportNav() } }, t('nav.export')),
        h('button', { class: 'btn', onclick: function () { openNavImport() } }, t('nav.import')),
        h('button', { class: 'btn', onclick: function () { openNavCategoryForm(null) } }, '＋ ' + t('nav.addCategory')),
        h('button', {
          class: 'btn',
          disabled: !categories.length,
          onclick: function () { openNavItemForm(null) }
        }, '＋ ' + t('nav.addItem')),
        h('button', {
          class: 'btn' + (S.navManage ? ' primary' : ''),
          onclick: function () { S.navManage = !S.navManage; render() }
        }, S.navManage ? t('nav.done') : t('nav.manage'))
      ),
      S.navManage ? h('div', { class: 'notice' }, t('nav.manageHint')) : null,
      sections.length ? sections.map(function (section) {
        var total = S.navQuery || !S.navManage
          ? section.rows.length + section.children.reduce(function (sum, child) { return sum + child.rows.length }, 0)
          : (section.category.itemCount !== undefined ? section.category.itemCount : section.rows.length)
        return h('div', { key: section.category.id },
          h('div', { class: 'toolbar', style: 'margin-top:12px' },
            h('h3', { style: 'margin:0' }, section.category.name),
            h('span', { class: 'muted' }, t('nav.itemCount', { count: total })),
            S.navManage ? h('div', { class: 'spacer' }) : null,
            S.navManage ? h('button', { class: 'btn small', onclick: function () { openNavCategoryForm(section.category) } }, t('common.edit')) : null,
            S.navManage ? h('button', { class: 'btn small danger', onclick: function () { void deleteNavCategory(section.category) } }, t('common.delete')) : null
          ),
          navItemGrid(section.rows),
          section.children.map(function (child) {
            return h('div', { key: child.category.id },
              h('div', { class: 'toolbar', style: 'margin-top:10px' },
                h('h4', { style: 'margin:0' }, child.category.name),
                h('span', { class: 'muted' }, t('nav.itemCount', { count: child.rows.length })),
                S.navManage ? h('div', { class: 'spacer' }) : null,
                S.navManage ? h('button', { class: 'btn small', onclick: function () { openNavCategoryForm(child.category) } }, t('common.edit')) : null,
                S.navManage ? h('button', { class: 'btn small danger', onclick: function () { void deleteNavCategory(child.category) } }, t('common.delete')) : null
              ),
              navItemGrid(child.rows)
            )
          })
        )
      }) : h('div', { class: 'notice' }, t('nav.empty'))
    )
  }

  function navItemGrid (rows) {
    return h('div', { class: 'feature-grid' }, rows.map(function (item) {
      var categories = (S.navData && S.navData.categories) || []
      var category = categories.find(function (row) { return row.id === item.categoryId })
      return h('article', { class: 'feature-card', key: item.id },
        h('div', { class: 'tagline' },
          item.logoUrl ? h('img', { src: safeHref(item.logoUrl), alt: item.title, style: 'width:18px;height:18px;object-fit:contain;vertical-align:-3px;margin-right:5px' }) : null,
          category ? category.name : ''
        ),
        h('h3', null, item.title),
        h('p', { text: item.description || '—' }),
        h('div', { class: 'actions' },
          h('a', { class: 'btn primary', href: item.url, target: '_blank', rel: 'noreferrer' }, t('nav.open')),
          S.navManage ? h('button', { class: 'btn small', onclick: function () { openNavItemForm(item) } }, t('common.edit')) : null,
          S.navManage ? h('button', { class: 'btn small danger', onclick: function () { void deleteNavItem(item) } }, t('common.delete')) : null
        )
      )
    }))
  }

  function exportNav () {
    var json = JSON.stringify({ categories: S.navData.categories || [], items: S.navData.items || [] }, null, 2)
    var blob = new Blob([json], { type: 'application/json' })
    var url = URL.createObjectURL(blob)
    var link = document.createElement('a')
    link.href = url
    link.download = 'awbotdsh-nav.json'
    link.click()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  function openNavImport () {
    openForm({
      title: t('nav.import'),
      submitText: t('nav.import'),
      fields: [
        { name: 'json', label: t('nav.importHint'), type: 'textarea', value: '', full: true }
      ],
      onSubmit: async function (values) {
        var parsed
        try {
          parsed = JSON.parse(values.json || '{}')
        } catch (error) {
          throw new Error(t('nav.importHint'))
        }
        if (!parsed || typeof parsed !== 'object' || (!Array.isArray(parsed.categories) && !Array.isArray(parsed.items))) {
          throw new Error(t('nav.importHint'))
        }
        var result = await api('nav/import', parsed)
        await loadNav()
        toast(t('nav.imported', { categories: result.categories || 0, items: result.items || 0 }), 'ok')
        render()
      }
    })
  }

  function navCategoryOptions (excludeId) {
    var categories = (S.navData && S.navData.categories) || []
    var byId = {}
    categories.forEach(function (item) { byId[item.id] = item })
    return categories
      .filter(function (item) { return item.id !== excludeId })
      .map(function (item) {
        var parent = item.parentId ? byId[item.parentId] : null
        return { value: item.id, label: parent ? parent.name + ' / ' + item.name : item.name }
      })
  }

  function openNavCategoryForm (category) {
    var parents = (S.navData.categories || []).filter(function (item) {
      return item.parentId === null && (!category || item.id !== category.id)
    }).map(function (item) { return { value: item.id, label: item.name } })
    openForm({
      title: category ? t('common.edit') : t('nav.addCategory'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('nav.category') + ' *', value: category ? category.name : '', required: true },
        { name: 'parentId', label: t('nav.parentCategory'), type: 'select', value: category && category.parentId ? category.parentId : '', options: [{ value: '', label: t('nav.noneParent') }].concat(parents) },
        { name: 'sortOrder', label: t('nav.sort'), type: 'number', value: category ? category.sortOrder : 0, min: 0 },
        { name: 'visible', label: t('nav.visible'), type: 'checkbox', value: category ? category.visible : true }
      ],
      onSubmit: async function (values) {
        await api('nav/category', {
          id: category ? category.id : 0,
          name: values.name,
          parentId: values.parentId === '' ? null : values.parentId,
          sortOrder: values.sortOrder,
          visible: Boolean(values.visible)
        })
        await loadNav()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openNavItemForm (item) {
    var options = navCategoryOptions(0)
    if (!options.length) {
      toast(t('nav.empty'), 'error')
      return
    }
    openForm({
      title: item ? t('common.edit') : t('nav.addItem'),
      submitText: t('common.save'),
      fields: [
        { name: 'categoryId', label: t('nav.category'), type: 'select', value: item ? item.categoryId : options[0].value, options: options },
        { name: 'title', label: t('nav.site'), value: item ? item.title : '', required: true },
        { name: 'url', label: t('nav.url'), value: item ? item.url : '', required: true, placeholder: 'https://' },
        { name: 'description', label: t('nav.description'), type: 'textarea', value: item ? item.description : '', full: true },
        { name: 'sortOrder', label: t('nav.sort'), type: 'number', value: item ? item.sortOrder : 0, min: 0 },
        { name: 'visible', label: t('nav.visible'), type: 'checkbox', value: item ? item.visible : true }
      ],
      onSubmit: async function (values) {
        await api('nav/item', {
          id: item ? item.id : 0,
          categoryId: values.categoryId,
          title: values.title,
          url: values.url,
          description: values.description,
          sortOrder: values.sortOrder,
          visible: Boolean(values.visible)
        })
        await loadNav()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteNavCategory (category) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('nav.deleteCategoryConfirm', { name: category.name })))) return
    try {
      await api('nav/category/delete', { id: category.id })
      await loadNav()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteNavItem (item) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('nav.deleteItemConfirm', { name: item.title })))) return
    try {
      await api('nav/item/delete', { id: item.id })
      await loadNav()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function distributionPlatform (code) {
    var platforms = (S.distributionData && S.distributionData.meta && S.distributionData.meta.platforms) || []
    return platforms.find(function (item) { return item.code === code }) || { code: code, name: code, mediaType: 'MOMENT', publishUrl: '', homepage: '' }
  }

  function distributionStatus (row) {
    return row.status === 'DISTRIBUTED'
      ? badge(t('dist.distributed'), 'green')
      : badge(t('dist.draft'), 'gray')
  }

  function distributionShell () {
    if (!S.distributionData) {
      if (!S.busy) {
        S.busy = true
        void loadDistribution().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var meta = S.distributionData.meta || {}
    var query = S.distributionQuery.toLowerCase()
    var rows = (S.distributionData.contents || []).filter(function (row) {
      if (S.distributionMedia && row.mediaType !== S.distributionMedia) return false
      if (S.distributionStatus && row.status !== S.distributionStatus) return false
      if (!query) return true
      return (row.title + ' ' + row.tags).toLowerCase().indexOf(query) >= 0
    })
    return h('main', { class: 'page' },
      S.distributionData.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('dist.title') }),
        h('p', { text: t('dist.hint') })
      ),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('dist.search'),
          value: S.distributionQuery,
          style: 'min-width:200px',
          onchange: function (event) { S.distributionQuery = event.target.value.trim(); render() }
        }),
        singleSelect([{ value: '', label: t('dist.allTypes') }].concat((meta.mediaTypes || []).map(function (item) {
          return { value: item.value, label: item.label }
        })), S.distributionMedia, function (value) { S.distributionMedia = value; render() }),
        singleSelect([{ value: '', label: t('dist.allStatuses') }].concat((meta.contentStatuses || [])), S.distributionStatus, function (value) {
          S.distributionStatus = value
          render()
        }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openDistributionForm(null) } }, '＋ ' + t('dist.add'))
      ),
      rows.length ? table([
        { title: t('dist.contentTitle').replace(' *', ''), key: 'title', class: 'cell-wrap cell-strong' },
        { title: t('dist.mediaType'), render: function (row) { return row.mediaType === 'ARTICLE' ? '文章' : '动态/图文' } },
        { title: t('dist.platforms'), render: function (row) { return (row.platformNames || []).join(' / ') } },
        { title: t('dist.status'), render: function (row) { return distributionStatus(row) } },
        { title: t('dist.metrics'), render: function (row) { return (row.totalViews || 0) + ' / ' + (row.totalLikes || 0) + ' / ' + (row.totalComments || 0) } },
        { title: t('dist.lastDistributed'), render: function (row) { return row.lastDistributedAt ? new Date(row.lastDistributedAt).toLocaleString() : '—' } },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small primary', onclick: function () { void openDistributionDetail(row.id) } }, t('dist.dispatch')),
              h('button', { class: 'btn small', onclick: function () { openDistributionForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteDistribution(row) } }, t('common.delete'))
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('nav.empty'))
    )
  }

  function openDistributionForm (row) {
    var meta = S.distributionData.meta || {}
    var platformOptions = (meta.platforms || []).map(function (item) {
      return { value: item.code, label: item.name + '（' + (item.mediaType === 'ARTICLE' ? '文章' : '动态/图文') + '）' }
    })
    openForm({
      title: row ? t('dist.edit') : t('dist.add'),
      submitText: t('common.save'),
      fields: [
        { name: 'title', label: t('dist.contentTitle'), value: row ? row.title : '', required: true, placeholder: t('dist.titlePlaceholder') },
        { name: 'mediaType', label: t('dist.mediaType'), type: 'select', value: row ? row.mediaType : 'MOMENT', options: (meta.mediaTypes || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'tags', label: t('dist.tags'), value: row ? row.tags : '' },
        { name: 'platformCodes', label: t('dist.platforms'), type: 'multiselect', value: row ? row.platformCodes : [], options: platformOptions },
        { name: 'content', label: t('dist.content'), type: 'textarea', value: row ? row.content : '', required: true, full: true, placeholder: t('dist.contentPlaceholder') },
        {
          name: 'images',
          label: t('dist.images'),
          type: 'textarea',
          value: row ? (row.images || []).map(function (item) { return item.url }).join('\n') : '',
          hint: t('dist.imagesHint'),
          full: true
        },
        { name: 'autoPublish', label: t('dist.autoPublish'), type: 'checkbox', value: row ? row.autoPublish : false, hint: t('dist.autoPublishHint') }
      ],
      onSubmit: async function (values) {
        var images = String(values.images || '').split(/\n+/).map(function (url) { return url.trim() }).filter(Boolean).map(function (url) {
          return { name: url.split('/').pop() || 'image', url: url }
        })
        await api('distribution/save', {
          id: row ? row.id : 0,
          title: values.title,
          mediaType: values.mediaType,
          tags: values.tags,
          platformCodes: values.platformCodes,
          content: values.content,
          images: images,
          autoPublish: Boolean(values.autoPublish)
        })
        await loadDistribution()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteDistribution (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('dist.deleteConfirm', { title: row.title })))) return
    try {
      await api('distribution/delete', { id: row.id })
      await loadDistribution()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function openDistributionDetail (id) {
    try {
      var detail = await api('distribution/detail?id=' + id)
      renderDistributionDetail(detail)
    } catch (error) { reportError(t('common.error'), error) }
  }

  function renderDistributionDetail (detail) {
    var content = detail.content
    var logs = detail.logs || []
    var meta = S.distributionData.meta || {}
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var regenModel = singleSelect(aiModelOptions(), S.aiModel, function (value) { S.aiModel = value })
    var generate = h('button', {
      class: 'btn',
      onclick: async function () {
        if (generate.disabled) return
        generate.disabled = true
        var old = generate.textContent
        generate.textContent = t('dist.regenerating')
        try {
          await api('distribution/variants', { id: content.id, platformCodes: content.platformCodes, model: regenModel.value })
          toast(t('dist.generated'), 'ok')
          await loadDistribution()
          await openDistributionDetail(content.id)
        } catch (error) {
          reportError(t('common.error'), error)
          generate.disabled = false
          generate.textContent = old
        }
      }
    }, t('dist.generate'))
    var mark = h('button', {
      class: 'btn primary',
      onclick: async function () {
        try {
          await api('distribution/mark', { id: content.id })
          await loadDistribution()
          toast(t('dist.marked'), 'ok')
          await openDistributionDetail(content.id)
        } catch (error) { reportError(t('common.error'), error) }
      }
    }, t('dist.markDistributed'))
    var cards = (content.platformCodes || []).map(function (code) {
      var platform = distributionPlatform(code)
      var variant = content.variants && content.variants[code]
      var log = logs.find(function (item) { return item.platformCode === code })
      var tone = !log ? 'gray' : log.status === 'SUCCESS' ? 'green' : log.status === 'FILLED' ? 'sky' : 'red'
      var label = !log ? '—' : log.status === 'SUCCESS' ? t('dist.success') : log.status === 'FILLED' ? t('dist.filled') : t('dist.failed')
      return h('article', { class: 'feature-card', key: code },
        h('div', { class: 'tagline' }, platform.mediaType === 'ARTICLE' ? '文章' : '动态/图文'),
        h('h3', null, platform.name + ' ', badge(label, tone)),
        h('p', { class: 'muted' }, variant ? variant.title : (content.title + ' · ' + t('dist.baseContent'))),
        h('div', { class: 'excerpt', style: 'max-height:120px' }, (variant ? variant.content : content.content).slice(0, 600)),
        (content.images || []).length ? h('div', { class: 'muted', style: 'margin-top:4px' }, t('dist.imagesLabel') + '：', (content.images || []).map(function (image) { return image.url }).join(' ')) : null,
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn small',
            onclick: function () { if (platform.publishUrl) window.open(platform.publishUrl, '_blank', 'noopener,noreferrer') }
          }, t('dist.open')),
          h('button', {
            class: 'btn small',
            onclick: async function () {
              try {
                var text = (variant ? variant.title : content.title) + '\n\n' + (variant ? variant.content : content.content)
                if ((content.images || []).length) text += '\n\n' + content.images.map(function (image) { return image.url }).join('\n')
                await navigator.clipboard.writeText(text)
                toast(t('dist.copied'), 'ok')
              } catch (error) { toast(t('report.copyFailed'), 'error') }
            }
          }, t('dist.copy')),
          h('button', {
            class: 'btn small primary',
            onclick: function () { openDistributionLogForm(content, code, log || null) }
          }, t('dist.record')),
          log && log.publishedUrl && mediaPlatforms().indexOf(code) >= 0 ? h('button', {
            class: 'btn small',
            onclick: function () { void refreshDistributionPerformance(log, content.id) }
          }, t('dist.refresh')) : null,
          log ? h('button', {
            class: 'btn small danger',
            onclick: function () { void deleteDistributionLog(log, content.id) }
          }, t('dist.deleteLog')) : null
        )
      )
    })
    var logTable = logs.length ? table([
      { title: t('dist.platform'), render: function (row) { return distributionPlatform(row.platformCode).name } },
      { title: t('dist.logStatus'), render: function (row) { return badge(row.status === 'SUCCESS' ? t('dist.success') : row.status === 'FILLED' ? t('dist.filled') : t('dist.failed'), row.status === 'SUCCESS' ? 'green' : row.status === 'FILLED' ? 'sky' : 'red') } },
      { title: t('dist.publishedUrl'), render: function (row) { return row.publishedUrl || '—' } },
      { title: t('dist.metrics'), render: function (row) { return row.views + ' / ' + row.likes + ' / ' + row.comments } },
      { title: t('dist.errorMsg'), render: function (row) { return row.errorMsg || '—' } }
    ], logs) : h('div', { class: 'notice' }, t('dist.noLogs'))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'width:min(1100px,96vw)' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, content.title),
          distributionStatus(content),
          h('div', { class: 'spacer' }),
          regenModel,
          generate,
          mark,
          h('button', { class: 'btn', onclick: close }, t('common.close'))
        ),
        h('div', { class: 'notice' }, t('dist.manualHint')),
        h('div', { class: 'feature-grid' }, cards),
        h('h3', { class: 'section-title' }, t('dist.logs')),
        logTable
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  function openDistributionLogForm (content, code, log) {
    var platform = distributionPlatform(code)
    openForm({
      title: t('dist.record') + ' · ' + platform.name,
      submitText: t('dist.saveLog'),
      fields: [
        { name: 'status', label: t('dist.logStatus'), type: 'select', value: log ? log.status : 'SUCCESS', options: [
          { value: 'FILLED', label: t('dist.filled') },
          { value: 'SUCCESS', label: t('dist.success') },
          { value: 'FAILED', label: t('dist.failed') }
        ] },
        { name: 'publishedUrl', label: t('dist.publishedUrl'), value: log ? log.publishedUrl : '' },
        { name: 'views', label: t('dist.views'), type: 'number', value: log ? log.views : 0, min: 0 },
        { name: 'likes', label: t('dist.likes'), type: 'number', value: log ? log.likes : 0, min: 0 },
        { name: 'comments', label: t('dist.comments'), type: 'number', value: log ? log.comments : 0, min: 0 },
        { name: 'errorMsg', label: t('dist.errorMsg'), type: 'textarea', value: log ? log.errorMsg : '', full: true }
      ],
      onSubmit: async function (values) {
        await api('distribution/log', {
          contentId: content.id,
          platformCode: code,
          status: values.status,
          publishedUrl: values.publishedUrl,
          errorMsg: values.errorMsg,
          views: values.views,
          likes: values.likes,
          comments: values.comments
        })
        await loadDistribution()
        toast(t('dist.logSaved'), 'ok')
        await openDistributionDetail(content.id)
      }
    })
  }

  async function deleteDistributionLog (log, contentId) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('dist.deleteLogConfirm')))) return
    try {
      await api('distribution/log/delete', { id: log.id })
      await loadDistribution()
      toast(t('common.deleted'), 'ok')
      await openDistributionDetail(contentId)
    } catch (error) { reportError(t('common.error'), error) }
  }

  function mediaPlatforms () {
    return (S.distributionData && S.distributionData.meta && S.distributionData.meta.mediaPlatforms) || []
  }

  async function refreshDistributionPerformance (log, contentId) {
    if (!(await confirmDialog(t('dist.refresh'), t('dist.refreshConfirm')))) return
    try {
      var result = await api('distribution/refresh', { contentId: contentId, platformCode: log.platformCode })
      var updated = result.updated || {}
      var message = t('dist.refreshed')
        .replace('{views}', String(updated.views))
        .replace('{likes}', String(updated.likes))
        .replace('{comments}', String(updated.comments))
      if (result.costNote) message += ' · ' + result.costNote
      if (result.warning) message += ' · ' + result.warning
      toast(message, result.warning ? 'error' : 'ok')
      await loadDistribution()
      await openDistributionDetail(contentId)
    } catch (error) { reportError(t('common.error'), error) }
  }

  /* ------------------------------------------------------------ 公众号内容 */

  async function loadWechat () {
    S.wechat.loading = true
    S.wechat.error = ''
    render()
    try {
      S.wechat.data = await api('wechat')
    } catch (error) {
      S.wechat.error = error.message || String(error)
      S.wechat.data = null
    } finally {
      S.wechat.loading = false
      render()
    }
  }

  function wechatFeature () {
    return ((S.state && S.state.features) || []).find(function (item) { return item.id === 'wechat-mp' }) || { name: t('wechat.title'), description: t('wechat.desc') }
  }

  function wechatShell () {
    var feature = wechatFeature()
    var data = S.wechat.data
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: feature.name }),
        h('p', { text: feature.description })),
      S.wechat.error ? h('div', { class: 'notice error' }, S.wechat.error) : null,
      !data && S.wechat.loading ? h('div', { class: 'notice' }, t('common.loading')) : null,
      data ? wechatConfigPanel(data) : null,
      data ? wechatCreatePanel() : null,
      data ? wechatArticleList(data) : null
    )
  }

  function wechatConfigPanel (data) {
    var config = data.config || {}
    var secret = data.secret || {}
    return h('div', { class: 'panel' },
      h('h3', null, t('wechat.config')),
      h('p', { class: 'muted' }, t('wechat.configHint')),
      h('div', { class: secret.configured ? 'notice' : 'notice warn' },
        secret.configured ? t('wechat.secretReady', { masked: secret.masked || '' }) : t('wechat.secretMissing')),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' }, h('label', null, t('wechat.appId')), h('input', { id: 'wx-appid', type: 'text', value: config.appId || '', placeholder: 'wx...' })),
        h('div', { class: 'field' }, h('label', null, t('wechat.secret')), h('input', { id: 'wx-secret', type: 'password', autocomplete: 'off', placeholder: secret.configured ? t('wechat.secretKeep') : t('wechat.secretPlaceholder') })),
        h('div', { class: 'field' }, h('label', null, t('wechat.author')), h('input', { id: 'wx-author', type: 'text', value: config.author || '', placeholder: t('wechat.authorPlaceholder') })),
        h('div', { class: 'field' }, h('label', null, t('wechat.thumb')), h('input', { id: 'wx-thumb', type: 'text', value: config.thumbMediaId || '', placeholder: t('wechat.thumbPlaceholder') })),
        h('div', { class: 'field full' },
          h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn primary', disabled: S.wechat.busy, onclick: function () { void saveWechatConfig() } }, t('wechat.saveConfig')),
            h('button', { class: 'btn', disabled: S.wechat.busy, onclick: function () { void testWechat() } }, t('wechat.test')),
            h('label', { class: 'check' }, h('input', { id: 'wx-clear-secret', type: 'checkbox' }), t('wechat.clearSecret')))))
    )
  }

  function wechatCreatePanel () {
    return h('div', { class: 'panel' },
      h('h3', null, t('wechat.create')),
      h('p', { class: 'muted' }, t('wechat.createHint')),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field full' }, h('label', null, t('ai.model')), inlineModelSelect()),
        h('div', { class: 'field full' }, h('label', null, t('wechat.topic')), h('input', { id: 'wx-topic', type: 'text', placeholder: t('wechat.topicPlaceholder') })),
        h('div', { class: 'field' }, h('label', null, t('wechat.audience')), h('input', { id: 'wx-audience', type: 'text', placeholder: t('wechat.audiencePlaceholder') })),
        h('div', { class: 'field' }, h('label', null, t('wechat.tone')), h('input', { id: 'wx-tone', type: 'text', placeholder: t('wechat.tonePlaceholder') })),
        h('div', { class: 'field' }, h('label', null, t('wechat.words')), h('input', { id: 'wx-words', type: 'number', min: 300, max: 4000, value: '800' })),
        h('div', { class: 'form-actions' }, h('button', { class: 'btn primary', disabled: S.wechat.busy, onclick: function () { void runWechatCreate() } }, S.wechat.busy ? t('wechat.generating') : t('wechat.generate'))))
    )
  }

  function wechatStatusLabel (data, status) {
    var hit = (data.statuses || []).find(function (item) { return item.value === status })
    return hit ? hit.label : status
  }

  function wechatStatusBadge (data, status) {
    var tone = status === 'PUBLISHED' ? 'green' : status === 'SENT' ? 'sky' : status === 'FAILED' ? 'red' : 'gray'
    return badge(wechatStatusLabel(data, status), tone)
  }

  function wechatArticleList (data) {
    var rows = data.articles || []
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('wechat.articles')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { void loadWechat() } }, t('common.refresh'))),
      rows.length ? table([
        { title: t('wechat.articleTitle'), key: 'title', class: 'cell-wrap cell-strong' },
        { title: t('wechat.status'), render: function (row) { return wechatStatusBadge(data, row.status) } },
        { title: t('wechat.updatedAt'), render: function (row) { return row.updatedAt ? new Date(row.updatedAt).toLocaleString() : '—' } },
        { title: t('wechat.error'), render: function (row) { return row.error || '—' }, class: 'cell-wrap' },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openWechatArticleForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small primary', disabled: S.wechat.busyId === row.id, onclick: function () { void sendWechat(row, false) } }, t('wechat.sendDraft')),
              h('button', { class: 'btn small', disabled: S.wechat.busyId === row.id, onclick: function () { void sendWechat(row, true) } }, t('wechat.publish')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteWechatArticle(row) } }, t('common.delete')))
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('wechat.empty'))
    )
  }

  async function saveWechatConfig () {
    var value = function (id) {
      var node = document.getElementById(id)
      return node ? node.value : ''
    }
    var clear = document.getElementById('wx-clear-secret')
    S.wechat.busy = true
    render()
    try {
      await api('wechat/config', {
        appId: value('wx-appid'),
        author: value('wx-author'),
        thumbMediaId: value('wx-thumb'),
        secret: value('wx-secret'),
        clearSecret: Boolean(clear && clear.checked)
      })
      toast(t('wechat.configSaved'), 'ok')
      await loadWechat()
    } catch (error) {
      reportError(t('common.error'), error)
    } finally {
      S.wechat.busy = false
      render()
    }
  }

  async function testWechat () {
    S.wechat.busy = true
    render()
    try {
      await api('wechat/test', {})
      toast(t('wechat.testOk'), 'ok')
    } catch (error) {
      reportError(t('common.error'), error)
    } finally {
      S.wechat.busy = false
      render()
    }
  }

  async function runWechatCreate () {
    var value = function (id) {
      var node = document.getElementById(id)
      return node ? node.value : ''
    }
    var topic = value('wx-topic').trim()
    if (!topic) { toast(t('modal.required'), 'error'); return }
    if (!S.aiModel) { toast(t('ai.modelMissing'), 'error'); return }
    S.wechat.busy = true
    render()
    try {
      var article = await api('wechat/create', {
        model: S.aiModel,
        topic: topic,
        audience: value('wx-audience'),
        tone: value('wx-tone'),
        words: Number(value('wx-words')) || 800
      })
      await loadWechat()
      openWechatArticleForm(article)
    } catch (error) {
      reportError(t('common.error'), error)
    } finally {
      S.wechat.busy = false
      render()
    }
  }

  function openWechatArticleForm (row) {
    openForm({
      title: row ? t('wechat.editArticle') : t('wechat.newArticle'),
      submitText: t('common.save'),
      fields: [
        { name: 'title', label: t('wechat.articleTitle'), value: row ? row.title : '', required: true, full: true },
        { name: 'digest', label: t('wechat.digest'), value: row ? row.digest : '', full: true },
        { name: 'author', label: t('wechat.author'), value: row ? row.author : '' },
        { name: 'thumbMediaId', label: t('wechat.thumb'), value: row ? row.thumbMediaId : '' },
        { name: 'content', label: t('wechat.content'), type: 'textarea', value: row ? row.content : '', required: true, full: true }
      ],
      onSubmit: async function (values) {
        await api('wechat/article', Object.assign({ id: row ? row.id : 0 }, values))
        await loadWechat()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function sendWechat (row, publish) {
    if (S.wechat.busyId) return
    var ok = await confirmDialog(publish ? t('wechat.publishConfirmTitle') : t('wechat.sendConfirmTitle'), publish ? t('wechat.publishConfirm', { title: row.title }) : t('wechat.sendConfirm', { title: row.title }))
    if (!ok) return
    S.wechat.busyId = row.id
    render()
    try {
      await api('wechat/send', { id: row.id, publish: publish })
      toast(publish ? t('wechat.published') : t('wechat.sent'), 'ok')
    } catch (error) {
      reportError(t('common.error'), error)
    } finally {
      S.wechat.busyId = 0
      await loadWechat()
      render()
    }
  }

  async function deleteWechatArticle (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('wechat.deleteConfirm', { title: row.title })))) return
    try {
      await api('wechat/article/delete', { id: row.id })
      await loadWechat()
      toast(t('common.deleted'), 'ok')
    } catch (error) { reportError(t('common.error'), error) }
  }

  function growthFeature (type) {
    var key = type === 'KOL' ? 'kol' : 'google-leads'
    return ((S.state && S.state.features) || []).find(function (item) { return item.id === key }) || { name: '', description: '' }
  }

  function growthLabel (data, group, value) {
    var hit = ((data.meta && data.meta[group]) || []).find(function (item) { return item.value === value })
    return hit ? hit.label : value
  }

  function growthLevelBadge (level) {
    return badge(level === 'HOT' ? t('growth.hotLevel') : level === 'WARM' ? t('growth.warmLevel') : t('growth.coldLevel'), level === 'HOT' ? 'green' : level === 'WARM' ? 'orange' : 'gray')
  }

  function growthStatusBadge (data, status) {
    var tone = status === 'QUALIFIED' ? 'green' : status === 'REPLIED' ? 'sky' : status === 'CONTACTED' ? 'orange' : status === 'IGNORED' ? 'gray' : 'gray'
    return badge(growthLabel(data, 'statuses', status), tone)
  }

  function growthShell (type) {
    var data = S.growth[type]
    if (!data) {
      if (!S.busy) {
        S.busy = true
        void loadGrowth(type).then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var feature = growthFeature(type)
    var query = S.growthQuery.toLowerCase()
    var leads = (data.leads || []).filter(function (lead) {
      if (S.growthLevel && lead.level !== S.growthLevel) return false
      if (S.growthStatus && lead.status !== S.growthStatus) return false
      if (S.growthPlatform && lead.platform !== S.growthPlatform) return false
      if (S.growthCategory && lead.category !== S.growthCategory) return false
      if (!query) return true
      return (lead.name + ' ' + lead.company + ' ' + lead.notes).toLowerCase().indexOf(query) >= 0
    })
    var platforms = Array.from(new Set((data.leads || []).map(function (lead) { return lead.platform }).filter(Boolean)))
    var categories = Array.from(new Set((data.leads || []).map(function (lead) { return lead.category }).filter(Boolean)))
    var stat = data.stats || {}
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: feature.name }),
        h('p', { text: type === 'KOL' ? t('growth.kolHint') : t('growth.googleHint') })
      ),
      type === 'GOOGLE' ? googleProspectPanel() : type === 'KOL' ? connectionsPanel() : null,
      h('div', { class: 'stat-grid' },
        statCard(t('growth.total'), stat.total || 0),
        statCard(t('growth.hot'), stat.hot || 0),
        statCard(t('growth.contacted'), stat.contacted || 0),
        statCard(t('growth.qualified'), stat.qualified || 0),
        statCard(t('growth.pendingFollowUps'), stat.pendingFollowUps || 0)
      ),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('growth.search'),
          value: S.growthQuery,
          style: 'min-width:200px',
          onchange: function (event) { S.growthQuery = event.target.value.trim(); render() }
        }),
        singleSelect([{ value: '', label: t('growth.allLevels') }].concat((data.meta.levels || []).map(function (item) {
          return { value: item.value, label: item.label }
        })), S.growthLevel, function (value) { S.growthLevel = value; render() }),
        singleSelect([{ value: '', label: t('growth.allStatuses') }].concat((data.meta.statuses || []).map(function (item) {
          return { value: item.value, label: item.label }
        })), S.growthStatus, function (value) { S.growthStatus = value; render() }),
        platforms.length ? singleSelect([{ value: '', label: t('growth.allPlatforms') }].concat(platforms.map(function (value) {
          return { value: value, label: value }
        })), S.growthPlatform, function (value) { S.growthPlatform = value; render() }) : null,
        categories.length ? singleSelect([{ value: '', label: t('growth.allCategories') }].concat(categories.map(function (value) {
          return { value: value, label: value }
        })), S.growthCategory, function (value) { S.growthCategory = value; render() }) : null,
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { openLeadImport(type) } }, '＋ ' + t('growth.import')),
        h('button', { class: 'btn', onclick: function () { exportLeadsCsv(type, leads) } }, t('growth.export')),
        h('button', { class: 'btn primary', onclick: function () { openLeadForm(null, type) } }, '＋ ' + t('growth.add'))
      ),
      leads.length ? table([
        {
          title: t('growth.name'),
          class: 'cell-wrap',
          render: function (row) {
            return h('div', null,
              h('div', { class: 'cell-strong' }, row.name),
              h('div', { class: 'muted' }, row.company || row.profileUrl || '—')
            )
          }
        },
        {
          title: type === 'KOL' ? t('growth.category') : t('growth.source'),
          render: function (row) {
            return type === 'KOL'
              ? ((row.platform || '—') + (row.followers ? ' · ' + row.followers : '') + (row.category ? ' · ' + row.category : ''))
              : (row.source || '—')
          }
        },
        { title: t('growth.score'), render: function (row) { return h('div', null, h('strong', null, String(row.score || 0) + ' '), growthLevelBadge(row.level)) } },
        { title: t('growth.status'), render: function (row) { return growthStatusBadge(data, row.status) } },
        {
          title: t('growth.followUps'),
          render: function (row) {
            var rows = (data.followUps || []).filter(function (item) { return item.leadId === row.id && item.status === 'PENDING' })
            return String(rows.length)
          }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small primary', onclick: function () { openLeadDetail(row.id, type) } }, t('growth.detail')),
              h('button', { class: 'btn small', onclick: function () { openLeadForm(row, type) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteLead(row, type) } }, t('common.delete'))
            )
          }
        }
      ], leads) : h('div', { class: 'notice' }, t('growth.noResults'))
    )
  }

  function statCard (label, value) {
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' }, String(value))
    )
  }

  function exportLeadsCsv (type, leads) {
    var rows = [[
      t('growth.name'), t('growth.company'), t('growth.title'), t('growth.platform'), t('growth.category'),
      t('growth.followers'), t('growth.contact'), t('growth.email'), t('growth.phone'), t('growth.score'),
      t('growth.level'), t('growth.status'), t('growth.tags'), t('growth.notes'), t('growth.profileUrl'), t('growth.source')
    ]]
    ;(leads || []).forEach(function (lead) {
      rows.push([
        lead.name, lead.company, lead.title, lead.platform, lead.category, lead.followers,
        lead.contact, lead.email, lead.phone, lead.score, lead.level, lead.status,
        (lead.tags || []).join(' / '), lead.notes, lead.profileUrl, lead.source
      ])
    })
    downloadText('leads-' + type + '.csv', csvText(rows), 'text/csv;charset=utf-8')
  }

  function openLeadForm (lead, type) {
    openForm({
      title: lead ? t('growth.edit') : t('growth.add'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('growth.name'), value: lead ? lead.name : '', required: true },
        { name: 'company', label: t('growth.company'), value: lead ? lead.company : '' },
        { name: 'title', label: t('growth.title'), value: lead ? lead.title : '' },
        { name: 'platform', label: t('growth.platform'), value: lead ? lead.platform : '' },
        { name: 'profileUrl', label: t('growth.profileUrl'), value: lead ? lead.profileUrl : '' },
        { name: 'contact', label: t('growth.contact'), value: lead ? lead.contact : '' },
        { name: 'email', label: t('growth.email'), value: lead ? lead.email : '' },
        { name: 'phone', label: t('growth.phone'), value: lead ? lead.phone : '' },
        { name: 'category', label: t('growth.category'), value: lead ? lead.category : '' },
        { name: 'followers', label: t('growth.followers'), type: 'number', value: lead ? lead.followers : 0, min: 0 },
        { name: 'tags', label: t('growth.tags'), value: lead ? (lead.tags || []).join(',') : '' },
        { name: 'source', label: t('growth.source'), value: lead ? lead.source : '' },
        { name: 'status', label: t('growth.status'), type: 'select', value: lead ? lead.status : 'NEW', options: ((S.growth[type] && S.growth[type].meta.statuses) || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'notes', label: t('growth.notes'), type: 'textarea', value: lead ? lead.notes : '', full: true }
      ],
      onSubmit: async function (values) {
        await api('lead/save', Object.assign({ id: lead ? lead.id : 0, type: type }, values))
        await loadGrowth(type)
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openLeadImport (type) {
    openForm({
      title: t('growth.import'),
      submitText: t('growth.import'),
      fields: [
        { name: 'text', label: t('growth.importHint'), type: 'textarea', value: '', placeholder: t('growth.importPlaceholder'), full: true }
      ],
      onSubmit: async function (values) {
        var rows = String(values.text || '').split(/\n+/).map(function (line) {
          var parts = line.split(',').map(function (item) { return item.trim() })
          if (!parts[0]) return null
          return {
            name: parts[0],
            company: parts[1] || '',
            contact: parts[2] || '',
            notes: parts.slice(3).join(',')
          }
        }).filter(Boolean)
        if (!rows.length) throw new Error(t('modal.required'))
        var result = await api('lead/import', { type: type, leads: rows })
        await loadGrowth(type)
        toast(t('growth.imported', { created: result.created || 0, skipped: result.skipped || 0 }), 'ok')
        render()
      }
    })
  }

  async function deleteLead (lead, type) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('growth.deleteConfirm', { name: lead.name })))) return
    try {
      await api('lead/delete', { id: lead.id })
      await loadGrowth(type)
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function safeHref (url) {
    return /^https?:\/\//i.test(String(url || '')) ? String(url) : ''
  }

  function openLeadDetail (id, type) {
    var data = S.growth[type]
    var lead = ((data && data.leads) || []).find(function (item) { return item.id === id })
    if (!lead) return
    var outreach = ((data.outreach) || []).filter(function (item) { return item.leadId === id })
    var followUps = ((data.followUps) || []).filter(function (item) { return item.leadId === id })
    var root = document.getElementById('modal-root')
    clear(root)
    var close = function () { clear(root) }
    var scoreModel = singleSelect(aiModelOptions(), S.aiModel, function (value) { S.aiModel = value })
    var scoreButton = h('button', {
      class: 'btn',
      onclick: async function () {
        if (scoreButton.disabled) return
        scoreButton.disabled = true
        scoreButton.textContent = t('growth.scoring')
        try {
          await api('lead/score', { id: lead.id, model: scoreModel.value })
          await loadGrowth(type)
          toast(t('common.saved'), 'ok')
          openLeadDetail(id, type)
        } catch (error) {
          reportError(t('common.error'), error)
          scoreButton.disabled = false
          scoreButton.textContent = t('growth.scoreNow')
        }
      }
    }, t('growth.scoreNow'))
    var info = h('div', { class: 'form-grid' },
      infoField(t('growth.company'), lead.company),
      infoField(t('growth.title'), lead.title),
      infoField(t('growth.platform'), lead.platform),
      infoField(t('growth.category'), lead.category),
      infoField(t('growth.followers'), lead.followers ? String(lead.followers) : ''),
      infoField(t('growth.contact'), lead.contact),
      infoField(t('growth.email'), lead.email),
      infoField(t('growth.phone'), lead.phone),
      infoField(t('growth.source'), lead.source),
      infoField(t('growth.tags'), (lead.tags || []).join(' / ')),
      h('div', { class: 'field full' },
        h('label', null, t('growth.profileUrl')),
        lead.profileUrl ? h('a', { href: safeHref(lead.profileUrl), target: '_blank', rel: 'noreferrer', class: 'muted' }, lead.profileUrl) : h('div', { class: 'muted' }, '—')
      ),
      h('div', { class: 'field full' }, h('label', null, t('growth.notes')), h('div', { class: 'muted' }, lead.notes || '—'))
    )
    var evidence = (lead.evidence || []).length
      ? h('div', { class: 'notice' },
        h('strong', null, t('growth.sources')),
        h('ul', { class: 'summary-list' }, lead.evidence.map(function (item) {
          return h('li', null, h('a', { href: safeHref(item.url), target: '_blank', rel: 'noreferrer' }, item.title || item.url), ' ', item.snippet || '')
        }))
      )
      : null
    var outreachCards = outreach.length ? outreach.map(function (record) {
      var text = record.finalText || record.draft
      return h('div', { class: 'feature-card', key: record.id },
        h('div', { class: 'tagline' }, growthLabel(data, 'channels', record.channel) + ' · ' + growthLabel(data, 'outreachStatuses', record.status)),
        h('div', { class: 'excerpt', style: 'max-height:120px' }, text || '—'),
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn small',
            onclick: async function () {
              try { await navigator.clipboard.writeText(text || ''); toast(t('growth.copied'), 'ok') } catch (error) { toast(t('report.copyFailed'), 'error') }
            }
          }, t('growth.copy')),
          h('button', { class: 'btn small', onclick: function () { void setOutreachStatus(lead, type, record, 'SENT') } }, t('growth.markSent')),
          h('button', { class: 'btn small', onclick: function () { void setOutreachStatus(lead, type, record, 'REPLIED') } }, t('growth.markReplied')),
          h('button', { class: 'btn small', onclick: function () { void setOutreachStatus(lead, type, record, 'FAILED') } }, t('growth.markFailed')),
          h('button', { class: 'btn small danger', onclick: function () { void deleteOutreach(lead, type, record) } }, t('common.delete'))
        )
      )
    }) : [h('div', { class: 'notice' }, t('growth.noOutreach'))]
    var followRows = followUps.length ? table([
      { title: t('growth.dueAt'), render: function (row) { return row.dueAt ? new Date(row.dueAt).toLocaleString() : '—' } },
      { title: t('growth.followUpNote'), key: 'note', class: 'cell-wrap' },
      { title: t('growth.status'), render: function (row) { return badge(t('growth.follow.' + row.status), row.status === 'DONE' ? 'green' : row.status === 'CANCELLED' ? 'gray' : 'orange') } },
      {
        title: t('common.actions'),
        class: 'actions-cell',
        render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            row.status === 'PENDING' ? h('button', { class: 'btn small', onclick: function () { void completeFollowUp(lead, type, row) } }, t('growth.markDone')) : null,
            h('button', { class: 'btn small danger', onclick: function () { void deleteFollowUp(lead, type, row) } }, t('common.delete'))
          )
        }
      }
    ], followUps) : h('div', { class: 'notice' }, t('growth.noFollowUps'))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'width:min(1000px,96vw)' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, lead.name),
          growthLevelBadge(lead.level),
          growthStatusBadge(data, lead.status),
          h('div', { class: 'spacer' }),
          scoreModel,
          scoreButton,
          h('button', { class: 'btn', onclick: close }, t('common.close'))
        ),
        info,
        lead.scoreReason ? h('div', { class: 'notice' }, h('strong', null, t('growth.scoreReason')), h('div', null, lead.scoreReason), lead.opening ? h('div', { style: 'margin-top:6px' }, h('strong', null, t('growth.opening')), ' ', lead.opening) : null, lead.risk ? h('div', { class: 'muted', style: 'margin-top:6px' }, h('strong', null, t('growth.risk')), ' ', lead.risk) : null) : null,
        evidence,
        h('div', { class: 'toolbar', style: 'margin-top:16px' },
          h('h3', { style: 'margin:0' }, t('growth.outreach')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: function () { openOutreachForm(lead, type) } }, t('growth.generateOutreach'))
        ),
        h('div', { class: 'feature-grid' }, outreachCards),
        h('div', { class: 'toolbar', style: 'margin-top:16px' },
          h('h3', { style: 'margin:0' }, t('growth.followUps')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { openFollowUpForm(lead, type) } }, t('growth.addFollowUp'))
        ),
        followRows
      )
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    root.appendChild(backdrop)
  }

  function infoField (label, value) {
    return h('div', { class: 'field' }, h('label', null, label), h('div', { class: 'muted' }, value || '—'))
  }

  function openOutreachForm (lead, type) {
    var data = S.growth[type]
    openForm({
      title: t('growth.generateOutreach') + ' · ' + lead.name,
      submitText: t('growth.generate'),
      fields: [
        { name: 'channel', label: t('growth.channel'), type: 'select', value: 'WECHAT', options: (data.meta.channels || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'goal', label: t('growth.goal'), value: '', full: true },
        modelField()
      ],
      onSubmit: async function (values) {
        await api('outreach/generate', { leadId: lead.id, channel: values.channel, goal: values.goal, model: pickedModel(values) })
        await loadGrowth(type)
        toast(t('common.saved'), 'ok')
        openLeadDetail(lead.id, type)
      }
    })
  }

  async function setOutreachStatus (lead, type, record, status) {
    try {
      await api('outreach/save', {
        id: record.id,
        leadId: lead.id,
        channel: record.channel,
        draft: record.draft,
        finalText: record.finalText,
        status: status
      })
      await loadGrowth(type)
      toast(t('common.saved'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteOutreach (lead, type, record) {
    try {
      await api('outreach/delete', { id: record.id })
      await loadGrowth(type)
      toast(t('common.deleted'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  function openFollowUpForm (lead, type) {
    var due = new Date(Date.now() + 86400000)
    openForm({
      title: t('growth.addFollowUp') + ' · ' + lead.name,
      submitText: t('common.save'),
      fields: [
        { name: 'dueAt', label: t('growth.dueAt'), value: due.toISOString().slice(0, 16) },
        { name: 'note', label: t('growth.followUpNote'), type: 'textarea', value: '', full: true }
      ],
      onSubmit: async function (values) {
        await api('followup/save', { leadId: lead.id, dueAt: values.dueAt, note: values.note, status: 'PENDING' })
        await loadGrowth(type)
        toast(t('common.saved'), 'ok')
        openLeadDetail(lead.id, type)
      }
    })
  }

  async function completeFollowUp (lead, type, record) {
    try {
      await api('followup/save', {
        id: record.id,
        leadId: lead.id,
        dueAt: record.dueAt,
        note: record.note,
        status: 'DONE'
      })
      await loadGrowth(type)
      toast(t('common.saved'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteFollowUp (lead, type, record) {
    try {
      await api('followup/delete', { id: record.id })
      await loadGrowth(type)
      toast(t('common.deleted'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  function googleProspectPanel () {
    var serp = (S.state && S.state.serpKey) || {}
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('growth.googleQuery')),
      h('p', { class: 'muted', style: 'margin:0 0 10px' }, t('growth.googleHint')),
      serp.configured
        ? h('div', { class: 'notice' }, t('growth.serpReady', { masked: serp.masked || '' }))
        : h('div', { class: 'notice warn' },
          h('div', null, t('growth.serpNeedKey')),
          h('div', { class: 'toolbar', style: 'margin:8px 0 0' },
            h('button', { class: 'btn', onclick: openSettingsView }, t('growth.serpGoSettings')),
            h('a', { class: 'btn', href: 'https://serpapi.com/manage-api-key', target: '_blank', rel: 'noreferrer' }, t('growth.serpOpenSite')))),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('growth.googleQueryPlaceholder'),
          value: S.googleQuery,
          style: 'flex:1;min-width:240px',
          onchange: function (event) { S.googleQuery = event.target.value.trim() }
        }),
        h('input', {
          type: 'number',
          min: 1,
          max: 20,
          value: S.googleMax,
          style: 'width:84px',
          onchange: function (event) { S.googleMax = Math.max(1, Math.min(20, Number(event.target.value) || 10)) }
        }),
        inlineModelSelect(),
        h('button', {
          class: 'btn primary',
          disabled: S.googleLoading,
          onclick: function () { void runGoogleProspect() }
        }, S.googleLoading ? t('growth.googleSearching') : t('growth.googleSearch'))
      ),
      S.googleResults ? googleResultsView() : null
    )
  }

  function openSettingsView () {
    if (S.view === 'feature' && (S.state.features || []).some(function (item) { return item.id === S.feature })) {
      S.settingsSection = S.feature
    }
    S.view = 'settings'
    S.conn.detail = null
    render()
  }

  async function runGoogleProspect () {
    if (!S.googleQuery.trim()) { toast(t('modal.required'), 'error'); return }
    if (!S.aiModel) { toast(t('ai.modelMissing'), 'error'); return }
    S.googleLoading = true
    render()
    try {
      S.googleResults = await api('google/prospect', { query: S.googleQuery, maxResults: S.googleMax, model: S.aiModel })
    } catch (error) {
      reportError(t('common.error'), error)
      S.googleResults = null
    } finally {
      S.googleLoading = false
      render()
    }
  }

  function googleResultsView () {
    var result = S.googleResults
    var candidates = result.candidates || []
    var sources = result.sources || []
    return h('div', null,
      result.warning ? h('div', { class: 'notice warn' }, t('growth.googleWarning', { message: result.warning })) : null,
      result.answer ? h('div', { class: 'notice' }, h('strong', null, t('growth.answer')), h('div', null, result.answer)) : null,
      candidates.length ? h('div', null,
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('growth.googleCandidates')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: function () { void importGoogleLeads(candidates) } }, t('growth.importAll'))
        ),
        table([
          { title: t('growth.name'), render: function (row) { return (row.name || '') + (row.company ? ' · ' + row.company : '') } },
          { title: t('growth.category'), key: 'category' },
          { title: t('growth.contact'), key: 'contact' },
          { title: t('growth.notes'), key: 'notes', class: 'cell-wrap' },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('button', { class: 'btn small', onclick: function () { void importGoogleLeads([row]) } }, t('growth.importOne'))
            }
          }
        ], candidates)
      ) : h('div', { class: 'notice' }, t('growth.noResults')),
      sources.length ? h('div', null,
        h('h3', { class: 'section-title' }, t('growth.sources')),
        table([
          { title: t('growth.name'), render: function (row) { return h('a', { href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title || row.url) } },
          { title: t('growth.notes'), key: 'snippet', class: 'cell-wrap' },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('button', {
                class: 'btn small',
                onclick: function () {
                  void importGoogleLeads([{
                    name: row.title || row.url,
                    profileUrl: row.url,
                    notes: row.snippet || ''
                  }])
                }
              }, t('growth.importOne'))
            }
          }
        ], sources)
      ) : null
    )
  }

  function connectionsPanel () {
    var meta = S.conn.meta
    if (!meta) return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('conn.loadingMeta')))
    var platformKey = meta.platformKey || {}
    if (meta.error) {
      return h('div', { class: 'panel' },
        h('h3', null, t('conn.title')),
        h('div', { class: 'notice error' }, meta.error),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: function () { void reloadConnectionsMeta() } }, t('common.refresh'))))
    }
    if (!platformKey.configured) {
      return h('div', { class: 'panel' },
        h('h3', null, t('conn.title')),
        h('div', { class: 'notice warn' }, t('conn.needKey')),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: function () { void reloadConnectionsMeta() } }, t('common.refresh'))))
    }
    var categories = meta.categories || []
    var dictionaryIssues = (meta.dictionaries && meta.dictionaries.issues) || []
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('conn.title')),
        h('div', { class: 'spacer' }),
        h('span', { class: 'muted' }, t('conn.total', { count: S.conn.total || 0 }))),
      h('div', { class: 'tabs' }, categories.map(function (item) {
        return h('button', {
          class: 'tab ' + (S.conn.category === item.value ? 'active' : ''),
          onclick: function () { void switchConnectionCategory(item.value) }
        }, item.label)
      })),
      dictionaryIssues.length ? h('div', { class: 'notice warn' }, dictionaryIssues.map(function (issue) { return issue.message }).join('；')) : null,
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('conn.searchPlaceholder'),
          value: S.conn.keyword,
          style: 'flex:1;min-width:220px',
          onchange: function (event) { S.conn.keyword = event.target.value.trim() }
        }),
        h('button', { class: 'btn primary', disabled: S.conn.loading, onclick: function () { S.conn.page = 1; void loadConnections() } }, S.conn.loading ? t('conn.loading') : t('conn.search')),
        h('button', { class: 'btn', onclick: function () { S.conn.filtersOpen = !S.conn.filtersOpen; render() } }, S.conn.filtersOpen ? t('conn.hideFilters') : t('conn.moreFilters'))),
      S.conn.filtersOpen ? connectionFilters(meta) : null,
      S.conn.error ? h('div', { class: 'notice error' }, S.conn.error) : null,
      S.conn.loading ? h('div', { class: 'notice' }, t('conn.loading')) : connectionResults(),
      connectionPager()
    )
  }

  function connectionFilters (meta) {
    var dictionaries = (meta.dictionaries && meta.dictionaries.options) || {}
    var locations = meta.locations || []
    var cities = ((locations.filter(function (row) { return row.value === S.conn.province })[0] || {}).children) || []
    var isMarketing = S.conn.category === 'marketing'
    return h('div', { class: 'form-grid', style: 'margin:12px 0' },
      h('div', { class: 'field' },
        h('label', null, t('conn.province')),
        singleSelect([{ value: '', label: t('conn.allProvinces') }].concat(locations.map(function (row) { return { value: row.value, label: row.label } })), S.conn.province, function (value) {
          S.conn.province = value
          S.conn.city = ''
          S.conn.page = 1
          void loadConnections()
        })),
      h('div', { class: 'field' },
        h('label', null, t('conn.city')),
        singleSelect([{ value: '', label: t('conn.allCities') }].concat(cities.map(function (row) { return { value: row.value, label: row.label } })), S.conn.city, function (value) {
          S.conn.city = value
          S.conn.page = 1
          void loadConnections()
        })),
      isMarketing ? multiField(t('conn.platform'), dictionaryOptions(dictionaries.channels), S.conn.filters.channels, function (values) { S.conn.filters.channels = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.talentCategory'), dictionaryOptions(dictionaries.talentCategories), S.conn.filters.talentCategories, function (values) { S.conn.filters.talentCategories = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.talentType'), dictionaryOptions(dictionaries.talentTypes), S.conn.filters.talentTypes, function (values) { S.conn.filters.talentTypes = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.serviceScenario'), dictionaryOptions(dictionaries.serviceScenarios), S.conn.filters.serviceScenarios, function (values) { S.conn.filters.serviceScenarios = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.identityType'), dictionaryOptions(dictionaries.identityTypes), S.conn.filters.identityTypes, function (values) { S.conn.filters.identityTypes = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? connectionNumberField(t('conn.followersRange'), S.conn.filters.minFollowers, S.conn.filters.maxFollowers, function (min, max) {
        S.conn.filters.minFollowers = min; S.conn.filters.maxFollowers = max; S.conn.page = 1; void loadConnections()
      }) : null,
      isMarketing ? h('div', { class: 'field' },
        h('label', null, t('conn.minScore')),
        singleSelect([{ value: '', label: t('conn.anyScore') }, { value: '3', label: '3.0+' }, { value: '4', label: '4.0+' }, { value: '4.5', label: '4.5+' }], S.conn.filters.minScore, function (value) {
          S.conn.filters.minScore = value; S.conn.page = 1; void loadConnections()
        })) : null,
      S.conn.category === 'community' ? multiField(t('conn.associationType'), dictionaryOptions(dictionaries.associationTypes), S.conn.filters.associationTypes, function (values) { S.conn.filters.associationTypes = values; S.conn.page = 1; void loadConnections() }) : null,
      S.conn.category === 'community' ? multiField(t('conn.businessCategory'), dictionaryOptions(dictionaries.marketCategories), S.conn.filters.categoryKeys, function (values) { S.conn.filters.categoryKeys = values; S.conn.page = 1; void loadConnections() }) : null,
      S.conn.category === 'community' ? connectionNumberField(t('conn.membersRange'), S.conn.filters.minMembers, S.conn.filters.maxMembers, function (min, max) {
        S.conn.filters.minMembers = min; S.conn.filters.maxMembers = max; S.conn.page = 1; void loadConnections()
      }) : null,
      h('div', { class: 'field' },
        h('label', null, t('conn.sort')),
        singleSelect([
          { value: 'latest', label: t('conn.sortLatest') },
          { value: 'followers', label: t('conn.sortFollowers') },
          { value: 'score', label: t('conn.sortScore') },
          { value: 'members', label: t('conn.sortMembers') }
        ], S.conn.filters.sort, function (value) {
          S.conn.filters.sort = value; S.conn.page = 1; void loadConnections()
        })),
      h('div', { class: 'field full' },
        h('div', { class: 'toolbar', style: 'margin:0' },
          h('button', { class: 'btn', onclick: clearConnectionFilters }, t('conn.clearFilters')))))
  }

  function dictionaryOptions (items) {
    return (items || []).map(function (item) { return { value: item.key, label: item.label } })
  }

  function multiField (label, options, value, onChange) {
    var select = h('select', {
      multiple: true,
      size: 4,
      onchange: function (event) {
        onChange(Array.from(event.target.selectedOptions).map(function (option) { return option.value }))
      }
    })
    ;(options || []).forEach(function (option) {
      var node = h('option', { value: option.value }, option.label)
      if ((value || []).indexOf(option.value) >= 0) node.selected = true
      select.appendChild(node)
    })
    return h('div', { class: 'field' }, h('label', null, label), select)
  }

  function connectionNumberField (label, minValue, maxValue, onChange) {
    var minInput = h('input', { type: 'number', min: 0, value: minValue, placeholder: t('conn.min'), onchange: function (event) { onChange(event.target.value, maxValue) } })
    var maxInput = h('input', { type: 'number', min: 0, value: maxValue, placeholder: t('conn.max'), onchange: function (event) { onChange(minValue, event.target.value) } })
    return h('div', { class: 'field' }, h('label', null, label), h('div', { class: 'toolbar', style: 'margin:0' }, minInput, maxInput))
  }

  function connectionResults () {
    var rows = S.conn.list || []
    if (!rows.length) return h('div', { class: 'notice' }, t('conn.noResults'))
    return table([
      {
        title: t('growth.name'),
        class: 'cell-wrap',
        render: function (row) {
          return h('div', null,
            h('div', { class: 'cell-strong' }, row.name),
            h('div', { class: 'muted' }, row.headline || row.description || row.category))
        }
      },
      { title: t('growth.platform'), render: function (row) { return row.channel || '—' } },
      {
        title: t('conn.metric'),
        render: function (row) {
          if (row.category === 'community' && row.memberCount) return t('conn.members', { count: row.memberCount })
          return row.followers ? t('conn.followers', { count: row.followers }) : '—'
        }
      },
      { title: t('conn.region'), render: function (row) { return [row.province, row.city].filter(Boolean).join(' · ') || '—' } },
      {
        title: t('common.actions'),
        class: 'actions-cell',
        render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small primary', onclick: function () { void addConnectionCreator(row) } }, t('conn.add')),
            h('button', { class: 'btn small', onclick: function () { void openConnectionDetail(row) } }, t('growth.detail')))
        }
      }
    ], rows)
  }

  function connectionPager () {
    var pageSize = S.conn.pageSize || 9
    var pages = Math.max(1, Math.ceil((S.conn.total || 0) / pageSize))
    return h('div', { class: 'toolbar', style: 'margin-top:12px' },
      h('button', { class: 'btn', disabled: S.conn.loading || S.conn.page <= 1, onclick: function () { S.conn.page -= 1; void loadConnections() } }, t('conn.prev')),
      h('span', { class: 'muted' }, S.conn.page + ' / ' + pages),
      h('button', { class: 'btn', disabled: S.conn.loading || S.conn.page >= pages, onclick: function () { S.conn.page += 1; void loadConnections() } }, t('conn.next')),
      h('div', { class: 'spacer' }),
      h('span', { class: 'muted' }, t('conn.perPage')),
      singleSelect([{ value: '9', label: '9' }, { value: '18', label: '18' }, { value: '36', label: '36' }], String(pageSize), function (value) {
        S.conn.pageSize = Number(value) || 9
        S.conn.page = 1
        void loadConnections()
      }))
  }

  async function reloadConnectionsMeta () {
    await loadConnectionsMeta()
    await loadConnections()
  }

  async function switchConnectionCategory (category) {
    if (S.conn.category === category) return
    S.conn.category = category
    S.conn.page = 1
    S.conn.list = null
    S.conn.total = 0
    await loadConnections()
  }

  function clearConnectionFilters () {
    S.conn.keyword = ''
    S.conn.province = ''
    S.conn.city = ''
    S.conn.filters = {
      channels: [], talentCategories: [], talentTypes: [], serviceScenarios: [], identityTypes: [],
      associationTypes: [], categoryKeys: [], minFollowers: '', maxFollowers: '', minScore: '', minMembers: '', maxMembers: '', sort: 'latest'
    }
    S.conn.page = 1
    void loadConnections()
  }

  async function loadConnectionsMeta () {
    try {
      S.conn.meta = await api('connections/meta')
    } catch (error) {
      S.conn.meta = { categories: [], dictionaries: { options: {}, issues: [] }, locations: [], platformKey: { configured: false }, error: error.message || String(error) }
    }
    render()
  }

  async function loadConnections () {
    if (!S.conn.meta || !(S.conn.meta.platformKey && S.conn.meta.platformKey.configured)) return
    S.conn.loading = true
    S.conn.error = ''
    render()
    var params = new URLSearchParams()
    params.set('category', S.conn.category)
    params.set('page', String(S.conn.page))
    params.set('pageSize', String(S.conn.pageSize))
    ;[['keyword', S.conn.keyword], ['province', S.conn.province], ['city', S.conn.city], ['sort', S.conn.filters.sort]].forEach(function (pair) {
      if (pair[1]) params.set(pair[0], pair[1])
    })
    var filters = S.conn.filters
    var arrays = S.conn.category === 'marketing'
      ? [['channel', filters.channels], ['talentCategory', filters.talentCategories], ['talentType', filters.talentTypes], ['serviceScenario', filters.serviceScenarios], ['identityType', filters.identityTypes]]
      : [['associationType', filters.associationTypes], ['categoryKey', filters.categoryKeys]]
    arrays.forEach(function (pair) {
      (pair[1] || []).forEach(function (value) { params.append(pair[0], value) })
    })
    var numbers = S.conn.category === 'marketing'
      ? [['minFollowers', filters.minFollowers], ['maxFollowers', filters.maxFollowers], ['minScore', filters.minScore]]
      : [['minMembers', filters.minMembers], ['maxMembers', filters.maxMembers]]
    numbers.forEach(function (pair) {
      if (pair[1] !== '' && pair[1] !== undefined && pair[1] !== null) params.set(pair[0], String(pair[1]))
    })
    try {
      var result = await api('connections?' + params.toString())
      S.conn.list = result.list || []
      S.conn.total = result.total || 0
    } catch (error) {
      S.conn.error = error.message || String(error)
      S.conn.list = []
      S.conn.total = 0
    } finally {
      S.conn.loading = false
      render()
    }
  }

  async function addConnectionCreator (row) {
    try {
      var result = await api('connections/add', {
        resourceId: row.id,
        sourceType: row.sourceType,
        name: row.name,
        company: row.headline,
        channel: row.channel,
        category: (row.tags || [])[0] || '',
        followers: row.followers || 0,
        tags: (row.tags || []).join(','),
        description: row.description,
        headline: row.headline
      })
      await loadGrowth('KOL')
      if (result.warning) toast(t('conn.addedWithWarning', { message: result.warning }), 'warn')
      else toast(t('conn.added', { name: row.name }), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function openConnectionDetail (row) {
    var root = document.getElementById('modal-root')
    clear(root)
    var body = h('div', null, h('div', { class: 'notice' }, t('conn.contactLoading')))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'width:min(720px,96vw)' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, row.name),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { clear(root) } }, t('common.close'))),
        h('div', { class: 'form-grid' },
          infoField(t('growth.platform'), row.channel),
          infoField(t('growth.category'), (row.tags || []).join(' / ')),
          infoField(t('conn.region'), [row.province, row.city].filter(Boolean).join(' · ')),
          h('div', { class: 'field full' }, h('label', null, t('growth.notes')), h('div', { class: 'muted' }, row.description || row.headline || '—'))),
        body,
        h('div', { class: 'toolbar', style: 'margin-top:12px' },
          h('button', { class: 'btn primary', onclick: function () { void addConnectionCreator(row) } }, t('conn.add'))))
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) clear(root) })
    root.appendChild(backdrop)
    try {
      var contact = await api('connections/contact?sourceType=' + encodeURIComponent(row.sourceType) + '&resourceId=' + encodeURIComponent(row.id))
      clear(body)
      body.appendChild(h('div', { class: 'form-grid' },
        infoField('微信', contact.wechat),
        infoField(t('growth.phone'), contact.phone),
        infoField(t('growth.email'), contact.email)))
      if (!contact.wechat && !contact.phone && !contact.email) body.appendChild(h('div', { class: 'notice' }, t('conn.noContact')))
    } catch (error) {
      clear(body)
      body.appendChild(h('div', { class: 'notice warn' }, error.message || String(error)))
    }
  }

  async function importGoogleLeads (rows, type) {
    if (!rows || !rows.length) return
    var target = type || 'GOOGLE'
    try {
      var result = await api('lead/import', { type: target, leads: rows })
      await loadGrowth(target)
      toast(t('growth.imported', { created: result.created || 0, skipped: result.skipped || 0 }), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function render () {
    applyTheme()
    document.title = t('title')
    clear(app)
    // 设置是独立页：只有顶栏与设置本体，不渲染工作台 / 项目工具条 / 功能页签。
    if (S.view === 'settings') {
      app.appendChild(header())
      app.appendChild(h('main', { class: 'page' },
        S.state ? settingsPageView() : h('div', { class: 'notice' }, t('common.loading'))))
      return
    }
    app.appendChild(header())
    app.appendChild(S.view === 'feature' ? featureShell() : overview())
  }

  function poll () {
    if (document.hidden || S.view !== 'geo') return
    var run = S.auto && S.auto.currentRun
    if (!run || (run.status !== 'PENDING' && run.status !== 'RUNNING')) return
    loadProject().then(function () {
      if (S.geoView === 'batchDetail') return loadObservations(S.batchId)
      return null
    }).then(function () { render() }).catch(function () {})
  }

  /** 插件外观：follow 跟随客户端，或由本插件设置强制浅/深。 */
  function applyTheme () {
    var effective = S.appearance === 'light' || S.appearance === 'dark'
      ? S.appearance
      : (S.hostTheme === 'light' ? 'light' : 'dark')
    document.documentElement.dataset.theme = effective
  }

  function aiModelOptions () {
    var catalog = (S.state && S.state.modelCatalog) || { providers: [] }
    var options = []
    ;(catalog.providers || []).forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        options.push({ value: provider.id + '::' + model.id, label: (provider.name || provider.id) + ' / ' + (model.name || model.id) })
      })
    })
    return options
  }

  /** 表单内模型选择字段：每个用到 AI 的工具在自己的提交表单里选模型。 */
  function modelField () {
    var options = aiModelOptions()
    return {
      name: 'model',
      label: t('ai.model'),
      type: 'select',
      value: S.aiModel,
      options: options.length ? options : [{ value: '', label: t('ai.modelMissing') }],
      hint: options.length ? t('ai.modelHint') : t('ai.modelMissing'),
      required: options.length > 0,
      full: true
    }
  }

  /** 记住本次选择的模型，作为下一个表单的默认值。 */
  function pickedModel (values) {
    if (values && values.model) S.aiModel = values.model
    return S.aiModel
  }

  /** 非表单面板（列表页、详情弹层）里的内联模型选择器。 */
  function inlineModelSelect () {
    var options = aiModelOptions()
    if (!options.length) return h('span', { class: 'muted' }, t('ai.modelMissing'))
    return h('select', {
      onchange: function (event) { S.aiModel = event.target.value }
    }, options.map(function (option) {
      return h('option', { value: option.value, selected: option.value === S.aiModel }, option.label)
    }))
  }

  function ensureAiModel () {
    if (S.aiModel) return
    var settings = (S.state && S.state.settings) || {}
    var catalog = (S.state && S.state.modelCatalog) || {}
    var pick = settings.parserSelection || catalog.defaultSelection || null
    var options = aiModelOptions()
    if (pick && pick.provider && pick.model) {
      var value = pick.provider + '::' + pick.model
      if (options.some(function (option) { return option.value === value })) {
        S.aiModel = value
        return
      }
    }
    if (options[0]) S.aiModel = options[0].value
  }

  function setState (next) {
    S.state = next
    var settings = (next && next.settings) || {}
    S.appearance = settings.appearance === 'light' || settings.appearance === 'dark' ? settings.appearance : 'follow'
    ensureAiModel()
    applyTheme()
  }

  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return
    var data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'awbotdsh-marketing:locale') {
      S.locale = data.locale === 'en' ? 'en' : 'zh'
      render()
      return
    }
    if (data.type === 'awbotdsh:theme' && (data.appearance === 'light' || data.appearance === 'dark')) {
      S.hostTheme = data.appearance
      applyTheme()
    }
  })

  try {
    window.parent.postMessage({ type: 'awbotdsh-marketing:ready' }, window.location.origin)
  } catch (error) {
    // 独立打开面板时没有父窗口
  }

  if (IS_SETTINGS) S.view = 'settings'
  render()
  void loadState()
  setInterval(poll, 30000)
})()
