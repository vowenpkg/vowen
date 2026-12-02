import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

type LoggerSink = {
  log: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

interface DiffNarrowMockState {
  spawn: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<{ stdout?: unknown; stderr?: unknown; code?: number }>
  readFileSync: (
    fdOrPath: number | string | Buffer | URL,
    encoding?: BufferEncoding,
  ) => string | Buffer
  logger?: LoggerSink | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.diffNarrow.mocks')
const globals = globalThis as Record<PropertyKey, unknown>

const state: DiffNarrowMockState = {
  spawn: async () => ({ code: 0, stdout: '', stderr: '' }),
  readFileSync: () => '',
}
globals[MOCK_KEY] = state

const mockModules: Record<string, string> = {
  'mock:dn-process': `
    const s = globalThis[Symbol.for('vowen.test.diffNarrow.mocks')]
    export async function spawn(cmd, args = [], opts = {}) {
      return await s.spawn(cmd, args, opts)
    }
  `,
  'mock:dn-fs': `
    import * as actualFs from 'node:fs'
    const s = globalThis[Symbol.for('vowen.test.diffNarrow.mocks')]
    export * from 'node:fs'
    export function readFileSync(fdOrPath, encoding) {
      if (fdOrPath === 0) {
        return s.readFileSync(fdOrPath, encoding)
      }
      return actualFs.readFileSync(fdOrPath, encoding)
    }
  `,
  'mock:dn-logger': `
    const sym = Symbol.for('vowen.test.diffNarrow.mocks')
    export function getDefaultLogger() {
      return {
        log(...args) {
          const sink = globalThis[sym]?.logger
          if (sink) {
            sink.log(...args)
            return
          }
          process.stdout.write(args.map(String).join(' ') + '\\n')
        },
        error(...args) {
          const sink = globalThis[sym]?.logger
          if (sink) {
            sink.error(...args)
            return
          }
          process.stderr.write(args.map(String).join(' ') + '\\n')
        },
      }
    }
  `,
}

const specifierMap: Record<string, string> = {
  './process.mts': 'mock:dn-process',
  'node:fs': 'mock:dn-fs',
  '../logger/default.mts': 'mock:dn-logger',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url in mockModules) {
      return {
        format: 'module',
        shortCircuit: true,
        source: mockModules[url]!,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/weekly-update/diff-narrow.mts',
      )
    ) {
      const mapped = specifierMap[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
})

const {
  bareDependencyName,
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_DEPS,
  DEFAULT_MAX_TRANSITIVES,
  isMajorBump,
  main,
  narrowDependencyDiff,
  parseCliArgs,
  parseDependencyDiff,
  parseSpecMajor,
  splitPackageNameVersion,
} = await import('../../../../.vowen/scripts/weekly-update/diff-narrow.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/weekly-update/diff-narrow.mts',
    import.meta.url,
  ),
)

function resetMocks(): { logs: string[]; errors: string[] } {
  const logs: string[] = []
  const errors: string[] = []
  state.spawn = async () => ({ code: 0, stdout: '', stderr: '' })
  state.readFileSync = () => ''
  state.logger = {
    log: (...args: unknown[]) => logs.push(args.map(String).join(' ')),
    error: (...args: unknown[]) => errors.push(args.map(String).join(' ')),
  }
  return { logs, errors }
}

test('exports default cap constants', () => {
  assert.equal(DEFAULT_MAX_DEPS, 40)
  assert.equal(DEFAULT_MAX_TRANSITIVES, 25)
  assert.equal(DEFAULT_MAX_CHARS, 4000)
})

test('splitPackageNameVersion parses scoped, unscoped, peer-suffixed, and invalid keys', () => {
  assert.deepEqual(splitPackageNameVersion('lodash@4.17.21'), {
    name: 'lodash',
    version: '4.17.21',
  })
  assert.deepEqual(splitPackageNameVersion('@babel/parser@7.29.3'), {
    name: '@babel/parser',
    version: '7.29.3',
  })
  assert.deepEqual(
    splitPackageNameVersion("'vite@8.1.5(@types/node@26.1.1)'"),
    {
      name: 'vite',
      version: '8.1.5',
    },
  )
  assert.equal(splitPackageNameVersion('lodash'), undefined)
  assert.equal(splitPackageNameVersion('@scope/pkg'), undefined)
  assert.equal(splitPackageNameVersion('foo@'), undefined)
  assert.equal(splitPackageNameVersion('@1.0.0'), undefined)
  assert.equal(splitPackageNameVersion(''), undefined)
})

test('bareDependencyName strips version-range selectors while preserving scope', () => {
  assert.equal(bareDependencyName('lodash'), 'lodash')
  assert.equal(bareDependencyName('lru-cache@>=10'), 'lru-cache')
  assert.equal(bareDependencyName('@babel/core'), '@babel/core')
  assert.equal(bareDependencyName('@babel/core@>=7'), '@babel/core')
})

test('parseSpecMajor and isMajorBump handle numeric specs, ranges, aliases, and nulls', () => {
  assert.equal(parseSpecMajor('^16.27.0'), 16)
  assert.equal(parseSpecMajor('~1.2.3'), 1)
  assert.equal(parseSpecMajor('>=10'), 10)
  assert.equal(parseSpecMajor(' 0.9.1 '), 0)

  for (const nonNumeric of [
    '',
    '   ',
    'catalog:',
    'catalog:default',
    'workspace:*',
    'npm:foo@^1.0.0',
    'link:../local',
    'file:../pkg.tgz',
    'git+https://github.com/org/repo.git',
    'https://example.com/pkg.tgz',
    'http://example.com/pkg.tgz',
    '*',
    'x',
    'X',
    'latest',
    'next',
  ]) {
    assert.equal(parseSpecMajor(nonNumeric), undefined, nonNumeric)
  }

  assert.equal(isMajorBump(null, '^1.0.0'), false)
  assert.equal(isMajorBump('^1.0.0', null), false)
  assert.equal(isMajorBump(null, null), false)
  assert.equal(isMajorBump('catalog:', '^2.0.0'), false)
  assert.equal(isMajorBump('^1.0.0', 'workspace:*'), false)
  assert.equal(isMajorBump('^1.2.0', '^1.5.0'), false)
  assert.equal(isMajorBump('^1.2.0', '^2.0.0'), true)
  assert.equal(isMajorBump('>=10', '>=11'), true)
})

test('parseDependencyDiff parses manifests, workspace catalogs/overrides, and lockfile changes', () => {
  const diff = [
    'diff --git a/README.md b/README.md',
    'index 1111111..2222222 100644',
    '--- a/README.md',
    '+++ b/README.md',
    '@@ -1 +1 @@',
    '-old line',
    '+new line',
    '',
    'diff --git a/package.json b/package.json',
    'new file mode 100644',
    'index 0000000..3333333',
    '--- a/package.json',
    '+++ b/package.json',
    '@@ -1,20 +1,22 @@',
    ' {',
    '+  "version": "1.0.0",',
    '   "dependencies": {',
    '     "unchanged": "^1.0.0",',
    '+    // not a valid manifest entry',
    '-    "alpha": "^1.0.0",',
    '+    "alpha": "^2.0.0",',
    '+    "added-pkg": "^3.1.0",',
    '-    "removed-pkg": "^0.5.0"',
    '   },',
    '   "devDependencies": {',
    '-    "alpha": "^1.0.0",',
    '+    "alpha": "^1.1.0"',
    '   }',
    'diff --git a/packages/app/package.json b/packages/app/package.json',
    'deleted file mode 100644',
    'rename from packages/old/package.json',
    'similarity index 90%',
    '--- a/packages/app/package.json',
    '+++ b/packages/app/package.json',
    '@@ -1,10 +1,10 @@',
    '   "optionalDependencies": {',
    '-    "opt-dep": "^1.0.0",',
    '+    "opt-dep": "^1.2.0"',
    '   },',
    '   "peerDependencies": {',
    '+    "peer-dep": ">=18"',
    '   }',
    'diff --git a/pnpm-workspace.yaml b/pnpm-workspace.yaml',
    '--- a/pnpm-workspace.yaml',
    '+++ b/pnpm-workspace.yaml',
    '@@ -1,5 +1,6 @@ packages:',
    "-  - 'packages/*'",
    "+  - 'apps/*'",
    '@@ -8,4 +9,6 @@ catalog:',
    '-  zod: ^3.23.0',
    '+  zod: ^4.0.0',
    '   unchanged-cat: 1.0.0',
    '@@ -20,3 +22,5 @@',
    ' catalogs:',
    '+  default:',
    "+    cat-scoped: '^1.2.0'",
    ' overrides:',
    '-  "lru-cache@>=10": ^10.0.0',
    '+  "lru-cache@>=10": ^11.0.0',
    "+  '@babel/core@>=7': '^7.25.0'",
    ' onlyBuiltDependencies:',
    '+  - esbuild',
    'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml',
    '--- a/pnpm-lock.yaml',
    '+++ b/pnpm-lock.yaml',
    '@@ -10,12 +10,18 @@ packages:',
    '+  not-a-version-key:',
    '   ctx-only@1.0.0:',
    '     resolution: {integrity: sha512-ctx}',
    "-  'bumped-trans@1.0.0':",
    "+  'bumped-trans@1.1.0':",
    '+  added-pkg@3.1.0:',
    '+    requiresBuild: true',
    "+  '@scope/new-trans@2.4.0(react@19.0.0)':",
    '     requiresBuild: true',
    '+  plain-trans@0.9.0:',
    '+  plain-trans@0.9.1:',
  ].join('\r\n')

  const model = parseDependencyDiff(diff)

  assert.deepEqual(model.deps, [
    {
      name: '@babel/core',
      from: null,
      to: '^7.25.0',
      kind: 'override',
      major: false,
      isNew: true,
      removed: false,
      newInstallScripts: false,
    },
    {
      name: 'added-pkg',
      from: null,
      to: '^3.1.0',
      kind: 'dep',
      major: false,
      isNew: true,
      removed: false,
      newInstallScripts: true,
    },
    {
      name: 'alpha',
      from: '^1.0.0',
      to: '^2.0.0',
      kind: 'dep',
      major: true,
      isNew: false,
      removed: false,
      newInstallScripts: false,
    },
    {
      name: 'alpha',
      from: '^1.0.0',
      to: '^1.1.0',
      kind: 'devDep',
      major: false,
      isNew: false,
      removed: false,
      newInstallScripts: false,
    },
    {
      name: 'cat-scoped',
      from: null,
      to: '^1.2.0',
      kind: 'catalog',
      major: false,
      isNew: true,
      removed: false,
      newInstallScripts: false,
    },
    {
      name: 'lru-cache',
      from: '^10.0.0',
      to: '^11.0.0',
      kind: 'override',
      major: true,
      isNew: false,
      removed: false,
      newInstallScripts: false,
    },
    {
      name: 'opt-dep',
      from: '^1.0.0',
      to: '^1.2.0',
      kind: 'optional',
      major: false,
      isNew: false,
      removed: false,
      newInstallScripts: false,
    },
    {
      name: 'peer-dep',
      from: null,
      to: '>=18',
      kind: 'peer',
      major: false,
      isNew: true,
      removed: false,
      newInstallScripts: false,
    },
    {
      name: 'removed-pkg',
      from: '^0.5.0',
      to: null,
      kind: 'dep',
      major: false,
      isNew: false,
      removed: true,
      newInstallScripts: false,
    },
    {
      name: 'zod',
      from: '^3.23.0',
      to: '^4.0.0',
      kind: 'catalog',
      major: true,
      isNew: false,
      removed: false,
      newInstallScripts: false,
    },
  ])

  assert.deepEqual(model.transitives, [
    {
      name: '@scope/new-trans',
      version: '2.4.0',
      newInstallScripts: true,
    },
    {
      name: 'plain-trans',
      version: '0.9.0',
      newInstallScripts: false,
    },
  ])
})

test('narrowDependencyDiff ranks by signal score, preserves full counts, and enforces caps and char budget', () => {
  const model = {
    deps: [
      {
        name: 'minor-bump',
        from: '^1.0.0',
        to: '^1.1.0',
        kind: 'dep' as const,
        major: false,
        isNew: false,
        removed: false,
        newInstallScripts: false,
      },
      {
        name: 'removed-dep',
        from: '^1.0.0',
        to: null,
        kind: 'dep' as const,
        major: false,
        isNew: false,
        removed: true,
        newInstallScripts: false,
      },
      {
        name: 'new-dep-b',
        from: null,
        to: '^1.0.0',
        kind: 'dep' as const,
        major: false,
        isNew: true,
        removed: false,
        newInstallScripts: false,
      },
      {
        name: 'new-dep-a',
        from: null,
        to: '^1.0.0',
        kind: 'dep' as const,
        major: false,
        isNew: true,
        removed: false,
        newInstallScripts: false,
      },
      {
        name: 'script-dep',
        from: '^1.0.0',
        to: '^1.2.0',
        kind: 'dep' as const,
        major: false,
        isNew: false,
        removed: false,
        newInstallScripts: true,
      },
      {
        name: 'major-dep',
        from: '^1.0.0',
        to: '^2.0.0',
        kind: 'dep' as const,
        major: true,
        isNew: false,
        removed: false,
        newInstallScripts: false,
      },
    ],
    transitives: [
      { name: 'z-plain', version: '1.0.0', newInstallScripts: false },
      { name: 'a-plain', version: '1.0.0', newInstallScripts: false },
      { name: 'b-script', version: '2.0.0', newInstallScripts: true },
    ],
  }

  const full = narrowDependencyDiff(model)
  assert.equal(full.truncated, false)
  assert.equal(full.droppedLockfileBody, true)
  assert.equal(full.newTransitiveCount, 3)
  assert.deepEqual(full.counts, {
    changed: 3,
    added: 2,
    removed: 1,
    major: 1,
    withInstallScripts: 1,
    newTransitives: 3,
  })
  assert.deepEqual(
    full.addedDeps.map(d => d.name),
    [
      'major-dep',
      'script-dep',
      'new-dep-a',
      'new-dep-b',
      'removed-dep',
      'minor-bump',
    ],
  )
  assert.deepEqual(
    full.newTransitives.map(t => t.name),
    ['b-script', 'a-plain', 'z-plain'],
  )

  const capped = narrowDependencyDiff(model, {
    maxDeps: 3,
    maxTransitives: 2,
  })
  assert.equal(capped.truncated, true)
  assert.equal(capped.addedDeps.length, 3)
  assert.equal(capped.newTransitives.length, 2)
  assert.deepEqual(capped.counts, full.counts)

  // Budget tight enough to drop all transitives and some deps.
  const depBudget = narrowDependencyDiff(model, { maxChars: 420 })
  assert.equal(depBudget.truncated, true)
  assert.equal(depBudget.newTransitives.length, 0)
  assert.ok(depBudget.addedDeps.length > 0)
  assert.ok(depBudget.addedDeps.length < model.deps.length)
  assert.ok(JSON.stringify(depBudget).length <= 420)
  assert.deepEqual(depBudget.counts, full.counts)

  // Budget below empty skeleton terminates cleanly with both arrays empty.
  const floorBudget = narrowDependencyDiff(model, { maxChars: 10 })
  assert.equal(floorBudget.truncated, true)
  assert.deepEqual(floorBudget.addedDeps, [])
  assert.deepEqual(floorBudget.newTransitives, [])
  assert.deepEqual(floorBudget.counts, full.counts)
})

test('parseCliArgs handles space-separated, inline =, --pretty, and unknown flags', () => {
  assert.deepEqual(
    parseCliArgs([
      '--from',
      'HEAD~1',
      '--to',
      'HEAD',
      '--max-deps',
      '10',
      '--max-transitives',
      '5',
      '--max-chars',
      '500',
      '--pretty',
      '--unknown',
    ]),
    {
      from: 'HEAD~1',
      to: 'HEAD',
      maxDeps: 10,
      maxTransitives: 5,
      maxChars: 500,
      pretty: true,
      help: false,
    },
  )

  assert.deepEqual(
    parseCliArgs([
      '--from=main',
      '--to=feature',
      '--max-deps=15',
      '--max-transitives=6',
      '--max-chars=600',
    ]),
    {
      from: 'main',
      to: 'feature',
      maxDeps: 15,
      maxTransitives: 6,
      maxChars: 600,
      pretty: false,
      help: false,
    },
  )
})

test('main handles TTY empty input, piped stdin, and --from/--to git diffs', async t => {
  const { logs, errors } = resetMocks()
  const origIsTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  t.after(() => {
    if (origIsTTY) {
      Object.defineProperty(process.stdin, 'isTTY', origIsTTY)
    }
  })

  // 1. TTY with no --from returns exit code 2 and prints usage.
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: true,
  })
  assert.equal(await main([]), 2)
  assert.equal(logs.length, 0)
  assert.match(errors[0] ?? '', /no diff on stdin/)
  assert.match(
    errors[1] ?? '',
    /Usage: node \.vowen\/scripts\/weekly-update\/diff-narrow\.mts/,
  )

  // 2. Non-TTY with empty stdin returns exit code 2.
  logs.length = 0
  errors.length = 0
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })
  state.readFileSync = () => '   \n'
  assert.equal(await main([]), 2)
  assert.match(errors[0] ?? '', /no diff on stdin/)

  // 3. Non-TTY with valid diff on stdin outputs single-line JSON and returns 0.
  logs.length = 0
  errors.length = 0
  state.readFileSync = () =>
    [
      'diff --git a/package.json b/package.json',
      '+++ b/package.json',
      '  "dependencies": {',
      '+    "lodash": "^4.17.21"',
      '  }',
    ].join('\n')
  assert.equal(await main([]), 0)
  assert.equal(errors.length, 0)
  assert.equal(logs.length, 1)
  assert.equal(logs[0]!.includes('\n'), false)
  const stdinParsed = JSON.parse(logs[0]!) as {
    addedDeps: Array<{ name: string }>
    droppedLockfileBody: boolean
  }
  assert.equal(stdinParsed.droppedLockfileBody, true)
  assert.deepEqual(
    stdinParsed.addedDeps.map(d => d.name),
    ['lodash'],
  )

  // 4. --from without --to and --pretty spawns git diff twice and pretty-prints JSON.
  logs.length = 0
  errors.length = 0
  const gitCalls: Array<{ cmd: string; args: readonly string[] }> = []
  state.spawn = async (cmd, args) => {
    gitCalls.push({ cmd, args })
    if (args.includes('pnpm-lock.yaml')) {
      return {
        code: 0,
        stdout: [
          'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml',
          '+++ b/pnpm-lock.yaml',
          '+  trans-one@1.0.0:',
        ].join('\n'),
      }
    }
    return {
      code: 0,
      stdout: [
        'diff --git a/package.json b/package.json',
        '+++ b/package.json',
        '  "dependencies": {',
        '-    "pkg-a": "^1.0.0",',
        '+    "pkg-a": "^2.0.0"',
        '  }',
      ].join('\n'),
    }
  }
  assert.equal(await main(['--from', 'HEAD~1', '--pretty']), 0)
  assert.equal(gitCalls.length, 2)
  assert.equal(gitCalls[0]!.cmd, 'git')
  assert.deepEqual(gitCalls[0]!.args, [
    'diff',
    '--unified=1000',
    'HEAD~1',
    '--',
    'package.json',
    ':(glob)**/package.json',
    'pnpm-workspace.yaml',
  ])
  assert.deepEqual(gitCalls[1]!.args, [
    'diff',
    '--unified=3',
    'HEAD~1',
    '--',
    'pnpm-lock.yaml',
  ])
  assert.ok(logs[0]!.includes('\n'))
  const prettyParsed = JSON.parse(logs[0]!) as {
    counts: { major: number; newTransitives: number }
  }
  assert.equal(prettyParsed.counts.major, 1)
  assert.equal(prettyParsed.counts.newTransitives, 1)

  // 5. --from and --to with undefined stdout falls back to empty string -> exit 2.
  logs.length = 0
  errors.length = 0
  gitCalls.length = 0
  state.spawn = async (cmd, args) => {
    gitCalls.push({ cmd, args })
    return { code: 0, stdout: undefined }
  }
  assert.equal(await main(['--from=abc', '--to=def']), 2)
  assert.deepEqual(gitCalls[0]!.args.slice(0, 5), [
    'diff',
    '--unified=1000',
    'abc',
    'def',
    '--',
  ])
})

