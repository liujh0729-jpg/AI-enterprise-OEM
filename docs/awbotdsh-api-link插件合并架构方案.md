# awbotdsh-api-link 插件合并架构方案（待你拍板，未动代码）

> 目标：把 `@aipdd/dsh-awbotdsh-link`、`@aipdd/dsh-awbotdsh-aipdd`、
> `@aipdd/dsh-awbotdsh-media-api`、`@aipdd/dsh-awbotdsh-mcp`、
> `@aipdd/aipdd-ds-harness-remote` 五个插件合成为
> 一个新插件 `@aipdd/dsh-awbotdsh-api-link`，把「模型、API、远程连接码、Remote 通道、MCP 网关」
> 收成一个可安装、可更新、可配置的整体。
>
> 编写：2026-12-06。本文只做设计与决策，**不含任何代码改动**。
> 所有现状数字都是刚从仓库里量出来的，不是估的。

---

## 一、现状盘点（实测数字）

### 1.1 四个包各自是什么

| 包 | 入口 id | 显示名 | 版本 | src 行数 | 文件数 | 测试文件 |
| --- | --- | --- | --- | --- | --- | --- |
| awbotdsh-link | `awbotdsh-link`（无 dsh.id，取导出名） | — | 0.2.0 | 4015 | 16 | 2 |
| awbotdsh-aipdd | `awbotdsh-aipdd` | AIPDD 多模态 | 0.2.1 | 3353 | 18 | 3 |
| awbotdsh-media-api | **`media-api`**（与前三个不同轨） | 新媒体接口 | 0.2.0 | 1961 | 12 | 4 |
| awbotdsh-mcp | `awbotdsh-mcp` | MCP 网关 | 0.1.0 | **9** | 1 | 1 |
| aipdd-ds-harness-remote | `@aipdd/aipdd-ds-harness-remote` | — | 0.2.0 | **0（无 src，代码在 fork 侧）** | 0 | 1 |

合计约 **9340 行 src + Remote 的 fork 构建 bundle（dist/index.js 约 4.8 MB）**。
合并后单个包体量为现在的最大包（link）的 2.3 倍，再加约 5 MB 产物与 6 个运行时依赖。

### 1.2 关键事实：mcp 不是"一个插件"，是一个再导出壳

```ts
// packages/client/awbotdsh-mcp/src/index.ts 全文逻辑
import { apply, Config, inject } from '@deepseek-ai/dsh-mcp-server'
export { apply, Config, inject }
export const name = 'awbotdsh-mcp'
```

它把 harness 包 `@deepseek-ai/dsh-mcp-server` 的 `apply / Config / inject` 原样转出，
并在 `cordis.patch.yml` 里带 **用户可见配置**：

```yaml
- id: awbotdsh-mcp
  config:
    path: /mcp
    consent: elicit
```

含义：一个 Cordis 插件只能有**一个** `apply` 和**一个** `Config`。所以 mcp 并入 api-link
不是搬文件，而是必须把「mcp-server 的 apply + Config」与「api-link 自己的 apply + Config」
**合成为一个**，并且保住 `path` / `consent` 这两个已有配置项不丢（丢了用户的 /mcp 端点与
授权方式会静默变回默认值）。这是本次合并里唯一一处"技术上必须重新设计、不能照抄"的地方。

### 1.3 对外契约（合并不能打破的东西）

