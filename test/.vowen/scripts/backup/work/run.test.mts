import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface GitSyncCall {
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

interface LogCall {
  level: string
  message: string
}

interface WorkRunMockState {
  gitSyncCalls: GitSyncCall[]
  gitSyncHandler: (
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => { status: number | null; stdout?: unknown; stderr?: unknown }
  logs: LogCall[]
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.backupWorkRunMocks')
const mockState: WorkRunMockState = {
  gitSyncCalls: [],
  gitSyncHandler: () => ({ status: 0, stderr: '', stdout: '' }),
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:backup-work-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:backup-work-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupWorkRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:backup-work-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupWorkRunMocks')]
          const record = level => (message = '') => {
            state.logs.push({ level, message: String(message) })
          }
          const logger = {
            error: record('error'),
            fail: record('fail'),
            group: record('group'),
            groupEnd: record('groupEnd'),
            info: record('info'),
            log: record('log'),
            success: record('success'),
            warn: record('warn'),
          }
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:backup-work-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupWorkRunMocks')]
          export function gitSync(args, options) {
            state.gitSyncCalls.push({ args, options })
            return state.gitSyncHandler(args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/backup/work/run.mts')) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:backup-work-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:backup-work-run-main' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:backup-work-script-output' }
      }
      if (specifier === '../../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:backup-work-git-exec' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { flagValue, main, resolveLabel } =
  await import('../../../../../.vowen/scripts/backup/work/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.gitSyncCalls = []
  mockState.gitSyncHandler = () => ({ status: 0, stderr: '', stdout: '' })
  mockState.logs = []
  mockState.scriptArgs = []
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /durable wip\/ backup ref/)
  assert.match(entry.meta.help, /--label/)

  mockState.scriptArgs = ['--dry-run', '--label', 'My Snapshot']
  mockState.gitSyncHandler = args => {
    if (args.includes('--abbrev-ref')) {
      return { status: 0, stdout: 'main\n' }
    }
    if (args.includes('--short')) {
      return { status: 0, stdout: 'abc1234\n' }
    }
    return { status: 0, stdout: '' }
  }
  const code = entry.fn()
  assert.equal(code, 0)
  assert.deepEqual(
    mockState.logs.filter(entryLog => entryLog.level === 'log'),
    [{ level: 'log', message: 'would push HEAD (abc1234) to wip/my-snapshot' }],
  )
})

test('flagValue returns following argument or undefined when missing', () => {
  assert.equal(flagValue(['--dry-run', '--label', 'x'], '--label'), 'x')
  assert.equal(flagValue(['--dry-run'], '--label'), undefined)
  assert.equal(flagValue(['--label'], '--label'), undefined)
})

test('resolveLabel prefers explicit label and handles detached HEAD', () => {
  assert.equal(
    resolveLabel({ branch: 'main', label: 'custom', sha: '1234abc' }),
    'custom',
  )
  assert.equal(
    resolveLabel({ branch: 'HEAD', label: undefined, sha: '1234abc' }),
    'detached-1234abc',
  )
  assert.equal(
    resolveLabel({ branch: 'feat/test', label: undefined, sha: '1234abc' }),
    'feat/test-1234abc',
  )
})

test('main fails fast when HEAD has no commit', () => {
  resetMocks()
  mockState.gitSyncHandler = () => ({ status: 128, stdout: undefined })
  const code = main([])
  assert.equal(code, 1)
  assert.equal(mockState.gitSyncCalls.length, 2)
  assert.deepEqual(mockState.logs, [
    { level: 'fail', message: 'backup-work: no commit to back up.' },
    { level: 'group', message: '' },
    { level: 'error', message: 'Where: this checkout has no HEAD.' },
    {
      level: 'error',
      message: 'Fix:   commit something first; a backup pushes commits.',
    },
    { level: 'groupEnd', message: '' },
  ])
})

test('main pushes to durable ref and reports failure with and without details', () => {
  resetMocks()
  mockState.gitSyncHandler = args => {
    if (args.includes('--abbrev-ref')) {
      return { status: 0, stdout: 'HEAD\n' }
    }
    if (args.includes('--short')) {
      return { status: 0, stdout: 'deadbeef\n' }
    }
    return {
      status: 1,
      stderr: 'remote rejected\n',
      stdout: 'hook output\n',
    }
  }
  assert.equal(main([]), 1)
  assert.equal(mockState.gitSyncCalls.length, 3)
  assert.deepEqual(mockState.gitSyncCalls[2], {
    args: ['push', 'origin', 'HEAD:refs/heads/wip/detached-deadbeef'],
    options: { stdioString: true, timeout: 600_000 },
  })
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message === 'backup-work: push to wip/detached-deadbeef failed.',
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message === 'hook output\nremote rejected',
    ),
  )

  resetMocks()
  mockState.gitSyncHandler = args => {
    if (args.includes('--abbrev-ref')) {
      return { status: 0, stdout: 'main\n' }
    }
    if (args.includes('--short')) {
      return { status: 0, stdout: 'deadbeef\n' }
    }
    return { status: 1, stderr: undefined, stdout: undefined }
  }
  assert.equal(main(['--label', 'keep']), 1)
  assert.deepEqual(
    mockState.logs.filter(l => l.level === 'error'),
    [
      {
        level: 'error',
        message:
          'A SAFETY finding blocks a backup too: a secret or an unsigned commit is a fact about the bytes.',
      },
    ],
  )
})

test('main logs success message when push succeeds', () => {
  resetMocks()
  mockState.gitSyncHandler = args => {
    if (args.includes('--abbrev-ref')) {
      return { status: 0, stdout: 'feature/abc\n' }
    }
    if (args.includes('--short')) {
      return { status: 0, stdout: 'cafebabe\n' }
    }
    return { status: 0, stderr: '', stdout: '' }
  }
  assert.equal(main([]), 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message: 'backed up HEAD (cafebabe) to wip/feature-abc-cafebabe',
    },
    { level: 'group', message: '' },
    {
      level: 'info',
      message: 'Untested by contract - rebase or cherry-pick, never merge.',
    },
    { level: 'groupEnd', message: '' },
  ])
})
