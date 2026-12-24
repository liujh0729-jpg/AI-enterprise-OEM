# AWBotDSH（AIPDD）插件 UI 规范

适用范围：`awbotdsh-*` 全部插件的设置分区与独立面板（浏览器、音视频、供需、智慧分析、知识库、营销、小世界、AIPDDCut、插件市场、API 与平台连接）。

## 1. 原则

1. **一个视觉体系**：插件不得自造颜色、圆角、阴影、间距与字体层级；一律使用主机设计令牌与 `ui-primitives` 组件。
2. **跟随客户端主题**：默认与客户端深浅色一致；浅色主题就是客户端浅色（白底 + 细边框 + 黑色主按钮），深色主题沿用客户端深色令牌。
3. **设置页是表单，不是宣传页**：标题 → 说明 → 分区卡片；一屏内可完成操作，不放大段宣传文案与多级嵌套卡片。
4. **状态可行动**：加载/空/错误/禁用都要说明下一步；错误先区分“前置条件缺失”和“执行失败”。
5. **复用优先**：`@deepseek-ai/dsh-client-ui-primitives` 已有 `Button`、`Input`、`Switch`、`SegmentedTabs`、`Tag`、`Pill`、`StateDot`、`Toast`、`Modal`、`SettingsForm` 等，禁止复制同类控件样式。

## 2. 主题契约

### 2.1 宿主主题来源

- 客户端把当前外观写在 `document.body[data-ds-dark-theme]`（布尔属性），语义令牌 `--dsw-alias-*` 由 `ui-theme` 注入。
- React 设置分区、Modal、Toast **自动继承**这些令牌；插件组件只允许引用 `var(--dsw-alias-*)` 与 `var(--dsw-radius-*)`、`var(--dsw-shadow-*)`，不得写死色值（`#hex`、`rgba()` 仅允许用作 `color-mix()` 的透明基）。

### 2.2 独立面板（iframe）

面板与宿主同源，但样式隔离，需要显式传主题：

- 宿主在 iframe `ready` 消息后、以及客户端主题切换时发送：
  ```json
  { "type": "awbotdsh:theme", "appearance": "light" | "dark", "source": "client" | "override" }
  ```
- 面板收到后设置 `document.documentElement.dataset.theme = appearance`，CSS 只按 `[data-theme="dark"]` 切换令牌；默认 `dark`（兼容旧版本）。
- 面板内部只用 `--ab-*` 语义变量（见 2.4），不直接引用宿主变量（跨文档不可靠）。

### 2.3 每个插件的外观设置

- 插件 Config 增加 `appearance: 'follow' | 'light' | 'dark'`，默认 `follow`。
- `follow` = 跟随客户端；`light` / `dark` = 该插件面板与此插件设置分区强制浅/深。
- 设置页外观控件用 `SegmentedControl`（跟随客户端 / 浅色 / 深色），放在设置分区标题右侧。
- React 分区强制主题时，在分区根节点加 `data-appearance="light|dark"` 并复用宿主浅/深令牌快照（由 `host-kit` 提供一份 `theme.css` 作用域定义），不得逐组件写两套颜色。

### 2.4 面板语义变量（`--ab-*`）

| 变量 | 深色 | 浅色 |
|---|---|---|
| `--ab-bg` | `#151517` | `#ffffff` |
| `--ab-surface` | `#232324` | `#ffffff` |
| `--ab-surface-2` | `#2c2c2e` | `#f5f6f7` |
| `--ab-border` | `rgba(255,255,255,.16)` | `rgba(0,0,0,.12)` |
| `--ab-text` | `#f5f7fa` | `#0f1115` |
| `--ab-text-2` | `#b7bcc2` | `#61666b` |
| `--ab-text-3` | `#8d9299` | `#979da6` |
| `--ab-primary` | `#f5f7fa` | `#0f1115` |
| `--ab-primary-text` | `#0f1115` | `#ffffff` |
| `--ab-success` / `--ab-warning` / `--ab-danger` | `#22c55e` / `#f5a623` / `#ef4444` | 同左 |
| `--ab-radius-sm/md/lg` | `6px / 10px / 14px` | 同左 |
| `--ab-shadow` | `0 10px 24px rgba(0,0,0,.32)` | `0 10px 24px rgba(15,17,21,.08)` |

