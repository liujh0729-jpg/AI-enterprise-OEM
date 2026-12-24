/**
 * 智慧分析 · 数据采集视图：首页推荐流 / 关键词采集 / 采集方案 / 主页作品监控 / 评论监控 / 弹幕监控 / 采集设置。
 *
 * 原为「新媒体矩阵运营 → 采集与监控」分组，现按架构口径迁入智慧分析（数据分析）模块：
 * 数据是基础，营销是动作；分析基于数据。
 * 对外提供 window.AwbotdshInsightCollectViews.install(kit)，由 panel/app.ts 的「数据采集」工具页调用。
 * 视图渲染走 panel/types/kit.ts 的 PanelKit，不再依赖营销面板的 window.__AWBHUB__。
 */
(function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    var h = kit.h
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var render = kit.render

    /** 视图自带文案：key -> { zh, en }；缺省回落到主面板语言包。 */
    var text: Record<string, { zh: string; en: string }> = {}
    var views: Record<string, Array<(ctx?: any) => unknown>> = {}
    /** 原来挂在面板 S 上的各视图状态（hubFeed / hubCollect / hubMonitor / hubCollectionBrief）。 */
    var viewState: any = {}

    // 当前这版支持的 11 个平台（与营销面板 hub-core.js 一致）。
    var PLATFORMS = [
      { key: 'douyin', label: '抖音', color: '#fe2c55' },
      { key: 'xhs', label: '小红书', color: '#ff2442' },
      { key: 'rednote', label: '海外小红书', color: '#e11d48' },
      { key: 'kuaishou', label: '快手', color: '#ff7902' },
      { key: 'channels', label: '视频号', color: '#07c160' },
      { key: 'tiktok', label: 'TikTok', color: '#00b8b2' },
      { key: 'bilibili', label: '哔哩哔哩', color: '#00aeec' },
      { key: 'instagram', label: 'Instagram', color: '#e1306c' },
      { key: 'twitter', label: 'Twitter', color: '#1d9bf0' },
      { key: 'facebook', label: 'Facebook', color: '#1877f2' },
      { key: 'youtube', label: 'YouTube', color: '#ff0000' },
    ]
    function platformOf (key: string) {
      for (var i = 0; i < PLATFORMS.length; i += 1) if (PLATFORMS[i].key === key) return PLATFORMS[i]
      return null
    }

    /** 当前语言：app.ts 每次渲染都会把 document.documentElement.lang 设为 en 或 zh-CN。 */
    function locale () {
      return document.documentElement && document.documentElement.lang === 'en' ? 'en' : 'zh'
    }
    function translate (key: string, vars?: Record<string, unknown>): string {
      var entry = text[key]
      var value = entry ? (entry[locale()] || entry.zh) : undefined
      if (value === undefined) value = kit.t(key)
      if (vars) {
        Object.keys(vars).forEach(function (name) {
          value = String(value).split('{' + name + '}').join(String(vars[name]))
        })
      }
      return value
    }

    function register (key: string, fn: (ctx?: any) => unknown) {
      (views[key] = views[key] || []).push(fn)
      return fn
    }

    /** 数据采集接口：营销模块的本地采集库仍是数据存放处，统一走 /api/marketing/hub/*。 */
    function marketingApi (action: string, body?: unknown) {
      var options: any = body === undefined
        ? {}
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      return fetch('/api/marketing/' + action, options).then(function (response) {
        return response.json().catch(function () { return null }).then(function (data) {
          if (!response.ok) {
            var error: any = new Error((data && data.error) || ('HTTP ' + response.status))
            if (data && data.guidance) error.guidance = data.guidance
            throw error
          }
          return data
        })
      })
    }

    function singleSelect (options: Array<{ value: unknown; label: unknown }>, value: unknown, onChange?: (value: string) => void) {
      var select = h('select', onChange ? { onchange: function (event: any) { onChange(event.target.value) } } : {})
      ;(options || []).forEach(function (option) {
        select.appendChild(h('option', { value: option.value as string }, option.label as string))
      })
      var target = value === undefined || value === null ? '' : String(value)
      select.value = target
      if (select.value !== target && options && options.length) select.selectedIndex = 0
      return select
    }

    function downloadText (filename: string, content: string, type: string) {
      var blob = new Blob([content], { type: type })
      var url = URL.createObjectURL(blob)
      var link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
    }

    function safeHref (value: string) {
      return /^https?:\/\//i.test(String(value || '')) ? String(value) : ''
    }

    /** 表单弹层（新建监控 / 评论 / 弹幕等）：按字段类型渲染，提交走视图的 onSubmit。 */
    function openForm (options: any) {
      var getters: Record<string, () => any> = {}
      var grid = h('div', { class: 'form-grid' })
      ;(options.fields || []).forEach(function (field: any, index: number) {
        var id = 'hub-field-' + field.name + '-' + index
        var control: any
        if (field.type === 'select') {
          control = h('select', { id: id }, (field.options || []).map(function (option: any) {
            return h('option', { value: option.value, selected: String(option.value) === String(field.value === undefined ? '' : field.value) }, option.label)
          }))
          getters[field.name] = function () { return control.value }
        } else if (field.type === 'checkbox') {
          control = h('input', { id: id, type: 'checkbox', checked: field.value !== false })
          getters[field.name] = function () { return control.checked }
        } else if (field.type === 'textarea') {
          control = h('textarea', { id: id, rows: 3, placeholder: field.placeholder || '' })
          control.value = field.value === undefined || field.value === null ? '' : String(field.value)
          getters[field.name] = function () { return control.value }
        } else {
          control = h('input', { id: id, type: field.type || 'text', placeholder: field.placeholder || '' })
          control.value = field.value === undefined || field.value === null ? '' : String(field.value)
          getters[field.name] = function () { return control.value }
        }
        grid.appendChild(h('div', { class: 'field' + (field.full ? ' full' : '') },
          h('label', { for: id }, (field.label || field.name) + (field.required ? ' *' : '')),
          control,
          field.hint ? h('div', { class: 'hint' }, field.hint) : null))
      })
      var errorBox = h('div', { class: 'notice error', style: 'display:none' })
      var submit = h('button', { class: 'btn primary' }, options.submitText || kit.t('common.save'))
      var cancel = h('button', { class: 'btn' }, kit.t('common.cancel'))
      var close = function () { (document.getElementById('modal-root') as HTMLElement).replaceChildren() }
      cancel.addEventListener('click', close)
      submit.addEventListener('click', function () {
        var values: Record<string, any> = {}
        var missing: string[] = []
        ;(options.fields || []).forEach(function (field: any) {
          var value = getters[field.name] ? getters[field.name]() : ''
          if (field.required && (value === '' || value === null || value === undefined)) missing.push(field.label || field.name)
          values[field.name] = value
        })
        if (missing.length) {
          errorBox.textContent = kit.t('modal.required') + ' ' + missing.join('、')
          errorBox.style.display = ''
          return
        }
        submit.disabled = true
        cancel.disabled = true
        Promise.resolve(options.onSubmit(values)).then(function () {
          close()
        }).catch(function (error: any) {
          submit.disabled = false
          cancel.disabled = false
          errorBox.textContent = error && error.message ? error.message : String(error)
          errorBox.style.display = ''
        })
      })
      var root = document.getElementById('modal-root') as HTMLElement
      root.replaceChildren()
      root.appendChild(h('div', { class: 'modal-backdrop' },
        h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: 'max-width:560px' },
          h('h3', null, options.title || ''),
          options.notice ? h('div', { class: 'notice' }, options.notice) : null,
          errorBox,
          grid,
          h('div', { class: 'modal-actions' }, cancel, submit))))
    }

    /** 视图使用的核心对象（原 window.__AWBHUB__.core）。 */
    var hubCore = {
      h: h,
      t: translate,
      api: marketingApi,
      S: viewState,
      table: table,
      badge: function (label: any, tone?: any) { return h('span', { class: 'badge ' + (tone || 'gray') }, label) },
      statCard: function (label: any, value: any, hint?: any) {
        return h('div', { class: 'stat' },
          h('div', { class: 'label' }, label),
          h('div', { class: 'value' }, String(value)),
          hint ? h('div', { class: 'hint' }, hint) : null)
      },
      singleSelect: singleSelect,
      openForm: openForm,
      // 营销面板的 confirmDialog 是 (title, message, options)；主面板 kit.confirmDialog 是 (message, options)。
      confirmDialog: function (title: any, message: any, options?: any) {
        var opts: any = options || {}
        var danger = opts.danger !== undefined ? opts.danger !== false : /删除|清除|移除|Delete|Clear|Remove/i.test(String(title || ''))
        return kit.confirmDialog(message, {
          title: title,
          danger: danger,
          cancelLabel: opts.cancelLabel,
          confirmLabel: opts.confirmLabel || (danger ? kit.t('common.delete') : kit.t('common.confirm')),
        })
      },
      toast: toast,
      reportError: function (prefix: any, error: any) {
        toast(prefix + ': ' + (error && error.message ? error.message : String(error)), 'error')
      },
      downloadText: downloadText,
      safeHref: safeHref,
      render: render,
      setHubNav: function (key: string) {
        if (typeof kit.onTabChange === 'function') kit.onTabChange(key)
      },
    }

    // ---------------- 首页推荐流 ----------------

    text['hub.fd.title'] = { zh: '首页推荐流', en: 'Home feed' }
    text['hub.fd.tabResults'] = { zh: '推荐结果', en: 'Results' }
    text['hub.fd.tabInsights'] = { zh: '选题洞察', en: 'Insights' }
    text['hub.fd.tabTasks'] = { zh: '采集任务', en: 'Tasks' }
    text['hub.fd.kpiActive'] = { zh: '活跃推荐流任务', en: 'Active feed tasks' }
    text['hub.fd.kpiActiveHint'] = { zh: '独立调度 · 风控自保开启', en: 'Independent schedule · risk guard on' }
    text['hub.fd.kpiRisk'] = { zh: '{count} 个触发风控自动暂停', en: '{count} auto-paused by risk' }
    text['hub.fd.kpiDedup'] = { zh: '去重推荐作品', en: 'Deduplicated works' }
    text['hub.fd.kpiDedupHint'] = { zh: '累计发现 {count} 条记录', en: '{count} records found' }
    text['hub.fd.kpiCo'] = { zh: '多账号共现作品', en: 'Multi-account works' }
    text['hub.fd.kpiCoHint'] = { zh: '≥ 2 账号同时刷到 · 点此筛选', en: 'Seen by ≥ 2 accounts · click to filter' }
    text['hub.fd.kpiDownloaded'] = { zh: '按需已下载媒体', en: 'Downloaded media' }
    text['hub.fd.kpiDownloadedHint'] = { zh: '仅存元数据 · 勾选错峰下载', en: 'Metadata only · select to download' }
    text['hub.fd.channelsNote'] = { zh: '微信视频号 · 本机桌面微信通道', en: 'WeChat Channels · desktop WeChat channel' }
    text['hub.fd.configureChannel'] = { zh: '配置微信通道', en: 'Configure WeChat' }
    text['hub.fd.ipRisk'] = { zh: '同出口 IP 关联风险提醒', en: 'Shared egress IP risk' }
    text['hub.fd.localOnly'] = { zh: '纯本地数据分析 · 零额外风控请求', en: 'Local analysis only · no extra risk requests' }
    text['hub.fd.export'] = { zh: '导出 Excel', en: 'Export Excel' }
    text['hub.fd.search'] = { zh: '搜索作品标题、#话题、作者或作品 ID', en: 'Search title, #topic, author or ID' }
    text['hub.fd.quickAll'] = { zh: '全部作品', en: 'All' }
    text['hub.fd.quick72'] = { zh: '72h 新发', en: 'New 72h' }
    text['hub.fd.quickSave'] = { zh: '高收藏干货', en: 'High saves' }
    text['hub.fd.quickComment'] = { zh: '高评论热议', en: 'High comments' }
    text['hub.fd.quickCo'] = { zh: '多号共现', en: 'Multi-account' }
    text['hub.fd.sortRecent'] = { zh: '最近采集', en: 'Recent' }
    text['hub.fd.sortFirst'] = { zh: '首次发现', en: 'First found' }
    text['hub.fd.sortCo'] = { zh: '多账号共现最多', en: 'Most shared' }
    text['hub.fd.sortLike'] = { zh: '点赞最高', en: 'Most likes' }
    text['hub.fd.sortSave'] = { zh: '收藏最高', en: 'Most saves' }
    text['hub.fd.sortComment'] = { zh: '评论最高', en: 'Most comments' }
    text['hub.fd.sortNew'] = { zh: '最新发布', en: 'Newest' }
    text['hub.fd.statusMeta'] = { zh: '仅元数据', en: 'Metadata only' }
    text['hub.fd.statusQueued'] = { zh: '排队下载', en: 'Queued' }
    text['hub.fd.statusDownloading'] = { zh: '下载中', en: 'Downloading' }
    text['hub.fd.statusDone'] = { zh: '已下载', en: 'Downloaded' }
    text['hub.fd.statusFailed'] = { zh: '下载失败', en: 'Failed' }
    text['hub.fd.selected'] = { zh: '已勾选 {count} 条作品', en: '{count} selected' }
    text['hub.fd.reuse'] = { zh: '复用所选', en: 'Reuse' }
    text['hub.fd.batchDownload'] = { zh: '批量下载所选', en: 'Download selected' }
    text['hub.fd.delete'] = { zh: '删除记录', en: 'Delete' }
    text['hub.fd.deleteTitle'] = { zh: '删除推荐流记录', en: 'Delete feed records' }
    text['hub.fd.deleteConfirm'] = { zh: '删除所选 {count} 条推荐流记录？此操作不可恢复。', en: 'Delete {count} selected feed records? This cannot be undone.' }
    text['hub.fd.unselect'] = { zh: '取消勾选', en: 'Unselect' }
    text['hub.fd.pager'] = { zh: '共 {total} 条去重作品 · 第 {page} / {pages} 页', en: '{total} works · page {page}/{pages}' }
    text['hub.fd.empty'] = { zh: '还没有采集到首页推荐流作品', en: 'No feed works yet' }
    text['hub.fd.emptyFilter'] = { zh: '当前筛选条件下暂无匹配作品', en: 'No work matches the filter' }
    text['hub.fd.emptyHint'] = { zh: '绑定「采集号 / 混合号」（主号受风控隔离保护），即可手动或定时采集账号真实的个性化首页推荐；微信视频号开启本机代理后支持边刷边采。', en: 'Bind a collection account to capture real personalized feeds manually or on schedule; WeChat Channels supports capture while browsing with a local proxy.' }
    text['hub.fd.newTask'] = { zh: '新建推荐流任务', en: 'New feed task' }
    text['hub.fd.viewTasks'] = { zh: '查看已有任务', en: 'View tasks' }
    text['hub.fd.resetFilter'] = { zh: '重置全部筛选', en: 'Reset filters' }
    text['hub.fd.reuseOne'] = { zh: '复用素材', en: 'Reuse' }
    text['hub.fd.locate'] = { zh: '定位文件', en: 'Locate' }
    text['hub.fd.download'] = { zh: '下载媒体', en: 'Download' }
    text['hub.fd.track'] = { zh: '追增长', en: 'Track' }
    text['hub.fd.tracked'] = { zh: '已追', en: 'Tracked' }
    text['hub.fd.origin'] = { zh: '原链', en: 'Origin' }
    text['hub.fd.colWork'] = { zh: '作品 / 平台', en: 'Work / platform' }
    text['hub.fd.colAuthor'] = { zh: '作者', en: 'Author' }
    text['hub.fd.colMetrics'] = { zh: '互动数据', en: 'Metrics' }
    text['hub.fd.colAccount'] = { zh: '发现账号', en: 'Account' }
    text['hub.fd.colRecent'] = { zh: '最近采集', en: 'Captured' }
    text['hub.fd.colStatus'] = { zh: '状态', en: 'Status' }
    text['hub.fd.colOps'] = { zh: '操作', en: 'Actions' }
    text['hub.fd.insightTopics'] = { zh: '热门话题与关键词效率榜', en: 'Trending topics' }
    text['hub.fd.insightHorses'] = { zh: '高潜黑马与爆款信号榜', en: 'Dark horses and hits' }
    text['hub.fd.insightOverlap'] = { zh: '多账号推流画像与重合对比', en: 'Account overlap' }
    text['hub.fd.insightDuration'] = { zh: '时长与体裁流量分布', en: 'Duration and format' }
    text['hub.fd.taskStatusRunning'] = { zh: '定时运行中', en: 'Scheduled' }
    text['hub.fd.taskStatusReady'] = { zh: '手动就绪', en: 'Manual ready' }
    text['hub.fd.taskStatusRisk'] = { zh: '风控已暂停', en: 'Risk paused' }
    text['hub.fd.taskStatusPaused'] = { zh: '已暂停', en: 'Paused' }
    text['hub.fd.runNow'] = { zh: '立即采集', en: 'Run now' }
    text['hub.fd.pause'] = { zh: '暂停', en: 'Pause' }
    text['hub.fd.resume'] = { zh: '恢复', en: 'Resume' }
    text['hub.fd.edit'] = { zh: '编辑', en: 'Edit' }
    text['hub.fd.deleteTask'] = { zh: '删除', en: 'Delete' }
    text['hub.fd.toAccounts'] = { zh: '前往账号矩阵', en: 'Account matrix' }
    text['hub.fd.toRisk'] = { zh: '前往风控中心', en: 'Risk center' }
    text['hub.fd.openEnv'] = { zh: '打开账号环境', en: 'Open environment' }
    text['hub.fd.taskAccount'] = { zh: '账号', en: 'Account' }
    text['hub.fd.taskChannel'] = { zh: '频道', en: 'Channel' }
    text['hub.fd.taskFrequency'] = { zh: '频率', en: 'Frequency' }
    text['hub.fd.taskLimit'] = { zh: '单次上限', en: 'Per run' }
    text['hub.fd.taskQuota'] = { zh: '今日配额', en: 'Today quota' }
    text['hub.fd.taskFound'] = { zh: '累计发现', en: 'Total found' }
    text['hub.fd.taskLast'] = { zh: '上次采集', en: 'Last run' }
    text['hub.fd.taskNext'] = { zh: '下次定时', en: 'Next run' }
    text['hub.fd.drawerTitle'] = { zh: '新建首页推荐流采集任务', en: 'New feed task' }
    text['hub.fd.step1'] = { zh: '1. 目标平台与执行账号', en: '1. Platform and account' }
    text['hub.fd.step2'] = { zh: '2. 采集节奏与风控上限', en: '2. Pace and limits' }
    text['hub.fd.targetPlatform'] = { zh: '目标平台', en: 'Platform' }
    text['hub.fd.execAccount'] = { zh: '执行登录账号', en: 'Account' }
    text['hub.fd.channel'] = { zh: '推荐流频道', en: 'Channel' }
    text['hub.fd.taskName'] = { zh: '任务名称', en: 'Task name' }
    text['hub.fd.trigger'] = { zh: '采集触发方式', en: 'Trigger' }
    text['hub.fd.triggerManual'] = { zh: '仅手动启动（推荐）', en: 'Manual (recommended)' }
    text['hub.fd.triggerScheduled'] = { zh: '定时自动采集', en: 'Scheduled' }
    text['hub.fd.frequency'] = { zh: '定时频率', en: 'Frequency' }
    text['hub.fd.limit'] = { zh: '单次采集数量上限', en: 'Per-run limit' }
    text['hub.fd.downloadPref'] = { zh: '按需下载默认偏好', en: 'Download defaults' }
    text['hub.fd.quality'] = { zh: '画质偏好', en: 'Quality' }
    text['hub.fd.downloadDir'] = { zh: '自定义下载目录', en: 'Download directory' }
    text['hub.fd.create'] = { zh: '创建任务', en: 'Create task' }
    text['hub.fd.insPlatform'] = { zh: '洞察平台', en: 'Platform' }
    text['hub.fd.insAllPlatforms'] = { zh: '全部平台', en: 'All platforms' }
    text['hub.fd.insRefresh'] = { zh: '刷新洞察', en: 'Refresh' }
    text['hub.fd.insWorksTotal'] = { zh: '参与分析作品', en: 'Works analyzed' }
    text['hub.fd.insCoTotal'] = { zh: '多账号共现作品', en: 'Multi-account works' }
    text['hub.fd.insHorsesTotal'] = { zh: '高潜黑马作品', en: 'Dark horses' }
    text['hub.fd.insLoading'] = { zh: '正在计算洞察…', en: 'Computing insights…' }
    text['hub.fd.insEmpty'] = { zh: '暂无数据', en: 'No data' }
    text['hub.fd.insEmptyHint'] = { zh: '采集到首页推荐流作品后，这里会自动生成话题效率、黑马与推流重合分析。', en: 'Topics, dark horses and overlap appear here after feed works are captured.' }
    text['hub.fd.insTopic'] = { zh: '话题', en: 'Topic' }
    text['hub.fd.insWorks'] = { zh: '作品', en: 'Works' }
    text['hub.fd.insPlays'] = { zh: '播放', en: 'Plays' }
    text['hub.fd.insScore'] = { zh: '效率分', en: 'Score' }
    text['hub.fd.insWork'] = { zh: '作品', en: 'Work' }
    text['hub.fd.insPlatformCol'] = { zh: '平台', en: 'Platform' }
    text['hub.fd.insRatio'] = { zh: '倍数', en: 'Ratio' }
    text['hub.fd.insByKind'] = { zh: '体裁分布', en: 'By format' }
    text['hub.fd.insByDuration'] = { zh: '时长分布', en: 'By duration' }
    text['hub.fd.insCoOccurred'] = { zh: '多账号共现作品：{count}', en: 'Multi-account works: {count}' }
    text['hub.fd.insPairs'] = { zh: '账号两两重合（前 10 对）', en: 'Account pairs (top 10)' }
    text['hub.fd.insPair'] = { zh: '账号对', en: 'Account pair' }
    text['hub.fd.insCoCount'] = { zh: '共现次数', en: 'Co-occurrences' }
    text['hub.fd.insPairNone'] = { zh: '暂无账号共现，多绑定几个采集号后可见推流重合。', en: 'No account overlap yet; bind more collection accounts.' }
    text['hub.fd.tasksEmpty'] = { zh: '还没有首页推荐流采集任务', en: 'No feed tasks yet' }
    text['hub.fd.tasksEmptyHint'] = { zh: '新建任务后可按平台、账号与频率采集个性化推荐流，并自动去重入库。', en: 'Create a task to collect personalized feeds by platform, account and frequency with automatic dedup.' }
    text['hub.fd.runHint'] = { zh: '已触发采集，最近运行 {at}', en: 'Collection triggered, last run {at}' }
    text['hub.fd.paused'] = { zh: '任务已暂停', en: 'Task paused' }
    text['hub.fd.resumed'] = { zh: '任务已恢复', en: 'Task resumed' }
    text['hub.fd.deleteTaskConfirm'] = { zh: '确认删除任务「{name}」？删除后不再采集，且不可恢复。', en: 'Delete task "{name}"? Collection stops and cannot be undone.' }
    text['hub.fd.select'] = { zh: '选择', en: 'Select' }
    text['hub.fd.platform'] = { zh: '全部平台', en: 'All platforms' }
    text['hub.fd.sort'] = { zh: '排序', en: 'Sort' }

    function state (S) {
      if (!S.hubFeed) {
        S.hubFeed = {
          data: null, view: 'results', selected: {}, keyword: '', quick: 'all', sort: 'recent', platform: '', error: '',
          insights: null, insightLoading: false,
          drawer: false, form: { platform: '', accountId: '', channel: '推荐', name: '', trigger: 'manual', frequency: '每 30 分钟', limit: 50, quality: 'original', downloadDir: '' },
        }
      }
      return S.hubFeed
    }

    // 新建任务抽屉的 Esc 监听：抽屉每次 render 都会重建，用模块级变量保存当前 handler，关闭或重渲染时移除旧的。
    var drawerEscHandler: any = null
    function clearDrawerEsc () {
      if (drawerEscHandler) {
        document.removeEventListener('keydown', drawerEscHandler)
        drawerEscHandler = null
      }
    }

    function workRows (state, scope) {
      var items = (state.data && state.data.items) || []
      var keyword = state.keyword.toLowerCase()
      var now = Date.now()
      var platform = scope || state.platform
      var rows = items.filter(function (row) {
        if (platform && row.platform !== platform) return false
        if (state.quick === 'co' && !(row.accounts && row.accounts.length > 1)) return false
        if (state.quick === '72') {
          var at = Date.parse(row.capturedAt || row.publishedAt || '')
          if (!Number.isFinite(at) || now - at > 72 * 3600_000) return false
        }
        if (state.quick === 'save' && (row.saves || 0) < 100) return false
        if (state.quick === 'comment' && (row.comments || 0) < 100) return false
        if (keyword && [row.title, row.author, row.workId].join(' ').toLowerCase().indexOf(keyword) < 0) return false
        return true
      })
      var sort = state.sort
      return rows.sort(function (a, b) {
        if (sort === 'like') return (b.likes || 0) - (a.likes || 0)
        if (sort === 'save') return (b.saves || 0) - (a.saves || 0)
        if (sort === 'comment') return (b.comments || 0) - (a.comments || 0)
        if (sort === 'co') return ((b.accounts || []).length) - ((a.accounts || []).length)
        if (sort === 'new') return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''))
        if (sort === 'first') return String(a.capturedAt || '').localeCompare(String(b.capturedAt || ''))
        return String(b.capturedAt || '').localeCompare(String(a.capturedAt || ''))
      })
    }

    register('feed', function (ctx) {
      var core = hubCore
      var h = core.h
      var t = core.t
      var current = state(core.S)
      var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
      if (current.loadedScope !== scope) {
        current.loadedScope = scope
        current.data = null
        current.insights = null
      }
      var effectivePlatform = scope || current.platform
      var loadInsights = function (force) {
        if (current.insightLoading) return
        if (current.insights && !force && current.insights.platform === effectivePlatform) return
        var platform = effectivePlatform
        current.insightLoading = true
        core.api('hub/insights?platform=' + encodeURIComponent(platform)).then(function (data) {
          data.platform = platform
          current.insights = data
        }).catch(function (error) {
          current.insights = {
            platform: platform, works: 0, topics: [], horses: [], byKind: {}, byDuration: {}, overlap: { coOccurred: 0, pairs: [] },
          }
          core.reportError(t('common.error'), error)
        }).then(function () {
          current.insightLoading = false
          core.render()
        })
      }
      if (current.view === 'insights') loadInsights(false)
      if (!current.data) {
        if (!current.loading) {
          current.loading = true
          core.api('hub/feed?view=results&platform=' + encodeURIComponent(effectivePlatform)).then(function (data) {
            current.data = data
          }).catch(function (error) {
            current.error = error.message || String(error)
            current.data = { kpi: {}, tasks: [], items: [] }
          }).then(function () {
            current.loading = false
            core.render()
          })
        }
        return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
      }
      var data = current.data
      var kpi = data.kpi || {}
      var tasks = data.tasks || []
      var rows = workRows(current, scope)
      var platforms = (PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })
      var reload = function () { current.data = null; core.render() }
      var download = function (ids) {
        core.api('hub/feed/download', { ids: ids }).then(function () { core.toast(t('common.saved'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
      }
      var statusLabel = function (status) {
        var map = { PENDING: 'hub.fd.statusMeta', DOWNLOADING: 'hub.fd.statusDownloading', DONE: 'hub.fd.statusDone', FAILED: 'hub.fd.statusFailed' }
        return t(map[status] || 'hub.fd.statusMeta')
      }
      var selectedIds = Object.keys(current.selected).filter(function (id) { return current.selected[id] }).map(Number)
      var tab = function (key, label) {
        return h('button', { class: 'tab' + (current.view === key ? ' active' : ''), onclick: function () { current.view = key; core.render() } }, label)
      }
      var resultsView = function () {
        return h('div', null,
          h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
            h('input', { type: 'search', placeholder: t('hub.fd.search'), 'aria-label': t('hub.fd.search'), value: current.keyword, style: 'min-width:220px', onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } }),
            [['all', 'hub.fd.quickAll'], ['72', 'hub.fd.quick72'], ['save', 'hub.fd.quickSave'], ['comment', 'hub.fd.quickComment'], ['co', 'hub.fd.quickCo']].map(function (item) {
              return h('button', { class: 'pill' + (current.quick === item[0] ? ' active' : ''), onclick: function () { current.quick = item[0]; core.render() } }, t(item[1]))
            }),
            (function () {
              var platformFilter = core.singleSelect([{ value: '', label: '全部平台' }].concat(platforms), effectivePlatform, function (value) {
                current.platform = value
                current.data = null
                current.insights = null
                core.render()
              })
              platformFilter.setAttribute('aria-label', t('hub.fd.platform'))
              return platformFilter
            })(),
            (function () {
              var sortFilter = core.singleSelect([
                { value: 'recent', label: t('hub.fd.sortRecent') }, { value: 'first', label: t('hub.fd.sortFirst') }, { value: 'co', label: t('hub.fd.sortCo') },
                { value: 'like', label: t('hub.fd.sortLike') }, { value: 'save', label: t('hub.fd.sortSave') }, { value: 'comment', label: t('hub.fd.sortComment') }, { value: 'new', label: t('hub.fd.sortNew') },
              ], current.sort, function (value) { current.sort = value; core.render() })
              sortFilter.setAttribute('aria-label', t('hub.fd.sort'))
              return sortFilter
            })()),
          h('div', { class: 'toolbar' },
            h('span', { class: 'muted' }, t('hub.fd.localOnly')),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () {
              core.downloadText('feed-works.csv', [['标题', '作者', '平台', '点赞', '收藏', '评论']].concat(rows.map(function (row) { return [row.title, row.author, row.platform, row.likes, row.saves, row.comments] })).map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
            } }, t('hub.fd.export'))),
          selectedIds.length ? h('div', { class: 'notice' },
            h('div', { class: 'toolbar', style: 'margin:0' },
              h('strong', null, t('hub.fd.selected', { count: selectedIds.length })),
              h('button', { class: 'btn small', onclick: function () { core.setHubNav('publish') } }, t('hub.fd.reuse')),
              h('button', { class: 'btn small', onclick: function () { download(selectedIds) } }, t('hub.fd.batchDownload')),
              h('button', { class: 'btn small danger', onclick: function () {
                core.confirmDialog(t('hub.fd.deleteTitle'), t('hub.fd.deleteConfirm', { count: selectedIds.length })).then(function (yes) {
                  if (!yes) return
                  core.api('hub/feed/delete', { ids: selectedIds }).then(function () {
                    core.toast(t('common.deleted'), 'ok')
                    current.selected = {}
                    reload()
                  }).catch(function (error) { core.reportError(t('common.error'), error) })
                })
              } }, t('hub.fd.delete')),
              h('button', { class: 'btn small', onclick: function () { current.selected = {}; core.render() } }, t('hub.fd.unselect')))) : null,
          rows.length ? h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;margin-top:8px' }, rows.map(function (row) {
            return h('article', { class: 'panel' },
              h('label', { class: 'check' },
                h('input', { type: 'checkbox', 'aria-label': t('hub.fd.select') + ' ' + (row.title || ('#' + row.id)), checked: Boolean(current.selected[row.id]), onchange: function () { current.selected[row.id] = !current.selected[row.id]; core.render() } }),
                h('strong', null, (row.title || '未命名作品').slice(0, 40))),
              h('div', { class: 'muted' }, row.author + ' · ' + row.platform),
              h('div', { class: 'toolbar', style: 'margin:6px 0 0;flex-wrap:wrap' },
                h('span', { class: 'pill' }, '赞 ' + (row.likes || 0)),
                h('span', { class: 'pill' }, '藏 ' + (row.saves || 0)),
                h('span', { class: 'pill' }, '评 ' + (row.comments || 0)),
                h('span', { class: 'pill' }, statusLabel(row.downloadStatus))),
              h('div', { class: 'toolbar', style: 'margin-top:6px' },
                h('button', { class: 'btn small', onclick: function () { core.setHubNav('media-hub') } }, t('hub.fd.reuseOne')),
                h('button', { class: 'btn small', onclick: function () { download([row.id]) } }, t('hub.fd.download')),
                h('button', { class: 'btn small', onclick: function () { core.api('hub/feed/track-growth', { id: row.id }).then(function () { core.toast(t('common.saved'), 'ok') }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.fd.track')),
                row.url ? h('a', { class: 'btn small', href: core.safeHref(row.url), target: '_blank', rel: 'noreferrer' }, t('hub.fd.origin')) : null))
          })) : h('div', { class: 'notice' },
            h('div', null, current.keyword || current.platform || current.quick !== 'all' ? t('hub.fd.emptyFilter') : t('hub.fd.empty')),
            h('div', { class: 'muted' }, t('hub.fd.emptyHint')),
            h('div', { class: 'toolbar', style: 'margin-top:6px' },
              h('button', { class: 'btn small primary', onclick: function () { current.drawer = true; core.render() } }, t('hub.fd.newTask')),
              h('button', { class: 'btn small', onclick: function () { current.view = 'tasks'; core.render() } }, t('hub.fd.viewTasks')),
              h('button', { class: 'btn small', onclick: function () { current.keyword = ''; current.platform = ''; current.quick = 'all'; core.render() } }, t('hub.fd.resetFilter')))),
          h('div', { class: 'muted', style: 'margin-top:8px' }, t('hub.fd.pager', { total: rows.length, page: 1, pages: 1 })))
      }
      var barList = function (map) {
        var keys = Object.keys(map || {})
        if (!keys.length) return h('div', { class: 'notice' }, t('common.none'))
        var max = Math.max.apply(null, keys.map(function (key) { return Number(map[key]) || 0 })) || 1
        return h('div', null, keys.map(function (key) {
          return h('div', { style: 'display:flex;align-items:center;gap:6px;margin:2px 0' },
            h('span', { style: 'min-width:56px' }, key),
            h('div', { style: 'flex:1;background:#eee;border-radius:3px;height:8px' },
              h('div', { style: 'width:' + Math.round((Number(map[key]) || 0) / max * 100) + '%;background:#ff2442;height:100%;border-radius:3px' })),
            h('span', { class: 'muted' }, String(map[key])))
        }))
      }
      var insightsView = function () {
        var data = current.insights
        var platformSelect = core.singleSelect([{ value: '', label: t('hub.fd.insAllPlatforms') }].concat(platforms), effectivePlatform, function (value) {
          current.platform = value
          current.data = null
          loadInsights(true)
        })
        platformSelect.setAttribute('aria-label', t('hub.fd.insPlatform'))
        if (!data || data.platform !== effectivePlatform) {
          return h('div', { class: 'panel' },
            h('div', { class: 'toolbar' }, h('span', null, t('hub.fd.insPlatform') + '：'), platformSelect),
            h('div', { class: 'notice' }, t('hub.fd.insLoading')))
        }
        var overlap = data.overlap || { coOccurred: 0, pairs: [] }
        return h('div', null,
          h('div', { class: 'toolbar' },
            h('span', null, t('hub.fd.insPlatform') + '：'), platformSelect,
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', disabled: current.insightLoading, onclick: function () { loadInsights(true) } }, t('hub.fd.insRefresh'))),
          h('div', { class: 'stat-grid', style: 'margin-top:8px' },
            core.statCard(t('hub.fd.insWorksTotal'), String(data.works || 0)),
            core.statCard(t('hub.fd.insCoTotal'), String(overlap.coOccurred || 0)),
            core.statCard(t('hub.fd.insTopic'), String((data.topics || []).length)),
            core.statCard(t('hub.fd.insRatio'), String((data.horses || []).length))),
          (data.topics || []).length ? h('section', { class: 'panel', style: 'margin-top:8px' },
            h('h4', { class: 'section-title' }, t('hub.fd.insightTopics')),
            core.table([
              { title: t('hub.fd.insTopic'), render: function (row) { return row.topic } },
              { title: t('hub.fd.insWorks'), render: function (row) { return String(row.count) } },
              { title: t('hub.fd.insPlays'), render: function (row) { return String(row.plays) } },
              { title: t('hub.fd.insScore'), render: function (row) { return String(row.score) } },
            ], data.topics)) : h('div', { class: 'notice', style: 'margin-top:8px' },
            h('div', null, t('hub.fd.insEmpty')),
            h('div', { class: 'muted' }, t('hub.fd.insEmptyHint'))),
          (data.horses || []).length ? h('section', { class: 'panel', style: 'margin-top:8px' },
            h('h4', { class: 'section-title' }, t('hub.fd.insightHorses')),
            core.table([
              { title: t('hub.fd.insWork'), render: function (row) { return row.title || '未命名作品' } },
              { title: t('hub.fd.insPlatformCol'), render: function (row) { return (platformOf(row.platform) || {}).label || row.platform } },
              { title: t('hub.fd.insPlays'), render: function (row) { return String(row.plays) } },
              { title: t('hub.fd.insRatio'), render: function (row) { return row.ratio + '×' } },
            ], data.horses)) : null,
          h('section', { class: 'panel', style: 'margin-top:8px' },
            h('h4', { class: 'section-title' }, t('hub.fd.insightDuration')),
            h('div', { style: 'display:flex;gap:16px' },
              h('div', { style: 'flex:1' }, h('div', { class: 'muted' }, t('hub.fd.insByKind')), barList(data.byKind)),
              h('div', { style: 'flex:1' }, h('div', { class: 'muted' }, t('hub.fd.insByDuration')), barList(data.byDuration)))),
          h('section', { class: 'panel', style: 'margin-top:8px' },
            h('h4', { class: 'section-title' }, t('hub.fd.insightOverlap')),
            h('div', { class: 'muted' }, t('hub.fd.insCoOccurred', { count: overlap.coOccurred || 0 })),
            (overlap.pairs || []).length
              ? h('div', null,
                h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.fd.insPairs')),
                core.table([
                  { title: t('hub.fd.insPair'), render: function (row) { return row.a + ' ↔ ' + row.b } },
                  { title: t('hub.fd.insCoCount'), render: function (row) { return String(row.count) } },
                ], (overlap.pairs || []).slice(0, 10)))
              : h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.fd.insPairNone'))))
      }
      var tasksView = function () {
        return h('div', null,
          h('div', { class: 'toolbar' }, h('button', { class: 'btn small primary', onclick: function () { current.drawer = true; core.render() } }, t('hub.fd.newTask'))),
          tasks.length ? tasks.map(function (task) {
            var running = task.status === 'RUNNING'
            return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
              h('div', { class: 'toolbar' },
                core.badge(running ? t('hub.fd.taskStatusRunning') : t('hub.fd.taskStatusPaused'), running ? 'green' : 'gray'),
                h('strong', null, task.title || '推荐流任务'),
                h('div', { class: 'spacer' }),
                h('button', { class: 'btn small primary', onclick: function () {
                  core.api('hub/feed/task/run', { id: task.id }).then(function (result) {
                    core.toast((result && result.hint) || t('common.saved'), 'ok')
                    reload()
                  }).catch(function (error) { core.reportError(t('common.error'), error) })
                } }, t('hub.fd.runNow')),
                h('button', { class: 'btn small', onclick: function () { core.api('hub/feed/task/toggle', { id: task.id }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, running ? t('hub.fd.pause') : t('hub.fd.resume')),
                h('button', { class: 'btn small danger', onclick: function () {
                  core.confirmDialog(t('hub.fd.deleteTask'), t('hub.fd.deleteTaskConfirm', { name: task.title || ('#' + task.id) })).then(function (yes) {
                    if (!yes) return
                    core.api('hub/feed/task/delete', { id: task.id }).then(function () { core.toast(t('common.deleted'), 'ok'); reload() }).catch(function (error) { core.reportError(t('common.error'), error) })
                  })
                } }, t('hub.fd.deleteTask'))),
              h('div', { class: 'toolbar', style: 'margin-top:6px;flex-wrap:wrap' },
                h('span', { class: 'pill' }, t('hub.fd.taskAccount') + ' ' + (task.accountId || '—')),
                h('span', { class: 'pill' }, t('hub.fd.taskFrequency') + ' ' + (task.interval || '—')),
                h('span', { class: 'pill' }, t('hub.fd.taskQuota') + ' ' + (task.collectedToday || 0) + '/' + (task.dailyLimit || 0)),
                h('span', { class: 'pill' }, t('hub.fd.taskLast') + ' ' + ((task.lastRunAt || '').slice(0, 16) || '—'))),
              h('div', { class: 'toolbar', style: 'margin-top:6px' },
                h('button', { class: 'btn small', onclick: function () { core.setHubNav('accounts') } }, t('hub.fd.toAccounts')),
                h('button', { class: 'btn small', onclick: function () { core.setHubNav('risk') } }, t('hub.fd.toRisk')),
                h('button', { class: 'btn small', onclick: function () { core.api('hub/accounts/login', { platform: task.platform || '' }).then(function () { core.toast(t('hub.acc.loginHint'), 'ok') }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.fd.openEnv'))))
          }) : h('div', { class: 'notice' }, t('hub.fd.empty')))
      }
      var closeDrawer = function () {
        clearDrawerEsc()
        current.drawer = false
        core.render()
      }
      if (!current.drawer) clearDrawerEsc()
      var drawer = function () {
        if (!current.drawer) return null
        var form = current.form
        var update = function (key, value) { form[key] = value; core.render() }
        // 每次 render 都会重建抽屉：先移除上一次的 Esc 监听，再绑定当前这份。
        clearDrawerEsc()
        drawerEscHandler = function (event) {
          if (event.key === 'Escape' || event.key === 'Esc') {
            event.preventDefault()
            closeDrawer()
          }
        }
        document.addEventListener('keydown', drawerEscHandler)
        return h('div', { class: 'modal-backdrop', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', onclick: function (event) { if (event.target === event.currentTarget) closeDrawer() } },
          h('div', { class: 'modal', style: 'width:min(560px,94vw)' },
            h('h3', null, t('hub.fd.drawerTitle')),
            h('h4', { class: 'section-title' }, t('hub.fd.step1')),
            h('div', { class: 'form-grid' },
              h('div', { class: 'field' }, h('label', null, t('hub.fd.targetPlatform')),
                (function () {
                  var platformSelect = core.singleSelect(platforms, form.platform, function (value) { update('platform', value) })
                  platformSelect.setAttribute('aria-label', t('hub.fd.targetPlatform'))
                  return platformSelect
                })()),
              h('div', { class: 'field' }, h('label', null, t('hub.fd.execAccount')),
                h('input', { type: 'text', 'aria-label': t('hub.fd.execAccount'), value: form.accountId, placeholder: '账号 ID', onchange: function (event) { update('accountId', event.target.value) } })),
              h('div', { class: 'field' }, h('label', null, t('hub.fd.channel')), h('input', { type: 'text', 'aria-label': t('hub.fd.channel'), value: form.channel, onchange: function (event) { update('channel', event.target.value) } })),
              h('div', { class: 'field' }, h('label', null, t('hub.fd.taskName')), h('input', { type: 'text', 'aria-label': t('hub.fd.taskName'), value: form.name, onchange: function (event) { update('name', event.target.value) } }))),
            h('h4', { class: 'section-title' }, t('hub.fd.step2')),
            h('div', { class: 'toolbar' },
              h('button', { class: 'tab' + (form.trigger === 'manual' ? ' active' : ''), onclick: function () { update('trigger', 'manual') } }, t('hub.fd.triggerManual')),
              h('button', { class: 'tab' + (form.trigger === 'scheduled' ? ' active' : ''), onclick: function () { update('trigger', 'scheduled') } }, t('hub.fd.triggerScheduled'))),
            h('div', { class: 'form-grid' },
              h('div', { class: 'field' }, h('label', null, t('hub.fd.frequency')), h('input', { type: 'text', 'aria-label': t('hub.fd.frequency'), value: form.frequency, onchange: function (event) { update('frequency', event.target.value) } })),
              h('div', { class: 'field' }, h('label', null, t('hub.fd.limit')), h('input', { type: 'number', 'aria-label': t('hub.fd.limit'), min: 1, max: 200, value: form.limit, onchange: function (event) { update('limit', Number(event.target.value) || 50) } }))),
            h('div', { class: 'modal-actions' },
              h('button', { class: 'btn', onclick: closeDrawer }, t('common.cancel')),
              h('button', { class: 'btn primary', onclick: function () {
                if (!form.platform) { core.toast(t('modal.required'), 'error'); return }
                core.api('hub/feed/task', form).then(function () {
                  current.drawer = false
                  clearDrawerEsc()
                  core.toast(t('common.saved'), 'ok')
                  reload()
                }).catch(function (error) { core.reportError(t('common.error'), error) })
              } }, t('hub.fd.create')))))
      }
      return h('div', { class: 'panel' },      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('hub.fd.title')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { current.drawer = true; core.render() } }, t('hub.fd.newTask'))),
      current.error ? h('div', { class: 'notice warn' }, current.error) : null,
      h('div', { class: 'notice' }, t('hub.fd.channelsNote') + ' · ' + t('hub.fd.ipRisk')),
      h('div', { class: 'stat-grid' },
        core.statCard(t('hub.fd.kpiActive'), String(kpi.activeTasks || 0), t('hub.fd.kpiActiveHint') + (kpi.riskPaused ? ' · ' + t('hub.fd.kpiRisk', { count: kpi.riskPaused }) : '')),
        core.statCard(t('hub.fd.kpiDedup'), String(kpi.dedupWorks || 0), t('hub.fd.kpiDedupHint', { count: kpi.totalFound || 0 })),
        core.statCard(t('hub.fd.kpiCo'), String(kpi.coOccurred || 0), t('hub.fd.kpiCoHint')),
        core.statCard(t('hub.fd.kpiDownloaded'), String(kpi.downloaded || 0), t('hub.fd.kpiDownloadedHint'))),
      h('div', { class: 'tabs', style: 'margin-top:10px' },
        tab('results', t('hub.fd.tabResults') + ' (' + ((data.items || []).length) + ')'),
        tab('insights', t('hub.fd.tabInsights')),
        tab('tasks', t('hub.fd.tabTasks') + ' (' + tasks.length + ')')),
      h('div', { style: 'margin-top:8px' }, current.view === 'insights' ? insightsView() : current.view === 'tasks' ? tasksView() : resultsView()),
      drawer())
    })

    // ---------------- 关键词采集 / 主页作品监控 / 评论监控 / 弹幕监控 ----------------

    text['hub.mon.collectTitle'] = { zh: '新建关键词采集 · 批量搜索作品并抓取评论', en: 'New keyword collection · batch search and comments' }
    text['hub.mon.keywords'] = { zh: '关键词（必填 · 最多 20 个）', en: 'Keywords (required · up to 20)' }
    text['hub.mon.keywordsHint'] = { zh: '换行或用逗号分隔，重复词只采集一次', en: 'One per line or comma separated; duplicates collected once' }
    text['hub.mon.account'] = { zh: '使用账号', en: 'Account' }
    text['hub.mon.platformLabel'] = { zh: '平台', en: 'Platform' }
    text['hub.mon.selectJob'] = { zh: '选择采集任务', en: 'Select collection task' }
    text['hub.mon.maxWorks'] = { zh: '每词作品上限', en: 'Works per keyword' }
    text['hub.mon.maxComments'] = { zh: '每条作品评论数', en: 'Comments per work' }
    text['hub.mon.skipComments'] = { zh: '0 跳过', en: '0 skips' }
    text['hub.mon.sort'] = { zh: '搜索排序', en: 'Sort' }
    text['hub.mon.sortDefault'] = { zh: '综合', en: 'Relevance' }
    text['hub.mon.sortLatest'] = { zh: '最新', en: 'Latest' }
    text['hub.mon.sortLikes'] = { zh: '最多点赞', en: 'Most liked' }
    text['hub.mon.timeRange'] = { zh: '发布时间', en: 'Published' }
    text['hub.mon.timeAll'] = { zh: '不限', en: 'Any' }
    text['hub.mon.time1d'] = { zh: '一天内', en: 'Past day' }
    text['hub.mon.time1w'] = { zh: '一周内', en: 'Past week' }
    text['hub.mon.time6m'] = { zh: '半年内', en: 'Past 6 months' }
    text['hub.mon.kind'] = { zh: '内容类型', en: 'Content type' }
    text['hub.mon.kindAll'] = { zh: '全部', en: 'All' }
    text['hub.mon.kindVideo'] = { zh: '视频', en: 'Video' }
    text['hub.mon.kindImage'] = { zh: '图文', en: 'Image' }
    text['hub.mon.downloadMedia'] = { zh: '下载媒体', en: 'Download media' }
    text['hub.mon.includeReplies'] = { zh: '包含二级评论', en: 'Include replies' }
    text['hub.mon.more'] = { zh: '更多设置', en: 'More options' }
    text['hub.mon.minLikes'] = { zh: '最低点赞', en: 'Min likes' }
    text['hub.mon.minComments'] = { zh: '最低评论', en: 'Min comments' }
    text['hub.mon.depth'] = { zh: '每词采集深度（1–40 页）', en: 'Depth (1–40 pages)' }
    text['hub.mon.stopPages'] = { zh: '连续无新增停止（1–8 页）', en: 'Stop after empty (1–8 pages)' }
    text['hub.mon.quality'] = { zh: '视频画质', en: 'Video quality' }
    text['hub.mon.downloadDir'] = { zh: '下载目录', en: 'Download directory' }
    text['hub.mon.start'] = { zh: '开始关键词采集', en: 'Start collection' }
    text['hub.mon.wechatChannel'] = { zh: '配置本地微信通道', en: 'Configure WeChat channel' }
    text['hub.mon.materials'] = { zh: '采集素材', en: 'Materials' }
    text['hub.mon.selectAll'] = { zh: '全选', en: 'Select all' }
    text['hub.mon.batchDelete'] = { zh: '批量删除', en: 'Delete' }
    text['hub.mon.results'] = { zh: '采集结果', en: 'Results' }
    text['hub.mon.kpiWorks'] = { zh: '已采作品', en: 'Works collected' }
    text['hub.mon.kpiComments'] = { zh: '已采评论', en: 'Comments collected' }
    text['hub.mon.viewAllComments'] = { zh: '查看全部', en: 'View all' }
    text['hub.mon.kpiErrors'] = { zh: '异常记录', en: 'Errors' }
    text['hub.mon.worksFiles'] = { zh: '作品与本地文件', en: 'Works and local files' }
    text['hub.mon.searchWorks'] = { zh: '搜索标题 / 作者 / ID', en: 'Search title / author / ID' }
    text['hub.mon.downloadStatus'] = { zh: '下载状态', en: 'Download status' }
    text['hub.mon.reusePage'] = { zh: '复用本页素材', en: 'Reuse this page' }
    text['hub.mon.allComments'] = { zh: '全部评论', en: 'All comments' }
    text['hub.mon.downloadPage'] = { zh: '批量下载本页未下载', en: 'Download un-downloaded' }
    text['hub.mon.emptyJobs'] = { zh: '还没有采集任务：在上面填关键词开始采集。', en: 'No collection yet: enter keywords above to start.' }
    text['hub.mon.jobStatus'] = { zh: '状态', en: 'Status' }
    text['hub.mon.deleteTitle'] = { zh: '删除采集任务', en: 'Delete collection task' }
    text['hub.mon.deleteConfirm'] = { zh: '删除采集任务「{keywords}」？', en: 'Delete collection task "{keywords}"?' }
    text['hub.mon.batchDeleteConfirm'] = { zh: '删除所选 {count} 个采集任务？', en: 'Delete {count} selected collection tasks?' }
    text['hub.mon.selectNone'] = { zh: '请先勾选要删除的采集任务', en: 'Select a collection task first' }
    text['hub.mon.selectedCount'] = { zh: '已选 {count} 个', en: '{count} selected' }
    text['hub.mon.unselectAll'] = { zh: '取消全选', en: 'Unselect all' }
    text['hub.mon.mDeleteTitle'] = { zh: '删除监控', en: 'Delete monitor' }
    text['hub.mon.mDeleteConfirm'] = { zh: '删除监控「{name}」？', en: 'Delete monitor "{name}"?' }
    text['hub.mon.clearConfirm'] = { zh: '清空全部已抓取的评论 / 弹幕记录？', en: 'Clear all captured comment / danmaku records?' }

    function collectState (S) {
      if (!S.hubCollect) {
        S.hubCollect = {
          data: null, loading: false, error: '', loadedScope: null, selectedJobs: {},
          form: { platform: '', accountId: '', keywords: '', maxWorks: 20, maxComments: 0, sort: 'default', timeRange: 'all', kind: 'all', downloadMedia: true, includeReplies: false, more: false, minLikes: '', minComments: '', depth: 5, stopPages: 3, quality: 'original', downloadDir: '' },
        }
      }
      return S.hubCollect
    }

    register('collect', function (ctx) {
      var core = hubCore
      var h = core.h
      var t = core.t
      var current = collectState(core.S)
      var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
      if (current.loadedScope !== scope) {
        current.loadedScope = scope
        current.data = null
      }
      if (!current.data) {
        if (!current.loading) {
          current.loading = true
          core.api('hub/collections' + (scope ? '?platform=' + encodeURIComponent(scope) : '')).then(function (data) {
            current.data = data
          }).catch(function (error) {
            current.error = error.message || String(error)
            current.data = { jobs: [], kpi: { works: 0, comments: 0, errors: 0 } }
          }).then(function () {
            current.loading = false
            core.render()
          })
        }
        return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
      }
      var data = current.data
      var kpi = data.kpi || {}
      var form = current.form
      var update = function (key, value) { form[key] = value; core.render() }
      var fieldSeq = 0
      var field = function (label: any, node: any, full?: boolean) {
        fieldSeq += 1
        var fieldId = 'collect-field-' + fieldSeq
        if (node && !node.id) node.id = fieldId
        if (node && typeof node.setAttribute === 'function' && !node.getAttribute('aria-label')) node.setAttribute('aria-label', label)
        return h('div', { class: 'field' + (full ? ' full' : '') }, h('label', { 'for': node && node.id ? node.id : fieldId }, label), node)
      }
      var start = function () {
        var keywords = form.keywords.split(/[\n,，]/).map(function (item) { return item.trim() }).filter(Boolean).slice(0, 20)
        if (!keywords.length) { core.toast(t('modal.required'), 'error'); return }
        core.api('hub/collections', {
          platform: form.platform, accountId: Number(form.accountId) || 0, keywords: keywords,
          maxWorks: form.maxWorks, maxComments: form.maxComments, sort: form.sort, timeRange: form.timeRange,
          kind: form.kind, downloadMedia: form.downloadMedia, includeReplies: form.includeReplies,
          depth: form.depth, stopPages: form.stopPages, minLikes: form.minLikes, minComments: form.minComments,
          quality: form.quality, downloadDir: form.downloadDir,
        }).then(function () {
          core.toast(t('common.saved'), 'ok')
          current.data = null
          core.render()
        }).catch(function (error) {
          core.reportError(t('common.error'), error)
        })
      }
      var platforms = (PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } })
      return h('div', { class: 'panel' },
        h('h3', { style: 'margin:0 0 6px' }, t('hub.mon.collectTitle')),
        h('div', { class: 'form-grid' },
          field(t('hub.mon.keywords'), h('textarea', { rows: 3, value: form.keywords, oninput: function (event) { form.keywords = event.target.value } }), true),
          h('div', { class: 'hint', style: 'margin:-6px 0 6px' }, t('hub.mon.keywordsHint')),
          field(t('hub.mon.account'), h('input', { type: 'text', placeholder: '账号 ID', value: form.accountId, onchange: function (event) { update('accountId', event.target.value) } })),
          field(t('hub.mon.platformLabel'), core.singleSelect([{ value: '', label: '自动（首个已登录账号）' }].concat(platforms), form.platform, function (value) { update('platform', value) })),
          field(t('hub.mon.maxWorks'), h('input', { type: 'number', min: 1, max: 200, value: form.maxWorks, onchange: function (event) { update('maxWorks', Number(event.target.value) || 20) } })),
          field(t('hub.mon.maxComments'), h('input', { type: 'number', min: 0, max: 200, value: form.maxComments, placeholder: t('hub.mon.skipComments'), onchange: function (event) { update('maxComments', Number(event.target.value) || 0) } })),
          field(t('hub.mon.sort'), core.singleSelect([{ value: 'default', label: t('hub.mon.sortDefault') }, { value: 'latest', label: t('hub.mon.sortLatest') }, { value: 'likes', label: t('hub.mon.sortLikes') }], form.sort, function (value) { update('sort', value) })),
          field(t('hub.mon.timeRange'), core.singleSelect([{ value: 'all', label: t('hub.mon.timeAll') }, { value: '1d', label: t('hub.mon.time1d') }, { value: '1w', label: t('hub.mon.time1w') }, { value: '6m', label: t('hub.mon.time6m') }], form.timeRange, function (value) { update('timeRange', value) })),
          field(t('hub.mon.kind'), core.singleSelect([{ value: 'all', label: t('hub.mon.kindAll') }, { value: 'video', label: t('hub.mon.kindVideo') }, { value: 'image', label: t('hub.mon.kindImage') }], form.kind, function (value) { update('kind', value) }))),
        h('div', { class: 'toolbar' },
          h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.mon.downloadMedia'), checked: form.downloadMedia, onchange: function (event) { update('downloadMedia', event.target.checked) } }), t('hub.mon.downloadMedia')),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.mon.includeReplies'), checked: form.includeReplies, onchange: function (event) { update('includeReplies', event.target.checked) } }), t('hub.mon.includeReplies')),
          h('button', { class: 'btn small', onclick: function () { update('more', !form.more) } }, t('hub.mon.more')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { core.setHubNav('settings') } }, t('hub.mon.wechatChannel')),
          h('button', { class: 'btn primary', onclick: start }, t('hub.mon.start'))),
        form.more ? h('div', { class: 'form-grid', style: 'margin-top:8px' },
          field(t('hub.mon.minLikes'), h('input', { type: 'number', min: 0, value: form.minLikes, onchange: function (event) { update('minLikes', event.target.value) } })),
          field(t('hub.mon.minComments'), h('input', { type: 'number', min: 0, value: form.minComments, onchange: function (event) { update('minComments', event.target.value) } })),
          field(t('hub.mon.depth'), h('input', { type: 'number', min: 1, max: 40, value: form.depth, onchange: function (event) { update('depth', Number(event.target.value) || 5) } })),
          field(t('hub.mon.stopPages'), h('input', { type: 'number', min: 1, max: 8, value: form.stopPages, onchange: function (event) { update('stopPages', Number(event.target.value) || 3) } })),
          field(t('hub.mon.quality'), core.singleSelect([{ value: 'original', label: '原画' }, { value: '1080', label: '1080' }, { value: '720', label: '720' }], form.quality, function (value) { update('quality', value) })),
          field(t('hub.mon.downloadDir'), h('input', { type: 'text', placeholder: '默认：数字资产本地仓库', value: form.downloadDir, onchange: function (event) { update('downloadDir', event.target.value) } }))) : null,
        h('h4', { class: 'section-title' }, t('hub.mon.materials')),
        (function () {
          var jobs = data.jobs || []
          if (!current.selectedJobs) current.selectedJobs = {}
          var selectedIds = Object.keys(current.selectedJobs).filter(function (id) { return current.selectedJobs[id] }).map(Number)
          var allSelected = jobs.length > 0 && selectedIds.length >= jobs.length
          var deleteJobs = function (ids) {
            return core.api('hub/collections/delete', { ids: ids }).then(function () {
              ids.forEach(function (id) { delete current.selectedJobs[id] })
              current.data = null
              core.toast(t('common.deleted'), 'ok')
              core.render()
            }).catch(function (error) {
              core.reportError(t('common.error'), error)
            })
          }
          return h('div', null,
            h('div', { class: 'toolbar' },
              h('button', { class: 'btn small', disabled: !jobs.length, onclick: function () {
                if (allSelected) {
                  jobs.forEach(function (job) { delete current.selectedJobs[job.id] })
                } else {
                  jobs.forEach(function (job) { current.selectedJobs[job.id] = true })
                }
                core.render()
              } }, allSelected ? t('hub.mon.unselectAll') : t('hub.mon.selectAll')),
              h('button', { class: 'btn small danger', disabled: !selectedIds.length, onclick: function () {
                if (!selectedIds.length) { core.toast(t('hub.mon.selectNone'), 'error'); return }
                core.confirmDialog(t('hub.mon.batchDelete'), t('hub.mon.batchDeleteConfirm', { count: selectedIds.length })).then(function (yes) {
                  if (!yes) return
                  deleteJobs(selectedIds)
                })
              } }, t('hub.mon.batchDelete')),
              selectedIds.length ? h('span', { class: 'muted' }, t('hub.mon.selectedCount', { count: selectedIds.length })) : null),
            jobs.length ? jobs.map(function (job) {
              var keywords = (job.keywords || []).join('、')
              return h('article', { class: 'feature-card', style: 'margin-bottom:8px' },
                h('div', { class: 'toolbar' },
                  h('input', { type: 'checkbox', 'aria-label': t('hub.mon.selectJob'), checked: Boolean(current.selectedJobs[job.id]), onchange: function (event) {
                    if (event.target.checked) current.selectedJobs[job.id] = true
                    else delete current.selectedJobs[job.id]
                    core.render()
                  } }),
                  core.badge(job.status, job.status === 'DONE' ? 'green' : job.status === 'FAILED' ? 'orange' : 'sky'),
                  h('strong', null, keywords.slice(0, 50)),
                  h('span', { class: 'muted' }, job.platform || ''),
                  h('div', { class: 'spacer' }),
                  h('span', { class: 'muted' }, t('hub.mon.kpiWorks') + ' ' + (job.foundWorks || 0) + ' · ' + t('hub.mon.kpiComments') + ' ' + (job.foundComments || 0)),
                  h('button', { class: 'btn small', onclick: function () { current.detail = job; core.render() } }, t('hub.leads.detail')),
                  h('button', { class: 'btn small danger', onclick: function () {
                    core.confirmDialog(t('hub.mon.deleteTitle'), t('hub.mon.deleteConfirm', { keywords: keywords })).then(function (yes) {
                      if (!yes) return
                      deleteJobs([job.id])
                    })
                  } }, t('hub.sn.delete'))))
            }) : h('div', { class: 'notice' }, t('hub.mon.emptyJobs')))
        })(),
        current.detail
          ? h('div', { class: 'panel', style: 'margin-top:8px' },
            h('div', { class: 'toolbar' }, h('strong', null, '采集任务 #' + current.detail.id), h('div', { class: 'spacer' }),
              h('button', { class: 'btn small', onclick: function () { current.detail = null; core.render() } }, t('common.close'))),
            h('div', { class: 'muted' }, '平台 ' + (current.detail.platform || '自动') + ' · 关键词 ' + (current.detail.keywords || []).join('、')),
            h('div', { class: 'muted' }, '单关键词上限 ' + current.detail.maxWorksPerKeyword + ' · 评论上限 ' + current.detail.maxComments + ' · 下载媒体 ' + (current.detail.downloadMedia ? '是' : '否')),
            h('div', { class: 'muted' }, '状态 ' + current.detail.status + ' · 找到作品 ' + current.detail.foundWorks + ' · 评论 ' + current.detail.foundComments + ' · 创建于 ' + String(current.detail.createdAt || '').slice(0, 19).replace('T', ' ')))
          : null,
        h('h4', { class: 'section-title' }, t('hub.mon.results')),
        h('div', { class: 'stat-grid' },
          core.statCard(t('hub.mon.kpiWorks'), String(kpi.works || 0)),
          core.statCard(t('hub.mon.kpiComments'), String(kpi.comments || 0), t('hub.mon.viewAllComments')),
          core.statCard(t('hub.mon.kpiErrors'), String(kpi.errors || 0))),
        current.error ? h('div', { class: 'notice error' }, current.error) : null)
    })

    // ---------------- 主页作品监控 ----------------
    text['hub.mon.mTitle'] = { zh: '主页作品监控', en: 'Profile work monitor' }
    text['hub.mon.mNew'] = { zh: '新建主页作品监控', en: 'New profile monitor' }
    text['hub.mon.mNewHint'] = { zh: '定期检查主页更新，发现新作品时可自动下载。', en: 'Check profile updates and auto-download new works.' }
    text['hub.mon.mTarget'] = { zh: '创作者主页 / 完整分享文案 / sec_uid', en: 'Profile / share text / sec_uid' }
    text['hub.mon.mTargetHint'] = { zh: '支持完整分享文案、主页长链、平台短链或用户 ID', en: 'Share text, profile long link, short link or user ID' }
    text['hub.mon.mIdentify'] = { zh: '识别', en: 'Detect' }
    text['hub.mon.mBatchImport'] = { zh: '多行批量导入', en: 'Batch import' }
    text['hub.mon.mFrequency'] = { zh: '检查频率', en: 'Frequency' }
    text['hub.mon.mHistory'] = { zh: '首次查看历史作品', en: 'First-time history' }
    text['hub.mon.mHistoryFollow'] = { zh: '跟随全局设置', en: 'Follow global' }
    text['hub.mon.mHistoryNone'] = { zh: '不下载', en: 'Do not download' }
    text['hub.mon.mHistory5'] = { zh: '最近 5 条', en: 'Latest 5' }
    text['hub.mon.mHistory20'] = { zh: '最近 20 条', en: 'Latest 20' }
    text['hub.mon.mHistoryAll'] = { zh: '尽可能全量', en: 'As much as possible' }
    text['hub.mon.mScope'] = { zh: '自动下载范围', en: 'Download scope' }
    text['hub.mon.mScopeAll'] = { zh: '全部作品', en: 'All works' }
    text['hub.mon.mScopeVideo'] = { zh: '仅视频', en: 'Video only' }
    text['hub.mon.mScopeImage'] = { zh: '仅图集', en: 'Gallery only' }
    text['hub.mon.mScopeRecord'] = { zh: '仅记录，不下载', en: 'Record only' }
    text['hub.mon.mNotify'] = { zh: '通知渠道与内容设置', en: 'Notify channels and content' }
    text['hub.mon.mStart'] = { zh: '开始监控', en: 'Start monitoring' }
    text['hub.mon.mSearch'] = { zh: '搜索监控对象', en: 'Search monitor' }
    text['hub.mon.mExcel'] = { zh: '导出 Excel', en: 'Export Excel' }
    text['hub.mon.mToggleOn'] = { zh: '启用', en: 'Enable' }
    text['hub.mon.mToggleOff'] = { zh: '暂停', en: 'Pause' }
    text['hub.mon.mDelete'] = { zh: '删除', en: 'Delete' }
    text['hub.mon.mColObject'] = { zh: '监控对象', en: 'Target' }
    text['hub.mon.mColGroup'] = { zh: '分组 · 标签', en: 'Group · tags' }
    text['hub.mon.mColCaptured'] = { zh: '已采记录', en: 'Captured' }
    text['hub.mon.mColInterval'] = { zh: '检查间隔', en: 'Interval' }
    text['hub.mon.mColPolicy'] = { zh: '抓取与下载策略', en: 'Policy' }
    text['hub.mon.mColLast'] = { zh: '上次扫描', en: 'Last scan' }
    text['hub.mon.mColStatus'] = { zh: '状态', en: 'Status' }
    text['hub.mon.mColOps'] = { zh: '操作', en: 'Actions' }
    text['hub.mon.mRecords'] = { zh: '作品记录', en: 'Work records' }
    text['hub.mon.mGallery'] = { zh: '封面画廊', en: 'Gallery' }
    text['hub.mon.mCompact'] = { zh: '紧凑表格', en: 'Compact table' }
    text['hub.mon.mSearchWorks'] = { zh: '搜索作品描述 / ID（逗号分隔多词 OR 筛选）', en: 'Search description / ID (comma = OR)' }
    text['hub.mon.mType'] = { zh: '类型', en: 'Type' }
    text['hub.mon.mSort'] = { zh: '排序', en: 'Sort' }
    text['hub.mon.mSortRecent'] = { zh: '最近抓取', en: 'Recent' }
    text['hub.mon.mSortOld'] = { zh: '最早抓取', en: 'Oldest' }
    text['hub.mon.mSortPubNew'] = { zh: '最新发布', en: 'Newest published' }
    text['hub.mon.mSortPubOld'] = { zh: '最早发布', en: 'Oldest published' }
    text['hub.mon.mSortLikes'] = { zh: '点赞最多', en: 'Most liked' }
    text['hub.mon.mSortComments'] = { zh: '评论最多', en: 'Most commented' }
    text['hub.mon.mSelectAll'] = { zh: '全选', en: 'Select all' }
    text['hub.mon.mReuse'] = { zh: '复用所选', en: 'Reuse' }
    text['hub.mon.mExtract'] = { zh: '批量提文案', en: 'Extract transcripts' }
    text['hub.mon.mDownload'] = { zh: '批量下载', en: 'Download' }
    text['hub.mon.mBatchDelete'] = { zh: '批量删除', en: 'Delete' }
    text['hub.mon.mPage'] = { zh: '每页', en: 'Per page' }
    text['hub.mon.mFirst'] = { zh: '第一页', en: 'First' }
    text['hub.mon.mPrev'] = { zh: '上一页', en: 'Prev' }
    text['hub.mon.mNext'] = { zh: '下一页', en: 'Next' }
    text['hub.mon.mLast'] = { zh: '最后一页', en: 'Last' }
    text['hub.mon.mJump'] = { zh: '跳至', en: 'Go to' }
    text['hub.mon.mJumpGo'] = { zh: '确定', en: 'Go' }

    function monitorState (S) {
      if (!S.hubMonitor) S.hubMonitor = { data: null, total: 0, works: null, worksTotal: 0, view: 'list', form: false, gallery: true, keyword: '', page: 1, pageSize: 20, selected: {}, error: '', loadedScope: null }
      return S.hubMonitor
    }

    register('monitor', function (ctx) {
      var core = hubCore
      var h = core.h
      var t = core.t
      var current = monitorState(core.S)
      var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
      if (current.loadedScope !== scope) {
        current.loadedScope = scope
        current.data = null
        current.works = null
      }
      var reload = function () { current.data = null; current.works = null; core.render() }
      if (!current.data) {
        core.api('hub/monitors?kind=PROFILE' + (scope ? '&platform=' + encodeURIComponent(scope) : '')).then(function (data) {
          current.data = data.items || []
          current.total = data.total || 0
          core.render()
        }).catch(function (error) {
          current.data = []
          current.error = error.message || String(error)
          core.render()
        })
        return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
      }
      var list = current.data.filter(function (row) { return !current.keyword || (row.targetName + ' ' + row.target).indexOf(current.keyword) >= 0 })
      var works = current.works || []
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('hub.mon.mTitle')),
          h('div', { class: 'spacer' }),
          h('input', { type: 'search', placeholder: t('hub.mon.mSearch'), 'aria-label': t('hub.mon.mSearch'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } }),
          h('button', { class: 'btn small', onclick: function () {
            core.downloadText('monitors.csv', [['监控对象', '间隔', '已采']].concat(list.map(function (row) { return [row.targetName, row.frequency, row.downloaded] })).map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
          } }, t('hub.mon.mExcel')),
          h('button', { class: 'btn small primary', onclick: function () { monitorForm(core, reload) } }, t('hub.mon.mNew'))),
        current.error ? h('div', { class: 'notice error' }, current.error) : null,
        list.length ? core.table([
          { title: t('hub.mon.mColObject'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.targetName), h('div', { class: 'muted' }, (row.platform || '') + ' · ' + row.target)) } },
          { title: t('hub.mon.mColGroup'), render: function (row) { return [row.group, (row.tags || []).join('/')].filter(Boolean).join(' · ') || '—' } },
          { title: t('hub.mon.mColCaptured'), render: function (row) { return String(row.downloaded || 0) } },
          { title: t('hub.mon.mColInterval'), render: function (row) { return row.frequency } },
          { title: t('hub.mon.mColPolicy'), render: function (row) { return '自动下载' } },
          { title: t('hub.mon.mColLast'), render: function (row) { return (row.lastScanAt || '').slice(0, 16) || '—' } },
          { title: t('hub.mon.mColStatus'), render: function (row) { return core.badge(row.status === 'RUNNING' ? '运行中' : '已暂停', row.status === 'RUNNING' ? 'green' : 'gray') } },
          { title: t('hub.mon.mColOps'), render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { core.api('hub/monitors/toggle', { id: row.id }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, row.status === 'RUNNING' ? t('hub.mon.mToggleOff') : t('hub.mon.mToggleOn')),
              h('button', { class: 'btn small', onclick: function () { loadWorks(core, current, row.id) } }, t('hub.mon.mRecords')),
              h('button', { class: 'btn small danger', onclick: function () {
                core.confirmDialog(t('hub.mon.mDeleteTitle'), t('hub.mon.mDeleteConfirm', { name: row.targetName || row.target || ('#' + row.id) })).then(function (yes) {
                  if (!yes) return
                  core.api('hub/monitors/delete', { ids: [row.id] }).then(function () {
                    core.toast(t('common.deleted'), 'ok')
                    reload()
                  }).catch(function (error) { core.reportError(t('common.error'), error) })
                })
              } }, t('hub.mon.mDelete')))
          } },
        ], list) : h('div', { class: 'notice' }, t('hub.mon.emptyJobs')),
        h('h4', { class: 'section-title' }, t('hub.mon.mRecords')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'tab' + (current.gallery ? ' active' : ''), onclick: function () { current.gallery = true; core.render() } }, t('hub.mon.mGallery')),
          h('button', { class: 'tab' + (!current.gallery ? ' active' : ''), onclick: function () { current.gallery = false; core.render() } }, t('hub.mon.mCompact')),
          h('input', { type: 'search', placeholder: t('hub.mon.mSearchWorks'), 'aria-label': t('hub.mon.mSearchWorks'), value: current.keyword, onchange: function (event) { current.keyword = event.target.value.trim(); core.render() } })),
        works.length ? (current.gallery
          ? h('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:8px' }, works.map(function (row) {
            return h('article', { class: 'panel' },
              h('strong', null, (row.title || '作品').slice(0, 40)),
              h('div', { class: 'muted' }, row.author + ' · 赞 ' + row.likes + ' · 评 ' + row.comments),
              h('div', { class: 'toolbar', style: 'margin-top:6px' },
                h('button', { class: 'btn small', onclick: function () { core.api('hub/works/download', { ids: [row.id] }).then(reload).catch(function (error) { core.reportError(t('common.error'), error) }) } }, t('hub.mon.mDownload'))))
          }))
          : core.table([
            { title: '作品', render: function (row) { return (row.title || '').slice(0, 50) } },
            { title: '作者', render: function (row) { return row.author } },
            { title: '赞', render: function (row) { return String(row.likes) } },
            { title: '评', render: function (row) { return String(row.comments) } },
            { title: '状态', render: function (row) { return row.downloadStatus } },
          ], works)) : h('div', { class: 'notice' }, t('hub.mon.emptyJobs')))
    })

    function loadWorks (core, current, monitorId) {
      core.api('hub/works?monitorId=' + monitorId + '&page=1&pageSize=' + current.pageSize).then(function (data) {
        current.works = data.items || []
        current.worksTotal = data.total || 0
        core.render()
      }).catch(function (error) { core.reportError(core.t('common.error'), error) })
    }

    function monitorForm (core, done) {
      var t = core.t
      core.openForm({
        title: t('hub.mon.mNew'),
        notice: t('hub.mon.mNewHint'),
        submitText: t('hub.mon.mStart'),
        fields: [
          { name: 'target', label: t('hub.mon.mTarget'), required: true, hint: t('hub.mon.mTargetHint') },
          { name: 'platform', label: '平台', type: 'select', options: (PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } }) },
          { name: 'accountId', label: t('hub.mon.account') },
          { name: 'frequency', label: t('hub.mon.mFrequency'), value: '每 5 分钟' },
          { name: 'history', label: t('hub.mon.mHistory'), type: 'select', value: 'follow', options: [
            { value: 'follow', label: t('hub.mon.mHistoryFollow') }, { value: 'none', label: t('hub.mon.mHistoryNone') },
            { value: '5', label: t('hub.mon.mHistory5') }, { value: '20', label: t('hub.mon.mHistory20') }, { value: 'all', label: t('hub.mon.mHistoryAll') }] },
          { name: 'downloadScope', label: t('hub.mon.mScope'), type: 'select', value: 'all', options: [
            { value: 'all', label: t('hub.mon.mScopeAll') }, { value: 'video', label: t('hub.mon.mScopeVideo') },
            { value: 'image', label: t('hub.mon.mScopeImage') }, { value: 'record', label: t('hub.mon.mScopeRecord') }] },
          { name: 'alias', label: '别名' },
          { name: 'group', label: '分组名' },
          { name: 'tags', label: '标签（逗号分隔）' },
        ],
        onSubmit: function (values) {
          return core.api('hub/monitors', {
            kind: 'PROFILE', platform: values.platform, accountId: Number(values.accountId) || 0,
            target: values.target, frequency: values.frequency, history: values.history,
            downloadScope: values.downloadScope, alias: values.alias, group: values.group,
            tags: String(values.tags || '').split(/[,，\s]+/).filter(Boolean),
          }).then(function () { core.toast(core.t('common.saved'), 'ok'); done() })
        },
      })
    }

    // ---------------- 评论监控 / 弹幕监控 ----------------
    text['hub.mon.cNew'] = { zh: '添加评论监控 · 盯视频或账号的评论区', en: 'Add comment monitor' }
    text['hub.mon.cNewD'] = { zh: '添加弹幕监控 · 监控视频内时间点弹幕，不是评论区评论', en: 'Add danmaku monitor · in-video timed danmaku, not comments' }
    text['hub.mon.cTarget'] = { zh: '作品 / 创作者主页 / 完整分享文案 / ID', en: 'Work / profile / share text / ID' }
    text['hub.mon.cObjectType'] = { zh: '监控对象类型', en: 'Target type' }
    text['hub.mon.cAuto'] = { zh: '自动识别', en: 'Auto detect' }
    text['hub.mon.cSingle'] = { zh: '单条视频·作品', en: 'Single work' }
    text['hub.mon.cAccountRecent'] = { zh: '账号近期作品', en: 'Recent works' }
    text['hub.mon.cSource'] = { zh: '评论来源', en: 'Comment source' }
    text['hub.mon.cSourcePublic'] = { zh: '公开评论区', en: 'Public comments' }
    text['hub.mon.cSourceCreator'] = { zh: '创作中心（抖音）', en: 'Creator center (Douyin)' }
    text['hub.mon.cFrequency'] = { zh: '检查频率', en: 'Frequency' }
    text['hub.mon.cRecentWorks'] = { zh: '近期作品数', en: 'Recent works' }
    text['hub.mon.cWorkRange'] = { zh: '作品时间范围', en: 'Work time range' }
    text['hub.mon.cDepth'] = { zh: '评论抓取深度', en: 'Comment depth' }
    text['hub.mon.cDepthShallow'] = { zh: '浅', en: 'Shallow' }
    text['hub.mon.cDepthNormal'] = { zh: '标准', en: 'Standard' }
    text['hub.mon.cDepthDeep'] = { zh: '深度', en: 'Deep' }
    text['hub.mon.cDepthMax'] = { zh: '最大', en: 'Max' }
    text['hub.mon.cBaseline'] = { zh: '首次扫描策略', en: 'First scan' }
    text['hub.mon.cBaselineHistory'] = { zh: '入库历史评论', en: 'Import history' }
    text['hub.mon.cBaselineOnly'] = { zh: '仅建立基线', en: 'Baseline only' }
    text['hub.mon.cFreshness'] = { zh: '评论发表时效', en: 'Comment freshness' }
    text['hub.mon.cLevel'] = { zh: '评论层级', en: 'Comment level' }
    text['hub.mon.cLevelAll'] = { zh: '全部', en: 'All' }
    text['hub.mon.cLevel1'] = { zh: '仅一级', en: 'Top level' }
    text['hub.mon.cLevel2'] = { zh: '仅二级', en: 'Replies' }
    text['hub.mon.cExcludeAuthor'] = { zh: '排除作者本人评论/回复', en: 'Exclude author' }
    text['hub.mon.cInclude'] = { zh: '必须包含关键词', en: 'Include keywords' }
    text['hub.mon.cExclude'] = { zh: '排除关键词', en: 'Exclude keywords' }
    text['hub.mon.cStart'] = { zh: '开始监控评论', en: 'Start comment monitor' }
    text['hub.mon.dStart'] = { zh: '开始监控弹幕', en: 'Start danmaku monitor' }
    text['hub.mon.dTip'] = { zh: '自己的抖音视频可选择「创作中心」；首次扫描会建立历史基线，后续只推送新增弹幕。', en: 'For your own Douyin videos choose Creator center; the first scan builds a baseline, later only new danmaku are pushed.' }
    text['hub.mon.dSource'] = { zh: '弹幕来源', en: 'Danmaku source' }
    text['hub.mon.dSourcePublic'] = { zh: '公开视频播放页', en: 'Public video page' }
    text['hub.mon.dSourceCreator'] = { zh: '创作中心', en: 'Creator center' }
    text['hub.mon.dPlayAccount'] = { zh: '播放页账号（可选）', en: 'Playback account (optional)' }
    text['hub.mon.dRounds'] = { zh: '弹幕加载轮次', en: 'Load rounds' }
    text['hub.mon.dStartSec'] = { zh: '视频内起点（秒）', en: 'Start (s)' }
    text['hub.mon.dEndSec'] = { zh: '视频内终点（秒）', en: 'End (s)' }
    text['hub.mon.dStep'] = { zh: '时间轴扫描步长', en: 'Scan step' }
    text['hub.mon.dMinLikes'] = { zh: '最少点赞数', en: 'Min likes' }
    text['hub.mon.dMinText'] = { zh: '最短文本长度', en: 'Min text length' }
    text['hub.mon.dMaxText'] = { zh: '最长文本长度', en: 'Max text length' }
    text['hub.mon.dPerRound'] = { zh: '单轮入库上限', en: 'Per round cap' }
    text['hub.mon.dKeep'] = { zh: '总保留上限', en: 'Retention cap' }
    text['hub.mon.cClear'] = { zh: '清空评论', en: 'Clear comments' }
    text['hub.mon.dClear'] = { zh: '清空弹幕', en: 'Clear danmaku' }
    text['hub.mon.cColComment'] = { zh: '评论', en: 'Comment' }
    text['hub.mon.cColTask'] = { zh: '来源任务', en: 'Task' }
    text['hub.mon.cColUser'] = { zh: '用户', en: 'User' }
    text['hub.mon.cColLikes'] = { zh: '赞', en: 'Likes' }
    text['hub.mon.cColTime'] = { zh: '抓取 · 评论时间', en: 'Captured · commented' }
    text['hub.mon.dColText'] = { zh: '弹幕', en: 'Danmaku' }
    text['hub.mon.dColPosition'] = { zh: '视频内时间', en: 'In-video time' }
    text['hub.mon.dColChannel'] = { zh: '获取渠道', en: 'Channel' }
    text['hub.mon.dColTime'] = { zh: '抓取 · 发送时间', en: 'Captured · sent' }
    text['hub.mon.dSortAsc'] = { zh: '视频内时间正序', en: 'Time ascending' }
    text['hub.mon.dSortDesc'] = { zh: '视频内时间倒序', en: 'Time descending' }

    function watchView (kind, key, titleKey, tipKey, startKey) {
      return function (ctx) {
        var core = hubCore
        var h = core.h
        var t = core.t
        var S = core.S
        var stateKey = 'hub' + kind
        if (!S[stateKey]) S[stateKey] = { data: null, form: false, records: [], loadedScope: null }
        var current = S[stateKey]
        var scope = (ctx && ctx.platform && ctx.platform !== 'all') ? ctx.platform : ''
        if (current.loadedScope !== scope) {
          current.loadedScope = scope
          current.data = null
        }
        if (!current.data) {
          core.api('hub/' + key + (scope ? '?platform=' + encodeURIComponent(scope) : '')).then(function (data) {
            current.data = data.watches || []
            current.records = data.records || []
            core.render()
          }).catch(function (error) {
            current.data = []
            core.reportError(t('common.error'), error)
            core.render()
          })
          return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
        }
        var watches = current.data
        return h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('h3', { style: 'margin:0' }, t(titleKey)),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small primary', onclick: function () { openWatchForm(core, kind, startKey, function () { current.data = null; core.render() }) } }, t(startKey))),
          kind === 'Danmaku' ? h('div', { class: 'notice' }, t(tipKey)) : null,
          watches.length ? core.table([
            { title: t('hub.mon.mColObject'), render: function (row) { return (row.targetName || row.target) + ' · ' + (row.platform || '') } },
            { title: t('hub.mon.mColInterval'), render: function (row) { return row.frequency } },
            { title: t('hub.mon.mColStatus'), render: function (row) { return row.status === 'RUNNING' ? '运行中' : '已暂停' } },
            { title: t('hub.mon.mColOps'), render: function (row) {
              return h('div', { class: 'toolbar', style: 'margin:0' },
                h('button', { class: 'btn small', onclick: function () { core.api('hub/monitors/toggle', { id: row.id }).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) }) } }, row.status === 'RUNNING' ? '暂停' : '启用'),
                h('button', { class: 'btn small danger', onclick: function () {
                  core.confirmDialog(t('hub.mon.mDeleteTitle'), t('hub.mon.mDeleteConfirm', { name: row.targetName || row.target || ('#' + row.id) })).then(function (yes) {
                    if (!yes) return
                    core.api('hub/monitors/delete', { ids: [row.id] }).then(function () { current.data = null; core.toast(t('common.deleted'), 'ok'); core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
                  })
                } }, t('common.delete')))
            } },
          ], watches) : h('div', { class: 'notice' }, t('common.none')),
          h('div', { class: 'toolbar', style: 'margin-top:10px' },
            h('button', { class: 'btn small danger', onclick: function () {
              core.confirmDialog(t(kind === 'Danmaku' ? 'hub.mon.dClear' : 'hub.mon.cClear'), t('hub.mon.clearConfirm')).then(function (yes) {
                if (!yes) return
                core.api('hub/' + key + '/clear', {}).then(function () { current.data = null; core.render() }).catch(function (error) { core.reportError(t('common.error'), error) })
              })
            } }, t(kind === 'Danmaku' ? 'hub.mon.dClear' : 'hub.mon.cClear')),
            kind === 'Danmaku' ? (function () {
              var sortSelect = core.singleSelect([{ value: 'asc', label: t('hub.mon.dSortAsc') }, { value: 'desc', label: t('hub.mon.dSortDesc') }], 'asc', function () {})
              sortSelect.setAttribute('aria-label', t('hub.mon.mSort'))
              return sortSelect
            })() : null))
      }
    }

    function openWatchForm (core, kind, startKey, done) {
      var t = core.t
      var fields: any[] = [
        { name: 'target', label: t('hub.mon.cTarget'), required: true },
        { name: 'platform', label: '平台', type: 'select', options: (PLATFORMS || []).map(function (item) { return { value: item.key, label: item.label } }) },
        { name: 'accountId', label: t('hub.mon.account') },
        { name: 'frequency', label: t('hub.mon.cFrequency'), value: kind === 'Danmaku' ? '每 10 分钟' : '每 5 分钟' },
        { name: 'alias', label: '别名' },
        { name: 'group', label: '分组名' },
        { name: 'tags', label: '标签（逗号分隔）' },
      ]
      if (kind === 'Comment') {
        fields.push(
          { name: 'objectType', label: t('hub.mon.cObjectType'), type: 'select', value: 'auto', options: [{ value: 'auto', label: t('hub.mon.cAuto') }, { value: 'single', label: t('hub.mon.cSingle') }, { value: 'account', label: t('hub.mon.cAccountRecent') }] },
          { name: 'source', label: t('hub.mon.cSource'), type: 'select', value: 'public', options: [{ value: 'public', label: t('hub.mon.cSourcePublic') }, { value: 'creator', label: t('hub.mon.cSourceCreator') }] },
          { name: 'recentWorks', label: t('hub.mon.cRecentWorks'), value: '10' },
          { name: 'depth', label: t('hub.mon.cDepth'), type: 'select', value: 'normal', options: [{ value: 'shallow', label: t('hub.mon.cDepthShallow') }, { value: 'normal', label: t('hub.mon.cDepthNormal') }, { value: 'deep', label: t('hub.mon.cDepthDeep') }, { value: 'max', label: t('hub.mon.cDepthMax') }] },
          { name: 'baseline', label: t('hub.mon.cBaseline'), type: 'select', value: 'history', options: [{ value: 'history', label: t('hub.mon.cBaselineHistory') }, { value: 'only', label: t('hub.mon.cBaselineOnly') }] },
          { name: 'level', label: t('hub.mon.cLevel'), type: 'select', value: 'all', options: [{ value: 'all', label: t('hub.mon.cLevelAll') }, { value: '1', label: t('hub.mon.cLevel1') }, { value: '2', label: t('hub.mon.cLevel2') }] },
          { name: 'excludeAuthor', label: t('hub.mon.cExcludeAuthor'), type: 'checkbox', value: true },
          { name: 'include', label: t('hub.mon.cInclude') },
          { name: 'exclude', label: t('hub.mon.cExclude') })
      } else {
        fields.push(
          { name: 'objectType', label: t('hub.mon.cObjectType'), type: 'select', value: 'auto', options: [{ value: 'auto', label: t('hub.mon.cAuto') }, { value: 'single', label: t('hub.mon.cSingle') }, { value: 'account', label: t('hub.mon.cAccountRecent') }] },
          { name: 'source', label: t('hub.mon.dSource'), type: 'select', value: 'public', options: [{ value: 'public', label: t('hub.mon.dSourcePublic') }, { value: 'creator', label: t('hub.mon.dSourceCreator') }] },
          { name: 'rounds', label: t('hub.mon.dRounds'), value: '3' },
          { name: 'startSec', label: t('hub.mon.dStartSec'), value: '0' },
          { name: 'endSec', label: t('hub.mon.dEndSec'), value: '' },
          { name: 'minLikes', label: t('hub.mon.dMinLikes'), value: '0' },
          { name: 'minText', label: t('hub.mon.dMinText'), value: '1' },
          { name: 'maxText', label: t('hub.mon.dMaxText'), value: '120' },
          { name: 'perRound', label: t('hub.mon.dPerRound'), value: '200' },
          { name: 'keep', label: t('hub.mon.dKeep'), value: '2000' })
      }
      core.openForm({
        title: t(kind === 'Danmaku' ? 'hub.mon.cNewD' : 'hub.mon.cNew'),
        submitText: t(startKey),
        fields: fields,
        onSubmit: function (values) {
          return core.api('hub/monitors', Object.assign({ kind: kind === 'Danmaku' ? 'DANMAKU' : 'COMMENT', accountId: Number(values.accountId) || 0, tags: String(values.tags || '').split(/[,，\s]+/).filter(Boolean) }, values)).then(function () {
            core.toast(core.t('common.saved'), 'ok')
            done()
          })
        },
      })
    }

    register('comments', watchView('Comment', 'comments', 'hub.mon.cNew', '', 'hub.mon.cStart'))
    register('danmaku', watchView('Danmaku', 'danmaku', 'hub.mon.dColText', 'hub.mon.dTip', 'hub.mon.dStart'))

    // ---------------- 采集方案 ----------------

    text['hub.cb.title'] = { zh: '采集方案', en: 'Collection brief' }
    text['hub.cb.hint'] = { zh: '提交前先检查链接与意图，确认报价后再开始；每步后由你决定是否继续。', en: 'Check link and intent first; start only after confirming the quote; decide after each step.' }
    text['hub.cb.url'] = { zh: '作品 / 主页链接', en: 'Work or profile link' }
    text['hub.cb.intent'] = { zh: '采集意图', en: 'Intent' }
    text['hub.cb.inspect'] = { zh: '检查链接', en: 'Inspect link' }
    text['hub.cb.count'] = { zh: '数量（条）', en: 'Count' }
    text['hub.cb.pages'] = { zh: '页数', en: 'Pages' }
    text['hub.cb.quote'] = { zh: '生成报价', en: 'Quote' }
    text['hub.cb.settle'] = { zh: '结算退差', en: 'Settle' }
    text['hub.cb.precharged'] = { zh: '预扣点数', en: 'Precharged' }
    text['hub.cb.collected'] = { zh: '实采条数', en: 'Collected' }
    text['hub.cb.errorCode'] = { zh: '错误码（如 AUTH_EXPIRED / TIMEOUT）', en: 'Error code (e.g. AUTH_EXPIRED / TIMEOUT)' }
    text['hub.cb.dispose'] = { zh: '查询处置', en: 'Look up' }
    text['hub.cb.pageType'] = { zh: '页面类型判定（只影响能否提口播）', en: 'Page type (affects transcripts only)' }
    text['hub.cb.intent.work'] = { zh: '单条作品互动数', en: 'Engagement on a single work' }
    text['hub.cb.intent.profile'] = { zh: '博主主页作品', en: 'Creator profile works' }
    text['hub.cb.intent.search'] = { zh: '关键词搜索', en: 'Keyword search' }
    text['hub.cb.intent.comments'] = { zh: '评论', en: 'Comments' }
    text['hub.cb.intent.hot'] = { zh: '热榜', en: 'Hot list' }
    text['hub.cb.intent.transcript'] = { zh: '视频口播转写', en: 'Video transcript' }
    text['hub.cb.intent.shop'] = { zh: '电商商品', en: 'Shop products' }
    text['hub.cb.unknownPlatform'] = { zh: '未知平台', en: 'Unknown platform' }
    text['hub.cb.pending'] = { zh: '待处理', en: 'Needs attention' }
    text['hub.cb.ready'] = { zh: '可提交', en: 'Ready to submit' }
    text['hub.cb.matched'] = { zh: '链接与意图匹配。', en: 'The link matches the intent.' }
    text['hub.cb.billingUnit'] = { zh: '计费单位：', en: 'Billing unit: ' }
    text['hub.cb.points'] = { zh: '点', en: ' credits' }
    text['hub.cb.estimatePrecharge'] = { zh: '预估 / 预扣：', en: 'Estimate / precharge: ' }
    text['hub.cb.colon'] = { zh: '：', en: ': ' }

    var INTENTS = [
      { value: 'work', labelKey: 'hub.cb.intent.work' }, { value: 'profile', labelKey: 'hub.cb.intent.profile' },
      { value: 'search', labelKey: 'hub.cb.intent.search' }, { value: 'comments', labelKey: 'hub.cb.intent.comments' },
      { value: 'hot', labelKey: 'hub.cb.intent.hot' }, { value: 'transcript', labelKey: 'hub.cb.intent.transcript' }, { value: 'shop', labelKey: 'hub.cb.intent.shop' },
    ]

    function briefState (S) {
      if (!S.hubCollectionBrief) S.hubCollectionBrief = { url: '', intent: 'work', count: '50', pages: '1', link: null, quote: null, settlement: null, error: null, pageType: null, busy: false }
      return S.hubCollectionBrief
    }

    register('collection-brief', function () {
      var core = hubCore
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

      var intentOptions = INTENTS.map(function (item) { return { value: item.value, label: t(item.labelKey) } })
      var intentSelect = core.singleSelect(intentOptions, current.intent, function (value) { current.intent = value })
      intentSelect.setAttribute('aria-label', t('hub.cb.intent'))
      var toolbar = h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
        h('input', { type: 'url', placeholder: t('hub.cb.url'), 'aria-label': t('hub.cb.url'), value: current.url, style: 'flex:1;min-width:240px',
          oninput: function (event) { current.url = event.target.value } }),
        intentSelect,
        h('button', { class: 'btn primary', disabled: current.busy, onclick: function () {
          run('collection-brief/match', { url: current.url, intent: current.intent }, function (result) {
            current.link = result.link
            current.pageType = null
          })
        } }, t('hub.cb.inspect')))

      var linkBox = null
      if (current.link) {
        var info = current.link
        linkBox = h('div', { class: 'panel', style: 'margin-top:12px' },
          h('div', { class: 'toolbar' },
            h('strong', null, (info.platform || t('hub.cb.unknownPlatform')) + ' · ' + info.kind + (info.id ? ' · ' + info.id : '')),
            core.badge(info.issues.length ? t('hub.cb.pending') : t('hub.cb.ready'), info.issues.length ? 'orange' : 'green')),
          info.issues.length ? h('ul', { class: 'notice warn' }, info.issues.map(function (issue) { return h('li', null, issue) })) : h('div', { class: 'muted' }, t('hub.cb.matched')),
          h('div', { class: 'toolbar', style: 'margin-top:8px' },
            h('button', { class: 'btn small', onclick: function () {
              run('collection-brief/page-type', { url: current.url }, function (result) { current.pageType = result })
            } }, t('hub.cb.pageType'))),
          current.pageType ? h('div', { class: 'muted' }, current.pageType.type + t('hub.cb.colon') + current.pageType.reason) : null)
      }

      var quoteBox = h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h4', null, t('hub.cb.quote')),
        h('div', { class: 'toolbar' },
          h('div', { class: 'field' }, h('label', null, t('hub.cb.count')),
            h('input', { type: 'number', min: 1, 'aria-label': t('hub.cb.count'), value: current.count, oninput: function (event) { current.count = event.target.value } })),
          h('div', { class: 'field' }, h('label', null, t('hub.cb.pages')),
            h('input', { type: 'number', min: 1, 'aria-label': t('hub.cb.pages'), value: current.pages, oninput: function (event) { current.pages = event.target.value } })),
          h('button', { class: 'btn primary', disabled: current.busy, onclick: function () {
            run('collection-brief/quote', { intent: current.intent, count: Number(current.count), pages: Number(current.pages) }, function (result) { current.quote = result })
          } }, t('hub.cb.quote'))),
        current.quote
          ? h('div', { class: 'notice' },
            h('div', null, t('hub.cb.billingUnit') + current.quote.unit + ' × ' + current.quote.perUnit + ' ' + t('hub.cb.points')),
            h('div', null, t('hub.cb.estimatePrecharge') + current.quote.estimate + ' / ' + current.quote.precharge + ' ' + t('hub.cb.points')),
            h('div', { class: 'muted' }, current.quote.settle))
          : null)

      var settleBox = h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h4', null, t('hub.cb.settle')),
        h('div', { class: 'toolbar' },
          h('div', { class: 'field' }, h('label', null, t('hub.cb.precharged')),
            h('input', { type: 'number', 'aria-label': t('hub.cb.precharged'), value: '', oninput: function (event) { current.precharged = event.target.value } })),
          h('div', { class: 'field' }, h('label', null, t('hub.cb.collected')),
            h('input', { type: 'number', 'aria-label': t('hub.cb.collected'), value: '', oninput: function (event) { current.collected = event.target.value } })),
          h('button', { class: 'btn', disabled: current.busy, onclick: function () {
            run('collection-brief/settle', { precharged: Number(current.precharged || 0), collected: Number(current.collected || 0) }, function (result) { current.settlement = result })
          } }, t('hub.cb.settle'))),
        current.settlement ? h('div', { class: 'notice' }, current.settlement.summary) : null)

      var errorBox = h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h4', null, t('hub.cb.dispose')),
        h('div', { class: 'toolbar' },
          h('input', { type: 'text', placeholder: t('hub.cb.errorCode'), 'aria-label': t('hub.cb.errorCode'), style: 'flex:1;min-width:240px', oninput: function (event) { current.errorText = event.target.value } }),
          h('button', { class: 'btn', disabled: current.busy, onclick: function () {
            run('collection-brief/error', { code: current.errorText || '' }, function (result) { current.error = result })
          } }, t('hub.cb.dispose'))),
        current.error ? h('div', { class: 'notice' }, h('strong', null, current.error.retry + t('hub.cb.colon')), current.error.action) : null)

      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.cb.title')), h('div', { class: 'spacer' }),
          current.busy ? h('span', { class: 'muted' }, t('common.loading')) : null),
        h('div', { class: 'muted', style: 'margin:4px 0 10px' }, t('hub.cb.hint')),
        toolbar, linkBox, quoteBox, settleBox, errorBox)
    })

    // ---------------- 采集设置（AIPDD API Key） ----------------
    text['collect.tab.settings'] = { zh: '采集设置', en: 'Collection settings' }
    text['collect.aipdd.title'] = { zh: 'AIPDD API Key', en: 'AIPDD API key' }
    text['collect.aipdd.desc'] = { zh: '数据采集一方面依托爬虫（网页公开页面采集），另一方面可依托 AIPDD 的 API 市场（平台官方数据通道）。在这里配置 AIPDD API Key 后，模型 → AIPDD 也就 OK 了，和其它功能一样共用同一份凭据。', en: 'Data collection relies on crawlers (public web pages) and can also rely on the AIPDD API marketplace (official platform data channel). Once the AIPDD API key is configured here, Models → AIPDD works too, since it shares the same credential with other features.' }
    text['collect.aipdd.configured'] = { zh: '当前密钥', en: 'Current key' }
    text['collect.aipdd.notConfigured'] = { zh: '未配置', en: 'Not configured' }
    text['collect.aipdd.source'] = { zh: '来源', en: 'Source' }
    text['collect.aipdd.sourceFile'] = { zh: '本地凭据文件', en: 'Local credentials file' }
    text['collect.aipdd.sourceEnv'] = { zh: '环境变量', en: 'Environment variable' }
    text['collect.aipdd.verifiedAt'] = { zh: '最近验证', en: 'Last verified' }
    text['collect.aipdd.platformSites'] = { zh: '平台地址', en: 'Platform site' }
    text['collect.aipdd.sharedLine'] = { zh: '共用范围：{value}', en: 'Shared with: {value}' }
    text['collect.aipdd.placeholder'] = { zh: '粘贴 AIPDD API Key（sk- 开头）', en: 'Paste the AIPDD API key (starts with sk-)' }
    text['collect.aipdd.save'] = { zh: '保存并验证', en: 'Save and verify' }
    text['collect.aipdd.saving'] = { zh: '保存中…', en: 'Saving…' }
    text['collect.aipdd.test'] = { zh: '测试连接', en: 'Test connection' }
    text['collect.aipdd.testing'] = { zh: '测试中…', en: 'Testing…' }
    text['collect.aipdd.clear'] = { zh: '清除', en: 'Clear' }
    text['collect.aipdd.clearing'] = { zh: '清除中…', en: 'Clearing…' }
    text['collect.aipdd.saved'] = { zh: '已保存并验证', en: 'Saved and verified' }
    text['collect.aipdd.tested'] = { zh: '验证通过', en: 'Tested' }
    text['collect.aipdd.cleared'] = { zh: '已清除', en: 'Cleared' }
    text['collect.aipdd.clearTitle'] = { zh: '清除 AIPDD API Key？', en: 'Clear the AIPDD API key?' }
    text['collect.aipdd.clearConfirm'] = { zh: '清除后，模型 → AIPDD、供需服务与数据采集的 AIPDD 通道将立即失去授权，确认清除？', en: 'After clearing, Models → AIPDD, the supply service and the AIPDD channel of data collection lose authorization immediately. Clear it?' }
    text['collect.aipdd.hint'] = { zh: '与「模型 → AIPDD」共用同一凭据：在任一处保存或清除，另一处即时同步。', en: 'Shares one credential with Models → AIPDD: saving or clearing it anywhere applies everywhere.' }
    text['collect.aipdd.unavailable'] = { zh: '未找到接口能力服务：请安装并启用「接口能力」插件（awbotdsh-api-link）。', en: 'The capability service is unavailable: install and enable the awbotdsh-api-link plugin.' }

    function linkApi (action: string, payload?: Record<string, unknown>) {
      return fetch('/api/platform/link/' + action, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ method: action }, payload || {})),
      }).then(function (response) {
        if (response.status === 404) throw new Error(translate('collect.aipdd.unavailable'))
        return response.json().catch(function () { return null }).then(function (data) {
          if (!data || data.error) throw new Error((data && data.error) || ('HTTP ' + response.status))
          return data
        })
      })
    }

    function settingsState () {
      if (!viewState.hubCollectSettings) {
        viewState.hubCollectSettings = { status: null, key: '', busy: '', message: '', failed: false }
      }
      return viewState.hubCollectSettings
    }

    register('settings', function () {
      var t = translate
      var current = settingsState()
      var load = function () {
        linkApi('key-status').then(function (status) {
          current.status = status
          current.failed = false
          current.message = ''
        }).catch(function (error) {
          current.failed = true
          current.message = error && error.message ? error.message : String(error)
        }).then(function () {
          current.busy = ''
          render()
        })
      }
      if (!current.status && !current.busy) {
        current.busy = 'key-status'
        load()
        return h('div', { class: 'panel' }, h('div', { class: 'notice' }, kit.t('common.loading')))
      }
      var status = current.status || {}
      var sourceLabel = status.source === 'file'
        ? t('collect.aipdd.sourceFile')
        : status.source ? t('collect.aipdd.sourceEnv') : t('collect.aipdd.notConfigured')
      var run = function (action: string, payload: Record<string, unknown>, okText: string) {
        current.busy = action
        current.failed = false
        current.message = ''
        render()
        linkApi(action, payload).then(function (next) {
          current.status = next
          current.message = okText
          current.failed = false
          if (action === 'key-save') current.key = ''
        }).catch(function (error) {
          current.failed = true
          current.message = error && error.message ? error.message : String(error)
        }).then(function () {
          current.busy = ''
          render()
        })
      }
      var saveButton: any = null
      var keyInput = h('input', {
        type: 'password',
        autocomplete: 'off',
        value: current.key || '',
        placeholder: t('collect.aipdd.placeholder'),
        'aria-label': t('collect.aipdd.placeholder'),
        style: 'flex:1;min-width:200px',
        // 输入时不整页重绘（否则输入框失焦）：只同步状态与保存按钮的可用性。
        oninput: function (event: any) {
          current.key = event.target.value.trim()
          if (saveButton) saveButton.disabled = !!current.busy || !current.key
        },
      })
      saveButton = h('button', { class: 'btn primary', disabled: !!current.busy || !(current.key || '').trim(), onclick: function () { run('key-save', { key: current.key }, t('collect.aipdd.saved')) } }, current.busy === 'key-save' ? t('collect.aipdd.saving') : t('collect.aipdd.save'))
      return h('div', { class: 'panel' },
        h('h3', { style: 'margin:0 0 6px' }, t('collect.aipdd.title')),
        h('p', { class: 'muted', style: 'margin:0 0 10px' }, t('collect.aipdd.desc')),
        h('div', { class: 'stat-grid' },
          h('div', { class: 'stat' }, h('div', { class: 'label' }, t('collect.aipdd.configured')), h('div', { class: 'value' }, status.configured ? status.masked : t('collect.aipdd.notConfigured'))),
          h('div', { class: 'stat' }, h('div', { class: 'label' }, t('collect.aipdd.source')), h('div', { class: 'value' }, sourceLabel)),
          h('div', { class: 'stat' }, h('div', { class: 'label' }, t('collect.aipdd.verifiedAt')), h('div', { class: 'value' }, status.verifiedAt ? new Date(status.verifiedAt).toLocaleString() : t('common.none'))),
          h('div', { class: 'stat' }, h('div', { class: 'label' }, t('collect.aipdd.platformSites')), h('div', { class: 'value', style: 'font-size:12px' }, status.platformSites || t('common.none')))),
        h('div', { class: 'muted', style: 'font-size:12px;margin:6px 0' }, t('collect.aipdd.sharedLine', { value: status.sharedWith || t('common.none') })),
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' }, keyInput, saveButton,
          h('button', { class: 'btn', disabled: !!current.busy || status.configured !== true, onclick: function () { run('key-test', {}, t('collect.aipdd.tested')) } }, current.busy === 'key-test' ? t('collect.aipdd.testing') : t('collect.aipdd.test')),
          h('button', { class: 'btn danger', disabled: !!current.busy || status.configured !== true, onclick: function () {
            if (current.busy) return
            kit.confirmDialog(t('collect.aipdd.clearConfirm'), { title: t('collect.aipdd.clearTitle'), danger: true, confirmLabel: t('collect.aipdd.clear') }).then(function (yes) {
              if (yes) run('key-clear', {}, t('collect.aipdd.cleared'))
            })
          } }, current.busy === 'key-clear' ? t('collect.aipdd.clearing') : t('collect.aipdd.clear'))),
        h('div', { class: 'notice ' + (current.failed ? 'error' : ''), style: 'margin-top:10px' }, current.message || t('collect.aipdd.hint')))
    })

    // ---------------- 对外接口 ----------------
    var TABS = [
      { key: 'feed', labelKey: 'collect.tab.feed' },
      { key: 'collect', labelKey: 'collect.tab.collect' },
      { key: 'collection-brief', labelKey: 'collect.tab.brief' },
      { key: 'monitor', labelKey: 'collect.tab.monitor' },
      { key: 'comments', labelKey: 'collect.tab.comments' },
      { key: 'danmaku', labelKey: 'collect.tab.danmaku' },
      { key: 'settings', labelKey: 'collect.tab.settings' },
    ]

    var api = {
      tabs: function () { return TABS.slice() },
      has: function (key: string) { return Boolean(views[key] && views[key].length) },
      render: function (key: string) {
        return (views[key] || []).map(function (fn) { return fn({ platform: '' }) })
      },
      /** 其它业务追加采集页签与视图：registerTab 加页签、register 注册视图渲染函数。 */
      registerTab: function (key: string, labelKey?: string) {
        if (!key || TABS.some(function (tab: { key: string }) { return tab.key === key })) return
        TABS.push({ key: key, labelKey: labelKey || key })
      },
      register: register,
    }
    var host = (window as any).AwbotdshInsightCollectViews
    if (host) host.api = api
    return api
  }

  ;(window as any).AwbotdshInsightCollectViews = { install: install }
})()
