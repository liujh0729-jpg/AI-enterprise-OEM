export const PROTOTYPE_DESIGN_SKILL_NAME = 'prototype-design'

export const PROTOTYPE_DESIGN_SKILL_DESCRIPTION = '原型设计库：152 套设计系统（DESIGN.md + tokens.css）、115 个页面模板（原型/演示等）、craft 设计规则、171 个功能技能与 107 条图片/视频提示词模板，全部随包离线可用。'

export const PROTOTYPE_DESIGN_SKILL_WHEN_TO_USE = '当用户要求设计页面、原型、仪表盘、落地页、演示稿，需要配色/字体/布局参考，或要生成图片/视频提示词时使用。'

export const PROTOTYPE_DESIGN_SKILL_CONTENT = `# 原型设计库（随包内置，数据来自 OpenDesign Apache-2.0）

数据在插件目录 \`design-open/assets/\` 下，离线可查：
- \`design-systems/<id>/DESIGN.md\`、\`tokens.css\`：品牌级设计规范与 CSS token；
- \`design-templates/<id>/SKILL.md\`、\`example.html\`：页面模板与完整范例；
- \`craft/*.md\`：色彩、排版、表单校验、状态覆盖、可访问性、动效等设计规则；
- \`skills/<id>/SKILL.md\`：功能技能（设计评审、文案、动效、品牌提取等）；
- \`prompt-templates/{image,video}/*.json\`：图片/视频生成提示词。

## 工作流
1. 用 \`daily_prototype_library\`（kind=list）浏览，再按 id 读取：
   - \`kind=system, id=stripe\`：设计系统规范与 token；
   - \`kind=template, id=dashboard\`：页面模板与范例 HTML；
   - \`kind=craft, id=color\`：单条设计规则；
   - \`kind=skill, id=<技能>\`：功能技能正文；
   - \`kind=prompt, id=<模板>\`：提示词正文。
2. 新建原型时优先用模板：\`daily_prototype_create\` 传 \`templateId\`（可加 \`systemId\`），模板的 example.html 会成为原生 HTML 页面。
3. 已有原型改版走 \`daily_prototype_design\`：文档绑定了设计系统/模板时，提示词会自动带上规范、token 与 craft 规则。
4. 颜色一律引用设计系统 token（\`var(--…)\`），不要自造色值；提示词模板里 \`{argument name=… default=…}\` 是占位参数，按用户需求替换后再交给生成工具。
`
