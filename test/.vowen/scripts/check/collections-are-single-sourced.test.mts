import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-collections-suite-'),
)

const MOCK_KEY = Symbol.for('vowen.test.collectionsMocks')
const mockState = {
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:collections-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.collectionsMocks')].repoRoot`,
      }
    }
    if (url === 'mock:collections-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:collections-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.collectionsMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/collections-are-single-sourced.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:collections-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:collections-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:collections-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  MIN_ITEMS,
  SCANNED_TREES,
  SKIP_DIRS,
  collectionKey,
  extractCollections,
  findDuplicateGroups,
  listSourceFiles,
} =
  await import('../../../../.vowen/scripts/check/collections-are-single-sourced.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('collections-are-single-sourced', () => {
  it('extracts only flat string arrays with at least MIN_ITEMS entries', () => {
    assert.equal(MIN_ITEMS, 4)
    assert.ok(SKIP_DIRS.includes('node_modules'))
    assert.deepEqual(SCANNED_TREES, ['.claude/hooks', 'scripts'])

    const source = `
      const TOO_SMALL = ['a', 'b', 'c']
      const MIXED = ['a', 'b', 'c', otherVar]
      const NUMBERS = [1, 2, 3, 4]
      export const VALID_LIST: readonly string[] = [
        'alpha',
        'beta',
        'gamma',
        'delta',
      ]
      const ANOTHER = ['one', 'two', 'three', 'four',]
    `

    assert.deepEqual(extractCollections(source, 'scripts/a.mts'), [
      {
        file: 'scripts/a.mts',
        items: ['alpha', 'beta', 'gamma', 'delta'],
        name: 'VALID_LIST',
      },
      {
        file: 'scripts/a.mts',
        items: ['one', 'two', 'three', 'four'],
        name: 'ANOTHER',
      },
    ])
  })

  it('builds deduped sorted keys and groups duplicates across distinct files only', () => {
    assert.equal(collectionKey(['b', 'a', 'b', 'c']), 'a|b|c')

    const groups = findDuplicateGroups([
      {
        file: 'scripts/same.mts',
        items: ['x', 'y', 'z', 'w'],
        name: 'SAME_A',
      },
      {
        file: 'scripts/same.mts',
        items: ['w', 'z', 'y', 'x'],
        name: 'SAME_B',
      },
      {
        file: 'scripts/a.mts',
        items: ['d', 'b', 'c', 'a'],
        name: 'Z_SECOND_KEY',
      },
      {
        file: 'scripts/b.mts',
        items: ['a', 'b', 'c', 'd'],
        name: 'Z_SECOND_COPY',
      },
      {
        file: 'scripts/c.mts',
        items: ['1', '2', '3', '4'],
        name: 'A_FIRST_KEY',
      },
      {
        file: 'scripts/d.mts',
        items: ['4', '3', '2', '1'],
        name: 'A_FIRST_COPY',
      },
    ])

    assert.deepEqual([...groups.keys()], ['1|2|3|4', 'a|b|c|d'])
    assert.equal(groups.get('1|2|3|4')?.length, 2)
    assert.equal(groups.get('a|b|c|d')?.length, 2)
  })

  it('lists .mts source files recursively while skipping SKIP_DIRS, broken symlinks, and synced mirrors in producer repos', t => {
    const tmpRepo = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-collections-list-'),
    )
    t.after(() => rmSync(tmpRepo, { recursive: true, force: true }))

    assert.deepEqual(listSourceFiles(tmpRepo, 'missing-dir'), [])

    mkdirSync(path.join(tmpRepo, 'scripts', 'nested'), { recursive: true })
    mkdirSync(path.join(tmpRepo, 'scripts', 'node_modules'), {
      recursive: true,
    })
    mkdirSync(path.join(tmpRepo, 'scripts', 'repo', 'bootstrap'), {
      recursive: true,
    })
    writeFileSync(path.join(tmpRepo, 'scripts', 'b.mts'), '', 'utf8')
    writeFileSync(path.join(tmpRepo, 'scripts', 'nested', 'a.mts'), '', 'utf8')
    writeFileSync(path.join(tmpRepo, 'scripts', 'notes.md'), '', 'utf8')
    writeFileSync(
      path.join(tmpRepo, 'scripts', 'node_modules', 'ignored.mts'),
      '',
      'utf8',
    )
    writeFileSync(
      path.join(tmpRepo, 'scripts', 'repo', 'bootstrap', 'mirror.mts'),
      '',
      'utf8',
    )
    symlinkSync(
      path.join(tmpRepo, 'scripts', 'does-not-exist.mts'),
      path.join(tmpRepo, 'scripts', 'broken.mts'),
    )

    assert.deepEqual(listSourceFiles(tmpRepo, 'scripts'), [
      'scripts/b.mts',
      'scripts/nested/a.mts',
      'scripts/repo/bootstrap/mirror.mts',
    ])

    mkdirSync(path.join(tmpRepo, 'template', 'base', 'universal'), {
      recursive: true,
    })
    assert.deepEqual(listSourceFiles(tmpRepo, 'scripts'), [
      'scripts/b.mts',
      'scripts/nested/a.mts',
    ])
  })

  it('runs main() via runMain in clean, duplicate, unreadable, producer, and --json modes', async t => {
    await new Promise(resolve => setImmediate(resolve))

    const originalArgv = process.argv
    const originalExitCode = process.exitCode
    const globals = globalThis as Record<string, unknown>
    const previousDebugNs = globals['debugNs']
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const debugCalls: unknown[][] = []
    const unreadableFiles: string[] = []

    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    t.after(() => {
      for (const file of unreadableFiles) {
        try {
          chmodSync(file, 0o644)
        } catch {
          // Ignore if already removed.
        }
      }
      process.argv = originalArgv
      process.exitCode = originalExitCode
      if (previousDebugNs === undefined) {
        delete globals['debugNs']
      } else {
        globals['debugNs'] = previousDebugNs
      }
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'native')

    mkdirSync(path.join(tmpMainRepo, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(tmpMainRepo, 'scripts', 'unique.mts'),
      "export const UNIQUE = ['a', 'b', 'c', 'd']\n",
      'utf8',
    )
    const unreadablePath = path.join(tmpMainRepo, 'scripts', 'unreadable.mts')
    writeFileSync(unreadablePath, "const X = ['1', '2', '3', '4']\n", 'utf8')
    chmodSync(unreadablePath, 0o000)
    unreadableFiles.push(unreadablePath)

    globals['debugNs'] = (...args: unknown[]) => {
      debugCalls.push(args)
    }

    process.argv = ['node', 'collections-are-single-sourced.mts']
    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 1)
    assert.equal(debugCalls[0]?.[0], 'vowen:check')
    assert.match(String(debugCalls[0]?.[1]), /every collection has one home/)

    process.argv = ['node', 'collections-are-single-sourced.mts', '--json']
    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(JSON.parse(stdoutChunks.join('')), { fresh: [] })

    mkdirSync(
      path.join(tmpMainRepo, 'template', 'base', 'universal', 'scripts'),
      {
        recursive: true,
      },
    )
    mkdirSync(path.join(tmpMainRepo, 'packages', 'ai', 'catalog', 'hooks'), {
      recursive: true,
    })
    writeFileSync(
      path.join(tmpMainRepo, 'packages', 'ai', 'catalog', 'hooks', 'first.mts'),
      "const LIST_A = ['w', 'x', 'y', 'z']\n",
      'utf8',
    )
    writeFileSync(
      path.join(
        tmpMainRepo,
        'template',
        'base',
        'universal',
        'scripts',
        'second.mts',
      ),
      "const LIST_B = ['z', 'y', 'x', 'w']\n",
      'utf8',
    )

    stdoutChunks.length = 0
    process.argv = ['node', 'collections-are-single-sourced.mts', '--json']
    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    const parsedFail = JSON.parse(stdoutChunks.join('')) as {
      fresh: Array<Array<{ file: string; name: string }>>
    }
    assert.equal(parsedFail.fresh.length, 1)
    assert.equal(parsedFail.fresh[0]?.length, 2)

    stderrChunks.length = 0
    process.argv = ['node', 'collections-are-single-sourced.mts']
    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.match(
      stderrChunks.join(''),
      /LIST_A — packages\/ai\/catalog\/hooks\/first\.mts/,
    )
    assert.match(
      stderrChunks.join(''),
      /LIST_B — template\/base\/universal\/scripts\/second\.mts/,
    )
  })
})
