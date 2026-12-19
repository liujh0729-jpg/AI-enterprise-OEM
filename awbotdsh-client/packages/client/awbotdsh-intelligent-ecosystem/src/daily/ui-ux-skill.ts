export const UI_UX_SKILL_NAME = 'ui-ux-pro-max'

export const UI_UX_SKILL_DESCRIPTION = 'UI/UX Pro Max 设计知识库：为页面、应用、原型和代码生成选择合适的风格、配色、字体、布局模式、UX 规则与技术栈最佳实践。'

export const UI_UX_SKILL_WHEN_TO_USE = '当用户要求设计、美化、改版页面/应用/原型，编写前端界面代码，或需要配色、字体、布局、图表、图标、动效与可访问性建议时使用。'

export const UI_UX_SKILL_CONTENT = `# UI/UX Pro Max 设计知识库（随包内置 v2.15.0，MIT）

本技能把 UI/UX Pro Max 的设计数据打包在插件内，离线即可检索，无需联网或 Python：
- 产品类型 194、配色 194、风格 89、字体配对 74、Google Fonts 1934、UX 规则 141、落地页模式、图表、图标、动效、React/Web 性能规则；
- 23 个技术栈规则（react、nextjs、vue、svelte、astro、swiftui、react-native、flutter、nuxtjs、nuxt-ui、html-tailwind、shadcn、jetpack-compose、threejs、angular、laravel、javafx、wpf、winui、avalonia、uno、uwp、pyside6-qss）；
- 参考文档 \`ui-ux-pro-max/references/quick-reference.md\` 与 \`pro-rules.md\`。

## 工作流
1. **先取设计系统**：根据用户需求（中英文均可）调用 \`daily_ui_ux\`：
   - \`action=design_system\`，传 \`query\`（产品/页面描述）、可选 \`projectName\`、\`density\`（后台/仪表盘 7-9，展示页 3-5）；
   - 输出包含视觉风格、主色/辅助色/中性色/语义色、字体配对、布局模式、避免项、CSS Design Tokens 与交付检查清单。
2. **写代码 / 生成原型时**：
   - 页面或原型生成走 \`daily_prototype_design\`（会自动注入设计约束）；编写前端代码前调用 \`action=guidance\`，把返回的设计规范写入任务上下文；
   - 将设计系统里的 CSS 变量写入全局样式/主题文件，不要在各组件里硬编码颜色和字号；
   - 用 \`action=search\` 与 \`domain\`（style/color/typography/product/ux/landing/chart/icons/gsap/react/web/google-fonts/reasoning）或 \`stack\`（如 react、vue、flutter、html-tailwind）补充具体问题；
   - 需要模式规则时用 \`action=reference\` 检索 quick-reference / pro-rules。
3. **落地要求**：
   - 语义化 token、对比度 ≥ 4.5:1（大字/图形 ≥ 3:1），可见 focus/hover/active/disabled 状态；
   - 移动端触控目标 ≥ 44px、间距遵循 4/8px 节奏，375/768/1024/1440 无横向滚动；
   - 表单有 label、就近错误与 loading；补齐空/加载/错误状态；动画 150-300ms 且尊重 \`prefers-reduced-motion\`；
   - 图标使用统一 SVG 体系，不使用 emoji 当结构图标；图标按钮加 aria-label；
   - 技术栈规则优先于通用建议，产品既定品牌色/现有设计系统优先于自动生成色板。

## 工具与数据
- 工具：\`daily_ui_ux\`（延迟加载），\`action=catalog\` 可查看数据量。
- 数据目录：\`ui-ux-pro-max/data/*.csv\`、\`ui-ux-pro-max/data/stacks/*.csv\`、\`ui-ux-pro-max/references/*.md\`。
- 不要一次把大量 CSV 或参考文档整篇复制到回复里，只返回与当前设计任务相关的精简结论。
`
