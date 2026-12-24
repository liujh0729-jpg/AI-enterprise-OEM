/**
 * 新媒体矩阵运营 · 通知渠道 视图。
 *
 * 复刻 CreatorHub 的通知推送页：飞书 / 钉钉 / Bark / Telegram 四类渠道卡、
 * 事件订阅、测试连通性与推送记录。地址与密钥由后端凭据服务保存。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.nt.title'] = { zh: '通知推送 · 飞书 · 钉钉 · Bark · Telegram', en: 'Notifications · Feishu · DingTalk · Bark · Telegram' }
  hub.text['hub.nt.kind'] = { zh: '渠道类型', en: 'Channel type' }
  hub.text['hub.nt.note'] = { zh: '渠道备注', en: 'Note' }
  hub.text['hub.nt.events'] = { zh: '订阅事件', en: 'Events' }
  hub.text['hub.nt.webhook'] = { zh: 'Webhook 地址', en: 'Webhook URL' }
  hub.text['hub.nt.secret'] = { zh: '签名密钥（可选）', en: 'Signing secret (optional)' }
  hub.text['hub.nt.deviceKey'] = { zh: '设备 Key / Token / Chat ID', en: 'Device key / Token / Chat ID' }
  hub.text['hub.nt.test'] = { zh: '测试连通性', en: 'Test connection' }
  hub.text['hub.nt.add'] = { zh: '添加通知渠道', en: 'Add channel' }
  hub.text['hub.nt.records'] = { zh: '推送记录', en: 'Delivery records' }
  hub.text['hub.nt.recordFilter'] = { zh: '结果筛选', en: 'Filter' }
  hub.text['hub.nt.eventFilter'] = { zh: '事件筛选', en: 'Event' }
  hub.text['hub.nt.refresh'] = { zh: '刷新', en: 'Refresh' }
  hub.text['hub.nt.clear'] = { zh: '清空记录', en: 'Clear records' }
  hub.text['hub.nt.empty'] = { zh: '暂无推送记录。', en: 'No deliveries yet.' }
  hub.text['hub.nt.colTime'] = { zh: '时间', en: 'Time' }
  hub.text['hub.nt.colChannel'] = { zh: '渠道', en: 'Channel' }
  hub.text['hub.nt.colEvent'] = { zh: '事件', en: 'Event' }
  hub.text['hub.nt.colContent'] = { zh: '通知内容', en: 'Content' }
  hub.text['hub.nt.colResult'] = { zh: '结果与耗时', en: 'Result' }
  hub.text['hub.nt.sent'] = { zh: '测试通知已发送', en: 'Test notification sent' }
  hub.text['hub.nt.jsonView'] = { zh: '高级：JSON 配置视图', en: 'Advanced: JSON config' }
  hub.text['hub.nt.whTitle'] = { zh: 'Webhook 事件中心 · HMAC-SHA256 签名回调', en: 'Webhook event center · HMAC-SHA256 signed callbacks' }
  hub.text['hub.nt.whSign'] = { zh: '签名校验说明', en: 'Signature check' }
  hub.text['hub.nt.whSignHint'] = { zh: '签名 = HMAC-SHA256(timestamp + \'.\' + 请求体, 签名密钥)，请求头携带 X-Hub-Timestamp 与 X-Hub-Signature。', en: 'Signature = HMAC-SHA256(timestamp + \'.\' + body, secret); headers X-Hub-Timestamp and X-Hub-Signature.' }
  hub.text['hub.nt.whAdd'] = { zh: '添加订阅', en: 'Add subscription' }
  hub.text['hub.nt.whName'] = { zh: '订阅名称', en: 'Subscription name' }
  hub.text['hub.nt.whUrl'] = { zh: '接收地址（Callback URL）', en: 'Callback URL' }
  hub.text['hub.nt.whSecret'] = { zh: '签名密钥（已配置时留空表示保留）', en: 'Signing secret (leave empty to keep)' }
  hub.text['hub.nt.whTimeout'] = { zh: '超时（秒）', en: 'Timeout (s)' }
  hub.text['hub.nt.whDeleteTitle'] = { zh: '删除 Webhook 订阅', en: 'Delete webhook subscription' }
  hub.text['hub.nt.whDeleteConfirm'] = { zh: '删除订阅「{name}」？删除后不再接收该回调。', en: 'Delete subscription "{name}"? It will stop receiving callbacks.' }
  hub.text['hub.nt.clearConfirm'] = { zh: '清空全部推送记录？', en: 'Clear all delivery records?' }
  hub.text['hub.nt.recordFilterAll'] = { zh: '结果筛选：全部', en: 'Filter: all' }
  hub.text['hub.nt.eventFilterAll'] = { zh: '事件筛选：全部', en: 'Event: all' }

  function state (S) {
    if (!S.hubNotify) {
      S.hubNotify = {
        data: null, kind: 'feishu', note: '', webhook: '', secret: '', deviceKey: '', events: ['test'],
        filter: 'all', event: 'all', resultFilter: 'all', shown: false,
      }
    }
    return S.hubNotify
  }

  hub.register('notify', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var current = state(core.S)
    if (!current.data) {
      core.api('hub/notify').then(function (data) {
        current.data = data
        core.render()
      }).catch(function (error) {
        current.data = { kinds: [], events: [], records: [] }
        core.reportError(t('common.error'), error)
        core.render()
      })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = current.data
    var kindInfo = (data.kinds || []).find(function (item) { return item.key === current.kind }) || { fields: [] }
    var records = (data.records || []).filter(function (row) {
      if (current.resultFilter !== 'all' && (current.resultFilter === 'ok') !== Boolean(row.ok)) return false
      if (current.event !== 'all' && row.event !== current.event) return false
      return true
    })
    // 推送记录分页：每页 20 条。
    var pageSize = 20
    var pages = Math.max(1, Math.ceil(records.length / pageSize))
    if (!current.page || current.page > pages) current.page = 1
    var pageRecords = records.slice((current.page - 1) * pageSize, current.page * pageSize)
    var channel = function () {
      var payload = { kind: current.kind }
      // 字段随渠道类型变化：每种类型只带自己的字段。
      for (var key in current.fields) {
        if (Object.prototype.hasOwnProperty.call(current.fields, key)) payload[key] = current.fields[key]
      }
      return payload
    }
    if (!current.fields) current.fields = {}
    var fieldInput = function (key, label) {
      if (current.fields[key] === undefined) current.fields[key] = ''
      var fieldId = 'notify-field-' + String(key || '').replace(/[^A-Za-z0-9_-]/g, '_')
      return h('div', { class: 'field' },
        h('label', { 'for': fieldId }, label),
        h('input', {
          id: fieldId,
          type: /secret|token|key/i.test(key) ? 'password' : 'text',
          'aria-label': label,
          value: current.fields[key],
          oninput: function (event) { current.fields[key] = event.target.value }
        }))
    }
    var FIELD_LABELS = {
      webhook: t('hub.nt.webhook'), url: t('hub.nt.webhook'), secret: t('hub.nt.secret'),
      lark: 'Lark 域名', at: '@ 手机号', server: 'Server 地址', deviceKey: t('hub.nt.deviceKey'),
      token: 'Bot Token', chatId: 'Chat ID', threadId: '话题 ID',
    }
    var send = function (action) {
      core.api(action, { channel: channel(), event: 'test', content: 'AWBotDSH 测试通知：如果你收到这条消息，说明渠道配置正确。', events: current.events }).then(function () {
        core.toast(t('hub.nt.sent'), 'ok')
        current.data = null
        core.render()
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      })
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('hub.nt.title')),
      h('div', { class: 'tabs' }, (data.kinds || []).map(function (item) {
        return h('button', { class: 'tab' + (current.kind === item.key ? ' active' : ''), onclick: function () { current.kind = item.key; core.render() } }, item.label)
      })),
      h('div', { class: 'form-grid', style: 'margin-top:8px' },
        ((kindInfo.fields || []).length ? kindInfo.fields : ['webhook', 'secret']).map(function (key) {
          return fieldInput(key, FIELD_LABELS[key] || key)
        }),
        h('div', { class: 'field' }, h('label', { 'for': 'notify-field-note' }, t('hub.nt.note')), h('input', { id: 'notify-field-note', type: 'text', 'aria-label': t('hub.nt.note'), value: current.note, oninput: function (event) { current.note = event.target.value } }))),
      h('div', { class: 'field' },
        h('label', null, t('hub.nt.events')),
        h('div', { class: 'check-list' }, (data.events || []).map(function (item) {
          var box = h('input', { type: 'checkbox', 'aria-label': item.label, checked: current.events.indexOf(item.key) >= 0, onchange: function (event) {
            var index = current.events.indexOf(item.key)
            if (event.target.checked && index < 0) current.events.push(item.key)
            if (!event.target.checked && index >= 0) current.events.splice(index, 1)
          } })
          return h('label', { class: 'check' }, box, item.label)
        }))),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', onclick: function () { send('hub/notify/test') } }, t('hub.nt.test')),
        h('button', { class: 'btn primary', onclick: function () { send('hub/notify/send') } }, t('hub.nt.add')),
        h('button', { class: 'btn', onclick: function () { current.shown = !current.shown; core.render() } }, t('hub.nt.jsonView'))),
      current.shown ? h('pre', { class: 'excerpt' }, JSON.stringify({ kind: current.kind, events: current.events, note: current.note, fields: kindInfo.fields }, null, 2)) : null,
      h('h3', { class: 'section-title' }, t('hub.nt.records')),
      h('div', { class: 'toolbar' },
        (function () {
          var recordFilter = core.singleSelect([{ value: 'all', label: t('hub.nt.recordFilter') + '：全部' }, { value: 'ok', label: '成功' }, { value: 'fail', label: '失败' }], current.resultFilter, function (value) { current.resultFilter = value; core.render() })
          recordFilter.setAttribute('aria-label', t('hub.nt.recordFilterAll'))
          return recordFilter
        })(),
        (function () {
          var eventFilter = core.singleSelect([{ value: 'all', label: t('hub.nt.eventFilter') + '：全部' }].concat((data.events || []).map(function (item) { return { value: item.key, label: item.label } })), current.event, function (value) { current.event = value; core.render() })
          eventFilter.setAttribute('aria-label', t('hub.nt.eventFilterAll'))
          return eventFilter
        })(),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { current.data = null; core.render() } }, t('hub.nt.refresh')),
        h('button', { class: 'btn small danger', onclick: function () {
          core.confirmDialog(t('hub.nt.clear'), t('hub.nt.clearConfirm')).then(function (yes) {
            if (!yes) return
            core.api('hub/notify/clear', {}).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.nt.clear'))),
      pageRecords.length ? core.table([
        { title: t('hub.nt.colTime'), render: function (row) { return (row.at || '').slice(0, 19).replace('T', ' ') } },
        { title: t('hub.nt.colChannel'), key: 'channel' },
        { title: t('hub.nt.colEvent'), key: 'event' },
        { title: t('hub.nt.colContent'), key: 'content', class: 'cell-wrap' },
        { title: t('hub.nt.colResult'), render: function (row) { return (row.ok ? '成功' : '失败') + ' · ' + (row.elapsedMs || 0) + 'ms' } }
      ], pageRecords) : h('div', { class: 'notice' }, t('hub.nt.empty')),
      h('div', { class: 'toolbar', style: 'margin-top:6px' },
        h('button', { class: 'btn small', disabled: current.page <= 1, onclick: function () { current.page -= 1; core.render() } }, '上一页'),
        h('span', { class: 'muted' }, '第 ' + current.page + ' / ' + pages + ' 页'),
        h('button', { class: 'btn small', disabled: current.page >= pages, onclick: function () { current.page += 1; core.render() } }, '下一页')),
      h('h3', { class: 'section-title' }, t('hub.nt.whTitle')),
      h('div', { class: 'notice' }, h('strong', null, t('hub.nt.whSign')), h('div', { class: 'muted' }, t('hub.nt.whSignHint'))),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn small primary', onclick: function () {
          core.openForm({
            title: t('hub.nt.whAdd'),
            fields: [
              { name: 'name', label: t('hub.nt.whName'), required: true },
              { name: 'url', label: t('hub.nt.whUrl'), required: true, full: true },
              { name: 'secret', label: t('hub.nt.whSecret'), type: 'password', full: true },
              { name: 'timeout', label: t('hub.nt.whTimeout'), type: 'number', value: 10 }
            ],
            onSubmit: function (values) {
              return core.api('hub/notify/webhook/save', { name: values.name, url: values.url, secretRef: values.secret, events: ['monitor.new_work', 'publish.completed'], enabled: true }).then(function () { current.data = null; core.render() })
            }
          })
        } }, t('hub.nt.whAdd')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { current.data = null; core.render() } }, t('hub.nt.refresh')),
        h('button', { class: 'btn small danger', onclick: function () {
          core.confirmDialog(t('hub.nt.clear'), t('hub.nt.clearConfirm')).then(function (yes) {
            if (!yes) return
            core.api('hub/notify/clear', {}).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.nt.clear'))),
      (data.webhooks || []).length ? core.table([
        { title: t('hub.nt.colChannel'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, row.url)) } },
        { title: t('hub.nt.events'), render: function (row) { return (row.events || []).map(function (key) { var hit = (data.events || []).find(function (item) { return item.key === key }); return hit ? hit.label : key }).join('、') || '全部' } },
        { title: t('hub.nt.colResult'), render: function (row) { return (row.lastStatus || '未投递') + (row.lastAt ? ' · ' + row.lastAt.slice(0, 16).replace('T', ' ') : '') } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { core.api('hub/notify/webhook/test', { id: row.id }).then(function (outcome) { core.toast(outcome.ok ? t('hub.nt.sent') : '投递失败', outcome.ok ? 'ok' : 'error'); current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, '测试'),
            h('button', { class: 'btn small', onclick: function () {
              // 启用开关：用该行原字段回存并翻转 enabled。
              core.api('hub/notify/webhook/save', { id: row.id, name: row.name, url: row.url, events: row.events, secretRef: row.secretRef, enabled: !row.enabled }).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, row.enabled ? '停用' : '启用'),
            h('button', { class: 'btn small danger', onclick: function () {
              core.confirmDialog(t('hub.nt.whDeleteTitle'), t('hub.nt.whDeleteConfirm', { name: row.name || ('#' + row.id) })).then(function (yes) {
                if (!yes) return
                core.api('hub/notify/webhook/delete', { id: row.id }).then(function () {
                  core.toast(t('common.deleted'), 'ok')
                  current.data = null
                  core.render()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t('common.delete')))
        } }
      ], data.webhooks) : h('div', { class: 'muted' }, t('common.none'))
    )
  })
})(window)
