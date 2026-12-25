# API 广场与 AWBotDSH 接口能力设计方案（已实现）

> 目标一：Web 端新增「API 广场」，位置紧跟「模型广场」，平台管理员自行设定每个接口的调用费用，
> 按次**背靠背收费**（一次调用同时记上游成本与用户售价，同请求内完成扣分）。
> 目标二：AWBotDSH 客户端新增接口调用能力，用户可用这些接口，付费通道由**用户默认设置**决定：
> 走平台「积分」（经 API 广场），或走「AWcoin」（用用户自己的 AIPDD Key 直连上游）。
>
> 编写日期：2026-12-06。口径参考上游文档 `https://app.aipdd.work/docs/guides/media-mcp/` 及其 12 个新媒体接口页。
> 本文是设计稿，接口与错误码的事实源仍是 `packages/contracts/src/api-plaza.ts` 与
> `docs/dev-kit/api/api-plaza.md`（由 `pnpm api:docs && pnpm api:index` 派生）。

---

## 一、上游接口事实（决定广场形态的三条硬约束）

### 1.1 结构：严格 4 操作 × 3 平台矩阵

| 操作 | 小红书 | 抖音 | 微信公众号 |
| --- | --- | --- | --- |
| 搜索 | `POST /v1/media/xhs/search` | `POST /v1/media/dy/search` | `POST /v1/media/wx/search` |
| 详情 | `POST /v1/media/xhs/note` | `POST /v1/media/dy/post` | `POST /v1/media/wx/article` |
| 账号内容列表 | `POST /v1/media/xhs/user/notes` | `POST /v1/media/dy/user/posts` | `POST /v1/media/wx/account/articles` |
| 评论 | `POST /v1/media/xhs/comments` | `POST /v1/media/dy/comments` | `POST /v1/media/wx/comments` |

上游另有 MCP 入口 `https://api.aipdd.work/mcp/media`（Streamable HTTP，`Authorization: Bearer sk-...`），
工具名与接口一一对应（`xhs_search` / `dy_post` / `wx_comments` …），连接与列工具免费。

### 1.2 平台方言只有三处

| 维度 | 小红书 | 抖音 | 公众号 |
| --- | --- | --- | --- |
| 定位方式 | `note_id` 或 `url` 二选一 | `aweme_id` 或 `url` 二选一 | 仅 `url` |
| 账号 ID 字段 | `user_id` | `sec_user_id`（列表项内嵌套叫 `sec_uid`） | `username`（`gh_` 前缀） |
| 列表数据键 | `data.items` / `data.notes` | `data.items` / `data.aweme_list` | `data.items` / `data.articles` |
| 评论文本字段 | `content` | `text` | `content` |
| 评论范围 | 全量 | 全量 | **仅精选** |
| 搜索附加参数 | 无 | 无 | `type=article|account` |

结论：契约层可用 `{platform, operation, locator(id|url), cursor}` 一套抽象覆盖 12 个接口，
路由按矩阵生成，方言映射集中在一个适配表里，后续加平台（B站/快手）只增表行。

### 1.3 计费语义（背靠背必须照抄的口径）

- **按次**计费，每次成功查询算一次；**空结果算一次、游标续页每页再算一次**。
- 成功响应 `{ request_id, data, next_cursor? }`；有调用记录时另返回 `X-Task-ID`（= 上游 `task_id`）。
- `X-UniAPI-Accounting: pending` 表示**上游已预占资金、尚未最终结算**，不等于本次免费。
- `402` 额度不足 / `429` 限流 / `502` 查询失败但**可能已扣费** / `503` 无可用渠道；
  结果未知时正解是拿 `X-Task-ID` 调 `GET /v1/logs/{id}` 核对 `fee_state`（`pending|reserved|settled|released|unknown`），
  而不是直接重提（重提=再扣一次）。
- 上游实际价格是 **AWcoin / 次**，且分「实际价」与「目录参考价」两层；数值只在登录后的
  `GET /api/v1/customer/api-services`（`{id, name, platform, available, price_awcoin, reference_awcoin}`）返回，
  文档站与 `sk-` Key 都拿不到 → **上游成本价必须由平台管理员在后台录入**，再由调用日志回填真实 `fee` 校准。

---

## 二、产品定义

### 2.1 Web 端「API 广场」= 模型广场的按次接口版

复用模型广场已跑通的四件套（目录 / 管理员定价 / 用量流水 / 对外兼容网关），差别只有三点：

