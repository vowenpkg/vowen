import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface MockSpawnResult {
  stdout?: string | undefined
  stderr?: string | undefined
  status?: number | null | undefined
  error?: Error | undefined
}

interface SpawnCall {
  command: string
  args: readonly string[] | undefined
  options: Record<string, unknown> | undefined
}

const mockCalls: SpawnCall[] = []
let nextMockResult: MockSpawnResult = { status: 0, stdout: '' }

const runtimeMockKey = '__vowenTestGitRuntimeMock__'
;(globalThis as Record<string, unknown>)[runtimeMockKey] = (
  command: string,
  args?: readonly string[],
  options?: Record<string, unknown>,
) => {
  mockCalls.push({ command, args, options })
  return nextMockResult
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './runtime.mts' &&
      context.parentURL?.includes(
        '/template/base/universal/.git-hooks/_shared/git.mts',
      )
    ) {
      return {
        shortCircuit: true,
        url: 'mock:git-runtime',
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:git-runtime') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export function spawnSync(command, args, options) {
  return globalThis['${runtimeMockKey}'](command, args, options)
}`,
      }
    }
    return nextLoad(url, context)
  },
})

const { git, gitLines, gitOrThrow, gitWithInput } =
  await import('../../../../../../template/base/universal/.git-hooks/_shared/git.mts')

test('git returns trimmed stdout or empty string on missing stdout', () => {
  mockCalls.length = 0
  nextMockResult = { status: 0, stdout: '  main\n' }
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  assert.deepEqual(mockCalls.at(-1), {
    command: 'git',
    args: ['rev-parse', '--abbrev-ref', 'HEAD'],
    options: { encoding: 'utf8' },
  })

  nextMockResult = { status: 1, stdout: undefined }
  assert.equal(git('status'), '')
})

test('gitOrThrow returns trimmed stdout and throws on spawn error or non-zero exit', () => {
  nextMockResult = { status: 0, stdout: '  abc123 \n' }
  assert.equal(gitOrThrow('rev-parse', 'HEAD'), 'abc123')

  nextMockResult = { status: 0, stdout: undefined }
  assert.equal(gitOrThrow('rev-parse', 'HEAD'), '')

  nextMockResult = { error: new Error('ENOENT') }
  assert.throws(() => gitOrThrow('status'), /git status: ENOENT/)

  nextMockResult = { status: 128, stderr: '  fatal: bad object\n' }
  assert.throws(
    () => gitOrThrow('cat-file', '-p', 'bad'),
    /git cat-file -p bad: fatal: bad object/,
  )

  nextMockResult = { status: null, stderr: '   ' }
  assert.throws(() => gitOrThrow('diff'), /git diff: exit null/)
})

test('gitLines splits non-empty output and returns empty array for blank output', () => {
  nextMockResult = { status: 0, stdout: 'a.mts\r\nb.mts\n' }
  assert.deepEqual(gitLines('diff', '--name-only'), ['a.mts', 'b.mts'])

  nextMockResult = { status: 0, stdout: '   \n' }
  assert.deepEqual(gitLines('diff', '--name-only'), [])
})

test('gitWithInput passes stdin and normalizes status and stdout', () => {
  mockCalls.length = 0
  nextMockResult = { status: 1, stdout: '' }
  assert.deepEqual(gitWithInput(['check-ignore', '--stdin'], 'foo\n'), {
    status: 1,
    stdout: '',
  })
  assert.deepEqual(mockCalls.at(-1), {
    command: 'git',
    args: ['check-ignore', '--stdin'],
    options: { encoding: 'utf8', input: 'foo\n' },
  })

  nextMockResult = { status: null, stdout: undefined }
  assert.deepEqual(gitWithInput(['hash-object', '--stdin'], 'data'), {
    status: undefined,
    stdout: '',
  })
})
