import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  GitRunner,
  PinFinding,
  Unit,
} from '../../../../.vowen/scripts/check/action-pins-are-current.mts'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/action-pins-are-current.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href
const DEFAULT_REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))

interface GitSyncReturn {
  status: number | null
  stdout: string | null
}

type GitSyncHandler = (
  args: readonly string[],
  options?: { cwd?: string },
) => GitSyncReturn

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface DebugEntry {
  namespace: string
  args: unknown[]
}

interface MockState {
  repoRoot: string
  gitSyncHandler: GitSyncHandler
  logs: LogEntry[]
  debugs: DebugEntry[]
}

const MOCK_KEY = Symbol.for('vowen.test.actionPinsAreCurrentMocks')
const mockState: MockState = {
  repoRoot: DEFAULT_REPO_ROOT,
  gitSyncHandler: () => ({ status: 0, stdout: '' }),
  logs: [],
  debugs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:action-pins-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.actionPinsAreCurrentMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:action-pins-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.actionPinsAreCurrentMocks')
          export function gitSync(args, options) {
            return globalThis[key].gitSyncHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:action-pins-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.actionPinsAreCurrentMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              success: m => emit('success', m),
            }
          }
        `,
      }
    }
    if (url === 'mock:action-pins-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.actionPinsAreCurrentMocks')
          export function debugNs(namespace, ...args) {
            globalThis[key].debugs.push({ namespace, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:action-pins-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:action-pins-git-exec' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:action-pins-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:action-pins-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/action-pins-are-current.mts')

const {
  applyFix,
  buildUnits,
  closureFor,
  coversRead,
  detectEscapingReads,
  findStalePins,
  findUndeclared,
  hasBlockingPinProblems,
  listActionNames,
  listWorkflowNames,
  main,
  parseDeclaredDataDeps,
  parseInternalPins,
  parseRepoFromRemote,
  partitionPinProblems,
  reportPinProblems,
  resolveBase,
  resolveSelfRepo,
  rewritePin,
  stripYamlComments,
  unitFile,
  unitId,
  unitOwnPaths,
} = mod

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const SHA_C = 'cccccccccccccccccccccccccccccccccccccccc'
const SHA_HEAD = 'dddddddddddddddddddddddddddddddddddddddd'

function setMockRepoRoot(dir: string): void {
  mockState.repoRoot = dir
  const sync = (mockState as unknown as { syncRepoRoot?: (d: string) => void })
    .syncRepoRoot
  sync?.(dir)
}

function makeTempRepo(t: test.TestContext, prefix = 'action-pins-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(repoRoot: string, rel: string, content: string): string {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

function withIsolatedMainEnv(
  t: test.TestContext,
  repoRoot: string,
  argv: string[],
  gitHandler: GitSyncHandler,
): void {
  const prevRoot = mockState.repoRoot
  const prevGit = mockState.gitSyncHandler
  const prevArgv = process.argv
  const prevExitCode = process.exitCode

  setMockRepoRoot(repoRoot)
  mockState.gitSyncHandler = gitHandler
  mockState.logs.length = 0
  mockState.debugs.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH, ...argv]
  process.exitCode = undefined

  t.after(() => {
    setMockRepoRoot(prevRoot)
    mockState.gitSyncHandler = prevGit
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('unitId, unitFile, and unitOwnPaths handle actions and workflows', () => {
  assert.equal(unitId({ kind: 'actions', name: 'setup' }), 'actions/setup')
  assert.equal(unitId({ kind: 'workflows', name: 'ci' }), 'workflows/ci')

  assert.equal(
    unitFile({ kind: 'actions', name: 'setup' }),
    '.github/actions/setup/action.yml',
  )
  assert.equal(
    unitFile({ kind: 'workflows', name: 'ci' }),
    '.github/workflows/ci.yml',
  )

  assert.deepEqual(unitOwnPaths({ kind: 'actions', name: 'setup' }), [
    '.github/actions/setup',
  ])
  assert.deepEqual(unitOwnPaths({ kind: 'workflows', name: 'ci' }), [
    '.github/workflows/ci.yml',
  ])
})

test('stripYamlComments strips full-line and inline comments across LF and CRLF', () => {
  const input = [
    '# full line comment',
    '  # indented comment',
    'uses: Org/Repo/.github/actions/setup@' + SHA_A + ' # trailing comment',
    'value: foo#bar # kept inline hash, stripped trailing',
    'plain: ok   ',
  ].join('\r\n')

  assert.equal(
    stripYamlComments(input),
    [
      '',
      '',
      `uses: Org/Repo/.github/actions/setup@${SHA_A}`,
      'value: foo#bar',
      'plain: ok',
    ].join('\n'),
  )
})

test('detectEscapingReads resolves in-repo paths, skips escapes and comments, deduplicates and sorts', () => {
  const content = [
    '# ${GITHUB_ACTION_PATH}/../ignored-comment.txt',
    'run: |',
    '  cat "${GITHUB_ACTION_PATH}/../lib/helper.mjs"',
    '  cat "${GITHUB_ACTION_PATH}/../../shared.json"',
    '  cat "${GITHUB_ACTION_PATH}/../../../external-tools.json"',
    '  cat "${GITHUB_ACTION_PATH}/../lib/helper.mjs"',
    '  cat "${GITHUB_ACTION_PATH}/../../../../outside-repo.txt"',
  ].join('\n')

  assert.deepEqual(detectEscapingReads('setup', content), [
    '.github/actions/lib/helper.mjs',
    '.github/shared.json',
    'external-tools.json',
  ])
  assert.deepEqual(detectEscapingReads('setup', 'echo hi'), [])
})

test('parseDeclaredDataDeps normalizes, ignores empty entries, deduplicates, and sorts', () => {
  const content = [
    '# sync-data-deps: external-tools.json, .github/actions/lib/ , ',
    'name: setup',
    '# sync-data-deps: ./scripts/tool.mjs, external-tools.json',
  ].join('\r\n')

  assert.deepEqual(parseDeclaredDataDeps(content), [
    '.github/actions/lib',
    'external-tools.json',
    'scripts/tool.mjs',
  ])
  assert.deepEqual(parseDeclaredDataDeps('name: plain\n'), [])
})

test('coversRead matches exact paths and ancestor directories only', () => {
  const declared = ['.github/actions/lib', 'external-tools.json']
  assert.equal(coversRead(declared, 'external-tools.json'), true)
  assert.equal(coversRead(declared, '.github/actions/lib'), true)
  assert.equal(coversRead(declared, '.github/actions/lib/util.mjs'), true)
  assert.equal(coversRead(declared, '.github/actions/lib2/util.mjs'), false)
  assert.equal(coversRead([], 'external-tools.json'), false)
})

test('parseInternalPins extracts live action and workflow pins and ignores comments/external', () => {
  const content = [
    `# uses: Org/Repo/.github/actions/commented@${SHA_A}`,
    `uses: actions/checkout@${SHA_A}`,
    `  - uses: Org/Repo/.github/actions/setup@${SHA_A} # pin`,
    `    uses: Org/Repo/.github/workflows/reusable.yml@${SHA_B}`,
    `    uses: Org/Repo/.github/workflows/plain@${SHA_C}`,
  ].join('\n')

  assert.deepEqual(parseInternalPins(content), [
    { repo: 'Org/Repo', kind: 'actions', name: 'setup', sha: SHA_A },
    { repo: 'Org/Repo', kind: 'workflows', name: 'reusable', sha: SHA_B },
    { repo: 'Org/Repo', kind: 'workflows', name: 'plain', sha: SHA_C },
  ])
})

