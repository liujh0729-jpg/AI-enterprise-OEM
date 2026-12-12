# Agent Note: 智慧工作 P2P 升为插件公共服务，数字资产与邮箱并入

Status: implemented

[English](2026-12-10-insight-p2p-public-service-and-asset-mail-merge.md) | 中文

## 问题

同属一个产品域的三项能力曾散在三处，彼此不共享任何底层设施。

邮箱引擎（`imapflow`、`mailparser`、`nodemailer`、六个宿主模块和一个大型面板组件）放在社交插件 `awbotdsh-small-world` 里，口令存在只支持 Windows 的 DPAPI 凭据文件中。数字云盘（约千行的 SQLite 存储、内容寻址文件库、React 面板和自有的 DHT 资产记录）也在该插件。另一个数字资产面板（本地同步文件夹加 OSS 或平台云端来源）放在 `awbotdsh-api-link`。用户想处理工作相关的邮件或文件，却要面对并不拥有这类工作的「小世界」与「平台接入」边界。

P2P 设施的归属同样错位。`awbotdsh-insight` 的 `src/bigdata/p2p/` 已有一整套 P2P 实现（Kademlia DHT、签名记录仓库、分片服务、分片下载、令牌校验、局域网发现），却只是大数据业务的实现细节。小世界又跑着第二套独立 DHT 承载资产记录。环境级 P2P 配置（`ctx.p2pEnv`）早已由 `awbotdsh-api-link` 共享，于是两套 P2P 栈和两套资产台账读的是同一份配置。

在 `awbotdsh-insight` 内部，同样的代码也写了几遍：两份模型网关封装、三份原子 JSON 设置、三份 JSON 台账，以及一个放在 `bigdata/` 下却属于通用网络能力的 IPv6 闸门。

## 决定

### P2P 是插件公共服务

`awbotdsh-insight/src/p2p/`（由 `src/bigdata/p2p/` 经 `git mv` 迁移，并把 IPv6 闸门移出 `bigdata/`）以一个插件服务 `awbotdshP2P` 提供节点信息、签名记录发布与查找、资产发布/查找/搜索，以及基于 `@deepseek-ai/dsh-p2p-core` 的分片传输。各业务只消费该服务与 `ctx.p2pEnv` 配置，不直接 import 协议模块。大数据层暴露其实时节点与身份（`dhtNode()`/`identityNode()`）；大数据未运行时门面降级为「P2P 尚未启动」错误，而不是另铸一套身份。

母机（Origin）是每个业务自己的声明，不是全局开关。每个消费者声明 `origin: 'required' | 'optional' | 'none'`，由 `admit()` 执行；`optional` 或 `none` 的业务在未配置母机时可用，绝不静默退回官方通道。

- 大数据分片、共享语料与潜客挖掘：`optional`——有母机时使用已验签的 Registry/Manifest 与官方通道；没有时走纯 DHT 加局域网发现（`DEFAULT_ORIGIN_BASE` 为空）。
- 数字资产：`none`——资产记录自签（`kind: 'asset'`，键 `asset:<fileSha256>`），关键词发现走 `asset-name` 分词记录，互惠由 `p2p-core` 的 `CreditLedger` 约束；从不读取 Registry，也不信任发布者白名单。
- AI 邮箱完全不使用 P2P。

### 邮箱移入智慧工作

`awbotdsh-insight/src/mail/` 持有六个迁入的宿主模块，imapflow、mailparser、nodemailer 随迁进智慧工作的清单。口令改走宿主 `ctx.credentials`（名称 `MAILBOX_MAILBOX_<accountId>_<KIND>`），取代只支持 Windows 的 DPAPI 凭据文件；`MailStore` 通过异步 `refreshSecrets` 快照读取口令存在性。状态目录为 `$DSH_HOME/awbotdsh-insight/mailbox`，首次启动从旧目录导入。面板按重写为 React 界面，由智慧工作客户端注册（侧栏入口 `awbotdsh-insight-mail`），接口为 `/api/insight/mail`，收信定时器归智慧工作插件生命周期。小世界不再保留任何邮箱页签、路由、定时器、文案、样式、测试或依赖。