| 类别 | 现状 | 谁在用 |
| --- | --- | --- |
| 提供的服务 | `aipddMedia` | drama（`src/index.ts`、`media/gateway.ts`、`toolbox/run.ts`） |
| | `awbotdshPlatformModel` | marketing（`service.ts`，2 处） |
| | `awbotdshEnv` | insight（`bigdata/ipv6-gate.ts`、`service.ts`）、small-world（`ipv6-gate.ts`、`bridge.ts`） |
| | `awbotdshMediaApi` | 目前仅自身 client 面板 |
| 依赖的服务 | `dshRemoteControl`（Remote 插件，link 的 `claim()` 一次绑定走它，3 处调用） | 合并后仍要跨包取 |
| Agent 工具 | aipdd 35 个 + media-api 5 个 + link 2 个（`awbotdsh_env_check` / `awbotdsh_ipv6`） | Skill 文案、历史会话、用户肌肉记忆 |
| 宿主路由 | `/api/link`、`/api/media-api` | 两个包的 Client 半各自调用 |
| 设置命名空间 | `media-api`（billing / enabled / showCost，volatile）、`llm-pi-ai`（link 写平台模型供应商）、`awbotdsh-mcp`（path / consent） | 用户已保存的值 |
| 凭据引用 | `AIPDD_API_KEY`、`AWBOTDSH_PLATFORM_KEY`、`AWBOTDSH_API_PLAZA_KEY`、`AWBOTDSH_PLATFORM_BASE_URL`、`AWBOTDSH_MEDIA_AWCOIN_BASE_URL` | 本机凭据库，不能改名 |
| 落盘状态 | `~/.dsh/awbotdsh-link/{link.json, model.json, model-providers.json, api-key.json, tools/}`；`~/.dsh/awbotdsh-media-api/{plaza.json, calls.json}`；`~/.dsh/awbotdsh-aipdd/outputs`；`~/.dsh/mcp-server.json` | **配对关系就在这里，丢了用户要重新扫码配对** |

### 1.4 注册面（改一处不够，必须成套）

- `packages/boot/app-boot/src/profile.ts` 的 `DEFAULT_PROFILE_PLUGINS`：4 条 → 1 条
- `packages/bundle/web-app/package.json` dependencies：4 条 → 1 条
- `packages/client/awbotdsh-market/catalog.json`：4 条目录项（name / version / spec / sources）→ 1 条
- 各包 `cordis.patch.yml` 的入口行：4 份 → 1 份，且要把 mcp 的 `config` 段搬进来
- `packages/util/official-bundles` 的 `RETIRED_BUNDLES`：4 个旧 id 要进退役集合（否则老 profile 里
  残留的旧条目会继续尝试加载并报"包不可用"——这个坑 2026-12-05 刚踩过一次）
- `tsconfig.client.json` / `tsconfig.host.json` 聚合引用、各包三份 tsconfig
- GitHub Release 资产：4 个 tgz + `plugins-index.json` 条目 → 1 个 tgz
- `app-boot/tests/profile.spec.ts` 有动态断言守住「四处版本必须一致」

---

## 二、我的判断：怎么合才算合理（先说结论）

**合并是对的，但合并的对象应该是"对外契约"，不是"代码堆到一起"。**

这四个包本来就是一件事的四个切面：*把 AWBot 平台接进 DSH*。它们今天已经出现三类真实成本：

1. **同一事实多处重复**。AIPDD base 昨天就是三处各写一遍（`app.aipdd.work/api/v1`），
   上游路由一改就三处同时错，而且没有任何测试断言它，所以是用户先撞上的。
   `AIPDD_API_KEY` 凭据名、平台站点文案、配对状态判断也都在多个包里各有一份。
2. **id 不同轨**。`media-api` 的入口 id 与包名/其他插件不同前缀，settings 命名空间也因此特殊。
3. **UI 被切坏**。你要的「接口能力」并进「API 聚合设置」，在四个包的现状下只能跨包用 slot 拼，
   合并后就是同一个包的一张卡，天然解决。

**但合并有两条硬代价，必须承认：**

- 9340 行一个包，`files`/打包产物变大，单包测试从 4 套并成 1 套，改任何一处都要跑全量；
- 插件 id 变更 = 一次**破坏性升级**，处理不好用户会掉配对、掉配置、或新旧两份同时加载。

所以合理的设计不是"把四个 src 拷进一个目录"，而是：
**一个包、六个模块、一层薄门面（facade）**，模块间禁止互相引用内部实现，
对外服务名/工具名/凭据名/状态路径**全部保持原样**。
这样合并拿到的是"单一发布物、单一配置面、单一 UI 卡"，
付出的只是包体积，不付兼容性代价。

---

## 三、目标架构

### 3.1 包与入口

