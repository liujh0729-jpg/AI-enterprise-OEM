/** 页面步骤：内置指纹浏览器通过 CDP 注入本文件里的 STEP_RUNNER 执行。 */

export type Step =
  | { op: 'fill'; selectors: readonly string[]; value: string }
  | { op: 'click' | 'focus' | 'hover' | 'dblclick' | 'rightclick'; selectors: readonly string[] }
  | { op: 'press'; key?: string; selectors?: string[]; options?: Record<string, unknown> }
  | { op: 'read'; selectors: readonly string[]; mode?: 'last' | 'all' | 'count' | 'text' | 'attribute' | 'markdown' | 'bbox'; attribute?: string; maxChars?: number; main?: boolean }
  | { op: 'wait'; selectors: readonly string[]; gone?: boolean; visible?: boolean; timeoutMs?: number }
  | { op: 'count'; selectors: readonly string[] }
  | { op: 'snapshot'; selectors: readonly string[]; maxElements?: number }
  | { op: 'select'; selectors: readonly string[]; value: string }
  | { op: 'check'; selectors: readonly string[]; checked: boolean }
  | { op: 'submit'; selectors: readonly string[] }
  | { op: 'scroll'; direction?: 'up' | 'down' }
  | { op: 'fingerprint'; selectors: readonly string[]; candidates: number }

export interface SnapshotElement {
  index: number
  tag: string
  type: string
  text: string
  selector: string
  disabled: boolean
  placeholder?: string
  ariaLabel?: string
  href?: string
  checked?: boolean
  value?: string
}

/** 页面元素的有界指纹：属性名到截断后的值。 */
export interface StepFingerprint {
  tag: string
  attributes: Record<string, string>
  text: string
  path: string[]
  parentTag: string
}

/** 一次页面步骤的执行结果，由 CDP 按值返回。 */
export interface StepResult {
  ok?: boolean
  matched?: boolean
  error?: string
  value?: string
  values?: string[]
  truncated?: boolean
  count?: number
  tag?: string
  elapsedMs?: number
  /** read mode=bbox：元素视口矩形，取整并有界。 */
  bbox?: { x: number; y: number; width: number; height: number }
  elements?: SnapshotElement[]
  fingerprint?: StepFingerprint
  candidates?: Array<{ selector: string; fingerprint: StepFingerprint }>
  page?: { url: string; title: string; text: string }
}

