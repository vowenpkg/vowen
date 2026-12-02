import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface CanonicalSourcesMockState {
  infos: string[]
  isMain: boolean
  logs: string[]
  mirrorWrites: Array<[string, string]>
  ownsRelocatedTests: boolean
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  scriptArgs: string[]
  setOwnsRelocatedTests?: ((value: boolean) => void) | undefined
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.testsReadCanonicalSources')
const state: CanonicalSourcesMockState = {
  infos: [],
  isMain: true,
  logs: [],
  mirrorWrites: [],
  ownsRelocatedTests: true,
  runMainCalls: [],
  scriptArgs: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/tests-read-canonical-sources.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:canonical-sources-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:canonical-sources-logger' }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: 'mock:canonical-sources-mirror-lock' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:canonical-sources-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:canonical-sources-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:canonical-sources-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsReadCanonicalSources')]
          export let OWNS_RELOCATED_TESTS = s.ownsRelocatedTests
          s.setOwnsRelocatedTests = value => { OWNS_RELOCATED_TESTS = value }
        `,
      }
    }
    if (url === 'mock:canonical-sources-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsReadCanonicalSources')]
          export function getScriptArgs() {
            return s.scriptArgs
          }
          export function getScriptLogger() {
            return {
              error: msg => s.warns.push(msg),
              fail: msg => s.warns.push(msg),
              info: msg => s.infos.push(msg),
              log: msg => s.logs.push(msg),
              warn: msg => s.warns.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:canonical-sources-mirror-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsReadCanonicalSources')]
          export function writeThroughMirrorLock(filePath, content) {
            s.mirrorWrites.push([filePath, content])
          }
        `,
      }
    }
    if (url === 'mock:canonical-sources-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testsReadCanonicalSources')].isMain
          }
        `,
      }
    }
    if (url === 'mock:canonical-sources-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testsReadCanonicalSources')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  canonicalizeMirrorImport,
  findMirrorImports,
  isSyncedTestMirror,
  main,
  mirrorRoots,
  rewriteMirrorImports,
} =
  await import('../../../../.vowen/scripts/check/tests-read-canonical-sources.mts')

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-canonical-sources-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('tests-read-canonical-sources', () => {
  const originalCwd = process.cwd()

  afterEach(() => {
    process.chdir(originalCwd)
    state.infos = []
    state.logs = []
    state.mirrorWrites = []
    state.scriptArgs = []
    state.setOwnsRelocatedTests?.(true)
    state.warns = []
  })

  it('registers entrypoint with runMain when loaded as main module', async t => {
    const dir = makeTempDir(t)
    process.chdir(dir)
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    const exitCode = await (state.runMainCalls[0]?.fn() as Promise<number>)
    assert.equal(exitCode, 0)
  })

  it('derives mirror roots from TEMPLATE_PAYLOAD_DIRS', () => {
    const roots = mirrorRoots()
    assert.ok(roots.includes('.claude'))
    assert.ok(roots.includes('.git-hooks'))
    assert.ok(roots.includes('test/vowen/scripts'))
    assert.equal(roots.includes('.config'), false)
    assert.equal(roots.includes('.vowen/scripts'), false)
  })

  it('canonicalizes mirror imports and leaves canonical, repo-owned hook, and unrelated specifiers undefined', () => {
    assert.equal(canonicalizeMirrorImport('node:fs'), undefined)
    assert.equal(canonicalizeMirrorImport('./local.mts'), undefined)
    assert.equal(
      canonicalizeMirrorImport('../../.git-hooks/repo/pre-commit'),
      undefined,
    )
    assert.equal(
      canonicalizeMirrorImport('../../template/base/universal/.claude/a.mts'),
      undefined,
    )
    assert.equal(canonicalizeMirrorImport('../../src/index.mts'), undefined)

    assert.equal(
      canonicalizeMirrorImport('../../.claude'),
      '../../template/base/universal/.claude',
    )
    assert.equal(
      canonicalizeMirrorImport('../../../.claude/hooks/vowen/run.mts'),
      '../../../template/base/universal/.claude/hooks/vowen/run.mts',
    )
    assert.equal(
      canonicalizeMirrorImport('../../.git-hooks/vowen/pre-commit'),
      '../../template/base/universal/.git-hooks/vowen/pre-commit',
    )
  })

  it('finds and rewrites only real import/export statements targeting mirrors', () => {
    const source = [
      "import { a } from '../../.claude/hooks/a.mts'",
      "export { b } from '../../.git-hooks/vowen/b.mts'",
      "import { c } from '../../template/base/universal/.claude/c.mts'",
      "import { d } from '../../src/d.mts'",
      'const fixture = "import { x } from \'../../.claude/fixture.mts\'"',
      '  \'import { y } from "../../.claude/fixture2.mts"\'',
    ].join('\r\n')

    const findings = findMirrorImports(source)
    assert.deepEqual(findings, [
      {
        canonical: '../../template/base/universal/.claude/hooks/a.mts',
        line: 1,
        specifier: '../../.claude/hooks/a.mts',
      },
      {
        canonical: '../../template/base/universal/.git-hooks/vowen/b.mts',
        line: 2,
        specifier: '../../.git-hooks/vowen/b.mts',
      },
    ])

    const rewritten = rewriteMirrorImports(source)
    assert.deepEqual(findMirrorImports(rewritten), [])
    assert.ok(
      rewritten.includes(
        "import { a } from '../../template/base/universal/.claude/hooks/a.mts'",
      ),
    )
    assert.ok(
      rewritten.includes(
        "export { b } from '../../template/base/universal/.git-hooks/vowen/b.mts'",
      ),
    )
    assert.ok(
      rewritten.includes(
        'const fixture = "import { x } from \'../../.claude/fixture.mts\'"',
      ),
    )
  })

  it('checks whether a test file is itself a synced test mirror', t => {
    const dir = makeTempDir(t)
    process.chdir(dir)

    writeFile(
      path.join(
        dir,
        'template/base/universal/test/vowen/scripts/sample.test.mts',
      ),
      '',
    )
    assert.equal(isSyncedTestMirror('test/vowen/scripts/sample.test.mts'), true)
    assert.equal(isSyncedTestMirror('test/repo/unit/other.test.mts'), false)
  })

  it('skips when OWNS_RELOCATED_TESTS is false', async () => {
    state.setOwnsRelocatedTests?.(false)
    const code = await main()
    assert.equal(code, 0)
    assert.ok(state.logs.some(m => m.includes('skipped (member checkout')))
  })

  it('reports clean, failing, synced-mirror-exempt, and --fix runs in main()', async t => {
    const dir = makeTempDir(t)
    process.chdir(dir)

    // Clean repo with only a synced mirror test and a clean canonical test
    writeFile(
      path.join(dir, 'template/base/universal/test/vowen/mirror.test.mts'),
      '',
    )
    writeFile(
      path.join(dir, 'test/vowen/mirror.test.mts'),
      "import { m } from '../../.claude/hooks/mirror.mts'\n",
    )
    writeFile(
      path.join(dir, 'test/repo/clean.test.mts'),
      "import { ok } from '../../template/base/universal/.claude/ok.mts'\n",
    )

    assert.equal(await main(), 0)
    assert.ok(
      state.infos.some(m =>
        m.includes('every test reads the canonical source'),
      ),
    )

    // Add a test importing a live mirror
    const badFile = 'test/repo/bad.test.mts'
    const badContent = "import { x } from '../../.claude/hooks/x.mts'\n"
    writeFile(path.join(dir, badFile), badContent)

    state.infos = []
    state.warns = []
    assert.equal(await main(), 1)
    assert.ok(
      state.warns.some(m =>
        m.includes(`${badFile}:1 ../../.claude/hooks/x.mts`),
      ),
    )
    assert.ok(
      state.warns.some(m =>
        m.includes('1 test import(s) read a synced mirror'),
      ),
    )

    // --fix rewrites via writeThroughMirrorLock and returns 0
    state.infos = []
    state.warns = []
    state.scriptArgs = ['--fix']
    assert.equal(await main(), 0)
    assert.equal(state.mirrorWrites.length, 1)
    assert.equal(state.mirrorWrites[0]?.[0], badFile)
    assert.ok(
      state.mirrorWrites[0]?.[1].includes(
        '../../template/base/universal/.claude/hooks/x.mts',
      ),
    )
    assert.ok(state.infos.some(m => m.includes('rewrote 1 import(s)')))
  })
})
