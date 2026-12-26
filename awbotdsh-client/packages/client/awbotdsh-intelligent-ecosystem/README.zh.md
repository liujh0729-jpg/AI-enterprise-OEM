# 智慧分析（AWBotDSH 独立插件）

[English](README.md) | 中文

## Summary

运行在 AWBotDSH 客户端的「智慧分析」侧栏入口背后的合并插件（原「智慧工作」与「小世界」）：世界域（社交、我的世界、私域直播、供需）、应用中心（目录 / 开发 / P2P）、日常工作（Word、PPT、Excel、多维表格、编程、原型、思维导图、流程图、AI 邮箱、会议、招投标与标书）、营销工具、知识库与数字资产。

本机为主，可选共享网络与官方兜底：分析在本机完成，加入共享网络后解锁成员分片，官方通道补新鲜度或敏感内容。数据根目录 `$DSH_HOME/awbotdsh-ecosystem`；`awbotdsh-intelligent-work` 与 `awbotdsh-insight` 只作为迁移源。

## 合并后的结构（0.2.12）

- **世界入口**（`awbotdsh-intelligent-ecosystem-world`）：社交（聊天/频道/订阅/Bot/个人主页）、我的世界、私域直播、供需服务收在同一左侧导航；HTTP 仍走 `/api/awbotdsh/small-world`，兼容旧动作名 `small-world:*` 与 `supply:api`。世界数据默认在 `$DSH_HOME/awbotdsh-ecosystem/world`；已有部署指向别处时 `AWBOT_SMALL_WORLD_DATA_DIR` 优先。
- **应用中心**：侧栏独立入口，含三个页签。
  - **目录**：来源由世界所有者添加 GitHub 仓库；支持索引签名校验（标为官方的来源必须有管理员公钥）、sha256 与路径安全校验、安装/更新/卸载与台账。
  - **开发**：开发者中心的合并形态（接入七步、清单示例、最近安装/卸载审计），不提供上架入口。
  - **P2P**：一键互惠开关：展示存储/网络/传输三维就绪状态、唯一修复动作与中转额度。
- **会议**（`src/meeting/`）：邀请制小会议室。创建时选定类型并决定人数上限：视频 6 人、投屏+语音 8 人、纯语音 12 人。邀请码由主持人一次性签发，受邀者必须持有效邀请码并用本机 P2P 身份对加入消息签名；主持人节点就是信令节点，信令只在房间成员之间转发。
- **应用运行域**（`src/apps/`）：应用注册表（G0–G3 级别规则，社区应用上限 G1）、房主权威房间（票据入房、版本/资产哈希校验、断线重连、epoch 吊销）、20Hz 输入协议与传输抽象。
- **P2P 核心**：统一节点身份/DHT/签名记录（新增 `world/app/app-name/room/invite` 记录种类）、统一票据（visitor/download/room/invite，防重放与 epoch 吊销）、互惠准入与贡献账本、第三方桥接与应用子密钥；票据 HMAC 密钥独立持久化在 `tickets/key`（0600），与节点密钥分开。
- **面板与创作域**：面板拆分为 `panel/app.ts`（外壳、导航、设置与 `aiSurface` 目标：`artifacts` → `daily-artifacts`、`creation` → `daily-creation`）、`panel/daily-views.ts`（日常工作台与其卡片）、`panel/creation-views.ts`（`window.AwbotdshInsightCreationViews`，创作工作台与创作设置页）、`panel/artifact-preview.ts`（`window.AwbotdshInsightArtifactPreview`，产物工作台）与 `panel/artifact-image.ts`（`window.AwbotdshInsightArtifactImage`，图片查看器与标注编辑器）。创作域实现在 `src/creations/`（`settings.ts`、`projects.ts`、`service.ts`、`prompts.ts`、`story.ts`、`actions.ts`、`tools.ts`、`public.ts`、`toolbox/`、`image-tools.ts` / `image-actions.ts`、`comfyui.ts`、`aipddcut.ts`）；共享快照历史由 `src/daily/snapshot-store.ts` 存储。外部插件通过服务 `awbotdshCreation` 使用它（`src/api.ts`）。
- **数据目录**：`$DSH_HOME/awbotdsh-ecosystem/{world,social,supply,assets,p2p,apps,market,tickets,tasks,creations}`；旧智慧工作 / 小世界 / 供需目录由 `src/core/migrate/` 幂等搬运（先快照、冲突不覆盖），首次启动自动执行。

## 对外契约（`./api`）

下游插件（如独立的秘境奇遇插件）只通过 `./api` 子路径与它声明的 Cordis 服务消费生态能力，不做深层 import。

- `import { ECOSYSTEM_API_VERSION, ECOSYSTEM_CAPABILITIES, ECOSYSTEM_PANEL_IDS, ECOSYSTEM_SERVICE_NAMES } from '@aipdd/dsh-awbotdsh-intelligent-ecosystem/api'`
- 接口 `EcosystemP2P` / `EcosystemTickets` / `EcosystemReciprocity` / `EcosystemLedger` / `EcosystemWorld` / `EcosystemInfo` / `EcosystemCreation` 与宿主服务一一对应；成员签名、能力名与面板 id 以 `src/api.ts` 为唯一真源。`creation` 对应接口 `EcosystemCreation`（`status`、`settings`、`saveSettings`、`projects`、`project`、`createProject`、`removeProject`），创作域的类型为 `CreateProjectInput`（新建项目入参）、`CreationProjectRef`（即 `CreationProjectSummary` 的别名）、`CreationProject`、`CreationProjectSummary` 与 `CreationSettings`。
- 服务经 `ctx.get(ECOSYSTEM_SERVICE_NAMES.world)` / `ctx.get(ECOSYSTEM_SERVICE_NAMES.info)` / `ctx.get(ECOSYSTEM_SERVICE_NAMES.creation)` 获取；下游按 `version` 与 `capabilities` 做兼容判定。
- 能力服务（契约 v2）：`world`、`p2p`、`tickets`、`reciprocity`、`ledger`、`apps`、`identity`、`content`、`knowledge`、`documents`、`diagrams`、`runner`、`mail`、`appCenter`、`creation`（服务名 `awbotdshCreation`）。创作域按能力名 `creation.settings`（`awbotdshCreation.status` / `settings` / `saveSettings`）与 `creation.projects`（`awbotdshCreation.projects` / `project` / `createProject` / `removeProject`）判定；当前 `ECOSYSTEM_CAPABILITIES` 清单以 `src/api.ts` 为唯一真源。外部插件通过 `ECOSYSTEM_SERVICE_NAMES` + `ctx.get` 取用，先按 `ECOSYSTEM_CAPABILITIES` 判定；`/api` 只导出类型与常量，返回 DTO 不暴露内部项目模型。
- 插件内部按域拆分，域与域之间只经目标域的 `src/<域>/public.ts` 公共面协作；`node scripts/check-plugin-architecture.mjs` 检查 `api.ts` 纯类型、knowledge 内部模块、域间深层 import 与旧数据根，已接入 `pnpm check`。

## 功能

