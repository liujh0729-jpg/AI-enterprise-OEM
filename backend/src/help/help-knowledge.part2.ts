import type { HelpChapterContent } from './types';

/**
 * 帮助中心知识库（下半）：管理设置 / 模型服务与 MCP / 平台管理后台 / 常见问题。
 */
export const HELP_CHAPTERS_PART_TWO: HelpChapterContent[] = [
  {
    code: 'admin-settings',
    title: '管理设置',
    intro: '身份与资质、职员与代理人、签约、积分与邀请——把组织与账户管好。',
    topics: [
      {
        code: 'as-staff',
        title: '职员与代理人',
        summary:
          '邀请成员挂靠组织、审批入组、配置部门岗位与职能，是 CRM/BI/OA 共享的成员底座。',
        routePath: '/staff',
        keywords: ['职员', '代理人', '成员', '部门', '岗位', '邀请'],
        content: `「管理设置 → 职员/代理人管理」组织你的团队：

1. **邀请**：生成邀请让同事加入，或搜索账号直接添加；申请进来后由你审批确认。
2. **部门与岗位**：建部门树、定义岗位；给成员赋职能（如销售、财务、客服），各业务模块按职能放行功能。
3. **移除/解除**：成员离队随时移除，其业务数据归属组织不受影响。

这套「职员与代理人」被 CRM、BI、OA、AI 客服、OKR 复用为同一套人和权限，只需在这里维护一次。服务商身份与个人用户在这里看到的是「申请加入服务商」视角。`,
      },
      {
        code: 'as-entitlements',
        title: '权益配额',
        summary:
          '平台管理员在后台「权益配额」维护套餐目录与逐功能配额，并给组织指定套餐；未配置套餐的组织不受限制。',
        routePath: '/admin/entitlements',
        keywords: [
          '权益',
          '配额',
          '套餐',
          '额度',
          '到期',
          '权益配额',
          '套餐目录',
        ],
        content: `权益配额用来描述「某个组织能用哪些功能、每月能用多少」：

- **套餐目录**（平台管理员在「平台管理 → 权益配额」维护）：每个套餐按功能（featureCode）列出是否开放与月度上限（-1 表示不限），可新建、改额度、归档；仍有组织在用的套餐不能直接删除。
- **组织当前权益**：同一页输入组织账号 ID，可查看它当前套用的套餐、各功能本月已用与上限、到期时间；需要时可手工指定套餐与到期时间。
- **取哪份套餐**：优先用给组织手工指定的套餐（已过期或停用则忽略）；没有时按该组织类型取价格最低的启用套餐；一个都没有则不限额度。
- **额度在哪起作用**：配额目前作为独立能力开放（套餐目录、组织权益、扣减校验），尚未内置到各业务写入口；需要约束某个功能时，由平台按同一 featureCode 调用扣减校验，超出会返回「额度已用完」。普通用户看不到这个后台页面。`,
      },
      {
        code: 'as-mechanisms',
        title:
          '平台机制（Webhook / 导入导出 / 报表 / 分享 / 身份源 / 消息同步）',
        summary:
          '「管理设置 → 平台机制」六个页签：事件订阅、批量导入导出、报表目录与规则、公开分享与 OIDC、飞书/企微同步。',
        routePath: '/developer/mechanisms',
        keywords: [
          '平台机制',
          'Webhook',
          'Outbox',
          '事件订阅',
          '签名密钥',
          '导入',
          '导出',
          'CSV',
          '报表目录',
          '规则引擎',
          '公开分享',
          'OIDC',
          '身份源',
          '单点登录',
          'SSO',
          '飞书',
          '企业微信',
          '通讯录同步',
          '考勤同步',
          '消息推送',
        ],
        content: `「管理设置 → 平台机制」把跨模块的通用能力收在一页，顶部六个页签：

- **概览**：Webhook 订阅数、Outbox 待投递与失败数、导入/导出任务、报表、规则、分享、身份源计数。
- **Webhook**：订阅业务事件（任务创建、订单支付、库存偏低、应收逾期等），填接收地址与可选的**签名密钥**（用于请求头签名校验，只在服务端保存、页面只显示掩码，编辑时留空表示不改）。每个订阅可查看投递记录与重发，投递状态分成功/失败/待投递。
- **导入导出**：导入用 CSV——第一行是表头，把「目标字段」映射到你的表头列，可**先试运行**看多少行可导入、多少行有问题，再正式写入，映射方案可保存复用；导出按模块生成 CSV / JSON，按当前组织可见数据生成，完成后在下方下载。
- **报表与规则**：报表目录决定 BI 报表墙展示哪些报表、是否进菜单、按哪个套餐开放（填套餐编码即限制）；规则引擎在指定事件上配条件与动作，可用「测试」页签粘贴一段事件上下文 JSON 试跑，看每个条件是否通过。
- **分享与身份源**：公开分享把报表、项目、看板、文档以只读链接发出去；**身份源 OIDC** 填 Issuer、Client ID / Secret、Scopes，可选「自动开户」与默认角色，首次登录即建账号，保存前可用「测试发现」验证 Issuer 元数据能否拉到。
- **消息同步**：填好飞书 / 企微应用凭据后，先建**绑定关系**（外部账号 ID ↔ 本系统职员/代理人），再同步通讯录（可勾「仅预演」先看差异不写库）、按日期区间同步考勤，或向绑定成员推送卡片消息。

这些能力大多面向组织管理员或平台管理员；普通用户能用的只有公开分享出来的只读链接。`,
      },
      {
        code: 'as-contracts',
        title: '签约管理',
        summary: '企业与服务商之间的服务合同：发起、确认、台账与状态跟踪。',
        routePath: '/contracts',
        keywords: ['签约', '合同', '承办', '企业', '服务商'],
        content: `「管理设置 → 签约管理」是企业与服务商之间的正式合作凭证：

- 企业侧发起签约（选择服务商、服务内容、金额与条款），服务商侧确认后生效。
- 签约概览列出全部在约/历史合同；业务服务板块的承接、OA 的关联审批都以此为凭。
- 平台管理员在后台有独立的「签约监管」视图做合规抽查。`,
      },
      {
        code: 'as-invite',
        title: '我的邀请',
        summary: '每人一把专属邀请码与注册链接，可查看邀请关系与成功邀请人数。',
        routePath: '/invite',
        keywords: ['邀请', '推荐码', '注册链接', '邀请奖励'],
        content: `「管理设置 → 我的邀请」：每位用户都有一把专属邀请码。把你的注册链接发给好友，对方注册时填写（非必填）即建立邀请关系。页面展示你的邀请码与链接、自己是被谁邀请注册的，以及已成功邀请的人数。`,
      },
    ],
  },
  {
    code: 'integration',
    title: '模型服务与 MCP',
    intro:
      'API Key、模型广场、模型设置，以及「API-MCP-Skill」里的 Skill 下载、MCP Server 与开放接口文档。',
    topics: [
      {
        code: 'in-keys',
        title: 'API Key 与 API 文档',
        summary:
          '生成 ek_ Key 调 /api/v1 开放接口；可复制明文、按 Key 设积分额度；接口清单由契约派生，与 MCP 目录同源。',
        routePath: '/developer/keys',
        keywords: [
          'API',
          'Key',
          '开放接口',
          '复制',
          '积分额度',
          'api v1',
          '文档',
          'OpenAPI',
        ],
        content: `**API Key 管理**（/developer/keys）：生成 / 复制 / 重置 / 吊销本站 ek_ Key，机器通道调用 /api/v1 开放接口（多维表格读写、RPA 认领执行等）与模型广场都用它。明文以密文保存，仅本人可随时「复制 API Key」，他人不可见；每把 Key 可单独设「积分额度」（对外调用累计消耗上限，超出即拒，也可设为不限额度）。AIPDD sk- Key 的绑定也在同页。

**API 文档**（/developer/api-mcp-skill?view=api）：本系统实际对外提供的接口清单，由契约层派生，与 MCP 服务端 list_operations、OpenAPI 文档同源，看到的即调得到的。`,
      },
      {
        code: 'in-skill',
        title: '下载平台生成的 Skill',
        summary:
          '平台管理员按业务域生成的技能包清单，点「下载」即可拿走 zip，放进支持 Skill 的 AI 客户端直接用。',
        routePath: '/developer/api-mcp-skill?view=skill',
        keywords: ['Skill', '技能包', '下载', 'zip', 'API-MCP-Skill'],
        content: `「模型服务 → API-MCP-Skill → Skill」列出平台管理员生成的技能包：

1. 每行给出技能名称、说明、业务域、覆盖动作数、生成模型与更新时间。
2. 点「下载」直接拿走 zip，包里是调用本站开放接口的说明与示例，不含任何真实 Key。
3. 真实凭证请到「API Key 管理」生成 ek_ Key，再按技能包说明填进客户端。

列表由平台后台生成动作维护：管理员重新生成同名技能时覆盖旧包，页面刷新即见最新版本。`,
      },
      {
        code: 'in-mcp',
        title: '用 MCP 连接外部 AI 客户端',
        summary:
          'Codex / Claude Desktop / Cursor 用同一把 API Key 连入，Agent 读记忆、按授权执行本站动作。',
        routePath: '/developer/api-mcp-skill?view=mcp',
        keywords: ['MCP', 'Codex', 'Claude', 'Cursor', 'Workbuddy', '客户端'],
        content: `「模型服务 → API-MCP-Skill → MCP Server」把本系统变成一个 AI 客户端可操作的工具集：

1. 在「API Key 管理」生成 ek_ Key。
2. 按页面配置样例把 MCP Server 加进 Codex、Claude Desktop、Cursor 或自研脚本（Workbuddy 亦同）。
3. 连上后客户端能列出全部授权动作（与 API 文档同源），用户只给指令，服务端先分析本账号的智能体记忆再执行。

写动作默认不放行：到「Agent → 授权闸」按域勾选允许的动作（如允许 AI 新建分发内容）；帮助中心的知识库（Help_chapters / Help_topic / Help_search 三个只读动作）默认开放，直接问你的 AI 客户端「这个系统怎么用」即可获得官方答案。

**本地 Chrome 控制也走这条通道**：连上后可以先列在线设备（chrome_list_devices）、在指定设备上发起互动任务（chrome_start_session）、查进展 / 暂停 / 继续 / 停止 / 重试单步；也可以直接调度**浏览器代理**（browser_agent_start / browser_agent_status / browser_agent_result / browser_agent_stop / browser_extract），并列出或运行你沉淀的技能（browser_skill_list / browser_skill_run）。这些是写动作，同样默认不放行，需在授权闸勾选**「发起浏览器自动操作」**这一域。给的目标会被下发给你的浏览器执行，**只能落到在线的设备**（绿灯）；设备离线、或有多台在线设备却未指定设备号时，工具返回明确原因，不返回空结果。安全边界见「本地 Chrome 插件（浏览器代理）」一章，工具与绿灯门槛见「插件自带的默认 MCP」一题。

清单随契约自动扩张：新增的业务模块（ERP 进销存、SEO 工作台、AI 获客、企微 SCRM、项目任务、HRM 等）只要进了契约就自动出现在 list_operations 与「MCP Server」页的业务能力总览里，不用改 MCP 代码。审批结论、资金收付、库存流水这类会直接改动账面的动作（如 ERP 的库存申请 / 采购订单 / 入库单 / 费用报销审批、核销收款、核销付款、出入库流水）属于永久排除项：机器通道能看见、能读，但永远不会无人值守执行，必须由本人在界面上确认。`,
      },
      {
        code: 'in-model-plaza',
        title: '模型广场',
        summary:
          '平台统一上架的模型目录：双价展示、在线试用、调用示例、按量计费，以及时长卡优先扣额的口径；媒体类接口区分同步 200 与异步 202。',
        routePath: '/model-plaza',
        keywords: [
          '模型广场',
          '模型目录',
          '调用示例',
          '按量计费',
          'OpenAI 兼容',
          '速率限制',
          'v1',
          'Model ID',
          '日卡',
          '异步',
          '轮询',
          'Location',
          'Retry-After',
          'X-Task-ID',
        ],
        content: `「模型服务 → 模型广场」只展示平台统一凭据上架的模型，价格口径单一：

- **模型目录**：按渠道 / 厂商 / 计价类型 / 能力筛选；每个模型给出人民币上游价与积分售价（按 Token、张、秒或次），并显示你近 7 天的调用与消费。
- **Model ID**：卡片上模型标识右侧的复制图标可一键复制 Model ID；「调用方式」抽屉里 Model ID 与 Base URL 都能单独复制，接入外部客户端时直接填这两个值。
- **调用方式**：点卡片打开抽屉，按模型支持的能力切换端点，复制 cURL、Python、TypeScript、JavaScript 示例；同一抽屉里能看到支持的参数、速率限制与计费说明。
- **在线试用**：支持对话的模型可直接在页面里试跑。扣费顺序是先用时长卡、再用积分：命中该模型且卡仍有额度时优先扣卡，卡全额覆盖时不产生积分流水；卡不够扣时才把差额按目录价折成积分扣掉。
- **余额为 0 也能调用**：只要该模型还有可用时长卡，试用与对外 API 都不会被拒；既无卡又欠费时才会被拒绝，此时到「积分中心 → 兑换订单」兑换或购买日卡即可恢复。
- **接入方式**：在「API Key 管理」签发 ek_ Key，把 baseURL 指向模型广场给出的地址即可，完全兼容 OpenAI SDK。AIPDD 官方的 OpenAI 兼容 Base URL 是 https://api.aipdd.work/v1（官方文档 https://app.aipdd.work/docs/）。
- **同步与异步结果**：媒体类接口（图片、视频、语音合成、录音转写）提交后，HTTP 200 表示已同步返回结果，可直接读取结果字段；HTTP 202 表示已受理为异步任务，响应体带任务 id，响应头 Location 给出查询地址、Retry-After 给出建议重试秒数，按该地址轮询到终态再取产物。所有响应头带 X-Request-ID（单次请求追踪）与 X-Task-ID（调用记录 ID，可用于调用日志核对）。
- **各能力的查询地址**：图片生成 POST /v1/images/generations，异步按 Location 或 GET /v1/images/generations/{id} 查询，取消 POST /v1/images/generations/{id}/cancel；图片编辑 POST /v1/images/edits，查询 GET /v1/images/edits/{id}，取消 POST /v1/images/edits/{id}/cancel；视频 POST /v1/videos，查询 GET /v1/videos/{id}，列表 GET /v1/videos，取消 DELETE /v1/videos/{id}；语音合成同步 POST /v1/audio/speech，异步任务 POST /v1/audio/speech/jobs（必带 Idempotency-Key），查询 GET /v1/audio/speech/jobs/{id}；录音转写 POST /v1/audio/transcriptions 同步返回 text，funasr-c 异步返回 HTTP 202 {id, status:"queued"}，再查询 GET /v1/audio/transcriptions/{id}（状态 queued / running / checking / succeeded / failed / expired）。
- **图片生成的两种响应**：同步 200 返回 {model, created, data:[{url, size, asset_id, expires_at}]}；异步 202 返回 {id:"img_...", model, status: SUBMITTING|QUEUED|IN_PROGRESS|SUCCEEDED|FAILED|UNKNOWN, data:[{url?, asset_id?}], created, billing_unit, actual_quantity}。图片编辑 POST /v1/images/edits 支持 JSON（image / images URL）或 multipart 单张二进制 image。
- **语音合成参数**：input 为 1～100 个 Unicode 字符，voice 必填，response_format 当前固定为 wav（单声道 24 kHz PCM16）；成功响应是 audio/wav 二进制音频流，不是 JSON。
- **视频参数**：时长用官方字段 seconds（duration 是别名，两者只传其一）；可传顶层 resolution、ratio、size；Seedance 系列也可用 metadata.resolution / metadata.ratio / metadata.content；首帧用 input_reference 或 image，参考图数组用 images，Kling 系列用 first_frame / last_frame。创建响应是视频对象（id、object:"video"、model、status：queued / in_progress / completed / failed、created_at、completed_at、expires_at、progress、seconds、size、error、url，以及可选的 usage、last_frame_url、draft、upgrade_expires_at）；轮询到 status 为 completed 后再读 url。下载成片时不要携带 Authorization。
- **类型化决策（SystemOne）**：POST /v1/systemone，请求体为 {model, state, questions}，响应为 {model, answers, usage:{input_tokens, output_tokens}}。
- **模型清单**：GET /v1/models 返回 {object:"list", data:[{id, object, created, owned_by}]}；本站网关在上游字段之外补充 display_name、quota_type、billing_unit、discount_rate、endpoints、aipdd 元数据。
- **官方端点与 OEM 扩展**：/v1/3d/generations 与 /v1/media/tasks 是本站 OEM 自定义扩展端点，官方 AIPDD 文档未定义；/v1/responses 与 /v1/messages 是本站网关适配层（分别对接 Responses 与 Anthropic Messages 协议，内部翻译成 /chat/completions）。官方文档里的 /v1/media/{平台}/… 是新媒体接口，与 /v1/media/tasks 不是同一个端点。
- **本地 Chrome 互动任务用哪套模型**：RPA「本地 Chrome」的云端决策走「模型服务 → 模型设置」配置的默认文本模型（平台统一凭据上架的那批），每次决策按同一套口径（先时长卡、再积分）计费；**插件本身不携带任何模型凭据**，只在本地执行动作。`,
      },
      {
        code: 'in-external-clients',
        title: '在 Qoder / Codex 里配置 API Key',
        summary:
          '把本站模型广场接到 Qoder、Codex、Cursor 等外部客户端：Base URL + Model ID + API Key 三项配好后即可调用。',
        routePath: '/model-plaza',
        keywords: [
          'Qoder',
          'Codex',
          '外部客户端',
          'Base URL',
          'Model ID',
          'API Key',
          'responses',
          'chat/completions',
          'OpenAI 兼容',
        ],
        content: `外部客户端只需要三个值，都能在「模型服务 → 模型广场」拿到：

1. **Base URL**：模型广场「接入方式」或调用方式抽屉里的地址（形如 https://你的站点域名/v1；AIPDD 官方 OpenAI 兼容地址是 https://api.aipdd.work/v1，官方文档 https://app.aipdd.work/docs/），完全兼容 OpenAI SDK，直接填进客户端的 base_url / baseURL 配置项。
2. **API Key**：到「模型服务 → API Key 管理」生成 ek_ 开头的 Key，明文只在创建时展示一次，之后随时可在本人页面点「复制 API Key」。Key 上可单独设「积分额度」，超限即拒。
3. **Model ID**：卡片或调用方式抽屉里复制的模型标识，就是客户端请求里的 model 参数。

支持的调用路径：对话走 **/chat/completions**，向量走 **/embeddings**，类型化决策走 **/systemone**，图片（**/images/generations**、**/images/edits**）、视频（**/videos**）、语音（**/audio/speech**、**/audio/transcriptions**）按模型登记的端点走；同时提供 **/v1/responses** 与 **/v1/messages** 适配层，Codex 一类只认 Responses 协议、Anthropic 一类只认 Messages 协议的客户端可直接把 Base URL 指过来，请求与响应由网关翻译成对话端点，计费与时长卡口径完全一致。

**异步结果怎么拿**：媒体类接口提交后，HTTP 200 表示同步返回结果；HTTP 202 表示任务已受理，响应体带任务 id，响应头 Location 是查询地址、Retry-After 是建议重试秒数。按 Location 轮询到终态再取产物，例如图片 GET /v1/images/generations/{id}、图片编辑 GET /v1/images/edits/{id}、视频 GET /v1/videos/{id}、语音任务 GET /v1/audio/speech/jobs/{id}、异步转写 GET /v1/audio/transcriptions/{id}；取消图片任务 POST /v1/images/generations/{id}/cancel 与 POST /v1/images/edits/{id}/cancel，视频列表 GET /v1/videos、取消排队中的视频 DELETE /v1/videos/{id}。响应头 X-Request-ID 与 X-Task-ID 可用于追踪与核对调用记录。

计费提醒：外部调用与站内试用同一套扣费顺序（先扣命中模型的时长卡，再扣积分），Key 上的「积分额度」只统计积分消费，卡扣掉的部分不占额度。凭证只填自己的 Key，不要把 Key 写进代码仓库、截图或日志。`,
      },
      {
        code: 'in-card-codes',
        title: '日卡与兑换订单',
        summary:
          '兑换码可兑积分也可兑时长卡；日卡 / 30 天卡一张只绑一个模型，扣额顺序先卡后积分，进度在「兑换订单」页签统一看。',
        routePath: '/points',
        keywords: [
          '日卡',
          '30 天卡',
          '时长卡',
          '兑换码',
          '兑换订单',
          '额度',
          '有效期',
          '进度',
          '消耗',
        ],
        content: `时长卡是按「量」预付费的模型额度包，常见形态是日卡（1 天）与 30 天卡。

1. **一张卡只绑一个模型**：卡的额度单位跟随模型的计费单位（tokens、张或秒），卡之间不能互转，也不能折回积分。
2. **有效期从激活那一刻起算**：1 天卡等于激活时刻起 24 小时，精确到秒，不按自然日结算；到期未用完的额度不结转。
3. **三种获得方式**：兑换码兑换、积分中心「兑换订单」用积分直接兑换、微信支付购买。平台管理员在「平台管理 → 积分与计费 → 时长卡规格」先配好规格，兑换码只引用规格编码。
4. **兑换码只有一个输入框**：在「积分中心 → 兑换码」输入码值点「兑换」即可，是兑积分还是兑卡由平台在码上设定，系统自动识别并给出对应结果提示。
5. **扣额顺序**：调用命中该模型且卡还有额度时先扣卡；卡不够扣时能扣多少扣多少，差额转积分。卡全额覆盖的调用不产生积分流水。
6. **视频卡按规格倍率扣量**：本次扣的秒数 = 实际秒数 × 命中档位的倍率；未配置倍率或没命中档位时一律按 1 倍计，明细里会标注命中来源。图片卡无论分辨率，1 张恒扣 1 额度。
7. **进度在哪看**：「积分中心 → 兑换订单」把三类订单同列，每行有额度进度条、已用 / 总量、剩余量、剩余时长与状态；点「明细」查看这张卡的逐次扣量记录。
8. **欠费也能用**：账户欠费或余额为 0 时，仍有生效时长卡就可以继续调用对应模型，卡扣满后仍要充值才能恢复其他消费。

平台管理员可在后台撤销某张卡：已消耗部分不退，未用额度默认不补偿，勾选补偿时按剩余比例折积分入账（需管理员密码确认）；兑换记录本身永久保留，订单行显示「已撤销」。`,
      },
      {
        code: 'in-models',
        title: '模型设置',
        summary:
          'Agent 与内容创作共用的模型配置：内置渠道、OpenAI 兼容网关与默认模型。',
        routePath: '/model-settings',
        keywords: ['模型', '大模型', '网关', '默认模型', 'AI'],
        content: `「模型服务 → 模型设置」统一管理处全站 AI 能力用的模型：

- **AIPDD 渠道**：直接使用「API Key 管理」里绑定的 AIPDD sk- Key，Base URL 固定为官方地址 https://api.aipdd.work/v1（官方文档 https://app.aipdd.work/docs/），开箱即用。
- **自定义渠道**：接入其他 OpenAI 兼容网关与火山 AI MediaKit。
- **默认值**：为文本、视觉理解、图片、视频、语音、音乐、向量嵌入、3D 模型每种类型选定默认模型，Agent 与内容创作工具都会遵循；其中「3D 模型」走本站 OEM 自定义扩展端点 /v1/3d/generations，官方 AIPDD 文档未定义该端点。`,
      },
    ],
  },
  {
    code: 'hardware',
    title: '智能硬件',
    intro:
      '「工作台 → 智能硬件」一个菜单、四个页签：硬件广场与开发包、接入设备与心跳、按型号的专属 MCP 工具（Agent 控制）与 API（程序控制）。',
    topics: [
      {
        code: 'hw-overview',
        title: '硬件广场与开发包',
        summary:
          '按型号浏览硬件、下载开发包（SDK / 固件，附 SHA-256 校验），进型号详情看该型号的默认 API / MCP 工具。',
        routePath: '/hardware',
        keywords: [
          '智能硬件',
          '硬件广场',
          '型号',
          '开发包',
          '开发板',
          'ESP32',
          'Jetson',
          '树莓派',
          '固件',
          'SDK',
          'SHA-256',
        ],
        content: `「智能硬件 → 硬件广场」页签是硬件与开发包的目录（位于工作台下的「智能硬件」菜单）：

1. **型号目录**：卡片按推荐与排序展示，每个型号给出厂商、芯片、分类与规格；点上架开关后用户侧可见。
2. **开发包**：每个型号下按版本列出开发包，分稳定 / 预览通道；二进制直传本站对象存储，下载量计数，页面给出文件名、大小与 SHA-256，下载后可自行校验。
3. **型号详情**：点进某个型号可看它的规格与开发包列表，以及该型号可用的默认 API / MCP 工具清单。
4. **SDK 与示例**：仓库根目录 hardware-devkit/ 提供可直接编译运行的 ESP32 ESP-IDF 组件、Jetson / 树莓派 Python 包（纯标准库）、两个可跑示例，以及一个零依赖的 Node 模拟设备与逐字段协议文档；没有真机也能用模拟器跑通完整闭环。

平台管理员在后台「智能硬件 → 硬件型号 / 开发包」维护型号与版本。`,
      },
      {
        code: 'hw-device',
        title: '接入设备与心跳',
        summary:
          '选型号接入设备生成 hw_ 设备令牌，设备填好地址与令牌后心跳上线；在线 / 离线 / 从未上报与事件流水。',
        routePath: '/hardware/devices',
        keywords: [
          '添加硬件',
          '接入设备',
          '设备令牌',
          'hw_',
          '心跳',
          '在线',
          '离线',
          '在线状态',
          '事件流水',
        ],
        content: `「智能硬件 → 添加硬件」页签把手上设备接进平台：

1. **接入**：选择型号、起个名字，点保存后生成 hw_ 开头的设备令牌——**明文只在生成那一刻显示一次**，平台上只存它的 SHA-256，丢了可随时重置（旧令牌立即失效）。
2. **烧写 / 运行**：把令牌与服务地址填进开发包里的 SDK 或预编译固件（ESP32 烧录、Jetson / 树莓派直接跑示例），设备即开始定时上报心跳。
3. **在线状态**：列表按三类展示——从未上报（NEVER）、在线（ONLINE）、离线（OFFLINE，超过 180 秒没有心跳自动转离线）；能看到最近一次上报时间、IP 与固件版本。
4. **排障**：按设备查看心跳 / 指令 / 回执的事件流水，定位设备是否收到指令、有没有回执、耗时多久。
5. **停用 / 删除**：设备可停用（保留记录但拒绝调用）或删除；停用后设备通道会明确拒绝它的心跳。

> 设备通道（/api/public/hardware/**）只认设备令牌、免登录，且**不受功能开关拦截**：管理员关掉「智能硬件」板块也不会掐断已接入设备的心跳。`,
      },
      {
        code: 'hw-tools',
        title: '专属 MCP 工具与 API',
        summary:
          '独立的硬件 MCP 服务端与 ek_ Key 机器通道；工具名 hw__型号__工具，写工具受「授权 / 无人值守 / dryRun」三层闸约束。',
        routePath: '/hardware/mcp',
        keywords: [
          '硬件 MCP',
          'hw__',
          '硬件工具',
          '工具授权',
          '试调',
          '可自动执行',
          'API',
          'api/v1/hardware',
          'ek_',
        ],
        content: `每个硬件型号都能带一批**专属**的工具，供 Agent（MCP）或程序（API）调用：

- **硬件MCP 页签**（/hardware?tab=mcp）：独立服务端 aiworkin-hardware-mcp，端点是 /api/v1/hardware/mcp，与平台 MCP 完全分开——工具只来自硬件工具表，命名 hw__型号编码__工具编码，用「开发者 → API Key」里的 ek_ Key 鉴权。
- **硬件API 页签**（/hardware?tab=api）：同一批工具走 /api/v1/hardware/** 机器通道，用 curl 即可列出并调用；参数与响应以页面给出的 JSON 示例为准。

**写工具的三层授权闸**（与平台 MCP 同一套口径）：

1. **未授权只出草案**：写动作默认不执行，先在本页勾选「可自动执行」才放行。
2. **无人值守只出草案**：来自定时任务等无人值守场景的写动作默认不执行，需在该任务上显式允许。
3. **dryRun 只出草案**：调用方显式声明 dryRun 时只回草案，不真正下发。

**试调**：本人的「试调」不受第 1 层限制（未授权也能先验证工具好不好用），仍会留一条执行流水。

**自建工具**：你可以按型号新建自己的工具（仅本人可见可用，首版不上架市场）；工具分「设备直连（HTTP）」与「指令下发（DEVICE）」两种通道——前者由平台代调设备上报的 HTTP 地址，后者把指令下发到设备、设备拉取后回执，同步等回执、超时明确留痕。

平台管理员在后台「智能硬件 → 默认工具」按型号维护平台级默认工具，改完用户侧即时可见。`,
      },
    ],
  },
  {
    code: 'platform-admin',
    title: '平台管理后台',
    intro: '仅平台管理员可见：用户与企业监管、服务商审核、签约监管与系统设置。',
    topics: [
      {
        code: 'pa-overview',
        title: '后台功能地图',
        summary:
          '切到平台管理员身份后侧栏变为监管菜单（用户、服务商、签约、财税、活码、社区、积分、系统设置），平台数据总览在首页驾驶舱。',
        routePath: '/admin',
        keywords: ['平台管理', '后台', '管理员', '审核', '监管'],
        content: `具备平台管理员身份后，在右上角切换到「平台管理员」，侧栏变为监管菜单：

- **驾驶舱（首页）**：平台运行指标一屏——注册 / 企业 / 服务商 / 签约 / 各业务单据与税额，另含待办审核与服务商服务类型分布；侧栏不再单独保留「总览」板块。
- **注册用户 / 企业用户**：账号检索、封禁与解封。
- **服务商备案 / 服务商管理 / 能力开通**：审核备案材料、管理在约服务商、开关服务领域。
- **签约监管 / 供销网络监管 / 灵活用工 / 财税管理**：业务合规抽查；财税管理统一配置企享云 Key 与税号匹配。
- **GEO 管理设置 / 活码监管 / 创意社区 / 积分与充值**：各线平台级参数。
- **系统设置**：文件存储（OSS）、AIPDD 平台 Key（基础数据）、平台级参数、站点设置（站点名 / Logo / 菜单显隐）与首页设置（可选「本站动态生成首页」或「自定义html官网」并上传 zip 包，保存即全站生效；自定义官网模式下可下载样例 zip 包参考结构）；首页设置里的官网落地页文案 / 图片 / 板块显隐（含「留线索（CRM 线索收集）」板块）只在「本站动态生成首页」模式生效，选择「自定义html官网」后访客访问 / 会在服务端直接重定向打开上传的官网页面（不会先闪现内置官网）。内置首页的「留线索」板块要通过 CRM 收集线索，必须先在「模型服务 → API Key 管理」生成 ek_ API Key 并在「首页设置 → 留线索」里保存（Key 加密存储、只回显脱敏值；未配置时前台会提示先配置且无法提交）。样例 zip 包内含「加入共创调研」客户留资表单，同样提交到标准 CRM 机器通道接口 POST /api/v1/crm/leads（请求头带 x-api-key 或 Authorization: Bearer ek_...），线索进入该 Key 所属账号自己的 CRM（来源「官网留资」）；接口清单见「模型服务 → API-MCP-Skill → API」。

管理员侧栏刻意不含「管理设置」个人账户菜单与账户级 Key/模型自助页——要用那些请切回企业/个人身份。`,
      },
      {
        code: 'pa-aliyun-deploy',
        title: '在阿里云部署本系统',
        summary:
          '平台管理员使用 ECS、RDS、OSS 与域名证书部署本系统，并完成环境变量、迁移和上线检查。',
        routePath: '/admin/settings',
        keywords: [
          '阿里云',
          '部署',
          'ECS',
          'RDS',
          'OSS',
          '域名',
          '证书',
          '上线',
        ],
        content: `建议使用阿里云 ECS + RDS MySQL + OSS 的组合部署本系统：

1. **准备资源**：创建与业务地域一致的 ECS，配置安全组只开放 80/443；创建 RDS MySQL 数据库与独立账号，创建 OSS Bucket 用于文件和图片。
2. **准备运行环境**：在 ECS 安装 Node.js 24、pnpm，并从受控代码仓库获取版本。生产环境不要把数据库密码、JWT 密钥、OSS 密钥提交到仓库。
3. **配置数据库**：设置 DATABASE_URL 指向 RDS，先执行 Prisma 迁移，再启动后端。迁移前备份 RDS，并确认账号具备建表和索引权限。
4. **配置对象存储**：在平台管理员的系统设置中填写 OSS 地域、Bucket、AccessKey 和 Secret；AccessKey 建议使用 RAM 最小权限账号，禁止使用主账号长期密钥。
5. **配置站点与反向代理**：绑定客户自有域名，申请阿里云 SSL 证书，反向代理到前端和后端服务；生产环境只通过 HTTPS 对外提供登录、API 和回调地址。
6. **上线检查**：验证登录、数据库读写、文件上传删除、API 鉴权、后台菜单、定时任务和错误日志；再开放业务用户访问。

不要把 RDS 直接暴露到公网；ECS 到 RDS 使用内网连接。发布新版本时先备份数据库，再执行迁移、健康检查和回滚预案。`,
      },
      {
        code: 'pa-aliyun-ai-ops',
        title: '用阿里云 AI 助手部署与运维',
        summary:
          '使用阿里云 AI 助手生成部署检查、日志分析和运维操作建议，但所有变更仍需管理员确认。',
        routePath: '/admin/settings',
        keywords: [
          '阿里云 AI 助手',
          'AI 助手',
          '运维',
          '日志',
          '监控',
          '告警',
          'RAM',
          '回滚',
        ],
        content: `阿里云 AI 助手适合做部署准备、故障定位和运维建议，不应替代平台管理员的变更审批：

- **部署前**：把应用版本、Node/pnpm 版本、RDS/OSS 地域、域名、端口和资源规格整理成清单，让 AI 助手生成 ECS 初始化、环境变量检查和上线步骤。不要把数据库密码、AccessKey、Secret、JWT_SECRET 或用户数据粘贴给 AI。
- **部署执行**：AI 助手可以生成命令和配置草稿；管理员逐条检查目标 ECS、数据库、Bucket、端口和文件路径后再执行。涉及删除、迁移、开放公网、重启服务的命令必须人工确认。
- **运行监控**：接入云监控 CPU、内存、磁盘、负载、RDS 连接数、慢查询、OSS 错误率和应用健康检查；让 AI 助手根据脱敏后的日志归纳异常时间、影响范围和候选原因。
- **故障处理**：先保留日志和当前配置，再让 AI 助手给出只读诊断步骤。确认原因后再执行扩容、切换、回滚或限流；每次操作记录时间、操作者、命令、结果和回滚方式。
- **权限与密钥**：使用 RAM 子账号和最小权限策略，生产密钥放在阿里云密钥管理或受控环境变量中，定期轮换；AI 对话中只使用变量名和脱敏值。
- **发布与回滚**：采用可追溯版本和数据库备份，发布后观察健康检查、错误率和关键业务链路；异常时按预案回滚应用，数据库迁移需使用可逆或经过验证的迁移方案。

AI 助手输出的是建议和命令草稿。平台管理员必须在自己的阿里云控制台和本系统后台核对资源、权限、成本与数据影响后执行。`,
      },
    ],
  },
  {
    code: 'faq',
    title: '常见问题',
    intro: '登录会话、菜单看不到、报错怎么办等高频问题速查。',
    topics: [
      {
        code: 'faq-session',
        title: '登录失效 / 会话被踢',
        summary:
          '会话默认 2 天，勾选 30 天自动登录可延长；改密或封禁会让旧令牌立即失效。',
        routePath: '',
        keywords: ['登录', '会话', '过期', '重新登录', '改密码'],
        content: `- 登录会话默认 2 天有效；登录时勾选「30 天内自动登录」可延长到 30 天。
- 修改密码后所有旧设备会话立即失效，需要重新登录，这是保护动作不是故障。
- 提示「账号已被封禁」时按页面附注的原因联系平台处理。
- 页面一直转圈或提示「无法确认当前身份」：刷新页面；仍不行请退出重新登录。`,
      },
      {
        code: 'faq-menu',
        title: '菜单里看不到某个功能',
        summary:
          '菜单按身份与开通状态过滤；站点级隐藏只收入口，直接访问链接仍可用。',
        routePath: '',
        keywords: ['菜单', '看不到', '消失', '权限', '隐藏'],
        content: `- **身份不对**：平台管理菜单只在「平台管理员」身份下出现；「管理设置」在管理员身份下反而不显示，切回企业/个人身份即可。
- **领域未开通**：业务服务只显示已开通的领域，先到对应板块申请或联系服务商完成签约开通。
- **站点级隐藏**：管理员在「站点设置 → 用户侧菜单显隐」可勾选隐藏前台侧栏的任意一条菜单（含首页入口与「AIPDD算力平台」外链），某分组内的菜单项全部隐藏后该分组自动消失；这类只是收菜单入口，已知链接访问不受影响。
- **个人主体限制**：自然人主体在财税/出海等板块只可浏览，办理按钮不出现。`,
      },
      {
        code: 'faq-error',
        title: '操作报错怎么办',
        summary:
          '先看弹窗里的中文原因；涉及上游服务的错误会注明通道，可重试或稍后再来。',
        routePath: '',
        keywords: ['报错', '失败', '错误', '重试', '上游'],
        content: `- 页面弹出的红色提示都是可行动的具体原因（如「平台不支持该内容类型」），按提示修正后重试。
- 标注来自上游服务（AIPDD / 企享云 / 阿里云 / Comfy Cloud）的错误，本站只做透传，通常是对方限流或参数不符，稍后重试或检查你的 Key/订阅。
- 反复失败时把页面路径与操作步骤反馈给平台管理员，后台可查全站接口日志。`,
      },
      {
        code: 'faq-ask-agent',
        title: '直接问 Agent 怎么用',
        summary:
          '本帮助中心同时是 MCP 知识库，站内 Agent 或任意 MCP 客户端都能检索官方用法。',
        routePath: '/agent',
        keywords: ['问Agent', '知识库', 'MCP', '怎么用', '帮助'],
        content: `这份帮助中心同时以 MCP 只读工具形式开放（查看帮助章节 / 查看帮助主题 / 搜索帮助中心三个动作）：

- 在「工作台 → Agent」里直接问「小红书怎么自动发布」「CRM 线索怎么转客户」，Agent 会检索本知识库按官方口径回答。
- 外部 AI 客户端（Codex / Claude Desktop / Cursor）连上本站 MCP Server 后同样可以检索。
- 回答里给出的页面路径（如 /marketing-tools）就是站内入口，照着点即可。

找不到想要的主题时，换个说法再搜（比如「发票」而不是「开票申请」），或到「常见问题」速查章碰运气。`,
      },
    ],
  },
];
