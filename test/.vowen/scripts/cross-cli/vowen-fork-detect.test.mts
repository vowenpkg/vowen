import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/cross-cli/vowen-fork-detect.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.vowenForkDetect.mocks')

interface EditCheckCall {
  authorization_harness?: string
  session_id?: string
  tool_input: { file_path: string }
  tool_name: string
}

interface MockState {
  editCheck: (
    payload: EditCheckCall,
  ) => Promise<{ kind: 'block' | 'notify'; message: string } | undefined>
}

const state: MockState = {
  editCheck: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

const VOWEN_FORK_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.vowenForkDetect.mocks')]
export async function editCheck(payload) {
  return await state.editCheck(payload)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TARGET_URL &&
      specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/fork.mts'
    ) {
      return { shortCircuit: true, url: VOWEN_FORK_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { collectCommandText, extractEditedTargets, findVowenForkFinding } =
  await import('../../../../.vowen/scripts/cross-cli/vowen-fork-detect.mts')

test('collectCommandText extracts strings from raw strings, command arrays, and freeform fields', () => {
  assert.equal(collectCommandText('echo hi'), 'echo hi')
  assert.equal(collectCommandText(null), '')
  assert.equal(collectCommandText(undefined), '')
  assert.equal(collectCommandText(42), '')
  assert.equal(collectCommandText(['a', 'b']), '')

  assert.equal(
    collectCommandText({
      command: 'git status',
      content: 'body',
      input: 'in',
      patch: 'p',
      text: 't',
    }),
    'git status\nbody\nin\np\nt',
  )

  assert.equal(
    collectCommandText({
      command: ['bash', 123, '-lc', 'echo ok'],
      content: 99,
      patch: '*** Begin Patch',
    }),
    'bash\n-lc\necho ok\n*** Begin Patch',
  )

  assert.equal(collectCommandText({ command: { nested: true } }), '')
})

test('extractEditedTargets resolves and deduplicates direct paths and apply_patch paths', () => {
  assert.deepEqual(
    extractEditedTargets({
      cwd: '/repo',
      toolInput: {
        filePath: 'src/a.ts',
        file_path: './src/a.ts',
        path: 'src/b.ts',
      },
    }),
    [path.resolve('/repo', 'src/a.ts'), path.resolve('/repo', 'src/b.ts')],
  )

  assert.deepEqual(
    extractEditedTargets({
      cwd: '/repo',
      toolInput: {
        filePath: '',
        file_path: 123,
        path: null,
      },
    }),
    [],
  )

  assert.deepEqual(
    extractEditedTargets({
      cwd: '/repo',
      toolInput: [1, 2, 3],
    }),
    [],
  )

  assert.deepEqual(
    extractEditedTargets({
      cwd: '/repo',
      toolInput: {
        command: [
          'cd sub && cat <<EOF',
          '*** Begin Patch',
          '*** Update File: a.ts',
          '*** Add File: b.ts',
          '*** End Patch',
        ].join('\n'),
      },
    }),
    [path.resolve('/repo/sub', 'a.ts'), path.resolve('/repo/sub', 'b.ts')],
  )
})

test('findVowenForkFinding prioritizes block over notify and forwards authorization identity', async () => {
  const calls: EditCheckCall[] = []

  assert.equal(await findVowenForkFinding({ targets: [] }), undefined)

  state.editCheck = async payload => {
    calls.push(payload)
    return undefined
  }
  assert.equal(
    await findVowenForkFinding({
      authorization: {
        authorization_harness: 'codex',
        session_id: 'sess-1',
      },
      targets: ['/repo/a.ts', '/repo/b.ts'],
    }),
    undefined,
  )
  assert.deepEqual(calls, [
    {
      authorization_harness: 'codex',
      session_id: 'sess-1',
      tool_input: { file_path: '/repo/a.ts' },
      tool_name: 'Edit',
    },
    {
      authorization_harness: 'codex',
      session_id: 'sess-1',
      tool_input: { file_path: '/repo/b.ts' },
      tool_name: 'Edit',
    },
  ])

  state.editCheck = async payload => {
    if (payload.tool_input.file_path.endsWith('first.ts')) {
      return { kind: 'notify', message: 'first notice' }
    }
    if (payload.tool_input.file_path.endsWith('second.ts')) {
      return { kind: 'notify', message: 'second notice' }
    }
    return undefined
  }
  const notifyResult = await findVowenForkFinding({
    targets: ['/repo/first.ts', '/repo/second.ts'],
  })
  assert.deepEqual(
    { ...notifyResult },
    {
      kind: 'notify',
      message: 'first notice',
      path: '/repo/first.ts',
    },
  )

  state.editCheck = async payload => {
    if (payload.tool_input.file_path.endsWith('first.ts')) {
      return { kind: 'notify', message: 'first notice' }
    }
    if (payload.tool_input.file_path.endsWith('second.ts')) {
      return { kind: 'block', message: 'blocked second' }
    }
    return undefined
  }
  const blockResult = await findVowenForkFinding({
    targets: ['/repo/first.ts', '/repo/second.ts', '/repo/third.ts'],
  })
  assert.deepEqual(
    { ...blockResult },
    {
      kind: 'block',
      message: 'blocked second',
      path: '/repo/second.ts',
    },
  )
})
