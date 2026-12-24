/**
 * 编程原则（唯一真源）：把 ub-mode 的工程纪律与 UX/IxD 设计规范熔炼进编程工作台。
 * - 以运行时技能注册（ub-mode、ux-ixd-design），Agent 需要时可读取全文；
 * - 注入系统提示，助手在写代码时自动遵守，减少屎山代码、优化客户体验；
 * - 编程卡片「AI 助手」复制任务、弹窗预览与自愈修复提示词都引用这里的同一份文本。
 */

/** 系统提示段落名：ub-mode 工程原则。 */
export const UB_MODE_SECTION_NAME = 'ub-mode'
/** 系统提示段落名：UX/IxD 设计规范。 */
export const UX_IXD_SECTION_NAME = 'ux-ixd-design'

export const UB_MODE_SKILL_NAME = 'ub-mode'
export const UB_MODE_SKILL_DESCRIPTION = '编写或修改代码时遵循精简工程原则：First Make it Work, Then Make it Right, Follow Practice；用领域建模、边界纪律、类型约束与测试行为来减少屎山代码。'
export const UB_MODE_SKILL_WHEN_TO_USE = '当用户要求 /ub-mode 或精简原则、要求实现/修复/重构任何代码、或讨论架构与测试质量时使用。'

export const UX_IXD_SKILL_NAME = 'ux-ixd-design'
export const UX_IXD_SKILL_DESCRIPTION = 'UX & IxD 设计规范（原则层 P / 交互层 I / 规范层 S + 评审表与判废红线）：保证页面可理解、状态完备、反馈闭环、可访问、有设计令牌，优化客户体验。'
export const UX_IXD_SKILL_WHEN_TO_USE = '当用户要求设计、改版、评审页面/应用/后台/AI 类产品的界面与交互，或实现任何前端/桌面/移动端 UI 时使用。'

/**
 * 编程时注入系统提示的 ub-mode 精简原则（中文为主，保留英文原词便于模型对齐）。
 * 完整原文见 UB_MODE_SKILL_CONTENT。
 */
export const UB_MODE_PRINCIPLES = [
  '# ub-mode：编程原则（写代码 / 改代码时始终遵守）',
  '',
  '每次被要求做改动时依次遵循：**First Make it Work → Then Make it Right → Follow Practice**。',
  '',
  '## First Make it Work（先把功能做对）',
  '- Laziness Protocol：一个决策只存在一处；交付能解决问题的最小改动。',
  '- Foundational Thinking：先定对数据结构再写逻辑；先做对所有后续阶段都有帮助的事；有并发写入时不要共享状态。',
  '- TDD：先写会失败的测试，确认它因预期的原因失败，再做让它通过的最小改动；写不出诚实的测试就不写坏测试。',
  '- Redesign From First Principles：不要把新需求硬拧到旧设计上；先想「如果一开始就有它，你会怎么设计」，再分步交付。',
  '- Attack the Premise：共享同一前提的两个修复在同一道门禁上失败时，用一句话写出该前提，数清谁持有不平衡，移除该前提再修。',
  '- Subtract Before You Add：先删复杂度再加东西。',
  '- Outcome-Oriented Execution：瞄准可检查的终态；中间可暂时不可用，但必须已规划且可撤销。',
  '- Build the Lever：不一眼能看出怎么做的工作，先造工具；手工做好一个单元，再让工具对齐它。',
  '- Architecture：',
  '  - Model the Domain：用结构让非法状态无法表达；维护领域术语表；清晰且局部的代码不要乱动。',
  '  - Boundary Discipline：在数据进入处校验，内部信任已校验数据；业务逻辑放在纯函数里。',
  '  - Type System Discipline：让非法值无法写出；外部数据只在入口解析一次；不要用断言/any 让编译器闭嘴。',
  '  - Make Operations Idempotent：重复执行或中途崩溃后重跑，结果一致。',
  '  - Separate Before Serializing Shared State：不需要共享同一可变状态就各自独立；确实需要时只允许一个写方，并由结构强制。',
  '',
  '## Then Make it Right（再把代码做对）',
  '- Fix Root Causes：先复现，再修因；只遮住崩溃的守卫不是修复。',
  '- Sequence work into verifiable units：完成一个小单元并验证，再开始下一个。',
  '- Test Behavior, Not Implementation：测试像用户那样调用代码并检查用户可见结果；如果所有函数都返回空测试仍通过，就把它扔掉。',
  '- Crapper：用 crapper 工具把每个函数的 CRAP 降到 10 以下（拆分或补测试，或两者都做）；考虑 case 分支是否值得精简。',
  '- Dryer：用 dryer 工具消除相似度 ≥ 0.8 的重复代码。',
  '- Mutator：用 mutator 工具覆盖未覆盖代码、杀死幸存变异体、删除死代码。',
  '- Refactoring：先钉住现有行为，再改结构，最后证明行为没变。',
  '',
  '## Practice（工程实践）',
  '- Keep a Log：记录每个动作及原因，完成时汇报。',
  '- Guard the Context Window：主线程保持精简，大块内容交给子代理，只留摘要。',
  '- Worktree Cleanup：确认不再需要后再清理；未提交的改动先等人决定。',
  '- Commit and Push：小步、有序提交，每条说明为什么改、改了什么、如何证明；最后推送到主线。',
  '',
  '> crapper / dryer / mutator / uml-viewer 是外部工具，未随本仓内置；工具不可用时如实跳过并说明，绝不编造验证结果。',
  '> 减少屎山代码的硬性底线：不重复（同一决策只写一处）、不硬编码（常量/配置/令牌集中）、不静默吞错（结构化错误 + 可行动提示）、不留死代码、不小步堆叠补丁而偏离根因。',
  '',
  '完整原文可用技能 ub-mode 查看（在回复中提及「/ub-mode」或本原则时生效）。',
].join('\n')