test('listActionNames, listWorkflowNames, and buildUnits discover units from repo tree', t => {
  const emptyRepo = makeTempRepo(t, 'action-pins-empty-')
  assert.deepEqual(listActionNames(emptyRepo), [])
  assert.deepEqual(listWorkflowNames(emptyRepo), [])
  assert.equal(buildUnits(emptyRepo).size, 0)

  const repo = makeTempRepo(t, 'action-pins-units-')
  writeRepoFile(repo, '.github/actions/stray-file.txt', 'ignore')
  writeRepoFile(repo, '.github/actions/no-manifest/readme.md', 'ignore')
  writeRepoFile(
    repo,
    '.github/actions/zeta/action.yml',
    [
      '# sync-data-deps: external-tools.json',
      'runs:',
      '  steps:',
      '    - run: cat ${GITHUB_ACTION_PATH}/../../../external-tools.json',
    ].join('\n'),
  )
  writeRepoFile(
    repo,
    '.github/actions/alpha/action.yml',
    `uses: Org/Repo/.github/actions/zeta@${SHA_A}\n`,
  )
  mkdirSync(path.join(repo, '.github/workflows/subdir'), { recursive: true })
  writeRepoFile(repo, '.github/workflows/notes.md', 'ignore')
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    [
      `uses: Org/Repo/.github/actions/alpha@${SHA_B}`,
      'run: cat ${GITHUB_ACTION_PATH}/../../ignored-in-workflow.txt',
    ].join('\n'),
  )
  // A `.yaml` workflow triggers listWorkflowNames stripping `.yaml`, while
  // unitFile resolves `.yml`, exercising the missing-file fallback in buildUnits.
  writeRepoFile(repo, '.github/workflows/alt.yaml', 'name: alt\n')

  assert.deepEqual(listActionNames(repo), ['alpha', 'zeta'])
  assert.deepEqual(listWorkflowNames(repo), ['alt', 'ci'])

  const units = buildUnits(repo)
  assert.deepEqual(
    [...units.keys()],
    ['actions/alpha', 'actions/zeta', 'workflows/alt', 'workflows/ci'],
  )
  assert.deepEqual(units.get('actions/zeta')?.reads, ['external-tools.json'])
  assert.deepEqual(units.get('actions/zeta')?.dataDeps, ['external-tools.json'])
  assert.deepEqual(units.get('workflows/ci')?.reads, [])
  assert.deepEqual(units.get('workflows/alt')?.deps, [])
})