| 维度 | 模型广场（已有） | API 广场（本方案） |
| --- | --- | --- |
| 售卖单元 | 模型（token/张/秒） | **接口**（按次） |
| 价格来源 | 上游官方价 × 平台折扣 | **管理员自设售价** + 手填上游成本（无公开价目可取） |
| 对外契约 | OpenAI 兼容 `/v1/chat/completions` 等 | **与上游同路径** `/v1/media/*`，改 base + Key 即可平迁 |

背靠背收费的确切含义（本方案的实现口径）：

1. 同一次请求内完成「扣分 + 记上游成本」，不包月、不按套餐；
2. 上游扣我方（AWcoin/CNY），我方同口径扣用户（积分），单位与次数完全对齐（含空结果与续页）；
3. 上游结果不确定时进入**预占—结算—冲回**状态机，靠对账任务收敛（见 §6）。

### 2.2 AWBotDSH 的接口能力 = 同一套工具，两条付费通道

| 通道 | 目标地址 | 凭据 | 扣费 | 平台参与度 |
| --- | --- | --- | --- | --- |
| `points`（默认） | 本站 `{site}/v1/media/*` | 平台签发的 `ek_` Key | 扣**平台积分**（API 广场售价） | 全链路：鉴权、限流、计量、对账 |
| `awcoin` | `https://api.aipdd.work/v1/media/*` | 用户自己绑定的 `sk-` AIPDD Key | 扣**上游 AWcoin** | 零参与：平台不转发、不抽成、不落账 |

用户在客户端「设置 → 接口能力」里选默认通道；每个工具调用可临时用 `billing` 参数覆盖。
两条通道共用同一份请求/响应契约（这正是 §2.1 第 3 点的收益：**客户端代码零分支，只换 base 与凭据**）。

---

## 三、调用链路

```
【通道 A · 平台积分】
Web /model-plaza 旁的 /api-plaza 试用  ┐
AWBotDSH media_* 工具 (billing=points)  ├─▶ 本站 POST /v1/media/{platform}/{op}
用户自己的脚本（任意语言）              ┘     │  ek_/lk_ 鉴权（复用 api_keys + 日限额 + 积分额度）
                                             │  前置闸门：欠费/零余额拒；免费额度判定
                                             │  先扣积分（idempotencyKey = requestId）
                                             ▼
                                        api-plaza relay（统一 httpRequest 出站）
                                             │  平台 AIPDD Key：resolvePlatformToken()
                                             ▼
                                        上游 /v1/media/**  ──▶ 扣我方 AWcoin
                                             │
                                             ▼
                              api_usage_logs 一行：售价快照 + 成本快照 + settleState
                              pending/未知 → 对账任务查 GET /v1/logs/{taskId} 收敛

【通道 B · AWcoin 直连】
AWBotDSH media_* 工具 (billing=awcoin) ──▶ https://api.aipdd.work/v1/media/**
                                           凭据 = 本机 AIPDD_API_KEY（sk-）
                                           上游直接扣用户 AWcoin；平台无记录（属正常，不是漏账）
```

---

## 四、数据模型（新增 2 张表 + 复用既有底座）

迁移：手写 `backend/prisma/migrations/0182_api_plaza/migration.sql`，再 `node scripts/gen-prisma-schema.mjs` 派生 PG 版。

