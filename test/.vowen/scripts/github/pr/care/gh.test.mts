import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface GhMockState {
  calls: SpawnCall[]
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code?: number | null; stdout?: string | undefined }>
}

const MOCK_KEY = Symbol.for('vowen.test.prCareGhMocks')
const mockState: GhMockState = {
  calls: [],
  handler: async () => ({ code: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pr-care-gh-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prCareGhMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.calls.push({ command, args, options })
            return state.handler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/github/pr/care/gh.mts') &&
      specifier === '../../../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:pr-care-gh-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const { ghGraphql, ghRestJson, graphqlInputPayload, runGh } =
  await import('../../../../../../.vowen/scripts/github/pr/care/gh.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function cleanupGraphqlTempDir(args: readonly string[]): void {
  const inputIdx = args.indexOf('--input')
  if (inputIdx !== -1 && args[inputIdx + 1]) {
    rmSync(path.dirname(args[inputIdx + 1]!), { force: true, recursive: true })
  }
}

test('runGh returns code and stdout on success and normalizes nullish fields', async () => {
  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 0, stdout: 'hello\n' })
  assert.deepEqual(await runGh(['pr', 'view']), {
    exitCode: 0,
    stdout: 'hello\n',
  })
  assert.deepEqual(mockState.calls, [
    {
      args: ['pr', 'view'],
      command: 'gh',
      options: { stdio: 'pipe', stdioString: true },
    },
  ])

  mockState.handler = async () => ({ code: null, stdout: undefined })
  assert.deepEqual(await runGh(['status']), {
    exitCode: 0,
    stdout: '',
  })
})

test('runGh catches spawn errors and extracts numeric code or defaults to 1', async () => {
  mockState.handler = async () => {
    const err = Object.assign(new Error('failed'), {
      code: 2,
      stdout: 'partial output',
    })
    throw err
  }
  assert.deepEqual(await runGh(['api', 'user']), {
    exitCode: 2,
    stdout: 'partial output',
  })

  mockState.handler = async () => {
    throw Object.assign(new Error('enoent'), { code: 'ENOENT' })
  }
  assert.deepEqual(await runGh(['api', 'user']), {
    exitCode: 1,
    stdout: '',
  })
})

test('ghRestJson parses JSON, falls back to trimmed string, and returns undefined on failure or empty', async () => {
  const seenArgs: Array<readonly string[]> = []
  const okJson = await ghRestJson(
    'repos/o/r/pulls/1',
    '.node_id',
    async args => {
      seenArgs.push(args)
      return { exitCode: 0, stdout: '{"id":1}\n' }
    },
  )
  assert.deepEqual(seenArgs, [['api', 'repos/o/r/pulls/1', '--jq', '.node_id']])
  assert.deepEqual(okJson, { id: 1 })

  const rawText = await ghRestJson(
    'repos/o/r/pulls/1',
    '.node_id',
    async () => ({
      exitCode: 0,
      stdout: '  PR_kwDO123  \n',
    }),
  )
  assert.equal(rawText, 'PR_kwDO123')

  const failed = await ghRestJson('repos/o/r/pulls/1', '.', async () => ({
    exitCode: 1,
    stdout: '{"ignored":true}',
  }))
  assert.equal(failed, undefined)

  const empty = await ghRestJson('repos/o/r/pulls/1', '.', async () => ({
    exitCode: 0,
    stdout: '   \n',
  }))
  assert.equal(empty, undefined)
})

test('ghRestJson uses runGh by default when gh runner is omitted', async () => {
  mockState.calls.length = 0
  mockState.handler = async () => ({ code: 0, stdout: '[1,2]' })
  assert.deepEqual(await ghRestJson('repos/o/r/issues', '.'), [1, 2])
  assert.equal(mockState.calls[0]?.command, 'gh')
})

test('graphqlInputPayload serializes query and variables as JSON', () => {
  const payload = graphqlInputPayload('query($id:ID!){node(id:$id){id}}', {
    id: 'PR_1',
  })
  assert.deepEqual(JSON.parse(payload), {
    query: 'query($id:ID!){node(id:$id){id}}',
    variables: { id: 'PR_1' },
  })
})

test('ghGraphql writes temp input file and handles success, failure, empty, and invalid JSON', async t => {
  const dirsToClean: string[] = []
  t.after(() => {
    for (const dir of dirsToClean) {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  let capturedFile = ''
  let capturedContent = ''
  const data = await ghGraphql(
    'query($id:ID!){node(id:$id){id}}',
    { id: 'PR_99' },
    async args => {
      assert.equal(args[0], 'api')
      assert.equal(args[1], 'graphql')
      assert.equal(args[2], '--input')
      capturedFile = args[3]!
      dirsToClean.push(path.dirname(capturedFile))
      assert.equal(existsSync(capturedFile), true)
      capturedContent = readFileSync(capturedFile, 'utf8')
      return { exitCode: 0, stdout: '{"data":{"node":{"id":"PR_99"}}}' }
    },
  )
  assert.deepEqual(JSON.parse(capturedContent), {
    query: 'query($id:ID!){node(id:$id){id}}',
    variables: { id: 'PR_99' },
  })
  assert.deepEqual(data, { data: { node: { id: 'PR_99' } } })

  const failed = await ghGraphql('query{viewer{login}}', {}, async args => {
    dirsToClean.push(path.dirname(args[3]!))
    return { exitCode: 1, stdout: '{"data":{}}' }
  })
  assert.equal(failed, undefined)

  const blank = await ghGraphql('query{viewer{login}}', {}, async args => {
    dirsToClean.push(path.dirname(args[3]!))
    return { exitCode: 0, stdout: ' \t ' }
  })
  assert.equal(blank, undefined)

  const invalid = await ghGraphql('query{viewer{login}}', {}, async args => {
    dirsToClean.push(path.dirname(args[3]!))
    return { exitCode: 0, stdout: '{not-json' }
  })
  assert.equal(invalid, undefined)
})

test('ghGraphql uses runGh by default when gh runner is omitted', async () => {
  mockState.calls.length = 0
  mockState.handler = async (_command, args) => {
    cleanupGraphqlTempDir(args)
    return { code: 0, stdout: '{"data":{"ok":true}}' }
  }
  const result = await ghGraphql('query{ok}', {})
  assert.deepEqual(result, { data: { ok: true } })
  assert.equal(mockState.calls[0]?.args[0], 'api')
  assert.equal(mockState.calls[0]?.args[1], 'graphql')
})
