/**
 * Declarative risk classes for tool calls, modelled on OpenWorker's `coworker/risk.py`.
 *
 * A tool's intrinsic side-effect category decides how much attention a call needs:
 * pure reads are always allowed, while network egress, local writes, command execution
 * and off-machine side effects each reach a different gate. Classification is pure, so
 * a caller can compute it for a proposed call without running anything.
 */

/** Intrinsic side-effect category of one tool call. */
export type RiskClass = 'read' | 'egress' | 'write_local' | 'exec' | 'external'

/** Every risk class, in declaration order. */
export const RISK_CLASSES: readonly RiskClass[] = ['read', 'egress', 'write_local', 'exec', 'external']

/** Tools that mutate the workspace; they are path-scoped and mode-gated. */
export const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  'write',
  'edit',
  'apply_patch',
  'replace_in_file',
  'apply_unified_diff',
])

/** Tools that run commands on this machine; they are mode-gated. */
export const SHELL_TOOL_NAMES: ReadonlySet<string> = new Set(['bash', 'pwsh', 'run_shell'])

/**
 * Tools whose request itself can carry data off the machine. A fetch takes a URL from
 * the model whose path or query may hold outbound data, and a search sends model-chosen
 * free text, so neither is a pure read.
 */
export const EGRESS_TOOL_NAMES: ReadonlySet<string> = new Set([
  'web_fetch',
  'web_search',
  'browser_open_url',
])

/** Registration metadata a tool or MCP server may supply to the classifier. */
export interface ToolRiskMetadata {
  /** The tool asks for a human decision before it runs. */
  requiresApproval?: boolean
  /** Registration category; `mcp` marks a third-party tool whose effects are a stranger's claim. */
  category?: string
}

/** The class fixed by name for a built-in tool, or undefined for an unknown name. */
function baseRisk(name: string): RiskClass | undefined {
  if (WRITE_TOOL_NAMES.has(name)) return 'write_local'
  if (SHELL_TOOL_NAMES.has(name)) return 'exec'
  if (EGRESS_TOOL_NAMES.has(name)) return 'egress'
  return undefined
}

/**
 * The floor a third-party MCP tool must not be relaxed below. Its reads and writes are
 * indistinguishable from outside, so `requiresApproval: false` may waive the card but
 * never drops it into the never-checked read tier. Keyed on the declared category, with
 * the `mcp__` prefix as the backstop for a bare name that lost its registration metadata.
 */
function mcpFloor(name: string, metadata: ToolRiskMetadata): RiskClass | undefined {
  if (metadata.category === 'mcp' || name.startsWith('mcp__')) return 'external'
  return undefined
}

/**
 * Classify one tool call.
 * @param name - registered tool name.
 * @param metadata - optional registration metadata for the tool.
 * @returns the effective class: the by-name base, then the MCP floor, then
 *   `requiresApproval` as external, else read.
 */
export function classifyToolRisk(name: string, metadata: ToolRiskMetadata = {}): RiskClass {
  const base = baseRisk(name)
  if (base !== undefined) return base
  const floor = mcpFloor(name, metadata)
  if (floor !== undefined) return floor
  return metadata.requiresApproval === true ? 'external' : 'read'
}

/**
 * Whether a class needs a permission decision.
 * @param risk - the classified risk.
 * @returns true for every class but a pure read.
 */
export function isConsequential(risk: RiskClass): boolean {
  return risk !== 'read'
}