```
api_catalog                 平台可售接口目录（管理员维护）
  id, upstreamId(Int 默认 0)      // 0 = AIPDD 平台 Key（与模型广场同一口径），其余取 model_upstreams.id
  provider(String 默认 'AIPDD')
  platform(String)                // xhs | dy | wx（预留：bili / ks / tb）
  operation(String)               // search | detail | account_list | comments
  upstreamPath(String)            // /v1/media/xhs/search —— 转发用，不靠拼串
  name, summary, docUrl, tags(Json)
  locator(String)                 // id | url | id_or_url —— 驱动前端表单与 DSH 参数说明
  idField(String)                 // 上游真实 ID 字段名：note_id / aweme_id / username / sec_user_id
  listKey(String)                 // 上游列表键：items / notes / aweme_list / articles
  billingUnit(String 默认 'call') // 一期恒为 call；预留 image/second/token，便于把图片·音频·视频接口也上架
  priceRmb    Decimal(18,6)       // 对外售价：元 / 次（管理员自设，唯一扣分依据）
  costAwcoin  Decimal(18,4)       // 上游成本参考：AWcoin / 次（管理员录入，仅用于毛利与对账，不扣分）
  costRmb     Decimal(18,6)       // 上游成本：元 / 次（可由 AWcoin × 提现汇率换算，或直接填）
  minimumRmb  Decimal(18,6)       // 单次最低收费（预留，一期可为 0）
  freeCallsDaily Int              // 每用户每接口每日免费次数（0 = 关闭）
  enabled, sort, remark, createdBy, createdAt, updatedAt
  unique(provider, platform, operation)   index(enabled, sort)   index(upstreamId)

api_usage_logs              接口用量流水（广场唯一事实源）
  id, userId, catalogId, upstreamId, provider, platform, operation,
  source(String)                  // IN_APP | API | DSH —— DSH 通道 A 的调用可辨识
  apiKeyId(String?)               // 通道 A 经 ek_ Key 进来时记录
  requestId(String), taskId(String)   // 上游 request_id / X-Task-ID，二者都对账用
  isPaging(Boolean), emptyResult(Boolean)  // 续页与空结果都要能单独统计（这是用户投诉高发点）
  itemCount(Int)                  // 返回条数，仅用于成本审计，不做计费依据
  priceRmbSnapshot Decimal(18,6), costAwcoinSnapshot Decimal(18,4), costRmbSnapshot Decimal(18,6)
  pointsCost Decimal(18,4)        // 实际扣分（0 = 命中免费额度或已冲回）
  settleState(String)             // FREE | SETTLED | PENDING | REFUNDED | UNKNOWN
  pointTxId(Int?), refundTxId(Int?)   // 关联 point_transactions，全量可对账
  status(String)                  // SUCCESS | FAILED
  elapsedMs, message, createdAt
  index(userId, createdAt)  index(catalogId, createdAt)  index(apiKeyId, createdAt)  index(settleState, createdAt)
```

明确**不新建**的东西（避免第二套底座）：

- 不新建钱包/账本：积分变动全走 `PointsService`（`debit` / `refundTx` + `idempotencyKey`），
  流水写 `point_transactions`，`scene = 'api_plaza'`，`refType = 'api_call'`，`refId = requestId`。
- 不新建 API Key 体系：继续用 `api_keys` 的 `ek_`（`rateLimitDay`、`pointsQuota` 已有，直接生效）。
- 不新建上游渠道表：`model_upstreams`（baseURL + keyCipher + protocol + enabled）本就是通用凭据载体，
  AIPDD 主渠道仍走 `resolvePlatformToken()`（`system_settings.aipdd_platform_key` 优先，回落 `AIPDD_PLATFORM_KEY`）。
  → 管理端「上游渠道」页签在两个广场共用一份数据，文案改成「上游渠道（模型与接口共用）」。
- 不动模型广场既有计费：`model_plaza` 与 `api_plaza` 是两个 scene，互不重叠、绝不双扣。

---

## 五、契约层与全部注册点（改动清单）

### 5.1 `packages/contracts/src/api-plaza.ts`（新域）

设计级端点清单（生成物以 `pnpm api:index` 为准）：

| 分组 | operationId | 方法 | 路径 | 说明 |
| --- | --- | --- | --- | --- |
| 用户侧 | `Ap_catalog` | GET | `/enterprise/api-plaza/catalog` | 目录 + 双价（售价/积分价）+ 免费额度 + 我的余额与当日已用 |
| | `Ap_detail` | GET | `/enterprise/api-plaza/detail/:id` | 单接口详情（参数表、示例、方言说明） |
| | `Ap_trial` | POST | `/enterprise/api-plaza/trial` | 站内试用，按次扣分，回 `data` + `request_id` + `next_cursor` + 本次消耗 |
| | `Ap_usage` / `Ap_usageSummary` | GET | `/enterprise/api-plaza/usage` · `/usage-summary` | 明细分页 / 按接口·来源聚合（含 PENDING 条数） |
| | `Ap_connection` | GET | `/enterprise/api-plaza/connection` | 对外 baseURL、Key 掩码、日限额、curl 示例、双通道说明 |
| 管理端 | `AdminAp_overview` | GET | `/enterprise/admin/api-plaza/overview` | 目录数/上架数/近 7 天调用·积分·成本·毛利 |
| | `AdminAp_listCatalog` / `saveCatalog` / `toggleCatalog` / `removeCatalog` | — | `/enterprise/admin/api-plaza/catalog*` | 目录与定价（含成本价、免费额度） |
| | `AdminAp_reconcile` | POST | `/enterprise/admin/api-plaza/reconcile` | 手动触发一轮对账（扫 PENDING → 查上游 `fee_state`） |
| | `AdminAp_usageList` | GET | `/enterprise/admin/api-plaza/usage` | 全站台账，按用户/接口/结算态/来源筛选 |
| | `AdminAp_policy` / `savePolicy` | GET·POST | `/enterprise/admin/api-plaza/policy` | 全局日预算帽、单用户限速、通道开关（是否允许 DSH 用积分通道） |

