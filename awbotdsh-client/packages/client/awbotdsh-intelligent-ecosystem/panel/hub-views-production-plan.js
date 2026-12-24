/**
 * 新媒体矩阵运营 · 制作方案 视图。
 *
 * 熔炼自 Beatra 技能包的工作流纪律：路线选择、生产卡六要素、一文件交付、
 * 轮询与恢复。单价由用户自己填写，只做算术估算；不调用任何外部服务。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.plan.title'] = { zh: '制作方案', en: 'Production plan' }
  hub.text['hub.plan.hint'] = { zh: '先定路线与交付形态，再出示生产卡：做什么、几笔、估算、每笔请求标识、停手留下什么、余额不足怎么办。', en: 'Settle the route and the delivery shape first, then show the production card: what, how many calls, estimate, a request id per call, what is kept if you stop, and what happens if the balance runs short.' }
  hub.text['hub.plan.route'] = { zh: '路线选择', en: 'Route' }
  hub.text['hub.plan.routeHint'] = { zh: '勾选本次请求的特征，只走一条路线。', en: 'Tick what this request has; exactly one route is chosen.' }
  hub.text['hub.plan.work'] = { zh: '这次要做什么', en: 'What to make' }
  hub.text['hub.plan.calls'] = { zh: '付费调用（每行：类型,次数,单价）', en: 'Paid calls (one per line: kind,count,unit cost)' }
  hub.text['hub.plan.callsPlaceholder'] = { zh: '例如：\nvideo,2,3\ncompose,1,0.5\nspeech,1,', en: 'e.g.\nvideo,2,3\ncompose,1,0.5\nspeech,1,' }
  hub.text['hub.plan.build'] = { zh: '生成生产卡', en: 'Build card' }
  hub.text['hub.plan.card'] = { zh: '生产卡', en: 'Production card' }
  hub.text['hub.plan.estimate'] = { zh: '估算合计', en: 'Estimated total' }
  hub.text['hub.plan.unpriced'] = { zh: '{count} 行未填单价', en: '{count} lines without a unit cost' }
  hub.text['hub.plan.callCount'] = { zh: '共 {count} 次调用', en: '{count} calls' }
  hub.text['hub.plan.requestId'] = { zh: '请求标识', en: 'Request id' }
  hub.text['hub.plan.ifStop'] = { zh: '若就此停手', en: 'If you stop' }
  hub.text['hub.plan.ifShort'] = { zh: '若余额不足', en: 'If the balance is short' }
  hub.text['hub.plan.wholeJob'] = { zh: '整单报价', en: 'Whole-job pricing' }
  hub.text['hub.plan.oneFile'] = { zh: '一文件交付规划（每行片段秒数，可加 lip 表示对口型）', en: 'One-file plan (seconds per line, add "lip" for lip-synced clips)' }
  hub.text['hub.plan.oneFilePlaceholder'] = { zh: '例如：\n4 lip\n6', en: 'e.g.\n4 lip\n6' }
  hub.text['hub.plan.plan'] = { zh: '规划交付', en: 'Plan delivery' }
  hub.text['hub.plan.poll'] = { zh: '轮询计划', en: 'Polling plan' }
  hub.text['hub.plan.recovery'] = { zh: '失败恢复', en: 'Recovery' }
  hub.text['hub.plan.routeLabel'] = { zh: '路线', en: 'Route' }

  hub.text['hub.plan.feature.joinClips'] = { zh: '把多段片段拼成一条', en: 'Join multiple clips into one video' }
  hub.text['hub.plan.feature.hasExistingClip'] = { zh: '改动已有视频', en: 'Edit an existing video' }
  hub.text['hub.plan.feature.extendOneClip'] = { zh: '围绕一段视频补充前后画面', en: 'Add lead-in and follow-up footage around a clip' }
  hub.text['hub.plan.feature.hasLastImage'] = { zh: '有必须的尾帧', en: 'Has a required end frame' }
  hub.text['hub.plan.feature.hasOpeningImage'] = { zh: '有严格的首帧', en: 'Has a strict opening frame' }
  hub.text['hub.plan.feature.hasOrderedReferences'] = { zh: '有多张有序参考素材', en: 'Has multiple ordered reference assets' }
  hub.text['hub.plan.feature.promptOnly'] = { zh: '只要改写提示词', en: 'Only rewrite the prompt' }
  hub.text['hub.plan.routeLabel.generate'] = { zh: '文本生成视频', en: 'Text to video' }
  hub.text['hub.plan.routeLabel.enhance_prompt'] = { zh: '改写提示词', en: 'Rewrite prompt' }
  hub.text['hub.plan.routeLabel.animate'] = { zh: '首帧动画', en: 'Animate opening frame' }
  hub.text['hub.plan.routeLabel.interpolate'] = { zh: '到尾帧生成', en: 'Interpolate to end frame' }
  hub.text['hub.plan.routeLabel.generate_from_references'] = { zh: '参考素材生成', en: 'Generate from references' }
  hub.text['hub.plan.routeLabel.edit'] = { zh: '编辑已有片段', en: 'Edit existing clip' }
  hub.text['hub.plan.routeLabel.extend'] = { zh: '延长片段', en: 'Extend clip' }
  hub.text['hub.plan.routeLabel.compose'] = { zh: '拼接合成', en: 'Compose' }
  hub.text['hub.plan.recovery.idempotent'] = { zh: '幂等冲突', en: 'Idempotency conflict' }
  hub.text['hub.plan.recovery.rateLimit'] = { zh: '限流 / 并发已满', en: 'Rate limited / concurrency full' }
  hub.text['hub.plan.recovery.params'] = { zh: '参数或模型不兼容', en: 'Incompatible params or model' }
  hub.text['hub.plan.recovery.upload'] = { zh: '上传授权过期 / MIME 或字节不符', en: 'Upload authorization expired / MIME or size mismatch' }
  hub.text['hub.plan.recovery.lost'] = { zh: '响应丢失 / 不确定是否成功', en: 'Response lost / outcome unknown' }
  hub.text['hub.plan.recovery.balance'] = { zh: '余额不足', en: 'Insufficient balance' }
  hub.text['hub.plan.recovery.cancel'] = { zh: '取消后仍继续', en: 'Still running after cancel' }

  hub.text['hub.plan.colCall'] = { zh: '调用', en: 'Call' }
  hub.text['hub.plan.colCount'] = { zh: '次数', en: 'Count' }
  hub.text['hub.plan.colUnitCost'] = { zh: '单价', en: 'Unit cost' }
  hub.text['hub.plan.colSubtotal'] = { zh: '小计', en: 'Subtotal' }
  hub.text['hub.plan.colOutput'] = { zh: '成片', en: 'Output' }
  hub.text['hub.plan.colClips'] = { zh: '片段数', en: 'Clips' }
  hub.text['hub.plan.colDuration'] = { zh: '时长（秒）', en: 'Duration (s)' }
  hub.text['hub.plan.colon'] = { zh: '：', en: ': ' }
  hub.text['hub.plan.pollInterval'] = { zh: '间隔（秒）：', en: 'Interval (s): ' }
  hub.text['hub.plan.listSep'] = { zh: '、', en: ', ' }
  hub.text['hub.plan.retryOpen'] = { zh: '（', en: ' (' }
  hub.text['hub.plan.retryClose'] = { zh: '）', en: ')' }

  var ROUTE_FEATURES = [
    { flag: 'joinClips', labelKey: 'hub.plan.feature.joinClips' },
    { flag: 'hasExistingClip', labelKey: 'hub.plan.feature.hasExistingClip' },
    { flag: 'extendOneClip', labelKey: 'hub.plan.feature.extendOneClip' },
    { flag: 'hasLastImage', labelKey: 'hub.plan.feature.hasLastImage' },
    { flag: 'hasOpeningImage', labelKey: 'hub.plan.feature.hasOpeningImage' },
    { flag: 'hasOrderedReferences', labelKey: 'hub.plan.feature.hasOrderedReferences' },
    { flag: 'promptOnly', labelKey: 'hub.plan.feature.promptOnly' }
  ]
  var ROUTE_LABELS = {
    generate: 'hub.plan.routeLabel.generate', enhance_prompt: 'hub.plan.routeLabel.enhance_prompt', animate: 'hub.plan.routeLabel.animate', interpolate: 'hub.plan.routeLabel.interpolate',
    generate_from_references: 'hub.plan.routeLabel.generate_from_references', edit: 'hub.plan.routeLabel.edit', extend: 'hub.plan.routeLabel.extend', compose: 'hub.plan.routeLabel.compose'
  }
  var RECOVERY = [
    { key: '幂等冲突', labelKey: 'hub.plan.recovery.idempotent' },
    { key: '限流 / 并发已满', labelKey: 'hub.plan.recovery.rateLimit' },
    { key: '参数或模型不兼容', labelKey: 'hub.plan.recovery.params' },
    { key: '上传授权过期 / MIME 或字节不符', labelKey: 'hub.plan.recovery.upload' },
    { key: '响应丢失 / 不确定是否成功', labelKey: 'hub.plan.recovery.lost' },
    { key: '余额不足', labelKey: 'hub.plan.recovery.balance' },
    { key: '取消后仍继续', labelKey: 'hub.plan.recovery.cancel' }
  ]

  function recoveryLabel (t, key) {
    for (var i = 0; i < RECOVERY.length; i += 1) {
      if (RECOVERY[i].key === key) return t(RECOVERY[i].labelKey)
    }
    return key
  }

  function state (S) {
    if (!S.hubProductionPlan) S.hubProductionPlan = { flags: {}, card: null, oneFile: null, poll: null, recovery: null, busy: false }
    return S.hubProductionPlan
  }

  hub.register('production-plan', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    var values = current.values || (current.values = { work: '', calls: '', clips: '' })

    function api (action, body) {
      return core.api('hub/' + action, body)
    }

    function field (key, label, kind, placeholder) {
      var input = kind === 'textarea'
        ? h('textarea', { rows: 4, placeholder: placeholder || '', 'aria-label': label }, values[key] || '')
        : h('input', { type: 'text', value: values[key] || '', placeholder: placeholder || '', 'aria-label': label })
      input.addEventListener('input', function () { values[key] = input.value })
      return h('div', { class: 'field full' }, h('label', null, label), input)
    }

    function parseCalls () {
      return String(values.calls || '').split(/\r?\n/).map(function (line) {
        var parts = line.split(',').map(function (part) { return part.trim() })
        if (!parts[0]) return null
        var call = { kind: parts[0], count: parts[1] ? Number(parts[1]) : 1 }
        if (parts[2] !== undefined && parts[2] !== '') call.unitCost = Number(parts[2])
        return call
      }).filter(Boolean)
    }

    function parseClips () {
      return String(values.clips || '').split(/\r?\n/).map(function (line) {
        var parts = line.trim().split(/\s+/u)
        var seconds = Number(parts[0])
        if (!seconds) return null
        return { durationSec: seconds, lipSynced: parts.indexOf('lip') >= 0 }
      }).filter(Boolean)
    }

    function run (action, body, assign) {
      if (current.busy) return
      current.busy = true
      core.render()
      api(action, body).then(function (result) {
        assign(result)
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.busy = false
        core.render()
      })
    }

    var route = null
    if (current.route) {
      var routeLabelKey = ROUTE_LABELS[current.route.route]
      route = h('div', { class: 'notice' },
        h('strong', null, t('hub.plan.routeLabel') + t('hub.plan.colon') + (routeLabelKey ? t(routeLabelKey) : current.route.route)),
        h('div', { class: 'muted' }, current.route.reason),
        current.route.clarification ? h('div', { class: 'notice warn' }, current.route.clarification) : null)
    }

    var card = null
    if (current.card) {
      var c = current.card
      card = h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('hub.plan.card')),
          core.badge(c.wholeJob.wholeJob ? t('hub.plan.wholeJob') : t('hub.plan.callCount', { count: c.callCount }), c.wholeJob.wholeJob ? 'orange' : 'sky'),
          h('div', { class: 'spacer' }),
          h('strong', null, c.estimatedTotal === null ? t('common.none') : t('hub.plan.estimate') + ' ' + c.estimatedTotal),
          c.unpriced ? h('span', { class: 'muted' }, '· ' + t('hub.plan.unpriced', { count: c.unpriced })) : null),
        h('div', { class: 'muted' }, c.wholeJob.reason),
        core.table([
          { title: t('hub.plan.colCall'), render: function (row) { return row.label } },
          { title: t('hub.plan.colCount'), key: 'count' },
          { title: t('hub.plan.colUnitCost'), render: function (row) { return row.unitCost === null ? '—' : row.unitCost } },
          { title: t('hub.plan.colSubtotal'), render: function (row) { return row.subtotal === null ? '—' : row.subtotal } },
          { title: t('hub.plan.requestId'), render: function (row) { return h('code', null, String(row.requestId).slice(0, 12) + '…') } }
        ], c.lines),
        h('div', { style: 'margin-top:8px' },
          h('div', null, h('strong', null, t('hub.plan.ifStop') + t('hub.plan.colon')), c.ifStop),
          h('div', null, h('strong', null, t('hub.plan.ifShort') + t('hub.plan.colon')), c.ifBalanceShort)))
    }

    var oneFile = null
    if (current.oneFile) {
      var plan = current.oneFile
      oneFile = h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h4', null, t('hub.plan.oneFile')),
        h('div', null, plan.announcement),
        h('div', { class: 'muted' }, plan.joinLine),
        plan.batches.length ? core.table([
          { title: t('hub.plan.colOutput'), render: function (row) { return '#' + row.index } },
          { title: t('hub.plan.colClips'), key: 'clipCount' },
          { title: t('hub.plan.colDuration'), key: 'durationSec' }
        ], plan.batches) : null,
        h('ul', null, plan.checks.map(function (line) { return h('li', null, line) })),
        plan.issues.length ? h('div', { class: 'notice warn' }, h('ul', null, plan.issues.map(function (line) { return h('li', null, line) }))) : null,
        h('div', { class: 'muted' }, plan.srtShift.rule + ' ' + plan.srtShift.example))
    }

    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.plan.title')), h('div', { class: 'spacer' }),
        current.busy ? h('span', { class: 'muted' }, t('common.loading')) : null),
      h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.plan.hint')),
      h('h4', null, t('hub.plan.route')),
      h('div', { class: 'muted' }, t('hub.plan.routeHint')),
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' }, ROUTE_FEATURES.map(function (item) {
        var flag = item.flag
        var label = t(item.labelKey)
        var box = h('input', { type: 'checkbox', 'aria-label': label, checked: Boolean(current.flags[flag]) })
        box.addEventListener('change', function () { current.flags[flag] = box.checked })
        return h('label', { class: 'check' }, box, label)
      })),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', disabled: current.busy, onclick: function () {
          run('video-brief/route', current.flags, function (result) { current.route = result })
        } }, t('hub.plan.route'))),
      route,
      h('div', { class: 'form-grid', style: 'margin-top:12px' },
        field('work', t('hub.plan.work'), 'text'),
        field('calls', t('hub.plan.calls'), 'textarea', t('hub.plan.callsPlaceholder'))),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', disabled: current.busy, onclick: function () {
          run('production-card/build', { work: values.work, calls: parseCalls() }, function (result) { current.card = result })
        } }, t('hub.plan.build'))),
      card,
      h('div', { class: 'form-grid', style: 'margin-top:12px' },
        field('clips', t('hub.plan.oneFile'), 'textarea', t('hub.plan.oneFilePlaceholder'))),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', disabled: current.busy, onclick: function () {
          run('production-card/one-file', { clips: parseClips() }, function (result) { current.oneFile = result })
        } }, t('hub.plan.plan')),
        h('button', { class: 'btn', disabled: current.busy, onclick: function () {
          run('production-card/poll', { attempt: 0 }, function (result) { current.poll = result })
        } }, t('hub.plan.poll'))),
      current.poll ? h('div', { class: 'notice' }, t('hub.plan.pollInterval') + current.poll.plan.delays.join(t('hub.plan.listSep')) + ' · ' + current.poll.plan.rule) : null,
      h('h4', { style: 'margin-top:12px' }, t('hub.plan.recovery')),
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' }, RECOVERY.map(function (item) {
        return h('button', { class: 'btn small', onclick: function () {
          run('production-card/recover', { case: item.key }, function (result) { current.recovery = result })
        } }, t(item.labelKey))
      })),
      current.recovery ? h('div', { class: 'notice' },
        h('div', null, h('strong', null, recoveryLabel(t, current.recovery.case) + t('hub.plan.retryOpen') + current.recovery.retry + t('hub.plan.retryClose'))),
        h('ul', null, current.recovery.steps.map(function (step) { return h('li', null, step) })),
        h('div', { class: 'muted' }, current.recovery.note)) : null,
      oneFile)
  })
})(window)
