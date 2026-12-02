import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Value } from '@sinclair/typebox/value'

import {
  DockerSchema,
  PrebakeEntrySchema,
  PrebakePinsGoSchema,
  PrebakePinsRustupSchema,
  PrebakePinsSchema,
  PrebakeSchema,
} from '../../../../.vowen/scripts/vowen-schema/docker.mts'

const HEX64 = 'a'.repeat(64)

describe('Docker prebake pin schemas', () => {
  it('validates PrebakePinsGoSchema and PrebakePinsRustupSchema', () => {
    const validPin = {
      version: '1.23.0',
      sha256: { amd64: HEX64, arm64: HEX64 },
    }
    assert.equal(Value.Check(PrebakePinsGoSchema, validPin), true)
    assert.equal(Value.Check(PrebakePinsRustupSchema, validPin), true)
    assert.equal(
      Value.Check(PrebakePinsGoSchema, {
        version: '1.23.0',
        sha256: { amd64: 'bad', arm64: HEX64 },
      }),
      false,
    )
    assert.equal(
      Value.Check(PrebakePinsRustupSchema, {
        version: '1.23.0',
        sha256: { amd64: HEX64, arm64: HEX64, extra: HEX64 },
      }),
      false,
    )
  })

  it('validates PrebakePinsSchema', () => {
    assert.equal(Value.Check(PrebakePinsSchema, {}), true)
    assert.equal(
      Value.Check(PrebakePinsSchema, {
        description: 'Pinned inputs',
        depotVersion: '2.99.1',
        ubuntuDigest: `sha256:${HEX64}`,
        ubuntuTag: 'noble-20250101',
        aptSnapshot: '20250101T120000Z',
        go: { version: '1.23.0', sha256: { amd64: HEX64, arm64: HEX64 } },
        odai: { version: '1.0.0', integrity: 'sha512-ABCD1234==' },
        rustup: { version: '1.27.1', sha256: { amd64: HEX64, arm64: HEX64 } },
        emsdkVersion: '3.1.64',
      }),
      true,
    )
    assert.equal(
      Value.Check(PrebakePinsSchema, { depotVersion: 'v2.0.0' }),
      false,
    )
    assert.equal(
      Value.Check(PrebakePinsSchema, { ubuntuDigest: 'md5:1234' }),
      false,
    )
    assert.equal(
      Value.Check(PrebakePinsSchema, { aptSnapshot: '2025-01-01' }),
      false,
    )
    assert.equal(
      Value.Check(PrebakePinsSchema, {
        odai: { version: '1.0.0', integrity: 'sha256-bad' },
      }),
      false,
    )
  })
})

describe('PrebakeEntrySchema, PrebakeSchema, and DockerSchema', () => {
  const validEntry = {
    name: 'ubuntu-rust',
    package: 'vowen/public/prebake/base/ubuntu-rust',
    status: 'active',
    from: 'ubuntu:noble',
    installs: ['rustup', 'cargo'],
    purpose: 'Rust toolchain base image',
  }

  it('accepts minimal and full PrebakeEntrySchema', () => {
    assert.equal(Value.Check(PrebakeEntrySchema, validEntry), true)
    assert.equal(
      Value.Check(PrebakeEntrySchema, {
        ...validEntry,
        status: 'planned',
        vendorSource: 'upstream/repo',
        dockerfile: 'docker/vowen/rust-base.Dockerfile',
        libc: ['glibc', 'musl'],
        platforms: ['linux/amd64', 'linux/arm64'],
        tagFrom: 'docker/vowen/rust-base.Dockerfile',
        warmTargets: ['builder'],
        project: 'proj-1',
        consumers: ['repo-a'],
      }),
      true,
    )
    assert.equal(
      Value.Check(PrebakeEntrySchema, {
        ...validEntry,
        dockerfile: 'packages/pkg-a/docker/base.Dockerfile',
      }),
      true,
    )
  })

  it('rejects invalid PrebakeEntrySchema patterns and empty purpose', () => {
    assert.equal(
      Value.Check(PrebakeEntrySchema, { ...validEntry, name: '-bad' }),
      false,
    )
    assert.equal(
      Value.Check(PrebakeEntrySchema, {
        ...validEntry,
        package: 'vowen/internal/prebake/base/ubuntu-rust',
      }),
      false,
    )
    assert.equal(
      Value.Check(PrebakeEntrySchema, {
        ...validEntry,
        dockerfile: 'Dockerfile',
      }),
      false,
    )
    assert.equal(
      Value.Check(PrebakeEntrySchema, { ...validEntry, purpose: '' }),
      false,
    )
    assert.equal(
      Value.Check(PrebakeEntrySchema, { ...validEntry, libc: ['uclibc'] }),
      false,
    )
    assert.equal(
      Value.Check(PrebakeEntrySchema, { ...validEntry, extra: true }),
      false,
    )
  })

  it('validates PrebakeSchema and DockerSchema', () => {
    const prebake = {
      description: 'Prebake manifest',
      registry: 'ghcr.io',
      registryDescription: 'GitHub Container Registry',
      pins: {},
      prebake: [validEntry],
    }
    assert.equal(Value.Check(PrebakeSchema, prebake), true)
    assert.equal(Value.Check(PrebakeSchema, { ...prebake, extra: true }), false)

    assert.equal(Value.Check(DockerSchema, {}), true)
    assert.equal(Value.Check(DockerSchema, { prebake }), true)
    assert.equal(Value.Check(DockerSchema, { extra: true }), false)
  })
})
