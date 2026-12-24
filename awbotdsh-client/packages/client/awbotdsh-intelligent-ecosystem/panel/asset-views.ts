// 智慧分析·资产分析五个工具的面板视图：资产研究 / 组合与策略 / 信贷组合 / 信用建模 / 链上资产（RWA）。
// 全部为无状态确定性计算：界面把行情、持仓、台账、样本、结构等贴在请求体里，走 /api/intelligent-work/asset/* 算完原样返回，不落库、不联网。
// 重能力（全量优化 / 回测 / 训练 / 现金流引擎）按方案走 Agent 技能包，不在面板内实现。
(function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    var h = kit.h
    var t = kit.t
    var api = kit.api
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var render = kit.render
    var formatTime = kit.formatTime
    var showModal = kit.showModal

    /** 复制文本到剪贴板；失败时提示用户手动选择。 */
    function copyText (value: string): void {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(function () { toast(t('asset.copied'), 'ok') }, function () { toast(t('asset.copyFailed'), 'error') })
        return
      }
      toast(t('asset.copyFailed'), 'error')
    }

    // 当前工具、每个工具的活动页签与分组、上一次计算结果与忙碌标记；network 是「从网络下载」的独立状态。
    var A: any = { tool: 'asset-research', tab: {}, group: {}, groupTabs: {}, result: {}, busy: false, network: { busy: false, result: null, error: '' } }

    // AI 分析：每个工具一份草稿（提示词、模型、已选素材）与最近一次回答。
    var AI: any = { draft: {}, answer: {}, busy: false, error: '' }

    function aiDraft () {
      if (!AI.draft[A.tool]) AI.draft[A.tool] = { prompt: '', parserSelection: null, files: [] }
      return AI.draft[A.tool]
    }

    // 五种分析类型共用一套页面：选类型只切换说明、页签与计算动作，不再各占一个入口。
    // 页签多的类型（资产研究）再按分组收拢：分组只影响页签可见范围，不改变计算动作。
    var GROUPS: Record<string, string> = {
      quote: 'asset.groupQuote',
      fundamental: 'asset.groupFundamental',
      valuation: 'asset.groupValuation',
      market: 'asset.groupMarket',
    }
    var TYPES: Array<{ id: string; title: string; desc: string; tabs: Array<{ key: string; label: string; group?: string }> }> = [
      {
        id: 'asset-research', title: t('nav.assetResearch'), desc: t('asset.researchDesc'),
        tabs: [
          { key: 'metrics', label: t('asset.tabMetrics'), group: 'quote' },
          { key: 'correlation', label: t('asset.tabCorrelation'), group: 'quote' },
          { key: 'stock-corr', label: t('asset.tabStockCorr'), group: 'quote' },
          { key: 'kline', label: t('asset.tabKline'), group: 'quote' },
          { key: 'concentration', label: t('asset.tabConcentration'), group: 'quote' },
          { key: 'fund-flow', label: t('asset.tabFundFlow'), group: 'quote' },
          { key: 'finance', label: t('asset.tabFinance'), group: 'fundamental' },
          { key: 'boards', label: t('asset.tabBoards'), group: 'fundamental' },
          { key: 'trade-rules', label: t('asset.tabTradeRules'), group: 'fundamental' },
          { key: 'news', label: t('asset.tabNews'), group: 'fundamental' },
          { key: 'valuation', label: t('asset.tabValuation'), group: 'valuation' },
          { key: 'val-analysis', label: t('asset.tabValAnalysis'), group: 'valuation' },
          { key: 'graham', label: t('asset.tabGraham'), group: 'valuation' },
          { key: 'screening', label: t('asset.tabScreening'), group: 'market' },
          { key: 'screen-list', label: t('asset.tabScreenList'), group: 'market' },
          { key: 'sizing', label: t('asset.tabSizing'), group: 'market' },
          { key: 'biz-query', label: t('asset.tabBizQuery'), group: 'market' },
          { key: 'price-trend', label: t('asset.tabPriceTrend'), group: 'market' },
          { key: 'catalyst', label: t('asset.tabCatalyst'), group: 'market' },
          { key: 'import', label: t('asset.tabImport'), group: 'market' },
        ],
      },
      {
        id: 'portfolio', title: t('nav.portfolio'), desc: t('asset.portfolioDesc'),
        tabs: [
          { key: 'optimize', label: t('asset.tabOptimize') },
          { key: 'rebalance', label: t('asset.tabRebalance') },
          { key: 'frontier', label: t('asset.tabFrontier') },
          { key: 'risk-contrib', label: t('asset.tabRiskContrib') },
          { key: 'fusion', label: t('asset.tabFusion') },
        ],
      },
      {
        id: 'credit', title: t('nav.credit'), desc: t('asset.creditDesc'),
        tabs: [
          { key: 'profile', label: t('asset.tabProfile') },
          { key: 'transition', label: t('asset.tabTransition') },
          { key: 'lgd', label: t('asset.tabLgd') },
          { key: 'commerce', label: t('asset.tabCommerce') },
        ],
      },
      {
        id: 'credit-model', title: t('nav.creditModel'), desc: t('asset.modelDesc'),
        tabs: [
          { key: 'scorecard', label: t('asset.tabScorecard') },
          { key: 'monitor', label: t('asset.tabMonitor') },
          { key: 'abs', label: t('asset.tabAbs') },
          { key: 'red-flags', label: t('asset.tabRedFlags') },
          { key: 'moat', label: t('asset.tabMoat') },
        ],
      },
      {
        id: 'rwa', title: t('nav.rwa'), desc: t('asset.rwaDesc'),
        tabs: [{ key: 'profile', label: t('asset.tabRwaProfile') }],
      },
    ]

    // —— 输入控件 ——
    // —— 输入草稿：按字段 id 记住用户输入，重渲染（切换页签、填示例）后不丢。
    var DRAFT: any = {}

    function remember (id, value) { DRAFT[id] = value }

    function textField (label, id, value, placeholder) {
      var seed = DRAFT[id] !== undefined ? DRAFT[id] : (value || '')
      var input = h('input', { type: 'text', id: id, placeholder: placeholder || '' })
      input.value = seed
      // input 与 change 都记：粘贴后不点别处直接切换页签时也不丢。
      var save = function () { remember(id, input.value) }
      input.addEventListener('input', save)
      input.addEventListener('change', save)
      return h('div', { class: 'field' }, h('label', { for: id }, label), input)
    }

    function areaField (label, id, placeholder) {
      var area = h('textarea', { id: id, rows: 5, placeholder: placeholder || '' })
      area.value = DRAFT[id] !== undefined ? DRAFT[id] : ''
      area.addEventListener('input', function () { remember(id, area.value) })
      return h('div', { class: 'field full' }, h('label', { for: id }, label), area)
    }

    function selectField (label, id, options, value) {
      var seed = DRAFT[id] !== undefined ? DRAFT[id] : value
      var node = h('select', { id: id })
      options.forEach(function (option) { node.appendChild(h('option', { value: option.value, selected: option.value === seed }, option.label)) })
      node.addEventListener('change', function () { remember(id, node.value) })
      return h('div', { class: 'field' }, h('label', { for: id }, label), node)
    }

    function fieldVal (id) {
      var node = document.getElementById(id) as any
      return node ? node.value : ''
    }

    // JSON 输入解析：空串按缺省值；非法 JSON 抛错交给调用方提示。
    function parseJson (id, fallback) {
      var raw = (fieldVal(id) || '').trim()
      if (!raw) return fallback
      return JSON.parse(raw)
    }

    // 数组字段：非数组（如误贴了个对象或纯数字）直接抛错，错误提示会带上可照抄的示例。
    function parseList (id) {
      var value = parseJson(id, [])
      if (!Array.isArray(value)) throw new Error('需要一个 JSON 数组，例如 [1, 2, 3] 或 [{"k": 1}]')
      return value
    }

    // 数值数组：后端会把非数值静默当 0，这里先拦下并指出第几项，避免“算出来全是 0”。
    function parseNumbers (id, label) {
      var value = parseList(id)
      value.forEach(function (item, index) {
        if (!Number.isFinite(Number(item))) throw new Error((label || id) + '[' + index + '] = ' + JSON.stringify(item) + '，需要数值')
      })
      return value.map(Number)
    }

    // 对象数组：每项必须是对象（链上资产这类输入误贴一个对象或标量时给出字段名）。
    function parseListOf (id, label) {
      var value = parseList(id)
      value.forEach(function (item, index) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error((label || id) + '[' + index + '] 需要一个对象')
      })
      return value
    }

    function csvList (id) {
      return (fieldVal(id) || '').split(',').map(function (item) { return item.trim() }).filter(Boolean)
    }

    // 数组字段为空时后端只会返回一屏 null：本地先拦住，并提示先粘贴数据。
    function requireList (value) {
      return Array.isArray(value) && value.length > 0
    }

    function stopEmpty () {
      A.error = t('asset.empty')
      render()
    }

    // 统一的 JSON 解析失败提示：前缀走 i18n，后缀保留解析器原文（多带行列位置）。
    function fail (error) {
      A.error = t('asset.invalidJson') + (error && error.message ? error.message : String(error))
      render()
    }

    function numVal (id, fallback) {
      var parsed = Number(fieldVal(id))
      return Number.isFinite(parsed) ? parsed : fallback
    }

    // 数字字段：留空用缺省值；填了但不是有限数时提示字段名与原值并返回 undefined，由调用方中止计算。
    function numChecked (id, label, fallback) {
      var raw = (fieldVal(id) || '').trim()
      if (!raw) return fallback
      var parsed = Number(raw)
      if (!Number.isFinite(parsed)) {
        A.error = t('common.error') + ': ' + label + ' = ' + raw
        return undefined
      }
      return parsed
    }

    // —— 通用结果渲染：数字/布尔成行、对象数组成表、嵌套递归 ——
    function fmt (value) {
      if (typeof value === 'number') {
        // 非有限数（NaN / Infinity / -Infinity）是计算结果缺失，不是数值：按「—」显示，避免出现 "NaN"。
        if (!Number.isFinite(value)) return t('common.none')
        return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6)
      }
      return String(value)
    }

    function scalar (value) {
      return value === null || ['string', 'number', 'boolean'].indexOf(typeof value) >= 0
    }

    function renderValue (value, depth) {
      if (scalar(value)) return h('div', { class: 'asset-scalar' }, value === null || value === '' ? t('common.none') : fmt(value))
      if (Array.isArray(value)) {
        if (!value.length) return h('div', { class: 'muted' }, t('common.none'))
        var allObjects = value.every(function (item) { return item && typeof item === 'object' && !Array.isArray(item) })
        if (allObjects && depth < 2) return renderArrayTable(value)
        if (value.every(scalar)) return h('div', { class: 'asset-list' }, value.map(function (item) { return h('span', { class: 'chip' }, truncateText(fmt(item))) }))
        return h('div', { class: 'asset-nested' }, value.map(function (item) { return renderValue(item, depth + 1) }))
      }
      // 普通对象：键值行
      var keys = Object.keys(value)
      if (!keys.length) return h('div', { class: 'muted' }, t('common.none'))
      return h('div', { class: 'kv-list' }, keys.map(function (key) {
        var cell = value[key]
        return h('div', { class: 'kv-row' }, h('div', { class: 'kv-key' }, key), h('div', { class: 'kv-cell' }, scalar(cell) ? fmt(cell) : renderValue(cell, depth + 1)))
      }))
    }

    // 大表格只渲染前若干行：整段结果仍是完整数据（保存 / 导出不受影响），只是不把几千行全塞进 DOM。
    var TABLE_ROW_LIMIT = 200
    var CELL_TEXT_LIMIT = 400

    /** 长文本单元格截断：保留开头，末尾注明总长度，提示可保存后查看完整内容。 */
    function truncateText (value) {
      var text = value === undefined || value === null ? '' : String(value)
      return text.length > CELL_TEXT_LIMIT ? text.slice(0, CELL_TEXT_LIMIT) + '…（' + text.length + '）' : text
    }

    function renderArrayTable (rows) {
      var columns: any[] = []
      var seen: Record<string, boolean> = {}
      rows.forEach(function (row) { Object.keys(row).forEach(function (key) { seen[key] = true }) })
      Object.keys(seen).forEach(function (key) {
        columns.push({
          title: key,
          render: function (row) {
            var cell = row[key]
            if (scalar(cell)) return cell === null || cell === '' ? t('common.none') : fmt(cell)
            if (Array.isArray(cell)) return String(cell.length) + ' ' + t('common.items')
            return truncateText(JSON.stringify(cell))
          },
        })
      })
      return h('div', null,
        table(columns, rows.slice(0, TABLE_ROW_LIMIT), t('common.none')),
        // 截断必须可见：否则用户以为只有 200 行。完整数据仍在结果里，可保存后查看。
        rows.length > TABLE_ROW_LIMIT ? h('div', { class: 'muted' }, '仅显示前 ' + TABLE_ROW_LIMIT + ' 行（共 ' + rows.length + ' 行），完整结果可保存后查看') : null)
    }

    function resultBox (data) {
      return resultBoxTitled(data, t('asset.result'))
    }

    /** 结果框：标题 + 复制 / 保存 / 另存 CSV（表格类结果直接进 Excel）。 */
    function resultBoxTitled (data, title) {
      return h('div', { class: 'asset-result' },
        h('div', { class: 'toolbar' },
          h('h3', null, title),
          h('button', { class: 'btn small', onclick: function () { copyText(JSON.stringify(data, null, 2)) } }, t('asset.copyResult')),
          h('button', { class: 'btn small', onclick: function () { saveRecord(data) } }, t('asset.saveResult')),
          h('button', { class: 'btn small', onclick: function () { exportCsv(data, title) } }, t('asset.exportCsv'))),
        renderValue(data, 0))
    }

    /**
     * 结果转 CSV：取结果里第一组对象行（顶层数组，或对象下第一个对象数组），
     * 表头是各行键的并集；标量/嵌套值写成 JSON，缺少的单元格留空。
     */
    function toCsv (data): string {
      var rows: any[] | null = null
      if (Array.isArray(data) && data.length && data.every(function (item) { return item && typeof item === 'object' && !Array.isArray(item) })) {
        rows = data
      } else if (data && typeof data === 'object' && !Array.isArray(data)) {
        var keys = Object.keys(data)
        for (var index = 0; index < keys.length; index += 1) {
          var candidate = data[keys[index]]
          if (Array.isArray(candidate) && candidate.length && candidate.every(function (item) { return item && typeof item === 'object' && !Array.isArray(item) })) {
            rows = candidate
            break
          }
        }
      }
      // 没有对象行时退化成单行的键值表，保证导出永远可用。
      if (!rows) {
        var flat = data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data }
        rows = [flat]
      }
      var columns: string[] = []
      rows.forEach(function (row) {
        Object.keys(row).forEach(function (key) { if (columns.indexOf(key) < 0) columns.push(key) })
      })
      var cell = function (value): string {
        if (value === undefined || value === null) return ''
        var raw = typeof value === 'object' ? JSON.stringify(value) : String(value)
        return /[",\n\r]/.test(raw) ? '"' + raw.replace(/"/g, '""') + '"' : raw
      }
      return [columns.join(',')].concat(rows.map(function (row) {
        return columns.map(function (key) { return cell(row[key]) }).join(',')
      })).join('\n')
    }

    function exportCsv (data, title) {
      try {
        var name = 'insight-' + A.tool + '-' + actionKey() + '.csv'
        // BOM：Excel 打开中文表头不乱码。
        var blob = new Blob(['\ufeff' + toCsv(data)], { type: 'text/csv;charset=utf-8' })
        var url = URL.createObjectURL(blob)
        var link = document.createElement('a')
        link.href = url
        link.download = name
        document.body.appendChild(link)
        link.click()
        link.remove()
        setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
        toast(t('asset.exported', { name: name }), 'ok')
      } catch (error) { toast(t('asset.exportFailed'), 'error') }
    }

    // —— 分析记录：本机留存最近的计算结果，可回看 / 删除 / 导出（不落库、不联网） ——
    var RECORD_KEY = 'insight.asset.records'
    var RECORD_LIMIT = 50

    function loadRecords () {
      try {
        var parsed = JSON.parse(window.localStorage.getItem(RECORD_KEY) || '[]')
        return Array.isArray(parsed) ? parsed : []
      } catch (error) { return [] }
    }

    function persistRecords (list) {
      try { window.localStorage.setItem(RECORD_KEY, JSON.stringify(list.slice(0, RECORD_LIMIT))) } catch (error) { toast(t('asset.storageUnavailable'), 'error') }
    }

    // 记录 id：同一毫秒内连点两次「保存结果」时 Date.now() 相同，只用时间戳会让两条记录共用一个 id，
    // 删除其一就两条一起没了；补一个进程内自增序号保证唯一。
    var recordSeq = 0

    function saveRecord (data) {
      var list = loadRecords()
      recordSeq += 1
      list.unshift({ id: String(Date.now()) + '-' + String(recordSeq), tool: A.tool, tab: actionKey(), at: new Date().toISOString(), data: data })
      persistRecords(list)
      toast(t('asset.saved'), 'ok')
      render()
    }

    function recordsSection () {
      var rows = loadRecords().filter(function (row) { return row.tool === A.tool })
      if (!rows.length) return null
      return h('div', { class: 'panel' },
        h('h3', null, t('asset.records')),
        h('div', { class: 'record-list' }, rows.map(function (row) {
          return h('div', { class: 'record-row' },
            h('span', { class: 'record-title' }, (row.tab || '') + ' · ' + formatTime(row.at)),
            h('div', { class: 'toolbar' },
              h('button', { class: 'btn small', onclick: function () { A.result[A.tool + ':' + actionKey()] = row.data; render() } }, t('asset.view')),
              h('button', { class: 'btn small', onclick: function () { exportRecord(row) } }, t('asset.export')),
              h('button', { class: 'btn small danger', onclick: function () {
                persistRecords(loadRecords().filter(function (item) { return item.id !== row.id }))
                render()
              } }, t('common.delete'))))
        })))
    }

    function exportRecord (row) {
      try {
        var blob = new Blob([JSON.stringify(row, null, 2)], { type: 'application/json' })
        var url = URL.createObjectURL(blob)
        var link = document.createElement('a')
        link.href = url
        link.download = 'insight-' + row.tool + '-' + row.id + '.json'
        document.body.appendChild(link)
        link.click()
        link.remove()
        setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
      } catch (error) { toast(t('asset.exportFailed'), 'error') }
    }

    // —— 从网络下载：按内容摘要从 P2P 成员分片取回，只写本机插件下载目录 ——
    // 与 Agent 工具 `intelligent_work_asset_network_download` 走同一条所有者动作：
    // `/api/intelligent-work/assets` 只接受 POST，动作名放在请求体 `action` 里（`networkDownload`）。
    // 逐片与整包都校验 SHA-256，成功返回落盘路径 / 字节数 / 分片数，失败给可行动的下一步。
    var SHA256_HEX = /^[0-9a-f]{64}$/i

    /** 底层错误补一句可行动的下一步；未识别的错误原样显示。 */
    function networkErrorText (error) {
      var detail = (error && error.message ? String(error.message) : String(error)).trim() || t('common.error')
      if (/尚未启动|未启动|not started|unavailable|no dht|P2P 公共服务|awbotdshp2p/i.test(detail)) return detail + ' ' + t('asset.networkHintP2P')
      if (/未找到|没有成员|没有该文件|可用记录|no peers|no record|not found|no active/i.test(detail)) return detail + ' ' + t('asset.networkHintSource')
      if (/sha|hash|校验|mismatch|corrupt/i.test(detail)) return detail + ' ' + t('asset.networkHintVerify')
      return detail
    }

    function startNetworkDownload (sha, version, destination) {
      A.network.busy = true
      A.network.error = ''
      A.network.result = null
      render()
      var payload: any = { action: 'networkDownload', fileSha256: sha }
      if (version !== undefined) payload.version = version
      if (destination) payload.destination = destination
      api('assets', payload).then(function (data) {
        A.network.result = data || null
      }).catch(function (error) {
        A.network.error = networkErrorText(error)
      }).then(function () {
        A.network.busy = false
        render()
      })
    }

    /** 二次确认：先把摘要、版本、落盘范围摊开给用户看一眼，确认后才发请求。 */
    function confirmNetworkDownload (sha, version, destination) {
      showModal(t('asset.networkConfirmTitle'), h('div', { class: 'kv-list' },
        h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkSha')),
          h('div', { class: 'kv-cell' }, sha)),
        version !== undefined ? h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkVersion')),
          h('div', { class: 'kv-cell' }, String(version))) : null,
        h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkDestination')),
          h('div', { class: 'kv-cell' }, destination || t('asset.networkAutoName'))),
        h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkScope')),
          h('div', { class: 'kv-cell' }, t('asset.networkNote'))),
      ), [
        { label: t('common.cancel') },
        {
          label: t('asset.networkConfirm'),
          kind: 'primary',
          onClick: function (close) { close(); startNetworkDownload(sha, version, destination) },
        },
      ])
    }

    /** 提交前校验：摘要必须是 64 位十六进制，版本要么留空要么是正整数。 */
    function submitNetworkDownload () {
      var sha = (fieldVal('n-sha') || '').trim().toLowerCase()
      var versionText = (fieldVal('n-version') || '').trim()
      var destination = (fieldVal('n-dest') || '').trim()
      A.network.error = ''
      A.network.result = null
      if (!SHA256_HEX.test(sha)) {
        A.network.error = t('asset.networkShaInvalid')
        return render()
      }
      var version: any
      if (versionText) {
        version = Math.floor(Number(versionText))
        if (!Number.isInteger(version) || version <= 0) {
          A.network.error = t('asset.networkVersionInvalid')
          return render()
        }
      }
      confirmNetworkDownload(sha, version, destination)
    }

    function networkResultBox (result) {
      var rows = [
        h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkPath')),
          h('div', { class: 'kv-cell' }, String(result.path || t('common.none')))),
        h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkBytes')),
          h('div', { class: 'kv-cell' }, fmt(Number(result.bytes) || 0) + ' ' + t('asset.bytesUnit'))),
        h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkPieces')),
          h('div', { class: 'kv-cell' }, fmt(Number(result.pieces) || 0))),
      ]
      if (result.endpoint) {
        rows.push(h('div', { class: 'kv-row' },
          h('div', { class: 'kv-key' }, t('asset.networkEndpoint')),
          h('div', { class: 'kv-cell' }, String(result.endpoint))))
      }
      return h('div', { class: 'asset-result' },
        h('div', { class: 'toolbar' }, h('h3', null, t('asset.networkResult'))),
        h('div', { class: 'kv-list' }, rows))
    }

    function networkSection () {
      var busy = A.network.busy
      return h('section', { class: 'panel asset-network' },
        h('div', { class: 'toolbar' }, h('h3', null, t('asset.networkTitle'))),
        h('p', { class: 'muted' }, t('asset.networkNote')),
        h('div', { class: 'row asset-network-fields' },
          textField(t('asset.networkSha'), 'n-sha', '', t('asset.networkShaPlaceholder')),
          textField(t('asset.networkVersion'), 'n-version', '', '1'),
          textField(t('asset.networkDestination'), 'n-dest', '', 'reports/q3.pdf')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', disabled: busy, onclick: function () { submitNetworkDownload() } }, busy ? t('asset.networkDownloading') : t('asset.networkDownload'))),
        A.network.error ? h('div', { class: 'notice error', role: 'alert' }, A.network.error) : null,
        A.network.result ? networkResultBox(A.network.result) : null)
    }

    // 计算动作：POST → 存结果 → render；失败留错误提示。后端只认 asset/ 前缀。
    // quiet 用于同一页签连算多个动作：不各自切换忙碌态与重渲染，由调用方统一收尾。
    // slot 区分同一页签下的多份结果（缺省与页签同名），避免后算的覆盖先算的。
    function compute (action, payload, options?) {
      var opts = options || {}
      var slot = opts.slot || actionKey()
      if (!opts.quiet && A.busy) return
      if (!opts.quiet) { A.busy = true; A.error = ''; render() }
      var path = action.indexOf('asset/') === 0 ? action : 'asset/' + action
      var request = api(path, payload).then(function (data) {
        A.result[A.tool + ':' + slot] = data
      }).catch(function (error) {
        A.error = error && error.message ? error.message : String(error)
      })
      if (opts.quiet) return request
      request.then(function () { A.busy = false; render() })
    }

    /** 同一页签连算多个动作：合并成一次忙碌态与重渲染，各结果存到各自的 slot。 */
    function computeAll (requests) {
      if (A.busy) return
      A.busy = true
      A.error = ''
      render()
      Promise.all(requests.map(function (item) { return compute(item[0], item[1], { quiet: true, slot: item[2] }) })).then(function () {
        A.busy = false
        render()
      })
    }

    function actionKey () {
      return A.tab[A.tool] || 'main'
    }

    function lastResult () {
      return A.result && A.result[A.tool + ':' + actionKey()]
    }

    function notice () {
      return A.error ? h('div', { class: 'notice error' }, A.error) : null
    }

    function hint () {
      return h('p', { class: 'muted' }, t('asset.note'))
    }

    // 示例数据：按字段 id 给一组可跑的演示值；「填入示例」把它们写进草稿再重渲染。
    var SAMPLE: Record<string, string> = {
      'a-prices': '[12.4, 12.9, 13.1, 12.7, 13.5, 14.0, 13.6, 14.2, 13.9, 14.8]',
      'a-benchmark': '[10.0, 10.2, 10.1, 10.4, 10.5, 10.3, 10.7, 10.8, 10.6, 11.0]',
      'a-series': '[[1,2,3,4,5],[2,4,5,7,8],[1,1,2,3,4]]',
      'a-weights': '[0.4, 0.25, 0.2, 0.1, 0.05]',
      'a-imp-columns': 'symbol,tradeDate,close,volume',
      'a-imp-rows': '[{"symbol":"600519","tradeDate":"2026-12-01","close":1600,"volume":1200},{"symbol":"600519","tradeDate":"2026-12-02","close":1620,"volume":1500}]',
      'p-weights': '[0.33,0.33,0.34]',
      'p-returns': '[0.08,0.05,0.12]',
      'p-cov': '[[0.04,0.01,0.02],[0.01,0.02,0.01],[0.02,0.01,0.09]]',
      'f-returns': '[0.08,0.05,0.12]',
      'f-cov': '[[0.04,0.01,0.02],[0.01,0.02,0.01],[0.02,0.01,0.09]]',
      'c-loans': '[{"loanId":"L1","industry":"制造","region":"华东","balance":1000000,"dpd":0,"stage":"1","collateralValue":800000},{"loanId":"L2","industry":"地产","region":"华北","balance":2000000,"dpd":120,"stage":"3"},{"loanId":"L3","industry":"制造","region":"华南","balance":500000,"dpd":35,"stage":"2","collateralValue":300000}]',
      'ct-prev': '[{"loanId":"L1","stage":"1"},{"loanId":"L2","stage":"2"},{"loanId":"L3","stage":"2"}]',
      'ct-cur': '[{"loanId":"L1","stage":"2"},{"loanId":"L2","stage":"3"},{"loanId":"L3","stage":"1"}]',
      's-samples': '[{"age":35,"income":8000,"hist":2,"label":0},{"age":22,"income":4000,"hist":1,"label":1},{"age":48,"income":12000,"hist":3,"label":0},{"age":27,"income":5000,"hist":0,"label":1},{"age":41,"income":9000,"hist":2,"label":0},{"age":30,"income":6000,"hist":1,"label":1}]',
      'm-samples': '[{"age":35,"income":8000,"hist":2,"label":0},{"age":22,"income":4000,"hist":1,"label":1},{"age":48,"income":12000,"hist":3,"label":0},{"age":27,"income":5000,"hist":0,"label":1},{"age":41,"income":9000,"hist":2,"label":0},{"age":30,"income":6000,"hist":1,"label":1}]',
      'm-features': 'age,income,hist',
      'm-label': 'label',
      'b-tranches': '[{"name":"Senior","balance":80000000,"rate":0.05,"seniority":1},{"name":"Mezz","balance":15000000,"rate":0.08,"seniority":2},{"name":"Equity","balance":5000000,"rate":0.12,"seniority":3}]',
      'r-assets': '[{"tokenId":"1","symbol":"ParcelA","referenceValue":1000,"maxPriceDeviation":0.1,"maxLtv":0.6}]',
      'r-vals': '[{"tokenId":"1","source":"oracleA","value":1000,"confidence":0.9,"valuedAt":"2026-12-01"},{"tokenId":"1","source":"oracleB","value":930,"confidence":0.6,"valuedAt":"2026-11-20"}]',
      'r-quotes': '[{"tokenId":"1","price":980,"timestamp":"2026-12-03","duration":86400,"referencePrice":1000,"priceCap":1100}]',
      'r-settle': '[{"tokenId":"1","price":970,"payoff":500,"collateralValue":900,"settledAt":"2026-12-04"}]',
    }

    function fillSample () {
      Object.keys(SAMPLE).forEach(function (id) { DRAFT[id] = SAMPLE[id] })
      render()
    }

    // 统一空态：说明 + 「填入示例」；示例只在有可填字段时出现。
    function emptyState () {
      return h('div', { class: 'empty-state' },
        h('p', { class: 'muted' }, t('asset.empty')),
        h('button', { class: 'btn small', onclick: fillSample }, t('asset.loadSample')))
    }

    function computeBar (onCompute) {
      return h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', disabled: A.busy, onclick: onCompute }, A.busy ? t('asset.computing') : t('asset.compute')))
    }

    // —— 工具一：资产研究 ——
    function metricsTab () {
      return h('div', null,
        areaField(t('asset.prices'), 'a-prices', '[12.4, 12.9, 13.1, 12.7, 13.5, 14.0, 13.6]'),
        areaField(t('asset.benchmark'), 'a-benchmark', '可选：基准价格序列（同长度 JSON 数组），填了才出超额收益 / Beta / Alpha / 信息比率'),
        computeBar(function () {
          var prices, benchmark
          try { prices = parseList('a-prices'); benchmark = parseJson('a-benchmark', []) } catch (error) { return fail(error) }
          if (!requireList(prices)) return stopEmpty()
          compute('asset/metrics', { prices: prices, benchmark: benchmark })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function correlationTab () {
      return h('div', null,
        areaField(t('asset.series'), 'a-series', '[[1,2,3,4],[2,4,5,7],[1,1,2,3]]'),
        computeBar(function () {
          var series
          try { series = parseList('a-series') } catch (error) { return fail(error) }
          if (!requireList(series)) return stopEmpty()
          compute('asset/correlation', { series: series })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function concentrationTab () {
      return h('div', null,
        areaField(t('asset.weights'), 'a-weights', '[0.4, 0.25, 0.2, 0.1, 0.05]'),
        h('div', { class: 'row' },
          textField(t('asset.topN'), 'a-topn', '5', '5'),
          textField(t('asset.bootstrapSamples'), 'a-samples', '', '自助抽样次数（可选）'),
          textField(t('asset.bootstrapSeed'), 'a-seed', '', '随机种子（可选）')),
        computeBar(function () {
          var weights
          try { weights = parseNumbers('a-weights', t('asset.weights')) } catch (error) { return fail(error) }
          if (!requireList(weights)) return stopEmpty()
          var topN = numChecked('a-topn', t('asset.topN'), 5)
          var samples = numChecked('a-samples', t('asset.bootstrapSamples'), undefined)
          var seed = numChecked('a-seed', t('asset.bootstrapSeed'), undefined)
          if (topN === undefined || samples === undefined || seed === undefined) return render()
          var payload: any = { weights: weights, topN: topN }
          if (samples !== undefined) payload.samples = samples
          if (seed !== undefined) payload.seed = seed
          compute('asset/concentration', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function importTab () {
      var kinds = [
        { value: 'quotes', label: t('asset.kind.quotes') },
        { value: 'valuations', label: t('asset.kind.valuations') },
        { value: 'news', label: t('asset.kind.news') },
        { value: 'credit-loans', label: t('asset.kind.creditLoans') },
      ]
      return h('div', null,
        selectField(t('asset.kind'), 'a-imp-kind', kinds, 'quotes'),
        textField(t('asset.columns'), 'a-imp-columns', '', 'symbol,tradeDate,close,volume'),
        areaField(t('asset.rows'), 'a-imp-rows', '[{"symbol":"600519","tradeDate":"2026-12-01","close":1600},{"symbol":"600519","tradeDate":"2026-12-02","close":1620}]'),
        computeBar(function () {
          var rows
          try { rows = parseList('a-imp-rows') } catch (error) { return fail(error) }
          compute('asset/import-preview', { kind: fieldVal('a-imp-kind'), columns: csvList('a-imp-columns'), rows: rows })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // —— 工具二：组合与策略 ——
    var METHODS = [
      { value: 'minVariance', label: t('asset.method.minVariance') },
      { value: 'inverseVolatility', label: t('asset.method.inverseVolatility') },
      { value: 'riskParity', label: t('asset.method.riskParity') },
      { value: 'hrp', label: t('asset.method.hrp') },
      { value: 'equal', label: t('asset.method.equal') },
      { value: 'monteCarlo', label: t('asset.method.monteCarlo') },
    ]

    function optimizeTab () {
      return h('div', null,
        areaField(t('asset.weights'), 'p-weights', '[0.33,0.33,0.34]'),
        areaField(t('asset.expectedReturns'), 'p-returns', '[0.08,0.05,0.12]'),
        areaField(t('asset.covariances'), 'p-cov', '[[0.04,0.01,0.02],[0.01,0.02,0.01],[0.02,0.01,0.09]]'),
        selectField(t('asset.method'), 'p-method', METHODS, 'minVariance'),
        textField(t('asset.bounds'), 'p-bounds', '', '[0,1] 或 [{"min":0,"max":0.5},...]（可选）'),
        h('div', { class: 'row' },
          textField(t('asset.mcSamples'), 'p-mc-samples', '', '蒙特卡洛抽样次数（可选，默认交给优化器）'),
          textField(t('asset.mcSeed'), 'p-mc-seed', '', '随机种子（可选，固定则结果可复现）')),
        computeBar(function () {
          var weights, returns, cov, bounds
          try {
            weights = parseNumbers('p-weights', t('asset.weights')); returns = parseNumbers('p-returns', t('asset.expectedReturns')); cov = parseList('p-cov')
            var rawBounds = (fieldVal('p-bounds') || '').trim()
            bounds = rawBounds ? JSON.parse(rawBounds) : undefined
          } catch (error) { return fail(error) }
          // 空数组同样先拦住：与其它页签一致，避免后端只回一屏 null。
          if (!requireList(weights) || !requireList(returns) || !requireList(cov)) return stopEmpty()
          var payload: any = { weights: weights, expectedReturns: returns, covariances: cov, method: fieldVal('p-method'), bounds: bounds }
          // 抽样次数与种子只在蒙特卡洛方法下有含义；填了就必须是正整数。
          if (fieldVal('p-method') === 'monteCarlo') {
            var samples = numChecked('p-mc-samples', t('asset.mcSamples'), undefined)
            var seed = numChecked('p-mc-seed', t('asset.mcSeed'), undefined)
            if (samples === undefined || seed === undefined) return render()
            if (samples !== undefined) {
              if (!Number.isInteger(samples) || samples <= 0) { A.error = t('common.error') + ': ' + t('asset.mcSamples') + ' = ' + samples; return render() }
              payload.monteCarloSamples = samples
            }
            if (seed !== undefined) payload.seed = seed
          }
          compute('portfolio/optimize', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function frontierTab () {
      return h('div', null,
        areaField(t('asset.expectedReturns'), 'f-returns', '[0.08,0.05,0.12]'),
        areaField(t('asset.covariances'), 'f-cov', '[[0.04,0.01,0.02],[0.01,0.02,0.01],[0.02,0.01,0.09]]'),
        textField(t('asset.count'), 'f-count', '12', '12'),
        textField(t('asset.bounds'), 'f-bounds', '', '[0,1] 或 [{"min":0,"max":0.5},...]（可选）'),
        computeBar(function () {
          var returns, cov, bounds
          try {
            returns = parseList('f-returns'); cov = parseList('f-cov')
            var rawBounds = (fieldVal('f-bounds') || '').trim()
            bounds = rawBounds ? JSON.parse(rawBounds) : undefined
          } catch (error) { return fail(error) }
          if (!requireList(returns) || !requireList(cov)) return stopEmpty()
          var count = numChecked('f-count', t('asset.count'), 12)
          if (count === undefined) return render()
          var payload: any = { expectedReturns: returns, covariances: cov, count: count }
          if (bounds !== undefined) payload.bounds = bounds
          compute('portfolio/frontier', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // —— 工具二：组合与策略（再平衡清单） ——
    function rebalanceTab () {
      return h('div', null,
        areaField(t('asset.targetWeights'), 'rb-target', '[0.5,0.3,0.2]'),
        areaField(t('asset.currentValues'), 'rb-current', '[40000,45000,15000]'),
        textField(t('asset.totalValue'), 'rb-total', '', '留空按当前市值合计'),
        computeBar(function () {
          var target, current
          try { target = parseNumbers('rb-target', t('asset.targetWeights')); current = parseNumbers('rb-current', t('asset.currentValues')) } catch (error) { return fail(error) }
          if (!requireList(target) || !requireList(current)) return stopEmpty()
          var total = numChecked('rb-total', t('asset.totalValue'), 0)
          if (total === undefined) return render()
          compute('portfolio/rebalance', { targetWeights: target, currentValues: current, totalValue: total })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // —— 工具三：信贷组合 ——
    function creditProfileTab () {
      return h('div', null,
        areaField(t('asset.loans'), 'c-loans', '[{"loanId":"L1","industry":"制造","region":"华东","balance":1000000,"dpd":0,"stage":"1","collateralValue":800000},{"loanId":"L2","industry":"地产","region":"华北","balance":2000000,"dpd":120,"stage":"3"}]' ),
        textField(t('asset.distributionField'), 'c-dist', 'industry', 'industry / region / product'),
        computeBar(function () {
          var loans
          try { loans = parseList('c-loans') } catch (error) { return fail(error) }
          if (!requireList(loans)) return stopEmpty()
          compute('credit/profile', { loans: loans, distributionField: fieldVal('c-dist') })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function creditTransitionTab () {
      return h('div', null,
        areaField(t('asset.previous'), 'ct-prev', '[{"loanId":"L1","stage":"1"},{"loanId":"L2","stage":"2"}]'),
        areaField(t('asset.current'), 'ct-cur', '[{"loanId":"L1","stage":"2"},{"loanId":"L2","stage":"3"}]'),
        computeBar(function () {
          var previous, current
          try { previous = parseList('ct-prev'); current = parseList('ct-cur') } catch (error) { return fail(error) }
          if (!requireList(previous) || !requireList(current)) return stopEmpty()
          compute('credit/transition', { previous: previous, current: current })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function creditLgdTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField(t('asset.recovery'), 'l-recovery', '300000', ''),
          textField(t('asset.ead'), 'l-ead', '1000000', ''),
          textField(t('asset.discountRate'), 'l-discount', '0', '0')),
        computeBar(function () {
          var recovery = numChecked('l-recovery', t('asset.recovery'), 0)
          var ead = numChecked('l-ead', t('asset.ead'), 0)
          var discount = numChecked('l-discount', t('asset.discountRate'), 0)
          if (recovery === undefined || ead === undefined || discount === undefined) return render()
          compute('credit/lgd', { recovery: recovery, ead: ead, discountRate: discount })
        }),
        h('div', { class: 'row' },
          textField(t('asset.pd'), 'e-pd', '0.1', ''),
          textField(t('asset.lgd'), 'e-lgd', '0.45', ''),
          textField(t('asset.ead'), 'e-ead', '1000000', '')),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', disabled: A.busy, onclick: function () {
          var pd = numChecked('e-pd', t('asset.pd'), 0)
          var lgd = numChecked('e-lgd', t('asset.lgd'), 0)
          var ead = numChecked('e-ead', t('asset.ead'), 0)
          if (pd === undefined || lgd === undefined || ead === undefined) return render()
          compute('credit/ecl', { pd: pd, lgd: lgd, ead: ead })
        } }, t('asset.computeEcl'))),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // —— 工具四：信用建模 ——
    function scorecardTab () {
      return h('div', null,
        areaField(t('asset.samples'), 's-samples', '[{"age":35,"income":8000,"hist":2,"label":0},{"age":22,"income":4000,"hist":1,"label":1},{"age":48,"income":12000,"hist":3,"label":0},{"age":27,"income":5000,"hist":0,"label":1}]'),
        textField(t('asset.features'), 's-features', 'age,income,hist', 'age,income,hist'),
        textField(t('asset.label'), 's-label', 'label', 'label'),
        computeBar(function () {
          var samples
          try { samples = parseList('s-samples') } catch (error) { return fail(error) }
          if (!requireList(samples)) return stopEmpty()
          var features = csvList('s-features')
          if (!features.length) { A.error = t('asset.features') + '：' + t('common.none'); return render() }
          compute('scorecard/build', { samples: samples, features: features, label: fieldVal('s-label') })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function monitorTab () {
      return h('div', null,
        areaField(t('asset.samples'), 'm-samples', '[{"age":35,"income":8000,"hist":2,"label":0},{"age":22,"income":4000,"hist":1,"label":1},{"age":48,"income":12000,"hist":3,"label":0},{"age":27,"income":5000,"hist":0,"label":1}]'),
        textField(t('asset.features'), 'm-features', 'age,income,hist', 'age,income,hist'),
        textField(t('asset.label'), 'm-label', 'label', 'label'),
        areaField(t('asset.referenceScores'), 'm-reference', '可选：基准期分数（JSON 数组）；留空则用样本前后半对照'),
        computeBar(function () {
          var samples, reference
          try { samples = parseList('m-samples'); reference = parseJson('m-reference', []) } catch (error) { return fail(error) }
          if (!requireList(samples)) return stopEmpty()
          var features = csvList('m-features')
          if (!features.length) { A.error = t('asset.features') + '：' + t('common.none'); return render() }
          compute('scorecard/monitor', { samples: samples, features: features, label: fieldVal('m-label'), referenceScores: reference })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function absTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField(t('asset.poolBalance'), 'b-pool', '100000000', ''),
          textField(t('asset.poolRate'), 'b-rate', '0.06', ''),
          textField(t('asset.periods'), 'b-periods', '12', '')),
        h('div', { class: 'row' },
          textField(t('asset.defaultRate'), 'b-default', '0.02', ''),
          textField(t('asset.prepaymentRate'), 'b-prepay', '0.01', ''),
          textField(t('asset.recoveryRate'), 'b-recovery', '0.4', '')),
        selectField(t('asset.amortization'), 'b-amort', [{ value: 'amortizing', label: t('asset.amortizing') }, { value: 'bullet', label: t('asset.bullet') }], 'amortizing'),
        h('div', { class: 'row' },
          textField(t('asset.feePerPeriod'), 'b-fee', '', '每期费用（可选）'),
          textField(t('asset.ocTrigger'), 'b-oc', '', '超额抵押触发线（可选，如 1.1）'),
          textField(t('asset.defaultTrigger'), 'b-default-trigger', '', '累计违约触发线（可选，如 0.1）')),
        areaField(t('asset.tranches'), 'b-tranches', '[{"name":"Senior","balance":80000000,"rate":0.05,"seniority":1},{"name":"Mezz","balance":15000000,"rate":0.08,"seniority":2},{"name":"Equity","balance":5000000,"rate":0.12,"seniority":3}]'),
        computeBar(function () {
          var tranches
          try { tranches = parseList('b-tranches') } catch (error) { return fail(error) }
          if (!requireList(tranches)) return stopEmpty()
          var pool = numChecked('b-pool', t('asset.poolBalance'), 0)
          var rate = numChecked('b-rate', t('asset.poolRate'), 0)
          var periods = numChecked('b-periods', t('asset.periods'), 0)
          var defaultRate = numChecked('b-default', t('asset.defaultRate'), 0)
          var prepay = numChecked('b-prepay', t('asset.prepaymentRate'), 0)
          var recovery = numChecked('b-recovery', t('asset.recoveryRate'), 0)
          var fee = numChecked('b-fee', t('asset.feePerPeriod'), undefined)
          var oc = numChecked('b-oc', t('asset.ocTrigger'), undefined)
          var defaultTrigger = numChecked('b-default-trigger', t('asset.defaultTrigger'), undefined)
          if (pool === undefined || rate === undefined || periods === undefined || defaultRate === undefined || prepay === undefined || recovery === undefined) return render()
          if (fee === undefined || oc === undefined || defaultTrigger === undefined) return render()
          var payload: any = {
            poolBalance: pool, poolRate: rate, periods: periods,
            defaultRate: defaultRate, prepaymentRate: prepay, recoveryRate: recovery,
            amortization: fieldVal('b-amort'), tranches: tranches,
          }
          // 触发线与费用留空时走后端缺省，填了才带上。
          if (fee !== undefined) payload.feePerPeriod = fee
          if (oc !== undefined) payload.ocTrigger = oc
          if (defaultTrigger !== undefined) payload.defaultTrigger = defaultTrigger
          compute('abs/waterfall', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // —— 工具五：链上资产 RWA ——
    function rwaTab () {
      return h('div', null,
        areaField(t('asset.assetsJson'), 'r-assets', '[{"tokenId":"1","symbol":"ParcelA","referenceValue":1000,"maxPriceDeviation":0.1,"maxLtv":0.6}]'),
        areaField(t('asset.valuationsJson'), 'r-vals', '[{"tokenId":"1","source":"oracleA","value":1000,"confidence":0.9,"valuedAt":"2026-12-01"},{"tokenId":"1","source":"oracleB","value":930,"confidence":0.6,"valuedAt":"2026-11-20"}]'),
        areaField(t('asset.quotesJson'), 'r-quotes', '[{"tokenId":"1","price":980,"timestamp":"2026-12-03","duration":86400,"referencePrice":1000,"priceCap":1100}]'),
        areaField(t('asset.settlementsJson'), 'r-settle', '[{"tokenId":"1","price":970,"payoff":500,"collateralValue":900,"settledAt":"2026-12-04"}]'),
        textField(t('asset.asOf'), 'r-asof', '', '2026-12-11（可选）'),
        computeBar(function () {
          var assets, valuations, quotes, settlements
          // 四组输入都是「对象数组」：用 parseListOf 拦住误贴的单个对象或标量，错误里带字段名。
          try {
            assets = parseListOf('r-assets', t('asset.assetsJson'))
            valuations = parseListOf('r-vals', t('asset.valuationsJson'))
            quotes = parseListOf('r-quotes', t('asset.quotesJson'))
            settlements = parseListOf('r-settle', t('asset.settlementsJson'))
          } catch (error) { return fail(error) }
          compute('rwa/profile', { assets: assets, valuations: valuations, quotes: quotes, settlements: settlements, asOf: fieldVal('r-asof') })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // —— 新增页签：选股 / 估值 / 事件题材 / 财务体检 / 护城河 / 信号融合 / 电商比价 ——
    function screeningTab () {
      return h('div', null,
        areaField(t('asset.screenClose'), 's-close', '[10, 10.2, 10.5, 10.3, 10.8, 11, 10.9, 11.2, 11.5, 11.3, 11.8, 12, 11.9, 12.2, 12.5, 12.3, 12.8, 13, 12.9, 13.2, 13.5]'),
        areaField(t('asset.screenExtras'), 's-extra', '{"pe": 12, "pb": 1.4, "roe": 18, "dividendYield": 3.5, "revenueGrowth": 22, "profitGrowth": 25, "grossMargin": 35}'),
        selectField(t('asset.screenMode'), 's-mode', [{ value: 'score', label: t('asset.screenModeScore') }, { value: 'and', label: t('asset.screenModeAnd') }, { value: 'or', label: t('asset.screenModeOr') }], 'score'),
        computeBar(function () {
          var close, extras
          try { close = parseList('s-close'); extras = parseJson('s-extra', {}) } catch (error) { return fail(error) }
          if (!requireList(close)) return stopEmpty()
          compute('screen/stock', Object.assign({ close: close }, extras || {}))
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function valuationTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField(t('asset.fcf'), 'v-fcf', '10', ''),
          textField(t('asset.baseGrowth'), 'v-growth', '0.15', ''),
          textField(t('asset.terminalGrowth'), 'v-terminal', '0.03', '')),
        h('div', { class: 'row' },
          textField(t('asset.discountRate'), 'v-discount', '', '0.105'),
          textField(t('asset.currentPrice'), 'v-price', '20', '')),
        selectField(t('asset.moatStrength'), 'v-moat', [{ value: 'strong', label: '强护城河' }, { value: 'average', label: '一般公司' }, { value: 'weak', label: '高风险公司' }], 'average'),
        areaField(t('asset.peHistory'), 'v-pe-history', '[20, 25, 30, 18, 22, 28]'),
        areaField(t('asset.pbHistory'), 'v-pb-history', '[3, 3.5, 4, 2.8, 3.2, 3.6]'),
        computeBar(function () {
          var peHistory, pbHistory
          try { peHistory = parseJson('v-pe-history', []); pbHistory = parseJson('v-pb-history', []) } catch (error) { return fail(error) }
          var fcf = numChecked('v-fcf', t('asset.fcf'), 0)
          var growth = numChecked('v-growth', t('asset.baseGrowth'), 0)
          var terminal = numChecked('v-terminal', t('asset.terminalGrowth'), 0)
          var price = numChecked('v-price', t('asset.currentPrice'), 0)
          if (fcf === undefined || growth === undefined || terminal === undefined || price === undefined) return render()
          var discountRaw = fieldVal('v-discount').trim()
          if (discountRaw && !Number.isFinite(Number(discountRaw))) { A.error = t('common.error') + ': ' + t('asset.discountRate') + ' = ' + discountRaw; return render() }
          compute('valuation/dcf', {
            currentFcf: fcf, baseGrowth: growth, terminalGrowth: terminal, currentPrice: price,
            moatStrength: fieldVal('v-moat'),
            peHistory: peHistory, pbHistory: pbHistory,
            ...(discountRaw ? { discountRate: Number(discountRaw) } : {}),
          })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function catalystTab () {
      return h('div', null,
        areaField(t('asset.catalystText'), 'c-text', '中东冲突升级，国际油价盘中拉升 5%'),
        textField(t('asset.catalystKind'), 'c-kind', '', '政策 / 地缘 / 行业扰动 / 公司事件 / 传闻 …'),
        computeBar(function () {
          var text = fieldVal('c-text')
          if (!text.trim()) return stopEmpty()
          var kind = fieldVal('c-kind').trim()
          compute('catalyst/map', kind ? { text: text, kind: kind } : { text: text })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function redFlagsTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField(t('asset.revenue'), 'f-rev', '110/100', '本期/上期'),
          textField(t('asset.netProfit'), 'f-nit', '30/20', '本期/上期')),
        h('div', { class: 'row' },
          textField(t('asset.opCash'), 'f-ocf', '5/10', '本期/上期'),
          textField(t('asset.receivables'), 'f-ar', '160/100', '本期/上期')),
        textField(t('asset.inventory'), 'f-inv', '200/100', '本期/上期'),
        h('div', { class: 'row' },
          textField(t('asset.nonrecurring'), 'f-nonrec', '', '近三年非经常性损益次数（可选）'),
          textField(t('asset.nonrecurringAmount'), 'f-nonrec-amt', '', '非经常性损益总额（可选）'),
          textField(t('asset.marketCap'), 'f-cap', '', '总市值（可选）')),
        h('div', { class: 'row' },
          h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'f-cfo-leave', onchange: function (event) { A.fCfoLeave = event.target.checked } }), t('asset.cfoDeparture')),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'f-auditor', onchange: function (event) { A.fAuditorChange = event.target.checked } }), t('asset.auditorChange'))),
        computeBar(function () {
          var pair = function (id, label) {
            var parts = fieldVal(id).split('/')
            var current = Number(parts[0])
            var prior = Number(parts[1])
            if (!Number.isFinite(current) || !Number.isFinite(prior)) { A.error = t('common.error') + ': ' + label + ' = ' + fieldVal(id); return null }
            return { current: current, prior: prior }
          }
          var revenue = pair('f-rev', t('asset.revenue'))
          var netProfit = pair('f-nit', t('asset.netProfit'))
          var opCash = pair('f-ocf', t('asset.opCash'))
          var receivables = pair('f-ar', t('asset.receivables'))
          var inventory = pair('f-inv', t('asset.inventory'))
          if (!revenue || !netProfit || !opCash || !receivables || !inventory) return render()
          var nonrecCount = numChecked('f-nonrec', t('asset.nonrecurring'), undefined)
          var nonrecAmount = numChecked('f-nonrec-amt', t('asset.nonrecurringAmount'), undefined)
          var marketCap = numChecked('f-cap', t('asset.marketCap'), undefined)
          if (nonrecCount === undefined || nonrecAmount === undefined || marketCap === undefined) return render()
          var payload: any = {
            revenueCurrent: revenue.current, revenuePrior: revenue.prior,
            netIncomeCurrent: netProfit.current, netIncomePrior: netProfit.prior,
            operatingCfCurrent: opCash.current, operatingCfPrior: opCash.prior,
            receivablesCurrent: receivables.current, receivablesPrior: receivables.prior,
            inventoryCurrent: inventory.current, inventoryPrior: inventory.prior,
          }
          if (nonrecCount !== undefined) payload.nonrecurringCount3y = nonrecCount
          if (nonrecAmount !== undefined) payload.totalNonrecurringAmount = nonrecAmount
          if (marketCap !== undefined) payload.marketCap = marketCap
          if (A.fCfoLeave) payload.cfoDeparture = true
          if (A.fAuditorChange) payload.auditorChange = true
          compute('quality/red-flags', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // 护城河来源：与后端 MOAT_SOURCES 的键一一对应（src/asset/quality.ts）。
    var MOAT_SOURCE_OPTIONS = [
      { value: 'intangible', label: t('asset.moat.intangible') },
      { value: 'switching', label: t('asset.moat.switching') },
      { value: 'network', label: t('asset.moat.network') },
      { value: 'cost', label: t('asset.moat.cost') },
      { value: 'scale', label: t('asset.moat.scale') },
    ]

    function moatTab () {
      return h('div', null,
        h('div', { class: 'field' }, h('label', null, t('asset.moatSources')),
          h('div', { class: 'check-row' }, MOAT_SOURCE_OPTIONS.map(function (option) {
            return h('label', { class: 'check' },
              h('input', {
                type: 'checkbox',
                value: option.value,
                'data-moat': option.value,
                checked: (DRAFT['m-sources'] || 'intangible,switching').split(',').indexOf(option.value) >= 0,
              }), option.label)
          }))),
        textField(t('asset.roeHistory'), 'm-roe', '0.18, 0.2, 0.22, 0.19, 0.21', '0.18, 0.2, 0.22'),
        textField(t('asset.marginHistory'), 'm-margin', '0.45, 0.46, 0.44, 0.47, 0.45', '0.45, 0.46, 0.44'),
        computeBar(function () {
          var sources = [].slice.call(document.querySelectorAll('[data-moat]')).filter(function (node: any) { return node.checked }).map(function (node: any) { return node.value })
          var roe = csvList('m-roe').map(Number)
          var margin = csvList('m-margin').map(Number)
          if (!sources.length) { A.error = t('asset.moatSources') + '：' + t('common.none'); return render() }
          if (roe.some(function (value) { return !Number.isFinite(value) }) || margin.some(function (value) { return !Number.isFinite(value) })) {
            A.error = t('common.error') + ': ' + t('asset.roeHistory') + ' / ' + t('asset.marginHistory')
            return render()
          }
          compute('quality/moat', { sources: sources, roe: roe, grossMargin: margin })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function fusionTab () {
      return h('div', null,
        areaField(t('asset.dimensionsJson'), 'u-dims', '{"policy":{"score":20,"signals":["政策支持"]},"capital":{"score":60,"signals":["主力净流入"]},"news":{"score":40},"forum":{"score":-30,"signals":["⚠️ 情绪极端"]}}'),
        computeBar(function () {
          var dimensions
          try { dimensions = parseJson('u-dims', {}) } catch (error) { return fail(error) }
          if (!dimensions || typeof dimensions !== 'object') { A.error = t('asset.invalidJson'); return render() }
          compute('signal/fuse', { dimensions: dimensions })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function commerceTab () {
      return h('div', null,
        areaField(t('asset.offersJson'), 'o-offers', '[{"platform":"京东","price":5999,"shopRating":4.8,"positiveRate":0.97,"reviewCount":2000,"shopType":"official"},{"platform":"拼多多","price":5499,"shipping":8,"shopRating":4.2,"positiveRate":0.9,"reviewCount":50,"shopType":"normal"}]'),
        computeBar(function () {
          var offers
          try { offers = parseList('o-offers') } catch (error) { return fail(error) }
          if (!requireList(offers)) return stopEmpty()
          compute('commerce/compare', { offers: offers })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    // —— 补齐的页签：A 股 K 线 / 资金 / 财务 / 板块 / 交易规则、资讯信号、估值分析、批量选股、市场测算、商业查询、价格趋势、风险贡献 ——
    var BARS_SAMPLE = '[{"date":"2026-12-01","open":10,"high":10.6,"low":9.8,"close":10.4,"volume":12000},{"date":"2026-12-02","open":10.4,"high":10.9,"low":10.2,"close":10.7,"volume":15000},{"date":"2026-12-03","open":10.7,"high":11.1,"low":10.5,"close":10.9,"volume":13000}]'

    function klineTab () {
      return h('div', null,
        areaField(t('asset.bars'), 'k-bars', BARS_SAMPLE),
        h('div', { class: 'row' },
          selectField(t('asset.period'), 'k-period', [{ value: 'daily', label: t('asset.periodDaily') }, { value: 'weekly', label: t('asset.periodWeekly') }, { value: 'monthly', label: t('asset.periodMonthly') }], 'daily'),
          textField(t('asset.code'), 'k-code', '600519', '600519'),
          textField(t('asset.name'), 'k-name', '', '名称（可选）')),
        computeBar(function () {
          var bars
          try { bars = parseList('k-bars') } catch (error) { return fail(error) }
          if (!requireList(bars)) return stopEmpty()
          // K 线与补充指标同源：一次点击同时算，结果分槽展示。
          computeAll([
            ['stock/kline', { bars: bars, period: fieldVal('k-period'), code: fieldVal('k-code'), name: fieldVal('k-name') }, 'kline'],
            ['stock/indicators', { bars: bars }, 'indicators'],
          ])
        }),
        notice(),
        klineResult('kline', t('asset.klineResult')),
        klineResult('indicators', t('asset.indicatorResult')),
        A.result[A.tool + ':kline'] || A.result[A.tool + ':indicators'] ? null : emptyState())
    }

    /** K 线页签的单个结果槽：有结果才渲染，标题区分聚合摘要与补充指标。 */
    function klineResult (slot, title) {
      var data = A.result[A.tool + ':' + slot]
      if (!data) return null
      return h('div', { class: 'asset-result' },
        h('div', { class: 'toolbar' },
          h('h3', null, title),
          h('button', { class: 'btn small', onclick: function () { copyText(JSON.stringify(data, null, 2)) } }, t('asset.copyResult')),
          h('button', { class: 'btn small', onclick: function () { saveRecord(data) } }, t('asset.saveResult'))),
        renderValue(data, 0))
    }

    function stockCorrTab () {
      return h('div', null,
        areaField(t('asset.stockSeries'), 'sc-series', '{"600519":[10,10.5,10.2,10.8],"000001":[8,8.1,8.05,8.2],"300750":[180,182,179,185]}'),
        computeBar(function () {
          var series
          try { series = parseJson('sc-series', {}) } catch (error) { return fail(error) }
          if (!series || typeof series !== 'object' || !Object.keys(series).length) return stopEmpty()
          compute('stock/correlation', { series: series })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function fundFlowTab () {
      return h('div', null,
        areaField(t('asset.fundFlowRows'), 'ff-rows', '[{"date":"2026-12-01","main":1200,"superLarge":800,"large":400,"medium":-300,"small":-900},{"date":"2026-12-02","main":-500,"superLarge":-200,"large":-300,"medium":100,"small":400}]'),
        computeBar(function () {
          var rows
          try { rows = parseList('ff-rows') } catch (error) { return fail(error) }
          if (!requireList(rows)) return stopEmpty()
          compute('stock/fund-flow', { rows: rows })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function financeTab () {
      return h('div', null,
        areaField(t('asset.financeRows'), 'fi-rows', '[{"reportDate":"2025-12-31","revenue":1000000,"netProfit":120000,"equity":600000,"assets":1500000,"liabilities":900000,"eps":1.2},{"reportDate":"2026-12-31","revenue":1250000,"netProfit":160000,"equity":700000,"assets":1650000,"liabilities":950000,"eps":1.6}]'),
        computeBar(function () {
          var rows
          try { rows = parseList('fi-rows') } catch (error) { return fail(error) }
          if (!requireList(rows)) return stopEmpty()
          compute('stock/finance', { rows: rows })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function boardsTab () {
      return h('div', null,
        areaField(t('asset.boardRows'), 'bd-rows', '[{"board":"银行","changePct":1.2,"amount":800000000,"marketCap":1.2e12},{"board":"半导体","changePct":-0.8,"amount":600000000,"marketCap":8e11},{"board":"银行","changePct":0.6,"amount":200000000,"marketCap":1e12}]'),
        computeBar(function () {
          var rows
          try { rows = parseList('bd-rows') } catch (error) { return fail(error) }
          if (!requireList(rows)) return stopEmpty()
          compute('stock/boards', { rows: rows })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function tradeRulesTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField(t('asset.code'), 'tr-code', '300750', '300750'),
          textField(t('asset.name'), 'tr-name', '', '名称（可选）'),
          textField(t('asset.previousClose'), 'tr-prev', '180', '上一交易日收盘价')),
        computeBar(function () {
          var prev = numChecked('tr-prev', t('asset.previousClose'), 0)
          if (prev === undefined) return render()
          compute('stock/trade-rules', { code: fieldVal('tr-code'), name: fieldVal('tr-name'), previousClose: prev })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function newsTab () {
      return h('div', null,
        textField(t('asset.newsTitle'), 'n-title', '央行宣布下调存款准备金率 50 个基点', '资讯标题'),
        areaField(t('asset.newsContent'), 'n-content', '本次降准释放长期资金约 1 万亿元，银行、券商、地产板块有望受益。'),
        textField(t('asset.readingCount'), 'n-reads', '10000', '阅读量（可选，留空按 0）'),
        computeBar(function () {
          var title = fieldVal('n-title')
          if (!title.trim()) return stopEmpty()
          // 阅读量填了就必须是非负数值：之前静默回退 0 会让重要度算错却毫无提示。
          var reads = numChecked('n-reads', t('asset.readingCount'), 0)
          if (reads === undefined) return render()
          if (reads < 0) { A.error = t('common.error') + ': ' + t('asset.readingCount') + ' = ' + reads; return render() }
          compute('news/score', { title: title, content: fieldVal('n-content'), readingCount: reads })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function valAnalysisTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField('PE', 'va-pe', '20', ''),
          textField('PB', 'va-pb', '3', ''),
          textField('PCF', 'va-pcf', '', ''),
          textField('PS', 'va-ps', '', '')),
        h('div', { class: 'row' },
          textField(t('asset.currentPrice'), 'va-price', '20', ''),
          textField('EPS', 'va-eps', '1', ''),
          textField('BVPS', 'va-bvps', '6', ''),
          textField(t('asset.fcf'), 'va-fcf', '', '')),
        areaField(t('asset.peHistory'), 'va-pe-h', '[18, 22, 25, 30, 20]'),
        areaField(t('asset.pbHistory'), 'va-pb-h', '[2.5, 3, 3.4, 4, 2.8]'),
        computeBar(function () {
          var peHistory, pbHistory
          try { peHistory = parseJson('va-pe-h', []); pbHistory = parseJson('va-pb-h', []) } catch (error) { return fail(error) }
          var payload: any = { peHistory: peHistory, pbHistory: pbHistory }
          var fields: Array<[string, string]> = [['pe', 'va-pe'], ['pb', 'va-pb'], ['pcf', 'va-pcf'], ['ps', 'va-ps'], ['price', 'va-price'], ['eps', 'va-eps'], ['bvps', 'va-bvps'], ['fcf', 'va-fcf']]
          for (var index = 0; index < fields.length; index += 1) {
            var raw = (fieldVal(fields[index][1]) || '').trim()
            if (!raw) continue
            if (!Number.isFinite(Number(raw))) { A.error = t('common.error') + ': ' + fields[index][0] + ' = ' + raw; return render() }
            payload[fields[index][0]] = Number(raw)
          }
          compute('valuation/analysis', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function grahamTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField('EPS', 'g-eps', '2', ''),
          textField('BVPS', 'g-bvps', '8', '')),
        h('div', { class: 'row' },
          textField(t('asset.netCurrentAssets'), 'g-nca', '', '净流动资产（可选）'),
          textField(t('asset.totalLiabilities'), 'g-liab', '', '总负债（可选）')),
        computeBar(function () {
          var eps = numChecked('g-eps', 'EPS', 0)
          var bvps = numChecked('g-bvps', 'BVPS', 0)
          if (eps === undefined || bvps === undefined) return render()
          var payload: any = { eps: eps, bvps: bvps }
          // 可选字段：留空不传；填了必须是有限数。
          var optional: Array<[string, string, string]> = [['netCurrentAssets', 'g-nca', t('asset.netCurrentAssets')], ['totalLiabilities', 'g-liab', t('asset.totalLiabilities')]]
          for (var index = 0; index < optional.length; index += 1) {
            var raw = (fieldVal(optional[index][1]) || '').trim()
            if (!raw) continue
            if (!Number.isFinite(Number(raw))) { A.error = t('common.error') + ': ' + optional[index][2] + ' = ' + raw; return render() }
            payload[optional[index][0]] = Number(raw)
          }
          compute('valuation/graham', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function screenListTab () {
      return h('div', null,
        areaField(t('asset.stockList'), 'sl-list', '[{"code":"600519","name":"A","close":[10,10.2,10.5,10.3,10.8,11,10.9,11.2,11.5,11.3,11.8,12,11.9,12.2,12.5,12.3,12.8,13,12.9,13.2,13.5],"pe":12,"pb":1.4},{"code":"000001","name":"B","close":[8,8.1,8.05,8.2,8.3,8.4,8.35,8.5,8.6,8.7,8.8,8.9,9,9.1,9.2,9.3,9.4,9.5,9.6,9.7,9.8],"pe":40,"pb":5}]'),
        selectField(t('asset.screenMode'), 'sl-mode', [{ value: 'score', label: t('asset.screenModeScore') }, { value: 'and', label: t('asset.screenModeAnd') }, { value: 'or', label: t('asset.screenModeOr') }], 'score'),
        computeBar(function () {
          var list
          try { list = parseList('sl-list') } catch (error) { return fail(error) }
          if (!requireList(list)) return stopEmpty()
          compute('screen/list', { stocks: list, mode: fieldVal('sl-mode') })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function sizingTab () {
      return h('div', null,
        h('div', { class: 'row' },
          textField('TAM', 'ms-tam', '100000000000', ''),
          textField('SAM 占比', 'ms-sam', '0.3', ''),
          textField('SOM 占比', 'ms-som', '0.1', '')),
        h('div', { class: 'row' },
          textField(t('asset.customers'), 'ms-customers', '', '客户数（可选）'),
          textField(t('asset.annualSpend'), 'ms-spend', '', '客单价（可选）'),
          textField(t('asset.penetration'), 'ms-pen', '', '渗透率（可选）')),
        textField(t('asset.evidence'), 'ms-evidence', '', 'A,B,C,D（逗号分隔，可选）'),
        computeBar(function () {
          var payload: any = {}
          var fields: Array<[string, string]> = [['tam', 'ms-tam'], ['samShare', 'ms-sam'], ['somShare', 'ms-som'], ['customers', 'ms-customers'], ['annualSpend', 'ms-spend'], ['penetration', 'ms-pen']]
          for (var index = 0; index < fields.length; index += 1) {
            var raw = (fieldVal(fields[index][1]) || '').trim()
            if (!raw) continue
            if (!Number.isFinite(Number(raw))) { A.error = t('common.error') + ': ' + fields[index][0] + ' = ' + raw; return render() }
            payload[fields[index][0]] = Number(raw)
          }
          payload.evidence = csvList('ms-evidence')
          compute('market/sizing', payload)
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function bizQueryTab () {
      return h('div', null,
        textField(t('asset.companyName'), 'bq-name', '贵州茅台', '公司名称'),
        selectField(t('asset.queryType'), 'bq-type', [
          { value: 'basic', label: 'basic' }, { value: 'shareholder', label: 'shareholder' }, { value: 'risk', label: 'risk' },
          { value: 'finance', label: 'finance' }, { value: 'news', label: 'news' }, { value: 'contact', label: 'contact' }, { value: 'all', label: 'all' },
        ], 'basic'),
        computeBar(function () {
          var name = fieldVal('bq-name')
          if (!name.trim()) return stopEmpty()
          compute('business/queries', { name: name, type: fieldVal('bq-type') })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function priceTrendTab () {
      return h('div', null,
        areaField(t('asset.prices'), 'pt-prices', '[12.4, 12.9, 13.1, 12.7, 13.5, 14.0, 13.6, 14.2, 13.9, 14.8]'),
        computeBar(function () {
          var prices
          try { prices = parseList('pt-prices') } catch (error) { return fail(error) }
          if (!requireList(prices)) return stopEmpty()
          compute('commerce/price-trend', { prices: prices })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function riskContribTab () {
      return h('div', null,
        areaField(t('asset.weights'), 'rc-weights', '[0.4, 0.35, 0.25]'),
        areaField(t('asset.covariances'), 'rc-cov', '[[0.04,0.01,0.02],[0.01,0.02,0.01],[0.02,0.01,0.09]]'),
        computeBar(function () {
          var weights, cov
          try { weights = parseNumbers('rc-weights', t('asset.weights')); cov = parseList('rc-cov') } catch (error) { return fail(error) }
          if (!requireList(weights) || !requireList(cov)) return stopEmpty()
          compute('risk-contributions', { weights: weights, covariances: cov })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function tabBody () {
      var tool = A.tool
      var tab = A.tab[tool]
      if (tool === 'asset-research') {
        if (tab === 'correlation') return correlationTab()
        if (tab === 'stock-corr') return stockCorrTab()
        if (tab === 'kline') return klineTab()
        if (tab === 'concentration') return concentrationTab()
        if (tab === 'fund-flow') return fundFlowTab()
        if (tab === 'finance') return financeTab()
        if (tab === 'boards') return boardsTab()
        if (tab === 'trade-rules') return tradeRulesTab()
        if (tab === 'news') return newsTab()
        if (tab === 'screening') return screeningTab()
        if (tab === 'screen-list') return screenListTab()
        if (tab === 'sizing') return sizingTab()
        if (tab === 'biz-query') return bizQueryTab()
        if (tab === 'price-trend') return priceTrendTab()
        if (tab === 'valuation') return valuationTab()
        if (tab === 'val-analysis') return valAnalysisTab()
        if (tab === 'graham') return grahamTab()
        if (tab === 'catalyst') return catalystTab()
        if (tab === 'import') return importTab()
        return metricsTab()
      }
      if (tool === 'portfolio') {
        if (tab === 'frontier') return frontierTab()
        if (tab === 'rebalance') return rebalanceTab()
        if (tab === 'risk-contrib') return riskContribTab()
        if (tab === 'fusion') return fusionTab()
        return optimizeTab()
      }
      if (tool === 'credit') {
        if (tab === 'transition') return creditTransitionTab()
        if (tab === 'lgd') return creditLgdTab()
        if (tab === 'commerce') return commerceTab()
        return creditProfileTab()
      }
      if (tool === 'credit-model') {
        if (tab === 'abs') return absTab()
        if (tab === 'monitor') return monitorTab()
        if (tab === 'red-flags') return redFlagsTab()
        if (tab === 'moat') return moatTab()
        return scorecardTab()
      }
      if (tool === 'rwa') return rwaTab()
      return h('div', { class: 'muted' }, t('common.none'))
    }

    // 类型选择：五种分析共用同一个页面，切换类型只换说明、页签、输入与计算动作。
    function typeSelect () {
      var node = h('select', { class: 'asset-type-select', 'aria-label': t('asset.type') },
        TYPES.map(function (item) { return h('option', { value: item.id, selected: item.id === A.tool }, item.title) }))
      node.addEventListener('change', function () { go(node.value) })
      return node
    }

    function page () {
      var tool = TYPES.filter(function (item) { return item.id === A.tool })[0] || TYPES[0]
      var active = A.tool
      var groups: string[] = []
      tool.tabs.forEach(function (tab) { if (tab.group && groups.indexOf(tab.group) < 0) groups.push(tab.group) })
      var group = A.group[active] || (groups.length ? groups[0] : '')
      // 每个分组各自记住上次停留的页签：切走再切回不会回到分组首项。
      var saved = A.groupTabs[active] || {}
      if (groups.length && !A.tab[active]) A.tab[active] = saved[group] || ''
      // 有分组的类型只显示当前分组的页签；当前页签不属于该分组时自动切到分组首项。
      var visible = groups.length ? tool.tabs.filter(function (tab) { return tab.group === group }) : tool.tabs
      if (groups.length && !visible.some(function (tab) { return tab.key === A.tab[active] })) A.tab[active] = visible[0] ? visible[0].key : ''
      if (groups.length) {
        var rememberTab = A.tab[active]
        if (!A.groupTabs[active]) A.groupTabs[active] = {}
        A.groupTabs[active][group] = rememberTab
      }
      // 页签条支持左右方向键切换（Tab 进入、← → 移动），与系统页签控件一致。
      var moveTab = function (event, items, apply) {
        var index = items.indexOf(event.target)
        if (index < 0) return
        var step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        event.preventDefault()
        var next = items[(index + step + items.length) % items.length]
        if (next) { apply(next); (next as HTMLElement).focus() }
      }
      return h('div', { class: 'page' },
        h('section', { class: 'hero asset-hero' },
          h('div', { class: 'asset-hero-head' }, h('h2', null, t('nav.assetAnalysis')), h('label', { class: 'asset-type' }, h('span', null, t('asset.type')), typeSelect())),
          h('p', { class: 'asset-hero-desc' }, tool.title + '：' + tool.desc),
          hint()),
        aiPanel(),
        groups.length ? h('div', { class: 'tabs asset-groups', role: 'tablist' }, groups.map(function (id) {
          return h('button', {
            class: 'tab' + (group === id ? ' active' : ''),
            role: 'tab',
            'aria-selected': group === id ? 'true' : 'false',
            onclick: function () { A.group[active] = id; A.tab[active] = ''; A.error = ''; render() },
          }, t(GROUPS[id] || id))
        })) : null,
        h('div', { class: 'tabs', role: 'tablist' }, visible.map(function (tab) {
          return h('button', {
            class: 'tab' + ((A.tab[active] || (visible[0] && visible[0].key)) === tab.key ? ' active' : ''),
            role: 'tab',
            'aria-selected': (A.tab[active] || (visible[0] && visible[0].key)) === tab.key ? 'true' : 'false',
            onclick: function () { A.tab[active] = tab.key; A.error = ''; render() },
            onkeydown: function (event) {
              moveTab(event, Array.prototype.slice.call(event.currentTarget.parentNode.children), function (node) { A.tab[active] = node.getAttribute('data-tab'); A.error = ''; render() })
            },
            'data-tab': tab.key,
          }, tab.label)
        })),
        h('div', { class: 'panel' }, h('div', { class: 'asset-tab' }, tabBody())),
        recordsSection(),
        networkSection())
    }

    // —— AI 分析：日常语言提示词 + 可选模型 + 上传素材（表格/文档），交给模型分析 ——
    function readAsBase64 (file: File): Promise<string> {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader()
        reader.onload = function () { resolve(String(reader.result || '').split(',')[1] || '') }
        reader.onerror = function () { reject(reader.error || new Error('read failed')) }
        reader.readAsDataURL(file)
      })
    }

    function pickFiles (): Promise<File[]> {
      return new Promise(function (resolve) {
        var input = document.createElement('input')
        input.type = 'file'
        input.multiple = true
        input.accept = '.xlsx,.docx,.pdf,.csv,.tsv,.txt,.md,.json,.xml,.yaml,.yml'
        input.onchange = function () { resolve(Array.prototype.slice.call(input.files || [])) }
        input.click()
      })
    }

    function addFiles () {
      var draft = aiDraft()
      pickFiles().then(function (files) {
        return Promise.all(files.map(function (file) {
          return readAsBase64(file).then(function (data) { return { name: file.name, data: data } })
        }))
      }).then(function (rows) {
        draft.files = draft.files.concat(rows).slice(0, 6)
        render()
      }).catch(reportError)
    }

    function aiPanel () {
      var draft = aiDraft()
      var catalog = ((kit.state && kit.state() && kit.state().modelCatalog) || { providers: [], defaultSelection: null })
      var providers = catalog.providers || []
      var fallback = catalog.defaultSelection || { provider: '', model: '' }
      var chosen = draft.parserSelection && draft.parserSelection.model ? draft.parserSelection : null
      var selection = chosen || fallback
      var models = (providers.filter(function (item) { return item.id === selection.provider })[0] || { models: [] }).models
      var area = h('textarea', { id: 'asset-ai-prompt', rows: 5, maxlength: 8000, placeholder: t('asset.aiPlaceholder') })
      area.value = draft.prompt || ''
      area.addEventListener('input', function () { draft.prompt = area.value })
      var answer = AI.answer[A.tool]
      return h('section', { class: 'panel asset-ai' },
        h('div', { class: 'toolbar' }, h('h3', null, t('asset.aiTitle'))),
        h('p', { class: 'muted' }, t('asset.aiHint')),
        h('div', { class: 'field full' }, area),
        h('div', { class: 'row asset-ai-controls' },
          h('div', { class: 'field' },
            h('label', null, t('settings.provider')),
            h('select', { onchange: function (event) {
              draft.parserSelection = { provider: event.target.value, model: '' }
              render()
            } }, h('option', { value: '' }, t('common.none')), providers.map(function (item) {
              return h('option', { value: item.id, selected: item.id === selection.provider }, item.name)
            }))),
          h('div', { class: 'field' },
            h('label', null, t('settings.modelName')),
            h('select', { onchange: function (event) {
              draft.parserSelection = { provider: selection.provider, model: event.target.value }
            } }, h('option', { value: '' }, t('common.none')), models.map(function (item) {
              return h('option', { value: item.id, selected: item.id === selection.model }, item.name)
            }))),
          chosen
            ? h('button', { class: 'btn ghost', onclick: function () { draft.parserSelection = null; render() } }, t('analysis.modelReset'))
            : null,
          h('div', { class: 'asset-ai-actions' },
            h('button', { class: 'btn', onclick: addFiles }, t('asset.aiUpload')),
            draft.files.length ? h('button', { class: 'btn ghost', onclick: function () { draft.files = []; render() } }, t('asset.aiClearFiles')) : null,
            h('button', { class: 'btn primary', disabled: AI.busy, onclick: runAssist }, AI.busy ? t('asset.computing') : t('asset.aiRun')))),
        draft.files.length ? h('div', { class: 'asset-list' }, draft.files.map(function (file) { return h('span', { class: 'chip' }, file.name) })) : null,
        AI.error ? h('div', { class: 'notice error', role: 'alert' }, AI.error) : null,
        answer
          ? h('div', { class: 'asset-result' },
            h('div', { class: 'toolbar' }, h('h3', null, t('asset.aiAnswer')), answer.model ? h('span', { class: 'muted' }, '· ' + answer.model) : null),
            h('div', { class: 'asset-answer' }, answer.answer),
            answer.materials && answer.materials.length
              ? h('div', { class: 'muted' }, t('asset.aiMaterials') + '：' + answer.materials.map(function (item) { return item.name + '（' + item.kind + '）' }).join('、'))
              : null)
          : null)
    }

    function runAssist () {
      var draft = aiDraft()
      if (!(draft.prompt || '').trim()) { AI.error = t('asset.aiNeedPrompt'); render(); return }
      if (!draft.parserSelection && !((kit.state && kit.state() && kit.state().modelCatalog) || {}).defaultSelection) {
        AI.error = t('asset.aiNeedModel')
        render()
        return
      }
      AI.busy = true
      AI.error = ''
      render()
      var payload: any = { tool: A.tool, prompt: draft.prompt, files: draft.files }
      if (draft.parserSelection && draft.parserSelection.provider && draft.parserSelection.model) {
        payload.parserSelection = draft.parserSelection
      }
      api('asset/assist', payload).then(function (data) {
        AI.answer[A.tool] = data || null
      }).catch(function (error) {
        AI.error = error && error.message ? error.message : String(error)
      }).then(function () {
        AI.busy = false
        render()
      })
    }

    // 'asset' 是首页入口：只打开页面，保留上次选中的分析类型（默认资产研究）。
    function go (toolId) {
      if (toolId !== 'asset') A.tool = toolId
      if (!A.tab[A.tool]) {
        var tool = TYPES.filter(function (item) { return item.id === A.tool })[0]
        A.tab[A.tool] = tool ? tool.tabs[0].key : 'main'
      }
      A.error = ''
      AI.error = ''
      render()
    }

    function toolIds () {
      return TYPES.map(function (item) { return item.id })
    }

    return { page: page, go: go, toolIds: toolIds }
  }

  ;(window as any).AwbotdshInsightAssetViews = { install: install }
})()
