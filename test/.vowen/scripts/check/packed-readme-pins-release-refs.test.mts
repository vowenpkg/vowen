import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface PackedReadmeMockState {
  debugCalls: Array<{ args: unknown[]; namespace: string }>
  logs: Array<{ level: string; message: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.packedReadmePinsReleaseRefs')
const initialRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-packed-readme-init-'),
)
const state: PackedReadmeMockState = {
  debugCalls: [],
  logs: [],
  repoRoot: initialRepoRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/packed-readme-pins-release-refs.mts'),
).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?packed-readme-mock=1'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packedReadmePinsReleaseRefs')]
          const logger = {
            error: message => s.logs.push({ level: 'error', message }),
            fail: message => s.logs.push({ level: 'fail', message }),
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
          const s = globalThis[Symbol.for('vowen.test.packedReadmePinsReleaseRefs')]
          export function debugNs(namespace, ...args) {
            s.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packedReadmePinsReleaseRefs')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.packedReadmePinsReleaseRefs')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === LOGGER_URL ||
        resolved.url === DEBUG_URL ||
        resolved.url === PATHS_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  checkPackedReadmePinsReleaseRefs,
  main,
  maskUnrenderedSpans,
  unpinnedHeadRefs,
} =
  await import('../../../../.vowen/scripts/check/packed-readme-pins-release-refs.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-packed-readme-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

afterEach(() => {
  state.debugCalls.length = 0
  state.logs.length = 0
  process.argv = originalArgv
  process.exitCode = originalExitCode
})

after(() => {
  hooks.deregister()
  rmSync(initialRepoRoot, { recursive: true, force: true })
})

describe('packed-readme-pins-release-refs', () => {
  it('maskUnrenderedSpans blanks code spans, fenced blocks, and HTML comments while preserving length and newlines', () => {
    const input = [
      '# Title',
      'Inline `https://raw.githubusercontent.com/org/repo/HEAD/a.svg` here.',
      '```md',
      '![fenced](https://raw.githubusercontent.com/org/repo/HEAD/b.svg)',
      '```',
      '<!-- multi-line',
      'https://raw.githubusercontent.com/org/repo/HEAD/c.svg -->',
      'Visible https://raw.githubusercontent.com/org/repo/HEAD/d.svg',
    ].join('\n')

    const masked = maskUnrenderedSpans(input)
    assert.equal(masked.length, input.length)
    assert.equal(masked.split('\n').length, input.split('\n').length)
    assert.equal(masked.includes('a.svg'), false)
    assert.equal(masked.includes('b.svg'), false)
    assert.equal(masked.includes('c.svg'), false)
    assert.equal(
      masked.includes('https://raw.githubusercontent.com/org/repo/HEAD/d.svg'),
      true,
    )
  })

  it('unpinnedHeadRefs ignores pinned shapes, third-party URLs, and masked spans while catching unpinned shapes', () => {
    const slug = 'example-org/example-repo'
    const cleanReadme = [
      `![cov](https://raw.githubusercontent.com/${slug}/HEAD/assets/cov.svg)`,
      `[link](https://raw.githubusercontent.com/${slug}/HEAD/assets/doc.png)`,
      `<img src="https://raw.githubusercontent.com/${slug}/HEAD/assets/logo.svg">`,
      `<picture><source srcset="https://raw.githubusercontent.com/${slug}/HEAD/assets/dark.svg"></picture>`,
      `Bare GFM autolink https://raw.githubusercontent.com/${slug}/HEAD/assets/autolink.svg`,
      '![other](https://raw.githubusercontent.com/other-org/other-repo/HEAD/assets/cov.svg)',
      '`https://raw.githubusercontent.com/example-org/example-repo/HEAD/unpinned-inline.svg`',
      '<!-- https://raw.githubusercontent.com/example-org/example-repo/HEAD/comment.svg -->',
    ].join('\n')

    assert.deepEqual(unpinnedHeadRefs(cleanReadme, slug), [])

    const leakyReadme = [
      `<object data="https://raw.githubusercontent.com/${slug}/HEAD/assets/badge.svg"></object>`,
      `<a href="https://raw.githubusercontent.com/${slug}/HEAD/extra.svg">extra</a>`,
    ].join('\n')

    assert.deepEqual(unpinnedHeadRefs(leakyReadme, slug), [
      `https://raw.githubusercontent.com/${slug}/HEAD/assets/badge.svg`,
      `https://raw.githubusercontent.com/${slug}/HEAD/extra.svg`,
    ])
  })

  it('checkPackedReadmePinsReleaseRefs fails open when slug or README is missing', t => {
    const noPkgRepo = makeTempRepo(t)
    writeFileSync(path.join(noPkgRepo, 'README.md'), 'hello\n', 'utf8')
    assert.equal(checkPackedReadmePinsReleaseRefs({ repoRoot: noPkgRepo }), 0)

    const noReadmeRepo = makeTempRepo(t)
    writeFileSync(
      path.join(noReadmeRepo, 'package.json'),
      JSON.stringify({ repository: 'example-org/example-repo' }),
      'utf8',
    )
    assert.equal(
      checkPackedReadmePinsReleaseRefs({ repoRoot: noReadmeRepo }),
      0,
    )
    assert.equal(state.debugCalls.length, 0)
  })

  it('checkPackedReadmePinsReleaseRefs returns 0 on clean README and respects quiet flag', t => {
    const repoRoot = makeTempRepo(t)
    writeFileSync(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({
        repository: {
          url: 'git+https://github.com/example-org/example-repo.git',
        },
      }),
      'utf8',
    )
    writeFileSync(
      path.join(repoRoot, 'README.md'),
      '![ok](https://raw.githubusercontent.com/example-org/example-repo/HEAD/assets/logo.svg)\n',
      'utf8',
    )

    assert.equal(checkPackedReadmePinsReleaseRefs({ repoRoot }), 0)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespace, 'vowen:check')

    state.debugCalls.length = 0
    assert.equal(checkPackedReadmePinsReleaseRefs({ quiet: true, repoRoot }), 0)
    assert.equal(state.debugCalls.length, 0)
  })

  it('checkPackedReadmePinsReleaseRefs fails with exit code 1 and lists every stale ref', t => {
    const repoRoot = makeTempRepo(t)
    writeFileSync(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({ repository: 'example-org/example-repo' }),
      'utf8',
    )
    writeFileSync(
      path.join(repoRoot, 'README.md'),
      '<object data="https://raw.githubusercontent.com/example-org/example-repo/HEAD/assets/badge.svg"></object>\n',
      'utf8',
    )

    assert.equal(checkPackedReadmePinsReleaseRefs({ repoRoot }), 1)
    assert.equal(state.logs[0]!.level, 'fail')
    assert.match(state.logs[0]!.message, /1 README ref\(s\) would ship/)
    assert.ok(
      state.logs.some(
        l =>
          l.level === 'error' &&
          l.message.includes(
            'https://raw.githubusercontent.com/example-org/example-repo/HEAD/assets/badge.svg',
          ),
      ),
    )
    assert.ok(
      state.logs.some(
        l => l.level === 'error' && l.message.includes('pin-readme.mts'),
      ),
    )
  })

  it('main sets process.exitCode from REPO_ROOT and respects --quiet', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    writeFileSync(
      path.join(repoRoot, 'package.json'),
      JSON.stringify({ repository: 'example-org/example-repo' }),
      'utf8',
    )
    writeFileSync(path.join(repoRoot, 'README.md'), '# Clean\n', 'utf8')

    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.debugCalls.length, 0)

    writeFileSync(
      path.join(repoRoot, 'README.md'),
      '<object data="https://raw.githubusercontent.com/example-org/example-repo/HEAD/assets/x.svg"></object>\n',
      'utf8',
    )
    process.argv = ['node', 'script.mts']
    main()
    assert.equal(process.exitCode, 1)
  })

  it('registers CLI entrypoint with runMain when executed as main module', t => {
    const repoRoot = makeTempRepo(t)
    state.setRepoRoot!(repoRoot)
    process.argv = ['node', 'script.mts', '--quiet']

    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /raw-GitHub ref/)
    assert.match(meta.help, /--quiet/)
    assert.equal(meta.json, 'result')

    fn()
    assert.equal(process.exitCode, 0)
  })
})
