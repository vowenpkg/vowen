import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface NormalizeMockState {
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { stdout: string }
  spawnCalls: SpawnCall[]
}

const MOCK_KEY = Symbol.for('vowen.test.normalizeMocks')
const mockState: NormalizeMockState = {
  handler: () => ({ stdout: '' }),
  spawnCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:normalize-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.normalizeMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            const res = state.handler(command, args, options)
            return { code: 0, signal: null, stdout: res.stdout, stderr: '', process: {} }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/backup/branches/normalize.mts',
      ) &&
      specifier === '../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:normalize-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const { backupBranches, runGh, runNormalize } =
  await import('../../../../../.vowen/scripts/backup/branches/normalize.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('runGh spawns gh with stdioString and trims stdout', async () => {
  mockState.spawnCalls.length = 0
  mockState.handler = () => ({ stdout: '  hello-gh\n  ' })

  const out = await runGh(['api', 'user'])
  assert.equal(out, 'hello-gh')
  assert.deepEqual(mockState.spawnCalls, [
    {
      args: ['api', 'user'],
      command: 'gh',
      options: { stdioString: true },
    },
  ])
})

test('backupBranches queries matching-refs, strips refs/heads/, filters empty lines, and sorts', async () => {
  mockState.spawnCalls.length = 0
  mockState.handler = () => ({
    stdout: [
      'refs/heads/backup-zebra',
      '',
      'refs/heads/backup-20260115-073456',
      'refs/heads/backup-alpha',
      '',
    ].join('\r\n'),
  })

  const branches = await backupBranches('my-repo')
  assert.deepEqual(branches, [
    'backup-20260115-073456',
    'backup-alpha',
    'backup-zebra',
  ])
  assert.deepEqual(mockState.spawnCalls[0]?.args, [
    'api',
    'repos/example-org/my-repo/git/matching-refs/heads/backup-',
    '--jq',
    '.[].ref',
  ])
})

test('runNormalize throws when --repo or its value is missing', async () => {
  await assert.rejects(() => runNormalize([]), /Missing --repo <name>/)
  await assert.rejects(() => runNormalize(['--repo']), /Missing --repo <name>/)
})

test('runNormalize reports clean status when all backup branches are canonical', async t => {
  mockState.spawnCalls.length = 0
  mockState.handler = () => ({
    stdout: 'refs/heads/backup-20260115-073456\n',
  })

  const logs: string[] = []
  t.mock.method(console, 'log', (msg: string) => {
    logs.push(msg)
  })
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = 0

  await runNormalize(['--repo', 'alpha'])
  assert.deepEqual(logs, [
    'backup branches for alpha use the canonical timestamp format',
  ])
  assert.equal(process.exitCode, 0)
})

test('runNormalize reports legacy branches and sets exitCode = 1 without --fix', async t => {
  mockState.spawnCalls.length = 0
  mockState.handler = () => ({
    stdout: [
      'refs/heads/backup-20260115-073456',
      'refs/heads/backup-old-one',
      'refs/heads/backup-old-two',
    ].join('\n'),
  })

  const errors: string[] = []
  t.mock.method(console, 'error', (msg: string) => {
    errors.push(msg)
  })
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = 0

  await runNormalize(['--repo', 'beta'])
  assert.deepEqual(errors, [
    'beta: backup-old-one must use backup-YYYYMMDD-HHMMSS',
    'beta: backup-old-two must use backup-YYYYMMDD-HHMMSS',
  ])
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.spawnCalls.length, 1)
})

test('runNormalize with --fix renames legacy refs using commit date via gh api', async t => {
  mockState.spawnCalls.length = 0
  mockState.handler = (_cmd, args) => {
    const endpoint = args[1]
    if (args.includes('--method')) {
      return { stdout: '' }
    }
    if (
      endpoint === 'repos/example-org/gamma/git/matching-refs/heads/backup-'
    ) {
      return {
        stdout: [
          'refs/heads/backup-20260115-073456',
          'refs/heads/backup-legacy',
        ].join('\n'),
      }
    }
    if (endpoint === 'repos/example-org/gamma/git/ref/heads/backup-legacy') {
      return { stdout: 'deadbeef1234' }
    }
    if (endpoint === 'repos/example-org/gamma/git/commits/deadbeef1234') {
      return { stdout: '2026-01-15T12:34:56Z' }
    }
    return { stdout: '' }
  }

  const errors: string[] = []
  const logs: string[] = []
  t.mock.method(console, 'error', (msg: string) => {
    errors.push(msg)
  })
  t.mock.method(console, 'log', (msg: string) => {
    logs.push(msg)
  })
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })
  process.exitCode = 0

  await runNormalize(['--repo', 'gamma', '--fix'])
  assert.deepEqual(errors, [
    'gamma: backup-legacy must use backup-YYYYMMDD-HHMMSS',
  ])
  assert.deepEqual(logs, ['gamma: backup-legacy → backup-20260115-073456'])
  assert.equal(process.exitCode, 0)
  assert.deepEqual(
    mockState.spawnCalls.map(c => c.args),
    [
      [
        'api',
        'repos/example-org/gamma/git/matching-refs/heads/backup-',
        '--jq',
        '.[].ref',
      ],
      [
        'api',
        'repos/example-org/gamma/git/ref/heads/backup-legacy',
        '--jq',
        '.object.sha',
      ],
      [
        'api',
        'repos/example-org/gamma/git/commits/deadbeef1234',
        '--jq',
        '.committer.date',
      ],
      [
        'api',
        '--method',
        'POST',
        'repos/example-org/gamma/git/refs',
        '-f',
        'ref=refs/heads/backup-20260115-073456',
        '-f',
        'sha=deadbeef1234',
      ],
      [
        'api',
        '--method',
        'DELETE',
        'repos/example-org/gamma/git/refs/heads/backup-legacy',
      ],
    ],
  )
})
