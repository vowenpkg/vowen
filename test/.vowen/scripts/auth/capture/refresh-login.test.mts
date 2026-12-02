import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { SCRIPT_META } from '../../../../../.vowen/scripts/auth/capture/refresh-login.mts'

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const REFRESH_LOGIN_PATH = path.join(
  SCRIPTS_DIR,
  'auth/capture/refresh-login.mts',
)
const TARGET_URL = pathToFileURL(REFRESH_LOGIN_PATH).href
const KEYRING_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'auth/capture/gh-keyring.mts'),
).href

test('SCRIPT_META describes refresh-login script', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /native gh login/u)
  assert.match(SCRIPT_META.help, /refresh-login\.mts/u)
})

test('CLI entrypoint executes main under isMainModule for stored and failed outcomes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-refresh-login-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const preloadPath = path.join(dir, 'preload.mjs')
  const mockUrl = 'vowen-mock:///refresh-login-cli/gh-keyring.mjs'

  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
const targetUrl = ${JSON.stringify(TARGET_URL)}
const keyringUrl = ${JSON.stringify(KEYRING_URL)}
const mockUrl = ${JSON.stringify(mockUrl)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === keyringUrl) {
        return { shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === mockUrl) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export async function captureFromGh() {
            return process.env.MOCK_STORED === '1'
              ? { stored: true, length: 24 }
              : { stored: false, reason: 'cancelled', stage: 'attention' }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const okRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, REFRESH_LOGIN_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STORED: '1' },
      timeout: 15_000,
    },
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.deepEqual(JSON.parse(okRun.stdout), { length: 24, stored: true })

  const failRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, REFRESH_LOGIN_PATH],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, MOCK_STORED: '0' },
      timeout: 15_000,
    },
  )
  assert.equal(failRun.status, 1, failRun.stderr)
  assert.deepEqual(JSON.parse(failRun.stdout), {
    reason: 'cancelled',
    stage: 'attention',
    stored: false,
  })
})
