import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PORCELAIN_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/git/porcelain.mts', import.meta.url),
  ),
).href
const MOCK_KEY = Symbol.for('vowen.test.git.porcelain.mocks')

interface GitSyncCall {
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

interface PorcelainMockState {
  calls: GitSyncCall[]
  result: { status: number | null; stdout: string | Buffer | undefined }
}

const mockState: PorcelainMockState = {
  calls: [],
  result: { status: 0, stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const EXEC_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.porcelain.mocks')]
export function gitSync(args, options) {
  state.calls.push({ args, options })
  return state.result
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PORCELAIN_URL && specifier === './exec.mts') {
      return { shortCircuit: true, url: EXEC_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { gitPorcelain, parsePorcelain } =
  await import('../../../../.vowen/scripts/git/porcelain.mts')

test('parsePorcelain preserves leading-space status columns, handles renames, CRLF, and blank lines', () => {
  const output = [
    ' M src/foo.mts',
    '?? scripts/x.mts',
    'R  old.mts -> new.mts',
    'M  staged.mts',
    '',
  ].join('\r\n')

  assert.deepEqual(parsePorcelain(output), [
    { status: ' M', path: 'src/foo.mts' },
    { status: '??', path: 'scripts/x.mts' },
    { status: 'R ', path: 'new.mts' },
    { status: 'M ', path: 'staged.mts' },
  ])
  assert.deepEqual(parsePorcelain(''), [])
})

test('gitPorcelain passes raw stdioString:false options and preserves leading space on first line', () => {
  mockState.calls.length = 0
  mockState.result = {
    status: 0,
    stdout: Buffer.from(' M first.mts\n?? untracked.txt\n'),
  }

  const res = gitPorcelain('/tmp/fake-repo')
  assert.deepEqual(mockState.calls, [
    {
      args: ['status', '--porcelain'],
      options: { cwd: '/tmp/fake-repo', stdioString: false, timeout: 60_000 },
    },
  ])
  assert.deepEqual(res, {
    ok: true,
    raw: ' M first.mts\n?? untracked.txt\n',
    entries: [
      { status: ' M', path: 'first.mts' },
      { status: '??', path: 'untracked.txt' },
    ],
  })
})

test('gitPorcelain forwards noRenames and untrackedAll flags', () => {
  mockState.calls.length = 0
  mockState.result = {
    status: 0,
    stdout: 'A  dir/a.txt\nD  old.txt\n',
  }

  const res = gitPorcelain('/tmp/fake-repo', {
    noRenames: true,
    untrackedAll: true,
  })
  assert.deepEqual(mockState.calls[0]?.args, [
    'status',
    '--porcelain',
    '--no-renames',
    '--untracked-files=all',
  ])
  assert.equal(res.ok, true)
  assert.equal(res.entries.length, 2)
})

test('gitPorcelain returns empty raw and entries when git exits non-zero or stdout is undefined', () => {
  mockState.calls.length = 0
  mockState.result = { status: 128, stdout: undefined }

  const res = gitPorcelain('/tmp/not-a-repo')
  assert.deepEqual(res, {
    ok: false,
    raw: '',
    entries: [],
  })
})
