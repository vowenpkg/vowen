import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TRACKED_GLOBS_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/fs/tracked-globs.mts', import.meta.url),
)
const TRACKED_GLOBS_URL = pathToFileURL(TRACKED_GLOBS_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fs.trackedGlobs.mocks')

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface TrackedGlobsMockState {
  spawnCalls: SpawnCall[]
  spawnHandler: (call: SpawnCall) => Promise<{ stdout?: Buffer | string }>
}

const mockState: TrackedGlobsMockState = {
  spawnCalls: [],
  spawnHandler: async () => {
    throw new Error('not a git repo')
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = mockState

const CHILD_PROCESS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.fs.trackedGlobs.mocks')]
export function spawn(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnCalls.push(call)
  return state.spawnHandler(call)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TRACKED_GLOBS_URL &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { EmptyAfterTrackedIntersectionError, collectTrackedFiles } =
  await import('../../../../.vowen/scripts/fs/tracked-globs.mts')

function createFixtureTree(t: test.TestContext): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-tracked-globs-'))
  t.after(() => {
    mockState.spawnCalls.length = 0
    mockState.spawnHandler = async () => {
      throw new Error('not a git repo')
    }
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

test('collectTrackedFiles falls back to glob results in non-git directories and prunes special paths', async t => {
  const root = createFixtureTree(t)

  mkdirSync(path.join(root, 'src', 'nested.mts'), { recursive: true })
  mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(path.join(root, '.claude', 'worktrees', 'agent-1'), {
    recursive: true,
  })
  mkdirSync(path.join(root, 'ignored-dir'), { recursive: true })

  writeFileSync(path.join(root, 'src', 'a.mts'), 'export const a = 1\n', 'utf8')
  writeFileSync(path.join(root, 'src', 'b.mts'), 'export const b = 2\n', 'utf8')
  writeFileSync(
    path.join(root, 'node_modules', 'pkg', 'index.mts'),
    'export {}\n',
    'utf8',
  )
  writeFileSync(
    path.join(root, '.claude', 'worktrees', 'agent-1', 'wt.mts'),
    'export {}\n',
    'utf8',
  )
  writeFileSync(
    path.join(root, 'ignored-dir', 'skip.mts'),
    'export {}\n',
    'utf8',
  )
  // Broken symlink matched by globSync triggers statSync error -> filtered out.
  symlinkSync(
    path.join(root, 'missing-target.mts'),
    path.join(root, 'src', 'broken.mts'),
  )

  const files = await collectTrackedFiles(['**/*.mts'], {
    cwd: root,
    ignore: ['ignored-dir/**'],
  })

  assert.deepEqual(files.toSorted(), ['src/a.mts', 'src/b.mts'])
})

test('collectTrackedFiles intersects with git tracked files, prunes submodules, and supports absolute + includeIgnored', async t => {
  const root = createFixtureTree(t)

  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(path.join(root, 'upstream', 'sub'), { recursive: true })
  writeFileSync(path.join(root, 'src', 'tracked.mts'), '1\n', 'utf8')
  writeFileSync(path.join(root, 'src', 'untracked.mts'), '2\n', 'utf8')
  writeFileSync(path.join(root, 'upstream', 'sub', 'inside.mts'), '3\n', 'utf8')

  mockState.spawnHandler = async call => {
    if (call.args[0] === 'config') {
      return {
        stdout: 'submodule.upstream/sub.path upstream/sub\nmalformed-line\n',
      }
    }
    return {
      stdout: Buffer.from('src/tracked.mts\0\0', 'utf8'),
    }
  }

  const relativeTracked = await collectTrackedFiles(['**/*.mts'], { cwd: root })
  assert.deepEqual(relativeTracked, ['src/tracked.mts'])

  // String stdout and undefined stdout branches in listTrackedFiles + absolute: true.
  mockState.spawnHandler = async call => {
    if (call.args[0] === 'config') {
      return { stdout: '' }
    }
    return { stdout: 'src/tracked.mts\0' }
  }
  const absTracked = await collectTrackedFiles(['**/*.mts'], {
    absolute: true,
    cwd: root,
  })
  assert.deepEqual(absTracked, [
    path.join(root, 'src', 'tracked.mts').replace(/\\/g, '/'),
  ])

  // includeIgnored skips git ls-files entirely.
  mockState.spawnCalls.length = 0
  const withIgnored = await collectTrackedFiles(['**/*.mts'], {
    cwd: root,
    includeIgnored: true,
  })
  assert.equal(
    mockState.spawnCalls.some(call => call.args[0] === 'ls-files'),
    false,
  )
  assert.deepEqual(withIgnored.toSorted(), [
    'src/tracked.mts',
    'src/untracked.mts',
    'upstream/sub/inside.mts',
  ])

  // undefined stdout yields empty tracked list -> falls back to glob matches.
  mockState.spawnHandler = async call => {
    if (call.args[0] === 'config') {
      throw new Error('no .gitmodules')
    }
    return { stdout: undefined }
  }
  const fallbackOnUndefinedStdout = await collectTrackedFiles(['src/*.mts'], {
    cwd: root,
  })
  assert.deepEqual(fallbackOnUndefinedStdout.toSorted(), [
    'src/tracked.mts',
    'src/untracked.mts',
  ])
})

test('collectTrackedFiles throws EmptyAfterTrackedIntersectionError only when expectMatches wipes all matches', async t => {
  const root = createFixtureTree(t)

  mkdirSync(path.join(root, 'payload'), { recursive: true })
  for (const name of ['1.mts', '2.mts', '3.mts', '4.mts']) {
    writeFileSync(path.join(root, 'payload', name), 'export {}\n', 'utf8')
  }

  mockState.spawnHandler = async call => {
    if (call.args[0] === 'config') {
      throw new Error('no .gitmodules')
    }
    return { stdout: Buffer.from('README.md\0', 'utf8') }
  }

  // Without expectMatches, dropping all matches returns empty array.
  assert.deepEqual(
    await collectTrackedFiles(['payload/*.mts'], { cwd: root }),
    [],
  )

  // With expectMatches, total wipe raises EmptyAfterTrackedIntersectionError with bounded sample.
  await assert.rejects(
    () =>
      collectTrackedFiles(['payload/*.mts'], {
        cwd: root,
        expectMatches: true,
      }),
    error => {
      assert.ok(error instanceof EmptyAfterTrackedIntersectionError)
      assert.equal(error.name, 'EmptyAfterTrackedIntersectionError')
      assert.deepEqual(error.patterns, ['payload/*.mts'])
      assert.equal(error.droppedCount, 4)
      assert.equal(error.sample.length, 3)
      assert.match(error.message, /matched 4 file\(s\)/)
      return true
    },
  )

  // If the glob matched nothing on disk, expectMatches stays silent.
  assert.deepEqual(
    await collectTrackedFiles(['nonexistent/*.mts'], {
      cwd: root,
      expectMatches: true,
    }),
    [],
  )
})
