# Agent Note: Directory settings as one entry over per-tool owners

Status: implemented

[English](2026-12-08-directory-settings-consolidated-entry.md) | 中文

## Problem

本笔记已被 [设置界面归属真正持有配置的功能入口](2026-12-09-feature-settings-surfaces-own-their-values.zh.md) 取代。

各工具插件各自在自己的配置里保存存储目录：音视频在 `settings.json` 里存 `workspaceDir`，VectCut 在 `$DSH_HOME` 下用一个根目录，下一个工具又会多一份。想查看或迁移这些目录的用户只能逐个打开工具面板去找字段，也没有一个地方能回答「这个应用把文件放在哪」。最直观的修法是做一张集中存储所有目录的设置卡，但那会造出第二个真源：工具读自己的配置，卡片写一份副本，任一侧一改就漂移。

## Decision

应用设置页有一张「目录设置」卡，但卡片不拥有任何目录值。它声明 `settings.app.directories` 列表槽位并渲染注册进来的行；每个工具注册自己的行，经自己的注入面读写自己的配置。卡片是集约入口，每个目录仍恰好只有一个归属。

让它成立的机制：

- `settings.app.directories` 在设置槽位契约（`packages/client/ui-settings`）中声明，由 `awbotdsh-api-link` 里的目录设置卡拥有，各工具的客户端半边注册进来。
- 音视频的行从 `/api/drama/state` 读 `workspaceDir`，经 `settings` 动作写，与它面板里编辑的是同一个值。
- VectCut 新增了客户端半边；它的行经 `ctx.configForms` 读写插件 `root` 配置字段，`root` 是 volatile，改完对下一次项目或草稿路径立即生效、无需重启。`src/paths.ts` 在该根下解析项目与草稿，默认 `$DSH_HOME/awbotdsh-vectcut`。
- 行控件是 `ui-primitives` 里的 `DirectoryRow`：插件之间不能互相引组件，两个工具共用的控件只能放在那里。它接收本地化标签和 `read`/`write`/`pick` 回调，不依赖 Cordis。

往卡片里加一个工具就是一次 `slots.register` 到 `settings.app.directories`，不用改卡片或其它工具。

## Alternatives considered

**为所有目录建一个集中存储。** 卡片持有一份目录映射，工具去读它。否决：这会把每个工具已有的配置复制进第二个文件，工具的设置与集中映射都自称是位置，任一侧被直接写入就分叉。

**只保留各工具自己的设置，不做集约卡片。** 每个目录留在工具面板里。否决：这正是需求要摆脱的现状，用户无法一处总览或迁移全部目录，也没有「我的文件放哪」的统一说法。

**把音视频与 VectCut 两行硬编码进卡片。** 只有两个工具时更省事，但卡片会依赖每个工具，每加一个工具都要改卡片。槽位让卡片对行一无所知。

## Consequences

每个目录只有一个写入者，因此不需要同步或冲突消解，工具换了存储方式时卡片也无需迁移。代价是多一层间接：新工具必须带一个注册行的客户端半边，没这么做的工具在卡片里就不显示。展示由共享的 `DirectoryRow` 承担，所以各工具的行只在标签与回调上不同。