test('closureFor computes transitive local closure with cycle guard, repo filter, and memoization', () => {
  const units = new Map<string, Unit>([
    [
      'actions/a',
      {
        kind: 'actions',
        name: 'a',
        id: 'actions/a',
        ownPaths: ['.github/actions/a'],
        dataDeps: ['data-a.json'],
        reads: [],
        deps: [
          { repo: 'Org/Self', kind: 'actions', name: 'b', sha: SHA_A },
          { repo: 'Other/Repo', kind: 'actions', name: 'b', sha: SHA_B },
          { repo: 'Org/Self', kind: 'actions', name: 'missing', sha: SHA_C },
        ],
      },
    ],
    [
      'actions/b',
      {
        kind: 'actions',
        name: 'b',
        id: 'actions/b',
        ownPaths: ['.github/actions/b'],
        dataDeps: ['data-b.json'],
        reads: [],
        deps: [{ repo: 'Org/Self', kind: 'actions', name: 'a', sha: SHA_A }],
      },
    ],
  ])

  const memo = new Map<string, string[]>()
  const first = closureFor('actions/a', units, 'Org/Self', memo)
  assert.deepEqual(first, [
    '.github/actions/a',
    '.github/actions/b',
    'data-a.json',
    'data-b.json',
  ])
  // Second call hits memo cache.
  assert.equal(closureFor('actions/a', units, 'Org/Self', memo), first)
  assert.deepEqual(closureFor('actions/unknown', units, 'Org/Self'), [])
})

test('findUndeclared reports singular and plural missing data-deps for actions only', () => {
  const units = new Map<string, Unit>([
    [
      'workflows/ci',
      {
        kind: 'workflows',
        name: 'ci',
        id: 'workflows/ci',
        ownPaths: ['.github/workflows/ci.yml'],
        dataDeps: [],
        reads: ['should-ignore.txt'],
        deps: [],
      },
    ],
    [
      'actions/clean',
      {
        kind: 'actions',
        name: 'clean',
        id: 'actions/clean',
        ownPaths: ['.github/actions/clean'],
        dataDeps: ['a.json'],
        reads: ['a.json'],
        deps: [],
      },
    ],
    [
      'actions/one',
      {
        kind: 'actions',
        name: 'one',
        id: 'actions/one',
        ownPaths: ['.github/actions/one'],
        dataDeps: [],
        reads: ['one.json'],
        deps: [],
      },
    ],
    [
      'actions/two',
      {
        kind: 'actions',
        name: 'two',
        id: 'actions/two',
        ownPaths: ['.github/actions/two'],
        dataDeps: [],
        reads: ['a.json', 'b.json'],
        deps: [],
      },
    ],
  ])

  const messages = findUndeclared(units)
  assert.equal(messages.length, 2)
  assert.match(messages[0]!, /does not declare it/)
  assert.match(messages[1]!, /does not declare them/)
})

