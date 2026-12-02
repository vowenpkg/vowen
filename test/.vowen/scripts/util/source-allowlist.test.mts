import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  buildAttestationSubject,
  buildBinaryPathInTail,
  buildTailPackageName,
  EMPTY_ALLOWLIST,
  findAllowlistEntry,
} from '../../../../.vowen/scripts/util/source-allowlist.mts'

import type { SourceAllowlistEntry } from '../../../../.vowen/scripts/util/source-allowlist.mts'

function createEntry(
  overrides: Partial<SourceAllowlistEntry> = {},
): SourceAllowlistEntry {
  return {
    attestationSubject: buildAttestationSubject({
      sourceRepo: 'example-org/stuie',
      tagGlob: 'stuie-yoga-*',
      workflowPath: '.github/workflows/build.yml',
    }),
    binaryName: 'yoga',
    familyId: 'stuie-yoga',
    kind: 'napi',
    namePrefix: 'stuie-yoga-',
    sourceRepo: 'example-org/stuie',
    tagPattern: /^stuie-yoga-\d+\.\d+\.\d+(-\S+)?$/,
    targetScope: '@vowen-addon',
    triplets: ['darwin-arm64', 'linux-x64', 'win32-x64'],
    workflowPath: '.github/workflows/build.yml',
    ...overrides,
  }
}

describe('source-allowlist', () => {
  it('exports EMPTY_ALLOWLIST as an empty array', () => {
    assert.deepEqual(EMPTY_ALLOWLIST, [])
    assert.equal(EMPTY_ALLOWLIST.length, 0)
  })

  it('builds canonical attestation subject strings', () => {
    assert.equal(
      buildAttestationSubject({
        sourceRepo: 'example-org/ultrathink',
        tagGlob: 'acorn-rust-*',
        workflowPath: '.github/workflows/build-rust.yml',
      }),
      'https://github.com/example-org/ultrathink/.github/workflows/build-rust.yml@refs/tags/acorn-rust-*',
    )
    assert.equal(
      buildAttestationSubject({
        sourceRepo: 'acme/tools',
        tagGlob: 'cli-v*',
        workflowPath: '.github/workflows/release.yaml',
      }),
      'https://github.com/acme/tools/.github/workflows/release.yaml@refs/tags/cli-v*',
    )
  })

  it('finds matching allowlist entries and returns first match or undefined', () => {
    const first = createEntry({
      familyId: 'first-family',
      tagPattern: /^stuie-yoga-\d+\.\d+\.\d+$/,
    })
    const duplicate = createEntry({
      familyId: 'second-family',
      tagPattern: /^stuie-yoga-/,
    })
    const cli = createEntry({
      binaryName: 'acorn',
      familyId: 'ultrathink-acorn',
      kind: 'cli',
      namePrefix: 'ultrathink-acorn-',
      sourceRepo: 'example-org/ultrathink',
      tagPattern: /^acorn-rust-\d{8}-[0-9a-f]+$/,
      targetScope: '@vowen-bin',
      versionScheme: 'date-shortsha',
    })
    const allowlist = [first, duplicate, cli]

    assert.equal(
      findAllowlistEntry(
        EMPTY_ALLOWLIST,
        'example-org/stuie',
        'stuie-yoga-1.0.0',
      ),
      undefined,
    )
    assert.equal(
      findAllowlistEntry(allowlist, 'example-org/stuie', 'stuie-yoga-1.2.3'),
      first,
    )
    assert.equal(
      findAllowlistEntry(allowlist, 'example-org/stuie', 'stuie-yoga-alpha'),
      duplicate,
    )
    assert.equal(
      findAllowlistEntry(
        allowlist,
        'example-org/ultrathink',
        'acorn-rust-20260101-deadbeef',
      ),
      cli,
    )
    assert.equal(
      findAllowlistEntry(allowlist, 'other-org/stuie', 'stuie-yoga-1.2.3'),
      undefined,
    )
    assert.equal(
      findAllowlistEntry(allowlist, 'example-org/ultrathink', 'unknown-tag'),
      undefined,
    )
  })

  it('computes tail package names', () => {
    const addon = createEntry()
    const cli = createEntry({
      binaryName: 'acorn',
      familyId: 'ultrathink-acorn',
      kind: 'cli',
      namePrefix: 'ultrathink-acorn-',
      targetScope: '@vowen-bin',
    })

    assert.equal(
      buildTailPackageName(addon, 'darwin-arm64'),
      '@vowen-addon/stuie-yoga-darwin-arm64',
    )
    assert.equal(
      buildTailPackageName(cli, 'linux-x64-musl'),
      '@vowen-bin/ultrathink-acorn-linux-x64-musl',
    )
  })

  it('computes in-tail binary paths for napi and cli entries across platforms', () => {
    const napi = createEntry({ binaryName: 'iocraft', kind: 'napi' })
    const cli = createEntry({ binaryName: 'acorn', kind: 'cli' })

    assert.equal(buildBinaryPathInTail(napi, 'darwin-arm64'), 'iocraft.node')
    assert.equal(buildBinaryPathInTail(napi, 'win32-x64'), 'iocraft.node')
    assert.equal(buildBinaryPathInTail(cli, 'darwin-arm64'), 'bin/acorn')
    assert.equal(buildBinaryPathInTail(cli, 'linux-arm64-musl'), 'bin/acorn')
    assert.equal(buildBinaryPathInTail(cli, 'win32-x64'), 'bin/acorn.exe')
    assert.equal(buildBinaryPathInTail(cli, 'win32-arm64'), 'bin/acorn.exe')
  })
})
