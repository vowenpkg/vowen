import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { FALLOW_CHECK_SCRIPTS } from '../../../../.vowen/scripts/analysis/constants.mts'

interface MockState {
  runMainCalls: Array<{
    fn: () => { exitCode: number; data: { findings: string[] } }
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.fallowConfigValidMocks')
const mockState: MockState = {
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fcv-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:fcv-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fallowConfigValidMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:fcv-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fallowConfigValidMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/fallow-config-is-valid.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fcv-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fcv-run-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fcv-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { checkFallowConfiguration, fallowConfigurationFindings } =
  await import('../../../../.vowen/scripts/check/fallow-config-is-valid.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('fallow-configuration-is-valid', () => {
  it('registers entrypoint via runMain when main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.fn, checkFallowConfiguration)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  })

  it('returns no findings when manifest and config satisfy requirements', () => {
    const findings = fallowConfigurationFindings(
      {
        devDependencies: { fallow: '^1.0.0' },
        scripts: { ...FALLOW_CHECK_SCRIPTS },
      },
      { includeEntryExports: false, publicPackages: ['@vowen/core'] },
    )
    assert.deepEqual(findings, [])
  })

  it('reports missing scripts, missing fallow devDependency, and unsafe entry-export config', () => {
    const emptyManifestFindings = fallowConfigurationFindings(
      {},
      { includeEntryExports: true, publicPackages: [] },
    )
    assert.deepEqual(emptyManifestFindings, [
      'check:deadcode must use the canonical Fallow analysis runner',
      'check:duplication must use the canonical Fallow analysis runner',
      'fallow must be a declared development dependency',
      'Fallow must preserve externally consumed package entry exports',
    ])

    const wildcardFindings = fallowConfigurationFindings(
      {
        devDependencies: { fallow: '^1.0.0' },
        scripts: {
          ...FALLOW_CHECK_SCRIPTS,
          'check:duplication': 'custom-dupes',
        },
      },
      { includeEntryExports: false, publicPackages: ['*'] },
    )
    assert.deepEqual(wildcardFindings, [
      'check:duplication must use the canonical Fallow analysis runner',
      'Fallow must preserve externally consumed package entry exports',
    ])
  })

  it('checkFallowConfiguration reads package.json from REPO_ROOT and computes exitCode', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fallow-cfg-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        devDependencies: { fallow: '^1.0.0' },
        scripts: { ...FALLOW_CHECK_SCRIPTS },
      }),
      'utf8',
    )

    mockState.setRepoRoot(dir)
    const valid = mockState.runMainCalls[0]!.fn()
    assert.equal(Object.getPrototypeOf(valid), null)
    assert.equal(valid.exitCode, 0)
    assert.deepEqual(valid.data.findings, [])

    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ scripts: {} }),
      'utf8',
    )
    const invalid = checkFallowConfiguration()
    assert.equal(invalid.exitCode, 1)
    assert.equal(invalid.data.findings.length, 3)
  })
})
