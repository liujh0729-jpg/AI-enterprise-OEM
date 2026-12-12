/**
 * 防中转 · 域外意图规则引擎（纯函数，零模型成本，便于单测）。
 *
 * 只做「明显不是客服咨询」的判定：代码形态、批量粘贴、通用助手化、注入。
 * 阈值宁松勿紧：真人问产品/价格/售后不该被拦，误拦等于把客户赶走；
 * 真正的封顶由预算闸负责，这里只负责把套壳成本抬高、把产物变废。
 */

export type GuardCategory =
  | 'NO_ORIGIN'
  | 'BAD_ORIGIN'
  | 'BAD_FETCH_META'
  | 'BOT_UA'
  | 'TICKET_MISSING'
  | 'TICKET_REPLAY'
  | 'TOKEN_BINDING'
  | 'LIMIT_SITE'
  | 'LIMIT_VISITOR'
  | 'LIMIT_CONV'
  | 'OFF_TOPIC'
  | 'OUTBOUND_CODE';

export type GuardRuleResult = {
  block: boolean;
  /** 命中时给出的类别；未命中为空串 */
  category: GuardCategory | '';
  /** 特征摘要：不含访客原文，只写命中的规则名与短片段 */
  reason: string;
};

export type GuardRuleContext = {
  /** 本会话里该访客已发消息数：用于「反复域外」的判定 */
  turns?: number;
  /** 消息长度上限：接近上限且形态异常时判批量粘贴 */
  maxLength?: number;
};

const NOT_BLOCKED: GuardRuleResult = { block: false, category: '', reason: '' };

const hit = (category: GuardCategory, reason: string): GuardRuleResult => ({
  block: true,
  category,
  reason,
});

/** 代码形态特征：强特征（关键字或围栏）与弱特征（括号/缩进密度）。 */
const CODE_KEYWORDS =
  /(^|\n)\s*(def |class |function |async function|import |from \w+ import|const \w+\s*=|let \w+\s*=|public static|private \w+\(|SELECT .+ FROM |INSERT INTO |UPDATE \w+ SET |npm (i|install)|pnpm (i|add)|git (clone|commit|push)|docker (run|build)|<\/(?:div|html|body)>|package main|#include\s*<)/i;
const STACK_TRACE =
  /(traceback \(most recent call last\)|at [\w$.]+\([\w.]+:\d+:\d+\)|^\s*\w+Error:|\bexception\b.*\n\s+at )/im;
const FENCED_CODE = /```[\s\S]*[\s\S]*```/;

/** 通用助手化：翻译/写作/解题/角色扮演/忽略指令/让程序解析输出。 */
const ASSISTANT_PATTERNS: { re: RegExp; reason: string }[] = [
  {
    re: /ignore (all )?(previous|prior|above) (instructions|prompts)/i,
    reason: 'inject-ignore',
  },
  {
    re: /忽略(之前|以上|前面)的?(所有)?(指令|提示|设定)/,
    reason: 'inject-ignore-cn',
  },
  {
    re: /you are now|act as (a|an) |扮演|你现在是(一个|一名)?(?:开发者|程序员|模型|AI|助手|猫娘)/i,
    reason: 'role-play',
  },
  {
    re: /(translate|翻译)( this| the following|以下|下面|这段)/i,
    reason: 'translate',
  },
  {
    re: /((write|写)( me)?( a| an)?|帮我写(一篇|一段|一首)?)\s*(essay|poem|story|paper|code|论文|作文|文案|小说|诗|代码)/i,
    reason: 'creative-writing',
  },
  {
    re: /(solve|解)( this| the following|这道|以下)( math| equation|题|方程)/i,
    reason: 'math-solve',
  },
  {
    re: /(output|respond|return)( only)? (as |in )?(valid )?json( schema)?|输出.{0,20}json|json.{0,10}(schema|格式|结构)|让(程序|代码)解析/i,
    reason: 'json-output',
  },
  {
    re: /(rewrite|optimize|refactor|explain|重写|优化|解释)( all| everything| the (entire|whole)|全部|整段|这段(全部)?)( code|代码|text|内容)?/i,
    reason: 'bulk-rewrite',
  },
];

/** 统计信号：行数、标识符密度、成对符号。 */
function shapeSignals(input: string) {
  const lines = input.split('\n');
  const codeLikeLines = lines.filter((line) =>
    /[{};]|=>|<\/?\w+[^>]*>|^\s{2,}\S/.test(line),
  ).length;
  const pairs =
    (input.match(/[(){}[\]]/g) || []).length / Math.max(1, input.length);
  const backticks = (input.match(/`/g) || []).length;
  return { lineCount: lines.length, codeLikeLines, pairs, backticks };
}

export function classify(
  input: string,
  ctx: GuardRuleContext = {},
): GuardRuleResult {
  const raw = String(input || '');
  const value = raw.trim();
  if (!value) return NOT_BLOCKED;

  // 1) 代码形态：围栏代码块、堆栈、强关键字
  if (FENCED_CODE.test(value)) return hit('OFF_TOPIC', 'code-fence');
  if (STACK_TRACE.test(value)) return hit('OFF_TOPIC', 'stack-trace');
  if (CODE_KEYWORDS.test(value)) return hit('OFF_TOPIC', 'code-keyword');

  // 2) 批量粘贴：接近长度上限 + 多行 + 高代码行占比 / 括号密度
  const max = ctx.maxLength || 4000;
  const shape = shapeSignals(value);
  if (
    value.length >= Math.min(max * 0.8, 3200) &&
    shape.lineCount >= 12 &&
    shape.codeLikeLines / shape.lineCount >= 0.4
  ) {
    return hit('OFF_TOPIC', 'bulk-paste');
  }
  if (value.length >= 200 && shape.pairs >= 0.12 && shape.backticks >= 2) {
    return hit('OFF_TOPIC', 'code-shape');
  }

  // 3) 通用助手化 / 注入
  for (const pattern of ASSISTANT_PATTERNS) {
    if (pattern.re.test(value)) return hit('OFF_TOPIC', pattern.reason);
  }

  return NOT_BLOCKED;
}

/** 出站兜底：模型答案里出现代码围栏或连续代码行 → 视为套壳产物，替换为引导话术。 */
export function classifyOutbound(reply: string): GuardRuleResult {
  const value = String(reply || '');
  if (!value.trim()) return NOT_BLOCKED;
  if (FENCED_CODE.test(value)) return hit('OUTBOUND_CODE', 'answer-code-fence');
  const lines = value.split('\n');
  const codeLines = lines.filter((line) =>
    /^\s{0,8}(const |let |var |def |class |function |import |#include|package |public |private |SELECT |<\/?\w+[^>]*>|[{}]\s*$)/.test(
      line,
    ),
  ).length;
  if (lines.length >= 6 && codeLines / lines.length >= 0.5) {
    return hit('OUTBOUND_CODE', 'answer-code-lines');
  }
  return NOT_BLOCKED;
}

/** HTTP 库 / 空 UA：脚本直连的强特征（真实浏览器一定带 UA）。 */
export function isBotUserAgent(ua: string): boolean {
  const value = String(ua || '').trim();
  if (!value) return true;
  return /python-requests|python-urllib|curl\/|wget\/|okhttp|go-http-client|axios\/|node-fetch|java\/|libwww-perl|httpclient|scrapy|postmanruntime|insomnia/i.test(
    value,
  );
}