- **数据采集（智慧分析·数据采集）**：统一的数据采集入口，作为其它业务数据采集的基础；含**内容采集**（热点分析 / 电商情报共用，scope hotspot）、**商品采集**（时尚趋势分析，scope trend）、首页推荐流、关键词采集、采集方案、主页作品监控、评论监控、弹幕监控与采集设置。热点分析、电商情报、时尚趋势分析不再有自己的采集页签 / 导入 / 立即采集按钮，统一通过数据采集页采集与导入。数据采集一方面依托爬虫（公开页面采集），另一方面可依托 AIPDD 的 API 市场；采集设置里配置 AIPDD API Key，与模型 → AIPDD、供需服务等共用同一凭据，配置后各处同时生效。hub 视图实现在 `panel/collect-views.ts`，由 `panel/app.ts` 的「数据采集」卡片渲染，其它业务可用 `window.AwbotdshInsightCollectViews.api.registerTab(key, labelKey)` / `register(key, render)` 扩展页签与视图。
- **全域内容热点分析**：配置关键词搜索页/话题页/博主主页/自定义网站源头，采集公开内容的标题、摘要与互动展示值；按关键词聚合成热点，计算热度分与阶段（萌芽/上升/峰值/衰退），提供大盘、榜单、详情、内容库与 AI 快报。
- **时尚趋势分析**：配置电商列表页/店铺页/自定义网站源头，采集商品价格、销量、评价与元素/色彩标签；计算元素热度、色彩占比、价格带、上新占比与红蓝海四象限。
- **采集方式**：宿主网页搜索/抓取 + 宿主模型抽取公开页面；也可粘贴 CSV/JSON 或抓取单个公开链接。按 URL 幂等去重，每一轮都留下采集批次。
- **媒体接口采集（可选，按次计费）**：设置里开启后，小红书 / 抖音 / 微信公众号的热点搜索源改走 `awbotdsh-api-link` 的媒体接口（`awbotdshMediaApi`），直接得到平台返回的标题、作者与互动量，不再依赖页面结构；默认关闭，每次成功查询计一次（空结果与续页同样计费），定时订阅会持续消耗积分或 AWcoin。接口能力插件未安装或开关关闭时保持网页搜索。
- **评论信号分析**：一次调用读取一条内容的公开评论，返回需求词频、提问占比与高赞样本，帮助判断受众痛点。规则统计不是情绪判断；公众号只回精选评论、抖音只认 aweme_id；结果不落库，续页另计费。
- **本机定时**：订阅可设为每天/每周；插件进程存活时每分钟检查一次，到点采集。
- **Agent 可调用**：按域分前缀注册工具族（采集与分析、平台营销数据、电商情报、潜客、资产研究与评分卡、日常工作、知识库、本地安全分析、共享大数据、营销），并注册运行时技能。工具清单、总数与常驻/延迟比例以 `src/tools.ts` 与 `src/**/tools.ts` 的注册代码为唯一口径；技能正文在 `src/skill.ts` 与 `src/awb-marketing/skill.ts`。本文件不复制这些清单。插件另内置一个 MCP 服务 `awbotdsh-ecosystem`，把知识检索、纲要、摘要、表格视图、演示纲要、Office、会议等工具经 stdio 提供给任意 MCP 客户端；插件注册的服务器会出现在 MCP Hub 的运行列表里，并标记为「由插件注册」。反方向上，插件注册的全部 Agent 工具都会经本地 `/mcp` 端点暴露给外部 MCP 客户端。
- **潜客数据挖掘（P2P 业务）**：按共享大数据集与字段白名单查询企业 / 买家 / 商务人士 / 达人 / POI 行，映射为候选潜客并沉淀到本机潜客池，再做 AI 意向评分、触达话术、状态管理与 CSV 导出；查询同受分片存储与做种义务闸门约束，不降级、不伪造。
- **共享大数据（P2P 分片）**：按 Origin 协议 v1 接入数据集 Registry/Manifest；分片以不可变 SQLite 文件下载、逐片与整片双重校验；本机持有并通过完整性复核、做种监听在线、心跳新鲜后才解锁查询——分片的存储与运营由成员自己承担，无贡献不得索取。支持贡献回流（provenance 强制声明）、服务统计、结果水印台账与吊销。
- **平台官方数据工具**：把平台营销工具的只读数据能力拆成细粒度工具（获客线索与看板、SEO 关键词/聚类/排名历史/竞品、BI 数据集与问数、内容库、分发内容、营销上下文、GEO 报告），走官方通道并使用与供需插件共用的 AIPDD API Key；全部延迟加载，避免挤占上下文。
- **电商情报（本机 + 共享）**：从已采集内容做精选/热点排序、电商日报与达人库聚合；热度 = `10×log10(1+赞+3×评+5×转) × 时间衰减`。相关工具延迟加载，不访问第三方数据站。
- **资产研究与信用建模**：纯计算工具（指标与相关性、集中度、导入预览、评分卡、ABS 瀑布），不发网络请求、不读第三方数据站；入口在主面板「资产与金融 → 资产研究分析」。
- **多数据源、同一份库**：本机采集、手动导入/抓取、P2P 共享层都写入同一份本机库；分析只读本机库。共享层是可选来源，停用或不可达时采集、导入、热点、趋势与电商情报照常可用。采集会自动入贡献队列，贡献需来源声明，查询共享层需先完成分片存储与做种义务。
- **日常工作（工作台）**：面板首页的「日常工作」入口，按用途分组，顺序为 **文档、表格、HTML 等**（Word/Markdown/HTML/社媒编辑器、PPT、Excel、多维表格）、**效率**（编程卡片）、**设计**（原型、思维导图、流程图）、**沟通**（AI 邮箱、会议）、**专业类**（招投标 / 标书）放在最后，因为它是低频的重头业务。工具面按卡片分域：`src/daily/tools.ts` 与 `src/daily/{code,mindmap,flowchart,prototype}/tools.ts` 各自是这些卡片工具的唯一清单。
  - **编程卡片**：绑定本机工程目录，或从纯静态网页 / Node HTTP / Python CLI / 微信小程序四套模板新建工程，也可从 Git 仓库克隆（`git clone --depth 1`）；支持重命名、移除、在系统文件管理器里打开目录与定位产物。自动识别 Web / 微信小程序 / 安卓 / Flutter / Node / Python 与可执行预设（含 Taro / uni-app / Django 等）；有 `package.json` 时把全部 scripts 列出来一键运行。安装、开发、构建、测试与自定义命令交给宿主 shell 后台运行。**已知 package.json scripts 与模板预设命令直接启动；任何自定义命令必须二次确认（`confirm: true`），否则只返回将执行的命令与 cwd、不启动进程。单次运行默认最长 120 分钟，可在 1-480 分钟内调整；到时强制结束并把运行标记为 `timeout`。** 日志落本机并按输出识别预览端口，日志文本在返回前脱敏（私钥块、JWT、Authorization、`KEY=value` 形式的密钥、`sk-` 令牌）。Web 预览用环境监测报告的本机 Chrome/Chromium 无头截图。可查看 Git 分支 / 最新提交 / 改动列表并在工程里 `git init`；构建后可列出产物并打包为本地 `tar.gz`；小程序工程可用官方 CLI 打开微信开发者工具，通过自动化端口读取指定页面截图、页面路径与控制台错误；安卓工程可用 adb 安装最新 APK 并启动，读取截图/界面文字/可点坐标/闪退与运行日志，按坐标或界面文字点按、输入 ASCII 文字、上下滑动或发送返回/主页/回车键。截图在卡片内直接预览，运行日志可一键复制；提供「修 Bug / 加功能 / 写测试 / 优化界面 / 解释代码」任务模板供复制。不做云端试跑或发布，交付物留在本机。编程卡片还提供 AI 编程三栏工作台（`aiCoding.*`，右栏标签类型 `awbotdsh-ai-coding`，以 id `awbotdsh-intelligent-work-ai-coding`、引导顺序 25 注册在 `sidebarRightTabs`，正文渲染在 `sidebar.right.pane.tab` 槽位）：左栏为内嵌对话（`conversation.content` 工厂，`variant: 'embedded'`），中栏为日常工作面板 `?view=project`（工程切换、运行、内嵌实时预览、设备、AI 助手、Git、产物、逆向工程），右栏为 `?view=workspace`（「Agent 会话工作区」文件树与预览；点击文件会把 `@path` 引用插入输入框）。点击编程卡片里的「AI 编程」（`.code-ai-cta`）会携带已绑定工程的 `path` 发送 `awbotdsh-intelligent-work:open-ai-coding`，由宿主打开 `awbotdsh-ai-coding` 右栏标签；若尚未挂载会话界面，先在该工程工作区（或最近的工作区）对齐或新建会话后重试，并在 `sidebarRightTabs` 可用后确保标签类型已注册（插件 `inject` 现已包含 `sidebarRight` 与 `sidebarRightTabs`）。三栏经宿主双向联动，以活动会话的 cwd 为真源：在中栏选择或绑定工程时发送 `awbotdsh-intelligent-work:ensure-workspace`（`{ path, openSession: true }`），宿主复用或创建该工作区、打开其会话，并向所有已连接的面板帧广播 `awbotdsh-intelligent-work:agent-context`（`{ workspacePath, workspaceId, sessionId, sessionTitle }`）；反过来，宿主上的活动会话或工作区变化时，广播让中栏与右栏跟随匹配的工程（路径比较忽略分隔符、大小写与结尾斜杠）并重新加载文件树。编程工具还包含延迟加载的自愈 MCP 工具 `daily_code_self_heal`（`deferLoading: true`；参数 `action` = `report` | `diagnose` | `fix`、`module?`、`error`、`detail?`、`projectId?`）：`report` 先解释问题并把错误提交到平台管理员后台（经 `platformCall` 调用 `POST /enterprise/client-errors`，端点 `/api/backend/enterprise/client-errors`），设备未绑定或调用失败时把上报内容暂存在 `$DSH_HOME` 插件数据目录的 `self-heal-pending.json`（最多 50 条，超出丢弃最旧），绑定后再补发；`diagnose` 收集本地诊断信息（编程能力、失败/超时的运行、缺失/告警的环境项、待上报条数）并返回带可行动建议的中文摘要；`fix` 通过 `agent.followup` 向当前 Agent 发送修复提示词，并把修复范围限定在 `packages/client/awbotdsh-*` 下的 AWBotDSH 客户端插件包（禁止改动 harness 核心、`vendor/`、`native/`、平台 `backend/`、`frontend/` 与 `packages/contracts/`）。宿主另提供 `POST /api/intelligent-work/daily/code/self-heal`（`action=diagnose|report`），`awbotdshLink.setFixRequester`（在 `src/index.ts` 中通过 `ctx.inject(['awbotdshLink'], ...)` 注册）把 api-link 的 `error-fix-request` 路由接到同一套诊断与修复提示词流程。**编程原则（ub-mode + UX/IxD）**：插件内置两套原则并熔炼进编程工作台。(1) **ub-mode**（`src/daily/code/coding-principles.ts`，原文来自 MIT 许可的 `ub-mode-master/SKILL.md`）：First Make it Work → Then Make it Right → Follow Practice——一个决策只存在一处、最小改动、领域建模、边界与类型纪律、操作幂等、修根因、测行为不测实现、先减后加、不留重复与死代码。伴随工具 `crapper` / `dryer` / `mutator` / `uml-viewer` 属外部仓库未内置，不可用时如实跳过并说明。(2) **UX & IxD 设计规范**（v1.0：原则层 P1–P9、交互层 I1–I12、规范层 S1–S7、评审表与判废红线）：保证页面可理解、状态完备、反馈闭环、可访问、使用设计令牌，优化客户体验。两者同时注册为运行时技能（`ub-mode`、`ux-ixd-design`），以同名 `ub-mode`、`ux-ixd-design` 系统提示段落自动注入（每次编程都生效），附带在复制任务提示词里（「附带编程原则（ub-mode + UX/IxD）」默认勾选、「预览编程原则」按钮），在编程卡片顶部有「编程原则」按钮，三栏 AI 编程工作台对话列有可展开的原则条，自愈修复提示词也会附带；并可通过 `GET /api/intelligent-work/daily/code/principles` 获取，面板状态键为 `codeUsePrinciples` 与 `code/principles`。 **API/UI 测试框架（熔炼自 HttpRunner v5，MCP 工具 `daily_code_apitest`）**：纯 TypeScript 原生实现（不引入 Go 二进制或 Python 环境），位于 `src/daily/code/apitest/`——`types.ts`（HttpRunner 兼容的用例模型）、`parser.ts`（变量与函数插值：`$` 转义、`${func(args)}`、`${var}`/`$var`、按引用顺序解析 `config.variables`，内置函数 `get_timestamp`、`sleep`、`gen_random_string`、`random_int`、`random_range`、`max`、`md5`、`split_by_comma`、`environ`/`ENV`、`uuid`）、`expression.ts`（对响应对象 `status_code` / `headers` / `cookies` / `body` / `elapsed_ms` / `content_size` / `text` 的 JMESPath 子集求值）、`assertions.ts`（全部 HttpRunner 断言名：`equals`、`not_equal`、`less_than`、`less_or_equals`、`greater_than`、`greater_or_equals`、`str_eq`、`equal_fold`、`length_equals`、`contains`、`contained_by`、`type_match`、`regex_match`、`startswith`、`endswith` 等）、`http.ts`（base_url 拼接、params、headers、cookies、JSON/表单/原样 body、超时、重定向、TLS 校验）、`runner.ts`（步骤类型 `request` / `function` / `shell` / `tool` / `testcase`，每步支持 `variables` / `extract` / `validate` / `export` / `loops`，嵌套用例最多 3 层）、`service.ts`（`ApiTestService`：用例以 JSON/YAML 保存在 `<工程>/.awbotdsh/apitest/`，防目录穿越，运行记录保存在 `apitest-runs.json`，保留最近 50 条）。因为熔炼进了客户端，测试步骤可以直接调用 AWBotDSH 的服务：`tool` 步骤与 `tool(name, args)` / `call_tool(name, args)` 函数经 `ctx.tools.execute` 调用任意已注册工具（受管 Chromium 浏览器 `awbotdsh_browser_*`、RPA `awbotdsh_rpa_*`、知识库、办公等），`${llm(prompt)}`/`${llm_complete(prompt)}` 调用宿主模型网关，`browser_capabilities()`/`browser_read()`/`browser_click()`/`browser_fill()`/`browser_screenshot()` 驱动受管 Chromium 浏览器，`shell(command)`（或 `shell` 步骤）执行宿主命令。MCP 工具 `daily_code_apitest`（`deferLoading: true`；参数 `action` = `list` | `read` | `save` | `run` | `runs` | `run-detail` | `clear-runs` | `template` | `remove`、`projectId`、`path?`、`text?`、`format?`、`variables?`、`runId?`）及宿主路由 `GET /api/intelligent-work/daily/code/apitest/{list,read,runs,run-detail,template}` 与 `POST /api/intelligent-work/daily/code/apitest/{save,run,remove,clear-runs}`。编程卡片新增「API 测试」页签（用例文件列表、JSON/YAML 编辑器、保存、保存并运行、运行编辑中的文本、逐步骤状态/状态码/断言明细、运行记录、复制测试任务给 Agent），面板状态键为 `apiTests` / `apiTestPath` / `apiTestText` / `apiTestRun` / `apiTestRuns`。运行时技能 `api-ui-testing` 与同名 `api-ui-testing` 系统提示段落告诉 Agent 如何使用。
  - **环境监测**：编程卡片的工具链状态只读宿主环境监测（`awbotdshEnv`，由 `awbotdsh-api-link` 提供，报告 Node、Python、Git、微信开发者工具、Android JDK/SDK/模拟器、Flutter 与 Chromium 渲染内核），缺项按项安装并回读最新状态；未挂载环境监测时卡片只读并说明缺哪项能力。Windows 支持 Git / JDK 17 / Flutter / 微信开发者工具 / Android SDK / Android 模拟器一键安装（SDK 与模拟器约 2GB、接受官方许可证并创建 AVD）；macOS/Linux 保持检测加官方下载指引。
  - **AI 招投标 · 找项目**：勾选一个或多个公开数据源（内置中国政府采购网、全国公共资源交易平台、中国招标投标公共服务平台等，可自加站点），组合关键词 / 地区 / 时间窗检索，宿主模型把页面抽取成结构化行（项目、采购人、预算、截止时间、来源链接）；结果可按「项目名称 + 采购人」幂等保存到**本地或线上**多维表格，保存时由用户选择去向。
  - **AI 招投标 · 做标书**：粘贴招标文件原文并设定目标字数范围 → 读取应标大纲（招标文件读不到结构时自动生成常规大纲）→ 用户确认大纲（可改章节、权重、目标字数、提示词，绑定技能与知识库）→ 逐章生成或一键生成全部，最后导出 Markdown 或 Word；也可一键把已生成章节复制到 AI Word 继续精修。
  - **创作**：创作域在统一数据根下的 `src/creations/`（`$DSH_HOME/awbotdsh-ecosystem/creations`，含 `settings.json`、`projects/`、`comfyui/settings.json`）。首次加载时从旧创作插件只读导入设置（`$DSH_HOME/awbotdsh-media/settings.json`，不修改也不删除）；没有旧设置时写入规范化默认值；设置文件损坏时按默认值读取，但拒绝覆盖保存；`schemaVersion` 高于当前版本时按已知字段读取并给出提示，未知字段会在下次保存时被丢弃。`CreationSettings`（`CREATION_SETTINGS_SCHEMA_VERSION = 1`）覆盖旧 `awbotdsh-media` 全部 42 个设置字段：外观、工作区与剪辑草稿目录（`workspaceDir`、`aipddcutDir`）、文本 / 修复 / 视觉模型选择、图片 / 视频 / 语音（模型与音色）/ 音乐 / 向量 / 超分 / 3D 模型名、向量维度、画幅、视频分辨率、3D 导演台默认值（帧率 24/25/30、时长 1–60 秒、焦距 18–120 毫米、画幅 `W:H` 或 `custom:W:H`）、媒体并发数 1–8、目标集数 1–200、目标分镜数 4–80、嵌入地址，以及资产存储与同步设置（火山 TOS、阿里云 OSS、腾讯云 COS、外链通道 `local` / `aliyun` / `tencent` / `tos` 与公开基址、生成产物在影视项目资产库 / 本地数字资产 / 云数字资产之间的自动同步目标）。项目落在 `creations/projects/<id>/`（`project.json` 含 `version: 2`、`schemaVersion: 1` 与递增的 `revision`；`source.txt`；`canvas.json` 含 `schemaVersion: 2`；`node-configs.json` 含 `schemaVersion: 1`，旧 `configs.json` 只读回退），支持列表 / 新建 / 详情 / 重命名 / 风格 / 原文 / 画布 / 节点配置 / 导出 / 删除；同一项目的保存串行执行，基于旧 `revision` 的写入会被拒绝。保存未变化的原文会直接返回当前项目不做重置；原文变化才重新分章并清空已生成的分集与实体（项目已有分集时面板会先确认）。分集与分镜保存在 `project.json` 里（`CreationEpisode`：集数 1–200、标题、大纲、关键事件、钩子、故事稿、剧本、阶段、分镜；`CreationBeat`：序号、标题、场景、人物、动作、台词、旁白、首帧提示词、视频提示词、时长；每集最多 80 个分镜并重排为 1..N），提供列表 / 读取 / 保存 / 删除，故事稿与分镜可分别保存，读取时兼容旧字段 `episode` / `no` / `synopsis`；项目摘要含全部分镜总数（`beats`）；导出会在项目的 `export/` 目录写出 `README.md`、有内容的分集 `epNNN.md` 与 `project.json`（没有分集内容时只导出 `README.md` 与 `project.json`）。提示词与故事：`src/creations/prompts.ts` 负责章节摘要 / 设定集 / 分集 / 故事 / 优化 / 分镜提示词、首帧 / 定妆照 / 场景 / 视频提示词、按画幅推导的方向描述与图片尺寸，以及 6 个项目可覆盖的预设（`story.style`、`script.style`、`firstFrame.style`、`portrait.style`、`scene.style`、`video.style`，每个上限 4000 字）；`src/creations/story.ts` 在本地构建逐集故事与分镜提示词，并经宿主模型网关生成故事稿（`maxTokens: 2000`）。日常接口（`/api/intelligent-work/daily/creation/*`，由 `src/creations/actions.ts` 分发）：GET `creation/status`、`creation/settings`、`creation/projects`、`creation/project`、`creation/canvas`、`creation/configs`、`creation/episodes`、`creation/episode`、`creation/prompts`、`creation/story/prompt`、`creation/script/prompt`、`creation/toolbox/catalog`、`creation/toolbox/tool`、`creation/comfyui/settings`、`creation/comfyui/probe`、`creation/aipddcut/drafts`、`creation/aipddcut/status`、`creation/image/list`、`creation/image/catalog`；POST `creation/save`、`creation/project/create`、`creation/project/rename`、`creation/project/style`、`creation/project/source`、`creation/project/remove`、`creation/canvas/save`、`creation/configs/save`、`creation/project/export`、`creation/episode/save`、`creation/episode/remove`、`creation/episode/story`、`creation/episode/beats`、`creation/prompts/save`、`creation/story/write`、`creation/toolbox/run`、`creation/comfyui/save`、`creation/image/generate`（忽略未知字段，越界值钳到合法范围）。原生工具箱（`src/creations/toolbox/`）：`ToolKind` 联合类型列出 72 个工具种类，目录（`TOOLS`）当前定义 16 个工具——「文本创作」「内容生成」两个分组加「文生图」「图片反推提示词」「图片问答」「算法式海报」四个独立工具；其中 6 个文本工具 `short-video-plan`、`oral-script`、`media-copywrite`、`article-video`、`novel-evaluate`、`publish-review` 已接入执行器并经宿主模型网关生成，返回 Markdown 或纯文本（公众号文章同时返回 `<span leaf="">` 段落 HTML）；其余工具会提示尚未接入执行器。ComfyUI 配置（`serverUrl` 只接受 http(s)，默认 `http://127.0.0.1:8188`；`autoConnect`；`timeoutMs` 1000–120000）保存到 `creations/comfyui/settings.json`，连通性探测请求 `GET <serverUrl>/system_stats`；AIPDDCut 剪辑草稿从 `settings.aipddcutDir` 或 `$DSH_HOME/awbotdsh-aipddcut` 只读列出，最多 200 条、按更新时间倒序。图片创作经 `awbotdshMediaApi` 媒体接口桥（`imageGenerate`，超时 300 秒）按配置的图片模型和由画幅推导的尺寸生成一张图片，写入统一图片产物库（`ImageStore`），并可按来源列出或筛选图片；`describeImage` 辅助函数（尚未暴露为动作或工具）在宿主模型网关只支持纯文本的前提下拒绝 base64 图片输入，仅依据文字说明作答。工作区文件导入（`daily/import-workspace`）通过 `src/daily/workspace-imports.ts`（`$DSH_HOME/awbotdsh-ecosystem/workspace-imports.json`）按来源路径复用同一个 AI 文档：同一文件未变化时直接返回已有的 Word / PPT / Excel 文档（`reused: true`），文件内容变化时在原文档 id 上重新导入（`updated: true`），原文档被删除时清掉登记并新建。Agent 工具（全部延迟加载）：`daily_creation_toolbox_catalog`、`daily_creation_toolbox_run`、`daily_creation_image_generate`、`daily_creation_image_list`、`daily_creation_settings`、`daily_creation_projects`、`daily_creation_project`、`daily_creation_create`、`daily_creation_episodes`、`daily_creation_episode_save`、`daily_creation_episode_remove`、`daily_creation_prompts`、`daily_creation_story_prompt`。工作台有「创作」卡片（项目列表、新建、项目详情、故事与分镜面板、提示词预设面板、原生工具箱、图片生成、ComfyUI 连接、剪辑草稿；由 `panel/creation-views.ts` 渲染，`window.AwbotdshInsightCreationViews`，日常工作设置的「创作」分区复用同一页面），入口为工作台的 `CREATE` 卡片或 `?view=creation`。
  - **产物与文件（产物工作台）**：统一浏览、预览、搜索与管理本插件生成的全部产物：Word、Excel、PPT、PDF、思维导图、流程图、原型、演示画布、多维表格、备忘录、本地图片与创作项目。`src/daily/artifacts.ts` 把各域列表聚合为统一的 `ArtifactSummary`（`id` 形如 `word:12`，含 `kind`、`rawId`、`title`、`previewKind`、`updatedAt`、`size`、`previewUrl`、`downloadUrl`、`editable`），并承载本地图片库（`ImageStore`：`images/index.json` + `images/files/<id>.<ext>`，png/jpg/jpeg/webp/gif/bmp/svg，单张 50 MB）与各域快照历史（PDF、思维导图、流程图、原型服务新增 `snapshot`/`snapshots`/`restoreSnapshot`，由 `src/daily/snapshot-store.ts` 统一实现：修改前与回退前自动备份、标签持久化、各保留 10 份；`PdfService.rename`）。日常接口：GET `artifacts/list`、`artifacts/get`、`artifacts/history`、`image/list`、`image/ocr`；POST `artifacts/remove`、`artifacts/rename`、`artifacts/revert`、`image/save`、`image/update`、`image/remove`、`image/mime`；`/api/intelligent-work/daily/download?what=image&id=` 返回图片；`daily/export-to-workspace` 支持 `word`、`excel`、`ppt`、`pdf`、`mindmap`、`flowchart`、`prototype` 与 `image`。Agent 工具：`daily_artifact_list`、`daily_artifact_get`、`daily_artifact_history`、`daily_image_save`、`daily_image_ocr`（全部延迟加载）；Office MCP 新增 `office_artifact_list`、`office_artifact_get`。`/api/intelligent-work/daily/download?what=pdf&id=<id>` 默认以附件下载 PDF，带 `disposition=inline` 时以内联方式返回（PDF 产物的 `previewUrl` 使用它，预览 iframe 直接展示而不是触发下载）。`renameArtifact` 支持 word、ppt、excel、pdf、mindmap、flowchart、prototype、presentation、table 与 creation（备忘录没有名称，会被拒绝）；`historyOf` 与 `revertArtifact` 只允许回退撤销栈顶的最新 AI 记录（更旧或未知的版本 id 会给出可行动错误），快照 id 必须匹配 `[a-zA-Z0-9_-]+` 且不能是 `labels`。面板页面拆成 `panel/artifact-preview.ts`（`window.AwbotdshInsightArtifactPreview`，构建为 `panel/dist/artifact-preview.js`）与 `panel/artifact-image.ts`（`window.AwbotdshInsightArtifactImage`，构建为 `panel/dist/artifact-image.js`，由产物工作台注入）：产物列表（搜索 + 类型筛选，类型名走字典 `art.kind.*`）、按 `kind:rawId` 去重的多文档页签池、内嵌预览（图片查看器：缩放/拖拽/旋转/翻转/适应窗口；PDF iframe；原型 HTML iframe；缩略图；摘要卡）、Canvas 图片标注编辑器（裁剪、画笔、直线、箭头、矩形、椭圆、文字、马赛克，颜色/线宽，撤销/重做/清空，另存为新图片）、OCR 结果面板、历史面板（仅撤销栈顶的 AI 修改可回退，其余条目只作记录展示）、重命名/删除、「添加到对话」（`awbotdsh-intelligent-work:add-artifact-to-chat`）与「在右栏预览」（导出到会话工作区 `ai-docs/` 后经 `awbotdsh-intelligent-work:open-preview` 交给宿主右栏预览）。入口为工作台的 `ART` 卡片或 `?view=artifacts`。宿主客户端同时处理 `awbotdsh-intelligent-work:ask-ai-edit`（编辑器新增的选区「AI 编辑」按钮使用）与 `awbotdsh-intelligent-work:refresh-document`；`registerDocumentHandoff` 改为 `priority: 'builtin'`，让宿主内置预览保持默认，并通过 `sidebar.right.tab.document.actions` 槽位提供「在 AI 编辑器中打开」按钮。
  - **AI Word/Markdown/HTML/社媒**：一份块模型文档，可按 Word、Markdown 或 HTML 三种格式编辑（格式切换同时换渲染方式与功能区工具）。Word 视图是仿 Office 编辑器：A4 页面、标尺、缩放、大纲侧栏，功能区可切换页签（开始 / 插入 / 布局 / 审阅 / AI），带样式库、格式刷、剪贴板操作、查找、插入超链接、打印与 AI 修订历史，支持导入 DOCX 与 HTML。AI 助手可按块或全文工作，先预览再应用，并把样式主题库（16 套）与文章风格库（7 种）的选择拼进指令。社媒发送按平台逐个复制到剪贴板（微信、微博、小红书、抖音、B站、LinkedIn、X、Facebook）：没有直连发布接口，复制文案后到平台手动发布。文档还可导出到会话工作区 `ai-docs` 用原生 Office 精修（原生修改不回写），或同步到平台数字资产。
  - **AI PPT**：演示编辑器，16:9 画布，元素可拖拽、缩放、旋转与就地改文字；左侧是真实缩略图（背景 + 元素，不是只显示标题），可切换大纲视图；支持放映模式与切换效果、演讲者备注、页面模板（标题 / 章节 / 内容 / 两栏 / 空白）、8 种视觉风格，以及可按单页或整份文稿选择范围的 AI 面板（预览 / 应用）、按主题与目标页数生成整份文稿与修订历史。导出 PPTX 或 Markdown，也可送到 `ai-docs` 原生编辑。
  - **演示画布**：无边框画布上的帧序列，每一帧可引用 PPT 页、多维表格视图、Markdown、HTML 原型、思维导图或公开网页嵌入；带版式预设、按大纲一键成帧，以及放映页（键盘翻页、打印分页）。
  - **AI Excel**：工作簿电子表格编辑器：网格内直接编辑、公式栏、合并单元格、单元格样式（粗体 / 斜体 / 字色 / 填充 / 对齐）、插入与删除行列、工作表页签（新增、重命名、复制、删除）、TSV 双向复制粘贴、列宽自适应、排序、撤销 / 重做，以及按选区 / 工作表 / 工作簿选择范围的 AI 面板。一键解释公式，公式可由宿主 LibreOffice 引擎重算，工作簿可导出 XLSX 或 CSV、送到 `ai-docs`，或同步到数字资产。导入 `.xlsx`（桌面端自动转换旧版 `.xls`）；含宏的 `.xlsm` 与外部工作簿引用会被拒绝。
  - Agent 生成的 `.md`、`.html`、`.docx`、`.pptx`、`.xlsx` 文件通过文档预览转交，默认在上述三个编辑器中打开。
  - **思维导图**：新建或导入 `.xmind`，在画布与大纲之间编辑文本、备注、标签、图标、链接、折叠、自由主题、摘要、边界与关系线；结构选择器与主题选择器都带可视化预览，支持多工作表、自动保存、缩放与键盘快捷键。日常工作首页把思维导图与流程图作为两张卡片直接列出，中间不再有索引页。画布上可拖拽节点改父级、双击就地改名、滚轮 Ctrl+缩放、空白处拖动平移、Alt 或 Shift 框选，右键菜单给节点操作，搜索框过滤节点树；单个节点可设样式（填充、文字色、边框、字号、粗体 / 斜体、形状）；多选后可批量删除与折叠；方向键在节点之间导航；打开时自适应缩放到内容并铺网格底纹；可插入不超过 5MB 的节点图片；自由主题可按 Alt 拖动或右键「自由摆放」自行定位。每张导图是本机的一份 JSON 文档，可导入导出 `.xmind`，另有适合人和 AI 修改的 Markdown 大纲。导出记忆上次选择的格式：Markdown、SVG、PNG、JPG、PDF、`.xmind`、JSON 与大纲。
  - **流程图**：独立的本地流程图工具，存储、编辑器与导出都与思维导图分开。形状覆盖基础流程图图元与扩展图元（手动操作、准备、延迟、显示、跨页连接、合并、或、存储数据、手动输入），另有泳道矩形；模板库提供基础流程、审批流程、泳道流程、顺序步骤、系统交互与空白画布。从节点端口拖出箭头连线，连线两端的端点手柄可重接；拐点可直接编辑（双击路径插入、双击拐点删除、拖动、一键清空）；连线标签可沿线拖动、双击改名。节点拖动时吸附对齐参考线，多选支持编组、对齐 / 分布与层级调整；样式面板设置填充、边框、文字色、字号与文字对齐，底部有缩放条，节点右键菜单提供改名、复制、删除、编组 / 解组、层级、拐点与样式动作（空白处为粘贴与全选）。支持折线/直线/曲线连线、虚线、起止箭头、端口选择、复制节点、画布平移、自动保存、缩放、撤销/重做与 JSON 源码编辑；导出 JSON、SVG、PNG、JPG 与 PDF。
  - **Mermaid 文本转换**：流程图文本转成节点与连线，思维导图文本转成 Markdown 大纲。
  - **原型设计**：以 HTML 文件包为基础的可视化原型设计器，内置移植自 OpenDesign 的设计资产库（设计系统含 `DESIGN.md` + `tokens.css`，页面模板含 `SKILL.md` + `example.html`，以及 craft 设计规则、功能技能与图片/视频提示词模板；上游 Apache-2.0，见 `/docs/dev-kit/THIRD_PARTY.md`）：新建时可从模板生成（模板的 example.html 成为原生 HTML 页面），并可绑定设计系统，其 token 决定画布配色、其规范指导 AI 设计。交互检查器还能按提示词（可选提示词模板）经媒体桥生成图片并插入页面。
  - **多维表格**：两个页签，云端多维表格（经平台账号调用平台「多维表格」接口，增删改查）与本地多维表格（本机 JSON 存储，离线可用）；两者字段类型一致，可互搬数据。平台账号沿用知识库的登录态，不重复保存令牌。
  - **数据视图**：对本地多维表格做筛选、排序、分组与聚合（`daily_local_table_view`），并把规则保存为可复用的集合规则集。
  - **按日日志**：每天一条记录，可按月聚合，并统计连续记录天数。
  - **会议**：创建邀请制会议室（视频 6 人 / 投屏+语音 8 人 / 纯语音 12 人），签发或吊销邀请码，查看成员入会状态、移出成员与结束会议。可选填写 STUN/TURN JSON 并随会议下发给受邀者；留空则只用局域网/IPv6 直连。会议状态只存内存，不落盘会议记录、媒体或聊天内容。
