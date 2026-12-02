import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { SCRIPT_META } from '../../../../../.vowen/scripts/auth/gh/metadata.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/auth/gh/metadata.mts',
    import.meta.url,
  ),
)

test('SCRIPT_META exposes metadata-only result manifest', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /\{ source, length \}/)
  assert.match(SCRIPT_META.help, /Never the token/)
})

test('CLI entrypoint prints source and token length without leaking token', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gh-metadata-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const tokenLibMockPath = path.join(dir, 'token-library.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')
  const secretToken = 'ghp_never_print_this_secret_token_99'

  writeFileSync(
    tokenLibMockPath,
    `import process from 'node:process'
export async function resolveGhToken() {
  if (process.env.MOCK_TOKEN_PRESENT === '1') {
    return { source: 'keychain', token: ${JSON.stringify(secretToken)} }
  }
  return undefined
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/auth/gh/metadata.mts')) {
      if (specifier === './token-library.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(tokenLibMockPath).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /gh-token slot metadata/)

  const presentResult = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_TOKEN_PRESENT: '1' },
    },
  )
  assert.equal(presentResult.status, 0, presentResult.stderr)
  assert.equal(presentResult.stdout.includes(secretToken), false)
  assert.deepEqual(JSON.parse(presentResult.stdout.trim()), {
    source: 'keychain',
    length: secretToken.length,
  })

  const missingResult = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_TOKEN_PRESENT: '0' },
    },
  )
  assert.equal(missingResult.status, 0, missingResult.stderr)
  assert.deepEqual(JSON.parse(missingResult.stdout.trim()), {
    length: 0,
  })
})