现有面板的 `#282828`、`#1a1b20` 等硬编码值迁移到上表；浅色下不得保留深色描边或深色画布。

## 3. 布局

- 设置分区内容：`max-width: 920px`，纵向 `gap: 16px`，左右内边距 `4px`；由宿主容器负责滚动，插件不再叠加全高滚动区。
- 页面头：标题 `17px / 600`，说明 `12px / 1.6`，右侧只放一个状态或主操作。
- 分区卡片：`background: var(--dsw-alias-bg-layer-1)`，`border: 1px solid var(--dsw-alias-border-l3)`，`radius: var(--dsw-radius-lg)`，内边距 `16px`，卡片间距 `12px`；禁止卡片套卡片。
- 分段导航（页签）：`SegmentedTabs`（宽度贴合内容或整宽两选一），轨道 `bg-layer-1` + 内边距 `3px`，选中项 `bg-layer-2` + `border-l3` + `shadow-lv1`；禁止把页签画成输入框样式的整圈边框。
- 表单：两列网格 `repeat(auto-fit, minmax(220px, 1fr))`，标签 `11px / 500 / secondary` 在控件上方；主操作单独一行右对齐；同一卡片只允许一个主按钮。
- 列表行：最小高度 `44px`，分隔线 `border-l3`，右侧操作按钮 `sm` 尺寸；元信息一行、导航输入框独占一行。
- 弹窗：使用 `Modal`；内容宽度 `min(620px, 100%)`；危险操作必须二次确认并说明后果。

## 4. 排版与控件

- 字号：分区标题 17/600；卡片标题 13/600；正文与输入 12–13；辅助 11–12。行高 1.5–1.6。
- 按钮：`Button` primary / outline / ghost；高度 28–32；同一组最多一个 primary。
- 开关：二元状态用 `Switch`，不要用两个按钮模拟；三态以上用 `SegmentedControl`。
- 状态：在线/成功用 `StateDot` 绿色；注意琥珀；失败红色；纯文本状态用 `Tag`/`Pill`。
- 输入校验：就地提示（字段下方 11px 红字），不要只弹 toast。
- 图标：只用 `ui-primitives/icons`，尺寸 14/16/18，与文字基线对齐。

## 5. 文案

- 中英双语由插件 locale 字典持有；数据与键名保持原文。
- 错误结构：`发生了什么 + 为什么 + 下一步点哪里`；禁止裸露上游 JSON 与内部错误码。
- 空态：一句话说明为什么空，并给出主操作（如“新建档案”“到 API 聚合设置绑定 Key”）。

## 6. 验收

每个插件改造后必须通过：

1. 浅色 / 深色 / 跟随三态截图对照，不出现低对比文字与硬编码深色块。
2. 设置分区在 1280×900 与 1024×768 下不横向滚动，表单不断行错位。
3. 键盘可达：页签左右键、按钮焦点环、Modal Escape 关闭。
4. 插件测试与 `tsc` 通过；涉及可视化输出时附一张真实浏览器截图。

## 7. 改造顺序

| 顺序 | 插件 | 现状 | 本轮动作 |
|---|---|---|---|
| 1 | 浏览器（awbotdsh-browser） | 已用令牌，页签/表单/空态层级不统一 | 本规范落地首家 |
| 2 | 音视频（awbotdsh-drama） | 已接入主题消息、外观三态与浅色变量 | 已落地 |
| 3 | 供需（awbotdsh-supply） | 已接入主题消息、外观三态与浅色变量 | 已落地 |
| 4 | 智慧分析（awbotdsh-insight） | 已接入主题消息、外观三态与浅色变量 | 已落地 |
| 5 | API 与平台连接（api-link） | 已统一页头/卡片令牌/通道选择强调 | 首批落地 |
| 6 | 知识库 / 营销 / 小世界 / AIPDDCut / 市场 | 知识库/AIPDDCut 无独立面板；营销、小世界、市场已接入 | 已完成 |