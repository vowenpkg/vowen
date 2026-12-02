export const meta = {
  description:
    'Keep coupled work with the current owner. Start a delegated execution cycle only with explicit opt-in.',
  name: 'delegating-execution',
  phases: [
    {
      title: 'Plan',
      detail:
        'big-brain agent writes the numbered plan + execution prompt to .claude/plans/',
    },
    {
      title: 'Execute',
      detail: 'floor agent follows the plan verbatim in a git worktree',
    },
    {
      title: 'Review',
      detail:
        'big-brain agent diffs the result against the plan; severity + file:line findings',
    },
    {
      title: 'Follow-up',
      detail:
        'return findings to the execution owner for reassignment and verification',
    },
  ],
  whenToUse:
    'args: { task: string, delegate?: boolean, planDocPath?: string, sensitivity?: "benign"|"security", mechanical?: boolean }. Default returns a brief for the current owner. delegate: true starts the Workflow agent cycle with its supported default routes.',
}

// args validation — fail LOUD (code-first-then-ai): missing task throws with
// What / Where / Saw-vs-wanted / Fix.
// Normalize args: the harness may marshal it as a JSON string (saved-workflow
// invocation) or as an object; a bare non-JSON string is the task itself.
let input = args
if (typeof input === 'string') {
  try {
    input = JSON.parse(input)
  } catch {
    input = { task: input }
  }
}
const task =
  input !== null && typeof input === 'object' ? input.task : undefined
if (typeof task !== 'string' || !task.trim()) {
  throw new Error(
    'delegating-execution: missing task. Where: workflow args. Saw: ' +
      JSON.stringify(args) +
      '. Wanted: { task: string, sensitivity?: "benign"|"security" }. Fix: pass args.task.',
  )
}
if (
  input.sensitivity !== undefined &&
  !['benign', 'security'].includes(input.sensitivity)
) {
  throw new Error(
    'delegating-execution: invalid sensitivity. Pass benign or security, or omit it for security-sensitive review.',
  )
}
const sensitivity = input.sensitivity ?? 'security'
if (input.delegate !== undefined && typeof input.delegate !== 'boolean') {
  throw new Error(
    'delegating-execution: delegate must be a boolean. Pass true to opt into agents or false to keep the current owner.',
  )
}
if (
  input.planDocPath !== undefined &&
  (typeof input.planDocPath !== 'string' || !input.planDocPath.trim())
) {
  throw new Error(
    'delegating-execution: planDocPath must be a nonempty string. Pass the existing plan path or omit it.',
  )
}
if (input.delegate !== true) {
  return {
    mode: 'current-owner',
    outcome: 'brief',
    request: input,
    independentReviewRequired: sensitivity === 'security',
    brief: [
      'Keep the plan, shared context, and routine review in the current owner loop.',
      'Honor explicit model and effort choices through the host that supports them.',
      'Use a separate implementation owner only for explicit delegation or independent work.',
      'Require an independent reviewer for security-sensitive work before completion.',
      'Return corrections to the existing execution owner through the host reassignment tool.',
      'Serialize local verification through the heavy-job runner and retain exact-source evidence.',
    ].join('\n'),
  }
}
const supportedInputs = new Set([
  'delegate',
  'mechanical',
  'planDocPath',
  'sensitivity',
  'task',
])
const unsupportedInputs = Object.keys(input).filter(
  key => !supportedInputs.has(key),
)
if (unsupportedInputs.length > 0) {
  throw new Error(
    'delegating-execution: unsupported delegated inputs: ' +
      unsupportedInputs.join(', ') +
      '. This Workflow runner cannot honor model overrides. Use the current-owner brief and a host that supports the requested model and effort.',
  )
}
// Explicit caller opt-in — no inference. When true the execute/followup phases
// run on the haiku/low floor (see MECHANICAL_ROUTE in route.mts).
const mechanical = input.mechanical === true

