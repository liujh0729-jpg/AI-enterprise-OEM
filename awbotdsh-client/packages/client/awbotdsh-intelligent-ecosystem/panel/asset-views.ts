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

    // 当前工具、每个工具的活动页签、上一次计算结果与忙碌标记；network 是「从网络下载」的独立状态。
    var A: any = { tool: 'asset-research', tab: {}, result: {}, busy: false, network: { busy: false, result: null, error: '' } }

    // AI 分析：每个工具一份草稿（提示词、模型、已选素材）与最近一次回答。
    var AI: any = { draft: {}, answer: {}, busy: false, error: '' }

    function aiDraft () {
      if (!AI.draft[A.tool]) AI.draft[A.tool] = { prompt: '', parserSelection: null, files: [] }
      return AI.draft[A.tool]
    }

    // 五种分析类型共用一套页面：选类型只切换说明、页签与计算动作，不再各占一个入口。
    var TYPES: Array<{ id: string; title: string; desc: string; tabs: Array<{ key: string; label: string }> }> = [
      {
        id: 'asset-research', title: t('nav.assetResearch'), desc: t('asset.researchDesc'),
        tabs: [
          { key: 'metrics', label: t('asset.tabMetrics') },
          { key: 'correlation', label: t('asset.tabCorrelation') },
          { key: 'concentration', label: t('asset.tabConcentration') },
          { key: 'import', label: t('asset.tabImport') },
        ],
      },
      {
        id: 'portfolio', title: t('nav.portfolio'), desc: t('asset.portfolioDesc'),
        tabs: [
          { key: 'optimize', label: t('asset.tabOptimize') },
          { key: 'rebalance', label: t('asset.tabRebalance') },
          { key: 'frontier', label: t('asset.tabFrontier') },
        ],
      },
      {
        id: 'credit', title: t('nav.credit'), desc: t('asset.creditDesc'),
        tabs: [
          { key: 'profile', label: t('asset.tabProfile') },
          { key: 'transition', label: t('asset.tabTransition') },
          { key: 'lgd', label: t('asset.tabLgd') },
        ],
      },
      {
        id: 'credit-model', title: t('nav.creditModel'), desc: t('asset.modelDesc'),
        tabs: [
          { key: 'scorecard', label: t('asset.tabScorecard') },
          { key: 'monitor', label: t('asset.tabMonitor') },
          { key: 'abs', label: t('asset.tabAbs') },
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
      input.addEventListener('input', function () { remember(id, input.value) })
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
      return h('div', { class: 'asset-result' },
        h('div', { class: 'toolbar' },
          h('h3', null, t('asset.result')),
          h('button', { class: 'btn small', onclick: function () { saveRecord(data) } }, t('asset.saveResult'))),
        renderValue(data, 0))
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
    function compute (action, payload) {
      if (A.busy) return
      A.busy = true
      A.error = ''
      render()
      api(action.indexOf('asset/') === 0 ? action : 'asset/' + action, payload).then(function (data) {
        A.result[A.tool + ':' + actionKey()] = data
      }).catch(function (error) {
        A.error = error && error.message ? error.message : String(error)
      }).then(function () {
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
        textField(t('asset.topN'), 'a-topn', '5', '5'),
        computeBar(function () {
          var weights
          try { weights = parseList('a-weights') } catch (error) { return fail(error) }
          if (!requireList(weights)) return stopEmpty()
          var topN = numChecked('a-topn', t('asset.topN'), 5)
          if (topN === undefined) return render()
          compute('asset/concentration', { weights: weights, topN: topN })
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
        computeBar(function () {
          var weights, returns, cov, bounds
          try {
            weights = parseList('p-weights'); returns = parseList('p-returns'); cov = parseList('p-cov')
            var rawBounds = (fieldVal('p-bounds') || '').trim()
            bounds = rawBounds ? JSON.parse(rawBounds) : undefined
          } catch (error) { return fail(error) }
          // 空数组同样先拦住：与其它页签一致，避免后端只回一屏 null。
          if (!requireList(weights) || !requireList(returns) || !requireList(cov)) return stopEmpty()
          compute('portfolio/optimize', { weights: weights, expectedReturns: returns, covariances: cov, method: fieldVal('p-method'), bounds: bounds })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function frontierTab () {
      return h('div', null,
        areaField(t('asset.expectedReturns'), 'f-returns', '[0.08,0.05,0.12]'),
        areaField(t('asset.covariances'), 'f-cov', '[[0.04,0.01,0.02],[0.01,0.02,0.01],[0.02,0.01,0.09]]'),
        textField(t('asset.count'), 'f-count', '12', '12'),
        computeBar(function () {
          var returns, cov
          try { returns = parseList('f-returns'); cov = parseList('f-cov') } catch (error) { return fail(error) }
          if (!requireList(returns) || !requireList(cov)) return stopEmpty()
          var count = numChecked('f-count', t('asset.count'), 12)
          if (count === undefined) return render()
          compute('portfolio/frontier', { expectedReturns: returns, covariances: cov, count: count })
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
          try { target = parseList('rb-target'); current = parseList('rb-current') } catch (error) { return fail(error) }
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
          if (pool === undefined || rate === undefined || periods === undefined || defaultRate === undefined || prepay === undefined || recovery === undefined) return render()
          compute('abs/waterfall', {
            poolBalance: pool, poolRate: rate, periods: periods,
            defaultRate: defaultRate, prepaymentRate: prepay, recoveryRate: recovery,
            amortization: fieldVal('b-amort'), tranches: tranches,
          })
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
          try {
            assets = parseJson('r-assets', []); valuations = parseJson('r-vals', []); quotes = parseJson('r-quotes', []); settlements = parseJson('r-settle', [])
          } catch (error) { A.error = t('asset.invalidJson') + (error && error.message ? error.message : error); return render() }
          compute('rwa/profile', { assets: assets, valuations: valuations, quotes: quotes, settlements: settlements, asOf: fieldVal('r-asof') })
        }),
        notice(),
        lastResult() ? resultBox(lastResult()) : emptyState())
    }

    function tabBody () {
      var tool = A.tool
      var tab = A.tab[tool]
      if (tool === 'asset-research') {
        if (tab === 'correlation') return correlationTab()
        if (tab === 'concentration') return concentrationTab()
        if (tab === 'import') return importTab()
        return metricsTab()
      }
      if (tool === 'portfolio') return tab === 'frontier' ? frontierTab() : tab === 'rebalance' ? rebalanceTab() : optimizeTab()
      if (tool === 'credit') {
        if (tab === 'transition') return creditTransitionTab()
        if (tab === 'lgd') return creditLgdTab()
        return creditProfileTab()
      }
      if (tool === 'credit-model') return tab === 'abs' ? absTab() : tab === 'monitor' ? monitorTab() : scorecardTab()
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
      return h('div', { class: 'page' },
        h('section', { class: 'hero asset-hero' },
          h('div', { class: 'asset-hero-head' }, h('h2', null, t('nav.assetAnalysis')), h('label', { class: 'asset-type' }, h('span', null, t('asset.type')), typeSelect())),
          h('p', { class: 'asset-hero-desc' }, tool.title + '：' + tool.desc),
          hint()),
        aiPanel(),
        h('div', { class: 'tabs' }, tool.tabs.map(function (tab) {
          return h('button', {
            class: 'tab' + ((A.tab[active] || tool.tabs[0].key) === tab.key ? ' active' : ''),
            onclick: function () { A.tab[active] = tab.key; render() },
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
