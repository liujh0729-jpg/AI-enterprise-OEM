# 智慧分析 · 时尚趋势分析融合 StyleWork 能力方案

> 状态：方案已定，按本文分派给「时尚趋势分析」实现 agent 执行。
> 事实源：`awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/`（下文简称"插件目录"）。
> 接口与错误码以代码与契约为准，本文不抄录接口清单、错误码表与统计数字。

---

## 0. 一句话结论

StyleWork 1.12.4 是一个基于 OpenCode 的服装行业 Agent 插件包，核心能力集中在「时尚情报（趋势调研 / 平台检索 / 图片检索 / 视觉分析 / 品牌分析）」「趋势企划（趋势报告解析 / 报告对比）」「内容生成（款式衍生 / 陈列策划 / 报告交付）」三大块。

本方案把这些模块**熔炼进「智慧分析 → 时尚趋势分析」卡片**：
- 数据一律来自用户自采/导入的 `InsightProduct` 商品行，加上用户主动发起的 AI 研判；
- 不接入 StyleWork 的账号、云端、付费数据，不复用它的外部服务；
- 每项能力只用本插件已经装配的通道（宿主模型网关、宿主网页搜索/抓取、AIPDD API 市场媒体接口、AIPDD 多模态/生图、宿主知识库、数字资产），通道缺失时如实降级并给出下一步；
- 缺的凭据统一放「数据采集 → 采集设置」（AIPDD API Key 与模型 → AIPDD 共用同一凭据）；
- 需要环境监测表态的新增项在 `awbotdsh-api-link` 的 `src/environment/scanner.ts` 与 `src/environment/requirements.ts` 登记。

---

## 1. 逆向对象与结论（StyleWork 1.12.4）

### 1.1 文件与结构

- 附件：`C:\Users\Administrator\Downloads\StyleWork-1.12.4-202612211919-prod-win-x64.exe`
- 大小：651,980,072 字节；sha256：`4e7a11221247a2e77f6b00cd9ab7dbb668848d3ddd551bd8de1f7367573a398b`
- 外层：PE32 x86，Nullsoft Installer 自解压（`NullsoftInst` 标记在文件偏移 99336）；7z 识别为最外层 gzip → 310,535,168 字节的 tar → 13,611 个文件 / 2999 个目录 / 约 297 MB
- 内层：`style-work-sandbox-opencode-template`（`package.json` 的 name），OpenCode 插件 profile，`@opencode-ai/plugin` 1.18.25，TypeScript + Node
- 依赖：`@ai-sdk/openai-compatible`、`@modelcontextprotocol/sdk` 1.29.0、`ai`、`exceljs`、`jimp`、`jszip`、`mammoth`、`pdf-lib`、`pdfjs-dist`、`saxes`、`zod`
- 构建产物：`profile-build-report.json`（profile = `desktop`）、`bundle-profiles/desktop.json` 与 `cloud-saas.json`、`scripts/build-template-profile.mjs`、`scripts/validate-template-profile.mjs`
- 解包目录（本次逆向产物，gitignored）：`<仓库>/.tmp/stylework-extract/inner/`
- rea：`open_binary` 确认 PE/NSIS；Ghidra 原生分析在 622MB 安装包上超过启动时限（`REA_GHIDRA_STARTUP_TIMEOUT_MS`）；JS 静态分析用 `analyze_javascript_application` 对 `plugins/fashion-intelligence` 完成（63 个 JS 源文件全部解析成功、0 解析失败），因 rea-agents npx 缓存缺 `ReaGhidraBridge.java` 与 `javascriptAnalysisWorkerProcess.js`，已用 npm 上的同版本完整包补齐。

### 1.2 顶层组成

| 目录 | 作用 | 关键事实 |
| --- | --- | --- |
| `agents/` | 17 个主 Agent | `trend-planning`（趋势企划专家）、`apparel-design`、`tech-pack`、`visual-merchandising`、`marketing-operations`、`style-material`、`style-push`、`sample-garment-manager`、`sanrun-hall`、`asset-manager`、`design*`、`donghua`、`foreign-trade-order-follow-up-agent`、`opencode-router`、`style-claw` |
| `plugins/` | 21 个插件（含 manifest 的） | `fashion-intelligence`、`media-generation`、`asset-library-search`、`sanrun-hall-search`、`memory`、`automation`、`decision`、`batch-upload`、`label-print-file`、`image-generation`、`video-generation`、`workspace-llm`、`browser-skill`、`donghua-image-aesthetic-evaluation` 等 |
| `skills/` | 23 个独立技能 + 插件内技能 | 趋势、VM 陈列、PPT、工艺单、批量上传到 Style3D 云等 |
| `tools/` | 17 个面板/工具入口 | `artifact_file_publish`、`ppt_publish`、`search_knowledge`、`style_web_search`、`ocr_layout`、`project`、`defer_execute_tool`、`tool_search`、`tp_translate_*`、`file_upload`、`text_option_picker` 等 |
| `packages/toolkit/` | 共享工具库 | `workhub-env.ts`、`config.ts`、`config-schema.ts`、`http-client.ts`、`llm-call.ts`、`multimodal-request.ts`、`office-extract.ts`、`pdf-guard.ts`、`deferred-tools/`、`style-search/`、`fabric-search/`、`hall-search/` |
| `stylework-context.ts` | OpenCode 主插件 | 注入 skills 目录、附件本地路径处理、skill 工具权限走宿主 socket `/v1/tools/invocations/opencode` |
| `plugin.ts` / `desktop-plugin.ts` | 桌面工具装配 | 包装 `tools/*` 并通过 `tool_search`/`defer_execute_tool` 延迟加载 |
### 1.3 与「时尚趋势分析」相关的核心模块（逆向结论）

#### A. `plugins/fashion-intelligence`（主插件，5 个技能 / 8 个延迟工具）

- 技能 `trend-research`（趋势调研）：收集时尚灵感、新闻、已有报告，产出 moodboard / 图片合集；支持图片、链接、文件、主题输入；流程为「确认任务 → 收集证据 → 产出结果 → 验证交付」，交付格式可选 PDF / HTML / Excel / Word / Chat 图片卡 / Markdown / CSV，报告默认以图片为主，每条方向/商品/事件带图片、观察、来源与结论。
- 技能 `platform-search`（公开平台检索）：7 个平台 —— `xiaohongshu`、`instagram`、`shein`、`taobao`、`tmall`、`linkedin`、`facebook`；按 `.workhub/env.json` 的 `MODA_DESKTOP_REGION` 分 `cn` / `eu`（eu 排除 xiaohongshu / taobao / tmall）。筛选器：
  - 淘宝 / 天猫：`sort`（`_coefp` 综合 / `_sale` 销量 / `bid` 价格升 / `_bid` 价格降）、`minPrice`、`maxPrice`（CNY，可小数）
  - 小红书：`sort_type`（general / time_descending / like_count_descending / comment_count_descending / collect_count_descending）、`note_type`（all / image / video）、`publish_time_range`（all / day / week / half_year）
  - SHEIN：`sortBy`（recommend / popular / new / top_rated / price_low / price_high）、`minPrice`、`maxPrice`（整数 USD）、`category`（SHEIN 类目 ID，见 `references/shein-categories.md`）、`quickShip`
  - Instagram：`getPosts`、`getReels`、`until`（YYYY-MM-DD）
  - LinkedIn / Facebook：无高级筛选
  - 结果字段（`src/platform-search/types.ts` 的 `PlatformSearchResult`）：`id`、`contentType`（note / video / post / product / company / page）、`title`、`description`、`sourceUrl`、`imageUrls[]`、`authorName`、`publishedAt`、`price`、`currency`、`companyName`、`location`、`engagement{likes, saves, shares, views}`、`detail{name, type, authorName, publishedAt, price, currency, category, rating, companyName, location, brandName, employeeCount, followerCount, industry, isVerified, website}`