```
packages/client/awbotdsh-api-link/
  package.json      name: @aipdd/dsh-awbotdsh-api-link
                    dsh.id: awbotdsh-api-link        ← 入口 id 与包名同轨
                    dsh.name: API 与平台连接
                    dsh.update.sources: aipdd-dsh-awbotdsh-api-link-*.tgz
  src/index.ts      唯一的 name / inject / Config / apply（门面）
```

### 3.2 模块划分（按"对外契约"切，不按代码来源切）

```
src/
  platform/            平台会话与配对
    session.ts           login / pair / pairPoll / claim / switchServer / logout
    store.ts             link.json 读写（0600），多服务器档案
    heartbeat.ts         心跳、指令队列、进度与回执
  models/              模型接入
    channels.ts          拉取 model-config，注册 llm-pi-ai 供应商与凭据
    defaults.ts          modelGrant 落盘与生效
    sources.ts           算力源解析（plaza / newapi / aipdd）
  media/               AIPDD 多模态能力
    client.ts            统一出站 + 自愈重试（fetchWithSelfHeal）
    tools-text.ts / tools-image.ts / tools-video.ts / tools-audio.ts
    ark.ts / volcengine.ts
    skill.ts
  api/                 API 广场与新媒体接口
    matrix.ts            4 操作 × 3 平台矩阵（唯一方言表）
    channels.ts          points / awcoin 双通道路由
    plaza.ts             apiPlaza 段读取与凭据落库
    call-log.ts          本机调用计量台账
    tools.ts             media_* 5 个工具
  mcp/                 MCP 网关挂载
    mount.ts             组合 @deepseek-ai/dsh-mcp-server 的 apply/Config
  integrations/        远程连接（Remote）
    remote.ts            mountRemote：以子 fiber 挂载 fork 构建 bundle（唯一挂载点），
                         保留 dshRemoteControl 服务名；配置在本条目 remote 字段下，
                         未配置 serverUrl 时用 AIPDD_REMOTE_SERVER_URL 补上
    remote-control.ts    dshRemoteControl 的类型化视图（一次绑定、二维码、手机通道、Host RPC）
  host/                宿主环境与凭据
    env-monitor.ts       运行时/内核/渲染服务探测
    env-tools.ts         awbotdsh_env_check / awbotdsh_ipv6
    keys.ts              AIPDD_API_KEY / AWBOTDSH_* 唯一读写入口
    routes.ts            /api/platform 一个宿主路由前缀
  client/              浏览器半
    index.ts             slots 注册（一张卡）
    card.tsx             「API 与平台连接」卡片：配对状态 / Key / 模型渠道 /
                         接口能力（通道默认值、余额、最近调用）/ MCP 端点与授权方式
    locales.ts           双语字典（本仓 client UI 文案必须走 locale）
```

### 3.3 依赖方向（写死在架构里，不靠自觉）

```
client/  →  只走 routes.ts 暴露的宿主 HTTP，不 import 任何模块内部
index.ts →  platform / models / media / api / mcp / host（只做装配与注册）
media/   →  host/keys、platform/session（取 base 与 Key）
api/     →  host/keys、platform/session
models/  →  platform/session
platform/→  host/keys
mcp/     →  无（只组合外部包的 apply/Config）
host/    →  无内部依赖
```

**禁止**：任何模块 import 另一个模块的非入口文件；跨模块共享一律走 `index.ts` 装配时注入。
理由：合并最怕变成泥球，这条是唯一能让 9340 行仍然可维护的约束。

### 3.4 MCP 合并的具体做法（唯一需要新设计的点）

```
mcp/mount.ts:
  1. 从 @deepseek-ai/dsh-mcp-server 取其 apply / Config / inject
  2. 在 api-link 的 apply 里，用 ctx 子作用域调用它的 apply（不复制其实现）
  3. Config 用合并 schema：api-link 自己的字段 + mcp 的 path / consent
     命名空间从 awbotdsh-mcp 迁到 awbotdsh-api-link，
     并在首次启动时把旧命名空间的用户配置读出来一次性搬过去
```

不做的事：不把 mcp-server 的源码复制进来（那是 harness 包，复制会丢掉上游修复）。

