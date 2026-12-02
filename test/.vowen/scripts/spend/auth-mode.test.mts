import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  authModeOfCodexAuth,
  authModeOfOpencodeAuth,
  CODEX_AUTH_PATH,
  fingerprintCredential,
  OPENCODE_AUTH_PATH,
  readCodexAuthMode,
  readOpencodeAuthModes,
} from '../../../../.vowen/scripts/spend/auth-mode.mts'

const AUTH_MODE_URL = pathToFileURL(
  path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../../../../.vowen/scripts/spend/auth-mode.mts',
  ),
).href

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-auth-mode-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('default auth paths resolve under HOME and handle unset HOME', () => {
  assert.ok(CODEX_AUTH_PATH.endsWith(path.join('.codex', 'auth.json')))
  assert.ok(
    OPENCODE_AUTH_PATH.endsWith(
      path.join('.local', 'share', 'opencode', 'auth.json'),
    ),
  )
})

test('default authPath options read from HOME in isolated subprocess', t => {
  const dir = makeTempDir(t)
  mkdirSync(path.join(dir, '.codex'), { recursive: true })
  mkdirSync(path.join(dir, '.local', 'share', 'opencode'), { recursive: true })
  writeFileSync(
    path.join(dir, '.codex', 'auth.json'),
    JSON.stringify({ auth_mode: 'chatgpt' }),
  )
  writeFileSync(
    path.join(dir, '.local', 'share', 'opencode', 'auth.json'),
    JSON.stringify({ anthropic: { type: 'oauth' } }),
  )

  const withHome = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        import assert from 'node:assert/strict'
        import path from 'node:path'
        import {
          CODEX_AUTH_PATH,
          OPENCODE_AUTH_PATH,
          readCodexAuthMode,
          readOpencodeAuthModes,
        } from ${JSON.stringify(AUTH_MODE_URL)}
        assert.equal(CODEX_AUTH_PATH, path.join(${JSON.stringify(dir)}, '.codex', 'auth.json'))
        assert.equal(OPENCODE_AUTH_PATH, path.join(${JSON.stringify(dir)}, '.local', 'share', 'opencode', 'auth.json'))
        assert.equal(await readCodexAuthMode(), 'subscription')
        assert.deepEqual(await readOpencodeAuthModes(), new Map([['anthropic', 'subscription']]))
      `,
    ],
    { encoding: 'utf8', env: { ...process.env, HOME: dir } },
  )
  assert.equal(withHome.status, 0, withHome.stderr)

  const envWithoutHome = { ...process.env }
  delete envWithoutHome.HOME
  const withoutHome = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        import assert from 'node:assert/strict'
        import path from 'node:path'
        import {
          CODEX_AUTH_PATH,
          OPENCODE_AUTH_PATH,
        } from ${JSON.stringify(AUTH_MODE_URL)}
        assert.equal(CODEX_AUTH_PATH, path.join('.codex', 'auth.json'))
        assert.equal(OPENCODE_AUTH_PATH, path.join('.local', 'share', 'opencode', 'auth.json'))
      `,
    ],
    { encoding: 'utf8', env: envWithoutHome },
  )
  assert.equal(withoutHome.status, 0, withoutHome.stderr)
})

test('fingerprintCredential produces stable 12-char sha256 hex prefix', () => {
  const fpA1 = fingerprintCredential('sk-test-key-alpha')
  const fpA2 = fingerprintCredential('sk-test-key-alpha')
  const fpB = fingerprintCredential('sk-test-key-beta')
  const fpEmpty = fingerprintCredential('')

  assert.equal(fpA1, fpA2)
  assert.notEqual(fpA1, fpB)
  assert.match(fpA1, /^[0-9a-f]{12}$/)
  assert.match(fpEmpty, /^[0-9a-f]{12}$/)
})