- 技能 `image-search`（图片检索）：`style_image_search`，两种操作 —— `text_to_image`（query 1–200 字）与 `similar`（参考图 URL）；`limit` 默认 10、范围 1–20；`country` 默认 us、`language` 默认 en（中文用 `zh-CN`）。只返回候选图与来源，相似不等于同款。
- 技能 `fashion-vision`（时尚视觉分析）：输入 PDF / PPT / PPTX / 图片 / 截图 / lookbook / 趋势报告 / 面料板 → 输出风格方向清单 + 示例搜索短语。风格命名与特征维度见 `references/style-taxonomy.md`：Category、Silhouette、Fit、Collar、Front closure、Sleeve、Construction details、Color、Apparent material、Pattern；只描述可见证据，成分不可见时用 `wool-like` / `leather-like` 等外观词。
- 技能 `brand-analysis`（品牌分析）：输入品牌官网或来源 URL，输出 ODM 口径品牌报告，结构（`src/report/build-report.ts`）：`## 1. 品牌概览`、`## 2. 产品与内容信号`（`### 2.1 官网与目录`、`### 2.2 视频与社媒`）、`## 3. 平台观察`（Pinterest / YouTube / X·Twitter / TikTok）、`## 4. ODM 合作策略`（`### 4.1 趋势判断与设计方向`、`### 4.2 推款方向`、`### 4.3 后续补齐`）。运行时 `skills/brand-analysis/dist/entry/cli.js` 由 `brand_analysis_run` 以子进程执行，内部依赖 Apify 等外部数据源。
- 另外两个工具：`pinterest_trend_search`、`pinterest_search_create`（Pinterest 视觉趋势检索）、`multimodal_analyze`（通用文件/图片/文档多模态读取）、`vision_analyze`（时尚图片/PDF 视觉分析）、`web_search`（单平台公开内容检索）。

#### B. 趋势企划专家（`agents/trend-planning.md`）与两个趋势技能

- `trend-report-analysis`（趋势报告解析）：输入 PDF / Word / PPT / Markdown / Excel / CSV 趋势报告文本，提取 9 个设计维度：
  `Item`、`Silhouette`、`Fabric Category`、`Fabric Appearance`、`Pattern`、`Color`（含 WGSN 色名与角色）、`Design Details`、`Fabric Performance`、`Source Report Link`；报告分类为 Color Report / Garment Trend Report / Fabric Trend Report / Multi-Topic Trend Report；输出结构为「Report Content → Common Trend Themes（至少两份报告支持）→ Report Classification 表」，每个结论必须带原报告出处（页/幻灯片/单元格/标题层级）。
- `trend-data-compare-markdown`（趋势数据对比）：对比「趋势报告资料」与「秀场图片」，只比较**色彩、单品、廓形**三类，只列两侧共同出现的内容，输出一份 Markdown（先汇总共同内容、报告数/图片数、图片品牌，再列全部来源明细）；图片按 Look 归组、服装编号。

#### C. `plugins/media-generation`（18 个技能）

与趋势相关的：`style-img-gen`（文生图/参考图生成/多尺寸）、`apparel-colorways`（服装配色）、`design-variation`（融合创款）、`image-to-design`（以款生款）、`local-edit`（局部编辑）、`fabric-try-on`（面料上身）、`garment-try-on`（服装上身）、`graphic-seamless`（四方连续）、`flat-lay-to-3d`、`garment-to-flat-lay`、`line-art-vectorization`、`change-model-bg`、`product-catalog-gen`（产品册）、`style-video-gen`（视频）、`style-media-workflow`（图文视频组合）。

#### D. 视觉陈列（VM，`skills/vm-*`，归 `agents/visual-merchandising.md`）

`vm-window`（橱窗主题）、`vm-product-combo`（货品组合陈列）、`vm-color-match`（色彩陈列规划）、`vm-store-display`（店铺布局）、`vm-effect-image`（陈列效果图）。完整链路：主题 → 货品组合 → 色彩 → 布局 → 效果图。

#### E. 检索与记忆

- `plugins/asset-library-search`：`style-search`（款式库检索：品类/风格/季节/颜色/廓形/价格带）、`fabric-search`（面料库检索：成分/组织/克重/颜色/花型/季节/用途）。
- `plugins/sanrun-hall-search`：展厅检索（当前授权展厅的款式/面料，文字或图片，中英日）。
- `plugins/memory`：远程记忆与技能（`memory_search`、`memory_conversation_search`、`memory_sources_list`、`memory_scene_list/read`、`memory_persona_read`、`memory_skill_search/get/versions/file_read`）。

#### F. 交付、自动化与其他

- 报告交付：`skills/ppt-master`、工具 `ppt_publish`、`artifact_file_publish`、`json_forwarding`、`text_option_picker`。
- `plugins/automation`（定时自动化）、`plugins/decision`（结构化决策）、`plugins/workspace-llm`（工作区 LLM 文本补全）、`plugins/batch-upload`（批量上传到 Style3D 云）、`skills/fashion-tech-pack`（工艺单/TP）、`skills/sample-garment-management`（样衣管理）、`plugins/donghua-image-aesthetic-evaluation`（东华审美评价）。

### 1.2 运行配置项（StyleWork 的环境依赖，供「环境监测」融合参考）

StyleWork 从工作区根目录的 `.workhub/env.json` 读配置（`packages/toolkit/src/config-schema.ts`），键为：
`AGENT_TOOL_ENDPOINT`、`CLOUD_ENDPOINT`、`CLOUD_JWT`、`LANGUAGE`、`LLM_ENDPOINT`、`LLM_MODEL`、`LLM_PROVIDER`、`MODA_DESKTOP_REGION`（`cn` / `eu`，默认 cn）、`QUERY_CLOUD_ENDPOINT`、`QUERY_CLOUD_JWT`、`SYNCER_PUBLIC_BASE_URL`、`MODA_STYLEWORK_GATEWAY_BASE_URL`、`WEKNORA_ENDPOINT`、`WORKSPACE_ID`。

另有进程环境变量：`STYLEWORK_MEMORY_CONFIG`、`STYLEWORK_MEMORY_ENDPOINT`、`STYLEWORK_MEMORY_TOKEN`、`STYLEWORK_MEMORY_TENANT_ID`、`STYLEWORK_MEMORY_PROJECT_ID`、`STYLEWORK_MEMORY_ENABLED`、`STYLEWORK_DESKTOP_ISSUER`、`SANDBOX_AGENT_TOOL_SOCKET`、`STYLEWORK_MODEL_PROXY`、`STYLEWORK_DESKTOP_ENGINE`、`STYLEWORK_DESKTOP_ACCOUNT_CONFIG_DIR`、`STYLEWORK_TURN_CONTEXT`、`STYLEWORK_DESKTOP_PENDING_MOUNT`、`OPENCODE_CONFIG_DIR`、`NODE_BINARY` 等。

