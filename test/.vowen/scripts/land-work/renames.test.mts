import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockGitSyncResult {
  status: number | null
  stdout: string | Buffer | null | undefined
  stderr: string | Buffer | null | undefined
}

interface RenamesMockState {
  calls: Array<{ args: readonly string[]; options: Record<string, unknown> }>
  result: MockGitSyncResult
}

const MOCK_KEY = Symbol.for('vowen.land-work.renames.test.mocks')
const mockState: RenamesMockState = {
  calls: [],
  result: { status: 0, stdout: '', stderr: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'land-work/renames.mts'),
).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const MOCK_QUERY = '?renames-mock=1'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === GIT_EXEC_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${GIT_EXEC_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const s = globalThis[Symbol.for('vowen.land-work.renames.test.mocks')]
export function gitSync(args, options) {
  s.calls.push({ args, options })
  return s.result
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const { expandStagedRenameSources } =
  await import('../../../../.vowen/scripts/land-work/renames.mts')

describe('expandStagedRenameSources', () => {
  beforeEach(() => {
    mockState.calls.length = 0
    mockState.result = { status: 0, stdout: '', stderr: '' }
  })

  it('returns undefined when git diff fails with non-zero status', () => {
    mockState.result = { status: 1, stdout: '', stderr: 'fatal' }
    const expanded = expandStagedRenameSources('/tmp/repo', new Set(['a.ts']))
    assert.equal(expanded, undefined)
    assert.equal(mockState.calls.length, 1)
    assert.deepEqual(mockState.calls[0]?.args, [
      'diff',
      '--cached',
      '--name-status',
      '--diff-filter=R',
      '--find-renames',
      '-z',
    ])
    assert.deepEqual(mockState.calls[0]?.options, {
      cwd: '/tmp/repo',
      stdioString: false,
      timeout: 60_000,
    })
  })

  it('adds rename sources whose destinations are in the selected set', () => {
    mockState.result = {
      status: 0,
      stdout: Buffer.from(
        [
          'R100',
          'old/one.ts',
          'new/one.ts',
          'R085',
          'old/unselected.ts',
          'new/unselected.ts',
          '',
        ].join('\0'),
      ),
      stderr: '',
    }

    const input = new Set(['new/one.ts', 'other.ts'])
    const expanded = expandStagedRenameSources('/tmp/repo', input)
    assert.deepEqual(
      expanded,
      new Set(['new/one.ts', 'other.ts', 'old/one.ts']),
    )
    assert.equal(input.has('old/one.ts'), false)
  })

  it('handles nullish or empty stdout cleanly', () => {
    mockState.result = { status: 0, stdout: undefined, stderr: '' }
    const expanded = expandStagedRenameSources(
      '/tmp/repo',
      new Set(['only.ts']),
    )
    assert.deepEqual(expanded, new Set(['only.ts']))
  })
})