- **知识库（并入原知识库插件）**：本地知识目录由用户在设置里指定（默认 `~/Documents/知识库`），索引、导入暂存与任务记录写在该目录的 `.awbotdsh-kb/` 子目录；支持会话整理、文件与媒体导入、知识图谱与关系、按需自动召回（把可能相关的历史经验作为引用资料注入）、线上知识库检索与带引用问答、知识中心（平台知识库同步、账号可见的内部共享知识库同步、从 P2P 目录下载行业知识包并导入）、工具目录检索，以及本地安全分析（PE/ELF 静态分析、字符串、反汇编、APK 反编译、限时抓包；需要外部可执行文件时给出安装指引）。对外以 `awbotdshKnowledge` 服务提供本地人设与知识检索，供 AI 邮箱等域按参数取用。文档与 Markdown 可互转，也可取纲要、分节读取或做抽取式摘要（`knowledge_outline` / `knowledge_summary`）；公开网页的 HTML 可剪藏为 Markdown 导入知识库；PDF 按节读取，从文本层识别章节纲要后只取所需章节的正文。本地速查在知识库、表格、演示等产物之间统一检索排序与分组。
- **营销工具（并入原营销插件）**：GEO、技能库、SEO、AI 获客、企微 SCRM、达人建联、Google 潜客与出海导航；面板与接口在 `/marketing` 与 `/api/marketing`。长文创作、多平台内容分发与社媒帖文已迁到日常工作的 AI Word/Markdown/HTML/社媒编辑器，旧的营销深链只显示迁移提示，不再打开原视图。
- **AI 邮箱（并入原小世界）**：多账号 IMAP/POP3 收信与 SMTP 发信，覆盖个人与企业邮箱的服务商预设；统一收件箱使用本地头索引（只存主题/发件人/时间等邮件头，正文永不落库），按「同发件人 + 去 Re/Fwd 主题」归并会话，支持跨账号搜索与分页；写信支持抄送/密送、签名、快捷模板、定时发送，并可同时写入服务器草稿箱；即时收信走 IMAP IDLE（断线自动重连）；收信规则（跳过 / 只摘要 / 只生成草稿 / 自动已读）、自动收录通讯录；自动回复默认关闭，开启后仅对生成草稿的来信生效，受每日上限、同一发件人 24 小时冷却与 no-reply/邮件列表/批量通知排除约束；附件按需下载。口令只进宿主凭据服务，不写状态文件或日志。
- **数字资产**：侧栏「数字资产」面板提供三个页签——本地资产（根文件夹浏览、按类型与关键词筛选、单个文件同步到云端）、云端资产（平台数字资产，或阿里云 OSS / 腾讯云 COS / 火山引擎 TOS 三选一的生效来源）、P2P 资产搜索（按关键词命中 DHT 名称索引，或按 sha256 精确查找，下载到本地根目录的 `p2p-downloads` 并按 sha256 校验）。面板的读写由 `awbotdsh-api-link` 的数字资产服务承载；本插件保留旧小世界云盘台账的迁移与旧分享链接（`/s/<token>`、`/api/drive/*`）以同一 token 继续服务。
- **P2P 公共服务**：`src/p2p/` 是本插件的公共层（节点身份、DHT、签名记录、分片传输、IPv6 闸门），以 Cordis 服务 `awbotdshP2P` 供其它插件取用；大数据分片、数字资产做种与知识包发布/导入共用同一张网。环境配置只读 `ctx.p2pEnv`（`awbotdsh-api-link`），「应用基础设置 → P2P 设置」卡是本插件所有 P2P 能力的唯一开关入口。
- **任务桥**：世界域待处理项（社交动作、待处理评论）在宿主提供 `schedule` 时同步到任务管理，没有该服务时静默降级；桥接状态在生态根下的 `tasks/bridge.json`。

