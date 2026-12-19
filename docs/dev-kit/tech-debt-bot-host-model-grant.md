# 技术债：Bot 主机模型授权下线后的遗留物

> 状态：仅记录，未做任何代码、契约、数据库改动。
> 本文只描述现状、选项与待决问题，**不替代迁移**：删表要单独出 Prisma 迁移，端点变更要走契约流程。
> 行号取自 2026-12 的工作区快照（含他人未提交改动），以文件内容为准。

## 1. 背景

本轮 bot-host 的「平台模型授权」机制已下线：主机不再保存自己的模型配置，只读镜像当前账号
「模型设置 → 文本」默认槽位；账号没配时继承平台默认文本模型。相关实现与契约的写入口
（平台侧保存/撤销授权、客户端把本机模型同步到平台）已从工作区移除，只留只读查询。

## 2. 现状（证据）

### 2.1 数据表

- `backend/prisma/schema.prisma:3593-3611`：`WorkbuddyHostModelGrant`，
  映射表 `workbuddy_host_model_grants`（:3610）。文件头注释已标记为「遗留表……待迁移删除」。
- 建表与加列：`backend/prisma/migrations/0102_host_model_grant/migration.sql`、
  `backend/prisma/migrations/0103_host_model_grant_source/migration.sql`。
- PostgreSQL 派生 schema 同样有该模型：`backend/prisma/schema.postgres.prisma:3598,3612`（生成物，禁止手改，
  由 `pnpm db:gen:pg` 重生成）。
- 生产代码引用：**无**。仅剩测试替身与一条「旧授权行被忽略」的用例：
  `backend/src/bot-host/bot-host.service.spec.ts:207,225,249,968-995`。
- 旧设计文档已同步（2026-12）：`docs/Agent-Bot方案.md` 与 `docs/AWBot手机接入方案.md` 已改为「只读镜像账号『模型设置 → 文本』槽位、无主机独立授权」的口径，并指向本文件。

### 2.2 契约与端点

- `packages/contracts/src/bot-host.ts:244-257`：`botHostModelGrantSchema`，`source` 已收窄为
  `z.literal("default")`，还剩 `hostId/channelId/channelName/model/available`。
- `packages/contracts/src/bot-host.ts:305-313`：主机视图里的只读摘要 `modelGrant`。
- `packages/contracts/src/bot-host.ts:524-531`：仅存的只读查询 `BotHost_modelGrant`
  （GET `/enterprise/bot-hosts/:hostId/model-grant`）。
- 已移除的写端点：`git diff packages/contracts/src/bot-host.ts` 显示 `BotHost_saveModelGrant` /
  `BotHost_removeModelGrant` 被删；`git show HEAD:...` 仍可见旧定义。
- 后端消费：`backend/src/bot-host/bot-host.controller.ts:53-55`、
  `backend/src/http/automation-routes.ts:542-543`。
- 前端**没有**调用该端点（`frontend/src` 内无 `model-grant` / `BotHost_modelGrant` 引用）；
  主机列表的「当前账号模型」列直接读列表视图里的 `modelGrant`：`frontend/src/app/agent-bot/_components/bot-host/host-panel.tsx:354-385`。
- 任务描述里的 `BotHost_modelGrent` / `modelGrent` 在仓库中不存在（全量 grep 无命中），现名是 `modelGrant`。

### 2.3 授权逻辑（只读）

- `backend/src/bot-host/bot-host.service.ts:625-667`：`defaultGrant` 读 `contentModelSlot`（text 槽位），
  没配时回落 `platformModelFor`。
- 同文件 `:673-679`：`modelGrant()` 只是 `loadHost` + `defaultGrant`。
- 同文件 `:1577-1595`：心跳按指纹变化下发；`:1599-1607` `resolveHostGrant`；
  `:1613-1651` `modelGrantForHost` 解密渠道 Key。
- 同文件 `:314`、`:2307`、`:2357`：列表与视图都复用同一份账号模型摘要。

### 2.4 历史数据

- `content_model_channels`：旧 `syncModelFromClient` 会按 `AWBotDSH · <主机名>` 建渠道
  （HEAD 版本的 `backend/src/bot-host/bot-host.service.ts:102` 常量、`:858` 渠道名），并把授权行
  `source` 写成 `client` 指向它。现在的删除渠道逻辑
  `backend/src/content/model-setting.service.ts:506-530` 只清 `content_model_slots`，**不碰**授权表，
  因此这些渠道与授权行可能同时残留；渠道会继续出现在用户「模型设置」里。
- `link.json`（DSH 客户端）：当前档案字段只有 `baseUrl/username/avatar/userToken/token/hostId/hostName/siteName/pairedAt`
  （`awbotdsh-client/packages/client/awbotdsh-api-link/src/account/state.ts:10-31`），且 `profileOf`
  （:38-51）只挑已知字段，下一次写盘会自动丢掉旧字段。
- `model.json`（DSH 客户端）：心跳下发的授权（含**明文 apiKey**，0600）写在
  `awbotdsh-client/packages/client/awbotdsh-api-link/src/models/channels.ts:34-36,492-499`；
  `clear()`（:461-474）只清 provider 与凭据库，**从不删除 model.json**，解绑/登出后可能留下过期密钥。
  消费方见 `src/account/commands.ts:143-150`、`src/multimodal/compute/sources.ts:98`。
- AWBot 手机：偏好键 `awbot.grantFingerprint` / `awbot.modelSyncedAt`
  （`awbot-app/packages/awbot_link/lib/src/store.dart:26-27`），同步逻辑
  `awbot-app/packages/awbot_link/lib/src/model_sync.dart:38-93`。

