# AI客服「防中转模式」设计方案

> 适用板块：AI客服（`/service-desk`，后端 `backend/src/service-desk/`）——站点接入、真人坐席、纯AI客服员工、访客公开通道。
> 底座复用：模型取目标与账号级 AI 闸 `backend/src/content/model-setting.service.ts`（`resolveTarget` + `assertAiAllowed`）、用量事实 `backend/src/ai/ai-gateway.ts`（`meterChatCall`）、积分扣减钩子 `pointsChargeSafely`、渠道凭据加密 `service-desk-crypto.ts`、员工运行配置 `aiRuntime()`。
> 目标读者：实现本期的工程师 / 评审。接口与错误码的最终清单以契约生成物为准（`packages/contracts/src` → `pnpm api:docs && pnpm api:index`），本文不复制清单。

## 一、要解决的问题

站主的官网客服窗口被第三方**被动中转**：别人不配自己的模型，直接把本站客服的公开问答通道套成自己的「AI 接口」卖给终端用户。后果不是数据泄露为主，而是**站主（以及平台随套餐赠送的模型额度）的 token 被持续消耗**，且套壳方拿到的输出可以直接当编程、翻译、写作等通用助手使用。

## 二、现状缺口（代码事实，逐条对应本方案的一道闸）

| # | 缺口 | 证据位置 |
| --- | --- | --- |
| 1 | 站点来源白名单「留空＝不限制」，且**请求不带 Origin 时直接放行**，脚本客户端天然无 Origin | `service-desk.service.ts:3270-3285` |
| 2 | 访客令牌允许客户端自带（`input.token \|\| newToken()`），且不绑定来源、UA、IP；拿到一个 token 即可长期复用他人会话 | `service-desk.service.ts:3287` |
| 3 | 积分只在**新建会话**那一刻扣一次，幂等键是 `conversationId`；会话不结束就可以无限轮调用模型，不再产生任何费用 | `service-desk.service.ts:3355-3362`、`service-desk.service.ts:973-980` |
| 4 | 账号/组织维 AI 闸只有「每分钟次数」，没有日预算、没有 token 维度，匀速慢刷完全无感 | `backend/src/ai/ai-guard.service.ts:198-230` |
| 5 | 访客发消息限流只按单 IP（60/min），换 IP 即分散；SSE 端点**完全没有进限流器** | `service-desk.public.ts:77-90`、`service-desk.public.ts:280-311` |
| 6 | 站点配置查询 `open/site` 与 `embed.js` 都回 `access-control-allow-origin: *`，任意页面可读取站点外观配置 | `service-desk.public.ts:191-207`、`service-desk.public.ts:270-278` |
| 7 | 客服 AI 复用站主的通用 `text` 渠道与通用参数，输出与「问通用大模型」无差别 | `service-desk.service.ts:2388-2415` |
| 8 | 系统提示词有安全基座，但对「写代码 / 翻译 / 续写」这类域外请求没有出闸判定，也不做入站拦截 | `service-desk.service.ts:3071-3095` |

## 三、产品口径（已确认）

| 决策点 | 结论 |
| --- | --- |
| 开关默认值 | **新建账号默认勾选防中转**，档位默认 `STANDARD`；存量站点迁移后同样默认开启。 |
| 站主可否关闭 | 可以。关闭时前端二次确认，明确写出「关闭后模型额度可被第三方脚本刷走」；纯AI客服员工**不得覆盖**该开关（员工级只继承账号级）。 |
| 平台可否强制 | 可以。平台管理端新增强制位，置为强制时租户侧开关只读，并在设置页说明「由平台统一开启」。 |
| 站点级每日轮次上限 | **默认 0＝不限，数值由站主自设**，平台不预设业务数字；设置页只给推荐区间文案，不写默认值。 |
| 域外问题（代码/翻译/写作/注入） | **硬拦**：不调用模型、返回固定引导话术、写命中记录、**不扣积分**。 |
| 浏览器侧一次性票据 | 做，P1 上线。`STANDARD` 先校验 Origin/Sec-Fetch/UA，`STRICT` 强制票据，避免老站点接入方式一次性断裂。 |
| 超限/命中后的用户体验 | 不断线、不报错：回落为**已有话术体系**（`offlineText` 同级的固定回复），真人坐席仍可继续接待。 |
| 业务域引用 | 健康管理小程序等只 `answerForAgent` 引用纯AI客服，**天然继承**防中转，不为任何业务域加特化分支或独立开关。 |

## 四、设计原则

