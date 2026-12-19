/**
 * Superpowers 研发方法论技能库与计划解析。
 * 概念与流程改编自 obra/superpowers（MIT License, Copyright (c) 2025 Jesse Vincent），
 * 结合编程卡片场景做了中文化与本地化精简，不直接搬运原仓库全文。
 */

export type SuperpowersPhase = 'discover' | 'plan' | 'build' | 'verify' | 'ship'

export interface SuperpowersSkill {
  id: string
  name: string
  nameEn: string
  summary: string
  summaryEn: string
  phase: SuperpowersPhase
  triggers: string[]
  content: string
}

export const SUPERPOWERS_SKILLS: readonly SuperpowersSkill[] = [
  {
    id: 'using-superpowers', name: '方法论总览', nameEn: 'Using Superpowers', phase: 'discover',
    summary: '任何创意或编码任务开始前，先判断该用哪条研发流程，并遵守质量门禁。',
    summaryEn: 'Choose the right engineering workflow before any creative or coding work, and follow its quality gates.',
    triggers: ['开始新任务', '需求不清', '不确定先做什么'],
    content: [
      '核心原则：先判断任务类型，再选择流程；不要一上来就写代码。',
      '流程选择：',
      '1. 小改动且结果明确：直接实现并补充验证；',
      '2. 非平凡功能或行为变更：先头脑风暴 → 写设计说明 → 用户确认 → 写实施计划 → 执行；',
      '3. 遇到报错或异常：先系统化调试找根因，再做修复；',
      '4. 准备宣布完成或提交：先完成前验证，拿出新鲜证据。',
      '执行纪律：计划存在时按任务推进；每个任务以可验证交付物结束；发现歧义时优先记录决策而不是阻塞。',
    ].join('\n'),
  },
  {
    id: 'brainstorming', name: '头脑风暴与需求澄清', nameEn: 'Brainstorming', phase: 'discover',
    summary: '写代码前先弄清用户真正想要什么、为什么，以及边界与取舍。',
    summaryEn: 'Find out what the user actually wants and why before writing any code.',
    triggers: ['新功能', '改行为', '需求模糊', '多种实现路线'],
    content: [
      '核心原则：先把问题问清楚，再决定做什么；不要用实现速度掩盖需求不确定性。',
      '步骤：',
      '1. 先看已有项目与上下文，能自己查到的不要问；',
      '2. 用平实语言复述你理解的目标、对象和成功标准，让用户可纠正；',
      '3. 只在答案会改变方案时提问，一次一个；能提出选项时说明取舍与推荐；',
      '4. 列出 2-3 种可行路线及取舍，给出推荐方案；',
      '5. 写短设计说明：目标、非目标、方案、关键约束、验收标准；',
      '6. 用户确认设计后再进入 writing-plans。',
      '禁止：需求未确认就开始大改；把假设写成既定事实；一次抛出大量问卷式问题。',
    ].join('\n'),
  },
  {
    id: 'writing-plans', name: '编写实施计划', nameEn: 'Writing Plans', phase: 'plan',
    summary: '把已确认设计拆成给陌生工程师也能执行的小任务，含文件、接口与测试。',
    summaryEn: 'Turn an approved design into bite-sized executable tasks with files, interfaces and tests.',
    triggers: ['设计已确认', '多步骤任务', '需要分派执行'],
    content: [
      '核心原则：计划只写执行者无法自行决定的内容；每一步只有一个可检查结果。',
      '计划结构：',
      '1. 标题、目标、架构、技术栈、关联设计说明；',
      '2. 全局约束（版本、依赖、命名、文案等精确值）；',
      '3. 重点复查项（最可能出错的输入或失败模式）；',
      '4. 任务列表：每个任务写清目标、涉及文件（创建/修改/测试）、接口依赖与产出；',
      '5. 每个任务按 RED → GREEN → REFACTOR → 验证 → 提交拆分步骤。',
      '规则：YAGNI、DRY；文件名与函数签名要一致；禁止写“处理边界情况”这类无决定步骤；',
      '自检：需求覆盖、步骤粒度、类型/命名一致性、复查项有测试、计划长度与需求相称。',
    ].join('\n'),
  },
  {
    id: 'executing-plans', name: '按计划内联执行', nameEn: 'Executing Plans', phase: 'build',
    summary: '在当前会话按计划逐任务实现，用任务清单与 TDD 作为门禁，最后统一审查。',
    summaryEn: 'Execute the plan task-by-task inline with TDD gates and a final whole-branch review.',
    triggers: ['计划已确认', '无子代理工具', '选择内联执行'],
    content: [
      '核心原则：计划已经完成了思考，执行阶段按计划推进，不随意改设计。',
      '步骤：',
      '1. 读取计划与设计说明，确认当前任务验收标准与测试命令；',
      '2. 标记任务进行中，保留起始提交作为评审基线；',
      '3. 严格走 RED（先写失败测试并看到失败）→ GREEN（最小实现通过）→ REFACTOR；',
      '4. 完成验证命令并通过后，把证据（命令、退出码、输出摘要）记录到任务；',
      '5. 遇到计划缺陷或冲突时记录决策，不要静默偏离；',
      '6. 所有任务完成后做一次整分支审查与完成前验证。',
      '禁止：没有失败测试就写生产代码；测试失败仍标记完成；跳过后把“应该通过了”当证据。',
    ].join('\n'),
  },
  {
    id: 'subagent-driven-development', name: '子代理驱动开发', nameEn: 'Subagent-Driven Development', phase: 'build',
    summary: '每个任务交给全新上下文的实现者与审查者，降低交叉污染，最后整分支复查。',
    summaryEn: 'Use a fresh implementer and reviewer per task, then one broad final review.',
    triggers: ['任务相互独立', '需要高质量隔离执行', '计划已拆分'],
    content: [
      '核心原则：每个任务使用全新上下文；只给任务需要的规格、文件与接口，不继承会话历史。',
      '流程：',
      '1. 为任务写简报：目标、设计/计划引用、文件范围、接口、测试、验收标准；',
      '2. 实现者完成任务并运行验证，记录测试证据；',
      '3. 审查者按规格符合度与代码质量检查改动；',
      '4. 通过后进入下一任务；不通过则修复并重新检查；',
      '5. 全部任务结束后做整分支复审与最终验证。',
      '并行条件：任务之间无共享状态、无顺序依赖时才并行分派；否则顺序执行。',
    ].join('\n'),
  },
  {
    id: 'test-driven-development', name: '测试驱动开发', nameEn: 'Test-Driven Development', phase: 'build',
    summary: '先写失败测试，确认失败原因正确，再写最小实现使其通过，然后重构。',
    summaryEn: 'Write a failing test first, watch it fail correctly, write minimal code to pass, then refactor.',
    triggers: ['新功能', '修复缺陷', '重构', '行为变更'],
    content: [
      '铁律：没有先看到失败的测试，不写生产代码。',
      'RED：写一个最小、命名清晰、测试真实行为的测试；运行测试并确认它是因为缺少功能而失败，而不是语法错误。',
      'GREEN：写刚好让测试通过的最少代码；不提前添加未要求的扩展。',
      'REFACTOR：在测试保持绿色下清理重复、命名与结构。',
      '回归测试：先复现原缺陷 → 修复 → 再确认测试确实由红变绿。',
      '例外：一次性原型、生成代码或配置变更需先征得用户同意。',
    ].join('\n'),
  },
  {
    id: 'systematic-debugging', name: '系统化调试', nameEn: 'Systematic Debugging', phase: 'build',
    summary: '先找根因再修复；症状层面的补丁不算修复。',
    summaryEn: 'Find the root cause before applying any fix; symptom patches are failures.',
    triggers: ['报错', '测试失败', '行为异常', '性能问题'],
    content: [
      '铁律：未完成根因调查前，不提出修复方案。',
      '阶段：',
      '1. 复现并收集证据：完整报错、日志、最小输入、调用路径；',
      '2. 建立假设：基于证据列出最可能原因，并设计能证伪的实验；',
      '3. 二分定位：用最小改动逐层验证，区分直接原因与根因；',
      '4. 修复根因，并检查同类代码是否受同一模式影响；',
      '5. 添加回归测试并验证原始症状消失、其他检查通过。',
      '禁止：凭直觉堆砌防御代码；只看最后一行报错；未复测就宣布修好。',
    ].join('\n'),
  },
  {
    id: 'verification-before-completion', name: '完成前验证', nameEn: 'Verification Before Completion', phase: 'verify',
    summary: '没有新鲜的验证命令输出，就不能宣称完成、修复或通过。',
    summaryEn: 'No completion or pass claims without fresh verification evidence.',
    triggers: ['准备宣布完成', '提交前', 'PR 前', '任务收尾'],
    content: [
      '铁律：证据先于断言。',
      '门禁函数：',
      '1. 明确要证明的结论对应的命令；',
      '2. 当场运行完整命令；',
      '3. 读取完整输出、退出码与失败数量；',
      '4. 输出支持结论才报告通过；否则如实报告实际情况与证据。',
      '常见要求：测试通过需看到 0 failures；构建成功需看到 exit 0；缺陷修复需复现原始症状已通过；',
      '需求完成需逐条对照计划或设计说明；不得用“应该”“大概率”“刚才跑过”代替当前证据。',
    ].join('\n'),
  },
  {
    id: 'requesting-code-review', name: '请求代码审查', nameEn: 'Requesting Code Review', phase: 'verify',
    summary: '功能完成或合并前生成清晰审查包，让审查者聚焦规格符合度与风险。',
    summaryEn: 'Package the diff and context for a focused review before merging or finishing.',
    triggers: ['完成任务', '合并前', '卡住需要新视角'],
    content: [
      '核心原则：尽早、频繁审查，避免问题级联。',
      '审查包内容：任务目标与验收标准、改动范围、相关文件、测试与验证结果、风险与重点复查项。',
      '审查清单：',
      '1. 是否符合设计与计划，有没有漏掉需求；',
      '2. 是否存在边界输入、并发、错误处理、安全问题；',
      '3. 是否有测试盲区或仅通过 mock 的假测试；',
      '4. 是否有不必要的复杂度和重复代码；',
      '5. 验证证据是否真实、完整。',
      '审查者只给有证据、可操作的问题；实现者逐条评估后再修改。',
    ].join('\n'),
  },
  {
    id: 'receiving-code-review', name: '处理审查反馈', nameEn: 'Receiving Code Review', phase: 'verify',
    summary: '面对审查意见先理解与验证技术正确性，再做有依据的修改，避免表演式认同。',
    summaryEn: 'Evaluate review feedback technically before implementing; verify instead of blindly agreeing.',
    triggers: ['收到代码审查意见', '审查建议不清楚', '怀疑建议有误'],
    content: [
      '回应流程：READ 完整阅读 → UNDERSTAND 复述要求或澄清 → VERIFY 对照代码与文档确认 → DECIDE 实施或给出技术理由。',
      '规则：',
      '1. 不在没有评估前机械接受全部建议；',
      '2. 不清楚就只问不理解的那一点；',
      '3. 修完后运行相关验证并回复证据；',
      '4. 与现有架构冲突时直接说明取舍，不为了顺从引入坏设计；',
      '5. 保持技术讨论对事不对人。',
    ].join('\n'),
  },
  {
    id: 'using-git-worktrees', name: '使用 Git 工作树', nameEn: 'Using Git Worktrees', phase: 'ship',
    summary: '需要与主工作区隔离时，使用独立工作树与分支执行任务，避免污染当前检出。',
    summaryEn: 'Use an isolated worktree and branch when a task must not disturb the main checkout.',
    triggers: ['执行计划前需要隔离', '并行任务', '实验性改动'],
    content: [
      '步骤：',
      '1. 先检测是否已经在独立工作树或隔离目录中，避免重复创建；',
      '2. 优先使用本机/宿主提供的工作树能力；没有时再使用 git worktree；',
      '3. 在独立目录创建任务分支（例如 awbotdsh/<slug>），记录路径与基线提交；',
      '4. 任务期间只在该工作树中修改与运行，主工作树保持干净；',
      '5. 收尾时先确认改动已提交/保留，再决定合并或清理；',
      '禁止：用清理命令删除未提交的用户文件；强制删除脏工作树前必须确认。',
    ].join('\n'),
  },
  {
    id: 'finishing-a-development-branch', name: '收尾开发分支', nameEn: 'Finishing a Development Branch', phase: 'ship',
    summary: '实现完成后先验证与检查状态，再给出合并/保留/清理选项，谨慎清理工作树。',
    summaryEn: 'Verify tests and state first, then present integration options and clean up safely.',
    triggers: ['实现完成', '测试通过', '准备合并或收尾'],
    content: [
      '核心原则：验证测试 → 检查环境与改动 → 给出选项 → 执行选择 → 安全清理。',
      '步骤：',
      '1. 运行完整验证命令，确认全部通过并有新鲜输出；',
      '2. 查看 git status/diff，确认没有遗漏或意外文件；',
      '3. 向用户说明当前分支、提交、改动与可选收尾方式（合并、保留分支、清理）；',
      '4. 没有用户确认不删除未提交文件、不强制清理、不推送远端；',
      '5. 记录最终验证证据与后续事项。',
    ].join('\n'),
  },
  {
    id: 'dispatching-parallel-agents', name: '并行分派代理', nameEn: 'Dispatching Parallel Agents', phase: 'build',
    summary: '多个互不依赖的问题可并行调查或实现；每个代理获得独立、自洽的任务简报。',
    summaryEn: 'Dispatch one focused agent per independent problem domain with a self-contained brief.',
    triggers: ['多个独立失败', '多个独立子系统', '可并行调查'],
    content: [
      '适用条件：任务之间没有共享可变状态、没有先后依赖，可独立验证。',
      '委派规则：',
      '1. 一个独立问题域一个代理，避免让多个代理同时修改同一批文件；',
      '2. 简报包含目标、上下文、边界、禁止事项、验收标准与输出格式；',
      '3. 不把主会话历史直接倾倒给代理；只提供完成该任务需要的信息；',
      '4. 收集结果后由主会话验证并整合，不盲信代理“已完成”的报告；',
      '5. 存在依赖或共享资源时改为顺序执行。',
    ].join('\n'),
  },
  {
    id: 'writing-skills', name: '编写技能文档', nameEn: 'Writing Skills', phase: 'plan',
    summary: '把可复用流程写成技能并用 TDD 思路验证：先观察无技能时的失败，再写规则闭合漏洞。',
    summaryEn: 'Author reusable skills with a TDD loop: observe baseline failures, document, retest, refine.',
    triggers: ['沉淀可复用流程', '编写或修改技能', '固化团队规范'],
    content: [
      '核心原则：技能文档也是流程代码，需要用测试与失败案例验证。',
      '步骤：',
      '1. 明确技能触发条件与适用边界；',
      '2. 构造压力场景，观察没有技能时代理常见的错误行为；',
      '3. 写出简短、可执行、可检查的规则与步骤，突出铁律和反模式；',
      '4. 用同样场景验证代理行为是否改善；',
      '5. 根据漏洞继续补充边界与反例，保持规则精炼。',
      '结构建议：概述与核心原则、何时使用、步骤、红牌/禁止事项、验证清单。',
    ].join('\n'),
  },
  {
    id: 'diagnosing-superpowers', name: '流程问题诊断', nameEn: 'Diagnosing Superpowers', phase: 'verify',
    summary: '当流程执行走样时，用证据定位发生了什么，而不是凭记忆猜测。',
    summaryEn: 'When the workflow went wrong, reconstruct what happened from evidence instead of memory.',
    triggers: ['流程失效', '重复劳动', '结果偏离计划', '排查耗时过长'],
    content: [
      '核心原则：每个发现都引用具体证据（文件、日志、命令输出），不凭印象下结论。',
      '步骤：',
      '1. 与用户确认现象、期望和影响；',
      '2. 查看计划、任务记录、运行日志、git 改动与验证输出；',
      '3. 按时间线还原关键决策与偏差；',
      '4. 区分流程缺失、规则不清、执行偏差还是环境问题；',
      '5. 给出最小可操作的改进建议，并说明证据位置。',
    ].join('\n'),
  },
]