## 安装

默认随 AWBotDSH 客户端内置（`DEFAULT_PROFILE_PLUGINS` + `packages/bundle/web-app` 依赖），启动后侧栏出现「智慧分析」。

手动安装：

```sh
dsh plugin --profile web add /absolute/path/awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem
```

## 使用

1. 打开侧栏「智慧分析」，选择「热点分析」或「时尚趋势分析」。
2. 在「采集数据源」新增源头；平台社交页面填关键词，电商/自定义站点填 URL 模板或站点地址。
3. 「采集订阅」把同目的数据源组合成每天/每周任务，或直接点「立即采集」。
4. 没有采集通道时用「手动导入」粘贴 CSV/JSON，或「抓取单个链接」。
5. 在「大盘 / 榜单 / 元素 / 色彩 / 价格带 / 四象限」查看结果，「AI 快报」生成报告。
6. 侧栏另有日常工作、会议、营销工具、AI 邮箱、知识库、数字资产、世界入口与应用中心；资产研究分析在主面板对应分组里。编程卡片缺工具链时到宿主「环境监测」安装，回到卡片会重新读取状态。

未配置模型时报告自动降级为规则式版本，不会失败。插件只调用宿主 `ctx.llm` 与 `ctx.web`，不保存任何模型密钥。