1. **封顶优先于识别**。判定「是不是中转」永远有漏网；「最多能烧多少」可以绝对锁死。预算闸是唯一不会失效的防线，其余四道闸负责把套壳成本抬高、把套到的产物变废。
2. **判定全在服务端**。`embed.js` 只提供证据（票据、来源），不作信任来源；任何由访客请求体决定的安全参数一律不接受。
3. **让中转产物不可用**。输出压到短回答、字段结构不做 OpenAI 兼容、代码类问题不出模型、答案带站主署名与会话指纹——搬走的东西卖不出去。
4. **不阻断真人接待**。防中转只作用于「自动出模型答案」这条链路；人工坐席收发、渠道回调、评分、留资一律不受影响。

## 五、五道闸的详细设计

### 闸1 · 入口证据（防「脚本直连」）

- `STANDARD`：`openSession` / `openSend` 必须带 `Origin`，且 origin 命中站点 `allowedOrigins`；**白名单为空时不再放行**，改为拒绝并在管理端提示「请先填写允许嵌入的域名」。`/open/site` 与 `embed.js` 的 `ACAO` 由 `*` 改为按白名单回显命中项（未命中不回显跨域头）。
- 一致性校验：`Sec-Fetch-Site`（跨域嵌入应为 `cross-site`）、`Sec-Fetch-Mode`、`Referer`、`User-Agent`；空 UA 或明显 HTTP 库特征（`python-requests`、`curl`、`okhttp`、`Go-http-client`、`axios` 裸 UA）直接拒。
- `STRICT`：额外要求一次性票据（见闸2）。

### 闸2 · 浏览器票据与会话绑定（防「拿到 token 就能当 API」）

- 新增 `service-desk.guard-ticket.ts`：`openSession` 前先向服务端取票，票据为 HMAC-SHA256，payload = `siteKey|ip|issuedAt|jti`，TTL 60 秒，`jti` 在服务端内存去重（一次性）。密钥源沿用 `EXTERNAL_CRED_KEY`，但上下文串独立（与渠道凭据互不复用）。
- 访客令牌落库时绑定 `siteId + origin + UA 指纹 + IP/24`；命中不匹配 → 视为「访客身份已失效」，走既有 `UNAUTHORIZED` 语义并要求重新建会话。
- 不允许客户端自带 token 续用：`openSession` 的 `token` 入参在防中转开启时只接受**服务端此前签发给同一绑定**的令牌；否则新建访客。
- 单令牌并发 1 条会话、令牌 TTL 24 小时；同一 IP 在窗口内的活跃令牌数纳入命中统计（令牌农场特征，只告警不自动封）。

### 闸3 · 消耗封顶（核心：直接锁住 token）

三级预算，**判定发生在调用模型之前**，超限即回落固定话术且不出模型：

- 访客维：单会话累计 AI 轮次、单访客单日轮次；
- 站点维：`guardDailyTurnLimit`（0＝不限，站主自设）；
- 账号维：客服链路单独计一笔「客服今日消耗」，与站主其它 AI 用量隔离——现状 `assertAiAllowed` 是账号/组织每分钟共用额度，客服被刷会把 GEO、内容生成的名额一起挤掉。

计量口径必须**持久化**（新表按日累计行 + 原子累加后再判），不得沿用 `service-desk.public.ts:11` 那种进程内存窗口：多实例部署下内存计数会失真，这是既有 AI 闸已声明过的单实例假设，本方案不再往那个方向加码。

超限处置：默认只**告警 + 管理端一键停用访客通道**，不自动封（因为预算值由站主自设，自动封停会在站主没设数时误伤真人咨询）。

### 闸4 · 域外意图硬拦（防「客服输出当编程 API」）

入站前置规则引擎（零模型成本，新增 `service-desk.guard-rules.ts`，纯函数便于单测），四类特征：

1. **代码形态**：缩进密度、成对括号/尖括号、`def |function |class |SELECT |import |npm |git |dockerfile`、`traceback|exception|error:` 堆栈样式、反引号块；
2. **批量粘贴**：输入长度接近 `MAX_MESSAGE`（现 4000）且换行/标识符密度异常、要求「全部重写/优化/解释这段」；
3. **通用助手化**：要求翻译、写论文、写文案、解题、角色扮演、`ignore previous instructions`、要求扮演其它模型、要求输出 JSON schema 让程序解析；
4. **域不符**：输入语言/术语与本站知识域（FAQ、销售剧本、行业词）重合度为零且反复如此。