test('CLI entrypoint executes via isMainModule for --describe, --help, and piped stdin', () => {
  const describeRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as {
    name: string
    description: string
  }
  assert.equal(manifest.name, 'diff-narrow.mts')
  assert.match(manifest.description, /narrows a dependency diff/)

  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/weekly-update\/diff-narrow\.mts/,
  )

  const diffInput = [
    'diff --git a/package.json b/package.json',
    '+++ b/package.json',
    '  "dependencies": {',
    '+    "tiny-pkg": "^1.0.0"',
    '  }',
  ].join('\n')
  const okRes = spawnSync(process.execPath, [SCRIPT_PATH], {
    input: diffInput,
    encoding: 'utf8',
  })
  assert.equal(okRes.status, 0, okRes.stderr)
  const summary = JSON.parse(okRes.stdout) as {
    addedDeps: Array<{ name: string }>
    droppedLockfileBody: boolean
  }
  assert.equal(summary.droppedLockfileBody, true)
  assert.deepEqual(
    summary.addedDeps.map(d => d.name),
    ['tiny-pkg'],
  )

  const emptyRes = spawnSync(process.execPath, [SCRIPT_PATH], {
    input: '  \n',
    encoding: 'utf8',
  })
  assert.equal(emptyRes.status, 2)
  assert.match(emptyRes.stderr, /no diff on stdin/)
})
