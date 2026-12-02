import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as AgentsModule from '../../../../../.vowen/scripts/gen/harness-adapters/agents.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'
import { closeVowenState } from '../../../../../.vowen/scripts/state/db.mts'

const AGENTS_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/gen/harness-adapters/agents.mts',
    import.meta.url,
  ),
)
const AGENTS_URL = pathToFileURL(AGENTS_PATH).href
const REAL_INSTRUCTIONS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/gen/harness-adapters/instructions.mts',
      import.meta.url,
    ),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-agent-adapters-harness-')),
)

const instructionsMockPath = path.join(harnessDir, 'instructions-mock.mts')
writeFileSync(
  instructionsMockPath,
  `import { assertAdapterPath as realAssertAdapterPath } from ${JSON.stringify(REAL_INSTRUCTIONS_URL)}
export * from ${JSON.stringify(REAL_INSTRUCTIONS_URL)}
let skipAssert = false
export function __setSkipAssertAdapterPath(value) {
  skipAssert = value
}
export function assertAdapterPath(repoRoot, relative) {
  if (skipAssert) return
  return realAssertAdapterPath(repoRoot, relative)
}
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === AGENTS_URL && specifier === './instructions.mts') {
      return {
        shortCircuit: true,
        url: pathToFileURL(instructionsMockPath).href,
      }
    }
    return nextResolve(specifier, ctx)
  },
})

const instructionsMock = (await import(
  pathToFileURL(instructionsMockPath).href
)) as {
  __setSkipAssertAdapterPath: (value: boolean) => void
}
const {
  AGENT_ADAPTER_PATHS,
  findAgentAdapterDrift,
  planAgentAdapters,
  writeAgentAdapters,
} = (await import(AGENTS_URL)) as typeof AgentsModule

let stateDir: string

before(() => {
  stateDir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-agent-adapters-state-')),
  )
  closeVowenState()
  setPath('socket-state-dir', stateDir)
})

after(() => {
  closeVowenState()
  clearPath('socket-state-dir')
  rmSync(stateDir, { recursive: true, force: true })
  rmSync(harnessDir, { recursive: true, force: true })
})

function makeTempRepo(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-agent-adapters-test-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(repoRoot: string, rel: string, content: string): void {
  const target = path.join(repoRoot, rel)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

function writeCanonicalAgent(
  repoRoot: string,
  name: string,
  content: string,
): void {
  writeRepoFile(repoRoot, `.claude/agents/vowen/${name}.md`, content)
}

function writeDefaultReviewAgents(
  repoRoot: string,
  overrides?: Partial<
    Record<'code-reviewer' | 'pr-review' | 'security-reviewer', string>
  >,
): void {
  writeCanonicalAgent(
    repoRoot,
    'code-reviewer',
    overrides?.['code-reviewer'] ??
      [
        '---',
        'name: code-reviewer',
        'description: Review code changes',
        'model: sonnet',
        'route: .vowen/scripts/ai/agent-offload.mts#code-reviewer',
        'tools: Read, Grep',
        '---',
        '',
        'See [guide](../../docs/review.md#rules).',
      ].join('\n'),
  )
  writeCanonicalAgent(
    repoRoot,
    'pr-review',
    overrides?.['pr-review'] ??
      [
        '---',
        'name: pr-review',
        'description: Review PR diffs',
        'model: claude-sonnet-4-5',
        'route: .vowen/scripts/ai/agent-offload.mts#pr-review',
        '---',
        '',
        'Inspect [guide](../../docs/pr.md).',
      ].join('\n'),
  )
  writeCanonicalAgent(
    repoRoot,
    'security-reviewer',
    overrides?.['security-reviewer'] ??
      [
        '---',
        'name: security-reviewer',
        'description: Security review',
        'model: opus',
        '---',
        '',
        'Audit security posture.',
      ].join('\n'),
  )
}

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

test('AGENT_ADAPTER_PATHS includes receipts and all review role adapters', () => {
  assert.ok(
    AGENT_ADAPTER_PATHS.includes('.codex/.vowen-agent-adapters.generated.json'),
  )
  assert.ok(
    AGENT_ADAPTER_PATHS.includes(
      '.opencode/.vowen-instructions.generated.json',
    ),
  )
  for (const role of ['code-reviewer', 'pr-review', 'security-reviewer']) {
    assert.ok(AGENT_ADAPTER_PATHS.includes(`.codex/agents/vowen-${role}.toml`))
    assert.ok(AGENT_ADAPTER_PATHS.includes(`.opencode/agents/vowen-${role}.md`))
  }
})

test('planAgentAdapters plans opencode outputs, codex candidates, and unavailable roles without rules', t => {
  const repoRoot = makeTempRepo(t)
  writeDefaultReviewAgents(repoRoot)

  const plan = planAgentAdapters(repoRoot)
  assert.equal(plan.outputs.length, 1)
  const codeReviewer = plan.outputs[0]!
  assert.equal(codeReviewer.name, 'vowen-code-reviewer')
  assert.equal(codeReviewer.dest, '.opencode/agents/vowen-code-reviewer.md')
  assert.equal(codeReviewer.target, 'opencode')
  assert.match(codeReviewer.content, /mode: subagent/u)
  assert.match(
    codeReviewer.content,
    /\.\.\/\.\.\/\.claude\/docs\/review\.md#rules/u,
  )
  assert.doesNotMatch(
    codeReviewer.content,
    /Claude scoped rules require task-specific loading/u,
  )

  assert.equal(plan.candidates.length, 1)
  const prReview = plan.candidates[0]!
  assert.equal(prReview.name, 'vowen-pr-review')
  assert.equal(prReview.dest, '.codex/agents/vowen-pr-review.toml')
  assert.equal(prReview.target, 'codex')
  assert.match(prReview.content, /model = "gpt-6\.1-terra"/u)
  assert.match(
    prReview.content,
    /developer_instructions = "Inspect \[guide\]\(\.\.\/\.\.\/\.claude\/docs\/pr\.md\)\."/u,
  )

  assert.equal(plan.unavailable.length, 5)
  assert.ok(
    plan.unavailable.some(
      entry =>
        entry.name === 'code-reviewer' &&
        entry.target === 'codex' &&
        entry.reason.includes('does not assign this role to Codex'),
    ),
  )
  assert.ok(
    plan.unavailable.some(
      entry =>
        entry.name === 'pr-review' &&
        entry.target === 'codex' &&
        entry.reason.includes('inherit the parent MCP configuration'),
    ),
  )
  assert.ok(
    plan.unavailable.some(
      entry =>
        entry.name === 'pr-review' &&
        entry.target === 'opencode' &&
        entry.reason.includes('does not assign this role to OpenCode'),
    ),
  )
  assert.ok(
    plan.unavailable.some(
      entry =>
        entry.name === 'security-reviewer' &&
        entry.target === 'codex' &&
        entry.reason.includes('does not assign this role to Codex'),
    ),
  )
  assert.ok(
    plan.unavailable.some(
      entry =>
        entry.name === 'security-reviewer' &&
        entry.target === 'opencode' &&
        entry.reason.includes('does not assign this role to OpenCode'),
    ),
  )
})

test('planAgentAdapters embeds unscoped rules, scoped rule notes, explicit codex/opencode models, and handles missing codex mappings', t => {
  const repoRoot = makeTempRepo(t)
  writeRepoFile(
    repoRoot,
    '.claude/rules/general.md',
    'Follow [style](../docs/style.md).\n',
  )
  writeRepoFile(
    repoRoot,
    '.claude/rules/scoped.md',
    '---\npaths:\n  - src/**/*.ts\n---\nScoped rule.\n',
  )
  writeDefaultReviewAgents(repoRoot, {
    'code-reviewer': [
      '---',
      'name: code-reviewer',
      'description: Fireworks direct model',
      'model: fireworks-ai/accounts/fireworks/models/qwen3p7-plus',
      '---',
      '',
      'Review carefully.\n',
    ].join('\r\n'),
    'pr-review': [
      '---',
      'name: pr-review',
      'description: Explicit codex model',
      'model: gpt-6-sol',
      '---',
      '',
      'Check PRs.\n',
    ].join('\n'),
  })
  writeCanonicalAgent(
    repoRoot,
    'fix',
    [
      '---',
      'name: fix',
      'description: Synthetic direct model',
      'model: synthetic/hf:Qwen/Qwen3.6-27B',
      '---',
      '',
      'Fix findings.',
    ].join('\n'),
  )
  writeCanonicalAgent(
    repoRoot,
    'pr-feedback',
    [
      '---',
      'name: pr-feedback',
      'description: Unmapped codex model',
      '---',
      '',
      'Respond to threads.',
    ].join('\n'),
  )

  const plan = planAgentAdapters(repoRoot, {
    sourceNames: ['code-reviewer', 'fix', 'pr-review', 'pr-feedback'],
  })
  assert.equal(plan.outputs.length, 2)
  assert.match(
    plan.outputs[0]!.content,
    /model: fireworks-ai\/accounts\/fireworks\/models\/qwen3p7-plus/u,
  )
  assert.match(
    plan.outputs[0]!.content,
    /## Claude scoped rules require task-specific loading/u,
  )
  assert.match(
    plan.outputs[0]!.content,
    /- \.claude\/rules\/scoped\.md: src\/\*\*\/\*\.ts/u,
  )
  assert.match(
    plan.outputs[1]!.content,
    /model: synthetic\/hf:Qwen\/Qwen3\.6-27B/u,
  )

  assert.equal(plan.candidates.length, 1)
  assert.match(plan.candidates[0]!.content, /model = "gpt-6-sol"/u)
  assert.match(plan.candidates[0]!.content, /Shared vowen instructions/u)
  assert.match(
    plan.candidates[0]!.content,
    /Claude scoped rules require task-specific loading/u,
  )

  assert.ok(
    plan.unavailable.some(
      entry =>
        entry.name === 'pr-feedback' &&
        entry.target === 'codex' &&
        entry.reason.includes(
          'No explicit Codex model mapping exists for canonical model undefined',
        ),
    ),
  )

  // Also check a non-family string model on a Codex route
  writeCanonicalAgent(
    repoRoot,
    'pr-feedback',
    [
      '---',
      'name: pr-feedback',
      'description: Unknown string model',
      'model: custom-unknown-model',
      '---',
      '',
      'Respond.',
    ].join('\n'),
  )
  const unknownPlan = planAgentAdapters(repoRoot, {
    sourceNames: ['pr-feedback'],
  })
  assert.ok(
    unknownPlan.unavailable.some(
      entry =>
        entry.name === 'pr-feedback' &&
        entry.target === 'codex' &&
        entry.reason.includes(
          'No explicit Codex model mapping exists for canonical model custom-unknown-model',
        ),
    ),
  )
})

test('planAgentAdapters rejects invalid frontmatter and stale routing metadata', t => {
  const cases: Array<{ body: string; expected: RegExp; name: string }> = [
    {
      body: 'No frontmatter here',
      expected: /has no YAML frontmatter/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\n',
      expected: /has unclosed YAML frontmatter/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: [unclosed\n---\n',
      expected: /has invalid YAML frontmatter/u,
      name: 'code-reviewer',
    },
    {
      body: '---\n- list-item\n---\n',
      expected: /frontmatter must be an object/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\ndescription: ok\nextra: bad\n---\n',
      expected: /has unsupported frontmatter field: extra/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: wrong-name\ndescription: ok\n---\n',
      expected: /does not match the vowen schema/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\ndescription: 123\n---\n',
      expected: /does not match the vowen schema/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\ndescription: ok\neffort: 123\n---\n',
      expected: /does not match the vowen schema/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\ndescription: ok\nmodel: 123\n---\n',
      expected: /does not match the vowen schema/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\ndescription: ok\nroute: 123\n---\n',
      expected: /does not match the vowen schema/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\ndescription: ok\ntools: [Read]\n---\n',
      expected: /does not match the vowen schema/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: code-reviewer\ndescription: ok\nroute: .vowen/scripts/ai/agent-offload.mts#other\n---\n',
      expected: /declares a stale model-routing reference/u,
      name: 'code-reviewer',
    },
    {
      body: '---\nname: security-reviewer\ndescription: ok\nroute: .vowen/scripts/ai/agent-offload.mts#security-reviewer\n---\n',
      expected: /declares a stale model-routing reference/u,
      name: 'security-reviewer',
    },
  ]

  for (const tc of cases) {
    const repoRoot = makeTempRepo(t)
    writeCanonicalAgent(repoRoot, tc.name, tc.body)
    assert.throws(
      () => planAgentAdapters(repoRoot, { sourceNames: [tc.name] }),
      tc.expected,
    )
  }
})

test('writeAgentAdapters and findAgentAdapterDrift handle full lifecycle, preservation, cleanup, and drift', t => {
  const repoRoot = makeTempRepo(t)
  writeDefaultReviewAgents(repoRoot)

  // Initial drift when missing
  assert.deepEqual(findAgentAdapterDrift(repoRoot), [
    'missing agent adapter: .opencode/agents/vowen-code-reviewer.md',
  ])

  // Preserved receipt skips everything
  const skippedReport = writeAgentAdapters(repoRoot, {
    preservedPaths: new Set(['.codex/.vowen-agent-adapters.generated.json']),
  })
  assert.deepEqual(skippedReport.written, [])
  assert.equal(
    existsSync(
      path.join(repoRoot, '.codex/.vowen-agent-adapters.generated.json'),
    ),
    false,
  )

  // First write generates files and receipt
  const firstWrite = writeAgentAdapters(repoRoot)
  assert.deepEqual(firstWrite.written, [
    '.opencode/agents/vowen-code-reviewer.md',
  ])
  assert.deepEqual(findAgentAdapterDrift(repoRoot), [])

  // Idempotent second write writes nothing
  const secondWrite = writeAgentAdapters(repoRoot)
  assert.deepEqual(secondWrite.written, [])

  // Preserving output path keeps existing receipt hash
  const preservedOutputWrite = writeAgentAdapters(repoRoot, {
    preservedPaths: new Set(['.opencode/agents/vowen-code-reviewer.md']),
  })
  assert.deepEqual(preservedOutputWrite.written, [])

  // Preserving output path when receipt has no entry for it yet
  const freshRepo = makeTempRepo(t)
  writeDefaultReviewAgents(freshRepo)
  const preservedFresh = writeAgentAdapters(freshRepo, {
    preservedPaths: new Set(['.opencode/agents/vowen-code-reviewer.md']),
  })
  assert.deepEqual(preservedFresh.written, [])

  // Drift detection for stale content
  const destPath = path.join(
    repoRoot,
    '.opencode/agents/vowen-code-reviewer.md',
  )
  const originalContent = readFileSync(destPath, 'utf8')
  writeFileSync(destPath, `${originalContent}\n# edited\n`, 'utf8')
  assert.deepEqual(findAgentAdapterDrift(repoRoot), [
    'stale agent adapter: .opencode/agents/vowen-code-reviewer.md',
  ])

  // Collision when destination is modified relative to receipt
  assert.throws(() => writeAgentAdapters(repoRoot), /Agent adapter collision/u)

  // Restoring content clears drift
  writeFileSync(destPath, originalContent, 'utf8')
  assert.deepEqual(findAgentAdapterDrift(repoRoot), [])

  // Obsolete receipt entry: preserved vs cleaned up
  const obsoleteRel = '.opencode/agents/vowen-pr-review.md'
  const obsoleteContent = '# obsolete\n'
  writeRepoFile(repoRoot, obsoleteRel, obsoleteContent)
  const receiptPath = path.join(
    repoRoot,
    '.codex/.vowen-agent-adapters.generated.json',
  )
  writeFileSync(
    receiptPath,
    `${JSON.stringify(
      {
        files: {
          '.opencode/agents/vowen-code-reviewer.md': sha256(originalContent),
          [obsoleteRel]: sha256(obsoleteContent),
        },
        schemaVersion: 1,
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  assert.deepEqual(findAgentAdapterDrift(repoRoot), [
    `obsolete generated agent adapter: ${obsoleteRel}`,
  ])

  // Preserved obsolete path is kept on disk and in receipt
  writeAgentAdapters(repoRoot, {
    preservedPaths: new Set([obsoleteRel]),
  })
  assert.equal(existsSync(path.join(repoRoot, obsoleteRel)), true)
  assert.deepEqual(findAgentAdapterDrift(repoRoot), [
    `obsolete generated agent adapter: ${obsoleteRel}`,
  ])

  // Non-preserved obsolete path is deleted via strictDeleteSync
  writeAgentAdapters(repoRoot)
  assert.equal(existsSync(path.join(repoRoot, obsoleteRel)), false)
  assert.deepEqual(findAgentAdapterDrift(repoRoot), [])
})

test('writeAgentAdapters rejects invalid receipts, unknown receipt paths, and host-owned collisions', t => {
  // Invalid receipt JSON shape
  for (const invalidReceipt of [
    '[]',
    '{"schemaVersion": 2, "files": {}}',
    '{"schemaVersion": 1, "files": []}',
    '{"schemaVersion": 1, "files": null}',
  ]) {
    const repoRoot = makeTempRepo(t)
    writeDefaultReviewAgents(repoRoot)
    writeRepoFile(
      repoRoot,
      '.codex/.vowen-agent-adapters.generated.json',
      invalidReceipt,
    )
    assert.throws(
      () => writeAgentAdapters(repoRoot),
      /Agent adapter receipt is invalid/u,
    )
  }

  // Unknown path in receipt
  {
    const repoRoot = makeTempRepo(t)
    writeDefaultReviewAgents(repoRoot)
    writeRepoFile(
      repoRoot,
      '.codex/.vowen-agent-adapters.generated.json',
      JSON.stringify({
        files: { '.opencode/agents/unknown.md': sha256('x') },
        schemaVersion: 1,
      }),
    )
    assert.throws(
      () => writeAgentAdapters(repoRoot),
      /Agent adapter receipt contains an unknown path/u,
    )
  }

  // Host-owned file at destination with no receipt entry
  {
    const repoRoot = makeTempRepo(t)
    writeDefaultReviewAgents(repoRoot)
    writeRepoFile(
      repoRoot,
      '.opencode/agents/vowen-code-reviewer.md',
      'host owned',
    )
    assert.throws(
      () => writeAgentAdapters(repoRoot),
      /Agent adapter collision/u,
    )
  }
})

test('defensive non-regular file checks reject directory targets when assertAdapterPath is bypassed', t => {
  t.after(() => instructionsMock.__setSkipAssertAdapterPath(false))
  instructionsMock.__setSkipAssertAdapterPath(true)

  // Non-regular receipt
  {
    const repoRoot = makeTempRepo(t)
    writeDefaultReviewAgents(repoRoot)
    mkdirSync(
      path.join(repoRoot, '.codex/.vowen-agent-adapters.generated.json'),
      { recursive: true },
    )
    assert.throws(
      () => writeAgentAdapters(repoRoot),
      /Agent adapter receipt is not a regular file/u,
    )
  }

  // Non-regular destination in writeAgentAdapters and findAgentAdapterDrift
  {
    const repoRoot = makeTempRepo(t)
    writeDefaultReviewAgents(repoRoot)
    mkdirSync(path.join(repoRoot, '.opencode/agents/vowen-code-reviewer.md'), {
      recursive: true,
    })
    assert.throws(
      () => writeAgentAdapters(repoRoot),
      /Agent adapter destination is not a regular file/u,
    )
    assert.deepEqual(findAgentAdapterDrift(repoRoot), [
      'non-regular agent adapter: .opencode/agents/vowen-code-reviewer.md',
    ])
  }
})
