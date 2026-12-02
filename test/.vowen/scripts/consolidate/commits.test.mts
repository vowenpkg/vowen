import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LogEntry {
  level: 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface MockGitSyncResult {
  status: number | null
  stderr: string | Buffer | null
  stdout: string | Buffer | null
}

interface CommitsMockState {
  args: string[]
  gitCalls: Array<{ args: string[]; cwd: unknown }>
  gitSync: (
    args: readonly string[],
    options?: { cwd?: unknown },
  ) => MockGitSyncResult
  logs: LogEntry[]
  repoRoot: string
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/consolidate/commits.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.consolidateCommits.mocks')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-consolidate-commits-'),
)

const DEFAULT_SHA = '1111111111111111111111111111111111111111'
const BASE_SHA = '2222222222222222222222222222222222222222'
const WORK_SHA = '3333333333333333333333333333333333333333'
const NEW_SHA = '4444444444444444444444444444444444444444'
const TREE_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

const state: CommitsMockState = {
  args: [],
  gitCalls: [],
  gitSync: () => ({ status: 1, stderr: 'unmocked git', stdout: '' }),
  logs: [],
  repoRoot: tempRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.consolidateCommits.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const GIT_EXEC_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.consolidateCommits.mocks')]
export function gitSync(args, options) {
  state.gitCalls.push({ args: [...args], cwd: options?.cwd })
  return state.gitSync(args, options)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.consolidateCommits.mocks')]
export function getScriptArgs() {
  return [...state.args]
}
export function getScriptLogger() {
  return {
    fail(message) { state.logs.push({ level: 'fail', message }) },
    log(message) { state.logs.push({ level: 'log', message }) },
    success(message) { state.logs.push({ level: 'success', message }) },
    warn(message) { state.logs.push({ level: 'warn', message }) },
  }
}
`)

const AI_SUMMARY_MOCK_URL = inlineModule(`
export async function odaiSubjects() { return new Map() }
export async function summarizeGroups() { return new Map() }
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './land-work/ai-summary.mts' &&
      context.parentURL?.endsWith('/.vowen/scripts/land.mts')
    ) {
      return { shortCircuit: true, url: AI_SUMMARY_MOCK_URL }
    }
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: GIT_EXEC_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tempRoot, { force: true, recursive: true })
})

const commitsModule =
  await import('../../../../.vowen/scripts/consolidate/commits.mts')

function ok(stdout = ''): MockGitSyncResult {
  return { status: 0, stderr: '', stdout }
}

function fail(status = 1, stderr = '', stdout = ''): MockGitSyncResult {
  return { status, stderr, stdout }
}

function resetState(args: string[] = []): void {
  state.args = args
  state.gitCalls = []
  state.logs = []
}

const EXACT_GIT_RESPONSES: ReadonlyMap<string, MockGitSyncResult> = new Map([
  ['status --porcelain', ok('')],
  ['rev-parse HEAD', ok(DEFAULT_SHA)],
  [`rev-parse ${DEFAULT_SHA}^{tree}`, ok(TREE_SHA)],
  ['rev-parse HEAD^{tree}', ok(TREE_SHA)],
  [`rev-parse ${DEFAULT_SHA}~1`, ok(WORK_SHA)],
  ['rev-parse v1.0.0', ok(BASE_SHA)],
  ['symbolic-ref refs/remotes/origin/HEAD', ok('refs/remotes/origin/main')],
  ['remote get-url origin', ok('https://example.com/repo.git')],
])

const PREFIX_GIT_RESPONSES: ReadonlyArray<
  readonly [string, () => MockGitSyncResult]
> = [
  ['symbolic-ref --short', () => ok('main')],
  ['log -1', () => ok('feat: work')],
  [
    'log --format=%H\u001f',
    () => ok(`aaaa00000000\u001ffix(api): preserve detail\u001f\u001e`),
  ],
  ['diff --name-status', () => ok('M\tsrc/index.ts\n')],
  ['diff --stat', () => ok('')],
  ['rev-list --count', () => ok('3')],
  ['show -s', () => ok('2026-07-26T12:00:00Z')],
  ['rev-parse --verify --quiet', () => fail(1)],
]

const OK_GIT_VERBS = new Set([
  'push',
  'branch',
  'update-ref',
  'reset',
  'commit',
  'cherry-pick',
])

function buildGitResponder(
  overrides: Partial<Record<string, MockGitSyncResult>> & {
    mergeBase?: (ancestor: string, descendant: string) => boolean
    custom?: (args: readonly string[]) => MockGitSyncResult | undefined
  } = {},
): (args: readonly string[]) => MockGitSyncResult {
  return args => {
    const key = args.join(' ')
    const hit = overrides.custom?.(args) ?? overrides[key]
    if (hit) {
      return hit
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      const okAncestor = overrides.mergeBase?.(args[2]!, args[3]!) ?? true
      return okAncestor ? ok() : fail(1)
    }
    const exact = EXACT_GIT_RESPONSES.get(key)
    if (exact) {
      return exact
    }
    const prefixMatch = PREFIX_GIT_RESPONSES.find(([p]) => key.startsWith(p))
    if (prefixMatch) {
      return prefixMatch[1]()
    }
    return OK_GIT_VERBS.has(args[0]!) ? ok() : fail(1, `unexpected git ${key}`)
  }
}

