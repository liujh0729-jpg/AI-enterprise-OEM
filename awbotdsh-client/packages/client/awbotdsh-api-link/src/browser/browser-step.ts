/** 页面步骤：内置指纹浏览器通过 CDP 注入本文件里的 STEP_RUNNER 执行。 */

export type Step =
  | { op: 'fill'; selectors: readonly string[]; value: string }
  | { op: 'click' | 'focus'; selectors: readonly string[] }
  | { op: 'press'; key?: string; selectors?: string[]; options?: Record<string, unknown> }
  | { op: 'read'; selectors: readonly string[]; mode?: 'last' | 'all' | 'count' | 'text' | 'attribute' | 'longest'; attribute?: string; keepLines?: boolean }
  | { op: 'wait'; selectors: readonly string[]; gone?: boolean; visible?: boolean; timeoutMs?: number }
  | { op: 'count'; selectors: readonly string[] }
  | { op: 'snapshot'; selectors: readonly string[]; maxElements?: number }
  | { op: 'select'; selectors: readonly string[]; value: string }
  | { op: 'check'; selectors: readonly string[]; checked: boolean }
  | { op: 'submit'; selectors: readonly string[] }
  | { op: 'scroll'; direction?: 'up' | 'down' }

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
  elements?: SnapshotElement[]
  page?: { url: string; title: string; text: string }
}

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
    // 输入框这类要保留原样，正文才按行剔掉「使用工具 ××」这类状态行。
    if (step && step.op === 'read' && step.keepLines) return normalize(raw);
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
  const snapshot = (root) => {
    const nodes = [];
    try {
      nodes.push(...Array.from(root.querySelectorAll('a[href],button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"],[tabindex]')).slice(0, 2000));
    } catch (_) {}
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
  const op = String(step && step.op);
  if (op === 'snapshot') return snapshot(matchOne(step.selectors)?.el || document.body);
  if (op === 'scroll') {
    const up = String(step.direction || '').toLowerCase() === 'up';
    window.scrollBy({ top: (up ? -1 : 1) * Math.round(window.innerHeight * 0.9), behavior: 'instant' });
    return { ok: true, matched: true };
  }
  if (op === 'count') return { ok: true, count: matchAll(step.selectors).length };
  if (op === 'read') {
    const nodes = matchAll(step.selectors); const values = [];
    for (const el of nodes) {
      if (values.length >= 100) break;
      const text = clip(textOf(el), 20000);
      if (text) values.push(text);
    }
    const truncated = nodes.length > 100;
    const mode = String(step.mode || 'last');
    if (mode === 'count') return { ok: true, count: nodes.length, values, truncated };
    if (mode === 'all') return { ok: true, values, count: nodes.length, truncated };
    if (mode === 'attribute') {
      const attr = String(step.attribute || 'value'); const first = nodes[0];
      let value = '';
      if (first) { value = first[attr] == null ? String(first.getAttribute ? first.getAttribute(attr) || '' : '') : String(first[attr]); }
      return { ok: true, value: value.slice(0, 20000), count: nodes.length };
    }
    if (mode === 'longest') {
      const longest = values.reduce((best, item) => (item.length > (best || '').length ? item : best), '');
      return { ok: true, value: longest, values, count: nodes.length, truncated };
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
  return { ok: false, matched: false, error: '不支持的动作：' + op };
}`

export function stepExpression(step: Step): string {
  return '(' + STEP_RUNNER + ')(' + JSON.stringify(step) + ')'
}