test('findStalePins classifies missing_dep, unreachable, stale, current, and ignores cross-repo', () => {
  const units = new Map<string, Unit>([
    [
      'workflows/ci',
      {
        kind: 'workflows',
        name: 'ci',
        id: 'workflows/ci',
        ownPaths: ['.github/workflows/ci.yml'],
        dataDeps: [],
        reads: [],
        deps: [
          { repo: 'Other/Repo', kind: 'actions', name: 'ext', sha: SHA_A },
          { repo: 'Org/Self', kind: 'actions', name: 'gone', sha: SHA_A },
          { repo: 'Org/Self', kind: 'actions', name: 'unreach', sha: SHA_B },
          { repo: 'Org/Self', kind: 'actions', name: 'stale', sha: SHA_C },
          { repo: 'Org/Self', kind: 'actions', name: 'fresh', sha: SHA_HEAD },
        ],
      },
    ],
    [
      'actions/unreach',
      {
        kind: 'actions',
        name: 'unreach',
        id: 'actions/unreach',
        ownPaths: ['.github/actions/unreach'],
        dataDeps: [],
        reads: [],
        deps: [],
      },
    ],
    [
      'actions/stale',
      {
        kind: 'actions',
        name: 'stale',
        id: 'actions/stale',
        ownPaths: ['.github/actions/stale'],
        dataDeps: [],
        reads: [],
        deps: [],
      },
    ],
    [
      'actions/fresh',
      {
        kind: 'actions',
        name: 'fresh',
        id: 'actions/fresh',
        ownPaths: ['.github/actions/fresh'],
        dataDeps: [],
        reads: [],
        deps: [],
      },
    ],
  ])

  const runner: GitRunner = {
    committerDate: () => '2026-11-28',
    countSince: sha => (sha === SHA_C ? 2 : 0),
    isReachable: sha => sha !== SHA_B,
    resolve: () => SHA_HEAD,
  }

  assert.deepEqual(findStalePins(units, 'origin/main', runner, 'Org/Self'), [
    {
      file: '.github/workflows/ci.yml',
      dep: 'actions/gone',
      sha: SHA_A,
      verdict: 'missing_dep',
    },
    {
      file: '.github/workflows/ci.yml',
      dep: 'actions/unreach',
      sha: SHA_B,
      verdict: 'unreachable',
    },
    {
      file: '.github/workflows/ci.yml',
      dep: 'actions/stale',
      sha: SHA_C,
      verdict: 'stale',
    },
  ])
})

test('rewritePin replaces SHA and trailing comment on every match', () => {
  const input = [
    `  - uses: Org/Repo/.github/actions/a@${SHA_A} # old comment`,
    `  - uses: Org/Repo/.github/actions/b@${SHA_A}`,
    `  - uses: Org/Repo/.github/actions/c@${SHA_B} # keep`,
  ].join('\n')

  assert.equal(
    rewritePin(input, SHA_A, SHA_HEAD, 'main (2026-11-28)'),
    [
      `  - uses: Org/Repo/.github/actions/a@${SHA_HEAD} # main (2026-11-28)`,
      `  - uses: Org/Repo/.github/actions/b@${SHA_HEAD} # main (2026-11-28)`,
      `  - uses: Org/Repo/.github/actions/c@${SHA_B} # keep`,
    ].join('\n'),
  )
})

