import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/fff.mts', import.meta.url),
)

const MOCK_KEY = Symbol.for('vowen.test.fffMocks')
const mockState: {
  binaryResult: string | undefined
  platforms: string[]
} = {
  binaryResult: '/tmp/rack/fff/1.0.0/fff-mcp',
  platforms: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fff-common') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function detectPlatform() {
            return 'darwin-arm64'
          }
        `,
      }
    }
    if (url === 'mock:fff-install') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fffMocks')]
          export function installFff(platform) {
            state.platforms.push(platform)
            return state.binaryResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/fff.mts')) {
      if (specifier === './lib/bootstrap-common.mjs') {
        return { shortCircuit: true, url: 'mock:fff-common' }
      }
      if (specifier === './lib/install-fff.mjs') {
        return { shortCircuit: true, url: 'mock:fff-install' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { setupFff } = await import('../../../../.vowen/scripts/setup/fff.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

describe('fff.mts', () => {
  it('returns exitCode 0 when installFff returns a binary path and 1 when undefined', () => {
    mockState.platforms.length = 0
    mockState.binaryResult = '/tmp/rack/fff/1.2.3/fff-mcp'
    const okRes = setupFff()
    assert.deepEqual(okRes, {
      __proto__: null,
      exitCode: 0,
      data: { binary: '/tmp/rack/fff/1.2.3/fff-mcp' },
    })
    assert.deepEqual(mockState.platforms, ['darwin-arm64'])

    mockState.binaryResult = undefined
    const failRes = setupFff()
    assert.deepEqual(failRes, {
      __proto__: null,
      exitCode: 1,
      data: { binary: undefined },
    })
  })

  it('executes CLI entrypoint for --describe, ok exit 0, and missing binary exit 1', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /FFF search server/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fff-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const commonMock = path.join(dir, 'mock-common.mjs')
    const installMock = path.join(dir, 'mock-install.mjs')
    const preload = path.join(dir, 'preload.mjs')

    writeFileSync(
      commonMock,
      `export function detectPlatform() { return 'linux-x64' }\n`,
    )
    writeFileSync(
      installMock,
      `export function installFff(platform) {
  return process.env.MOCK_FFF_OK === '1' ? '/tmp/rack/' + platform + '/fff-mcp' : undefined
}\n`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/setup/fff.mts')) {
      if (specifier === './lib/bootstrap-common.mjs') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(commonMock).href)} }
      }
      if (specifier === './lib/install-fff.mjs') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(installMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const okRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--json'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_FFF_OK: '1' },
      },
    )
    assert.equal(okRun.status, 0, okRun.stderr)
    const okJson = JSON.parse(okRun.stdout.trim())
    assert.deepEqual(okJson, {
      ok: true,
      exitCode: 0,
      data: { binary: '/tmp/rack/linux-x64/fff-mcp' },
    })

    const failRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--json'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_FFF_OK: '0' },
      },
    )
    assert.equal(failRun.status, 1)
    const failJson = JSON.parse(failRun.stdout.trim())
    assert.deepEqual(failJson, {
      ok: false,
      exitCode: 1,
      data: {},
    })
  })
})