`image-relay.config.json`：`mode: relay`、`enabled: true`、`model: multimodal`、`maxConcurrency: 2`、`queueTimeoutMs: 30000`、`timeoutMs: 120000`、`maxSourceBytes/maxUploadBytes: 20971520`、`maxImageDimension: 2000`、`maxSourcePixels: 40000000`、`maxOutputTokens: 2048`、`maxOutputChars: 8000`。

---

## 2. 我方现状与融合原则

### 2.1 现状（插件目录内）

- 首页卡片：`insightToolGroups()` 在 `panel/app.ts`，「数据、内容、洞察」分组下有「数据采集」「热点分析」「时尚趋势分析」「电商情报」。
- 数据采集页（`panel/collect-views.ts` + `panel/app.ts` 的 `collectPage()`）：统一承担数据采集——
  - `内容采集`（scope `hotspot`，热点分析 / 电商情报共用）、`商品采集`（scope `trend`，时尚趋势分析）：子页签 采集数据源 / 采集订阅 / 采集批次 / 内容库（商品库），工具栏 立即采集 / 导入 CSV/JSON / 抓取单个链接，表单与接口走 `/api/intelligent-work/*`；
  - 首页推荐流 / 关键词采集 / 采集方案 / 主页作品监控 / 评论监控 / 弹幕监控 / 采集设置（AIPDD API Key）。
- 数据模型：`src/types.ts` 的 `InsightProduct`（含趋势升级字段 `category`、`brand`、`style`、`fabric`、`silhouette`、`pattern`、`craft`、`length`、`sizes`、`salesAmount`、`favorites`、`rating`）与 `InsightAnalysis`（含 `categories`、`attributes`、`crossTabs`、`priceTrend`、`hotWords`、`competitors`、`rankings`）。
- 分析：`src/analysis.ts`（`analyzeElements`、`analyzeColors`、`analyzePriceBands`、`analyzeQuadrant`、`analyzeCategories`、`analyzeAttributes`、`analyzeCrossTabs`、`analyzePriceTrend`、`analyzeHotWords`、`analyzeCompetitors`、`analyzeRankings`、`buildAnalysis`）；报告 `src/report.ts`；提取与归一化 `src/collect.ts`；采集器 `src/collector.ts`；服务 `src/service.ts`。
- 时尚趋势分析页签（`TABS.trend`）：大盘 / 元素趋势 / 色彩趋势 / 商业与价格带 / 红蓝海四象限 / 品类结构 / 属性分析 / 交叉分析 / 价格趋势 / 热词 / 竞店对比 / 爆款榜 / AI 快报。
- 宿主通道：
  - 模型：`src/llm.ts` 的 `LlmRunner`（`catalog()`、`selection()`、`complete({system,user,maxTokens,signal})`、`json(...)`），只走宿主模型网关，不保存密钥；
  - 网页搜索/抓取：`ctx.web` 的 `fetch({url}, signal)` 与 `search({query, maxResults}, signal)`（`src/collect.ts` 的 `CollectDeps.web`）；
  - AIPDD API 市场媒体接口：`ctx.get('awbotdshMediaApi')`（`call(tool, platform, operation, args, billing, signal)`、`status()`、`matrix()`；`media_search` / `media_post` / `media_account_posts` / `media_comments` / `media_status`，覆盖小红书 / 抖音 / 微信公众号）；
  - AIPDD 多模态与算力：`ctx.get('aipddMedia')`（`api` 网关 `/chat/completions`、`/images/generations`、`/images/edits` 等；`compute` 算力广场/NewAPI；`volc`）；`ctx.get('awbotdshMediaApi')` 的 `imageGenerate` / `imageEdit`（awbotdsh-api-link 提供，按官方异步任务路径轮询，见 `src/media-api/image-bridge.ts`）；
  - 知识库：`ctx.get('awbotdshKnowledge')`；数字资产：`ctx.get('awbotdshPlatformAssets')`；环境监测：`ctx.get('awbotdshEnv')`；
  - AIPDD API Key 统一凭据：`AIPDD_API_KEY`（`awbotdsh-api-link` 的 `src/keys/aipdd-key.ts`；`/api/platform/link/key-status|key-save|key-test|key-clear` 读写；模型 provider `aipdd`、供需服务、AIPDD 多模态、小世界 AIworkin 共用；数据采集 → 采集设置已有界面）。

### 2.2 融合原则（硬约束）

1. **数据是基础，营销是动作，分析基于数据**：所有分析只读用户自己采集/导入的数据，以及用户主动发起的 AI 研判。
2. **只熔炼方法与能力，不接入 StyleWork 的外部服务与账号**：不使用它的 `CLOUD_JWT`、`.workhub/env.json`、Apify / Pinterest / Style3D Cloud / Weknora 等账号或付费数据，不复制它的 Node 依赖或服务器。
3. **只用本插件已装配的通道**：模型走 `LlmRunner`；公开页面走 `ctx.web`；新媒体接口走 `awbotdshMediaApi`；多模态/生图走 `aipddMedia` / `awbotdshMediaApi.imageGenerate|imageEdit`（缺失时诚实降级）；凭据只放宿主凭据服务，不落明文。
4. **不编造数字**：缺失的字段、无法获取的数据、未配置的通道都明确标注并给出下一步，不补造。
5. **每项新功能都要有可操作状态**：空态 / 缺数据 / 缺模型 / 缺通道 都要说明下一步，并能一键跳转（去数据采集 / 去采集设置）。
6. **中英文两套文案**：`panel/locales.ts` 中 zh 与 en 同时补键；`collect-views.ts` 的 `text` 注册表同时给 `zh` / `en`。

---

## 3. 技术架构融合（StyleWork 模块 → 本插件落点）

### 3.1 数据与字段对齐

`InsightProduct` 的字段直接承接 StyleWork 的服装标签体系（`panel/collect-views.ts` 的商品采集与 `src/collect.ts` 的归一化已支持中文别名）：

| StyleWork 概念 | 本插件字段（`InsightProduct`） | 归一化别名（`src/collect.ts` 的 `normalizeProductRow`） |
| --- | --- | --- |
| Item / 品类 | `category` | `category`、`品类`、`类目` |
| Brand | `brand` | `brand`、`品牌` |
| Style / 风格 | `style` | `style`、`风格` |
| Fabric Category / 材质 | `fabric` | `fabric`、`面料`、`材质`、`material` |
| Silhouette / 版型 | `silhouette` | `silhouette`、`廓形`、`版型`、`fit` |
| Pattern | `pattern` | `pattern`、`图案`、`花型` |
| Design Details / 工艺 | `craft` | `craft`、`工艺`、`细节`、`details` |
| Length / 衣长 | `length` | `length`、`长度`、`衣长` |
| Sizes | `sizes` | `sizes`、`尺码`、`size`（数组） |
| 销售额 / 成交额 | `salesAmount` | `salesAmount`、`销售额`、`成交额` |
| 收藏数 | `favorites` | `favorites`、`收藏`、`收藏数` |
| 评分 | `rating` | `rating`、`评分`、`score` |
| Color | `colors[]` | `colors`、`颜色`、`色彩` |
| Image | `imageUrl` | `imageUrl`、`image`、`图片`、`主图` |
| Shop / 店铺 | `shop` | `shop`、`店铺`、`店铺名` |
| Price / Sales / Reviews | `price`、`sales`、`reviews` | 既有字段 |
| ListedAt | `listedAt` | `listedAt`、`上新时间`、`publishedAt` |

