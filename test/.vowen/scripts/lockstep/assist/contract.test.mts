import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface ContractMockState {
  odaiApi: Record<string, unknown>
  resolveOdaiBin: () => string | undefined
}

const MOCK_KEY = Symbol.for('vowen.lockstep.assist.contract.test.mocks')
const mockState: ContractMockState = {
  odaiApi: {},
  resolveOdaiBin: () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const CONTRACT_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/lockstep/assist/contract.mts',
      import.meta.url,
    ),
  ),
).href
const ODAI_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../../.vowen/scripts/ai/odai.mts', import.meta.url),
  ),
).href
const MOCK_ODAI_HELPER_URL = 'mock:lockstep-contract-odai-helper'
const MOCK_ODAI_NODE_URL = 'mock:lockstep-contract-odai-node'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CONTRACT_URL) {
      if (specifier === '@vowen/odai/node') {
        return { shortCircuit: true, url: MOCK_ODAI_NODE_URL }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === ODAI_URL) {
        return { shortCircuit: true, url: MOCK_ODAI_HELPER_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_ODAI_HELPER_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.contract.test.mocks')]
          export function resolveOdaiBin() {
            return state.resolveOdaiBin()
          }
        `,
      }
    }
    if (url === MOCK_ODAI_NODE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.lockstep.assist.contract.test.mocks')]
          export function parseLockstepInput(...args) {
            return state.odaiApi.parseLockstepInput?.(...args)
          }
          export const validateLockstepAnalysis = (...args) =>
            state.odaiApi.validateLockstepAnalysis?.(...args)
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { loadContract } =
  await import('../../../../../.vowen/scripts/lockstep/assist/contract.mts')

test.after(() => {
  hooks.deregister()
})

test('loadContract resolves @vowen/odai/node via bin realpath when resolveOdaiBin returns a path', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lockstep-contract-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const binDir = path.join(dir, 'bin')
  const pkgDir = path.join(dir, 'node_modules', '@vowen', 'odai')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(pkgDir, { recursive: true })

  const binPath = path.join(binDir, 'odai')
  writeFileSync(binPath, '#!/usr/bin/env node\n', 'utf8')
  writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({
      name: '@vowen/odai',
      type: 'module',
      exports: { './node': './node.mjs' },
    }),
    'utf8',
  )
  writeFileSync(
    path.join(pkgDir, 'node.mjs'),
    `
      export function parseLockstepInput(input) { return input }
      export function validateLockstepAnalysis(_input, output) { return output }
    `,
    'utf8',
  )

  mockState.resolveOdaiBin = () => binPath
  const contract = await loadContract()
  assert.equal(typeof contract.parseLockstepInput, 'function')
  assert.equal(typeof contract.validateLockstepAnalysis, 'function')
  assert.deepEqual(contract.parseLockstepInput({ ok: true } as never), {
    ok: true,
  })
})

test('loadContract falls back to bare specifier when resolveOdaiBin is undefined and validates exports', async t => {
  mockState.resolveOdaiBin = () => undefined
  mockState.odaiApi = {
    parseLockstepInput: (x: unknown) => x,
    validateLockstepAnalysis: (_i: unknown, o: unknown) => o,
  }
  const contract = await loadContract()
  assert.equal(typeof contract.parseLockstepInput, 'function')
  assert.equal(typeof contract.validateLockstepAnalysis, 'function')

  const dir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-lockstep-contract-bad-'),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const binDir = path.join(dir, 'bin')
  const pkgDir = path.join(dir, 'node_modules', '@vowen', 'odai')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(pkgDir, { recursive: true })

  const binPath = path.join(binDir, 'odai')
  writeFileSync(binPath, '', 'utf8')
  writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({
      name: '@vowen/odai',
      type: 'module',
      exports: {
        './node': './bad-parse.mjs',
        './missing-val': './bad-val.mjs',
      },
    }),
    'utf8',
  )
  writeFileSync(
    path.join(pkgDir, 'bad-parse.mjs'),
    `export const parseLockstepInput = 'nope'\nexport function validateLockstepAnalysis() {}`,
    'utf8',
  )
  mockState.resolveOdaiBin = () => binPath
  await assert.rejects(
    loadContract(),
    /Install an odai version exposing the lockstep validators/,
  )

  writeFileSync(
    path.join(pkgDir, 'bad-parse.mjs'),
    `export function parseLockstepInput() {}\nexport const validateLockstepAnalysis = 42`,
    'utf8',
  )
  const dir2 = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-lockstep-contract-bad2-'),
  )
  t.after(() => rmSync(dir2, { recursive: true, force: true }))
  const bin2 = path.join(dir2, 'bin', 'odai')
  const pkg2 = path.join(dir2, 'node_modules', '@vowen', 'odai')
  mkdirSync(path.dirname(bin2), { recursive: true })
  mkdirSync(pkg2, { recursive: true })
  writeFileSync(bin2, '', 'utf8')
  writeFileSync(
    path.join(pkg2, 'package.json'),
    JSON.stringify({
      name: '@vowen/odai',
      type: 'module',
      exports: { './node': './node.mjs' },
    }),
    'utf8',
  )
  writeFileSync(
    path.join(pkg2, 'node.mjs'),
    `export function parseLockstepInput() {}\nexport const validateLockstepAnalysis = null`,
    'utf8',
  )
  mockState.resolveOdaiBin = () => bin2
  await assert.rejects(
    loadContract(),
    /Install an odai version exposing the lockstep validators/,
  )
})
