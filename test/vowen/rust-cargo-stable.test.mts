import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildCargoUpdateArgs,
  buildVowenCratePinArgs,
  renderMinPublishAgeConfig,
  RUST_UPDATER_TOOLCHAIN,
} from '../../.vowen/scripts/update/cargo.mts'
import {
  extractGlobalMinPublishAge,
  extractIncompatiblePublishAgeDeny,
  findCargoSoakConfigIssues,
} from '../../.vowen/scripts/check/cargo-soak-config-is-current.mts'
import {
  parseRustChannel,
  parseUpdaterToolchain,
} from '../../.vowen/scripts/check/rust-toolchain-pins-are-synced.mts'
import { SOAK_DAYS } from '../../.vowen/scripts/constants/soak.mts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function read(relative: string): string {
  return readFileSync(path.join(root, relative), 'utf8')
}

test('Cargo updater uses the canonical stable toolchain without nightly flags', () => {
  const canonical = read('template/base/conditional/rust/rust-toolchain.toml')
  const cargo = read('.vowen/scripts/update/cargo.mts')
  const publish = read(
    'template/base/conditional/cargo/.github/workflows/publish-cargo.yml',
  )

  assert.equal(RUST_UPDATER_TOOLCHAIN, '1.100.1')
  assert.match(canonical, /^channel = "1\.100\.1"$/m)
  assert.match(cargo, /RUST_UPDATER_TOOLCHAIN = '1\.100\.1'/)
  assert.equal(parseRustChannel(canonical), '1.100.1')
  assert.equal(parseUpdaterToolchain(cargo), '1.100.1')
  assert.match(publish, /^\s+channel: 1\.100\.1$/m)
  assert.deepEqual(
    buildCargoUpdateArgs({ soakDays: SOAK_DAYS, toolchain: '1.100.1' }),
    ['+1.100.1', 'update'],
  )
  assert.deepEqual(
    buildVowenCratePinArgs({ name: 'vowen_core', version: '2.3.4' }, '1.100.1'),
    ['+1.100.1', 'update', '-p', 'vowen_core', '--precise', '2.3.4'],
  )
  assert.throws(
    () => buildCargoUpdateArgs({ soakDays: 0, toolchain: '1.100.1' }),
    /positive integer day count/,
  )
  assert.doesNotMatch(cargo, /-Zmin-publish-age/)
})

test('Cargo 1.100 config applies the soak as a resolver deny and matches the gate', () => {
  const generated = renderMinPublishAgeConfig(SOAK_DAYS)
  const checkedIn = read('template/base/conditional/cargo/.cargo/config.toml')
  const current = {
    configPresent: true,
    globalMinPublishAgeDays: extractGlobalMinPublishAge(checkedIn),
    hasOwnCargoToml: true,
    hasTrackedLock: true,
    incompatiblePublishAgeDeny: extractIncompatiblePublishAgeDeny(checkedIn),
    soakDays: SOAK_DAYS,
  }

  assert.match(generated, /^global-min-publish-age = "7 days"$/m)
  assert.match(generated, /^incompatible-publish-age = "deny"$/m)
  assert.doesNotMatch(generated, /^\[unstable\]|min-publish-age = true$/m)
  assert.equal(current.globalMinPublishAgeDays, SOAK_DAYS)
  assert.equal(current.incompatiblePublishAgeDeny, true)
  assert.deepEqual(findCargoSoakConfigIssues(current), [])
})

test('Cargo soak gate catches missing policy values and untracked lockfiles', () => {
  const issues = findCargoSoakConfigIssues({
    configPresent: true,
    globalMinPublishAgeDays: undefined,
    hasOwnCargoToml: true,
    hasTrackedLock: false,
    incompatiblePublishAgeDeny: false,
    soakDays: SOAK_DAYS,
  })

  assert.equal(issues.length, 3)
  assert.match(issues[0]!, /global-min-publish-age is \(missing\)/)
  assert.match(issues[1]!, /incompatible-publish-age is false/)
  assert.match(issues[2]!, /no Cargo\.lock is tracked by git/)
  assert.deepEqual(
    findCargoSoakConfigIssues({
      configPresent: false,
      globalMinPublishAgeDays: undefined,
      hasOwnCargoToml: false,
      hasTrackedLock: false,
      incompatiblePublishAgeDeny: undefined,
      soakDays: SOAK_DAYS,
    }),
    [],
  )
})

test('MBX pin is the soak-cleared release with verified SHA-512 platform assets', () => {
  const tools = JSON.parse(
    read('.vowen/scripts/setup/external-tools.json'),
  ) as {
    tools: {
      mbx: {
        version: string
        tag: string
        versionDate: string
        soakBypass?: unknown
        platforms: Record<string, { asset: string; integrity: string }>
      }
    }
  }
  const mbx = tools.tools.mbx

  assert.equal(mbx.version, '1.30.0')
  assert.equal(mbx.tag, 'v1.30.0')
  assert.equal(mbx.versionDate, '2026-11-03')
  assert.equal(mbx.soakBypass, undefined)
  assert.deepEqual(Object.keys(mbx.platforms).toSorted(), [
    'darwin-arm64',
    'linux-arm64-musl',
    'linux-x64-musl',
    'win32-x64',
  ])
  const expectedIntegrity = {
    'darwin-arm64':
      'sha512-n1DrlzKx18FSCcgw8obVHM4+3iTNnmBryunzciCRwgm9K9B29LMFf4Xck3W1/6yi5Epoz3k+oh5udxr6FFbjPQ==',
    'linux-arm64-musl':
      'sha512-9aQdUbeF81NaM/gaVscSyK3N92HjA7wwcQZXIimBMFWuSv3Uk4c31M7WKE7ezyFIdQEYjcxHEIIAougNHcUTSA==',
    'linux-x64-musl':
      'sha512-5O1o2MzLba1B1R9mJVkw7JnKR000hvg5JY5pWqkYt+p6V1dSjHoCAqpEOjUXrDSwuIjzS0cBlmoGEXULl34ROA==',
    'win32-x64':
      'sha512-fmPp2Q2v4jFTQFaKVHHq4DBAl4EJc+LrklvE8ZAFwFs9NYdprmw39xeNwrEKP1OayJbJtdwKkM/2YmFNRkDbvQ==',
  }
  for (const [key, platform] of Object.entries(mbx.platforms)) {
    assert.match(platform.asset, /^mbx-/)
    assert.equal(
      platform.integrity,
      expectedIntegrity[key as keyof typeof expectedIntegrity],
    )
  }
})