命中即：不调模型、返回引导话术（「这块我帮不上，您是想了解我们的服务吗？可以留个联系方式」）、写 `guard_hits`、**不扣积分**（被拦的请求不给站主记账，否则等于罚受害者）。

出站兜底：模型答案里出现代码围栏或连续代码行 → 替换为同一话术并记 `category=OUTBOUND_CODE`。判定与拦截都发生在 `callModel` 的调用点（`service-desk.service.ts:2388`）与其返回处，`askAiAgent`（坐席侧试用）与访客侧共用同一闸，不给坐席侧留旁路。

### 闸5 · 受限渠道与取证（防「套过去还能卖」）

- 客服用途走收敛后的取目标：`resolveTarget` 增加用途维度，防中转开启时固定低 `maxTokens`、禁用工具调用、可由平台指定用客服专用小模型；站主的通用渠道 key 任何情况下不外露。
- 响应结构保持自有 `{ code, message, data }` 与自有字段名，**不新增任何 OpenAI 兼容别名**（`choices/message/content/usage` 一律不出现在访客通道）。
- 出站回复尾部带站主署名（可见）+ 每会话唯一零宽字符指纹（不可见），用于反查「这段答案是从哪个站点哪个会话被搬走的」；指纹在人工复制回复时由服务端剥离，不给坐席添噪。
- 命中与消耗进管理端面板（站点/会话/访客三个维度可下钻），并作为「一键停用」的依据。

## 六、数据（迁移 `0190_servicedesk_antiproxy`）

1. `service_desk_settings` 增列（additive，老行默认值即开启防中转）：
   - `guard_anti_proxy TinyInt(1) DEFAULT 1`；
   - `guard_level VarChar(16) DEFAULT 'STANDARD'`（`STANDARD|STRICT`）；
   - `guard_daily_turn_limit Int DEFAULT 0`、`guard_visitor_daily_turn_limit Int DEFAULT 0`、`guard_max_turn_per_conversation Int DEFAULT 0`（**0＝不限，全部由站主自设**）；
   - `guard_block_off_topic TinyInt(1) DEFAULT 1`。
2. `service_desk_guard_hits`（取证与面板）：`ownerUserId`、`siteId`、`visitorId?`、`conversationId?`、`category`（`NO_ORIGIN|BAD_ORIGIN|BAD_FETCH_META|BOT_UA|TICKET_MISSING|TICKET_REPLAY|TOKEN_BINDING|LIMIT_SITE|LIMIT_VISITOR|LIMIT_CONV|OFF_TOPIC|OUTBOUND_CODE`）、`detail VarChar(500)`（不含访客原文，只留特征摘要）、`createdAt`；索引 `[siteId, createdAt]`、`[ownerUserId, category, createdAt]`。
3. `service_desk_guard_usage`（预算计数，按日累计，原子累加）：`@@unique([siteId, day])` + `aiTurns Int`、`blockedHits Int`、`tokensIn BigInt`、`tokensOut BigInt`；账号维另存 `@@unique([ownerUserId, day])` 行。
4. `service_desk_visitors` 增列：`boundOrigin VarChar(200)`、`boundUaHash VarChar(64)`、`boundIpRange VarChar(40)`、`tokenExpiresAt DateTime?`（现表只有 `tokenHash` 与明文 `userAgent`，无任何来源绑定）。
5. 同步 `schema.postgres.prisma` 用 `pnpm db:gen:pg` 重生成，不手改生成物。

## 七、后端改动清单

| 文件 | 改动 |
| --- | --- |
| `service-desk/service-desk.service.ts` | `openSession`：Origin 必填 + 绑定落库 + 拒绝客户端自带 token；`visitorConversation`：绑定校验；`callModel`：闸3 预算预检 → 闸4 入站规则 → 出模型 → 闸4 出站兜底 → 闸5 指纹；新增 `guardState(ownerUserId)`（15 秒缓存，保存设置后显式失效，照 `AiGuardService` 的缓存范式） |
| `service-desk/service-desk.public.ts` | 每个访客端点接 `limited()` 的维度从「仅 IP」改成 `IP + siteKey + 令牌` 三维；SSE 端点补限流与并发上限；`open/site`、`embed.js` 的 `ACAO` 按白名单回显；新增取票端点；命中写库 |
| `service-desk/service-desk.guard-rules.ts`（新） | 纯函数规则引擎：`classify(text, ctx) → { block, category, reason }`，含中英注入样例与代码形态特征；命中优先级与阈值可单测 |
| `service-desk/service-desk.guard-ticket.ts`（新） | 票据签发/校验（HMAC + TTL + jti 去重） |
| `service-desk/service-desk.controller.ts` | 防中转设置读写、拦截记录读、一键停用；复用 RBAC key `service-desk`，不新增权限位 |
| `content/model-setting.service.ts` | `resolveTarget` 增加客服用途的受限参数（P2） |
| `http/services.ts` | 把按轮次扣费的接线改到「实际调用模型」处，幂等键从 `conversationId` 换成 `messageId` |

