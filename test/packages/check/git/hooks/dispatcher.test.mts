import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import v8 from 'node:v8'

const dispatcherPath = path.join(process.cwd(), 'packages/check/git/hooks/dispatcher.cjs')
const require = createRequire(import.meta.url)

function loadDispatcher(): void {
  delete require.cache[dispatcherPath]
  require(dispatcherPath)
}

test('dispatcher handles --, snapshot probe, unknown hook, and handler dispatch', t => {
  const g = globalThis as Record<string, unknown>
  const hadHandlers = Object.hasOwn(g, 'VOWEN_HANDLERS')
  const prevHandlers = g['VOWEN_HANDLERS']
  const originalArgv = process.argv
  const stdoutChunks: string[] = []
  const calls: string[][] = []

  g['VOWEN_HANDLERS'] = (args: string[]) => {
    calls.push(args)
  }

  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })

  t.after(() => {
    process.argv = originalArgv
    if (hadHandlers) {
      g['VOWEN_HANDLERS'] = prevHandlers
    } else {
      delete g['VOWEN_HANDLERS']
    }
  })

  // Leading `--` + snapshot probe
  process.argv = ['node', dispatcherPath, '--', 'VOWEN_SNAPSHOT_PROBE']
  loadDispatcher()
  assert.deepEqual(stdoutChunks, ['VOWEN_SNAPSHOT_OK\n'])

  // Unknown hook name throws
  process.argv = ['node', dispatcherPath, 'missing-hook']
  assert.throws(() => {
    loadDispatcher()
  }, /Unknown Vowen hook: missing-hook/)

  // Known handler receives remaining args
  process.argv = ['node', dispatcherPath, 'VOWEN_HANDLERS', 'one', 'two']
  loadDispatcher()
  assert.deepEqual(calls, [['one', 'two']])
})

test('dispatcher registers snapshot deserialize callback when building snapshot', t => {
  const g = globalThis as Record<string, unknown>
  const hadHandlers = Object.hasOwn(g, 'VOWEN_HANDLERS')
  const prevHandlers = g['VOWEN_HANDLERS']
  const originalArgv = process.argv
  const calls: string[][] = []
  let deserializeMain: (() => void) | undefined

  g['VOWEN_HANDLERS'] = (args: string[]) => {
    calls.push(args)
  }

  t.mock.method(v8.startupSnapshot, 'isBuildingSnapshot', () => true)
  t.mock.method(
    v8.startupSnapshot,
    'setDeserializeMainFunction',
    (fn: () => void) => {
      deserializeMain = fn
    },
  )

  t.after(() => {
    process.argv = originalArgv
    if (hadHandlers) {
      g['VOWEN_HANDLERS'] = prevHandlers
    } else {
      delete g['VOWEN_HANDLERS']
    }
  })

  loadDispatcher()
  assert.equal(typeof deserializeMain, 'function')

  // Node 27 form: executable appears twice in snapshot argv
  process.argv = [
    process.execPath,
    process.execPath,
    'VOWEN_HANDLERS',
    'from-node27',
  ]
  deserializeMain!()

  // Older form: executable appears once in snapshot argv
  process.argv = [process.execPath, 'VOWEN_HANDLERS', 'from-older']
  deserializeMain!()

  assert.deepEqual(calls, [['from-node27'], ['from-older']])
})
