import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

// developer-id-profile-config.mts imports ../../vowen-schema.mts, which lives
// at ../../vowen/schema.mts in this repository layout.
const schemaHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../vowen-schema.mts' &&
      context.parentURL?.endsWith('/developer-id-profile-config.mts')
    ) {
      return {
        shortCircuit: true,
        url: new URL('../../vowen/schema.mts', context.parentURL).href,
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DEVELOPER_ID_PROFILE_SECRET,
  parseDeveloperIdProfileConfig,
  readDeveloperIdProfileConfig,
} =
  await import('../../../../../.vowen/scripts/registry/apple/developer-id-profile-config.mts')

schemaHook.deregister()

function makeValidRepoConfig(
  apple?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    repoName: 'vowen-app',
    repo: { type: 'solo' },
    build: { from: 'github-release', type: 'binary' },
    ...(apple === undefined ? {} : { apple }),
  }
}

test('exports expected Developer ID profile secret name', () => {
  assert.equal(
    DEVELOPER_ID_PROFILE_SECRET,
    'APPLE_DEVELOPER_ID_PROVISIONING_PROFILE',
  )
})

test('parseDeveloperIdProfileConfig rejects schema-invalid input', () => {
  assert.throws(
    () => parseDeveloperIdProfileConfig({ schemaVersion: 999 }),
    /Apple profile configuration is invalid/u,
  )
})

test('parseDeveloperIdProfileConfig rejects configs missing apple.developerIdProfile', () => {
  assert.throws(
    () => parseDeveloperIdProfileConfig(makeValidRepoConfig()),
    /Apple profile configuration is unavailable.*Saw no apple\.developerIdProfile block/u,
  )
  assert.throws(
    () => parseDeveloperIdProfileConfig(makeValidRepoConfig({})),
    /Apple profile configuration is unavailable.*Saw no apple\.developerIdProfile block/u,
  )
})

test('parseDeveloperIdProfileConfig defaults keychainAccessGroupSuffixes to bundleIdentifier', () => {
  const parsed = parseDeveloperIdProfileConfig(
    makeValidRepoConfig({
      developerIdProfile: {
        bundleIdentifier: 'com.vowen.desktop',
      },
    }),
  )
  assert.deepEqual(parsed, {
    appIdDescription: 'vowen-app',
    bundleIdentifier: 'com.vowen.desktop',
    keychainAccessGroupSuffixes: ['com.vowen.desktop'],
    profileName: 'vowen-app Developer ID',
    repoName: 'vowen-app',
  })
})

test('parseDeveloperIdProfileConfig preserves explicit keychainAccessGroupSuffixes', () => {
  const parsed = parseDeveloperIdProfileConfig(
    makeValidRepoConfig({
      developerIdProfile: {
        bundleIdentifier: 'com.vowen.desktop',
        keychainAccessGroupSuffixes: ['com.vowen.desktop', 'com.vowen.shared'],
      },
    }),
  )
  assert.deepEqual(parsed, {
    appIdDescription: 'vowen-app',
    bundleIdentifier: 'com.vowen.desktop',
    keychainAccessGroupSuffixes: ['com.vowen.desktop', 'com.vowen.shared'],
    profileName: 'vowen-app Developer ID',
    repoName: 'vowen-app',
  })
})

test('readDeveloperIdProfileConfig throws when config file is missing or unreadable', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-cfg-missing-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () => readDeveloperIdProfileConfig(dir),
    /Apple profile configuration is unavailable.*Saw no readable config/u,
  )
})

test('readDeveloperIdProfileConfig reads and parses .config/repo/vowen.json', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-cfg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const configDir = path.join(dir, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(
    path.join(configDir, 'vowen.json'),
    JSON.stringify(
      makeValidRepoConfig({
        developerIdProfile: {
          bundleIdentifier: 'com.vowen.cli',
        },
      }),
    ),
  )

  const parsed = readDeveloperIdProfileConfig(dir)
  assert.deepEqual(parsed, {
    appIdDescription: 'vowen-app',
    bundleIdentifier: 'com.vowen.cli',
    keychainAccessGroupSuffixes: ['com.vowen.cli'],
    profileName: 'vowen-app Developer ID',
    repoName: 'vowen-app',
  })
})
