import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { TONE_SETTINGS_PATH } from '../../../../../.vowen/scripts/paths.mts'
import {
  offToneConfig,
  readToneConfig,
  toneSettingsPath,
  writeDefaultToneConfig,
} from '../../../../../.vowen/scripts/prose/tone/settings.mts'

describe('prose tone settings', () => {
  it('returns the canonical tone settings path and default off config', () => {
    assert.equal(toneSettingsPath(), TONE_SETTINGS_PATH)
    assert.deepEqual(offToneConfig(), {
      externalTransmissionAccepted: false,
      settingsVersion: '1',
      surfaces: {},
    })
  })

  it('reads missing, invalid, and non-object files as offToneConfig', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tone-settings-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(
      readToneConfig({ file: path.join(dir, 'missing.json') }),
      offToneConfig(),
    )

    const invalidJson = path.join(dir, 'invalid.json')
    writeFileSync(invalidJson, '{not json', 'utf8')
    assert.deepEqual(readToneConfig({ file: invalidJson }), offToneConfig())

    const subdir = path.join(dir, 'subdir')
    mkdirSync(subdir)
    assert.deepEqual(readToneConfig({ file: subdir }), offToneConfig())

    const arrayJson = path.join(dir, 'array.json')
    writeFileSync(arrayJson, '[]', 'utf8')
    assert.deepEqual(readToneConfig({ file: arrayJson }), offToneConfig())
  })

  it('parses valid tone config and filters unknown surfaces or modes', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tone-parse-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const validFile = path.join(dir, 'valid.json')
    writeFileSync(
      validFile,
      JSON.stringify({
        externalTransmissionAccepted: true,
        externalTransmissionScope: 'user',
        settingsVersion: '2',
        surfaces: {
          'agent-reply': 'advisory',
          documentation: 'manual',
          'github-issue-body': 'shadow',
          'github-pr-body': 'invalid-mode',
          unknown: 'advisory',
        },
      }),
      'utf8',
    )
    const parsed = readToneConfig({ file: validFile })
    assert.equal(parsed.externalTransmissionAccepted, true)
    assert.equal(parsed.externalTransmissionScope, 'user')
    assert.equal(parsed.settingsVersion, '2')
    assert.deepEqual(
      { ...parsed.surfaces },
      {
        'agent-reply': 'advisory',
        documentation: 'manual',
        'github-issue-body': 'shadow',
      },
    )

    const coercedFile = path.join(dir, 'coerced.json')
    writeFileSync(
      coercedFile,
      JSON.stringify({
        externalTransmissionAccepted: 'yes',
        externalTransmissionScope: 'org',
        settingsVersion: 2,
        surfaces: ['not-an-object'],
      }),
      'utf8',
    )
    assert.deepEqual(readToneConfig({ file: coercedFile }), {
      externalTransmissionAccepted: false,
      externalTransmissionScope: undefined,
      settingsVersion: '1',
      surfaces: Object.assign(Object.create(null), {}),
    })
  })

  it('writes default config only when absent and rethrows non-ENOENT read errors', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tone-write-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const configFile = path.join(dir, 'nested', 'tone.json')
    writeDefaultToneConfig({ file: configFile })
    assert.deepEqual(
      JSON.parse(readFileSync(configFile, 'utf8')),
      offToneConfig(),
    )

    const customContent = '{"externalTransmissionAccepted":true}\n'
    writeFileSync(configFile, customContent, 'utf8')
    writeDefaultToneConfig({ file: configFile })
    assert.equal(readFileSync(configFile, 'utf8'), customContent)

    const existingDir = path.join(dir, 'is-dir')
    mkdirSync(existingDir)
    assert.throws(
      () => writeDefaultToneConfig({ file: existingDir }),
      error => (error as NodeJS.ErrnoException).code === 'EISDIR',
    )
  })
})