## 3. 遗留项：选项与利弊

### 3.1 `workbuddy_host_model_grants` 表

| 选项 | 利 | 弊 |
|---|---|---|
| A. 保留（现状） | 零风险；历史授权可随时查；已加注释防误用 | schema 噪音常驻；每次 `prisma generate` 都带着；后来者可能重新加读写逻辑 |
| B. 直接删表 | 彻底干净 | 数据不可逆；MySQL 迁移与 PostgreSQL `db push` 两套流程都要处理；回滚只能靠备份 |
| C. 先导出再删（推荐路线） | 保留可审计的冷备份 | 多一步人工：导出、核对、再出迁移 |
| D. 重命名为归档表 | 名义上区分 | 仍是负担，且要迁移；收益低于 C |

注意：PostgreSQL 只应用 schema、不执行 MySQL 迁移里的 DML（`docs/dev-kit/rules/testing.md:12-13`），
所以「删表」必须同时准备 MySQL 迁移（`backend/prisma/migrations/` 下新编号）与
`pnpm db:gen:pg` 派生后的 PG 应用方式。

### 3.2 `model-grant` 只读端点

| 选项 | 利 | 弊 |
|---|---|---|
| A. 保留 GET（现状） | 契约稳定；诊断/旧前端可用；实现只有几行 | 一个没人用的公开面，要长期跟着 schema 演进 |
| B. 删除 GET | 面更小 | 旧客户端/脚本立刻 404；还要重生成 openapi 与 api 索引 |
| C. 保留但标记弃用 | 语义清楚，兼容期可见 | 需要契约上加弃用说明或响应头，属于新工作 |

### 3.3 旧客户端 404 兼容

已移除的写入口包括平台侧的授权读写与客户端把本机模型同步到平台的公开接口
（HEAD 版本 `backend/src/bot-host/bot-host.public.ts:449-455`）。请求已不存在的路径时，
Hono 4.13 的 RegExpRouter 在方法不匹配时返回空命中（`matcher.js:4-16`），
落进 `backend/src/http/app.ts:637-639` 的统一 `notFound`，即 404 而非 405。

| 选项 | 利 | 弊 |
|---|---|---|
| A. 接受 404（现状） | 不额外维护 | 客户端只能看到笼统失败，排障时难分辨「接口没了」还是「写错了」 |
| B. 保留路由桩返回 410 + 提示 | 语义准确，客户端可提示「请升级」 | 契约要重进（`packages/contracts/src/errors.ts` 目前没有 410 码），并重生成 openapi/api 索引 |
| C. 按 `clientVersion` 强制升级 | 最终收敛 | 需要最低版本策略与下发字段，工作量大 |

已核查：当前 `awbotdsh-client`、`awbot-app` 源码里都没有调用 `/model-settings` 的代码，
所以受影响的主要是更早的构建或第三方脚本，具体面无法在仓库内确认。

### 3.4 历史数据清理

| 数据 | 选项 | 利/弊 |
|---|---|---|
| 授权行 | 导出 JSON/SQL 后删除 | 利：干净；弊：需人工确认没有运维还在查 |
| `AWBotDSH · ` 渠道行 | 删除 / 改名归档 / 不动 | 删前必须先确认没有 `content_model_slots.channel_id` 指向它（删渠道的事务只清槽位，旧槽位可能仍指向）；不动则用户「模型设置」里长期有一条怪渠道 |
| `model.json` | 客户端 `clear()`/解绑时删除（需改客户端仓库） | 利：不再留存明文 Key；弊：跨仓库改动，需要单独发版 |
| 手机偏好指纹 | 解绑时清空 | 一般无害，优先级最低 |

## 4. 推荐方案

1. **短期维持现状**：表定义与注释保留，GET 端点保留，不加 410。理由：两者都无读写风险，
   而删表/改契约的代价和回滚成本明显更高。
2. **中期（需用户同意后）**：先导出授权行与相关渠道信息，核对 `content_model_slots` 引用，
   再出独立迁移删表；同一次变更里重生成 `schema.postgres.prisma`（`pnpm db:gen:pg`）。
   端点是否一起删除取决于客户端最低支持版本。
3. **客户端侧单独修**：`model.json` 在清空/解绑时删除，属于 `awbotdsh-client` 仓库的改动，
   不在本仓库范围内。
4. **文档债**：更新 `docs/Agent-Bot方案.md:451` 的旧授权描述，避免后人按旧设计加回逻辑。

## 5. 需要用户拍板的问题

1. 授权表是**保留**、**导出后删除**还是**重命名归档**？若要删，定在哪个版本？
2. `model-grant` GET 端点继续保留吗？保留多久？
3. 旧客户端拿到 404 可以接受吗？还是需要 410 弃用提示，或按版本强制升级？最低支持的客户端版本是多少？
4. `content_model_channels` 里 `AWBotDSH · ` 渠道：能否删除？若有槽位引用，先改槽位还是先改名？
5. 是否授权在客户端仓库修复 `model.json` 残留明文 Key？何时发版？
6. 线上 PostgreSQL 是否与 MySQL 同步删表？
7. 是否同步修正 `docs/Agent-Bot方案.md` 的旧描述？

## 6. 边界声明

本文件只做记录与决策留痕，**不替代迁移**，也不构成任何实现承诺。任何删表、端点调整、
客户端改动都必须按 `docs/dev-kit/rules/` 的契约与测试流程单独提交、单独验证。