### 5.2 必须同时改到的注册点（漏一处即 404）

| # | 文件 | 位置 | 动作 |
| --- | --- | --- | --- |
| 1 | `packages/contracts/src/api-plaza.ts` | 新建 | 域端点表 + schema + 类型 |
| 2 | `packages/contracts/src/endpoints.ts` | L64 / L15665 / L15754 | import、类型交叉、运行时展开三处 |
| 3 | `packages/contracts/src/index.ts` | L138 附近 | re-export 域文件 |
| 4 | `backend/src/api-plaza/` | 新建 | `api-plaza.pricing.ts`（纯函数）、`catalog.service.ts`、`relay.service.ts`、`usage.service.ts`、`reconcile.service.ts`、`api-plaza.controller.ts`、`api-plaza.public.ts`、`api-plaza.seed.ts` |
| 5 | `backend/src/http/automation-routes.ts` | L1596 附近 | `moduleHandlers('Ap_', …)` + `moduleHandlers('AdminAp_', …)` |
| 6 | `backend/src/http/services.ts` | L520 / L3036 / L4412 | import、控制器装配（注入 prisma、catalog/relay/usage、points、settings、requireAdmin）、容器导出 |
| 7 | `backend/src/http/app.ts` | L550 附近 | 注册对外 `/v1/media/*` 公开网关（不走信封，与 `/v1` 同处理） |
| 8 | `backend/src/feature/feature-catalog.data.ts` | L239 / L403 | 菜单种子（紧跟 `model-plaza`）+ `FEATURE_API_PREFIXES` |
| 9 | `frontend/src/config/routes.ts` | L415 / L174 / L446 / L1025 | 用户菜单插在模型广场后、`ADMIN_SECTIONS` 插在 model-plaza 后、管理员侧隐藏路径、`PAGE_META` |
| 10 | `frontend/src/app/api-plaza/page.tsx` + `frontend/src/api/api-plaza.ts` | 新建 | 用户页与 API 客户端 |
| 11 | `frontend/src/app/admin/_components/api-plaza-admin-tab.tsx` + `admin/[section]/page.tsx` | L102 附近 | 管理页签与分发 |
| 12 | `frontend/src/components/pro/pro-layout.tsx` | L192 | `ACCESS_SETUP_ALLOWED_PATHS` 加 `/api-plaza` |
| 13 | MCP 通道 | 无需改动 | 本站 MCP 工具面完全由契约派生（`mcp-catalog.ts` 读 `endpoints`），`Ap_*` 进契约后 `list_operations` / `write_data` 自动可见可用；`AdminAp_*` 因域为 `admin` 天然被 `MCP_EXCLUDED_DOMAINS` 排除 |
| 14 | 收口命令 | — | `pnpm api:docs && pnpm api:index && pnpm check:architecture && pnpm typecheck && pnpm lint` |

对外网关路径与上游**完全同名同构**（`POST /v1/media/{platform}/{op}`），好处：
用户从 AIPDD 迁到本站只改 `base_url` 与 Key；本站也能直接把上游响应原样回传，
不做二次封装，从而保证空结果/续页/pending 语义一字不差。错误体也照上游格式（OpenAI 风格
`{error:{message,type,code,param}}`），不混用站内信封。

---

## 六、背靠背计费与对账闭环（本方案的核心难点）

### 6.1 单次调用的状态机

```
① 前置闸门  assertCanCall：欠费且无免费额度 → 直接拒（不烧上游额度）
② 免费额度  当日该接口已用 < freeCallsDaily → settleState=FREE，扣分 0
③ 预扣      debit(userId,'SPEND',points,{scene:'api_plaza', refId:requestId, idempotencyKey:requestId})
            ├─ POINTS_INSUFFICIENT → 402 返回，不发起上游调用
            └─ 幂等键命中重复请求 → 复用既有扣分，不双扣
④ 转发      relay → 上游；记录 elapsedMs
⑤ 收敛      2xx 且拿到 request_id      → SETTLED，写成本快照，返回 data + next_cursor
            4xx/5xx 明确失败（非 502）  → REFUNDED：refundTx 全额冲回，status=FAILED
            502 / 超时 / pending 头     → PENDING：**保留扣分**，写 taskId，等对账
```