/**
 * 编程时注入系统提示的 UX/IxD 精简原则，用于优化客户体验。
 * 完整原文见 UX_IXD_SKILL_CONTENT。
 */
export const UX_IXD_PRINCIPLES = [
  '# UX & IxD 设计原则（设计 / 实现 / 评审任何界面时始终遵守）',
  '',
  '规范分三层递进，任一层不通过不进入下一层：**原则层（P）→ 交互层（I）→ 规范层（S）**。',
  '强制用语：**必须** = 不满足即缺陷、阻塞上线；**应当** = 默认执行，偏离需写明理由；**建议** = 优化项。',
  '',
  '## 原则层（P）',
  '- P1 以用户为中心：依据真实用户目标、能力与场景，而非审美、技术便利或内部组织架构；明确目标角色、核心任务、频次、使用环境；先解决高频刚需；禁止「系统里就是这么分的」。',
  '- P2 价值前置：进入页面 3 秒内能回答「这是哪里、我能做什么、我现在处于什么状态」；首屏体现主任务入口；同一视图只允许一个视觉最强的主操作。',
  '- P3 符合心智模型：沿用用户已有概念（购物车、订单、回收站、草稿、标签页），不自创语义；术语与行业用语一致，禁止内部代号外露。',
  '- P4 可预测：不出现点击后与文案不符、同名按钮行为不同、同位置按钮状态不同做不同事。',
  '- P5 容错：破坏性操作可撤销，或二次确认并列影响范围与数量；长表单自动保存草稿；输入自动去首尾空格、大小写/全半角兼容。',
  '- P6 可控与反馈闭环：>1 秒的动作必须有状态反馈，>10 秒必须可中断或后台化；异步/排队/生成类任务暴露中间状态与预计时长。',
  '- P7 效率双轨：默认值与智能预填、最近使用、模板；快捷键、批量操作、高级筛选、可分享的 URL 视图状态。',
  '- P8 上下文适配：桌面端承担批量/复杂配置/多列数据，移动端承担查看/审批/轻量编辑；弱网/离线给出降级方案，禁止白屏或无限 loading。',
  '- P9 信任与透明：涉及费用、权限、数据、对外发布时明示计费口径、数据用途、权限范围、生效时间、不可逆后果；规则变更提前通知。',
  '',
  '## 交互层（I）',
  '- I1 可见性：高频可见、中频有入口、低频可收纳但必须有可发现入口（不依赖长按/右键/悬停作为唯一入口）；可点击元素与静态文本可区分。',
  '- I2 示能：按钮像按钮、输入框有边界、可拖拽有把手、可展开有箭头；不把链接做成按钮样式却执行不一致行为。',
  '- I3 反馈四级（缺一不可）：即时（hover/active/focus ≤100ms）、过程（loading/进度/骨架屏，>3 秒说明在做什么）、结果（发生了什么 + 下一步能做什么）、状态（已选中/已启用/锁定/已过期，持久可见，不依赖一次性 Toast）；就近反馈，全局提示只用于跨页面结果。',
  '- I4 约束优先于报错：能提前拦住的错误不留到提交后；不可用选项置灰并说明原因；限制输入类型与格式；依赖前置条件时禁用并给出达成路径。',
  '- I5 映射：控件与控制对象直观对应；禁止用开关表达三态以上或同时控制多个语义。',
  '- I6 分组与层级：接近/相似/闭合与连续；相关元素间距 ≤ 组内间距的 1/2；每屏层级不超过三级（标题 → 主体 → 辅助）。',
  '- I7 导航：全局导航常驻、当前项高亮、深层页面有面包屑；任何页面有返回路径，模态有关闭与遮罩点击关闭；核心任务 ≤ 3 次点击；导航结构不因角色改变位置，只改变可见项。',
  '- I8 表单：标签常驻上方或左侧，禁止 placeholder 代替标签；失焦校验不打断输入，错误紧贴字段并给正确示例；必填项标识；单页建议 ≤ 7 项，超出分步并显示进度；提交失败保留已填内容并聚焦首个错误项。',
  '- I9 输入与设备：移动端热区 ≥ 44×44pt、间距 ≥ 8pt；桌面端全键盘可达（Tab 顺序、Enter 提交、Esc 关闭、焦点可见）；手势与拖拽必须提供等效的可见按钮/非拖拽替代。',
  '- I10 模态与提示：模态仅用于必须确认的高危操作、必须完成的前置填写、不可并行的决策；禁止模态嵌套；禁止模态内只弹 Toast 作为唯一错误提示；Toast 自动消失 ≥ 3 秒且不承载必读信息。',
  '- I11 列表与数据密度：排序、筛选、搜索、空状态、加载状态、错误状态、无结果状态；批量操作先选择后出现并显示已选数量；大数据量分页或虚拟滚动。',
  '- I12 动效：只用于解释空间关系、引导注意、确认操作；微交互 100–200ms，页面过渡 200–300ms，禁止 >500ms 阻塞式动画；遵循「减少动态效果」。',
  '',
  '## 规范层（S）',
  '- S1 设计令牌：所有视觉值来自令牌，禁止散落硬编码（颜色、间距 4 的倍数栅格、圆角、字体、阴影、动效）；正文 ≥ 14px，辅助文字 ≥ 12px。',
  '- S2 状态完备性：交互组件定义默认、悬停、聚焦、禁用、加载；数据组件定义空、错误、部分可用；禁用态说明原因；空状态含一句说明 + 主操作入口。',
  '- S3 文案规范：按钮用动词并带对象；错误文案三段式（发生了什么 + 为什么 + 怎么办），不指责用户；同一概念全文一个词；数字/单位/日期格式统一；失败与扣费场景不用感叹号和拟人化卖萌文案。',
  '- S4 无障碍（WCAG 2.2 AA）：正文对比度 ≥ 4.5:1、大字 ≥ 3:1；颜色不作为唯一信息载体；全键盘可达且焦点可见；图片有 alt、图标按钮有 aria-label、视频有字幕；表单错误用 aria-live 播报；支持系统字号 200%。',
  '- S5 性能即体验：首屏可交互 ≤ 2.5s，操作响应 ≤ 100ms，页面切换 ≤ 300ms；首屏以下资源延迟加载；图片按容器尺寸输出。',
  '- S6 AI 与异步能力专项：AI 输出可编辑、可重试、可撤销，不直接写入不可逆业务字段；生成过程展示进度与预计时长并可取消；不确定内容标注来源或不确定提示；长会话提供历史折叠、归档、清空与上下文占用提示；涉及费用的调用先展示计费口径与预计消耗。',
  '- S7 权限与多角色：无权限功能优先隐藏，其次置灰并说明所需角色与申请路径，同一模块策略统一；角色切换后刷新状态，禁止残留他人数据。',
  '',
  '## 常见判废红线（直接打回）',
  '1. 只交主流程稿，无空/错/加载/无权限状态。2. 用 placeholder 当标签；提交后才统一报错。3. 高危操作无确认无撤销；删除无影响数量提示。4. 关键功能藏在长按、右键、悬停中且无等效按钮。5. 同一概念三种叫法；按钮写「确定」。6. 硬编码颜色与间距，脱离设计令牌。7. 移动端直接缩排后台大表格，热区小于 40pt。8. AI 生成结果直接落库，无编辑、无重试、无来源标注。9. 耗时操作无进度、无取消、无后台化方案。10. 无键盘可达路径，焦点框被移除。',
  '',
  '完整原文（含令牌 JSON、评审表和交付完整性清单）可用技能 ux-ixd-design 查看。',
].join('\n')