### 数字资产移入智慧工作

云盘核心保持 JavaScript（`src/assets/drive.js`、`files.js`；host tsconfig 设 `allowJs` 且 `checkJs: false`）：DSH 插件同时支持两种语言，迁移的文件保留原格式。台账在 `$DSH_HOME/awbotdsh-insight/assets/assets.sqlite`，blob 在 `files/objects/<sha256>`。首次启动迁移旧 `world.sqlite` 的云盘行与其引用的文件 blob，按复制 → 校验（条目数、sha256、分享 token 哈希）→ 释放源引用 → 删除云盘行的顺序执行；`migration.json` 记录迁移后的指纹，使重跑成为空操作，任一步失败都保留源数据。小世界内容附件引用的文件不受影响。

智慧工作的资产面板是统一 React 界面，三个页签：本地资产（云盘条目加 api-link 同步文件夹）、云端资产（平台或一家 OSS）、网络资产搜索（DHT 名称索引关键词或精确 sha256）。api-link 的资产主面板与侧栏入口被移除；其云端资产设置卡与 `/api/platform/link/assets/*` 后端保留。公开访问沿用旧约定：`/s/<token>` 与 `/api/drive/share|piece|download/<token>` 由智慧工作的路由以迁移后的 `token_hash` 值继续服务，既有链接不变。迁移后可做种的资产以智慧工作节点身份重新发布；旧小世界资产 DHT 记录在 24 小时内过期且不被读取。

### 共享工具提取

一份模型网关封装（`src/llm.ts`）同时服务洞察与营销；营销的差异（截断续写、platform/local 供应商标注、专属未配置文案）成为显式的 `LlmRunnerOptions`，`src/awb-marketing/llm.ts` 变成带类型的薄适配层。一个原子 JSON helper（`src/shared/json-store.ts`）支撑三个设置模块与三个 JSON 台账，资产根目录由唯一的 `pluginRoot()` 派生。

## 备选方案

**邮箱和云盘留在小世界，只加一个搜索页签。** 被所有者否决：邮件和文件服务于工作而非社交，而且它们所需的 P2P 栈本来就在智慧工作里。

**资产继续用小世界的 DHT，大数据继续用智慧工作的 DHT。** 否决理由：两套 P2P 栈会继续读同一份共享环境配置，而且每台机器会继续有两套资产身份。

**公共 P2P 服务必须配置母机。** 否决理由：数字资产没有发布者也没有官方通道，强制母机等于给它发明一个它并不存在的中心依赖。

**云盘数据用复制而不是移动。** 所有者否决；先复制校验再删除、失败保留源数据的流程保证了移动的安全。

**过渡期内兼容读取旧小世界资产记录。** 否决理由：它会让两套节点身份长期并存，而 24 小时过期加重新发布已经保住了做种。

**把迁移来的云盘 JavaScript 改写成 TypeScript。** 否决理由：DSH 插件同时支持两种语言，393 个严格模式错误本质是在给 SQLite 形状的松散行补类型，而且所有者的现行规则是不改写无需改动的迁移代码。

## 影响

- 一份台账、一个界面、一套 P2P 栈拥有数字资产；小世界只保留社交/直播/供需界面。插件版本线一起移动：insight 0.4.0、small-world 0.8.0、api-link 0.2.4，`DEFAULT_PROFILE_PLUGINS` 同步。
- 同一事实仍存在两个设计内的主人：资产台账与界面归智慧工作，OSS 凭据与同步根目录留在 api-link；生效的云端来源是通过 api-link 路由读取的单个值。
- 迁移每台机器在首次启动执行一次，且是尽力而为：源库被占用或损坏时记录警告、服务照常，下次启动重试。
- React 邮箱重写按动作逐项移植旧面板行为；随迁的 130 个测试与云盘行为测试（含端到端分享下载与分片校验）钉住了延续语义。
- 跨模块的收窄工具集（`src/common.ts`、`src/knowledge/narrow.ts`、host-kit narrow）有意不在本次合并：各调用点依赖不同的截断与回退语义，多个归属文件正被并行编辑，统一它们属于超出本次整合范围的行为面扩大重构。