选择「先扣后冲回」而不是新增冻结列的理由：`point_transactions` 已保证 Σ流水=余额，
`debit` 的原子比较-扣减（`updateMany({balance:{gte}})`）与 `refundTx` + `idempotencyKey` 足够表达，
不需要给 `point_accounts` 加 `reservedAmount` 语义、也不引入第二套账本口径。代价是余额被瞬时占用，
在 §6.3 的预算帽下影响可控。

### 6.2 对账任务（`reconcile.service.ts`）

- 触发：`setInterval` 周期（默认 60s，进程内串行，幂等可重入）+ 管理端 `AdminAp_reconcile` 手动一轮。
- 处理对象：`settleState IN (PENDING, UNKNOWN)` 且 `createdAt > now-7d`。
- 动作：`GET {upstream}/v1/logs/{taskId}` →
  - `fee_state = settled` → 保持扣分，回填真实 `fee.amount` 到 `costRmbSnapshot`（成本校准，毛利变准）；
  - `released` / `failed` → `refundTx` 冲回，置 `REFUNDED`（幂等键 = requestId）；
  - `pending` / `reserved` → 保留，累计尝试次数，超过 20 次转 `UNKNOWN` 并在管理台账顶部告警；
  - `404`（记录不存在）→ 说明上游没生成记录，按未扣费处理 → `REFUNDED`。
- 顺带产出「成本校准建议」：同接口近 N 次真实 `fee` 中位数 vs 管理员填的 `costRmb`，
  偏差 > 20% 时台账给出提示行，管理员一键套用。**不自动改价**（改价是经营决策）。

### 6.3 帽子的三层

| 层 | 载体 | 默认 |
| --- | --- | --- |
| 单 Key 日调用数 | `api_keys.rateLimitDay`（已有） | 2000 |
| 单 Key 积分额度 | `api_keys.pointsQuota`（已有，NULL=不限） | NULL |
| 全局/单用户日预算 | `AdminAp_policy` | 建议 200 元/用户/日，超限拒 429 并提示 |
| 单接口上游超时 | `relay` 默认 30s（搜索/详情），评论 45s | 常量 + env `API_PLAZA_TIMEOUT_MS` |

### 6.4 双币种隔离（不可越界）

- 通道 A 只扣平台积分，**永不**代用户扣 AWcoin；通道 B 只动用户自己的上游钱包，平台不落积分账。
- 平台 AIPDD Key 只用于**接口转发**这一类读操作，不代替用户做个人业务写操作（沿用既有边界）。
- AWcoin 成本字段（`costAwcoin`）只做毛利与对账展示，不参与扣分公式；扣分公式唯一来源：
  `points = round4(priceRmb × points_settings.rate)`，`>0` 但舍入为 0 时兜到 `0.0001`（与模型广场同口径）。

---

## 七、Web 前端

### 7.1 用户侧 `/api-plaza`（模型广场之后）

三页签，沿用模型广场的组件语言（`PageHero` / `PillTabs` / `StatGrid` / 整卡可点、卡内不放按钮）：

1. **接口目录**：卡片 = 平台标签（小红书/抖音/公众号）+ 操作名 + **积分价（元/次同步显示）** +
   免费额度角标 + 该接口近 7 天我的调用数。筛选：平台 / 操作 / 定位方式 / 计费方式。
   合规标识固定文案：仅查询公开内容；空结果与翻页各计一次。
2. **我的用量**：明细表（接口、平台、request_id、是否续页、是否空结果、扣分、结算态）+ 汇总卡
   （调用次数、消耗积分、待核销条数）。PENDING 行内联解释「上游正在结算，不计第二次费」。
3. **接入方式**：`base_url = {site}/v1`、Key 掩码、日限额、`curl` / Python / Node 三段示例、
   MCP 接入地址（Streamable HTTP + 同一把 Key）、以及 AWcoin 直连说明（跳「API Key 管理」绑 `sk-`）。

试用抽屉：按 `locator` 动态渲染表单（关键词 / ID / URL / comment_id / cursor），
结果展示归一化后的 `data` + `request_id`，底部按钮「加载下一页（将再扣 N 积分）」——把续页计费摆在明处。

