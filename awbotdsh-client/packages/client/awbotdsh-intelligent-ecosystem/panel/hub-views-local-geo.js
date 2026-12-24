/**
 * 新媒体矩阵运营 · AI 搜索可见度（本地商家）视图。
 *
 * 熔炼自「AI 商家搜索优化」技能包：商家档案 → 关键词策略 → 地图/AI 复测清单 →
 * 竞争格局 → 7 天媒体内容计划 → 发布渠道匹配 → 文章校验。
 * 所有数据本地计算；AI 文章起草只在用户选了模型时发生。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.lg.title'] = { zh: 'AI 搜索可见度（本地商家）', en: 'AI search visibility (local business)' }
  hub.text['hub.lg.hint'] = { zh: '让本地商家出现在 AI 搜索推荐里：档案真实一致、关键词覆盖客户问法、内容可验证、发布后复测。', en: 'Help a local business appear in AI search answers: truthful profile, customer-style keywords, verifiable content, and re-testing after publishing.' }
  hub.text['hub.lg.profile'] = { zh: '商家档案', en: 'Merchant profile' }
  hub.text['hub.lg.name'] = { zh: '店名（与营业执照一致）', en: 'Business name (as licensed)' }
  hub.text['hub.lg.address'] = { zh: '完整地址', en: 'Full address' }
  hub.text['hub.lg.phone'] = { zh: '联系电话', en: 'Phone' }
  hub.text['hub.lg.business'] = { zh: '主营业务', en: 'Main business' }
  hub.text['hub.lg.audience'] = { zh: '目标客户', en: 'Target customers' }
  hub.text['hub.lg.keywords'] = { zh: '行业关键词（逗号或换行分隔，至少 5 个）', en: 'Industry keywords (comma or newline; at least 5)' }
  hub.text['hub.lg.plan'] = { zh: '生成关键词策略', en: 'Build keyword plan' }
  hub.text['hub.lg.verify'] = { zh: '生成验证清单', en: 'Verification checklist' }
  hub.text['hub.lg.media'] = { zh: '推荐发布媒体', en: 'Recommended media' }
  hub.text['hub.lg.week'] = { zh: '生成 7 天内容计划', en: 'Build 7-day plan' }
  hub.text['hub.lg.article'] = { zh: '文章校验', en: 'Check an article' }
  hub.text['hub.lg.check'] = { zh: '校验', en: 'Check' }
  hub.text['hub.lg.draft'] = { zh: 'AI 起草', en: 'Draft with AI' }
  hub.text['hub.lg.draftHint'] = { zh: '可选：用所选模型写当天文章，写完自动校验。', en: 'Optional: write the day\'s article with the selected model and check it.' }
  hub.text['hub.lg.keywordsPlan'] = { zh: '关键词与复测问题', en: 'Keywords and test questions' }
  hub.text['hub.lg.mapQueries'] = { zh: '地图验证查询', en: 'Map verification queries' }
  hub.text['hub.lg.aiQuestions'] = { zh: 'AI 搜索复测问题', en: 'AI search test questions' }
  hub.text['hub.lg.steps'] = { zh: '验证清单', en: 'Checklist' }
  hub.text['hub.lg.competitors'] = { zh: '竞争格局（粘贴搜索结果或 AI 回答，每行一条）', en: 'Competitors (paste search or AI answers, one per line)' }
  hub.text['hub.lg.names'] = { zh: '商家名（含自己，逗号分隔）', en: 'Business names including yours (comma-separated)' }
  hub.text['hub.lg.analyze'] = { zh: '分析竞争格局', en: 'Analyze' }
  hub.text['hub.lg.days'] = { zh: '7 天内容计划', en: '7-day plan' }
  hub.text['hub.lg.valid'] = { zh: '档案完整', en: 'Profile complete' }
  hub.text['hub.lg.colon'] = { zh: '：', en: ': ' }
  hub.text['hub.lg.semi'] = { zh: '；', en: '; ' }
  hub.text['hub.lg.colPlatform'] = { zh: '平台', en: 'Platform' }
  hub.text['hub.lg.colCheck'] = { zh: '检查项', en: 'Check item' }
  hub.text['hub.lg.colHow'] = { zh: '操作', en: 'Action' }
  hub.text['hub.lg.colTier'] = { zh: '层级', en: 'Tier' }
  hub.text['hub.lg.colType'] = { zh: '媒体类型', en: 'Media type' }
  hub.text['hub.lg.colCostTier'] = { zh: '成本档', en: 'Cost tier' }
  hub.text['hub.lg.day'] = { zh: '第 ', en: 'Day ' }
  hub.text['hub.lg.daySuffix'] = { zh: ' 天 · ', en: ' · ' }
  hub.text['hub.lg.colName'] = { zh: '商家', en: 'Business' }
  hub.text['hub.lg.colMentions'] = { zh: '提及', en: 'Mentions' }
  hub.text['hub.lg.colShare'] = { zh: '占比', en: 'Share' }
  hub.text['hub.lg.passed'] = { zh: '通过 · ', en: 'Passed · ' }
  hub.text['hub.lg.chars'] = { zh: ' 字', en: ' chars' }

  function state (S) {
    if (!S.hubLocalGeo) {
      S.hubLocalGeo = {
        profile: { name: '', address: '', phone: '', business: '', audience: '', keywords: '' },
        issues: null, plan: null, verify: null, media: null, days: null,
        competitorText: '', competitorNames: '', competitors: null,
        articleText: '', articleCheck: null, draft: null, busy: false
      }
    }
    return S.hubLocalGeo
  }

  function profileOf (current) {
    return {
      name: current.profile.name, address: current.profile.address, phone: current.profile.phone,
      business: current.profile.business, audience: current.profile.audience,
      keywords: String(current.profile.keywords || '').split(/[,，\n]/).map(function (item) { return item.trim() }).filter(Boolean)
    }
  }

  hub.register('local-geo', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)

    function run (action, body, assign) {
      if (current.busy) return
      current.busy = true
      core.render()
      core.api('hub/' + action, body).then(function (result) {
        assign(result)
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        current.busy = false
        core.render()
      })
    }

    function input (key, label) {
      var node = h('input', {
        type: 'text', 'aria-label': label, value: current.profile[key] || '',
        oninput: function (event) { current.profile[key] = event.target.value }
      })
      return h('div', { class: 'field' }, h('label', null, label), node)
    }

    var form = h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.lg.title')), h('div', { class: 'spacer' }),
        current.issues && current.issues.length === 0 ? core.badge(t('hub.lg.valid'), 'green') : null),
      h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.lg.hint')),
      h('h4', null, t('hub.lg.profile')),
      h('div', { class: 'form-grid' },
        input('name', t('hub.lg.name')), input('address', t('hub.lg.address')),
        input('phone', t('hub.lg.phone')), input('business', t('hub.lg.business')),
        input('audience', t('hub.lg.audience')),
        h('div', { class: 'field full' }, h('label', null, t('hub.lg.keywords')),
          h('textarea', { rows: 2, 'aria-label': t('hub.lg.keywords'), oninput: function (event) { current.profile.keywords = event.target.value } }, current.profile.keywords))),
      current.issues && current.issues.length ? h('div', { class: 'notice warn' }, h('ul', null, current.issues.map(function (issue) { return h('li', null, issue) }))) : null,
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        h('button', { class: 'btn', disabled: current.busy, onclick: function () { run('local-geo/validate', { profile: profileOf(current) }, function (result) { current.issues = result.issues }) } }, t('hub.lg.check')),
        h('button', { class: 'btn primary', disabled: current.busy, onclick: function () { run('local-geo/plan', { profile: profileOf(current) }, function (result) { current.plan = result; current.issues = [] }) } }, t('hub.lg.plan')),
        h('button', { class: 'btn', disabled: current.busy, onclick: function () { run('local-geo/verify', { profile: profileOf(current) }, function (result) { current.verify = result }) } }, t('hub.lg.verify')),
        h('button', { class: 'btn', disabled: current.busy, onclick: function () {
          run('local-geo/media', { industry: current.profile.business, city: '' }, function (result) { current.media = result })
        } }, t('hub.lg.media')),
        h('button', { class: 'btn', disabled: current.busy, onclick: function () { run('local-geo/seven-day', { profile: profileOf(current) }, function (result) { current.days = result.days }) } }, t('hub.lg.week'))))

    var plan = null
    if (current.plan) {
      plan = h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h4', null, t('hub.lg.keywordsPlan')),
        current.plan.groups.map(function (group) {
          return h('div', null, h('strong', null, group.label + t('hub.lg.colon')), group.queries.join(t('hub.lg.semi')))
        }),
        h('div', { style: 'margin-top:6px' }, h('strong', null, t('hub.lg.mapQueries') + t('hub.lg.colon')), current.plan.mapQueries.join(t('hub.lg.semi'))),
        h('div', null, h('strong', null, t('hub.lg.aiQuestions') + t('hub.lg.colon')), current.plan.aiTestQuestions.join(t('hub.lg.semi'))))
    }

    var verify = current.verify
      ? h('div', { class: 'panel', style: 'margin-top:12px' }, h('h4', null, t('hub.lg.steps')),
        core.table([
          { title: t('hub.lg.colPlatform'), key: 'platform' },
          { title: t('hub.lg.colCheck'), key: 'what' },
          { title: t('hub.lg.colHow'), key: 'how' }
        ], current.verify.steps))
      : null

    var media = current.media
      ? h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h4', null, t('hub.lg.media')),
        h('div', null, current.media.note),
        current.media.warning ? h('div', { class: 'notice warn' }, current.media.warning) : null,
        core.table([
          { title: t('hub.lg.colTier'), key: 'tier' },
          { title: t('hub.lg.colType'), key: 'type' },
          { title: t('hub.lg.colCostTier'), key: 'costTier' }
        ], current.media.channels))
      : null

    var days = current.days
    ? h('div', { class: 'panel', style: 'margin-top:12px' }, h('h4', null, t('hub.lg.days')),
        current.days.map(function (day) {
          return h('div', { style: 'margin-bottom:8px' },
            h('div', { class: 'cell-strong' }, t('hub.lg.day') + day.day + t('hub.lg.daySuffix') + day.angle + t('hub.lg.colon') + day.title),
            h('div', { class: 'muted' }, day.outline.join(' → ')),
            h('div', { class: 'toolbar', style: 'margin-top:4px' },
              h('button', { class: 'btn small', disabled: current.busy, onclick: function () {
                run('local-geo/draft', { profile: profileOf(current), day: day.day, model: core.S.aiModel }, function (result) {
                  current.draft = { day: day.day, text: result.text, check: result.check }
                  current.articleText = result.text
                  current.articleCheck = result.check
                })
              } }, t('hub.lg.draft'))))
        }))
      : null

    var competitors = h('div', { class: 'panel', style: 'margin-top:12px' },
      h('h4', null, t('hub.lg.competitors')),
      h('textarea', { rows: 4, 'aria-label': t('hub.lg.competitors'), style: 'width:100%', oninput: function (event) { current.competitorText = event.target.value } }, current.competitorText),
      h('input', { type: 'text', class: 'field', placeholder: t('hub.lg.names'), 'aria-label': t('hub.lg.names'), value: current.competitorNames, style: 'width:100%;margin-top:6px',
        oninput: function (event) { current.competitorNames = event.target.value } }),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', disabled: current.busy, onclick: function () {
          run('local-geo/competitors', {
            texts: current.competitorText.split(/\r?\n/).filter(Boolean),
            names: current.competitorNames.split(/[,，]/).map(function (item) { return item.trim() }).filter(Boolean)
          }, function (result) { current.competitors = result.rows })
        } }, t('hub.lg.analyze'))),
      current.competitors ? core.table([
        { title: t('hub.lg.colName'), key: 'name' },
        { title: t('hub.lg.colMentions'), key: 'mentions' },
        { title: t('hub.lg.colShare'), render: function (row) { return (row.share * 100).toFixed(1) + '%' } }
      ], current.competitors) : null)

    var article = h('div', { class: 'panel', style: 'margin-top:12px' },
      h('h4', null, t('hub.lg.article')),
      h('div', { class: 'muted' }, t('hub.lg.draftHint')),
      h('textarea', { rows: 6, 'aria-label': t('hub.lg.article'), style: 'width:100%', oninput: function (event) { current.articleText = event.target.value } }, current.articleText),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', disabled: current.busy, onclick: function () {
          run('local-geo/article-check', { profile: profileOf(current), text: current.articleText }, function (result) { current.articleCheck = result })
        } }, t('hub.lg.check'))),
      current.articleCheck
        ? (current.articleCheck.ok
            ? h('div', { class: 'notice' }, t('hub.lg.passed') + current.articleCheck.chars + t('hub.lg.chars'))
            : h('div', { class: 'notice warn' }, h('ul', null, current.articleCheck.issues.map(function (issue) { return h('li', null, issue) }))))
        : null)

    return h('div', null, form, plan, verify, media, days, competitors, article)
  })
})(window)
