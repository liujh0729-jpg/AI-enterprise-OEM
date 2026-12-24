/**
 * 新媒体矩阵运营 · 方法与合规 视图集。
 *
 * 把只注册了后端与 MCP 的模块接到面板：
 * - content-engine：GEO 内容引擎（组装 / 校验 / 诊断）
 * - compliance：合规词库扫描与改写
 * - growth-playbook：漏斗 / A·B 测试 / ROI / BANT
 * - trade：外贸线索表归一化、去重、外联文案检查、客户回复分析
 * - project-sales：项目商机 100 分制评分、五段式战报、跟进标签流转
 *
 * 全部调用本插件自己的 hub 动作，不访问任何外部服务；无构建，保持 ES5。
 */
;(function (window) {
  'use strict'
  var hub = window.__AWBHUB__
  if (!hub) return

  // 共享
  hub.text['hub.ce.colon'] = { zh: '：', en: ': ' }
  hub.text['hub.ce.semi'] = { zh: '；', en: '; ' }
  hub.text['hub.ce.enumJoin'] = { zh: '、', en: ', ' }
  hub.text['hub.ce.score'] = { zh: '得分 ', en: 'Score ' }
  hub.text['hub.ce.noIssues'] = { zh: '没有发现问题', en: 'No issues found' }
  hub.text['hub.ce.colLevel'] = { zh: '级别', en: 'Level' }
  hub.text['hub.ce.colRule'] = { zh: '规则', en: 'Rule' }
  hub.text['hub.ce.colMessage'] = { zh: '说明', en: 'Message' }
  hub.text['hub.ce.colEvidence'] = { zh: '证据', en: 'Evidence' }
  hub.text['hub.ce.colSuggestion'] = { zh: '建议', en: 'Suggestion' }
  hub.text['hub.ce.colScore'] = { zh: '得分', en: 'Score' }
  hub.text['hub.ce.levelError'] = { zh: '错误', en: 'Error' }
  hub.text['hub.ce.levelWarn'] = { zh: '提醒', en: 'Warning' }

  // 解析 JSON 失败时用于拼接错误消息的字段名（jsonOf 的 label）。
  hub.text['hub.pb.jsonThreshold'] = { zh: '阈值', en: 'thresholds' }
  hub.text['hub.pb.jsonDiagItems'] = { zh: '诊断项', en: 'diagnosis items' }
  hub.text['hub.pb.jsonRows'] = { zh: '表格行', en: 'table rows' }
  hub.text['hub.pb.jsonFacts'] = { zh: '事实', en: 'facts' }

  // GEO 内容引擎
  hub.text['hub.ce.title'] = { zh: 'GEO 内容引擎', en: 'GEO content engine' }
  hub.text['hub.ce.tabCompose'] = { zh: '组装提示词', en: 'Compose prompt' }
  hub.text['hub.ce.tabValidate'] = { zh: '正文校验', en: 'Validate text' }
  hub.text['hub.ce.tabDiagnose'] = { zh: '可见度诊断', en: 'Visibility diagnosis' }
  hub.text['hub.ce.formatGuide'] = { zh: '指南', en: 'Guide' }
  hub.text['hub.ce.formatHowTo'] = { zh: '怎么做', en: 'How-to' }
  hub.text['hub.ce.formatComparison'] = { zh: '对比', en: 'Comparison' }
  hub.text['hub.ce.formatListicle'] = { zh: '清单', en: 'Listicle' }
  hub.text['hub.ce.formatFaq'] = { zh: '问答', en: 'FAQ' }
  hub.text['hub.ce.formatCaseStudy'] = { zh: '案例复盘', en: 'Case study' }
  hub.text['hub.ce.formatDeepDive'] = { zh: '深度长文', en: 'Deep dive' }
  hub.text['hub.ce.topic'] = { zh: '主题', en: 'Topic' }
  hub.text['hub.ce.topicPlaceholder'] = { zh: '例如：杭州装修公司怎么选', en: 'e.g. How to choose a renovation company in Hangzhou' }
  hub.text['hub.ce.format'] = { zh: '内容格式', en: 'Format' }
  hub.text['hub.ce.brand'] = { zh: '品牌', en: 'Brand' }
  hub.text['hub.ce.keywords'] = { zh: '关键词（逗号分隔）', en: 'Keywords (comma-separated)' }
  hub.text['hub.ce.modelOptional'] = { zh: '模型可选：不选只出模板大纲', en: 'Model optional: without it you get a template outline only' }
  hub.text['hub.ce.compose'] = { zh: '组装', en: 'Compose' }
  hub.text['hub.ce.terminologyOk'] = { zh: '术语分层没有发现问题', en: 'No terminology layer issues' }
  hub.text['hub.ce.outline'] = { zh: '大纲', en: 'Outline' }
  hub.text['hub.ce.colStep'] = { zh: '步骤', en: 'Step' }
  hub.text['hub.ce.colPrompt'] = { zh: '可选提示词', en: 'Optional prompt' }
  hub.text['hub.ce.schemaSkeleton'] = { zh: '结构化数据骨架', en: 'Structured data skeleton' }
  hub.text['hub.ce.text'] = { zh: '正文', en: 'Body text' }
  hub.text['hub.ce.limits'] = { zh: '阈值覆盖（可选 JSON）', en: 'Limit overrides (optional JSON)' }
  hub.text['hub.ce.validate'] = { zh: '校验', en: 'Validate' }
  hub.text['hub.ce.metricsChars'] = { zh: '字数 ', en: 'Characters ' }
  hub.text['hub.ce.metricsSentences'] = { zh: ' · 句数 ', en: ' · Sentences ' }
  hub.text['hub.ce.metricsAvg'] = { zh: ' · 平均句长 ', en: ' · Avg sentence length ' }
  hub.text['hub.ce.metricsMax'] = { zh: ' · 最长 ', en: ' · Longest ' }
  hub.text['hub.ce.metricsH3'] = { zh: ' · H3 ', en: ' · H3 ' }
  hub.text['hub.ce.metricsSections'] = { zh: ' · 小节 ', en: ' · Sections ' }
  hub.text['hub.ce.diagnoseHint'] = { zh: '每行一个诊断项 JSON：{"endpoint":"页面","root":"结论","status":"ok|part|gap|todo","evidence":"证据","kind":"measured|inferred|unverified"}', en: 'One diagnostic item JSON per line: {"endpoint":"page","root":"conclusion","status":"ok|part|gap|todo","evidence":"evidence","kind":"measured|inferred|unverified"}' }
  hub.text['hub.ce.diagnosePlaceholder'] = { zh: '[{"endpoint":"首屏","root":"加载慢","status":"gap","evidence":"LCP 4.2s","kind":"measured"}]', en: '[{"endpoint":"First screen","root":"Slow load","status":"gap","evidence":"LCP 4.2s","kind":"measured"}]' }
  hub.text['hub.ce.diagnose'] = { zh: '诊断', en: 'Diagnose' }
  hub.text['hub.ce.verdict'] = { zh: '结论：', en: 'Verdict: ' }
  hub.text['hub.ce.colEndpoint'] = { zh: '端点', en: 'Endpoint' }
  hub.text['hub.ce.colStatus'] = { zh: '状态', en: 'Status' }
  hub.text['hub.ce.colEvidenceMix'] = { zh: '证据构成', en: 'Evidence mix' }
  hub.text['hub.ce.measured'] = { zh: '实测 ', en: 'Measured ' }
  hub.text['hub.ce.inferred'] = { zh: ' · 推断 ', en: ' · Inferred ' }
  hub.text['hub.ce.unverified'] = { zh: ' · 未验证 ', en: ' · Unverified ' }
  hub.text['hub.ce.colRootCause'] = { zh: '根因', en: 'Root cause' }

  // 合规扫描
  hub.text['hub.cp.title'] = { zh: '合规扫描', en: 'Compliance scan' }
  hub.text['hub.cp.rewrite'] = { zh: '一键改写', en: 'Rewrite' }
  hub.text['hub.cp.scan'] = { zh: '扫描', en: 'Scan' }
  hub.text['hub.cp.hint'] = { zh: '检查极限词、医疗/金融/教育/招商等风险表述；HARD 为明显违规承诺，SOFT 为高风险措辞。', en: 'Checks absolute words and risky claims in medical, finance, education and franchising; HARD means a clear forbidden promise, SOFT means high-risk wording.' }
  hub.text['hub.cp.placeholder'] = { zh: '粘贴要检查的文案…', en: 'Paste the copy to check…' }
  hub.text['hub.cp.hardCount'] = { zh: '违规承诺 ', en: 'Forbidden promises ' }
  hub.text['hub.cp.softCount'] = { zh: ' · 高风险表述 ', en: ' · High-risk wording ' }
  hub.text['hub.cp.colWord'] = { zh: '词', en: 'Word' }
  hub.text['hub.cp.colCategory'] = { zh: '类目', en: 'Category' }
  hub.text['hub.cp.colContext'] = { zh: '上下文', en: 'Context' }
  hub.text['hub.cp.rewriteResult'] = { zh: '改写结果（', en: 'Rewrite result (' }
  hub.text['hub.cp.rewriteResultSuffix'] = { zh: ' 处）', en: ' changes)' }
  hub.text['hub.cp.copy'] = { zh: '复制', en: 'Copy' }

  // 增长方法
  hub.text['hub.gp.title'] = { zh: '增长方法', en: 'Growth playbook' }
  hub.text['hub.gp.tabFunnel'] = { zh: '漏斗', en: 'Funnel' }
  hub.text['hub.gp.tabAb'] = { zh: 'A/B 测试', en: 'A/B test' }
  hub.text['hub.gp.tabRoi'] = { zh: 'ROI', en: 'ROI' }
  hub.text['hub.gp.tabBant'] = { zh: 'BANT', en: 'BANT' }
  hub.text['hub.gp.funnelImpression'] = { zh: '曝光', en: 'Impressions' }
  hub.text['hub.gp.funnelClick'] = { zh: '点击', en: 'Clicks' }
  hub.text['hub.gp.funnelEngage'] = { zh: '互动', en: 'Engagements' }
  hub.text['hub.gp.funnelFollow'] = { zh: '关注', en: 'Follows' }
  hub.text['hub.gp.funnelInquiry'] = { zh: '私信/咨询', en: 'DMs / inquiries' }
  hub.text['hub.gp.funnelDeal'] = { zh: '成交', en: 'Deals' }
  hub.text['hub.gp.calculate'] = { zh: '计算', en: 'Calculate' }
  hub.text['hub.gp.colStage'] = { zh: '环节', en: 'Stage' }
  hub.text['hub.gp.colCount'] = { zh: '数量', en: 'Count' }
  hub.text['hub.gp.colRate'] = { zh: '转化率', en: 'Conversion rate' }
  hub.text['hub.gp.colBenchmark'] = { zh: '基准', en: 'Benchmark' }
  hub.text['hub.gp.colVerdict'] = { zh: '判定', en: 'Verdict' }
  hub.text['hub.gp.below'] = { zh: '低于基准', en: 'Below benchmark' }
  hub.text['hub.gp.above'] = { zh: '高于基准', en: 'Above benchmark' }
  hub.text['hub.gp.normal'] = { zh: '正常', en: 'Normal' }
  hub.text['hub.gp.overallRate'] = { zh: '整体转化率 ', en: 'Overall conversion rate ' }
  hub.text['hub.gp.aViews'] = { zh: 'A 组播放量', en: 'Group A views' }
  hub.text['hub.gp.aConv'] = { zh: 'A 组转化数', en: 'Group A conversions' }
  hub.text['hub.gp.bViews'] = { zh: 'B 组播放量', en: 'Group B views' }
  hub.text['hub.gp.bConv'] = { zh: 'B 组转化数', en: 'Group B conversions' }
  hub.text['hub.gp.minSample'] = { zh: '最小样本', en: 'Min sample' }
  hub.text['hub.gp.judge'] = { zh: '判定', en: 'Judge' }
  hub.text['hub.gp.inconclusive'] = { zh: '样本不足 / 不确定', en: 'Insufficient sample / inconclusive' }
  hub.text['hub.gp.keep'] = { zh: '保留 ', en: 'Keep ' }
  hub.text['hub.gp.abRates'] = { zh: 'A ', en: 'A ' }
  hub.text['hub.gp.abBRate'] = { zh: ' · B ', en: ' · B ' }
  hub.text['hub.gp.abNeeded'] = { zh: ' · 每组建议样本 ', en: ' · Suggested sample per group ' }
  hub.text['hub.gp.spend'] = { zh: '投入（元）', en: 'Spend (CNY)' }
  hub.text['hub.gp.revenue'] = { zh: '收入（元）', en: 'Revenue (CNY)' }
  hub.text['hub.gp.profit'] = { zh: '毛利 ', en: 'Gross profit ' }
  hub.text['hub.gp.yuan'] = { zh: ' 元', en: ' CNY' }
  hub.text['hub.gp.roiSuffix'] = { zh: ' · ROI ', en: ' · ROI ' }
  hub.text['hub.gp.roiNa'] = { zh: '不适用（零投入）', en: 'N/A (no spend)' }
  hub.text['hub.gp.budget'] = { zh: '预算', en: 'Budget' }
  hub.text['hub.gp.authority'] = { zh: '决策权', en: 'Authority' }
  hub.text['hub.gp.need'] = { zh: '需求', en: 'Need' }
  hub.text['hub.gp.timeline'] = { zh: '时间线', en: 'Timeline' }
  hub.text['hub.gp.bantScore'] = { zh: '评分', en: 'Score' }
  hub.text['hub.gp.score100'] = { zh: ' / 100', en: ' / 100' }
  hub.text['hub.gp.missing'] = { zh: '还缺：', en: 'Still missing: ' }
  hub.text['hub.gp.bantComplete'] = { zh: '四项齐全，可以推进', en: 'All four present, ready to proceed' }

  // 外贸线索
  hub.text['hub.trade.title'] = { zh: '外贸线索', en: 'Trade leads' }
  hub.text['hub.trade.tabNormalize'] = { zh: '表格归一化', en: 'Normalize table' }
  hub.text['hub.trade.tabDedupe'] = { zh: '去重', en: 'Dedupe' }
  hub.text['hub.trade.tabCopy'] = { zh: '外联文案', en: 'Outreach copy' }
  hub.text['hub.trade.tabReply'] = { zh: '回复分析', en: 'Reply analysis' }
  hub.text['hub.trade.rowsHint'] = { zh: '粘贴 JSON 数组，例如 [{"公司名称":"甲公司","产品":"沙发","地区":"迪拜","邮箱":"a@b.com"}]；未知列会保留在 extras 里。', en: 'Paste a JSON array, e.g. [{"company":"Acme","product":"sofa","region":"Dubai","email":"a@b.com"}]; unknown columns are kept in extras.' }
  hub.text['hub.trade.normalize'] = { zh: '归一化', en: 'Normalize' }
  hub.text['hub.trade.dedupe'] = { zh: '去重', en: 'Dedupe' }
  hub.text['hub.trade.summary'] = { zh: '共 ', en: 'Total ' }
  hub.text['hub.trade.summaryMissing'] = { zh: ' 行，缺必填列 ', en: ' rows, ' }
  hub.text['hub.trade.summaryMissingSuffix'] = { zh: ' 行缺必填列；额外列：', en: ' rows missing required columns; extra columns: ' }
  hub.text['hub.trade.none'] = { zh: '无', en: 'none' }
  hub.text['hub.trade.imported'] = { zh: '已导入线索池：新增 ', en: 'Imported to lead pool: ' }
  hub.text['hub.trade.importedMerged'] = { zh: '，合并 ', en: ', merged ' }
  hub.text['hub.trade.importToPool'] = { zh: '导入到线索池', en: 'Import to lead pool' }
  hub.text['hub.trade.colCompany'] = { zh: '公司', en: 'Company' }
  hub.text['hub.trade.colProduct'] = { zh: '产品', en: 'Product' }
  hub.text['hub.trade.colRegion'] = { zh: '地区', en: 'Region' }
  hub.text['hub.trade.colMissing'] = { zh: '缺失列', en: 'Missing columns' }
  hub.text['hub.trade.complete'] = { zh: '完整', en: 'Complete' }
  hub.text['hub.trade.colDuplicateKey'] = { zh: '重复键', en: 'Duplicate key' }
  hub.text['hub.trade.colTimes'] = { zh: '次数', en: 'Times' }
  hub.text['hub.trade.colRowNumbers'] = { zh: '行号', en: 'Row numbers' }
  hub.text['hub.trade.noDuplicates'] = { zh: '没有重复行', en: 'No duplicate rows' }
  hub.text['hub.trade.copyText'] = { zh: '外联文案', en: 'Outreach copy' }
  hub.text['hub.trade.facts'] = { zh: '已核实事实（JSON，可空）', en: 'Verified facts (JSON, optional)' }
  hub.text['hub.trade.factsReply'] = { zh: '背景事实（JSON，可空）', en: 'Context facts (JSON, optional)' }
  hub.text['hub.trade.check'] = { zh: '检查', en: 'Check' }
  hub.text['hub.trade.colIssue'] = { zh: '问题', en: 'Issue' }
  hub.text['hub.trade.colQuote'] = { zh: '原文', en: 'Quote' }
  hub.text['hub.trade.copyOk'] = { zh: '文案没有发现问题', en: 'No issues found in the copy' }
  hub.text['hub.trade.fabe'] = { zh: 'FABE：', en: 'FABE: ' }
  hub.text['hub.trade.fabeComplete'] = { zh: '结构完整', en: 'Complete structure' }
  hub.text['hub.trade.fabeMissing'] = { zh: '缺 ', en: 'Missing ' }
  hub.text['hub.trade.colMissingPart'] = { zh: '缺失部分', en: 'Missing part' }
  hub.text['hub.trade.colHint'] = { zh: '补全提示', en: 'Hint' }
  hub.text['hub.trade.replyText'] = { zh: '客户回复原文', en: 'Customer reply' }
  hub.text['hub.trade.analyze'] = { zh: '分析', en: 'Analyze' }
  hub.text['hub.trade.colDimension'] = { zh: '维度', en: 'Dimension' }
  hub.text['hub.trade.colScore'] = { zh: '得分', en: 'Score' }
  hub.text['hub.trade.scoreMax'] = { zh: ' / ', en: ' / ' }

  // 项目商机
  hub.text['hub.ps.title'] = { zh: '项目商机', en: 'Project opportunities' }
  hub.text['hub.ps.tabScore'] = { zh: '商机评分', en: 'Score' }
  hub.text['hub.ps.tabReport'] = { zh: '战报', en: 'Battle report' }
  hub.text['hub.ps.tabTransition'] = { zh: '跟进流转', en: 'Follow-up flow' }
  hub.text['hub.ps.stageIntent'] = { zh: '意向', en: 'Intent' }
  hub.text['hub.ps.stageTender'] = { zh: '招标', en: 'Tender' }
  hub.text['hub.ps.stageNegotiation'] = { zh: '谈判', en: 'Negotiation' }
  hub.text['hub.ps.stageAwarded'] = { zh: '中标', en: 'Awarded' }
  hub.text['hub.ps.stageContract'] = { zh: '签约', en: 'Contract' }
  hub.text['hub.ps.labelValid'] = { zh: '跟进有效', en: 'Valid follow-up' }
  hub.text['hub.ps.labelAgain'] = { zh: '需再跟进', en: 'Follow up again' }
  hub.text['hub.ps.labelWon'] = { zh: '已成交', en: 'Won' }
  hub.text['hub.ps.labelNoInterest'] = { zh: '无意向', en: 'No interest' }
  hub.text['hub.ps.labelLost'] = { zh: '已流失', en: 'Lost' }
  hub.text['hub.ps.need'] = { zh: '需求描述', en: 'Need description' }
  hub.text['hub.ps.stage'] = { zh: '采购阶段', en: 'Purchasing stage' }
  hub.text['hub.ps.publishedAt'] = { zh: '发布日期', en: 'Published on' }
  hub.text['hub.ps.amount'] = { zh: '项目金额（元）', en: 'Project amount (CNY)' }
  hub.text['hub.ps.region'] = { zh: '项目地区', en: 'Project region' }
  hub.text['hub.ps.buyerRegion'] = { zh: '甲方所在地', en: 'Buyer location' }
  hub.text['hub.ps.contactRole'] = { zh: '联系人角色', en: 'Contact role' }
  hub.text['hub.ps.contactRolePlaceholder'] = { zh: '采购经理', en: 'Purchasing manager' }
  hub.text['hub.ps.hasBudget'] = { zh: '有明确预算', en: 'Clear budget' }
  hub.text['hub.ps.hasUsage'] = { zh: '有明确用途', en: 'Clear use case' }
  hub.text['hub.ps.hasContact'] = { zh: '已找到关键联系人', en: 'Key contact found' }
  hub.text['hub.ps.hasContactInfo'] = { zh: '有联系方式', en: 'Contact info available' }
  hub.text['hub.ps.score'] = { zh: '评分', en: 'Score' }
  hub.text['hub.ps.colDimension'] = { zh: '维度', en: 'Dimension' }
  hub.text['hub.ps.colScore'] = { zh: '得分', en: 'Score' }
  hub.text['hub.ps.colReason'] = { zh: '理由', en: 'Reason' }
  hub.text['hub.ps.projectName'] = { zh: '项目名称', en: 'Project name' }
  hub.text['hub.ps.buyer'] = { zh: '甲方', en: 'Buyer' }
  hub.text['hub.ps.amountShort'] = { zh: '金额（元）', en: 'Amount (CNY)' }
  hub.text['hub.ps.stageShort'] = { zh: '阶段', en: 'Stage' }
  hub.text['hub.ps.regionShort'] = { zh: '地区', en: 'Region' }
  hub.text['hub.ps.milestones'] = { zh: '关键节点（每行：日期,事件）', en: 'Milestones (one per line: date,event)' }
  hub.text['hub.ps.competitors'] = { zh: '竞争对手（每行：名称,立场,报价）', en: 'Competitors (one per line: name,stance,price)' }
  hub.text['hub.ps.risks'] = { zh: '风险与对策（每行：风险,对策）', en: 'Risks and counters (one per line: risk,counter)' }
  hub.text['hub.ps.nextSteps'] = { zh: '下一步（每行：动作,负责人,截止）', en: 'Next steps (one per line: action,owner,due)' }
  hub.text['hub.ps.generateReport'] = { zh: '生成战报', en: 'Generate report' }
  hub.text['hub.ps.currentLabel'] = { zh: '当前标签', en: 'Current tag' }
  hub.text['hub.ps.changeTo'] = { zh: '改为', en: 'Change to' }
  hub.text['hub.ps.transition'] = { zh: '流转', en: 'Transition' }
  hub.text['hub.ps.allowed'] = { zh: '可改为：', en: 'Can change to: ' }
  hub.text['hub.ps.terminal'] = { zh: '无（终态）', en: 'None (final state)' }
  hub.text['hub.ps.tradeSource'] = { zh: '外贸线索', en: 'Trade leads' }

  function stateOf (S, key, init) {
    if (!S[key]) S[key] = init
    return S[key]
  }

  function field (h, label, node, full) {
    return h('div', { class: 'field' + (full ? ' full' : '') }, h('label', null, label), node)
  }

  function textInput (h, value, oninput, placeholder, ariaLabel) {
    var attrs = { type: 'text', value: value || '', placeholder: placeholder || '', oninput: function (event) { oninput(event.target.value) } }
    if (ariaLabel) attrs['aria-label'] = ariaLabel
    return h('input', attrs)
  }

  function textArea (h, value, oninput, rows, placeholder, ariaLabel) {
    var attrs = { rows: rows || 4, placeholder: placeholder || '', oninput: function (event) { oninput(event.target.value) } }
    if (ariaLabel) attrs['aria-label'] = ariaLabel
    return h('textarea', attrs, value || '')
  }

  function jsonOf (text, label) {
    try {
      return JSON.parse(text)
    } catch (error) {
      throw new Error(label + '不是合法 JSON：' + (error && error.message ? error.message : String(error)))
    }
  }

  function run (core, state, action, body, assign) {
    if (state.busy) return
    state.busy = true
    state.error = ''
    core.render()
    core.api('hub/' + action, body).then(function (result) {
      assign(result)
    }).catch(function (error) {
      state.error = error && error.message ? error.message : String(error)
      core.reportError(core.t('common.error'), error)
    }).then(function () {
      state.busy = false
      core.render()
    })
  }

  function feedback (core, state) {
    var h = core.h
    var t = core.t
    return h('div', null,
      state.error ? h('div', { class: 'notice error', style: 'margin-top:8px' }, state.error) : null,
      state.busy ? h('div', { class: 'muted', style: 'margin-top:6px' }, t('common.loading')) : null)
  }

  function issueTable (core, issues) {
    var h = core.h
    var t = core.t
    if (!issues || !issues.length) return h('div', { class: 'notice', style: 'margin-top:8px' }, t('hub.ce.noIssues'))
    return core.table([
      { title: t('hub.ce.colLevel'), render: function (row) { return core.badge(row.level === 'error' ? t('hub.ce.levelError') : t('hub.ce.levelWarn'), row.level === 'error' ? 'red' : 'orange') } },
      { title: t('hub.ce.colRule'), key: 'rule' },
      { title: t('hub.ce.colMessage'), key: 'message' },
      { title: t('hub.ce.colEvidence'), render: function (row) { return row.evidence || '—' } }
    ], issues)
  }

  // 后端 meta 只回中文 label；按 format 映射到文案 key，未知格式回退后端 label。
  var FORMAT_LABEL_KEYS = {
    guide: 'hub.ce.formatGuide', 'how-to': 'hub.ce.formatHowTo', comparison: 'hub.ce.formatComparison',
    listicle: 'hub.ce.formatListicle', faq: 'hub.ce.formatFaq', 'case-study': 'hub.ce.formatCaseStudy', 'deep-dive': 'hub.ce.formatDeepDive'
  }

  // ------------------------------- GEO 内容引擎 -------------------------------
  var FALLBACK_FORMATS = [
    { format: 'guide', labelKey: 'hub.ce.formatGuide' }, { format: 'how-to', labelKey: 'hub.ce.formatHowTo' }, { format: 'comparison', labelKey: 'hub.ce.formatComparison' },
    { format: 'listicle', labelKey: 'hub.ce.formatListicle' }, { format: 'faq', labelKey: 'hub.ce.formatFaq' }, { format: 'case-study', labelKey: 'hub.ce.formatCaseStudy' }, { format: 'deep-dive', labelKey: 'hub.ce.formatDeepDive' }
  ]

  hub.register('content-engine', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = stateOf(core.S, 'hubContentEngine', {
      meta: null, tab: 'compose', topic: '', format: 'guide', brand: '', keywords: '',
      text: '', limits: '', items: '', composed: null, validated: null, diagnosed: null, busy: false, error: ''
    })
    if (!state.meta && !state.metaLoading) {
      state.metaLoading = true
      core.api('hub/content-engine/meta').then(function (meta) {
        state.meta = meta
      }).catch(function () {
        state.meta = { formats: FALLBACK_FORMATS }
      }).then(function () {
        state.metaLoading = false
        core.render()
      })
    }
    var formats = (state.meta && state.meta.formats) || FALLBACK_FORMATS
    var formatOptions = formats.map(function (item) {
      var labelKey = item.labelKey || FORMAT_LABEL_KEYS[item.format]
      return { value: item.format, label: labelKey ? t(labelKey) : item.label }
    })
    var formatSelect = core.singleSelect(formatOptions, state.format, function (value) { state.format = value; core.render() })
    formatSelect.setAttribute('aria-label', t('hub.ce.format'))
    var modelSelect = core.inlineModelSelect()
    modelSelect.setAttribute('aria-label', t('ai.model'))
    var tabs = [['compose', t('hub.ce.tabCompose')], ['validate', t('hub.ce.tabValidate')], ['diagnose', t('hub.ce.tabDiagnose')]]
    var body = null
    if (state.tab === 'compose') {
      body = h('div', null,
        h('div', { class: 'form-grid' },
          field(h, t('hub.ce.topic'), textInput(h, state.topic, function (value) { state.topic = value }, t('hub.ce.topicPlaceholder'), t('hub.ce.topic'))),
          field(h, t('hub.ce.format'), formatSelect),
          field(h, t('hub.ce.brand'), textInput(h, state.brand, function (value) { state.brand = value }, '', t('hub.ce.brand'))),
          field(h, t('hub.ce.keywords'), textInput(h, state.keywords, function (value) { state.keywords = value }, '', t('hub.ce.keywords')))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' },
          modelSelect,
          h('span', { class: 'muted' }, t('hub.ce.modelOptional')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var body = {
              topic: state.topic, format: state.format, brand: state.brand,
              keywords: state.keywords.split(/[,，]/).map(function (item) { return item.trim() }).filter(Boolean)
            }
            if (core.S.aiModel) body.model = core.S.aiModel
            run(core, state, 'content-engine/compose', body, function (result) { state.composed = result })
          } }, t('hub.ce.compose'))),
        feedback(core, state),
        state.composed
          ? h('div', { style: 'margin-top:10px' },
            h('div', { class: 'toolbar' }, h('strong', null, state.composed.rules.label), core.badge(state.composed.rules.schemaType, 'sky')),
            state.composed.terminology && state.composed.terminology.issues.length
              ? issueTable(core, state.composed.terminology.issues)
              : h('div', { class: 'muted' }, t('hub.ce.terminologyOk')),
            h('h4', { class: 'section-title' }, t('hub.ce.outline')),
            core.table([
              { title: '#', key: 'index' },
              { title: t('hub.ce.colStep'), key: 'title' },
              { title: t('hub.ce.colPrompt'), render: function (row) { return h('div', { class: 'muted' }, String(row.prompt).slice(0, 120)) } }
            ], state.composed.outline || []),
            h('h4', { class: 'section-title' }, t('hub.ce.schemaSkeleton')),
            h('pre', { class: 'excerpt', style: 'white-space:pre-wrap' }, JSON.stringify(state.composed.schema, null, 2)))
          : null)
    } else if (state.tab === 'validate') {
      body = h('div', null,
        h('div', { class: 'form-grid' },
          field(h, t('hub.ce.text'), textArea(h, state.text, function (value) { state.text = value }, 8, '', t('hub.ce.text')), true),
          field(h, t('hub.ce.keywords'), textInput(h, state.keywords, function (value) { state.keywords = value }, '', t('hub.ce.keywords'))),
          field(h, t('hub.ce.brand'), textInput(h, state.brand, function (value) { state.brand = value }, '', t('hub.ce.brand'))),
          field(h, t('hub.ce.limits'), textInput(h, state.limits, function (value) { state.limits = value }, '{"maxSentenceChars":60}', t('hub.ce.limits')))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' },
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var body = {
              text: state.text,
              keywords: state.keywords.split(/[,，]/).map(function (item) { return item.trim() }).filter(Boolean),
              brand: state.brand
            }
            try { if (state.limits.trim()) body.limits = jsonOf(state.limits, t('hub.pb.jsonThreshold')) } catch (error) { state.error = error.message; core.render(); return }
            run(core, state, 'content-engine/validate', body, function (result) { state.validated = result })
          } }, t('hub.ce.validate'))),
        feedback(core, state),
        state.validated
          ? h('div', { style: 'margin-top:10px' },
            issueTable(core, state.validated.issues),
            h('div', { class: 'muted', style: 'margin-top:6px' },
              t('hub.ce.metricsChars') + state.validated.metrics.chars + t('hub.ce.metricsSentences') + state.validated.metrics.sentences
              + t('hub.ce.metricsAvg') + state.validated.metrics.avgSentenceChars + t('hub.ce.metricsMax') + state.validated.metrics.maxSentenceChars
              + t('hub.ce.metricsH3') + state.validated.metrics.h3 + t('hub.ce.metricsSections') + state.validated.metrics.sections))
          : null)
    } else {
      body = h('div', null,
        h('div', { class: 'muted' }, t('hub.ce.diagnoseHint')),
        textArea(h, state.items, function (value) { state.items = value }, 8, t('hub.ce.diagnosePlaceholder'), t('hub.ce.tabDiagnose')),
        h('div', { class: 'toolbar', style: 'margin-top:8px' },
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var parsed
            try { parsed = jsonOf(state.items || '[]', t('hub.pb.jsonDiagItems')) } catch (error) { state.error = error.message; core.render(); return }
            run(core, state, 'content-engine/diagnose', { items: parsed }, function (result) { state.diagnosed = result })
          } }, t('hub.ce.diagnose'))),
        feedback(core, state),
        state.diagnosed
          ? h('div', { style: 'margin-top:10px' },
            h('div', { class: 'toolbar' }, h('strong', null, t('hub.ce.verdict') + state.diagnosed.verdict), core.badge(t('hub.ce.score') + state.diagnosed.score, state.diagnosed.score >= 80 ? 'green' : state.diagnosed.score >= 40 ? 'orange' : 'red')),
            h('div', { class: 'muted' }, state.diagnosed.summary),
            core.table([
              { title: t('hub.ce.colEndpoint'), key: 'endpoint' },
              { title: t('hub.ce.colStatus'), key: 'status' },
              { title: t('hub.ce.colScore'), key: 'score' },
              { title: t('hub.ce.colEvidenceMix'), render: function (row) { return t('hub.ce.measured') + row.measured + t('hub.ce.inferred') + row.inferred + t('hub.ce.unverified') + row.unverified } },
              { title: t('hub.ce.colRootCause'), render: function (row) { return (row.roots || []).join(t('hub.ce.semi')) || '—' } }
            ], state.diagnosed.endpoints || []))
          : null)
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.ce.title')), h('div', { class: 'spacer' }),
        h('div', { class: 'tabs' }, tabs.map(function (item) {
          return h('button', { class: 'tab' + (state.tab === item[0] ? ' active' : ''), onclick: function () { state.tab = item[0]; core.render() } }, item[1])
        }))),
      h('div', { style: 'margin-top:10px' }, body))
  })

  // ------------------------------- 合规扫描 -------------------------------
  hub.register('compliance', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = stateOf(core.S, 'hubCompliance', { text: '', scan: null, rewrite: null, busy: false, error: '' })
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.cp.title')), h('div', { class: 'spacer' }),
        h('button', { class: 'btn', disabled: state.busy, onclick: function () {
          run(core, state, 'compliance/rewrite', { text: state.text }, function (result) { state.rewrite = result })
        } }, t('hub.cp.rewrite')),
        h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
          run(core, state, 'compliance/scan', { text: state.text }, function (result) { state.scan = result })
        } }, t('hub.cp.scan'))),
      h('div', { class: 'muted', style: 'margin:4px 0 8px' }, t('hub.cp.hint')),
      textArea(h, state.text, function (value) { state.text = value }, 8, t('hub.cp.placeholder'), t('hub.cp.title')),
      feedback(core, state),
      state.scan
        ? h('div', { style: 'margin-top:10px' },
          h('div', { class: 'toolbar' },
            core.badge(state.scan.verdict, state.scan.verdict === 'PASS' ? 'green' : state.scan.verdict === 'REVIEW' ? 'orange' : 'red'),
            h('span', { class: 'muted' }, t('hub.cp.hardCount') + state.scan.counts.HARD + t('hub.cp.softCount') + state.scan.counts.SOFT),
            h('span', null, state.scan.summary)),
          state.scan.matches.length ? core.table([
            { title: t('hub.cp.colWord'), key: 'word' },
            { title: t('hub.ce.colLevel'), render: function (row) { return core.badge(row.level, row.level === 'HARD' ? 'red' : 'orange') } },
            { title: t('hub.cp.colCategory'), key: 'category' },
            { title: t('hub.cp.colContext'), render: function (row) { return h('span', { class: 'muted' }, row.context) } },
            { title: t('hub.ce.colSuggestion'), key: 'suggestion' }
          ], state.scan.matches) : null)
        : null,
      state.rewrite
        ? h('div', { style: 'margin-top:10px' },
          h('div', { class: 'toolbar' }, h('strong', null, t('hub.cp.rewriteResult') + state.rewrite.changed + t('hub.cp.rewriteResultSuffix')),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () {
              core.copyText(state.rewrite.text)
            } }, t('hub.cp.copy'))),
          h('pre', { class: 'excerpt', style: 'white-space:pre-wrap' }, state.rewrite.text))
        : null)
  })

  // ------------------------------- 增长方法 -------------------------------
  var FUNNEL_KEYS = [['impression', 'hub.gp.funnelImpression'], ['click', 'hub.gp.funnelClick'], ['engage', 'hub.gp.funnelEngage'], ['follow', 'hub.gp.funnelFollow'], ['inquiry', 'hub.gp.funnelInquiry'], ['deal', 'hub.gp.funnelDeal']]

  hub.register('growth-playbook', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = stateOf(core.S, 'hubGrowthPlaybook', {
      tab: 'funnel', counts: { impression: '', click: '', engage: '', follow: '', inquiry: '', deal: '' },
      aViews: '', aConv: '', bViews: '', bConv: '', minSample: '500',
      spend: '', revenue: '', bant: { budget: false, authority: false, need: false, timeline: false },
      funnel: null, ab: null, roi: null, bantResult: null, busy: false, error: ''
    })
    var tabs = [['funnel', t('hub.gp.tabFunnel')], ['ab', t('hub.gp.tabAb')], ['roi', t('hub.gp.tabRoi')], ['bant', t('hub.gp.tabBant')]]
    var body = null
    if (state.tab === 'funnel') {
      body = h('div', null,
        h('div', { class: 'form-grid' }, FUNNEL_KEYS.map(function (item) {
          var label = t(item[1])
          return field(h, label, h('input', { type: 'number', min: 0, 'aria-label': label, value: state.counts[item[0]], oninput: function (event) { state.counts[item[0]] = event.target.value } }))
        })),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var counts = {}
            FUNNEL_KEYS.forEach(function (item) { counts[item[0]] = Number(state.counts[item[0]] || 0) })
            run(core, state, 'growth-playbook/funnel', { counts: counts }, function (result) { state.funnel = result })
          } }, t('hub.gp.calculate'))),
        feedback(core, state),
        state.funnel
          ? h('div', { style: 'margin-top:10px' },
            h('div', { class: 'notice' }, state.funnel.advice),
            core.table([
              { title: t('hub.gp.colStage'), key: 'label' },
              { title: t('hub.gp.colCount'), key: 'count' },
              { title: t('hub.gp.colRate'), render: function (row) { return row.verdict === 'n/a' ? '—' : (row.rate * 100).toFixed(1) + '%' } },
              { title: t('hub.gp.colBenchmark'), render: function (row) { return (row.benchmark[0] * 100).toFixed(0) + '% - ' + (row.benchmark[1] * 100).toFixed(0) + '%' } },
              { title: t('hub.gp.colVerdict'), render: function (row) {
                return row.verdict === 'below' ? core.badge(t('hub.gp.below'), 'red') : row.verdict === 'above' ? core.badge(t('hub.gp.above'), 'green') : row.verdict === 'in' ? core.badge(t('hub.gp.normal'), 'sky') : '—'
              } }
            ], state.funnel.rows || []),
            h('div', { class: 'muted' }, t('hub.gp.overallRate') + (state.funnel.overallRate * 100).toFixed(2) + '%'))
          : null)
    } else if (state.tab === 'ab') {
      body = h('div', null,
        h('div', { class: 'form-grid' },
          field(h, t('hub.gp.aViews'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.gp.aViews'), value: state.aViews, oninput: function (event) { state.aViews = event.target.value } })),
          field(h, t('hub.gp.aConv'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.gp.aConv'), value: state.aConv, oninput: function (event) { state.aConv = event.target.value } })),
          field(h, t('hub.gp.bViews'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.gp.bViews'), value: state.bViews, oninput: function (event) { state.bViews = event.target.value } })),
          field(h, t('hub.gp.bConv'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.gp.bConv'), value: state.bConv, oninput: function (event) { state.bConv = event.target.value } })),
          field(h, t('hub.gp.minSample'), h('input', { type: 'number', min: 1, 'aria-label': t('hub.gp.minSample'), value: state.minSample, oninput: function (event) { state.minSample = event.target.value } }))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            run(core, state, 'growth-playbook/ab', {
              a: { views: Number(state.aViews || 0), conversions: Number(state.aConv || 0) },
              b: { views: Number(state.bViews || 0), conversions: Number(state.bConv || 0) },
              minSample: Number(state.minSample || 500)
            }, function (result) { state.ab = result })
          } }, t('hub.gp.judge'))),
        feedback(core, state),
        state.ab
          ? h('div', { class: 'notice', style: 'margin-top:10px' },
            h('div', { class: 'toolbar' },
              core.badge(state.ab.decision === 'inconclusive' ? t('hub.gp.inconclusive') : t('hub.gp.keep') + (state.ab.decision === 'keep-A' ? 'A' : 'B'), state.ab.decision === 'inconclusive' ? 'orange' : 'green'),
              h('span', { class: 'muted' }, t('hub.gp.abRates') + (state.ab.rateA * 100).toFixed(1) + '%' + t('hub.gp.abBRate') + (state.ab.rateB * 100).toFixed(1) + '%' + t('hub.gp.abNeeded') + state.ab.needed)),
            h('div', null, state.ab.reason))
          : null)
    } else if (state.tab === 'roi') {
      body = h('div', null,
        h('div', { class: 'form-grid' },
          field(h, t('hub.gp.spend'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.gp.spend'), value: state.spend, oninput: function (event) { state.spend = event.target.value } })),
          field(h, t('hub.gp.revenue'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.gp.revenue'), value: state.revenue, oninput: function (event) { state.revenue = event.target.value } }))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            run(core, state, 'growth-playbook/roi', { spend: Number(state.spend || 0), revenue: Number(state.revenue || 0) }, function (result) { state.roi = result })
          } }, t('hub.gp.calculate'))),
        feedback(core, state),
        state.roi
          ? h('div', { class: 'notice', style: 'margin-top:10px' },
            h('div', null, t('hub.gp.profit') + state.roi.profit + t('hub.gp.yuan') + t('hub.gp.roiSuffix') + (state.roi.roi === null ? t('hub.gp.roiNa') : (state.roi.roi * 100).toFixed(1) + '%')),
            h('div', { class: 'muted' }, state.roi.advice))
          : null)
    } else {
      body = h('div', null,
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap' }, [['budget', t('hub.gp.budget')], ['authority', t('hub.gp.authority')], ['need', t('hub.gp.need')], ['timeline', t('hub.gp.timeline')]].map(function (item) {
          var box = h('input', { type: 'checkbox', 'aria-label': item[1], checked: Boolean(state.bant[item[0]]), onchange: function (event) { state.bant[item[0]] = event.target.checked } })
          return h('label', { class: 'check' }, box, item[1])
        })),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            run(core, state, 'growth-playbook/bant', { answers: state.bant }, function (result) { state.bantResult = result })
          } }, t('hub.gp.bantScore'))),
        feedback(core, state),
        state.bantResult
          ? h('div', { class: 'notice', style: 'margin-top:10px' },
            h('div', { class: 'toolbar' }, core.badge(state.bantResult.grade, state.bantResult.grade === 'HOT' ? 'green' : state.bantResult.grade === 'WARM' ? 'orange' : 'gray'), h('span', null, t('hub.ce.score') + state.bantResult.score + t('hub.gp.score100'))),
            state.bantResult.missing.length ? h('div', { class: 'muted' }, t('hub.gp.missing') + state.bantResult.missing.join(t('hub.ce.enumJoin'))) : h('div', { class: 'muted' }, t('hub.gp.bantComplete')))
          : null)
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.gp.title')), h('div', { class: 'spacer' }),
        h('div', { class: 'tabs' }, tabs.map(function (item) {
          return h('button', { class: 'tab' + (state.tab === item[0] ? ' active' : ''), onclick: function () { state.tab = item[0]; core.render() } }, item[1])
        }))),
      h('div', { style: 'margin-top:10px' }, body))
  })

  // ------------------------------- 外贸线索 -------------------------------
  hub.register('trade', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = stateOf(core.S, 'hubTrade', {
      tab: 'normalize', rows: '', copyText: '', facts: '', reply: '',
      normalized: null, deduped: null, copyChecked: null, replyAnalysis: null, busy: false, error: ''
    })
    var tabs = [['normalize', t('hub.trade.tabNormalize')], ['dedupe', t('hub.trade.tabDedupe')], ['copy', t('hub.trade.tabCopy')], ['reply', t('hub.trade.tabReply')]]
    var rowsBody = function () {
      var parsed = jsonOf(state.rows || '[]', t('hub.pb.jsonRows'))
      if (!Array.isArray(parsed) || !parsed.length) throw new Error('请粘贴表格行：JSON 数组，每行是以中英文表头为键的对象')
      return { rows: parsed }
    }
    var body = null
    if (state.tab === 'normalize' || state.tab === 'dedupe') {
      body = h('div', null,
        h('div', { class: 'muted' }, t('hub.trade.rowsHint')),
        textArea(h, state.rows, function (value) { state.rows = value }, 8, '', t('hub.trade.tabNormalize')),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var payload
            try { payload = rowsBody() } catch (error) { state.error = error.message; core.render(); return }
            run(core, state, state.tab === 'normalize' ? 'trade/normalize' : 'trade/dedupe', payload, function (result) {
              if (state.tab === 'normalize') state.normalized = result
              else state.deduped = result
            })
          } }, state.tab === 'normalize' ? t('hub.trade.normalize') : t('hub.trade.dedupe'))),
        feedback(core, state),
        state.tab === 'normalize' && state.normalized
          ? h('div', { style: 'margin-top:10px' },
            h('div', { class: 'toolbar' },
              h('div', { class: 'muted' }, t('hub.trade.summary') + state.normalized.rows.length + t('hub.trade.summaryMissing') + state.normalized.missing + t('hub.trade.summaryMissingSuffix') + (Object.keys(state.normalized.extras || {}).join(t('hub.ce.enumJoin')) || t('hub.trade.none'))),
              h('div', { class: 'spacer' }),
              h('button', { class: 'btn small primary', disabled: state.busy, onclick: function () {
                var parsed
                try { parsed = jsonOf(state.rows || '[]', t('hub.pb.jsonRows')) } catch (error) { state.error = error.message; core.render(); return }
                run(core, state, 'leads/import-rows', { rows: parsed, industry: 'general', source: '外贸线索' }, function (result) {
                  core.toast(t('hub.trade.imported') + result.created + t('hub.trade.importedMerged') + result.merged, 'ok')
                })
              } }, t('hub.trade.importToPool'))),
            core.table([
              { title: '#', key: 'index' },
              { title: t('hub.trade.colCompany'), render: function (row) { return row.values.company || '—' } },
              { title: t('hub.trade.colProduct'), render: function (row) { return row.values.product || '—' } },
              { title: t('hub.trade.colRegion'), render: function (row) { return row.values.region || '—' } },
              { title: t('hub.trade.colMissing'), render: function (row) { return row.missing.length ? core.badge(row.missing.join(t('hub.ce.enumJoin')), 'orange') : core.badge(t('hub.trade.complete'), 'green') } }
            ], state.normalized.rows))
          : null,
        state.tab === 'dedupe' && state.deduped
          ? (state.deduped.duplicates.length
              ? core.table([
                { title: t('hub.trade.colDuplicateKey'), key: 'key' },
                { title: t('hub.trade.colCompany'), key: 'company' },
                { title: t('hub.trade.colProduct'), key: 'product' },
                { title: t('hub.trade.colRegion'), key: 'region' },
                { title: t('hub.trade.colTimes'), key: 'count' },
                { title: t('hub.trade.colRowNumbers'), render: function (row) { return row.indexes.join(', ') } }
              ], state.deduped.duplicates)
              : h('div', { class: 'notice', style: 'margin-top:10px' }, t('hub.trade.noDuplicates')))
          : null)
    } else if (state.tab === 'copy') {
      body = h('div', null,
        field(h, t('hub.trade.copyText'), textArea(h, state.copyText, function (value) { state.copyText = value }, 5, '', t('hub.trade.copyText')), true),
        field(h, t('hub.trade.facts'), textInput(h, state.facts, function (value) { state.facts = value }, '{"price":"100 USD","moq":50}', t('hub.trade.facts')), true),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var facts = {}
            try { if (state.facts.trim()) facts = jsonOf(state.facts, t('hub.pb.jsonFacts')) } catch (error) { state.error = error.message; core.render(); return }
            run(core, state, 'trade/copy-check', { text: state.copyText, facts: facts }, function (result) { state.copyChecked = result })
          } }, t('hub.trade.check'))),
        feedback(core, state),
        state.copyChecked
          ? h('div', { style: 'margin-top:10px' },
            state.copyChecked.issues && state.copyChecked.issues.length
              ? core.table([
                { title: t('hub.trade.colIssue'), key: 'code' },
                { title: t('hub.ce.colMessage'), key: 'message' },
                { title: t('hub.trade.colQuote'), render: function (row) { return row.quote || '—' } }
              ], state.copyChecked.issues)
              : h('div', { class: 'notice' }, t('hub.trade.copyOk')),
            h('div', { class: 'muted', style: 'margin-top:6px' }, t('hub.trade.fabe') + (state.copyChecked.fabe.complete ? t('hub.trade.fabeComplete') : t('hub.trade.fabeMissing') + state.copyChecked.fabe.missing.join(t('hub.ce.enumJoin')))),
            state.copyChecked.fabe.missing.length
              ? core.table([
                { title: t('hub.trade.colMissingPart'), key: 'missing' },
                { title: t('hub.trade.colHint'), render: function (row) { return state.copyChecked.fabe.hints[row.missing] || '—' } }
              ], state.copyChecked.fabe.missing.map(function (item) { return { missing: item } }))
              : null)
          : null)
    } else {
      body = h('div', null,
        field(h, t('hub.trade.replyText'), textArea(h, state.reply, function (value) { state.reply = value }, 5, '', t('hub.trade.replyText')), true),
        field(h, t('hub.trade.factsReply'), textInput(h, state.facts, function (value) { state.facts = value }, '{"price":"100 USD"}', t('hub.trade.factsReply')), true),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var facts = {}
            try { if (state.facts.trim()) facts = jsonOf(state.facts, t('hub.pb.jsonFacts')) } catch (error) { state.error = error.message; core.render(); return }
            run(core, state, 'trade/reply-analysis', { reply: state.reply, facts: facts }, function (result) { state.replyAnalysis = result })
          } }, t('hub.trade.analyze'))),
        feedback(core, state),
        state.replyAnalysis
          ? h('div', { style: 'margin-top:10px' },
            h('div', { class: 'toolbar' },
              core.badge(state.replyAnalysis.temperature, state.replyAnalysis.temperature === 'HOT' ? 'green' : state.replyAnalysis.temperature === 'WARM' ? 'orange' : 'gray'),
              h('span', null, t('hub.ce.score') + state.replyAnalysis.total + t('hub.trade.scoreMax') + state.replyAnalysis.max),
              h('span', { class: 'muted' }, state.replyAnalysis.summary)),
            core.table([
              { title: t('hub.trade.colDimension'), key: 'name' },
              { title: t('hub.trade.colScore'), render: function (row) { return row.score + ' / ' + row.max } },
              { title: t('hub.ce.colEvidence'), render: function (row) { return row.evidence.length ? row.evidence.join(t('hub.ce.semi')) : '—' } },
              { title: t('hub.ce.colSuggestion'), key: 'hint' }
            ], state.replyAnalysis.dims))
          : null)
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.trade.title')), h('div', { class: 'spacer' }),
        h('div', { class: 'tabs' }, tabs.map(function (item) {
          return h('button', { class: 'tab' + (state.tab === item[0] ? ' active' : ''), onclick: function () { state.tab = item[0]; core.render() } }, item[1])
        }))),
      h('div', { style: 'margin-top:10px' }, body))
  })

  // ------------------------------- 项目商机 -------------------------------
  var SALES_STAGES = [['INTENT', 'hub.ps.stageIntent'], ['TENDER', 'hub.ps.stageTender'], ['NEGOTIATION', 'hub.ps.stageNegotiation'], ['AWARDED', 'hub.ps.stageAwarded'], ['CONTRACT', 'hub.ps.stageContract']]
  var SALES_LABELS = [
    { value: '跟进有效', labelKey: 'hub.ps.labelValid' },
    { value: '需再跟进', labelKey: 'hub.ps.labelAgain' },
    { value: '已成交', labelKey: 'hub.ps.labelWon' },
    { value: '无意向', labelKey: 'hub.ps.labelNoInterest' },
    { value: '已流失', labelKey: 'hub.ps.labelLost' }
  ]

  hub.register('project-sales', function () {
    var core = window.__AWBHUB__.core
    var h = core.h
    var t = core.t
    var state = stateOf(core.S, 'hubProjectSales', {
      tab: 'score',
      opp: { need: '', hasBudget: false, hasUsage: false, stage: 'INTENT', publishedAt: '', amount: '', region: '', buyerRegion: '', hasContact: false, contactRole: '', hasContactInfo: false },
      report: { projectName: '', buyer: '', amount: '', stage: 'TENDER', region: '', milestones: '', competitors: '', risks: '', nextSteps: '' },
      transition: { from: '跟进有效', to: '需再跟进' },
      score: null, battleReport: null, transitionResult: null, busy: false, error: ''
    })
    var tabs = [['score', t('hub.ps.tabScore')], ['report', t('hub.ps.tabReport')], ['transition', t('hub.ps.tabTransition')]]
    var stageOptions = SALES_STAGES.map(function (item) { return { value: item[0], label: t(item[1]) } })
    var labelOptions = SALES_LABELS.map(function (item) { return { value: item.value, label: t(item.labelKey) } })
    var linesOf = function (text) { return String(text || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean) }
    var body = null
    if (state.tab === 'score') {
      var opp = state.opp
      var check = function (key, label) {
        var box = h('input', { type: 'checkbox', 'aria-label': label, checked: Boolean(opp[key]), onchange: function (event) { opp[key] = event.target.checked } })
        return h('label', { class: 'check' }, box, label)
      }
      var stageSelect = core.singleSelect(stageOptions, opp.stage, function (value) { opp.stage = value; core.render() })
      stageSelect.setAttribute('aria-label', t('hub.ps.stage'))
      body = h('div', null,
        h('div', { class: 'form-grid' },
          field(h, t('hub.ps.need'), textInput(h, opp.need, function (value) { opp.need = value }, '', t('hub.ps.need'))),
          field(h, t('hub.ps.stage'), stageSelect),
          field(h, t('hub.ps.publishedAt'), textInput(h, opp.publishedAt, function (value) { opp.publishedAt = value }, '2026-12-18', t('hub.ps.publishedAt'))),
          field(h, t('hub.ps.amount'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.ps.amount'), value: opp.amount, oninput: function (event) { opp.amount = event.target.value } })),
          field(h, t('hub.ps.region'), textInput(h, opp.region, function (value) { opp.region = value }, '', t('hub.ps.region'))),
          field(h, t('hub.ps.buyerRegion'), textInput(h, opp.buyerRegion, function (value) { opp.buyerRegion = value }, '', t('hub.ps.buyerRegion'))),
          field(h, t('hub.ps.contactRole'), textInput(h, opp.contactRole, function (value) { opp.contactRole = value }, t('hub.ps.contactRolePlaceholder'), t('hub.ps.contactRole')))),
        h('div', { class: 'toolbar', style: 'flex-wrap:wrap;margin-top:6px' },
          check('hasBudget', t('hub.ps.hasBudget')), check('hasUsage', t('hub.ps.hasUsage')), check('hasContact', t('hub.ps.hasContact')), check('hasContactInfo', t('hub.ps.hasContactInfo'))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            run(core, state, 'project-sales/score', {
              opportunity: {
                need: opp.need, hasBudget: opp.hasBudget, hasUsage: opp.hasUsage, stage: opp.stage,
                publishedAt: opp.publishedAt, amount: Number(opp.amount || 0), region: opp.region,
                buyerRegion: opp.buyerRegion, hasContact: opp.hasContact, contactRole: opp.contactRole, hasContactInfo: opp.hasContactInfo
              }
            }, function (result) { state.score = result })
          } }, t('hub.ps.score'))),
        feedback(core, state),
        state.score
          ? h('div', { style: 'margin-top:10px' },
            h('div', { class: 'toolbar' }, core.badge(state.score.grade, state.score.grade === 'A' ? 'green' : state.score.grade === 'B' ? 'orange' : 'gray'), h('strong', null, state.score.score + t('hub.gp.score100'))),
            core.table([
              { title: t('hub.ps.colDimension'), key: 'dim' },
              { title: t('hub.ps.colScore'), render: function (row) { return row.points + ' / ' + row.max } },
              { title: t('hub.ps.colReason'), key: 'reason' }
            ], state.score.breakdown))
          : null)
    } else if (state.tab === 'report') {
      var r = state.report
      var reportStageSelect = core.singleSelect(stageOptions, r.stage, function (value) { r.stage = value; core.render() })
      reportStageSelect.setAttribute('aria-label', t('hub.ps.stageShort'))
      body = h('div', null,
        h('div', { class: 'form-grid' },
          field(h, t('hub.ps.projectName'), textInput(h, r.projectName, function (value) { r.projectName = value }, '', t('hub.ps.projectName'))),
          field(h, t('hub.ps.buyer'), textInput(h, r.buyer, function (value) { r.buyer = value }, '', t('hub.ps.buyer'))),
          field(h, t('hub.ps.amountShort'), h('input', { type: 'number', min: 0, 'aria-label': t('hub.ps.amountShort'), value: r.amount, oninput: function (event) { r.amount = event.target.value } })),
          field(h, t('hub.ps.stageShort'), reportStageSelect),
          field(h, t('hub.ps.regionShort'), textInput(h, r.region, function (value) { r.region = value }, '', t('hub.ps.regionShort'))),
          field(h, t('hub.ps.milestones'), textArea(h, r.milestones, function (value) { r.milestones = value }, 3, '', t('hub.ps.milestones')), true),
          field(h, t('hub.ps.competitors'), textArea(h, r.competitors, function (value) { r.competitors = value }, 3, '', t('hub.ps.competitors')), true),
          field(h, t('hub.ps.risks'), textArea(h, r.risks, function (value) { r.risks = value }, 3, '', t('hub.ps.risks')), true),
          field(h, t('hub.ps.nextSteps'), textArea(h, r.nextSteps, function (value) { r.nextSteps = value }, 3, '', t('hub.ps.nextSteps')), true)),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            var split = function (text) { return linesOf(text).map(function (line) { return line.split(/[,，]/).map(function (part) { return part.trim() }) }) }
            run(core, state, 'project-sales/report', {
              facts: {
                projectName: r.projectName, buyer: r.buyer, amount: Number(r.amount || 0), stage: r.stage, region: r.region,
                milestones: split(r.milestones).map(function (parts) { return { date: parts[0] || '', event: parts[1] || '' } }),
                competitors: split(r.competitors).map(function (parts) { return { name: parts[0] || '', stance: parts[1] || '', price: parts[2] || '' } }),
                risks: split(r.risks).map(function (parts) { return { risk: parts[0] || '', counter: parts[1] || '' } }),
                nextSteps: split(r.nextSteps).map(function (parts) { return { action: parts[0] || '', owner: parts[1] || '', due: parts[2] || '' } })
              }
            }, function (result) { state.battleReport = result })
          } }, t('hub.ps.generateReport'))),
        feedback(core, state),
        state.battleReport
          ? h('div', { style: 'margin-top:10px' }, Object.keys(state.battleReport).map(function (key) {
            var value = state.battleReport[key]
            return h('div', { style: 'margin-bottom:8px' },
              h('strong', null, typeof value === 'object' && value && value.title ? value.title : key),
              h('pre', { class: 'excerpt', style: 'white-space:pre-wrap' }, typeof value === 'string' ? value : JSON.stringify(value, null, 2)))
          }))
          : null)
    } else {
      var tr = state.transition
      var fromSelect = core.singleSelect(labelOptions, tr.from, function (value) { tr.from = value; core.render() })
      fromSelect.setAttribute('aria-label', t('hub.ps.currentLabel'))
      var toSelect = core.singleSelect(labelOptions, tr.to, function (value) { tr.to = value; core.render() })
      toSelect.setAttribute('aria-label', t('hub.ps.changeTo'))
      body = h('div', null,
        h('div', { class: 'toolbar' },
          h('span', null, t('hub.ps.currentLabel')),
          fromSelect,
          h('span', null, t('hub.ps.changeTo')),
          toSelect),
        h('div', { class: 'toolbar', style: 'margin-top:8px' }, h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: state.busy, onclick: function () {
            run(core, state, 'project-sales/transition', { from: tr.from, to: tr.to }, function (result) { state.transitionResult = result })
          } }, t('hub.ps.transition'))),
        feedback(core, state),
        state.transitionResult
          ? h('div', { class: 'notice', style: 'margin-top:10px' },
            h('div', null, state.transitionResult.from + ' → ' + state.transitionResult.to),
            h('div', { class: 'muted' }, state.transitionResult.hint),
            h('div', { class: 'muted' }, t('hub.ps.allowed') + (state.transitionResult.allowed.join(' / ') || t('hub.ps.terminal'))))
          : null)
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' }, h('h3', { style: 'margin:0' }, t('hub.ps.title')), h('div', { class: 'spacer' }),
        h('div', { class: 'tabs' }, tabs.map(function (item) {
          return h('button', { class: 'tab' + (state.tab === item[0] ? ' active' : ''), onclick: function () { state.tab = item[0]; core.render() } }, item[1])
        }))),
      h('div', { style: 'margin-top:10px' }, body))
  })
})(window)