// Tier-table mirror — source of truth: .vowen/scripts/lib/delegating-execution/route.mts
// (saved workflows cannot import repo TS at runtime; keep in lockstep).
// benign big-brain = Fable, effort undefined (adaptive-only — an effort key on a
// Fable spawn is a fable-fallback violation); security big-brain = Opus 4.8
// DIRECTLY: Fable classifiers false-positive on benign security work and the
// refusal→Opus fallback is not live yet (see fable-fallback.md).
function resolveBigBrain(sens) {
  if (sens === 'benign') {
    return { __proto__: null, effort: undefined, model: 'claude-fable-5' }
  }
  return { __proto__: null, effort: 'high', model: 'claude-opus-4-8' }
}
const bigBrain = resolveBigBrain(sensitivity)
// Floor executor tier. Default sonnet/medium — execution follows a written plan,
// but multi-file source edits need judgment a haiku pass lacks (escalation above
// the haiku/low floor justified; the plan bounds the reasoning). When the caller
// marks the work mechanical (a sync, a rename, applying an enumerated finding
// list) drop to the haiku/low floor — mirror of MECHANICAL_ROUTE in
// .vowen/scripts/lib/delegating-execution/route.mts.
const FLOOR = mechanical
  ? { effort: 'low', model: 'claude-haiku-4-5' }
  : { effort: 'medium', model: 'claude-sonnet-4-6' }

// JSON Schema objects for structured agent output, properties ASCII-sorted.
const EXECUTE_SCHEMA = {
  additionalProperties: false,
  properties: {
    commits: { items: { type: 'string' }, type: 'array' },
    deviations: { type: 'string' },
    outcome: {
      enum: ['blocked', 'complete', 'partial'],
      type: 'string',
    },
  },
  required: ['outcome'],
  type: 'object',
}

const PLAN_SCHEMA = {
  additionalProperties: false,
  properties: {
    planDocPath: { type: 'string' },
    stepsCount: { type: 'number' },
    summary: { type: 'string' },
  },
  required: ['planDocPath'],
  type: 'object',
}

const REVIEW_SCHEMA = {
  additionalProperties: false,
  properties: {
    findings: {
      items: {
        additionalProperties: false,
        properties: {
          file: { type: 'string' },
          fix: { type: 'string' },
          line: { type: 'string' },
          severity: {
            enum: ['critical', 'high', 'low', 'medium'],
            type: 'string',
          },
        },
        type: 'object',
      },
      type: 'array',
    },
    verdict: {
      enum: ['approve', 'revise'],
      type: 'string',
    },
  },
  required: ['verdict'],
  type: 'object',
}

// prompt mirror — source of truth: .vowen/scripts/lib/delegating-execution/prompts.mts
function buildPlanPrompt(t, sens) {
  return [
    `Task: ${t}`,
    `Sensitivity: ${sens}`,
    '',
    'Write a numbered plan for this task.',
    '',
    'Requirements for the plan:',
    '- Each numbered step names the exact files and rules it touches.',
    '- Settle all final names up front — synced names must not churn across commits.',
    '- Write the plan to .claude/plans/delegating-<slug>.md (slug = kebab-case from the task).',
    '- Include a fenced execution prompt a floor model can run verbatim.',
    '- do not edit source files — the plan is the only output of this phase.',
    '',
    'The execution prompt must be self-contained: the floor model reads it cold with no',
    'prior context. Include the plan doc path, the task summary, and all hard rules.',
  ].join('\n')
}

function buildExecutePrompt(planDocPath, t) {
  return [
    `Task: ${t}`,
    '',
    `Read the plan at ${planDocPath} and follow the plan verbatim.`,
    '',
    'Execution rules:',
    '- Work in a git worktree off the default branch — never the primary checkout.',
    '- Commit surgically as you go (Conventional Commits, no AI attribution).',
    '- Add focused regression tests and assign one verification owner to run them through the admitted registered runner.',
    '- Track verification against the delivered SHA; report pending until it passes and repair failures in follow-up commits.',
    '- Keep coupled test-failure diagnosis with the execution owner. Do not create agents merely to wait for tests.',
    '- Run focused required checks from the repo root and preserve their receipts.',
    '- Record any deviation from the plan with a one-line reason in your output.',
    '- A deviation must be minimal; the plan is the contract.',
  ].join('\n')
}

function buildReviewPrompt(planDocPath, t, sens) {
  return [
    `Task: ${t}`,
    `Sensitivity: ${sens}`,
    '',
    `Diff the landed result against the plan at ${planDocPath}.`,
    '',
    'Review rules:',
    '- Every finding needs: severity (critical/high/medium/low), file:line, and a concrete fix.',
    '- Subagent output counts and file lists are leads, not facts — grep/read before relaying.',
    '- Verdict "approve" only when every numbered step in the plan is satisfied.',
    '- append your findings and verdict to the plan doc.',
    '',
    'severity scale: critical = blocks merge; high = must fix before merge;',
    'medium = should fix; low = nice-to-have.',
  ].join('\n')
}