StyleWork 的 `fashion-vision` 维度（Collar、Front closure、Sleeve 等）目前并入 `craft`（细节/工艺）或 `style`；需要时可在后续新增 `collar` / `sleeve` 等字段，但**本期以现有 12 个扩展字段为准**，不新增字段（精确范围原则）。

### 3.2 模块映射（候选功能实现 ↔ 最小依赖通道）

| # | StyleWork 模块（技能/工具） | 本插件落点（页签/能力） | 实现通道 | 缺失时的降级 |
| --- | --- | --- | --- | --- |
| 1 | `platform-search` + `web_search`（公开平台检索） | 数据采集 → 商品采集 / 内容采集 的「采集数据源」+ 平台检索模板 | `src/collect.ts` + `ctx.web.search/fetch` + `awbotdshMediaApi`（小红书/抖音/微信公众号） | 缺 AIPDD API Key 时只能走网页搜索；无数据源时提示去数据采集 |
| 2 | `fashion-vision` + `vision_analyze`（时尚视觉分析） | 趋势页签「视觉分析」：输入图片 URL 或文本描述 → 输出品类/廓形/面料/图案/工艺/颜色 + 示例搜索短语；可写回商品行 | 有 `aipddMedia` 时走其 `/chat/completions`（图片输入）；无多模态通道时退回宿主文本模型，仅分析用户提供的文字描述，并如实说明 | 缺模型：提示在「设置 → 模型」配置；缺多模态：只做文本分析 |
| 3 | `trend-research`（趋势调研） | 趋势页签「趋势调研」：输入主题/关键词/已有资料 → 用 `ctx.web.search` 抓取公开来源摘要 → `LlmRunner.complete` 输出 Markdown 调研简报（方向、证据、来源、行动建议） | `ctx.web.search` + `LlmRunner` | 无搜索/抓取通道或联网失败：如实说明，只基于用户粘贴的资料整理 |
| 4 | `brand-analysis`（品牌分析） | 趋势页签「品牌分析」：按 `shop` / `brand` 聚合已采商品（款数、均价、总销量、平均评价、上新占比、热销款），可附品牌官网 URL 经 `ctx.web.fetch` 读取公开页文本 → LLM 输出「品牌概览 / 产品与内容信号 / 平台观察 / ODM 合作策略」Markdown | `InsightProduct` 聚合 + `ctx.web.fetch` + `LlmRunner` | 无品牌/店铺数据：提示先采集；无模型：提示配置；网站不可读：只用已采数据 |
| 5 | `trend-report-analysis`（趋势报告解析） | 趋势页签「报告解析」：粘贴趋势报告文本 → LLM 按 9 维度提取（Item / Silhouette / Fabric Category / Fabric Appearance / Pattern / Color / Design Details / Fabric Performance / Source Report Link）+ 报告分类 + 出处；输出 Markdown 并可复制 | `LlmRunner`（文本）；PDF/PPT 可用既有文档解析能力先转文本 | 无模型：提示配置；文本过短：提示补充原文 |
| 6 | `trend-data-compare-markdown`（趋势数据对比） | 趋势页签「报告对比」：把「报告解析结果或粘贴的秀场/报告文本」与「已采商品的色彩/品类/廓形」对比，只列共同与缺失的三类（色彩、单品、廓形），输出 MD | `InsightProduct` 聚合（`colors`、`category`、`silhouette`）+ `LlmRunner` | 缺商品数据：提示先采集；无模型：提示配置 |
| 7 | `media-generation`（款式衍生/配色/局部编辑/面料上身/融合创款/产品册） | 趋势页签「款式衍生」：选爆款或输入参考图 → 选衍生模式（配色焕新 / 细节衍生 / 面料替换 / 廓形调整 / 融合创款）→ 有生图通道时调用 `aipddMedia` 的 `/images/generations`、`/images/edits` 或 `awbotdshMediaApi.imageGenerate/imageEdit`；无生图通道时输出方向点评 + 可直接粘贴的提示词并说明缺什么 | `aipddMedia.api` 或 `awbotdshMediaApi.imageGenerate/imageEdit` + `LlmRunner` | 缺 AIPDD Key / 生图能力：只给点评与提示词，不伪造图片 |
| 8 | `vm-*`（陈列策划） | 趋势页签「陈列策划」：输入主题/品类 → LLM 输出橱窗主题、货品组合、色彩陈列、布局方案；有生图通道时生成效果图 | `LlmRunner` + 可选生图 | 缺生图：只给文字方案 |
| 9 | `asset-library-search` / `sanrun-hall-search` | 复用已采商品检索与数字资产；展厅检索（外部服务）本期不接入，在方案里如实标注 | 本机数据 / 数字资产 | 无外部服务时只检索本机数据 |
| 10 | `memory`（远程记忆/技能） | 复用宿主知识库 `awbotdshKnowledge`（已有能力）；不接入 StyleWork 远程记忆 | 宿主知识库 | 不可用时不影响其它功能 |
| 11 | `ppt-master` / `artifact_file_publish` | 复用现有「AI 快报」与报告导出（Markdown）；PPT/PDF 导出以现有实现为准 | `src/report.ts` / 既有导出 | 无 |
| 12 | `automation` / `decision` / `workspace-llm` | 复用宿主模型网关与定时能力，不另建 | 宿主 | 无 |

说明：**1 已经在「数据采集 → 内容采集/商品采集」落地（采集源、订阅、批次、内容库、导入、抓取、立即采集）**；**2–8 是本次要新增到时尚趋势分析卡片的功能**；9–12 为复用或标注不接入。

### 3.3 后端接口与模块设计

在 `src/service.ts` 新增趋势研判方法（或新建 `src/trend/service.ts` 由 `InsightService` 组合，遵循插件架构检查 `scripts/check-plugin-architecture.mjs`，域间只走 `src/<域>/public.ts`）：

- 输入统一带 `scope: 'trend'`（只服务时尚趋势分析）；结果返回结构化对象：
  - `trend/research` → `{ topic, sources: [{title,url,snippet}], markdown, generatedAt, degraded? }`
  - `trend/vision-analysis` → `{ dimensions: { category, silhouette, fabric, pattern, craft, colors, length, style }, searchPhrases: string[], markdown, generatedAt, degraded? }`
  - `trend/brand-analysis` → `{ brand, shop, products, avgPrice, totalSales, markdown, generatedAt, degraded? }`
  - `trend/report-analysis` → `{ category, dimensions: [...], markdown, generatedAt }`
  - `trend/report-compare` → `{ shared: { colors, items, silhouettes }, markdown, generatedAt }`
  - `trend/derive` → `{ mode, prompt, commentary, images: [{url,path}], degraded, reason? }`
  - `trend/display-plan` → `{ markdown, images?, degraded?, reason? }`
