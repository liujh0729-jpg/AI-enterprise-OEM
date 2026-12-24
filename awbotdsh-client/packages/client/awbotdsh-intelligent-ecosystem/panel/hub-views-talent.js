/**
 * 新媒体矩阵运营 · 达人建联（子功能）视图。
 *
 * 原「达人建联」独立卡片已并入本卡片：同样的 AIworkin 建联资源检索与筛选、
 * 联系方式查看、一键新增到达人库。需要先配置 AIPDD API Key，否则只显示可行动提示。
 * 数据走 hub 后端的 talent/* 动作（复用营销既有 connections 实现）。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.talent.title'] = { zh: '达人建联（AIworkin 建联资源）', en: 'Creator outreach (AIworkin resources)' }
  hub.text['hub.talent.needKey'] = { zh: '还没有配置 AIPDD API Key：达人建联资源按你的平台身份返回。请到「应用基础设置 → API 聚合设置」绑定并验证 AIPDD API Key（与供需服务共用）后刷新。', en: 'No AIPDD API key yet: bind and verify one under App settings → API aggregation (shared with the supply service), then refresh.' }
  hub.text['hub.talent.loading'] = { zh: '正在加载建联资源…', en: 'Loading outreach resources…' }
  hub.text['hub.talent.search'] = { zh: '搜索', en: 'Search' }
  hub.text['hub.talent.add'] = { zh: '新增达人', en: 'Add creator' }
  hub.text['hub.talent.detail'] = { zh: '详情', en: 'Details' }
  hub.text['hub.talent.total'] = { zh: '共 {count} 条', en: '{count} results' }
  hub.text['hub.talent.noResults'] = { zh: '没有符合条件的建联资源。', en: 'No matching outreach resources.' }
  hub.text['hub.talent.added'] = { zh: '已加入达人库', en: 'Added to the creator library' }
  hub.text['hub.talent.contacts'] = { zh: '联系方式', en: 'Contacts' }
  hub.text['hub.talent.followers'] = { zh: '粉丝', en: 'Followers' }
  hub.text['hub.talent.refresh'] = { zh: '刷新', en: 'Refresh' }

  function talentState (S) {
    if (!S.talent) S.talent = { meta: null, list: null, total: 0, category: 'marketing', keyword: '', loading: false, error: '', page: 1, addingId: '', detail: null }
    return S.talent
  }

  function loadMeta (core, state) {
    core.api('hub/talent/meta').then(function (meta) {
      state.meta = meta
      core.render()
      if (meta && meta.platformKey && meta.platformKey.configured) loadList(core, state)
    }).catch(function (error) {
      state.meta = { platformKey: { configured: false }, error: error.message || String(error) }
      core.render()
    })
  }

  function loadList (core, state) {
    state.loading = true
    state.error = ''
    core.render()
    var params = new URLSearchParams()
    params.set('category', state.category)
    params.set('page', String(state.page))
    params.set('pageSize', '9')
    if (state.keyword) params.set('keyword', state.keyword)
    core.api('hub/talent?' + params.toString()).then(function (result) {
      state.list = result.list || []
      state.total = result.total || 0
    }).catch(function (error) {
      state.error = error.message || String(error)
      state.list = []
      state.total = 0
    }).then(function () {
      state.loading = false
      core.render()
    })
  }

  hub.register('talent', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = talentState(core.S)
    if (!state.meta) {
      if (!state.loading) loadMeta(core, state)
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('hub.talent.loading')))
    }
    if (state.meta.error || !(state.meta.platformKey && state.meta.platformKey.configured)) {
      return h('div', { class: 'panel' },
        h('h3', null, t('hub.talent.title')),
        h('div', { class: 'notice warn' }, t('hub.talent.needKey')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: function () { state.meta = null; core.render() } }, t('hub.talent.refresh'))))
    }
    var categories = state.meta.categories || []
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.talent.title')),
        h('div', { class: 'spacer' }),
        state.loading ? h('span', { class: 'muted' }, t('common.loading')) : null,
        h('span', { class: 'muted' }, t('hub.talent.total', { count: state.total }))),
      h('div', { class: 'tabs' }, categories.map(function (item) {
        return h('button', {
          class: 'tab' + (state.category === item.value ? ' active' : ''),
          disabled: state.loading,
          onclick: function () { state.category = item.value; state.page = 1; loadList(core, state) }
        }, item.label)
      })),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('conn.searchPlaceholder'),
          'aria-label': t('hub.talent.search'),
          value: state.keyword,
          style: 'flex:1;min-width:220px',
          onchange: function (event) { state.keyword = event.target.value.trim(); state.page = 1; loadList(core, state) }
        }),
        h('button', { class: 'btn primary', disabled: state.loading, onclick: function () { state.page = 1; loadList(core, state) } }, t('hub.talent.search'))),
      state.error ? h('div', { class: 'notice error' }, state.error) : null,
      (state.list || []).length ? core.table([
        { title: t('growth.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, row.headline || row.description || '')) } },
        { title: t('growth.platform'), render: function (row) { return row.channel || '—' } },
        { title: t('hub.talent.followers'), render: function (row) { return row.followers ? String(row.followers) : (row.memberCount ? String(row.memberCount) : '—') } },
        { title: t('conn.region'), render: function (row) { return [row.province, row.city].filter(Boolean).join(' · ') || '—' } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small primary', disabled: Boolean(state.addingId), onclick: function () {
              state.addingId = row.id
              core.render()
              core.api('hub/talent/add', { resourceId: row.id, sourceType: row.sourceType, name: row.name, channel: row.channel, category: row.category, followers: row.followers, description: row.description, headline: row.headline }).then(function () {
                core.toast(t('hub.talent.added'), 'ok')
              }).catch(function (error) { core.reportError(t('common.error'), error) }).then(function () {
                state.addingId = ''
                core.render()
              })
            } }, state.addingId === row.id ? t('common.loading') : t('hub.talent.add')),
            h('button', { class: 'btn small', onclick: function () {
              core.api('hub/talent/contact?sourceType=' + encodeURIComponent(row.sourceType) + '&id=' + encodeURIComponent(row.id)).then(function (contact) {
                state.detail = { row: row, contact: contact }
                core.render()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, t('hub.talent.detail')))
        } }
      ], state.list) : h('div', { class: 'notice' }, t('hub.talent.noResults')),
      state.detail ? h('div', { class: 'notice', style: 'margin-top:8px' },
        h('strong', null, state.detail.row.name),
        h('div', null, t('hub.talent.contacts') + '：' + Object.keys(state.detail.contact || {}).map(function (key) { return key + ' ' + state.detail.contact[key] }).join(' · ') || t('common.none')),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn small', onclick: function () { state.detail = null; core.render() } }, t('common.close')))) : null
    )
  })
})(window)
