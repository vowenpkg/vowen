import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/gen/harness-adapters/instructions.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.instructions.fsMocks')

interface FsMockState {
  lstatSync: typeof lstatSync
}

const fsState: FsMockState = {
  lstatSync,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = fsState

const FS_PROXY_URL = `data:text/javascript,${encodeURIComponent(`
import {
  existsSync,
  lstatSync as realLstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from 'node:fs'
const state = globalThis[Symbol.for('vowen.test.instructions.fsMocks')]
export { existsSync, mkdirSync, readFileSync, readdirSync }
export function lstatSync(...args) {
  return state.lstatSync(...args)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'node:fs') {
      return { shortCircuit: true, url: FS_PROXY_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const {
  RULE_ADAPTER_RECEIPT_PATH,
  assertAdapterPath,
  findOpenCodeRuleInstructionDrift,
  planRuleInstructionAdapters,
  relocatePromptLinks,
  renderCodexRuleInstructions,
  writeOpenCodeRuleInstructions,
} =
  await import('../../../../../.vowen/scripts/gen/harness-adapters/instructions.mts')

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-instructions-'))
  t.after(() => {
    fsState.lstatSync = lstatSync
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function writeRule(repoRoot: string, relative: string, content: string): void {
  const target = path.join(repoRoot, '.claude', 'rules', relative)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

test('assertAdapterPath accepts valid repository-relative paths and rejects invalid ones', t => {
  const root = makeTempRepo(t)
  const nestedDir = path.join(root, '.opencode')
  mkdirSync(nestedDir, { recursive: true })
  writeFileSync(path.join(nestedDir, 'valid.json'), '{}', 'utf8')

  assertAdapterPath(root, 'opencode.json')
  assertAdapterPath(root, '.opencode/valid.json')

  for (const invalid of ['', '/opencode.json', 'a//b', 'a/', './a', 'a/../b']) {
    assert.throws(
      () => assertAdapterPath(root, invalid),
      TypeError,
      `expected rejection for ${invalid}`,
    )
  }

  const missingRoot = path.join(root, 'does-not-exist')
  assert.throws(
    () => assertAdapterPath(missingRoot, 'opencode.json'),
    TypeError,
  )

  const fileRoot = path.join(root, 'file-root')
  writeFileSync(fileRoot, 'x', 'utf8')
  assert.throws(() => assertAdapterPath(fileRoot, 'opencode.json'), TypeError)

  const symlinkRoot = path.join(root, 'symlink-root')
  symlinkSync(root, symlinkRoot)
  assert.throws(
    () => assertAdapterPath(symlinkRoot, 'opencode.json'),
    TypeError,
  )

  const fileIntermediate = path.join(root, 'file-dir')
  writeFileSync(fileIntermediate, 'x', 'utf8')
  assert.throws(() => assertAdapterPath(root, 'file-dir/child.json'), TypeError)

  const symlinkDir = path.join(root, 'sym-dir')
  symlinkSync(nestedDir, symlinkDir)
  assert.throws(() => assertAdapterPath(root, 'sym-dir/child.json'), TypeError)

  const symlinkFile = path.join(root, 'sym-file.json')
  symlinkSync(path.join(nestedDir, 'valid.json'), symlinkFile)
  assert.throws(() => assertAdapterPath(root, 'sym-file.json'), TypeError)

  assert.throws(() => assertAdapterPath(root, '.opencode'), TypeError)
})

test('relocatePromptLinks rewrites repository-relative links and preserves external/hash/root links', () => {
  const prompt = [
    '[ext](https://example.com/a)',
    '[mail](mailto:dev@example.com)',
    '[abs](/docs/spec.md)',
    '[frag](#overview)',
    '[rel](sibling.md)',
    '[rel-frag](../shared/guide.md#sec)',
    '[rel-query](notes.md?v=1)',
  ].join(' ')

  const relocated = relocatePromptLinks(
    prompt,
    '.claude/rules/sub/rule.md',
    'AGENTS.md',
  )

  assert.equal(
    relocated,
    [
      '[ext](https://example.com/a)',
      '[mail](mailto:dev@example.com)',
      '[abs](/docs/spec.md)',
      '[frag](#overview)',
      '[rel](.claude/rules/sub/sibling.md)',
      '[rel-frag](.claude/rules/shared/guide.md#sec)',
      '[rel-query](.claude/rules/sub/notes.md?v=1)',
    ].join(' '),
  )

  assert.throws(
    () =>
      relocatePromptLinks(
        '[bad](../../../outside.md)',
        '.claude/rules/rule.md',
        'AGENTS.md',
      ),
    TypeError,
  )
  assert.throws(
    () => relocatePromptLinks('[bad](..)', 'rule.md', 'AGENTS.md'),
    TypeError,
  )
})

test('planRuleInstructionAdapters parses unscoped and scoped rules and validates frontmatter', t => {
  const emptyRoot = makeTempRepo(t)
  assert.deepEqual(planRuleInstructionAdapters(emptyRoot), {
    openCodeInstructions: [],
    rules: [],
    scopedRules: [],
    unscopedRules: [],
  })

  const root = makeTempRepo(t)
  writeRule(root, 'b-plain.md', '  Plain rule body  \n')
  writeRule(
    root,
    'a/desc-only.md',
    '---\r\ndescription: General\r\n---\r\nBody with [link](ref.md)\r\n',
  )
  writeRule(
    root,
    'c-single-path.md',
    '---\npaths: src/**\n---\nSingle path rule',
  )
  writeRule(
    root,
    'd-multi-path.md',
    '---\ndescription: Multi\npaths:\n  - src/**/*.ts\n  - test/**/*.ts\n---\nMulti path rule',
  )
  writeFileSync(path.join(root, '.claude', 'rules', 'ignore.txt'), 'nope')
  symlinkSync(
    path.join(root, '.claude', 'rules', 'b-plain.md'),
    path.join(root, '.claude', 'rules', 'link.md'),
  )

  const plan = planRuleInstructionAdapters(root)
  assert.deepEqual(plan.openCodeInstructions, [
    '.claude/rules/a/desc-only.md',
    '.claude/rules/b-plain.md',
  ])
  assert.equal(plan.unscopedRules.length, 2)
  assert.equal(plan.scopedRules.length, 2)
  assert.deepEqual(plan.scopedRules[0]?.paths, ['src/**'])
  assert.deepEqual(plan.scopedRules[1]?.paths, ['src/**/*.ts', 'test/**/*.ts'])

  const codex = renderCodexRuleInstructions(plan, 'AGENTS.md')
  assert.match(codex, /^## Shared vowen instructions/u)
  assert.match(codex, /## \.claude\/rules\/a\/desc-only\.md/u)
  assert.match(codex, /\[link\]\(\.claude\/rules\/a\/ref\.md\)/u)
  assert.match(codex, /## Claude-scoped rules require task-specific loading/u)
  assert.match(
    codex,
    /- \.claude\/rules\/d-multi-path\.md: src\/\*\*\/\*\.ts, test\/\*\*\/\*\.ts/u,
  )

  assert.equal(
    renderCodexRuleInstructions(
      planRuleInstructionAdapters(emptyRoot),
      'AGENTS.md',
    ),
    '',
  )
})

test('planRuleInstructionAdapters rejects malformed rule frontmatter', t => {
  const cases: Array<[string, RegExp]> = [
    ['---\nunclosed: true\n', /unclosed YAML frontmatter/u],
    ['---\nfoo: [\n---\nbody', /invalid YAML frontmatter/u],
    ['---\njust a string\n---\nbody', /frontmatter must be an object/u],
    ['---\n- item\n---\nbody', /frontmatter must be an object/u],
    ['---\n\n---\nbody', /frontmatter must be an object/u],
    ['---\nglobs: "*.ts"\n---\nbody', /unsupported frontmatter field: globs/u],
    ['---\npaths: 123\n---\nbody', /invalid Claude path scope metadata/u],
    [
      '---\npaths:\n  - ok\n  - 42\n---\nbody',
      /invalid Claude path scope metadata/u,
    ],
  ]

  for (const [content, pattern] of cases) {
    const root = makeTempRepo(t)
    writeRule(root, 'bad.md', content)
    assert.throws(() => planRuleInstructionAdapters(root), pattern)
  }
})

test('writeOpenCodeRuleInstructions and findOpenCodeRuleInstructionDrift manage config and receipt', t => {
  const root = makeTempRepo(t)
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [])

  writeRule(root, 'alpha.md', 'Alpha')
  writeRule(root, 'scoped.md', '---\npaths: docs/**\n---\nScoped')
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [
    'missing OpenCode rule instructions',
  ])

  const skippedByReceipt = writeOpenCodeRuleInstructions(root, {
    preservedPaths: new Set([RULE_ADAPTER_RECEIPT_PATH]),
  })
  assert.equal(skippedByReceipt.skipped, true)
  assert.deepEqual(skippedByReceipt.added, [])
  assert.equal(skippedByReceipt.scopedRules.length, 1)
  assert.equal(existsSync(path.join(root, 'opencode.json')), false)

  const skippedByConfig = writeOpenCodeRuleInstructions(root, {
    preservedPaths: new Set(['opencode.json']),
  })
  assert.equal(skippedByConfig.skipped, true)

  const first = writeOpenCodeRuleInstructions(root)
  assert.equal(first.skipped, false)
  assert.deepEqual(first.added, ['.claude/rules/alpha.md'])
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [])

  chmodSync(path.join(root, 'opencode.json'), 0o444)
  chmodSync(path.join(root, RULE_ADAPTER_RECEIPT_PATH), 0o444)
  const second = writeOpenCodeRuleInstructions(root)
  assert.equal(second.skipped, false)
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [])

  writeRule(root, 'beta.md', 'Beta')
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [
    'stale OpenCode rule instructions',
  ])
  const third = writeOpenCodeRuleInstructions(root)
  assert.deepEqual(third.added, [
    '.claude/rules/alpha.md',
    '.claude/rules/beta.md',
  ])
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [])

  chmodSync(path.join(root, 'opencode.json'), 0o644)
  chmodSync(path.join(root, RULE_ADAPTER_RECEIPT_PATH), 0o644)

  writeFileSync(
    path.join(root, 'opencode.json'),
    JSON.stringify({ instructions: 'custom.md', theme: 'dark' }),
    'utf8',
  )
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [
    'stale OpenCode rule instructions',
  ])
  const fourth = writeOpenCodeRuleInstructions(root)
  assert.deepEqual(fourth.added, [
    '.claude/rules/alpha.md',
    '.claude/rules/beta.md',
  ])
  const configAfter = JSON.parse(
    readFileSync(path.join(root, 'opencode.json'), 'utf8'),
  ) as { instructions: string[]; theme: string }
  assert.equal(configAfter.theme, 'dark')
  assert.deepEqual(configAfter.instructions, [
    'custom.md',
    '.claude/rules/alpha.md',
    '.claude/rules/beta.md',
  ])

  writeFileSync(
    path.join(root, 'opencode.json'),
    JSON.stringify({ instructions: ['.claude/rules/alpha.md'] }),
    'utf8',
  )
  writeFileSync(
    path.join(root, RULE_ADAPTER_RECEIPT_PATH),
    JSON.stringify({
      entries: [],
      owner: 'vowen-harness-adapters',
      schemaVersion: 1,
    }),
    'utf8',
  )
  const fifth = writeOpenCodeRuleInstructions(root)
  assert.deepEqual(fifth.added, ['.claude/rules/beta.md'])

  writeFileSync(path.join(root, 'opencode.json'), JSON.stringify({}), 'utf8')
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [
    'stale OpenCode rule instructions',
  ])
  writeOpenCodeRuleInstructions(root)
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [])
})

test('writeOpenCodeRuleInstructions and findOpenCodeRuleInstructionDrift reject malformed files and receipts', t => {
  const root = makeTempRepo(t)
  writeFileSync(path.join(root, 'opencode.json'), '[]', 'utf8')
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [
    'malformed OpenCode configuration',
  ])
  assert.throws(() => writeOpenCodeRuleInstructions(root), TypeError)

  writeFileSync(
    path.join(root, 'opencode.json'),
    JSON.stringify({ instructions: 123 }),
    'utf8',
  )
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [
    'malformed OpenCode instructions',
  ])
  assert.throws(() => writeOpenCodeRuleInstructions(root), TypeError)

  writeFileSync(
    path.join(root, 'opencode.json'),
    JSON.stringify({ instructions: ['ok', 42] }),
    'utf8',
  )
  assert.deepEqual(findOpenCodeRuleInstructionDrift(root), [
    'malformed OpenCode instructions',
  ])
  assert.throws(() => writeOpenCodeRuleInstructions(root), TypeError)

  writeFileSync(path.join(root, 'opencode.json'), '{}', 'utf8')
  mkdirSync(path.dirname(path.join(root, RULE_ADAPTER_RECEIPT_PATH)), {
    recursive: true,
  })
  const invalidReceipts: unknown[] = [
    'not-an-object',
    { entries: [], owner: 'vowen-harness-adapters', schemaVersion: 2 },
    { entries: [], owner: 'other', schemaVersion: 1 },
    { entries: 'bad', owner: 'vowen-harness-adapters', schemaVersion: 1 },
    {
      entries: ['other/a.md'],
      owner: 'vowen-harness-adapters',
      schemaVersion: 1,
    },
    {
      entries: ['.claude/rules/a.txt'],
      owner: 'vowen-harness-adapters',
      schemaVersion: 1,
    },
    {
      entries: ['.claude/rules/../a.md'],
      owner: 'vowen-harness-adapters',
      schemaVersion: 1,
    },
  ]
  for (const payload of invalidReceipts) {
    writeFileSync(
      path.join(root, RULE_ADAPTER_RECEIPT_PATH),
      JSON.stringify(payload),
      'utf8',
    )
    assert.throws(() => writeOpenCodeRuleInstructions(root), TypeError)
    assert.throws(() => findOpenCodeRuleInstructionDrift(root), TypeError)
  }

  // Exercise defensive non-regular-file check in readReceipt
  const receiptPath = path.join(root, RULE_ADAPTER_RECEIPT_PATH)
  fsState.lstatSync = ((
    target: Parameters<typeof lstatSync>[0],
    options?: Parameters<typeof lstatSync>[1],
  ) => {
    if (String(target) === receiptPath && options === undefined) {
      return { isFile: () => false } as ReturnType<typeof lstatSync>
    }
    return lstatSync(target, options as never)
  }) as typeof lstatSync
  assert.throws(
    () => findOpenCodeRuleInstructionDrift(root),
    /Rule adapter receipt is not a regular file/u,
  )
})