- 所有方法先检查 `LlmRunner` 是否有可用模型（无则返回可行动错误「请先在设置 → 模型配置可用模型」）；需要图片/多模态/生图时检查对应服务，缺失返回 `degraded: true` 与 `reason`，不抛不可恢复异常。
- 路由在 `src/routes.ts` 的 `/api/intelligent-work` action 分发里注册（与 `source/save`、`report/generate` 同处），面板调用用 `api('trend/...', body)`；不需要改平台契约（`packages/contracts` 是平台 web 的契约，AWBotDSH 插件面板走插件自己的 `/api/intelligent-work` 路由）。

### 3.4 采集通道准备（数据采集页）

- 新增的 AI 研判功能只读已采数据。用户要补数据时：热点/情报 → 「数据采集 → 内容采集」；趋势 → 「数据采集 → 商品采集」；需要 AIPDD API Key 时 → 「数据采集 → 采集设置」（与模型 → AIPDD 共用凭据）。
- 商品采集的「采集数据源」表单已经支持 `ecomList` / `shopPage` / `customSite`，平台有淘宝 / 天猫 / 京东 / 1688 / 拼多多 / 抖音小店（`EPCOM_PLATFORMS`，见 `src/constants.ts`），`urlTemplate` 支持 `{keyword}`。
- StyleWork 的 `platform-search` 7 平台映射：小红书/抖音/微信公众号 → 既有媒体接口（AIPDD API 市场的 `media_search`）；淘宝/天猫/京东 → 商品采集的 `ecomList` + 网页抓取；Instagram/SHEIN/LinkedIn/Facebook → 商品/内容采集的 `customSite`（URL 模板 + 网页抓取），在提示里如实说明采集结果取决于公开页面可抓取性，不绕过登录。
- StyleWork 的 `brand-analysis` 的官网 URL 读取走 `ctx.web.fetch` 公开页面；不抓取需要登录的内容。

---

## 4. 用户体验交互融合模式

### 4.1 页面组织（时尚趋势分析卡片）

保持现有「hero + 页签」结构，页签按使用路径分为三段（顺序固定）：

1. **趋势看板（数据驱动，只读已采数据）**
   - 大盘（`board`）
   - 元素趋势（`elements`）
   - 色彩趋势（`colors`）
   - 商业与价格带（`commercial`）
   - 红蓝海四象限（`quadrant`）
   - 品类结构（`categories`）
   - 属性分析（`attributes`）
   - 交叉分析（`cross`）
   - 价格趋势（`priceTrend`）
   - 热词（`hotWords`）
   - 竞店对比（`competitors`）
   - 爆款榜（`ranking`）
2. **AI 研判（用户主动发起，输入 → 运行 → 结果）**
   - 趋势调研（`research`）
   - 视觉分析（`vision`）
   - 品牌分析（`brand`）
   - 报告解析（`reportAnalysis`）
   - 报告对比（`reportCompare`）
   - 款式衍生（`derive`）
   - 陈列策划（`display`）
3. **报告**：AI 快报（`report`）

顶部 hero：左侧为统计 pills（商品数、数据源数、数据说明），右侧主按钮统一为 **「去数据采集」**（跳 `数据采集 → 商品采集`）。不保留「立即采集 / 手动导入 / 抓取单个链接」。

### 4.2 交互规则

- **输入区 + 运行按钮 + 结果区**三件套：每个 AI 研判页签最上面是输入控件（文本域/输入框/下拉），旁边是主按钮（运行中禁用并显示「分析中…」），下面是结果区（Markdown 预览 + 「复制」按钮）。
- **结果保留**在页面状态里（切走再回来还在）；失败显示可操作错误（原因 + 下一步）。
- **前置条件不足时**：不弹空白页，显示 `emptyState` / `notice`，说明缺什么，并给按钮：
  - 没有商品数据 → 「去数据采集」（`openCollect('insight-product')`）
  - 没有模型 → 提示「在设置 → 模型配置可用模型」，按钮打开设置
  - 没有生图/多模态能力 → 显示降级结果（文字方案 / 提示词），并说明「未配置 AIPDD API Key 或图像通道不可用，已输出文字方案」
- **写回联动**：「视觉分析」结果可写回当前商品行（按商品 id 更新 `category` / `style` / `fabric` / `silhouette` / `pattern` / `craft` / `colors` 等），写回后刷新页面状态，相关看板立即生效。
- **与数据采集联动**：所有「去数据采集」按钮进入 `数据采集 → 商品采集`；AIPDD Key 缺失提示指向 `数据采集 → 采集设置`。
- 所有新增页签都有中英文文案、`aria-label`、空态、加载态、错误态。
- 不使用弹窗打断查看；只有破坏性操作（如删除）用确认框。

### 4.3 与现有「数据采集」页的交互衔接

- 商品采集子页签：采集数据源 / 采集订阅 / 采集批次 / 商品库；工具栏 立即采集 / 导入 CSV/JSON / 抓取单个链接。
- 数据采集 → 采集设置：AIPDD API Key（保存并验证 / 测试连接 / 清除）+ 采集参数（启用采集 / 本机定时采集 / 单次最多抽取条数 / 媒体接口采集）。
- 营销工具「新媒体矩阵运营 → 系统设置 → 采集设置」按钮：跨面板跳到智慧分析 → 数据采集 → 采集设置（已实现，宿主 `src/client/index.ts` 的 `open-collection` / `open-view` 消息）。

---

## 5. 环境监测新增项

环境监测在 `awbotdsh-client/packages/client/awbotdsh-api-link/`：
- 检测项：`src/environment/scanner.ts`（`scan` 函数，`item(id, group, status, required, detail, extra)`）
- 类型与分组：`src/environment/types.ts`（`EnvGroup = 'runtime' | 'drama' | 'render' | 'aipddcut' | 'credentials' | 'network' | 'code'`）
- 功能要求矩阵：`src/environment/requirements.ts`（`ENV_CAPABILITIES`，每个能力 = `{ id, title, summary, requirements: [need(check, level, purpose, impact)] }`）
- 界面分组顺序：`src/client/environment/env-panel.tsx` 的 `GROUPS` 与 `GROUP_LABEL_KEYS`，文案在 `src/client/locales.ts` 的 `env.*`
- 已存在的相关检测项：`key-aipdd`（credentials，AIPDD_API_KEY 是否配置）、`key-mediakit`（credentials）、`key-tos`（credentials）、`chromium-render` / `chrome-cdp`（render）、`node` / `python` / `ffmpeg` 等（runtime）

### 5.1 要新增的检测项（本次）

