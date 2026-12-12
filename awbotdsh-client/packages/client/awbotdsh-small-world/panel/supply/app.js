(function () {
  'use strict'

  if (window.parent === window) document.documentElement.classList.add('standalone')

  var LOCALES = window.SupplyLocales || { zh: {}, en: {} }
  var IS_SETTINGS = window.location.pathname === '/supply/settings' || new URLSearchParams(window.location.search).get('view') === 'settings'
  var PLATFORM_SITES = ['https://www.aipdd.work', 'https://www.aiworkin.com']
  var app = document.getElementById('app')
  var modalRoot = document.getElementById('modal-root')
  var toastRoot = document.getElementById('toast-root')

  var S = {
    locale: 'zh',
    hostTheme: 'dark',
    appearance: 'follow',
    status: null,
    loading: true,
    busy: false,
    gateError: '',
    view: IS_SETTINGS ? 'tool' : 'home',
    tab: IS_SETTINGS ? 'settings' : 'market',
    categories: { DEMAND: [], SUPPLY: [] },
    categoriesLoading: { DEMAND: false, SUPPLY: false },
    market: { direction: 'SUPPLY', keyword: '', province: '', city: '', category: '', page: 1, pageSize: 12 },
    marketData: null,
    marketError: '',
    demand: { listingId: '', candidates: [], selected: {}, records: [] },
    service: { mine: null },
    conv: { matchRunId: '', items: null, active: null, detail: null, preview: null },
  }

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

  function loadingBlock (label) {
    return h('div', { class: 'empty loading' },
      h('span', { class: 'spinner', 'aria-hidden': 'true' }),
      h('span', null, label || t('common.loading')))
  }

  function text (value) { return value === null || value === undefined ? '' : String(value) }

  function pick (row, keys, fallback) {
    if (row && typeof row === 'object') {
      for (var i = 0; i < keys.length; i += 1) {
        var value = row[keys[i]]
        if (value !== undefined && value !== null && value !== '') return value
      }
    }
    return fallback === undefined ? '' : fallback
  }

  function badge (label, tone) { return h('span', { class: 'badge ' + (tone || 'gray') }, label) }

  function fmtDate (value) {
    if (!value) return '—'
    var date = new Date(value)
    return Number.isNaN(date.getTime()) ? text(value) : date.toLocaleString()
  }

  function moneyLabel (mode) {
    return t('money.' + (mode || 'NEGOTIABLE'))
  }

  function dirLabel (direction) {
    return t('direction.' + (direction === 'SUPPLY' ? 'SUPPLY' : 'DEMAND'))
  }

  function api (action, options) {
    // 供需服务已并入小世界：统一 POST 到小世界路由，动作与查询参数放进正文。
    var split = action.split('?')
    var path = split[0]
    var query = Object.fromEntries(new URLSearchParams(split[1] || ''))
    var init = options || {}
    var payload = {}
    if (typeof init.body === 'string') {
      try { payload = JSON.parse(init.body) } catch (error) { payload = {} }
    }
    var request = {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json', 'x-small-world-max-body': 'supply' }, init.headers || {}),
      body: JSON.stringify(Object.assign({ action: 'supply:api', supplyAction: path, query: query }, payload))
    }
    return fetch('/api/awbotdsh/small-world?action=supply:api', request).then(function (response) {
      return response.json().catch(function () { return null }).then(function (envelope) {
        var data = envelope && Object.prototype.hasOwnProperty.call(envelope, 'result') ? envelope.result : envelope
        if (!response.ok) {
          var error = new Error((data && data.error) || ('HTTP ' + response.status))
          error.code = data && data.code
          error.status = response.status
          throw error
        }
        return data
      })
    })
  }

  function apiGet (action, params) {
    var search = new URLSearchParams()
    Object.keys(params || {}).forEach(function (key) {
      var value = params[key]
      if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
    })
    var query = search.toString()
    return api(action + (query ? '?' + query : ''))
  }

  function apiPost (action, body) {
    return api(action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {})
    })
  }

  /** 插件外观：follow 跟随客户端，或由本插件设置强制浅/深。 */
  function applyTheme () {
    var effective = S.appearance === 'light' || S.appearance === 'dark'
      ? S.appearance
      : (S.hostTheme === 'light' ? 'light' : 'dark')
    document.documentElement.dataset.theme = effective
  }

  function toast (message, tone) {
    var node = h('div', { class: 'toast ' + (tone || '') }, message)
    toastRoot.appendChild(node)
    setTimeout(function () { node.remove() }, tone === 'error' ? 6000 : 3200)
  }

  function fail (error) {
    if (error && (error.code === 'AIPDD_KEY_REQUIRED' || error.code === 'AIPDD_KEY_INVALID')) {
      S.status = S.status || { configured: false }
      S.status.configured = false
      S.gateError = error.message
      S.loading = false
      render()
      return
    }
    var message = error && error.message ? error.message : String(error)
    // 权限服务短暂不可用是平台侧状态，不是用户操作错误：用中性提示，浏览继续保持可用。
    if (/MCP_AUTHORITY_UNAVAILABLE|权限服务暂时不可用/.test(message)) {
      toast(message, '')
      return
    }
    toast(t('msg.requestFailed', { message: message }), 'error')
  }

  function formValues (form) {
    var out = {}
    Array.prototype.forEach.call(form.elements, function (element) {
      if (!element.name || element.disabled) return
      out[element.name] = typeof element.value === 'string' ? element.value.trim() : element.value
    })
    return out
  }

  function selectField (label, name, options, value, full, hint) {
    var select = h('select', { name: name })
    options.forEach(function (option) {
      append(select, h('option', { value: option.value, selected: String(value) === String(option.value) }, option.label))
    })
    return h('div', { class: 'field' + (full ? ' full' : '') },
      h('label', null, label), select,
      hint ? h('span', { class: 'hint' }, hint) : null)
  }

  function inputField (label, name, placeholder, value, type, full, hint) {
    return h('div', { class: 'field' + (full ? ' full' : '') },
      h('label', null, label),
      h('input', { name: name, type: type || 'text', placeholder: placeholder || '', value: value || '' }),
      hint ? h('span', { class: 'hint' }, hint) : null)
  }

  function textareaField (label, name, placeholder, value, full) {
    return h('div', { class: 'field' + (full ? ' full' : '') },
      h('label', null, label),
      h('textarea', { name: name, placeholder: placeholder || '' }, value || ''))
  }

  function categoryTree (data) {
    if (!data) return []
    var root = data.categories || (data.data && data.data.categories) || data.modules || []
    return Array.isArray(root) ? root : []
  }

  function catName (node) {
    if (!node) return ''
    return S.locale === 'en'
      ? text(node.nameEn || node.name || node.label)
      : text(node.name || node.nameEn || node.label)
  }

  function categoryOptions (direction) {
    var tree = S.categories[direction] || []
    var out = []
    var seen = {}
    tree.forEach(function (parent) {
      if (!parent) return
      var children = Array.isArray(parent.children) ? parent.children : (Array.isArray(parent.category2Options) ? parent.category2Options : [])
      // 平台公开池只按一级类目 key 过滤：优先父级 key，其次从子级 key 的前缀推导。
      var parentKey = text(parent.key)
      if (!parentKey) {
        for (var i = 0; i < children.length; i += 1) {
          var childKey = text(children[i] && children[i].key)
          if (childKey) { parentKey = childKey.split('.')[0]; break }
        }
      }
      if (parentKey) {
        if (!seen[parentKey]) {
          seen[parentKey] = true
          out.push({ value: parentKey, label: catName(parent) || parentKey })
        }
        return
      }
      // 没有 key 的旧目录形态保留二级选项。
      var usable = children.filter(function (child) {
        return child && child.id && child.enabled !== false && (child.level === undefined || child.level === 2)
      })
      if (usable.length) {
        usable.forEach(function (child) {
          out.push({ value: text(child.id), label: (catName(parent) || text(parent.label)) + ' / ' + (catName(child) || text(child.label)) })
        })
      } else if (parent.id) {
        out.push({ value: text(parent.id), label: catName(parent) || text(parent.label) })
      }
    })
    return out
  }

  function categoriesLoading (direction) {
    return S.categoriesLoading[direction] === true && !(S.categories[direction] && S.categories[direction].length)
  }

  /* 类目走 MCP 会话，首次拉取可达数秒；只在用到的工具页后台加载，不阻塞面板首屏。 */
  async function ensureCategories (direction) {
    if (S.categoriesLoading[direction]) return
    if (S.categories[direction] && S.categories[direction].length) return
    S.categoriesLoading[direction] = true
    render()
    try {
      var data = await apiGet('categories', { direction: direction })
      S.categories[direction] = categoryTree(data)
    } catch (error) {
      fail(error)
    } finally {
      S.categoriesLoading[direction] = false
      render()
    }
  }

  async function loadStatus () {
    S.status = await apiGet('status')
    S.appearance = S.status && (S.status.appearance === 'light' || S.status.appearance === 'dark') ? S.status.appearance : 'follow'
    applyTheme()
    return S.status
  }

  async function loadMarket () {
    S.busy = true
    render()
    try {
      S.marketData = await apiGet('market', S.market)
      S.marketError = ''
    } catch (error) {
      if (error && error.code === 'AIWORKIN_UNAVAILABLE') {
        S.marketError = error.message
        S.marketData = null
      } else {
        fail(error)
      }
    } finally {
      S.busy = false
      render()
    }
  }

  function openModal (title, content, actions) {
    clear(modalRoot)
    var close = function () { clear(modalRoot) }
    var box = h('div', { class: 'modal' }, h('h3', null, title), content)
    if (actions && actions.length) {
      box.appendChild(h('div', { class: 'modal-actions' }, actions))
    }
    var backdrop = h('div', {
      class: 'modal-backdrop',
      onclick: function (event) { if (event.target === backdrop) close() }
    }, box)
    modalRoot.appendChild(backdrop)
    return close
  }

  function ask (message) {
    return new Promise(function (resolve) {
      var done = function (value) {
        close()
        resolve(value)
      }
      var close = openModal(t('common.confirm'), h('div', { class: 'pre' }, message), [
        h('button', { class: 'btn ghost', onclick: function () { done(false) } }, t('common.cancel')),
        h('button', { class: 'btn primary', onclick: function () { done(true) } }, t('common.confirm'))
      ])
    })
  }

  function kvRows (row, keys) {
    return h('dl', { class: 'kv' },
      keys.flatMap(function (item) {
        var value = row ? row[item[0]] : ''
        if (value === undefined || value === null || value === '' || typeof value === 'object') return []
        return [h('dt', null, item[1]), h('dd', null, text(value))]
      }))
  }

  function renderGate () {
    var recheck = h('button', {
      class: 'btn primary',
      onclick: async function () {
        if (S.busy) return
        S.busy = true
        S.gateError = ''
        render()
        try {
          await loadStatus()
          S.busy = false
          if (S.status && S.status.configured) await afterUnlock()
          else render()
        } catch (error) {
          S.busy = false
          S.gateError = error.message || t('common.error')
          render()
        }
      }
    }, S.busy ? t('gate.checking') : t('gate.recheck'))
    var page = h('div', { class: 'gate' },
      h('div', { class: 'gate-card' },
        h('h2', null, t('gate.title')),
        h('p', null, t('gate.desc')),
        h('div', { class: 'gate-steps' },
          h('div', { class: 'gate-step' }, h('b', null, '1'), t('gate.step1')),
          h('div', { class: 'gate-step' }, h('b', null, '2'), t('gate.step2')),
          h('div', { class: 'gate-step' }, h('b', null, '3'), t('gate.step3'))),
        S.gateError ? h('div', { class: 'notice error' }, S.gateError) : null,
        h('div', { class: 'gate-form' }, recheck),
        h('div', { class: 'gate-foot' },
          h('div', null, t('gate.help')),
          h('div', null, t('gate.security')),
          h('div', { style: 'margin-top:8px' }, h('a', { class: 'link', href: 'https://www.aipdd.work', target: '_blank', rel: 'noreferrer noopener' }, t('gate.register'))))))
    clear(app)
    app.appendChild(page)
  }

  async function afterUnlock () {
    S.loading = false
    render()
  }

  function renderTopbar () {
    var inSettings = S.view === 'tool' && S.tab === 'settings'
    return h('div', { class: 'topbar' },
      S.view === 'tool'
        ? h('button', { class: 'btn small ghost', onclick: backToHome }, '← ' + t('home.back'))
        : h('span'),
      h('button', {
        class: 'btn small' + (inSettings ? ' primary' : ''),
        'aria-current': inSettings ? 'page' : undefined,
        onclick: function () { openTool('settings') }
      }, t('nav.settings')))
  }

  function openTool (tab) {
    S.view = 'tool'
    S.tab = tab
    render()
    if (tab === 'market') {
      void ensureCategories(S.market.direction)
      if (!S.marketData) loadMarket()
    }
    if (tab === 'demand') {
      void ensureCategories('DEMAND')
      loadRecords()
    }
    if (tab === 'service') {
      void ensureCategories('SUPPLY')
      if (!S.service.mine) loadMine()
    }
    if (tab === 'conversations' && !S.conv.items) loadConversations()
  }

  function backToHome () {
    S.view = 'home'
    if (IS_SETTINGS) window.history.replaceState({}, '', '/supply')
    render()
  }

  function renderHome () {
    var tools = [
      { tag: 'MARKET', title: t('nav.market'), desc: t('home.marketDesc'), tab: 'market' },
      { tag: 'DEMAND', title: t('nav.demand'), desc: t('home.demandDesc'), tab: 'demand' },
      { tag: 'SERVICE', title: t('nav.service'), desc: t('home.serviceDesc'), tab: 'service' },
      { tag: 'CHAT', title: t('nav.conversations'), desc: t('home.conversationsDesc'), tab: 'conversations' }
    ]
    return h('div', { class: 'feature-grid' }, tools.map(function (tool) {
      return h('button', { type: 'button', class: 'feature-card', onclick: function () { openTool(tool.tab) } },
        h('h3', null, tool.title),
        h('p', null, tool.desc))
    }))
  }

  function render () {
    if (S.loading) {
      clear(app)
      app.appendChild(h('div', { class: 'page' }, loadingBlock()))
      return
    }
    if (!S.status || !S.status.configured) {
      renderGate()
      return
    }
    clear(app)
    var content = S.view === 'home' ? renderHome()
      : S.tab === 'settings' ? renderSettings()
        : S.tab === 'demand' ? renderDemand()
          : S.tab === 'service' ? renderService()
            : S.tab === 'conversations' ? renderConversations()
              : renderMarket()
    app.appendChild(h('div', null, renderTopbar(), h('div', { class: 'page' }, content)))
  }

  function renderMarket () {
    var direction = S.market.direction
    var knownCats = categoryOptions(direction)
    var cats = knownCats.length
      ? [{ value: '', label: t('market.allCategories') }].concat(knownCats)
      : [{ value: '', label: categoriesLoading(direction) ? t('common.loading') : t('market.allCategories') }]
    var filters = h('div', { class: 'toolbar' },
      h('select', {
        value: direction,
        'aria-label': t('market.direction'),
        onchange: function (event) {
          S.market.direction = event.target.value
          S.market.category = ''
          S.marketError = ''
          void ensureCategories(S.market.direction)
          loadMarket()
        }
      },
      h('option', { value: 'SUPPLY', selected: direction === 'SUPPLY' }, t('market.supply')),
      h('option', { value: 'DEMAND', selected: direction === 'DEMAND' }, t('market.demand'))),
      h('input', { placeholder: t('market.keyword'), 'aria-label': t('market.keyword'), value: S.market.keyword, style: 'max-width:220px' }),
      h('input', { placeholder: t('market.province'), 'aria-label': t('market.province'), value: S.market.province, style: 'max-width:120px' }),
      h('input', { placeholder: t('market.city'), 'aria-label': t('market.city'), value: S.market.city, style: 'max-width:120px' }),
      h('select', { 'aria-label': t('market.category'), style: 'max-width:240px' }, cats.map(function (item) {
        return h('option', { value: item.value, selected: S.market.category === item.value }, item.label)
      })),
      h('button', {
        class: 'btn primary',
        onclick: function (event) {
          var bar = event.target.parentElement
          S.market.keyword = bar.querySelectorAll('input')[0].value.trim()
          S.market.province = bar.querySelectorAll('input')[1].value.trim()
          S.market.city = bar.querySelectorAll('input')[2].value.trim()
          S.market.category = bar.querySelector('select:nth-of-type(2)').value
          S.market.page = 1
          S.marketError = ''
          loadMarket()
        }
      }, t('common.search')),
      h('button', {
        class: 'btn ghost',
        onclick: function () {
          S.market.keyword = ''; S.market.province = ''; S.market.city = ''; S.market.category = ''; S.market.page = 1
          S.marketError = ''
          loadMarket()
        }
      }, t('common.reset')),
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted' }, S.marketData ? t('market.total', { total: S.marketData.total }) : ''))

    var body
    if (S.busy && !S.marketData) body = loadingBlock()
    else if (!S.marketData || !S.marketData.list || !S.marketData.list.length) body = h('div', { class: 'empty' }, t('market.empty'))
    else {
      body = h('div', { class: 'cards' }, S.marketData.list.map(function (row) {
        var region = [pick(row, ['province']), pick(row, ['city'])].filter(Boolean).join(' · ')
        return h('div', { class: 'card' },
          h('div', null, badge(dirLabel(pick(row, ['direction'], direction)), row.direction === 'DEMAND' ? 'orange' : 'sky')),
          h('h4', null, pick(row, ['title'], t('common.none'))),
          h('div', { class: 'excerpt' }, pick(row, ['description', 'summary'], '')),
          h('div', { class: 'card-foot' },
            h('span', { class: 'region' }, region || t('common.none')),
            h('button', {
              class: 'btn small',
              onclick: function () { showListing(pick(row, ['id'])) }
            }, t('common.view'))))
      }))
    }
    var notice = S.marketError
      ? h('div', { class: 'notice warn' }, S.marketError,
          h('button', {
            class: 'btn small',
            onclick: function () {
              S.marketError = ''
              S.market.direction = 'DEMAND'
              S.market.category = ''
              S.market.page = 1
              void ensureCategories('DEMAND')
              loadMarket()
            }
          }, t('market.switchDemand')))
      : null
    return h('div', null,
      h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, t('market.title'))), notice, filters, body))
  }

  async function showListing (id) {
    if (!id) return
    try {
      var result = await apiGet('market/detail', { id: id })
      var row = (result && result.listing && result.listing.raw) || (result && result.raw) || (result && result.listing) || result
      var keys = [
        ['title', t('demand.titleField')], ['direction', t('market.direction')], ['status', t('demand.status')],
        ['categoryKey', t('market.category')], ['province', t('market.province')], ['city', t('market.city')],
        ['moneyMode', t('demand.moneyMode')], ['amountMin', t('demand.amountMin')], ['amountMax', t('demand.amountMax')],
        ['unitLabel', t('demand.unit')], ['deadline', t('demand.deadline')], ['contactName', t('demand.contactName')]
      ]
      openModal(pick(row, ['title'], t('common.view')),
        h('div', null,
          kvRows(row, keys),
          h('div', { style: 'margin-top:12px' }, h('div', { class: 'muted' }, t('demand.descField')),
            h('div', { class: 'pre' }, pick(row, ['description', 'summary'], ''))),
          h('div', { style: 'margin-top:12px' }, h('div', { class: 'muted' }, 'Raw'),
            h('div', { class: 'pre' }, JSON.stringify(row, null, 2)))))
    } catch (error) {
      fail(error)
    }
  }

  async function loadRecords () {
    try {
      var data = await apiGet('demand/records')
      S.demand.records = (data && data.items) || []
    } catch (error) {
      fail(error)
    } finally {
      render()
    }
  }

  function demandForm () {
    var cats = categoryOptions('DEMAND').map(function (item) { return { value: item.value, label: item.label } })
    var categoryEmptyLabel = !cats.length && categoriesLoading('DEMAND') ? t('common.loading') : t('common.none')
    var form = h('form', { onsubmit: function (event) { event.preventDefault(); createDemand(form) } },
      h('div', { class: 'form-grid' },
        inputField(t('demand.titleField'), 'title', '', '', 'text', false),
        selectField(t('demand.category'), 'subcategoryId',
          [{ value: '', label: categoryEmptyLabel }].concat(cats), '', false),
        textareaField(t('demand.descField'), 'description', '', '', true),
        textareaField(t('demand.outcome'), 'expectedOutcome', '', '', true),
        textareaField(t('demand.deliverables'), 'deliverables', '', '', true),
        selectField(t('demand.moneyMode'), 'moneyMode', [
          { value: 'NEGOTIABLE', label: t('money.NEGOTIABLE') },
          { value: 'FIXED', label: t('money.FIXED') },
          { value: 'STARTING', label: t('money.STARTING') },
          { value: 'RANGE', label: t('money.RANGE') }
        ], 'NEGOTIABLE'),
        inputField(t('demand.amountMin'), 'amountMin', '0', '', 'number'),
        inputField(t('demand.amountMax'), 'amountMax', '0', '', 'number'),
        inputField(t('demand.unit'), 'unitLabel', '元/次', '', 'text'),
        inputField(t('demand.deadline'), 'deadline', '2026-12-31', '', 'text'),
        selectField(t('demand.targetCount'), 'targetSupplierCount', [
          { value: '3', label: '3' }, { value: '5', label: '5' }, { value: '10', label: '10' }
        ], '5'),
        selectField(t('demand.communicationMode'), 'communicationMode', [
          { value: 'MANUAL', label: t('demand.manual') },
          { value: 'AI_AGENT', label: t('demand.aiAgent') }
        ], 'MANUAL'),
        selectField(t('demand.geoMode'), 'geoMatchMode', [
          { value: 'NONE', label: t('demand.geo.none') },
          { value: 'REGION', label: t('demand.geo.region') },
          { value: 'RADIUS', label: t('demand.geo.radius') }
        ], 'NONE'),
        inputField(t('demand.province'), 'province', '', '', 'text'),
        inputField(t('demand.city'), 'city', '', '', 'text'),
        inputField('经度', 'longitude', '', '', 'number'),
        inputField('纬度', 'latitude', '', '', 'number'),
        inputField('半径（公里）', 'radiusKm', '', '', 'number'),
        inputField(t('demand.contactName'), 'contactName', '', '', 'text'),
        inputField(t('demand.contactPhone'), 'contactPhone', '', '', 'tel'),
        inputField(t('demand.contactWechat'), 'contactWechat', '', '', 'text'),
        inputField(t('demand.contactEmail'), 'contactEmail', '', '', 'email')),
      h('div', { class: 'form-actions' },
        h('button', { class: 'btn primary', type: 'submit' }, t('demand.save')),
        h('span', { class: 'muted' }, 'AWCOIN · 手机/微信/邮箱至少填一项')) )
    return form
  }

  async function createDemand (form) {
    if (S.busy) return
    var values = formValues(form)
    if (!values.subcategoryId) { toast('请选择需求类目', 'error'); return }
    S.busy = true
    try {
      var created = await apiPost('demand/draft', values)
      S.demand.listingId = created.listingId
      S.demand.candidates = []
      S.demand.selected = {}
      toast(t('demand.saved'), 'ok')
      await loadRecords()
      await findSuppliers(created.listingId)
    } catch (error) {
      fail(error)
    } finally {
      S.busy = false
      render()
    }
  }

  async function findSuppliers (listingId) {
    if (!listingId) return
    S.busy = true
    render()
    try {
      var result = await apiPost('demand/discover', { listingId: listingId })
      S.demand.listingId = listingId
      S.demand.candidates = (result && result.candidates) || []
    } catch (error) {
      fail(error)
    } finally {
      S.busy = false
      render()
    }
  }

  async function startMatch () {
    var selected = Object.keys(S.demand.selected).filter(function (id) { return S.demand.selected[id] })
    if (!selected.length) { toast(t('demand.needSelect'), 'error'); return }
    if (!(await ask(t('demand.matchConfirm', { count: selected.length })))) return
    S.busy = true
    render()
    try {
      await apiPost('demand/start-match', { listingId: S.demand.listingId, selectedServiceListingIds: selected })
      toast(t('demand.matched'), 'ok')
      S.demand.candidates = []
      S.demand.selected = {}
      await loadRecords()
    } catch (error) {
      fail(error)
    } finally {
      S.busy = false
      render()
    }
  }

  async function showMatch (matchRunId) {
    if (!matchRunId) return
    try {
      var data = await apiGet('match/status', { matchRunId: matchRunId })
      var candidates = Array.isArray(data.candidates) ? data.candidates : []
      var list = candidates.length
        ? h('div', { class: 'list' }, candidates.map(function (item, index) {
          return h('div', { class: 'row' },
            h('div', { class: 'row-main' },
              h('div', { class: 'row-title' }, (item.title || item.serviceListingId || ('#' + (index + 1)))),
              h('div', { class: 'row-meta' }, [item.score !== null && item.score !== undefined ? ('score ' + item.score) : '', item.summary || ''].filter(Boolean).join(' · '))) )
        }))
        : h('div', { class: 'empty' }, t('demand.noCandidates'))
      openModal(t('demand.openMatch'),
        h('div', null,
          kvRows(data, [['matchRunId', t('demand.matchId')], ['status', t('demand.status')], ['createdAt', t('common.created')]]),
          h('div', { style: 'margin-top:12px' }, h('div', { class: 'muted' }, t('demand.candidates')), list),
          h('div', { style: 'margin-top:12px' }, h('div', { class: 'muted' }, 'Raw'), h('div', { class: 'pre' }, JSON.stringify(data, null, 2)))))
    } catch (error) {
      fail(error)
    }
  }

  function renderDemand () {
    var records = S.demand.records
    var candidates = S.demand.candidates
    var candidateNode = candidates.length
      ? h('div', { class: 'list' }, candidates.map(function (item) {
        var id = item.serviceListingId
        var checkbox = h('input', {
          type: 'checkbox',
          checked: Boolean(S.demand.selected[id]),
          onchange: function (event) { S.demand.selected[id] = event.target.checked }
        })
        return h('div', { class: 'row' },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, item.title || id),
            h('div', { class: 'row-meta' }, item.summary || ''),
            h('div', { class: 'row-meta' }, item.score !== null && item.score !== undefined ? ('score ' + item.score) : '')),
          h('div', { class: 'row-actions' }, checkbox))
      }))
      : h('div', { class: 'empty' }, t('demand.noCandidates'))
    var recordNode = records.length
      ? h('div', { class: 'list' }, records.map(function (item) {
        return h('div', { class: 'row' },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, item.title || item.listingId),
            h('div', { class: 'row-meta' }, item.listingId),
            h('div', { class: 'row-meta' }, (item.matchRunId ? (t('demand.matchId') + '：' + item.matchRunId) : t('demand.status') + '：' + item.status))),
          h('div', { class: 'row-actions' },
            item.matchRunId ? h('button', { class: 'btn small', onclick: function () { showMatch(item.matchRunId) } }, t('demand.openMatch')) : null,
            item.matchRunId ? h('button', {
              class: 'btn small ghost',
              onclick: function () {
                S.conv.matchRunId = item.matchRunId
                S.conv.items = null
                S.tab = 'conversations'
                render()
                loadConversations()
              }
            }, t('demand.openConversations')) : null,
            h('button', {
              class: 'btn small ghost',
              onclick: function () { findSuppliers(item.listingId) }
            }, t('demand.candidates'))))
      }))
      : h('div', { class: 'empty' }, t('demand.noRecords'))
    return h('div', { class: 'split' },
        h('div', null,
          h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, t('demand.form'))), demandForm()),
          S.demand.listingId ? h('div', { class: 'panel' },
            h('div', { class: 'panel-head' },
              h('h3', null, t('demand.candidates')),
              h('button', { class: 'btn small', onclick: function () { findSuppliers(S.demand.listingId) } }, t('common.refresh'))),
            h('div', { class: 'muted', style: 'margin-bottom:8px' }, t('demand.candidatesHint')),
            candidateNode,
            h('div', { class: 'form-actions' },
              h('button', { class: 'btn mint', disabled: S.busy, onclick: startMatch }, t('demand.startMatch')))) : null),
        h('div', { class: 'panel' },
          h('div', { class: 'panel-head' },
            h('h3', null, t('demand.records')),
            h('button', { class: 'btn small', onclick: loadRecords }, t('common.refresh'))),
          recordNode))
  }

  function serviceForm () {
    var cats = categoryOptions('SUPPLY').map(function (item) { return { value: item.value, label: item.label } })
    var categoryEmptyLabel = !cats.length && categoriesLoading('SUPPLY') ? t('common.loading') : t('common.none')
    var form = h('form', { onsubmit: function (event) { event.preventDefault(); createService(form) } },
      h('div', { class: 'form-grid' },
        inputField(t('service.titleField'), 'title', '', '', 'text'),
        selectField(t('service.category'), 'subcategoryId', [{ value: '', label: categoryEmptyLabel }].concat(cats), ''),
        textareaField(t('service.descField'), 'description', '', '', true),
        textareaField(t('service.price'), 'priceDescription', '例如：5 元/篇，发布当天结算', '', true),
        selectField(t('service.area'), 'serviceAreaMode', [
          { value: 'REMOTE', label: t('service.area.remote') },
          { value: 'NATIONWIDE', label: t('service.area.nationwide') },
          { value: 'REGION', label: t('service.area.region') },
          { value: 'RADIUS', label: t('service.area.radius') }
        ], 'REMOTE'),
        selectField(t('service.delivery'), 'deliveryMode', [
          { value: 'REMOTE', label: t('service.delivery.remote') },
          { value: 'ONSITE', label: t('service.delivery.onsite') },
          { value: 'HYBRID', label: t('service.delivery.hybrid') }
        ], 'REMOTE'),
        inputField(t('service.province'), 'province', '', '', 'text'),
        inputField(t('service.city'), 'city', '', '', 'text'),
        inputField('经度', 'longitude', '', '', 'number'),
        inputField('纬度', 'latitude', '', '', 'number'),
        inputField('半径（公里）', 'radiusKm', '', '', 'number'),
        selectField(t('demand.moneyMode'), 'moneyMode', [
          { value: 'NEGOTIABLE', label: t('money.NEGOTIABLE') },
          { value: 'FIXED', label: t('money.FIXED') },
          { value: 'STARTING', label: t('money.STARTING') },
          { value: 'RANGE', label: t('money.RANGE') }
        ], 'NEGOTIABLE'),
        inputField(t('demand.amountMin'), 'amountMin', '0', '', 'number'),
        inputField(t('demand.amountMax'), 'amountMax', '0', '', 'number'),
        inputField(t('demand.unit'), 'unitLabel', '元/次', '', 'text'),
        inputField(t('service.contactName'), 'contactName', '', '', 'text'),
        inputField(t('service.contactPhone'), 'contactPhone', '', '', 'tel'),
        inputField(t('service.contactWechat'), 'contactWechat', '', '', 'text'),
        inputField(t('service.contactEmail'), 'contactEmail', '', '', 'email')),
      h('div', { class: 'form-actions' },
        h('button', { class: 'btn primary', type: 'submit' }, t('service.savePublish')),
        h('span', { class: 'muted' }, 'AWCOIN · 发布后公开可见')))
    return form
  }

  async function createService (form) {
    if (S.busy) return
    var values = formValues(form)
    if (!values.subcategoryId) { toast('请选择服务类目', 'error'); return }
    S.busy = true
    try {
      var created = await apiPost('supply/draft', values)
      toast(t('service.draftSaved'), 'ok')
      if (await ask(t('service.publishConfirm', { title: created.title || values.title }))) {
        await apiPost('supply/publish', { listingId: created.listingId })
        toast(t('service.published'), 'ok')
      }
      form.reset()
      await loadMine()
    } catch (error) {
      fail(error)
    } finally {
      S.busy = false
      render()
    }
  }

  async function loadMine () {
    try {
      var data = await apiGet('supply/mine', {})
      S.service.mine = (data && data.items) || []
    } catch (error) {
      fail(error)
    } finally {
      render()
    }
  }

  function renderService () {
    var mine = S.service.mine
    var list = mine && mine.length
      ? h('div', { class: 'list' }, mine.map(function (item) {
        return h('div', { class: 'row' },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, pick(item, ['title'], t('common.none'))),
            h('div', { class: 'row-meta' }, pick(item, ['listingId', 'id'], '')),
            h('div', { class: 'row-meta' }, [pick(item, ['status'], ''), pick(item, ['province']), pick(item, ['city'])].filter(Boolean).join(' · '))),
          h('div', { class: 'row-actions' }, badge(pick(item, ['status'], ''), 'sky')))
      }))
      : h('div', { class: 'empty' }, S.service.mine ? t('service.noMine') : t('service.loadMine'))
    return h('div', { class: 'split' },
        h('div', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h3', null, t('service.form'))), serviceForm()),
        h('div', { class: 'panel' },
          h('div', { class: 'panel-head' },
            h('h3', null, t('service.mine')),
            h('button', { class: 'btn small', onclick: loadMine }, t('common.refresh'))),
          list))
  }

  async function loadConversations () {
    S.busy = true
    render()
    try {
      var data = await apiGet('conversations', { matchRunId: S.conv.matchRunId })
      S.conv.items = (data && data.items) || []
    } catch (error) {
      fail(error)
    } finally {
      S.busy = false
      render()
    }
  }

  function messageList (data) {
    var rows = []
    if (data && Array.isArray(data.messages)) rows = data.messages
    else if (data && Array.isArray(data.items)) rows = data.items
    else if (data && data.data && Array.isArray(data.data.messages)) rows = data.data.messages
    if (!rows.length) return h('div', { class: 'empty' }, t('common.empty'))
    return h('div', { class: 'messages' }, rows.map(function (item) {
      var sender = pick(item, ['senderName', 'role', 'sender', 'authorName', 'from'], '')
      var time = pick(item, ['createdAt', 'sentAt', 'time'], '')
      var body = pick(item, ['content', 'body', 'text', 'message'], '')
      return h('div', { class: 'message' },
        h('div', { class: 'msg-head' }, h('span', null, sender || '—'), h('span', null, time ? fmtDate(time) : '')),
        h('div', { class: 'msg-body' }, typeof body === 'string' ? body : JSON.stringify(body)))
    }))
  }

  async function openConversation (id) {
    if (!id) return
    try {
      var data = await apiGet('conversation', { id: id })
      S.conv.active = id
      S.conv.detail = data
      S.conv.preview = null
      renderConversationModal()
    } catch (error) {
      fail(error)
    }
  }

  function renderConversationModal () {
    var data = S.conv.detail || {}
    var matchRunId = pick(data, ['matchRunId'], S.conv.matchRunId)
    var area = h('textarea', { class: 'reply-area', placeholder: t('conv.reply') })
    var send = h('button', {
      class: 'btn primary',
      onclick: async function () {
        var content = area.value.trim()
        if (!content) { toast(t('conv.reply'), 'error'); return }
        if (!(await ask(t('conv.confirm', { content: content })))) return
        try {
          await apiPost('conversation/reply', { conversationId: S.conv.active, content: content })
          toast(t('conv.sent'), 'ok')
          area.value = ''
          await openConversation(S.conv.active)
          await loadConversations()
        } catch (error) {
          fail(error)
        }
      }
    }, t('conv.send'))
    var previewBox = h('div', { style: 'margin-top:14px' },
      h('div', { class: 'panel-head' },
        h('h3', null, t('conv.preview')),
        h('div', null,
          matchRunId ? h('button', {
            class: 'btn small',
            onclick: async function () {
              try {
                S.conv.preview = await apiPost('communication/create', { matchRunId: matchRunId })
                renderConversationModal()
              } catch (error) { fail(error) }
            }
          }, t('conv.generatePreview')) : null,
          matchRunId ? h('button', {
            class: 'btn small ghost',
            onclick: async function () {
              try {
                S.conv.preview = await apiGet('communication/preview', { matchRunId: matchRunId })
                renderConversationModal()
              } catch (error) { fail(error) }
            }
          }, t('common.refresh')) : null)),
      S.conv.preview
        ? h('div', null,
          h('div', { class: 'pre' }, JSON.stringify(S.conv.preview, null, 2)),
          h('div', { class: 'form-actions' },
            h('button', {
              class: 'btn mint',
              onclick: async function () {
                var version = Number(pick(S.conv.preview, ['previewVersion', 'version'], 0)) || 1
                if (!(await ask(t('conv.previewConfirm', { version: version })))) return
                try {
                  await apiPost('communication/confirm', { matchRunId: matchRunId, previewVersion: version })
                  toast(t('common.saved'), 'ok')
                } catch (error) { fail(error) }
              }
            }, t('conv.confirmPreview'))))
        : h('div', { class: 'muted' }, t('conv.noPreview')))
    openModal(t('conv.title'), h('div', null,
      kvRows(data, [['conversationId', 'ID'], ['matchRunId', t('demand.matchId')], ['listingTitle', t('demand.recordTitle')]]),
      h('div', { style: 'margin-top:12px' }, h('div', { class: 'muted' }, t('conv.messages')), messageList(data)),
      h('div', { style: 'margin-top:12px' }, h('div', { class: 'muted' }, t('conv.reply')), area),
      h('div', { class: 'form-actions' }, send),
      previewBox))
  }

  function renderConversations () {
    var items = S.conv.items
    var rows = items && items.length
      ? h('div', { class: 'list' }, items.map(function (item) {
        var id = pick(item, ['conversationId', 'id'], '')
        var title = pick(item, ['listingTitle', 'title', 'subject', 'demandTitle'], id)
        var matchRunId = pick(item, ['matchRunId'], '')
        return h('div', { class: 'row' },
          h('div', { class: 'row-main' },
            h('div', { class: 'row-title' }, title),
            h('div', { class: 'row-meta' }, [id, fmtDate(pick(item, ['updatedAt', 'createdAt'], ''))].filter(Boolean).join(' · ')),
            matchRunId ? h('div', { class: 'row-tags' },
              h('span', { class: 'badge sky mono' }, t('demand.matchId') + ' · ' + matchRunId)) : null),
          h('div', { class: 'row-actions' },
            h('button', { class: 'btn small', onclick: function () { openConversation(id) } }, t('common.view'))))
      }))
      : S.conv.items ? h('div', { class: 'empty' }, t('conv.empty')) : loadingBlock()
    var input = h('input', { placeholder: t('conv.matchFilter'), 'aria-label': t('conv.matchFilter'), value: S.conv.matchRunId, style: 'min-width:260px' })
    return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' }, input,
          h('button', {
            class: 'btn primary',
            onclick: function () { S.conv.matchRunId = input.value.trim(); loadConversations() }
          }, t('conv.refresh')),
          h('span', { class: 'spacer' }),
          h('span', { class: 'muted' }, items ? String(items.length) : '')),
        rows)
  }

  function renderSettings () {
    var status = S.status || {}
    var source = status.source === 'file' ? t('settings.sourceFile')
      : status.source ? t('settings.sourceEnv') : t('common.none')
    var appearancePanel = h('div', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h3', null, t('settings.appearance'))),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' },
          h('label', null, t('settings.appearance')),
          h('select', {
            value: S.appearance,
            onchange: function (event) {
              S.appearance = event.target.value
              applyTheme()
              apiPost('appearance', { value: S.appearance }).then(function (data) {
                S.status = { ...(S.status || {}), appearance: data.appearance }
                render()
              }).catch(function (error) { fail(error) })
            }
          }, ['follow', 'light', 'dark'].map(function (value) {
            return h('option', { value: value, selected: S.appearance === value }, t('appearance.' + value))
          })),
          h('div', { class: 'hint' }, t('settings.appearanceHint')))))
    var panel = h('div', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h3', null, t('settings.title'))),
      h('p', { class: 'muted' }, t('settings.desc')),
      h('div', { class: 'stat-grid' },
        h('div', { class: 'stat' }, h('div', { class: 'label' }, t('settings.masked')), h('div', { class: 'value' }, status.maskedKey || t('settings.notConfigured'))),
        h('div', { class: 'stat' }, h('div', { class: 'label' }, t('settings.source')), h('div', { class: 'value', style: 'font-size:14px' }, source)),
        h('div', { class: 'stat' }, h('div', { class: 'label' }, t('settings.baseUrl')),
          h('div', { class: 'value', style: 'font-size:13px;overflow-wrap:anywhere' },
            PLATFORM_SITES.map(function (url, index) {
              return [index > 0 ? ' / ' : null, h('a', { href: url, target: '_blank', rel: 'noreferrer noopener' }, url)]
            }))),
        h('div', { class: 'stat' }, h('div', { class: 'label' }, t('settings.shared')), h('div', { class: 'value', style: 'font-size:14px' }, status.keySharedWith || 'AIPDD API Key'))),
      h('div', { class: 'notice', style: 'margin-top:14px' }, t('settings.manage')))
    return h('div', null, appearancePanel, panel)
  }

  async function init () {
    try {
      await loadStatus()
    } catch (error) {
      S.status = { configured: false }
      S.gateError = error.message || t('common.error')
    }
    S.loading = false
    render()
  }

  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return
    if (event.data && event.data.type === 'awbotdsh-supply:theme-vars' && event.data.vars && typeof event.data.vars === 'object') {
      Object.keys(event.data.vars).forEach(function (name) {
        var value = event.data.vars[name]
        if (typeof value === 'string' && value) document.documentElement.style.setProperty(name, value)
      })
      return
    }
    if (event.data && event.data.type === 'awbotdsh:theme' && (event.data.appearance === 'light' || event.data.appearance === 'dark')) {
      S.hostTheme = event.data.appearance
      applyTheme()
      return
    }
    if (!event.data || event.data.type !== 'awbotdsh-supply:locale') return
    S.locale = event.data.locale === 'en' ? 'en' : 'zh'
    if (!S.loading) render()
  })

  function announceReady () {
    try { window.parent.postMessage({ type: 'awbotdsh-supply:ready' }, window.location.origin) } catch (error) { /* 独立打开时没有父窗口 */ }
  }
  window.addEventListener('load', announceReady)
  if (document.readyState === 'complete') announceReady()
  void init()
})()
