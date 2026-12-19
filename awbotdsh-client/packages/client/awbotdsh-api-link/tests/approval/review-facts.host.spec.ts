/**
 * Review facts: fixed vocabulary only, and no file content or untrusted text leaks.
 */
import { describe, expect, it } from 'vitest'
import { MAX_TARGET_FACTS, reviewFacts } from '../../src/approval/review-facts.ts'

describe('reviewFacts', () => {
  it('reports tool, risk and inside/outside targets against the workspace root', () => {
    expect(reviewFacts({
      toolName: 'write',
      riskClass: 'write_local',
      targetPaths: ['src/a.ts', 'C:/x'],
      workspaceRoot: 'E:/work',
    })).toEqual([
      'tool: write',
      'risk: write_local',
      'target: src/a.ts (inside workspace)',
      'target: C:/x (outside workspace)',
    ])
  })

  it('relative targets hang off the root; the root itself is inside; a sibling prefix is not', () => {
    expect(reviewFacts({ toolName: 't', riskClass: 'read', targetPaths: ['E:/work/../other/a.ts', 'E:/work2/a.ts', 'E:/work'], workspaceRoot: 'E:/work' }))
      .toEqual([
        'tool: t',
        'risk: read',
        'target: E:/work/../other/a.ts (outside workspace)',
        'target: E:/work2/a.ts (outside workspace)',
        'target: E:/work (inside workspace)',
      ])
  })

  it('says unknown without a root instead of guessing inside', () => {
    expect(reviewFacts({ toolName: 'bash', riskClass: 'exec', targetPaths: ['x.sh'] }))
      .toEqual(['tool: bash', 'risk: exec', 'target: x.sh (unknown workspace)'])
  })

  it('lists session provenance once per path, write winning over download', () => {
    const facts = reviewFacts({
      toolName: 'bash',
      riskClass: 'exec',
      provenance: { written: ['setup.py'], downloaded: ['setup.py', 'clone/a.ts'] },
    })
    expect(facts).toContain('this session wrote: setup.py')
    expect(facts).toContain('this session downloaded: clone/a.ts')
    expect(facts.filter(line => line.includes('setup.py'))).toHaveLength(1)
  })

  it('never carries file content or markup from an argument', () => {
    const secret = 'sk-live-123 <script>alert(1)</script>\nnext line'
    const facts = reviewFacts({ toolName: `evil ${secret}`, riskClass: 'read', targetPaths: [`a${secret}.ts`], workspaceRoot: 'E:/w' })
    const text = facts.join('\n')
    expect(text).not.toContain('<script>')
    expect(text).not.toContain('\nnext line')
    // Every line starts with the fixed vocabulary.
    expect(facts.every(line => /^(tool|risk|target|this session|\d+ more target)/.test(line))).toBe(true)
  })

  it('bounds a long target list', () => {
    const targets = Array.from({ length: MAX_TARGET_FACTS + 5 }, (_, index) => `f${index}.ts`)
    const facts = reviewFacts({ toolName: 'write', riskClass: 'write_local', targetPaths: targets, workspaceRoot: 'E:/w' })
    expect(facts.filter(line => line.startsWith('target:'))).toHaveLength(MAX_TARGET_FACTS)
    expect(facts.at(-1)).toBe('5 more targets not listed')
  })
})
