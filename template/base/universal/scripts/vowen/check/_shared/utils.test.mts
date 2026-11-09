import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import {
  coerceVersion,
  compare,
  getDefaultFormatting,
  globSync,
  isCI,
  isPathWithinRoot,
  parseJsonStrict,
  readKeelApiToken,
  readKeelApiTokenSync,
  stringifyWithFormatting,
} from './utils.mts'

describe('check local utilities', () => {
  it('compares valid semantic versions and orders prereleases', () => {
    assert.equal(compare('1.2.3', '1.2.4'), -1)
    assert.equal(compare('2.0.0-rc.1', '2.0.0'), -1)
    assert.equal(compare('not-a-version', '1.0.0'), undefined)
    assert.equal(coerceVersion('pnpm@9.1.2'), '9.1.2')
  })

  it('limits paths to the requested root', () => {
    const root = path.resolve('template/base/universal')
    assert.equal(isPathWithinRoot(path.join(root, 'scripts'), root), true)
    assert.equal(isPathWithinRoot(path.resolve(root, '..'), root), false)
  })

  it('applies glob filters and exclusions', () => {
    const root = process.cwd()
    const matches = globSync(
      'template/base/universal/scripts/vowen/check/_shared/*.mts',
      {
        absolute: true,
        cwd: root,
        ignore: ['**/utils.test.mts'],
        onlyFiles: true,
      },
    )
    assert.ok(matches.some(file => file.endsWith(`${path.sep}utils.mts`)))
    assert.ok(matches.every(file => path.isAbsolute(file)))
    assert.ok(
      matches.every(file => !file.endsWith(`${path.sep}utils.test.mts`)),
    )
  })

  it('includes hidden directories when dot matching is enabled', () => {
    const matches = globSync('**/pnpm-workspace.vowen.yaml', {
      cwd: path.resolve('template/base/universal'),
      dot: true,
      onlyFiles: true,
    })
    assert.ok(matches.includes('.config/vowen/pnpm-workspace.vowen.yaml'))
  })

  it('keeps strict JSON parsing and formatting behavior', () => {
    assert.deepEqual(parseJsonStrict('{"ok":true}'), { ok: true })
    assert.throws(() => parseJsonStrict('{"ok":true} trailing'))
    assert.equal(
      stringifyWithFormatting({ ok: true }, getDefaultFormatting()),
      '{\n  "ok": true\n}\n',
    )
  })

  it('reads Keel tokens from environment without prompting', async () => {
    const previousCi = process.env['CI']
    const tokenKeys = [
      'KEEL_API_TOKEN_FOR_CLI_AND_SFW',
      'KEEL_API_TOKEN',
      'KEEL_API_KEY',
    ] as const
    const previousTokens = tokenKeys.map(key => process.env[key])
    try {
      process.env['CI'] = 'true'
      delete process.env['KEEL_API_TOKEN_FOR_CLI_AND_SFW']
      process.env['KEEL_API_TOKEN'] = 'socket-test-fake-token'
      delete process.env['KEEL_API_KEY']
      assert.equal(isCI(), true)
      assert.equal(
        readKeelApiTokenSync({ allowEnvOnly: true }),
        'socket-test-fake-token',
      )
      assert.equal(await readKeelApiToken(), 'socket-test-fake-token')
    } finally {
      if (previousCi === undefined) {
        delete process.env['CI']
      } else {
        process.env['CI'] = previousCi
      }
      for (let index = 0; index < tokenKeys.length; index += 1) {
        const key = tokenKeys[index]!
        const value = previousTokens[index]
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }
  })
})
