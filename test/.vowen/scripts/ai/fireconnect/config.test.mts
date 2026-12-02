import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

const MOCK_KEY = Symbol.for('vowen.fireconnect-config.test.home')
const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/fireconnect/config.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_QUERY = '?fireconnect-config-mock=1'

const defaultHome = mkdtempSync(
  path.join(os.tmpdir(), 'fireconnect-config-default-'),
)
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = defaultHome

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PATHS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const FIRECONNECT_HOME = globalThis[Symbol.for('vowen.fireconnect-config.test.home')]`,
      }
    }
    return nextLoad(url, context)
  },
})

const { fireconnectConfigPath, readFireconnectAccountId } =
  await import('../../../../../.vowen/scripts/ai/fireconnect/config.mts')

describe('fireconnect-config', () => {
  after(() => {
    rmSync(defaultHome, { recursive: true, force: true })
  })

  it('builds the config path from explicit and default FIRECONNECT_HOME', () => {
    assert.equal(fireconnectConfigPath(), path.join(defaultHome, 'config.json'))
    assert.equal(
      fireconnectConfigPath('/tmp/custom-fireconnect'),
      path.join('/tmp/custom-fireconnect', 'config.json'),
    )
  })

  it('reads ssoAccountId from the default config path when no target is passed', () => {
    writeFileSync(
      path.join(defaultHome, 'config.json'),
      JSON.stringify({ ssoAccountId: 'acct-default', apiKey: 'secret' }),
      'utf8',
    )
    assert.equal(readFireconnectAccountId(), 'acct-default')
  })

  it('reads ssoAccountId and handles absent, malformed, or non-string payloads', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fireconnect-config-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const target = fireconnectConfigPath(dir)
    assert.equal(readFireconnectAccountId(target), undefined)

    writeFileSync(target, '{not-json', 'utf8')
    assert.equal(readFireconnectAccountId(target), undefined)

    writeFileSync(target, 'null', 'utf8')
    assert.equal(readFireconnectAccountId(target), undefined)

    writeFileSync(target, '"string-root"', 'utf8')
    assert.equal(readFireconnectAccountId(target), undefined)

    writeFileSync(target, JSON.stringify({ ssoAccountId: 42 }), 'utf8')
    assert.equal(readFireconnectAccountId(target), undefined)

    writeFileSync(target, JSON.stringify({ ssoAccountId: '' }), 'utf8')
    assert.equal(readFireconnectAccountId(target), undefined)

    writeFileSync(
      target,
      JSON.stringify({ ssoAccountId: 'acct-123', apiKey: 'ignored-secret' }),
      'utf8',
    )
    assert.equal(readFireconnectAccountId(target), 'acct-123')
  })
})
