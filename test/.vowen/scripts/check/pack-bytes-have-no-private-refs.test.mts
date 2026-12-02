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
  entryTexts: Map<string, string | undefined>
  fails: string[]
  inspection: PackInspection | undefined
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.packBytesHaveNoPrivateRefs')
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-pack-bytes-private-refs-'),
)

const state: MockState = {
  debugs: [],
  entryTexts: new Map(),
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
  path.join(SCRIPTS_DIR, 'check/pack-bytes-have-no-private-refs.mts'),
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
const MOCK_QUERY = '?pack-bytes-mock=1'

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
          const s = globalThis[Symbol.for('vowen.test.packBytesHaveNoPrivateRefs')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packBytesHaveNoPrivateRefs')]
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
          const s = globalThis[Symbol.for('vowen.test.packBytesHaveNoPrivateRefs')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === `${PACK_INSPECT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packBytesHaveNoPrivateRefs')]
          export function packAndInspect() { return s.inspection }
          export function readPackEntryText(_tarball, rawPath) {
            return s.entryTexts.get(rawPath)
          }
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
            return globalThis[Symbol.for('vowen.test.packBytesHaveNoPrivateRefs')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packBytesHaveNoPrivateRefs')]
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
  PACK_LEAK_MATCH_BUDGET,
  PACK_LEAK_PATTERNS,
  PACK_LEAK_SNIPPET_MAX,
  formatPackLeakReport,
  isTextLikePackEntry,
  lineNumberOfPackIndex,
  lineTextAtPackIndex,
  main,
  packLeakMatchIsDocumentation,
  scanPackEntryText,
  trimPackLeakSnippet,
} =
  await import('../../../../.vowen/scripts/check/pack-bytes-have-no-private-refs.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('pack-bytes-have-no-private-refs', () => {
  const originalArgv = process.argv
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    state.debugs.length = 0
    state.entryTexts.clear()
    state.fails.length = 0
    state.inspection = undefined
  })

  it('classifies text-like pack entries including bin launchers', () => {
    for (const ext of [
      'cjs',
      'css',
      'cts',
      'html',
      'js',
      'json',
      'map',
      'md',
      'mjs',
      'mts',
      'ts',
      'txt',
      'yaml',
      'yml',
    ]) {
      assert.equal(isTextLikePackEntry(`dist/file.${ext}`), true)
    }
    assert.equal(isTextLikePackEntry('DIST/UPPER.JS'), true)
    assert.equal(isTextLikePackEntry('bin/vowen'), true)
    assert.equal(isTextLikePackEntry('bin\\win-cli'), true)
    assert.equal(isTextLikePackEntry('bin/'), false)
    assert.equal(isTextLikePackEntry('bin/addon.node'), false)
    assert.equal(isTextLikePackEntry('dist/blob.wasm'), false)
    assert.equal(isTextLikePackEntry('dist/noext'), false)
  })

  it('trims leading delimiters and truncates long snippets', () => {
    assert.equal(trimPackLeakSnippet(' /abc"'), '/abc"')
    assert.equal(trimPackLeakSnippet('(/abc'), '/abc')
    const longText = ` ${'x'.repeat(PACK_LEAK_SNIPPET_MAX + 10)}`
    const trimmed = trimPackLeakSnippet(longText)
    assert.equal(trimmed.length, PACK_LEAK_SNIPPET_MAX + 1)
    assert.ok(trimmed.endsWith('…'))
  })

  it('computes 1-based line numbers and line text at index', () => {
    const sample = 'alpha\nbeta\ngamma'
    assert.equal(lineNumberOfPackIndex(sample, 0), 1)
    assert.equal(lineNumberOfPackIndex(sample, 6), 2)
    assert.equal(lineNumberOfPackIndex(sample, 11), 3)

    assert.equal(lineTextAtPackIndex(sample, 2), 'alpha')
    assert.equal(lineTextAtPackIndex(sample, 7), 'beta')
    assert.equal(lineTextAtPackIndex(sample, 13), 'gamma')
  })

  it('applies documentation exemption strictly to private-path/home-abs-path', () => {
    const macPlaceholder = ['', 'Users', '<user>', 'repo'].join('/')
    const macCiHome = ['', 'Users', 'runner', 'repo'].join('/')
    const macReal = ['', 'Users', 'alice', 'repo'].join('/')
    const linuxCiHome = ['', 'home', 'runner', 'repo'].join('/')

    assert.equal(
      packLeakMatchIsDocumentation(
        'private-path/home-abs-path',
        macPlaceholder,
      ),
      true,
    )
    assert.equal(
      packLeakMatchIsDocumentation('private-path/home-abs-path', macCiHome),
      true,
    )
    assert.equal(
      packLeakMatchIsDocumentation(
        'private-path/home-abs-path',
        `${macPlaceholder} and ${macReal}`,
      ),
      false,
    )
    assert.equal(
      packLeakMatchIsDocumentation(
        'build-path/home-abs-path-linux',
        linuxCiHome,
      ),
      false,
    )
    assert.equal(
      packLeakMatchIsDocumentation('secret-value/JWT', macPlaceholder),
      false,
    )
  })

  it('scans packed text for private paths, build paths, denied domains, and secrets', () => {
    assert.ok(PACK_LEAK_PATTERNS.length > 0)
    assert.deepEqual(
      scanPackEntryText('dist/clean.js', 'export const ok = 1;\n'),
      [],
    )

    const macPlaceholder = ['', 'Users', '<user>', 'docs'].join('/')
    const macReal = ['', 'Users', 'bob', 'src', 'index.ts'].join('/')
    const linuxReal = ['', 'home', 'bob', 'project', 'index.js'].join('/')
    const macTmp = ['', 'var', 'folders', 'aa', 'bb', 'T', 'x'].join('/')
    const covTemp = ['vowen', 'test', 'home', '1234'].join('-')
    const plansRef = ['.claude', 'plans', 'secret-plan.md'].join('/')
    const crossRepo = ['socket-cli', '.claude', 'notes.md'].join('/')
    const siblingRepo = ['..', 'socket-sdk', 'lib.ts'].join('/')
    const deniedHost = ['corepack', 'org'].join('.')
    const secretVal = ['ghp', 'a'.repeat(32)].join('_')

    const content = [
      `// ${macPlaceholder}`,
      `const a = "${macReal}"`,
      `const b = "${linuxReal}"`,
      `const c = "${macTmp}"`,
      `const d = "${covTemp}"`,
      `const e = "${plansRef}"`,
      `const f = "${crossRepo}"`,
      `const g = "${siblingRepo}"`,
      `const h = "https://${deniedHost}/install"`,
      `const i = "${secretVal}"`,
    ].join('\n')

    const hits = scanPackEntryText('dist/bundle.js', content)
    const names = new Set(hits.map(h => h.name))
    assert.ok(names.has('private-path/home-abs-path'))
    assert.ok(names.has('build-path/home-abs-path-linux'))
    assert.ok(names.has('build-path/macos-tmpdir'))
    assert.ok(names.has('build-path/coverage-temp-store'))
    assert.ok(names.has('private-path/claude-plans-reports'))
    assert.ok(names.has('private-path/cross-repo-claude'))
    assert.ok(names.has('private-path/sibling-repo-rel'))
    assert.ok(names.has(`denied-domain/${deniedHost}`))
    assert.ok(names.has('secret-value/GitHub personal access token (ghp_)'))

    const macHit = hits.find(h => h.name === 'private-path/home-abs-path')
    assert.equal(macHit?.line, 2)
  })

  it('caps exempt occurrences per pattern at PACK_LEAK_MATCH_BUDGET', t => {
    const macCiHome = ['', 'Users', 'runner', 'docs'].join('/')
    const macReal = ['', 'Users', 'bob', 'leak.ts'].join('/')
    const lines: string[] = []
    for (let i = 0; i < PACK_LEAK_MATCH_BUDGET; i += 1) {
      lines.push(`// ${macCiHome}`)
    }
    lines.push(`const leak = "${macReal}"`)
    const hits = scanPackEntryText('dist/many-docs.js', lines.join('\n'))
    assert.deepEqual(hits, [])

    // Exercise the zero-width match advancement guard in scanPackEntryText.
    const originalExec = RegExp.prototype.exec
    let simulatedZeroWidth = false
    t.mock.method(
      RegExp.prototype,
      'exec',
      function (this: RegExp, input: string): RegExpExecArray | null {
        if (!simulatedZeroWidth && this.source.includes('\\/Users\\/')) {
          simulatedZeroWidth = true
          this.lastIndex = 0
          return Object.assign([''], {
            index: 0,
            input,
          }) as RegExpExecArray
        }
        return originalExec.call(this, input)
      },
    )
    const zwHits = scanPackEntryText('dist/zw.js', `// ${macCiHome}`)
    assert.deepEqual(zwHits, [])
    assert.equal(simulatedZeroWidth, true)
  })

  it('formats singular and plural pack leak reports', () => {
    const single = formatPackLeakReport('@scope/pkg', [
      {
        entry: 'dist/a.js',
        fix: 'Fix A',
        line: 3,
        name: 'build-path/macos-tmpdir',
        snippet: '/var/folders/x',
      },
    ])
    assert.match(single, /carry 1 reference that must never ship:/)
    assert.match(single, /dist\/a\.js:3 — build-path\/macos-tmpdir/)
    assert.match(single, /saw: \/var\/folders\/x/)
    assert.match(single, /Fix: Fix A/)

    const multi = formatPackLeakReport('pkg', [
      {
        entry: 'dist/a.js',
        fix: 'Fix A',
        line: 1,
        name: 'a',
        snippet: 'x',
      },
      {
        entry: 'dist/b.js',
        fix: 'Fix B',
        line: 2,
        name: 'b',
        snippet: 'y',
      },
    ])
    assert.match(multi, /carry 2 references that must never ship:/)
  })

  it('skips private packages in main and respects --quiet', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ name: 'priv-pkg', private: true }),
      'utf8',
    )
    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[pack-bytes-have-no-private-refs] private package — never publishes; skipping.',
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
      JSON.stringify({ name: 'pub-pkg' }),
      'utf8',
    )
    state.inspection = undefined
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /pnpm pack \(or tar listing\) failed/)
    assert.equal(process.exitCode, 1)
  })

  it('logs clean summary with singular/plural and skipped counts, and fails on hits', async () => {
    writeFileSync(
      path.join(tempRepoRoot, 'package.json'),
      JSON.stringify({ name: 'pub-pkg' }),
      'utf8',
    )
    state.inspection = {
      entries: ['dist/', 'dist/index.js', 'assets/logo.png'],
      listing: [
        { mode: 'drwxr-xr-x', path: 'dist/', rawPath: 'package/dist/' },
        {
          mode: '-rw-r--r--',
          path: 'dist/index.js',
          rawPath: 'package/dist/index.js',
        },
        {
          mode: '-rw-r--r--',
          path: 'assets/logo.png',
          rawPath: 'package/assets/logo.png',
        },
      ],
      packedManifest: undefined,
      packedScripts: undefined,
      tarball: '/tmp/fake.tgz',
    }
    state.entryTexts.set('package/dist/index.js', 'export const clean = true\n')

    process.argv = ['node', 'script.mts']
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[pack-bytes-have-no-private-refs] packed bytes are clean (1 text entry scanned).',
      ],
    ])

    state.debugs.length = 0
    state.inspection = {
      entries: ['dist/a.js', 'dist/b.js', 'dist/huge.js'],
      listing: [
        { mode: '-rw-r--r--', path: 'dist/a.js', rawPath: 'package/dist/a.js' },
        { mode: '-rw-r--r--', path: 'dist/b.js', rawPath: 'package/dist/b.js' },
        {
          mode: '-rw-r--r--',
          path: 'dist/huge.js',
          rawPath: 'package/dist/huge.js',
        },
      ],
      packedManifest: undefined,
      packedScripts: undefined,
      tarball: '/tmp/fake.tgz',
    }
    state.entryTexts.set('package/dist/a.js', 'export const a = 1\n')
    state.entryTexts.set('package/dist/b.js', 'export const b = 2\n')
    state.entryTexts.set('package/dist/huge.js', undefined)
    await main()
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[pack-bytes-have-no-private-refs] packed bytes are clean (2 text entries scanned, 1 skipped as oversized/unreadable).',
      ],
    ])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    await main()
    assert.deepEqual(state.debugs, [])

    writeFileSync(path.join(tempRepoRoot, 'package.json'), '{}', 'utf8')
    const leakedPath = ['', 'var', 'folders', 'zz', 'yy'].join('/')
    state.entryTexts.set('package/dist/a.js', `const p = "${leakedPath}"\n`)
    process.argv = ['node', 'script.mts']
    await main()
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /package tarball BYTES carry 1 reference/)
    assert.equal(process.exitCode, 1)
  })

  it('registers CLI entrypoint with runMain when executed as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /packed tarball bytes/)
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