### 3.5 兼容门面（对外一个都不改）

| 对外面 | 合并后 |
| --- | --- |
| 服务名 `aipddMedia` / `awbotdshEnv` / `awbotdshPlatformModel` / `awbotdshMediaApi` | **全部保留**，由 api-link 一次性 provide |
| 42 个工具名 | **全部保留**，不改名（Skill 文案、历史会话、用户习惯都绑在上面） |
| 凭据引用名 | 全部保留 |
| `~/.dsh/awbotdsh-link/`、`~/.dsh/awbotdsh-media-api/` 状态路径 | 保留原路径继续读写（**不搬家**，见 §4） |
| 宿主路由 `/api/link`、`/api/media-api` | 保留为兼容别名，新增统一前缀 `/api/platform`；旧别名内部转发 |
| settings 命名空间 `media-api` | 迁到 `awbotdsh-api-link`，带一次性搬迁 + 读旧兜底 |

---

## 四、升级与迁移（这件事最容易翻车）

### 4.1 状态：不搬家，只补一份新路径的读兜底

配对关系在 `~/.dsh/awbotdsh-link/link.json`（0600）。改名后如果直接换目录，
**所有老用户会掉配对、要重新扫码**——这是不可接受的。

策略：`platform/store.ts` 读取顺序 = 新路径 → 旧路径；写入只写新路径。
旧文件保留不删（用户数据不由程序擅自清理）。
`model.json` / `model-providers.json` / `plaza.json` / `calls.json` 同一策略。

### 4.2 配置：settings 命名空间搬迁

`awbotdsh-mcp` 的 `path` / `consent`、`media-api` 的 `billing` / `enabled` / `showCost`
→ 首次启动读旧命名空间、写进新命名空间、之后以新为准。搬迁幂等（已搬过就不再搬）。

### 4.3 四个旧插件的退役

- 5 个旧 id（含 `@aipdd/aipdd-ds-harness-remote`）进 `RETIRED_BUNDLES`，profile 加载时过滤掉，避免"包不可用"错误
- Remote 只在 api-link 内部挂载一次；profile 与 bundle 清单里不得再有它的独立条目，否则 `dshRemoteControl` 重复 provide
- `catalog.json` 删除旧目录项，新增 1 条
- Release 上旧 tgz **保留**（历史资产，别人可能还指着它），但 `plugins-index.json`
  只留新包一条；否则老客户端会按声明源把旧代码装回来（这条你定过规矩）

### 4.4 一次覆盖发布

新包 `aipdd-dsh-awbotdsh-api-link-<版本>.tgz` 上 Release；
安装包必须从已提交干净树重出（`run.json` 记 commit / dirty）。

---

## 五、顺带要解决的既有问题（不属于"合并"，但同一批文件）

| # | 问题 | 状态 |
| --- | --- | --- |
| 1 | AIPDD base `/api/v1` 应为 `/v1`（实测 401 vs 404） | **已修**，47 条测试过；合并后收敛成一处，不再三处漂移 |
| 2 | 画布节点详细配置消失（视频/图片参数面板） | 探查中，未定根因 |
| 3 | AWcoin 直连保存报错 | **未定位**：schema 层已排除（`billing("awcoin")` 校验通过），需要报错原文才能收敛到写入链下一环 |
| 4 | 默认通道应为 AWcoin 直连（你已改口径） | 待做，落在合并后的 `api/channels.ts` 一处 |
| 5 | 「接口能力」与「API 聚合设置」两张卡合成一张 | 合并后自然解决（同一个包的同一个 card.tsx） |
| 6 | `verify-plugin-packages` / `verify-package-dependencies` 要求每个包有 `src/index.ts` | 合并后 api-link 有 src，这条自然消失；但 Remote 包装层那条仍在 |

---

## 六、交付顺序（内部依赖序，对你只有一期）

