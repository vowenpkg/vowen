import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { PackInspection } from '../../../../.vowen/scripts/pack/inspect.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugs: Array<[string, string]>
  fails: string[]
  inspection: PackInspection | undefined
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.packContentsAreClean')
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-pack-contents-clean-'),
)

const state: MockState = {
  debugs: [],
  fails: [],
  inspection: undefined,
  isMain: true,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/pack-contents-are-clean.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const PACK_INSPECT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'pack/inspect.mts'),
).href
const SUBJECT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'release/subject.mts'),
).href
const PACK_MANIFEST_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'registry/npm/pack-manifest.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?pack-contents-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === LOGGER_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === PACK_INSPECT_URL ||
        resolved.url === SUBJECT_URL ||
        resolved.url === PACK_MANIFEST_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packContentsAreClean')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packContentsAreClean')]
          const logger = {
            fail(msg) { s.fails.push(String(msg)) },
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packContentsAreClean')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === `${PACK_INSPECT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packContentsAreClean')]
          export function packAndInspect() { return s.inspection }
        `,
      }
    }
    if (url === `${SUBJECT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function resolveReleaseSubject(root) {
            return { dir: root }
          }
        `,
      }
    }
    if (url === `${PACK_MANIFEST_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export async function withPrunedPackManifest(_dir, fn) {
            return await fn()
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.packContentsAreClean')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packContentsAreClean')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  classifyPackEntries,
  classifyPackStructure,
  countUnwantedPackEntries,
  describePackEntryType,
  findNonExecutablePackBins,
  findPackBinTargets,
  findPackedManifestDanglers,
  formatDanglingLifecycleReport,
  formatNonExecutablePackBinReport,
  formatPackStructureReport,
  formatUnwantedPackEntriesReport,
  isCoveredByFiles,
  main,
  packAndInspect,
  packModeIsExecutable,
} = await import('../../../../.vowen/scripts/check/pack-contents-are-clean.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('pack-contents-are-clean', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs.length = 0
    state.fails.length = 0
    state.inspection = undefined
  })

  it('exposes shared pack helpers through re-exports', () => {
    assert.equal(isCoveredByFiles('dist/index.js', ['dist']), true)
    assert.equal(typeof packAndInspect, 'function')
    assert.equal(describePackEntryType('lrwxrwxrwx'), 'symbolic link')
    assert.equal(packModeIsExecutable('-rwxr-xr-x'), true)
    assert.deepEqual(
      classifyPackStructure([
        { mode: '-rw-r--r--', path: 'dist/a.js', rawPath: 'package/dist/a.js' },
      ]),
      [],
    )
    assert.deepEqual(
      findPackBinTargets({ bin: 'bin/cli.js' }, ['bin/cli.js']),
      ['bin/cli.js'],
    )
    assert.deepEqual(
      findNonExecutablePackBins(
        [
          {
            mode: '-rwxr-xr-x',
            path: 'bin/cli.js',
            rawPath: 'package/bin/cli.js',
          },
        ],
        ['bin/cli.js'],
      ),
      [],
    )
    assert.match(formatPackStructureReport('pkg', []), /0 structural defects/)
    assert.match(formatNonExecutablePackBinReport('pkg', []), /0 declared bins/)
  })

  it('classifies entries into clean, scaffolding, hidden, and outsideFiles', () => {
    const result = classifyPackEntries(
      [
        'package.json',
        'README.md',
        'LICENSE',
        'CHANGELOG.md',
        'dist/index.js',
        '.npmignore',
        '.claude/settings.json',
        '.vowen/scripts/foo.mts',
        'bootstrap/init.sh',
        '.env',
        'dist/.hidden',
        '.DS_Store',
        'npm-debug.log',
        'sub/README.md',
        'src/extra.ts',
      ],
      ['dist', '.npmignore'],
    )
    assert.deepEqual(result.clean, [
      'package.json',
      'README.md',
      'LICENSE',
      'CHANGELOG.md',
      'dist/index.js',
      '.npmignore',
    ])
    assert.deepEqual(result.scaffolding, [
      '.claude/settings.json',
      '.vowen/scripts/foo.mts',
      'bootstrap/init.sh',
    ])
    assert.deepEqual(result.hidden, [
      '.env',
      'dist/.hidden',
      '.DS_Store',
      'npm-debug.log',
    ])
    assert.deepEqual(result.outsideFiles, ['sub/README.md', 'src/extra.ts'])
    assert.equal(countUnwantedPackEntries(result), 9)
  })

  it('finds dangling lifecycle scripts against tarball entries', () => {
    assert.deepEqual(findPackedManifestDanglers(undefined, ['dist/a.js']), [])
    const danglers = findPackedManifestDanglers(
      {
        postinstall: 'node ./dist/setup.js',
        preinstall: 'node .vowen/scripts/setup.mts',
      },
      ['dist/setup.js'],
    )
    assert.equal(danglers.length, 1)
    assert.equal(danglers[0]!.name, 'preinstall')
  })

  it('formats dangling lifecycle and unwanted entry reports including truncation', () => {
    const singleDangler = formatDanglingLifecycleReport('pkg', [
      {
        command: 'node scripts/post.js',
        missing: ['scripts/post.js'],
        name: 'postinstall',
      },
    ])
    assert.match(singleDangler, /1 lifecycle script whose target/)

    const multiDanglers = formatDanglingLifecycleReport('pkg', [
      {
        command: 'node a.js',
        missing: ['a.js'],
        name: 'preinstall',
      },
      {
        command: 'node b.js',
        missing: ['b.js'],
        name: 'postinstall',
      },
    ])
    assert.match(multiDanglers, /2 lifecycle scripts whose target/)

    const oneBad = formatUnwantedPackEntriesReport('pkg', {
      clean: [],
      hidden: ['.env'],
      outsideFiles: [],
      scaffolding: [],
    })
    assert.match(oneBad, /1 entry it must not:/)
    assert.match(oneBad, /hidden\/log files:\n    \.env/)
    assert.doesNotMatch(oneBad, /vowen\/agent scaffolding/)

    const manyOutside = Array.from({ length: 17 }, (_, i) => `extra/f${i}.ts`)
    const truncated = formatUnwantedPackEntriesReport('pkg', {
      clean: [],
      hidden: [],
      outsideFiles: manyOutside,
      scaffolding: ['.claude/x'],
    })
    assert.match(truncated, /18 entries it must not:/)
    assert.match(truncated, /\.\.\. and 2 more/)
  })

  it('skips private packages in main and respects --quiet', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ name: 'priv', private: true }),
      'utf8',
    )
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[pack-contents-are-clean] private package — never publishes; skipping.',
      ],
    ])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.debugs, [])
  })

  it('fails when packAndInspect returns undefined', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ name: 'pub' }),
      'utf8',
    )
    state.inspection = undefined
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /pnpm pack \(or tar listing\) failed/)
    assert.equal(process.exitCode, 1)
  })

  it('reports clean tarballs and suppresses debug output on --quiet', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ files: ['dist'], name: 'pub' }),
      'utf8',
    )
    state.inspection = {
      entries: ['package.json', 'dist/index.js'],
      listing: [
        {
          mode: '-rw-r--r--',
          path: 'package.json',
          rawPath: 'package/package.json',
        },
        {
          mode: '-rw-r--r--',
          path: 'dist/index.js',
          rawPath: 'package/dist/index.js',
        },
      ],
      packedManifest: { files: ['dist'], name: 'pub' },
      packedScripts: undefined,
      tarball: '/tmp/fake.tgz',
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[pack-contents-are-clean] tarball is clean (2 entries).',
      ],
    ])
    assert.deepEqual(state.fails, [])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.debugs, [])
  })

  it('fails loud on structural defects, non-executable bins, dangling scripts, and unwanted entries', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ files: ['dist', 'bin'] }),
      'utf8',
    )
    state.inspection = {
      entries: ['package.json', 'bin/cli.js', 'dist/index.js', 'dist/link.js'],
      listing: [
        {
          mode: '-rw-r--r--',
          path: 'package.json',
          rawPath: 'package/package.json',
        },
        {
          mode: '-rw-r--r--',
          path: 'bin/cli.js',
          rawPath: 'package/bin/cli.js',
        },
        {
          mode: '-rw-r--r--',
          path: 'dist/index.js',
          rawPath: 'package/dist/index.js',
        },
        {
          mode: 'lrwxrwxrwx',
          path: 'dist/link.js',
          rawPath: 'package/dist/link.js',
        },
      ],
      packedManifest: {
        bin: { cli: 'bin/cli.js' },
        files: ['dist', 'bin'],
      },
      packedScripts: { postinstall: 'node scripts/missing.js' },
      tarball: '/tmp/fake.tgz',
    }
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(state.fails.length, 3)
    assert.match(state.fails[0]!, /structural defect/)
    assert.match(state.fails[1]!, /without the executable bit/)
    assert.match(state.fails[2]!, /1 lifecycle script/)
    assert.deepEqual(state.debugs, [])
    assert.equal(process.exitCode, 1)

    state.fails.length = 0
    process.exitCode = originalExitCode
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ files: ['dist'], name: '@scope/pub' }),
      'utf8',
    )
    state.inspection = {
      entries: ['package.json', 'dist/index.js', '.env'],
      listing: [
        {
          mode: '-rw-r--r--',
          path: 'package.json',
          rawPath: 'package/package.json',
        },
        {
          mode: '-rw-r--r--',
          path: 'dist/index.js',
          rawPath: 'package/dist/index.js',
        },
        { mode: '-rw-r--r--', path: '.env', rawPath: 'package/.env' },
      ],
      packedManifest: { files: ['dist'], name: '@scope/pub' },
      packedScripts: undefined,
      tarball: '/tmp/fake.tgz',
    }
    await main()
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /@scope\/pub tarball ships 1 entry/)
    assert.equal(process.exitCode, 1)
  })

  it('registers CLI entrypoint with runMain when executed as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /allowlisted, well-structured entries/)
    assert.match(meta.help, /--quiet/)
    assert.equal(meta.json, 'result')

    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ private: true }),
      'utf8',
    )
    process.argv = ['node', 'script.mts', '--quiet']
    await fn()
    assert.deepEqual(state.fails, [])
  })
})
