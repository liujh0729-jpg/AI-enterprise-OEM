// AI-FDE / 企业咨询的面板视图：表单字段与模型目录来自 /api/intelligent-work/state 的 meta.analysis，
// 记录读写走 /api/intelligent-work/fde|consulting/*。以 window 命名空间挂到 app.js，保持原面板的单文件 IIFE 结构。
(function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    type PanelKit = import('./types/kit.ts').PanelKit
    var h = kit.h
    var t = kit.t
    var api = kit.api
    var apiGet = kit.apiGet
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var showModal = kit.showModal
    var confirmDialog = kit.confirmDialog
    var formatTime = kit.formatTime
    var render = kit.render

    var DRAFT: any = { fde: {}, consulting: {}, frameworks: {} }

    function catalog () {
      var meta = kit.state?.() && kit.state?.().meta && kit.state?.().meta.analysis
      return meta || { fdeFields: [], fdeGroups: [], consultingFields: [], consultingGroups: [], frameworks: [], frameworkGroups: [] }
    }

    function selectOf (options: any, value: any, onChange: any, placeholder?: any) {
      var node = h('select', { onchange: function () { onChange(node.value) } })
      if (placeholder) node.appendChild(h('option', { value: '' }, placeholder))
      options.forEach(function (option) {
        node.appendChild(h('option', { value: option.value, selected: option.value === value }, option.label))
      })
      return node
    }

    function fieldInput (field, value, onChange) {
      if (field.control === 'select') return selectOf(field.options, value || '', onChange)
      if (field.control === 'textarea') {
        var area = h('textarea', { rows: field.rows || 3, maxlength: field.maxLength || undefined, placeholder: field.placeholder || '' })
        area.value = value || ''
        area.addEventListener('input', function () { onChange(area.value) })
        return area
      }
      var input = h('input', { type: 'text', maxlength: field.maxLength || undefined, placeholder: field.placeholder || '' })
      input.value = value || ''
      input.addEventListener('input', function () { onChange(input.value) })
      return input
    }

    function fieldBlock (field, draft) {
      return h('div', { class: 'field' },
        h('label', null, field.label + (field.required ? ' *' : '')),
        fieldInput(field, draft[field.key], function (value) { draft[field.key] = value }),
        field.hint ? h('div', { class: 'hint' }, field.hint) : null)
    }

    function groupedFields (fields, groups, draft) {
      return (groups.length ? groups.map(function (group) { return group.key }) : ['']).map(function (groupKey) {
        var rows = fields.filter(function (field) { return !groupKey || field.group === groupKey })
        var group = groups.filter(function (item) { return item.key === groupKey })[0]
        return h('fieldset', { class: 'panel' },
          group ? h('legend', null, group.label) : null,
          group && group.desc ? h('p', { class: 'muted' }, group.desc) : null,
          rows.map(function (field) { return fieldBlock(field, draft) }))
      })
    }

    // 一行提示词 + 提交：主入口，也是 FDE / 咨询页面最先看到的东西。
    // 不再在这里选模型：点「开始分析」后提示词交给三栏工作台的 Agent，
    // 由宿主当前默认模型执行；分析结果经 MCP 工具写回，历史列表自动刷新。
    function promptBox (draft, placeholder, onSubmit) {
      var area = h('textarea', { id: 'analysis-prompt', rows: 6, maxlength: 8000, placeholder: placeholder })
      area.value = draft.prompt || ''
      area.addEventListener('input', function () { draft.prompt = area.value })
      return h('div', { class: 'panel' },
        h('h3', null, t('analysis.promptTitle')),
        h('p', { class: 'muted' }, t('analysis.promptHint')),
        h('div', { class: 'field full' }, area),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', disabled: kit.busy?.()?.(), onclick: onSubmit }, t('analysis.run'))))
    }

    /**
     * 把表单字段和提示词拼成交给 Agent 的一段话：
     * 标题说明任务，字段按「标签：值」列出（枚举取显示名），最后附用户自己写的一句话。
     */
    function composePrompt (kind, fields, draft, groups) {
      var lines: string[] = []
      lines.push(kind === 'fde' ? t('analysis.agentFdeTitle') : t('analysis.agentConsultingTitle'))
      var groupList = groups && groups.length ? groups : [{ key: '', label: '' }]
      groupList.forEach(function (group) {
        var rows = (fields || []).filter(function (field) { return !group.key || field.group === group.key })
        var filled = rows.map(function (field) {
          var raw = draft[field.key]
          var value = raw === undefined || raw === null ? '' : String(raw).trim()
          if (!value) return null
          if (field.control === 'select' && field.options) {
            var found = field.options.filter(function (option) { return option.value === value })[0]
            if (found) value = found.label
          }
          return '- ' + field.label + '：' + value
        }).filter(Boolean)
        if (filled.length) {
          if (group.label) lines.push('', '【' + group.label + '】')
          lines.push.apply(lines, filled)
        }
      })
      if (kind === 'consulting') {
        var picked = Object.keys(DRAFT.frameworks).filter(function (key) { return DRAFT.frameworks[key] })
        if (picked.length) {
          var labels = picked.map(function (key) {
            var item = (catalog().frameworks || []).filter(function (row) { return row.key === key })[0]
            return item ? item.label : key
          })
          lines.push('', '【' + t('consulting.frameworks') + '】', '- ' + labels.join('、'), '- 框架 key：' + picked.join(', '))
        }
      }
      var prompt = String(draft.prompt || '').trim()
      if (prompt) lines.push('', t('analysis.agentPromptLabel') + '：', prompt)
      lines.push('', t('analysis.agentToolsHint', { tool: kind === 'fde' ? 'analysis_fde' : 'analysis_consulting' }))
      return lines.join('\n')
    }

    /**
     * 把提示词交给三栏工作台：先弹窗预览可改，确认后通知宿主打开工作台并自动发送。
     * 面板单独打开（没有宿主）时只提示无法打开，不吞掉用户的输入。
     */
    function sendToAgent (kind, fields, groups, draft) {
      var textarea = h('textarea', { id: 'analysis-agent-prompt', rows: 14, style: 'width:100%' })
      textarea.value = composePrompt(kind, fields, draft, groups)
      showModal(t('analysis.agentTitle'), h('div', null,
        h('p', { class: 'muted' }, t('analysis.agentHint')),
        h('div', { class: 'field full' }, textarea)), [
        { label: t('common.cancel') },
        { label: t('analysis.agentSend'), kind: 'primary', onClick: function (close) {
          var text = textarea.value.trim()
          if (!text) { toast(t('analysis.agentEmpty'), 'error'); return }
          close()
          if (!window.parent || window.parent === window) { toast(t('analysis.agentNoHost'), 'error'); return }
          window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-ai-coding', prompt: text, autoSend: true }, window.location.origin)
          toast(t('analysis.agentSent'), 'ok')
        } },
      ], true)
    }

    // 专业字段收在折叠区里：不展开也不影响用提示词完成分析。
    function detailFold (fields, groups, draft) {
      return h('details', { class: 'panel analysis-details' },
        h('summary', null, t('analysis.detailsTitle')),
        h('p', { class: 'muted' }, t('analysis.detailsHint')),
        groupedFields(fields, groups, draft))
    }

    function payloadOf (kind, draft) {
      var body: any = Object.assign({}, draft)
      if (!body.parserSelection || !body.parserSelection.provider || !body.parserSelection.model) delete body.parserSelection
      if (kind === 'consulting') {
        var keys = Object.keys(DRAFT.frameworks).filter(function (key) { return DRAFT.frameworks[key] })
        if (keys.length) body.frameworks = keys
      }
      return body
    }

    function statusBadge (status) {
      var tone = status === 'success' ? 'green' : status === 'failed' ? 'red' : 'sky'
      return h('span', { class: 'badge ' + tone }, t('analysis.status.' + status))
    }

    function historyTable (kind, rows) {
      return table([
        { title: t('analysis.company'), key: 'companyName' },
        { title: t('analysis.industry'), key: 'industryLabel' },
        { title: t('analysis.status'), render: function (row) { return statusBadge(row.status) } },
        { title: t('analysis.score'), render: function (row) { return kind === 'fde' ? row.readinessScore : row.overallScore } },
        // 失败记录没有摘要：直接把服务端保留的错误信息显示出来，否则历史里只剩一个「失败」。
        { title: t('analysis.summary'), render: function (row) { return row.status === 'failed' ? (row.error || t('common.error')) : (kind === 'fde' ? row.oneLineDiagnosis : row.oneLineSummary) } },
        { title: t('analysis.createdAt'), render: function (row) { return formatTime(row.createdAt) } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar' },
              h('button', { class: 'btn small', onclick: function () { openDetail(kind, row.id) } }, t('analysis.detail')),
              h('button', {
                class: 'btn small',
                onclick: async function () {
                  if (!(await confirmDialog(t('analysis.removeConfirm'), { confirmLabel: t('analysis.remove') }))) return
                  // reload 只更新状态不重绘：删完要自己再绘一次，否则被删的行还留在表里。
                  api(kind + '/remove', { id: row.id }).then(function () {
                    toast(t('msg.deleted'), 'ok')
                    return Promise.resolve(kit.reload?.())
                  }).then(function () { render() }).catch(reportError)
                },
              }, t('analysis.remove')))
          },
        },
      ], rows, t(kind === 'fde' ? 'fde.empty' : 'consulting.empty'))
    }

    function listBlock (items) {
      if (!items || !items.length) return h('div', { class: 'muted' }, t('common.none'))
      return h('ul', { class: 'plain-list' }, items.map(function (item) {
        return h('li', null, typeof item === 'string' ? item : JSON.stringify(item))
      }))
    }

    function section (title, body) {
      return h('div', { class: 'panel' }, h('h3', null, title), body)
    }

    function fdeDetail (result) {
      return h('div', null,
        section(t('analysis.overview'), h('div', null,
          h('p', null, result.overview && result.overview.oneLineDiagnosis),
          h('p', { class: 'muted' }, (result.overview && result.overview.readinessLevel) + ' · ' + ((result.overview && result.overview.readinessScore) || 0) + ' 分'),
          result.overview && result.overview.industryBenchmark ? h('p', { class: 'muted' }, result.overview.industryBenchmark) : null)),
        section(t('analysis.dimensions'), table([
          { title: '维度', render: function (row) { return row.label } },
          { title: '分', key: 'score' },
          { title: '结论', key: 'verdict' },
          { title: '依据', key: 'evidence' },
        ], result.dimensions || [])),
        section(t('analysis.opportunities'), table([
          { title: '场景', key: 'name' },
          { title: '优先级', key: 'priority' },
          { title: '价值/可行', render: function (row) { return row.valueScore + ' / ' + row.feasibilityScore } },
          { title: '影响', key: 'expectedImpact' },
          { title: '风险', key: 'risk' },
        ], result.opportunities || [])),
        section(t('analysis.roadmap'), (result.roadmap || []).map(function (phase) {
          return h('div', { class: 'panel' }, h('h4', null, phase.phase + ' · ' + phase.name + (phase.duration ? '（' + phase.duration + '）' : '')), h('p', null, phase.objective), listBlock(phase.deliverables))
        })),
        section(t('analysis.kpis'), table([
          { title: '指标', key: 'name' },
          { title: '基线', key: 'baseline' },
          { title: '目标', key: 'target' },
          { title: '口径', key: 'measure' },
        ], result.kpis || [])),
        section(t('analysis.risks'), listBlock((result.risks || []).map(function (risk) { return risk.type + '：' + risk.risk + '（缓解：' + risk.mitigation + '）' }))),
        section(t('analysis.infoGaps'), listBlock((result.infoGaps || []).map(function (gap) { return gap.topic + '：' + gap.question }))))
    }

    function consultingDetail (result) {
      return h('div', null,
        section(t('analysis.overview'), h('div', null,
          h('p', null, result.overview && result.overview.oneLineSummary),
          h('p', { class: 'muted' }, ((result.overview && result.overview.overallScore) || 0) + ' 分 · ' + ((result.overview && result.overview.stage) || '')),
          result.overview && result.overview.focus ? h('p', null, result.overview.focus) : null)),
        section(t('analysis.crossInsights'), (result.crossInsights || []).map(function (item) {
          return h('div', { class: 'panel' }, h('h4', null, item.title), h('p', null, item.detail))
        })),
        section(t('analysis.recommendations'), (result.recommendations || []).map(function (item) {
          return h('div', { class: 'panel' }, h('h4', null, item.horizon + ' · ' + item.title), h('p', null, item.action), h('p', { class: 'muted' }, item.rationale), item.kpi ? h('p', { class: 'muted' }, 'KPI：' + item.kpi) : null)
        })),
        (result.frameworks || []).map(function (item) {
          return section(item.label + '（' + item.score + ' 分）', h('div', null,
            h('p', null, item.verdict),
            h('p', { class: 'muted' }, item.summary),
            (item.sections || []).map(function (row) { return h('div', null, h('h4', null, row.title), listBlock(row.items)) }),
            item.actions && item.actions.length ? h('div', null, h('h4', null, t('analysis.actions')), listBlock(item.actions)) : null))
        }),
        section(t('analysis.risks'), listBlock((result.risks || []).map(function (risk) { return risk.risk + '（应对：' + risk.mitigation + '）' }))))
    }

    function openDetail (kind, id) {
      apiGet(kind + '/analysis', { id: id }).then(function (row) {
        var body = h('div', null,
          h('p', { class: 'muted' }, row.companyName + ' · ' + row.industryLabel + ' · ' + formatTime(row.createdAt)),
          row.status === 'failed' ? h('div', { class: 'notice error' }, row.error || t('common.error')) : null,
          row.result ? (kind === 'fde' ? fdeDetail(row.result) : consultingDetail(row.result)) : h('div', { class: 'muted' }, t('common.none')))
        showModal(kind === 'fde' ? t('fde.title') : t('consulting.title'), body, [], true)
      }).catch(reportError)
    }

    function submit (kind, payload, label) {
      if (kit.busy?.()?.()) return
      kit.busy?.()?.(true)
      toast(t('analysis.running'), '')
      // 提交中立即重绘，按钮进入禁用态；重复点击由上面的 busy 判断挡住（幂等）。
      render()
      api(kind + '/analyze', payload).then(function (row) {
        toast(t('msg.saved'), 'ok')
        return kit.reload?.().then(function () { openDetail(kind, row.id) })
      }).catch(function (error) {
        // 失败记录已在服务端落库（带 error）：刷新历史并留在页面上，用户能看到失败原因。
        reportError(error)
        return Promise.resolve(kit.reload?.()).then(function () { render() })
      }).finally(function () {
        kit.busy?.()?.(false)
        render()
      })
    }

    function fdePage () {
      var meta = catalog()
      var draft = DRAFT.fde
      var history = kit.history?.('fde')
      return h('div', { class: 'page' },
        h('div', { class: 'panel' },
          h('h2', null, t('fde.title')),
          h('p', { class: 'muted' }, t('fde.desc'))),
        promptBox(draft, t('analysis.fdePlaceholder'), function () {
          sendToAgent('fde', meta.fdeFields || [], meta.fdeGroups || [], draft)
        }),
        // 补充信息紧跟在提示词下面，不单独占一页。
        detailFold(meta.fdeFields || [], meta.fdeGroups || [], draft),
        h('h3', { class: 'section-title' }, t('fde.history')),
        historyTable('fde', history))
    }

    function toggleFramework (key, checked) {
      DRAFT.frameworks[key] = checked
    }

    function consultingPage () {
      var meta = catalog()
      var draft = DRAFT.consulting
      var history = kit.history?.('consulting')
      var frameworks = meta.frameworks || []
      var groups = meta.frameworkGroups || []
      return h('div', { class: 'page' },
        h('div', { class: 'panel' },
          h('h2', null, t('consulting.title')),
          h('p', { class: 'muted' }, t('consulting.desc'))),
        promptBox(draft, t('analysis.consultingPlaceholder'), function () {
          var keys = Object.keys(DRAFT.frameworks).filter(function (key) { return DRAFT.frameworks[key] })
          if (!keys.length) { toast(t('consulting.frameworks') + '：' + t('common.none'), 'error'); return }
          sendToAgent('consulting', meta.consultingFields || [], meta.consultingGroups || [], draft)
        }),
        h('fieldset', { class: 'panel' },
          h('legend', null, t('consulting.frameworks')),
          h('p', { class: 'muted' }, t('analysis.frameworksHint')),
          groups.map(function (group) {
            return h('div', { class: 'panel' },
              h('h4', null, group.label),
              h('p', { class: 'muted' }, group.desc),
              frameworks.filter(function (item) { return item.group === group.key }).map(function (item) {
                var box = h('input', { type: 'checkbox', checked: !!DRAFT.frameworks[item.key], onchange: function (event) { toggleFramework(item.key, event.target.checked) } })
                return h('label', { class: 'check-row' }, box, h('span', null, item.label), h('span', { class: 'muted' }, ' ' + item.desc))
              }))
          })),
        detailFold(meta.consultingFields || [], meta.consultingGroups || [], draft),
        h('h3', { class: 'section-title' }, t('consulting.history')),
        historyTable('consulting', history))
    }

    return { fdePage: fdePage, consultingPage: consultingPage, openDetail: openDetail }
  }

  ;(window as any).AwbotdshInsightAnalysisViews = { install: install }
})()
