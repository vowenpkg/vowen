import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  executePrompt,
  followupPrompt,
  planPrompt,
  reviewPrompt,
} from '../../../../../.vowen/scripts/lib/delegating-execution/prompts.mts'

describe('delegating-execution/prompts', () => {
  it('builds executePrompt with task, plan path, and execution rules', () => {
    const prompt = executePrompt({
      planDocPath: '.claude/plans/delegating-sample.md',
      task: 'Implement feature X',
    })

    assert.equal(
      prompt,
      [
        'Task: Implement feature X',
        '',
        'Read the plan at .claude/plans/delegating-sample.md and follow the plan verbatim.',
        '',
        'Execution rules:',
        '- Work in a git worktree off the default branch — never the primary checkout.',
        '- Commit surgically as you go (Conventional Commits, no AI attribution).',
        '- Add focused regression tests and run them through the registered runner.',
        '- Keep verification with one owner and track it against the exact delivered SHA. Report pending until it passes, then repair failures in follow-up commits.',
        '- Record any deviation from the plan with a one-line reason in your output.',
        '- A deviation must be minimal; the plan is the contract.',
      ].join('\n'),
    )
  })

  it('builds followupPrompt with task, plan doc, rules, and findings', () => {
    const findings = '- high: src/foo.ts:10 missing guard'
    const prompt = followupPrompt({
      findings,
      planDocPath: '.claude/plans/delegating-sample.md',
      task: 'Fix review findings',
    })

    assert.equal(
      prompt,
      [
        'Task: Fix review findings',
        '',
        'Plan doc: .claude/plans/delegating-sample.md',
        '',
        'Apply every finding listed below. Never offer "fix vs accept-as-gap" — pick the fix.',
        '',
        'After applying all findings:',
        '- Add and run focused regression tests; the execution owner retains verification against the exact delivered SHA until it passes.',
        '- Route this follow-up to the execution owner using host-supported reassignment. If reassignment is unavailable, request a handoff receipt before continuing.',
        '- Commit surgically (Conventional Commits, no AI attribution).',
        '- Report anything that resisted with a reason.',
        '',
        'Findings:',
        '- high: src/foo.ts:10 missing guard',
      ].join('\n'),
    )
  })

  it('builds planPrompt for both benign and security sensitivities', () => {
    const benign = planPrompt({
      sensitivity: 'benign',
      task: 'Refactor helper',
    })
    assert.match(benign, /^Task: Refactor helper\nSensitivity: benign\n/m)
    assert.match(benign, /Write a numbered plan for this task\./)
    assert.match(benign, /\.claude\/plans\/delegating-<slug>\.md/)
    assert.match(benign, /do not edit source files/)

    const security = planPrompt({
      sensitivity: 'security',
      task: 'Harden auth check',
    })
    assert.match(security, /^Task: Harden auth check\nSensitivity: security\n/m)
  })

  it('builds reviewPrompt with plan path, sensitivity, and severity scale', () => {
    const prompt = reviewPrompt({
      planDocPath: '.claude/plans/delegating-auth.md',
      sensitivity: 'security',
      task: 'Audit auth changes',
    })

    assert.equal(
      prompt,
      [
        'Task: Audit auth changes',
        'Sensitivity: security',
        '',
        'Diff the landed result against the plan at .claude/plans/delegating-auth.md.',
        '',
        'Review rules:',
        '- Every finding needs: severity (critical/high/medium/low), file:line, and a concrete fix.',
        '- Subagent output counts and file lists are leads, not facts — grep/read before relaying.',
        '- Verdict "approve" only when every numbered step in the plan is satisfied.',
        '- append your findings and verdict to the plan doc.',
        '',
        'severity scale: critical = blocks merge; high = must fix before merge;',
        'medium = should fix; low = nice-to-have.',
      ].join('\n'),
    )
  })
})