## 安全与边界

- **抓取地址策略（SSRF 防护）**：网页抓取前先判目标地址，只放行公网 http(s)；回环、私网、链路本地（含云元数据网段）、运营商级 NAT、保留与组播地址一律不发请求，IPv6 同样覆盖唯一本地、链路本地、组播、NAT64 以及映射到 IPv4 的形式，`.internal` / `.local` / `.localhost` / `.lan` / `.corp` / `.home.arpa` 等内部域名与单段主机名同样拒绝，并给出中文原因；共享层对外同步时用同一判定，非公网链接会被剥成空串。
- **日志脱敏**：编程卡片的运行日志返回前替换私钥块、JWT、`Authorization` 一类的认证头、`KEY=value` 形式的密钥与 `sk-` 令牌；日志文件按 0600 预先建盘。
- **原型与资源的 CSP**：原型预览页单独下发 `default-src 'none'` 的 CSP，只放行内联样式与本插件/数据 URI 图片，脚本按内容哈希逐个登记（上限 8 段），注入的脚本无法执行；缩略图 SVG 与原型资源响应使用只含 `img-src` 的资源 CSP，SVG 直接打开时也不能带脚本或外链。
- **凭据**：成员令牌、peer_key、配对密钥、平台账号、邮箱口令与 AIPDD API Key 只存宿主凭据服务；大数据配置只保存非敏感参数，不写入状态库或日志。
- **访问面**：面板与接口仅宿主所有者可访问；网页采集只处理公开页面，不绕过登录，不采集私信或登录后可见内容。会议受邀者入口是唯一的匿名面：必须同时持有邀请码与会议会话令牌，不接受 Cookie，只处理 JSON 以支持跨机加入。
- **命令执行边界**：编程卡片把传给 shell 的每个参数都按字面量引号包裹，拒绝换行与 NUL，克隆地址只允许 http(s)/git@/ssh；命令本身是用户或模型选择的脚本，宿主 shell 策略与沙箱仍是唯一执行边界。

