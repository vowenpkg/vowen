import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  OPENCODE_GO_PROVIDER,
  OPENCODE_ZEN_PROVIDER,
  openCodeAuthPath,
  readOpenCodeApiKey,
} from '../../../../../.vowen/scripts/ai/opencode/auth-store.mts'
import { sharedLocalSharePath } from '../../../../../.vowen/scripts/paths/util.mts'

describe('opencode-auth-store', () => {
  it('exports the expected provider constants', () => {
    assert.equal(OPENCODE_ZEN_PROVIDER, 'opencode')
    assert.equal(OPENCODE_GO_PROVIDER, 'opencode-go')
  })

  it('resolves auth path from XDG_DATA_HOME or falls back to home share dir', t => {
    assert.equal(
      openCodeAuthPath({ XDG_DATA_HOME: '/custom/xdg' }),
      path.join('/custom/xdg', 'opencode', 'auth.json'),
    )

    const expectedDefault = path.join(
      sharedLocalSharePath(os.homedir()),
      'opencode',
      'auth.json',
    )
    assert.equal(openCodeAuthPath({ XDG_DATA_HOME: '' }), expectedDefault)
    assert.equal(openCodeAuthPath({}), expectedDefault)

    const hadPrev = Object.hasOwn(process.env, 'XDG_DATA_HOME')
    const prevValue = process.env['XDG_DATA_HOME']
    t.after(() => {
      if (hadPrev) {
        process.env['XDG_DATA_HOME'] = prevValue
      } else {
        delete process.env['XDG_DATA_HOME']
      }
    })
    process.env['XDG_DATA_HOME'] = '/env/xdg'
    assert.equal(
      openCodeAuthPath(),
      path.join('/env/xdg', 'opencode', 'auth.json'),
    )
  })

  it('reads only valid api keys and returns undefined for missing, malformed, or oauth entries', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-opencode-store-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const env = { XDG_DATA_HOME: dir }
    assert.equal(readOpenCodeApiKey(OPENCODE_ZEN_PROVIDER, env), undefined)

    const storeDir = path.join(dir, 'opencode')
    const authFile = path.join(storeDir, 'auth.json')
    mkdirSync(storeDir, { recursive: true })

    writeFileSync(authFile, '{not valid json')
    assert.equal(readOpenCodeApiKey(OPENCODE_ZEN_PROVIDER, env), undefined)

    writeFileSync(authFile, JSON.stringify(['not', 'an', 'object']))
    assert.equal(readOpenCodeApiKey(OPENCODE_ZEN_PROVIDER, env), undefined)

    writeFileSync(
      authFile,
      JSON.stringify({
        [OPENCODE_ZEN_PROVIDER]: { type: 'api', key: 'zen-secret-123' },
        [OPENCODE_GO_PROVIDER]: { type: 'oauth', access: 'expiring-token' },
        emptyKey: { type: 'api', key: '' },
        numericKey: { type: 'api', key: 42 },
        badEntry: 'not-an-object',
      }),
    )

    assert.equal(
      readOpenCodeApiKey(OPENCODE_ZEN_PROVIDER, env),
      'zen-secret-123',
    )
    assert.equal(readOpenCodeApiKey(OPENCODE_GO_PROVIDER, env), undefined)
    assert.equal(readOpenCodeApiKey('missing', env), undefined)
    assert.equal(readOpenCodeApiKey('emptyKey', env), undefined)
    assert.equal(readOpenCodeApiKey('numericKey', env), undefined)
    assert.equal(readOpenCodeApiKey('badEntry', env), undefined)

    const hadPrev = Object.hasOwn(process.env, 'XDG_DATA_HOME')
    const prevValue = process.env['XDG_DATA_HOME']
    t.after(() => {
      if (hadPrev) {
        process.env['XDG_DATA_HOME'] = prevValue
      } else {
        delete process.env['XDG_DATA_HOME']
      }
    })
    process.env['XDG_DATA_HOME'] = dir
    assert.equal(readOpenCodeApiKey(OPENCODE_ZEN_PROVIDER), 'zen-secret-123')
  })
})
