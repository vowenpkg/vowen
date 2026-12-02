import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-hook-registry-suite-'),
)
const tmpMainRepo = path.join(tmpRoot, 'main-repo')
mkdirSync(tmpMainRepo, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.hookRegistryMocks')
const mockState = {
  debugCalls: [] as Array<{ args: unknown[]; namespaces: string }>,
  errors: [] as string[],
  infos: [] as string[],
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:registry-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.hookRegistryMocks')].repoRoot`,
      }
    }
    if (url === 'mock:registry-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:registry-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookRegistryMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:registry-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookRegistryMocks')]
          export function getScriptLogger() {
            return {
              error: message => state.errors.push(message),
              info: message => state.infos.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:registry-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.hookRegistryMocks')]
          export function debugNs(namespaces, ...args) {
            state.debugCalls.push({ namespaces, args })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/hook-registry-is-current.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:registry-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:registry-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:registry-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:registry-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:registry-debug' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  capabilityGatedBullets,
  main,
  realVowenHooks,
  registryBullets,
  staleBullets,
} =
  await import('../../../../.vowen/scripts/check/hook-registry-is-current.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

function writeRegistry(content: string): void {
  const registryPath = path.join(
    tmpMainRepo,
    'docs',
    'vowen',
    'agents.md',
    'hook-registry.md',
  )
  mkdirSync(path.dirname(registryPath), { recursive: true })
  writeFileSync(registryPath, content, 'utf8')
}

function writeVowenHook(name: string, withIndex = true): void {
  const hookDir = path.join(tmpMainRepo, '.claude', 'hooks', 'vowen', name)
  mkdirSync(hookDir, { recursive: true })
  if (withIndex) {
    writeFileSync(path.join(hookDir, 'index.mts'), 'export {}\n', 'utf8')
  }
}

describe('hook-registry-is-current', () => {
  beforeEach(() => {
    rmSync(tmpMainRepo, { recursive: true, force: true })
    mkdirSync(tmpMainRepo, { recursive: true })
    mockState.debugCalls.length = 0
    mockState.errors.length = 0
    mockState.infos.length = 0
  })

  it('lists real vowen hook directories while skipping _shared, _dist, and files', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-real-hooks-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(realVowenHooks(path.join(dir, 'missing')), new Set())

    mkdirSync(path.join(dir, '_shared'))
    mkdirSync(path.join(dir, '_dist'))
    mkdirSync(path.join(dir, 'hook-a'))
    mkdirSync(path.join(dir, 'hook-b'))
    writeFileSync(path.join(dir, 'index.cjs'), '', 'utf8')

    assert.deepEqual(realVowenHooks(dir), new Set(['hook-a', 'hook-b']))
  })

  it('parses registry bullets, capability-gated bullets, and stale bullets', () => {
    const text = [
      '# Hook Registry',
      '- `_shared` — shared runtime',
      '- `real-hook` — always present',
      '- `rust-hook` — gated by `@capability rust`',
      '- `zeta-stale` — missing',
      '- `alpha-stale` — missing',
      '  - nested `not-a-top-level-bullet`',
    ].join('\n')

    const bullets = registryBullets(text)
    assert.deepEqual(bullets, [
      '_shared',
      'real-hook',
      'rust-hook',
      'zeta-stale',
      'alpha-stale',
    ])

    const gated = capabilityGatedBullets(text)
    assert.deepEqual(gated, new Set(['rust-hook']))

    const real = new Set(['real-hook'])
    assert.deepEqual(staleBullets(bullets, real, gated), [
      'alpha-stale',
      'zeta-stale',
    ])
    assert.deepEqual(staleBullets(['real-hook', 'rust-hook'], real), [
      'rust-hook',
    ])
  })

  it('runs main() across absent registry, bundle-only repo, stale bullets, and current registry', t => {
    const previousExitCode = process.exitCode
    t.after(() => {
      process.exitCode = previousExitCode
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    // 1. Missing hook-registry.md.
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.match(
      String(mockState.debugCalls[0]?.args[0]),
      /No hook-registry\.md to check\./,
    )

    // 2. Registry exists, but no vowen hook source (bundle-only member).
    mockState.debugCalls.length = 0
    writeRegistry('- `alpha-hook` — exists in vowen\n')
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.match(String(mockState.debugCalls[0]?.args[0]), /bundle-only/)

    // 3. Source exists, with undocumented hook and stale bullet -> info + error + exitCode 1.
    mockState.debugCalls.length = 0
    writeVowenHook('alpha-hook')
    writeVowenHook('undocumented-hook')
    writeRegistry(
      ['- `alpha-hook` — real', '- `ghost-hook` — stale'].join('\n'),
    )
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.infos.length, 1)
    assert.match(mockState.infos[0]!, /omits 1 vowen hook.*undocumented-hook/)
    assert.equal(mockState.errors.length, 1)
    assert.match(mockState.errors[0]!, /1 stale bullet\(s\)[\s\S]*ghost-hook/)

    // 4. Current registry via runMain callback -> clean exit + debugNs summary.
    mockState.infos.length = 0
    mockState.errors.length = 0
    writeRegistry(
      [
        '- `_shared` — shared dispatcher',
        '- `alpha-hook` — real',
        '- `undocumented-hook` — now documented',
        '- `rust-only-hook` — gated `@capability rust`',
      ].join('\n'),
    )
    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.infos, [])
    assert.deepEqual(mockState.errors, [])
    assert.equal(mockState.debugCalls.length, 1)
    assert.match(
      String(mockState.debugCalls[0]?.args[0]),
      /hook-registry\.md is current — all 4 bullets name real vowen hooks\./,
    )
  })
})
