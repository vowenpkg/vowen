import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
  options: Record<string, unknown>
}

interface SharedMockState {
  calls: CaptureCall[]
  result: { code: number; stderr?: string; stdout: string }
}

const MOCK_KEY = Symbol.for('vowen.test.packBinAttributesMocks')
const mockState: SharedMockState = {
  calls: [],
  result: { code: 0, stderr: '', stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/pack-bin-attributes.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pack-bin-attributes-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.packBinAttributesMocks')]
          export async function runCapture(cmd, args, cwd, options = {}) {
            state.calls.push({ cmd, args, cwd, options })
            return state.result
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../shared.mts') {
      return { shortCircuit: true, url: 'mock:pack-bin-attributes-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  binEolProblems,
  checkPackageBinEol,
  packageBinPaths,
  parseEolCheckAttr,
} =
  await import('../../../../../.vowen/scripts/registry/npm/pack-bin-attributes.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('packageBinPaths extracts string and record bin entries', () => {
  assert.deepEqual(packageBinPaths({}), [])
  assert.deepEqual(packageBinPaths({ bin: './bin/cli.js' }), ['./bin/cli.js'])
  assert.deepEqual(
    packageBinPaths({
      bin: {
        a: './bin/a.js',
        b: './bin/b.js',
        bad: 123 as unknown as string,
      },
    }),
    ['./bin/a.js', './bin/b.js'],
  )
})

test('parseEolCheckAttr parses NUL-delimited git check-attr output and rejects malformed output', () => {
  assert.equal(parseEolCheckAttr(''), undefined)
  assert.equal(parseEolCheckAttr('bin/a.js\0eol\0'), undefined)
  assert.equal(parseEolCheckAttr('bin/a.js\0text\0auto\0'), undefined)

  assert.deepEqual(
    parseEolCheckAttr('bin/a.js\0eol\0lf\0bin/b.js\0eol\0unspecified\0'),
    [
      { path: 'bin/a.js', value: 'lf' },
      { path: 'bin/b.js', value: 'unspecified' },
    ],
  )
  assert.deepEqual(parseEolCheckAttr('bin/a.js\0eol\0lf'), [
    { path: 'bin/a.js', value: 'lf' },
  ])
})

test('binEolProblems detects count, path, and eol mismatches', () => {
  assert.deepEqual(
    binEolProblems(
      ['bin/a.js', 'bin/b.js'],
      [{ path: 'bin/a.js', value: 'lf' }],
    ),
    ['bin/a.js', 'bin/b.js'],
  )
  assert.deepEqual(
    binEolProblems(
      ['bin/a.js', 'bin/b.js'],
      [
        { path: 'bin/a.js', value: 'lf' },
        { path: 'bin/b.js', value: 'crlf' },
      ],
    ),
    ['bin/b.js'],
  )
  assert.deepEqual(
    binEolProblems(['bin/a.js'], [{ path: 'bin/other.js', value: 'lf' }]),
    ['bin/a.js'],
  )
  assert.deepEqual(
    binEolProblems(['bin/a.js'], [{ path: 'bin/a.js', value: 'lf' }]),
    [],
  )
})

test('checkPackageBinEol handles empty bins, git success, malformed output, and non-zero exit', async () => {
  mockState.calls = []
  assert.deepEqual(await checkPackageBinEol('/tmp/pkg', {}), [])
  assert.equal(mockState.calls.length, 0)

  mockState.calls = []
  mockState.result = {
    code: 0,
    stderr: '',
    stdout: 'bin/a.js\0eol\0lf\0bin/b.js\0eol\0unspecified\0',
  }
  assert.deepEqual(
    await checkPackageBinEol('/tmp/pkg', {
      bin: { a: 'bin/a.js', b: 'bin/b.js' },
    }),
    ['bin/b.js'],
  )
  assert.deepEqual(mockState.calls[0], {
    args: ['check-attr', '-z', 'eol', '--', 'bin/a.js', 'bin/b.js'],
    cmd: 'git',
    cwd: '/tmp/pkg',
    options: { captureStderr: true },
  })

  mockState.result = { code: 0, stderr: '', stdout: 'bad-output' }
  assert.deepEqual(await checkPackageBinEol('/tmp/pkg', { bin: 'bin/a.js' }), [
    'bin/a.js',
  ])

  mockState.result = { code: 128, stderr: 'fatal', stdout: '' }
  assert.deepEqual(await checkPackageBinEol('/tmp/pkg', { bin: 'bin/a.js' }), [
    'bin/a.js',
  ])
})
