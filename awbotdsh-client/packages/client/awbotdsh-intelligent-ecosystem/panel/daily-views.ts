// 日常工作面板：工作台（招投标 / 多维表格）、标书向导与本地 / 云端多维表格浏览。
// 接口走 /api/intelligent-work/daily/*；以 window 命名空间挂到 app.js，保持单文件 IIFE 结构。
if (!(window as any).AwbotdshInsightDailyViews) (function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    var h = kit.h
    var t = kit.t
    // 本域接口全部挂在 /api/intelligent-work/daily/* 下：统一补前缀，调用点只写动作名。
    var dailyPath = function (action: string) { return action.indexOf('daily/') === 0 ? action : 'daily/' + action }
    var api = function (action: string, body?: unknown) { return kit.api(dailyPath(action), body) }
    var apiGet = function (action: string, params?: Record<string, unknown>) { return kit.apiGet(dailyPath(action), params) }
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var showModal = kit.showModal
    var formatTime = kit.formatTime
    var render = kit.render
    // AI 邮箱由宿主侧面板承载；宿主未接线时这张卡片不出现，避免点开空白。
    var openMail = kit.openMail
    // 会议：独立脚本加载；缺失时卡片与入口不出现。
    var meetingViews: any = (window as any).AwbotdshInsightMeetingViews
      ? (window as any).AwbotdshInsightMeetingViews.install({
        h: h, t: t, api: kit.api, apiGet: kit.apiGet, table: table, toast: toast,
        reportError: reportError, showModal: showModal, formatTime: formatTime, render: render
      })
      : null

    var D: any = {
      page: 'home',
      sources: [],
      account: null,
      keyword: '',
      region: '',
      days: '',
      picked: [],
      searching: false,
      result: null,
      saveTarget: 'local',
      saveTableId: 0,
      saveTableName: '',
      saving: false,
      projects: null,
      project: null,
      sectionPrompt: {},
      pptProjects: null,
      pptProject: null,
      pptStyles: null,
      pptPrompt: {},
      tableTab: 'cloud',
      cloudTables: null,
      localTables: null,
      tableId: 0,
      tableRows: null,
      rowPage: 1,
      busy: false,
      error: ''
    }

    function go (page) {
      if (page === 'meeting' && meetingViews) {
        D.page = 'meeting'
        D.error = ''
        render()
        meetingViews.go('home')
        return
      }
      D.page = page
      D.error = ''
      render()
      if (page === 'home') void loadMeta().then(function () { render() })
      if (page === 'tender') void loadTender()
      if (page === 'tables') void loadTables()
      if (page === 'bid') void loadProjects()
      if (page === 'ppt') void loadPpt()
    }

    function notice () {
      return D.error ? h('div', { class: 'notice error' }, D.error) : null
    }

    var metaPromise: Promise<unknown> | null = null

    /** 账号与数据源目录：一次会话内缓存，增删来源后由 loadMeta 强制重取。 */
    function loadMeta () {
      if (metaPromise) return metaPromise
      metaPromise = Promise.all([
        apiGet('daily/state').then(function (state) {
          D.sources = (state && state.sources) || []
          D.account = (state && state.account) || null
          // 默认多选沿用设置页保存的启用集合；未保存时回退前两个内置源。
          if (!D.picked.length) {
            var enabled = (state && state.enabledSources) || []
            var valid = D.sources.map(function (source) { return source.key })
            D.picked = enabled.filter(function (key) { return valid.indexOf(key) >= 0 })
          }
        }),
        apiGet('daily/account').then(function (account) {
          if (account) D.account = account
        }).catch(function () {})
      ]).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      })
      return metaPromise
    }

    /** 来源增删后清缓存重取。 */
    function reloadMeta () {
      metaPromise = null
      return loadMeta().then(function () { render() })
    }

    /* ------------------------------------------------ 工作台 */

    function workbench () {
      var cards = [
        { tag: 'BID', title: t('daily.tabSearch'), desc: t('daily.tenderCardDesc'), id: 'tender' },
        { tag: 'DOC', title: t('daily.tabBid'), desc: t('daily.bidCardDesc'), id: 'bid' },
        { tag: 'PPT', title: t('daily.pptTitle'), desc: t('daily.pptDesc'), id: 'ppt' },
        { tag: 'TABLE', title: t('daily.tableTitle'), desc: t('daily.tableDesc'), id: 'tables' }
      ]
      if (openMail) cards.push({ tag: 'MAIL', title: t('daily.mailCardTitle'), desc: t('daily.mailCardDesc'), id: 'mail' })
      if (meetingViews) cards.push({ tag: 'MEET', title: t('daily.meetingCardTitle'), desc: t('daily.meetingCardDesc'), id: 'meeting' })
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.workbench')),
          h('p', null, t('daily.workbenchDesc')),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, D.account && D.account.connected ? t('daily.accountOn') : t('daily.accountOff')))),
        notice(),
        h('div', { class: 'feature-grid' }, cards.map(function (card) {
          return h('article', { class: 'feature-card' },
            h('div', { class: 'tagline' }, card.tag),
            h('h3', null, card.title),
            h('p', null, card.desc),
            h('div', { class: 'actions' },
              h('button', { class: 'btn primary', onclick: function () { card.id === 'mail' && openMail ? openMail() : go(card.id) } }, t('home.open'))))
        })))
    }

    /* ------------------------------------------------ 招投标 */

    function loadTender () {
      return loadMeta().then(function () {
        if (!D.picked.length) D.picked = D.sources.slice(0, 2).map(function (source) { return source.key })
        render()
      })
    }

    function tenderPage () {
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.tabSearch')),
          h('p', null, t('daily.tenderCardDesc'))),
        notice(),
        tenderSearch())
    }

    function bidPage () {
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.tabBid')),
          h('p', null, t('daily.bidCardDesc'))),
        notice(),
        bidProjects())
    }

    function sourceRow (source) {
      var on = D.picked.indexOf(source.key) >= 0
      return h('label', { class: 'row', title: source.note || '' },
        h('input', {
          type: 'checkbox',
          checked: on,
          onchange: function (event) {
            if (event.target.checked) { if (D.picked.indexOf(source.key) < 0) D.picked.push(source.key) }
            else D.picked = D.picked.filter(function (key) { return key !== source.key })
          }
        }),
        h('span', null, source.name + (source.builtin ? '' : ' · ' + t('daily.custom'))),
        source.note ? h('span', { class: 'muted' }, source.note) : null,
        !source.builtin ? h('button', {
          class: 'btn small danger',
          onclick: function (event) {
            event.preventDefault()
            api('tender/source/remove', { key: source.key }).then(reloadMeta).catch(reportError)
          }
        }, t('common.delete')) : null)
    }

    function tenderSearch () {
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.sourcesTitle')),
          h('div', { class: 'row', style: 'gap:10px 18px' }, D.sources.map(sourceRow)),
          h('div', { class: 'toolbar', style: 'margin-top:10px' },
            h('input', { type: 'text', placeholder: t('daily.customName'), id: 'daily-source-name' }),
            h('input', { type: 'text', placeholder: 'https://', id: 'daily-source-url' }),
            h('button', {
              class: 'btn',
              onclick: function () {
                var name = (document.getElementById('daily-source-name') as any).value
                var url = (document.getElementById('daily-source-url') as any).value
                api('tender/source/save', { name: name, url: url }).then(function () { toast(t('msg.saved'), 'ok'); return reloadMeta() }).catch(reportError)
              }
            }, t('daily.addSource')))),
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('input', { type: 'search', placeholder: t('daily.keyword'), value: D.keyword, onchange: function (event) { D.keyword = event.target.value } }),
            h('input', { type: 'text', placeholder: t('daily.region'), value: D.region, onchange: function (event) { D.region = event.target.value } }),
            h('input', { type: 'number', placeholder: t('daily.days'), value: D.days, style: 'width:110px', onchange: function (event) { D.days = event.target.value } }),
            h('button', { class: 'btn primary', disabled: D.searching, onclick: runSearch }, D.searching ? t('common.loading') : t('daily.search'))),
          h('div', { class: 'muted' }, t('daily.picked', { count: D.picked.length }))),
        D.result ? tenderResult() : null)
    }

    function runSearch () {
      D.searching = true
      D.error = ''
      render()
      api('tender/search', { keyword: D.keyword, region: D.region, days: Number(D.days) || 0, sources: D.picked }).then(function (result) {
        D.result = result
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.searching = false
        render()
      })
    }

    function tenderResult () {
      var rows = (D.result && D.result.rows) || []
      var stats = (D.result && D.result.sources) || []
      var warnings = (D.result && D.result.warnings) || []
      var columns = [
        { title: t('daily.projectName'), render: function (row) { return row.sourceUrl ? h('a', { class: 'link', href: row.sourceUrl, target: '_blank', rel: 'noreferrer' }, row.projectName) : row.projectName } },
        { title: t('daily.purchaser'), key: 'purchaser' },
        { title: t('daily.colRegion'), key: 'region' },
        { title: t('daily.budget'), render: function (row) { return row.budget === null ? t('common.none') : row.budget + ' ' + t('daily.wan') } },
        { title: t('daily.deadline'), key: 'deadline' },
        { title: t('daily.source'), key: 'sourceName' }
      ]
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.resultTitle', { count: rows.length })),
        stats.map(function (stat) {
          return h('div', { class: 'muted' }, stat.name + '：' + t('daily.statLine', { pages: stat.pages, rows: stat.rows }) + (stat.error ? ' · ' + stat.error : ''))
        }),
        warnings.length ? h('div', { class: 'notice warn' }, warnings.slice(0, 4).join('；')) : null,
        table(columns, rows, t('daily.noRows')),
        rows.length ? h('div', { class: 'panel', style: 'margin-top:14px' },
          h('h3', null, t('daily.saveTitle')),
          h('div', { class: 'toolbar' },
            h('select', { onchange: function (event) { D.saveTarget = event.target.value } },
              h('option', { value: 'local', selected: D.saveTarget === 'local' }, t('daily.saveLocal')),
              h('option', { value: 'cloud', selected: D.saveTarget === 'cloud' }, t('daily.saveCloud'))),
            h('input', { type: 'number', placeholder: t('daily.tableId'), value: D.saveTableId || '', style: 'width:130px', onchange: function (event) { D.saveTableId = Number(event.target.value) || 0 } }),
            h('input', { type: 'text', placeholder: t('daily.tableName'), value: D.saveTableName, onchange: function (event) { D.saveTableName = event.target.value } }),
            h('button', { class: 'btn primary', disabled: D.saving, onclick: saveTenderRows }, D.saving ? t('common.loading') : t('daily.saveRows'))),
          h('div', { class: 'muted' }, t('daily.saveHint'))) : null)
    }

    function saveTenderRows () {
      D.saving = true
      api('tender/save', {
        rows: D.result.rows,
        target: D.saveTarget,
        tableId: D.saveTableId,
        tableName: D.saveTableName
      }).then(function (result) {
        toast(t('daily.savedRows', { created: result.created || 0, updated: result.updated || 0, skipped: result.skipped || 0 }), 'ok')
        if (D.saveTarget === 'cloud' && D.tableTab === 'cloud') D.cloudTables = null
        if (D.saveTarget === 'local' && D.tableTab === 'local') D.localTables = null
      }).catch(reportError).finally(function () {
        D.saving = false
        render()
      })
    }

    /* ------------------------------------------------ 标书项目 */

    function loadProjects () {
      return apiGet('daily/bid/projects').then(function (rows) {
        D.projects = rows || []
      }).catch(function (error) {
        D.projects = []
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function openProject (id) {
      D.page = 'bid-project'
      D.project = null
      D.error = ''
      render()
      apiGet('daily/bid/project', { id: id }).then(function (project) {
        D.project = project
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function bidProjects () {
      var rows = D.projects || []
      var columns = [
        { title: t('daily.projectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openProject(row.id) } }, row.title) } },
        { title: t('daily.progress'), render: function (row) { return (row.doneCount || 0) + ' / ' + (row.sectionCount || 0) } },
        { title: t('daily.confirmed'), render: function (row) { return row.outlineConfirmed ? t('daily.yes') : t('daily.no') } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: function () {
            if (!window.confirm(t('daily.deleteConfirm'))) return
            api('bid/project/remove', { id: row.id }).then(function () { return loadProjects() }).catch(reportError)
          } }, t('common.delete'))
        } }
      ]
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.newProject')),
          h('div', { class: 'field' }, h('label', null, t('daily.projectTitle')), h('input', { type: 'text', id: 'bid-new-title' })),
          h('div', { class: 'field' }, h('label', null, t('daily.tenderText')),
            h('textarea', { id: 'bid-new-text', rows: 6, placeholder: t('daily.tenderTextHint') })),
          h('div', { class: 'row' },
            h('div', { class: 'field' }, h('label', null, t('daily.targetMin')), h('input', { type: 'number', id: 'bid-new-min', style: 'width:140px' })),
            h('div', { class: 'field' }, h('label', null, t('daily.targetMax')), h('input', { type: 'number', id: 'bid-new-max', style: 'width:140px' })),
            h('button', { class: 'btn primary', onclick: createProject }, t('daily.createProject')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.myProjects')),
          table(columns, rows, t('daily.noProjects'))))
    }

    function createProject () {
      var body = {
        title: (document.getElementById('bid-new-title') as any).value,
        tenderText: (document.getElementById('bid-new-text') as any).value,
        targetMin: Number((document.getElementById('bid-new-min') as any).value) || 0,
        targetMax: Number((document.getElementById('bid-new-max') as any).value) || 0
      }
      api('bid/project/create', body).then(function (project) {
        toast(t('msg.saved'), 'ok')
        openProject(project.id)
      }).catch(reportError)
    }

    function bidProjectPage () {
      if (!D.project) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.project
      var totalChars = project.sections.reduce(function (sum, section) { return sum + (section.content || '').length }, 0)
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('p', null, t('daily.projectMeta', { min: project.targetMin || '?', max: project.targetMax || '?', chars: totalChars })),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, project.outlineSource ? t('daily.outline' + (project.outlineSource === 'extracted' ? 'Extracted' : 'Generated')) : t('daily.outlineNone')),
            h('span', { class: 'pill' }, project.outlineConfirmed ? t('daily.confirmed') : t('daily.unconfirmed')))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.step1')),
          h('div', { class: 'row' },
            h('div', { class: 'field' }, h('label', null, t('daily.targetMin')), h('input', { type: 'number', id: 'bid-outline-min', value: project.targetMin || '', style: 'width:140px' })),
            h('div', { class: 'field' }, h('label', null, t('daily.targetMax')), h('input', { type: 'number', id: 'bid-outline-max', value: project.targetMax || '', style: 'width:140px' })),
            h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { runOutline(false) } }, t('daily.readOutline')),
            h('button', { class: 'btn', disabled: D.busy, onclick: function () { runOutline(true) } }, t('daily.genOutline')))),
        project.requirements ? h('div', { class: 'panel' }, h('h3', null, t('daily.requirements')), h('div', { class: 'excerpt' }, project.requirements)) : null,
        project.sections.length ? outlinePanel(project) : null)
    }

    function runOutline (forceGenerate) {
      D.busy = true
      D.error = ''
      render()
      api('bid/outline', {
        id: D.project.id,
        targetMin: Number((document.getElementById('bid-outline-min') as any).value) || 0,
        targetMax: Number((document.getElementById('bid-outline-max') as any).value) || 0,
        forceGenerate: forceGenerate
      }).then(function (project) {
        D.project = project
        toast(t('daily.outlineReady'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function outlinePanel (project) {
      var locked = project.outlineConfirmed
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.step2')),
        h('div', { class: 'muted' }, t('daily.outlineHint')),
        project.sections.map(function (section, index) {
          var promptValue = D.sectionPrompt[section.id] === undefined ? section.prompt : D.sectionPrompt[section.id]
          return h('div', { class: 'panel', style: 'margin-top:10px' },
            h('div', { class: 'row' },
              h('input', { type: 'text', value: section.title, style: 'flex:1', disabled: locked, onchange: function (event) { section.title = event.target.value } }),
              h('span', { class: 'badge ' + (section.status === 'done' ? 'green' : section.status === 'failed' ? 'red' : 'gray') }, section.status),
              h('input', { type: 'number', value: section.weight, title: t('daily.weight'), style: 'width:80px', disabled: locked, onchange: function (event) { section.weight = Number(event.target.value) || 1 } }),
              h('input', { type: 'number', value: section.targetChars || '', title: t('daily.targetChars'), style: 'width:110px', disabled: locked, onchange: function (event) { section.targetChars = Number(event.target.value) || 0 } }),
              h('button', { class: 'btn small', disabled: locked, onclick: function () { project.sections.splice(index, 1); render() } }, t('common.delete'))),
            h('div', { class: 'field', style: 'margin-top:8px' }, h('label', null, t('daily.prompt')),
              h('textarea', { rows: 3, onchange: function (event) { D.sectionPrompt[section.id] = event.target.value } }, promptValue)),
            h('div', { class: 'row' },
              h('div', { class: 'field', style: 'flex:1' }, h('label', null, t('daily.bindSkills')),
                h('select', { multiple: true, size: 3, onchange: function (event) { section.skills = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, skillOptions(section.skills))),
              h('div', { class: 'field', style: 'flex:1' }, h('label', null, t('daily.bindKnowledge')),
                h('select', { multiple: true, size: 3, onchange: function (event) { section.knowledge = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, projectOptions(section.knowledge)))),
            h('div', { class: 'row', style: 'margin-top:8px' },
              h('button', { class: 'btn small primary', disabled: locked || D.busy, onclick: function () { generateSection(section.id) } }, section.content ? t('daily.regen') : t('daily.generate')),
              section.content ? h('span', { class: 'muted' }, t('daily.chars', { count: section.content.length })) : null,
              section.error ? h('span', { class: 'badge red' }, section.error) : null),
            section.content ? h('div', { class: 'excerpt', style: 'margin-top:8px' }, section.content.slice(0, 1200)) : null)
        }),
        h('div', { class: 'toolbar', style: 'margin-top:14px' },
          locked
            ? h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { generateAll() } }, t('daily.genAll'))
            : h('button', { class: 'btn primary', onclick: function () { confirmOutline(project) } }, t('daily.confirmOutline')),
          locked ? h('button', { class: 'btn', onclick: function () { downloadBid('markdown') } }, t('daily.exportMd')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { downloadBid('word') } }, t('daily.exportWord')) : null))
    }

    function skillOptions (selected) {
      var skills = kit.skills ? kit.skills() : []
      if (!skills.length) return [h('option', { disabled: true }, t('daily.noSkills'))]
      return skills.map(function (skill) {
        return h('option', { value: skill.name, selected: (selected || []).indexOf(skill.name) >= 0 }, skill.name + (skill.description ? ' · ' + skill.description.slice(0, 40) : ''))
      })
    }

    function projectOptions (selected) {
      var projects = kit.knowledgeProjects ? kit.knowledgeProjects() : []
      if (!projects.length) return [h('option', { disabled: true }, t('daily.noKnowledge'))]
      return projects.map(function (project) {
        return h('option', { value: project.name, selected: (selected || []).indexOf(project.name) >= 0 }, project.name + ' (' + project.count + ')')
      })
    }

    function confirmOutline (project) {
      var sections = project.sections.map(function (section) {
        return D.sectionPrompt[section.id] === undefined ? section : Object.assign({}, section, { prompt: D.sectionPrompt[section.id] })
      })
      api('bid/outline/save', { id: project.id, sections: sections, confirm: true }).then(function (saved) {
        D.project = saved
        toast(t('daily.confirmed'), 'ok')
        render()
      }).catch(reportError)
    }

    function generateSection (sectionId) {
      D.busy = true
      render()
      api('bid/section/generate', { id: D.project.id, sectionId: sectionId, prompt: D.sectionPrompt[sectionId] }).then(function (project) {
        D.project = project
        toast(t('msg.saved'), 'ok')
      }).catch(function (error) {
        toast(t('common.error') + '：' + (error && error.message ? error.message : String(error)), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function generateAll () {
      D.busy = true
      render()
      api('bid/generate-all', { id: D.project.id }).then(function (result) {
        D.project = result.project || D.project
        var failures = (result && result.failures) || []
        toast(failures.length ? t('daily.genAllPartial', { count: failures.length }) : t('daily.genAllDone'), failures.length ? 'error' : 'ok')
      }).catch(function (error) {
        toast(t('common.error') + '：' + (error && error.message ? error.message : String(error)), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function downloadBid (format) {
      window.location.href = '/api/intelligent-work/daily/download?what=bid&id=' + D.project.id + '&format=' + format
    }

    /* ------------------------------------------------ 多维表格 */

    function loadTables () {
      if (!D.account || !D.account.connected) {
        return loadMeta().then(function () {
          return D.tableTab === 'cloud' && (!D.account || !D.account.connected) ? null : loadTableData()
        })
      }
      return loadTableData()
    }

    function loadTableData () {
      var target = D.tableTab === 'cloud'
        ? apiGet('daily/table/cloud').then(function (rows) { D.cloudTables = rows || [] })
        : apiGet('daily/table/local').then(function (rows) { D.localTables = rows || [] })
      return target.catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function tablesPage () {
      var connected = !!(D.account && D.account.connected)
      var tabs = [['cloud', t('daily.tabCloud')], ['local', t('daily.tabLocal')]]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.tableTitle')),
          h('p', null, t('daily.tableDesc'))),
        notice(),
        h('div', { class: 'tabs' }, tabs.map(function (tab) {
          return h('button', {
            class: 'tab ' + (D.tableTab === tab[0] ? 'active' : ''),
            onclick: function () { D.tableTab = tab[0]; D.error = ''; D.tableId = 0; D.tableRows = null; render(); void loadTableData() }
          }, tab[1])
        })),
        D.tableTab === 'cloud' && !connected
          ? h('div', { class: 'notice warn' }, t('daily.cloudLoginHint'))
          : D.tableId ? tableView() : tableList())
    }

    function tableList () {
      var rows = (D.tableTab === 'cloud' ? D.cloudTables : D.localTables) || []
      var columns = [
        { title: t('daily.tableListName'), render: function (row) {
          return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openTable(row.id) } }, row.name)
        } },
        { title: t('daily.fieldCount'), render: function (row) { return (row.fields || []).length } },
        { title: t('daily.rowCount'), render: function (row) { return row.rowCount === undefined ? t('common.none') : row.rowCount } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } }
      ]
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('input', { type: 'text', placeholder: t('daily.tableListName'), id: 'daily-table-name' }),
          h('button', {
            class: 'btn primary',
            onclick: function () {
              var name = (document.getElementById('daily-table-name') as any).value
              var action = D.tableTab === 'cloud' ? 'table/cloud/create' : 'table/local/create'
              api(action, { name: name }).then(function (created) {
                toast(t('msg.saved'), 'ok')
                openTable(created && created.id)
              }).catch(reportError)
            }
          }, t('daily.newTable'))),
        table(columns, rows, t('daily.noTables')))
    }

    function openTable (id) {
      if (!id) return
      D.tableId = id
      D.rowPage = 1
      D.tableRows = null
      render()
      loadRows()
    }

    function loadRows () {
      var action = D.tableTab === 'cloud' ? 'daily/table/cloud/rows' : 'daily/table/local/rows'
      return apiGet(action, { id: D.tableId, page: D.rowPage, pageSize: 50 }).then(function (page) {
        D.tableRows = page
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function tableDetail () {
      var tables = (D.tableTab === 'cloud' ? D.cloudTables : D.localTables) || []
      return tables.filter(function (item) { return item.id === D.tableId })[0] || null
    }

    function tableView () {
      var detail = tableDetail()
      var fields = (detail && detail.fields) || []
      var rows = (D.tableRows && D.tableRows.list) || []
      var columns = fields.map(function (field) {
        return { title: field.name, render: function (row) {
          var value = row.data ? row.data[field.fieldKey] : undefined
          return value === undefined || value === null || value === '' ? t('common.none') : typeof value === 'object' ? JSON.stringify(value) : String(value)
        } }
      })
      columns.push({ title: t('common.actions'), render: function (row) {
        return h('span', null,
          h('button', { class: 'btn small', onclick: function () { editRow(fields, row) } }, t('common.edit')),
          h('button', { class: 'btn small danger', onclick: function () { removeRow(row.id) } }, t('common.delete')))
      } })
      var total = (D.tableRows && D.tableRows.total) || 0
      return h('div', null,
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn', onclick: function () { D.tableId = 0; D.tableRows = null; render() } }, '← ' + t('home.back')),
            h('h3', { style: 'margin:0' }, detail ? detail.name : t('daily.tableListName')),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn', onclick: function () { addRow(fields) } }, t('daily.addRow')),
            D.tableTab === 'local' ? h('button', { class: 'btn', onclick: function () { window.location.href = '/api/intelligent-work/daily/download?what=table&id=' + D.tableId } }, t('common.download')) : null)),
        h('div', { class: 'panel' },
          table(columns, rows, t('daily.noRows')),
          h('div', { class: 'toolbar', style: 'margin-top:10px' },
            h('button', { class: 'btn', disabled: D.rowPage <= 1, onclick: function () { D.rowPage = Math.max(1, D.rowPage - 1); loadRows() } }, t('intel.prev')),
            h('span', { class: 'muted' }, t('intel.page', { page: D.rowPage }) + ' · ' + total),
            h('button', { class: 'btn', disabled: rows.length < 50, onclick: function () { D.rowPage += 1; loadRows() } }, t('intel.next')))))
    }

    function rowForm (fields, initial, onConfirm) {
      var values = Object.assign({}, initial || {})
      var inputs = fields.map(function (field) {
        return h('div', { class: 'field' },
          h('label', null, field.name),
          h('input', { type: 'text', value: values[field.fieldKey] === undefined || values[field.fieldKey] === null ? '' : String(values[field.fieldKey]), onchange: function (event) { values[field.fieldKey] = event.target.value } }))
      })
      showModal(t('daily.rowEdit'), h('div', null, inputs.length ? inputs : h('div', { class: 'muted' }, t('daily.noFields'))), [
        { label: t('common.save'), kind: 'primary', onClick: function (close) { onConfirm(values).then(close) } }
      ])
    }

    function addRow (fields) {
      rowForm(fields, {}, function (values) {
        var action = D.tableTab === 'cloud' ? 'table/cloud/row/add' : 'table/local/row/add'
        return api(action, { id: D.tableId, data: values }).then(function () { toast(t('msg.saved'), 'ok'); return loadRows() }).catch(reportError)
      })
    }

    function editRow (fields, row) {
      rowForm(fields, row.data, function (values) {
        var action = D.tableTab === 'cloud' ? 'table/cloud/row/update' : 'table/local/row/update'
        return api(action, { id: D.tableId, rowId: row.id, data: values }).then(function () { toast(t('msg.saved'), 'ok'); return loadRows() }).catch(reportError)
      })
    }

    function removeRow (rowId) {
      if (!window.confirm(t('daily.rowDeleteConfirm'))) return
      var action = D.tableTab === 'cloud' ? 'table/cloud/row/remove' : 'table/local/row/remove'
      api(action, { id: D.tableId, rowId: rowId }).then(function () { return loadRows() }).catch(reportError)
    }

    /* ------------------------------------------------ 总调度 */

    function page () {
      if (D.page === 'meeting' && meetingViews) return meetingViews.page()
      if (D.page === 'tender') return tenderPage()
      if (D.page === 'bid') return bidPage()
      if (D.page === 'tables') return tablesPage()
      if (D.page === 'bid-project') return bidProjectPage()
      if (D.page === 'ppt') return pptPage()
      if (D.page === 'ppt-project') return pptProjectPage()
      return workbench()
    }

    /* ------------------------------------------------ 写 PPT */

    function loadPpt () {
      var tasks = [
        apiGet('daily/ppt/projects').then(function (rows) { D.pptProjects = Array.isArray(rows) ? rows : [] }).catch(function (error) {
          D.pptProjects = []
          D.error = error && error.message ? error.message : String(error)
        })
      ]
      if (!D.pptStyles) {
        tasks.push(apiGet('daily/ppt/styles').then(function (rows) { D.pptStyles = Array.isArray(rows) ? rows : [] }).catch(function () {}))
      }
      return Promise.all(tasks).then(function () { render() })
    }

    function openPptProject (id) {
      D.page = 'ppt-project'
      D.pptProject = null
      D.error = ''
      render()
      apiGet('daily/ppt/project', { id: id }).then(function (project) {
        D.pptProject = project
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function pptPage () {
      var rows = D.pptProjects || []
      var styles = D.pptStyles || []
      var columns = [
        { title: t('daily.projectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openPptProject(row.id) } }, row.title) } },
        { title: t('daily.pptStyle'), render: function (row) { return row.styleName || row.styleId } },
        { title: t('daily.progress'), render: function (row) { return (row.doneCount || 0) + ' / ' + (row.slideCount || 0) } },
        { title: t('daily.confirmed'), render: function (row) { return row.outlineConfirmed ? t('daily.yes') : t('daily.no') } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: function () {
            if (!window.confirm(t('daily.deleteConfirm'))) return
            api('ppt/project/remove', { id: row.id }).then(loadPpt).catch(reportError)
          } }, t('common.delete'))
        } }
      ]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' }, h('h2', null, t('daily.pptTitle')), h('p', null, t('daily.pptDesc'))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.newProject')),
          h('div', { class: 'field' }, h('label', null, t('daily.projectTitle')), h('input', { type: 'text', id: 'ppt-new-title' })),
          h('div', { class: 'field' }, h('label', null, t('daily.pptSource')),
            h('textarea', { id: 'ppt-new-source', rows: 6, placeholder: t('daily.pptSourceHint') })),
          h('div', { class: 'row' },
            h('div', { class: 'field' }, h('label', null, t('daily.pptStyle')),
              h('select', { id: 'ppt-new-style' }, styles.map(function (styleItem) {
                return h('option', { value: styleItem.id }, styleItem.name + ' · ' + styleItem.desc)
              }))),
            h('div', { class: 'field' }, h('label', null, t('daily.pptPages')), h('input', { type: 'number', id: 'ppt-new-pages', style: 'width:120px' })),
            h('button', { class: 'btn primary', onclick: createPptProject }, t('daily.createProject')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.myProjects')),
          table(columns, rows, t('daily.noProjects'))))
    }

    function createPptProject () {
      api('ppt/project/create', {
        title: (document.getElementById('ppt-new-title') as any).value,
        sourceText: (document.getElementById('ppt-new-source') as any).value,
        styleId: (document.getElementById('ppt-new-style') as any).value,
        pageTarget: Number((document.getElementById('ppt-new-pages') as any).value) || 0
      }).then(function (project) {
        toast(t('msg.saved'), 'ok')
        openPptProject(project.id)
      }).catch(reportError)
    }

    function pptProjectPage () {
      if (!D.pptProject) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.pptProject
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('p', null, t('daily.pptMeta', { pages: project.slides.length, audience: project.audience || t('common.none') })),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, pptStyleName(project.styleId)),
            h('span', { class: 'pill' }, project.outlineConfirmed ? t('daily.confirmed') : t('daily.unconfirmed')))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.step1')),
          h('div', { class: 'row' },
            h('div', { class: 'field' }, h('label', null, t('daily.pptPages')), h('input', { type: 'number', id: 'ppt-outline-pages', value: project.pageTarget || '', style: 'width:120px' })),
            h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { runPptOutline() } }, t('daily.readOutline')))),
        project.slides.length ? pptOutlinePanel(project) : null)
    }

    function pptStyleName (id) {
      var found = (D.pptStyles || []).filter(function (styleItem) { return styleItem.id === id })[0]
      return found ? found.name : id
    }

    function runPptOutline () {
      D.busy = true
      D.error = ''
      render()
      api('ppt/outline', { id: D.pptProject.id, pageTarget: Number((document.getElementById('ppt-outline-pages') as any).value) || 0 }).then(function (project) {
        D.pptProject = project
        toast(t('daily.outlineReady'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function pptOutlinePanel (project) {
      var locked = project.outlineConfirmed
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.step2')),
        h('div', { class: 'muted' }, t('daily.pptOutlineHint')),
        project.slides.map(function (slide, index) {
          var promptValue = D.pptPrompt[slide.id] === undefined ? slide.prompt : D.pptPrompt[slide.id]
          return h('div', { class: 'panel', style: 'margin-top:10px' },
            h('div', { class: 'row' },
              h('span', { class: 'badge gray' }, String(index + 1)),
              h('input', { type: 'text', value: slide.title, style: 'flex:1', disabled: locked, onchange: function (event) { slide.title = event.target.value } }),
              h('select', { disabled: locked, onchange: function (event) { slide.kind = event.target.value } },
                ['cover', 'section', 'content', 'two-column'].map(function (kind) {
                  return h('option', { value: kind, selected: slide.kind === kind }, t('daily.kind.' + kind))
                })),
              h('span', { class: 'badge ' + (slide.status === 'done' ? 'green' : slide.status === 'failed' ? 'red' : 'gray') }, slide.status),
              h('button', { class: 'btn small', disabled: locked, onclick: function () { project.slides.splice(index, 1); render() } }, t('common.delete'))),
            h('div', { class: 'field', style: 'margin-top:8px' }, h('label', null, t('daily.slideIntent')),
              h('input', { type: 'text', value: slide.intent, disabled: locked, onchange: function (event) { slide.intent = event.target.value } })),
            h('div', { class: 'field', style: 'margin-top:8px' }, h('label', null, t('daily.prompt')),
              h('textarea', { rows: 2, onchange: function (event) { D.pptPrompt[slide.id] = event.target.value } }, promptValue)),
            h('div', { class: 'row' },
              h('div', { class: 'field', style: 'flex:1' }, h('label', null, t('daily.bindSkills')),
                h('select', { multiple: true, size: 3, onchange: function (event) { slide.skills = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, skillOptions(slide.skills))),
              h('div', { class: 'field', style: 'flex:1' }, h('label', null, t('daily.bindKnowledge')),
                h('select', { multiple: true, size: 3, onchange: function (event) { slide.knowledge = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, projectOptions(slide.knowledge)))),
            h('div', { class: 'row', style: 'margin-top:8px' },
              h('button', { class: 'btn small primary', disabled: locked || D.busy, onclick: function () { generatePptSlide(slide.id) } }, slide.content ? t('daily.regen') : t('daily.generate')),
              slide.error ? h('span', { class: 'badge red' }, slide.error) : null),
            slide.content ? h('div', { class: 'excerpt', style: 'margin-top:8px' }, [
              slide.content.title,
              (slide.content.bullets || []).join('\n'),
              slide.content.left ? '左：' + [slide.content.left.heading].concat(slide.content.left.bullets).join(' / ') : '',
              slide.content.right ? '右：' + [slide.content.right.heading].concat(slide.content.right.bullets).join(' / ') : ''
            ].filter(Boolean).join('\n')) : null)
        }),
        h('div', { class: 'toolbar', style: 'margin-top:14px' },
          locked
            ? h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { generateAllPpt() } }, t('daily.genAll'))
            : h('button', { class: 'btn primary', onclick: function () { confirmPptOutline(project) } }, t('daily.confirmOutline')),
          locked ? h('button', { class: 'btn', onclick: function () { downloadPpt('pptx') } }, t('daily.exportPptx')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { downloadPpt('markdown') } }, t('daily.exportMd')) : null))
    }

    function confirmPptOutline (project) {
      var slides = project.slides.map(function (slide) {
        return D.pptPrompt[slide.id] === undefined ? slide : Object.assign({}, slide, { prompt: D.pptPrompt[slide.id] })
      })
      api('ppt/outline/save', { id: project.id, slides: slides, confirm: true }).then(function (saved) {
        D.pptProject = saved
        toast(t('daily.confirmed'), 'ok')
        render()
      }).catch(reportError)
    }

    function generatePptSlide (slideId) {
      D.busy = true
      render()
      api('ppt/slide/generate', { id: D.pptProject.id, slideId: slideId, prompt: D.pptPrompt[slideId] }).then(function (project) {
        D.pptProject = project
      }).catch(function (error) {
        toast(t('common.error') + '：' + (error && error.message ? error.message : String(error)), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function generateAllPpt () {
      D.busy = true
      render()
      api('ppt/generate-all', { id: D.pptProject.id }).then(function (result) {
        D.pptProject = result.project || D.pptProject
        var failures = (result && result.failures) || []
        toast(failures.length ? t('daily.genAllPartial', { count: failures.length }) : t('daily.genAllDone'), failures.length ? 'error' : 'ok')
      }).catch(function (error) {
        toast(t('common.error') + '：' + (error && error.message ? error.message : String(error)), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function downloadPpt (format) {
      window.location.href = '/api/intelligent-work/daily/download?what=ppt&id=' + D.pptProject.id + '&format=' + format
    }

    /** 二级页先退回本域首页；已在本域一级页时返回 false，交给 app 回工具首页。 */
    function back () {
      if (D.page === 'meeting' && meetingViews) {
        // 会议室里先结束本机会议会话再回到会议首页。
        if (meetingViews.back()) return true
        D.page = 'home'
        render()
        return true
      }
      if (D.page === 'bid-project') { D.project = null; go('bid'); return true }
      if (D.page === 'ppt-project') { D.pptProject = null; go('ppt'); return true }
      if (D.page === 'tables' && D.tableId) { D.tableId = 0; D.tableRows = null; render(); return true }
      if (D.page === 'tender' || D.page === 'bid' || D.page === 'tables' || D.page === 'ppt') { D.page = 'home'; render(); return true }
      return false
    }

    return { page: page, go: go, back: back, atHome: function () { return D.page === 'home' }, loadMeta: loadMeta }
  }

  ;(window as any).AwbotdshInsightDailyViews = { install: install }
})();