test('applyFix rewrites stale/unreachable pins through mirror locks and skips missing_dep/absent files', t => {
  const repo = makeTempRepo(t, 'action-pins-fix-')
  const wfPath = writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    [
      `uses: Org/Self/.github/actions/a@${SHA_A} # old`,
      `uses: Org/Self/.github/actions/b@${SHA_B}`,
    ].join('\n'),
  )
  // Exercise writeThroughMirrorLock on a read-only file as well.
  chmodSync(wfPath, 0o444)

  const prevRoot = mockState.repoRoot
  setMockRepoRoot(repo)
  t.after(() => setMockRepoRoot(prevRoot))

  const runner: GitRunner = {
    committerDate: () => '2026-11-28',
    countSince: () => 1,
    isReachable: () => true,
    resolve: () => SHA_HEAD,
  }

  const findings: PinFinding[] = [
    {
      file: '.github/workflows/ci.yml',
      dep: 'actions/gone',
      sha: SHA_C,
      verdict: 'missing_dep',
    },
    {
      file: '.github/workflows/missing-file.yml',
      dep: 'actions/a',
      sha: SHA_A,
      verdict: 'stale',
    },
    {
      file: '.github/workflows/ci.yml',
      dep: 'actions/a',
      sha: SHA_A,
      verdict: 'stale',
    },
    {
      file: '.github/workflows/ci.yml',
      dep: 'actions/b',
      sha: SHA_B,
      verdict: 'unreachable',
    },
  ]

  const touched = applyFix(findings, 'origin/main', runner)
  assert.deepEqual(touched, ['.github/workflows/ci.yml'])

  const updated = readFileSync(wfPath, 'utf8')
  assert.equal(
    updated,
    [
      `uses: Org/Self/.github/actions/a@${SHA_HEAD} # main (2026-11-28)`,
      `uses: Org/Self/.github/actions/b@${SHA_HEAD} # main (2026-11-28)`,
    ].join('\n'),
  )
})

test('partitionPinProblems, hasBlockingPinProblems, and reportPinProblems handle all problem classes', t => {
  const findings: PinFinding[] = [
    { file: 'f1', dep: 'actions/m', sha: SHA_A, verdict: 'missing_dep' },
    { file: 'f2', dep: 'actions/s', sha: SHA_B, verdict: 'stale' },
    { file: 'f3', dep: 'actions/u', sha: SHA_C, verdict: 'unreachable' },
  ]
  const problems = partitionPinProblems(findings, ['undeclared one'])
  assert.equal(problems.missing.length, 1)
  assert.equal(problems.stale.length, 2)
  assert.deepEqual(problems.undeclared, ['undeclared one'])

  assert.equal(hasBlockingPinProblems(problems, 'check'), true)
  assert.equal(hasBlockingPinProblems(problems, 'fix'), true)

  const staleOnly = partitionPinProblems(
    [{ file: 'f2', dep: 'actions/s', sha: SHA_B, verdict: 'stale' }],
    [],
  )
  assert.equal(hasBlockingPinProblems(staleOnly, 'check'), true)
  assert.equal(hasBlockingPinProblems(staleOnly, 'fix'), false)

  const none = partitionPinProblems([], [])
  assert.equal(hasBlockingPinProblems(none, 'check'), false)
  assert.equal(hasBlockingPinProblems(none, 'fix'), false)

  mockState.logs.length = 0
  t.after(() => {
    mockState.logs.length = 0
  })
  reportPinProblems(problems, 'origin/main')
  assert.equal(mockState.logs.length, 4)
  assert.match(
    mockState.logs[0]!.message,
    /undeclared data edge: undeclared one/,
  )
  assert.match(mockState.logs[1]!.message, /aaaaaaaaaaaa references a path/)
  assert.match(mockState.logs[2]!.message, /bbbbbbbbbbbb is STALE/)
  assert.match(mockState.logs[3]!.message, /cccccccccccc is UNREACHABLE/)
})

