import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CanonicalPlatformKey,
  ChecksumValue,
  Integrity,
  IntegrityWithProvenance,
  MisePolicy,
  NpmRef,
  PlatformEntry,
  Platforms,
  PreservedPlatformEntry,
  PreservedPlatforms,
  SoakBypass,
} from '../../../../.vowen/scripts/lib/external-tools-schema-fields.mts'
import { validateSchema } from '../../../../.vowen/scripts/lib/schema-validate.mts'

const SAMPLE_PLATFORM = {
  asset: 'tool-v1.0.0.tar.gz',
  integrity: 'sha256-abcdef',
}

test('CanonicalPlatformKey accepts all 8 canonical platforms and rejects non-canonical keys', () => {
  const validKeys = [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-arm64-musl',
    'linux-x64',
    'linux-x64-musl',
    'win32-x64',
    'win32-arm64',
  ]
  for (const key of validKeys) {
    assert.equal(validateSchema(CanonicalPlatformKey, key).ok, true, key)
  }
  assert.equal(validateSchema(CanonicalPlatformKey, 'win-x64').ok, false)
  assert.equal(validateSchema(CanonicalPlatformKey, 'darwin-arm').ok, false)
})

test('Integrity and IntegrityWithProvenance validate string and provenance object forms', () => {
  assert.equal(validateSchema(Integrity, 'sha512-xyz').ok, true)
  assert.equal(
    validateSchema(IntegrityWithProvenance, {
      value: 'sha256-abc',
      src: 'https://example.com/tool.tgz',
      date: '2026-01-01',
    }).ok,
    true,
  )
  assert.equal(validateSchema(Integrity, { value: 'sha256-abc' }).ok, true)
  assert.equal(
    validateSchema(IntegrityWithProvenance, {
      value: 'sha256-abc',
      extra: true,
    }).ok,
    false,
  )
  assert.equal(validateSchema(Integrity, 123).ok, false)
})

test('PlatformEntry, Platforms, PreservedPlatformEntry, and PreservedPlatforms validate shapes', () => {
  assert.equal(validateSchema(PlatformEntry, SAMPLE_PLATFORM).ok, true)
  assert.equal(
    validateSchema(PlatformEntry, {
      ...SAMPLE_PLATFORM,
      source: 'https://registry.npmjs.org',
      binary: 'bin/pnpm',
    }).ok,
    true,
  )
  assert.equal(
    validateSchema(PlatformEntry, {
      ...SAMPLE_PLATFORM,
      unknown: 1,
    }).ok,
    false,
  )

  assert.equal(
    validateSchema(Platforms, {
      'darwin-arm64': SAMPLE_PLATFORM,
      'win32-x64': SAMPLE_PLATFORM,
    }).ok,
    true,
  )
  assert.equal(
    validateSchema(Platforms, {
      'win-x64': SAMPLE_PLATFORM,
    }).ok,
    false,
  )

  assert.equal(
    validateSchema(PreservedPlatformEntry, {
      ...SAMPLE_PLATFORM,
      requiredFiles: ['bin/tool', 'LICENSE'],
    }).ok,
    true,
  )
  assert.equal(
    validateSchema(PreservedPlatformEntry, {
      ...SAMPLE_PLATFORM,
      requiredFiles: [],
    }).ok,
    false,
  )
  assert.equal(
    validateSchema(PreservedPlatformEntry, {
      ...SAMPLE_PLATFORM,
      requiredFiles: ['dup', 'dup'],
    }).ok,
    false,
  )

  assert.equal(
    validateSchema(PreservedPlatforms, {
      'linux-x64': {
        ...SAMPLE_PLATFORM,
        requiredFiles: ['tool'],
      },
    }).ok,
    true,
  )
})

test('MisePolicy enforces exact locked policy literals', () => {
  const validPolicy = {
    autoInstall: false,
    autoUpdate: false,
    execAutoInstall: false,
    idiomaticVersionFileEnableTools: ['node', 'rust', 'go'],
    locked: true,
    notFoundAutoInstall: false,
    notFoundSystemFallback: false,
    paranoid: true,
    registryFloating: false,
    safe: true,
    useVersionsHost: false,
    useVersionsHostTrack: false,
  }
  assert.equal(validateSchema(MisePolicy, validPolicy).ok, true)
  assert.equal(
    validateSchema(MisePolicy, { ...validPolicy, autoInstall: true }).ok,
    false,
  )
  assert.equal(
    validateSchema(MisePolicy, { ...validPolicy, extra: false }).ok,
    false,
  )
})

test('SoakBypass, NpmRef, and ChecksumValue validate fields and disallow extras', () => {
  assert.equal(
    validateSchema(SoakBypass, {
      version: '1.2.3',
      published: '2026-01-01',
      removable: '2026-01-08',
    }).ok,
    true,
  )
  assert.equal(
    validateSchema(SoakBypass, {
      version: '1.2.3',
      published: '2026-01-01',
    }).ok,
    false,
  )

  assert.equal(validateSchema(NpmRef, { version: '1.0.0' }).ok, true)
  assert.equal(
    validateSchema(NpmRef, { package: 'sfw', version: '1.0.0' }).ok,
    true,
  )
  assert.equal(
    validateSchema(NpmRef, { version: '1.0.0', extra: 'x' }).ok,
    false,
  )

  assert.equal(validateSchema(ChecksumValue, 'deadbeef').ok, true)
  assert.equal(
    validateSchema(ChecksumValue, {
      asset: 'tool.tgz',
      sha256: 'deadbeef',
    }).ok,
    true,
  )
  assert.equal(
    validateSchema(ChecksumValue, {
      asset: 'tool.tgz',
      sha256: 'deadbeef',
      extra: 1,
    }).ok,
    false,
  )
})