1. 建包骨架 + 门面 + tsconfig 双脸 + cordis.patch.yml（含 mcp config 段）
2. 搬 `host/`（keys、routes、env）——最底层，无内部依赖
3. 搬 `platform/`（含 link.json 读兜底）与 `integrations/`（MCP、Remote 挂载）
4. 搬 `models/`（channels / defaults / sources）
5. 搬 `media/`（含自愈客户端与 35 个工具）
6. 搬 `api/`（矩阵、双通道、5 个工具、台账）+ 默认通道改 awcoin
7. 做 `mcp/mount.ts` 的 apply/Config 组合 + 配置搬迁
8. 合 UI：一张 `card.tsx`，双语 locale
9. 注册面成套切换（profile.ts / web-app deps / catalog.json / RETIRED_BUNDLES / tsconfig 聚合）
10. 测试合并搬迁 + 新增兼容断言（服务名、工具名、状态读兜底、配置搬迁幂等）
11. 全量门：typecheck / lint / 该仓 build 门 / profile.spec 一致性断言
12. 提交推送 → 从干净树出包 → 发布新 tgz + index + 覆盖 exe

---

## 七、Remote 包并入带来的增量（你追加的第 5 个包）

### 7.1 Remote 的真实形态与 mcp 同类但更重

`@aipdd/aipdd-ds-harness-remote` 与 mcp 一样是**包装层**，但更重：

- `src/` 不存在，运行代码是 fork 构建产物 `dist/index.js`（约 4.8 MB）与 `dist/client.js`，
  由 `scripts/sync-remote-fork.mjs` 从 `services/ds-harness-remote/packages/plugin/dist` 搬来并做品牌替换；
  `dist/` 被 gitignore，`UPSTREAM.md` 声明 fork 才是唯一真源。
- 它 `provide('dshRemoteControl', controlRuntime)` —— link 的一次绑定（`claim()`，3 处调用）就靠这个服务。
- 依赖 `qrcode`、`ws`、`zod`、`@xterm/headless`、`@xterm/addon-serialize`、`schemastery`。
- 带 `locale/*.json`，且每个 JSON 的 `meta.detail` 指向 `locale/README.<语言>.md`
  （这个文件之前同步时漏了，今天刚补上）。
- 部署边界你定过：`AIPDD_REMOTE_SERVER_URL` 必须指向平台域名，靠 Nginx 反代 `/pair`、`/ws/v1`、`/api/v1`，
  不用二级域名；一台 Host 同一时刻只归属一个 Server origin。

### 7.2 合并难度的实质变化：从"合成两个 apply"变成"合成三个"

一个插件入口只能有一个 `apply` / 一个 `Config` / 一份 `inject`。并入 Remote 后，api-link 的
`index.ts` 必须把三份实现组合成一个 fiber：

```
api-link apply = 自己各模块的装配
              ∘ @deepseek-ai/dsh-mcp-server 的 apply（MCP 挂载）
              ∘ fork 构建 bundle 的 apply（Remote：Server/Host/Client 角色、配对、WebRTC 信令）
```

Config 也要三合一：api-link 自身字段 + mcp 的 `path` / `consent` + Remote 的
`AIPDD_REMOTE_SERVER_URL` 等设置项，且都要保住用户已保存的值（命名空间搬迁同 §4.2）。

**这是本方案里唯一一处"合并会显著增加复杂度"的地方**，我不粉饰：
Remote 与 mcp 都是外部实现的包装层，把它们塞进同一个 fiber 后，
任何一个上游 bundle 的启动失败都会变成整张卡片不可用（原来是三个插件各自失败、互不影响）。

**我的建议**：Remote 并入，但**用"子 fiber 组合"而不是"代码合并"**——
api-link 只做装配与门面，Remote 与 MCP 各自保留独立 apply 实现，由 api-link 在装配时
依次调用并把 Config 合并成一个命名空间。这样对外仍是一个可安装插件、一张卡、一套更新源，
而内部失败隔离与可测试性不丢。若你更看重彻底单一实现（把 fork 代码也搬进 src），
那要同时放弃 `UPSTREAM.md` 的 fork 单一真源口径，我不建议。

### 7.3 并入后的体量与代价（更新数字）

