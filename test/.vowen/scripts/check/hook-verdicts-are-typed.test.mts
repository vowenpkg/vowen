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

const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-verdicts-'))

const MOCK_KEY = Symbol.for('vowen.test.hookVerdictsAreTyped')
const mockState = {
  debugs: [] as Array<[string, string]>,
  errors: [] as string[],
  logs: [] as string[],
  repoRoot: tmpRepo,
  runMainCalls: [] as Array<{ fn: () => number; meta: ScriptMeta }>,
  spawnCalls: [] as Array<{ args: string[]; cmd: string; options: unknown }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/hook-verdicts-are-typed.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:hv-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookVerdictsAreTyped')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:hv-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookVerdictsAreTyped')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:hv-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookVerdictsAreTyped')]
          export function spawnSync(cmd, args, options) {
            s.spawnCalls.push({ cmd, args: [...args], options })
            return { status: 0, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:hv-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { existsSync, readFileSync } from 'node:fs'
          import path from 'node:path'
          const s = globalThis[Symbol.for('vowen.test.hookVerdictsAreTyped')]
          export const REPO_ROOT = s.repoRoot
          export function findVowenConfig(root = REPO_ROOT) {
            const abs = path.join(root, '.config', 'repo', 'vowen.json')
            return existsSync(abs) ? { path: abs } : undefined
          }
          export function loadVowenConfig(root = REPO_ROOT) {
            const location = findVowenConfig(root)
            if (!location) return undefined
            const value = JSON.parse(readFileSync(location.path, 'utf8'))
            return { location, value }
          }
        `,
      }
    }
    if (url === 'mock:hv-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:hv-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.hookVerdictsAreTyped')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:hv-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:hv-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:hv-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:hv-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:hv-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:hv-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  TYPED_GLYPHS,
  grandfatheredHooks,
  handTypedGlyphs,
  main,
  scanHandTypedVerdicts,
  updateBaseline,
} = await import('../../../../.vowen/scripts/check/hook-verdicts-are-typed.mts')

const originalArgv = process.argv

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function writeVowenConfig(root: string, payload: unknown): string {
  const cfgPath = path.join(root, '.config', 'repo', 'vowen.json')
  writeFile(cfgPath, `${JSON.stringify(payload, null, 2)}\n`)
  return cfgPath
}

afterEach(() => {
  process.argv = originalArgv
  mockState.debugs = []
  mockState.errors = []
  mockState.logs = []
  mockState.spawnCalls = []
  rmSync(path.join(tmpRepo, '.claude'), { force: true, recursive: true })
  rmSync(path.join(tmpRepo, '.config'), { force: true, recursive: true })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tmpRepo, { force: true, recursive: true })
})

describe('handTypedGlyphs', () => {
  it('returns empty when source imports _shared/verdict', () => {
    assert.deepEqual(
      handTypedGlyphs(
        "import { verdictLine } from '../_shared/verdict.mts'\nconst s = '🚨 boom'",
      ),
      [],
    )
    assert.deepEqual(
      handTypedGlyphs(
        "import { verdictLine } from './_shared/verdict'\nconst s = '💡 hint'",
      ),
      [],
    )
  })

  it('ignores comments and non-string literals while detecting string and template literals', () => {
    const source = [
      '// 🚨 comment only',
      'const num = 42',
      'const clean = "nothing here"',
      'const a = "🚨 blocked"',
      'const b = `⚠️ warn ${num} and 💡`',
      'const c = "ℹ️ info"',
    ].join('\n')
    assert.deepEqual(handTypedGlyphs(source), [...TYPED_GLYPHS])
  })

  it('returns empty for clean sources with template literals without glyphs', () => {
    assert.deepEqual(handTypedGlyphs('const ok = `hello ${1 + 2}`'), [])
  })
})

describe('grandfatheredHooks', () => {
  it('handles missing config, non-object sections, non-array lists, and mixed values', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hv-cfg-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(grandfatheredHooks(dir), [])

    writeVowenConfig(dir, { typedVerdicts: null })
    assert.deepEqual(grandfatheredHooks(dir), [])

    writeVowenConfig(dir, { typedVerdicts: 'invalid' })
    assert.deepEqual(grandfatheredHooks(dir), [])

    writeVowenConfig(dir, { typedVerdicts: { grandfathered: 'not-an-array' } })
    assert.deepEqual(grandfatheredHooks(dir), [])

    writeVowenConfig(dir, {
      typedVerdicts: {
        grandfathered: [
          '.claude/hooks/vowen/a/index.mts',
          123,
          '.claude/hooks/repo/b/index.mts',
        ],
      },
    })
    assert.deepEqual(grandfatheredHooks(dir), [
      '.claude/hooks/vowen/a/index.mts',
      '.claude/hooks/repo/b/index.mts',
    ])
  })
})

describe('scanHandTypedVerdicts and updateBaseline', () => {
  it('scans vowen and repo hook trees and ignores clean hooks and node_modules', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hv-scan-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    writeFile(
      path.join(dir, '.claude/hooks/vowen/dirty-vowen/index.mts'),
      'export const msg = "🚨 alert"\n',
    )
    writeFile(
      path.join(dir, '.claude/hooks/repo/dirty-repo/index.mts'),
      'export const msg = `💡 tip`\n',
    )
    writeFile(
      path.join(dir, '.claude/hooks/vowen/clean/index.mts'),
      'export const msg = "ok"\n',
    )
    writeFile(
      path.join(dir, '.claude/hooks/vowen/node_modules/ignored/index.mts'),
      'export const msg = "🚨 ignored"\n',
    )
    mkdirSync(path.join(dir, '.claude/hooks/vowen/dir-index/index.mts'), {
      recursive: true,
    })

    const findings = scanHandTypedVerdicts(dir).toSorted((a, b) =>
      a.file.localeCompare(b.file),
    )
    assert.deepEqual(findings, [
      { file: '.claude/hooks/repo/dirty-repo/index.mts', glyphs: ['💡'] },
      { file: '.claude/hooks/vowen/dirty-vowen/index.mts', glyphs: ['🚨'] },
    ])
  })

  it('updateBaseline returns undefined without config and writes sorted offenders with config', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hv-base-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.equal(updateBaseline(dir), undefined)

    writeFile(
      path.join(dir, '.claude/hooks/vowen/z-hook/index.mts'),
      'export const m = "🚨"\n',
    )
    writeFile(
      path.join(dir, '.claude/hooks/repo/a-hook/index.mts'),
      'export const m = "⚠️"\n',
    )
    const cfgPath = writeVowenConfig(dir, { keepMe: true })

    const written = updateBaseline(dir)
    assert.deepEqual(written, [
      '.claude/hooks/repo/a-hook/index.mts',
      '.claude/hooks/vowen/z-hook/index.mts',
    ])
    const saved = JSON.parse(readFileSync(cfgPath, 'utf8')) as Record<
      string,
      unknown
    >
    assert.equal(saved['keepMe'], true)
    assert.deepEqual(saved['typedVerdicts'], { grandfathered: written })
  })
})

describe('main and entrypoint', () => {
  it('registers SCRIPT_META with runMain at import time', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]!.meta.help, /--update-baseline/)
  })

  it('passes with debugNs when no offending hooks exist or all are grandfathered', () => {
    process.argv = ['node', 'hook-verdicts-are-typed.mts']
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(mockState.debugs, [
      ['vowen:check', 'every hook verdict glyph is composed, not hand-typed'],
    ])

    mockState.debugs = []
    writeFile(
      path.join(tmpRepo, '.claude/hooks/vowen/legacy/index.mts'),
      'export const m = "🚨"\n',
    )
    writeVowenConfig(tmpRepo, {
      typedVerdicts: {
        grandfathered: ['.claude/hooks/vowen/legacy/index.mts'],
      },
    })
    assert.equal(main(), 0)
    assert.equal(mockState.debugs.length, 1)
    assert.equal(mockState.errors.length, 0)
  })

  it('fails and lists non-grandfathered findings', () => {
    writeFile(
      path.join(tmpRepo, '.claude/hooks/vowen/bad-hook/index.mts'),
      'export const m = "🚨 💡"\n',
    )
    process.argv = ['node', 'hook-verdicts-are-typed.mts']
    assert.equal(main(), 1)
    assert.equal(mockState.errors.length, 2)
    assert.match(mockState.errors[0]!, /1 hook\(s\) hand-type a severity glyph/)
    assert.match(
      mockState.errors[1]!,
      /\.claude\/hooks\/vowen\/bad-hook\/index\.mts — 🚨 💡/,
    )
  })

  it('--update-baseline fails when vowen.json is absent', () => {
    process.argv = ['node', 'hook-verdicts-are-typed.mts', '--update-baseline']
    assert.equal(main(), 1)
    assert.equal(mockState.spawnCalls.length, 0)
    assert.match(mockState.errors[0]!, /no \.config\/repo\/vowen\.json/)
  })

  it('--update-baseline updates config and invokes formatter via spawnSync', () => {
    const cfgPath = writeVowenConfig(tmpRepo, { typedVerdicts: {} })
    writeFile(
      path.join(tmpRepo, '.claude/hooks/vowen/new-offender/index.mts'),
      'export const m = "⚠️"\n',
    )
    process.argv = ['node', 'hook-verdicts-are-typed.mts', '--update-baseline']
    assert.equal(main(), 0)
    assert.equal(mockState.spawnCalls.length, 1)
    assert.equal(mockState.spawnCalls[0]!.cmd, process.execPath)
    assert.equal(mockState.spawnCalls[0]!.args[1], cfgPath)
    assert.match(
      mockState.logs[0]!,
      /baseline updated — 1 grandfathered hook\(s\)\./,
    )
  })
})
