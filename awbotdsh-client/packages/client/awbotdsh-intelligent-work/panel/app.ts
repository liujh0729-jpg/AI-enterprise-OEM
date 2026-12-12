(function () {
  'use strict'

  var LOCALES = (window as any).InsightLocales || { zh: {}, en: {} }
  // 日常工作是左侧独立菜单，工作台即落地页；多维表格是它下面的一张卡片，不单独占菜单。
  var IS_DAILY = window.location.pathname === '/intelligent-work/daily'
  // 这些工具 id 由 daily-views.js 接管。
  var DAILY_TOOLS = ['daily', 'tender', 'bid', 'ppt', 'tables']
  // 资产分析五个工具由 asset-views.js 接管（无状态确定性计算，不落库）。
  var ASSET_TOOLS = ['asset-research', 'portfolio', 'credit', 'credit-model', 'rwa']
  var app = document.getElementById('app') as HTMLElement

  var S: any = {
    locale: 'zh',
    hostTheme: 'dark',
    appearance: 'follow',
    view: IS_DAILY ? 'tool' : 'home',
    tool: IS_DAILY ? 'daily' : '',
    scope: 'hotspot',
    tab: { hotspot: 'board', trend: 'board', bigdata: 'overview', intel: 'feed', prospect: 'mine' },
    days: { hotspot: 7, trend: 30 },
    settingsSection: 'general',
    state: null,
    loading: true,
    busy: false,
    error: '',
    items: null,
    itemQuery: '',
    itemSource: '',
    settingsDraft: null,
    dailyAccount: null,
    dailySection: 'tender',
    dailySettings: false,
    bdDatasets: null,
    analyses: { fde: null, consulting: null },
    corpusStatus: null,
    intelStatus: null,
    prospect: {
      state: null,
      dataset: '',
      filters: {},
      scene: '',
      limit: 100,
      mining: false,
      error: '',
      results: null,
      saving: false,
      busyId: 0
    },
    intel: {
      feed: null,
      digest: null,
      creators: null,
      favorites: [],
      loading: false,
      error: '',
      q: '',
      tag: '',
      sort: 'smart',
      platform: '',
      days: '',
      minLikes: '',
      favoritesOnly: false,
      creatorPage: 1,
      creatorSort: 'quality'
    }
  }

  var TABS = {
    hotspot: [
      ['board', 'tab.board'],
      ['list', 'tab.list'],
      ['sources', 'tab.sources'],
      ['subscriptions', 'tab.subscriptions'],
      ['runs', 'tab.runs'],
      ['items', 'tab.items'],
      ['report', 'tab.report']
    ],
    trend: [
      ['board', 'tab.board'],
      ['elements', 'tab.elements'],
      ['colors', 'tab.colors'],
      ['commercial', 'tab.commercial'],
      ['quadrant', 'tab.quadrant'],
      ['sources', 'tab.sources'],
      ['subscriptions', 'tab.subscriptions'],
      ['runs', 'tab.runs'],
      ['items', 'tab.items'],
      ['report', 'tab.report']
    ],
    bigdata: [
      ['overview', 'tab.bdOverview'],
      ['datasets', 'tab.bdDatasets'],
      ['shards', 'tab.bdShards'],
      ['network', 'tab.bdNetwork']
    ],
    intel: [
      ['feed', 'tab.intelFeed'],
      ['digest', 'tab.intelDigest'],
      ['creators', 'tab.intelCreators']
    ],
    prospect: [
      ['mine', 'prospect.tabMine'],
      ['pool', 'prospect.tabPool']
    ]
  }

  /** 插件外观：follow 跟随客户端，或由本插件设置强制浅/深。 */
  function applyTheme () {
    var effective = S.appearance === 'light' || S.appearance === 'dark'
      ? S.appearance
      : (S.hostTheme === 'light' ? 'light' : 'dark')
    document.documentElement.dataset.theme = effective
  }

  function t (key: string, vars?: Record<string, unknown>): string {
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

  function h (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]): any {
    var node: any = document.createElement(tag)
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key]
        if (value === undefined || value === null || value === false) return
        if (key === 'class') node.className = value
        else if (key === 'text') node.textContent = String(value)
        else if (key === 'value') node.value = value
        else if (key === 'checked') node.checked = Boolean(value)
        else if (key === 'disabled') node.disabled = Boolean(value)
        else if (key === 'selected') node.selected = Boolean(value)
        else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2), value)
        else node.setAttribute(key, String(value))
      })
    }
    for (var i = 2; i < arguments.length; i += 1) append(node, arguments[i])
    return node
  }

  function append (node: any, child: any): void {
    if (child === null || child === undefined || child === false) return
    if (Array.isArray(child)) {
      child.forEach(function (item) { append(node, item) })
      return
    }
    if (child instanceof Node) node.appendChild(child)
    else node.appendChild(document.createTextNode(String(child)))
  }

  function clear (node) { node.replaceChildren() }

  function svgEl (tag: string, attrs?: Record<string, unknown> | null, text?: string | number) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag)
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, String((attrs as Record<string, unknown>)[key])) })
    if (text !== undefined) node.textContent = String(text)
    return node
  }

  function badge (text: any, tone?: any) { return h('span', { class: 'badge ' + (tone || 'gray') }, text) }

  function apiError (data: any, status: any): Error {
    var error: any = new Error((data && data.error) || ('HTTP ' + status))
    if (data && data.code) error.code = data.code
    if (data && data.guidance) error.guidance = data.guidance
    return error
  }

  function api (action: string, body?: unknown): Promise<any> {
    var options = body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    return fetch('/api/intelligent-work/' + action, options).then(function (response) {
      return response.json().catch(function () { return null }).then(function (data) {
        if (!response.ok) throw apiError(data, response.status)
        return data
      })
    })
  }

  function apiGet (action: string, params?: Record<string, unknown>): Promise<any> {
    var search = new URLSearchParams()
    Object.keys(params || {}).forEach(function (key) {
      var value = (params as Record<string, unknown>)[key]
      if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
    })
    var query = search.toString()
    return fetch('/api/intelligent-work/' + action + (query ? '?' + query : '')).then(function (response) {
      return response.json().catch(function () { return null }).then(function (data) {
        if (!response.ok) throw apiError(data, response.status)
        return data
      })
    })
  }

  function toast (message: any, kind?: any) {
    var root = document.getElementById('toast-root') as HTMLElement
    var item = h('div', { class: 'toast ' + (kind || '') }, message)
    root.appendChild(item)
    setTimeout(function () { item.remove() }, 4600)
  }

  function reportError (error) {
    toast(t('common.error') + ': ' + (error instanceof Error ? error.message : String(error)), 'error')
  }

  function showModal (title: any, body: any, actions?: any, wide?: any) {
    var root = document.getElementById('modal-root') as HTMLElement
    clear(root)
    var close = function () { clear(root) }
    var actionNodes = (actions || []).map(function (action) {
      return h('button', {
        class: 'btn ' + (action.kind || ''),
        disabled: action.disabled,
        onclick: function () {
          if (action.onClick) action.onClick(close)
          else close()
        }
      }, action.label)
    })
    var modal = h('div', { class: 'modal' + (wide ? ' wide' : '') },
      h('h3', null, title),
      body,
      h('div', { class: 'modal-actions' }, actionNodes.length ? actionNodes : h('button', { class: 'btn', onclick: close }, t('common.close'))))
    var backdrop = h('div', {
      class: 'modal-backdrop',
      onclick: function (event) { if (event.target === event.currentTarget) close() }
    }, modal)
    root.appendChild(backdrop)
    return { close: close }
  }

  function formatTime (value: any) {
    if (!value) return t('common.none')
    var time = Date.parse(value)
    return Number.isFinite(time) ? new Date(time).toLocaleString() : String(value)
  }

  function safeHref (value) {
    return /^https?:\/\//i.test(value || '') ? value : '#'
  }

  function platformLabel (key) {
    var labels = (S.state && S.state.meta && S.state.meta.platforms) || {}
    return labels[key] || key || t('common.none')
  }

  function kindLabel (key) {
    var labels = (S.state && S.state.meta && S.state.meta.kindLabels) || {}
    return labels[key] || key
  }

  function pageObjectLabel (key) {
    var labels = (S.state && S.state.meta && S.state.meta.pageObjectLabels) || {}
    return labels[key] || key
  }

  function purposeLabel (key) {
    var list = (S.state && S.state.meta && S.state.meta.purposes) || []
    var found = list.filter(function (item) { return item.key === key })[0]
    return found ? found.label : key
  }

  function modeLabel (mode) {
    return mode === 'auto' ? (S.locale === 'en' ? 'Scheduled' : '定时') : mode === 'import' ? (S.locale === 'en' ? 'Import' : '导入') : (S.locale === 'en' ? 'Manual' : '手动')
  }

  function statusBadge (status) {
    return status === 'active' ? badge(t('common.enabled'), 'green') : badge(t('common.paused'), 'orange')
  }

  function runBadge (status) {
    var tone = status === 'SUCCESS' ? 'green' : status === 'PARTIAL' ? 'orange' : status === 'FAILED' ? 'red' : status === 'SKIPPED' ? 'gray' : 'sky'
    return badge(status || t('common.none'), tone)
  }

  function stageTone (stage) {
    return stage === '萌芽' ? 'sky' : stage === '上升' ? 'green' : stage === '峰值' ? 'orange' : stage === '衰退' ? 'red' : 'gray'
  }

  function barList (rows: any, labelOf: any, valueOf: any, maxValue?: any, formatValue?: any) {
    if (!rows.length) return h('div', { class: 'muted' }, t('common.none'))
    var max = maxValue || Math.max.apply(null, rows.map(valueOf).concat([1]))
    return h('div', null, rows.map(function (row) {
      return h('div', { class: 'bar-row' },
        h('span', { class: 'muted' }, labelOf(row)),
        h('div', { class: 'bar' }, h('span', { style: 'width:' + Math.max(2, Math.round((valueOf(row) / max) * 100)) + '%' })),
        h('span', { class: 'muted' }, formatValue ? formatValue(row) : String(valueOf(row))))
    }))
  }

  function statCard (label: any, value: any, hint?: any) {
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' }, String(value)),
      hint ? h('div', { class: 'hint' }, hint) : null)
  }

  function table (columns: any, rows: any, emptyText?: any) {
    if (!rows.length) return h('div', { class: 'table-wrap' }, h('div', { class: 'empty' }, emptyText || t('common.none')))
    return h('div', { class: 'table-wrap' },
      h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, columns.map(function (column) { return h('th', null, column.title) }))),
        h('tbody', null, rows.map(function (row) {
          return h('tr', { class: row.__rowClass || '' }, columns.map(function (column) {
            var content = column.render ? column.render(row) : row[column.key]
            return h('td', { class: column.class || '' }, content === undefined || content === null || content === '' ? t('common.none') : content)
          }))
        }))))
  }

  function hero (title: any, desc: any, pills: any, actions?: any) {
    return h('section', { class: 'hero' },
      h('h2', null, title),
      h('p', null, desc),
      h('div', { class: 'meta' }, (pills || []).map(function (pill) { return h('span', { class: 'pill' }, pill) })),
      actions ? h('div', { class: 'toolbar', style: 'margin:16px 0 0' }, actions) : null)
  }

  function header () {
    var heading = IS_DAILY ? t('nav.daily') : t('title')
    var subheading = IS_DAILY ? t('daily.desc') : t('subtitle')
    var back = null
    if (IS_DAILY) {
      if (S.dailySettings) {
        back = h('button', { class: 'btn small', onclick: function () { S.dailySettings = false; render() } }, '← ' + t('home.back'))
      } else if (S.view === 'tool' && dailyViews && !dailyViews.atHome()) {
        back = h('button', { class: 'btn small', onclick: backToHome }, '← ' + t('home.back'))
      }
    } else if (S.view === 'tool') {
      back = h('button', { class: 'btn small', onclick: backToHome }, '← ' + t('home.back'))
    }
    return h('div', { class: 'topbar' },
      h('div', { class: 'brand' },
        h('div', { class: 'logo', 'aria-hidden': 'true' }, 'AI'),
        h('div', null, h('h1', null, heading), h('p', null, subheading))),
      h('div', { class: 'topnav' },
        back,
        IS_DAILY
          ? h('button', {
            class: 'btn small' + (S.dailySettings ? ' primary' : ''),
            'aria-current': S.dailySettings ? 'page' : undefined,
            onclick: function () {
              S.dailySettings = !S.dailySettings
              if (S.dailySettings) S.dailySection = S.dailySection || 'tender'
              render()
            }
          }, t('nav.settings'))
          : h('button', {
            class: 'btn small' + (S.tool === 'settings' ? ' primary' : ''),
            'aria-current': S.tool === 'settings' ? 'page' : undefined,
            onclick: function () { openTool('settings') }
          }, t('nav.settings'))))
  }

  function openTool (tool) {
    // 进设置前的来源页：设置按钮会把 S.tool 覆盖成 settings，预选分区要用旧值。
    var fromTool = S.tool
    var fromHome = S.view === 'home'
    S.view = 'tool'
    S.tool = tool
    if (dailyViews && DAILY_TOOLS.indexOf(tool) >= 0) {
      S.dailySettings = false
      dailyViews.go(tool === 'daily' ? 'home' : tool)
      return
    }
    if ((tool === 'fde' || tool === 'consulting') && analysisViews) {
      // 表单字段与模型目录来自 state.meta.analysis，历史记录单独取。
      if (!S.state || !S.state.meta || !S.state.meta.analysis) loadState(false)
      else render()
      void loadAnalyses(tool)
      return
    }
    if (assetViews && ASSET_TOOLS.indexOf(tool) >= 0) {
      assetViews.go(tool)
      return
    }
    if (tool === 'settings') {
      // 设置页读洞察状态（模型目录/外观）；先切回热点范围，避免读到别的范围的状态。
      S.scope = 'hotspot'
      S.error = ''
      if (S.state) render()
      else loadState(false)
      return
    }
    if (S.scope !== tool) {
      S.scope = tool
      S.items = null
      S.error = ''
    }
    loadState(false)
  }

  function backToHome () {
    // 日常工作菜单只在自己的工作台与工具页之间来回，不回智慧工作首页。
    if (IS_DAILY) {
      // 从日常设置返回时先关设置页，再回工作台入口。
      S.dailySettings = false
      S.tool = 'daily'
      S.dailySection = 'tender'
      if (dailyViews) dailyViews.go('home')
      render()
      return
    }
    S.view = 'home'
    S.tool = ''
    // 日常工作内部的二级页（标书项目、表详情）返回时先回到它自己的工作台。
    if (dailyViews && dailyViews.back && dailyViews.back()) return
    render()
  }

  /* ------------------------------------------------------ 智慧分析设置 */

  /** 左侧目录＝智慧分析下属的卡片（按首页同款分组），右侧＝该卡片自己的设置。 */
  function insightSettingsPage () {
    if (S.loading || !S.state) {
      return h('div', { class: 'page' }, h('div', { class: 'panel' }, S.error || t('common.loading')))
    }
    var settings = S.state.settings || {}
    var meta = S.state.meta || {}
    var catalog = S.state.modelCatalog || { providers: [], defaultSelection: null }
    var groups = insightToolGroups()
    var section = S.settingsSection || 'general'
    var cards = groups.flatMap(function (group) { return group.cards })
    if (section !== 'general' && !cards.some(function (card) { return card.id === section })) section = 'general'
    var navItem = function (key, label) {
      return h('button', {
        class: 'settings-nav-item' + (section === key ? ' active' : ''),
        'aria-current': section === key ? 'page' : undefined,
        onclick: function () {
          if (S.settingsSection === key) return
          S.settingsSection = key
          render()
        }
      }, label)
    }
    var nav = h('aside', { class: 'settings-nav' },
      h('div', { class: 'settings-nav-title' }, t('settings.catalog')),
      navItem('general', t('settings.general')),
      groups.map(function (group) {
        return h('div', { class: 'settings-nav-group' },
          h('div', { class: 'settings-nav-label' }, group.title),
          group.cards.map(function (card) { return navItem(card.id, card.title) }))
      }))
    var body = section === 'general'
      ? h('div', { class: 'settings-masonry' }, appearancePanel(settings), modelPanel(settings, catalog), collectionPanel(settings, meta), dataPanel(meta), agentPanel())
      : sectionPanel(section, cards, settings, meta)
    return h('div', { class: 'page' },
      h('div', { class: 'settings-layout' }, nav, h('div', { class: 'settings-body' }, body)))
  }

  function appearancePanel (settings) {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.appearance')),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' },
          h('label', null, t('settings.appearance')),
          h('select', { id: 'set-appearance', onchange: function (event) {
            S.appearance = event.target.value
            applyTheme()
          } }, ['follow', 'light', 'dark'].map(function (value) {
            return h('option', { value: value, selected: (settings.appearance || 'follow') === value }, t('appearance.' + value))
          })),
          h('div', { class: 'muted' }, t('settings.appearanceHint')))))
  }

  function modelPanel (settings, catalog) {
    var providers = catalog.providers || []
    var selection = settings.parserSelection || catalog.defaultSelection || { provider: '', model: '' }
    var selected = providers.filter(function (provider) { return provider.id === selection.provider })[0]
    var models = selected ? selected.models : []
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.model')),
      h('div', { class: 'notice' }, t('settings.modelHint')),
      providers.length ? null : h('div', { class: 'notice warn' }, t('settings.noModels')),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' }, h('label', null, t('settings.provider')),
          h('select', { id: 'set-provider', onchange: function (event) {
            var provider = providers.filter(function (item) { return item.id === event.target.value })[0]
            var modelSelect: any = document.getElementById('set-model')
            if (!modelSelect) return
            clear(modelSelect)
            modelSelect.appendChild(h('option', { value: '' }, t('common.none')))
            ;(provider ? provider.models : []).forEach(function (model) {
              modelSelect.appendChild(h('option', { value: model.id }, model.name))
            })
          } }, h('option', { value: '' }, t('common.none')), providers.map(function (provider) {
            return h('option', { value: provider.id, selected: provider.id === selection.provider }, provider.name)
          }))),
        h('div', { class: 'field' }, h('label', null, t('settings.modelName')),
          h('select', { id: 'set-model' }, h('option', { value: '' }, t('common.none')), models.map(function (model) {
            return h('option', { value: model.id, selected: model.id === selection.model }, model.name)
          }))),
        h('div', { class: 'form-actions' },
          h('button', { class: 'btn primary', onclick: saveSettings }, t('common.save')))))
  }

  function collectionPanel (settings, meta) {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.collection')),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' }, h('label', null, t('settings.collectionEnabled')),
          h('div', { class: 'check' }, h('input', { id: 'set-collection', type: 'checkbox', checked: settings.collectionEnabled !== false }))),
        h('div', { class: 'field' }, h('label', null, t('settings.autoCollect')),
          h('div', { class: 'check' }, h('input', { id: 'set-auto', type: 'checkbox', checked: settings.autoCollectEnabled !== false }))),
        h('div', { class: 'field' }, h('label', null, t('settings.maxItems')),
          h('input', { id: 'set-max', type: 'number', min: '1', max: String((meta.limits && meta.limits.maxItemsPerRunLimit) || 50), value: String(settings.maxItemsPerRun || 10) })),
        h('div', { class: 'field full' }, h('label', null, t('settings.mediaApi')),
          h('div', { class: 'check' }, h('input', { id: 'set-media', type: 'checkbox', checked: settings.mediaApiEnabled === true }))),
        h('div', { class: 'notice full' }, t('settings.mediaApiHint')),
        h('div', { class: 'form-actions' }, h('button', { class: 'btn primary', onclick: saveSettings }, t('common.save')))))
  }

  function dataPanel (meta) {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.dataDir')),
      h('div', { class: 'kv' },
        h('div', { class: 'k' }, t('settings.dataDir')), h('div', { class: 'v' }, meta.dataDir || t('common.none')),
        h('div', { class: 'k' }, 'store.json'), h('div', { class: 'v' }, meta.storeFile || t('common.none'))))
  }

  function agentPanel () {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.agent')),
      h('div', { class: 'notice' }, t('settings.agentHint')),
      h('div', null, badge('awbotdsh-intelligent-work', 'sky')))
  }

  /** 单个卡片的分区：采集类给采集设置，模型类给模型设置，其余只说明无需设置。 */
  function sectionPanel (section, cards, settings, meta) {
    var card = cards.filter(function (item) { return item.id === section })[0] || { title: section, desc: '', id: section }
    if (section === 'hotspot' || section === 'trend' || section === 'intel') return h('div', { class: 'settings-masonry' }, sectionHead(card), collectionPanel(settings, meta))
    if (section === 'fde' || section === 'consulting') return h('div', { class: 'settings-masonry' }, sectionHead(card), modelPanel(settings, S.state.modelCatalog || { providers: [], defaultSelection: null }))
    return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('settings.toolNoSettings')))
  }

  function sectionHead (card) {
    return h('div', { class: 'panel' },
      h('h3', null, card.title),
      h('p', { class: 'muted' }, card.desc),
      card.id ? h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openTool(card.id) } }, t('home.open'))) : null)
  }

  /** 设置按卡片分区呈现：只提交当前分区实际存在的控件，未渲染的项保持原值。 */
  function saveSettings () {
    var provider = (document.getElementById('set-provider') as any)
    var model = (document.getElementById('set-model') as any)
    var appearance = document.getElementById('set-appearance') as any
    var payload: any = { appearance: appearance ? appearance.value : S.appearance }
    if (provider && model && provider.value && model.value) payload.parserSelection = { provider: provider.value, model: model.value }
    var collection = document.getElementById('set-collection') as any
    if (collection) payload.collectionEnabled = collection.checked
    var autoCollect = document.getElementById('set-auto') as any
    if (autoCollect) payload.autoCollectEnabled = autoCollect.checked
    var maxItems = document.getElementById('set-max') as any
    if (maxItems) payload.maxItemsPerRun = Number(maxItems.value) || 10
    var media = document.getElementById('set-media') as any
    if (media) payload.mediaApiEnabled = media.checked
    api('settings', payload).then(function () {
      toast(t('msg.saved'), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  /* ------------------------------------------------------ 日常工作设置 */

  var DAILY_SETTING_SECTIONS = function () {
    return [
      { id: 'tender', title: t('daily.tabSearch') },
      { id: 'bid', title: t('daily.tabBid') },
      { id: 'ppt', title: t('daily.pptTitle') },
      { id: 'tables', title: t('daily.tableTitle') },
      { id: 'mail', title: t('daily.mailCardTitle') }
    ]
  }

  /** 日常工作设置：左侧是日常工具，右侧是该工具自己的设置。 */
  function dailySettingsPage () {
    var sections = DAILY_SETTING_SECTIONS()
    if (!sections.some(function (item) { return item.id === S.dailySection })) S.dailySection = 'tender'
    var nav = h('aside', { class: 'settings-nav' },
      h('div', { class: 'settings-nav-title' }, t('settings.catalog')),
      sections.map(function (item) {
        return h('button', {
          class: 'settings-nav-item' + (item.id === S.dailySection ? ' active' : ''),
          'aria-current': item.id === S.dailySection ? 'page' : undefined,
          onclick: function () {
            if (S.dailySection === item.id) return
            S.dailySection = item.id
            render()
          }
        }, item.title)
      }))
    return h('div', { class: 'page' },
      h('div', { class: 'settings-layout' }, nav,
        h('div', { class: 'settings-body' }, dailySectionPage())))
  }

  function dailySectionPage () {
    if (S.dailySection === 'tender') {
      void loadDailySources()
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.sourcesTitle')),
        h('div', { class: 'muted' }, t('daily.sourcesHint')),
        h('div', { id: 'daily-settings-sources' }, t('common.loading')))
    }
    var titles: any = {
      bid: t('daily.tabBid'),
      ppt: t('daily.pptTitle'),
      tables: t('daily.tableTitle'),
      mail: t('daily.mailCardTitle')
    }
    return h('div', { class: 'panel' },
      h('h3', null, titles[S.dailySection] || ''),
      h('div', { class: 'muted' }, t('daily.noSettings')))
  }

  /** 数据源列表：勾选默认启用的招标数据源，也在此新增 / 删除自定义源。 */
  function loadDailySources () {
    apiGet('daily/state').then(function (state) {
      var sources = (state && state.sources) || []
      var enabled = (state && state.enabledSources) || []
      if (state && state.account) S.dailyAccount = state.account
      var box = document.getElementById('daily-settings-sources')
      if (!box) return
      var container = box
      clear(container)
      if (!sources.length) {
        container.appendChild(h('div', { class: 'empty' }, t('daily.noSources')))
        return
      }
      var picked = enabled.slice()
      sources.forEach(function (source) {
        var check = h('input', {
          type: 'checkbox',
          checked: picked.indexOf(source.key) >= 0,
          onchange: function (event) {
            if (event.target.checked) { if (picked.indexOf(source.key) < 0) picked.push(source.key) }
            else picked = picked.filter(function (key) { return key !== source.key })
          }
        })
        container.appendChild(h('div', { class: 'row', style: 'justify-content:space-between;padding:6px 0' },
          h('label', { class: 'row', style: 'gap:8px;align-items:center' },
            check,
            h('span', null, source.name + (source.builtin ? '' : ' · ' + t('daily.custom'))),
            source.note ? h('span', { class: 'muted' }, source.note) : null),
          !source.builtin
            ? h('button', {
              class: 'btn small danger',
              onclick: function () {
                api('tender/source/remove', { key: source.key }).then(loadDailySources).catch(reportError)
              }
            }, t('common.delete'))
            : null))
      })
      var nameInput = h('input', { type: 'text', placeholder: t('daily.customName'), id: 'daily-source-name' })
      var urlInput = h('input', { type: 'text', placeholder: 'https://', id: 'daily-source-url' })
      container.appendChild(h('div', { class: 'toolbar', style: 'margin-top:12px' },
        nameInput,
        urlInput,
        h('button', {
          class: 'btn',
          onclick: function () {
            var name = nameInput.value.trim()
            var url = urlInput.value.trim()
            if (!name || !url) return
            api('tender/source/save', { name: name, url: url }).then(function () {
              toast(t('msg.saved'), 'ok')
              return loadDailySources()
            }).catch(reportError)
          }
        }, t('daily.addSource')),
        h('button', {
          class: 'btn primary',
          onclick: function () {
            api('tender/source/enabled', { keys: picked }).then(function () {
              toast(t('msg.saved'), 'ok')
            }).catch(reportError)
          }
        }, t('daily.saveSources'))))
    }).catch(reportError)
  }

  /* ------------------------------------------------------ 大数据（P2P 分片） */

  function bdFormatBytes (value) {
    var bytes = Number(value) || 0
    if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(1) + ' GB'
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB'
    if (bytes >= 1024) return (bytes / 1024).toFixed(0) + ' KB'
    return bytes + ' B'
  }

  function bdFactLabel (key) {
    return t('bigdata.fact.' + key)
  }

  function bdAction (action: any, body?: any) {
    if (S.busy) return
    S.busy = true
    S.error = ''
    render()
    // 这些动作都是写入：必须 POST；不带 body 时 api() 会退化成 GET，路由只认 POST。
    api('bigdata/' + action, body || {}).then(function () {
      S.busy = false
      S.bdDatasets = null
      render()
      return loadState(true)
    }).catch(function (error) {
      S.busy = false
      S.error = t('error.load', { message: error instanceof Error ? error.message : String(error) })
      render()
    })
  }

  function corpusAction (action, scope) {
    if (S.busy) return
    S.busy = true
    S.error = ''
    render()
    api('corpus/' + action, { scope: scope }).then(function (result) {
      S.busy = false
      S.corpusStatus = result.status
      toast(result.message, 'ok')
      render()
    }).catch(function (error) {
      S.busy = false
      S.error = t('error.load', { message: error instanceof Error ? error.message : String(error) })
      render()
    })
  }

  function corpusPanel () {
    var data = S.corpusStatus || {}
    var local = data.local || {}
    var contributed = data.contributed || {}
    var shared = data.sharedImported || {}
    var inbox = data.inbox || {}
    var rows = [
      { key: t('corpus.local'), value: (local.contents || 0) + ' / ' + (local.products || 0) },
      { key: t('corpus.contributed'), value: (contributed.contents || 0) + ' / ' + (contributed.products || 0) },
      { key: t('corpus.sharedImported'), value: (shared.contents || 0) + ' / ' + (shared.products || 0) },
      { key: t('corpus.inbox'), value: (inbox.queued || 0) + ' / ' + (inbox.sent || 0) + ' / ' + (inbox.failed || 0) },
      { key: t('corpus.lastSync'), value: data.lastSyncAt ? formatTime(data.lastSyncAt) : t('common.none') }
    ]
    return h('div', { class: 'panel' },
      h('h3', null, t('corpus.title')),
      h('div', { class: 'notice' }, data.message || t('corpus.hint')),
      data.enabled ? h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', disabled: S.busy, onclick: function () { corpusAction('contribute', 'hotspot') } }, t('corpus.contributeContent')),
        h('button', { class: 'btn', disabled: S.busy, onclick: function () { corpusAction('contribute', 'trend') } }, t('corpus.contributeProduct')),
        h('button', { class: 'btn', disabled: S.busy, onclick: function () { corpusAction('sync', 'hotspot') } }, t('corpus.syncContent')),
        h('button', { class: 'btn', disabled: S.busy, onclick: function () { corpusAction('sync', 'trend') } }, t('corpus.syncProduct'))) : null,
      table([{ title: t('corpus.item'), key: 'key' }, { title: t('common.none'), key: 'value' }], rows, t('corpus.none')))
  }

  function bdEnableIpv6 () {
    if (S.busy) return
    if (!window.confirm(t('bigdata.ipv6EnableConfirm'))) return
    S.busy = true
    S.error = ''
    render()
    fetch('/api/link/env/ipv6-enable', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    }).then(function (response) {
      return response.json().catch(function () { return null }).then(function (data) {
        if (!response.ok) throw new Error((data && data.error) || ('HTTP ' + response.status))
        return data
      })
    }).then(function () {
      S.busy = false
      render()
      return loadState(true)
    }).catch(function (error) {
      S.busy = false
      S.error = t('error.load', { message: error instanceof Error ? error.message : String(error) })
      render()
    })
  }

  /**
   * 入网来源卡：母机地址与信任的发布者公钥。清单只采信这些公钥签名的记录，
   * 没有它们就永远拿不到第一片分片；留空等于只用 DHT + 局域网发现。
   */
  function bdOriginCard (data) {
    var origin = String(data.origin_base || '')
    var keys = String((data.trusted_publishers_list || []).join(', '))
    var originInput = h('input', { class: 'input', placeholder: 'https://…', value: origin, style: 'min-width:280px' })
    var keysInput = h('input', { class: 'input', placeholder: t('bigdata.originKeysPlaceholder'), value: keys, style: 'min-width:280px' })
    return h('div', { class: 'panel' },
      h('h3', null, t('bigdata.origin')),
      h('p', { class: 'muted' }, t('bigdata.originHint')),
      h('div', { class: 'toolbar' },
        h('label', null, t('bigdata.originUrl') + ' ', originInput),
        h('label', null, t('bigdata.originKeys') + ' ', keysInput),
        h('button', { class: 'btn primary', disabled: S.busy, onclick: function () {
          var list = keysInput.value.split(/[\s,]+/).map(function (item) { return item.trim() }).filter(Boolean)
          bdAction('settings', { originBase: originInput.value.trim(), originPubkeys: list, originPubkey: '' })
        } }, t('common.save'))))
  }

  function bdIpv6Card (ipv6) {    if (!ipv6) return null
    var steps = (ipv6.steps || []).slice(0, 6).map(function (step) {
      var title = step && step.title ? (typeof step.title === 'string' ? step.title : (step.title.zh || step.title.en || '')) : ''
      var detail = step && step.detail ? (typeof step.detail === 'string' ? step.detail : (step.detail.zh || step.detail.en || '')) : ''
      return h('li', null, title + (detail ? '：' + detail : ''))
    })
    return h('div', { class: 'panel' },
      h('h3', null, t('bigdata.ipv6')),
      ipv6.ready
        ? h('div', { class: 'notice' }, t('bigdata.ipv6Ready') + (ipv6.preferredAddress ? ' · ' + ipv6.preferredAddress : ''))
        : h('div', null,
            h('div', { class: 'notice warn' }, t('bigdata.ipv6Blocked') + (ipv6.message && ipv6.message.zh ? ' ' + ipv6.message.zh : '')),
            steps.length ? h('div', null, h('p', { class: 'muted' }, t('bigdata.ipv6Steps')), h('ul', { class: 'muted' }, steps)) : null,
            h('div', { class: 'toolbar', style: 'margin-top:12px' },
              h('button', { class: 'btn primary', disabled: S.busy, onclick: bdEnableIpv6 }, t('bigdata.ipv6Enable')),
              h('button', { class: 'btn', disabled: S.busy, onclick: function () { loadState(true) } }, t('bigdata.ipv6Recheck')))))
  }

  function bigdataTab () {
    var tab = S.tab.bigdata
    if (tab === 'datasets') return bdDatasetsTab()
    if (tab === 'shards') return bdShardsTab()
    if (tab === 'network') return bdNetworkTab()
    return bdOverviewTab()
  }

  function bdOverviewTab () {
    var data = S.state || {}
    var contribution = data.contribution || {}
    var ipv6 = data.ipv6 || null
    var ipv6Blocked = !!(ipv6 && ipv6.ready === false)
    var facts = (contribution.facts || []).map(function (fact) {
      return h('span', { class: 'pill' }, (fact.satisfied ? '✓ ' : '✗ ') + bdFactLabel(fact.key) + ' · ' + (fact.detail || ''))
    })
    var actions = h('div', { class: 'toolbar' },
      h('button', { class: 'btn primary', disabled: S.busy || data.enabled || ipv6Blocked, onclick: function () { bdAction('join') } }, t('bigdata.join')),
      h('button', { class: 'btn', disabled: S.busy || !data.enabled || ipv6Blocked, onclick: function () { bdAction('sync') } }, t('bigdata.sync')),
      h('button', { class: 'btn', disabled: S.busy || !data.enabled, onclick: function () { bdAction('leave', { mode: 'keep' }) } }, t('bigdata.leaveKeep')),
      h('button', { class: 'btn danger', disabled: S.busy || !data.enabled, onclick: function () {
        if (window.confirm(t('bigdata.leaveConfirm'))) bdAction('leave', { mode: 'delete' })
      } }, t('bigdata.leaveDelete')))
    var rows = [
      { key: t('bigdata.status'), value: data.enabled ? t('bigdata.enabled') : t('bigdata.disabled') },
      { key: t('bigdata.token'), value: contribution.token_verdict + (contribution.token_seconds_left ? ' · ' + contribution.token_seconds_left + 's' : '') },
      { key: t('bigdata.holdings'), value: (contribution.shards_held || 0) + ' / ' + (contribution.shards_verified || 0) + ' · ' + bdFormatBytes(contribution.held_bytes || 0) },
      { key: t('bigdata.listen'), value: (data.listen && data.listen.ok ? '✓ ' : '✗ ') + ':' + ((data.listen && data.listen.port) || '') },
      { key: t('bigdata.registry'), value: String(data.registry_version || 0) },
      { key: t('bigdata.identity'), value: ((data.node && data.node.peer_id) || '') + ' · ' + ((data.dht && data.dht.nodes) || 0) + ' ' + t('bigdata.nodes') },
      { key: t('bigdata.inbox'), value: (function () {
        var stats = data.ingestion || {}
        return (stats.queued || 0) + ' / ' + (stats.sent || 0) + ' / ' + (stats.failed || 0)
      })() }
    ]
    var contribute = h('label', { class: 'row' },
      h('input', { type: 'checkbox', checked: data.contribute_back === true, onchange: function (event) {
        bdAction('settings', { contributeBack: event.target.checked })
      } }),
      ' ' + t('bigdata.contribute'))
    return h('div', null,
      bdIpv6Card(ipv6),
      corpusPanel(),
      h('div', { class: 'panel' },
        h('div', { class: 'tabs' }, facts.length ? facts : h('span', { class: 'empty' }, t('bigdata.none'))),
        contribution.guidance_zh ? h('div', { class: 'notice warn' }, contribution.guidance_zh) : null,
        actions),
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.facts')),
        table([{ title: t('bigdata.status'), key: 'key' }, { title: t('common.none'), key: 'value' }], rows, t('bigdata.none'))),
      bdOriginCard(data),
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.bootstrap')),
        h('p', { class: 'muted' }, ((data.bootstrap || []).join(', ')) || t('bigdata.none')),
        contribute,
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', disabled: S.busy, onclick: function () { bdAction('flush') } }, t('bigdata.flush'))))
    )
  }

  function bdDatasetsTab () {
    if (!S.bdDatasets) {
      S.bdDatasets = { loading: true }
      apiGet('bigdata/datasets').then(function (data) {
        S.bdDatasets = data
        render()
      }).catch(function (error) {
        S.bdDatasets = { error: error instanceof Error ? error.message : String(error) }
        render()
      })
    }
    if (S.bdDatasets.loading) return h('div', { class: 'panel' }, t('common.loading'))
    if (S.bdDatasets.error) return h('div', { class: 'panel' }, S.bdDatasets.error)
    var datasets = S.bdDatasets.datasets || []
    return h('div', { class: 'panel' },
      table([
        { title: t('bigdata.dataset'), render: function (row) { return row.label + ' (' + row.dataset + ')' } },
        { title: t('bigdata.shards'), render: function (row) { return row.local_shards + ' / ' + row.manifest_shards } },
        { title: t('bigdata.bytes'), render: function (row) { return bdFormatBytes(row.local_bytes) } },
        { title: t('bigdata.filters'), render: function (row) { return (row.filter_fields || []).map(function (field) { return field.label || field.key }).join('、') } },
        { title: t('bigdata.verified'), render: function (row) { return row.manifest_verified ? '✓' : t('bigdata.none') } }
      ], datasets, t('bigdata.none')))
  }

  function bdShardsTab () {
    var data = S.state || {}
    var holdings = (data.holdings || []).map(function (row) {
      return { shard_id: row.shard_id, dataset: row.dataset, revision: 'r' + row.revision, bytes: bdFormatBytes(row.bytes), status: row.status, declared: row.declared ? '✓' : '' }
    })
    var queue = (data.queue || []).map(function (row) {
      return { shard_id: row.shard_id, state: row.state, attempts: row.attempts, error: row.last_error || '' }
    })
    var watermark = (data.watermark || []).map(function (row) {
      return { dataset: row.dataset, downloaded: row.downloaded_seq, applied: row.applied_seq, gap: row.gap }
    })
    var receipts = (data.receipts || []).map(function (row) {
      return { event_id: row.event_id, status: row.status, reason: row.reason || '', received_at: row.received_at }
    })
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.delta')),
        table([
          { title: t('bigdata.dataset'), key: 'dataset' },
          { title: t('bigdata.received'), key: 'downloaded' },
          { title: t('bigdata.verified'), key: 'applied' },
          { title: t('bigdata.deltaGap'), key: 'gap' }
        ], watermark, t('bigdata.none'))),
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.receipts')),
        table([
          { title: 'event', key: 'event_id' },
          { title: t('bigdata.receiptStatus'), key: 'status' },
          { title: t('bigdata.error'), key: 'reason' },
          { title: t('bigdata.lastSync'), key: 'received_at' }
        ], receipts, t('bigdata.none'))),
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.holdings')),
        table([
          { title: t('bigdata.dataset'), key: 'dataset' },
          { title: 'shard', key: 'shard_id' },
          { title: t('bigdata.revision'), key: 'revision' },
          { title: t('bigdata.bytes'), key: 'bytes' },
          { title: t('bigdata.state'), key: 'status' },
          { title: t('bigdata.declared'), key: 'declared' }
        ], holdings, t('bigdata.none'))),
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.queue')),
        table([
          { title: 'shard', key: 'shard_id' },
          { title: t('bigdata.state'), key: 'state' },
          { title: t('bigdata.attempts'), key: 'attempts' },
          { title: t('bigdata.error'), key: 'error' }
        ], queue, t('bigdata.none'))))
  }

  function bdNetworkTab () {
    var data = S.state || {}
    var stats = data.stats || {}
    var sync = data.last_sync || {}
    var contribution = data.contribution || {}
    var facts = contribution.facts || []
    var allowed = contribution.network_allowed === true
    var rows = [
      { key: t('bigdata.registry'), value: String(data.registry_version || 0) },
      { key: t('bigdata.identity'), value: ((data.node && data.node.peer_id) || '') + ' · ' + ((data.dht && data.dht.nodes) || 0) + ' ' + t('bigdata.nodes') },
      { key: t('bigdata.served'), value: String(stats.served_q || 0) },
      { key: t('bigdata.sent'), value: bdFormatBytes(stats.sent_bytes || 0) },
      { key: t('bigdata.received'), value: bdFormatBytes(stats.recv_bytes || 0) },
      { key: t('bigdata.online'), value: (stats.online_s || 0) + 's' },
      { key: t('bigdata.lastSync'), value: sync.at ? sync.at + (sync.error ? ' · ' + sync.error : '') : t('bigdata.none') }
    ]
    var datasets = (data.datasets || []).map(function (row) {
      return { dataset: row.label + ' (' + row.dataset + ')', shards: row.shards, bytes: bdFormatBytes(row.bytes), delta: row.delta_seq }
    })
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.reciprocity.title')),
        h('div', { class: 'notice' }, t('bigdata.reciprocity.hint')),
        h('div', {
          class: 'notice',
          style: { color: allowed ? 'var(--dsw-alias-state-success-primary,#047857)' : 'var(--dsw-alias-state-error-primary,#b91c1c)' }
        }, contribution.network_error_code === 'P2P_REVOKED' ? t('bigdata.reciprocity.revoked') : t(allowed ? 'bigdata.reciprocity.allowed' : 'bigdata.reciprocity.blocked')),
        facts.length ? table([
          { title: t('corpus.item'), key: 'fact' },
          { title: t('bigdata.state'), key: 'state' }
        ], facts.map(function (fact) {
          var guidance = S.locale === 'en' ? contribution.guidance_en : contribution.guidance_zh
          return { fact: bdFactLabel(fact.key), state: (fact.satisfied ? '✓ ' : '✗ ') + (fact.detail || '') + (!fact.satisfied && guidance ? ' · ' + guidance : '') }
        }), t('bigdata.none')) : null),
      h('div', { class: 'panel' }, table([{ title: t('bigdata.status'), key: 'key' }, { title: t('common.none'), key: 'value' }], rows, t('bigdata.none'))),
      h('div', { class: 'panel' },
        h('h3', null, t('bigdata.datasets')),
        table([
          { title: t('bigdata.dataset'), key: 'dataset' },
          { title: t('bigdata.shards'), key: 'shards' },
          { title: t('bigdata.bytes'), key: 'bytes' },
          { title: t('bigdata.delta'), key: 'delta' }
        ], datasets, t('bigdata.none'))))
  }

  /* ------------------------------------------------------ 电商情报（INTEL） */

  function intelNum (value) {
    if (value === null || value === undefined) return t('common.none')
    var num = Number(value)
    if (!Number.isFinite(num)) return t('common.none')
    if (num >= 10000) return (num / 10000).toFixed(1) + (S.locale === 'en' ? 'w' : '万')
    return num.toLocaleString()
  }

  function intelFavorited (kind, id) {
    var list = S.intel.favorites || []
    return list.some(function (item) { return item.kind === kind && item.id === String(id) })
  }

  function intelToggleFavorite (kind, id) {
    var next = !intelFavorited(kind, id)
    api('intel/favorite', { kind: kind, id: String(id), favorite: next }).then(function (favorites) {
      S.intel.favorites = favorites || []
      S.intel.feed = null
      S.intel.creators = null
      render()
    }).catch(reportError)
  }

  function intelEmpty () {
    var shared = !!(S.corpusStatus && S.corpusStatus.enabled)
    return h('div', { class: 'panel' },
      h('h3', null, t('intel.emptyTitle')),
      h('div', { class: 'notice warn' }, t('intel.emptyHint')),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: goIntelCollect }, t('intel.goCollect')),
        h('button', { class: 'btn', onclick: goIntelImport }, t('intel.goImport')),
        shared ? h('button', { class: 'btn', disabled: S.busy, onclick: function () { void syncIntelCorpus() } }, t('intel.syncShared')) : null))
  }

  function goIntelCollect () {
    S.view = 'tool'
    S.tool = 'hotspot'
    S.scope = 'hotspot'
    S.tab.hotspot = 'sources'
    S.items = null
    void loadState(false)
  }

  function goIntelImport () {
    S.view = 'tool'
    S.tool = 'hotspot'
    S.scope = 'hotspot'
    S.tab.hotspot = 'items'
    S.items = null
    void loadState(false)
  }

  function syncIntelCorpus () {
    if (S.busy) return
    S.busy = true
    S.error = ''
    render()
    api('corpus/sync', { scope: 'hotspot' }).then(function (result) {
      S.busy = false
      toast(result.message, 'ok')
      S.intel.feed = null
      S.intel.digest = null
      S.intel.creators = null
      void loadState(true)
    }).catch(function (error) {
      S.busy = false
      S.error = t('error.load', { message: error instanceof Error ? error.message : String(error) })
      render()
    })
  }

  function ensureIntelTab (tab) {
    if (tab === 'feed' && !S.intel.feed) return loadIntelFeed()
    if (tab === 'digest' && !S.intel.digest) return loadIntelDigest()
    if (tab === 'creators' && !S.intel.creators) return loadIntelCreators()
    return Promise.resolve()
  }

  function intelBegin () {
    S.intel.loading = true
    S.intel.error = ''
    render()
  }

  function intelFail (error) {
    S.intel.loading = false
    var message = error instanceof Error ? error.message : String(error)
    S.intel.error = error && error.guidance ? message + ' ' + error.guidance : message
    render()
  }

  function loadIntelFeed () {
    if (S.intel.loading) return Promise.resolve()
    intelBegin()
    return apiGet('intel/feed', {
      q: S.intel.q,
      sort: S.intel.sort,
      platform: S.intel.platform,
      tag: S.intel.tag,
      days: S.intel.days,
      minLikes: S.intel.minLikes,
      favoritesOnly: S.intel.favoritesOnly ? '1' : '',
      limit: 50
    }).then(function (data) { S.intel.feed = data; S.intel.loading = false; render() })
      .catch(intelFail)
  }

  function loadIntelDigest () {
    if (S.intel.loading) return Promise.resolve()
    intelBegin()
    return apiGet('intel/digest')
      .then(function (data) { S.intel.digest = data; S.intel.loading = false; render() })
      .catch(intelFail)
  }

  function loadIntelCreators () {
    if (S.intel.loading) return Promise.resolve()
    intelBegin()
    return apiGet('intel/creators', {
      q: S.intel.q,
      platform: S.intel.platform,
      sort: S.intel.creatorSort,
      favoritesOnly: S.intel.favoritesOnly ? '1' : '',
      page: S.intel.creatorPage,
      pageSize: 20
    }).then(function (data) { S.intel.creators = data; S.intel.loading = false; render() })
      .catch(intelFail)
  }

  function intelTab () {
    if (S.intel.loading) return h('div', { class: 'panel' }, t('common.loading'))
    if (S.intel.error) {
      return h('div', { class: 'panel' },
        h('div', { class: 'notice error' }, S.intel.error),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: function () { void ensureIntelTab(S.tab.intel) } }, t('common.retry'))))
    }
    var status = S.intelStatus || {}
    if (!status.contents) return intelEmpty()
    if (S.tab.intel === 'digest') return intelDigestTab()
    if (S.tab.intel === 'creators') return intelCreatorsTab()
    return intelFeedTab()
  }

  function intelOption (value, label, current) {
    return h('option', { value: value, selected: current === value }, label)
  }

  function intelFeedToolbar () {
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', value: S.intel.q, placeholder: t('intel.searchPlaceholder'), onchange: function (event) { S.intel.q = event.target.value } }),
        h('input', { type: 'search', value: S.intel.tag, placeholder: t('intel.tagPlaceholder'), onchange: function (event) { S.intel.tag = event.target.value } }),
        h('select', { onchange: function (event) { S.intel.sort = event.target.value } },
          intelOption('smart', t('intel.sortSmart'), S.intel.sort),
          intelOption('heat', t('intel.sortHeat'), S.intel.sort),
          intelOption('published', t('intel.sortPublished'), S.intel.sort),
          intelOption('recent', t('intel.sortRecent'), S.intel.sort)),
        h('select', { onchange: function (event) { S.intel.platform = event.target.value } },
          intelOption('', t('intel.allPlatforms'), S.intel.platform),
          intelOption('抖音', '抖音', S.intel.platform),
          intelOption('小红书', '小红书', S.intel.platform),
          intelOption('快手', '快手', S.intel.platform),
          intelOption('TikTok', 'TikTok', S.intel.platform)),
        h('select', { onchange: function (event) { S.intel.days = event.target.value } },
          intelOption('', t('intel.anyTime'), S.intel.days),
          intelOption('1', t('intel.day1'), S.intel.days),
          intelOption('7', t('intel.day7'), S.intel.days),
          intelOption('30', t('intel.day30'), S.intel.days)),
        h('select', { onchange: function (event) { S.intel.minLikes = event.target.value } },
          intelOption('', t('intel.anyLikes'), S.intel.minLikes),
          intelOption('1000', t('intel.likes1k'), S.intel.minLikes),
          intelOption('10000', t('intel.likes10k'), S.intel.minLikes),
          intelOption('100000', t('intel.likes100k'), S.intel.minLikes)),
        h('label', { class: 'row' },
          h('input', { type: 'checkbox', checked: S.intel.favoritesOnly, onchange: function (event) { S.intel.favoritesOnly = event.target.checked } }),
          ' ' + t('intel.favoritesOnly')),
        h('button', { class: 'btn primary', onclick: function () { S.intel.feed = null; void loadIntelFeed() } }, t('intel.query'))),
      h('div', { class: 'muted' }, t('intel.feedHint')),
      h('div', { class: 'tabs' }, (function () {
        var sources = ((S.intelStatus && S.intelStatus.sources) || []).map(function (item) {
          return h('span', { class: 'pill' }, item.name + ' · ' + item.count)
        })
        sources.unshift(h('span', { class: 'muted' }, t('intel.sources')))
        return sources
      })()))
  }

  function intelInteraction (row) {
    return t('intel.likeCommentShare', {
      likes: intelNum(row.likes),
      comments: intelNum(row.comments),
      shares: intelNum(row.shares)
    })
  }

  function intelContentColumns () {
    return [
      { title: t('intel.colTitle'), render: function (row) { return h('a', { href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title || t('common.none')) } },
      { title: t('intel.colIndustry'), render: function (row) { return (row.tags || []).slice(0, 2).join('、') || (row.keywords || []).slice(0, 2).join('、') } },
      { title: t('intel.colPlatform'), key: 'platform' },
      { title: t('intel.colAuthor'), key: 'author' },
      { title: t('intel.colInteraction'), render: intelInteraction },
      { title: t('intel.colScore'), render: function (row) { return String(row.score) } },
      { title: t('intel.colPublished'), render: function (row) { return formatTime(row.publishedAt) } },
      { title: t('intel.colCollected'), render: function (row) { return formatTime(row.collectedAt) } }
    ]
  }

  function intelFeedTab () {
    var result = S.intel.feed
    var items = (result && result.items) || []
    var columns = intelContentColumns()
    columns.push({
      title: t('common.actions'),
      render: function (row) {
        var on = intelFavorited('content', row.id)
        return h('button', {
          class: 'btn small' + (on ? ' primary' : ''),
          onclick: function () { intelToggleFavorite('content', row.id) }
        }, on ? t('intel.favorited') : t('intel.favorite'))
      }
    })
    return h('div', null,
      intelFeedToolbar(),
      result ? h('div', { class: 'muted' }, t('intel.totalLine', { total: result.total || 0 })) : null,
      h('div', { class: 'panel' }, table(columns, items, t('intel.empty'))))
  }

  function intelDigestTab () {
    var digest = S.intel.digest
    if (!digest) return h('div', { class: 'panel' }, t('common.loading'))
    var summary = digest.summary || []
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('intel.digest')),
        h('p', { class: 'muted' }, [digest.date || '', digest.fallback ? t('intel.fallback') : ''].filter(Boolean).join(' · ')),
        h('ul', null, summary.map(function (line) { return h('li', null, line) }))),
      h('div', { class: 'panel' },
        h('h3', null, t('intel.digestTop')),
        table(intelContentColumns(), digest.topContents || [], t('intel.empty'))),
      h('div', { class: 'panel' },
        h('h3', null, t('intel.distribution')),
        (digest.platforms || []).length ? h('div', { class: 'tabs' }, digest.platforms.map(function (item) { return h('span', { class: 'pill' }, item.platform + ' · ' + item.count) })) : null,
        (digest.tags || []).length ? h('div', { class: 'tabs' }, digest.tags.map(function (item) { return h('span', { class: 'pill' }, '#' + item.tag + ' · ' + item.count) })) : null),
      h('div', { class: 'panel' },
        h('h3', null, t('intel.topCreators')),
        table([
          { title: t('intel.creator'), key: 'author' },
          { title: t('intel.colPlatform'), key: 'platform' },
          { title: t('intel.works'), render: function (row) { return row.contentCount + ' / ' + row.highCount } },
          { title: t('intel.maxLikes'), render: function (row) { return intelNum(row.maxLikes) } }
        ], digest.topCreators || [], t('intel.empty'))),
      digest.note ? h('div', { class: 'muted' }, digest.note) : null)
  }

  function intelCreatorsTab () {
    var result = S.intel.creators
    var items = (result && result.items) || []
    var columns = [
      { title: t('intel.creator'), render: function (row) { return row.sampleUrl ? h('a', { href: safeHref(row.sampleUrl), target: '_blank', rel: 'noreferrer' }, row.author || t('common.none')) : (row.author || t('common.none')) } },
      { title: t('intel.colPlatform'), key: 'platform' },
      { title: t('intel.colIndustry'), render: function (row) { return (row.tags || []).join('、') } },
      { title: t('intel.contentCount'), render: function (row) { return intelNum(row.contentCount) } },
      { title: t('intel.highCount'), render: function (row) { return intelNum(row.highCount) } },
      { title: t('intel.maxLikes'), render: function (row) { return intelNum(row.maxLikes) } },
      { title: t('intel.latest'), render: function (row) { return formatTime(row.latestPublishedAt) } },
      { title: t('common.actions'), render: function (row) {
        var on = intelFavorited('creator', row.id)
        return h('button', {
          class: 'btn small' + (on ? ' primary' : ''),
          onclick: function () { intelToggleFavorite('creator', row.id) }
        }, on ? t('intel.favorited') : t('intel.favorite'))
      } }
    ]
    return h('div', null,
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('input', { type: 'search', value: S.intel.q, placeholder: t('intel.creatorSearch'), onchange: function (event) { S.intel.q = event.target.value } }),
          h('select', { onchange: function (event) { S.intel.platform = event.target.value } },
            intelOption('', t('intel.allPlatforms'), S.intel.platform),
            intelOption('抖音', '抖音', S.intel.platform),
            intelOption('小红书', '小红书', S.intel.platform),
            intelOption('快手', '快手', S.intel.platform),
            intelOption('TikTok', 'TikTok', S.intel.platform)),
          h('select', { onchange: function (event) { S.intel.creatorSort = event.target.value } },
            intelOption('quality', t('intel.sortQuality'), S.intel.creatorSort),
            intelOption('recent', t('intel.sortRecentCreator'), S.intel.creatorSort),
            intelOption('interaction', t('intel.sortInteraction'), S.intel.creatorSort)),
          h('label', { class: 'row' },
            h('input', { type: 'checkbox', checked: S.intel.favoritesOnly, onchange: function (event) { S.intel.favoritesOnly = event.target.checked } }),
            ' ' + t('intel.favoritesOnly')),
          h('button', { class: 'btn primary', onclick: function () { S.intel.creators = null; S.intel.creatorPage = 1; void loadIntelCreators() } }, t('intel.query'))),
        h('div', { class: 'muted' }, t('intel.creatorHint'))),
      result ? h('div', { class: 'muted' }, t('intel.totalLine', { total: result.total || 0 })) : null,
      h('div', { class: 'panel' },
        table(columns, items, t('intel.empty')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', disabled: (S.intel.creatorPage || 1) <= 1, onclick: function () { S.intel.creatorPage = Math.max(1, (S.intel.creatorPage || 1) - 1); S.intel.creators = null; void loadIntelCreators() } }, t('intel.prev')),
          h('span', { class: 'muted' }, t('intel.page', { page: S.intel.creatorPage || 1 })),
          h('button', { class: 'btn', disabled: !(result && result.hasMore), onclick: function () { S.intel.creatorPage = (S.intel.creatorPage || 1) + 1; S.intel.creators = null; void loadIntelCreators() } }, t('intel.next')))))
  }

  function boot () {
    render()
    loadDailyMeta()
    // 从左侧「日常工作」菜单进来时先取一次账号与数据源，卡片上的连接状态才是真的。
    if (IS_DAILY && dailyViews) dailyViews.go('home')
    return loadState(false)
  }

  function loadState (silent) {
    if (!silent) {
      S.loading = true
      render()
    }
    var request
    if (S.scope === 'bigdata') {
      request = Promise.all([
        apiGet('bigdata/state').then(function (state) {
          return fetch('/api/link/env/ipv6-gate', { cache: 'no-store' })
            .then(function (response) { return response.ok ? response.json() : null })
            .catch(function () { return null })
            .then(function (gate) {
              if (gate && gate.reason) state.ipv6 = gate
              return state
            })
        }),
        apiGet('corpus/status').catch(function () { return null })
      ]).then(function (results) {
        S.corpusStatus = results[1]
        return results[0]
      })
    } else if (S.scope === 'intel') {
      request = Promise.all([apiGet('intel/status'), apiGet('intel/favorites'), apiGet('corpus/status').catch(function () { return null })]).then(function (results) {
        S.intelStatus = results[0]
        S.intel.favorites = results[1] || []
        S.corpusStatus = results[2]
        return { intel: true }
      })
    } else if (S.scope === 'prospect') {
      request = apiGet('prospect/state').then(function (state) {
        S.prospect.state = state
        if (!S.prospect.dataset && state.datasets && state.datasets.length) {
          S.prospect.dataset = state.datasets[0].dataset
        }
        return state
      })
    } else {
      // 智慧工作设置页要显示设备绑定状态：与洞察状态一起取，绑定失败不影响页面本身。
      var extra: any[] = []
      request = Promise.all([
        apiGet('state', { scope: S.scope, days: S.days[S.scope] }),
        apiGet('corpus/status').catch(function () { return null })
      ].concat(extra)).then(function (results) {
        S.corpusStatus = results[1]
        if (results[2]) S.dailyAccount = (results[2] as any).account || null
        return results[0]
      })
    }
    return request.then(function (state) {
      S.state = state
      S.appearance = state && state.settings && (state.settings.appearance === 'light' || state.settings.appearance === 'dark') ? state.settings.appearance : 'follow'
      applyTheme()
      S.error = ''
      S.loading = false
      if (S.view === 'tool' && S.tab[S.scope] === 'items') {
        return loadItems(true).then(function () { render() })
      }
      if (S.tool === 'fde' || S.tool === 'consulting') void loadAnalyses(S.tool)
      render()
      if (S.scope === 'intel') return ensureIntelTab(S.tab.intel)
    }).catch(function (error) {
      S.error = t('error.load', { message: error instanceof Error ? error.message : String(error) })
      S.loading = false
      render()
    })
  }

  function loadItems (silent) {
    return apiGet('items', {
      scope: S.scope,
      search: S.itemQuery,
      sourceId: S.itemSource,
      limit: 200
    }).then(function (data) {
      S.items = data
      if (!silent) render()
    }).catch(function (error) {
      S.items = null
      reportError(error)
      if (!silent) render()
    })
  }

  // 卡片分组折叠状态（本机记忆），按分区键存。
  var GROUP_COLLAPSED: Record<string, boolean> = (function () {
    try { return JSON.parse(window.localStorage.getItem('insight.groups.collapsed') || '{}') } catch (error) { return {} }
  })()
  function toggleGroup (key) {
    GROUP_COLLAPSED[key] = !GROUP_COLLAPSED[key]
    try { window.localStorage.setItem('insight.groups.collapsed', JSON.stringify(GROUP_COLLAPSED)) } catch (error) { /* 隐私模式禁用存储时只影响记忆，不影响折叠本身。 */ }
    render()
  }

  // 分区卡片渲染：每组一个可折叠标题，空组不渲染；组内顺序保持稳定。
  function renderCardGroups (groups) {
    return h('div', { class: 'card-groups' }, groups.filter(function (group) { return group.cards && group.cards.length }).map(function (group) {
      var collapsed = !!GROUP_COLLAPSED[group.key]
      return h('section', { class: 'card-group' },
        h('button', { class: 'group-head', onclick: function () { toggleGroup(group.key) } },
          h('span', { class: 'group-caret' }, collapsed ? '▸' : '▾'),
          h('span', { class: 'group-title' }, group.title),
          h('span', { class: 'group-count' }, String(group.cards.length)),
          h('span', { class: 'muted', style: 'margin-left:2px' }, group.desc)),
        collapsed ? null : h('div', { class: 'feature-grid' }, group.cards.map(function (tool) {
          return h('article', { class: 'feature-card', key: tool.id },
            h('div', { class: 'tagline' }, tool.tag),
            h('h3', null, tool.title),
            h('p', null, tool.desc),
            h('div', { class: 'actions' },
              h('button', { class: 'btn primary', onclick: function () { openTool(tool.id) } }, t('home.open'))))
        })))
    }))
  }

  /** 首页与设置目录共用的工具卡片分组：分组标题、说明与卡片一一对应。 */
  function insightToolGroups () {
    var bigdataOff = !!S.corpusStatus && !S.corpusStatus.enabled
    return [
      { key: 'content', title: t('group.content'), desc: t('group.contentDesc'), cards: [
        { tag: 'HOTSPOT', title: t('nav.hotspot'), desc: t('hotspot.desc'), id: 'hotspot' },
        { tag: 'TREND', title: t('nav.trend'), desc: t('trend.desc'), id: 'trend' },
        { tag: 'INTEL', title: t('nav.intel'), desc: t('intel.desc'), id: 'intel' }
      ] },
      { key: 'enterprise', title: t('group.enterprise'), desc: t('group.enterpriseDesc'), cards: [
        { tag: 'AI-FDE', title: t('nav.fde'), desc: t('fde.cardDesc'), id: 'fde' },
        { tag: 'CONSULT', title: t('nav.consulting'), desc: t('consulting.cardDesc'), id: 'consulting' },
        { tag: 'P2P', title: t('nav.prospect'), desc: t('prospect.desc'), id: 'prospect' }
      ] },
      { key: 'asset', title: t('group.asset'), desc: t('group.assetDesc'), cards: [
        { tag: 'ASSET', title: t('nav.assetResearch'), desc: t('asset.researchDesc'), id: 'asset-research' },
        { tag: 'PORTFOLIO', title: t('nav.portfolio'), desc: t('asset.portfolioDesc'), id: 'portfolio' },
        { tag: 'CREDIT', title: t('nav.credit'), desc: t('asset.creditDesc'), id: 'credit' },
        { tag: 'MODEL', title: t('nav.creditModel'), desc: t('asset.modelDesc'), id: 'credit-model' },
        { tag: 'RWA', title: t('nav.rwa'), desc: t('asset.rwaDesc'), id: 'rwa' }
      ] },
      { key: 'data', title: t('group.data'), desc: t('group.dataDesc'), cards: [
        { tag: 'BIG DATA', title: t('nav.bigdata'), desc: t('bigdata.desc') + (bigdataOff ? t('bigdata.offHint') : ''), id: 'bigdata' }
      ] }
    ]
  }

  function homePage () {
    if (S.loading) return h('div', { class: 'page' }, h('div', { class: 'panel' }, t('common.loading')))
    return h('div', { class: 'page' },
      hero(t('title'), t('subtitle'), [], null),
      S.error ? h('div', { class: 'notice error' }, S.error) : null,
      renderCardGroups(insightToolGroups()))
  }

  function render () {
    document.title = IS_DAILY ? t('nav.daily') : t('title')
    clear(app)
    app.appendChild(header())
    if (S.view === 'home') app.appendChild(homePage())
    else if (S.tool === 'settings') app.appendChild(insightSettingsPage())
    else if (dailyViews && DAILY_TOOLS.indexOf(S.tool) >= 0) app.appendChild(IS_DAILY && S.dailySettings ? dailySettingsPage() : dailyViews.page())
    else if ((S.tool === 'fde' || S.tool === 'consulting') && analysisViews) app.appendChild(S.tool === 'fde' ? analysisViews.fdePage() : analysisViews.consultingPage())
    else if (assetViews && ASSET_TOOLS.indexOf(S.tool) >= 0) app.appendChild(assetViews.page())
    else app.appendChild(page())
  }

  function page () {
    if (S.loading) return h('div', { class: 'page' }, h('div', { class: 'panel' }, t('common.loading')))
    if (!S.state) return h('div', { class: 'page' }, h('div', { class: 'panel' }, S.error || t('common.error')))
    var content: any[] = []
    if (S.error) content.push(h('div', { class: 'notice error' }, S.error))
    var tabs = (TABS as Record<string, string[][]>)[S.scope]
    content.push(h('div', { class: 'tabs' }, tabs.map(function (tab) {
      return h('button', {
        class: 'tab ' + (S.tab[S.scope] === tab[0] ? 'active' : ''),
        onclick: function () { openTab(tab[0]) }
      }, t(tab[1]))
    })))
    content.push(tabContent())
    return h('div', { class: 'page' }, heroForScope(), content)
  }

  function openTab (tab) {
    S.tab[S.scope] = tab
    if (S.scope === 'intel') {
      render()
      void ensureIntelTab(tab)
      return
    }
    if (tab === 'items' && !S.items) {
      loadItems(false)
      return
    }
    render()
  }

  function heroForScope () {
    if (S.scope === 'prospect') {
      var pstate = S.prospect.state || {}
      var stats = pstate.stats || {}
      var bd = pstate.bigdata || {}
      return hero(t('prospect.title'), t('prospect.desc'), [
        (stats.total || 0) + ' ' + t('prospect.poolCount'),
        (stats.hot || 0) + ' ' + t('prospect.hotCount'),
        bd.enabled ? (bd.allowed ? t('prospect.dutyReady') : t('prospect.dutyPending')) : t('prospect.dutyOff')
      ], [
        h('button', { class: 'btn primary', onclick: function () { S.tab.prospect = 'mine'; render() } }, t('prospect.tabMine')),
        h('button', { class: 'btn', onclick: function () { S.tab.prospect = 'pool'; render() } }, t('prospect.tabPool')),
        h('button', { class: 'btn ghost', onclick: function () { openTool('bigdata') } }, t('prospect.openBigdata'))
      ])
    }
    if (S.scope === 'intel') {
      var status = S.intelStatus || {}
      var intelPills = [
        (status.contents || 0) + ' ' + t('board.contents'),
        (status.creators || 0) + ' ' + t('intel.creatorCount'),
        (status.activeSources || 0) + ' ' + t('board.activeSources')
      ]
      if (status.lastRunAt) intelPills.push(t('intel.lastCollected', { time: formatTime(status.lastRunAt) }))
      intelPills.push(t('intel.localContents', { count: status.localContents || 0 }))
      if (status.sharedContents) intelPills.push(t('intel.sharedContents', { count: status.sharedContents }))
      var sharedReady = !!(S.corpusStatus && S.corpusStatus.enabled)
      return hero(t('intel.title'), t('intel.desc'), intelPills, [
        h('button', { class: 'btn primary', onclick: goIntelCollect }, t('intel.goCollect')),
        sharedReady ? h('button', { class: 'btn', disabled: S.busy, onclick: function () { void syncIntelCorpus() } }, t('intel.syncShared')) : null,
        h('button', { class: 'btn ghost', disabled: S.busy, onclick: function () {
          S.intel.feed = null; S.intel.digest = null; S.intel.creators = null
          void loadState(true)
        } }, t('common.refresh'))
      ])
    }
    if (S.scope === 'bigdata') {
      var bd = S.state || {}
      var contribution = bd.contribution || {}
      var disk = bd.disk || {}
      return hero(t('bigdata.title'), t('bigdata.desc'), [
        contribution.joined ? t('bigdata.joined') : t('bigdata.notJoined'),
        (contribution.shards_verified || 0) + ' ' + t('bigdata.verifiedShards'),
        bdFormatBytes(disk.used || 0) + ' / ' + bdFormatBytes(disk.limit || 0)
      ], null)
    }
    var isHotspot = S.scope === 'hotspot'
    var counts = S.state.counts || {}
    var pills = [
      (isHotspot ? counts.contents : counts.products) + ' ' + (isHotspot ? t('board.contents') : t('board.products')),
      counts.activeSources + ' ' + t('board.activeSources'),
      t('subtitle')
    ]
    var actions = [
      h('button', { class: 'btn primary', disabled: S.busy, onclick: collectNow }, S.busy ? t('common.loading') : t('common.collect')),
      h('button', { class: 'btn', disabled: S.busy, onclick: openImport }, t('items.import')),
      h('button', { class: 'btn ghost', disabled: S.busy, onclick: openImportUrl }, t('items.importUrl')),
      h('button', { class: 'btn ghost', onclick: function () { openTool('bigdata') } }, t('corpus.open'))
    ]
    return hero(isHotspot ? t('hotspot.title') : t('trend.title'), isHotspot ? t('hotspot.desc') : t('trend.desc'), pills, actions)
  }

  function tabContent () {
    if (S.scope === 'prospect') return prospectTab()
    if (S.scope === 'intel') return intelTab()
    if (S.scope === 'bigdata') return bigdataTab()
    var tab = S.tab[S.scope]
    if (tab === 'board') return boardTab()
    if (tab === 'list' && S.scope === 'hotspot') return hotspotListTab()
    if (tab === 'elements' && S.scope === 'trend') return elementsTab()
    if (tab === 'colors' && S.scope === 'trend') return colorsTab()
    if (tab === 'commercial' && S.scope === 'trend') return commercialTab()
    if (tab === 'quadrant' && S.scope === 'trend') return quadrantTab()
    if (tab === 'sources') return sourcesTab()
    if (tab === 'subscriptions') return subscriptionsTab()
    if (tab === 'runs') return runsTab()
    if (tab === 'items') return itemsTab()
    if (tab === 'report') return reportTab()
    return h('div', { class: 'panel' }, t('common.none'))
  }

  function boardTab () {
    var analysis = S.state.analysis || {}
    return S.scope === 'hotspot' ? hotspotBoard(analysis) : trendBoard(analysis)
  }

  function hotspotBoard (analysis) {
    var hotspots = analysis.hotspots || []
    if (!analysis.contents) {
      return h('div', { class: 'panel' },
        h('div', { class: 'empty-state' },
          h('h3', null, t('board.emptyHotspot')),
          h('div', { class: 'toolbar', style: 'justify-content:center;margin-top:16px' },
            h('button', { class: 'btn primary', onclick: function () { openSourceForm(null) } }, t('sources.add')),
            h('button', { class: 'btn', onclick: openImport }, t('items.import')))))
    }
    var stages = (analysis.stageDistribution || []).filter(function (row) { return row.count > 0 })
    var platforms = analysis.platformDistribution || []
    return h('div', null,
      h('div', { class: 'stat-grid' },
        statCard(t('board.contents'), analysis.contents, t('board.window', { days: analysis.days })),
        statCard(t('board.new24h'), analysis.newContent24h),
        statCard(t('board.hotspots'), hotspots.length),
        statCard(t('board.activeSources'), S.state.counts.activeSources)),
      h('div', { class: 'panel' },
        h('h3', null, t('board.stageDist')),
        barList(stages, function (row) { return row.stage }, function (row) { return row.count })),
      h('div', { class: 'panel' },
        h('h3', null, t('board.platformDist')),
        barList(platforms, function (row) { return row.platform }, function (row) { return row.count })),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topHotspots')),
        table([
          { title: t('modal.stage'), render: function (row) { return badge(row.stage, stageTone(row.stage)) } },
          { title: t('sources.name'), render: function (row) { return h('span', { class: 'cell-strong' }, row.name) } },
          { title: t('modal.score'), key: 'hotScore' },
          { title: t('modal.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } },
          { title: t('modal.platforms'), render: function (row) { return row.platforms.map(platformLabel).join('、') } },
          { title: t('board.contents'), key: 'contentCount' },
          { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openHotspot(row.name) } }, t('report.open')) } }
        ], hotspots.slice(0, 8), t('common.none'))))
  }

  function trendBoard (analysis) {
    var elements = analysis.elements || []
    var colors = analysis.colors || []
    var bands = (analysis.priceBands || []).filter(function (row) { return row.count > 0 })
    if (!analysis.products) {
      return h('div', { class: 'panel' },
        h('div', { class: 'empty-state' },
          h('h3', null, t('board.emptyTrend')),
          h('div', { class: 'toolbar', style: 'justify-content:center;margin-top:16px' },
            h('button', { class: 'btn primary', onclick: function () { openSourceForm(null) } }, t('sources.add')),
            h('button', { class: 'btn', onclick: openImport }, t('items.import')))))
    }
    return h('div', null,
      h('div', { class: 'stat-grid' },
        statCard(t('board.products'), analysis.products, t('board.window', { days: analysis.days })),
        statCard(t('board.avgPrice'), analysis.avgPrice || t('common.none')),
        statCard(t('board.elements'), elements.length),
        statCard(t('board.topColors'), colors.length)),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topElements')),
        barList(elements.slice(0, 10), function (row) { return row.tag }, function (row) { return row.count })),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topColors')),
        colorGrid(colors.slice(0, 8))),
      h('div', { class: 'panel' },
        h('h3', null, t('board.priceBands')),
        priceTable(bands)),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topProducts')),
        productTable((analysis.topProducts || []).slice(0, 10))))
  }

  function colorGrid (colors) {
    if (!colors.length) return h('div', { class: 'muted' }, t('colors.empty'))
    return h('div', { class: 'color-grid' }, colors.map(function (row) {
      return h('div', { class: 'color-card' },
        h('div', { class: 'color-chip', style: 'background:' + row.hex }),
        h('div', { class: 'color-meta' },
          h('strong', null, row.hex),
          row.count + ' · ' + row.share + '% · ' + Math.round(row.growthRate * 100) + '%'))
    }))
  }

  function priceTable (bands) {
    return table([
      { title: t('commercial.band'), key: 'band' },
      { title: t('commercial.count'), key: 'count' },
      { title: t('commercial.share'), render: function (row) { return row.share + '%' } },
      { title: t('commercial.avgPrice'), key: 'avgPrice' },
      { title: t('commercial.avgSales'), key: 'avgSales' },
      { title: t('commercial.newRatio'), render: function (row) { return row.newRatio + '%' } },
      { title: t('commercial.hotScore'), key: 'hotScore' }
    ], bands, t('common.none'))
  }

  function productTable (products) {
    return table([
      { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
      { title: t('items.author'), key: 'shop' },
      { title: t('commercial.price'), render: function (row) { return row.price === null ? t('common.none') : row.price } },
      { title: t('commercial.sales'), render: function (row) { return row.sales === null ? t('common.none') : row.sales } },
      { title: t('commercial.reviews'), render: function (row) { return row.reviews === null ? t('common.none') : row.reviews } },
      { title: t('elements.tag'), render: function (row) { return row.elementTags.join('、') } }
    ], products, t('common.none'))
  }

  function hotspotListTab () {
    var hotspots = (S.state.analysis && S.state.analysis.hotspots) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.list')),
      table([
        { title: t('sources.name'), render: function (row) { return h('span', { class: 'cell-strong' }, row.name) } },
        { title: t('modal.stage'), render: function (row) { return badge(row.stage, stageTone(row.stage)) } },
        { title: t('modal.score'), key: 'hotScore' },
        { title: t('modal.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } },
        { title: t('modal.platforms'), render: function (row) { return row.platforms.map(platformLabel).join('、') } },
        { title: t('board.contents'), key: 'contentCount' },
        { title: t('modal.keywords'), render: function (row) { return row.keywords.join('、') } },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openHotspot(row.name) } }, t('report.open')) } }
      ], hotspots, t('board.emptyHotspot')))
  }

  function openHotspot (name) {
    apiGet('hotspot', { name: name, days: S.days.hotspot }).then(function (hotspot) {
      var body = h('div', null,
        h('div', { class: 'stat-grid' },
          statCard(t('modal.score'), hotspot.hotScore),
          statCard(t('modal.stage'), hotspot.stage),
          statCard(t('modal.growth'), Math.round(hotspot.growthRate * 100) + '%'),
          statCard(t('modal.platforms'), hotspot.platforms.map(platformLabel).join('、'))),
        h('div', { class: 'panel' },
          h('h3', null, t('modal.keywords')),
          h('div', null, hotspot.keywords.map(function (keyword) { return h('span', { class: 'pill', style: 'margin:0 6px 6px 0;display:inline-block' }, keyword) }))),
        h('div', { class: 'panel' },
          h('h3', null, t('modal.members')),
          table([
            { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
            { title: t('items.author'), key: 'author' },
            { title: t('items.platform'), render: function (row) { return platformLabel(row.platform) } },
            { title: t('items.metrics'), render: function (row) { return row.likes + ' / ' + row.comments + ' / ' + row.shares + ' / ' + row.views } },
            { title: t('items.time'), render: function (row) { return formatTime(row.publishedAt) } }
          ], hotspot.members, t('common.none'))))
      showModal(t('modal.hotspot') + ' · ' + hotspot.name, body, [], true)
    }).catch(reportError)
  }

  function elementsTab () {
    var elements = (S.state.analysis && S.state.analysis.elements) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.elements')),
      barList(elements.slice(0, 20), function (row) { return row.tag }, function (row) { return row.count }),
      h('div', { style: 'height:14px' }),
      table([
        { title: t('elements.tag'), render: function (row) { return h('span', { class: 'cell-strong' }, row.tag) } },
        { title: t('elements.count'), key: 'count' },
        { title: t('elements.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } }
      ], elements, t('elements.empty')))
  }

  function colorsTab () {
    var colors = (S.state.analysis && S.state.analysis.colors) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.colors')),
      colorGrid(colors),
      h('div', { style: 'height:14px' }),
      table([
        { title: t('colors.hex'), render: function (row) { return h('span', { class: 'cell-strong' }, row.hex) } },
        { title: t('elements.count'), key: 'count' },
        { title: t('colors.share'), render: function (row) { return row.share + '%' } },
        { title: t('colors.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } }
      ], colors, t('colors.empty')))
  }

  function commercialTab () {
    var analysis = S.state.analysis || {}
    var bands = (analysis.priceBands || []).filter(function (row) { return row.count > 0 })
    return h('div', null,
      h('div', { class: 'panel' }, h('h3', null, t('commercial.band')), priceTable(bands)),
      h('div', { class: 'panel' }, h('h3', null, t('commercial.topProducts')), productTable((analysis.topProducts || []).slice(0, 10))))
  }

  function quadrantTab () {
    var points = (S.state.analysis && S.state.analysis.quadrant) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.quadrant')),
      h('div', { class: 'notice' }, t('quadrant.hint')),
      points.length ? quadrantSvg(points) : h('div', { class: 'muted' }, t('quadrant.empty')))
  }

  function quadrantSvg (points) {
    var width = 680
    var height = 360
    var pad = 52
    var maxX = Math.max.apply(null, points.map(function (point) { return point.interaction }).concat([1]))
    var maxY = Math.max.apply(null, points.map(function (point) { return point.commercial }).concat([1]))
    var svg = svgEl('svg', { class: 'quad-svg', viewBox: '0 0 ' + width + ' ' + height, role: 'img' })
    svg.appendChild(svgEl('line', { x1: pad, y1: height - pad, x2: width - pad, y2: height - pad, stroke: '#2a3f3a', 'stroke-width': 1 }))
    svg.appendChild(svgEl('line', { x1: pad, y1: height - pad, x2: pad, y2: pad, stroke: '#2a3f3a', 'stroke-width': 1 }))
    svg.appendChild(svgEl('line', { x1: width / 2, y1: pad, x2: width / 2, y2: height - pad, stroke: '#1a2724', 'stroke-dasharray': '4 5' }))
    svg.appendChild(svgEl('line', { x1: pad, y1: height / 2, x2: width - pad, y2: height / 2, stroke: '#1a2724', 'stroke-dasharray': '4 5' }))
    svg.appendChild(svgEl('text', { x: width - pad, y: height - pad + 22, class: 'quad-label', 'text-anchor': 'end' }, t('quadrant.x')))
    svg.appendChild(svgEl('text', { x: pad - 30, y: pad - 14, class: 'quad-label' }, t('quadrant.y')))
    points.forEach(function (point) {
      var x = pad + (point.interaction / maxX) * (width - pad * 2)
      var y = height - pad - (point.commercial / maxY) * (height - pad * 2)
      var circle = svgEl('circle', { cx: x, cy: y, r: 5, class: 'quad-point' })
      circle.appendChild(svgEl('title', {}, point.concept + ' · 内容 ' + point.interaction + ' / 商业 ' + point.commercial))
      svg.appendChild(circle)
      svg.appendChild(svgEl('text', { x: x + 7, y: y + 3, class: 'quad-text' }, point.concept.slice(0, 10)))
    })
    return h('div', { class: 'quad-wrap' }, svg)
  }

  function options (items: any, selected: any, labelOf?: any, valueOf?: any) {
    return items.map(function (item) {
      var value = valueOf ? valueOf(item) : item
      var label = labelOf ? labelOf(item) : item
      return h('option', { value: value, selected: String(selected) === String(value) }, label)
    })
  }

  function latestRunBySource () {
    var map = {}
    ;(S.state.runs || []).forEach(function (run) {
      if (run.sourceId > 0 && !(map as any)[run.sourceId]) (map as any)[run.sourceId] = run
    })
    return map
  }

  function sourcesTab () {
    var sources = S.state.sources || []
    var lastRuns = latestRunBySource()
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('sources.title')),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openSourceForm(null) } }, t('sources.add'))),
      table([
        { title: t('sources.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), statusBadge(row.status)) } },
        { title: t('sources.kind'), render: function (row) { return kindLabel(row.kind) + ' · ' + purposeLabel(row.purpose) } },
        { title: t('sources.platform'), render: function (row) { return platformLabel(row.platform) + ' · ' + pageObjectLabel(row.pageObject) } },
        { title: t('sources.keyword') + ' / URL', render: function (row) { return h('div', { class: 'cell-wrap' }, row.keyword || t('common.none'), h('div', { class: 'muted' }, row.urlTemplate || row.siteUrl || t('sources.noUrl'))) } },
        { title: t('sources.lastRun'), render: function (row) {
          var run = (lastRuns as Record<string, any>)[row.id]
          if (!run) return t('common.none')
          return h('div', null, runBadge(run.status), h('div', { class: 'muted' }, formatTime(run.startedAt) + ' · +' + run.inserted))
        } },
        { title: t('common.actions'), class: 'actions-cell', render: function (row) {
          return [
            h('button', { class: 'btn small', disabled: S.busy, onclick: function () { collectSource(row.id) } }, t('common.collect')),
            h('button', { class: 'btn small', onclick: function () { openSourceForm(row) } }, t('common.edit')),
            h('button', { class: 'btn small', onclick: function () { toggleSource(row) } }, row.status === 'active' ? t('common.paused') : t('common.enabled')),
            h('button', { class: 'btn small danger', onclick: function () { removeSource(row) } }, t('common.delete'))
          ]
        } }
      ], sources, t('sources.empty')))
  }

  function toggleSource (row) {
    var payload = Object.assign({}, row, { status: row.status === 'active' ? 'paused' : 'active' })
    api('source/save', payload).then(function () {
      toast(t('msg.updated'), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  function removeSource (row) {
    if (!window.confirm(t('sources.deleteConfirm', { name: row.name }))) return
    api('source/remove', { scope: S.scope, id: row.id }).then(function () {
      toast(t('msg.deleted'), 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError)
  }

  function collectSource (sourceId) {
    if (S.busy) return
    S.busy = true
    render()
    toast(t('msg.collectStarted'))
    api('collect', { scope: S.scope, sourceId: sourceId }).then(function (result) {
      toast(t('msg.collectDone', { inserted: result.inserted, failed: result.failed }), result.failed ? 'error' : 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function defaultKind (scope) {
    return scope === 'hotspot' ? 'platformSearch' : 'ecomList'
  }

  function defaultPurpose (kind, scope) {
    if (kind === 'ecomList' || kind === 'shopPage') return 'trend-element'
    if (kind === 'customSite') return scope === 'trend' ? 'trend-element' : 'hotspot'
    return 'hotspot'
  }

  function defaultPlatform (kind) {
    if (kind === 'customSite') return 'custom'
    if (kind === 'ecomList' || kind === 'shopPage') return 'taobao'
    return 'xiaohongshu'
  }

  function defaultPageObject (kind) {
    return kind === 'topic' ? 'topic' : kind === 'creator' ? 'creator' : kind === 'ecomList' ? 'list' : kind === 'shopPage' ? 'shop' : kind === 'customSite' ? 'custom' : 'search'
  }

  function platformOptions (kind) {
    var meta = S.state.meta
    if (kind === 'customSite') return [{ key: 'custom', label: platformLabel('custom') }]
    if (kind === 'ecomList' || kind === 'shopPage') {
      return meta.ecomPlatforms.map(function (key) { return { key: key, label: platformLabel(key) } })
    }
    return meta.socialPlatforms.map(function (key) { return { key: key, label: platformLabel(key) } })
  }

  function openSourceForm (existing) {
    var kind = existing ? existing.kind : defaultKind(S.scope)
    var draft: any = {
      id: existing ? existing.id : 0,
      scope: S.scope,
      name: existing ? existing.name : '',
      kind: kind,
      purpose: existing ? existing.purpose : defaultPurpose(kind, S.scope),
      platform: existing ? existing.platform : defaultPlatform(kind),
      keyword: existing ? existing.keyword : '',
      urlTemplate: existing ? existing.urlTemplate : '',
      siteUrl: existing ? existing.siteUrl : '',
      pageObject: existing ? existing.pageObject : defaultPageObject(kind),
      loginRequired: existing ? existing.loginRequired : false,
      note: existing ? existing.note : '',
      status: existing ? existing.status : 'active'
    }
    var container = h('div', { class: 'form-grid' })
    var modal: { close: () => void } | null = null
    function sync () {
      ;['name', 'keyword', 'urlTemplate', 'siteUrl', 'note'].forEach(function (key) {
        var input: any = document.getElementById('src-' + key)
        if (input) draft[key] = input.value
      })
    }
    function build () {
      sync()
      clear(container)
      var purposeList = (S.state.meta.purposes || []).filter(function (item) {
        return S.scope === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
      })
      var platforms = platformOptions(draft.kind)
      var pageObjects = S.state.meta.pageObjects || []
      append(container, [
        h('div', { class: 'field' }, h('label', null, t('sources.name')), h('input', { id: 'src-name', value: draft.name, placeholder: t('sources.name') })),
        h('div', { class: 'field' }, h('label', null, t('sources.kind')), h('select', { id: 'src-kind', onchange: function (event) {
          draft.kind = event.target.value
          draft.purpose = defaultPurpose(draft.kind, S.scope)
          draft.platform = defaultPlatform(draft.kind)
          draft.pageObject = defaultPageObject(draft.kind)
          build()
        } }, options((S.state.kinds || []).map(function (item) { return item.key }), draft.kind, kindLabel))),
        h('div', { class: 'field' }, h('label', null, t('sources.purpose')), h('select', { id: 'src-purpose' },
          options(purposeList, draft.purpose, function (item) { return item.label }, function (item) { return item.key }))),
        h('div', { class: 'field' }, h('label', null, t('sources.platform')), h('select', { id: 'src-platform' },
          options(platforms, draft.platform, function (item) { return item.label }, function (item) { return item.key }))),
        h('div', { class: 'field' }, h('label', null, t('sources.keyword')), h('input', { id: 'src-keyword', value: draft.keyword, placeholder: '护肤' })),
        h('div', { class: 'field' }, h('label', null, t('sources.urlTemplate')), h('input', { id: 'src-urlTemplate', value: draft.urlTemplate, placeholder: 'https://example.com/search?q={keyword}' })),
        h('div', { class: 'field' }, h('label', null, t('sources.siteUrl')), h('input', { id: 'src-siteUrl', value: draft.siteUrl, placeholder: 'https://example.com/list' })),
        h('div', { class: 'field' }, h('label', null, t('sources.pageObject')), h('select', { id: 'src-pageObject' },
          options(pageObjects, draft.pageObject, pageObjectLabel))),
        h('div', { class: 'field' }, h('label', null, t('sources.status')), h('select', { id: 'src-status' },
          options(['active', 'paused'], draft.status, function (key) { return key === 'active' ? t('common.enabled') : t('common.paused') }))),
        h('div', { class: 'field' }, h('label', null, t('sources.loginRequired')),
          h('div', { class: 'check' }, h('input', { id: 'src-loginRequired', type: 'checkbox', checked: draft.loginRequired }))),
        h('div', { class: 'field full' }, h('label', null, t('sources.note')), h('textarea', { id: 'src-note' }, draft.note)),
        h('div', { class: 'field full' }, h('div', { class: 'hint' }, t('sources.empty')))
      ])
    }
    build()
    var actions = [
      { label: t('common.cancel') },
      { label: t('common.save'), kind: 'primary', onClick: function (close) {
        sync()
        var payload = {
          id: draft.id,
          scope: S.scope,
          name: (document.getElementById('src-name') as any).value,
          kind: (document.getElementById('src-kind') as any).value,
          purpose: (document.getElementById('src-purpose') as any).value,
          platform: (document.getElementById('src-platform') as any).value,
          keyword: (document.getElementById('src-keyword') as any).value,
          urlTemplate: (document.getElementById('src-urlTemplate') as any).value,
          siteUrl: (document.getElementById('src-siteUrl') as any).value,
          pageObject: (document.getElementById('src-pageObject') as any).value,
          loginRequired: (document.getElementById('src-loginRequired') as any).checked,
          status: (document.getElementById('src-status') as any).value,
          note: (document.getElementById('src-note') as any).value
        }
        api('source/save', payload).then(function () {
          toast(existing ? t('msg.updated') : t('msg.created'), 'ok')
          close()
          return loadState(true)
        }).catch(reportError)
      } }
    ]
    modal = showModal(existing ? t('common.edit') : t('sources.add'), container, actions)
    return modal
  }

  function subscriptionsTab () {
    var subscriptions = S.state.subscriptions || []
    var sourceNames = {}
    ;(S.state.sources || []).forEach(function (source) { (sourceNames as any)[source.id] = source.name })
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('subscriptions.title')),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openSubscriptionForm(null) } }, t('subscriptions.add'))),
      table([
        { title: t('subscriptions.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), statusBadge(row.status)) } },
        { title: t('subscriptions.purpose'), render: function (row) { return purposeLabel(row.purpose) } },
        { title: t('subscriptions.sources'), render: function (row) { return row.sourceIds.map(function (id) { return (sourceNames as any)[id] || ('#' + id) }).join('、') } },
        { title: t('subscriptions.frequency'), render: function (row) { var list = S.state.meta.frequencies || []; var found = list.filter(function (item) { return item.key === row.frequency })[0]; return found ? found.label : row.frequency } },
        { title: t('subscriptions.lastRun'), render: function (row) { return formatTime(row.lastRunAt) } },
        { title: t('subscriptions.nextRun'), render: function (row) { return nextRunLabel(row) } },
        { title: t('common.actions'), class: 'actions-cell', render: function (row) {
          return [
            h('button', { class: 'btn small', disabled: S.busy, onclick: function () { collectSubscription(row.id) } }, t('common.collect')),
            h('button', { class: 'btn small', onclick: function () { toggleSubscription(row) } }, row.status === 'active' ? t('common.paused') : t('common.enabled')),
            h('button', { class: 'btn small', onclick: function () { openSubscriptionForm(row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { removeSubscription(row) } }, t('common.delete'))
          ]
        } }
      ], subscriptions, t('subscriptions.empty')))
  }

  function collectSubscription (id) {
    if (S.busy) return
    S.busy = true
    render()
    toast(t('msg.collectStarted'))
    api('collect', { scope: S.scope, subscriptionId: id }).then(function (result) {
      toast(t('msg.collectDone', { inserted: result.inserted, failed: result.failed }), result.failed ? 'error' : 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function nextRunLabel (row) {
    if (row.frequency === 'manual' || row.status !== 'active') return t('common.none')
    var last = Date.parse(row.lastRunAt || '')
    if (!Number.isFinite(last)) return t('subscriptions.pending')
    var interval = row.frequency === 'daily' ? 86_400_000 : 7 * 86_400_000
    var next = last + interval
    return next <= Date.now() ? t('subscriptions.pending') : formatTime(new Date(next).toISOString())
  }

  function toggleSubscription (row) {
    api('subscription/toggle', { scope: S.scope, id: row.id, enabled: row.status !== 'active' }).then(function () {
      toast(t('msg.updated'), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  function removeSubscription (row) {
    if (!window.confirm(t('subscriptions.deleteConfirm', { name: row.name }))) return
    api('subscription/remove', { scope: S.scope, id: row.id }).then(function () {
      toast(t('msg.deleted'), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  function openSubscriptionForm (existing) {
    var sources = S.state.sources || []
    var purposeList = (S.state.meta.purposes || []).filter(function (item) {
      return S.scope === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
    })
    var initialPurpose = existing ? existing.purpose : (purposeList[0] && purposeList[0].key)
    var selected = existing
      ? existing.sourceIds.slice()
      : sources.filter(function (source) { return source.purpose === initialPurpose || source.kind === 'customSite' }).map(function (source) { return source.id })
    var body = h('div', { class: 'form-grid' },
      h('div', { class: 'field' }, h('label', null, t('subscriptions.name')),
        h('input', { id: 'sub-name', value: existing ? existing.name : '', placeholder: t('subscriptions.name') })),
      h('div', { class: 'field' }, h('label', null, t('subscriptions.purpose')),
        h('select', { id: 'sub-purpose' }, options(purposeList, existing ? existing.purpose : purposeList[0] && purposeList[0].key, function (item) { return item.label }, function (item) { return item.key }))),
      h('div', { class: 'field' }, h('label', null, t('subscriptions.frequency')),
        h('select', { id: 'sub-frequency' }, options((S.state.meta.frequencies || []).map(function (item) { return item.key }), existing ? existing.frequency : 'manual', function (key) {
          var found = (S.state.meta.frequencies || []).filter(function (item) { return item.key === key })[0]
          return found ? found.label : key
        }))),
      h('div', { class: 'field' }, h('label', null, t('sources.status')),
        h('select', { id: 'sub-status' }, options(['active', 'paused'], existing ? existing.status : 'active', function (key) { return key === 'active' ? t('common.enabled') : t('common.paused') }))),
      h('div', { class: 'field full' }, h('label', null, t('subscriptions.sources')),
        sources.length ? h('div', { class: 'check-list' }, sources.map(function (source) {
          var checked = selected.indexOf(source.id) >= 0
          return h('label', null,
            h('input', { type: 'checkbox', value: String(source.id), checked: checked, onchange: function (event) {
              if (event.target.checked) { if (selected.indexOf(source.id) < 0) selected.push(source.id) } else { selected = selected.filter(function (id) { return id !== source.id }) }
            } }),
            source.name + ' · ' + kindLabel(source.kind) + ' · ' + purposeLabel(source.purpose))
        })) : h('div', { class: 'notice warn' }, t('sources.empty'))))
    var actions = [
      { label: t('common.cancel') },
      { label: t('common.save'), kind: 'primary', onClick: function (close) {
        api('subscription/save', {
          id: existing ? existing.id : 0,
          scope: S.scope,
          name: (document.getElementById('sub-name') as any).value,
          purpose: (document.getElementById('sub-purpose') as any).value,
          frequency: (document.getElementById('sub-frequency') as any).value,
          status: (document.getElementById('sub-status') as any).value,
          sourceIds: selected
        }).then(function () {
          toast(existing ? t('msg.updated') : t('msg.created'), 'ok')
          close()
          return loadState(true)
        }).catch(reportError)
      } }
    ]
    showModal(existing ? t('common.edit') : t('subscriptions.add'), body, actions)
  }

  function runsTab () {
    var runs = S.state.runs || []
    var sourceNames = {}
    ;(S.state.sources || []).forEach(function (source) { (sourceNames as any)[source.id] = source.name })
    return h('div', { class: 'panel' },
      h('h3', null, t('runs.title')),
      table([
        { title: t('runs.time'), render: function (row) { return formatTime(row.startedAt) } },
        { title: t('runs.source'), render: function (row) { return row.sourceId > 0 ? ((sourceNames as any)[row.sourceId] || ('#' + row.sourceId)) : t('items.import') } },
        { title: t('runs.mode'), render: function (row) { return modeLabel(row.mode) } },
        { title: t('runs.status'), render: function (row) { return runBadge(row.status) } },
        { title: t('runs.items'), key: 'itemCount' },
        { title: t('runs.inserted'), key: 'inserted' },
        { title: t('runs.skipped'), key: 'skipped' },
        { title: t('runs.error'), render: function (row) { return row.error ? h('div', { class: 'excerpt' }, row.error) : t('common.none') } }
      ], runs, t('runs.empty')))
  }

  function itemsTab () {
    var sources = S.state.sources || []
    var data = S.items
    var rows = data && data.items ? data.items : []
    var toolbar = h('div', { class: 'toolbar' },
      h('input', {
        id: 'items-search',
        value: S.itemQuery,
        placeholder: t('items.searchPlaceholder'),
        style: 'min-width:260px;flex:1;border:1px solid var(--in-border);background:var(--in-field);border-radius:10px;padding:7px 10px',
        onkeydown: function (event) { if (event.key === 'Enter') applyItemFilters() }
      }),
      h('select', {
        id: 'items-source',
        style: 'border:1px solid var(--in-border);background:var(--in-field);border-radius:10px;padding:7px 10px',
        onchange: function (event) { S.itemSource = event.target.value; loadItems(false) }
      }, h('option', { value: '' }, t('common.all')), sources.map(function (source) {
        return h('option', { value: String(source.id), selected: String(S.itemSource) === String(source.id) }, source.name)
      })),
      h('button', { class: 'btn', onclick: applyItemFilters }, t('common.search')),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: openImport }, t('items.import')),
      h('button', { class: 'btn', onclick: openImportUrl }, t('items.importUrl')),
      h('a', { class: 'btn', href: '/api/intelligent-work/export?scope=' + S.scope + '&format=csv', target: '_blank', rel: 'noreferrer' }, t('items.exportCsv')),
      h('a', { class: 'btn', href: '/api/intelligent-work/export?scope=' + S.scope + '&format=json', target: '_blank', rel: 'noreferrer' }, t('items.exportJson')))
    var columns = S.scope === 'hotspot'
      ? [
          { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
          { title: t('items.platform'), render: function (row) { return platformLabel(row.platform) } },
          { title: t('items.author'), key: 'author' },
          { title: t('items.metrics'), render: function (row) { return row.likes + ' / ' + row.comments + ' / ' + row.shares + ' / ' + row.views } },
          { title: t('modal.keywords'), render: function (row) { return row.keywords.join('、') } },
          { title: t('items.time'), render: function (row) { return h('div', null, h('div', null, formatTime(row.publishedAt)), h('div', { class: 'muted' }, formatTime(row.collectedAt))) } },
          { title: t('items.source'), key: 'sourceName' }
        ]
      : [
          { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
          { title: t('items.author'), key: 'shop' },
          { title: t('commercial.price'), render: function (row) { return row.price === null ? t('common.none') : row.price } },
          { title: t('commercial.sales') + ' / ' + t('commercial.reviews'), render: function (row) { return (row.sales === null ? t('common.none') : row.sales) + ' / ' + (row.reviews === null ? t('common.none') : row.reviews) } },
          { title: t('elements.tag'), render: function (row) { return row.elementTags.join('、') } },
          { title: t('colors.hex'), render: function (row) { return row.colors.join('、') } },
          { title: t('items.time'), render: function (row) { return h('div', null, h('div', null, formatTime(row.listedAt)), h('div', { class: 'muted' }, formatTime(row.collectedAt))) } },
          { title: t('items.source'), key: 'sourceName' }
        ]
    return h('div', { class: 'panel' },
      h('h3', null, t('items.title')),
      toolbar,
      data ? h('div', { class: 'muted', style: 'margin-bottom:10px' }, t('items.total', { total: data.total })) : h('div', { class: 'muted' }, t('common.loading')),
      data ? table(columns, rows, t('items.empty')) : null)
  }

  function applyItemFilters () {
    var search: any = document.getElementById('items-search')
    var source: any = document.getElementById('items-source')
    if (search) S.itemQuery = search.value
    if (source) S.itemSource = source.value
    loadItems(false)
  }

  function openImport () {
    var sources = S.state.sources || []
    var purposeList = (S.state.meta.purposes || []).filter(function (item) {
      return S.scope === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
    })
    var body = h('div', { class: 'form-grid' },
      h('div', { class: 'field full' }, h('label', null, t('import.content')),
        h('textarea', { id: 'imp-content', placeholder: t('import.placeholder'), style: 'min-height:220px' })),
      h('div', { class: 'field' }, h('label', null, t('import.format')),
        h('select', { id: 'imp-format' }, options(['auto', 'csv', 'json'], 'auto'))),
      h('div', { class: 'field' }, h('label', null, t('import.source')),
        h('select', { id: 'imp-source' }, h('option', { value: '0' }, t('items.import')), sources.map(function (source) {
          return h('option', { value: String(source.id) }, source.name + ' · ' + purposeLabel(source.purpose))
        }))),
      h('div', { class: 'field full' }, h('label', null, t('sources.purpose')),
        h('select', { id: 'imp-purpose' }, options(purposeList, purposeList[0] && purposeList[0].key, function (item) { return item.label }, function (item) { return item.key }))))
    var actions = [
      { label: t('common.cancel') },
      { label: t('items.import'), kind: 'primary', onClick: function (close) {
        var content = (document.getElementById('imp-content') as any).value
        if (!content.trim()) { toast(t('common.error'), 'error'); return }
        api('import', {
          scope: S.scope,
          content: content,
          format: (document.getElementById('imp-format') as any).value,
          sourceId: Number((document.getElementById('imp-source') as any).value) || 0,
          purpose: (document.getElementById('imp-purpose') as any).value
        }).then(function (run) {
          toast(t('msg.importDone', { inserted: run.inserted, skipped: run.skipped }), 'ok')
          close()
          S.items = null
          return loadState(true)
        }).catch(reportError)
      } }
    ]
    showModal(t('import.title'), body, actions, true)
  }

  function openImportUrl () {
    var sources = S.state.sources || []
    var purposeList = (S.state.meta.purposes || []).filter(function (item) {
      return S.scope === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
    })
    var body = h('div', { class: 'form-grid' },
      h('div', { class: 'field full' }, h('label', null, t('items.url')),
        h('input', { id: 'imp-url', placeholder: t('import.urlPlaceholder') })),
      h('div', { class: 'field' }, h('label', null, t('import.source')),
        h('select', { id: 'imp-url-source' }, h('option', { value: '0' }, t('items.import')), sources.map(function (source) {
          return h('option', { value: String(source.id) }, source.name + ' · ' + purposeLabel(source.purpose))
        }))),
      h('div', { class: 'field' }, h('label', null, t('sources.purpose')),
        h('select', { id: 'imp-url-purpose' }, options(purposeList, purposeList[0] && purposeList[0].key, function (item) { return item.label }, function (item) { return item.key }))),
      h('div', { class: 'field full' }, h('div', { class: 'hint' }, t('import.urlHint'))))
    var actions = [
      { label: t('common.cancel') },
      { label: t('items.importUrl'), kind: 'primary', onClick: function (close) {
        var url = (document.getElementById('imp-url') as any).value.trim()
        if (!url) { toast(t('common.error'), 'error'); return }
        api('import-url', {
          scope: S.scope,
          url: url,
          sourceId: Number((document.getElementById('imp-url-source') as any).value) || 0,
          purpose: (document.getElementById('imp-url-purpose') as any).value
        }).then(function (run) {
          toast(run.status === 'FAILED' ? (run.error || t('common.error')) : t('msg.urlImportDone', { inserted: run.inserted }), run.status === 'FAILED' ? 'error' : 'ok')
          close()
          S.items = null
          return loadState(true)
        }).catch(reportError)
      } }
    ]
    showModal(t('import.urlTitle'), body, actions)
  }

  function collectNow () {
    if (S.busy) return
    S.busy = true
    render()
    toast(t('msg.collectStarted'))
    api('collect', { scope: S.scope }).then(function (result) {
      toast(t('msg.collectDone', { inserted: result.inserted, failed: result.failed }), result.failed ? 'error' : 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function reportTab () {
    var reports = S.state.reports || []
    var dayOptions = S.scope === 'hotspot' ? [1, 7, 30] : [7, 30, 90]
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('tab.report')),
        h('span', { class: 'spacer' }),
        h('select', { id: 'report-days', style: 'border:1px solid var(--in-border);background:var(--in-field);border-radius:10px;padding:7px 10px' },
          dayOptions.map(function (days) { return h('option', { value: String(days), selected: days === S.days[S.scope] }, t('report.days') + ' · ' + days + (S.locale === 'en' ? 'd' : '天')) })),
        h('button', { class: 'btn primary', disabled: S.busy, onclick: generateReport }, t('report.generate'))),
      h('div', { class: 'notice' }, t('report.empty')),
      table([
        { title: t('report.title'), render: function (row) { return h('span', { class: 'cell-strong' }, row.title) } },
        { title: t('report.period'), render: function (row) { return row.periodDays + (S.locale === 'en' ? 'd' : '天') } },
        { title: t('report.model'), render: function (row) { return row.model === 'rules' ? badge(t('common.rules'), 'orange') : badge(t('common.host'), 'green') } },
        { title: t('report.createdAt'), render: function (row) { return formatTime(row.createdAt) } },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openReport(row.id) } }, t('report.open')) } }
      ], reports, t('report.empty')))
  }

  function generateReport () {
    if (S.busy) return
    var daysSelect: any = document.getElementById('report-days')
    var days = daysSelect ? Number(daysSelect.value) : S.days[S.scope]
    S.busy = true
    render()
    toast(t('report.generating'))
    api('report/generate', { scope: S.scope, days: days }).then(function (report) {
      toast(t('msg.reportDone'), 'ok')
      return loadState(true).then(function () { openReport(report.id) })
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function openReport (id) {
    apiGet('report', { id: id }).then(function (report) {
      var pre = h('pre', { class: 'report' }, report.content)
      var body = h('div', null,
        h('div', { class: 'toolbar' },
          badge(report.model === 'rules' ? t('common.rules') : t('common.host'), report.model === 'rules' ? 'orange' : 'green'),
          h('span', { class: 'muted' }, formatTime(report.createdAt)),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () {
            navigator.clipboard.writeText(report.content).then(function () { toast(t('common.copied'), 'ok') }).catch(reportError)
          } }, t('common.copy')),
          h('button', { class: 'btn small', onclick: function () { downloadReport(report) } }, t('report.downloadMd'))),
        pre)
      showModal(report.title, body, [], true)
    }).catch(reportError)
  }

  function downloadReport (report) {
    var blob = new Blob([report.content], { type: 'text/markdown;charset=utf-8' })
    var url = URL.createObjectURL(blob)
    var link = h('a', { href: url, download: 'insight-' + report.scope + '-' + report.id + '.md' })
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  /** 设置页按进入来源直达该应用自己的设置，不再列其它应用。 */

  function prospectTab () {
    return S.tab.prospect === 'pool' ? prospectPoolTab() : prospectMineTab()
  }

  function prospectDataset () {
    var state = S.prospect.state || {}
    return (state.datasets || []).filter(function (item) { return item.dataset === S.prospect.dataset })[0] || null
  }

  function prospectMineTab () {
    var state = S.prospect.state
    if (!state) return h('div', { class: 'panel' }, t('common.loading'))
    var bd = state.bigdata || {}
    if (!bd.enabled) {
      return h('div', { class: 'panel' },
        h('h3', null, t('prospect.title')),
        h('div', { class: 'notice warn' }, t('prospect.needBigdata')),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { openTool('bigdata') } }, t('prospect.openBigdata'))))
    }
    var datasets = state.datasets || []
    if (!datasets.length) {
      return h('div', { class: 'panel' },
        h('h3', null, t('prospect.title')),
        h('div', { class: 'notice warn' }, t('prospect.noDatasets')),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: function () { loadState(true) } }, t('common.refresh'))))
    }
    var dataset = prospectDataset() || datasets[0]
    return h('div', null,
      bd.allowed ? null : h('div', { class: 'notice warn' }, (bd.guidance_zh || t('prospect.dutyPending'))),
      h('div', { class: 'panel' },
        h('h3', null, t('prospect.mineTitle')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' },
            h('label', null, t('prospect.dataset')),
            h('select', { onchange: function (event) {
              S.prospect.dataset = event.target.value
              S.prospect.filters = {}
              S.prospect.results = null
              render()
            } }, datasets.map(function (item) {
              return h('option', { value: item.dataset, selected: item.dataset === S.prospect.dataset }, item.label + ' (' + item.dataset + ')')
            }))),
          h('div', { class: 'field' },
            h('label', null, t('prospect.limit')),
            h('input', { type: 'number', min: 1, max: 2000, value: String(S.prospect.limit), onchange: function (event) {
              S.prospect.limit = Math.max(1, Math.min(2000, Number(event.target.value) || 100))
            } })),
          h('div', { class: 'field full' },
            h('label', null, t('prospect.scene')),
            h('input', { type: 'text', value: S.prospect.scene, placeholder: t('prospect.scenePlaceholder'), onchange: function (event) { S.prospect.scene = event.target.value.trim() } }))),
        (dataset.filter_fields || []).length ? h('div', null,
          h('h4', { class: 'section-title' }, t('prospect.filters')),
          h('div', { class: 'form-grid' }, dataset.filter_fields.map(function (field) {
            return h('div', { class: 'field' },
              h('label', null, field.label || field.key),
              h('input', {
                type: field.value_type === 'number' ? 'number' : 'text',
                value: S.prospect.filters[field.key] === undefined ? '' : String(S.prospect.filters[field.key]),
                onchange: function (event) {
                  var value = event.target.value.trim()
                  if (value === '') delete S.prospect.filters[field.key]
                  else S.prospect.filters[field.key] = value
                }
              }))
          }))) : null,
        h('div', { class: 'toolbar', style: 'margin-top:12px' },
          h('button', { class: 'btn primary', disabled: S.prospect.mining, onclick: function () { void mineProspects() } }, S.prospect.mining ? t('prospect.mining') : t('prospect.mine')),
          h('button', { class: 'btn ghost', onclick: function () {
            S.prospect.filters = {}
            S.prospect.results = null
            render()
          } }, t('prospect.clearFilters')))),
      S.prospect.error ? h('div', { class: 'notice error' }, S.prospect.error) : null,
      S.prospect.results ? prospectMineResults() : null)
  }

  function prospectMineResults () {
    var result = S.prospect.results
    var rows = result.rows || []
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('prospect.results', { total: result.total || rows.length })),
        h('div', { class: 'spacer' }),
        rows.length ? h('button', { class: 'btn primary', disabled: S.prospect.saving, onclick: function () { void saveProspectRows(rows) } }, t('prospect.saveAll')) : null),
      h('p', { class: 'muted' }, t('prospect.servedBy', { by: result.served_by || 'local' })),
      rows.length ? table([
        {
          title: t('prospect.name'),
          class: 'cell-wrap',
          render: function (row) {
            return h('div', null,
              h('div', { class: 'cell-strong' }, row.name),
              h('div', { class: 'muted' }, row.company || row.industry || '—'))
          }
        },
        { title: t('prospect.platform'), render: function (row) { return row.platform || '—' } },
        { title: t('prospect.region'), render: function (row) { return [row.country, row.city].filter(Boolean).join(' · ') || '—' } },
        { title: t('prospect.email'), render: function (row) { return row.email || '—' } },
        { title: t('prospect.phone'), render: function (row) { return row.phone || '—' } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('button', { class: 'btn small', disabled: S.prospect.saving, onclick: function () { void saveProspectRows([row]) } }, t('prospect.saveOne'))
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('prospect.noResults')))
  }

  async function mineProspects () {
    if (S.prospect.mining) return
    S.prospect.mining = true
    S.prospect.error = ''
    render()
    try {
      S.prospect.results = await api('prospect/mine', {
        dataset: S.prospect.dataset,
        filters: S.prospect.filters,
        limit: S.prospect.limit,
        scene: S.prospect.scene
      })
    } catch (error) {
      S.prospect.results = null
      S.prospect.error = error instanceof Error ? error.message : String(error)
    } finally {
      S.prospect.mining = false
      render()
    }
  }

  async function saveProspectRows (rows) {
    if (S.prospect.saving || !rows || !rows.length) return
    S.prospect.saving = true
    render()
    try {
      var result = await api('prospect/save', { rows: rows })
      toast(t('prospect.saved', { created: result.created || 0, skipped: result.skipped || 0 }), 'ok')
      await loadState(true)
      S.tab.prospect = 'pool'
      render()
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.saving = false
      render()
    }
  }

  function prospectLevelBadge (level) {
    return badge(t('prospect.level.' + level), level === 'HOT' ? 'green' : level === 'WARM' ? 'orange' : 'gray')
  }

  function prospectStatusBadge (status) {
    var tone = status === 'QUALIFIED' ? 'green' : status === 'REPLIED' ? 'sky' : status === 'CONTACTED' ? 'orange' : status === 'IGNORED' ? 'gray' : 'gray'
    return badge(t('prospect.status.' + status), tone)
  }

  function prospectPoolTab () {
    var state = S.prospect.state
    if (!state) return h('div', { class: 'panel' }, t('common.loading'))
    var prospects = state.prospects || []
    var stats = state.stats || {}
    return h('div', null,
      h('div', { class: 'stat-grid' },
        statCard(t('prospect.poolCount'), stats.total || 0),
        statCard(t('prospect.hotCount'), stats.hot || 0),
        statCard(t('prospect.contactedCount'), stats.contacted || 0),
        statCard(t('prospect.qualifiedCount'), stats.qualified || 0)),
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('prospect.tabPool')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { void loadState(true) } }, t('common.refresh')),
          prospects.length ? h('button', { class: 'btn', onclick: function () { exportProspects(prospects) } }, t('prospect.export')) : null),
        prospects.length ? table([
          {
            title: t('prospect.name'),
            class: 'cell-wrap',
            render: function (row) {
              return h('div', null,
                h('div', { class: 'cell-strong' }, row.name),
                h('div', { class: 'muted' }, row.company || row.datasetLabel || row.dataset))
            }
          },
          { title: t('prospect.contact'), render: function (row) { return row.email || row.phone || '—' } },
          { title: t('prospect.score'), render: function (row) { return h('div', null, h('strong', null, String(row.score || 0) + ' '), prospectLevelBadge(row.level)) } },
          { title: t('prospect.status'), render: function (row) { return prospectStatusBadge(row.status) } },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('div', { class: 'toolbar', style: 'margin:0' },
                h('button', { class: 'btn small primary', onclick: function () { openProspectDetail(row.id) } }, t('prospect.detail')),
                h('button', { class: 'btn small danger', disabled: S.prospect.busyId === row.id, onclick: function () { void removeProspect(row.id) } }, t('common.delete')))
            }
          }
        ], prospects) : h('div', { class: 'notice' }, t('prospect.emptyPool')))
    )
  }

  function findProspect (id) {
    var state = S.prospect.state || {}
    return (state.prospects || []).filter(function (row) { return row.id === Number(id) })[0] || null
  }

  function openProspectDetail (id) {
    var row = findProspect(id)
    if (!row) return
    var state = S.prospect.state || {}
    var meta = state.meta || {}
    var channels = meta.channels || []
    var statuses = meta.statuses || []
    var body = h('div', null,
      h('div', { class: 'form-grid' },
        kvField(t('prospect.company'), row.company),
        kvField(t('prospect.jobTitle'), row.title),
        kvField(t('prospect.platform'), row.platform),
        kvField(t('prospect.industry'), row.industry),
        kvField(t('prospect.region'), [row.country, row.city].filter(Boolean).join(' · ')),
        kvField(t('prospect.email'), row.email),
        kvField(t('prospect.phone'), row.phone),
        kvField(t('prospect.website'), row.website || row.profileUrl),
        kvField(t('prospect.dataset'), row.datasetLabel || row.dataset),
        kvField(t('prospect.scene'), row.scene)),
      row.notes ? h('div', { class: 'notice' }, h('strong', null, t('prospect.notes')), h('div', null, row.notes)) : null,
      row.scoreReason ? h('div', { class: 'notice' }, h('strong', null, t('prospect.scoreReason')), h('div', null, row.scoreReason), row.opening ? h('div', { style: 'margin-top:6px' }, h('strong', null, t('prospect.opening')), ' ', row.opening) : null, row.risk ? h('div', { class: 'muted', style: 'margin-top:6px' }, h('strong', null, t('prospect.risk')), ' ', row.risk) : null) : null,
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' },
          h('label', null, t('prospect.status')),
          h('select', { id: 'p-status' }, statuses.map(function (item) {
            return h('option', { value: item.value, selected: item.value === row.status }, item.label)
          }))),
        h('div', { class: 'field full' },
          h('label', null, t('prospect.outreachChannel')),
          h('select', { id: 'p-channel' }, channels.map(function (item) {
            return h('option', { value: item.value }, item.label)
          }))),
        h('div', { class: 'field full' },
          h('label', null, t('prospect.outreachGoal')),
          h('input', { id: 'p-goal', type: 'text', placeholder: t('prospect.outreachGoalPlaceholder') }))),
      row.outreachText ? h('div', { class: 'notice' }, h('strong', null, t('prospect.outreachText')), h('div', null, row.outreachText)) : null)
    showModal(row.name, body, [
      { label: t('prospect.scoreNow'), onClick: function (close) { close(); void scoreProspect(row.id) } },
      { label: t('prospect.generateOutreach'), kind: 'primary', onClick: function (close) {
        var channelNode: any = document.getElementById('p-channel')
        var goalNode: any = document.getElementById('p-goal')
        var channel = channelNode ? channelNode.value : 'EMAIL'
        var goal = goalNode ? goalNode.value : ''
        close()
        void outreachProspect(row.id, channel, goal)
      } },
      { label: t('common.save'), onClick: function (close) {
        var statusNode: any = document.getElementById('p-status')
        var status = statusNode ? statusNode.value : row.status
        close()
        void updateProspect(row.id, status)
      } }
    ], true)
  }

  function kvField (label, value) {
    return h('div', { class: 'field' }, h('label', null, label), h('div', { class: 'muted' }, value || '—'))
  }

  async function scoreProspect (id) {
    S.prospect.busyId = id
    try {
      await api('prospect/score', { id: id, scene: S.prospect.scene })
      await loadState(true)
      toast(t('prospect.scored'), 'ok')
      openProspectDetail(id)
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.busyId = 0
      render()
    }
  }

  async function outreachProspect (id, channel, goal) {
    S.prospect.busyId = id
    try {
      await api('prospect/outreach', { id: id, channel: channel, goal: goal })
      await loadState(true)
      toast(t('prospect.outreachReady'), 'ok')
      openProspectDetail(id)
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.busyId = 0
      render()
    }
  }

  async function updateProspect (id, status) {
    try {
      await api('prospect/update', { id: id, status: status })
      await loadState(true)
      toast(t('msg.saved'), 'ok')
    } catch (error) {
      reportError(error)
    }
  }

  async function removeProspect (id) {
    if (!window.confirm(t('prospect.deleteConfirm'))) return
    S.prospect.busyId = id
    render()
    try {
      await api('prospect/remove', { id: id })
      await loadState(true)
      toast(t('msg.deleted'), 'ok')
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.busyId = 0
      render()
    }
  }

  function exportProspects (rows) {
    var header = [t('prospect.name'), t('prospect.company'), t('prospect.jobTitle'), t('prospect.platform'), t('prospect.email'), t('prospect.phone'), t('prospect.country'), t('prospect.city'), t('prospect.industry'), t('prospect.score'), t('prospect.level'), t('prospect.status'), t('prospect.scene'), t('prospect.notes'), t('prospect.dataset')]
    var lines = [header]
    rows.forEach(function (row) {
      lines.push([row.name, row.company, row.title, row.platform, row.email, row.phone, row.country, row.city, row.industry, row.score, row.level, row.status, row.scene, row.notes, row.datasetLabel || row.dataset])
    })
    var csv = '\ufeff' + lines.map(function (line) {
      return line.map(function (cell) { return '"' + String(cell === null || cell === undefined ? '' : cell).replace(/"/g, '""') + '"' }).join(',')
    }).join('\n')
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    var url = URL.createObjectURL(blob)
    var link = h('a', { href: url, download: 'prospects.csv' })
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  // daily-views.js 以独立脚本加载；缺失时日常工作入口不出现，其余工具照常。
  var dailyMeta = { skills: [], knowledgeProjects: [] }
  // 声明提前（var 提升）：openTool / backToHome / render 在赋值前被调用时只会拿到 undefined，不会抛错。
  var dailyViews: { go: (page: string) => void; page: () => HTMLElement; back: () => boolean; atHome: () => boolean; loadMeta: () => Promise<void> } | null = null
  function loadDailyMeta () {
    apiGet('daily/skills').then(function (rows) { dailyMeta.skills = rows || [] }).catch(function () {})
    apiGet('daily/knowledge-projects').then(function (rows) { dailyMeta.knowledgeProjects = rows || [] }).catch(function () {})
  }
  dailyViews = (window as any).AwbotdshInsightDailyViews
    ? (window as any).AwbotdshInsightDailyViews.install({
      h: h, t: t, api: api, apiGet: apiGet, table: table, toast: toast,
      reportError: reportError, showModal: showModal, formatTime: formatTime,
      render: render,
      skills: function () { return dailyMeta.skills },
      knowledgeProjects: function () { return dailyMeta.knowledgeProjects },
      // AI 邮箱是宿主侧的 React 面板，卡片只通知宿主切过去。
      openMail: function () {
        try {
          window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-mail' }, window.location.origin)
        } catch (error) {
          // 独立打开面板时没有父窗口，卡片点了没反应比报错好。
        }
      }
    })
    : null

  // analysis-views.js 同理：缺失时 AI-FDE / 企业咨询入口不出现。
  var analysisViews: { fdePage: () => HTMLElement; consultingPage: () => HTMLElement } | null = null
  function loadAnalyses (kind) {
    return apiGet(kind + '/analyses').then(function (rows) {
      S.analyses[kind] = rows || []
      render()
    }).catch(function () { S.analyses[kind] = [] })
  }
  analysisViews = (window as any).AwbotdshInsightAnalysisViews
    ? (window as any).AwbotdshInsightAnalysisViews.install({
      h: h, t: t, api: api, apiGet: apiGet, table: table, toast: toast,
      reportError: reportError, showModal: showModal, formatTime: formatTime,
      render: render,
      state: function () { return S.state },
      busy: function () {
        return function (value) {
          if (value === undefined) return S.busy
          S.busy = !!value
        }
      },
      history: function (kind) { return S.analyses[kind] || [] },
      reload: function () { return Promise.all([loadAnalyses('fde'), loadAnalyses('consulting')]) }
    })
    : null

  // asset-views.js：资产分析五个工具（无状态确定性计算）。缺失时资产相关卡片点了无反应，其余工具照常。
  var assetViews: { page: () => HTMLElement; go: (tool: string) => void; toolIds: () => string[] } | null = null
  assetViews = (window as any).AwbotdshInsightAssetViews
    ? (window as any).AwbotdshInsightAssetViews.install({
      h: h, t: t, api: api, apiGet: apiGet, table: table, toast: toast,
      reportError: reportError, showModal: showModal, formatTime: formatTime,
      render: render
    })
    : null

  // __APPEND_END__

  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return
    var data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'awbotdsh-intelligent-work:locale') {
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
    window.parent.postMessage({ type: 'awbotdsh-intelligent-work:ready' }, window.location.origin)
  } catch (error) {
    // 独立打开面板时没有父窗口
  }

  setInterval(function () {
    if (document.hidden || S.loading || S.busy) return
    if (S.tab[S.scope] !== 'runs') return
    if ((document.getElementById('modal-root') as HTMLElement).childElementCount > 0) return
    void loadState(true)
  }, 30_000)

  void boot()
})()
