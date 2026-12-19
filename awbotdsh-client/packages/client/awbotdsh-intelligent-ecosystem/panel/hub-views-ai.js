/**
 * 新媒体矩阵运营 · AI 助手 视图。
 *
 * 复刻 CreatorHub 的 AI 助手：左侧对话列表、模式单选、分析范围、消息流与输入坞。
 * 模型由用户从 AWBotDSH 模型网关选择；涉及发布的写操作只出确认卡，不直接执行。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.ai.title'] = { zh: 'AI 助手', en: 'AI assistant' }
  hub.text['hub.ai.new'] = { zh: '新对话', en: 'New chat' }
  hub.text['hub.ai.search'] = { zh: '搜索对话…', en: 'Search chats…' }
  hub.text['hub.ai.tabChat'] = { zh: '对话', en: 'Chat' }
  hub.text['hub.ai.tabModel'] = { zh: '模型与 MCP', en: 'Model & MCP' }
  hub.text['hub.ai.model'] = { zh: '本次模型', en: 'Model' }
  hub.text['hub.ai.channel'] = { zh: '当前渠道', en: 'Channel' }
  hub.text['hub.ai.generating'] = { zh: '生成中', en: 'Generating' }
  hub.text['hub.ai.modeSmart'] = { zh: '智能助手', en: 'Assistant' }
  hub.text['hub.ai.modeCard'] = { zh: '生成卡片', en: 'Generate card' }
  hub.text['hub.ai.modeDiag'] = { zh: '故障诊断', en: 'Diagnose' }
  hub.text['hub.ai.scope'] = { zh: '分析范围', en: 'Scope' }
  hub.text['hub.ai.scopeFollow'] = { zh: '跟随顶部平台', en: 'Follow platform' }
  hub.text['hub.ai.scopeAll'] = { zh: '全平台', en: 'All platforms' }
  hub.text['hub.ai.scopeAccount'] = { zh: '全部账号', en: 'All accounts' }
  hub.text['hub.ai.limitAccount'] = { zh: '限定账号', en: 'Limit account' }
  hub.text['hub.ai.emptyTitle'] = { zh: '今天想先处理哪件事？', en: 'What should we handle first?' }
  hub.text['hub.ai.emptyHint'] = { zh: '支持拖入图片/视频、粘贴本地路径或直接选用汇总预览库素材，所有发布与采集先出确认卡再执行。', en: 'Drop media, paste a local path or pick from the media hub; every publish or collection shows a confirm card first.' }
  hub.text['hub.ai.starter1'] = { zh: '看素材写多平台文案', en: 'Write multi-platform copy' }
  hub.text['hub.ai.starter2'] = { zh: '链接下载与爆款拆解', en: 'Link download & breakdown' }
  hub.text['hub.ai.starter3'] = { zh: '规划采集与增长监控', en: 'Plan collection & growth' }
  hub.text['hub.ai.starter4'] = { zh: '运营复盘与异常排查', en: 'Review & troubleshoot' }
  hub.text['hub.ai.quick1'] = { zh: '查失效 / 风控账号', en: 'Check invalid / risky accounts' }
  hub.text['hub.ai.quick2'] = { zh: '查最近失败任务', en: 'Recent failed tasks' }
  hub.text['hub.ai.quick3'] = { zh: '近 7 日高赞作品', en: 'Top works in 7 days' }
  hub.text['hub.ai.quick4'] = { zh: '从素材库挑素材', en: 'Pick from media hub' }
  hub.text['hub.ai.placeholder'] = { zh: '给 AI 助手发消息，支持拖入图片/视频或粘贴本地路径…', en: 'Message the assistant; drop media or paste a local path…' }
  hub.text['hub.ai.addMedia'] = { zh: '添加素材', en: 'Add media' }
  hub.text['hub.ai.mediaHub'] = { zh: '素材库', en: 'Media hub' }
  hub.text['hub.ai.detectPath'] = { zh: '识别路径素材', en: 'Detect path media' }
  hub.text['hub.ai.send'] = { zh: '发送', en: 'Send' }
  hub.text['hub.ai.stop'] = { zh: '停止', en: 'Stop' }
  hub.text['hub.ai.enterHint'] = { zh: 'Enter 发送 · 拖入图片/视频或贴路径 · 写操作先确认', en: 'Enter to send · drop media or paste path · writes are confirmed first' }
  hub.text['hub.ai.cardPending'] = { zh: '待确认', en: 'Pending' }
  hub.text['hub.ai.cardSafeLabel'] = { zh: '安全本地草稿 · 不会公开', en: 'Safe local draft · not public' }
  hub.text['hub.ai.cardConfirm'] = { zh: '我已核对全部参数，确认提交并交由现有引擎执行', en: 'I checked the parameters and confirm execution' }
  hub.text['hub.ai.confirm'] = { zh: '提交', en: 'Submit' }
  hub.text['hub.ai.cancel'] = { zh: '取消', en: 'Cancel' }
  hub.text['hub.ai.float'] = { zh: 'AI 助手', en: 'AI assistant' }
  hub.text['hub.ai.pathHint'] = { zh: '把本地文件或素材路径粘贴到输入框，发送时会一并识别。', en: 'Paste a local file or asset path into the box; it is detected on send.' }

  function state (S) {
    if (!S.hubAi) S.hubAi = { data: null, conversationId: 0, prompt: '', mode: 'smart', sending: false, error: '' }
    return S.hubAi
  }

  hub.register('ai', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    if (!current.data) {
      core.api('hub/ai').then(function (data) {
        current.data = data
        current.conversationId = ((data.conversations || [])[0] || {}).id || 0
        core.render()
      }).catch(function (error) {
        current.data = { conversations: [], messages: [] }
        current.error = error.message || String(error)
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = current.data
    var conversations = data.conversations || []
    var messages = data.messages || []
    var openConversation = function (id) {
      current.conversationId = id
      core.api('hub/ai?id=' + id).then(function (next) {
        current.data = next
        core.render()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var send = function (text) {
      var prompt = (text === undefined ? current.prompt : text) || ''
      if (!prompt.trim()) { core.toast(t('modal.required'), 'error'); return }
      var model = core.aiModelOptions().some(function (option) { return option.value === core.S.aiModel }) ? core.S.aiModel : ''
      if (!model) { core.toast(t('ai.modelMissing'), 'error'); return }
      current.sending = true
      core.render()
      core.api('hub/ai/chat', { prompt: prompt, model: model, conversationId: current.conversationId }).then(function (result) {
        current.conversationId = result.conversationId
        current.prompt = ''
        // 模型回复里的确认卡：只展示并让用户确认，不在这里直接执行写操作。
        current.card = result.card || null
        return core.api('hub/ai?id=' + result.conversationId).then(function (next) { current.data = next })
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.sending = false
        core.render()
      })
    }
    var starter = function (key) { return h('button', { class: 'btn small', onclick: function () { send(t(key)) } }, t(key)) }
    return h('div', { style: 'display:flex;gap:16px;align-items:flex-start' },
      // 左栏：对话列表
      h('aside', { style: 'min-width:200px;flex:0 0 auto' },
        h('div', { class: 'toolbar' },
          h('strong', null, t('hub.ai.title')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small primary', onclick: function () { current.conversationId = 0; current.data = { conversations: conversations, messages: [] }; core.render() } }, t('hub.ai.new'))),
        h('input', { type: 'search', placeholder: t('hub.ai.search'), value: current.listKeyword || '', style: 'width:100%;margin:6px 0', oninput: function (event) { current.listKeyword = event.target.value.trim(); core.render() } }),
        conversations.filter(function (item) {
          return !current.listKeyword || (item.title || '').toLowerCase().indexOf(current.listKeyword.toLowerCase()) >= 0
        }).map(function (item) {
          return h('div', { style: 'display:flex;gap:4px;align-items:center' },
            h('button', {
              class: 'btn' + (current.conversationId === item.id ? ' primary' : ''),
              style: 'display:block;flex:1;text-align:left;margin:2px 0',
              onclick: function () { openConversation(item.id) }
            }, (item.title || '对话 #' + item.id).slice(0, 24) + ' (' + (item.messages || []).length + ')'),
            h('button', { class: 'btn small', title: t('hub.sn.delete'), onclick: function () {
              core.confirmDialog(t('hub.sn.delete'), item.title || ('#' + item.id)).then(function (yes) {
                if (!yes) return
                core.api('hub/ai/delete', { conversationId: item.id }).then(function () {
                  if (current.conversationId === item.id) current.conversationId = 0
                  current.data = null
                  core.render()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, '×'))
        })),
      // 右栏：对话
      h('div', { style: 'flex:1;min-width:0' },
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
          h('span', { class: 'muted' }, t('hub.ai.model') + '：'),
          core.inlineModelSelect(),
          h('div', { class: 'tabs' },
            [['smart', 'hub.ai.modeSmart'], ['card', 'hub.ai.modeCard'], ['diag', 'hub.ai.modeDiag']].map(function (item) {
              return h('button', { class: 'tab' + (current.mode === item[0] ? ' active' : ''), onclick: function () { current.mode = item[0]; core.render() } }, t(item[1]))
            })),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { core.S.hub.platform = 'all'; core.render() } }, t('hub.ai.scopeAll') + ' · ' + t('hub.ai.scopeAccount'))),
        messages.length
          ? h('div', { class: 'excerpt', style: 'max-height:420px;overflow:auto;margin:10px 0' }, messages.map(function (message, index) {
            return h('div', { key: index, style: 'margin-bottom:10px' },
              h('div', { class: 'muted' }, message.role === 'user' ? '你' : 'AI 助手'),
              h('div', null, message.text))
          }).concat(current.card ? [h('article', { class: 'feature-card' },
            h('div', { class: 'toolbar' }, h('strong', null, current.card.title || ''), h('span', { class: 'pill' }, current.card.safeLabel || t('hub.ai.cardSafeLabel'))),
            h('div', { class: 'muted' }, JSON.stringify(current.card.params || {}).slice(0, 200)),
            h('div', { class: 'toolbar', style: 'margin-top:6px' },
              h('button', { class: 'btn small primary', onclick: function () {
                core.toast('请在对应页面执行该操作', 'ok')
                current.card = null
                core.render()
              } }, t('hub.ai.cardConfirm')),
              h('button', { class: 'btn small', onclick: function () { current.card = null; core.render() } }, t('hub.ai.cancel'))))] : []))
          : h('div', { class: 'panel', style: 'margin:10px 0' },
            h('h3', { style: 'margin:0 0 4px' }, t('hub.ai.emptyTitle')),
            h('p', { class: 'muted', style: 'margin:0 0 8px' }, t('hub.ai.emptyHint')),
            h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
              starter('hub.ai.starter1'), starter('hub.ai.starter2'), starter('hub.ai.starter3'), starter('hub.ai.starter4')),
            h('div', { class: 'toolbar', style: 'flex-wrap:wrap;margin-top:6px' },
              starter('hub.ai.quick1'), starter('hub.ai.quick2'), starter('hub.ai.quick3'), starter('hub.ai.quick4'))),
        current.error ? h('div', { class: 'notice error' }, current.error) : null,
        h('div', { class: 'panel', style: 'margin-top:10px' },
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'media-hub'; core.render() } }, t('hub.ai.addMedia')),
            h('button', { class: 'btn small', onclick: function () { core.S.hub.nav = 'media-hub'; core.render() } }, t('hub.ai.mediaHub')),
            h('button', { class: 'btn small', onclick: function () { core.toast(t('hub.ai.pathHint'), 'ok') } }, t('hub.ai.detectPath'))),
          h('textarea', {
            rows: 4,
            placeholder: t('hub.ai.placeholder'),
            value: current.prompt,
            style: 'width:100%;margin:6px 0',
            oninput: function (event) { current.prompt = event.target.value }
          }),
          h('div', { class: 'toolbar' },
            h('span', { class: 'muted' }, t('hub.ai.enterHint')),
            h('div', { class: 'spacer' }),
            current.sending
              ? h('button', { class: 'btn', onclick: function () { current.sending = false; core.render() } }, t('hub.ai.stop'))
              : h('button', { class: 'btn primary', onclick: function () { send() } }, current.mode === 'card' ? t('hub.ai.modeCard') : t('hub.ai.send')))))
    )
  })
})(window)