function buildFollowupPrompt(planDocPath, t, findings) {
  return [
    `Task: ${t}`,
    '',
    `Plan doc: ${planDocPath}`,
    '',
    'Apply every finding listed below. Never offer "fix vs accept-as-gap" — pick the fix.',
    '',
    'After applying all findings:',
    '- Keep one verification owner and run focused tests through the admitted registered runner; retain the exact delivered SHA until verified.',
    '- Keep coupled test-failure repairs with the execution owner. Report exact failures that directly block the requested action.',
    '- Run focused required checks from the repo root and preserve their receipts.',
    '- Commit surgically (Conventional Commits, no AI attribution).',
    '- Report anything that resisted with a reason.',
    '',
    'Findings:',
    findings,
  ].join('\n')
}

let plan = input.planDocPath
  ? { planDocPath: input.planDocPath, reused: true }
  : undefined
if (!plan) {
  phase('Plan')
  const planPromptText = buildPlanPrompt(task, sensitivity)
  // big-brain tier: planning is where reasoning pays (token-spend); model/effort
  // routed by sensitivity above.
  // Workflow script body executed directly.
  // by the Claude Code harness (top-level `phase`/`agent`/`return` are harness
  // globals), never bundled to CJS.
  // oxlint-disable-next-line vowen/no-top-level-await -- Workflow script body
  plan = await agent(planPromptText, {
    effort: bigBrain.effort,
    label: 'plan',
    model: bigBrain.model,
    phase: 'Plan',
    schema: PLAN_SCHEMA,
  })
}

if (!plan || !plan.planDocPath) {
  throw new Error(
    'delegating-execution: plan phase produced no planDocPath. Where: plan agent result. Saw: ' +
      JSON.stringify(plan) +
      '. Wanted: { planDocPath: string }. Fix: re-run; if it recurs, check plan agent output.',
  )
}

phase('Execute')
const executePromptText = buildExecutePrompt(plan.planDocPath, task)
// floor tier: execution follows the written plan verbatim.
// Workflow script body executed directly.
// by the Claude Code harness (top-level `phase`/`agent`/`return` are harness
// globals), never bundled to CJS.
// oxlint-disable-next-line vowen/no-top-level-await -- Workflow script body
const exec = await agent(executePromptText, {
  effort: FLOOR.effort,
  label: 'execute',
  model: FLOOR.model,
  phase: 'Execute',
  schema: EXECUTE_SCHEMA,
})
if (!exec || exec.outcome !== 'complete') {
  return {
    mode: 'delegated',
    outcome: exec?.outcome || 'blocked',
    execute: exec,
    plan,
    sensitivity,
  }
}

phase('Review')
const reviewPromptText = buildReviewPrompt(plan.planDocPath, task, sensitivity)
// big-brain tier: review is where reasoning pays; same model/effort as plan.
// Workflow script body executed directly.
// by the Claude Code harness (top-level `phase`/`agent`/`return` are harness
// globals), never bundled to CJS.
// oxlint-disable-next-line vowen/no-top-level-await -- Workflow script body
const review = await agent(reviewPromptText, {
  effort: bigBrain.effort,
  label: 'review',
  model: bigBrain.model,
  phase: 'Review',
  schema: REVIEW_SCHEMA,
})

if (!review || !['approve', 'revise'].includes(review.verdict)) {
  throw new Error(
    'delegating-execution: review returned no valid verdict. Keep the task pending and obtain an independent review.',
  )
}
const findings = review && Array.isArray(review.findings) ? review.findings : []
if (review && review.verdict === 'approve' && findings.length === 0) {
  return {
    mode: 'delegated',
    outcome: 'verification-required',
    execute: exec,
    plan,
    review,
    sensitivity,
  }
}
return {
  mode: 'delegated',
  outcome: 'followup-required',
  execute: exec,
  plan,
  review,
  sensitivity,
  followup: {
    owner: 'execution-owner',
    prompt: buildFollowupPrompt(
      plan.planDocPath,
      task,
      JSON.stringify(findings),
    ),
    requiresReassignment: true,
    requiresReview: true,
  },
}