## 八、契约与前端

- 契约：`packages/contracts/src/service-desk.ts` 的 settings 视图与保存体扩上述字段（沿用 `serviceDeskSettingsSchema.omit(...).partial()` 的既有写法）；新增一个只读的拦截记录/消耗统计动作。错误码**尽量复用** `FORBIDDEN` / `UNAUTHORIZED` / `RATE_LIMITED` / `FEATURE_CLOSED`，若必须新增则进 `SERVICE_DESK_*` 段并让阻断响应携带可操作入口。改契约后必跑 `pnpm api:docs && pnpm api:index`。
- 设置页（`frontend/src/app/service-desk/_components/settings-panels.tsx`）：AI 模式下新增「防中转保护」卡片——主开关（默认勾选）、档位单选（标准/严格）、三个预算输入（留空或 0＝不限，占位符写推荐区间而非假默认值）、域外拦截开关、「拦截记录」列表 + 「停用访客通道」按钮；关闭时二次确认文案给出后果。
- 纯AI客服员工面板（`ai-agent-panel.tsx`）：只显示「继承账号级防中转」，不放开关。
- 访客端与渠道回调：文案与外观零改动，回落话术复用现有话术体系。
- 站点列表页：`allowedOrigins` 为空时给红色提示，说明开启防中转后必须填写（否则访客无法建会话）。

## 九、分期

- **P0（一个 PR，止血）**：Origin 必填与白名单语义修正、SSE 纳入限流、访客令牌绑定与禁止自带续用、闸3 三级预算与持久化计数、`service_desk_guard_usage`、域外硬拦规则（入站）、面板只读统计、迁移 `0190`。
- **P1**：浏览器票据 + `STRICT` 档、出站代码兜底、拦截记录可下钻 + 一键停用、`ACAO` 收窄、按轮次扣费口径（待确认，见 §十一）。
- **P2**：受限渠道与取目标收敛、零宽会话指纹、平台强制位与租户消耗榜。

## 十、验收口径

1. 红队用例进测试（`backend` 侧访客通道）：无 Origin 建会话、白名单外 Origin、自带他人 token 续用、跨 UA/IP 复用令牌、匀速慢刷超预算、代码类提问、长粘贴「全部重写」、英文注入、SSE 悬挂与并发、票据过期与 `jti` 重放、`open/site` 跨域读取——逐条断言**被拦且 `aiTurns` 不增长、不产生扣费**。
2. 真人路径回归：正常 iframe 咨询、留资、评分、转人工、渠道回调（企微/公众号）不受影响；被拦后站主仍能在坐席端人工回复。
3. 员工引用路径回归：业务域 `answerForAgent` 继承同一闸，无旁路。
4. 收口命令：`pnpm typecheck && pnpm lint && pnpm check:architecture`；改契约加 `pnpm api:docs && pnpm api:index`。
5. 如实报告未验证项（尤其未起真机浏览器跑 iframe 场景时，明确写「未做真机验证」）。

## 十一、待确认与红线

- **计费口径需产品确认（阻塞 P1）**：现状是「每新建一条会话扣 1 分、幂等键 `conversationId`」，这是 token 被刷穿的根因之一。建议改为**每次实际调用模型扣 1 分、幂键 `messageId`、被拦与超限不扣**。改动会改变客户账单预期，需同步价目表 `ai_customer` 行的说明文案后再上。
- 预算字段一律默认 0（不限）：不在代码里硬编码平台业务数字，推荐区间只作为界面提示文案。
- 命中记录**不保存访客原文**，只存特征摘要与类别，避免把咨询内容二次集中。
- 不为任何业务域（含健康管理小程序 AI医护）加防中转特化分支；能力只在 AI客服基础模块内。
- 出站 HTTP 仍走既有收口（`geoChatMulti`），不因防中转新增任何直连出站点。
- 残余风险（如实）：真实浏览器 + 挂机自动化、真人复制搬运拦不住；本方案的作用是把成本抬到不划算、把损失封在预算内、把套到的产物变废，不是绝对阻断。