test('defaultBase resolves bump commit, falls back to describe tag, or returns undefined', () => {
  resetState()
  state.gitSync = args => {
    if (args[0] === 'log') {
      return ok(
        `${BASE_SHA} chore: bump version to 1.2.3\n0000 chore: bump version to 1.2.2`,
      )
    }
    return fail(1)
  }
  assert.equal(commitsModule.defaultBase(DEFAULT_SHA), BASE_SHA)

  // Empty log output falls back to tag.
  state.gitSync = args => {
    if (args[0] === 'log') {
      return ok('')
    }
    if (args[0] === 'describe') {
      return ok('v1.2.0')
    }
    return fail(1)
  }
  assert.equal(commitsModule.defaultBase(DEFAULT_SHA), 'v1.2.0')

  // Nullish gitSync fields + no tag returns undefined.
  state.gitSync = () => ({ status: null, stderr: null, stdout: null })
  assert.equal(commitsModule.defaultBase(DEFAULT_SHA), undefined)
})

test('isOffLineage and classifyRewritePush evaluate lineage matrices', () => {
  assert.equal(
    commitsModule.isOffLineage({
      baseReachableFromOrigin: false,
      originReachableFromBase: false,
    }),
    true,
  )
  assert.equal(
    commitsModule.isOffLineage({
      baseReachableFromOrigin: true,
      originReachableFromBase: false,
    }),
    false,
  )
  assert.equal(
    commitsModule.isOffLineage({
      baseReachableFromOrigin: false,
      originReachableFromBase: true,
    }),
    false,
  )

  assert.equal(
    commitsModule.classifyRewritePush({
      originAvailable: false,
      originIsAncestorOfHead: false,
    }),
    'unknown',
  )
  assert.equal(
    commitsModule.classifyRewritePush({
      originAvailable: true,
      originIsAncestorOfHead: true,
    }),
    'fast-forward',
  )
  assert.equal(
    commitsModule.classifyRewritePush({
      originAvailable: true,
      originIsAncestorOfHead: false,
    }),
    'lease-force',
  )
})

test('main throws and sets exitCode 1 when gitOrDie fails', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  resetState(['--repo', tempRoot])
  state.gitSync = () => fail(2, 'fatal: not a git repository')
  process.exitCode = undefined

  assert.throws(() => commitsModule.main(), /status/)
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.logs.some(
      l => l.level === 'fail' && l.message.includes('status failed'),
    ),
  )
  assert.equal(state.gitCalls[0]!.cwd, path.resolve(tempRoot))
})

