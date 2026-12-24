/**
 * 新媒体矩阵运营 · 矩阵群发、发布记录与自动评论 视图。
 * 由 marketing-app.js 的 creatorHubShell 按导航 key 渲染；模块只依赖 window.__AWBHUB__。
 *
 * - 'publish'：单号精细发布 / 矩阵多号群发 / 发布记录 / 已发布作品 四个子视图。
 * - 'publish-records'：发布记录（本地草稿、排队中与历史发布任务）。
 * - 'autocomment'：自动评论规则与任务审核；后端尚无执行动作，提交只做本地登记。
 * 接口：hub/publish、hub/publish/preflight、hub/publish/queue、hub/publish/delete、hub/publish/clean。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  function L (zh, en) { return { zh: zh, en: en } }

  function text (map) {
    Object.keys(map).forEach(function (key) { hub.text['hub.pub.' + key] = map[key] })
  }

  text({
    'title': L('矩阵群发', 'Matrix publish'),
    'tab.single': L('单号精细发布', 'Single publish'),
    'tab.matrix': L('矩阵多号群发', 'Multi-account matrix'),
    'tab.records': L('发布记录', 'Publish records'),
    'tab.published': L('已发布作品', 'Published works'),
    'matrixHint': L('单平台：同平台多号群发', 'One platform: publish to many accounts'),
    'platformScope': L('当前平台范围：{name}', 'Platform scope: {name}'),
    'acc': L('发布账号', 'Account'),
    'accNone': L('还没有可用账号，请先在「账号矩阵」接入账号。', 'No account yet; connect one under Accounts.'),
    'type': L('作品类型', 'Work type'),
    'type.image': L('图文', 'Image post'),
    'type.video': L('视频', 'Video'),
    'media': L('素材', 'Media'),
    'drop': L('点击选择 或 拖拽文件到此', 'Click to choose or drop files here'),
    'dropHint': L('支持图片 / 视频，文件名会随发布任务一起提交。', 'Images or videos; file names are submitted with the task.'),
    'files': L('已选 {n} 个文件', '{n} files selected'),
    'remove': L('移除', 'Remove'),
    'cover': L('自定义封面', 'Custom cover'),
    'titleField': L('标题', 'Title'),
    'charCount': L('{n} / {max} 字', '{n} / {max} chars'),
    'noLimit': L('该平台未声明标题上限', 'No title limit declared for this platform'),
    'body': L('正文', 'Body'),
    'topics': L('话题（空格或换行分隔）', 'Topics (space or newline separated)'),
    'schedule': L('发布时间', 'Schedule'),
    'mode': L('提交模式', 'Submit mode'),
    'mode.direct': L('直接发布作品', 'Publish directly'),
    'mode.platformDraft': L('暂存到平台草稿箱', 'Save to platform drafts'),
    'saveLocal': L('存为本地草稿', 'Save as local draft'),
    'toQueue': L('加入发布队列', 'Add to queue'),
    'preview': L('内容预览', 'Content preview'),
    'previewHint': L('仅本地预览 · 未发布', 'Local preview only · not published'),
    'preflight': L('发布前预检', 'Pre-publish checks'),
    'runPreflight': L('运行预检', 'Run checks'),
    'preflightEmpty': L('尚未预检：填好账号、标题与素材后点「运行预检」。', 'No checks yet: fill account, title and media, then run checks.'),
    'check.account': L('账号可用', 'Account'),
    'check.media': L('素材', 'Media'),
    'check.copy': L('文案', 'Copy'),
    'check.visibility': L('可见范围', 'Visibility'),
    'verdict.pass': L('通过', 'Pass'),
    'verdict.check': L('请核对', 'Review'),
    'verdict.fix': L('需修正', 'Fix needed'),
    'schedule.soon': L('尽快执行', 'Run ASAP'),
    'schedule.after': L('入队后 +{n} 分钟', 'Starts {n} min after queueing'),
    'schedule.at': L('{time} · {tz}', '{time} · {tz}'),
    'needAccount': L('请先选择发布账号', 'Choose an account first'),
    'needTitle': L('请填写标题', 'Title is required'),
    'submitted': L('已提交发布任务', 'Publish task submitted'),
    'savedDraft': L('已存为本地草稿', 'Saved as local draft'),
    'confirmTitle': L('确认发布', 'Confirm publishing'),
    'confirmBody': L('将向 {n} 个账号提交「{title}」：{accounts}。发布不可撤回，确认继续？', 'Submit "{title}" to {n} accounts: {accounts}. Publishing cannot be undone. Continue?'),
    'matrixTitle': L('跨平台 / 多账号矩阵错峰群发', 'Cross-platform staggered mass publish'),
    'step1': L('1. 选择分发目标账号', '1. Choose target accounts'),
    'selectedSummary': L('已选 {n} 个账号，跨 {m} 个平台', '{n} accounts selected across {m} platforms'),
    'pickMain': L('一键勾选创作主号', 'Select main creator account'),
    'pickGroup': L('按矩阵组快选', 'Pick by matrix group'),
    'clearSel': L('清空', 'Clear'),
    'carrier': L('素材载体类型', 'Media carrier'),
    'perCopy': L('各平台实际文案', 'Per-platform copy'),
    'followCopy': L('跟随通用文案', 'Follow shared copy'),
    'independentCopy': L('独立文案', 'Independent copy'),
    'sendMode': L('发送方式', 'Send mode'),
    'send.local': L('仅存本地草稿', 'Local draft only'),
    'send.platform': L('暂存到平台草稿箱', 'Platform drafts'),
    'send.queue': L('入队发布', 'Queue for publishing'),
    'stagger': L('错峰间隔（分钟）', 'Stagger (minutes)'),
    'reserveAt': L('预约时间', 'Scheduled time'),
    'matrixSubmit': L('提交矩阵群发', 'Submit matrix publish'),
    'matrixEmpty': L('先勾选至少一个目标账号。', 'Select at least one target account.'),
    'mainRole': L('主号', 'Main'),
    'allGroups': L('全部矩阵组', 'All groups'),
    'ai.generate': L('AI 生成草稿', 'AI draft'),
    'ai.prompt': L('描述你的需求，模型按目标平台字数上限生成标题、正文与话题；只生成草稿，不会自动发布。', 'Describe what you need; the model drafts a title, body and topics within the platform limit. Drafts only, never published.'),
    'ai.count': L('条数', 'Count'),
    'repack': L('再发布', 'Repack')
  })

  /* ── 共享工具 ────────────────────────────────────────────── */

  function platformLabel (key) {
    var item = hub.platform(key)
    return item ? item.label : (key || '—')
  }

  function when (value) {
    if (!value) return '—'
    var date = new Date(value)
    return isNaN(date.getTime()) ? String(value) : date.toLocaleString()
  }

  function nowLocalInput () {
    var date = new Date(Date.now() + 5 * 60 * 1000)
    var pad = function (n) { return (n < 10 ? '0' : '') + n }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  }

  function timezone () {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local' } catch (error) { return 'local' }
  }

  var STATUS_KEY = {
    DRAFT: 'draft',
    QUEUED: 'queued',
    RUNNING: 'running',
    DONE: 'done',
    FAILED: 'failed',
    CANCELLED: 'cancelled',
    UNKNOWN: 'unknown'
  }

  function statusLabel (t, status) {
    var key = STATUS_KEY[status]
    return key ? t('hub.pub.status.' + key) : (status || '—')
  }

  function statusTone (status) {
    if (status === 'DONE') return 'green'
    if (status === 'FAILED') return 'red'
    if (status === 'RUNNING' || status === 'QUEUED') return 'sky'
    if (status === 'UNKNOWN' || status === 'CANCELLED') return 'orange'
    return 'gray'
  }

  /** 发布 / 记录 / 队列共用的数据状态，挂在 core.S 上。 */
  function publishState (S) {
    if (!S.hubPublish) {
      S.hubPublish = {
        tab: 'single',
        key: '',
        data: null,
        error: '',
        busy: '',
        selected: {},
        filter: { status: '', platform: '', keyword: '' },
        single: {
          accountId: 0, type: 'image', media: [], cover: '', title: '', body: '', topics: '', scheduledAt: '', mode: 'DIRECT',
          preflight: null, preflightKey: ''
        },
        matrix: {
          ids: {}, group: '', carrier: 'image', copyMode: 'follow', copy: {}, title: '', body: '', topics: '',
          send: 'queue', stagger: 10, scheduledAt: ''
        }
      }
    }
    return S.hubPublish
  }

  function recordsQuery (st) {
    var f = st.filter
    return 'hub/publish?view=records&platform=' + encodeURIComponent(f.platform || '') +
      '&status=' + encodeURIComponent(f.status || '') + '&keyword=' + encodeURIComponent(f.keyword || '')
  }

  /** 只在查询变化时拉取；失败保留错误提示与重试按钮。 */
  function load (core, st, query) {
    if (st.key === query && (st.data || st.error)) return
    st.key = query
    st.error = ''
    core.api(query).then(function (data) {
      if (st.key !== query) return
      st.data = data || {}
      st.busy = ''
      core.render()
    }).catch(function (error) {
      if (st.key !== query) return
      st.error = error && error.message ? error.message : String(error)
      st.busy = ''
      core.render()
    })
  }

  function selectedIds (st) {
    return Object.keys(st.selected).filter(function (id) { return st.selected[id] }).map(Number)
  }

  function recordStatusFilter (t, value, onChange) {
    var node = hub.core.singleSelect([
      { value: '', label: t('hub.pub.filter.allStatus') },
      { value: 'DRAFT', label: t('hub.pub.status.draft') },
      { value: 'QUEUED', label: t('hub.pub.status.queued') },
      { value: 'RUNNING', label: t('hub.pub.status.running') },
      { value: 'DONE', label: t('hub.pub.status.done') },
      { value: 'FAILED', label: t('hub.pub.status.failed') },
      { value: 'CANCELLED', label: t('hub.pub.status.cancelled') },
      { value: 'UNKNOWN', label: t('hub.pub.status.unknown') }
    ], value, onChange)
    node.setAttribute('aria-label', t('hub.pub.col.status'))
    return node
  }

  text({
    'status.draft': L('草稿', 'Draft'),
    'status.queued': L('排队中', 'Queued'),
    'status.running': L('执行中', 'Running'),
    'status.done': L('已完成', 'Done'),
    'status.failed': L('失败', 'Failed'),
    'status.cancelled': L('已取消', 'Cancelled'),
    'status.unknown': L('结果待确认', 'Unconfirmed'),
    'filter.allStatus': L('全部状态', 'All statuses'),
    'filter.allPlatform': L('全部平台', 'All platforms'),
    'records.title': L('发布记录 · 本地草稿、排队中与历史发布任务', 'Publish records · local drafts, queued and history'),
    'records.search': L('搜标题 / 标签 / 账号…', 'Search title, tag, account…'),
    'records.clean': L('一键清理', 'Clean all'),
    'records.cleanConfirm': L('清理全部已完成 / 已取消的发布记录？此操作不可恢复。', 'Remove every finished or cancelled record? This cannot be undone.'),
    'records.batch': L('已选 {n} 条', '{n} selected'),
    'records.batchQueue': L('批量入队', 'Queue selected'),
    'records.batchDelete': L('批量删除', 'Delete selected'),
    'records.clearSel': L('清空选择', 'Clear selection'),
    'records.deleteConfirm': L('删除 {n} 条发布记录？此操作不可恢复。', 'Delete {n} records? This cannot be undone.'),
    'records.queueConfirm': L('把 {n} 条草稿加入发布队列？入队后会按计划时间执行。', 'Queue {n} drafts for publishing at their scheduled time?'),
    'records.empty': L('暂无发布记录。在上方「单号精细发布」或「矩阵多号群发」提交后会出现在这里。', 'No record yet. Submit from Single publish or Multi-account matrix first.'),
    'col.title': L('标题与标签', 'Title and tags'),
    'col.account': L('发布账号', 'Account'),
    'col.type': L('类型 · 素材', 'Type · media'),
    'col.source': L('来源', 'Source'),
    'col.plan': L('计划时间', 'Planned time'),
    'col.status': L('状态', 'Status'),
    'col.actions': L('操作', 'Actions'),
    'action.queue': L('入队', 'Queue'),
    'action.delete': L('删除', 'Delete'),
    'action.detail': L('详情', 'Detail'),
    'action.repack': L('再发布', 'Repack'),
    'repack.title': L('再发布 · 生成新草稿', 'Repack · new draft'),
    'repack.done': L('已生成新草稿 #{id}', 'New draft #{id} created'),
    'repack.requeueConfirm': L('草稿 #{id} 已生成。立即加入发布队列？', 'Draft #{id} created. Add it to the publish queue now?'),
    'repack.queued': L('已加入发布队列', 'Added to the publish queue'),
    'source.local': L('本地草稿', 'Local draft'),
    'source.matrix': L('矩阵群发', 'Matrix'),
    'source.manual': L('手动提交', 'Manual'),
    'detailTitle': L('发布任务', 'Publish task'),
    'error.hint': L('接口失败：{message}。请确认账号已登录后重试。', 'Request failed: {message}. Check the account login and retry.'),
    'retry': L('重试', 'Retry'),
    'published.empty': L('点『拉取列表』获取当前小红书账号已发布的笔记。', 'Click "Fetch list" to load notes published by the current Xiaohongshu account.'),
    'published.only': L('已发布作品仅在 小红书 / 海外小红书 提供。', 'Published works are available for Xiaohongshu and RedNote only.'),
    'published.fetch': L('拉取列表', 'Fetch list'),
    'published.hint': L('列表来自当前登录的小红书账号，只读。', 'The list comes from the signed-in Xiaohongshu account and is read-only.'),
    'published.none': L('当前账号还没有已发布的笔记。', 'This account has no published note yet.')
  })

  /* ── 单号精细发布 ───────────────────────────────────────── */

  function accountOptions (data) {
    return ((data && data.accounts) || []).map(function (row) {
      return { value: row.id, label: row.name + ' · ' + platformLabel(row.platform) + (row.status === 'ACTIVE' ? '' : '（' + row.status + '）') }
    })
  }

  function accountById (data, id) {
    var rows = (data && data.accounts) || []
    for (var i = 0; i < rows.length; i += 1) if (rows[i].id === Number(id)) return rows[i]
    return null
  }

  function titleLimit (data, platform) {
    var limits = (data && data.limits) || {}
    return limits[platform] || null
  }

  function dropZone (core, st, single) {
    var h = core.h
    var t = core.t
    var addFiles = function (files) {
      for (var i = 0; i < files.length; i += 1) {
        var name = files[i].name || ('file-' + (single.media.length + 1))
        if (single.media.indexOf(name) < 0) single.media.push(name)
      }
      single.preflightKey = ''
      core.render()
    }
    var input = h('input', {
      type: 'file',
      multiple: true,
      'aria-label': t('hub.pub.media'),
      style: 'display:none',
      onchange: function (event) { addFiles(event.target.files || []); event.target.value = '' }
    })
    var zone = h('div', {
      class: 'notice',
      style: 'cursor:pointer;text-align:center;border-style:dashed',
      onclick: function () { input.click() }
    },
      h('div', null, t('hub.pub.drop')),
      h('div', { class: 'muted' }, t('hub.pub.dropHint')))
    // h() 只识别 onclick/onchange/oninput，拖拽事件需要显式绑定。
    zone.addEventListener('dragover', function (event) { event.preventDefault(); zone.style.borderColor = 'var(--in-accent)' })
    zone.addEventListener('dragleave', function () { zone.style.borderColor = '' })
    zone.addEventListener('drop', function (event) {
      event.preventDefault()
      zone.style.borderColor = ''
      addFiles((event.dataTransfer && event.dataTransfer.files) || [])
    })
    return h('div', null,
      input,
      zone,
      single.media.length ? h('div', { class: 'tags', style: 'margin-top:6px' },
        h('span', { class: 'muted' }, t('hub.pub.files', { n: single.media.length })),
        single.media.map(function (name) {
          return h('span', { class: 'pill' }, name + ' ',
            h('button', {
              class: 'btn small',
              style: 'padding:0 4px;min-height:0',
              'aria-label': t('common.delete'),
              onclick: function (event) {
                event.stopPropagation()
                single.media = single.media.filter(function (item) { return item !== name })
                single.preflightKey = ''
                core.render()
              }
            }, '×'))
        })) : null)
  }

  function preflightBlock (core, st, single, data, platform) {
    var h = core.h
    var t = core.t
    var result = single.preflight
    var limit = titleLimit(data, platform)
    var title = single.title || ''
    var over = Boolean(limit && title.length > limit.title)
    var key = [single.accountId, title, single.body, single.media.join(',')].join('|')
    if (key !== single.preflightKey) {
      single.preflightKey = key
      single.preflight = null
      result = null
    }
    var run = function () {
      if (!single.accountId) { core.toast(t('hub.pub.needAccount'), 'error'); return }
      st.busy = 'preflight'
      core.render()
      core.api('hub/publish/preflight', { accountIds: [single.accountId], title: title, body: single.body, media: single.media })
        .then(function (res) { single.preflight = res || null })
        .catch(function (error) { core.reportError(t('common.error'), error) })
        .then(function () { st.busy = ''; core.render() })
    }
    var verdictTone = function (verdict) { return verdict === '通过' ? 'green' : verdict === '需修正' ? 'red' : 'orange' }
    var checks = result && (result.rows || []).length ? result.rows[0] : null
    var checkLine = function (label, ok) {
      return h('span', { class: 'pill' }, label + ' · ' + (ok ? '✓' : '✕'))
    }
    return h('div', { class: 'panel', style: 'margin-top:12px' },
      h('div', { class: 'toolbar', style: 'margin:0' },
        h('strong', null, t('hub.pub.preflight')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', disabled: st.busy === 'preflight', onclick: run }, st.busy === 'preflight' ? t('common.loading') : t('hub.pub.runPreflight'))),
      !result ? h('div', { class: 'muted', style: 'margin:6px 0' }, t('hub.pub.preflightEmpty')) : h('div', null,
        h('div', { class: 'toolbar', style: 'margin:6px 0' }, core.badge(result.verdict || '—', verdictTone(result.verdict))),
        checks ? h('div', { class: 'tags' },
          checkLine(t('hub.pub.check.account'), checks.accountOk),
          checkLine(t('hub.pub.check.media'), checks.mediaOk),
          checkLine(t('hub.pub.check.copy'), checks.copyOk),
          checkLine(t('hub.pub.check.visibility'), checks.visibilityOk)) : null,
        checks && checks.note ? h('div', { class: 'muted', style: 'margin-top:6px' }, checks.note) : null),
      h('div', { class: 'muted', style: 'margin-top:8px' },
        single.scheduledAt
          ? t('hub.pub.schedule.at', { time: single.scheduledAt.replace('T', ' '), tz: timezone() })
          : (single.mode === 'DIRECT' ? t('hub.pub.schedule.soon') : t('hub.pub.schedule.after', { n: 0 }))),
      over ? h('div', { class: 'notice warn', style: 'margin-top:8px' }, t('hub.pub.charCount', { n: title.length, max: limit.title })) : null)
  }

  function contentPreview (core, single, platform) {
    var h = core.h
    var t = core.t
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar', style: 'margin:0' },
        h('strong', null, t('hub.pub.preview')),
        core.badge(t('hub.pub.previewHint'), 'orange')),
      h('div', { class: 'excerpt', style: 'margin-top:8px' },
        h('div', { class: 'cell-strong' }, single.title || '（无标题）'),
        h('div', { class: 'muted', style: 'margin:6px 0' }, platformLabel(platform) + ' · ' + (single.type === 'video' ? t('hub.pub.type.video') : t('hub.pub.type.image')) + (single.cover ? ' · 封面 ' + single.cover : '')),
        single.media.length ? h('div', { class: 'tags' }, single.media.map(function (name) { return h('span', { class: 'pill' }, name) })) : h('div', { class: 'muted' }, '（未选素材）'),
        h('div', { style: 'white-space:pre-wrap;margin-top:8px' }, single.body || '（正文为空）'),
        single.topics ? h('div', { class: 'muted', style: 'margin-top:6px' }, single.topics.split(/\s+/).filter(Boolean).map(function (tag) { return '#' + tag.replace(/^#/, '') }).join(' ')) : null))
  }

  function submitSingle (core, st, single, mode) {
    var t = core.t
    core.confirmDialog(t('hub.pub.confirmTitle'), t('hub.pub.confirmBody', {
      n: 1,
      title: single.title || '（无标题）',
      accounts: platformLabel((single.account || {}).platform)
    })).then(function (ok) {
      if (!ok) return
      st.busy = 'submit'
      core.render()
      core.api('hub/publish', {
        accountIds: [single.accountId],
        title: single.title,
        body: single.body,
        topics: single.topics.split(/[\s,，]+/).filter(Boolean),
        media: single.media,
        cover: single.cover,
        mode: mode,
        staggerMinutes: 0,
        scheduledAt: single.scheduledAt
      }).then(function () {
        core.toast(mode === 'LOCAL_DRAFT' ? t('hub.pub.savedDraft') : t('hub.pub.submitted'), 'ok')
        st.key = ''
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        st.busy = ''
        core.render()
      })
    })
  }

  function singleView (core, st, data, platform) {
    var h = core.h
    var t = core.t
    var single = st.single
    var options = accountOptions(data)
    if (!options.length) return h('div', { class: 'notice warn' }, t('hub.pub.accNone'))
    if (!single.accountId) single.accountId = options[0].value
    var account = accountById(data, single.accountId)
    single.account = account
    var limit = titleLimit(data, account ? account.platform : platform)
    var field = function (label, child) {
      return h('div', { class: 'field', style: 'margin-bottom:10px' },
        h('label', { class: 'muted', style: 'display:block;margin-bottom:4px' }, label), child)
    }
    var ai = single.ai || (single.ai = { open: false, prompt: '', mode: 'image-text', count: 1, plans: null, skipped: 0, busy: false, error: '' })
    var planToEditor = function (plan) {
      single.title = plan.title || ''
      single.body = plan.description || ''
      single.topics = (plan.topics || []).map(function (topic) { return '#' + topic }).join(' ')
      single.compliance = null
      ai.plans = null
      core.render()
    }
    var aiPanel = ai.open ? h('div', { class: 'panel', style: 'margin-bottom:10px' },
      h('div', { class: 'toolbar' }, h('strong', null, t('hub.pub.ai.generate')), h('div', { class: 'spacer' }),
        (function () {
          var aiModel = core.inlineModelSelect()
          if (aiModel && typeof aiModel.setAttribute === 'function') aiModel.setAttribute('aria-label', t('hub.pub.ai.generate'))
          return aiModel
        })(),
        h('button', { class: 'btn small', onclick: function () { ai.open = false; core.render() } }, t('common.close'))),
      h('div', { class: 'muted' }, '描述你的需求，模型按目标平台字数上限生成标题、正文与话题；只生成草稿，不会自动发布。'),
      h('textarea', { rows: 3, 'aria-label': t('hub.pub.ai.prompt'), style: 'width:100%;margin-top:6px', placeholder: '例如：为新品寿司拼盘做一个宣传图文', oninput: function (event) { ai.prompt = event.target.value } }, ai.prompt),
      h('div', { class: 'toolbar', style: 'margin-top:8px;flex-wrap:wrap' },
        (function () {
          var aiModeSelect = core.singleSelect([{ value: 'image-text', label: '图文' }, { value: 'video', label: '视频' }], ai.mode, function (value) { ai.mode = value })
          aiModeSelect.setAttribute('aria-label', t('hub.pub.type'))
          return aiModeSelect
        })(),
        h('label', null, '条数 ',
          h('input', { type: 'number', min: 1, max: 5, value: ai.count, 'aria-label': t('hub.pub.ai.count'), style: 'width:70px', oninput: function (event) { ai.count = Number(event.target.value) || 1 } })),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', disabled: ai.busy, onclick: function () {
          if (!core.S.aiModel) { core.toast('请先选择模型', 'error'); return }
          ai.busy = true
          ai.error = ''
          core.render()
          core.api('hub/ai-draft/plan', {
            mode: ai.mode, prompt: ai.prompt, count: ai.count, model: core.S.aiModel,
            platforms: [account ? account.platform : platform].filter(Boolean)
          }).then(function (result) { ai.plans = result.plans || []; ai.skipped = result.skipped || 0 })
            .catch(function (error) { ai.error = error && error.message ? error.message : String(error) })
            .then(function () { ai.busy = false; core.render() })
        } }, ai.busy ? t('common.loading') : '生成')),
      ai.error ? h('div', { class: 'notice error', style: 'margin-top:8px' }, ai.error) : null,
      ai.plans && ai.plans.length
        ? h('div', { style: 'margin-top:8px' },
          h('div', { class: 'toolbar' },
            h('span', { class: 'muted' }, '生成 ' + ai.plans.length + ' 条' + (ai.skipped ? '，跳过 ' + ai.skipped + ' 条无效项' : '')),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () {
              core.api('hub/ai-draft/save', { plans: ai.plans }).then(function (result) {
                core.toast('已保存 ' + result.ids.length + ' 条草稿', 'ok')
                ai.plans = null
                st.key = ''
                core.render()
              }).catch(function (error) { core.reportError(t('common.error'), error) })
            } }, '全部保存为草稿')),
          ai.plans.map(function (plan, index) {
            return h('div', { class: 'notice', style: 'margin-top:6px' },
              h('div', { class: 'toolbar' }, h('strong', null, plan.title || '(无标题)'), h('div', { class: 'spacer' }),
                h('button', { class: 'btn small primary', onclick: function () { planToEditor(plan) } }, '填入编辑器')),
              h('div', { class: 'muted' }, plan.description || ''),
              (plan.topics || []).length ? h('div', { class: 'muted' }, plan.topics.map(function (topic) { return '#' + topic }).join(' ')) : null,
              plan.videoPrompt ? h('div', { class: 'muted' }, '视频提示词：' + plan.videoPrompt) : null,
              (plan.shotList || []).length ? h('div', { class: 'muted' }, '分镜：' + plan.shotList.join(' / ')) : null)
          }))
        : null) : null
    var editor = h('div', { class: 'panel' },
      h('div', { class: 'toolbar', style: 'margin-bottom:10px' },
        h('button', { class: 'btn small', onclick: function () { ai.open = !ai.open; core.render() } }, ai.open ? '收起 AI 生成' : 'AI 生成草稿')),
      aiPanel,
      field(t('hub.pub.acc'), (function () {
        var accSelect = core.singleSelect(options, single.accountId, function (value) {
          single.accountId = Number(value)
          single.preflight = null
          core.render()
        })
        accSelect.setAttribute('aria-label', t('hub.pub.acc'))
        return accSelect
      })()),
      field(t('hub.pub.type'), h('div', { class: 'toolbar', style: 'margin:0' },
        ['image', 'video'].map(function (key) {
          return h('button', {
            class: 'tab' + (single.type === key ? ' active' : ''),
            onclick: function () { single.type = key; single.preflight = null; core.render() }
          }, t('hub.pub.type.' + key))
        }))),
      field(t('hub.pub.media'), dropZone(core, st, single)),
      field(t('hub.pub.cover'), h('input', {
        type: 'text',
        'aria-label': t('hub.pub.cover'),
        placeholder: 'cover.jpg',
        value: single.cover,
        oninput: function (event) { single.cover = event.target.value }
      })),
      field(t('hub.pub.titleField') + (limit ? ' · ' + t('hub.pub.charCount', { n: (single.title || '').length, max: limit.title }) : ' · ' + t('hub.pub.noLimit')), h('input', {
        type: 'text',
        'aria-label': t('hub.pub.titleField'),
        value: single.title,
        oninput: function (event) { single.title = event.target.value; single.compliance = null }
      })),
      limit && (single.title || '').length > limit.title ? h('div', { class: 'muted', style: 'color:var(--in-danger)' }, limit.note) : null,
      field(t('hub.pub.body'), h('textarea', {
        rows: 5,
        'aria-label': t('hub.pub.body'),
        value: single.body,
        style: 'width:100%',
        oninput: function (event) { single.body = event.target.value; single.compliance = null }
      })),
      field(t('hub.pub.topics'), h('input', {
        type: 'text',
        'aria-label': t('hub.pub.topics'),
        placeholder: '#话题1 #话题2',
        value: single.topics,
        oninput: function (event) { single.topics = event.target.value; single.compliance = null }
      })),
      // 发布前合规自查：标题 + 正文 + 话题一起扫描，结果就地显示（不阻塞保存）。
      h('div', { class: 'toolbar', style: 'margin:2px 0 10px;flex-wrap:wrap' },
        h('button', { class: 'btn small', onclick: function () {
          core.api('hub/compliance/scan', { text: [single.title, single.body, single.topics].filter(Boolean).join('\n') })
            .then(function (result) { single.compliance = result; core.render() })
            .catch(function (error) { core.reportError(t('common.error'), error) })
        } }, '合规检查'),
        single.compliance
          ? h('span', null, core.badge(single.compliance.verdict, single.compliance.verdict === 'PASS' ? 'green' : single.compliance.verdict === 'REVIEW' ? 'orange' : 'red'),
            h('span', { class: 'muted' }, ' 违规 ' + single.compliance.counts.HARD + ' · 风险 ' + single.compliance.counts.SOFT + ' · ' + single.compliance.summary))
          : null),
      single.compliance && single.compliance.matches.length
        ? h('div', { class: 'notice warn', style: 'margin-bottom:10px' },
          h('ul', { style: 'margin:0;padding-left:18px' }, single.compliance.matches.slice(0, 8).map(function (match) {
            return h('li', null, match.word + '（' + match.category + '）：' + match.suggestion)
          })))
        : null,
      field(t('hub.pub.schedule'), h('input', {
        type: 'datetime-local',
        'aria-label': t('hub.pub.schedule'),
        value: single.scheduledAt,
        onchange: function (event) { single.scheduledAt = event.target.value }
      })),
      field(t('hub.pub.mode'), (function () {
        var modeSelect = core.singleSelect([
          { value: 'DIRECT', label: t('hub.pub.mode.direct') },
          { value: 'PLATFORM_DRAFT', label: t('hub.pub.mode.platformDraft') }
        ], single.mode, function (value) { single.mode = value; core.render() })
        modeSelect.setAttribute('aria-label', t('hub.pub.mode'))
        return modeSelect
      })()),
      h('div', { class: 'toolbar', style: 'margin:8px 0 0' },
        h('button', { class: 'btn', disabled: st.busy === 'submit', onclick: function () { submitSingle(core, st, single, 'LOCAL_DRAFT') } }, t('hub.pub.saveLocal')),
        h('div', { class: 'spacer' }),
        h('button', {
          class: 'btn primary',
          disabled: st.busy === 'submit',
          onclick: function () {
            if (!single.accountId) { core.toast(t('hub.pub.needAccount'), 'error'); return }
            if (!(single.title || '').trim()) { core.toast(t('hub.pub.needTitle'), 'error'); return }
            submitSingle(core, st, single, single.mode)
          }
        }, t('hub.pub.toQueue'))))
    return h('div', { style: 'display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:12px;align-items:start' },
      h('div', null, editor, preflightBlock(core, st, single, data, account ? account.platform : platform)),
      contentPreview(core, single, account ? account.platform : platform))
  }

  /* ── 矩阵多号群发 ───────────────────────────────────────── */

  function matrixAccounts (core, st, data) {
    var h = core.h
    var t = core.t
    var matrix = st.matrix
    var accounts = (data && data.accounts) || []
    var ids = Object.keys(matrix.ids).filter(function (id) { return matrix.ids[id] }).map(Number)
    var platforms = {}
    ids.forEach(function (id) {
      var row = accountById(data, id)
      if (row) platforms[row.platform] = true
    })
    var platformCount = Object.keys(platforms).length
    var groups = []
    var seenGroup = {}
    accounts.forEach(function (row) {
      var group = row.group || ''
      if (!group || seenGroup[group]) return
      seenGroup[group] = true
      groups.push(group)
    })
    var toggle = function (id) {
      matrix.ids[id] = !matrix.ids[id]
      core.render()
    }
    var grouped = {}
    accounts.forEach(function (row) { (grouped[row.platform] = grouped[row.platform] || []).push(row) })
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar', style: 'margin:0 0 6px' },
        h('strong', null, t('hub.pub.step1')),
        h('span', { class: 'muted' }, t('hub.pub.selectedSummary', { n: ids.length, m: platformCount }))),
      h('div', { class: 'toolbar' },
        h('button', {
          class: 'btn small',
          onclick: function () {
            accounts.forEach(function (row) {
              if ((row.role || '').indexOf('主') >= 0 || /main|owner|creator/i.test(row.role || '')) matrix.ids[row.id] = true
            })
            core.render()
          }
        }, t('hub.pub.pickMain')),
        (function () {
          var groupSelect = core.singleSelect([{ value: '', label: t('hub.pub.allGroups') }].concat(groups.map(function (group) { return { value: group, label: group } })), matrix.group, function (value) { matrix.group = value; core.render() })
          groupSelect.setAttribute('aria-label', t('hub.pub.allGroups'))
          return groupSelect
        })(),
        h('button', {
          class: 'btn small',
          disabled: !matrix.group,
          onclick: function () {
            accounts.forEach(function (row) { if ((row.group || '') === matrix.group) matrix.ids[row.id] = true })
            core.render()
          }
        }, '+ ' + t('hub.pub.pickGroup')),
        h('button', { class: 'btn small', onclick: function () { matrix.ids = {}; core.render() } }, t('hub.pub.clearSel'))),
      Object.keys(grouped).map(function (platform) {
        return h('div', { style: 'margin-top:8px' },
          h('div', { class: 'muted' }, platformLabel(platform) + ' · ' + grouped[platform].length),
          h('div', { class: 'tags', style: 'margin-top:4px' }, grouped[platform].map(function (row) {
            var on = Boolean(matrix.ids[row.id])
            return h('button', {
              class: 'pill' + (on ? ' active' : ''),
              style: on ? 'outline:2px solid var(--in-accent)' : '',
              onclick: function () { toggle(row.id) }
            }, (on ? '✓ ' : '') + row.name + (row.status === 'ACTIVE' ? '' : ' · ' + row.status))
          })))
      }))
  }

  function matrixCopyBlock (core, st, data) {
    var h = core.h
    var t = core.t
    var matrix = st.matrix
    var ids = Object.keys(matrix.ids).filter(function (id) { return matrix.ids[id] }).map(Number)
    var platforms = []
    ids.forEach(function (id) {
      var row = accountById(data, id)
      if (row && platforms.indexOf(row.platform) < 0) platforms.push(row.platform)
    })
    if (!platforms.length) return h('div', { class: 'notice' }, t('hub.pub.matrixEmpty'))
    var current = matrix.copyPlatform && platforms.indexOf(matrix.copyPlatform) >= 0 ? matrix.copyPlatform : platforms[0]
    matrix.copyPlatform = current
    var copy = matrix.copy[current] || { title: '', body: '' }
    matrix.copy[current] = copy
    var useShared = matrix.copyMode === 'follow'
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar', style: 'margin:0 0 6px' }, h('strong', null, t('hub.pub.perCopy'))),
      h('div', { class: 'tabs' }, platforms.map(function (platform) {
        return h('button', { class: 'tab' + (current === platform ? ' active' : ''), onclick: function () { matrix.copyPlatform = platform; core.render() } }, platformLabel(platform))
      })),
      h('div', { class: 'toolbar' },
        h('button', { class: 'tab' + (useShared ? ' active' : ''), onclick: function () { matrix.copyMode = 'follow'; core.render() } }, t('hub.pub.followCopy')),
        h('button', { class: 'tab' + (!useShared ? ' active' : ''), onclick: function () { matrix.copyMode = 'independent'; core.render() } }, t('hub.pub.independentCopy'))),
      h('div', { class: 'field', style: 'margin-top:8px' },
        h('label', { class: 'muted' }, t('hub.pub.titleField')),
        h('input', {
          type: 'text',
          'aria-label': t('hub.pub.titleField'),
          value: useShared ? matrix.title : copy.title,
          oninput: function (event) {
            if (useShared) matrix.title = event.target.value
            else copy.title = event.target.value
          }
        })),
      h('div', { class: 'field', style: 'margin-top:8px' },
        h('label', { class: 'muted' }, t('hub.pub.body')),
        h('textarea', {
          rows: 4,
          'aria-label': t('hub.pub.body'),
          style: 'width:100%',
          value: useShared ? matrix.body : copy.body,
          oninput: function (event) {
            if (useShared) matrix.body = event.target.value
            else copy.body = event.target.value
          }
        })),
      useShared ? h('div', { class: 'field', style: 'margin-top:8px' },
        h('label', { class: 'muted' }, t('hub.pub.topics')),
        h('input', { type: 'text', 'aria-label': t('hub.pub.topics'), value: matrix.topics, oninput: function (event) { matrix.topics = event.target.value } })) : null)
  }

  function submitMatrix (core, st, data) {
    var t = core.t
    var matrix = st.matrix
    var ids = Object.keys(matrix.ids).filter(function (id) { return matrix.ids[id] }).map(Number)
    if (!ids.length) { core.toast(t('hub.pub.matrixEmpty'), 'error'); return }
    if (!(matrix.title || '').trim()) { core.toast(t('hub.pub.needTitle'), 'error'); return }
    var names = ids.map(function (id) { var row = accountById(data, id); return row ? row.name : '#' + id })
    core.confirmDialog(t('hub.pub.confirmTitle'), t('hub.pub.confirmBody', { n: ids.length, title: matrix.title, accounts: names.slice(0, 5).join('、') + (names.length > 5 ? '…' : '') })).then(function (ok) {
      if (!ok) return
      st.busy = 'matrix'
      core.render()
      // 独立文案时按平台分批提交，每个平台用自己那份标题与正文。
      var batches = [{ ids: ids, title: matrix.title, body: matrix.body }]
      if (matrix.copyMode === 'independent') {
        batches = []
        ids.forEach(function (id) {
          var row = accountById(data, id)
          var platform = row ? row.platform : ''
          var hit = batches.filter(function (batch) { return batch.platform === platform })[0]
          if (!hit) {
            var copy = matrix.copy[platform] || { title: matrix.title, body: matrix.body }
            hit = { platform: platform, ids: [], title: copy.title || matrix.title, body: copy.body || matrix.body }
            batches.push(hit)
          }
          hit.ids.push(id)
        })
      }
      var chain = Promise.resolve()
      batches.forEach(function (batch) {
        chain = chain.then(function () {
          return core.api('hub/publish', {
            accountIds: batch.ids,
            title: batch.title,
            body: batch.body,
            topics: matrix.topics.split(/[\s,，]+/).filter(Boolean),
            media: [],
            cover: '',
            mode: matrix.send === 'queue' ? 'DIRECT' : matrix.send === 'platform' ? 'PLATFORM_DRAFT' : 'LOCAL_DRAFT',
            staggerMinutes: Number(matrix.stagger) || 0,
            scheduledAt: matrix.scheduledAt
          })
        })
      })
      chain.then(function () {
        core.toast(t('hub.pub.submitted'), 'ok')
        st.key = ''
        st.tab = 'records'
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        st.busy = ''
        core.render()
      })
    })
  }

  function matrixView (core, st, data, platform) {
    var h = core.h
    var t = core.t
    var matrix = st.matrix
    return h('div', null,
      h('div', { class: 'notice' },
        h('strong', null, t('hub.pub.matrixTitle')),
        h('div', { class: 'muted' }, t('hub.pub.matrixHint') + (platform !== 'all' ? ' · ' + t('hub.pub.platformScope', { name: platformLabel(platform) }) : ''))),
      matrixAccounts(core, st, data),
      matrixCopyBlock(core, st, data),
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('span', null, t('hub.pub.carrier')),
          (function () {
            var carrierSelect = core.singleSelect([
              { value: 'image', label: t('hub.pub.type.image') },
              { value: 'video', label: t('hub.pub.type.video') }
            ], matrix.carrier, function (value) { matrix.carrier = value; core.render() })
            carrierSelect.setAttribute('aria-label', t('hub.pub.carrier'))
            return carrierSelect
          })()),
        h('div', { class: 'toolbar' },
          h('span', null, t('hub.pub.sendMode')),
          (function () {
            var sendSelect = core.singleSelect([
              { value: 'local', label: t('hub.pub.send.local') },
              { value: 'platform', label: t('hub.pub.send.platform') },
              { value: 'queue', label: t('hub.pub.send.queue') }
            ], matrix.send, function (value) { matrix.send = value; core.render() })
            sendSelect.setAttribute('aria-label', t('hub.pub.sendMode'))
            return sendSelect
          })()),
        h('div', { class: 'toolbar' },
          h('label', null, t('hub.pub.stagger') + ' ',
            h('input', { type: 'number', min: 0, 'aria-label': t('hub.pub.stagger'), value: matrix.stagger, style: 'width:80px', onchange: function (event) { matrix.stagger = Number(event.target.value) || 0 } })),
          h('label', null, t('hub.pub.reserveAt') + ' ',
            h('input', { type: 'datetime-local', 'aria-label': t('hub.pub.reserveAt'), value: matrix.scheduledAt, onchange: function (event) { matrix.scheduledAt = event.target.value } })),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: st.busy === 'matrix', onclick: function () { submitMatrix(core, st, data) } }, t('hub.pub.matrixSubmit')))))
  }

  /* ── 发布记录 ───────────────────────────────────────────── */

  function recordRow (core, st, row, reload) {
    var h = core.h
    var t = core.t
    var checked = Boolean(st.selected[row.id])
    var account = row.account || (row.accountIds || []).join(', ') || '—'
    return h('tr', null,
      h('td', null, h('label', { class: 'check' },
        h('input', { type: 'checkbox', 'aria-label': t('hub.pub.col.title') + ' ' + (row.title || ('#' + row.id)), checked: checked, onchange: function (event) { st.selected[row.id] = event.target.checked; core.render() } }),
        h('div', null,
          h('div', { class: 'cell-strong' }, row.title || ('#' + row.id)),
          h('div', { class: 'muted' }, (row.tags || []).map(function (tag) { return '#' + tag }).join(' ') || '—')))),
      h('td', null, account),
      h('td', null, h('div', null, row.type === 'video' ? '视频' : '图文'), h('div', { class: 'muted' }, (row.media || []).length ? row.media.join(', ') : '—')),
      h('td', null, row.source || (row.mode === 'LOCAL_DRAFT' ? t('hub.pub.source.local') : t('hub.pub.source.manual'))),
      h('td', null, when(row.scheduledAt)),
      h('td', null, core.badge(statusLabel(t, row.status), statusTone(row.status))),
      h('td', { class: 'actions-cell' }, h('div', { class: 'toolbar', style: 'margin:0' },
        row.status === 'DRAFT' || row.status === 'FAILED' ? h('button', { class: 'btn small', onclick: function () { queueRecords(core, st, [row.id], reload) } }, t('hub.pub.action.queue')) : null,
        h('button', { class: 'btn small danger', onclick: function () { deleteRecords(core, st, [row.id], reload) } }, t('hub.pub.action.delete')))))
  }

  function queueRecords (core, st, ids, reload) {
    var t = core.t
    if (!ids.length) return
    core.confirmDialog(t('hub.pub.action.queue'), t('hub.pub.records.queueConfirm', { n: ids.length })).then(function (ok) {
      if (!ok) return
      core.api('hub/publish/queue', { ids: ids }).then(function (res) {
        core.toast(t('common.updated') + ' · ' + ((res && res.queued) || ids.length), 'ok')
        st.selected = {}
        reload()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    })
  }

  function deleteRecords (core, st, ids, reload) {
    var t = core.t
    if (!ids.length) return
    core.confirmDialog(t('common.delete'), t('hub.pub.records.deleteConfirm', { n: ids.length })).then(function (ok) {
      if (!ok) return
      core.api('hub/publish/delete', { ids: ids }).then(function () {
        core.toast(t('common.deleted'), 'ok')
        st.selected = {}
        reload()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    })
  }

  function recordsView (core, st, data, reload) {
    var h = core.h
    var t = core.t
    var f = st.filter
    var rows = (data && data.records) || []
    var drafts = (data && data.drafts) || []
    var ids = selectedIds(st)
    var clean = function () {
      core.confirmDialog(t('hub.pub.records.clean'), t('hub.pub.records.cleanConfirm')).then(function (ok) {
        if (!ok) return
        // 后端只有队列清理：这里清理已完成 / 已取消 / 失败的发布记录，逐条走删除接口。
        var targets = rows.filter(function (row) { return row.status !== 'DRAFT' && row.status !== 'QUEUED' && row.status !== 'RUNNING' }).map(function (row) { return row.id })
        if (!targets.length) { core.toast(t('common.none'), 'warn'); return }
        core.api('hub/publish/delete', { ids: targets }).then(function () {
          core.toast(t('common.deleted'), 'ok')
          st.selected = {}
          reload()
        }).catch(function (error) { core.reportError(t('common.error'), error) })
      })
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('hub.pub.records.title')),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('hub.pub.records.search'),
          'aria-label': t('hub.pub.records.search'),
          value: f.keyword,
          style: 'min-width:200px',
          onchange: function (event) { f.keyword = event.target.value; st.key = ''; core.render() }
        }),
        (function () {
          var platformFilter = core.singleSelect([{ value: '', label: t('hub.pub.filter.allPlatform') }].concat(hub.PLATFORMS.map(function (item) { return { value: item.key, label: item.label } })), f.platform, function (value) { f.platform = value; st.key = ''; core.render() })
          platformFilter.setAttribute('aria-label', t('hub.pub.filter.allPlatform'))
          return platformFilter
        })(),
        recordStatusFilter(t, f.status, function (value) { f.status = value; st.key = ''; core.render() }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: clean }, t('hub.pub.records.clean'))),
      ids.length ? h('div', { class: 'toolbar notice', style: 'align-items:center' },
        h('span', null, t('hub.pub.records.batch', { n: ids.length })),
        h('button', { class: 'btn small primary', onclick: function () { queueRecords(core, st, ids, reload) } }, t('hub.pub.records.batchQueue')),
        h('button', { class: 'btn small danger', onclick: function () { deleteRecords(core, st, ids, reload) } }, t('hub.pub.records.batchDelete')),
        h('button', { class: 'btn small', onclick: function () { st.selected = {}; core.render() } }, t('hub.pub.records.clearSel'))) : null,
      h('div', { class: 'muted', style: 'margin-bottom:6px' }, t('hub.pub.status.draft') + ' ' + drafts.length + ' · ' + t('hub.pub.col.status') + ' ' + rows.length),
      rows.length ? h('div', { class: 'table-wrap' },
        h('table', { class: 'tbl' },
          h('thead', null, h('tr', null, [t('hub.pub.col.title'), t('hub.pub.col.account'), t('hub.pub.col.type'), t('hub.pub.col.source'), t('hub.pub.col.plan'), t('hub.pub.col.status'), t('hub.pub.col.actions')].map(function (label) { return h('th', null, label) }))),
          h('tbody', null, rows.map(function (row) { return recordRow(core, st, row, reload) }))))
        : h('div', { class: 'empty' }, t('hub.pub.records.empty')))
  }

  /* ── 发布记录工作台（'publish-records' 独立导航视图） ─────── */

  text({
    'records.all': L('全部', 'All'),
    'records.refresh': L('刷新', 'Refresh'),
    'records.noMatch': L('没有符合筛选条件的发布记录。', 'No record matches the filters.'),
    'records.count': L('共 {n} 条 · 当前显示 {m} 条', '{n} records · {m} shown'),
    'records.selectAll': L('全选当前结果', 'Select all shown'),
    'records.accounts': L('发布账号', 'Accounts'),
    'records.mode': L('模式', 'Mode'),
    'records.createdAt': L('创建时间', 'Created at'),
    'records.resultUrl': L('结果链接', 'Result link'),
    'records.error': L('失败原因', 'Failure reason'),
    'records.cover': L('封面', 'Cover'),
    'records.body': L('正文', 'Body'),
    'records.topics': L('话题', 'Topics'),
    'records.media': L('媒体', 'Media'),
    'records.platform': L('平台', 'Platform'),
    'records.scheduledAt': L('计划时间', 'Scheduled time'),
    'records.cleanConfirmAll': L('清理全部已结束的发布记录（已完成 / 失败 / 已取消 / 待确认）？草稿、排队中与执行中的记录会保留，此操作不可恢复。', 'Remove every finished record (done, failed, cancelled, unconfirmed)? Drafts, queued and running records are kept. This cannot be undone.'),
    'records.cleanDone': L('已清理 {n} 条记录', 'Cleaned {n} records'),
    'records.busy': L('正在执行…', 'Working…'),
    'action.now': L('立即入队发布', 'Queue to publish now'),
    'action.cancel': L('取消', 'Cancel'),
    'action.retry': L('重试', 'Retry'),
    'action.retryConfirm': L('重试失败记录 #{id}？会先取消当前记录，再重新入队。', 'Retry failed record #{id}? It is cancelled, then queued again.'),
    'action.retryDone': L('已重新入队', 'Queued again'),
    'action.retryReason': L('重试失败：{message}', 'Retry failed: {message}'),
    'action.nowConfirm': L('将「{title}」立即加入发布队列？会跳过计划时间，发送仍由内置浏览器在本插件内执行并需你确认。', 'Queue "{title}" for publishing now? It skips the schedule; the built-in browser still executes the send inside this plugin and asks for your confirmation.'),
    'action.cancelConfirm': L('取消「{title}」的发布任务？', 'Cancel the publish task "{title}"?'),
    'recordMode.direct': L('直接发布', 'Publish directly'),
    'recordMode.platformDraft': L('平台草稿箱', 'Platform drafts'),
    'recordMode.local': L('本地草稿', 'Local draft')
  })

  var RECORD_STATUS_ORDER = ['DRAFT', 'QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED', 'UNKNOWN']

  function recordAccountNames (data, row) {
    var ids = row.accountIds || []
    if (!ids.length) return '—'
    return ids.map(function (id) {
      var account = accountById(data, id)
      return account ? account.name : '#' + id
    }).join('、')
  }

  function recordModeLabel (t, mode) {
    if (mode === 'DIRECT') return t('hub.pub.recordMode.direct')
    if (mode === 'PLATFORM_DRAFT') return t('hub.pub.recordMode.platformDraft')
    if (mode === 'LOCAL_DRAFT') return t('hub.pub.recordMode.local')
    return mode || '—'
  }

  function filterRecords (rows, f) {
    var keyword = (f.keyword || '').trim().toLowerCase()
    return rows.filter(function (row) {
      if (f.status && row.status !== f.status) return false
      if (f.platform && row.platform !== f.platform) return false
      if (keyword) {
        var haystack = [row.title, row.body, (row.topics || []).join(' '), (row.media || []).join(' '), row.platform].join(' ').toLowerCase()
        if (haystack.indexOf(keyword) < 0) return false
      }
      return true
    })
  }

  /** 详情弹层：显示记录的全部字段（只读）。 */
  function openRecordDetail (core, data, row) {
    var h = core.h
    var t = core.t
    var modal = null
    var close = function () { if (modal) modal.close() }
    var field = function (label, value, wrap) {
      var empty = value === null || value === undefined || value === ''
      return h('div', { class: 'field' + (wrap ? ' full' : '') },
        h('label', { class: 'muted' }, label),
        wrap
          ? h('div', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:200px;overflow:auto' }, empty ? '—' : value)
          : h('div', null, empty ? '—' : value))
    }
    var result = row.resultUrl
      ? h('a', { href: core.safeHref(row.resultUrl), target: '_blank', rel: 'noopener' }, row.resultUrl)
      : '—'
    var content = h('div', null,
      h('div', { class: 'toolbar' },
        h('strong', null, t('hub.pub.detailTitle') + ' #' + row.id),
        core.badge(statusLabel(t, row.status), statusTone(row.status)),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: close }, t('common.close'))),
      h('div', { class: 'form-grid' },
        field(t('hub.pub.titleField'), row.title),
        field(t('hub.pub.records.platform'), platformLabel(row.platform)),
        field(t('hub.pub.records.accounts'), recordAccountNames(data, row)),
        field(t('hub.pub.records.mode'), recordModeLabel(t, row.mode)),
        field(t('hub.pub.records.scheduledAt'), when(row.scheduledAt)),
        field(t('hub.pub.records.createdAt'), when(row.createdAt)),
        field(t('hub.pub.records.cover'), row.cover),
        field(t('hub.pub.records.topics'), (row.topics || []).map(function (tag) { return '#' + String(tag).replace(/^#/, '') }).join(' ')),
        field(t('hub.pub.records.media'), (row.media || []).join('、')),
        field(t('hub.pub.records.body'), row.body, true),
        row.error ? field(t('hub.pub.records.error'), row.error, true) : null,
        field(t('hub.pub.records.resultUrl'), result, true)))
    modal = core.openModal({ content: content, width: 'min(620px,94vw)', style: 'max-height:86vh;overflow:auto' })
  }

  /** 再发布：以已发布记录为来源生成新草稿（可改标题、换账号、换平台），可选立即入队。 */
  function repackRecord (core, st, data, row, reload) {
    var t = core.t
    var accounts = (data && data.accounts) || []
    var platforms = []
    accounts.forEach(function (item) { if (platforms.indexOf(item.platform) === -1) platforms.push(item.platform) })
    if (row.platform && platforms.indexOf(row.platform) === -1) platforms.push(row.platform)
    core.openForm({
      title: t('hub.pub.repack.title'),
      submitText: t('hub.pub.repack'),
      fields: [
        { name: 'title', label: t('hub.pub.titleField'), value: row.title || '' },
        { name: 'platform', label: t('hub.pub.records.platform'), type: 'select', options: platforms.map(function (key) { return { value: key, label: platformLabel(key) } }), value: row.platform || '' },
        { name: 'accountIds', label: t('hub.pub.records.accounts'), type: 'multiselect', options: accounts.map(function (item) { return { value: item.id, label: item.name + ' · ' + platformLabel(item.platform) } }), value: (row.accountIds || []).map(String) }
      ],
      onSubmit: function (values) {
        return core.api('hub/repack/from-publish', {
          sourceId: row.id,
          title: values.title || '',
          platform: values.platform || '',
          accountIds: (values.accountIds || []).map(Number)
        }).then(function (result) {
          core.toast(t('hub.pub.repack.done', { id: result.id }), 'ok')
          reload()
          return core.confirmDialog(t('hub.pub.repack'), t('hub.pub.repack.requeueConfirm', { id: result.id })).then(function (ok) {
            if (!ok) return
            return core.api('hub/repack/requeue', { id: result.id }).then(function () {
              core.toast(t('hub.pub.repack.queued'), 'ok')
              reload()
            })
          })
        }).catch(function (error) { core.reportError(t('common.error'), error) })
      }
    })
  }

  /** 重试失败记录：先取消旧记录，再重新入队；任一步失败都提示原因。 */
  function retryRecord (core, st, row, reload) {
    var t = core.t
    core.confirmDialog(t('hub.pub.action.retry'), t('hub.pub.action.retryConfirm', { id: row.id })).then(function (ok) {
      if (!ok) return
      st.busy = 'records'
      core.render()
      core.api('hub/publish/cancel', { id: row.id }).then(function () {
        return core.api('hub/publish/queue', { ids: [row.id] })
      }).then(function () {
        core.toast(t('hub.pub.action.retryDone'), 'ok')
        reload()
      }).catch(function (error) {
        core.reportError(t('hub.pub.action.retryReason', { message: error && error.message ? error.message : String(error) }), error)
      }).then(function () {
        st.busy = ''
        core.render()
      })
    })
  }

  function publishNowRecord (core, st, row, reload) {
    var t = core.t
    core.confirmDialog(t('hub.pub.action.now'), t('hub.pub.action.nowConfirm', { title: row.title || ('#' + row.id) })).then(function (ok) {
      if (!ok) return
      st.busy = 'records'
      core.render()
      core.api('hub/publish/now', { id: row.id }).then(function () {
        core.toast(t('hub.pub.submitted'), 'ok')
        reload()
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        st.busy = ''
        core.render()
      })
    })
  }

  function cancelRecord (core, st, row, reload) {
    var t = core.t
    core.confirmDialog(t('hub.pub.action.cancel'), t('hub.pub.action.cancelConfirm', { title: row.title || ('#' + row.id) })).then(function (ok) {
      if (!ok) return
      st.busy = 'records'
      core.render()
      core.api('hub/publish/cancel', { id: row.id }).then(function () {
        core.toast(t('common.updated'), 'ok')
        reload()
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        st.busy = ''
        core.render()
      })
    })
  }

  function cleanRecords (core, st, reload) {
    var t = core.t
    core.confirmDialog(t('hub.pub.records.clean'), t('hub.pub.records.cleanConfirmAll')).then(function (ok) {
      if (!ok) return
      st.busy = 'records'
      core.render()
      core.api('hub/publish/clean').then(function (res) {
        core.toast(t('hub.pub.records.cleanDone', { n: (res && res.cleaned) || 0 }), 'ok')
        st.selected = {}
        reload()
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        st.busy = ''
        core.render()
      })
    })
  }

  function recordsWorkbench (core, st, data, reload) {
    var h = core.h
    var t = core.t
    var f = st.filter
    var rows = (data && data.records) || []
    var filtered = filterRecords(rows, f)
    var ids = selectedIds(st)
    var shownIds = filtered.map(function (row) { return row.id })
    var allChecked = shownIds.length > 0 && shownIds.every(function (id) { return st.selected[id] })
    var busy = st.busy === 'records'
    var chip = function (value, label) {
      var count = value
        ? rows.filter(function (row) { return row.status === value }).length
        : rows.length
      return h('button', {
        class: 'pill' + (f.status === value ? ' active' : ''),
        style: f.status === value ? 'outline:2px solid var(--in-accent)' : '',
        onclick: function () { f.status = value; core.render() }
      }, label + ' · ' + count)
    }
    var actionBtn = function (label, handler, danger) {
      return h('button', { class: 'btn small' + (danger ? ' danger' : ''), disabled: busy, onclick: handler }, label)
    }
    var rowActions = function (row) {
      var buttons = [actionBtn(t('hub.pub.action.detail'), function () { openRecordDetail(core, data, row) })]
      if (row.status !== 'DONE' && row.status !== 'RUNNING') {
        buttons.push(actionBtn(t('hub.pub.action.now'), function () { publishNowRecord(core, st, row, reload) }))
      }
      if (row.status === 'QUEUED' || row.status === 'RUNNING') {
        buttons.push(actionBtn(t('hub.pub.action.cancel'), function () { cancelRecord(core, st, row, reload) }))
      }
      if (row.status === 'DONE') {
        buttons.push(actionBtn(t('hub.pub.action.repack'), function () { repackRecord(core, st, data, row, reload) }))
      }
      if (row.status === 'FAILED') {
        buttons.push(actionBtn(t('hub.pub.action.retry'), function () { retryRecord(core, st, row, reload) }))
      }
      buttons.push(actionBtn(t('hub.pub.action.delete'), function () { deleteRecords(core, st, [row.id], reload) }, true))
      return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' }, buttons)
    }
    var table = rows.length
      ? (filtered.length
        ? h('div', { class: 'table-wrap' },
          h('table', { class: 'tbl' },
            h('thead', null, h('tr', null,
              h('th', null, h('label', { class: 'check' },
                h('input', {
                  type: 'checkbox',
                  'aria-label': t('hub.pub.records.selectAll'),
                  checked: allChecked,
                  onchange: function (event) {
                    var on = event.target.checked
                    shownIds.forEach(function (id) { if (on) st.selected[id] = true; else delete st.selected[id] })
                    core.render()
                  }
                }),
                t('hub.pub.records.selectAll'))),
              h('th', null, t('hub.pub.col.title')),
              h('th', null, t('hub.pub.col.account')),
              h('th', null, t('hub.pub.col.type')),
              h('th', null, t('hub.pub.col.plan')),
              h('th', null, t('hub.pub.col.status')),
              h('th', null, t('hub.pub.col.actions')))),
            h('tbody', null, filtered.map(function (row) {
              return h('tr', null,
                h('td', null, h('label', { class: 'check' },
                  h('input', {
                    type: 'checkbox',
                    'aria-label': t('hub.pub.col.title') + ' #' + row.id,
                    checked: Boolean(st.selected[row.id]),
                    onchange: function (event) {
                      if (event.target.checked) st.selected[row.id] = true
                      else delete st.selected[row.id]
                      core.render()
                    }
                  }),
                  h('span', { class: 'muted' }, '#' + row.id))),
                h('td', null,
                  h('div', { class: 'cell-strong' }, row.title || ('#' + row.id)),
                  (row.topics || []).length ? h('div', { class: 'muted' }, row.topics.map(function (tag) { return '#' + String(tag).replace(/^#/, '') }).join(' ')) : null,
                  row.error ? h('div', { class: 'muted', style: 'color:var(--in-danger)' }, row.error) : null),
                h('td', null,
                  h('div', null, platformLabel(row.platform)),
                  h('div', { class: 'muted' }, recordAccountNames(data, row))),
                h('td', null,
                  h('div', null, recordModeLabel(t, row.mode)),
                  h('div', { class: 'muted' }, (row.media || []).length ? (row.media || []).length + ' · ' + row.media.join(', ') : '—')),
                h('td', null, when(row.scheduledAt)),
                h('td', null, core.badge(statusLabel(t, row.status), statusTone(row.status))),
                h('td', { class: 'actions-cell' }, rowActions(row)))
            }))))
        : h('div', { class: 'empty' }, t('hub.pub.records.noMatch')))
      : h('div', { class: 'empty' }, t('hub.pub.records.empty'))
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar', style: 'margin:0 0 6px' },
        h('h3', { style: 'margin:0' }, t('hub.pub.records.title')),
        h('div', { class: 'spacer' }),
        busy ? h('span', { class: 'muted' }, t('hub.pub.records.busy')) : null,
        h('button', { class: 'btn small', disabled: busy, onclick: reload }, t('hub.pub.records.refresh')),
        h('button', { class: 'btn small danger', disabled: busy, onclick: function () { cleanRecords(core, st, reload) } }, t('hub.pub.records.clean'))),
      h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        [chip('', t('hub.pub.records.all'))].concat(RECORD_STATUS_ORDER.map(function (status) {
          return chip(status, statusLabel(t, status))
        }))),
      h('div', { class: 'toolbar', style: 'margin-top:6px' },
        h('input', {
          type: 'search',
          placeholder: t('hub.pub.records.search'),
          'aria-label': t('hub.pub.records.search'),
          value: f.keyword,
          style: 'min-width:200px',
          onchange: function (event) { f.keyword = event.target.value; core.render() }
        }),
        (function () {
          var platformFilter = core.singleSelect([{ value: '', label: t('hub.pub.filter.allPlatform') }].concat(hub.PLATFORMS.map(function (item) { return { value: item.key, label: item.label } })), f.platform, function (value) { f.platform = value; core.render() })
          platformFilter.setAttribute('aria-label', t('hub.pub.filter.allPlatform'))
          return platformFilter
        })(),
        h('span', { class: 'muted' }, t('hub.pub.records.count', { n: rows.length, m: filtered.length }))),
      ids.length ? h('div', { class: 'toolbar notice', style: 'align-items:center;margin-top:6px' },
        h('span', null, t('hub.pub.records.batch', { n: ids.length })),
        h('button', { class: 'btn small primary', disabled: busy, onclick: function () { queueRecords(core, st, ids, reload) } }, t('hub.pub.records.batchQueue')),
        h('button', { class: 'btn small danger', onclick: function () { deleteRecords(core, st, ids, reload) } }, t('hub.pub.records.batchDelete')),
        h('button', { class: 'btn small', onclick: function () { st.selected = {}; core.render() } }, t('hub.pub.records.clearSel'))) : null,
      h('div', { style: 'margin-top:6px' }, table))
  }

  /* ── 已发布作品 ─────────────────────────────────────────── */

  function publishedView (core, st, data, platform) {
    var h = core.h
    var t = core.t
    var supported = platform === 'xhs' || platform === 'rednote'
    if (!supported) return h('div', { class: 'notice' }, t('hub.pub.published.only'))
    var rows = ((data && data.records) || []).filter(function (row) { return row.status === 'DONE' })
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar', style: 'margin:0' },
        h('span', { class: 'muted' }, t('hub.pub.published.hint')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', disabled: st.busy === 'published', onclick: function () { st.busy = 'published'; st.key = ''; core.render() } }, t('hub.pub.published.fetch'))),
      rows.length ? core.table([
        { title: t('hub.pub.col.title'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.title || ('#' + row.id)), h('div', { class: 'muted' }, (row.tags || []).map(function (tag) { return '#' + tag }).join(' '))) } },
        { title: t('hub.pub.col.account'), render: function (row) { return row.account || '—' } },
        { title: t('hub.pub.col.plan'), render: function (row) { return when(row.scheduledAt) } },
        { title: t('hub.pub.col.status'), render: function (row) { return core.badge(statusLabel(core.t, row.status), statusTone(row.status)) } }
      ], rows)
        : h('div', { class: 'empty' }, t('hub.pub.published.empty'),
          h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.pub.published.none'))))
  }

  hub.register('publish', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    var st = publishState(S)
    var platform = (ctx && ctx.platform) || (S.hub && S.hub.platform) || 'all'
    var query = 'hub/publish?view=' + st.tab + '&platform=' + encodeURIComponent(platform)
    load(core, st, query)
    var reload = function () { st.key = ''; core.render() }
    var tabs = [
      { key: 'single', label: t('hub.pub.tab.single') },
      { key: 'matrix', label: t('hub.pub.tab.matrix') },
      { key: 'calendar', label: '发布日历' },
      { key: 'records', label: t('hub.pub.tab.records') },
      { key: 'published', label: t('hub.pub.tab.published') }
    ]
    var body
    if (st.error) {
      body = h('div', { class: 'notice error' },
        t('hub.pub.error.hint', { message: st.error }),
        h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn small', onclick: reload }, t('hub.pub.retry'))))
    } else var platform = (ctx && ctx.platform) || (S.hub && S.hub.platform) || 'all'
    if (st.tab === 'calendar') body = calendarView(core, st, platform)
    else if (st.tab === 'matrix') {
      body = st.data ? matrixView(core, st, st.data, platform) : h('div', { class: 'notice' }, t('common.loading'))
    } else if (!st.data) {
      body = h('div', { class: 'notice' }, t('common.loading'))
    } else if (st.tab === 'records') {
      body = recordsView(core, st, st.data, reload)
    } else if (st.tab === 'published') {
      body = publishedView(core, st, st.data, platform)
    } else {
      body = singleView(core, st, st.data, platform)
    }
    return h('div', null,
      h('div', { class: 'tabs' }, tabs.map(function (tab) {
        return h('button', {
          class: 'tab' + (st.tab === tab.key ? ' active' : ''),
          onclick: function () { st.tab = tab.key; st.error = ''; core.render() }
        }, tab.label)
      })),
      body)
  })

  hub.register('publish-records', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var st = publishState(core.S)
    var query = recordsQuery(st)
    load(core, st, query)
    var reload = function () { st.key = ''; core.render() }
    if (st.error) {
      return h('div', { class: 'notice error' },
        t('hub.pub.error.hint', { message: st.error }),
        h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn small', onclick: reload }, t('hub.pub.retry'))))
    }
    if (!st.data) return h('div', { class: 'notice' }, t('common.loading'))
    return recordsWorkbench(core, st, st.data, reload)
  })

  /* ── 自动评论 ───────────────────────────────────────────── */

  text({
    'ac.title': L('新建自动评论规则', 'New auto-comment rule'),
    'ac.defaultOff': L('规则默认关闭 · 建议先试跑预览确认效果再启用', 'Rules start disabled · preview a test run before enabling'),
    'ac.policyLoading': L('正在读取当前平台生效约束…', 'Reading the effective platform limits…'),
    'ac.policy': L('当前约束：发布主号仅可回复自己作品下的评论；去他人作品互动按高风险处理，需人工审核。', 'Current limits: the main publishing account may only reply to comments on its own works; commenting on others is high risk and needs review.'),
    'ac.step1': L('1. 规则与互动目标', '1. Rule and target'),
    'ac.name': L('规则名称', 'Rule name'),
    'ac.namePlaceholder': L('例如：小红书主号评论回复', 'e.g. Xiaohongshu main account replies'),
    'ac.account': L('执行账号', 'Account'),
    'ac.mainOnly': L('发布主号（publish）仅允许回复自己作品，禁止去他人作品引流。', 'The main publishing account may only reply to its own works; no outreach under others.'),
    'ac.mode': L('互动模式', 'Interaction mode'),
    'ac.mode.reply': L('自动回复（回自己作品评论 · 相对温和）', 'Auto reply (own works · milder)'),
    'ac.mode.comment': L('自动评论（去他人作品下互动 · 高风险）', 'Auto comment (others\' works · high risk)'),
    'ac.mode.commentWarn': L('去他人作品下互动属于高风险行为，可能触发平台风控；务必保持低频并开启人工审核。', 'Commenting on others is high risk and may trigger platform limits; keep it slow and keep review on.'),
    'ac.scope': L('目标范围', 'Target scope'),
    'ac.scope.own': L('我的作品', 'My works'),
    'ac.scope.keyword': L('按关键词发现', 'Discover by keyword'),
    'ac.scope.account': L('指定账号', 'Specific account'),
    'ac.scope.group': L('矩阵组', 'Matrix group'),
    'ac.target': L('目标', 'Target'),
    'ac.targetPlaceholder': L('关键词、账号名或矩阵组…', 'Keyword, account or group…'),
    'ac.step2': L('2. 文案生成与 AI 策略', '2. Copy generation and AI strategy'),
    'ac.gen': L('生成方式', 'Generation'),
    'ac.gen.template': L('仅本地模板库（Spintax）', 'Local templates only (Spintax)'),
    'ac.gen.aiFirst': L('AI 优先失败回退模板（推荐）', 'AI first, fall back to template (recommended)'),
    'ac.gen.aiDraft': L('仅 AI，失败存草稿', 'AI only, save draft on failure'),
    'ac.gen.aiSkip': L('仅 AI，失败跳过', 'AI only, skip on failure'),
    'ac.persona': L('人设预设', 'Persona preset'),
    'ac.persona.friendly': L('亲切种草粉', 'Friendly fan'),
    'ac.persona.pro': L('专业干货博主', 'Professional creator'),
    'ac.persona.humor': L('幽默段子手', 'Humorous'),
    'ac.persona.care': L('贴心客服', 'Warm support'),
    'ac.maxLen': L('字数上限', 'Max length'),
    'ac.model': L('指定模型', 'Model'),
    'ac.aiPrompt': L('本规则专属 AI 指令', 'Rule-specific AI instruction'),
    'ac.aiPromptPlaceholder': L('例如：语气像真人粉丝，先赞同再追问，不要出现营销词。', 'e.g. Sound like a real fan: agree first, ask a question, avoid marketing words.'),
    'ac.template': L('本地模板', 'Local template'),
    'ac.vars': L('可用变量', 'Variables'),
    'ac.previewOne': L('随机预览一条', 'Preview one'),
    'ac.step3': L('3. 精准筛选与发现范围', '3. Filters and discovery'),
    'ac.match': L('包含词匹配方式', 'Keyword matching'),
    'ac.match.contain': L('包含任一', 'Any of'),
    'ac.match.all': L('全部包含', 'All of'),
    'ac.match.exact': L('完全一致', 'Exact'),
    'ac.level': L('评论层级过滤', 'Comment level filter'),
    'ac.level.root': L('仅一级评论', 'Top-level only'),
    'ac.level.reply': L('仅二级回复', 'Replies only'),
    'ac.level.all': L('全部层级', 'All levels'),
    'ac.include': L('包含关键词', 'Include keywords'),
    'ac.exclude': L('排除关键词', 'Exclude keywords'),
    'ac.minLen': L('最少字数', 'Min length'),
    'ac.recentHours': L('最近 N 小时', 'Within N hours'),
    'ac.scanWorks': L('扫描近期作品数', 'Recent works to scan'),
    'ac.scanDays': L('扫描天数', 'Days to scan'),
    'ac.step4': L('4. 审核方式与执行频率', '4. Review and frequency'),
    'ac.draftFirst': L('发布前先存草稿人工审核（推荐开启）', 'Save a draft for review before sending (recommended)'),
    'ac.dailyCap': L('每日上限', 'Daily cap'),
    'ac.minGap': L('最小间隔（分钟）', 'Min gap (minutes)'),
    'ac.roundMax': L('单轮最多条数', 'Max per round'),
    'ac.pollEvery': L('后台检查频率', 'Background check interval'),
    'ac.create': L('创建规则（默认关闭）', 'Create rule (disabled)'),
    'ac.needName': L('请填写规则名称', 'Rule name is required'),
    'ac.noBackend': L('自动评论执行需要先接入账号与风控', 'Auto-comments need an account and risk control first'),
    'ac.noBackendHint': L('规则已保存在本地面板，暂不会真正发出评论。接入账号与风控后才会执行。', 'The rule is kept in this panel; no comment is sent yet. It runs once an account and risk control are connected.'),
    'ac.rulesTitle': L('评论规则 · 先『试跑预览』核对命中与文案，再手动启用', 'Comment rules · preview first, then enable'),
    'ac.testRun': L('试跑预览', 'Test run'),
    'ac.testRunTitle': L('暂未接入自动评论执行：当前不可试跑，仅用于提示', 'Auto-comment execution is not connected yet: test runs are unavailable'),
    'ac.notConnected': L('执行未接入', 'Not connected'),
    'ac.enable': L('启用', 'Enable'),
    'ac.disable': L('停用', 'Disable'),
    'ac.col.namePolicy': L('名称与策略', 'Name and strategy'),
    'ac.col.mode': L('模式', 'Mode'),
    'ac.col.target': L('目标', 'Target'),
    'ac.col.account': L('账号', 'Account'),
    'ac.col.rate': L('每日 · 间隔', 'Daily · gap'),
    'ac.col.lastRun': L('上次运行', 'Last run'),
    'ac.col.status': L('状态', 'Status'),
    'ac.col.actions': L('操作', 'Actions'),
    'ac.state.on': L('已启用', 'Enabled'),
    'ac.state.off': L('已关闭', 'Disabled'),
    'ac.rulesEmpty': L('还没有评论规则。填好上方表单后点「创建规则」。', 'No rule yet. Fill the form above and create one.'),
    'ac.tasksTitle': L('任务与审核 · 原文与拟发文案对照审核，通过后才真正发送', 'Tasks and review · compare source with the draft before sending'),
    'ac.tasksSearch': L('搜原文 / 拟发文案 / 目标…', 'Search source, draft, target…'),
    'ac.approveSelected': L('通过所选草稿', 'Approve selected'),
    'ac.discardSelected': L('批量弃用·取消', 'Discard / cancel'),
    'ac.deleteSelected': L('批量删除', 'Delete'),
    'ac.clearSel': L('清空选择', 'Clear'),
    'ac.approveAll': L('通过全部可发草稿', 'Approve all ready drafts'),
    'ac.clean': L('一键清理', 'Clean all'),
    'ac.cleanConfirm': L('清理已发送 / 已取消 / 已失败的任务？此操作不可恢复。', 'Remove sent, cancelled and failed tasks? This cannot be undone.'),
    'ac.deleteConfirm': L('删除 {n} 条评论任务？', 'Delete {n} comment tasks?'),
    'ac.approveConfirm': L('通过 {n} 条草稿并进入发送队列？', 'Approve {n} drafts into the send queue?'),
    'ac.col.sourceDraft': L('原文与拟发文案', 'Source and draft'),
    'ac.col.targetAccount': L('目标与账号', 'Target and account'),
    'ac.col.kind': L('互动类型', 'Interaction'),
    'ac.col.plan': L('计划时间', 'Planned time'),
    'ac.col.channel': L('执行通道', 'Channel'),
    'ac.tasksEmpty': L('暂无评论任务。', 'No comment task yet.'),
    'ac.status.draft': L('草稿待审', 'Draft for review'),
    'ac.status.queued': L('排队中', 'Queued'),
    'ac.status.unknown': L('结果待确认', 'Unconfirmed'),
    'ac.status.sent': L('已发送', 'Sent'),
    'ac.status.failed': L('失败', 'Failed'),
    'ac.status.cancelled': L('已取消', 'Cancelled'),
    'ac.selectNone': L('请先勾选任务', 'Select a task first'),
    'ac.savedLocal': L('规则已保存到本机，刷新后仍保留；自动评论执行尚未接入，暂不会发出评论。', 'Rule saved locally and kept after refresh; auto-comment execution is not connected yet, so no comment is sent.'),
    'ac.enabledLocalHint': L('已启用但自动评论执行尚未接入，仅保存规则。', 'Enabled, but auto-comment execution is not connected yet: the rule is only saved.'),
    'ac.disabledLocalHint': L('已停用并保存规则（自动评论执行尚未接入）。', 'Disabled and rule saved (auto-comment execution is not connected yet).'),
    'ac.toEngagement': L('转为互动任务', 'Convert to engagement task'),
    'ac.engTitle': L('转为互动任务 · 由互动模块执行', 'Convert to engagement task · run by Engagement'),
    'ac.engKind': L('互动类型', 'Action'),
    'ac.engKind.reply': L('回复评论', 'Reply'),
    'ac.engKind.comment': L('发表评论', 'Comment'),
    'ac.engKind.like': L('点赞作品', 'Like'),
    'ac.engKind.follow': L('关注作者', 'Follow'),
    'ac.engKind.repost': L('转发作品', 'Repost'),
    'ac.engPlatform': L('平台', 'Platform'),
    'ac.engTarget': L('目标作品链接（完整 http(s) 链接）', 'Target work URL (full http(s) link)'),
    'ac.engTargetPlaceholder': L('https://…', 'https://…'),
    'ac.engContent': L('评论正文', 'Comment text'),
    'ac.engQueued': L('已加入互动队列：可在「互动」中预览并执行。', 'Added to the engagement queue: preview and run it under Engagement.'),
    'ac.discardConfirm': L('弃用 {n} 条评论任务？（状态改为已取消，不删除记录）', 'Discard {n} comment tasks? (mark as cancelled, records kept)'),
    'ac.tasksLocalHint': L('任务列表仅保存在当前页面内存中，不会真正发送评论；需要真实执行请使用「转为互动任务」或「互动」模块。', 'The task list lives in page memory only and sends no comment; use Convert to engagement task or the Engagement view for real execution.'),
    'ac.loadFailed': L('规则读取失败，已忽略本地缓存。', 'Failed to read saved rules; local cache ignored.')
  })

  var AC_KINDS = {
    DRAFT: { key: 'draft', tone: 'orange' },
    QUEUED: { key: 'queued', tone: 'sky' },
    UNKNOWN: { key: 'unknown', tone: 'orange' },
    SENT: { key: 'sent', tone: 'green' },
    FAILED: { key: 'failed', tone: 'red' },
    CANCELLED: { key: 'cancelled', tone: 'gray' }
  }

  var AC_RULES_KEY = 'marketing.hubAutoComment.rules'

  /** 自动评论规则本机持久化：与 marketing-app.js 的 readStored / writeStored 一致，隐私模式下只影响记忆。 */
  function acReadRules () {
    try {
      var raw = window.localStorage.getItem(AC_RULES_KEY)
      if (!raw) return []
      var parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch (error) {
      return []
    }
  }

  function acWriteRules (rules) {
    try {
      window.localStorage.setItem(AC_RULES_KEY, JSON.stringify(rules || []))
      return true
    } catch (error) {
      return false
    }
  }

  function acState (S) {
    if (!S.hubAutoComment) {
      S.hubAutoComment = {
        form: {
          name: '', accountId: 0, mode: 'reply', scope: 'own', target: '',
          gen: 'aiFirst', persona: 'friendly', maxLen: 60, aiPrompt: '', template: '谢谢支持～ {nick}说的「{kw}」我也很喜欢，{a|已经记下|回头细看}！',
          match: 'contain', level: 'all', include: '', exclude: '', minLen: 2, recentHours: 72, scanWorks: 20, scanDays: 7,
          draftFirst: true, dailyCap: 20, minGap: 30, roundMax: 5, pollEvery: 30
        },
        preview: '',
        rules: acReadRules(),
        tasks: [],
        selected: {},
        filter: '',
        keyword: ''
      }
    }
    return S.hubAutoComment
  }

  function spintaxPreview (template, seed) {
    var words = { nick: '小红薯', kw: '这个色号', author: '博主', work_title: '秋冬穿搭' }
    var body = String(template || '').replace(/\{([^{}]*)\}/g, function (whole, inner) {
      if (inner.indexOf('|') >= 0) {
        var parts = inner.split('|')
        return parts[Math.floor((seed / (whole.length + 1)) % parts.length)] || parts[0]
      }
      return words[inner] !== undefined ? words[inner] : whole
    })
    return body
  }

  function acForm (core, st, data) {
    var h = core.h
    var t = core.t
    var f = st.form
    var options = accountOptions(data)
    if (!options.length) options = [{ value: 0, label: t('hub.pub.accNone') }]
    var field = function (label, child, full) {
      return h('div', { class: 'field' + (full ? ' full' : '') },
        h('label', { class: 'muted', style: 'display:block;margin-bottom:4px' }, label), child)
    }
    var input = function (key, type, extra) {
      return h('input', Object.assign({
        type: type || 'text',
        'aria-label': t('hub.pub.ac.' + key),
        value: f[key],
        oninput: function (event) { f[key] = event.target.value }
      }, extra || {}))
    }
    var num = function (key, min, max) {
      return h('input', {
        type: 'number', min: min, max: max, 'aria-label': t('hub.pub.ac.' + key), value: f[key],
        onchange: function (event) { f[key] = Number(event.target.value) || 0 }
      })
    }
    var select = function (key, items) {
      var node = core.singleSelect(items, f[key], function (value) { f[key] = value; core.render() })
      node.setAttribute('aria-label', t('hub.pub.ac.' + key))
      return node
    }
    var preview = function () {
      st.preview = spintaxPreview(f.template, Date.now())
      core.render()
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 4px' }, t('hub.pub.ac.title')),
      h('div', { class: 'notice', style: 'margin-bottom:8px' }, t('hub.pub.ac.defaultOff')),
      h('div', { class: 'notice' }, t('hub.pub.ac.policyLoading'), h('div', { class: 'muted', style: 'margin-top:4px' }, t('hub.pub.ac.policy'))),
      h('h4', { class: 'section-title' }, t('hub.pub.ac.step1')),
      h('div', { class: 'form-grid' },
        field(t('hub.pub.ac.name'), input('name', 'text', { placeholder: t('hub.pub.ac.namePlaceholder') })),
        field(t('hub.pub.ac.account'), (function () {
          var accountSelect = core.singleSelect(options, f.accountId, function (value) { f.accountId = Number(value); core.render() })
          accountSelect.setAttribute('aria-label', t('hub.pub.ac.account'))
          return accountSelect
        })()),
        field(t('hub.pub.ac.mode'), select('mode', [
          { value: 'reply', label: t('hub.pub.ac.mode.reply') },
          { value: 'comment', label: t('hub.pub.ac.mode.comment') }
        ])),
        field(t('hub.pub.ac.scope'), select('scope', [
          { value: 'own', label: t('hub.pub.ac.scope.own') },
          { value: 'keyword', label: t('hub.pub.ac.scope.keyword') },
          { value: 'account', label: t('hub.pub.ac.scope.account') },
          { value: 'group', label: t('hub.pub.ac.scope.group') }
        ])),
        field(t('hub.pub.ac.target'), input('target', 'text', { placeholder: t('hub.pub.ac.targetPlaceholder') }), true)),
      h('div', { class: 'muted' }, t('hub.pub.ac.mainOnly')),
      f.mode === 'comment' ? h('div', { class: 'notice warn', style: 'margin-top:6px' }, t('hub.pub.ac.mode.commentWarn')) : null,
      h('h4', { class: 'section-title' }, t('hub.pub.ac.step2')),
      h('div', { class: 'form-grid' },
        field(t('hub.pub.ac.gen'), select('gen', [
          { value: 'template', label: t('hub.pub.ac.gen.template') },
          { value: 'aiFirst', label: t('hub.pub.ac.gen.aiFirst') },
          { value: 'aiDraft', label: t('hub.pub.ac.gen.aiDraft') },
          { value: 'aiSkip', label: t('hub.pub.ac.gen.aiSkip') }
        ])),
        field(t('hub.pub.ac.persona'), select('persona', [
          { value: 'friendly', label: t('hub.pub.ac.persona.friendly') },
          { value: 'pro', label: t('hub.pub.ac.persona.pro') },
          { value: 'humor', label: t('hub.pub.ac.persona.humor') },
          { value: 'care', label: t('hub.pub.ac.persona.care') }
        ])),
        field(t('hub.pub.ac.maxLen'), num('maxLen', 1, 500)),
        field(t('hub.pub.ac.model'), (function () {
          var acModel = core.inlineModelSelect()
          if (acModel && typeof acModel.setAttribute === 'function') acModel.setAttribute('aria-label', t('hub.pub.ac.model'))
          return acModel
        })())),
      f.gen !== 'template' ? field(t('hub.pub.ac.aiPrompt'), h('textarea', {
        rows: 3, style: 'width:100%', 'aria-label': t('hub.pub.ac.aiPrompt'), placeholder: t('hub.pub.ac.aiPromptPlaceholder'), value: f.aiPrompt,
        oninput: function (event) { f.aiPrompt = event.target.value }
      }), true) : null,
      field(t('hub.pub.ac.template'), h('textarea', {
        rows: 3, style: 'width:100%', 'aria-label': t('hub.pub.ac.template'), value: f.template,
        oninput: function (event) { f.template = event.target.value }
      }), true),
      h('div', { class: 'tags' }, ['{nick}', '{kw}', '{author}', '{work_title}', '{a|b|c}'].map(function (v) { return h('span', { class: 'pill' }, v) })),
      h('div', { class: 'toolbar', style: 'margin-top:6px' },
        h('button', { class: 'btn small', onclick: preview }, t('hub.pub.ac.previewOne')),
        st.preview ? h('span', { class: 'excerpt' }, st.preview) : null),
      h('h4', { class: 'section-title' }, t('hub.pub.ac.step3')),
      h('div', { class: 'form-grid' },
        field(t('hub.pub.ac.match'), select('match', [
          { value: 'contain', label: t('hub.pub.ac.match.contain') },
          { value: 'all', label: t('hub.pub.ac.match.all') },
          { value: 'exact', label: t('hub.pub.ac.match.exact') }
        ])),
        field(t('hub.pub.ac.level'), select('level', [
          { value: 'all', label: t('hub.pub.ac.level.all') },
          { value: 'root', label: t('hub.pub.ac.level.root') },
          { value: 'reply', label: t('hub.pub.ac.level.reply') }
        ])),
        field(t('hub.pub.ac.include'), input('include')),
        field(t('hub.pub.ac.exclude'), input('exclude')),
        field(t('hub.pub.ac.minLen'), num('minLen', 0, 500)),
        field(t('hub.pub.ac.recentHours'), num('recentHours', 1, 720)),
        field(t('hub.pub.ac.scanWorks'), num('scanWorks', 1, 200)),
        field(t('hub.pub.ac.scanDays'), num('scanDays', 1, 90))),
      h('h4', { class: 'section-title' }, t('hub.pub.ac.step4')),
      h('label', { class: 'check' },
        h('input', { type: 'checkbox', 'aria-label': t('hub.pub.ac.draftFirst'), checked: f.draftFirst, onchange: function (event) { f.draftFirst = event.target.checked } }),
        t('hub.pub.ac.draftFirst')),
      h('div', { class: 'form-grid', style: 'margin-top:8px' },
        field(t('hub.pub.ac.dailyCap'), num('dailyCap', 1, 500)),
        field(t('hub.pub.ac.minGap'), num('minGap', 1, 1440)),
        field(t('hub.pub.ac.roundMax'), num('roundMax', 1, 100)),
        field(t('hub.pub.ac.pollEvery'), select('pollEvery', [15, 30, 60, 120].map(function (n) { return { value: n, label: n + ' 分钟' } })))),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { createRule(core, st) } }, t('hub.pub.ac.create'))))
  }

  /** 后端没有自动评论专用模块：规则只保存在本机 localStorage，并明确说明未真正发出评论。 */
  function createRule (core, st) {
    var t = core.t
    var f = st.form
    if (!(f.name || '').trim()) { core.toast(t('hub.pub.ac.needName'), 'error'); return }
    core.confirmDialog(t('hub.pub.ac.create'), t('hub.pub.ac.noBackendHint')).then(function (ok) {
      if (!ok) return
      st.rules.unshift({
        id: Date.now(),
        name: f.name.trim(),
        mode: f.mode,
        scope: f.scope,
        target: f.target || t('hub.pub.ac.scope.' + f.scope),
        accountId: f.accountId,
        dailyCap: f.dailyCap,
        minGap: f.minGap,
        template: f.template,
        lastRun: '',
        enabled: false
      })
      if (!acWriteRules(st.rules)) core.toast(t('hub.pub.ac.loadFailed'), 'error')
      f.name = ''
      core.toast(t('hub.pub.ac.savedLocal'), 'warn')
      core.render()
    })
  }

  /** 启用 / 停用：真实切换并持久化，但明确告知执行尚未接入，不假装会发评论。 */
  function acToggleRule (core, st, row) {
    var t = core.t
    row.enabled = !row.enabled
    if (!acWriteRules(st.rules)) core.toast(t('hub.pub.ac.loadFailed'), 'error')
    core.toast(row.enabled ? t('hub.pub.ac.enabledLocalHint') : t('hub.pub.ac.disabledLocalHint'), row.enabled ? 'warn' : 'ok')
    core.render()
  }

  /**
   * 一键转为互动任务：调用现有 hub/engagement/task/save（kind/platform/accountId/targetUrl/content/model）。
   * 自动评论规则缺少完整目标链接与评论正文，因此弹表单补齐后提交，成功后说明已加入互动队列。
   */
  function acToEngagement (core, st, row, data) {
    var t = core.t
    var rows = (data && data.accounts) || []
    var account = null
    for (var i = 0; i < rows.length; i += 1) if (rows[i].id === Number(row.accountId)) account = rows[i]
    var platforms = (hub.PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })
    var kindOptions = ['reply', 'comment', 'like', 'follow', 'repost'].map(function (kind) {
      return { value: kind, label: t('hub.pub.ac.engKind.' + kind) }
    })
    var defaultContent = ''
    try { defaultContent = spintaxPreview(row.template || st.form.template, Date.now()) } catch (error) { defaultContent = '' }
    core.openForm({
      title: t('hub.pub.ac.engTitle') + ' · ' + row.name,
      submitText: t('hub.pub.ac.toEngagement'),
      fields: [
        { name: 'kind', label: t('hub.pub.ac.engKind'), type: 'select', options: kindOptions, value: row.mode === 'comment' ? 'comment' : 'reply' },
        { name: 'platform', label: t('hub.pub.ac.engPlatform'), type: 'select', options: platforms, value: (account && account.platform) || (hub.PLATFORMS[0] || {}).key || 'xhs' },
        { name: 'targetUrl', label: t('hub.pub.ac.engTarget'), placeholder: t('hub.pub.ac.engTargetPlaceholder'), full: true, required: true },
        { name: 'content', label: t('hub.pub.ac.engContent'), type: 'textarea', value: defaultContent, full: true }
      ],
      onSubmit: function (values) {
        return core.api('hub/engagement/task/save', {
          kind: values.kind,
          platform: values.platform,
          accountId: Number(row.accountId) || 0,
          targetUrl: values.targetUrl,
          content: values.content,
          model: core.S.aiModel || ''
        }).then(function () {
          core.toast(t('hub.pub.ac.engQueued'), 'ok')
        })
      }
    })
  }

  function acRules (core, st, data) {
    var h = core.h
    var t = core.t
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 8px' }, t('hub.pub.ac.rulesTitle')),
      st.rules.length ? core.table([
        { title: t('hub.pub.ac.col.namePolicy'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, 'AI 优先 · 模板回退')) } },
        { title: t('hub.pub.ac.col.mode'), render: function (row) { return row.mode === 'comment' ? core.badge('自动评论', 'red') : core.badge('自动回复', 'sky') } },
        { title: t('hub.pub.ac.col.target'), render: function (row) { return row.target } },
        { title: t('hub.pub.ac.col.account'), render: function (row) { return row.accountId ? '#' + row.accountId : '—' } },
        { title: t('hub.pub.ac.col.rate'), render: function (row) { return row.dailyCap + ' / ' + row.minGap + ' 分钟' } },
        { title: t('hub.pub.ac.col.lastRun'), render: function (row) { return row.lastRun ? when(row.lastRun) : '—' } },
        { title: t('hub.pub.ac.col.status'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
            row.enabled ? core.badge(t('hub.pub.ac.state.on'), 'green') : core.badge(t('hub.pub.ac.state.off'), 'gray'),
            core.badge(t('hub.pub.ac.notConnected'), 'orange'))
        } },
        { title: t('hub.pub.ac.col.actions'), render: function (row) {
          // 试跑预览保持禁用（后端无执行动作）；启用/停用持久化但明确告知未接入；可转为互动任务真实入队。
          return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
            h('button', { class: 'btn small', disabled: true, title: t('hub.pub.ac.testRunTitle') }, t('hub.pub.ac.testRun')),
            h('button', { class: 'btn small', onclick: function () { acToggleRule(core, st, row) } }, row.enabled ? t('hub.pub.ac.disable') : t('hub.pub.ac.enable')),
            h('button', { class: 'btn small primary', onclick: function () { acToEngagement(core, st, row, data) } }, t('hub.pub.ac.toEngagement')))
        } }
      ], st.rules) : h('div', { class: 'empty' }, t('hub.pub.ac.rulesEmpty')))
  }

  function acTasks (core, st) {
    var h = core.h
    var t = core.t
    var ids = Object.keys(st.selected).filter(function (id) { return st.selected[id] }).map(Number)
    var rows = st.tasks.filter(function (row) {
      if (st.filter && row.status !== st.filter) return false
      var q = st.keyword.trim().toLowerCase()
      if (q && [row.sourceText, row.draftText, row.target, row.account].join(' ').toLowerCase().indexOf(q) < 0) return false
      return true
    })
    var bulk = function (action, label, confirmText) {
      if (!ids.length) { core.toast(t('hub.pub.ac.selectNone'), 'error'); return }
      core.confirmDialog(label, confirmText).then(function (ok) {
        if (!ok) return
        st.tasks = st.tasks.map(function (row) {
          if (ids.indexOf(row.id) < 0) return row
          if (action === 'approve' && row.status === 'DRAFT') row.status = 'QUEUED'
          else if (action === 'discard' && (row.status === 'DRAFT' || row.status === 'QUEUED')) row.status = 'CANCELLED'
          return row
        }).filter(function (row) { return !(action === 'delete' && ids.indexOf(row.id) >= 0) })
        st.selected = {}
        core.toast(t('common.updated'), 'ok')
        core.render()
      })
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 8px' }, t('hub.pub.ac.tasksTitle')),
      h('div', { class: 'notice', style: 'margin-bottom:6px' }, t('hub.pub.ac.tasksLocalHint')),
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('hub.pub.ac.tasksSearch'), 'aria-label': t('hub.pub.ac.tasksSearch'), value: st.keyword, style: 'min-width:180px', onchange: function (event) { st.keyword = event.target.value; core.render() } }),
        (function () {
          var statusFilter = core.singleSelect([{ value: '', label: t('hub.pub.filter.allStatus') }].concat(Object.keys(AC_KINDS).map(function (key) { return { value: key, label: t('hub.pub.ac.status.' + AC_KINDS[key].key) } })), st.filter, function (value) { st.filter = value; core.render() })
          statusFilter.setAttribute('aria-label', t('hub.pub.col.status'))
          return statusFilter
        })(),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () {
          core.confirmDialog(t('hub.pub.ac.clean'), t('hub.pub.ac.cleanConfirm')).then(function (ok) {
            if (!ok) return
            st.tasks = st.tasks.filter(function (row) { return row.status === 'DRAFT' || row.status === 'QUEUED' })
            st.selected = {}
            core.toast(t('common.updated'), 'ok')
            core.render()
          })
        } }, t('hub.pub.ac.clean')),
        h('button', { class: 'btn small primary', onclick: function () {
          var ready = st.tasks.filter(function (row) { return row.status === 'DRAFT' })
          if (!ready.length) { core.toast(t('hub.pub.ac.tasksEmpty'), 'error'); return }
          st.selected = {}
          ready.forEach(function (row) { st.selected[row.id] = true })
          core.render()
        } }, t('hub.pub.ac.approveAll'))),
      ids.length ? h('div', { class: 'toolbar notice', style: 'align-items:center' },
        h('span', null, t('hub.pub.records.batch', { n: ids.length })),
        h('button', { class: 'btn small primary', onclick: function () { bulk('approve', t('hub.pub.ac.approveSelected'), t('hub.pub.ac.approveConfirm', { n: ids.length })) } }, t('hub.pub.ac.approveSelected')),
        h('button', { class: 'btn small', onclick: function () { bulk('discard', t('hub.pub.ac.discardSelected'), t('hub.pub.ac.discardConfirm', { n: ids.length })) } }, t('hub.pub.ac.discardSelected')),
        h('button', { class: 'btn small danger', onclick: function () { bulk('delete', t('hub.pub.ac.deleteSelected'), t('hub.pub.ac.deleteConfirm', { n: ids.length })) } }, t('hub.pub.ac.deleteSelected')),
        h('button', { class: 'btn small', onclick: function () { st.selected = {}; core.render() } }, t('hub.pub.ac.clearSel'))) : null,
      rows.length ? core.table([
        { title: t('hub.pub.ac.col.sourceDraft'), class: 'cell-wrap', render: function (row) {
          return h('label', { class: 'check', style: 'align-items:flex-start' },
            h('input', { type: 'checkbox', 'aria-label': t('hub.pub.ac.col.sourceDraft') + ' #' + row.id, checked: Boolean(st.selected[row.id]), onchange: function (event) { st.selected[row.id] = event.target.checked; core.render() } }),
            h('div', null,
              h('div', { class: 'muted' }, '原文：' + (row.sourceText || '—')),
              h('div', { class: 'excerpt' }, '拟发：' + (row.draftText || '—'))))
        } },
        { title: t('hub.pub.ac.col.targetAccount'), render: function (row) { return h('div', null, h('div', null, row.target || '—'), h('div', { class: 'muted' }, row.account || '—')) } },
        { title: t('hub.pub.ac.col.kind'), render: function (row) { return row.kind === 'comment' ? '评论' : '回复' } },
        { title: t('hub.pub.ac.col.plan'), render: function (row) { return when(row.plannedAt) } },
        { title: t('hub.pub.ac.col.channel'), render: function (row) { return row.channel || '内置浏览器' } },
        { title: t('hub.pub.ac.col.status'), render: function (row) {
          var kind = AC_KINDS[row.status] || { key: 'unknown', tone: 'gray' }
          return core.badge(t('hub.pub.ac.status.' + kind.key), kind.tone)
        } },
        { title: t('hub.pub.ac.col.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            row.status === 'DRAFT' ? h('button', { class: 'btn small primary', onclick: function () { st.selected[row.id] = true; bulk('approve', t('hub.pub.ac.approveSelected'), t('hub.pub.ac.approveConfirm', { n: 1 })) } }, t('hub.pub.ac.approveSelected')) : null,
            h('button', { class: 'btn small danger', onclick: function () { st.selected[row.id] = true; bulk('delete', t('hub.pub.ac.deleteSelected'), t('hub.pub.ac.deleteConfirm', { n: 1 })) } }, t('common.delete')))
        } }
      ], rows) : h('div', { class: 'empty' }, t('hub.pub.ac.tasksEmpty')))
  }

  hub.register('autocomment', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var st = acState(core.S)
    var platform = (ctx && ctx.platform) || (core.S.hub && core.S.hub.platform) || 'all'
    var query = 'hub/publish?view=single&platform=' + encodeURIComponent(platform)
    load(core, st, query)
    if (!st.data) return h('div', { class: 'notice' }, t('common.loading'))
    return h('div', null,
      acForm(core, st, st.data),
      acRules(core, st, st.data),
      acTasks(core, st))
  })

  // ---------------- 发布日历（周 / 月视图，按天聚合，可改期 / 立即发布 / 取消） ----------------
  hub.text['hub.cal.title'] = { zh: '发布日历', en: 'Publish calendar' }
  hub.text['hub.cal.week'] = { zh: '周视图', en: 'Week' }
  hub.text['hub.cal.month'] = { zh: '月视图', en: 'Month' }
  hub.text['hub.cal.prev'] = { zh: '上一月', en: 'Previous' }
  hub.text['hub.cal.next'] = { zh: '下一月', en: 'Next' }
  hub.text['hub.cal.empty'] = { zh: '本月暂无发布计划', en: 'No plan this month' }
  hub.text['hub.cal.reschedule'] = { zh: '改期', en: 'Reschedule' }
  hub.text['hub.cal.publishNow'] = { zh: '立即入队发布', en: 'Queue to publish now' }
  hub.text['hub.cal.cancel'] = { zh: '取消发布', en: 'Cancel' }
  hub.text['hub.cal.newTime'] = { zh: '新时间（yyyy-mm-dd hh:mm）', en: 'New time (yyyy-mm-dd hh:mm)' }
  hub.text['hub.cal.detail'] = { zh: '查看帖子', en: 'View post' }

  /** 日历记录详情弹层：完整字段 + 立即发布 / 取消 / 改期（已完成的只能查看）。 */
  function openCalendarRecord (core, row, refresh) {
    var h = core.h
    var t = core.t
    var modal = null
    var close = function () { if (modal) modal.close() }
    var done = row.status === 'DONE'
    var content = h('div', null,
      h('div', { class: 'toolbar' }, h('strong', null, row.title || ('#' + row.id)), h('div', { class: 'spacer' }), h('button', { class: 'btn small', onclick: close }, t('common.close'))),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' }, h('label', null, '平台'), h('span', null, (hub.platform(row.platform) || {}).label || row.platform || '—')),
        h('div', { class: 'field' }, h('label', null, '状态'), h('span', null, row.status)),
        h('div', { class: 'field' }, h('label', null, '计划时间'), h('span', null, (row.scheduledAt || '').slice(0, 16).replace('T', ' ') || '—')),
        h('div', { class: 'field' }, h('label', null, '作品 ID'), h('span', null, '#' + row.id))),
      h('div', { class: 'toolbar', style: 'margin-top:10px' },
        h('button', { class: 'btn small primary', disabled: done, title: done ? '已完成的记录不能改期' : '', onclick: function () {
          core.openForm({ title: t('hub.cal.reschedule'), submitText: t('common.save'), fields: [{ name: 'scheduledAt', label: t('hub.cal.newTime'), value: (row.scheduledAt || '').slice(0, 16).replace('T', ' ') }], onSubmit: function (values) {
            return core.api('hub/publish/reschedule', { id: row.id, scheduledAt: values.scheduledAt }).then(function () { close(); refresh() }).catch(function (error) { core.reportError(t('common.error'), error) })
          } })
        } }, t('hub.cal.reschedule')),
        h('button', { class: 'btn small', disabled: done, onclick: function () {
          core.confirmDialog(t('hub.pub.action.now'), t('hub.pub.action.nowConfirm', { title: row.title || ('#' + row.id) })).then(function (yes) {
            if (!yes) return
            core.api('hub/publish/now', { id: row.id }).then(function () { core.toast(t('hub.pub.submitted'), 'ok'); close(); refresh() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.cal.publishNow')),
        h('button', { class: 'btn small danger', disabled: done, onclick: function () {
          core.confirmDialog(t('hub.pub.action.cancel'), t('hub.pub.action.cancelConfirm', { title: row.title || ('#' + row.id) })).then(function (yes) {
            if (!yes) return
            core.api('hub/publish/cancel', { id: row.id }).then(function () { core.toast(t('common.updated'), 'ok'); close(); refresh() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.cal.cancel'))))
    modal = core.openModal({ content: content, width: 'min(480px,94vw)' })
  }

  function calendarView (core, st, scopePlatform) {
    var h = core.h
    var t = core.t
    if (!st.calendar) st.calendar = { month: new Date().toISOString().slice(0, 7), mode: 'month', data: null, loadedPlatform: null }
    var cal = st.calendar
    var platform = scopePlatform && scopePlatform !== 'all' ? scopePlatform : ''
    if (cal.loadedPlatform !== platform) {
      cal.loadedPlatform = platform
      cal.data = null
    }
    if (!cal.data) {
      core.api('hub/publish?view=calendar&month=' + cal.month + (platform ? '&platform=' + encodeURIComponent(platform) : '')).then(function (data) {
        cal.data = data
        core.render()
      }).catch(function (error) {
        cal.data = { month: cal.month, days: {} }
        core.reportError(t('common.error'), error)
        core.render()
      })
      return h('div', { class: 'notice' }, t('common.loading'))
    }
    var shift = function (delta) {
      var [year, month] = cal.month.split('-').map(Number)
      var date = new Date(Date.UTC(year, month - 1 + delta, 1))
      cal.month = date.toISOString().slice(0, 7)
      cal.data = null
      core.render()
    }
    var refresh = function () { cal.data = null; core.render() }
    var days = cal.data.days || {}
    var [year, month] = cal.month.split('-').map(Number)
    var first = new Date(Date.UTC(year, month - 1, 1))
    var offset = first.getUTCDay()
    var count = new Date(Date.UTC(year, month, 0)).getUTCDate()
    var today = new Date().toISOString().slice(0, 10)
    var cells = []
    for (var pad = 0; pad < offset; pad += 1) cells.push(null)
    for (var day = 1; day <= count; day += 1) cells.push(cal.month + '-' + String(day).padStart(2, '0'))
    // 周视图只保留包含今天的这一行。
    var weekIndex = Math.floor(cells.indexOf(today) / 7)
    var visible = cal.mode === 'week' && weekIndex >= 0
      ? cells.slice(weekIndex * 7, weekIndex * 7 + 7)
      : cal.mode === 'week' ? cells.slice(0, 7) : cells
    var recordActions = function (record) {
      return h('div', { class: 'toolbar', style: 'margin:2px 0 0;flex-wrap:wrap' },
        h('button', { class: 'btn small', onclick: function () {
          core.openForm({ title: t('hub.cal.reschedule'), submitText: t('common.save'), fields: [{ name: 'scheduledAt', label: t('hub.cal.newTime'), value: (record.scheduledAt || '').slice(0, 16).replace('T', ' ') }], onSubmit: function (values) {
            return core.api('hub/publish/reschedule', { id: record.id, scheduledAt: values.scheduledAt }).then(refresh).catch(function (error) { core.reportError(t('common.error'), error) })
          } })
        } }, t('hub.cal.reschedule')),
        h('button', { class: 'btn small primary', onclick: function () {
          core.confirmDialog(t('hub.pub.action.now'), t('hub.pub.action.nowConfirm', { title: record.title || ('#' + record.id) })).then(function (yes) {
            if (!yes) return
            core.api('hub/publish/now', { id: record.id }).then(function () { core.toast(t('hub.pub.submitted'), 'ok'); refresh() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.cal.publishNow')),
        h('button', { class: 'btn small danger', onclick: function () {
          core.confirmDialog(t('hub.pub.action.cancel'), t('hub.pub.action.cancelConfirm', { title: record.title || ('#' + record.id) })).then(function (yes) {
            if (!yes) return
            core.api('hub/publish/cancel', { id: record.id }).then(function () { core.toast(t('common.updated'), 'ok'); refresh() }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.cal.cancel')))
    }
    var cellOf = function (date) {
      if (!date) return h('div', { style: 'min-height:92px;padding:4px;border:1px solid var(--line,#eee);opacity:.35' }, '')
      var rows = days[date] || []
      return h('div', {
        style: 'min-height:92px;padding:4px;border:1px solid var(--line,#eee);vertical-align:top',
        // 拖拽改期：把作品行拖到另一天后输入时间。
        ondragover: function (event) { event.preventDefault() },
        ondrop: function (event) {
          event.preventDefault()
          var id = Number(event.dataTransfer && event.dataTransfer.getData('text/plain'))
          if (!id) return
          core.openForm({ title: t('hub.cal.reschedule'), submitText: t('common.save'), fields: [{ name: 'scheduledAt', label: t('hub.cal.newTime'), value: date + ' 10:00' }], onSubmit: function (values) {
            return core.api('hub/publish/reschedule', { id: id, scheduledAt: values.scheduledAt }).then(refresh).catch(function (error) { core.reportError(t('common.error'), error) })
          } })
        }
      },
      h('div', { class: 'toolbar', style: 'margin:0' },
        h('strong', { style: date === today ? 'color:#ff2442' : '' }, String(Number(date.slice(8, 10)))),
        h('div', { class: 'spacer' }),
        rows.length ? h('span', { class: 'pill' }, rows.length) : null),
      rows.slice(0, 3).map(function (row) {
        return h('div', {
          style: 'font-size:12px;margin:2px 0;cursor:grab',
          title: row.title + (row.status === 'DONE' ? '（已完成，不能改期）' : ''),
          draggable: row.status !== 'DONE' ? 'true' : 'false',
          ondragstart: function (event) { event.dataTransfer.setData('text/plain', String(row.id)) },
          onclick: function () { openCalendarRecord(core, row, refresh) }
        },
        h('span', { class: 'muted' }, (row.time || '') + ' '),
        h('span', null, (row.title || '').slice(0, 12) + ' · ' + (row.status || '')))
      }))
    }
    var fullRows = cal.data.records || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('strong', null, cal.month),
        h('button', { class: 'btn small', onclick: function () { shift(-1) } }, t('hub.cal.prev')),
        h('button', { class: 'btn small', onclick: function () { shift(1) } }, t('hub.cal.next')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'tab' + (cal.mode === 'week' ? ' active' : ''), onclick: function () { cal.mode = 'week'; core.render() } }, t('hub.cal.week')),
        h('button', { class: 'tab' + (cal.mode === 'month' ? ' active' : ''), onclick: function () { cal.mode = 'month'; core.render() } }, t('hub.cal.month')),
        h('button', { class: 'btn small', onclick: function () { st.tab = 'single'; core.render() } }, '新建作品')),
      h('div', { class: 'grid', style: 'grid-template-columns:repeat(7,1fr);gap:4px;margin-top:8px' },
        ['日', '一', '二', '三', '四', '五', '六'].map(function (name) { return h('div', { class: 'muted', style: 'text-align:center' }, name) }),
        (visible).map(cellOf)),
      h('h4', { class: 'section-title' }, '本月发布记录'),
      fullRows.length ? core.table([
        { title: '标题', render: function (row) { return row.title } },
        { title: '平台', render: function (row) { return (hub.platform(row.platform) || {}).label || row.platform } },
        { title: '计划时间', render: function (row) { return (row.scheduledAt || '').slice(0, 16).replace('T', ' ') || '—' } },
        { title: '状态', render: function (row) { return row.status } },
        { title: '操作', render: recordActions }
      ], fullRows) : h('div', { class: 'notice' }, t('hub.cal.empty')))
  }
})(window)










