import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  balancerPrimaryProvider,
  PRIMARY_PROVIDER_ENV,
} from '../../../../.vowen/scripts/balancer/settings.mts'

test('reads configured primary provider from explicit settingsPath', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const settingsPath = path.join(dir, 'settings.json')
  writeFileSync(
    settingsPath,
    JSON.stringify({ env: { [PRIMARY_PROVIDER_ENV]: 'anthropic' } }),
    'utf8',
  )

  assert.equal(balancerPrimaryProvider({ settingsPath }), 'anthropic')
})

test('resolves default Claude settings path from os.homedir when omitted', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-settings-home-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  t.mock.method(os, 'homedir', () => dir)

  const claudeDir = path.join(dir, '.claude')
  mkdirSync(claudeDir, { recursive: true })
  writeFileSync(
    path.join(claudeDir, 'settings.json'),
    JSON.stringify({ env: { [PRIMARY_PROVIDER_ENV]: 'fireworks' } }),
    'utf8',
  )

  assert.equal(balancerPrimaryProvider(), 'fireworks')
})

test('returns undefined for missing, malformed, or non-object settings', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-settings-bad-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(
    balancerPrimaryProvider({ settingsPath: path.join(dir, 'missing.json') }),
    undefined,
  )

  const malformed = path.join(dir, 'malformed.json')
  writeFileSync(malformed, '{not-json', 'utf8')
  assert.equal(balancerPrimaryProvider({ settingsPath: malformed }), undefined)

  const nullJson = path.join(dir, 'null.json')
  writeFileSync(nullJson, 'null', 'utf8')
  assert.equal(balancerPrimaryProvider({ settingsPath: nullJson }), undefined)

  const primitiveJson = path.join(dir, 'primitive.json')
  writeFileSync(primitiveJson, '"hello"', 'utf8')
  assert.equal(
    balancerPrimaryProvider({ settingsPath: primitiveJson }),
    undefined,
  )
})

test('returns undefined when env is missing, non-object, or value is invalid', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-settings-env-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const noEnv = path.join(dir, 'no-env.json')
  writeFileSync(noEnv, JSON.stringify({}), 'utf8')
  assert.equal(balancerPrimaryProvider({ settingsPath: noEnv }), undefined)

  const nullEnv = path.join(dir, 'null-env.json')
  writeFileSync(nullEnv, JSON.stringify({ env: null }), 'utf8')
  assert.equal(balancerPrimaryProvider({ settingsPath: nullEnv }), undefined)

  const emptyVal = path.join(dir, 'empty-val.json')
  writeFileSync(
    emptyVal,
    JSON.stringify({ env: { [PRIMARY_PROVIDER_ENV]: '' } }),
    'utf8',
  )
  assert.equal(balancerPrimaryProvider({ settingsPath: emptyVal }), undefined)

  const numVal = path.join(dir, 'num-val.json')
  writeFileSync(
    numVal,
    JSON.stringify({ env: { [PRIMARY_PROVIDER_ENV]: 42 } }),
    'utf8',
  )
  assert.equal(balancerPrimaryProvider({ settingsPath: numVal }), undefined)
})
