# 秘境奇遇（`awbotdsh-secret-realm`）

[English](README.md) | 中文

秘境奇遇是一个长在 AWBotDSH 智慧生态上的独立 DSH 插件。没有生态它不运转：节点身份、签名记录、票据、互惠、账本与小世界社交都通过生态契约消费，不 import 生态内部实现。

## Summary

秘境奇遇是本地优先的探险游戏：确定性灵历、种子化秘境探索、房主权威结算的组队房间、灵使往返与公开世界目录。所有判定由本地规则引擎决定，宿主模型网关只负责叙述。联网功能使用 AWBotDSH 智慧生态的 P2P、票据、互惠与账本服务；契约版本过低或缺少能力时会在面板中提示，只禁用依赖它的联网功能，本地玩法照常。存档留在本机，P2P 未开通时仍可单机游玩。

## 功能

- 确定性灵历、每日灵息与种子化秘境探索引擎。
- 通过宿主模型网关（`ctx.llm`）生成叙述；判定始终由本地规则引擎完成。
- 一次性邀请码、公网洞府拜访快照、带名称索引的公开世界目录。
- 灵使（Agent to Agent）往返：只携带角色名片与留言，对方按确定性规则写游记。
- 组队秘境：一次性入房码，房主权威结算。
- 把今日见闻分享到小世界的「秘境奇遇」频道。

## 安装

通过 DSH 插件管理器安装到当前 profile，或从官方应用中心 G2 条目安装。应用中心把 G2 安装委托给 `pluginManager`，只接受官方、已签名、`trusted` 且带 `packageName` 的条目。

## 依赖

`@aipdd/dsh-awbotdsh-intelligent-ecosystem` 是 peer 依赖。插件运行时解析这些服务：

- `awbotdshP2P`
- `awbotdshTickets`
- `awbotdshReciprocity`
- `awbotdshLedger`
- `awbotdshWorld`
- `awbotdshEcosystemInfo`

契约服务本身缺失时，面板显示只读骨架，不启动网络、定时器或模型调用。契约版本较低或缺少能力时，面板照常加载并显示提示，只有依赖它的联网动作返回可行动错误。P2P 未开通时仍可单机。

## 数据与安全

- 存档在 `$DSH_HOME/awbotdsh-secret-realm/realm.sqlite`；升级与卸载不删档。
- 不保存任何模型密钥；所有模型调用走宿主网关与用户选择的模型。
- 远端文本是不可信参考数据；灵使与房间载荷有大小上限，房间使用一次性票据。
- 只支持公网 endpoint；邀请地址拒绝本机、私网、链路本地与 CGNAT 字面量。

## 命令

```bash
pnpm --filter @aipdd/dsh-awbotdsh-secret-realm check
pnpm --filter @aipdd/dsh-awbotdsh-secret-realm test
pnpm --filter @aipdd/dsh-awbotdsh-secret-realm bundle
```

## 当前限制

- 房间、会话与远端房间已落盘；面板可刷新，房主不可达时访客会自动接管，并保留手动接管按钮作为兜底。
- 邀请、灵使、入房都是一次性 bearer 码；好友簿会持久保存，但回访需要新邀请码。
- 世界目录记录随 TTL 过期；在线节点需要续期。
- 游戏侧公网互惠回退只放行“缺少中继维度”的节点；生态本身还没有公网模式。
- 离线灵使是发送方灵鸽重试；第三方驿站暂存转发尚未实现。
