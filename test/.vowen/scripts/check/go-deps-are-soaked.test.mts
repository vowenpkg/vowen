import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { SOAK_DAYS } from '../../../../.vowen/scripts/constants/soak.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GoSoakMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  httpRequests: string[]
  isMain: boolean
  logs: string[]
  missingFiles: Set<string>
  publishTimeIso: string
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
}

const tempRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-go-soak-main-'))
const MOCK_KEY = Symbol.for('vowen.test.goDepsAreSoaked')
const mockState: GoSoakMockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  httpRequests: [],
  isMain: true,
  logs: [],
  missingFiles: new Set(),
  publishTimeIso: '2020-01-01T00:00:00Z',
  repoRoot: tempRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/go-deps-are-soaked.mts',
  ),
).href
const UPDATE_GO_URL = pathToFileURL(
  path.resolve(import.meta.dirname, '../../../../.vowen/scripts/update/go.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:go-soak-fs' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:go-soak-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:go-soak-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:go-soak-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:go-soak-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:go-soak-run-main' }
      }
    }
    if (
      context.parentURL === UPDATE_GO_URL &&
      specifier === '../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:go-soak-http' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:go-soak-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const s = globalThis[Symbol.for('vowen.test.goDepsAreSoaked')]
          export * from 'node:fs'
          export function existsSync(p) {
            if (s.missingFiles.has(p)) {
              return false
            }
            return realFs.existsSync(p)
          }
        `,
      }
    }
    if (url === 'mock:go-soak-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.goDepsAreSoaked')].repoRoot
        `,
      }
    }
    if (url === 'mock:go-soak-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goDepsAreSoaked')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              info: msg => s.logs.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
              warn: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:go-soak-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goDepsAreSoaked')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:go-soak-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.goDepsAreSoaked')].isMain
          }
        `,
      }
    }
    if (url === 'mock:go-soak-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goDepsAreSoaked')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:go-soak-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goDepsAreSoaked')]
          export async function httpRequest(reqUrl) {
            s.httpRequests.push(reqUrl)
            return {
              ok: true,
              status: 200,
              json: () => ({ Time: s.publishTimeIso }),
              text: () => '',
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findGoSoakViolations, main, partitionSoakExcluded } =
  await import('../../../../.vowen/scripts/check/go-deps-are-soaked.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepo, { recursive: true, force: true })
})

beforeEach(() => {
  mockState.debugCalls.length = 0
  mockState.errors.length = 0
  mockState.fails.length = 0
  mockState.httpRequests.length = 0
  mockState.logs.length = 0
  mockState.missingFiles.clear()
  mockState.publishTimeIso = '2020-01-01T00:00:00Z'
})

describe('go-deps-are-soaked', () => {
  it('partitionSoakExcluded splits enforced and excluded modules', () => {
    const modules = [
      { module: 'example.com/internal', version: 'v1.0.0' },
      { module: 'github.com/pkg/errors', version: 'v0.9.1' },
    ]
    const excludes = [
      { name: 'example.com/internal', reason: 'first-party 2026-01-01' },
    ]

    assert.deepEqual(partitionSoakExcluded(modules, excludes), {
      enforced: [{ module: 'github.com/pkg/errors', version: 'v0.9.1' }],
      excluded: [{ module: 'example.com/internal', version: 'v1.0.0' }],
    })
  })

  it('findGoSoakViolations evaluates own go.mod files, skips missing or empty ones, and uses GOPROXY fallback when fetchTime is omitted', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-go-soak-repo-'))
    const prevGoproxy = process.env['GOPROXY']
    t.after(() => {
      if (prevGoproxy === undefined) {
        delete process.env['GOPROXY']
      } else {
        process.env['GOPROXY'] = prevGoproxy
      }
      rmSync(root, { recursive: true, force: true })
    })

    // Empty go.mod (no require lines) + missing go.mod + valid go.mod
    mkdirSync(path.join(root, 'empty'), { recursive: true })
    writeFileSync(path.join(root, 'empty', 'go.mod'), 'module example.com/e\n')

    mkdirSync(path.join(root, 'ghost'), { recursive: true })
    const ghostMod = path.join(root, 'ghost', 'go.mod')
    writeFileSync(ghostMod, 'module example.com/g\nrequire a/b v1.0.0\n')
    mockState.missingFiles.add(ghostMod)

    mkdirSync(path.join(root, 'app'), { recursive: true })
    writeFileSync(
      path.join(root, 'app', 'go.mod'),
      [
        'module example.com/app',
        'require (',
        '  github.com/fresh/pkg v1.2.3',
        '  github.com/old/pkg v1.0.0',
        ')',
      ].join('\n'),
    )

    const now = new Date('2026-05-10T00:00:00Z')
    const violations = await findGoSoakViolations(root, 7, now, async mod => {
      if (mod === 'github.com/fresh/pkg') {
        return new Date('2026-05-08T00:00:00Z')
      }
      return new Date('2026-04-01T00:00:00Z')
    })

    assert.equal(violations.length, 1)
    assert.equal(violations[0]?.module, 'github.com/fresh/pkg')
    assert.equal(violations[0]?.version, 'v1.2.3')

    // Exercise default fetchVersionTimeWithFallback resolver without passing fetchTime
    process.env['GOPROXY'] = 'https://proxy.example.test'
    mockState.publishTimeIso = '2026-05-09T00:00:00Z'
    const proxyViolations = await findGoSoakViolations(root, 7, now)
    assert.equal(proxyViolations.length, 2)
    assert.equal(mockState.httpRequests.length, 2)
  })

  it('main handles clean runs with and without --quiet and fails with exitCode = 1 on violations', async t => {
    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    const prevGoproxy = process.env['GOPROXY']
    const goModPath = path.join(tempRepo, 'go.mod')
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      if (prevGoproxy === undefined) {
        delete process.env['GOPROXY']
      } else {
        process.env['GOPROXY'] = prevGoproxy
      }
      rmSync(goModPath, { force: true })
    })

    // 1. Clean (no go.mod), non-quiet -> logs debugNs via runMain callback
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    process.argv = ['node', 'go-deps-are-soaked.mts']
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')

    // 2. Clean (no go.mod), --quiet -> suppresses debugNs
    mockState.debugCalls.length = 0
    process.argv = ['node', 'go-deps-are-soaked.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 0)

    // 3. Violation via mocked httpRequest returning fresh timestamp
    process.env['GOPROXY'] = 'https://proxy.example.test'
    mockState.publishTimeIso = new Date().toISOString()
    writeFileSync(
      goModPath,
      'module example.com/root\nrequire github.com/new/mod v0.1.0\n',
      'utf8',
    )
    process.argv = ['node', 'go-deps-are-soaked.mts']
    process.exitCode = undefined
    await main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(
      mockState.fails[0]!,
      new RegExp(`1 Go dep\\(s\\) are inside the ${SOAK_DAYS}-day soak window`),
    )
    assert.ok(
      mockState.errors.some(line => line.includes('github.com/new/mod@v0.1.0')),
    )
    assert.ok(mockState.errors.some(line => line.includes('GO_SOAK_EXCLUDES')))
  })
})