/** ub-mode 原文（来自 ub-mode-master/SKILL.md，MIT，原文保留）。 */
export const UB_MODE_SKILL_CONTENT = `# ub-mode

Every time you are asked to make a change follow:
* First Make it Work.
* Then Make it Right.
* Follow Practice

# First Make it Work

## Laziness Protocol

* One decision lives in one place.
* Ship the smallest edit that solves the problem.

## Foundational Thinking

* Get the data shape right before you write the logic.
* Do first whatever helps every later phase.
* If a concurrent writer would matter, do not share state.

## TDD

* Write the failing test before you change the code.
* See it fail for the reason you expect.
* Make the smallest change that makes it pass.
* If an honest test is impractical, do not write a bad one.

## Redesign From First Principles

* Do not bolt a new requirement onto the old design.
* Ask what you would have built if it had been there from the start, think that through, and deliver it in pieces.

## Attack the Premise

* When two fixes that share one premise fail the same gate, write that premise in one sentence and count which actors hold the imbalance.
* Remove the assignment.
* Do not start another fix until you have done that.

## Subtract Before You Add

* Take complexity out before you add anything.

## Outcome-Oriented Execution

* Aim at the end state you can check.
* A break in the middle is allowed when you planned it and can undo it.

## Build the Lever

* If the work is not obvious at a glance, build the tool that does it.
* Do one unit by hand, then make the tool match that unit.

## Architecture

### Model the Domain

* Put the domain in a structure that makes the illegal states impossible.
* Maintain a glossary of domain terms.
* If the code is already clear and local, leave it.

### Boundary Discipline

* Check the data where it enters.
* Inside, trust it.
* Keep the business logic in a pure function.

### Type System Discipline

* Make the illegal value impossible to write.
* Parse outside data once, where it comes in.
* Do not silence the compiler.

### Make Operations Idempotent

* Running it twice, or running it after a crash halfway through, ends in the same state.

### Separate Before Serializing Shared State

* If they do not need the same mutable thing, give each its own.
* If they do, allow one writer, and enforce that in the structure.

# Then Make it Right

## Fix Root Causes

* Reproduce it.
* Fix the cause.
* A guard that only hides the crash is not a fix.

## Sequence work into verifiable units

* Finish one small unit and check it.
* Then start the next.

## Test Behavior, Not Implementation

* The test calls the code the way its user does and checks the result that user would see.
* If the test would still pass when every function returned nothing, throw it out.

## Crapper

* Use the crapper tool
* Reduce each function under  CRAP 10 by splitting it, by testing it, or both.
* Consider whether case statements are worth reducing.

## Dryer

* Use the dryer tool to eliminate duplication that rank 0.8 or above.

## Mutator

* Use the mutator tool
* Cover the uncovered.
* Kill the survivors.
* Delete dead code.

## Refactoring

* Pin what the code does.
* Change the structure.
* Prove the behavior did not change.

# Practice

## Keep a Log

* Keep a log of every action you take and the reason you took it.
* Report that log upon completion.

## Guard the Context Window

* Keep the main thread small.
* Send the bulk elsewhere, and keep the summary.

## Worktree Cleanup

* Find what is safe to remove, confirm nothing still in use needs it, then reclaim the disk.
* Uncommitted work waits for a decision.

## Commit and Push

* Commit often, in small ordered commits.
* Each commit says why, what changed, and how you proved it.
* Push to the main line at the end.

# Companion tools are external

crapper / dryer / mutator / uml-viewer are separate upstream repositories and are
not bundled with this repository. If a tool is unavailable, skip that step and
say so truthfully; never invent verification results.
`