test('main refuses dirty worktree, missing base, off-lineage base, and breaking commits', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Dirty worktree.
  resetState()
  state.gitSync = buildGitResponder({
    'status --porcelain': ok(' M dirty.ts'),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(state.logs[0]!.message, /worktree is dirty/)

  // 2. Missing base (no --base, no bump, no tag) + detached HEAD fallback.
  resetState()
  state.gitSync = buildGitResponder({
    'symbolic-ref --short HEAD': fail(1),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(state.logs[0]!.message, /no previous bump commit/)

  // 3. Off-lineage base refusal (resolved via origin/master fallback).
  resetState(['--base', 'v1.0.0'])
  state.gitSync = buildGitResponder({
    mergeBase: () => false,
    'rev-parse --verify origin/main': fail(1),
    'rev-parse --verify origin/master': ok('origin/master'),
    'symbolic-ref refs/remotes/origin/HEAD': fail(1),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(
    state.logs[0]!.message,
    /the base commit is not part of origin\/master's history/,
  )

  // 4. Breaking commit refusal (with --allow-off-lineage-base bypassing off-lineage).
  resetState(['--base', 'v1.0.0', '--allow-off-lineage-base'])
  state.gitSync = buildGitResponder({
    custom: args => {
      if (args[0] === 'log' && args[1]?.startsWith('--format=%H\u001f')) {
        return ok(`bbbb11112222\u001ffeat(api)!: break contract\u001f\u001e`)
      }
      return undefined
    },
    mergeBase: () => false,
    'rev-parse --verify origin/main': ok('origin/main'),
    'symbolic-ref refs/remotes/origin/HEAD': fail(1),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, 1)
  assert.match(state.logs[0]!.message, /breaking-change commit\(s\)/)
})

test('main handles empty diff no-op and --dry-run with less-specific warning and bump tip', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Empty diff no-op (also covers readRangeCommits non-zero log status).
  resetState(['--base', 'v1.0.0'])
  state.gitSync = buildGitResponder({
    custom: args => {
      if (args[0] === 'log' && args[1]?.startsWith('--format=%H\u001f')) {
        return fail(1)
      }
      return undefined
    },
    'diff --name-status --no-renames 2222222222222222222222222222222222222222..1111111111111111111111111111111111111111':
      ok(''),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.logs, [
    {
      level: 'log',
      message: '[consolidate-commits] nothing between base and tip — no-op.',
    },
  ])

  // 2. Dry-run with bump tip, detached HEAD, and less-specific warning.
  resetState(['--base', 'v1.0.0', '--dry-run'])
  state.gitSync = buildGitResponder({
    'log -1 --format=%s 1111111111111111111111111111111111111111': ok(
      'chore: bump version to 2.0.0',
    ),
    'symbolic-ref --short HEAD': fail(1),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    state.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('is more specific than any generated message'),
    ),
  )
  assert.ok(
    state.logs.some(
      l => l.level === 'log' && l.message.includes('local HEAD tip'),
    ),
  )
  assert.ok(
    state.logs.some(
      l => l.level === 'log' && l.message.includes('+ the bump kept last'),
    ),
  )
  assert.ok(
    state.logs.some(
      l =>
        l.level === 'log' &&
        l.message.includes('dry-run: no history rewritten.'),
    ),
  )
})

test('main handles backup failure and rewrite restored failure', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Backup failure (unreadable tip commit date).
  resetState(['--base', 'v1.0.0'])
  state.gitSync = buildGitResponder({
    'show -s --format=%cI 1111111111111111111111111111111111111111': fail(1),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('could not name a backup branch'),
    ),
  )

  // 2. Rewrite restored (final tree mismatch triggers restore path).
  resetState(['--base', 'v1.0.0'])
  state.gitSync = buildGitResponder({
    'rev-parse HEAD^{tree}': ok('deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes('rewrite failed (final tree differs'),
    ),
  )
})

test('main completes rewrite with fast-forward, lease-force, and local-only unknown guidance', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Bump tip preserved last + origin fast-forward.
  resetState()
  state.gitSync = buildGitResponder({
    custom: args => {
      if (args[0] === 'log' && args[1] === '--format=%H %s') {
        return ok(`${BASE_SHA} chore: bump version to 1.0.0`)
      }
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        // First call resolves orig, final call resolves newTip.
        const headCalls = state.gitCalls.filter(
          c => c.args[0] === 'rev-parse' && c.args[1] === 'HEAD',
        )
        return ok(headCalls.length === 1 ? DEFAULT_SHA : NEW_SHA)
      }
      return undefined
    },
    'log -1 --format=%s 1111111111111111111111111111111111111111': ok(
      'chore: bump version to 1.0.1',
    ),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, undefined)
  const ffSuccess = state.logs.find(l => l.level === 'success')
  assert.ok(ffSuccess)
  assert.match(ffSuccess.message, /\+ bump last/)
  assert.match(ffSuccess.message, /use a normal git push/)

  // 2. No bump tip + origin lease-force.
  resetState(['--base', 'v1.0.0'])
  state.gitSync = buildGitResponder({
    custom: args => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        const headCalls = state.gitCalls.filter(
          c => c.args[0] === 'rev-parse' && c.args[1] === 'HEAD',
        )
        return ok(headCalls.length === 1 ? DEFAULT_SHA : NEW_SHA)
      }
      return undefined
    },
    mergeBase: (_ancestor, descendant) => descendant !== NEW_SHA,
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, undefined)
  const leaseSuccess = state.logs.find(l => l.level === 'success')
  assert.ok(leaseSuccess)
  assert.match(leaseSuccess.message, /lease force-push/)

  // 3. No origin remote -> local-only backup warning + unknown push guidance.
  resetState(['--base', 'v1.0.0'])
  state.gitSync = buildGitResponder({
    'remote get-url origin': fail(2, 'No such remote'),
    'rev-parse --verify origin/main': fail(1),
    'rev-parse --verify origin/master': fail(1),
    'symbolic-ref refs/remotes/origin/HEAD': fail(1),
  })
  process.exitCode = undefined
  commitsModule.main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    state.logs.some(
      l => l.level === 'warn' && l.message.includes('LOCAL ONLY'),
    ),
  )
  const localSuccess = state.logs.find(l => l.level === 'success')
  assert.ok(localSuccess)
  assert.match(localSuccess.message, /No origin default ref is available/)
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-commits-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './land-work/ai-summary.mts' &&
      context.parentURL?.endsWith('/.vowen/scripts/land.mts')
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(AI_SUMMARY_MOCK_URL)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'commits.mts')

  const helpRun = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--help'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/consolidate\/commits\.mts/,
  )
})
