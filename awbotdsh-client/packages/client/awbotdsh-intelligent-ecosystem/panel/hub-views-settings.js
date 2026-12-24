/**
 * 新媒体矩阵运营 · 系统设置 视图。
 *
 * 复刻 CreatorHub 的设置页：外观与体验、下载设置（默认落数字资产本地仓库）、
 * AI 模型（由用户从 AWBotDSH 模型网关选择）、内置浏览器与 MCP 状态。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.st.title'] = { zh: '系统设置', en: 'System settings' }
  hub.text['hub.st.subtitle'] = { zh: '所有平台共用 · 即选即生效', en: 'Shared by all platforms · applied immediately' }
  hub.text['hub.st.collectionEntry'] = { zh: '采集设置', en: 'Collection settings' }
  hub.text['hub.st.collectionHint'] = { zh: '采集与监控（首页推荐流、关键词采集、采集方案、主页作品监控、评论监控、弹幕监控）已迁移到「智慧分析 → 数据采集」。', en: 'Collect & monitor (home feed, keyword collection, collection brief, profile monitor, comment monitor, danmaku monitor) moved to "Insight analysis → Data collection".' }
  hub.text['hub.st.appearance'] = { zh: '外观与体验', en: 'Appearance' }
  hub.text['hub.st.themeDay'] = { zh: '日间（清晰明亮，专注工作）', en: 'Day (bright, focused)' }
  hub.text['hub.st.themeNight'] = { zh: '夜间（柔和暗色，减少眩光）', en: 'Night (soft dark)' }
  hub.text['hub.st.themeSystem'] = { zh: '跟随系统（随设备外观自动切换）', en: 'Follow system' }
  hub.text['hub.st.density'] = { zh: '界面密度', en: 'Density' }
  hub.text['hub.st.comfort'] = { zh: '舒适', en: 'Comfortable' }
  hub.text['hub.st.compact'] = { zh: '紧凑', en: 'Compact' }
  hub.text['hub.st.reduceMotion'] = { zh: '减少界面动效', en: 'Reduce motion' }
  hub.text['hub.st.reduceTrans'] = { zh: '减少玻璃透明与模糊', en: 'Reduce transparency' }
  hub.text['hub.st.savedLocal'] = { zh: '偏好自动保存在此浏览器', en: 'Preferences are saved in this browser' }
  hub.text['hub.st.download'] = { zh: '下载设置', en: 'Download' }
  hub.text['hub.st.downloadDir'] = { zh: '默认下载目录', en: 'Default download directory' }
  hub.text['hub.st.pickDir'] = { zh: '选择文件夹', en: 'Choose folder' }
  hub.text['hub.st.openDir'] = { zh: '打开目录', en: 'Open folder' }
  hub.text['hub.st.resetDir'] = { zh: '恢复默认', en: 'Reset' }
  hub.text['hub.st.quality'] = { zh: '默认视频画质', en: 'Default video quality' }
  hub.text['hub.st.saveCover'] = { zh: '下载视频时同时保存封面图（.cover.jpg）', en: 'Also save the cover (.cover.jpg)' }
  hub.text['hub.st.landing'] = { zh: '各模块目录落地规则', en: 'Per-module landing rules' }
  hub.text['hub.st.landingHint'] = { zh: '主页作品监控 → <作者昵称>；通用链接下载 → share；关键词采集 → keyword-collections；推荐流采集 → feed_works/<平台>；全部默认写入数字资产本地仓库。', en: 'Profile monitor → <author>; link download → share; keyword collection → keyword-collections; feed → feed_works/<platform>; all under the digital asset local repo.' }
  hub.text['hub.st.saveDownload'] = { zh: '保存下载设置', en: 'Save download settings' }
  hub.text['hub.st.ai'] = { zh: 'AI 模型', en: 'AI model' }
  hub.text['hub.st.aiHint'] = { zh: '复用 AWBotDSH 模型网关的渠道；模型由你自己选择。', en: 'Reuses the AWBotDSH model gateway; you choose the model.' }
  hub.text['hub.st.browser'] = { zh: '内置浏览器', en: 'Built-in browser' }
  hub.text['hub.st.browserReady'] = { zh: '可用：复用客户端内置 Chromium，登录态保存在 profile 里。', en: 'Available: reuses the built-in Chromium; sessions stay in the profile.' }
  hub.text['hub.st.browserMissing'] = { zh: '不可用：请安装并启用「接口能力」插件（awbotdsh-api-link）。', en: 'Unavailable: install and enable awbotdsh-api-link.' }
  hub.text['hub.st.mcp'] = { zh: 'MCP', en: 'MCP' }
  hub.text['hub.st.mcpHint'] = { zh: '已默认注册到 MCP Hub（同名不重复安装）。工具：', en: 'Registered in the MCP Hub by default (idempotent). Tools:' }
  hub.text['hub.st.save'] = { zh: '保存设置', en: 'Save settings' }
  hub.text['hub.st.mcpEnable'] = { zh: '启用后，矩阵运营工具默认出现在 MCP Hub', en: 'When enabled, matrix tools appear in the MCP Hub by default' }
  hub.text['hub.st.mcpCall'] = { zh: '调试调用', en: 'Debug call' }
  hub.text['hub.st.mcpArgs'] = { zh: '调试参数（JSON）', en: 'Debug arguments (JSON)' }
  hub.text['hub.st.mcpRun'] = { zh: '调用', en: 'Call' }
  hub.text['hub.st.mcpArgsInvalid'] = { zh: '参数必须是合法 JSON 对象', en: 'Arguments must be a valid JSON object' }
  hub.text['hub.st.domainRules'] = { zh: '域名拦截规则', en: 'Domain rules' }
  hub.text['hub.st.domainRulesHint'] = { zh: '每行一条，留空表示全部抓取。`*` 匹配全部，`*.qq.com` 匹配子域，`!static.qq.com` 排除；后面的规则覆盖前面的。', en: 'One per line; empty captures everything. `*` matches all, `*.qq.com` subdomains, `!static.qq.com` excludes; later rules override earlier ones.' }

  function state (S) {
    if (!S.hubSettings) S.hubSettings = { data: null, form: null, busy: false }
    return S.hubSettings
  }

  hub.register('settings', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    if (!current.data) {
      core.api('hub/settings').then(function (data) {
        current.data = data
        current.form = Object.assign({}, data.settings || {})
        core.render()
      }).catch(function (error) {
        current.data = { settings: {}, models: { providers: [] }, assetRoot: '', browser: {}, mcp: { tools: [] } }
        current.form = {}
        core.reportError(t('common.error'), error)
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = current.data
    var form = current.form
    var set = function (key, value) { form[key] = value; core.render() }
    var travel = function (el) {
      // 日间/夜间/跟随系统 直接作用到面板根节点的 data-theme。
      var root = document.querySelector('.app') || document.documentElement
      if (!root) return
      if (el === 'system') root.removeAttribute('data-theme')
      else root.setAttribute('data-theme', el === 'night' ? 'dark' : 'light')
    }
    var providers = (data.models && data.models.providers) || []
    var modelOptions = []
    // 这里只用于文本任务：宿主未声明模态的模型按文本保留，明确只接受图片输入的排除。
    var textCapable = function (model) {
      if (typeof model === 'string') return true
      var modalities = model.inputModalities || []
      return !modalities.length || modalities.indexOf('text') >= 0
    }
    providers.forEach(function (provider) {
      (provider.models || []).filter(textCapable).forEach(function (model) {
        var id = typeof model === 'string' ? model : model.id
        var label = typeof model === 'string' ? model : (model.name || model.id)
        modelOptions.push({ value: provider.id + '::' + id, label: provider.name + ' · ' + label })
      })
    })
    // 默认模型优先：没有保存过选择时预选宿主默认渠道/模型。
    var defaultSelection = data.models && data.models.defaultSelection
    if (!form.defaultModel && defaultSelection && defaultSelection.provider && defaultSelection.model) {
      form.defaultModel = defaultSelection.provider + '::' + defaultSelection.model
    }
    var save = function () {
      current.busy = true
      core.render()
      core.api('hub/settings/save', form).then(function (next) {
        current.data.settings = next
        core.toast(t('common.saved'), 'ok')
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.busy = false
        core.render()
      })
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 4px' }, t('hub.st.title')),
      h('p', { class: 'muted', style: 'margin:0 0 12px' }, t('hub.st.subtitle')),
      h('div', { class: 'notice', style: 'margin:0 0 16px' },
        h('div', { style: 'margin-bottom:8px' }, t('hub.st.collectionHint')),
        h('button', { class: 'btn primary', onclick: function () {
          // 通知宿主切到「智慧分析 → 数据采集」页；宿主收到后调用 layout.selectPanel 并发送 open-view。
          window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-collection' }, window.location.origin)
        } }, t('hub.st.collectionEntry'))),
      h('h4', { class: 'section-title' }, t('hub.st.appearance')),
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        ['day', 'night', 'system'].map(function (value) {
          return h('button', { class: 'tab' + (form.theme === value ? ' active' : ''), onclick: function () { set('theme', value); travel(value) } }, t('hub.st.theme' + value.charAt(0).toUpperCase() + value.slice(1)))
        })),
      h('div', { class: 'toolbar' },
        h('span', null, t('hub.st.density')),
        h('button', { class: 'tab' + (form.density === 'comfortable' ? ' active' : ''), onclick: function () { set('density', 'comfortable') } }, t('hub.st.comfort')),
        h('button', { class: 'tab' + (form.density === 'compact' ? ' active' : ''), onclick: function () { set('density', 'compact') } }, t('hub.st.compact'))),
      h('div', { class: 'toolbar' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(form.reduceMotion), onchange: function (event) { set('reduceMotion', event.target.checked) } }), t('hub.st.reduceMotion')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(form.reduceTransparency), onchange: function (event) { set('reduceTransparency', event.target.checked) } }), t('hub.st.reduceTrans')),
        h('span', { class: 'muted' }, t('hub.st.savedLocal'))),
      h('h4', { class: 'section-title' }, t('hub.st.download')),
      h('div', { class: 'toolbar' },
        h('span', null, t('hub.st.downloadDir') + '：' + (data.assetRoot || '—')),
        h('button', { class: 'btn small', onclick: function () { core.setHubNav('download') } }, t('hub.st.openDir'))),
      h('div', { class: 'toolbar' },
        h('span', null, t('hub.st.quality')),
        core.singleSelect([{ value: 'original', label: '原画' }, { value: '1080', label: '1080' }, { value: '720', label: '720' }, { value: '540', label: '540' }], form.videoQuality, function (value) { set('videoQuality', value) }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: Boolean(form.saveCover), onchange: function (event) { set('saveCover', event.target.checked) } }), t('hub.st.saveCover'))),
      h('div', { class: 'notice', style: 'margin:8px 0' }, h('strong', null, t('hub.st.landing')), h('div', null, t('hub.st.landingHint'))),
      h('h4', { class: 'section-title' }, t('hub.st.ai')),
      h('p', { class: 'muted', style: 'margin:0 0 6px' }, t('hub.st.aiHint')),
      h('div', { class: 'toolbar' },
        h('span', null, t('ai.model') + '：'),
        modelOptions.length
          ? core.singleSelect(modelOptions, form.defaultModel, function (value) { set('defaultModel', value) })
          : h('span', { class: 'muted' }, t('ai.modelMissing'))),
      h('h4', { class: 'section-title' }, t('hub.st.browser')),
      h('div', { class: 'notice' + ((data.browser && data.browser.available) ? '' : ' warn') }, (data.browser && data.browser.available) ? t('hub.st.browserReady') : t('hub.st.browserMissing')),
      h('h4', { class: 'section-title' }, t('hub.st.domainRules')),
      h('p', { class: 'muted', style: 'margin:0 0 6px' }, t('hub.st.domainRulesHint')),
      h('textarea', { rows: 4, style: 'width:100%', 'aria-label': t('hub.st.domainRules'), placeholder: t('hub.st.domainRulesHint'), value: form.domainRules || '', oninput: function (event) { form.domainRules = event.target.value } }),
      h('h4', { class: 'section-title' }, t('hub.st.mcp')),
      h('div', { class: 'notice' }, t('hub.st.mcpHint') + ((data.mcp && data.mcp.tools) || []).map(function (tool) { return tool.name }).join('、')),
      h('label', { class: 'check', style: 'margin:6px 0' },
        h('input', { type: 'checkbox', checked: form.mcpEnabled !== false, onchange: function (event) { set('mcpEnabled', event.target.checked) } }),
        t('hub.st.mcpEnable')),
      // 调试入口：选一个已注册工具、填 JSON 参数，直接调一次看返回。
      (function () {
        var tools = (data.mcp && data.mcp.tools) || []
        if (!tools.length) return null
        if (!form.mcpTool) form.mcpTool = tools[0].name
        return h('div', { class: 'panel', style: 'margin-top:8px' },
          h('h4', { style: 'margin:0 0 6px' }, t('hub.st.mcpCall')),
          h('div', { class: 'toolbar' },
            core.singleSelect(tools.map(function (tool) { return { value: tool.name, label: tool.name } }), form.mcpTool, function (value) { form.mcpTool = value })),
          h('textarea', { rows: 3, style: 'width:100%;margin-top:6px', 'aria-label': t('hub.st.mcpArgs'), placeholder: '{"key": "value"}', value: form.mcpArgs || '', oninput: function (event) { form.mcpArgs = event.target.value } }),
          h('div', { class: 'toolbar', style: 'margin-top:6px' },
            h('button', { class: 'btn small primary', disabled: current.mcpBusy, onclick: function () {
              var args
              try { args = form.mcpArgs && form.mcpArgs.trim() ? JSON.parse(form.mcpArgs) : {} } catch (error) { core.toast(t('hub.st.mcpArgsInvalid'), 'error'); return }
              current.mcpBusy = true
              core.render()
              core.api('hub/mcp/call', { name: form.mcpTool, args: args }).then(function (result) {
                current.mcpResult = result
              }).catch(function (error) { core.reportError(t('common.error'), error) }).then(function () {
                current.mcpBusy = false
                core.render()
              })
            } }, current.mcpBusy ? t('common.loading') : t('hub.st.mcpRun'))),
          current.mcpResult !== undefined && current.mcpResult !== null
            ? h('pre', { style: 'white-space:pre-wrap;max-height:200px;overflow:auto;font-size:12px;margin-top:6px' }, JSON.stringify(current.mcpResult, null, 2))
            : null)
      })(),
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('button', { class: 'btn primary', disabled: current.busy, onclick: save }, current.busy ? t('common.loading') : t('hub.st.save'))))
  })
})(window)