/** 只展示摘要（列表/选择器用）。 */
export function skillSummaries(): Array<Pick<SuperpowersSkill, 'id' | 'name' | 'nameEn' | 'summary' | 'summaryEn' | 'phase' | 'triggers'>> {
  return SUPERPOWERS_SKILLS.map(({ content: _content, ...rest }) => rest)
}

export function findSkill(id: string): SuperpowersSkill | undefined {
  return SUPERPOWERS_SKILLS.find(skill => skill.id === id)
}

export interface ParsedPlanTask {
  title: string
  description?: string
  files?: string[]
  testCommand?: string
}

/** 从 Markdown 计划里提取任务：支持 `### Task N: ...` 分节与 `- [ ]` 清单。 */
export function parsePlanMarkdown(text: string): ParsedPlanTask[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const sections: ParsedPlanTask[] = []
  let current: { title: string; lines: string[] } | null = null
  const push = (): void => {
    if (!current) return
    const body = current.lines.map(line => line.trim()).filter(Boolean)
    const description = body.filter(line => !/^(?:[-*]\s*)?(?:Create|Modify|Test|Files|文件|测试|Run|运行)[:：]/i.test(line))
      .filter(line => !/^[-*]\s*\[[ xX]\]\s*/.test(line))
      .join('\n')
      .slice(0, 2000)
    const files: string[] = []
    for (const line of body) {
      const matched = line.match(/^(?:[-*]\s*)?(?:Create|Modify|Test|文件|测试)[:：]\s*(.+)$/i)
      if (!matched?.[1]) continue
      for (const part of matched[1].split(/[,，、;；]/)) {
        const file = part.trim().replace(/^`|`$/g, '')
        if (file && !files.includes(file)) files.push(file.slice(0, 200))
      }
    }
    const testLine = body.find(line => /^(?:[-*]\s*)?(?:Run|运行|Test command|测试命令)[:：]\s*/i.test(line))
    const testCommand = testLine ? testLine.replace(/^(?:[-*]\s*)?(?:Run|运行|Test command|测试命令)[:：]\s*/i, '').replace(/^`|`$/g, '').trim().slice(0, 300) : ''
    sections.push({
      title: current.title.slice(0, 200),
      ...(description ? { description } : {}),
      ...(files.length ? { files: files.slice(0, 30) } : {}),
      ...(testCommand ? { testCommand } : {}),
    })
    current = null
  }
  for (const line of lines) {
    const trimmed = line.trim()
    const heading = trimmed.match(/^#{2,4}\s*(?:Task|任务)\s*\d+\s*[:：.\-]?\s*(.*)$/i)
    if (heading) {
      push()
      current = { title: heading[1]?.trim() || `任务 ${sections.length + 1}`, lines: [] }
      continue
    }
    if (current) current.lines.push(line)
  }
  push()
  if (sections.length) return sections.slice(0, 100)
  const checklist = lines
    .map(line => line.match(/^\s*[-*]\s*\[[ xX]\]\s*(.+)$/)?.[1]?.trim() ?? '')
    .filter(Boolean)
  return checklist.slice(0, 100).map(title => ({ title }))
}
