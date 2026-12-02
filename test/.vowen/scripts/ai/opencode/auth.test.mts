import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  opencodeApiKeyProviders,
  opencodeAuthPath,
  opencodeDataDir,
  readOpencodeApiKey,
  readOpencodeAuth,
} from '../../../../../.vowen/scripts/ai/opencode/auth.mts'
import { sharedLocalSharePath } from '../../../../../.vowen/scripts/paths/util.mts'

describe('opencode-auth', () => {
  it('resolves data dir and auth path from XDG_DATA_HOME, homeDir, or process defaults', t => {
    assert.equal(
      opencodeDataDir({ env: { XDG_DATA_HOME: '/xdg/data' } }),
      path.join('/xdg/data', 'opencode'),
    )
    assert.equal(
      opencodeAuthPath({ env: { XDG_DATA_HOME: '/xdg/data' } }),
      path.join('/xdg/data', 'opencode', 'auth.json'),
    )

    assert.equal(
      opencodeDataDir({ env: {}, homeDir: '/tmp/custom-home' }),
      path.join(sharedLocalSharePath('/tmp/custom-home'), 'opencode'),
    )
    assert.equal(
      opencodeDataDir({
        env: { XDG_DATA_HOME: '' },
        homeDir: '/tmp/custom-home',
      }),
      path.join(sharedLocalSharePath('/tmp/custom-home'), 'opencode'),
    )

    const hadPrev = Object.hasOwn(process.env, 'XDG_DATA_HOME')
    const prevValue = process.env['XDG_DATA_HOME']
    t.after(() => {
      if (hadPrev) {
        process.env['XDG_DATA_HOME'] = prevValue
      } else {
        delete process.env['XDG_DATA_HOME']
      }
    })
    delete process.env['XDG_DATA_HOME']
    assert.equal(
      opencodeDataDir(),
      path.join(sharedLocalSharePath(os.homedir()), 'opencode'),
    )
  })

  it('returns an empty map for missing, malformed, or non-object auth files', t => {
    const dir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-opencode-auth-empty-'),
    )
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const missingPath = path.join(dir, 'missing.json')
    assert.equal(readOpencodeAuth({ authPath: missingPath }).size, 0)

    const malformedPath = path.join(dir, 'malformed.json')
    writeFileSync(malformedPath, '{bad json')
    assert.equal(readOpencodeAuth({ authPath: malformedPath }).size, 0)

    const arrayPath = path.join(dir, 'array.json')
    writeFileSync(arrayPath, JSON.stringify(['a', 'b']))
    assert.equal(readOpencodeAuth({ authPath: arrayPath }).size, 0)

    const nullPath = path.join(dir, 'null.json')
    writeFileSync(nullPath, 'null')
    assert.equal(readOpencodeAuth({ authPath: nullPath }).size, 0)
  })

  it('filters invalid entries, reads api keys, and lists sorted providers', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-auth-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const authPath = path.join(dir, 'auth.json')
    writeFileSync(
      authPath,
      JSON.stringify({
        zeta: { type: 'api', key: 'key-zeta' },
        alpha: { type: 'api', key: 'key-alpha' },
        oauthOnly: { type: 'oauth', token: 'tok-123' },
        missingType: { key: 'key-no-type' },
        missingKey: { type: 'api' },
        nonStringKey: { type: 'api', key: 999 },
        blankKey: { type: 'api', key: '   ' },
        notAnObject: 'string-entry',
      }),
    )

    const entries = readOpencodeAuth({ authPath })
    assert.equal(entries.size, 2)
    assert.deepEqual(entries.get('zeta'), { type: 'api', key: 'key-zeta' })
    assert.deepEqual(entries.get('alpha'), { type: 'api', key: 'key-alpha' })

    assert.equal(readOpencodeApiKey('zeta', { authPath }), 'key-zeta')
    assert.equal(readOpencodeApiKey('oauthOnly', { authPath }), undefined)
    assert.equal(readOpencodeApiKey('unknown', { authPath }), undefined)

    assert.deepEqual(opencodeApiKeyProviders({ authPath }), ['alpha', 'zeta'])

    const xdgDir = path.join(dir, 'xdg')
    const defaultAuthDir = path.join(xdgDir, 'opencode')
    mkdirSync(defaultAuthDir, { recursive: true })
    writeFileSync(
      path.join(defaultAuthDir, 'auth.json'),
      JSON.stringify({ anthropic: { type: 'api', key: 'sk-ant-from-xdg' } }),
    )

    const hadPrev = Object.hasOwn(process.env, 'XDG_DATA_HOME')
    const prevValue = process.env['XDG_DATA_HOME']
    t.after(() => {
      if (hadPrev) {
        process.env['XDG_DATA_HOME'] = prevValue
      } else {
        delete process.env['XDG_DATA_HOME']
      }
    })
    process.env['XDG_DATA_HOME'] = xdgDir
    assert.equal(readOpencodeApiKey('anthropic'), 'sk-ant-from-xdg')
    assert.deepEqual(opencodeApiKeyProviders(), ['anthropic'])
  })
})