test('resolveBase follows symbolic-ref, main/master fallbacks, and default', t => {
  const prevGit = mockState.gitSyncHandler
  t.after(() => {
    mockState.gitSyncHandler = prevGit
  })

  mockState.gitSyncHandler = args => {
    if (args[0] === 'symbolic-ref') {
      return { status: 0, stdout: 'refs/remotes/origin/develop\n' }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(resolveBase(), 'origin/develop')

  mockState.gitSyncHandler = args => {
    if (args[0] === 'symbolic-ref') {
      return { status: 0, stdout: '   \n' }
    }
    if (args[0] === 'show-ref' && args[3] === 'refs/remotes/origin/main') {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }
  assert.equal(resolveBase(), 'origin/main')

  mockState.gitSyncHandler = args => {
    if (args[0] === 'show-ref' && args[3] === 'refs/remotes/origin/master') {
      return { status: 0, stdout: '' }
    }
    return { status: null, stdout: null }
  }
  assert.equal(resolveBase(), 'origin/master')

  mockState.gitSyncHandler = () => ({ status: 1, stdout: '' })
  assert.equal(resolveBase(), 'origin/main')
})

test('parseRepoFromRemote and resolveSelfRepo parse SSH/HTTPS URLs and handle empty', t => {
  assert.equal(
    parseRepoFromRemote('git@github.com:SocketDev/vowen.git\n'),
    'SocketDev/vowen',
  )
  assert.equal(
    parseRepoFromRemote('https://github.com/SocketDev/vowen/'),
    'SocketDev/vowen',
  )
  assert.equal(parseRepoFromRemote('not-a-remote'), '')

  const prevGit = mockState.gitSyncHandler
  t.after(() => {
    mockState.gitSyncHandler = prevGit
  })
  mockState.gitSyncHandler = () => ({
    status: 0,
    stdout: 'https://github.com/Org/Repo.git\n',
  })
  assert.equal(resolveSelfRepo(), 'Org/Repo')
})

test('main handles buildUnits errors in normal and quiet modes', t => {
  const repo = makeTempRepo(t, 'action-pins-err-')
  // Creating `.github/actions` as a regular file causes existsSync=true and
  // readdirSync to throw ENOTDIR inside buildUnits.
  writeRepoFile(repo, '.github/actions', 'not-a-directory')

  withIsolatedMainEnv(t, repo, [], () => ({ status: 0, stdout: '' }))
  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'warn')
  assert.match(mockState.logs[0]!.message, /could not scan \.github/)

  withIsolatedMainEnv(t, repo, ['--quiet'], () => ({ status: 0, stdout: '' }))
  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.length, 0)
})

test('main no-ops when repo has no internal pins or undeclared reads', t => {
  const repo = makeTempRepo(t, 'action-pins-noop-')
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    `uses: Other/Repo/.github/actions/ext@${SHA_A}\n`,
  )

  withIsolatedMainEnv(t, repo, [], args => {
    if (args[0] === 'remote') {
      return { status: 0, stdout: 'https://github.com/Org/Self.git\n' }
    }
    return { status: 1, stdout: '' }
  })
  main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.debugs.length, 1)
  assert.match(
    String(mockState.debugs[0]!.args[0]),
    /no internal action\/workflow pins to check/,
  )

  withIsolatedMainEnv(t, repo, ['--quiet'], () => ({ status: 0, stdout: '' }))
  main()
  assert.equal(mockState.debugs.length, 0)
})

test('main passes when internal pins are current and exercises shallow unshallow check', t => {
  const repo = makeTempRepo(t, 'action-pins-current-')
  writeRepoFile(repo, '.github/actions/setup/action.yml', 'name: setup\n')
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    `uses: Org/Self/.github/actions/setup@${SHA_A}\n`,
  )

  let unshallowed = false
  withIsolatedMainEnv(t, repo, [], args => {
    if (args[0] === 'remote') {
      return { status: 0, stdout: 'https://github.com/Org/Self.git\n' }
    }
    if (args[0] === 'symbolic-ref') {
      return { status: 0, stdout: 'refs/remotes/origin/main\n' }
    }
    if (args[0] === 'merge-base') {
      return { status: unshallowed ? 0 : 1, stdout: '' }
    }
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
      return { status: 0, stdout: 'true\n' }
    }
    if (args[0] === 'fetch' && args[1] === '--unshallow') {
      unshallowed = true
      return { status: 0, stdout: '' }
    }
    if (args[0] === 'rev-list') {
      return { status: 0, stdout: 'not-a-number\n' }
    }
    return { status: 1, stdout: '' }
  })

  main()
  assert.equal(unshallowed, true)
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.debugs.length, 1)
  assert.match(
    String(mockState.debugs[0]!.args[0]),
    /every internal pin is current/,
  )

  withIsolatedMainEnv(t, repo, ['--quiet'], args => {
    if (args[0] === 'remote') {
      return { status: 0, stdout: 'https://github.com/Org/Self.git\n' }
    }
    if (args[0] === 'symbolic-ref') {
      return { status: 0, stdout: 'refs/remotes/origin/main\n' }
    }
    if (args[0] === 'merge-base') {
      return { status: 0, stdout: '' }
    }
    if (args[0] === 'rev-list') {
      return { status: 0, stdout: '0\n' }
    }
    return { status: 1, stdout: '' }
  })
  main()
  assert.equal(mockState.debugs.length, 0)
  assert.equal(process.exitCode, undefined)
})

