/**
 * 新媒体矩阵运营 · 链接下载与链接转化 视图。
 *
 * 链接下载：整段分享文案 → 识别链接 → 读取作品信息 → 下载媒体，
 * 默认存入「数字资产管理」的本地仓库（后端 saveAsset），不落浏览器下载目录。
 * 链接转化：小红书 ↔ 海外小红书 的笔记/主页链接互转（本机规则，不走网络）。
 * 模块只依赖 window.__AWBHUB__。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  hub.text['hub.dl.title'] = { zh: '通用链接下载 · 整段分享文案直接粘贴', en: 'Universal link download · paste the whole share text' }
  hub.text['hub.dl.placeholder'] = { zh: '粘贴分享文案或链接，可多种链接混在一起…', en: 'Paste share text or links, mixed links are fine…' }
  hub.text['hub.dl.quality'] = { zh: '下载画质', en: 'Quality' }
  hub.text['hub.dl.parse'] = { zh: '识别链接', en: 'Parse links' }
  hub.text['hub.dl.info'] = { zh: '只读取作品信息', en: 'Read info only' }
  hub.text['hub.dl.start'] = { zh: '开始下载', en: 'Start download' }
  hub.text['hub.dl.saveCover'] = { zh: '作品封面', en: 'Save cover' }
  hub.text['hub.dl.queue'] = { zh: '实时下载队列', en: 'Download queue' }
  hub.text['hub.dl.cleanDone'] = { zh: '清理已完成', en: 'Clear finished' }
  hub.text['hub.dl.results'] = { zh: '处理结果', en: 'Results' }
  hub.text['hub.dl.history'] = { zh: '下载历史', en: 'Download history' }
  hub.text['hub.dl.assetRoot'] = { zh: '保存目录（数字资产本地仓库）', en: 'Save to (digital asset local repo)' }
  hub.text['hub.dl.noRoot'] = { zh: '还没有设置数字资产本地仓库：请到「数字资产 → 设置」选择根目录。', en: 'No local asset repo yet: choose one under Digital assets → Settings.' }
  hub.text['hub.dl.found'] = { zh: '识别到 {count} 个链接', en: '{count} links found' }
  hub.text['hub.dl.saved'] = { zh: '已保存 {count} 个文件到 {root}', en: 'Saved {count} files to {root}' }
  hub.text['hub.dl.empty'] = { zh: '暂无记录。', en: 'No records yet.' }
  hub.text['hub.dl.select'] = { zh: '选择', en: 'Select' }
  hub.text['hub.dl.colTitle'] = { zh: '作品描述', en: 'Title' }
  hub.text['hub.dl.colSpec'] = { zh: '规格', en: 'Spec' }
  hub.text['hub.dl.colStatus'] = { zh: '状态 · 本地文件', en: 'Status · local file' }
  hub.text['hub.dl.colAt'] = { zh: '时间', en: 'Time' }
  hub.text['hub.dl.searchHistory'] = { zh: '搜索作品描述 / 作者 / ID', en: 'Search title, author or ID' }
  hub.text['hub.dl.refresh'] = { zh: '刷新', en: 'Refresh' }
  hub.text['hub.dl.exportExcel'] = { zh: 'Excel 导出', en: 'Export Excel' }
  hub.text['hub.dl.batchDelete'] = { zh: '批量删除', en: 'Delete selected' }
  hub.text['hub.dl.batchDeleteHint'] = { zh: '将删除 {count} 条下载记录（本地文件不受影响）。', en: 'Deletes {count} records (local files are kept).' }
  hub.text['hub.dl.selectAll'] = { zh: '全选', en: 'Select all' }
  hub.text['hub.dl.unselect'] = { zh: '取消', en: 'Unselect' }
  hub.text['hub.dl.copyPath'] = { zh: '复制路径', en: 'Copy path' }
  hub.text['hub.dl.copied'] = { zh: '已复制路径', en: 'Path copied' }
  hub.text['hub.dl.deleteTitle'] = { zh: '删除下载记录', en: 'Delete download record' }
  hub.text['hub.dl.deleteConfirm'] = { zh: '删除下载记录「{title}」？（本地文件不受影响）', en: 'Delete download record "{title}"? (Local files are kept)' }
  // 链接转化
  hub.text['hub.lc.title'] = { zh: '跨端链接转化与短链展开', en: 'Cross-platform link conversion' }
  hub.text['hub.lc.direction'] = { zh: '转化方向', en: 'Direction' }
  hub.text['hub.lc.toRednote'] = { zh: '小红书 → 海外小红书', en: 'Xiaohongshu → RedNote' }
  hub.text['hub.lc.toXhs'] = { zh: '海外小红书 → 小红书', en: 'RedNote → Xiaohongshu' }
  hub.text['hub.lc.keepToken'] = { zh: '保留 xsec_token（防止笔记或主页 404）', en: 'Keep xsec_token (avoids 404)' }
  hub.text['hub.lc.auto'] = { zh: '粘贴自动转化', en: 'Convert on paste' }
  hub.text['hub.lc.input'] = { zh: '源链接（支持多条批量）', en: 'Source links (batch supported)' }
  hub.text['hub.lc.convert'] = { zh: '转化', en: 'Convert' }
  hub.text['hub.lc.result'] = { zh: '转化结果', en: 'Results' }
  hub.text['hub.lc.recent'] = { zh: '最近转化记录', en: 'Recent conversions' }
  hub.text['hub.lc.note'] = { zh: '支持格式与互通说明：小红书 ↔ 海外小红书、笔记与创作者主页双向互转。', en: 'Supported: notes and creator profiles in both directions between Xiaohongshu and RedNote.' }

  function downloadState (S) {
    if (!S.hubDownload) S.hubDownload = { text: '', links: [], info: null, saving: false, quality: 'original', saveCover: true, records: [], assetRoot: '' }
    return S.hubDownload
  }

  /** 复制文本到剪贴板：统一委托 core.copyText（与其它视图一致，成功「已复制」/失败报错）。 */
  function copyText (core, value) {
    core.copyText(value)
  }
  hub.copyText = copyText

  function loadRecords (core, state) {
    core.api('hub/download').then(function (data) {
      state.records = (data && data.records) || []
      state.assetRoot = (data && data.assetRoot) || ''
      core.render()
    }).catch(function (error) {
      core.reportError(core.t('common.error'), error)
    })
  }

  hub.register('download', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = downloadState(core.S)
    if (!state.records.length && !state.loaded) {
      state.loaded = true
      loadRecords(core, state)
    }
    var run = function (action) {
      state.saving = true
      core.render()
      core.api(action, { text: state.text, links: state.links, quality: state.quality, saveCover: state.saveCover }).then(function (result) {
        if (action === 'hub/download/parse') state.links = result.links || []
        else if (action === 'hub/download/info') state.info = result.rows || []
        else {
          state.info = null
          core.toast(t('hub.dl.saved', { count: (result.saved || []).length, root: result.assetRoot || state.assetRoot }), 'ok')
          loadRecords(core, state)
        }
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        state.saving = false
        core.render()
      })
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('hub.dl.title')),
      h('div', { class: 'notice' + (state.assetRoot ? '' : ' warn') }, state.assetRoot ? t('hub.dl.assetRoot') + '：' + state.assetRoot : t('hub.dl.noRoot')),
      h('textarea', {
        rows: 5,
        'aria-label': t('hub.dl.placeholder'),
        placeholder: t('hub.dl.placeholder'),
        value: state.text,
        style: 'width:100%',
        oninput: function (event) { state.text = event.target.value }
      }),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('label', null, t('hub.dl.quality'),
          (function () {
            var qualitySelect = core.singleSelect([{ value: 'original', label: '原画' }, { value: '1080', label: '1080' }, { value: '720', label: '720' }, { value: '540', label: '540' }, { value: 'audio', label: '仅音频' }], state.quality, function (value) { state.quality = value })
            qualitySelect.setAttribute('aria-label', t('hub.dl.quality'))
            return qualitySelect
          })()),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.dl.saveCover'), checked: state.saveCover, onchange: function (event) { state.saveCover = event.target.checked } }), t('hub.dl.saveCover')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', disabled: state.saving, onclick: function () { run('hub/download/parse') } }, t('hub.dl.parse')),
        h('button', { class: 'btn', disabled: state.saving || !state.links.length, onclick: function () { run('hub/download/info') } }, t('hub.dl.info')),
        h('button', { class: 'btn primary', disabled: state.saving || !state.links.length, onclick: function () { run('hub/download/start') } }, state.saving ? t('common.loading') : t('hub.dl.start'))),
      state.links.length ? h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.dl.found', { count: state.links.length }) + '：' + state.links.join('  ')) : null,
      state.info ? h('div', { class: 'notice', style: 'margin-top:8px' }, state.info.map(function (row) {
        return h('div', null, (row.title || row.url) + (row.error ? ' · ' + row.error : ''))
      })) : null,
      h('h3', { class: 'section-title' }, t('hub.dl.history')),
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('hub.dl.searchHistory'), 'aria-label': t('hub.dl.searchHistory'), value: state.historyKeyword || '', onchange: function (event) { state.historyKeyword = event.target.value.trim(); core.render() } }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { loadRecords(core, state) } }, t('hub.dl.refresh')),
        h('button', { class: 'btn small', onclick: function () {
          core.downloadText('download-history.csv', [['标题', '平台', '状态', '本地文件', '时间']].concat(state.records.map(function (row) { return [row.title, row.platform, row.status, row.localPath, row.createdAt] })).map(function (line) { return line.join(',') }).join('\n'), 'text/csv')
        } }, t('hub.dl.exportExcel')),
        h('button', { class: 'btn small danger', disabled: !Object.keys(state.selected || {}).filter(function (id) { return state.selected[id] }).length, onclick: function () {
          var ids = Object.keys(state.selected || {}).filter(function (id) { return state.selected[id] }).map(Number)
          if (!ids.length) return
          core.confirmDialog(t('hub.dl.batchDelete'), t('hub.dl.batchDeleteHint', { count: ids.length })).then(function (yes) {
            if (!yes) return
            core.api('hub/download/delete', { ids: ids }).then(function () { state.selected = {}; core.toast(t('common.deleted'), 'ok'); loadRecords(core, state) }).catch(function (error) { core.reportError(t('common.error'), error) })
          })
        } }, t('hub.dl.batchDelete'))),
      (function () {
        var keyword = (state.historyKeyword || '').toLowerCase()
        var rows = state.records.filter(function (row) { return !keyword || (row.title + ' ' + row.url + ' ' + row.platform).toLowerCase().indexOf(keyword) >= 0 })
        if (!rows.length) return h('div', { class: 'notice' }, t('hub.dl.empty'))
        state.selected = state.selected || {}
        return h('div', null,
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', onclick: function () { rows.forEach(function (row) { state.selected[row.id] = true }); core.render() } }, t('hub.dl.selectAll')),
            h('button', { class: 'btn small', onclick: function () { state.selected = {}; core.render() } }, t('hub.dl.unselect'))),
          core.table([
            { title: '', render: function (row) { return h('input', { type: 'checkbox', 'aria-label': t('hub.dl.select') + ' ' + (row.title || ('#' + row.id)), checked: Boolean(state.selected[row.id]), onchange: function () { state.selected[row.id] = !state.selected[row.id]; core.render() } }) } },
            { title: t('hub.dl.colTitle'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.title), h('div', { class: 'muted' }, row.url)) } },
            { title: t('hub.dl.colSpec'), render: function (row) { return row.platform || '—' } },
            { title: t('hub.dl.colStatus'), render: function (row) { return h('div', null, h('div', null, row.status), h('div', { class: 'muted' }, row.localPath || row.note || '—')) } },
            { title: t('hub.dl.colAt'), render: function (row) { return (row.createdAt || '').slice(0, 19).replace('T', ' ') } },
            { title: t('common.actions'), render: function (row) {
              return h('div', { class: 'toolbar', style: 'margin:0' },
                row.localPath ? h('button', { class: 'btn small', title: row.localPath, onclick: function () { copyText(core, row.localPath) } }, t('hub.dl.copyPath')) : null,
                h('button', { class: 'btn small danger', onclick: function () {
                  core.confirmDialog(t('hub.dl.deleteTitle'), t('hub.dl.deleteConfirm', { title: row.title || ('#' + row.id) })).then(function (yes) {
                    if (!yes) return
                    core.api('hub/download/delete', { ids: [row.id] }).then(function () {
                      core.toast(t('common.deleted'), 'ok')
                      loadRecords(core, state)
                    }).catch(function (error) { core.reportError(t('common.error'), error) })
                  })
                } }, t('common.delete')))
            } }
          ], rows))
      })()
    )
  })

  // ---------------- 链接转化 ----------------
  hub.text['hub.lc.notUrl'] = { zh: '没有识别到小红书 / 海外小红书链接', en: 'No Xiaohongshu or RedNote link found' }

  /** 小红书 ↔ 海外小红书 链接互转：只替换域名并保留路径与查询串。 */
  function convertLink (raw, toRednote, keepToken) {
    var link = String(raw || '').trim()
    if (!/^https?:\/\//i.test(link)) return ''
    var rednoteHosts = /\/\/(www\.)?rednote\.com/i
    var xhsHosts = /\/\/(www\.)?xiaohongshu\.com/i
    var target = toRednote ? 'https://www.rednote.com' : 'https://www.xiaohongshu.com'
    if (toRednote && !xhsHosts.test(link)) return ''
    if (!toRednote && !rednoteHosts.test(link)) return ''
    var rest = link.replace(/^https?:\/\/[^/]+/i, '')
    if (!keepToken) rest = rest.replace(/([?&])xsec_token=[^&]*/g, '$1').replace(/[?&]$/, '')
    return target + rest
  }
  hub.convertLink = convertLink

  hub.register('link-convert', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubLinkConvert) S.hubLinkConvert = { text: '', toRednote: true, keepToken: true, auto: true, results: [], recent: [] }
    var state = S.hubLinkConvert
    var doConvert = function () {
      var lines = state.text.split(/\n/).map(function (line) { return line.trim() }).filter(Boolean)
      state.results = lines.map(function (line) {
        var converted = convertLink(line, state.toRednote, state.keepToken)
        return { source: line, converted: converted }
      })
      var ok = state.results.filter(function (row) { return row.converted })
      state.recent = ok.map(function (row) { return row.converted }).concat(state.recent).slice(0, 10)
      core.render()
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('hub.lc.title')),
      h('div', { class: 'toolbar' },
        h('span', null, t('hub.lc.direction')),
        h('button', { class: 'tab' + (state.toRednote ? ' active' : ''), onclick: function () { state.toRednote = true; core.render() } }, t('hub.lc.toRednote')),
        h('button', { class: 'tab' + (!state.toRednote ? ' active' : ''), onclick: function () { state.toRednote = false; core.render() } }, t('hub.lc.toXhs'))),
      h('textarea', {
        rows: 4,
        'aria-label': t('hub.lc.input'),
        placeholder: t('hub.lc.input'),
        value: state.text,
        style: 'width:100%;margin-top:8px',
        // 输入时只记录内容，不整页重绘（否则输入框每敲一个字都会失焦）；失焦或点「转换」时再转换。
        oninput: function (event) { state.text = event.target.value },
        onchange: function (event) {
          state.text = event.target.value
          if (state.auto) doConvert()
        }
      }),
      h('div', { class: 'toolbar' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.lc.keepToken'), checked: state.keepToken, onchange: function (event) { state.keepToken = event.target.checked; if (state.auto) doConvert() } }), t('hub.lc.keepToken')),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', 'aria-label': t('hub.lc.auto'), checked: state.auto, onchange: function (event) { state.auto = event.target.checked } }), t('hub.lc.auto')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: doConvert }, t('hub.lc.convert'))),
      h('div', { class: 'notice', style: 'margin-top:8px' }, t('hub.lc.note')),
      h('h3', { class: 'section-title' }, t('hub.lc.result')),
      state.results.length ? h('div', null, state.results.map(function (row) {
        return h('div', { style: 'margin-bottom:6px' },
          h('div', { class: 'muted' }, row.source),
          row.converted
            ? h('div', { class: 'toolbar', style: 'margin:0' }, h('a', { class: 'cell-strong', href: core.safeHref(row.converted), target: '_blank', rel: 'noreferrer' }, row.converted), h('button', { class: 'btn small', onclick: function () { copyText(core, row.converted) } }, '复制'))
            : h('div', { class: 'muted' }, t('hub.lc.notUrl')))
      })) : h('div', { class: 'notice' }, t('common.none')),
      h('h3', { class: 'section-title' }, t('hub.lc.recent')),
      state.recent.length ? h('ul', { class: 'summary-list' }, state.recent.map(function (link) { return h('li', null, link) })) : h('div', { class: 'muted' }, t('common.none')),
      articleArchiveBlock(core)
    )
  })

  // ---------------- 文章归档：页面 HTML → Markdown + 图片清单 ----------------
  hub.text['hub.aa.title'] = { zh: '文章归档（公众号 / 文章页转 Markdown）', en: 'Article archive (page to Markdown)' }
  hub.text['hub.aa.hint'] = { zh: '在内置浏览器打开文章页，复制页面源码（或整页文字）粘贴到这里；解析后用下载任务保存图片。抓取由宿主的网页能力完成，不需要任何外部 Key。', en: 'Open the article in the built-in browser, paste its HTML here; images can then be saved with download tasks. Fetching uses the host web capability, no external key needed.' }
  hub.text['hub.aa.url'] = { zh: '原文链接', en: 'Article URL' }
  hub.text['hub.aa.html'] = { zh: '页面 HTML', en: 'Page HTML' }
  hub.text['hub.aa.parse'] = { zh: '解析', en: 'Parse' }
  hub.text['hub.aa.result'] = { zh: 'Markdown', en: 'Markdown' }
  hub.text['hub.aa.images'] = { zh: '图片（{count}）', en: 'Images ({count})' }
  hub.text['hub.aa.copy'] = { zh: '复制 Markdown', en: 'Copy Markdown' }
  hub.text['hub.aa.save'] = { zh: '保存为 .md', en: 'Save as .md' }
  hub.text['hub.aa.downloadImages'] = { zh: '导入图片链接到资源嗅探', en: 'Import image links into the sniffer' }
  hub.text['hub.aa.queued'] = { zh: '已导入 {count} 个图片链接：到「资源嗅探」勾选后下载', en: '{count} image links imported: select and download them in the sniffer' }
  hub.text['hub.aa.badUrl'] = { zh: '请填写 http(s) 原文链接', en: 'Enter an http(s) article URL' }

  /** 文件名安全化（与后端一致）：只留文字、数字、空格、下划线与连字符。 */
  function safeMdName (title) {
    var base = String(title || '').slice(0, 50).replace(/[^\w\u4e00-\u9fff -]/g, '').trim()
    return (base || 'wechat-article') + '.md'
  }

  function articleArchiveBlock (core) {
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubArticleArchive) S.hubArticleArchive = { url: '', html: '', result: null, busy: false }
    var state = S.hubArticleArchive
    function parse () {
      if (!/^https?:\/\//.test(state.url.trim())) { core.toast(t('hub.aa.badUrl'), 'error'); return }
      if (!state.html.trim()) { core.toast(t('common.none'), 'error'); return }
      state.busy = true
      core.render()
      core.api('hub/video-brief/article', { url: state.url.trim(), html: state.html }).then(function (result) {
        state.result = result
      }).catch(function (error) {
        core.reportError(t('common.error'), error)
      }).then(function () {
        state.busy = false
        core.render()
      })
    }
    var result = state.result
    return h('div', { style: 'margin-top:16px' },
      h('h3', { class: 'section-title' }, t('hub.aa.title')),
      h('div', { class: 'muted', style: 'margin-bottom:6px' }, t('hub.aa.hint')),
      h('div', { class: 'toolbar' },
        h('input', { type: 'url', placeholder: t('hub.aa.url'), 'aria-label': t('hub.aa.url'), value: state.url, style: 'flex:1;min-width:220px',
          oninput: function (event) { state.url = event.target.value } }),
        h('button', { class: 'btn primary', disabled: state.busy, onclick: parse }, state.busy ? t('common.loading') : t('hub.aa.parse'))),
      h('textarea', { rows: 5, placeholder: t('hub.aa.html'), 'aria-label': t('hub.aa.html'), style: 'width:100%;margin-top:8px',
        oninput: function (event) { state.html = event.target.value } }, state.html),
      result ? h('div', { style: 'margin-top:8px' },
        result.warning ? h('div', { class: 'notice warn' }, result.warning) : null,
        h('div', { class: 'toolbar' },
          h('strong', null, t('hub.aa.result') + '：' + (result.title || '')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { copyText(core, result.markdown) } }, t('hub.aa.copy')),
          h('button', { class: 'btn small', onclick: function () { core.downloadText(safeMdName(result.title), result.markdown, 'text/markdown') } }, t('hub.aa.save')),
          result.images && result.images.length ? h('button', { class: 'btn small', onclick: function () {
            core.api('hub/sniff/import', { text: result.images.map(function (item) { return item.url }).join('\n') }).then(function (data) {
              core.toast(t('hub.aa.queued', { count: data.added || 0 }), 'ok')
            }).catch(function (error) { core.reportError(t('common.error'), error) })
          } }, t('hub.aa.downloadImages')) : null),
        h('pre', { class: 'code-block', style: 'white-space:pre-wrap;max-height:320px;overflow:auto' }, result.markdown),
        result.images && result.images.length ? h('div', null,
          h('div', { class: 'muted' }, t('hub.aa.images', { count: result.images.length })),
          h('ul', { class: 'summary-list' }, result.images.map(function (item) { return h('li', null, item.placeholder + ' → ' + item.url) }))) : null) : null)
  }

  // ---------------- 资源嗅探 + 下载任务（移植自 res-downloader / Videdown） ----------------
  hub.text['hub.sn.title'] = { zh: '资源嗅探', en: 'Resource sniffer' }
  hub.text['hub.sn.start'] = { zh: '开启抓取', en: 'Start capture' }
  hub.text['hub.sn.stop'] = { zh: '关闭抓取', en: 'Stop capture' }
  hub.text['hub.sn.count'] = { zh: '共 {count} 个资源', en: '{count} resources' }
  hub.text['hub.sn.type'] = { zh: '抓取类型', en: 'Capture types' }
  hub.text['hub.sn.scan'] = { zh: '扫描当前页面', en: 'Scan current page' }
  hub.text['hub.sn.clear'] = { zh: '清空列表', en: 'Clear list' }
  hub.text['hub.sn.clearConfirm'] = { zh: '清空所有记录？', en: 'Clear all records?' }
  hub.text['hub.sn.batchDownload'] = { zh: '批量下载', en: 'Download selected' }
  hub.text['hub.sn.cancelDownload'] = { zh: '取消下载', en: 'Cancel download' }
  hub.text['hub.sn.cancelConfirm'] = { zh: '取消下载「{name}」？已经下载的部分会保留，可以稍后重试。', en: 'Cancel downloading "{name}"? The downloaded part is kept and can be retried later.' }
  hub.text['hub.sn.batchExport'] = { zh: '批量导出', en: 'Export' }
  hub.text['hub.sn.batchImport'] = { zh: '批量导入', en: 'Import' }
  hub.text['hub.sn.exportLinks'] = { zh: '导出链接', en: 'Export links' }
  hub.text['hub.sn.colDomain'] = { zh: '域', en: 'Domain' }
  hub.text['hub.sn.colType'] = { zh: '类型', en: 'Type' }
  hub.text['hub.sn.colPreview'] = { zh: '预览', en: 'Preview' }
  hub.text['hub.sn.colStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.sn.colDesc'] = { zh: '描述', en: 'Description' }
  hub.text['hub.sn.colSize'] = { zh: '资源大小', en: 'Size' }
  hub.text['hub.sn.colPath'] = { zh: '保存路径', en: 'Saved path' }
  hub.text['hub.sn.colOps'] = { zh: '操作', en: 'Actions' }
  hub.text['hub.sn.status.READY'] = { zh: '就绪', en: 'Ready' }
  hub.text['hub.sn.status.QUEUED'] = { zh: '待处理', en: 'Queued' }
  hub.text['hub.sn.status.RUNNING'] = { zh: '运行中', en: 'Running' }
  hub.text['hub.sn.status.DONE'] = { zh: '完成', en: 'Done' }
  hub.text['hub.sn.status.ERROR'] = { zh: '错误', en: 'Error' }
  hub.text['hub.sn.noPreview'] = { zh: '无法预览', en: 'No preview' }
  hub.text['hub.sn.preview'] = { zh: '预览', en: 'Preview' }
  hub.text['hub.sn.importHint'] = { zh: '添加多个时，请确保每行只有一个（每个链接回车换行）', en: 'One item per line' }
  hub.text['hub.sn.importTitle'] = { zh: '批量导入', en: 'Batch import' }
  hub.text['hub.sn.empty'] = { zh: '还没有嗅探到资源：在内置浏览器打开页面后点「扫描当前页面」。', en: 'No resource yet: open a page in the built-in browser and scan.' }
  hub.text['hub.sn.selectAll'] = { zh: '全选', en: 'Select all' }
  hub.text['hub.sn.queue'] = { zh: '下载队列', en: 'Download queue' }
  hub.text['hub.sn.queueEmpty'] = { zh: '暂无下载任务', en: 'No download task' }
  hub.text['hub.sn.queueHint'] = { zh: '勾选资源后点「批量下载」添加任务', en: 'Select resources and click download' }
  hub.text['hub.sn.cleanDone'] = { zh: '一键清理', en: 'Clean finished' }
  hub.text['hub.sn.storage'] = { zh: '存储空间', en: 'Storage' }
  hub.text['hub.sn.pause'] = { zh: '暂停', en: 'Pause' }
  hub.text['hub.sn.resume'] = { zh: '继续', en: 'Resume' }
  hub.text['hub.sn.retry'] = { zh: '重试', en: 'Retry' }
  hub.text['hub.sn.copyPath'] = { zh: '复制路径', en: 'Copy path' }
  hub.text['hub.sn.cleanDoneConfirm'] = { zh: '清理所有已结束的下载任务（已完成 / 失败 / 已取消）？运行中的任务会保留。', en: 'Clear all finished download tasks (done / failed / cancelled)? Running tasks are kept.' }
  hub.text['hub.sn.delete'] = { zh: '删除', en: 'Delete' }
  hub.text['hub.sn.deleteTitle'] = { zh: '删除嗅探资源', en: 'Delete sniffed resource' }
  hub.text['hub.sn.deleteConfirm'] = { zh: '删除资源「{name}」？', en: 'Delete resource "{name}"?' }
  hub.text['hub.sn.taskDeleteTitle'] = { zh: '删除下载任务', en: 'Delete download task' }
  hub.text['hub.sn.taskDeleteConfirm'] = { zh: '删除下载任务「{name}」？（本地文件不受影响）', en: 'Delete download task "{name}"? (Local files are kept)' }
  hub.text['hub.sn.copy'] = { zh: '复制链接', en: 'Copy link' }
  hub.text['hub.sn.open'] = { zh: '打开链接', en: 'Open link' }
  hub.text['hub.sn.merging'] = { zh: '正在合并音视频…', en: 'Merging audio and video…' }
  hub.text['hub.sn.waiting'] = { zh: '等待下载…', en: 'Waiting…' }
  hub.text['hub.sn.selected'] = { zh: '已选 ({count})', en: 'Selected ({count})' }
  hub.text['hub.sn.taskStatus.WAITING'] = { zh: '等待中', en: 'Waiting' }
  hub.text['hub.sn.taskStatus.RUNNING'] = { zh: '下载中', en: 'Downloading' }
  hub.text['hub.sn.taskStatus.PAUSED'] = { zh: '已暂停', en: 'Paused' }
  hub.text['hub.sn.taskStatus.MERGING'] = { zh: '合并中', en: 'Merging' }
  hub.text['hub.sn.taskStatus.DONE'] = { zh: '已完成', en: 'Done' }
  hub.text['hub.sn.taskStatus.FAILED'] = { zh: '失败', en: 'Failed' }
  hub.text['hub.sn.taskStatus.CANCELLED'] = { zh: '已取消', en: 'Cancelled' }
  hub.text['hub.sn.added'] = { zh: '已添加 {count} 个资源', en: '{count} resources added' }
  hub.text['hub.sn.queued'] = { zh: '已加入下载队列：{count} 个任务', en: '{count} tasks queued' }
  hub.text['hub.sn.running'] = { zh: '{count} 进行中', en: '{count} running' }
  hub.text['hub.sn.streamHint'] = { zh: '流媒体（m3u8 / 直播流）无法在内置播放器预览，请复制链接到其它工具', en: 'Streaming media cannot preview here; copy the link to another tool' }

  function snifferState (S) {
    if (!S.hubSniffer) {
      S.hubSniffer = {
        capturing: false, filterType: 'all', keyword: '', data: null, selected: {}, tasks: [], running: 0, poll: 0, loading: false,
      }
    }
    return S.hubSniffer
  }

  /** 有进行中的下载任务时每 1.5 秒刷新队列，全部结束即停止。 */
  function scheduleSnifferPoll (core, state) {
    if (state.poll) { clearTimeout(state.poll); state.poll = 0 }
    if (!state.running) return
    state.poll = setTimeout(function () {
      state.poll = 0
      loadTasks(core, state, true)
    }, 1500)
  }

  function loadTasks (core, state, quiet) {
    return core.api('hub/dl').then(function (data) {
      state.tasks = data.tasks || []
      state.running = data.running || 0
      scheduleSnifferPoll(core, state)
      if (!quiet) core.render()
      else if (state.running) core.render()
    }).catch(function () { state.running = 0 })
  }

  hub.register('sniffer', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    var state = snifferState(S)
    var load = function () {
      state.loading = true
      core.api('hub/sniff?type=' + encodeURIComponent(state.filterType) + '&keyword=' + encodeURIComponent(state.keyword)).then(function (data) {
        state.data = data
      }).catch(function (error) {
        state.data = { items: [], types: [], mimeMap: {} }
        core.reportError(t('common.error'), error)
      }).then(function () { state.loading = false; core.render() })
    }
    if (!state.data) {
      if (!state.loading) load()
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    if (!state.tasksLoaded) {
      state.tasksLoaded = true
      loadTasks(core, state, true)
    }
    var items = (state.data.items || [])
    var selectedIds = Object.keys(state.selected).filter(function (id) { return state.selected[id] }).map(Number)
    var scan = function () {
      core.api('hub/sniff/scan', {}).then(function (result) {
        core.toast(result.added ? t('hub.sn.added', { count: result.added }) : (result.hint || t('common.saved')), 'ok')
        load()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var statusButton = function (row) {
      var label = t('hub.sn.status.' + (row.status || 'READY'))
      if (row.status === 'DONE') {
        // 状态列展示已完成状态；路径在「保存路径」列以「复制路径」按钮提供。
        return h('span', { class: 'pill' }, label)
      }
      return h('button', { class: 'btn small' + (row.status === 'READY' ? ' primary' : ''), disabled: row.status === 'QUEUED' || row.status === 'RUNNING', onclick: function () { download([row.id]) } }, label)
    }
    var download = function (ids) {
      core.api('hub/dl/start', { ids: ids }).then(function (result) {
        core.toast(t('hub.sn.queued', { count: (result.tasks || []).length }), 'ok')
        loadTasks(core, state, false)
        load()
      }).catch(function (error) { core.reportError(t('common.error'), error) })
    }
    var typeOptions = (state.data.types || []).map(function (item) { return { value: item.value, label: item.label } })
    return h('div', { style: 'display:flex;gap:16px;align-items:flex-start' },
      h('div', { class: 'panel', style: 'flex:1;min-width:0' },
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
          h('button', {
            class: 'btn ' + (state.capturing ? 'danger' : 'primary'),
            onclick: function () {
              state.capturing = !state.capturing
              if (state.capturing) scan()
              core.render()
            }
          }, state.capturing ? '● ' + t('hub.sn.stop') : t('hub.sn.start')),
          h('span', { class: 'muted' }, t('hub.sn.count', { count: items.length })),
          (function () {
            var typeSelect = core.singleSelect(typeOptions, state.filterType, function (value) { state.filterType = value; load() })
            typeSelect.setAttribute('aria-label', t('hub.sn.type'))
            return typeSelect
          })(),
          h('div', { class: 'spacer' }),
          h('input', { type: 'search', placeholder: t('hub.sn.colDesc'), 'aria-label': t('hub.sn.colDesc'), value: state.keyword, onchange: function (event) { state.keyword = event.target.value.trim(); load() } })),
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' },
          h('button', { class: 'btn small', onclick: scan }, t('hub.sn.scan')),
          h('button', { class: 'btn small', onclick: function () {
            core.confirmDialog(t('hub.sn.clear'), t('hub.sn.clearConfirm')).then(function (yes) {
              if (!yes) return
              core.api('hub/sniff/clear', {}).then(function () { core.toast(t('common.deleted'), 'ok'); load() }).catch(function (error) { core.reportError(t('common.error'), error) })
            })
          } }, t('hub.sn.clear')),
          h('button', { class: 'btn small primary', disabled: !selectedIds.length, onclick: function () { download(selectedIds) } }, t('hub.sn.batchDownload')),
          h('button', { class: 'btn small', onclick: function () {
            core.api('hub/sniff/export', { format: 'resd' }).then(function (result) { core.downloadText(result.fileName, result.content, 'application/json') })
              .catch(function (error) { core.reportError(t('common.error'), error) })
          } }, t('hub.sn.batchExport')),
          h('button', { class: 'btn small', onclick: function () {
            core.openForm({ title: t('hub.sn.importTitle'), submitText: t('common.confirm'), fields: [{ name: 'text', label: t('hub.sn.importHint'), type: 'textarea', full: true, required: true }], onSubmit: function (values) {
              return core.api('hub/sniff/import', { text: values.text }).then(function (result) { core.toast(t('hub.sn.added', { count: result.added }), 'ok'); load() })
            } })
          } }, t('hub.sn.batchImport')),
          h('button', { class: 'btn small', onclick: function () {
            core.api('hub/sniff/export', { format: 'url' }).then(function (result) { core.downloadText(result.fileName, result.content, 'text/plain') })
              .catch(function (error) { core.reportError(t('common.error'), error) })
          } }, t('hub.sn.exportLinks'))),
        items.length ? core.table([
          { title: '', render: function (row) { return h('input', { type: 'checkbox', 'aria-label': t('hub.sn.selectAll') + ' ' + (row.description || row.url || ('#' + row.id)), checked: Boolean(state.selected[row.id]), onchange: function () { state.selected[row.id] = !state.selected[row.id]; core.render() } }) } },
          { title: t('hub.sn.colDomain'), render: function (row) { return h('div', { title: row.url }, row.domain || '—') } },
          { title: t('hub.sn.colType'), render: function (row) { return h('span', { class: 'pill' }, row.type) } },
          { title: t('hub.sn.colPreview'), render: function (row) {
            if (row.type === 'image') return h('img', { src: row.url, style: 'max-width:64px;max-height:40px', alt: '' })
            if (row.type === 'video' || row.type === 'audio' || row.type === 'm3u8' || row.type === 'live') return h('button', { class: 'btn small', onclick: function () { openPreview(core, row) } }, t('hub.sn.preview'))
            return h('span', { class: 'muted' }, t('hub.sn.noPreview'))
          } },
          { title: t('hub.sn.colStatus'), render: statusButton },
          { title: t('hub.sn.colDesc'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.description), h('div', { class: 'muted' }, row.url.slice(0, 64))) } },
          { title: t('hub.sn.colSize'), render: function (row) { return row.size ? formatSize(row.size) : '—' } },
          { title: t('hub.sn.colPath'), render: function (row) { return row.localPath ? h('button', { class: 'btn small', title: row.localPath, onclick: function () { copyText(core, row.localPath) } }, t('hub.sn.copyPath')) : '—' } },
          { title: t('hub.sn.colOps'), render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
              h('button', { class: 'btn small', onclick: function () { copyText(core, row.url) } }, t('hub.sn.copy')),
              h('button', { class: 'btn small', onclick: function () { window.open(row.url, '_blank') } }, t('hub.sn.open')),
              h('button', { class: 'btn small danger', onclick: function () {
                core.confirmDialog(t('hub.sn.deleteTitle'), t('hub.sn.deleteConfirm', { name: row.description || row.url || ('#' + row.id) })).then(function (yes) {
                  if (!yes) return
                  core.api('hub/sniff/delete', { ids: [row.id] }).then(function () {
                    core.toast(t('common.deleted'), 'ok')
                    load()
                  }).catch(function (error) { core.reportError(t('common.error'), error) })
                })
              } }, t('hub.sn.delete')))
          } }
        ], items) : h('div', { class: 'notice' }, t('hub.sn.empty'))),
      // 右侧下载队列
      h('aside', { class: 'panel', style: 'width:300px;flex:0 0 auto' },
        h('div', { class: 'toolbar' },
          h('strong', null, t('hub.sn.queue')),
          h('span', { class: 'pill' }, t('hub.sn.running', { count: state.running })),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () {
            core.confirmDialog(t('hub.sn.cleanDone'), t('hub.sn.cleanDoneConfirm')).then(function (yes) {
              if (!yes) return
              core.api('hub/dl/clear', {}).then(function () { core.toast(t('common.deleted'), 'ok'); loadTasks(core, state, false) }).catch(function (error) { core.reportError(t('common.error'), error) })
            })
          } }, t('hub.sn.cleanDone'))),
        (state.tasks || []).length ? state.tasks.map(function (task) {
          var percent = Math.round(task.progress || 0)
          return h('article', { class: 'notice', style: 'margin-top:8px' },
            h('div', { class: 'toolbar' },
              h('strong', null, (task.title || '').slice(0, 24)),
              h('div', { class: 'spacer' }),
              h('span', { class: 'muted' }, t('hub.sn.taskStatus.' + task.status))),
            h('div', { class: 'progress', style: 'height:6px;background:#eee;border-radius:3px;margin:4px 0' },
              h('div', { style: 'width:' + percent + '%;height:100%;background:#ff2442;border-radius:3px' })),
            h('div', { class: 'muted' }, task.status === 'RUNNING'
              ? formatSpeed(task.speed) + ' - ETA ' + formatEta(task.eta) + ' · ' + percent + '%'
              : task.status === 'FAILED' ? task.error
                : task.status === 'DONE' ? task.localPath
                  : task.status === 'PAUSED' ? percent + '%' : t('hub.sn.waiting')),
            h('div', { class: 'toolbar', style: 'margin:4px 0 0' },
              task.status === 'RUNNING' ? h('button', { class: 'btn small', onclick: function () {
                core.api('hub/dl/pause', { id: task.id }).then(function () { core.toast(t('common.updated'), 'ok'); loadTasks(core, state, false) }).catch(function (error) { core.reportError(t('common.error'), error) })
              } }, t('hub.sn.pause')) : null,
              task.status === 'PAUSED' || task.status === 'FAILED' ? h('button', { class: 'btn small', onclick: function () {
                core.api('hub/dl/retry', { id: task.id }).then(function () { core.toast(t('common.updated'), 'ok'); loadTasks(core, state, false) }).catch(function (error) { core.reportError(t('common.error'), error) })
              } }, task.status === 'PAUSED' ? t('hub.sn.resume') : t('hub.sn.retry')) : null,
              task.status === 'RUNNING' || task.status === 'WAITING' ? h('button', { class: 'btn small', onclick: function () {
                core.confirmDialog(t('hub.sn.cancelDownload'), t('hub.sn.cancelConfirm', { name: task.title || ('#' + task.id) })).then(function (yes) {
                  if (!yes) return
                  core.api('hub/dl/cancel', { id: task.id }).then(function () { core.toast(t('common.updated'), 'ok'); loadTasks(core, state, false) }).catch(function (error) { core.reportError(t('common.error'), error) })
                })
              } }, t('hub.sn.cancelDownload')) : null,
              task.status === 'DONE' ? h('button', { class: 'btn small', title: task.localPath || '', onclick: function () { copyText(core, task.localPath) } }, t('hub.sn.copyPath')) : null,
              task.status !== 'RUNNING' && task.status !== 'WAITING' ? h('button', { class: 'btn small danger', onclick: function () {
                core.confirmDialog(t('hub.sn.taskDeleteTitle'), t('hub.sn.taskDeleteConfirm', { name: task.title || ('#' + task.id) })).then(function (yes) {
                  if (!yes) return
                  core.api('hub/dl/delete', { ids: [task.id] }).then(function () {
                    core.toast(t('common.deleted'), 'ok')
                    loadTasks(core, state, false)
                  }).catch(function (error) { core.reportError(t('common.error'), error) })
                })
              } }, t('hub.sn.delete')) : null))
        }) : h('div', { class: 'notice', style: 'margin-top:8px' }, h('div', null, t('hub.sn.queueEmpty')), h('div', { class: 'muted' }, t('hub.sn.queueHint'))))
    )
  })

  function openPreview (core, row) {
    var media
    if (row.type === 'video') media = document.createElement('video')
    else if (row.type === 'audio') media = document.createElement('audio')
    else media = null
    if (media) {
      media.setAttribute('src', row.url)
      media.setAttribute('controls', '')
      media.style.maxWidth = '100%'
    }
    var modal = null
    var close = function () { if (modal) modal.close() }
    var content = core.h('div', null,
      core.h('div', { class: 'toolbar' },
        core.h('strong', null, row.description || row.url),
        core.h('div', { class: 'spacer' }),
        core.h('button', { class: 'btn small', onclick: close }, core.t('common.close'))),
      media || core.h('div', { class: 'notice' }, core.t('hub.sn.streamHint') + '：' + row.url))
    modal = core.openModal({ content: content, width: 'min(640px,94vw)' })
  }

  function formatSize (bytes) {
    var value = Number(bytes) || 0
    if (value >= 1024 * 1024 * 1024) return (value / 1024 / 1024 / 1024).toFixed(2) + ' GB'
    if (value >= 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB'
    if (value >= 1024) return (value / 1024).toFixed(1) + ' KB'
    return value + ' B'
  }

  // ---------------- yt-dlp 解析下载（移植自 Videdown） ----------------
  hub.text['hub.yp.title'] = { zh: '链接解析下载（yt-dlp）', en: 'Link parse & download (yt-dlp)' }
  hub.text['hub.yp.unavailable'] = { zh: '未找到 yt-dlp：安装后即可解析 YouTube 等千余站点（https://github.com/yt-dlp/yt-dlp）。', en: 'yt-dlp not found: install it to parse YouTube and 1000+ sites.' }
  hub.text['hub.yp.url'] = { zh: '视频链接', en: 'Video URL' }
  hub.text['hub.yp.parse'] = { zh: '解析视频信息', en: 'Parse' }
  hub.text['hub.yp.parsing'] = { zh: '解析中…', en: 'Parsing…' }
  hub.text['hub.yp.formats'] = { zh: '视频格式 (MP4) · 共 {count} 个', en: 'Video formats · {count}' }
  hub.text['hub.yp.audioFormats'] = { zh: '纯音频格式 · 共 {count} 个', en: 'Audio-only formats · {count}' }
  hub.text['hub.yp.audioTracks'] = { zh: '音频轨道 · 共 {count} 个', en: 'Audio tracks · {count}' }
  hub.text['hub.yp.subtitles'] = { zh: '字幕 · 共 {count} 个', en: 'Subtitles · {count}' }
  hub.text['hub.yp.unknownSize'] = { zh: '未知大小', en: 'Unknown size' }
  hub.text['hub.yp.download'] = { zh: '立即下载所选资源', en: 'Download selected' }
  hub.text['hub.yp.downloadAudio'] = { zh: '下载纯音频', en: 'Download audio' }
  hub.text['hub.yp.downloadSubtitle'] = { zh: '下载字幕', en: 'Download subtitles' }
  hub.text['hub.yp.downloading'] = { zh: '正在下载…', en: 'Downloading…' }
  hub.text['hub.yp.noFormat'] = { zh: '还没有可选的格式：先解析视频信息。', en: 'No formats yet: parse first.' }
  hub.text['hub.yp.saved'] = { zh: '已保存到数字资产：{name}', en: 'Saved to assets: {name}' }

  hub.register('ytdlp', function (ctx) {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var S = core.S
    if (!S.hubYtdlp) S.hubYtdlp = { status: null, url: '', info: null, busy: '', formatId: '', error: '' }
    var st = S.hubYtdlp
    if (!st.status) {
      core.api('hub/ytdlp').then(function (status) { st.status = status; core.render() }).catch(function () { st.status = { available: false }; core.render() })
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    if (!st.status.available) {
      return h('div', { class: 'panel' }, h('h3', { style: 'margin:0 0 6px' }, t('hub.yp.title')), h('div', { class: 'notice warn' }, t('hub.yp.unavailable')))
    }
    var parse = function () {
      if (!st.url.trim()) { core.toast(t('modal.required'), 'error'); return }
      st.busy = 'parse'
      st.error = ''
      core.render()
      core.api('hub/ytdlp/parse', { url: st.url }).then(function (info) {
        st.info = info
        st.formatId = (info.formats[0] || {}).formatId || ''
      }).catch(function (error) { st.error = error.message || String(error) }).then(function () { st.busy = ''; core.render() })
    }
    var download = function (mode, formatId, subtitleLang) {
      st.busy = 'download'
      core.render()
      core.api('hub/ytdlp/download', { url: st.url, mode: mode, formatId: formatId, subtitleLang: subtitleLang }).then(function (result) {
        core.toast(t('hub.yp.saved', { name: result.fileName }), 'ok')
      }).catch(function (error) { core.reportError(t('common.error'), error) }).then(function () { st.busy = ''; core.render() })
    }
    var info = st.info
    var formatCard = function (format) {
      return h('label', { class: 'check', style: 'display:flex;gap:6px;align-items:center;margin:2px 0' },
        h('input', { type: 'radio', name: 'fmt', 'aria-label': (format.height ? format.height + 'P' : format.ext) + ' · ' + format.ext + ' · ' + (format.filesize ? formatSize(format.filesize) : t('hub.yp.unknownSize')), checked: st.formatId === format.formatId, onchange: function () { st.formatId = format.formatId; core.render() } }),
        h('span', null, (format.height ? format.height + 'P' : format.ext) + ' · ' + format.ext + ' · ' + (format.filesize ? formatSize(format.filesize) : t('hub.yp.unknownSize'))))
    }
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('hub.yp.title')),
      h('div', { class: 'toolbar' },
        h('input', { type: 'text', placeholder: t('hub.yp.url'), 'aria-label': t('hub.yp.url'), value: st.url, style: 'flex:1;min-width:240px', onchange: function (event) { st.url = event.target.value.trim() } }),
        h('button', { class: 'btn primary', disabled: st.busy === 'parse', onclick: parse }, st.busy === 'parse' ? t('hub.yp.parsing') : t('hub.yp.parse'))),
      st.error ? h('div', { class: 'notice error' }, st.error) : null,
      info ? h('div', null,
        h('section', { class: 'panel', style: 'margin:10px 0;display:flex;gap:10px' },
          info.thumbnail ? h('img', { src: info.thumbnail, style: 'width:120px;height:68px;object-fit:cover', alt: '' }) : null,
          h('div', null, h('strong', null, info.title), h('div', { class: 'muted' }, info.uploader + ' · ' + Math.round(info.duration) + 's'))),
        h('h4', { class: 'section-title' }, t('hub.yp.formats', { count: info.formats.length })),
        info.formats.length ? h('div', { style: 'display:grid;grid-template-columns:repeat(2,1fr)' }, info.formats.map(formatCard)) : h('div', { class: 'notice' }, t('hub.yp.noFormat')),
        info.audioFormats.length ? h('div', null, h('h4', { class: 'section-title' }, t('hub.yp.audioFormats', { count: info.audioFormats.length })), h('div', { class: 'toolbar' }, h('button', { class: 'btn small', disabled: st.busy === 'download', onclick: function () { download('audio') } }, t('hub.yp.downloadAudio')))) : null,
        info.audioTracks.length ? h('div', null, h('h4', { class: 'section-title' }, t('hub.yp.audioTracks', { count: info.audioTracks.length })), h('div', { class: 'muted' }, info.audioTracks.map(function (track) { return track.name + (track.language ? '(' + track.language + ')' : '') }).join('、'))) : null,
        info.subtitles.length ? h('div', null, h('h4', { class: 'section-title' }, t('hub.yp.subtitles', { count: info.subtitles.length })), h('div', { class: 'toolbar' }, info.subtitles.map(function (lang) {
          return h('button', { class: 'btn small', disabled: st.busy === 'download', onclick: function () { download('subtitle', '', lang) } }, lang)
        }))) : null,
        h('div', { class: 'toolbar', style: 'margin-top:10px' },
          h('button', { class: 'btn primary', disabled: st.busy === 'download' || !st.formatId, onclick: function () { download('video', st.formatId) } }, st.busy === 'download' ? t('hub.yp.downloading') : t('hub.yp.download')))) : null
    )
  })
})(window)
