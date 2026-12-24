export const INSIGHT_SKILL_NAME = 'awbotdsh-intelligent-work'
export const INSIGHT_SKILL_DESCRIPTION = '独立的本机智慧分析工作流：配置采集源、抓取或导入公开数据、计算热点分层与趋势指标、生成快报；基于共享大数据分片挖掘潜客；可选接入平台官方数据通道与电商情报'
export const INSIGHT_SKILL_WHEN_TO_USE = '用户要分析内容热点、流行趋势、元素/色彩/价格带，或要求把公开页面数据整理成研判报告时使用；要从共享大数据分片挖掘企业/买家/商务人士/达人/POI 潜客并评分触达时，或需要平台营销数据（线索、SEO、BI、GEO）、从已采集内容做电商精选/日报/达人库时也使用。'

export const INSIGHT_SKILL_CONTENT = `# 智慧分析（本机独立运行）

运行口径是「本机为主 + 共享网络 + 官方兜底」：基础采集与分析都在本机 DSH 数据目录完成；共享大数据需要成员先履行分片存储与运营义务；需要新鲜度或敏感补全时走官方通道。网页采集只使用宿主已配置的网页搜索/抓取能力与文本模型；不绕过登录、不采集私密内容、不编造缺失数字。

## 工具分工

- \`intelligent_work_overview\`：先看现状（数据源、订阅、最近批次、热点/趋势摘要）。
- \`intelligent_work_list_sources\` / \`intelligent_work_save_source\` / \`intelligent_work_remove_source\`：管理采集对象。
- \`intelligent_work_list_subscriptions\` / \`intelligent_work_save_subscription\` / \`intelligent_work_remove_subscription\`：把数据源按目的组合，设置手动/每天/每周，或删除订阅。
- \`intelligent_work_list_runs\`：查看最近批次的状态、抽取/新增/去重条数与失败原因。
- \`intelligent_work_collect\`：立即采集；只跑公开页面，失败会给出原因。
- \`intelligent_work_import_items\` / \`intelligent_work_import_url\`：没有采集通道时手动补数。
- \`intelligent_work_list_hotspots\` / \`intelligent_work_get_hotspot\`：热点榜单与详情。
- \`intelligent_work_trend_metrics\`：元素、色彩、价格带、红蓝海四象限。
- \`intelligent_work_generate_report\`：生成并保存快报/趋势报告。

## 媒体接口采集（按次计费）

- 用户在「设置」开启「媒体接口采集」后，小红书、抖音、微信公众号的热点搜索源改走 awbotdsh-api-link 的媒体接口（\`awbotdshMediaApi\`），不再抓页面；结果带平台真实互动量，截图/页面结构变化不再影响采集。
- 计费口径：每次成功查询计一次，**空结果计一次、游标续页每页再计一次**；定时订阅会持续消耗平台积分或用户自己的 AWcoin。调用前先说明费用，不要连续翻页。
- 未开启开关、平台不在三平台内、或客户端未安装接口能力插件时，自动保持网页搜索；接口调用失败时如实报错，不静默改走网页搜索掩盖扣费。
- 公众号评论只返回精选评论；本通道只做公开内容搜索，不绕过登录、不采集私信。
- 需要看受众反馈时用 \`intelligent_work_analyze_comments\`：一次调用起读取一条内容的公开评论，返回评论数、需求词频、提问占比与高赞样本。规则统计不是情绪判断；公众号只回精选评论、抖音只认 aweme_id；结果不落库，续页再计一次费。

## 热点分析流程

1. 调 \`intelligent_work_overview(scope="hotspot")\` 确认是否已有数据源与数据。
2. 没有数据源时先配：\`intelligent_work_save_source\`，例如
   - 社媒搜索页：kind=platformSearch，platform=xiaohongshu，keyword=护肤（公众号用 platform=weixin）；
   - 自定义网站：kind=customSite，urlTemplate=https://example.com/search?q={keyword}，keyword=护肤。
3. 需要定时就跑 \`intelligent_work_save_subscription\`（purpose="hotspot"，sourceIds 指向数据源）；只跑一次可直接 \`intelligent_work_collect(scope="hotspot") \`。
4. 用户已有一批数据时优先 \`intelligent_work_import_items\`，热点表头：title,url,platform,author,summary,likes,comments,shares,views,publishedAt。
5. 调 \`intelligent_work_list_hotspots\` 看分层；对萌芽或上升热点再调 \`intelligent_work_get_hotspot\`。
6. 最后 \`intelligent_work_generate_report(scope="hotspot")\` 产出快报。

## 时尚趋势分析流程

1. \`intelligent_work_overview(scope="trend")\` 确认现状。
2. \`intelligent_work_save_source\` 配电商列表页（kind=ecomList/shopPage，platform=taobao，urlTemplate 或 siteUrl），或自定义站点（kind=customSite）。
3. \`intelligent_work_save_subscription(purpose="trend-element" | "trend-color" | "trend-commercial", ...)\`。
4. 采集：\`intelligent_work_collect(scope="trend")\`；或导入商品行：title,url,platform,shop,price,sales,reviews,elementTags,colors,listedAt。
5. \`intelligent_work_trend_metrics\` 看元素/色彩/价格带/四象限。
6. \`intelligent_work_generate_report(scope="trend")\`。

## 共享大数据（P2P 分片）

- 前提是权利与义务对等：用户自己完成分片的存储与运营（持有分片并通过完整性复核、做种监听在线、心跳新鲜）后，\`bigdata_*\` 工具才可用；否则返回 \`P2P_NO_LICENSE\` 类错误并给出可行动指引，**不降级**为本机编造结果。
- 先 \`bigdata_datasets\` 看数据集、字段白名单与本机覆盖；再 \`bigdata_query({dataset, filters, limit, scene})\`。筛选键必须在数据集 \`filter_fields\` 内；行数据带 \`id/prov_type/prov_ts\`，不得改写 \`id\`。
- \`bigdata_shard_status\` 排查持有/声明/下载队列/完整性；\`bigdata_network_stats\` 只看聚合规模。
- 贡献数据用 \`bigdata_report\`：必须给 \`provenance\`（source_type、一句话 collection_method、source_urls、legal_confirm=true）；先入本机收件箱，回流开关默认关。
- 不得实现或建议“暂停做种/仅空闲做种”；需要降负担时只下调 QPS、带宽或磁盘配额。

## 潜客数据挖掘（P2P 业务）

- 这是原营销工具「AI 获客」的替代：业务数据只来自共享大数据分片，不访问企业平台、不伪造字段。
- 流程：\`intelligent_work_prospect_datasets\` 看数据集与 P2P 义务状态 → \`intelligent_work_prospect_mine({dataset, filters, limit, scene})\` 挖掘候选 → \`intelligent_work_prospect_leads({action:"save", rows})\` 沉淀 → \`action:"score"\` 评分 → \`action:"outreach"\` 生成触达话术 → \`action:"update"\` 更新状态。
- 查询同受 \`P2P_NO_LICENSE\` 闸门约束；未完成分片存储与做种义务时如实说明并给可行动指引，不得改用其它通道凑数据。
- 联系方式与评分只基于数据行已有字段；缺失就留空或说明，不补造邮箱、电话与职位。

## 平台官方数据（营销工具）

- 这些工具走官方通道，需要本机配置 AIPDD API Key（与供需插件共用）：\`intelligent_work_acquisition_leads\`、\`intelligent_work_acquisition_dashboard\`、\`intelligent_work_seo_keywords\`、\`intelligent_work_seo_clusters\`、\`intelligent_work_seo_rank_history\`、\`intelligent_work_seo_competitors\`、\`intelligent_work_bi_datasets\`、\`intelligent_work_bi_ask\`、\`intelligent_work_content_library\`、\`intelligent_work_distribution_contents\`、\`intelligent_work_mkt_context\`、\`intelligent_work_geo_report\`。
- 它们延迟加载：需要时再调用；缺 Key 返回 \`AIPDD_KEY_REQUIRED\`，权限不足返回平台错误码。平台数据不得伪造，缺失就如实说明。

## 电商情报与共享数据层

- 数据源是并列的：本机采集、手动导入/抓取、P2P 共享层都可以往同一份本机库写数据；分析只读本机库。共享层是可选来源，停用或不可达不影响其它功能。
- 先采集/导入：在「智慧分析 → 数据采集 → 内容采集」配置公开页面并采集，或手动导入/抓取公开链接（数据采集页是统一采集入口）；没有数据时不要编造榜单。
- 共享是可选增强：\`bigdata_*\` 负责入网、贡献与查询。贡献走 \`bigdata_report\`（必须带 provenance）；查询前需完成分片存储与做种义务，未完成时如实说明并给可行动指引。
- 分析工具：\`intelligent_work_intel_feed\`（精选/热点排序）、\`intelligent_work_intel_digest\`（日报）、\`intelligent_work_intel_creators\`（达人库）。热度 = 10×log10(1+赞+3×评+5×转) × 时间衰减。
- 互动量不等于销量；没有粉丝数等字段时不补造，只用已有内容统计。

## 红线

- 无目的不采集：每个数据源都要有明确的采集目的；热点与趋势的配置互不可见。
- 只采公开页面：需要登录的页面应如实告知用户，不用任何方式绕过。
- 数字只取页面展示值：缺失就留空或说明，不估算、不补造销量、互动与价格。
- 采集与分析解耦：分析只读已落库内容；删掉报告可由数据重算。
`