test('main fails in check mode on stale/unreachable/undeclared pins and repairs stale with --fix', t => {
  const repo = makeTempRepo(t, 'action-pins-main-fix-')
  writeRepoFile(repo, '.github/actions/setup/action.yml', 'name: setup\n')
  const wfPath = writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    `uses: Org/Self/.github/actions/setup@${SHA_A} # old\n`,
  )

  const gitHandler: GitSyncHandler = args => {
    if (args[0] === 'remote') {
      return { status: 0, stdout: 'https://github.com/Org/Self.git\n' }
    }
    if (args[0] === 'symbolic-ref') {
      return { status: 0, stdout: 'refs/remotes/origin/main\n' }
    }
    if (args[0] === 'merge-base') {
      return { status: 0, stdout: '' }
    }
    if (args[0] === 'rev-list') {
      return { status: 0, stdout: '3\n' }
    }
    if (args[0] === 'rev-parse') {
      return { status: 0, stdout: `${SHA_HEAD}\n` }
    }
    if (args[0] === 'show') {
      return { status: 0, stdout: '2026-11-28\n' }
    }
    return { status: 1, stdout: '' }
  }

  // Check mode fails with exitCode = 1.
  withIsolatedMainEnv(t, repo, [], gitHandler)
  main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(l => l.level === 'fail' && /STALE/.test(l.message)),
  )
  assert.ok(mockState.logs.some(l => l.level === 'error'))

  // --fix mode repins stale pin and exits clean when no undeclared/missing remain.
  withIsolatedMainEnv(t, repo, ['--fix'], gitHandler)
  main()
  assert.equal(process.exitCode, undefined)
  assert.match(
    readFileSync(wfPath, 'utf8'),
    new RegExp(`@${SHA_HEAD} # main \\(2026-11-28\\)`),
  )
  assert.ok(
    mockState.debugs.some(d => /repinned 1 pin/.test(String(d.args[0]))),
  )

  // --fix mode still fails if undeclared or missing_dep problems remain alongside stale/unreachable.
  writeRepoFile(
    repo,
    '.github/actions/leaky/action.yml',
    'run: cat ${GITHUB_ACTION_PATH}/../../../external-tools.json\n',
  )
  writeRepoFile(
    repo,
    '.github/workflows/ci.yml',
    [
      `uses: Org/Self/.github/actions/setup@${SHA_B} # stale`,
      `uses: Org/Self/.github/actions/deleted@${SHA_C}`,
    ].join('\n'),
  )
  withIsolatedMainEnv(t, repo, ['--fix'], args => {
    if (args[0] === 'merge-base') {
      return { status: 1, stdout: '' }
    }
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
      return { status: 0, stdout: 'false\n' }
    }
    return gitHandler(args)
  })
  main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && /undeclared data edge/.test(l.message),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        /actions\/deleted@cccccccccccc references a path/.test(l.message),
    ),
  )
})

test('CLI entrypoint runs under isMainModule via node --import registerHooks', t => {
  const dir = makeTempRepo(t, 'action-pins-cli-')
  const preloadPath = path.join(dir, 'preload.mjs')
  const pathsMockUrl = `data:text/javascript,${encodeURIComponent(
    `export const REPO_ROOT = ${JSON.stringify(dir)}`,
  )}`
  const gitMockUrl = `data:text/javascript,${encodeURIComponent(
    `export function gitSync() { return { status: 0, stdout: '' } }`,
  )}`

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const targetUrl = pathToFileURL(${JSON.stringify(TARGET_SCRIPT_PATH)}).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathsMockUrl)} }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(gitMockUrl)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const res = spawnSync(
    process.execPath,
    ['--import', preloadPath, TARGET_SCRIPT_PATH, '--quiet'],
    {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
    },
  )
  assert.equal(res.status, 0, res.stderr)
})