在 `scanner.ts` 的 credentials 组新增（只检查是否存在，不读取值）：
- `key-aipdd`（已存在）—— 复用：它是 AIPDD API 市场、模型 → AIPDD、AIPDD 多模态共用的凭据；补它到「时尚趋势分析」能力矩阵。
- 新增 `model-gateway`（runtime/credentials 均可）—— 检测宿主是否已配置可用模型（读取插件 `LlmRunner.catalog()` 或宿主模型设置；只检查有无可用模型，不读取密钥）。如果扫描器拿不到宿主模型目录，则作为 `info` 提示并给出去设置的指引。
- 新增 `media-api`（credentials）—— 检测 `awbotdshMediaApi` 是否可用（接口能力插件已安装、平台已配对）；不可用时提示安装/启用 `awbotdsh-api-link` 并在「设置 → 接口能力」配对。扫描器通过可选参数注入（`ScanOptions` 加 `mediaApiStatus?: () => Promise<{ available: boolean }> | { available: boolean }`），默认未注入时为 `info`。

在 `requirements.ts` 的 `ENV_CAPABILITIES` 新增能力 `fashion-trend-ai`：
- title：`时尚趋势分析 AI 研判`
- summary：说明它做趋势调研、视觉分析、品牌分析、报告解析/对比、款式衍生、陈列策划，基于用户自采商品数据，缺项时降级
- requirements：
  - `key-aipdd`，level `required`（AIPDD API Key：模型 → AIPDD、AIPDD API 市场、AIPDD 多模态共用；在「数据采集 → 采集设置」或「设置 → 模型 → AIPDD」配置）
  - `model-gateway`，level `required`（宿主模型通道；缺失时 AI 研判不可用）
  - `media-api`，level `optional`（小红书/抖音/微信公众号媒体接口；缺失不影响网页采集与 AI 研判）
- `types.ts` 的 `EnvCapabilityId` 联合类型加 `'fashion-trend-ai'`；`env-panel.tsx` 文案键 `env.item.key-*` / 能力矩阵自动读取。
- `client/locales.ts` 补充 `env.item.key-aipdd`（如已有则复用）、`env.item.model-gateway`、`env.item.media-api` 中英文。

### 5.2 与「采集设置」的关系

- `key-aipdd` 对应「数据采集 → 采集设置」里的 AIPDD API Key（`panel/collect-views.ts` 的 settings 视图，调用 `/api/platform/link/key-*`）。
- 用户配置后：模型 → AIPDD、AIPDD API 市场（媒体接口）、AIPDD 多模态/生图、供需服务、小世界 AIworkin 同时生效（同一份 `AIPDD_API_KEY` 凭据）。

---

## 6. 实现任务清单（分派给「时尚趋势分析」实现 agent）

> 仓库根：`E:\wwwroot\oem-enterprise`；插件目录：`E:\wwwroot\oem-enterprise\awbotdsh-client\packages\client\awbotdsh-intelligent-ecosystem`。
> 工作区已有大量未提交改动：**只改与本任务相关的文件/函数，不要重排格式、不要回退别人的改动**。

### 6.1 后端（插件目录）

1. `src/trend/`（新目录，或 `src/trend/service.ts`）实现 `TrendService`，由 `InsightService` 组合并注入：`LlmRunner`、`ctx.web`、可选 `aipddMedia`、`InsightStore`。
   - `research(topic, urls?)`：`ctx.web.search` 收集来源（失败时只基于用户粘贴资料），`llm.complete` 输出 Markdown 调研简报；`degraded` 与 `reason` 如实标注。
   - `visionAnalysis(input)`：有 `aipddMedia` 时用它做图片理解；否则用文本模型分析文字描述；输出结构化维度 + 示例搜索短语 + Markdown。
   - `brandAnalysis(input)`：从 `InsightStore` 聚合 `shop` / `brand` 商品，可选 `ctx.web.fetch` 读品牌公开页，`llm.complete` 输出「品牌概览 / 产品与内容信号 / 平台观察 / ODM 合作策略」。
   - `reportAnalysis(text)`：按 9 个维度提取并分类，输出 Markdown。
   - `reportCompare(text?)`：对比报告/秀场文本与已采商品的 `colors` / `category` / `silhouette`，输出共享与差异 + 来源明细。
   - `derive(input)`：生成衍生方向点评与提示词；有生图通道时调用 `aipddMedia.api`（`/images/generations` 或 `/images/edits`）或 `awbotdshMediaApi.imageGenerate/imageEdit`，返回 `images` + `degraded`。
   - `displayPlan(input)`：输出陈列策划 Markdown（橱窗主题 / 货品组合 / 色彩 / 布局），有生图通道时附效果图。
   - 所有方法无模型/无通道时返回可行动错误或 `degraded: true`，不抛未捕获异常。
2. `src/routes.ts` 的 `/api/intelligent-work` action 分发里注册：`trend/research`、`trend/vision-analysis`、`trend/brand-analysis`、`trend/report-analysis`、`trend/report-compare`、`trend/derive`、`trend/display-plan`（POST，读 `body`）。
3. `src/types.ts` 可增加这些结果的类型（如 `TrendResearchResult`、`TrendDimensionResult` 等），保持 `InsightProduct` / `InsightAnalysis` 现有字段不变。

### 6.2 前端（`panel/app.ts` + `panel/locales.ts`）

1. `TABS.trend` 在「AI 快报」之前加入 7 个新页签：`research`（趋势调研）、`vision`（视觉分析）、`brand`（品牌分析）、`reportAnalysis`（报告解析）、`reportCompare`（报告对比）、`derive`（款式衍生）、`display`（陈列策划）。
2. `tabContent()` 增加对应分支，渲染各页签：输入区 → 运行按钮 → 结果区（Markdown `<pre>` 或文本块 + 复制按钮）。状态保存在 `S.trendAi`（或类似）中，保留最近一次结果。
3. `panel/locales.ts` 中英文同时加 `tab.research`、`tab.vision`、`tab.brand`、`tab.reportAnalysis`、`tab.reportCompare`、`tab.derive`、`tab.display` 以及各页签的按钮、占位符、空态、错误态文案。
4. 前置条件与降级提示：
   - 没有已采商品（`S.state.analysis.products === 0`）时，看板类页签显示空态 + 「去数据采集」按钮；AI 研判类页签仍可输入报告文本（报告解析/对比不需要商品数据）。
   - 「去数据采集」统一调用已有的 `openCollect('insight-product')`。
   - AIPDD Key / 生图通道缺失提示指向「数据采集 → 采集设置」/「设置 → 模型」。
5. 视觉分析结果页签提供「写回商品行」：调用新后端动作（如 `trend/write-back`）按 `productId` 更新字段，成功后 `loadState(true)` 刷新。
6. 不要改动已完成的其它页签（大盘 / 元素 / 色彩 / 商业 / 四象限 / 品类结构 / 属性 / 交叉 / 价格趋势 / 热词 / 竞店 / 爆款榜 / AI 快报）。

### 6.3 环境监测（`awbotdsh-client/packages/client/awbotdsh-api-link`）

1. `src/environment/scanner.ts`：新增 `model-gateway` 与 `media-api` 检测项（参考 §5.1；`ScanOptions` 加可选注入；默认未注入时为 `info`，不可伪造 ok）。
2. `src/environment/types.ts`：`EnvCapabilityId` 加 `'fashion-trend-ai'`。
3. `src/environment/requirements.ts`：`ENV_CAPABILITIES` 新增 `fashion-trend-ai` 能力（required: `key-aipdd`、`model-gateway`；optional: `media-api`）。
4. `src/client/locales.ts`：中英文补 `env.item.model-gateway`、`env.item.media-api` 文案。
5. `awbotdsh-api-link` 相关测试（`tests/environment*.host.spec.ts` 等）如有需要同步更新。

