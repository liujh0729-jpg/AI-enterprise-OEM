# Agent Note：设置界面归属真正持有配置的功能入口

Status: implemented

[English](2026-12-09-feature-settings-surfaces-own-their-values.md) | 中文

## 问题

本笔记取代 [目录设置以单入口承载各自归属配置](2026-12-08-directory-settings-consolidated-entry.zh.md)。

相邻的两个决定，都偏离了它们当初立下的规则。

2026-12-08 那条记录新增了一张「目录设置」卡片，通过 `settings.app.directories` 槽为每个工具渲染一行。它没有移走任何一个归属者：每一行仍然写各自工具的配置。它新增的其实是第二个入口——创作面板本来就能改 `workspaceDir`，卡片又把它暴露了一次。同一个值有两个入口，改卡片的人和改面板的人看到的反馈不一致，而且每接入一个新工具都必须再注册一行，才能在那张卡上出现。

`@aipdd/dsh-awbotdsh-vectcut` 暴露的是相反方向的代价。它只有 13 个本机工具、一批草稿模板和一个目录字段，却按独立插件承载，于是要维护一整套插件身份：bundle 条目、profile 版本钉、市场 catalog 条目、设置卡里的一行，还有三处必须一致的版本号——而用户真正能看见的界面，只是创作设置里的一个输入框和模型调用的那组工具名。

## 决定

目录在它所属功能的设置界面里修改，总览卡片取消。

- `vectcutDir` 与 `workspaceDir` 一起存进 `awbotdsh-media` 自己的 `settings.json`，创作面板的设置表单各占一个字段，不再存在第二个入口。
- 设置槽契约里删掉 `settings.app.directories`，`DirectoriesCard` 与 `DirectoryRow` 控件随之删除，卡片用到的 locale 键一并清掉；此后没有任何插件再注册目录行。
- VectCut 以 `src/vectcut-*.ts` 并入 `awbotdsh-media`，工具、技能与 `assets/templates` 都随创作插件发布，`@aipdd/dsh-awbotdsh-vectcut` 进入 `RETIRED_BUNDLES`，已有 profile 不再加载它。

对用户可见的契约保持稳定：13 个 `vectcut_*` 工具名、`aipdd-vectcut` 技能名、默认根目录 `$DSH_HOME/awbotdsh-vectcut`，以及 MCP 桥接仍然只暴露 `aipdd_drama_*`。`vectcut-paths.ts` 保留读取时的校验（只接受绝对路径或空值，拒绝网址），没有把它挪进设置规范化，这样坏值在真正被使用的位置报错。

退役的存储键是旧插件的 volatile Config 字段 `awbotdsh-vectcut.root`。系统不读取也不迁移它：绝大多数情况下该字段未设置，此时 `vectcutDir` 为空解析出的目录与旧默认目录相同，已有草稿无需迁移即可继续找到。

## 考虑过的替代方案

**保留卡片、删掉面板里的字段。** 两边都能只留一个入口。否决理由：卡片是更弱的归属者——它必须伸手进每个工具的配置，所以任何一个工具改动目录存放位置都会把卡片弄坏，而且卡片给不出工具自身设置页上的上下文（项目数量、默认值）。

**两处都保留并同步取值。** 否决理由：两个可写入口之间的同步，正是 2026-12-08 那条记录要避免的漂移，而卡片已经让 `workspaceDir` 重新出现了这种漂移。

**让 VectCut 保持独立，只共享一个 core 包。** 仓库里有两插件共享 core 的先例。此处否决：这个独立半边没有自己的运行时界面——没有路由、没有服务、没有面板，只有设置里的一行和一批工具注册。拆出去在清单上的开销大于它换来的隔离。

**首次启动时迁移 `awbotdsh-vectcut.root`。** 否决理由：为少见的情况增加代码。把草稿目录改到别的磁盘的用户重选一次即可；而迁移方案要在创作插件的启动路径上读取一个已退役插件的配置。

## 影响

目录现在每个所有者只有一个可编辑界面，Create 面板的设置表单成为 `workspaceDir` 与 `vectcutDir` 的唯一入口。被删除的槽位、卡片组件与文案键不再留下会漂移的第二视图，因此日后某个功能改动其目录归属时只需改一张表单，而不是表单加一行卡片。VectCut 保留了全部对外可见名称（13 个 `vectcut_*` 工具、`aipdd-vectcut` 技能、`$DSH_HOME/awbotdsh-vectcut` 默认根目录、仅暴露 `aipdd_drama_*` 的 MCP 桥），同时卸下了插件身份：少一条 bundle 记录、一处 profile 钉定、一个市场条目和一条要三处对齐的版本线。退役的 `awbotdsh-vectcut.root` 键有意不读取、不迁移，把草稿放在其它磁盘的用户重选一次即可。