| 项 | 合并前（4 包） | 并入 Remote 后（5 包） |
| --- | --- | --- |
| src 行数 | 约 9340 | 约 9340（Remote 无 src，代码在 fork 侧） |
| 打包产物 | 中等 | 增加 Remote bundle 约 5 MB + 6 个运行时依赖 |
| 需组合的 apply | 2 | 3 |
| 退役旧插件 id | 4 | 5 |

---

## 八、剩余跨包耦合（你问的"还要跨包的是哪个"）

实测结论：**五个包合并之后，整个 aipdd 插件族只剩一条跨包运行时依赖**，而且它本身是违规的。

| 边 | 性质 | 现状 |
| --- | --- | --- |
| drama / insight / marketing / supply → `@aipdd/dsh-awbotdsh-host-kit` 的 `createPanelHost`、`readJsonBody` | **运行时值导入** | 4 处，全在各自 `routes.ts` |
| drama → `aipddMedia` 服务 | Cordis DI | 合规，合并后由 api-link provide，名字不变 |
| marketing → `awbotdshPlatformModel` 服务（2 处） | Cordis DI | 合规，同上 |
| insight / small-world → `awbotdshEnv` 服务 | Cordis DI | 合规，同上 |
| drama / media-api / marketing / insight / supply → 各包类型 | `import type` | 合规（类型擦除，无运行时边） |

那条违规边的含义：本仓明文规定 feature 插件不得 runtime-import 另一个 feature 插件的值，
共享运行时代码只能放在**窄静态归属包**（如 `client/store`、`ui-primitives` 一类）。
`host-kit` 是个插件包，却承担着四个插件的公共面板宿主，正是这条规则的例外状态。

**建议一并处理**：把 `createPanelHost` / `readJsonBody` 从 `awbotdsh-host-kit` 迁到一个窄静态归属包
（例如 `packages/client/panel-host`），四个 `routes.ts` 改指新包，`host-kit` 退回它原本的插件职责。
这一步做完，aipdd 插件族里就不存在任何跨包运行时值依赖了——每个插件要么独立、
要么只通过 DI 服务与 slot 相接。

`awbotdsh-knowledge` 提供 `awbotdshKnowledge` 服务但当前无人跨包取用；
`awbotdsh-small-world`、`awbotdsh-vectcut`、`awbotdsh-browser` 没有跨包边（browser 只取宿主的
`attachments`）。这三个不需要并入。

---

## 九、待你拍板（回编号即可）

1. **新插件显示名**：建议「API 与平台连接」（覆盖模型、API、配对、Remote、MCP）。
   备选：「平台接入」／「API 聚合设置」（沿用旧卡名，用户认知不变）。
2. **入口 id**：建议 `awbotdsh-api-link`（与包名同轨，修掉 `media-api` 那个特例）。
3. **Remote 的并入方式**：建议**子 fiber 组合**（保留 fork 单一真源与失败隔离），
   不建议把 fork 代码搬进 src。
4. **状态与凭据是否搬家**：建议**不搬**（读新写新、读旧兜底），避免老用户掉配对。
5. **宿主路由**：建议新增统一前缀 `/api/platform` 并**保留** `/api/link`、`/api/media-api` 作兼容别名。
6. **MCP 的 `path` / `consent` 与 Remote 的服务器地址配置**：原样保留可配，
   命名空间迁到 `awbotdsh-api-link` 并自动搬迁旧值（幂等）。
7. **旧 tgz 与 plugins-index**：建议 Release 保留历史 tgz、index 只留新包一条；
   5 个旧 id 进 `RETIRED_BUNDLES`。
8. **`host-kit` 的那条跨包运行时边**：建议本轮一起拆（迁 `panel-host` 窄静态包），
   否则合并完仍然留着一个规则例外。
9. **画布节点配置（问题 2）与 AWcoin 报错（问题 3）是否并入这一批**：
   建议**并**——它们都在将进 api-link 的 `media/`、`api/` 里，分开做要改两遍。
   但问题 3 我需要你把**报错原文**发我，否则只能靠猜。
10. **版本号**：新包从 `0.1.0` 起（新插件 id 的新包），五个旧包进退役。
    客户端发版号仍按你的规矩，我不自行升。
