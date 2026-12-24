/**
 * 新媒体矩阵运营 · 草稿箱与文案提取 视图。
 *
 * - drafts：多工作区草稿箱（分组、筛选、新建/编辑、批量移动/删除、按条件清理、AI 批量生成）
 * - transcript：作品文案提取（字幕 / ASR / OCR）与爆款拆解，结果可带入草稿箱
 *
 * 全部调用本插件自己的 hub 动作；模型由 AWBotDSH 模型网关提供，不自建网关、不保存 Key。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.dr.title'] = { zh: '草稿箱', en: 'Draft box' }
  hub.text['hub.dr.hint'] = { zh: '按工作区分组管理草稿：矩阵计划会从这里取稿并累计使用次数。', en: 'Drafts grouped by workspace; matrix plans consume them and count usages.' }
  hub.text['hub.dr.allGroups'] = { zh: '全部工作区', en: 'All workspaces' }
  hub.text['hub.dr.newGroup'] = { zh: '新建工作区', en: 'New workspace' }
  hub.text['hub.dr.newDraft'] = { zh: '新建草稿', en: 'New draft' }
  hub.text['hub.dr.tabAll'] = { zh: '全部', en: 'All' }
  hub.text['hub.dr.tabDrafts'] = { zh: '草稿', en: 'Drafts' }
  hub.text['hub.dr.tabVideo'] = { zh: '视频', en: 'Video' }
  hub.text['hub.dr.tabImg'] = { zh: '图文', en: 'Image' }
  hub.text['hub.dr.search'] = { zh: '搜标题 / 正文 / 话题…', en: 'Search title, body, topics…' }
  hub.text['hub.dr.empty'] = { zh: '这个工作区还没有草稿：点「新建草稿」或在单号发布里用 AI 生成。', en: 'No draft yet: create one, or generate with AI in single publish.' }
  hub.text['hub.dr.colTitle'] = { zh: '标题与正文', en: 'Title and body' }
  hub.text['hub.dr.colGroup'] = { zh: '工作区', en: 'Workspace' }
  hub.text['hub.dr.colKind'] = { zh: '类型', en: 'Kind' }
  hub.text['hub.dr.colUse'] = { zh: '使用次数', en: 'Usages' }
  hub.text['hub.dr.colUpdated'] = { zh: '更新时间', en: 'Updated' }
  hub.text['hub.dr.selected'] = { zh: '已选 {n} 条', en: '{n} selected' }
  hub.text['hub.dr.moveTo'] = { zh: '移动到…', en: 'Move to…' }
  hub.text['hub.dr.aiGenerate'] = { zh: 'AI 批量生成', en: 'AI batch generate' }
  hub.text['hub.dr.aiHint'] = { zh: '按主题生成草稿并存入工作区；标题按所选平台上限截断。', en: 'Generate drafts from a topic into the workspace; titles are truncated to the platform limit.' }
  hub.text['hub.dr.condTitle'] = { zh: '按条件清理', en: 'Conditional cleanup' }
  hub.text['hub.dr.condHint'] = { zh: '先预览命中数量，确认后再删除；至少填一个条件。', en: 'Preview matches first, then delete; at least one condition is required.' }
  hub.text['hub.dr.titleKeyword'] = { zh: '标题关键词', en: 'Title keyword' }
  hub.text['hub.dr.minUse'] = { zh: '最少使用次数', en: 'Min usages' }
  hub.text['hub.dr.preview'] = { zh: '预览', en: 'Preview' }
  hub.text['hub.dr.prev'] = { zh: '上一页', en: 'Previous' }
  hub.text['hub.dr.next'] = { zh: '下一页', en: 'Next' }
  hub.text['hub.dr.page'] = { zh: '第 {n} 页', en: 'Page {n}' }
  hub.text['hub.dr.groupUsed'] = { zh: '工作区「{name}」还有 {n} 条草稿：请先移动再删除。', en: 'Workspace "{name}" still has {n} drafts: move them before deleting.' }

  hub.text['hub.dr.groupName'] = { zh: '工作区名称', en: 'Workspace name' }
  hub.text['hub.dr.groupDesc'] = { zh: '说明', en: 'Description' }
  hub.text['hub.dr.fieldTitle'] = { zh: '标题', en: 'Title' }
  hub.text['hub.dr.fieldBody'] = { zh: '正文', en: 'Body' }
  hub.text['hub.dr.fieldTopics'] = { zh: '话题（逗号分隔）', en: 'Topics (comma-separated)' }
  hub.text['hub.dr.fieldGroup'] = { zh: '工作区', en: 'Workspace' }
  hub.text['hub.dr.targetGroup'] = { zh: '目标工作区', en: 'Target workspace' }
  hub.text['hub.dr.deleteConfirm'] = { zh: '删除所选 {n} 条草稿？此操作不可恢复。', en: 'Delete the {n} selected drafts? This cannot be undone.' }
  hub.text['hub.dr.moved'] = { zh: '已移动 {n} 条', en: 'Moved {n}' }
  hub.text['hub.dr.aiPrompt'] = { zh: '主题，例如：春季新品沙发种草', en: 'Topic, e.g. new spring sofa recommendations' }
  hub.text['hub.dr.aiCount'] = { zh: '条数', en: 'Count' }
  hub.text['hub.dr.aiNeedModel'] = { zh: '请先选择模型', en: 'Select a model first' }
  hub.text['hub.dr.aiNeedPrompt'] = { zh: '请先填写主题', en: 'Enter a topic first' }
  hub.text['hub.dr.aiGenerated'] = { zh: '已生成 {n} 条草稿', en: '{n} drafts generated' }
  hub.text['hub.dr.generate'] = { zh: '生成', en: 'Generate' }
  hub.text['hub.dr.condDeleteConfirm'] = { zh: '确认删除命中的 {n} 条草稿？此操作不可恢复。', en: 'Delete the {n} matching drafts? This cannot be undone.' }
  hub.text['hub.dr.condDelete'] = { zh: '删除命中的 {n} 条', en: 'Delete {n} matched' }
  hub.text['hub.dr.media'] = { zh: '素材', en: 'Media' }
  hub.text['hub.dr.id'] = { zh: 'id', en: 'id' }
  hub.text['hub.dr.model'] = { zh: '模型', en: 'Model' }
  hub.text['hub.dr.tabFilter'] = { zh: '类型筛选', en: 'Kind filter' }
  hub.text['hub.dr.mode.subtitle'] = { zh: '原生字幕直读', en: 'Native subtitles' }
  hub.text['hub.dr.mode.asr'] = { zh: 'ASR 语音转写', en: 'ASR transcription' }
  hub.text['hub.dr.mode.ocr'] = { zh: '视觉 OCR', en: 'Visual OCR' }

  hub.text['hub.tr.title'] = { zh: '文案提取与拆解', en: 'Transcript and breakdown' }
  hub.text['hub.tr.hint'] = { zh: '粘贴作品链接，先提取原文稿，再用模型做爆款拆解；结果可带入草稿箱。', en: 'Paste a work link, extract the transcript, then let the model break it down; results can go to the draft box.' }
  hub.text['hub.tr.url'] = { zh: '作品链接', en: 'Work link' }
  hub.text['hub.tr.mode'] = { zh: '提取方式', en: 'Extraction' }
  hub.text['hub.tr.extract'] = { zh: '提取文案', en: 'Extract' }
  hub.text['hub.tr.history'] = { zh: '最近的提取', en: 'Recent extracts' }
  hub.text['hub.tr.empty'] = { zh: '还没有提取记录。', en: 'No extract yet.' }
  hub.text['hub.tr.preset'] = { zh: '拆解模板', en: 'Breakdown preset' }
  hub.text['hub.tr.analyze'] = { zh: 'AI 拆解', en: 'AI breakdown' }
  hub.text['hub.tr.text'] = { zh: '原文稿', en: 'Transcript' }
  hub.text['hub.tr.analysis'] = { zh: '拆解结果', en: 'Breakdown' }
  hub.text['hub.tr.toDraft'] = { zh: '带入草稿箱', en: 'To draft box' }
  hub.text['hub.tr.saved'] = { zh: '已带入草稿箱 #{id}', en: 'Saved to draft box #{id}' }
  hub.text['hub.tr.needUrl'] = { zh: '请先填写作品链接', en: 'Enter a work link first' }
  hub.text['hub.tr.colWork'] = { zh: '作品', en: 'Work' }
  hub.text['hub.tr.colMode'] = { zh: '方式', en: 'Mode' }
  hub.text['hub.tr.colText'] = { zh: '原文稿', en: 'Transcript' }

  var SUPPORTED_MODES = [
    { value: 'SUBTITLE', labelKey: 'hub.dr.mode.subtitle' },
    { value: 'ASR', labelKey: 'hub.dr.mode.asr' },
    { value: 'OCR', labelKey: 'hub.dr.mode.ocr' }
  ]
  // 后端返回的 mode 带 key（SUBTITLE / ASR / OCR）；按 key 映射到翻译文案。
  var MODE_LABEL_KEYS = {
    SUBTITLE: 'hub.dr.mode.subtitle', ASR: 'hub.dr.mode.asr', OCR: 'hub.dr.mode.ocr'
  }

  function stateOf (S, key, init) {
    if (!S[key]) S[key] = init
    return S[key]
  }

  function lineList (value) {
    return String(value || '').split(/[,，\n]/).map(function (item) { return item.trim() }).filter(Boolean)
  }

  // ------------------------------- 草稿箱 -------------------------------
  hub.register('drafts', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = stateOf(core.S, 'hubDrafts', {
      groups: null, groupId: 0, tab: 'all', keyword: '', page: 1, data: null,
      selected: {}, busy: false,
      ai: { open: false, prompt: '', count: 3, platforms: {} },
      cond: { open: false, titleKeyword: '', minUseCount: '', preview: null }
    })

    var reload = function () { current.data = null; core.render() }
    // 错误提示由调用方负责：表单里的 onSubmit 由 formPage 兜底显示；其它调用方在链尾 .catch(reportError)。
    var api = function (action, body) {
      return core.api('hub/' + action, body)
    }

    if (!current.groups) {
      core.api('hub/drafts/groups').then(function (data) { current.groups = data.groups || [] }).catch(function (error) {
        current.groups = []
        core.reportError(t('common.error'), error)
      })
    }
    if (!current.data) {
      var params = new URLSearchParams()
      if (current.groupId) params.set('groupId', String(current.groupId))
      params.set('tab', current.tab)
      params.set('page', String(current.page))
      if (current.keyword) params.set('keyword', current.keyword)
      current.busy = true
      core.api('hub/drafts?' + params.toString()).then(function (data) {
        current.data = data
      }).catch(function (error) {
        current.data = { rows: [], total: 0, counts: {} }
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.busy = false
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }

    var groups = current.groups || []
    var rows = current.data.rows || []
    var counts = current.data.counts || {}
    // 选中键是「类型: id」：只有草稿可以移动 / 删除，素材行（media: id）不参与批量操作。
    var selectedIds = Object.keys(current.selected).filter(function (key) {
      return current.selected[key] && key.indexOf('draft:') === 0
    }).map(function (key) { return Number(key.slice('draft:'.length)) }).filter(function (id) { return id > 0 })
    var selectedKeys = Object.keys(current.selected).filter(function (key) {
      return current.selected[key] && key.indexOf('media:') === 0
    })

    var openGroupForm = function () {
      core.openForm({
        title: t('hub.dr.newGroup'),
        submitText: t('common.save'),
        fields: [
          { name: 'name', label: t('hub.dr.groupName'), required: true },
          { name: 'description', label: t('hub.dr.groupDesc'), type: 'textarea' }
        ],
        onSubmit: function (values) {
          return api('drafts/group/save', { name: values.name, description: values.description }).then(function () {
            current.groups = null
            core.toast(t('common.saved'), 'ok')
            core.render()
          })
        }
      })
    }

    var openDraftForm = function () {
      core.openForm({
        title: t('hub.dr.newDraft'),
        submitText: t('common.save'),
        fields: [
          { name: 'title', label: t('hub.dr.fieldTitle'), required: true },
          { name: 'desc', label: t('hub.dr.fieldBody'), type: 'textarea' },
          { name: 'topics', label: t('hub.dr.fieldTopics') },
          { name: 'groupId', label: t('hub.dr.fieldGroup'), type: 'select', options: groups.map(function (group) { return { value: group.id, label: group.name } }), value: current.groupId || (groups[0] && groups[0].id) || 0 }
        ],
        onSubmit: function (values) {
          return api('drafts/save', {
            title: values.title, desc: values.desc, topics: lineList(values.topics), groupId: Number(values.groupId) || 0
          }).then(function () {
            core.toast(t('common.saved'), 'ok')
            reload()
          })
        }
      })
    }

    var openEditForm = function (row) {
      if (row.type !== 'draft') return
      core.api('hub/drafts/get?id=' + row.id).then(function (data) {
        var draft = data.draft
        core.openForm({
          title: t('common.edit'),
          submitText: t('common.save'),
          fields: [
            { name: 'title', label: t('hub.dr.fieldTitle'), required: true, value: draft.title },
            { name: 'desc', label: t('hub.dr.fieldBody'), type: 'textarea', value: draft.desc },
            { name: 'topics', label: t('hub.dr.fieldTopics'), value: (draft.topics || []).join(',') },
            { name: 'groupId', label: t('hub.dr.fieldGroup'), type: 'select', options: groups.map(function (group) { return { value: group.id, label: group.name } }), value: draft.groupId }
          ],
          onSubmit: function (values) {
            return api('drafts/save', {
              id: draft.id, title: values.title, desc: values.desc, topics: lineList(values.topics), groupId: Number(values.groupId) || 0
            }).then(function () {
              core.toast(t('common.saved'), 'ok')
              reload()
            })
          }
        })
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }

    var removeDrafts = function (ids) {
      if (!ids.length) return
      core.confirmDialog(t('common.delete'), t('hub.dr.deleteConfirm', { n: ids.length })).then(function (ok) {
        if (!ok) return
        api('drafts/delete', { ids: ids }).then(function (result) {
          core.toast(t('common.deleted') + ' · ' + result.deleted, 'ok')
          current.selected = {}
          reload()
        }).catch(function (error) { core.reportError(t('common.error'), error) })
      })
    }

    var moveDrafts = function (ids) {
      if (!ids.length || !groups.length) return
      core.openForm({
        title: t('hub.dr.moveTo'),
        submitText: t('common.confirm'),
        fields: [{ name: 'groupId', label: t('hub.dr.targetGroup'), type: 'select', options: groups.map(function (group) { return { value: group.id, label: group.name } }) }],
        onSubmit: function (values) {
          return api('drafts/transfer', { ids: ids, groupId: Number(values.groupId) || 0 }).then(function (result) {
            core.toast(t('hub.dr.moved', { n: result.moved }), 'ok')
            current.selected = {}
            reload()
          })
        }
      })
    }

    var tabSelect = core.singleSelect([{ value: 'all', label: t('hub.dr.tabAll') }, { value: 'drafts', label: t('hub.dr.tabDrafts') }, { value: 'video', label: t('hub.dr.tabVideo') }, { value: 'img', label: t('hub.dr.tabImg') }], current.tab, function (value) { current.tab = value; current.page = 1; reload() })
    tabSelect.setAttribute('aria-label', t('hub.dr.tabFilter'))
    var aiModelSelect = core.inlineModelSelect()
    aiModelSelect.setAttribute('aria-label', t('hub.dr.model'))
    var aiBlock = current.ai.open ? h('div', { class: 'panel', style: 'margin-top:10px' },
      h('div', { class: 'toolbar' }, h('strong', null, t('hub.dr.aiGenerate')), h('div', { class: 'spacer' }),
        aiModelSelect,
        h('button', { class: 'btn small', onclick: function () { current.ai.open = false; core.render() } }, t('common.close'))),
      h('div', { class: 'muted' }, t('hub.dr.aiHint')),
      h('input', { type: 'text', placeholder: t('hub.dr.aiPrompt'), 'aria-label': t('hub.dr.aiPrompt'), style: 'width:100%;margin-top:6px', value: current.ai.prompt, oninput: function (event) { current.ai.prompt = event.target.value } }),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('label', null, t('hub.dr.aiCount') + ' ',
          h('input', { type: 'number', min: 1, max: 20, 'aria-label': t('hub.dr.aiCount'), value: current.ai.count, style: 'width:70px', oninput: function (event) { current.ai.count = Number(event.target.value) || 3 } })),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () {
          if (!core.S.aiModel) { core.toast(t('hub.dr.aiNeedModel'), 'error'); return }
          if (!current.ai.prompt.trim()) { core.toast(t('hub.dr.aiNeedPrompt'), 'error'); return }
          api('drafts/ai-generate', {
            prompt: current.ai.prompt, count: current.ai.count, model: core.S.aiModel,
            platforms: Object.keys(current.ai.platforms).filter(function (key) { return current.ai.platforms[key] }),
            groupId: current.groupId
          }).then(function (result) {
            core.toast(t('hub.dr.aiGenerated', { n: result.created }), 'ok')
            current.ai.open = false
            reload()
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, t('hub.dr.generate')))) : null

    var condBlock = current.cond.open ? h('div', { class: 'panel', style: 'margin-top:10px' },
      h('div', { class: 'toolbar' }, h('strong', null, t('hub.dr.condTitle')), h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { current.cond.open = false; current.cond.preview = null; core.render() } }, t('common.close'))),
      h('div', { class: 'muted' }, t('hub.dr.condHint')),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('input', { type: 'text', placeholder: t('hub.dr.titleKeyword'), 'aria-label': t('hub.dr.titleKeyword'), value: current.cond.titleKeyword, oninput: function (event) { current.cond.titleKeyword = event.target.value } }),
        h('input', { type: 'number', min: 0, placeholder: t('hub.dr.minUse'), 'aria-label': t('hub.dr.minUse'), value: current.cond.minUseCount, style: 'width:120px', oninput: function (event) { current.cond.minUseCount = event.target.value } }),
        h('button', { class: 'btn', onclick: function () {
          api('drafts/conditional-delete', { titleKeyword: current.cond.titleKeyword, minUseCount: current.cond.minUseCount }).then(function (result) {
            current.cond.preview = result
            core.render()
          }).catch(function (error) { core.reportError(t('common.error'), error) })
        } }, t('hub.dr.preview')),
        current.cond.preview
          ? h('button', { class: 'btn danger', onclick: function () {
            core.confirmDialog(t('hub.dr.condTitle'), t('hub.dr.condDeleteConfirm', { n: current.cond.preview.matched })).then(function (ok) {
              if (!ok) return
              api('drafts/conditional-delete', { titleKeyword: current.cond.titleKeyword, minUseCount: current.cond.minUseCount, confirm: true }).then(function (result) {
                core.toast(t('common.deleted') + ' · ' + result.deleted, 'ok')
                current.cond.preview = null
                reload()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            })
          } }, t('hub.dr.condDelete', { n: current.cond.preview.matched })) : null)) : null

    return h('div', null,
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
          h('h3', { style: 'margin:0' }, t('hub.dr.title')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: openGroupForm }, t('hub.dr.newGroup')),
          h('button', { class: 'btn small primary', onclick: openDraftForm }, t('hub.dr.newDraft'))),
        h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.dr.hint')),
        h('div', { class: 'tabs', style: 'flex-wrap:wrap' },
          h('button', { class: 'tab' + (!current.groupId ? ' active' : ''), onclick: function () { current.groupId = 0; current.page = 1; reload() } }, t('hub.dr.allGroups')),
          groups.map(function (group) {
            return h('button', { class: 'tab' + (current.groupId === group.id ? ' active' : ''), onclick: function () { current.groupId = group.id; current.page = 1; reload() } },
              group.name + ' · ' + (group.draftCount || 0))
          })),
        h('div', { class: 'toolbar', style: 'margin-top:8px;flex-wrap:wrap' },
          h('input', { type: 'search', placeholder: t('hub.dr.search'), 'aria-label': t('hub.dr.search'), value: current.keyword, style: 'min-width:200px', onchange: function (event) { current.keyword = event.target.value.trim(); current.page = 1; reload() } }),
          tabSelect,
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { current.ai.open = !current.ai.open; core.render() } }, t('hub.dr.aiGenerate')),
          h('button', { class: 'btn small', onclick: function () { current.cond.open = !current.cond.open; core.render() } }, t('hub.dr.condTitle'))),
        aiBlock, condBlock,
        (selectedIds.length || selectedKeys.length) ? h('div', { class: 'notice', style: 'margin-top:10px' },
          h('div', { class: 'toolbar', style: 'margin:0' },
            h('strong', null, t('hub.dr.selected', { n: selectedIds.length + selectedKeys.length })),
            selectedIds.length ? h('button', { class: 'btn small', onclick: function () { moveDrafts(selectedIds) } }, t('hub.dr.moveTo')) : null,
            selectedIds.length ? h('button', { class: 'btn small danger', onclick: function () { removeDrafts(selectedIds) } }, t('common.delete')) : null,
            h('button', { class: 'btn small', onclick: function () { current.selected = {}; core.render() } }, t('hub.mh.clearSel')))) : null,
        rows.length ? h('div', { style: 'margin-top:10px' },
          h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
              h('th', null, h('label', { class: 'check' },
                h('input', { type: 'checkbox', 'aria-label': t('hub.dr.id'), checked: rows.length > 0 && rows.every(function (row) { return current.selected[row.type + ':' + row.id] }),
                  onchange: function (event) {
                    rows.forEach(function (row) {
                      if (event.target.checked) current.selected[row.type + ':' + row.id] = true
                      else delete current.selected[row.type + ':' + row.id]
                    })
                    core.render()
                  } }), t('hub.dr.id'))),
              h('th', null, t('hub.dr.colTitle')),
              h('th', null, t('hub.dr.colGroup')),
              h('th', null, t('hub.dr.colKind')),
              h('th', null, t('hub.dr.colUse')),
              h('th', null, t('hub.dr.colUpdated')),
              h('th', null, t('common.actions')))),
            h('tbody', null, rows.map(function (row) {
              var group = groups.filter(function (item) { return item.id === row.groupId })[0]
              return h('tr', null,
                h('td', null, h('input', { type: 'checkbox', 'aria-label': row.title || ('#' + row.id), checked: Boolean(current.selected[row.type + ':' + row.id]),
                  onchange: function (event) {
                    if (event.target.checked) current.selected[row.type + ':' + row.id] = true
                    else delete current.selected[row.type + ':' + row.id]
                    core.render()
                  } })),
                h('td', null,
                  h('div', { class: 'cell-strong' }, row.title || ('#' + row.id)),
                  row.desc ? h('div', { class: 'muted' }, String(row.desc).slice(0, 60)) : null,
                  (row.topics || []).length ? h('div', { class: 'muted' }, row.topics.map(function (topic) { return '#' + topic }).join(' ')) : null),
                h('td', null, group ? group.name : '—'),
                h('td', null, row.type === 'media' ? t('hub.dr.media') : core.badge((row.kinds || []).join('/') || 'draft', 'sky')),
                h('td', null, String(row.useCount || 0)),
                h('td', { class: 'muted' }, row.updatedAt ? new Date(row.updatedAt).toLocaleString() : '—'),
                h('td', null, h('div', { class: 'toolbar', style: 'margin:0' },
                  row.type === 'draft' ? h('button', { class: 'btn small', onclick: function () { openEditForm(row) } }, t('common.edit')) : null,
                  h('button', { class: 'btn small danger', onclick: function () { removeDrafts([row.id]) } }, t('common.delete')))))
            }))),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', disabled: current.page <= 1, onclick: function () { current.page -= 1; reload() } }, t('hub.dr.prev')),
            h('span', { class: 'muted' }, t('hub.dr.page', { n: current.page }) + ' · ' + current.data.total),
            h('button', { class: 'btn small', disabled: !current.data.hasMore, onclick: function () { current.page += 1; reload() } }, t('hub.dr.next'))))
          : h('div', { class: 'notice', style: 'margin-top:10px' }, t('hub.dr.empty'))))
  })

  // ------------------------------- 文案提取与拆解 -------------------------------
  hub.register('transcript', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = stateOf(core.S, 'hubTranscript', {
      meta: null, url: '', mode: 'SUBTITLE', items: null, active: null, preset: 'viral', analysis: '', busy: false
    })

    var reload = function () { current.items = null; core.render() }
    if (!current.meta) {
      core.api('hub/transcript').then(function (data) {
        current.meta = { modes: data.modes || SUPPORTED_MODES, presets: data.presets || [] }
        current.items = data.items || []
      }).catch(function (error) {
        current.meta = { modes: SUPPORTED_MODES, presets: [] }
        current.items = []
        core.reportError(t('common.error'), error)
      })
    }
    if (!current.items) return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))

    var run = function (action, body, assign) {
      if (current.busy) return
      current.busy = true
      core.render()
      core.api('hub/' + action, body).then(assign).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.busy = false
        core.render()
      })
    }

    var extract = function () {
      if (!current.url.trim()) { core.toast(t('hub.tr.needUrl'), 'error'); return }
      run('transcript/extract', { workUrl: current.url.trim(), mode: current.mode }, function (result) {
        current.active = { id: result.id, text: result.text, analysis: '' }
        reload()
      })
    }

    var analyze = function () {
      if (!current.active) return
      run('transcript/analyze', { id: current.active.id, preset: current.preset, model: core.S.aiModel }, function (result) {
        current.active.analysis = result.analysis
        reload()
      })
    }

    var toDraft = function () {
      if (!current.active) return
      core.api('hub/drafts/save', { title: (current.active.text || '').slice(0, 30), desc: current.active.text || '', topics: [] }).then(function (result) {
        core.toast(t('hub.tr.saved', { id: result.id }), 'ok')
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }

    var modeOptions = (current.meta.modes || SUPPORTED_MODES).map(function (item) {
      var key = item.key || item.value
      var labelKey = item.labelKey || MODE_LABEL_KEYS[key] || MODE_LABEL_KEYS[item.label]
      return { value: key, label: labelKey ? t(labelKey) : item.label }
    })
    var modeSelect = core.singleSelect(modeOptions, current.mode, function (value) { current.mode = value })
    modeSelect.setAttribute('aria-label', t('hub.tr.mode'))
    var presetSelect = core.singleSelect((current.meta.presets || []).map(function (item) { return { value: item.key, label: item.label } }), current.preset, function (value) { current.preset = value })
    presetSelect.setAttribute('aria-label', t('hub.tr.preset'))
    var transcriptModelSelect = core.inlineModelSelect()
    transcriptModelSelect.setAttribute('aria-label', t('hub.dr.model'))

    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', { style: 'margin:0' }, t('hub.tr.title')),
        h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.tr.hint')),
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
          h('input', { type: 'url', placeholder: t('hub.tr.url'), 'aria-label': t('hub.tr.url'), value: current.url, style: 'flex:1;min-width:240px', oninput: function (event) { current.url = event.target.value } }),
          
          modeSelect,
          h('button', { class: 'btn primary', disabled: current.busy, onclick: extract }, current.busy ? t('common.loading') : t('hub.tr.extract')))),
      current.active ? h('div', { class: 'panel', style: 'margin-top:10px' },
        h('div', { class: 'toolbar' },
          h('h4', { style: 'margin:0' }, t('hub.tr.text')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: toDraft }, t('hub.tr.toDraft'))),
        h('pre', { class: 'code-block', style: 'white-space:pre-wrap;max-height:260px;overflow:auto' }, current.active.text || t('common.none')),
        h('div', { class: 'toolbar', style: 'margin-top:8px;flex-wrap:wrap' },
          presetSelect,
          transcriptModelSelect,
          h('button', { class: 'btn', disabled: current.busy, onclick: analyze }, t('hub.tr.analyze'))),
        current.active.analysis ? h('div', { style: 'margin-top:8px' },
          h('h4', null, t('hub.tr.analysis')),
          h('pre', { class: 'code-block', style: 'white-space:pre-wrap' }, current.active.analysis)) : null) : null,
      h('div', { class: 'panel', style: 'margin-top:10px' },
        h('h4', null, t('hub.tr.history')),
        (current.items || []).length ? core.table([
          { title: '#', key: 'id' },
          { title: t('hub.tr.colWork'), render: function (row) { return (row.workTitle || row.workUrl || '').slice(0, 40) } },
          { title: t('hub.tr.colMode'), key: 'mode' },
          { title: t('hub.tr.colText'), render: function (row) { return String(row.text || '').slice(0, 50) + (String(row.text || '').length > 50 ? '…' : '') } },
          { title: t('common.actions'), render: function (row) {
            return h('button', { class: 'btn small', onclick: function () { current.active = { id: row.id, text: row.text, analysis: row.analysis || '' }; core.render() } }, t('common.edit'))
          } }
        ], current.items) : h('div', { class: 'muted' }, t('hub.tr.empty'))))
  })
})(window)
