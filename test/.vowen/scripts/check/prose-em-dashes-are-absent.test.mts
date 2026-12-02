import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface EmDashMockState {
  collectedFiles: string[]
  collectedRoot?: string | undefined
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  infos: string[]
  isMain: boolean
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  skippedMirrorReports: Array<{ checkName: string; skipped: readonly string[] }>
  unwritablePaths: Set<string>
}

const MOCK_KEY = Symbol.for('vowen.test.proseEmDashesAreAbsent')
const state: EmDashMockState = {
  collectedFiles: [],
  debugs: [],
  errors: [],
  fails: [],
  infos: [],
  isMain: true,
  runMainCalls: [],
  skippedMirrorReports: [],
  unwritablePaths: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/prose-em-dashes-are-absent.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:em-dash-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:em-dash-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:em-dash-paths' }
      }
      if (specifier === '../fs/synced-mirrors.mts') {
        return { shortCircuit: true, url: 'mock:em-dash-mirrors' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:em-dash-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:em-dash-run-main' }
      }
      if (specifier === './prose-parenthetical-asides-are-absent.mts') {
        return { shortCircuit: true, url: 'mock:em-dash-collect' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:em-dash-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import process from 'node:process'
          const s = globalThis[Symbol.for('vowen.test.proseEmDashesAreAbsent')]
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              info: msg => s.infos.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:em-dash-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEmDashesAreAbsent')]
          export function debugNs(ns, msg) {
            s.debugs.push([ns, msg])
          }
        `,
      }
    }
    if (url === 'mock:em-dash-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEmDashesAreAbsent')]
          export let REPO_ROOT = ''
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:em-dash-mirrors') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { writeFileSync } from 'node:fs'
          const s = globalThis[Symbol.for('vowen.test.proseEmDashesAreAbsent')]
          export function writeUnlessMirrored(abs, content) {
            if (s.unwritablePaths.has(abs)) {
              return false
            }
            writeFileSync(abs, content, 'utf8')
            return true
          }
          export function reportSkippedMirrors(checkName, skipped) {
            s.skippedMirrorReports.push({ checkName, skipped: [...skipped] })
          }
        `,
      }
    }
    if (url === 'mock:em-dash-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.proseEmDashesAreAbsent')].isMain
          }
        `,
      }
    }
    if (url === 'mock:em-dash-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEmDashesAreAbsent')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:em-dash-collect') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.proseEmDashesAreAbsent')]
          export function collectMarkdownFiles(repoRoot) {
            s.collectedRoot = repoRoot
            return s.collectedFiles
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findEmDashes, main, scanFilesForEmDashes } =
  await import('../../../../.vowen/scripts/check/prose-em-dashes-are-absent.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('prose-em-dashes-are-absent', () => {
  afterEach(() => {
    state.collectedFiles = []
    state.collectedRoot = undefined
    state.debugs.length = 0
    state.errors.length = 0
    state.fails.length = 0
    state.infos.length = 0
    state.skippedMirrorReports.length = 0
    state.unwritablePaths.clear()
    state.setRepoRoot?.('')
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('scans files for em-dashes and skips missing or clean files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-em-dash-scan-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    mkdirSync(path.join(dir, 'docs'), { recursive: true })
    writeFileSync(
      path.join(dir, 'docs/clean.md'),
      'Plain text with a hyphen - here.\n',
      'utf8',
    )
    writeFileSync(
      path.join(dir, 'docs/dirty.md'),
      'First line — dash.\nSecond clean line.\nThird — again.\n',
      'utf8',
    )

    const result = scanFilesForEmDashes(dir, [
      'docs/missing.md',
      'docs/clean.md',
      'docs/dirty.md',
    ])

    assert.ok(result.report.length > 0)
    assert.ok(result.report.some(line => line.includes('docs/dirty.md:1:')))
    assert.ok(result.report.some(line => line.includes('docs/dirty.md:3:')))
    assert.ok(!result.report.some(line => line.includes('docs/clean.md')))
  })

  it('findEmDashes delegates to collectMarkdownFiles for the given repoRoot', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-em-dash-find-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    writeFileSync(path.join(dir, 'readme.md'), 'Has — dash.\n', 'utf8')
    state.collectedFiles = ['readme.md']

    const result = findEmDashes(dir)
    assert.equal(state.collectedRoot, dir)
    assert.ok(result.report.some(line => line.includes('readme.md:1:')))
  })

  it('main returns 0 with debug message when clean and respects --quiet', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-em-dash-clean-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)

    writeFileSync(path.join(dir, 'a.md'), 'Clean prose.\n', 'utf8')
    state.collectedFiles = ['a.md']

    process.argv = ['node', 'script.mts']
    assert.equal(main(), 0)
    assert.equal(state.collectedRoot, dir)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        '[prose-em-dashes-are-absent] markdown prose is em-dash free.',
      ],
    ])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.deepEqual(state.debugs, [])
  })

  it('main scans explicit sorted paths, reports findings, and sets exitCode 1', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-em-dash-fail-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)

    writeFileSync(path.join(dir, 'z.md'), 'Alpha — beta.\n', 'utf8')
    writeFileSync(path.join(dir, 'a.md'), 'Gamma — delta.\n', 'utf8')

    process.argv = ['node', 'script.mts', 'z.md', 'a.md']
    assert.equal(main(), 1)
    assert.equal(state.collectedRoot, undefined)
    assert.equal(process.exitCode, 1)
    assert.deepEqual(state.fails, [
      '[prose-em-dashes-are-absent] markdown prose carries em-dashes:',
    ])
    const aIdx = state.errors.findIndex(line => line.includes('a.md:1:'))
    const zIdx = state.errors.findIndex(line => line.includes('z.md:1:'))
    assert.ok(aIdx >= 0 && zIdx > aIdx)
    assert.ok(
      state.errors.some(line => line.includes('One em-dash is one too many.')),
    )
    assert.ok(
      state.errors.some(line => line.includes('Run with --fix to apply')),
    )
    assert.ok(
      state.errors.some(line => line.includes('<!-- prose-em-dash: allow -->')),
    )
  })

  it('main --fix rewrites writable files, skips clean/missing files, and reports mirrors', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-em-dash-fix-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)

    const writablePath = path.join(dir, 'writable.md')
    const mirrorPath = path.join(dir, 'mirror.md')
    const cleanPath = path.join(dir, 'clean.md')

    writeFileSync(writablePath, 'Word — word.\n', 'utf8')
    writeFileSync(mirrorPath, 'Mirror — word.\n', 'utf8')
    writeFileSync(cleanPath, 'Already clean.\n', 'utf8')
    state.unwritablePaths.add(mirrorPath)

    process.argv = [
      'node',
      'script.mts',
      '--fix',
      '--quiet',
      'writable.md',
      'mirror.md',
      'clean.md',
      'missing.md',
    ]

    assert.equal(main(), 1)
    assert.equal(readFileSync(writablePath, 'utf8'), 'Word - word.\n')
    assert.equal(readFileSync(mirrorPath, 'utf8'), 'Mirror — word.\n')
    assert.deepEqual(state.infos, [
      '[prose-em-dashes-are-absent] --fix hyphenated 1 line(s) across 1 file(s).',
    ])
    assert.deepEqual(state.skippedMirrorReports, [
      { checkName: 'prose-em-dashes-are-absent', skipped: ['mirror.md'] },
    ])
    assert.ok(state.errors.some(line => line.includes('mirror.md:1:')))
    assert.ok(!state.errors.some(line => line.includes('writable.md')))
  })

  it('registers CLI entrypoint with runMain when executed as main module', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-em-dash-main-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot?.(dir)
    state.collectedFiles = []
    process.argv = ['node', 'script.mts', '--quiet']

    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /em-dash/)
    assert.equal(meta.json, 'result')
    assert.equal(fn(), 0)
  })
})