test('authModeOfCodexAuth classifies auth_mode, OPENAI_API_KEY, tokens, and unknown', () => {
  assert.equal(authModeOfCodexAuth({ auth_mode: 'chatgpt' }), 'subscription')
  assert.equal(authModeOfCodexAuth({ auth_mode: 'apikey' }), 'api-key')
  assert.equal(
    authModeOfCodexAuth({ auth_mode: 'chatgpt', OPENAI_API_KEY: 'sk-123' }),
    'subscription',
  )
  assert.equal(
    authModeOfCodexAuth({ OPENAI_API_KEY: 'sk-123', tokens: { access: 'x' } }),
    'api-key',
  )
  assert.equal(
    authModeOfCodexAuth({ OPENAI_API_KEY: '', tokens: { access: 'x' } }),
    'subscription',
  )
  assert.equal(
    authModeOfCodexAuth({ OPENAI_API_KEY: 123, tokens: {} }),
    'subscription',
  )
  assert.equal(authModeOfCodexAuth({ tokens: null }), 'unknown')
  assert.equal(authModeOfCodexAuth({ auth_mode: 'other' }), 'unknown')
  assert.equal(authModeOfCodexAuth({}), 'unknown')
})

test('authModeOfOpencodeAuth classifies type api, oauth, and unknown', () => {
  assert.equal(authModeOfOpencodeAuth({ type: 'api' }), 'api-key')
  assert.equal(authModeOfOpencodeAuth({ type: 'oauth' }), 'subscription')
  assert.equal(authModeOfOpencodeAuth({ type: 'wellknown' }), 'unknown')
  assert.equal(authModeOfOpencodeAuth({}), 'unknown')
})

test('readOpencodeAuthModes reads provider modes and handles missing/malformed files', async t => {
  const dir = makeTempDir(t)

  const missing = await readOpencodeAuthModes({
    authPath: path.join(dir, 'missing.json'),
  })
  assert.equal(missing.size, 0)

  const badJsonPath = path.join(dir, 'bad.json')
  writeFileSync(badJsonPath, '{not-json')
  assert.equal((await readOpencodeAuthModes({ authPath: badJsonPath })).size, 0)

  const nullJsonPath = path.join(dir, 'null.json')
  writeFileSync(nullJsonPath, 'null')
  assert.equal(
    (await readOpencodeAuthModes({ authPath: nullJsonPath })).size,
    0,
  )

  const primitiveJsonPath = path.join(dir, 'primitive.json')
  writeFileSync(primitiveJsonPath, '"hello"')
  assert.equal(
    (await readOpencodeAuthModes({ authPath: primitiveJsonPath })).size,
    0,
  )

  const validPath = path.join(dir, 'opencode-auth.json')
  writeFileSync(
    validPath,
    JSON.stringify({
      anthropic: { type: 'oauth' },
      openai: { type: 'api' },
      custom: { type: 'token' },
      nullEntry: null,
      primitiveEntry: 'ignored',
    }),
  )
  const modes = await readOpencodeAuthModes({ authPath: validPath })
  assert.deepEqual(
    modes,
    new Map([
      ['anthropic', 'subscription'],
      ['openai', 'api-key'],
      ['custom', 'unknown'],
      ['nullEntry', 'unknown'],
      ['primitiveEntry', 'unknown'],
    ]),
  )
})

test('readCodexAuthMode reads codex auth.json and returns unknown on failure', async t => {
  const dir = makeTempDir(t)

  assert.equal(
    await readCodexAuthMode({ authPath: path.join(dir, 'missing.json') }),
    'unknown',
  )

  const badJsonPath = path.join(dir, 'bad.json')
  writeFileSync(badJsonPath, 'not json')
  assert.equal(await readCodexAuthMode({ authPath: badJsonPath }), 'unknown')

  const nullJsonPath = path.join(dir, 'null.json')
  writeFileSync(nullJsonPath, 'null')
  assert.equal(await readCodexAuthMode({ authPath: nullJsonPath }), 'unknown')

  const apiKeyPath = path.join(dir, 'apikey.json')
  writeFileSync(apiKeyPath, JSON.stringify({ OPENAI_API_KEY: 'sk-abc' }))
  assert.equal(await readCodexAuthMode({ authPath: apiKeyPath }), 'api-key')

  const subPath = path.join(dir, 'sub.json')
  writeFileSync(subPath, JSON.stringify({ auth_mode: 'chatgpt' }))
  assert.equal(await readCodexAuthMode({ authPath: subPath }), 'subscription')
})