### 7.2 管理侧 `/admin/api-plaza`（排在「模型广场」板块之后）

| 页签 | 内容 |
| --- | --- |
| 接口目录与定价 | 12 行种子 + 自定义；列：接口 / 平台 / 操作 / **售价（元·次）** / **成本（AWcoin·元）** / 预估毛利 / 免费额度 / 状态；编辑弹窗含参数与方言字段 |
| 一键上架 | 从内置清单 `api-plaza.seed.ts` 补齐 12 个接口；支持「按矩阵批量设价」（同一价 × 平台） |
| 上游渠道 | 与模型广场共用 `model_upstreams`；AIPDD 平台 Key 状态与总开关入口（跳系统设置） |
| 全站台账 | 按用户/接口/来源（站内·API·DSH）/结算态筛选；导出；PENDING 与 UNKNOWN 置顶；成本偏差告警行 |
| 策略 | 日预算帽、单用户限速、免费额度全局上限、是否允许 DSH 走积分通道、对账周期 |

菜单与可见性：平台管理员侧栏仍隐藏账号级入口（`ADMIN_HIDDEN_INTEGRATION_PATHS` 加 `/api-plaza`），
避免与平台级配置混淆——与模型广场现行处理完全一致。

---

## 八、AWBotDSH 侧

### 8.1 插件形态：新建 `packages/client/awbotdsh-media-api`

为什么不塞进 `awbotdsh-aipdd`：那个插件的算力源是 `plaza | newapi`（生成类多模态），
本能力是**数据查询类接口**，工具面、成本口径、失败语义都不同；混在一起会让选型 Skill 变复杂。
新插件按 `packages/client/AGENTS.md` 的骨架三处注册（tsconfig 聚合引用、
`packages/bundle/web-app/cordis.patch.yml` 的 `dsh.client` 行、web-app `package.json` 依赖），
并作为默认插件随客户端发布：`packages/boot/app-boot/src/profile.ts` 的 `DEFAULT_PROFILE_PLUGINS`、
`packages/client/awbotdsh-market/catalog.json`、bundle 依赖三处版本号对齐（当前 1.8.1 宿主轨，插件包独立 0.2.0 轨）。

复用（不重写）：`awbotdsh-link` 的 `link.json`（baseUrl / userToken）与凭据库读取、
`awbotdsh-aipdd/src/self-heal.ts` 的 `fetchWithSelfHeal`（408/425/429/5xx 退避、尊重 `Retry-After`）、
`awbotdsh-link/src/api-key.ts` 的 `AIPDD_API_KEY` 与 `awcoinBalance()`。
**POST 网络错误不自动重试**（重试 = 再扣一次费）——这条在 self-heal 里已有约束，直接沿用并加断言。

### 8.2 工具面：4 个归一工具 + 1 个状态工具

| 工具 | 参数 | 覆盖 |
| --- | --- | --- |
| `media_search` | `platform`, `keyword`, `type?`(wx), `cursor?`, `billing?` | 3 个搜索接口 |
| `media_post` | `platform`, `id?`, `url?`, `billing?` | 3 个详情接口 |
| `media_account_posts` | `platform`, `account_id`, `cursor?`, `billing?` | 3 个账号内容列表 |
| `media_comments` | `platform`, `id?`, `url?`, `parent_id?`, `comment_id?`, `cursor?`, `billing?` | 3 个评论接口 |
| `media_status` | 无 | 报告两条通道可用性、当前默认通道、积分余额与 AWcoin 余额（只读，不回显 Key） |

4 个工具 × `platform` 参数 = 12 个接口，比注册 12 个工具更省 Agent 工具位、也更好做选型说明。
工具内做上游方言映射（`id` → `note_id`/`aweme_id`/仅 url；列表键归一；评论文本归一为 `text`），
返回体保留 `request_id`、`next_cursor` 与原始 `data`（不做删改，避免信息损失）。

### 8.3 通道路由（用户默认设置决定）

设置项存 `ctx.settings` 命名空间 `media-api`：

```
billing: 'points' | 'awcoin'      默认 'points'
showCost: boolean                 默认 true（每次调用末尾附消耗说明）
```

