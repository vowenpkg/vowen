import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import test from 'node:test'

import type { StashGitExec } from '../../../../../.vowen/scripts/backup/branches/stash-git.mts'

interface FakeChildPlan {
  code?: number | null | undefined
  emitError?: Error | undefined
  emitStdinError?: boolean | undefined
  noStreams?: boolean | undefined
  rejectPromise?: boolean | undefined
  stderr?: string | undefined
  stdout?: string | undefined
}

interface StashGitMockState {
  plans: FakeChildPlan[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.stashGitMocks')
const mockState: StashGitMockState = {
  plans: [],
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:stash-git-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { EventEmitter } from 'node:events'
          const state = globalThis[Symbol.for('vowen.test.stashGitMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            const plan = state.plans.shift() ?? {}
            const proc = new EventEmitter()
            if (!plan.noStreams) {
              proc.stdout = new EventEmitter()
              proc.stderr = new EventEmitter()
              const stdinEmitter = new EventEmitter()
              stdinEmitter.endedWith = undefined
              stdinEmitter.end = data => {
                stdinEmitter.endedWith = data
                if (plan.emitStdinError) {
                  stdinEmitter.emit('error', new Error('EPIPE'))
                }
              }
              proc.stdin = stdinEmitter
            }
            const promise = new Promise((resolve, reject) => {
              queueMicrotask(() => {
                if (plan.emitError) {
                  proc.emit('error', plan.emitError)
                  reject(plan.emitError)
                  return
                }
                if (plan.stdout !== undefined && proc.stdout) {
                  proc.stdout.emit('data', Buffer.from(plan.stdout, 'utf8'))
                }
                if (plan.stderr !== undefined && proc.stderr) {
                  proc.stderr.emit('data', Buffer.from(plan.stderr, 'utf8'))
                }
                const exitCode = plan.code === undefined ? 0 : plan.code
                proc.emit('close', exitCode)
                if (plan.rejectPromise) {
                  reject(new Error('non-zero exit'))
                } else {
                  resolve({ code: exitCode, stdout: plan.stdout ?? '', stderr: plan.stderr ?? '' })
                }
              })
            })
            Object.defineProperty(promise, 'process', { value: proc })
            return promise
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/backup/branches/stash-git.mts',
      ) &&
      specifier === '../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:stash-git-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  gatherStashEvidence,
  parseStashList,
  presentPathsArgs,
  readStashArchiveRefs,
  readStashList,
  reverseApplyArgs,
  runGitCapture,
  splitNulRecords,
  stashGitExecFor,
  stashPatchArgs,
  stashTouchedPathsArgs,
} = await import('../../../../../.vowen/scripts/backup/branches/stash-git.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.plans = []
  mockState.spawnCalls = []
}

test('runGitCapture captures stdout, stderr, exit codes, stdin, EPIPE, null code, and spawn error', async () => {
  resetMocks()
  mockState.plans.push(
    { code: 0, stderr: 'warn\n', stdout: 'ok\n' },
    {
      code: 1,
      emitStdinError: true,
      rejectPromise: true,
      stderr: 'patch failed',
      stdout: '',
    },
    { code: null, noStreams: true },
    { emitError: new Error('spawn ENOENT') },
  )

  const okRes = await runGitCapture(['status'], '/tmp/repo-1')
  assert.deepEqual(okRes, { code: 0, stderr: 'warn\n', stdout: 'ok\n' })
  assert.equal(mockState.spawnCalls[0]?.command, 'git')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['status'])
  assert.deepEqual(mockState.spawnCalls[0]?.options, {
    cwd: '/tmp/repo-1',
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const stdinRes = await runGitCapture(
    ['apply', '--reverse', '--check', '-'],
    '/tmp/repo-2',
    { input: 'diff --git a b' },
  )
  assert.deepEqual(stdinRes, { code: 1, stderr: 'patch failed', stdout: '' })
  assert.deepEqual(mockState.spawnCalls[1]?.options, {
    cwd: '/tmp/repo-2',
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  const nullCodeRes = await runGitCapture(
    ['rev-parse', 'HEAD'],
    '/tmp/repo-3',
    {
      input: 'ignored-because-no-streams',
    },
  )
  assert.deepEqual(nullCodeRes, { code: 0, stderr: '', stdout: '' })

  await assert.rejects(() => runGitCapture(['status'], '/tmp/repo-4'), {
    message: 'spawn ENOENT',
  })
  // Ensure EventEmitter import stays typed/used cleanly
  assert.equal(new EventEmitter() instanceof EventEmitter, true)
})

test('stashGitExecFor binds repoDir and defaults read functions', async () => {
  resetMocks()
  mockState.plans.push(
    { code: 0, stdout: 'stash@{0}\tsha1\t2026-01-01T00:00:00Z\tmsg\0' },
    { code: 0, stdout: 'sha1\trefs/stash-archive/ref-1\n' },
  )

  const exec = stashGitExecFor('/tmp/bound-repo')
  const listDirect = await exec(['status'])
  assert.equal(listDirect.code, 0)
  assert.equal(mockState.spawnCalls[0]?.options.cwd, '/tmp/bound-repo')

  const refs = await readStashArchiveRefs('/tmp/bound-repo')
  assert.deepEqual([...refs.entries()], [['sha1', 'refs/stash-archive/ref-1']])
  assert.equal(mockState.spawnCalls[1]?.options.cwd, '/tmp/bound-repo')
})

test('splitNulRecords and parseStashList handle NUL records, tabs in subjects, and malformed entries', () => {
  assert.deepEqual(splitNulRecords(''), [])
  assert.deepEqual(splitNulRecords('a\0\0line1\nline2\0b\0'), [
    'a',
    'line1\nline2',
    'b',
  ])

  const parsed = parseStashList(
    [
      'stash@{0}\tmalformed-only-two-fields',
      'stash@{1}\tsha-a\t2026-01-01T10:00:00Z\tWIP: tab\tin\tsubject',
      'stash@{2}\tsha-b\t2026-01-02T10:00:00Z\tsecond',
    ].join('\0') + '\0',
  )
  assert.deepEqual(parsed, [
    {
      index: 0,
      isoDate: '2026-01-01T10:00:00Z',
      sha: 'sha-a',
      subject: 'WIP: tab\tin\tsubject',
    },
    {
      index: 1,
      isoDate: '2026-01-02T10:00:00Z',
      sha: 'sha-b',
      subject: 'second',
    },
  ])
})

test('readStashList parses stashes and formats descriptive errors on failure', async () => {
  resetMocks()
  mockState.plans.push({
    code: 0,
    stdout: 'stash@{0}\tabc\t2026-01-01T00:00:00Z\tdefault exec\0',
  })
  const defaultList = await readStashList('/tmp/repo-default')
  assert.equal(defaultList.length, 1)
  assert.equal(defaultList[0]?.sha, 'abc')

  const withStderr: StashGitExec = async () => ({
    code: 128,
    stderr: '  not a git repo  \n',
    stdout: '',
  })
  await assert.rejects(
    () => readStashList('/tmp/bad-1', { exec: withStderr }),
    {
      message:
        /cannot read the stash list\. Where: \/tmp\/bad-1.*exit 128 \(not a git repo\)/,
    },
  )

  const withoutStderr: StashGitExec = async () => ({
    code: 2,
    stderr: '   ',
    stdout: '',
  })
  await assert.rejects(
    () => readStashList('/tmp/bad-2', { exec: withoutStderr }),
    { message: /exit 2 \(no stderr\)/ },
  )
})

test('readStashArchiveRefs handles non-zero exit, malformed lines, and duplicate commit SHAs', async () => {
  const failedExec: StashGitExec = async () => ({
    code: 1,
    stderr: 'err',
    stdout: 'ignored',
  })
  assert.equal(
    (await readStashArchiveRefs('/tmp/r', { exec: failedExec })).size,
    0,
  )

  const okExec: StashGitExec = async () => ({
    code: 0,
    stderr: '',
    stdout: [
      '',
      'sha1\trefs/stash-archive/first',
      'sha1\trefs/stash-archive/duplicate',
      'broken-line',
      'sha2\trefs/stash-archive/second',
    ].join('\r\n'),
  })
  const refs = await readStashArchiveRefs('/tmp/r', { exec: okExec })
  assert.deepEqual(
    [...refs.entries()],
    [
      ['sha1', 'refs/stash-archive/first'],
      ['sha2', 'refs/stash-archive/second'],
    ],
  )
})

test('probe arg builders construct exact git argument lists', () => {
  assert.deepEqual(stashTouchedPathsArgs('deadbeef'), [
    'stash',
    'show',
    '-u',
    '--name-only',
    '-z',
    'deadbeef',
  ])
  assert.deepEqual(stashPatchArgs('deadbeef'), [
    'stash',
    'show',
    '-p',
    '-u',
    '--binary',
    'deadbeef',
  ])
  assert.deepEqual(reverseApplyArgs(), ['apply', '--reverse', '--check', '-'])
  assert.deepEqual(presentPathsArgs(['a.ts', 'glob/*.ts', '[id].ts']), [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--',
    ':(literal)a.ts',
    ':(literal)glob/*.ts',
    ':(literal)[id].ts',
  ])
})

test('gatherStashEvidence handles touched-paths failure, empty paths, full probes, and probe failures', async () => {
  const entry = {
    index: 3,
    isoDate: '2026-01-01T00:00:00Z',
    sha: 'sha-3',
    subject: 'WIP',
  }

  // 1. Default exec path + touched-paths failure
  resetMocks()
  mockState.plans.push({ code: 1, stderr: 'bad sha' })
  const blindAll = await gatherStashEvidence('/tmp/r-default', entry)
  assert.deepEqual(blindAll, {
    index: 3,
    presentPaths: undefined,
    reverseApplies: undefined,
    sha: 'sha-3',
    subject: 'WIP',
    touchedPaths: undefined,
  })

  // 2. Empty touched paths + patch failure -> reverseApplies undefined, presentPaths []
  const emptyTouchedExec: StashGitExec = async args => {
    if (args[1] === 'show' && args.includes('--name-only')) {
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 1, stderr: 'no patch', stdout: '' }
  }
  const emptyEvidence = await gatherStashEvidence('/tmp/r', entry, {
    exec: emptyTouchedExec,
  })
  assert.deepEqual(emptyEvidence, {
    index: 3,
    presentPaths: [],
    reverseApplies: undefined,
    sha: 'sha-3',
    subject: 'WIP',
    touchedPaths: [],
  })

  // 3. Full probes succeeding, patch reverse-applies
  const seenInputs: Array<string | undefined> = []
  const fullSuccessExec: StashGitExec = async (args, opts) => {
    if (args[1] === 'show' && args.includes('--name-only')) {
      return { code: 0, stderr: '', stdout: 'a.ts\0b.ts\0' }
    }
    if (args[1] === 'show' && args.includes('-p')) {
      return { code: 0, stderr: '', stdout: 'PATCH-BODY' }
    }
    if (args[0] === 'apply') {
      seenInputs.push(opts?.input)
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: 'a.ts\0' }
  }
  const fullEvidence = await gatherStashEvidence('/tmp/r', entry, {
    exec: fullSuccessExec,
  })
  assert.deepEqual(seenInputs, ['PATCH-BODY'])
  assert.deepEqual(fullEvidence, {
    index: 3,
    presentPaths: ['a.ts'],
    reverseApplies: true,
    sha: 'sha-3',
    subject: 'WIP',
    touchedPaths: ['a.ts', 'b.ts'],
  })

  // 4. Reverse-apply returns non-zero (false) and ls-files fails (presentPaths undefined)
  const partialFailExec: StashGitExec = async args => {
    if (args[1] === 'show' && args.includes('--name-only')) {
      return { code: 0, stderr: '', stdout: 'a.ts\0' }
    }
    if (args[1] === 'show' && args.includes('-p')) {
      return { code: 0, stderr: '', stdout: 'PATCH-BODY' }
    }
    if (args[0] === 'apply') {
      return { code: 1, stderr: 'does not apply', stdout: '' }
    }
    return { code: 128, stderr: 'ls-files failed', stdout: '' }
  }
  const partialEvidence = await gatherStashEvidence('/tmp/r', entry, {
    exec: partialFailExec,
  })
  assert.deepEqual(partialEvidence, {
    index: 3,
    presentPaths: undefined,
    reverseApplies: false,
    sha: 'sha-3',
    subject: 'WIP',
    touchedPaths: ['a.ts'],
  })
})
