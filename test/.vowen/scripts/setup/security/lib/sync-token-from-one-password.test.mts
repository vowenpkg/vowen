import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface SyncTokenMockState {
  calls: Array<{ args?: string[] | undefined }>
  source: string
}

const MOCK_KEY = Symbol.for('vowen.test.syncTokenMocks')
const mockState: SyncTokenMockState = {
  calls: [],
  source: 'one-password',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sync-token-setup') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.syncTokenMocks')]
          export async function setupVowenToken(options) {
            state.calls.push(options)
            return { source: state.source, token: 'tok-refreshed' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/sync-token-from-one-password.mts',
      ) &&
      specifier === '../../token.mts'
    ) {
      return { shortCircuit: true, url: 'mock:sync-token-setup' }
    }
    return nextResolve(specifier, context)
  },
})

const { main, SCRIPT_META } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/sync-token-from-one-password.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/setup/security/lib/sync-token-from-one-password.mts',
    import.meta.url,
  ),
)

test('SCRIPT_META describes sync-token-from-one-password', () => {
  assert.equal(
    SCRIPT_META.describe,
    'refreshes the Vowen API token from 1Password into Keychain',
  )
  assert.equal(SCRIPT_META.help, 'Usage: pnpm run credentials:sync-token')
  assert.equal(SCRIPT_META.json, 'result')
})

test('main calls setupVowenToken with --refresh and returns source data', async () => {
  mockState.calls.length = 0
  mockState.source = 'one-password'

  const result = await main()
  assert.deepEqual(mockState.calls, [{ args: ['--refresh'] }])
  assert.deepEqual(result, {
    data: { source: 'one-password' },
    exitCode: 0,
  })
})

test('CLI entrypoint executes main via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sync-token-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const tokenMock = path.join(dir, 'token-mock.mts')
  const preload = path.join(dir, 'preload.mts')

  writeFileSync(
    tokenMock,
    `export async function setupVowenToken(options) {
  return { source: 'one-password', args: options.args }
}\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/security/lib/sync-token-from-one-password.mts') &&
      specifier === '../../token.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(tokenMock).href)} }
    }
    return nextResolve(specifier, context)
  },
})\n`,
  )

  const result = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, '--json'],
    { encoding: 'utf8' },
  )

  assert.equal(result.status, 0, result.stderr)
  const parsed = JSON.parse(result.stdout.trim()) as {
    data: { source: string }
    exitCode: number
  }
  assert.equal(parsed.exitCode, 0)
  assert.deepEqual(parsed.data, { source: 'one-password' })
})