## 数据

插件根目录是 `$DSH_HOME/awbotdsh-ecosystem`：

- 本机库：`store.json`（内容、商品、批次、订阅、潜客与收藏）、`settings.json`、`corpus.json`（共享层贡献与同步台账）、`analyses.json`（AI-FDE 与咨询分析）、`reports/*.md`。
- 创作：`creations/settings.json`（全部 42 个 `CreationSettings` 字段与 `schemaVersion: 1`；旧 `$DSH_HOME/awbotdsh-media/settings.json` 只作只读导入源，永不修改或删除）、`creations/projects/<id>/`（每个项目的 `project.json`、`source.txt`、`canvas.json`、`node-configs.json`，导出后另有 `export/`）与 `creations/comfyui/settings.json`（ComfyUI 连接配置）与 `workspace-imports.json`（工作区文件路径 → 已导入 AI 文档 id 与内容摘要，用于按来源文件复用同一个文档）。AIPDDCut 剪辑草稿只读列出 `aipddcutDir` 设置或 `$DSH_HOME/awbotdsh-aipddcut` 下的条目，不创建目录、不写文件。
- 日常工作：`bid-projects.json`、`word-projects.json`、`ppt-projects.json`、`excel-projects.json`、`local-tables.json`、`tender-sources.json`、`exports/`；产物工作台图片库 `images/`（`index.json` + `files/<id>.<ext>`）；各域历史快照在 `pdf/history/<id>/`、`mindmaps/history/<id>/`、`flowcharts/history/<id>/`、`prototypes/history/<id>/`；子卡各有目录——`mindmaps/`（每张导图一份 JSON，另有 `assets/<id>/` 图片与 `exports/`）、`flowcharts/`（每张流程图一份 JSON）、`prototypes/`、`code.json` 与 `code-logs/`（运行日志）、`code-artifacts/`（预览截图、无头浏览器配置与打包产物）。
- 会议：没有数据目录——会议室、邀请与信令队列都只在内存。
- 邮箱：`mailbox/state.json`（账号、轻索引、规则、模板、通讯录与自动回复台账；账号口令在宿主凭据服务）与 `mailbox/attachments/<账号>/<邮件键>/`（只在用户点「保存附件」时写入）。
- 数字资产：`assets/assets.sqlite`（旧小世界云盘台账）、`assets/files/objects/<sha256>`（内容 blob）、`assets/migration.json`（迁移标记）。
- 大数据：`bigdata/state.db`（状态库）、`bigdata/shards/{dataset}/{dim_key}/{dim_hash}/r{rev}.sqlite`（只读分片）、`bigdata/deltas/`（增量）、`wm_{peer}.sqlite`（水印台账）、`bigdata/settings.json`（非敏感配置）与 Registry/Manifest 缓存。
- P2P：`p2p/knowledge-tokens.json`（本机发布/发现过的知识包标题分词，重启后按它回查网络，最多 512 条）、`tickets/key`（0600）、`market/`、`tasks/bridge.json`、`apps/`、`world/`、`social/`、`supply/`。
- 生态迁移：`migration-report.json` 与 `backups/pre-migrate-<时间戳>/<来源>/` 记录一次性生态迁移，并为它的来源（旧小世界与供需）保留迁移前快照；智慧工作 / Insight 的目录合并只复制缺失文件。