- `points` → `POST {link.baseUrl}/v1/media/{platform}/{op}`，
  `Authorization: Bearer <ek_>`。Key 来源沿用既有先例：`awbotdsh-link` 在配对/心跳后调
  `GET /api/public/awbotdsh/model-config` 拿渠道明文凭据写入本机凭据库（`bot-host.public.ts` L599 同一通道），
  本方案在该响应里追加 `apiPlaza: { baseUrl, apiKey }` 一段（仅当平台启用 API 广场且该账号已签发 `ek_`），
  客户端存 `AWBOTDSH_API_PLAZA_KEY` 凭据引用，配置文件里只留引用不落明文。
- `awcoin` → `POST {AIPDD_ACCOUNT_BASE_URL}/v1/media/{platform}/{op}`，
  `Authorization: Bearer <AIPDD_API_KEY（sk-）>`，与平台完全无关。
- 缺凭据时**不静默降级**：报明确错误 + 指路（未配对/未启用 → 去「设置 → 账号」；未绑 `sk-` → key-panel 绑定入口；
  平台关闭 API 广场 → 提示改用 AWcoin 通道），符合既有 fail-open 原则：平台脱离 AIPDD 仍可用，
  AIPDD 关闭时积分通道照常工作。

### 8.4 客户端界面

- **设置 → 接口能力**（挂在 `ui-settings-account` 的 section slot，或本插件自带 panel）：
  默认通道单选（平台积分 / AWcoin 直连，附当前两种余额）、总开关、最近 10 次调用（接口、消耗、状态）、
  一键跳转平台 `/api-plaza` 看目录与文档。
- 账号页现有 AWcoin 余额行旁补一行「API 广场积分通道」状态，避免用户在错误余额下反复试。
- 每次工具调用结果末尾固定一行：`本次消耗 X 积分 / 约 Y AWcoin（通道：积分）`；
  有 `next_cursor` 时提示「续页会再计一次」。

---

## 九、合规、安全与红线

- **只读公开内容**：12 个接口全部是读操作，无写入、无点赞关注，不需要 `confirmed` 门槛；
  但公众号评论只返精选，文案不得写成全量评论。
- **不缓存原文**：平台与客户端都只落计量字段（条数、request_id），不入库返回的正文与作者资料；
  文档里明确这点，避免二次分发风险。
- 上游 429/503 走退避 + 明确文案；`502` 严禁自动重提（先对账）。
- 出站 HTTP 必须经统一 `httpRequest` / `streamRequest`（`docs/dev-kit/rules/network.md` 红线），
  relay 直接复用模型广场的转发内核，不自建 fetch。
- 凭据：平台 Key 与用户 `sk-` Key 一律密文入库（`AccountCrypto` / 本机凭据库），任何接口永不回显明文；
  DSH 侧 `media_status` 只报「已配置 / 掩码」。
- 契约纯净（`rules/contracts.md`）：新域 schema 全放 `packages/contracts/src/api-plaza.ts`，
  错误码复用通用 `ErrorCode`，不新增清单写进 Markdown。

---

## 十、交付范围与验收（一次做完，不分批）

| # | 交付物 | 验收方式 |
| --- | --- | --- |
| 1 | 迁移 `0182_api_plaza` + 2 张表 | `pnpm prisma:generate`（按仓库现行命令）通过，PG 派生文件一致 |
| 2 | 契约域 `api-plaza.ts` + 三处注册 | `pnpm api:docs && pnpm api:index` 生成物含新域；`check:architecture` 通过 |
| 3 | 后端 `api-plaza/` 全模块 + `/v1/media/*` 网关 | 单测：`pricing`（免费额度/最低收费/舍入兜底）、`reconcile` 状态机（settled/released/pending/404）、relay 方言映射 12 条 |
| 4 | 种子 12 接口 + 管理端定价保存 | 后台设价 → 用户侧目录与积分价同步；改价即时生效 |
| 5 | Web 用户页 + 管理页（含菜单顺序与 PAGE_META） | 真实浏览器点通：目录筛选、试用出数、续页二次扣分提示、用量表、台账对账按钮 |
| 6 | MCP `media_*` 工具（积分通道同一计量） | 站内「API-MCP-Skill」MCP 页签列出工具；一次调用落 `api_usage_logs` |
| 7 | DSH 插件 `awbotdsh-media-api`（5 工具 + 设置 + 双通道） | 客户端配对后：积分通道跑通、切 AWcoin 通道跑通、缺 `sk-` 报引导、`showCost` 行正确 |
| 8 | 默认插件三处版本对齐 + 打包 | 安装包内可直接使用，无需先手动装插件 |
| 9 | 收口 | `pnpm typecheck && pnpm lint && pnpm check:architecture`；DSH 侧 `pnpm check` + 插件 tests |

