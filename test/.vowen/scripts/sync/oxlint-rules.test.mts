import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPTS_DIR = fileURLToPath(
  new URL('../../../../.vowen/scripts', import.meta.url),
)
const TARGET_PATH = path.join(SCRIPTS_DIR, 'sync', 'oxlint-rules.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const MIRROR_LOCK_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs', 'mirror-lock.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_QUERY = '?oxlint-rules-test-mock=1'
const MOCK_KEY = Symbol.for('vowen.test.oxlintRulesMocks')

interface SpawnSyncMockResult {
  status: number | null
  stdout?: string | Buffer | null | undefined
  stderr?: string | Buffer | null | undefined
}

interface MockState {
  repoRoot: string
  stdout: string[]
  spawnSync?:
    | ((
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => SpawnSyncMockResult)
    | undefined
  writeThroughMirrorLock?:
    | ((filePath: string, data: string) => void)
    | undefined
}

const testRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'oxlint-rules-repo-'))

const mockState: MockState = {
  repoRoot: testRepoRoot,
  stdout: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_SPECIFIERS = new Map<string, string>([
  [
    '../paths.mts',
    `
const state = globalThis[Symbol.for('vowen.test.oxlintRulesMocks')]
export const REPO_ROOT = state.repoRoot
`,
  ],
  [
    '../process/child-process.mts',
    `
const state = globalThis[Symbol.for('vowen.test.oxlintRulesMocks')]
export function spawnSync(command, args = [], options = {}) {
  if (!state.spawnSync) {
    throw new Error('Unexpected unmocked spawnSync: ' + command + ' ' + args.join(' '))
  }
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    '../process/script-output.mts',
    `
const state = globalThis[Symbol.for('vowen.test.oxlintRulesMocks')]
export function writeScriptStdout(chunk) {
  state.stdout.push(String(chunk))
  return true
}
`,
  ],
  [
    '../fs/mirror-lock.mts',
    `
import * as real from ${JSON.stringify(MIRROR_LOCK_URL)}
const state = globalThis[Symbol.for('vowen.test.oxlintRulesMocks')]
export function writeThroughMirrorLock(filePath, data) {
  if (state.writeThroughMirrorLock) {
    return state.writeThroughMirrorLock(filePath, data)
  }
  return real.writeThroughMirrorLock(filePath, data)
}
`,
  ],
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && MOCK_SPECIFIERS.has(specifier)) {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith(MOCK_QUERY)) {
      const cleanUrl = url.slice(0, -MOCK_QUERY.length)
      for (const [specifier, source] of MOCK_SPECIFIERS) {
        const expected = pathToFileURL(
          path.resolve(path.dirname(TARGET_PATH), specifier),
        ).href
        if (cleanUrl === expected) {
          return {
            format: 'module',
            shortCircuit: true,
            source,
          }
        }
      }
    }
    return nextLoad(url, context)
  },
})

const mod = await import('../../../../.vowen/scripts/sync/oxlint-rules.mts')
const {
  assertVowenRunIsContiguous,
  collectVowenActivationSpans,
  countVowenEntryDepth,
  findOxlintrcRulesBlockSpan,
  formatViaOxfmt,
  main,
  reconcileGenerated,
  rewriteIndex,
  rewriteOxlintrc,
  ruleHasSourceTest,
  ruleIds,
  rulesMissingTests,
  toCamel,
} = mod

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(testRepoRoot, { recursive: true, force: true })
})

function resetRepoDir(): void {
  rmSync(testRepoRoot, { recursive: true, force: true })
  mkdirSync(testRepoRoot, { recursive: true })
}

function resetState(t: test.TestContext): void {
  mockState.stdout.length = 0
  mockState.spawnSync = undefined
  mockState.writeThroughMirrorLock = undefined
  resetRepoDir()
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
}

function writeRepoFile(relPath: string, content: string): string {
  const fullPath = path.join(testRepoRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
  return fullPath
}

function captureStderr(t: test.TestContext): string[] {
  const chunks: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      chunks.push(String(chunk))
      return true
    },
  )
  return chunks
}

test('toCamel converts kebab-case rule ids including digits', () => {
  assert.equal(toCamel('no-process-cwd'), 'noProcessCwd')
  assert.equal(toCamel('rule-2a-check'), 'rule2aCheck')
  assert.equal(toCamel('simple'), 'simple')
})

test('formatViaOxfmt strips banners, normalizes trailing newline, and warns on failure', t => {
  resetState(t)
  const stderr = captureStderr(t)

  const ok = formatViaOxfmt('const x = 1', 'index.mts', (cmd, args, opts) => {
    assert.equal(cmd, 'pnpm')
    assert.deepEqual(args, [
      'run',
      '--silent',
      'format',
      '--stdin-filepath=index.mts',
    ])
    assert.equal(opts.cwd, testRepoRoot)
    assert.equal(opts.input, 'const x = 1')
    return {
      status: 0,
      stdout: [
        '> vowen@1.0.0 format',
        'Protected by Vowen Firewall',
        '$ oxfmt --stdin-filepath=index.mts',
        'const x = 1;',
        '=== Vowen Firewall ===',
      ].join('\r\n'),
      stderr: '',
      pid: 1,
      output: [],
      signal: null,
    }
  })
  assert.equal(ok, 'const x = 1;\n')
  assert.equal(stderr.length, 0)

  const failed = formatViaOxfmt('raw-source', 'oxlintrc.json', () => ({
    status: 2,
    stdout: '',
    stderr: 'boom',
    pid: 1,
    output: [],
    signal: null,
  }))
  assert.equal(failed, 'raw-source')
  assert.match(stderr.join(''), /format pipe exited 2/)

  stderr.length = 0
  const emptyOut = formatViaOxfmt('raw-source-2', 'index.mts', () => ({
    status: 0,
    stdout: undefined,
    stderr: '',
    pid: 1,
    output: [],
    signal: null,
  }))
  assert.equal(emptyOut, 'raw-source-2')
  assert.match(stderr.join(''), /format pipe produced no output/)

  mockState.spawnSync = () => ({ status: 0, stdout: 'const y = 2\n\n' })
  assert.equal(formatViaOxfmt('const y = 2', 'index.mts'), 'const y = 2\n')
})

test('ruleIds and rulesMissingTests inspect the rule and template trees', t => {
  resetState(t)

  writeRepoFile('.config/vowen/oxlint-plugin/vowen/beta-rule/index.mts', '')
  writeRepoFile('.config/vowen/oxlint-plugin/vowen/alpha-rule/index.mts', '')
  writeRepoFile('.config/vowen/oxlint-plugin/vowen/_shared/index.mts', '')
  writeRepoFile('.config/vowen/oxlint-plugin/vowen/README.md', '')
  mkdirSync(
    path.join(testRepoRoot, '.config/vowen/oxlint-plugin/vowen/empty-dir'),
    { recursive: true },
  )

  const ids = ruleIds()
  assert.deepEqual(ids, ['alpha-rule', 'beta-rule'])

  // Without template/base/universal (member repo), no missing tests are reported.
  assert.deepEqual(rulesMissingTests(ids), [])

  // With template/base/universal present, missing tests are reported unless found.
  mkdirSync(path.join(testRepoRoot, 'template', 'base', 'universal'), {
    recursive: true,
  })
  writeRepoFile('test/repo/unit/lint-rules/alpha-rule.test.mts', '')

  assert.equal(ruleHasSourceTest(testRepoRoot, 'alpha-rule'), true)
  assert.equal(ruleHasSourceTest(testRepoRoot, 'beta-rule'), false)
  assert.deepEqual(rulesMissingTests(ids), ['beta-rule'])
})

test('rewriteIndex replaces imports and rules registry and wraps long entries', () => {
  const noImports = 'export default { rules: {} }\n'
  assert.equal(rewriteIndex(noImports, ['alpha-rule']), noImports)

  const source = [
    '/** @file header */',
    "import oldRule from './vowen/old-rule/index.mts'",
    '',
    'const plugin = {',
    '  meta: { name: "vowen" },',
    '  rules: {',
    "    'old-rule': oldRule,",
    '  },',
    '}',
    'export default plugin',
    '',
  ].join('\r\n')

  const longId = 'very-long-rule-name-exceeding-eighty-columns-for-oxfmt'
  const rewritten = rewriteIndex(source, ['alpha-rule', longId])

  assert.match(
    rewritten,
    /import alphaRule from '\.\/vowen\/alpha-rule\/index\.mts'/,
  )
  assert.match(
    rewritten,
    /'very-long-rule-name-exceeding-eighty-columns-for-oxfmt':\n      veryLongRuleNameExceedingEightyColumnsForOxfmt,/,
  )
  assert.ok(!rewritten.includes('old-rule'))
  assert.ok(rewritten.includes('export default plugin'))
})

test('findOxlintrcRulesBlockSpan, countVowenEntryDepth, collectVowenActivationSpans, and assertVowenRunIsContiguous', () => {
  assert.throws(
    () => findOxlintrcRulesBlockSpan(['{', '}']),
    /top-level `rules` block not found/,
  )
  assert.throws(
    () => findOxlintrcRulesBlockSpan(['{', '  "rules": {', '    "a": "error"']),
    /could not find end of top-level `rules` block/,
  )

  const lines = [
    '{',
    '  "rules": {',
    '    "vowen/alpha": "error",',
    '    "vowen/beta": [',
    '      "warn",',
    '      { "nested": true }',
    '    ],',
    '    "eslint/no-var": "error"',
    '  }',
    '}',
  ]
  const span = findOxlintrcRulesBlockSpan(lines)
  assert.deepEqual(span, { openIdx: 1, closeIdx: 8 })
  assert.equal(countVowenEntryDepth('    "vowen/beta": [', 0), 1)
  assert.equal(countVowenEntryDepth('      { "nested": true }', 1), 1)
  assert.equal(countVowenEntryDepth('    ],', 1), 0)

  const collected = collectVowenActivationSpans({ ...span, lines })
  assert.deepEqual(collected.socketLineIdx, [2, 3, 4, 5, 6])
  assert.equal(collected.rawEntryByKey.get('vowen/beta')?.length, 4)

  assert.doesNotThrow(() => assertVowenRunIsContiguous([2, 3, 4]))
  assert.throws(
    () => assertVowenRunIsContiguous([2, 4]),
    /vowen\/\* activations are not contiguous/,
  )

  assert.throws(
    () =>
      collectVowenActivationSpans({
        openIdx: 1,
        closeIdx: 3,
        lines: ['{', '  "rules": {', '    "eslint/no-var": "error"', '  }'],
      }),
    /no vowen\/\* activations found/,
  )

  // Malformed line starting with `"vowen/` without a closing quote skips rawEntryByKey.
  const malformed = collectVowenActivationSpans({
    openIdx: 0,
    closeIdx: 2,
    lines: ['  "rules": {', '    "vowen/unterminated', '  }'],
  })
  assert.equal(malformed.rawEntryByKey.size, 0)
})

test('rewriteOxlintrc preserves arrays/errors, normalizes non-error strings, skips dormant rules, and keeps overrides intact', () => {
  const source = [
    '{',
    '  "rules": {',
    '    "vowen/alpha-rule": "warn",',
    '    "vowen/beta-rule": [',
    '      "warn",',
    '      { "allow": ["x"] }',
    '    ],',
    '    "vowen/removed-rule": "error",',
    '    "vowen/keep-last": "error"',
    '  },',
    '  "overrides": [',
    '    {',
    '      "files": ["test/**"],',
    '      "rules": {',
    '        "vowen/alpha-rule": "off"',
    '      }',
    '    }',
    '  ]',
    '}',
    '',
  ].join('\n')

  const result = rewriteOxlintrc(source, [
    'alpha-rule',
    'beta-rule',
    'gamma-rule',
    'keep-last',
    'no-lib-barrel-import',
    'prefer-mirror-lock-write',
  ])

  assert.match(result, /"vowen\/alpha-rule": "error",/)
  assert.match(
    result,
    /"vowen\/beta-rule": \[\n      "warn",\n      \{ "allow": \["x"\] \}\n    \],/,
  )
  assert.match(result, /"vowen\/gamma-rule": "error",/)
  assert.match(result, /"vowen\/keep-last": "error",/)
  assert.ok(!result.includes('removed-rule'))
  assert.ok(!result.includes('no-lib-barrel-import'))
  assert.ok(!result.includes('prefer-mirror-lock-write'))
  assert.match(
    result,
    /"files": \["test\/\*\*"\],\n\s+"rules": \{\n\s+"vowen\/alpha-rule": "off"/,
  )

  // Also exercises `parsed.rules ?? {}` when `rules` sits inside an overrides-like shape.
  const noTopRulesJson = [
    '{',
    '  "overrides": [',
    '    {',
    '  "rules": {',
    '    "vowen/alpha-rule": "error",',
    '    "eslint/no-var": "error"',
    '  }',
    '    }',
    '  ]',
    '}',
  ].join('\n')
  const fromNoTopRules = rewriteOxlintrc(noTopRulesJson, ['alpha-rule'])
  assert.match(fromNoTopRules, /"vowen\/alpha-rule": "error",/)
})

test('reconcileGenerated covers missing, unchanged, formatter-converged, check, syncOwned, and mirror-lock writes', t => {
  resetState(t)

  const missingPath = path.join(testRepoRoot, 'does-not-exist.mts')
  assert.deepEqual(
    reconcileGenerated({
      filePath: missingPath,
      ids: ['alpha-rule'],
      rewrite: s => s,
      oxfmtName: 'index.mts',
      label: 'missing',
      check: true,
    }),
    { drifted: false, problem: undefined },
  )

  const unchangedPath = writeRepoFile('unchanged.mts', 'const a = 1\n')
  assert.deepEqual(
    reconcileGenerated({
      filePath: unchangedPath,
      ids: ['alpha-rule'],
      rewrite: s => s,
      oxfmtName: 'index.mts',
      label: 'unchanged',
      check: false,
    }),
    { drifted: false, problem: undefined },
  )

  const convergedPath = writeRepoFile('converged.mts', 'formatted\n')
  mockState.spawnSync = () => ({ status: 0, stdout: 'formatted\n' })
  assert.deepEqual(
    reconcileGenerated({
      filePath: convergedPath,
      ids: ['alpha-rule'],
      rewrite: () => 'rewritten-differently\n',
      oxfmtName: 'index.mts',
      label: 'converged',
      check: false,
    }),
    { drifted: false, problem: undefined },
  )

  const driftedPath = writeRepoFile('drifted.mts', 'old\n')
  mockState.spawnSync = () => ({ status: 0, stdout: 'new\n' })
  assert.deepEqual(
    reconcileGenerated({
      filePath: driftedPath,
      ids: ['alpha-rule'],
      rewrite: () => 'new-raw\n',
      oxfmtName: 'index.mts',
      label: '.config/oxlint-plugin/index.mts',
      check: true,
    }),
    {
      drifted: true,
      problem:
        '.config/oxlint-plugin/index.mts is out of sync with the plugin vowen/ rules. Run `pnpm run sync-oxlint-rules`.',
    },
  )

  assert.deepEqual(
    reconcileGenerated({
      syncOwned: true,
      filePath: driftedPath,
      ids: ['alpha-rule'],
      rewrite: () => 'new-raw\n',
      oxfmtName: 'index.mts',
      label: '.config/oxlint-plugin/index.mts',
      check: false,
    }),
    { drifted: true, problem: undefined },
  )
  assert.match(
    mockState.stdout.join(''),
    /live mirror is sync-owned; the template write lands it/,
  )
  assert.equal(readFileSync(driftedPath, 'utf8'), 'old\n')

  chmodSync(driftedPath, 0o444)
  assert.deepEqual(
    reconcileGenerated({
      filePath: driftedPath,
      ids: ['alpha-rule'],
      rewrite: () => 'new-raw\n',
      oxfmtName: 'index.mts',
      label: '.config/oxlint-plugin/index.mts',
      check: false,
    }),
    { drifted: true, problem: undefined },
  )
  assert.equal(readFileSync(driftedPath, 'utf8'), 'new\n')
  assert.equal(statSync(driftedPath).mode & 0o777, 0o444)
  chmodSync(driftedPath, 0o644)
})

function seedRepoFixture(options: { inSync: boolean; withTest: boolean }): {
  templateIndexPath: string
  templateOxlintrcPath: string
} {
  writeRepoFile('.config/vowen/oxlint-plugin/vowen/alpha-rule/index.mts', '')
  if (options.withTest) {
    writeRepoFile('test/repo/unit/lint-rules/alpha-rule.test.mts', '')
  } else {
    mkdirSync(path.join(testRepoRoot, 'template', 'base', 'universal'), {
      recursive: true,
    })
  }

  const syncedIndex = [
    "import alphaRule from './vowen/alpha-rule/index.mts'",
    'const plugin = {',
    '  rules: {',
    "    'alpha-rule': alphaRule,",
    '  },',
    '}',
    'export default plugin',
    '',
  ].join('\n')
  const staleIndex = [
    "import oldRule from './vowen/old-rule/index.mts'",
    'const plugin = {',
    '  rules: {',
    "    'old-rule': oldRule,",
    '  },',
    '}',
    'export default plugin',
    '',
  ].join('\n')

  const syncedOxlintrc = [
    '{',
    '  "rules": {',
    '    "vowen/alpha-rule": "error",',
    '    "eslint/no-var": "error"',
    '  }',
    '}',
    '',
  ].join('\n')
  const staleOxlintrc = [
    '{',
    '  "rules": {',
    '    "vowen/old-rule": "error",',
    '    "eslint/no-var": "error"',
    '  }',
    '}',
    '',
  ].join('\n')

  writeRepoFile(
    '.config/vowen/oxlint-plugin/index.mts',
    options.inSync ? syncedIndex : staleIndex,
  )
  writeRepoFile(
    '.config/vowen/oxlintrc.json',
    options.inSync ? syncedOxlintrc : staleOxlintrc,
  )
  const templateIndexPath = writeRepoFile(
    'template/base/universal/.config/vowen/oxlint-plugin/index.mts',
    options.inSync ? syncedIndex : staleIndex,
  )
  const templateOxlintrcPath = writeRepoFile(
    'template/base/universal/.config/vowen/oxlintrc.json',
    options.inSync ? syncedOxlintrc : staleOxlintrc,
  )

  return { templateIndexPath, templateOxlintrcPath }
}

test('main reports in-sync and no-changes when wiring matches rule inventory', t => {
  resetState(t)
  const stderr = captureStderr(t)
  seedRepoFixture({ inSync: true, withTest: true })

  process.argv = ['node', TARGET_PATH, '--check']
  assert.equal(main(), 0)
  assert.match(mockState.stdout.join(''), /rule wiring is in sync/)
  assert.equal(stderr.length, 0)

  mockState.stdout.length = 0
  process.argv = ['node', TARGET_PATH]
  assert.equal(main(), 0)
  assert.match(mockState.stdout.join(''), /no changes/)
  assert.equal(stderr.length, 0)
})

test('main fails --check and warns in write mode when drifted or missing tests', t => {
  resetState(t)
  const stderr = captureStderr(t)
  const { templateIndexPath, templateOxlintrcPath } = seedRepoFixture({
    inSync: false,
    withTest: false,
  })
  mockState.spawnSync = (_cmd, _args, opts) => ({
    status: 0,
    stdout: String(opts['input'] ?? ''),
  })

  process.argv = ['node', TARGET_PATH, '--check']
  assert.equal(main(), 1)
  assert.match(stderr.join(''), /5 issue\(s\):/)
  assert.match(stderr.join(''), /rule 'alpha-rule' has no/)

  stderr.length = 0
  mockState.stdout.length = 0
  process.argv = ['node', TARGET_PATH]
  assert.equal(main(), 0)
  assert.match(mockState.stdout.join(''), /regenerated rule wiring/)
  assert.match(stderr.join(''), /WARNING — 1 rule\(s\) missing a test/)
  assert.match(readFileSync(templateIndexPath, 'utf8'), /alpha-rule/)
  assert.match(readFileSync(templateOxlintrcPath, 'utf8'), /vowen\/alpha-rule/)
})

test('oxlint-rules CLI handles --describe --json, --help, and --check via isMainModule', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oxlint-rules-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(
    path.join(dir, '.config', 'vowen', 'oxlint-plugin', 'vowen', 'alpha-rule'),
    { recursive: true },
  )
  writeFileSync(
    path.join(
      dir,
      '.config',
      'vowen',
      'oxlint-plugin',
      'vowen',
      'alpha-rule',
      'index.mts',
    ),
    '',
  )
  writeFileSync(
    path.join(dir, '.config', 'vowen', 'oxlint-plugin', 'index.mts'),
    [
      "import alphaRule from './vowen/alpha-rule/index.mts'",
      'const plugin = {',
      '  rules: {',
      "    'alpha-rule': alphaRule,",
      '  },',
      '}',
      'export default plugin',
      '',
    ].join('\n'),
  )
  writeFileSync(
    path.join(dir, '.config', 'vowen', 'oxlintrc.json'),
    [
      '{',
      '  "rules": {',
      '    "vowen/alpha-rule": "error",',
      '    "eslint/no-var": "error"',
      '  }',
      '}',
      '',
    ].join('\n'),
  )

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

const TARGET_URL = ${JSON.stringify(TARGET_URL)}
const PATHS_URL = ${JSON.stringify(PATHS_URL)}
const CLI_REPO_ROOT = ${JSON.stringify(dir)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === '../paths.mts') {
      const resolved = nextResolve(specifier, context)
      return { ...resolved, url: resolved.url + '?cli-mock=1' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === PATHS_URL + '?cli-mock=1') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(CLI_REPO_ROOT) + '\\n',
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const runCli = (args: string[]) => {
    const env = { ...process.env }
    delete env['NODE_COMPILE_CACHE']
    return nodeSpawnSync(
      process.execPath,
      ['--import', hookPath, TARGET_PATH, ...args],
      { cwd: dir, encoding: 'utf8', env },
    )
  }

  const described = runCli(['--describe', '--json'])
  assert.equal(described.status, 0, described.stderr)
  const meta = JSON.parse(described.stdout) as {
    description: string
    name: string
  }
  assert.equal(meta.name, 'oxlint-rules.mts')
  assert.match(meta.description, /oxlint plugin registration/)

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(
    helped.stdout,
    /Usage: node \.vowen\/scripts\/sync\/oxlint-rules\.mts/,
  )

  const checked = runCli(['--check'])
  assert.equal(checked.status, 0, checked.stderr)
  assert.match(checked.stdout, /rule wiring is in sync/)
})
