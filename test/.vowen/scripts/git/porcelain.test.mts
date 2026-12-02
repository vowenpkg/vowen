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
const { invalidateGitDispatchCache, withGitDispatchCache } =
  await import('../../../../.vowen/scripts/git/fs-checkout.mts')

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

test('gitPorcelain memoizes per-dispatch and safely reuses compatible flag variants', async () => {
  mockState.calls.length = 0
  mockState.result = { status: 0, stdout: ' M file.mts\n' }

  await withGitDispatchCache(() => {
    const base = gitPorcelain('/tmp/cache-repo')
    const baseAgain = gitPorcelain('/tmp/cache-repo')
    const untrackedAll = gitPorcelain('/tmp/cache-repo', { untrackedAll: true })
    const noRenames = gitPorcelain('/tmp/cache-repo', {
      noRenames: true,
      untrackedAll: true,
    })
    assert.equal(base, baseAgain)
    assert.equal(untrackedAll, base)
    assert.equal(noRenames, base)
    assert.equal(mockState.calls.length, 1)

    // Invalidation forces fresh spawn; untracked dir (including CRLF) prevents reusing base for untrackedAll
    invalidateGitDispatchCache()
    mockState.result = { status: 0, stdout: '?? new-dir/\r\n' }
    const withDir = gitPorcelain('/tmp/cache-repo')
    assert.equal(withDir.entries.length, 1)
    assert.equal(mockState.calls.length, 2)

    mockState.result = { status: 0, stdout: '?? new-dir/a.mts\n' }
    const expanded = gitPorcelain('/tmp/cache-repo', { untrackedAll: true })
    assert.equal(expanded.entries[0]?.path, 'new-dir/a.mts')
    assert.equal(mockState.calls.length, 3)

    // Full porcelain (`0|1`) with no rename/copy lines satisfies `{ untrackedAll: true, noRenames: true }` (`1|1`)
    const expandedNoRenames = gitPorcelain('/tmp/cache-repo', {
      noRenames: true,
      untrackedAll: true,
    })
    assert.equal(expandedNoRenames, expanded)
    assert.equal(mockState.calls.length, 3)

    // Full porcelain with no untracked lines satisfies base lookup and `{ noRenames: true }`
    invalidateGitDispatchCache()
    mockState.result = { status: 0, stdout: ' M tracked.mts\n' }
    const fullFirst = gitPorcelain('/tmp/cache-repo', { untrackedAll: true })
    const baseFromFull = gitPorcelain('/tmp/cache-repo')
    const noRenamesFromFull = gitPorcelain('/tmp/cache-repo', {
      noRenames: true,
    })
    assert.equal(baseFromFull, fullFirst)
    assert.equal(noRenamesFromFull, fullFirst)
    assert.equal(mockState.calls.length, 4)

    // Full porcelain WITH a rename line must NOT satisfy `noRenames: true`
    invalidateGitDispatchCache()
    mockState.result = { status: 0, stdout: 'R  old.mts -> new.mts\n' }
    gitPorcelain('/tmp/cache-repo', { untrackedAll: true })
    assert.equal(mockState.calls.length, 5)
    mockState.result = { status: 0, stdout: 'D  old.mts\nA  new.mts\n' }
    const splitRename = gitPorcelain('/tmp/cache-repo', {
      noRenames: true,
      untrackedAll: true,
    })
    assert.equal(splitRename.entries.length, 2)
    assert.equal(mockState.calls.length, 6)
  })
})
