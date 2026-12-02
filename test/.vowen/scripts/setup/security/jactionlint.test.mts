import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface JactionlintCliMockState {
  isMain: boolean
  runMainCalls: Array<{ fn: () => Promise<number>; meta: unknown }>
  setupResult: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.setupJactionlintCliMocks')
const mockState: JactionlintCliMockState = {
  isMain: false,
  runMainCalls: [],
  setupResult: true,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const cliPath = path.resolve(
  process.cwd(),
  '.vowen/scripts/setup/security/jactionlint.mts',
)
const cliUrl = pathToFileURL(cliPath).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:jactionlint-impl') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupJactionlintCliMocks')]
          export async function runSetupJactionlint() {
            return state.setupResult
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupJactionlintCliMocks')]
          export function isMainModule() {
            return state.isMain
          }
        `,
      }
    }
    if (url === 'mock:jactionlint-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupJactionlintCliMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(cliUrl)) {
      if (specifier === './lib/jactionlint.mts') {
        return { shortCircuit: true, url: 'mock:jactionlint-impl' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:jactionlint-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:jactionlint-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

describe('setup/security/jactionlint.mts CLI', () => {
  it('returns 0 when runSetupJactionlint succeeds and 1 when it fails, and invokes runMain when main', async () => {
    mockState.isMain = true
    mockState.runMainCalls = []
    const mod = await import(cliUrl)

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(
      (mockState.runMainCalls[0]?.meta as { help?: string })?.help,
      'Usage: pnpm run setup:jactionlint',
    )

    mockState.setupResult = true
    assert.equal(await mod.main(), 0)

    mockState.setupResult = false
    assert.equal(await mod.main(), 1)
    hooks.deregister()

    const importOnly = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `await import(${JSON.stringify(cliUrl)})`],
      { encoding: 'utf8' },
    )
    assert.equal(importOnly.status, 0, importOnly.stderr)
    assert.equal(importOnly.stdout, '')
  })

  it('handles --describe, --help, and child-process execution cleanly', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-jactionlint-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const describeRun = spawnSync(
      process.execPath,
      [cliPath, '--describe', '--json'],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(describeRun.status, 0, describeRun.stderr)
    const manifest = JSON.parse(describeRun.stdout) as {
      description: string
      name: string
    }
    assert.equal(manifest.name, 'jactionlint.mts')
    assert.match(manifest.description, /jactionlint/)

    const helpRun = spawnSync(process.execPath, [cliPath, '--help'], {
      cwd: dir,
      encoding: 'utf8',
    })
    assert.equal(helpRun.status, 0, helpRun.stderr)
    assert.match(helpRun.stdout, /Usage: pnpm run setup:jactionlint/)

    const implMockPath = path.join(dir, 'impl-mock.mjs')
    const preloadPath = path.join(dir, 'preload.mjs')
    writeFileSync(
      implMockPath,
      `export async function runSetupJactionlint() {
  return process.env.JACTIONLINT_OK === '1'
}
`,
      'utf8',
    )
    writeFileSync(
      preloadPath,
      `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(cliUrl)}
const implMockUrl = ${JSON.stringify(pathToFileURL(implMockPath).href)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl && specifier === './lib/jactionlint.mts') {
      return { shortCircuit: true, url: implMockUrl }
    }
    return nextResolve(specifier, context)
  },
})
`,
      'utf8',
    )

    const okRun = spawnSync(
      process.execPath,
      ['--import', preloadPath, cliPath],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, JACTIONLINT_OK: '1' },
      },
    )
    assert.equal(okRun.status, 0, okRun.stderr)

    const failRun = spawnSync(
      process.execPath,
      ['--import', preloadPath, cliPath],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, JACTIONLINT_OK: '0' },
      },
    )
    assert.equal(failRun.status, 1, failRun.stderr)
  })
})
