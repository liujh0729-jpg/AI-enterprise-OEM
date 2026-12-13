import { randomUUID } from 'node:crypto'

function rules(store) {
  return store.db.prepare('SELECT * FROM sensitive_rules WHERE enabled=1').all()
}
function escape(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
function recordHit(store, rule, options, action) {
  store.db.prepare('INSERT INTO sensitive_hits(id,rule_id,target_type,target_id,author_world_user_id,action,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(randomUUID(), rule?.id || null, String(options.targetType || 'unknown').slice(0, 64), String(options.targetId || '').slice(0, 120), options.authorId || null, action, Date.now())
}
function match(rule, value) {
  const pattern = String(rule.normalized_pattern || '').toLowerCase()
  return !!pattern && value.toLowerCase().includes(pattern)
}
export function sensitiveEnabled(store, key, fallback = '1') {
  return String(store.setting(key, fallback)) === '1'
}
export function applySensitive(store, value, options = {}) {
  const original = String(value ?? '')
  const blocks = rules(store).filter((rule) => rule.action === 'BLOCK' && match(rule, original))
  if (blocks.length) { for (const rule of blocks) recordHit(store, rule, options, 'BLOCK'); throw new Error('内容包含不允许的词') }
  let result = original
  let masked = false
  for (const rule of rules(store)) {
    if (rule.action !== 'MASK' || !match(rule, original)) continue
    result = result.replace(new RegExp(escape(String(rule.normalized_pattern)), 'gi'), rule.replacement || '***')
    masked = true
    recordHit(store, rule, options, 'MASK')
  }
  return { value: result, masked }
}
export function filterSensitive(store, value, options = {}) {
  const original = String(value ?? '')
  const blocks = rules(store).filter((rule) => rule.action === 'BLOCK' && match(rule, original))
  if (blocks.length) { for (const rule of blocks) recordHit(store, rule, options, 'BLOCK'); return { value: original, blocked: true, masked: false } }
  let result = original
  let masked = false
  for (const rule of rules(store)) {
    if (rule.action !== 'MASK' || !match(rule, original)) continue
    result = result.replace(new RegExp(escape(String(rule.normalized_pattern)), 'gi'), rule.replacement || '***')
    masked = true
  }
  return { value: result, blocked: false, masked }
}