### 6.4 测试与验证

- `cd E:/wwwroot/oem-enterprise/awbotdsh-client && pnpm exec vitest run --root . packages/client/awbotdsh-intelligent-ecosystem/tests/panel-trend-upgrade.host.spec.ts`
- 新建趋势 AI 研判后端测试（如 `tests/trend-ai.host.spec.ts`）：模拟 `LlmRunner`、`ctx.web`，覆盖 7 个方法、缺模型/缺通道的降级、写回字段。
- 扩展 `tests/panel-trend-upgrade.host.spec.ts`：新页签存在、点击运行调用对应接口、结果渲染、缺数据/缺通道提示、去数据采集跳转。
- `cd E:/wwwroot/oem-enterprise/awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem && pnpm exec tsc -b tsconfig.json && pnpm exec tsc -p panel/tsconfig.json && pnpm panel`
- `cd E:/wwwroot/oem-enterprise/awbotdsh-client && pnpm exec oxlint packages/client/awbotdsh-intelligent-ecosystem/src/trend/ packages/client/awbotdsh-intelligent-ecosystem/panel/app.ts packages/client/awbotdsh-intelligent-ecosystem/panel/locales.ts`
- 环境监测相关：`cd E:/wwwroot/oem-enterprise/awbotdsh-client && pnpm exec vitest run --root . packages/client/awbotdsh-api-link/tests` 中 environment 相关测试。

### 6.5 明确不做（范围边界）

- 不接入 StyleWork 的账号、`.workhub/env.json`、CLOUD_JWT、Apify、Pinterest、Style3D Cloud、Wenora 等外部服务。
- 不复制 `plugins/fashion-intelligence/skills/brand-analysis/dist`、`node_modules` 或任何 StyleWork 代码；只借鉴功能设计与字段/维度命名。
- 不修改平台 web 端（`frontend/`、`backend/`、`packages/contracts`）的 `流行趋势分析` 功能。
- 不新增商品字段（沿用 `InsightProduct` 现有 12 个趋势升级字段）。
- 不实现 StyleWork 的登录、多产品切换、托盘、自动更新等启动器功能。


---

## 7. 代码级落点（实现 agent 直接照着改）

### 7.1 后端：新模块 `src/trend/`

- 新建 `src/trend/types.ts`：各方法的输入/输出类型（`TrendResearchInput`、`TrendResearchResult`、`TrendVisionInput`、`TrendVisionResult`、`TrendBrandInput`、`TrendBrandResult`、`TrendReportAnalysisResult`、`TrendReportCompareResult`、`TrendDeriveInput`、`TrendDeriveResult`、`TrendDisplayPlanResult`）。
- 新建 `src/trend/service.ts`：`export class TrendService`，构造参数对象（`{ store, llm, web, aipddMedia?, mediaApi?, logger? }`），方法：
  - `research(body)`：`web.search({ query, maxResults })` 取公开来源 → `llm.complete({ system, user, maxTokens, signal })` 生成 Markdown；来源列表原样返回。
  - `visionAnalysis(body)`：`body.imageUrls?: string[]`、`body.description?: string`、`body.productId?: number`。优先 `aipddMedia.api` 的 `/chat/completions`（参考 `awbotdsh-api-link/src/multimodal/gateway.ts` 的 `apiJson(ctx, '/chat/completions', ...)`）；不可用时只用文本描述让宿主模型分析，返回 `degraded: true, reason: '...'`。
  - `brandAnalysis(body)`：按 `body.shop` 或 `body.brand` 从 `store.snapshot().products` 聚合（款数、均价、总销量、平均评价、上新占比、热销 Top 5）；`body.brandUrl` 时用 `web.fetch({url})` 取公开页文本（截断 12000 字符）；`llm.complete` 按「品牌概览 / 产品与内容信号 / 平台观察 / ODM 合作策略」四节输出。
  - `reportAnalysis(body)`：`body.text` 必填（≥20 字符，否则可行动错误）；用 `llm.complete` 按 9 维度提取：Item、Silhouette、Fabric Category、Fabric Appearance、Pattern、Color（含 WGSN 色名与角色）、Design Details、Fabric Performance、Source Report Link；报告分类 Color Report / Garment Trend Report / Fabric Trend Report / Multi-Topic Trend Report；结构为 Report Content → Common Trend Themes → Report Classification 表。
  - `reportCompare(body)`：`body.text` 可选（用户粘贴的秀场/报告文本），否则用已采商品（`colors`、`category`、`silhouette`）；只对比 色彩 / 单品 / 廓形；输出「共同内容总结 + 来源明细」Markdown。
  - `derive(body)`：`body.mode` ∈ `color` / `detail` / `fabric` / `silhouette` / `fusion`；`body.productId` 取商品标题、图、标签；生成方向点评与提示词；有生图通道时调用 `aipddMedia.api`（`/images/generations` 或 `/images/edits`）或 `awbotdshMediaApi.imageGenerate/imageEdit`，返回 `images`；无通道返回 `degraded: true, reason, prompt, commentary`。
  - `displayPlan(body)`：`body.theme`、`body.categories?`；`llm.complete` 输出 橱窗主题 / 货品组合 / 色彩陈列 / 布局方案 / 执行清单；可选生图。
  - `writeBack(body)`：`body.productId`、`body.fields`（只允许 `category/brand/style/fabric/silhouette/pattern/craft/length/sizes/salesAmount/favorites/rating/colors`）→ `store.mutate` 更新该商品行并返回更新后的行。
- 在 `InsightService`（`src/service.ts`）里：构造 `this.trend = new TrendService({ store, llm: this.llm, web: ctx.web, aipddMedia: ctx.get('aipddMedia'), mediaApi: ctx.get('awbotdshMediaApi'), logger })`，暴露 `trendResearch(body)`、`trendVision(body)`、`trendBrand(body)`、`trendReportAnalysis(body)`、`trendReportCompare(body)`、`trendDerive(body)`、`trendDisplayPlan(body)`、`trendWriteBack(body)` 这类转发方法（或直接暴露 `trend` 属性）。
- 在 `src/routes.ts` 的 `/api/intelligent-work` POST 分支（`if (action === 'source/save')` 附近）加：
  - `trend/research`、`trend/vision-analysis`、`trend/brand-analysis`、`trend/report-analysis`、`trend/report-compare`、`trend/derive`、`trend/display-plan`、`trend/write-back`，每个都是 `reply(200, await service.trendXxx(body))`。
  - 错误走 handler 现有 `catch` → 400 `{ error: message }`（参考 `src/routes.ts` 的 try/catch 尾部）。
- 注意 `ctx.get('aipddMedia')` 的服务类型在 `awbotdsh-api-link`（`src/multimodal/index.ts` 的 `AipddMediaService`），插件内用最小结构类型声明，不要直接 import 对方内部路径（模块边界由 `scripts/check-plugin-architecture.mjs` 检查）。

### 7.2 前端：`panel/app.ts`