保持历史位置、被其它能力共用的目录：

- 知识库：知识目录由用户在设置里指定（默认 `~/Documents/知识库`），索引、暂存与任务记录在其 `.awbotdsh-kb/` 子目录；知识库设置与线上知识库登录态在 `$DSH_HOME/awbotdsh-kb/`；数字分身在 `$DSH_HOME/awbotdsh-persona/`。
- 营销：并入的营销工具统一使用 `$DSH_HOME/awbotdsh-ecosystem/marketing/`（`settings.json` 与 `store.json`）；旧 `awbotdsh-marketing` 目录首次启动时一次性并入。

`awbotdsh-intelligent-work` 与 `awbotdsh-insight` **只作为迁移源**：首次启动逐文件并入生态根，目标已有的同名文件绝不覆盖，同内容文件跳过（重跑幂等），旧目录保持原样（`awbotdsh-intelligent-work` 可能仍被另一个插件使用）。旧小世界目录与 `awbotdsh-supply` 由同一次生态迁移按同样的不覆盖规则并入。

## 开发

```sh
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem check            # tsc -b
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem test             # vitest (tests/)
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem bundle           # tsdown + panels
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem panel            # rebuild the local panel only
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem knowledge:panel  # rebuild the knowledge-center page only
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem test:knowledge   # knowledge Node tests
```

主要目录：

- `src/index.ts`：插件入口，迁移旧数据目录，注册服务、路由、工具与技能；可选子系统装配失败只警告并给面板补可行动提示，核心面板与本机采集照常可用。
- `src/settings.ts`：数据目录约定与旧目录合并；`src/service.ts` / `src/collector.ts` / `src/collect.ts`：作用域校验、采集（含抓取地址策略）、导入、去重与调度。
- `src/tools.ts`：采集分析工具；`src/analysis.ts` / `src/report.ts`：热点与趋势计算、AI/规则报告；`src/analysis-*.ts`：AI-FDE 与咨询分析。
- `src/intel/`：电商情报；`src/prospect/`：潜客数据挖掘；`src/asset/`、`src/scorecard/`：资产研究与评分卡；`src/corpus/`：共享数据层贡献与同步；`src/marketing/`：平台官方数据工具。
- `src/bigdata/`：大数据分片（Registry/Manifest、分片库、引擎、MCP 面）；`src/p2p/`：P2P 公共服务（`awbotdshP2P`）。
- `src/daily/`：日常工作台（招投标、标书、Word、PPT、Excel、本地/云端表格，以及 `code/`、`mindmap/`、`flowchart/`、`prototype/` 四张子卡）；`src/daily/artifacts.ts`：统一产物索引（含 `creation:<id>` 条目）、图片库（`ImageStore`）与历史聚合；`src/daily/snapshot-store.ts`：共享快照存储（目录 + 正文文件 + `labels.json`，每个文档最多 10 份），供 PDF、思维导图、流程图与原型的历史回退使用；`src/meeting/`：邀请制会议服务与受邀者路由。
- `src/creations/`：创作域。`settings.ts`（`CreationSettings` 42 个字段、`CREATION_SETTINGS_SCHEMA_VERSION = 1`、旧设置只读导入、损坏文件保护）、`projects.ts`（项目 / 章节 / 画布 / 节点配置存储、`CreationEpisode` / `CreationBeat` 规范化、项目导出）、`service.ts`（`CreationService`：状态 / 设置 / 项目 / 分集 / 提示词预设操作）、`prompts.ts`（提示词预设与故事 / 分镜 / 首帧 / 视频提示词）、`story.ts`（逐集故事与分镜提示词、经宿主模型网关的 `story/write`）、`actions.ts`（GET 与 POST 共用的 `creation/*` 动作分发）、`tools.ts`（全部 `daily_creation_*` Agent 工具，全部延迟加载）、`public.ts`（本域跨域公共面），以及子模块 `toolbox/`（`spec.ts` 工具目录、`text-tools.ts` 执行器、`service.ts`、`actions.ts`、`tools.ts`）、`image-tools.ts` / `image-actions.ts`（文生图写入 `ImageStore`、图片列表与目录）、`comfyui.ts`（ComfyUI 配置与连通性探测）与 `aipddcut.ts`（只读列出 AIPDDCut 剪辑草稿）。
- `src/world/`：世界域会话与路由；`src/appcenter/`：应用中心的来源、签名、安装、缓存与路由；`src/apps/`：应用运行域与房间票据；`src/core/`：生态迁移、互惠准入、票据与任务桥。
- `src/knowledge/`：并入的知识库；`src/mail/`：AI 邮箱；`src/awb-marketing/`：并入的营销工具；`src/assets-*.ts` 与 `src/assets/`：旧云盘台账、迁移与做种记录。
- `src/routes.ts`：`/intelligent-work` 面板与 `/api/intelligent-work/*` 接口；`panel/`：无构建依赖的本机面板（HTML/CSS/JS，中英文文案），脚本拆分为 `app.ts`（外壳、导航、设置与 `aiSurface` 目标：`artifacts` → `daily-artifacts`、`creation` → `daily-creation`）、`daily-views.ts`（日常工作台与其卡片）、`creation-views.ts`（`window.AwbotdshInsightCreationViews`，创作页以及被日常工作设置「创作」分区复用的创作设置页）、`artifact-preview.ts`（`window.AwbotdshInsightArtifactPreview`，产物工作台：列表、按 `kind:rawId` 去重的多文档页签、预览、OCR、历史与操作）与 `artifact-image.ts`（`window.AwbotdshInsightArtifactImage`，图片查看器与 Canvas 标注编辑器，由产物工作台注入）；`scripts/build-panel.ts` 把每个脚本构建为 `panel/dist/<名称>.js`，由 `panel/panel.html` 加载；`src/client/`：侧栏面板、设置卡与知识/邮箱/资产面板入口；`src/api.ts`：对外契约。
- 工具与接口的具体形状以各 `tools.ts`、`routes.ts`、`src/contracts.generated.ts` 与 `src/api.ts` 为准，本文件不复述；世界域客户端界面规范见 `docs/UI-SPEC-CLIENT.md`。