联调外部依赖（非本方代码可闭环）：平台 AIPDD Key 的真实调用（产生真实 AWcoin 成本）、
以及上游成本价数字（需从上游控制台 `/api/v1/customer/api-services` 人工抄录或由 Key 属主提供）。
这两项在交付说明里会如实标注为「需真实凭据核验」，不谎报已验证。

---

## 十一、已确认口径（2026-12-06 拍板）

1. **一期范围 = 新媒体 12 个接口**（4 操作 × 3 平台）。`api_catalog.billingUnit` 与 `platform` 字段按可扩展形态建，
   但不提前上架图片/音频/视频/Seedance——那些已在模型广场按张/按秒售卖，两个广场不卖同一样东西。
2. **上游成本价 = 管理员手填 `costAwcoin` + 真实调用日志 `fee` 回填校准**（§6.2）。
   不托管上游控制台会话凭据，不引入额外凭据面；成本偏差 > 20% 在台账告警并给一键套用，但不自动改价。
3. **AWBotDSH 默认通道 = 平台积分**（`media-api.billing` 默认 `points`），AWcoin 直连作为用户可切换的备选（§8.3）。

---

## 十二、实现落地（文件地图与验证状态）

**契约**：`packages/contracts/src/api-plaza.ts`（`Ap_*` / `AdminAp_*`），已注册进 `endpoints.ts`、`index.ts`，
派生物 `docs/api/openapi.json` 与 `docs/dev-kit/api/api-plaza.md` 已重生成（`pnpm api:docs && pnpm api:index`）。

**数据**：`backend/prisma/schema.prisma` 新增 `ApiCatalog` / `ApiUsageLog`，
迁移 `backend/prisma/migrations/0182_api_plaza/migration.sql`（PG 版已派生）。

**后端** `backend/src/api-plaza/`：`api-plaza.matrix.ts`（12 接口矩阵与方言映射，唯一真源）、
`api-plaza.pricing.ts`（计价/金额解析/漂移判定，纯函数）、`api-plaza.policy.ts`、
`catalog.service.ts`、`usage.service.ts`（预扣—收敛—CAS 冲回）、`call.service.ts`（背靠背执行器）、
`reconcile.service.ts`、`api-plaza.controller.ts`、`api-plaza.public.ts`（`/v1/media/**` 与上游同契约，
回 `X-Request-ID` / `X-Task-ID` / `X-Points-Cost` / `X-UniAPI-Accounting`）、`api-plaza.scheduler.ts`。
装配见 `http/services.ts`、`http/automation-routes.ts`、`http/app.ts`、`main.ts`、`feature/feature-catalog.data.ts`；
DSH 积分通道凭据经 `bot-host.service.ts` 的 `modelChannels()` 以 `apiPlaza` 段下发。

**前端**：`frontend/src/app/api-plaza/`（目录·用量·接入，沿用模型广场的 `mp-*` 样式类）、
`frontend/src/app/admin/_components/api-plaza-admin-tab.tsx`、`frontend/src/api/api-plaza.ts`、
`frontend/src/lib/api-plaza-format.ts`，菜单与板块紧随模型广场。

**AWBotDSH**：`awbotdsh-client/packages/client/awbotdsh-media-api`（5 个 `media_*` 工具、双通道路由、
设置面板与调用台账），已进默认插件三处注册；`awbotdsh-aipdd` 的请求内核补了 `attempts` 与 `headers` 透传。

**已验证**：`pnpm typecheck`、`pnpm lint`、`pnpm check:architecture`、`pnpm api:docs`、`pnpm api:index` 全绿；
后端 `api-plaza` 单测 29 条通过（计价口径 + 12 接口方言映射 + 结果计量）；
DSH 侧 `awbotdsh-media-api` 与 `awbotdsh-aipdd` 共 83 条测试通过（含「POST 不自动重提」「Key 永不回显」断言）。

**待真实环境验证**（需要数据库与平台 Key，不在本地可闭环）：
迁移 `0182_api_plaza` 需在目标库执行（`pnpm prisma:migrate:deploy`）；
上架后用真实平台 AIPDD Key 打通一次 `Ap_trial` 与一次 `/v1/media/xhs/search`，
并核对 `pending` 场景下对账任务能否把 `PENDING` 收敛为 `SETTLED` / `REFUNDED`；
AWBotDSH 需配对后在两种通道各调一次，确认积分扣减与 AWcoin 直连互不串道。