- `S` 增加 `trendAi`（各 AI 页签的输入/结果/忙碌/错误状态）：
  ```js
  trendAi: {
    research: { topic: '', markdown: '', busy: false, error: '' },
    vision: { description: '', imageUrl: '', markdown: '', phrases: [], busy: false, error: '' },
    brand: { brand: '', shop: '', brandUrl: '', markdown: '', busy: false, error: '' },
    reportAnalysis: { text: '', markdown: '', busy: false, error: '' },
    reportCompare: { text: '', markdown: '', busy: false, error: '' },
    derive: { productId: '', mode: 'color', markdown: '', images: [], busy: false, error: '' },
    display: { theme: '', markdown: '', busy: false, error: '' },
  }
  ```
- `TABS.trend` 在 `ranking` 与 `report` 之间加入：
  `['research', 'tab.research']`、`['vision', 'tab.vision']`、`['brand', 'tab.brand']`、`['reportAnalysis', 'tab.reportAnalysis']`、`['reportCompare', 'tab.reportCompare']`、`['derive', 'tab.derive']`、`['display', 'tab.display']`。
- `tabContent()` 加 7 个 `S.scope === 'trend'` 分支，分别调用 `researchTab()`、`visionTab()`、`brandTab()`、`reportAnalysisTab()`、`reportCompareTab()`、`deriveTab()`、`displayPlanTab()`。
- 通用小工具：
  - `aiResultBlock(state)`：`state.busy` 显示「分析中…」，`state.error` 用 `noticeBox(…, { kind: 'error' })` 显示（带下一步），`state.markdown` 用 `<pre class="report">` 显示 + 复制按钮（`navigator.clipboard.writeText` → `toast(common.copied)`）。
  - 运行请求：`api('trend/research', { topic })` 等；成功后 `state.markdown = res.markdown`，`render()`；失败 `state.error = error.message + (error.guidance ? ' ' + error.guidance : '')`。
  - 运行按钮：`disabled: state.busy`，文案「运行中… / 开始分析」。
- 每个页签的空态/前置提示：
  - 「视觉分析」「品牌分析」「款式衍生」在 `S.state.analysis.products === 0` 时显示「还没有商品数据」+ 「去数据采集」按钮（`openCollect('insight-product')`），输入区仍可用（品牌分析可按输入品牌生成）。
  - 「报告解析」「报告对比」不要求商品数据。
- 视觉分析结果页提供「写回商品行」：需先选商品（下拉框列出 `S.state.analysis.topProducts` 或 `apiGet('items', { scope:'trend', limit: 200 })` 的 items），调用 `api('trend/write-back', { productId, fields })`，成功后 `loadState(true)`。
- 所有文案在 `panel/locales.ts` 的 zh 与 en 两处添加。

### 7.3 环境监测：`awbotdsh-client/packages/client/awbotdsh-api-link`

- `src/environment/scanner.ts`：`ScanOptions` 增加可选 `modelAvailable?: () => Promise<boolean> | boolean`、`mediaApiStatus?: () => Promise<{ available?: boolean }> | { available?: boolean }`；`scanEnvironment` 里：
  - `model-gateway`：`options.modelAvailable` 返回 true → `item('model-gateway', 'runtime', 'ok', false, text('宿主模型通道可用', 'Host model gateway is available'))`；返回 false → `warn` + hint「在「设置 → 模型」配置可用模型」；未注入（undefined）→ `info` + hint（不伪造 ok）。
  - `media-api`：`options.mediaApiStatus` 返回 `{ available: true }` → `item('media-api', 'credentials', 'ok', false, text('AIPDD 媒体接口可用', 'AIPDD media API is available'))`；`{ available: false }` → `warn` + hint「安装并启用接口能力插件（awbotdsh-api-link），并在「设置 → 接口能力」完成平台配对」；未注入 → `info`。
- `src/environment/monitor.ts`：`scanEnvironment({...})` 调用处注入：
  - `modelAvailable`：读取插件 `awbotdshPlatformModel`/`modelDefaults` 或宿主模型目录（可用简单方式：`ctx.get('awbotdshPlatformModel')` 存在且 `defaults()` 非空，或 `ctx.get('agentDefaultModel')` 有当前选择；若取不到则返回 undefined 不注入）。
  - `mediaApiStatus`：`const api = ctx.get('awbotdshMediaApi')` → 存在时 `await api.status()` 取 `available` 字段（先读 `MediaApiService.status()` 返回结构再取值）。
- `src/environment/types.ts`：`EnvCapabilityId` 增加 `'fashion-trend-ai'`。
- `src/environment/requirements.ts`：`ENV_CAPABILITIES` 增加 `fashion-trend-ai` 能力（见 §5.1，requirements：`key-aipdd` required、`model-gateway` required、`media-api` optional，中英文 title / summary / purpose / impact 都要写）。
- `src/client/locales.ts`：`env.item.model-gateway`、`env.item.media-api`（中英文）加到 `LINK_ITEM_KEYS` / 对应文案表（参考 `env.item.key-aipdd` 的写法）。
- `tests/env-requirements.host.spec.ts`：`expect(ENV_CAPABILITIES.map(c => c.id)).toEqual([...])` 的数组需要加入 `'fashion-trend-ai'`；并补断言 `checksOf('fashion-trend-ai')` 为 `['key-aipdd', 'model-gateway', 'media-api']`。

### 7.4 面板测试（`tests/panel-trend-upgrade.host.spec.ts`）

- 更新「shows only analysis tabs…」：期望页签列表包含 7 个新页签（顺序：大盘、元素趋势、色彩趋势、商业与价格带、红蓝海四象限、品类结构、属性分析、交叉分析、价格趋势、热词、竞店对比、爆款榜、趋势调研、视觉分析、品牌分析、报告解析、报告对比、款式衍生、陈列策划、AI 快报）。
- 新增用例：逐个点击 7 个 AI 页签，输入并点击运行按钮，断言调用 `/api/intelligent-work/trend/<action>` 的 POST 与请求体，mock 返回 `{ markdown: '# ...' }` 后页面显示结果文本；对缺数据的「视觉分析/品牌分析/款式衍生」断言出现「去数据采集」按钮且点击进入数据采集 → 商品采集。

---

## 8. 验收标准

1. 时尚趋势分析卡片页签齐全且顺序固定（见 §4.1），所有新增页签中英文文案齐备，没有原始 key 漏出。
2. 7 个 AI 研判功能都有：输入 → 运行 → 结果（Markdown + 复制）、运行中禁用、失败可操作提示、缺数据/缺通道降级提示，且不再依赖任何 StyleWork 外部服务。
3. 数据采集页的内容采集 / 商品采集 / 采集设置（含 AIPDD API Key）可用，热点分析 / 电商情报 / 时尚趋势分析三页都不再有自己的采集控件。
4. 环境监测有两个新检测项（`model-gateway`、`media-api`）与 `fashion-trend-ai` 能力矩阵，且测试覆盖。
5. 所有新增/改动测试通过；`tsc`、`pnpm panel`、`oxlint` 通过；不引入新依赖。
6. 明确未接入的项（展厅检索、StyleWork 云端账号等）在方案与界面里如实说明，不假装可用。