## 许可

MIT

## Model Experience

### 工具与技能注册

#### What the model sees

按域分前缀的工具声明，每条都带中英双语描述、参数说明与有界结果；运行时技能只在被调用时给出正文。工具名、数量与各域归属以 `src/tools.ts`、`src/**/tools.ts` 与 `src/knowledge/index.ts` 的注册代码为准；技能正文在 `src/skill.ts` 与 `src/awb-marketing/skill.ts`。世界域经 `/api/awbotdsh/small-world` 暴露的动作是客户端发起的 HTTP 调用，不注册为模型工具。应用安装/卸载、P2P 状态与会议控制都是 UI 动作而非模型工具；只有显式工具调用才会追加到会话记录。编程自愈工具 `daily_code_self_heal` 与 API/UI 测试工具 `daily_code_apitest` 是延迟加载工具（`deferLoading: true`）。

#### Token effect

常驻的是只读的现状/列表/检索类工具（现状与列表、资产研究与评分卡、知识检索与阅读、本地安全分析、人设列表）；写入类、生成类、平台与网络类工具声明 `deferLoading`，不在首轮声明列表里占位，首次调用时才装载。单条结果有界：报告正文最多 12,000 字符并标记截断，列表按条数上限裁剪，抓取正文按字节上限截断；落库的行、分片与报告不会自动进入上下文。技能正文只在被调用时计入。

#### KV Cache effect

除延迟工具激活外，工具声明在一个插件版本内保持稳定，日常采集与分析不重写提示前缀。支持原生工具新增的模型把首次使用的延迟工具作为工具新增块附在已缓存历史之后；不支持该能力的模型在下一次请求重写整份声明列表，因而产生新的缓存前缀。切换模型或服务商同样开启新的缓存前缀。

### 知识召回与人设提示段落

#### What the model sees

知识库开启自动召回后，在系统提示里增加一段带 `<kb-recall>` 包裹的引用资料（逐条给出 id 前缀、类型、更新日期、核验状态与摘要，并提示可用 `knowledge_read` 取细节）；为当前会话选中数字分身时，另外增加一段「保持该身份、语气与边界」的设定正文。两段都由宿主 `systemPrompt` 的 section 提供。

#### Token effect

两段都是条件性贡献：没有命中或没有选中人设时不产生任何文本。召回默认以 800 字符预算、最多 5 条、阈值 0.65 注入，预算与条数在设置里可调（字符 200–2000、条数 1–8），超出预算的条目直接丢弃而不是截断；人设正文按用户填写长度计。

#### KV Cache effect

section 文本是追加式替换：召回内容随当前消息与检索结果变化，只有它的 section 重写；人设在同一会话内保持不变，切换会话或人设才改变该段。工具声明与技能正文不受这两段影响。

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- 房间协议与传输抽象已实现，但宿主没有暴露 `/room/*` 网络路由；真实联机尚不可用。直播观众树中继与 SFrame 未实现，观众直接消费主持人；G2 原生应用沙箱（utilityProcess）未实现，社区应用上限为 G1。
- 会议依赖本机 P2P 身份且只在内存中运行：插件重启即结束会议，邀请码有效期 24 小时，信令消息约 1 分钟过期，会议、媒体与聊天内容都不落盘。STUN/TURN 由主持人填写并原样下发给受邀者，留空时只能局域网/IPv6 直连；受邀者能否加入取决于受邀机器能否访问宿主地址。
- 应用中心未内置官方默认源，需要世界所有者自行添加仓库；只能添加 GitHub 发布，开发页签不提供上架入口。
- 宠物与任务桥模块已并入，但宠物桥未在 `src/index.ts` 启动；宿主没有 `schedule` 服务时任务桥静默降级。
- 网页采集依赖宿主可用的 `ctx.web` 搜索/抓取通道；登录墙与未知页面结构会给出可行动错误，插件从不绕过登录。定时采集只在 DSH 客户端进程存活时运行，错过的时间窗不会补采。
- 媒体接口通道按成功调用计费且默认关闭；扣费失败会如实显示，不会静默回落到网页搜索。
- 热点聚合基于关键词并查集而非向量聚类，一个过宽的关键词可能合并无关内容；色彩分析只接受十六进制值与常见颜色名，不做图片主色提取。
- 本机 JSON 库超过内容、商品、批次与报告上限后滚动淘汰最旧行；没有跨设备同步，面板每次查询只列最新一页且无虚拟滚动。
- SSRF 策略只判地址字面量：检查的是即将抓取的 URL，本身不做 DNS 解析、不跟随重定向，因此解析或重定向到私网地址的公网域名在本机不会被拦截。状态文件虽按 0600 创建，Windows 的 NTFS 会忽略 POSIX 权限位。
- 编程卡片需要挂载 `ctx.shell` 的桌面客户端，Web 外壳下只读。它不做云端试跑或发布；内置模板只覆盖静态网页、Node HTTP、Python CLI 与微信小程序；Git 支持限于只读状态/差异与 `git init`；不支持 iOS。工具链安装属于环境监测，缺少 `awbotdsh-api-link` 时卡片只读；微信抓取与浏览器截图分别需要已登录并开启服务端口的开发者工具，以及本机可检测到的 Chrome/Chromium。
- 招投标检索继承页面与数据源限制；云端多维表格复用知识库平台登录态，过期后提示重新登录；标书由宿主模型逐章生成。日常工作的 Word、PPT、Excel 库使用 v2 数据模型，旧项目文件不迁移：版本不符的库整体按空库处理，Word/PPTX 导出是最小原生包而非套版模板。
- 思维导图、流程图与原型是彼此独立的本地文档类型；PNG/JPG/PDF 导出依赖可选的 `sharp` 光栅化（PDF 为图片 PDF）；原型 `.rp` 为单向导入，母版、中继器、自适应视图与非矩形矢量按尽力处理并出报告；禁止模型递归删除。导图与流程图只存在本机插件根目录（无跨设备同步），单份导图受按文档的软上限约束，插入图片单张上限 5MB。
- P2P 分片遵循 Origin 协议 v1，签名不匹配即失败关闭。做种是义务而不是开关：加入的成员可以下调额度但不能停止服务，退出是显式动作。本地分片文件对操作系统用户始终可读，水印台账提供可追溯性而非阻断。直连传输依赖 Origin 的 placement 提示，没有提示时使用 Origin 分片与中转。
- 知识库索引用户指定的目录，优先 `node:sqlite` 并回落到内置 `sql.js`；召回是全文本排序而非语义检索；线上检索与知识中心同步需要已连接平台账号，P2P 知识包下载需要 P2P 服务在线；需要外部可执行文件的安全分析动作要求本机已安装对应工具。
- AI 邮箱只存邮件头不存正文，因此正文不可搜索；自动回复默认关闭，并受每日上限、同一发件人冷却与 no-reply/邮件列表/批量通知排除约束。数字资产的面板读写、云端来源选择与 P2P 下载都依赖 `awbotdsh-api-link`。并入的营销工具在 `$DSH_HOME/awbotdsh-ecosystem/marketing` 下保留自己的契约，各自报告前置条件而不是静默降级。