// 注入页面的脚本里大量 `catch (_) {}`：被操作的页面是任意第三方 DOM，元素可能
// 在选择后卸载、属性只读或方法被页面覆盖，每一步都只能尽力而为、失败即跳过，
// 不能让单个元素的异常中断整轮读取或操作。
export const STEP_RUNNER = String.raw`async function (step) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clip = (value, max) => String(value == null ? '' : value).slice(0, max);
  const visible = (el) => Boolean(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  // 追问推荐 / 猜你想问 / 工具调用状态 / 联网搜索过程这类节点长在答案容器里面，
  // 整段读 innerText 就会把它们一起当答案，所以读之前先临时藏起来（同一任务内恢复，页面不会闪）。
  // thinking-steps 是文心的「搜索 N 个关键词 / 共参考 N 篇资料 + 参考清单」过程块（实测 2026-11-23，
  // 藏在 div.ai-thinking-steps 里，占答案容器七成以上的长度）；
  // question-closely / cs-question 是文心的追问推荐 chips。
  const NOISE = '[class*="recommend"],[class*="sugges"],[class*="guess"],[class*="chip"],[class*="related"],[class*="follow"],[class*="thinking-steps"],[class*="question-closely"],[class*="cs-question"],[data-testid*="recommend"],[data-testid*="suggest"]';
  const TOOL_LINE = /^\s*[（(]?\s*(正在|已|成功)?\s*(使用|调用|借助)\s*[^。！？\n]{0,24}(工具|服务|插件|搜索|技能)[^。！？\n]{0,16}[)）]?\s*$/;
  // 联网搜索的状态行：站点没把它包进 thinking-steps 时（改版/其他入口）按行兜底剔掉。
  const STATUS_LINE = /^\s*[（(]?\s*(搜索\s*\d*\s*个?关键词|共参考\s*\d+\s*篇资料|搜索关键词[：:].{0,80}|搜索全球\s*\d+\s*篇资料|使用工具\s*\S{0,24})\s*[)）]?\s*$/;
  const hideNoise = (root) => {
    let nodes = [];
    try { nodes = Array.from(root.querySelectorAll(NOISE)); } catch (_) { nodes = []; }
    const saved = nodes.map((el) => el.style.getPropertyValue('display'));
    for (const el of nodes) { try { el.style.setProperty('display', 'none', 'important'); } catch (_) {} }
    return () => { nodes.forEach((el, i) => { try { if (saved[i]) el.style.setProperty('display', saved[i]); else el.style.removeProperty('display'); } catch (_) {} }); };
  };
  const normalize = (value) => clip(value, 40000).split('\n').map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim()).filter((line, i, all) => line || (all[i - 1] || '').length).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const textOf = (el) => {
    if (!el) return '';
    let restore = () => {};
    let raw = '';
    try {
      restore = hideNoise(el);
      raw = el.innerText != null ? el.innerText : (el.textContent || '');
    } catch (_) {
      raw = el.innerText != null ? el.innerText : (el.textContent || '');
    } finally {
      restore();
    }
    // 正文按行剔掉「使用工具 ××」这类状态行。
    return normalize(raw).split('\n').filter((line) => !TOOL_LINE.test(line) && !STATUS_LINE.test(line)).join('\n').trim();
  };
  const matchOne = (selectors) => {
    for (const selector of selectors || []) {
      try { const el = document.querySelector(selector); if (el) return { el, selector }; } catch (_) {}
    }
    return null;
  };
  const matchAll = (selectors) => {
    const seen = new Set(); const out = [];
    for (const selector of selectors || []) {
      try { for (const el of document.querySelectorAll(selector)) { if (seen.has(el)) continue; seen.add(el); out.push(el); } } catch (_) {}
    }
    // 推荐追问 / 猜你想问这类 chips 不是答案本体，直接排除。
    return out.filter((el) => { try { return !(el.closest && el.closest(NOISE)); } catch (_) { return true; } });
  };
  const setNative = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLInputElement ? HTMLInputElement.prototype : null;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && descriptor.set) descriptor.set.call(el, value); else el.value = value;
  };
  const fireInput = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  const fill = (el, value) => {
    try { el.focus(); } catch (_) {}
    if (el.isContentEditable) {
      const selection = window.getSelection(); const range = document.createRange();
      range.selectNodeContents(el); selection.removeAllRanges(); selection.addRange(range);
      let inserted = false;
      try { inserted = document.execCommand('insertText', false, value); } catch (_) {}
      if (!inserted) {
        try { el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: value })); } catch (_) {}
        el.textContent = value;
      }
      try { el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value })); } catch (_) { fireInput(el); }
    } else { setNative(el, value); fireInput(el); }
  };
  const click = (el) => {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
    try { el.focus && el.focus(); } catch (_) {}
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      try { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); } catch (_) {}
    }
    try { el.click && el.click(); } catch (_) {}
  };
  // 指针动作：与 click 一样先滚入视口，再在元素上派发成对的 pointer/mouse 事件。
  // 事件构造取自元素自己的 window（document.defaultView），不依赖全局 window：
  // 注入脚本里的全局 window 在第三方页面与测试环境里未必存在。
  // hover 只发移入/悬停；dblclick 连发两轮按下抬起并带 detail；rightclick 用右键（button=2）
  // 再发 contextmenu，页面靠后者弹出菜单。
  const pointer = (el, kind) => {
    const view = (el.ownerDocument && el.ownerDocument.defaultView) || (typeof window === 'undefined' ? null : window);
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
    try { el.focus && el.focus(); } catch (_) {}
    const fire = (type, init) => { try { el.dispatchEvent(new ((view && view.MouseEvent) || MouseEvent)(type, Object.assign({ bubbles: true, cancelable: true, view }, init))); } catch (_) {} };
    const firePointer = (type, init) => {
      const Pointer = view && view.PointerEvent;
      if (Pointer) { try { el.dispatchEvent(new Pointer(type, Object.assign({ bubbles: true, cancelable: true, view, pointerType: 'mouse' }, init))); return; } catch (_) {} }
      fire(type === 'pointerdown' ? 'mousedown' : type === 'pointerup' ? 'mouseup' : type.replace('pointer', 'mouse'), init);
    };
    if (kind === 'hover') {
      firePointer('pointerover', {});
      firePointer('pointerenter', {});
      fire('mouseover', {});
      fire('mouseenter', {});
      fire('mousemove', {});
      return;
    }
    const button = kind === 'rightclick' ? 2 : 0;
    const rounds = kind === 'dblclick' ? 2 : 1;
    for (let round = 1; round <= rounds; round += 1) {
      firePointer('pointerdown', { button, buttons: button === 2 ? 2 : 1 });
      fire('mousedown', { button, buttons: button === 2 ? 2 : 1, detail: round });
      firePointer('pointerup', { button });
      fire('mouseup', { button, detail: round });
      fire('click', { button, detail: round });
      if (round === 2) fire('dblclick', { button, detail: 2 });
    }
    if (kind === 'rightclick') fire('contextmenu', { button: 2 });
  };
  const bboxOf = (el) => {
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
    // 圆整并夹到有界范围：坐标可正可负（元素在视口外），尺寸只取非负。
    const bound = (value, limit) => Math.max(-limit, Math.min(limit, Math.round(Number(value) || 0)));
    return { x: bound(rect.x != null ? rect.x : rect.left, 100000), y: bound(rect.y != null ? rect.y : rect.top, 100000), width: bound(rect.width, 100000), height: bound(rect.height, 100000) };
  };
  const press = (el, key, options) => {
    const target = el || document.activeElement || document.body;
    const init = Object.assign({ key, bubbles: true, cancelable: true, code: key === 'Enter' ? 'Enter' : undefined }, options || {});
    for (const type of ['keydown', 'keypress', 'keyup']) { try { target.dispatchEvent(new KeyboardEvent(type, init)); } catch (_) {} }
  };
  const selectorOf = (el) => {
    try {
      if (el.id) return '#' + CSS.escape(el.id);
      for (const attr of ['data-testid', 'name', 'aria-label', 'role']) {
        const value = el.getAttribute && el.getAttribute(attr);
        if (value) return el.tagName.toLowerCase() + '[' + attr + '=' + JSON.stringify(value) + ']';
      }
      const parts = [];
      for (let node = el; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
        const tag = node.tagName.toLowerCase();
        const parent = node.parentElement;
        const same = parent ? Array.from(parent.children).filter((item) => item.tagName === node.tagName) : [];
        parts.unshift(tag + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : ''));
      }
      return parts.join(' > ');
    } catch (_) { return ''; }
  };
  // 正文抽取：优先 main/article，否则按「文字量减去链接文字量」挑最像正文的容器，
  // 避免把导航、页脚、侧栏当正文交给模型。
  const textLength = (el) => { try { return (el.innerText || el.textContent || '').length; } catch (_) { return 0; } };
  const mainRoot = () => {
    const candidates = [];
    try { candidates.push(...Array.from(document.querySelectorAll('main,article,[role="main"]'))); } catch (_) {}
    if (candidates.length) return candidates.reduce((best, el) => (textLength(el) > textLength(best) ? el : best));
    const body = document.body || document.documentElement;
    if (!body) return null;
    let best = body;
    let bestScore = 0;
    let pool = [];
    try { pool = Array.from(body.querySelectorAll('div,section,td,article')).slice(0, 400); } catch (_) {}
    for (const el of [body, ...pool]) {
      const text = textLength(el);
      if (!text) continue;
      let linkText = 0;
      try { for (const a of Array.from(el.querySelectorAll('a'))) linkText += textLength(a); } catch (_) {}
      const score = text - linkText * 2;
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return best;
  };
  const MD_SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME|SVG|CANVAS|HEAD|NAV|ASIDE|FOOTER|HEADER|DIALOG|MENU)$/;
  const FENCE = String.fromCharCode(96, 96, 96);
  const TICK = String.fromCharCode(96);
  const mdWanted = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (MD_SKIP.test(String(el.tagName || '').toUpperCase())) return false;
    if (el.getAttribute && (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('role') === 'navigation')) return false;
    if (el.hidden === true) return false;
    return true;
  };
  const mdInlineNode = (el) => {
    const tag = String(el.tagName || '').toUpperCase();
    const inner = mdInline(el);
    const trimmed = inner.trim();
    if (tag === 'A') {
      const href = el.getAttribute ? el.getAttribute('href') : '';
      return href && trimmed ? '[' + trimmed + '](' + href + ')' : inner;
    }
    if (tag === 'IMG') {
      const src = el.getAttribute ? el.getAttribute('src') : '';
      const alt = (el.getAttribute && el.getAttribute('alt')) || '';
      return src ? '![' + alt + '](' + src + ')' : '';
    }
    if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP') return trimmed ? TICK + trimmed + TICK : inner;
    if (tag === 'STRONG' || tag === 'B') return trimmed ? '**' + trimmed + '**' : inner;
    if (tag === 'EM' || tag === 'I') return trimmed ? '*' + trimmed + '*' : inner;
    if (tag === 'BR') return '\n';
    return inner;
  };
  const mdInline = (node) => {
    let out = '';
    for (const child of Array.from(node.childNodes || [])) {
      if (child.nodeType === 3) { out += String(child.nodeValue || '').replace(/\s+/g, ' '); continue; }
      if (child.nodeType !== 1 || !mdWanted(child)) continue;
      out += mdInlineNode(child);
    }
    return out;
  };
  let mdVisits = 20000;
  const mdList = (list, ordered) => {
    const items = [];
    let index = 1;
    for (const li of Array.from(list.children || [])) {
      if (String(li.tagName || '').toUpperCase() !== 'LI' || mdVisits <= 0) continue;
      mdVisits -= 1;
      const inner = mdBlock(li).trim() || mdInline(li).trim();
      if (!inner) continue;
      const marker = ordered ? String(index++) + '.' : '-';
      items.push(inner.split('\n').map((line, i) => (i === 0 ? marker + ' ' + line : '  ' + line)).join('\n'));
    }
    return items;
  };
  const mdTable = (table) => {
    const rows = [];
    let header = true;
    for (const tr of Array.from(table.querySelectorAll('tr')).slice(0, 200)) {
      const cells = Array.from(tr.children || [])
        .map((cell) => mdInline(cell).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim());
      if (!cells.length) continue;
      rows.push('| ' + cells.join(' | ') + ' |');
      if (header) { rows.push('|' + cells.map(() => ' --- |').join('')); header = false; }
    }
    return rows;
  };
  const mdBlock = (node) => {
    const lines = [];
    // 行内内容先攒进缓冲区，遇到块级元素或结束时再落成一行，这样 <p>a <a>b</a> c</p>
    // 里的链接标记不会被逐个子节点丢掉。
    let inline = '';
    const flush = () => {
      const text = inline.replace(/[ \t]+/g, ' ').trim();
      if (text) lines.push(text);
      inline = '';
    };
    const BLOCK = /^(H[1-6]|PRE|HR|BR|UL|OL|BLOCKQUOTE|TABLE|DIV|P|SECTION|ARTICLE|MAIN|LI|DD|DT|FIGURE|FIGCAPTION|ADDRESS|FIELDSET|DETAILS|SUMMARY|TD|TH|CAPTION)$/;
    for (const child of Array.from(node.childNodes || [])) {
      if (mdVisits <= 0) break;
      if (child.nodeType === 3) {
        inline += String(child.nodeValue || '').replace(/\s+/g, ' ');
        continue;
      }
      if (child.nodeType !== 1 || !mdWanted(child)) continue;
      mdVisits -= 1;
      const tag = String(child.tagName || '').toUpperCase();
      if (!BLOCK.test(tag)) {
        inline += ' ' + mdInlineNode(child) + ' ';
        continue;
      }
      flush();
      if (/^H[1-6]$/.test(tag)) {
        const heading = mdInline(child).trim();
        if (heading) lines.push('', '#'.repeat(Number(tag[1])) + ' ' + heading, '');
        continue;
      }
      if (tag === 'PRE') {
        const code = String(child.innerText != null ? child.innerText : child.textContent || '').replace(/\n+$/, '');
        if (code.trim()) lines.push('', FENCE, code, FENCE, '');
        continue;
      }
      if (tag === 'HR') { lines.push('', '---', ''); continue; }
      if (tag === 'BR') { lines.push(''); continue; }
      if (tag === 'UL' || tag === 'OL') { const items = mdList(child, tag === 'OL'); if (items.length) lines.push('', ...items, ''); continue; }
      if (tag === 'BLOCKQUOTE') {
        const quote = mdBlock(child).trim();
        if (quote) lines.push('', ...quote.split('\n').map((line) => '> ' + line), '');
        continue;
      }
      if (tag === 'TABLE') { const rows = mdTable(child); if (rows.length) lines.push('', ...rows, ''); continue; }
      const inner = mdBlock(child).trim();
      if (inner) lines.push(inner);
    }
    flush();
    return lines.join('\n');
  };
  const snapshot = (root) => {
    const nodes = [];
    try {
      nodes.push(...Array.from(root.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"],[tabindex]')).slice(0, 2000));
    } catch (error) {
      // 选择器在第三方页面抛错（极旧 DOM 实现）时按「没有可交互元素」处理，快照仍返回页面文本。
      nodes.length = 0;
    }
    const limit = Math.min(200, Math.max(1, Number(step.maxElements) || 100));
    const elements = [];
    for (const el of nodes) {
      if (elements.length >= limit) break;
      if (!visible(el)) continue;
      const tag = String(el.tagName || '').toLowerCase();
      const type = String(el.getAttribute ? el.getAttribute('type') || '' : '').toLowerCase();
      const item = {
        index: elements.length, tag, type,
        text: clip(textOf(el), 160),
        selector: selectorOf(el),
        disabled: Boolean(el.disabled),
      };
      const placeholder = el.getAttribute && el.getAttribute('placeholder');
      const aria = el.getAttribute && el.getAttribute('aria-label');
      const href = el.getAttribute && el.getAttribute('href');
      const value = type === 'password' ? '' : (el.value == null ? '' : String(el.value));
      if (placeholder) item.placeholder = clip(placeholder, 160);
      if (aria) item.ariaLabel = clip(aria, 160);
      if (href) item.href = clip(href, 500);
      if (type === 'checkbox' || type === 'radio') item.checked = Boolean(el.checked);
      if (value && type !== 'password') item.value = clip(value, 200);
      elements.push(item);
    }
    return { ok: true, matched: true, page: { url: clip(location.href, 2000), title: clip(document.title, 300), text: clip(textOf(root), 20000) }, elements };
  };
  // 自适应定位的页面侧：把命中的元素和同层级候选压成有界指纹，相似度打分在 Host 侧完成。
  const FP_ATTRS = ['id', 'class', 'name', 'type', 'role', 'placeholder', 'aria-label', 'data-testid', 'href'];
  const fpPath = (el) => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) parts.unshift(String(node.tagName || '').toLowerCase());
    return parts;
  };
  const fingerprintOf = (el) => {
    const attributes = {};
    for (const key of FP_ATTRS) {
      const value = el.getAttribute ? el.getAttribute(key) : null;
      if (value) attributes[key] = clip(String(value).replace(/\s+/g, ' ').trim(), 200);
    }
    return {
      tag: String(el.tagName || '').toLowerCase(),
      attributes,
      text: clip(textOf(el), 200),
      path: fpPath(el),
      parentTag: el.parentElement ? String(el.parentElement.tagName || '').toLowerCase() : '',
    };
  };
  const fingerprint = (root) => {
    if (!root) return { ok: false, matched: false, error: '页面没有匹配元素' };
    const original = fingerprintOf(root);
    const depth = original.path.length;
    const pool = [];
    try { pool.push(...Array.from(root.ownerDocument.querySelectorAll(original.tag)).slice(0, 3000)); } catch (_) {}
    const limit = Math.min(200, Math.max(1, Number(step.candidates) || 60));
    const candidates = [];
    const seenSelectors = new Set();
    for (const el of pool) {
      if (candidates.length >= limit) break;
      if (el === root || !visible(el) || fpPath(el).length !== depth) continue;
      const selector = selectorOf(el);
      if (!selector || seenSelectors.has(selector)) continue;
      seenSelectors.add(selector);
      candidates.push({ selector, fingerprint: fingerprintOf(el) });
    }
    return { ok: true, matched: true, fingerprint: original, candidates };
  };
  const op = String(step && step.op);
  if (op === 'snapshot') return snapshot(matchOne(step.selectors)?.el || document.body);
  if (op === 'fingerprint') return fingerprint(matchOne(step.selectors)?.el || null);
  if (op === 'scroll') {
    const up = String(step.direction || '').toLowerCase() === 'up';
    window.scrollBy({ top: (up ? -1 : 1) * Math.round(window.innerHeight * 0.9), behavior: 'instant' });
    return { ok: true, matched: true };
  }
  if (op === 'count') return { ok: true, count: matchAll(step.selectors).length };
  if (op === 'read') {
    const mode = String(step.mode || 'last');
    if (mode === 'markdown') {
      const root = step.main ? mainRoot() : (matchOne(step.selectors)?.el || document.body);
      if (!root) return { ok: false, matched: false, error: '页面没有可读的正文' };
      const charLimit = Math.max(1, Number(step.maxChars) || 20000);
      const markdown = mdBlock(root).replace(/\n{3,}/g, '\n\n').trim();
      if (markdown.length <= charLimit) return { ok: true, matched: true, value: markdown, truncated: false };
      // 截断落在空白前的最后一个完整位置，避免把半个词或半句话交给模型。
      const window = markdown.slice(0, charLimit);
      const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
      const end = cut > charLimit * 0.5 ? cut : charLimit;
      return { ok: true, matched: true, value: markdown.slice(0, end).trimEnd(), truncated: true };
    }
    const nodes = matchAll(step.selectors); const values = [];
    if (mode === 'bbox') {
      const first = nodes[0];
      if (!first) return { ok: false, matched: false, error: '页面没有匹配元素' };
      return { ok: true, matched: true, bbox: bboxOf(first), count: nodes.length };
    }
    for (const el of nodes) {
      if (values.length >= 100) break;
      const text = clip(textOf(el), 20000);
      if (text) values.push(text);
    }
    const truncated = nodes.length > 100;
    if (mode === 'count') return { ok: true, count: nodes.length, values, truncated };
    if (mode === 'all') return { ok: true, values, count: nodes.length, truncated };
    if (mode === 'attribute') {
      const attr = String(step.attribute || 'value'); const first = nodes[0];
      let value = '';
      if (first) { value = first[attr] == null ? String(first.getAttribute ? first.getAttribute(attr) || '' : '') : String(first[attr]); }
      return { ok: true, value: value.slice(0, 20000), count: nodes.length };
    }
    return { ok: true, value: values.length ? values[values.length - 1] : '', values, count: nodes.length, truncated };
  }
  if (op === 'wait') {
    const timeoutMs = Math.min(20000, Math.max(500, Number(step.timeoutMs) || 10000));
    const startedAt = Date.now();
    for (;;) {
      const nodes = matchAll(step.selectors).filter((el) => (step.visible ? visible(el) : true));
      const hit = step.gone ? nodes.length === 0 : nodes.length > 0;
      if (hit) return { ok: true, matched: true, elapsedMs: Date.now() - startedAt, count: nodes.length };
      if (Date.now() - startedAt >= timeoutMs) return { ok: false, matched: false, elapsedMs: Date.now() - startedAt, error: '等待超时' };
      await sleep(250);
    }
  }
  if (op === 'press') {
    const wanted = step.selectors && step.selectors.length ? matchOne(step.selectors) : null;
    press(wanted ? wanted.el : null, String(step.key || 'Enter'), step.options || {});
    return { ok: true, matched: Boolean(wanted) || !(step.selectors || []).length, tag: wanted ? wanted.el.tagName : '' };
  }
  const found = matchOne(step.selectors);
  if (!found) return { ok: false, matched: false, error: clip('页面没有匹配元素：' + (step.selectors || []).join(' | '), 500) };
  if (op === 'focus') { try { found.el.focus(); } catch (_) {} return { ok: true, matched: true, tag: found.el.tagName }; }
  if (op === 'select') {
    if (found.el.disabled) return { ok: false, matched: true, error: '目标下拉框已禁用' };
    setNative(found.el, String(step.value == null ? '' : step.value)); fireInput(found.el);
    return { ok: true, matched: true, tag: found.el.tagName, value: String(found.el.value || '') };
  }
  if (op === 'check') {
    if (found.el.disabled) return { ok: false, matched: true, error: '目标复选框已禁用' };
    if (Boolean(found.el.checked) !== Boolean(step.checked)) { try { found.el.click(); } catch (_) {} }
    found.el.checked = Boolean(step.checked); fireInput(found.el);
    return { ok: true, matched: true, tag: found.el.tagName, checked: Boolean(found.el.checked) };
  }
  if (op === 'submit') {
    const form = found.el.form || (found.el.closest ? found.el.closest('form') : null);
    if (!form) return { ok: false, matched: true, error: '目标元素不在表单内' };
    try { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
    catch (error) { return { ok: false, matched: true, error: clip(String((error && error.message) || error), 500) }; }
    return { ok: true, matched: true, tag: 'FORM' };
  }
  if (op === 'fill') { fill(found.el, String(step.value == null ? '' : step.value)); return { ok: true, matched: true, tag: found.el.tagName, contentEditable: Boolean(found.el.isContentEditable) }; }
  if (op === 'click') { click(found.el); return { ok: true, matched: true, tag: found.el.tagName, text: textOf(found.el).slice(0, 200) }; }
  if (op === 'hover' || op === 'dblclick' || op === 'rightclick') {
    pointer(found.el, op);
    return { ok: true, matched: true, tag: found.el.tagName, text: textOf(found.el).slice(0, 200) };
  }
  return { ok: false, matched: false, error: '不支持的动作：' + op };
}`

export function stepExpression(step: Step): string {
  return '(' + STEP_RUNNER + ')(' + JSON.stringify(step) + ')'
}
