# AWBotDSH 市场

[English](README.md) | 中文

`@aipdd/dsh-awbotdsh-market`

## Summary

AWBotDSH 的插件与技能市场：从随包目录、发布索引与 GitHub releases 搜索并安装 DSH 插件，安装 SkillHub 技能，并在客户端提供市场、MCP Hub 与应用中心。

## 市场数据源

插件页把三个来源合并成一个列表，优先级从高到低：

1. **GitHub releases**（`githubReleasesUrl`，默认 `https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases`）：先读 GitHub releases API（`githubApiUrl`），失败再读 `<githubReleasesUrl>/latest/download/plugins-index.json`。发布资产里形如 `<包名>-<版本>.tgz` 的文件会成为条目，spec 为 `<release 下载地址>/<资产名>`；已经发布的 `plugins-index.json` 载荷也直接接受。
2. **远程目录**（`catalogUrl`）：随发布一起提供的 `plugins-index.json` 或完整 `catalog.json`。
3. **随包目录**：本包自带的 `catalog.json`。

同一插件只保留一行，且高优先级来源胜出，即使它的版本更低：GitHub releases 覆盖目录行，远程目录行只在版本更新时覆盖随包行。行先按来源优先级、再按目录内顺序排列，反复加载不会改变顺序。

**容错。** GitHub 经常访问不通。GitHub 拉取失败或超时不会阻塞页面：随包与远程目录立即渲染，GitHub 的错误只显示为一行不显眼的提示，宿主在后台按指数退避重试（`10s·2^n`，上限由 `githubRetryMinutes` 控制）。GitHub 一旦可访问，列表就重新合并，GitHub 条目排在最前。

**缓存。** 每个来源把归一化后的条目缓存在 `$DSH_HOME/awbotdsh-market/`（`catalog-cache.json`、`github-catalog-cache.json`）；刷新失败时回退到缓存，并发读取共享同一次请求。

**加载。** 第一个回答返回前，面板显示骨架屏：3 列网格里 6 张与真实卡片同尺寸的占位卡，复用已有的 `adm-*` 类名与 CSS 变量。目录数据先到就先显示，GitHub 数据后到时插在最前面。

## 技能安装

安装 SkillHub 技能时下载其 zip 并安装到 `$DSH_HOME/skills/<slug>`。安全检查会扫描 `SKILL.md` 中的高风险模式（递归删除、下载即执行、反弹 shell、云元数据地址、硬编码私钥、磁盘破坏），并把每一处命中作为 `warnings` 写进安装结果。**命中不会阻止安装**：技能照常安装，客户端在详情弹层与状态栏里显示命中的规则名，因此 `rm -rf "$TMPDIR"` 这类正常的临时目录清理不会让技能无法安装。导入本地 zip 或 Markdown 技能时执行同一套扫描。

## 配置

`awbotdsh-market` 命名空间：

| 键 | 默认值 | 含义 |
|---|---|---|
| `apiBase` | `https://api.skillhub.cn` | SkillHub API 地址 |
| `webBase` | `https://skillhub.cn` | SkillHub 站点 |
| `skillsDir` | `$DSH_HOME/skills` | 技能安装目录 |
| `profile` | `desktop` | 插件安装目标 profile |
| `timeoutMs` | `20000` | 上游请求超时（毫秒） |
| `userAgent` | `AWBotDSH-Market/0.1` | 请求 UA |
| `catalogUrl` | 发布的 `plugins-index.json` | 远程目录地址 |
| `catalogCacheMinutes` | `30` | 远程目录缓存分钟数 |
| `catalogAllowedSpecs` | 发布下载前缀 | 允许的 spec 前缀，逗号分隔 |
| `githubReleasesUrl` | `https://github.com/liujh0729-jpg/AI-enterprise-OEM/releases` | 最高优先级数据源 |
| `githubApiUrl` | 该仓库的 GitHub releases API | 在发布索引之前尝试的 API 地址 |
| `githubCacheMinutes` | `30` | GitHub 目录缓存分钟数 |
| `githubRetryMinutes` | `5` | 失败后后台重试的最长间隔（分钟） |

## Model Experience

### Market tool results

#### What the model sees

市场工具返回插件与技能行 `{ name, version, description, tags, spec, installed }`。GitHub 目录除了为这些行贡献条目外，不增加任何模型可见字段。

#### Token effect

只有 Agent 调用市场工具时：请求增加该工具的结果。插件对普通请求不增加任何内容。

#### KV Cache effect

不破坏复用：插件只追加工具结果，从不改写此前的请求 token。

## Known Limitations and Deferred Work

- GitHub releases API 无 token 时会被限流；插件依赖备用索引与退避重试，而不是做鉴权。
- 只在 GitHub 出现的条目在发布索引提供描述与标签之前，描述与标签为空。
- 插件页分两次请求加载（`plugins.searchLocal`，随后 `plugins.search`）；骨架屏在第一个回答到达后消失。