/** UX/IxD 设计规范原文（来源：团队 UX-IxD设计规范 v1.0）。 */
export const UX_IXD_SKILL_CONTENT = `# UX & IxD 设计规范

版本 v1.0 ｜ 生效范围：Web / 移动端 / 桌面端 / 后台与 AI 类产品 ｜ 文档性质：团队执行级规范

---

## 0. 使用说明

本规范分三层，评审时按层递进，任一层不通过则不进入下一层：

1. **原则层（P）**：判断方向对不对，产品经理与设计共同负责。
2. **交互层（I）**：判断行为、状态、反馈是否完备，交互设计师负责。
3. **规范层（S）**：判断视觉、组件、文案、无障碍是否达标，设计与前端共同负责。

强制用语：
- **必须**：不满足即为缺陷，阻塞上线。
- **应当**：默认执行，偏离需在评审记录中写明理由。
- **建议**：优化项，进迭代清单。

---

## 1. 原则层（P）

### P1 以用户为中心
所有设计决策的依据是真实用户目标、能力与使用场景，不是个人审美、技术便利或内部组织架构。
- 必须明确：目标角色、核心任务、任务频次、使用环境（桌面/单手/弱网/噪音环境）。
- 必须区分高频刚需与低频长尾，先解决高频。
- 禁止以"我们系统里就是这么分的"作为信息架构理由。

### P2 价值前置
用户进入任一页面，3 秒内应能回答：这是哪里、我能做什么、我现在处于什么状态。
- 首屏必须体现主任务入口，不得以宣传位、公告、数据看板挤占主操作。
- 主操作在同一视图内只允许一个视觉最强按钮。

### P3 符合心智模型
沿用用户已有的概念与流程（购物车、订单、回收站、草稿、标签页），不自创语义。
- 业务模型特殊时，必须提供一句话解释与示例，而不是要求用户学习。
- 术语必须与用户行业用语一致，禁止内部代号（如"SPU 池""中台配置"）直接暴露给用户。

### P4 可预测
用户能预判操作结果。特殊交互必须提供引导或预览。
- 禁止：点击后跳转目标与文案不符、同名按钮行为不同、同一位置按钮在不同状态做不同事。

### P5 容错
犯错成本必须显著低于任务价值。
- 破坏性操作必须可撤销，或二次确认 + 明确列出影响范围与数量。
- 长表单必须自动保存草稿。
- 输入必须容错：自动去首尾空格、大小写兼容、全半角兼容、粘贴带格式自动清洗。

### P6 可控与反馈闭环
用户始终知道"我在哪、做了什么、接下来会怎样"。
- 任何耗时超过 1 秒的动作必须有状态反馈；超过 10 秒必须有可中断入口或后台化方案。
- 异步、排队、审核、生成类任务必须暴露中间状态与预计时长，禁止黑盒等待。

### P7 效率双轨
新手可上手，专家可提速。
- 必须提供：默认值与智能预填、最近使用、模板。
- 应当提供：快捷键、批量操作、高级筛选、URL 可分享的视图状态。
- 禁止为降低新手门槛而删掉高频用户的批量能力。

### P8 上下文适配
同一功能在不同终端承担不同职责，不得直接等比搬运。
- 桌面端承担批量、复杂配置、多列数据；移动端承担查看、审批、轻量编辑。
- 弱网/离线必须给出降级方案与非空白状态，禁止只显示白屏或无限 loading。

### P9 信任与透明
涉及费用、权限、数据、对外发布时：
- 必须明示：计费口径、数据用途、权限范围、生效时间、不可逆后果。
- 规则变更必须提前通知，不得静默修改。

---

## 2. 交互层（I）

### I1 可见性
- 高频功能必须可见；中频可见入口；低频可收纳，但必须有可发现的入口（不依赖长按、右键、悬停作为唯一入口）。
- 可点击元素与静态文本必须在视觉上可区分。

### I2 示能
控件外观必须暗示其操作方式：按钮像按钮、输入框有边界、可拖拽有把手、可展开有箭头。
- 禁止把链接做成按钮样式却执行跳转新窗口等不一致行为。

### I3 反馈（四级，缺一不可）
1. 即时反馈：hover / active / focus 态，点击即变，≤100ms。
2. 过程反馈：loading、进度、步骤条、骨架屏；超过 3 秒给文案说明在做什么。
3. 结果反馈：成功/失败/部分成功，必须说明"发生了什么 + 下一步能做什么"。
4. 状态反馈：已选中、已启用、锁定、审核中、已过期，状态必须持久可见，不依赖一次性 Toast。

规则：反馈就近原则，作用于哪个元素就在哪个元素附近呈现；全局提示只用于跨页面结果。

### I4 约束优先于报错
能在操作前拦住的错误，不许留到提交后报错。
- 不可用选项置灰并说明原因。
- 输入限制类型与格式（数字键盘、日期选择器、长度计数）。
- 依赖前置条件的操作，未满足时禁用并给出达成路径。

### I5 映射
控件与被控对象的关系要直观：滑杆控制程度、开关控制启停、拖拽调整位置与尺寸。
- 禁止用开关表达三态以上；禁止用单一开关同时控制多个语义。

### I6 分组与层级（格式塔落地）
- 接近：相关元素间距 ≤ 组内间距的 1/2。
- 相似：同类元素样式必须一致。
- 闭合与连续：卡片、分割线、对齐线用于建立结构，不用于装饰。
- 每屏信息层级不超过三级：标题 → 主体内容 → 辅助说明。

### I7 导航
- 位置标识：全局导航常驻，当前项高亮，深层页面给面包屑。
- 出口：任何页面必须有返回路径；模态必须有关闭与遮罩点击关闭（不可关闭的强模态需说明原因）。
- 路径最短：核心任务从首页到达 ≤ 3 次点击。
- 导航结构不得因用户角色不同而改变位置，只改变可见项。

### I8 表单
- 标签常驻在输入框上方或左侧，禁止用 placeholder 代替标签。
- 实时校验：失焦即校验，输入中不打断；错误提示紧贴字段并给出正确示例。
- 必填项必须标识；非必填项数量应尽量压缩。
- 单页字段建议 ≤ 7 项，超出改分步并显示进度。
- 提交失败必须保留已填内容并聚焦到第一个错误项。

### I9 输入与设备
- 移动端点击热区 ≥ 44×44pt，元素间距 ≥ 8pt 防误触。
- 桌面端必须支持键盘：Tab 顺序符合阅读顺序、Enter 提交、Esc 关闭、焦点可见。
- 手势类操作必须提供等效的可见按钮，不得作为唯一入口。
- 拖拽必须提供等效的非拖拽替代（上移/下移、序号输入）。

### I10 模态与提示
- 模态仅用于：必须确认的高危操作、必须完成的前置填写、不可并行的决策。
- 禁止模态嵌套模态；禁止模态内再弹出 Toast 作为唯一错误提示。
- 非阻断提示（Toast）自动消失时间 ≥ 3 秒，且不承载必须阅读的信息。

### I11 列表与数据密度
- 列表必须有：排序、筛选、搜索、空状态、加载状态、错误状态、无结果状态。
- 批量操作必须先选择后出现，且明确显示已选数量。
- 大数据量必须分页或虚拟滚动，禁止一次渲染百条以上造成卡顿。

### I12 动效
动效只承担三种职责：解释空间关系、引导注意、确认操作。
- 时长：微交互 100–200ms，页面过渡 200–300ms，禁止超过 500ms 的阻塞式动画。
- 必须遵循系统的"减少动态效果"设置。
- 禁止用动画掩盖加载延迟或遮挡关键信息。

---

## 3. 规范层（S）

### S1 设计令牌（Design Token）
所有视觉值必须来自令牌，禁止散落硬编码。最小令牌集：

\`\`\`json
{
  "color": {
    "brand": { "primary": "#2563EB", "hover": "#1D4ED8", "active": "#1E40AF" },
    "text": { "primary": "#111827", "secondary": "#4B5563", "disabled": "#9CA3AF", "inverse": "#FFFFFF" },
    "bg": { "canvas": "#F9FAFB", "surface": "#FFFFFF", "hover": "#F3F4F6" },
    "border": { "default": "#E5E7EB", "strong": "#D1D5DB", "focus": "#2563EB" },
    "semantic": { "success": "#16A34A", "warning": "#D97706", "error": "#DC2626", "info": "#0284C7" }
  },
  "space": { "xs": 4, "sm": 8, "md": 16, "lg": 24, "xl": 32, "2xl": 48 },
  "radius": { "sm": 4, "md": 8, "lg": 12, "full": 9999 },
  "font": {
    "family": "PingFang SC, Segoe UI, system-ui",
    "size": { "caption": 12, "body": 14, "bodyLg": 16, "h3": 18, "h2": 20, "h1": 24, "display": 32 },
    "lineHeight": { "tight": 1.3, "normal": 1.6 },
    "weight": { "regular": 400, "medium": 500, "semibold": 600 }
  },
  "shadow": { "sm": "0 1px 2px rgba(0,0,0,.06)", "md": "0 4px 12px rgba(0,0,0,.08)" },
  "motion": { "fast": 150, "base": 240, "slow": 320, "easing": "cubic-bezier(.2,.8,.2,1)" }
}
\`\`\`

- 间距必须落在 4 的倍数栅格上。
- 正文最小字号 14px，辅助文字不小于 12px，禁止用 10px 承载关键信息。

### S2 状态完备性（组件五态）
每个交互组件必须定义：默认、悬停、聚焦、禁用、加载；数据组件还需：空、错误、部分可用。
- 禁用态必须说明原因（tooltip 或辅助文案），不得只置灰。
- 空状态必须包含：一句说明 + 主操作入口（如"去创建"）。

### S3 文案规范
- 按钮用动词，避免"确定/提交"泛化，明确动作对象（"保存草稿""确认删除 3 项"）。
- 错误文案三段式：发生了什么 + 为什么 + 怎么办。禁止指责用户（禁"输入错误"，用"日期需为 YYYY-MM-DD 格式"）。
- 同一概念全文一个词，禁止"账号/账户""登录/登陆"混用。
- 数字、单位、日期格式全局统一，时间明确时区。
- 禁止用感叹号、拟人化卖萌文案处理失败与扣费场景。

### S4 无障碍（对齐 WCAG 2.2 AA）
- 正文对比度 ≥ 4.5:1，大字号 ≥ 3:1；颜色不得作为唯一信息载体（错误必须有图标或文字）。
- 全部交互可键盘完成，焦点顺序与视觉顺序一致，焦点框不得移除。
- 图片有替代文本；图标按钮有 aria-label；视频有字幕。
- 表单错误通过 aria-live 播报；不得依赖自动聚焦跳转打断读屏。
- 支持系统字号放大至 200% 不破版。

### S5 性能即体验
- 首屏可交互 ≤ 2.5s，操作响应 ≤ 100ms，页面切换 ≤ 300ms。
- 首屏以下资源延迟加载；图片按容器尺寸输出，禁止原图直出。

### S6 AI 与异步能力专项
- AI 输出必须可编辑、可重试、可撤销，不得直接写入不可逆的业务字段。
- 生成过程中必须展示进度与预计时长，并提供取消。
- 不确定内容必须标注来源或不确定提示，禁止以确定语气输出。
- 长会话必须提供历史折叠、归档、清空与上下文占用提示。
- 涉及费用的调用必须先展示计费口径与预计消耗。

### S7 权限与多角色
- 无权限功能：优先隐藏，其次置灰并说明所需角色与申请路径。同一模块内策略必须统一。
- 角色切换后页面状态必须刷新，禁止残留他人数据。

---

## 4. 评审表（可直接勾选使用）

评审前置：功能需求说明、页面流程图、全部状态稿（含空/错/加载/无权限）、文案表、埋点方案。

### A. 原则层（任一不通过即打回）
- [ ] 目标角色与核心任务已写明，高频路径已标注
- [ ] 首屏 3 秒可判断"我在哪、能做什么、当前状态"
- [ ] 主操作唯一且视觉最强
- [ ] 术语与用户行业用语一致，无内部代号外露
- [ ] 破坏性操作可撤销或二次确认并列出影响数量
- [ ] 所有 >1s 的动作有反馈，>10s 有可中断或后台化
- [ ] 新手有默认值与引导，专家有批量与快捷键
- [ ] 移动端与桌面端职责已区分，未等比搬运
- [ ] 涉及费用/权限/数据用途处已明示

### B. 交互层
- [ ] 高频功能可见，无"仅长按/仅悬停"入口
- [ ] 组件四类反馈齐备（即时/过程/结果/状态）
- [ ] 错误在提交前被约束拦截，而非事后报错
- [ ] 控件与对象映射直观，开关不超过二态
- [ ] 层级 ≤ 3 级，间距体现分组关系
- [ ] 导航有当前位置标识与明确出口，核心路径 ≤ 3 次点击
- [ ] 表单标签常驻、实时校验、失败保留内容并聚焦首错
- [ ] 移动端热区 ≥ 44pt；桌面端可全键盘操作
- [ ] 模态未嵌套，非阻断提示不承载必读信息
- [ ] 列表具备排序/筛选/搜索/空/加载/错误/无结果
- [ ] 动效 ≤ 500ms，尊重减少动态效果设置

### C. 规范层
- [ ] 视觉值全部来自令牌，无硬编码色值与间距
- [ ] 每个交互组件定义了五态，数据组件定义了空/错/部分
- [ ] 按钮为动词且带对象，错误文案三段式
- [ ] 术语、单位、日期格式全局统一
- [ ] 对比度达标，颜色非唯一信息载体
- [ ] 键盘可达、焦点可见、图标有 aria-label
- [ ] 首屏可交互 ≤ 2.5s，交互响应 ≤ 100ms
- [ ] AI 输出可编辑/重试/撤销，进度可取消，来源有标注
- [ ] 无权限策略在本模块内统一，切换角色后状态刷新

### D. 交付完整性
- [ ] 主流程 + 异常流程 + 空状态 全覆盖
- [ ] 文案表与设计稿逐条对应
- [ ] 埋点覆盖主路径每一步与失败分支
- [ ] 组件已入库，命名与令牌一致

### 结论栏
- 阻塞项（必须修复）：＿＿＿＿
- 建议项（下迭代）：＿＿＿＿
- 评审人 / 日期：＿＿＿＿

---

## 5. 常见判废红线（直接打回，不进入讨论）

1. 只交主流程稿，无空/错/加载/无权限状态。
2. 用 placeholder 当标签；提交后才统一报错。
3. 高危操作无确认无撤销；删除无影响数量提示。
4. 关键功能藏在长按、右键、悬停中，无等效按钮。
5. 同一概念三种叫法；按钮写"确定"。
6. 硬编码颜色与间距，脱离设计令牌。
7. 移动端直接缩排后台大表格，热区小于 40pt。
8. AI 生成结果直接落库，无编辑、无重试、无来源标注。
9. 耗时操作无进度、无取消、无后台化方案。
10. 无键盘可达路径，焦点框被移除。

> （注：部分内容由豆包 AI 生成）`

/**
 * 取 ub-mode 完整原则文本（系统提示 / 提示词 / 预览共用）。
 * @returns ub-mode 原文。
 */
export function ubModePrinciples(): string {
  return UB_MODE_SKILL_CONTENT
}

/**
 * 取 UX/IxD 设计规范完整文本（系统提示 / 提示词 / 预览共用）。
 * @returns UX/IxD 规范原文。
 */
export function uxIxdPrinciples(): string {
  return UX_IXD_SKILL_CONTENT
}

/**
 * 面板预览与任务复制用的一份完整原则载荷。
 * @returns 编程原则、UX/IxD 规范与对应技能名。
 */
export function codingPrinciples(): {
  ubMode: string
  uxIxd: string
  ubModeSkill: string
  uxIxdSkill: string
} {
  return {
    ubMode: UB_MODE_PRINCIPLES,
    uxIxd: UX_IXD_PRINCIPLES,
    ubModeSkill: UB_MODE_SKILL_NAME,
    uxIxdSkill: UX_IXD_SKILL_NAME,
  }
}
