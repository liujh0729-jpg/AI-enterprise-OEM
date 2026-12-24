/**
 * 新媒体矩阵运营 · 短视频制作包 视图。
 *
 * 熔炼自数字人直播获客视频技能包：事实四栏 → 素材台账与一致性锁 → 分镜提示词
 * → 校验 → 承接包。数据走 hub 后端的 video-package/* 动作；生成与发布都不自动执行，
 * 提示词可直接复制到即梦 / Seedance 等工具。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.vp.title'] = { zh: '短视频制作包', en: 'Short-video production package' }
  hub.text['hub.vp.hint'] = { zh: '按事实与素材生成可执行的分镜提示词：不编造价格、资质与效果，结尾只保留一个承接动作。', en: 'Turns facts and materials into an executable shot list. It never invents prices, qualifications or results, and keeps one call to action.' }
  hub.text['hub.vp.subject'] = { zh: '经营主体', en: 'Business' }
  hub.text['hub.vp.city'] = { zh: '城市', en: 'City' }
  hub.text['hub.vp.business'] = { zh: '细分业务', en: 'Niche' }
  hub.text['hub.vp.audience'] = { zh: '目标客户', en: 'Audience' }
  hub.text['hub.vp.goal'] = { zh: '本次目标', en: 'Goal' }
  hub.text['hub.vp.materials'] = { zh: '素材（每行一条，可带「授权：是/否/待确认」）', en: 'Materials (one per line, optional "authorized: yes/no/pending")' }
  hub.text['hub.vp.verified'] = { zh: '可核验事实（价格/资质/案例，每行一条）', en: 'Verified facts (price, qualifications, cases; one per line)' }
  hub.text['hub.vp.action'] = { zh: '唯一行动（评论/私信/预约…）', en: 'Single action (comment, DM, book…)' }
  hub.text['hub.vp.duration'] = { zh: '时长', en: 'Duration' }
  hub.text['hub.vp.type'] = { zh: '视频类型', en: 'Video type' }
  hub.text['hub.vp.preset'] = { zh: '视觉预设', en: 'Visual preset' }
  hub.text['hub.vp.role'] = { zh: '出镜身份', en: 'On-camera role' }
  hub.text['hub.vp.compose'] = { zh: '生成制作包', en: 'Compose package' }
  hub.text['hub.vp.refine'] = { zh: '用模型润色分镜', en: 'Refine with model' }
  hub.text['hub.vp.refineHint'] = { zh: '可选：只改写措辞，不改事实、时间轴与行动句。', en: 'Optional: rewrites wording only, never facts, timeline or the call to action.' }
  hub.text['hub.vp.paste'] = { zh: '粘贴提示词自检', en: 'Paste a prompt to check' }
  hub.text['hub.vp.check'] = { zh: '校验', en: 'Check' }
  hub.text['hub.vp.passed'] = { zh: '通过', en: 'Passed' }
  hub.text['hub.vp.failed'] = { zh: '未通过', en: 'Not passed' }
  hub.text['hub.vp.facts'] = { zh: '事实与假设', en: 'Facts and assumptions' }
  hub.text['hub.vp.confirmed'] = { zh: '已确认', en: 'Confirmed' }
  hub.text['hub.vp.assumed'] = { zh: '合理假设', en: 'Assumed' }
  hub.text['hub.vp.pending'] = { zh: '待核验', en: 'To verify' }
  hub.text['hub.vp.forbidden'] = { zh: '禁止使用', en: 'Forbidden' }
  hub.text['hub.vp.gates'] = { zh: '待补材料', en: 'Missing gates' }
  hub.text['hub.vp.ledger'] = { zh: '素材台账', en: 'Material ledger' }
  hub.text['hub.vp.factsBtn'] = { zh: '只看事实四栏', en: 'Facts only' }
  hub.text['hub.vp.factsHint'] = { zh: '不生成成片，只整理已确认 / 假设 / 待补 / 禁用四栏与缺失项。', en: 'No package: only the confirmed / assumed / pending / forbidden columns and missing gates.' }
  hub.text['hub.vp.ledgerBtn'] = { zh: '只看素材台账', en: 'Ledger only' }
  hub.text['hub.vp.ledgerHint'] = { zh: '按素材生成授权台账与人物一致性锁。', en: 'Build the authorization ledger and the character consistency lock from the materials.' }
  hub.text['hub.vp.lock'] = { zh: '一致性锁', en: 'Consistency lock' }
  hub.text['hub.vp.storyboard'] = { zh: '分镜', en: 'Storyboard' }
  hub.text['hub.vp.prompt'] = { zh: '完整提示词', en: 'Full prompt' }
  hub.text['hub.vp.copy'] = { zh: '复制', en: 'Copy' }
  hub.text['hub.vp.handoff'] = { zh: '获客承接包', en: 'Handoff' }
  hub.text['hub.vp.tools'] = { zh: '工具适配', en: 'Tool adaptation' }
  hub.text['hub.vp.issues'] = { zh: '校验结果', en: 'Check results' }

  hub.text['hub.vp.type.talking'] = { zh: '口播类', en: 'Talking head' }
  hub.text['hub.vp.type.narrative'] = { zh: '纯叙事类', en: 'Pure narrative' }
  hub.text['hub.vp.type.drama'] = { zh: '轻剧情类', en: 'Light drama' }
  hub.text['hub.vp.type.product'] = { zh: '产品/服务展示类', en: 'Product / service showcase' }
  hub.text['hub.vp.preset.tech'] = { zh: '品牌科技调', en: 'Brand tech' }
  hub.text['hub.vp.preset.doc'] = { zh: '中性白纪实调', en: 'Neutral white documentary' }
  hub.text['hub.vp.preset.studio'] = { zh: '控制室深蓝调', en: 'Control-room deep blue' }
  hub.text['hub.vp.dur15'] = { zh: '15 秒', en: '15 s' }
  hub.text['hub.vp.dur30'] = { zh: '30 秒', en: '30 s' }
  hub.text['hub.vp.dur60'] = { zh: '60 秒', en: '60 s' }
  hub.text['hub.vp.spoken'] = { zh: '口播 {n} 字', en: '{n} spoken chars' }
  hub.text['hub.vp.levelError'] = { zh: '错误', en: 'Error' }
  hub.text['hub.vp.levelWarn'] = { zh: '提醒', en: 'Warning' }
  hub.text['hub.vp.colCode'] = { zh: '编号', en: 'Code' }
  hub.text['hub.vp.colContent'] = { zh: '内容', en: 'Content' }
  hub.text['hub.vp.colAuth'] = { zh: '授权', en: 'Authorization' }
  hub.text['hub.vp.colPurpose'] = { zh: '用途', en: 'Purpose' }
  hub.text['hub.vp.colMustKeep'] = { zh: '必须保留', en: 'Must keep' }
  hub.text['hub.vp.colRisk'] = { zh: '风险', en: 'Risk' }
  hub.text['hub.vp.colItem'] = { zh: '项目', en: 'Item' }
  hub.text['hub.vp.colTime'] = { zh: '时间', en: 'Time' }
  hub.text['hub.vp.colShot'] = { zh: '镜头', en: 'Shot' }
  hub.text['hub.vp.secondsRange'] = { zh: '{from}-{to} 秒', en: '{from}-{to} s' }
  hub.text['hub.vp.cta'] = { zh: 'CTA：', en: 'CTA: ' }
  hub.text['hub.vp.commentKeyword'] = { zh: '评论关键词：', en: 'Comment keyword: ' }
  hub.text['hub.vp.dmOpening'] = { zh: '私信首句：', en: 'DM opening: ' }
  hub.text['hub.vp.nextStep'] = { zh: '下一步：', en: 'Next step: ' }
  hub.text['hub.vp.scriptPanel'] = { zh: '稿件与版式自查', en: 'Script and layout check' }
  hub.text['hub.vp.scriptPlaceholder'] = { zh: '粘贴口播稿，按当前时长检查字数预算…', en: 'Paste the script to check the length budget for the selected duration…' }
  hub.text['hub.vp.checkBudget'] = { zh: '检查字数预算', en: 'Check length budget' }
  hub.text['hub.vp.vertical'] = { zh: '竖屏', en: 'Vertical' }
  hub.text['hub.vp.landscape'] = { zh: '横屏', en: 'Landscape' }
  hub.text['hub.vp.fontSize'] = { zh: '字号 px', en: 'Font size px' }
  hub.text['hub.vp.checkLayout'] = { zh: '检查版式', en: 'Check layout' }
  hub.text['hub.vp.coverHook'] = { zh: '封面钩子文案', en: 'Cover hook text' }
  hub.text['hub.vp.checkCover'] = { zh: '检查封面', en: 'Check cover' }
  hub.text['hub.vp.budgetOk'] = { zh: '在预算内', en: 'Within budget' }
  hub.text['hub.vp.budgetOver'] = { zh: '超预算', en: 'Over budget' }
  hub.text['hub.vp.budgetShort'] = { zh: '偏短', en: 'Too short' }
  hub.text['hub.vp.budgetLine'] = { zh: ' {chars} 字 · 约 {estimate} 秒 / 上限 {limit} 字。', en: ' {chars} chars · about {estimate} s / limit {limit} chars. ' }
  hub.text['hub.vp.lineWidth'] = { zh: '行宽：', en: 'Line width: ' }
  hub.text['hub.vp.safeArea'] = { zh: '安全区：', en: 'Safe area: ' }
  hub.text['hub.vp.colon'] = { zh: '：', en: ': ' }
  hub.text['hub.vp.orientation'] = { zh: '画面方向', en: 'Orientation' }
  hub.text['hub.vp.noOverflow'] = { zh: '未越界', en: 'All inside' }
  hub.text['hub.vp.centroid'] = { zh: '信息重心：', en: 'Visual weight: ' }
  hub.text['hub.vp.joiner'] = { zh: '；', en: '; ' }
  hub.text['hub.vp.sampleText'] = { zh: '示例文案', en: 'Sample text' }

  var TYPES = [
    { value: 'talking', labelKey: 'hub.vp.type.talking' }, { value: 'narrative', labelKey: 'hub.vp.type.narrative' },
    { value: 'drama', labelKey: 'hub.vp.type.drama' }, { value: 'product', labelKey: 'hub.vp.type.product' }
  ]
  var PRESETS = [
    { value: 'tech', labelKey: 'hub.vp.preset.tech' }, { value: 'doc', labelKey: 'hub.vp.preset.doc' }, { value: 'studio', labelKey: 'hub.vp.preset.studio' }
  ]

  function state (S) {
    if (!S.hubVideoPackage) S.hubVideoPackage = { result: null, check: null, paste: '', busy: false, scriptText: '', budget: null, layout: null, coverHook: '', cover: null }
    return S.hubVideoPackage
  }

  function lines (value) {
    return String(value || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean)
  }

  function copy (core, text) {
    core.copyText(text)
  }

  function issueList (core, check) {
    var h = core.h
    if (!check) return null
    var issues = check.issues || []
    return h('div', { class: 'panel', style: 'margin-top:12px' },
      h('div', { class: 'toolbar' },
        h('strong', null, core.t('hub.vp.issues')),
        core.badge(check.passed ? core.t('hub.vp.passed') : core.t('hub.vp.failed'), check.passed ? 'green' : 'red'),
        h('span', { class: 'muted' }, core.t('hub.vp.spoken', { n: check.spokenCount }))),
      issues.length ? h('ul', null, issues.map(function (issue) {
        return h('li', null, core.badge(issue.level === 'error' ? core.t('hub.vp.levelError') : core.t('hub.vp.levelWarn'), issue.level === 'error' ? 'red' : 'orange'), ' ' + issue.message)
      })) : h('div', { class: 'muted' }, core.t('hub.vp.passed')))
  }

  hub.register('video-package', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    var values = current.values || (current.values = { duration: '15', videoType: 'talking', preset: 'tech' })

    function submit (action) {
      if (current.busy) return
      current.busy = true
      core.render()
      var body = {
        subject: values.subject || '', city: values.city || '', business: values.business || '',
        audience: values.audience || '', goal: values.goal || '',
        materials: lines(values.materials), verified: lines(values.verified),
        action: values.action || '', duration: Number(values.duration) || 15,
        videoType: values.videoType, preset: values.preset, role: values.role || ''
      }
      if (action === 'video-package/refine') body.model = core.S.aiModel
      core.api('hub/' + action, body).then(function (result) {
        // facts / ledger 返回裸对象，compose / refine 返回整包：分开存放，互不覆盖。
        if (action === 'video-package/facts') current.factSheet = result
        else if (action === 'video-package/ledger') current.ledgerResult = result
        else { current.result = result; current.check = result.check || null }
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.busy = false
        core.render()
      })
    }

    function runCheck () {
      if (!current.paste.trim()) { core.toast(t('common.none'), 'error'); return }
      core.api('hub/video-package/check', { text: current.paste, duration: Number(values.duration) || 15 })
        .then(function (result) { current.check = result; core.render() })
        .catch(function (error) { core.reportError(t('common.error'), error) })
    }

    function field (key, label, kind, extra) {
      var input
      if (kind === 'textarea') {
        input = h('textarea', { rows: extra && extra.rows || 3, 'aria-label': label }, values[key] || '')
      } else {
        input = h('input', { type: 'text', value: values[key] || '', placeholder: extra && extra.placeholder || '', 'aria-label': label })
      }
      input.addEventListener('input', function () { values[key] = input.value })
      return h('div', { class: 'field' + (kind === 'textarea' ? ' full' : '') }, h('label', null, label), input)
    }

    function selectField (key, label, options) {
      var select = core.singleSelect(options, values[key], function (value) { values[key] = value })
      select.setAttribute('aria-label', label)
      return h('div', { class: 'field' }, h('label', null, label), select)
    }

    var ledgerColumns = function () {
      return [
        { title: t('hub.vp.colCode'), key: 'code' },
        { title: t('hub.vp.colContent'), key: 'content' },
        { title: t('hub.vp.colAuth'), render: function (row) { return core.badge(row.authorization, row.authorization === '是' ? 'green' : row.authorization === '否' ? 'red' : 'orange') } },
        { title: t('hub.vp.colPurpose'), key: 'purpose' },
        { title: t('hub.vp.colMustKeep'), key: 'mustKeep' },
        { title: t('hub.vp.colRisk'), key: 'risk' }
      ]
    }

    var form = h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.vp.title')), h('div', { class: 'spacer' }),
        current.busy ? h('span', { class: 'muted' }, t('common.loading')) : null),
      h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.vp.hint')),
      h('div', { class: 'form-grid' },
        field('subject', t('hub.vp.subject'), 'text'),
        field('city', t('hub.vp.city'), 'text'),
        field('business', t('hub.vp.business'), 'text'),
        field('audience', t('hub.vp.audience'), 'text'),
        field('goal', t('hub.vp.goal'), 'text'),
        field('role', t('hub.vp.role'), 'text'),
        field('action', t('hub.vp.action'), 'text'),
        selectField('duration', t('hub.vp.duration'), [{ value: '15', label: t('hub.vp.dur15') }, { value: '30', label: t('hub.vp.dur30') }, { value: '60', label: t('hub.vp.dur60') }]),
        selectField('videoType', t('hub.vp.type'), TYPES.map(function (item) { return { value: item.value, label: t(item.labelKey) } })),
        selectField('preset', t('hub.vp.preset'), PRESETS.map(function (item) { return { value: item.value, label: t(item.labelKey) } })),
        field('materials', t('hub.vp.materials'), 'textarea', { rows: 3 }),
        field('verified', t('hub.vp.verified'), 'textarea', { rows: 2 })),
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('button', { class: 'btn primary', disabled: current.busy, onclick: function () { submit('video-package/compose') } }, t('hub.vp.compose')),
        h('button', { class: 'btn', disabled: current.busy, title: t('hub.vp.refineHint'), onclick: function () { submit('video-package/refine') } }, t('hub.vp.refine')),
        h('button', { class: 'btn', disabled: current.busy, title: t('hub.vp.factsHint'), onclick: function () { submit('video-package/facts') } }, t('hub.vp.factsBtn')),
        h('button', { class: 'btn', disabled: current.busy, title: t('hub.vp.ledgerHint'), onclick: function () { submit('video-package/ledger') } }, t('hub.vp.ledgerBtn'))))

    // 单独生成的事实四栏：与成片结果里的 facts 同一口径，便于先核对再成片。
    var factSheet = current.factSheet
      ? h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' }, h('h4', { style: 'margin:0' }, t('hub.vp.facts')), h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { current.factSheet = null; core.render() } }, t('common.close'))),
        [['confirmed', t('hub.vp.confirmed')], ['assumed', t('hub.vp.assumed')], ['pending', t('hub.vp.pending')], ['forbidden', t('hub.vp.forbidden')]].map(function (item) {
          return h('div', null, h('strong', null, item[1] + t('hub.vp.colon')), (current.factSheet[item[0]] || []).join(t('hub.vp.joiner')) || t('common.none'))
        }),
        (current.factSheet.missingGates || []).length ? h('div', { class: 'notice warn' }, h('strong', null, t('hub.vp.gates') + t('hub.vp.colon')), current.factSheet.missingGates.join(t('hub.vp.joiner'))) : null)
      : null

    // 单独的素材台账 + 人物一致性锁。
    var ledgerResult = current.ledgerResult
      ? h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' }, h('h4', { style: 'margin:0' }, t('hub.vp.ledger')), h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { current.ledgerResult = null; core.render() } }, t('common.close'))),
        core.table(ledgerColumns(), current.ledgerResult.ledger || []),
        h('h4', null, t('hub.vp.lock')),
        core.table([
          { title: t('hub.vp.colItem'), render: function (row) { return row[0] } },
          { title: t('hub.vp.colContent'), render: function (row) { return row[1] } }
        ], Object.keys(current.ledgerResult.lock || {}).map(function (key) { return [key, current.ledgerResult.lock[key]] })))
      : null

    var result = null
    if (current.result) {
      var pack = current.result
      var facts = pack.facts || {}
      var promptText = String(pack.text || (String(pack.definitions || '') + '\n' + String(pack.timeline || '')))
      result = h('div', { class: 'panel', style: 'margin-top:12px' },
        pack.note ? h('div', { class: 'notice warn' }, String(pack.note)) : null,
        h('h4', null, t('hub.vp.facts')),
        h('div', null,
          h('div', null, h('strong', null, t('hub.vp.confirmed') + t('hub.vp.colon')), (facts.confirmed || []).join(t('hub.vp.joiner')) || t('common.none')),
          h('div', null, h('strong', null, t('hub.vp.assumed') + t('hub.vp.colon')), (facts.assumed || []).join(t('hub.vp.joiner')) || t('common.none')),
          h('div', null, h('strong', null, t('hub.vp.pending') + t('hub.vp.colon')), (facts.pending || []).join(t('hub.vp.joiner')) || t('common.none')),
          h('div', null, h('strong', null, t('hub.vp.forbidden') + t('hub.vp.colon')), (facts.forbidden || []).join(t('hub.vp.joiner')) || t('common.none')),
          (facts.missingGates || []).length ? h('div', { class: 'notice warn' }, h('strong', null, t('hub.vp.gates') + t('hub.vp.colon')), (facts.missingGates || []).join(t('hub.vp.joiner'))) : null),
        (pack.ledger || []).length ? h('div', null, h('h4', null, t('hub.vp.ledger')), core.table(ledgerColumns(), pack.ledger)) : null,
        h('h4', null, t('hub.vp.storyboard')),
        core.table([
          { title: t('hub.vp.colTime'), render: function (row) { return t('hub.vp.secondsRange', { from: row.from, to: row.to }) } },
          { title: t('hub.vp.colShot'), key: 'title' }
        ], pack.storyboard || []),
        h('div', { class: 'toolbar', style: 'margin-top:8px' },
          h('h4', { style: 'margin:0' }, t('hub.vp.prompt')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { copy(core, promptText) } }, t('hub.vp.copy')),
          h('button', { class: 'btn small', onclick: function () { current.paste = promptText; core.render() } }, t('hub.vp.check'))),
        h('pre', { class: 'code-block', style: 'white-space:pre-wrap' }, promptText),
        h('h4', null, t('hub.vp.handoff')),
        h('div', null,
          h('div', null, t('hub.vp.cta') + (pack.handoff && pack.handoff.cta || '')),
          h('div', null, t('hub.vp.commentKeyword') + (pack.handoff && pack.handoff.commentKeyword || '')),
          h('div', null, t('hub.vp.dmOpening') + (pack.handoff && pack.handoff.dmOpening || '')),
          h('div', null, t('hub.vp.nextStep') + (pack.handoff && pack.handoff.nextStep || ''))),
        h('h4', null, t('hub.vp.tools')),
        h('div', { class: 'muted' },
          h('div', null, pack.tools && pack.tools.jimeng),
          h('div', null, pack.tools && pack.tools.seedance),
          h('div', null, pack.tools && pack.tools.fallback)))
    }

    var checker = h('div', { class: 'panel', style: 'margin-top:12px' },
      h('h4', null, t('hub.vp.paste')),
      h('textarea', {
        rows: 8, style: 'width:100%', value: current.paste, 'aria-label': t('hub.vp.paste'),
        onchange: function (event) { current.paste = event.target.value }
      }, current.paste),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('button', { class: 'btn', onclick: runCheck }, t('hub.vp.check'))))

    // 稿件与版式自查：口播字数预算、安全区 / 重心 / 行宽 / 孤字、封面信息预算。
    var scriptText = current.scriptText
    var runBudget = function () {
      core.api('hub/video-script/budget', { text: scriptText, targetSeconds: Number(values.duration) || 15 })
        .then(function (result) { current.budget = result; core.render() })
        .catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var runLayout = function () {
      var body = { text: scriptText || t('hub.vp.sampleText'), fontSize: Number(current.fontSize) || 72, orientation: current.orientation || 'vertical' }
      Promise.all([
        core.api('hub/video-script/text', body),
        core.api('hub/video-script/layout', { orientation: body.orientation })
      ]).then(function (results) { current.layout = { text: results[0], box: results[1] }; core.render() })
        .catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var runCover = function () {
      core.api('hub/video-script/cover', { hook: current.coverHook })
        .then(function (result) { current.cover = result; core.render() })
        .catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var orientationSelect = core.singleSelect([{ value: 'vertical', label: t('hub.vp.vertical') }, { value: 'landscape', label: t('hub.vp.landscape') }], current.orientation || 'vertical', function (value) { current.orientation = value; core.render() })
    orientationSelect.setAttribute('aria-label', t('hub.vp.orientation'))
    var scriptPanel = h('div', { class: 'panel', style: 'margin-top:12px' },
      h('h4', null, t('hub.vp.scriptPanel')),
      h('textarea', { rows: 5, style: 'width:100%', placeholder: t('hub.vp.scriptPlaceholder'), 'aria-label': t('hub.vp.scriptPanel'), oninput: function (event) { scriptText = event.target.value; current.scriptText = scriptText } }, scriptText),
      h('div', { class: 'toolbar', style: 'margin-top:8px;flex-wrap:wrap' },
        h('button', { class: 'btn small', onclick: runBudget }, t('hub.vp.checkBudget')),
        orientationSelect,
        h('input', { type: 'number', min: 1, value: current.fontSize || 72, style: 'width:90px', title: t('hub.vp.fontSize'), 'aria-label': t('hub.vp.fontSize'), oninput: function (event) { current.fontSize = event.target.value } }),
        h('button', { class: 'btn small', onclick: runLayout }, t('hub.vp.checkLayout')),
        h('input', { type: 'text', placeholder: t('hub.vp.coverHook'), 'aria-label': t('hub.vp.coverHook'), value: current.coverHook || '', oninput: function (event) { current.coverHook = event.target.value } }),
        h('button', { class: 'btn small', onclick: runCover }, t('hub.vp.checkCover'))),
      current.budget
        ? h('div', { class: 'notice', style: 'margin-top:8px' },
          core.badge(current.budget.status === 'ok' ? t('hub.vp.budgetOk') : current.budget.status === 'over' ? t('hub.vp.budgetOver') : t('hub.vp.budgetShort'), current.budget.status === 'ok' ? 'green' : current.budget.status === 'over' ? 'red' : 'orange'),
          t('hub.vp.budgetLine', { chars: current.budget.chars, estimate: current.budget.estimate, limit: current.budget.limit }) + current.budget.advice)
        : null,
      current.layout
        ? h('div', { class: 'notice', style: 'margin-top:8px' },
          h('div', null, t('hub.vp.lineWidth') + current.layout.text.lineWidth.width + ' / ' + current.layout.text.lineWidth.limit + ' px · ' + current.layout.text.lineWidth.advice),
          current.layout.text.orphan ? h('div', null, current.layout.text.orphan) : null,
          h('div', null, t('hub.vp.safeArea') + (current.layout.box.safeAreaIssues.length ? current.layout.box.safeAreaIssues.join(t('hub.vp.joiner')) : t('hub.vp.noOverflow'))),
          h('div', null, t('hub.vp.centroid') + current.layout.box.centroid.verdict + ' · ' + current.layout.box.centroid.advice))
        : null,
      current.cover && !current.cover.ok
        ? h('div', { class: 'notice warn', style: 'margin-top:8px' }, current.cover.issues.join(t('hub.vp.joiner')))
        : current.cover ? h('div', { class: 'muted', style: 'margin-top:8px' }, current.cover.advice) : null)

    return h('div', null, form, factSheet, ledgerResult, result, checker, scriptPanel, issueList(core, current.check))
  })
})(window)
