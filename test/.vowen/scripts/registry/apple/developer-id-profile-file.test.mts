import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { DeveloperIdProfileConfig } from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-config.mts'
import {
  DeveloperIdProfileValidationError,
  GITHUB_SECRET_MAX_BYTES,
  PROFILE_DOCUMENT_MAX_BYTES,
  PROFILE_INPUT_MAX_BYTES,
  exportDeveloperIdProfileSecret,
  inspectDeveloperIdProfile,
  parseProfileCertificateMetadata,
  profileAuthorizesKeychainGroup,
  validateDeveloperIdProfileDocument,
} from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-file.mts'
import type { ProfileCertificateMetadata } from '../../../../../.vowen/scripts/registry/apple/developer-id-profile-file.mts'

const TEAM_ID = 'TEAM123456'
const VALID_UUID = '11111111-2222-3333-4444-555555555555'
const FINGERPRINT = '0123456789ABCDEF0123456789ABCDEF01234567'
const SHA256 = 'a'.repeat(64)
const NOW = new Date('2026-06-01T00:00:00Z')

const EXPECTED_CONFIG: DeveloperIdProfileConfig = {
  appIdDescription: 'vowen-app',
  bundleIdentifier: 'com.vowen.app',
  keychainAccessGroupSuffixes: ['com.vowen.app', 'com.vowen.shared'],
  profileName: 'vowen-app Developer ID',
  repoName: 'vowen-app',
}

function makeValidDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    CreationDate: '2026-01-01T00:00:00Z',
    Entitlements: {
      'com.apple.application-identifier': `${TEAM_ID}.com.vowen.app`,
      'com.apple.developer.team-identifier': TEAM_ID,
      'keychain-access-groups': [
        `${TEAM_ID}.com.vowen.app`,
        `${TEAM_ID}.com.vowen.shared`,
      ],
    },
    ExpirationDate: '2027-06-01T00:00:00Z',
    Name: 'vowen-app Developer ID',
    Platform: ['OSX'],
    ProvisionsAllDevices: true,
    TeamIdentifier: [TEAM_ID],
    UUID: VALID_UUID,
    ...overrides,
  }
}

function makeValidCertificate(
  overrides: Partial<ProfileCertificateMetadata> = {},
): ProfileCertificateMetadata {
  return {
    commonName: 'Developer ID Application: Vowen Inc. (TEAM123456)',
    expiresAt: new Date('2028-01-01T00:00:00Z'),
    fingerprint: FINGERPRINT,
    organizationalUnit: TEAM_ID,
    ...overrides,
  }
}

test('exports size constants and DeveloperIdProfileValidationError', () => {
  assert.equal(GITHUB_SECRET_MAX_BYTES, 48 * 1024)
  assert.equal(PROFILE_DOCUMENT_MAX_BYTES, 1024 * 1024)
  assert.equal(PROFILE_INPUT_MAX_BYTES, GITHUB_SECRET_MAX_BYTES)

  const errNoSnapshot = new DeveloperIdProfileValidationError('invalid')
  assert.equal(errNoSnapshot.name, 'DeveloperIdProfileValidationError')
  assert.equal(errNoSnapshot.code, 'PROFILE_CONTENT_INVALID')
  assert.equal(errNoSnapshot.message, 'invalid')
  assert.equal(errNoSnapshot.snapshot, undefined)

  const errWithSnapshot = new DeveloperIdProfileValidationError('bad', {
    sha256: SHA256,
    uuid: VALID_UUID,
  })
  assert.deepEqual(errWithSnapshot.snapshot, {
    sha256: SHA256,
    uuid: VALID_UUID,
  })
})

test('parseProfileCertificateMetadata parses subject, fingerprint, and notAfter', () => {
  const full = [
    'subject=UID = ABCD, CN = Developer ID Application: Vowen Inc. (TEAM=1), OU = TEAM123456, O = Vowen Inc.',
    'SHA1 Fingerprint=01:23:45:67:89:ab:cd:ef:01:23:45:67:89:ab:cd:ef:01:23:45:67',
    'notAfter=Jun  1 00:00:00 2028 GMT',
  ].join('\r\n')

  const parsed = parseProfileCertificateMetadata(full)
  assert.equal(
    parsed.commonName,
    'Developer ID Application: Vowen Inc. (TEAM=1)',
  )
  assert.equal(parsed.organizationalUnit, TEAM_ID)
  assert.equal(parsed.fingerprint, FINGERPRINT)
  assert.equal(parsed.expiresAt?.toISOString(), '2028-06-01T00:00:00.000Z')

  const empty = parseProfileCertificateMetadata(
    'SHA1 Fingerprint=not-hex\nnotAfter=not-a-date\n',
  )
  assert.deepEqual(empty, {
    expiresAt: undefined,
    fingerprint: undefined,
  })

  const keyOnlySubject = parseProfileCertificateMetadata('subject=NOEQUALS\n')
  assert.deepEqual(keyOnlySubject, {
    expiresAt: undefined,
    fingerprint: undefined,
  })
})

test('profileAuthorizesKeychainGroup checks exact and team wildcard matches', () => {
  assert.equal(
    profileAuthorizesKeychainGroup(
      [`${TEAM_ID}.com.vowen.app`],
      `${TEAM_ID}.com.vowen.app`,
      TEAM_ID,
    ),
    true,
  )
  assert.equal(
    profileAuthorizesKeychainGroup(
      [`${TEAM_ID}.*`],
      `${TEAM_ID}.com.vowen.shared`,
      TEAM_ID,
    ),
    true,
  )
  assert.equal(
    profileAuthorizesKeychainGroup(
      [`${TEAM_ID}.other`],
      `${TEAM_ID}.com.vowen.app`,
      TEAM_ID,
    ),
    false,
  )
})

test('validateDeveloperIdProfileDocument accepts valid profile documents and defaults now', () => {
  const summary = validateDeveloperIdProfileDocument({
    certificates: [makeValidCertificate()],
    document: makeValidDocument(),
    expected: EXPECTED_CONFIG,
    identityFingerprint: FINGERPRINT.toLowerCase().replace(
      /(.{2})(?=.)/gu,
      '$1:',
    ),
    now: NOW,
    sha256: SHA256,
    teamId: TEAM_ID,
  })
  assert.deepEqual(summary, {
    bundleIdentifier: 'com.vowen.app',
    expiresAt: new Date('2027-06-01T00:00:00Z'),
    name: 'vowen-app Developer ID',
    sha256: SHA256,
    teamId: TEAM_ID,
    uuid: VALID_UUID,
  })

  // Also works without explicit identityFingerprint or now (uses current Date).
  const futureSummary = validateDeveloperIdProfileDocument({
    certificates: [
      makeValidCertificate({ expiresAt: new Date('2099-01-01T00:00:00Z') }),
    ],
    document: makeValidDocument({
      ExpirationDate: '2099-01-01T00:00:00Z',
    }),
    expected: EXPECTED_CONFIG,
    sha256: SHA256,
    teamId: TEAM_ID,
  })
  assert.equal(futureSummary.teamId, TEAM_ID)
})

test('validateDeveloperIdProfileDocument rejects non-object documents without snapshot', () => {
  for (const doc of [null, 'string', ['array']]) {
    assert.throws(
      () =>
        validateDeveloperIdProfileDocument({
          certificates: [makeValidCertificate()],
          document: doc,
          expected: EXPECTED_CONFIG,
          now: NOW,
          sha256: SHA256,
          teamId: TEAM_ID,
        }),
      err =>
        err instanceof DeveloperIdProfileValidationError &&
        err.snapshot === undefined,
    )
  }
})

test('validateDeveloperIdProfileDocument rejects invalid metadata, entitlements, and certificates', () => {
  const invalidCases: Array<{
    certificates?: ProfileCertificateMetadata[]
    document: Record<string, unknown>
    expectSnapshot: boolean
    identityFingerprint?: string
  }> = [
    {
      document: makeValidDocument({ TeamIdentifier: [] }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ TeamIdentifier: [TEAM_ID, 'OTHER12345'] }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ TeamIdentifier: [123] }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ TeamIdentifier: ['WRONGTEAM1'] }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ Name: 'Wrong Profile Name' }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ UUID: 'not-a-uuid' }),
      expectSnapshot: false,
    },
    {
      document: makeValidDocument({ ExpirationDate: '2026-05-01T00:00:00Z' }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ ExpirationDate: 12_345 }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ CreationDate: '2026-07-01T00:00:00Z' }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ Platform: ['iOS'] }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ ProvisionedDevices: ['device-1'] }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ ProvisionsAllDevices: false }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({ Entitlements: 'not-an-object' }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({
        Entitlements: {
          'com.apple.application-identifier': `${TEAM_ID}.com.vowen.other`,
          'com.apple.developer.team-identifier': TEAM_ID,
          'keychain-access-groups': [`${TEAM_ID}.*`],
        },
      }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({
        Entitlements: {
          'com.apple.application-identifier': `${TEAM_ID}.com.vowen.app`,
          'com.apple.developer.team-identifier': 'WRONGTEAM1',
          'keychain-access-groups': [`${TEAM_ID}.*`],
        },
      }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({
        Entitlements: {
          'com.apple.application-identifier': `${TEAM_ID}.com.vowen.app`,
          'com.apple.developer.team-identifier': TEAM_ID,
          'keychain-access-groups': [123],
        },
      }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({
        Entitlements: {
          'com.apple.application-identifier': `${TEAM_ID}.com.vowen.app`,
          'com.apple.developer.team-identifier': TEAM_ID,
          'keychain-access-groups': [`${TEAM_ID}.com.vowen.app`],
        },
      }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({
        Entitlements: {
          'com.apple.application-identifier': `${TEAM_ID}.com.vowen.app`,
          'com.apple.developer.team-identifier': TEAM_ID,
          'get-task-allow': true,
          'keychain-access-groups': [`${TEAM_ID}.*`],
        },
      }),
      expectSnapshot: true,
    },
    {
      document: makeValidDocument({
        Entitlements: {
          'com.apple.application-identifier': `${TEAM_ID}.com.vowen.app`,
          'com.apple.developer.team-identifier': TEAM_ID,
          'com.apple.security.get-task-allow': true,
          'keychain-access-groups': [`${TEAM_ID}.*`],
        },
      }),
      expectSnapshot: true,
    },
    {
      certificates: [],
      document: makeValidDocument(),
      expectSnapshot: true,
    },
    {
      certificates: [
        makeValidCertificate({ commonName: 'Apple Development: Vowen' }),
        makeValidCertificate({ organizationalUnit: 'WRONGTEAM1' }),
        makeValidCertificate({ expiresAt: new Date('2026-01-01T00:00:00Z') }),
        makeValidCertificate({ fingerprint: undefined }),
      ],
      document: makeValidDocument(),
      expectSnapshot: true,
    },
    {
      certificates: [makeValidCertificate()],
      document: makeValidDocument(),
      expectSnapshot: true,
      identityFingerprint: 'F'.repeat(40),
    },
  ]

  for (const testCase of invalidCases) {
    assert.throws(
      () =>
        validateDeveloperIdProfileDocument({
          certificates: testCase.certificates ?? [makeValidCertificate()],
          document: testCase.document,
          expected: EXPECTED_CONFIG,
          identityFingerprint: testCase.identityFingerprint,
          now: NOW,
          sha256: SHA256,
          teamId: TEAM_ID,
        }),
      err => {
        if (!(err instanceof DeveloperIdProfileValidationError)) {
          return false
        }
        if (testCase.expectSnapshot) {
          return (
            err.snapshot?.sha256 === SHA256 && err.snapshot.uuid === VALID_UUID
          )
        }
        return err.snapshot === undefined
      },
    )
  }
})

test('inspectDeveloperIdProfile validates input extension, bounded files, and encoded size', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-inspect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const wrongExt = path.join(dir, 'profile.txt')
  writeFileSync(wrongExt, 'hello')
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: wrongExt,
      teamId: TEAM_ID,
    }),
    err =>
      err instanceof DeveloperIdProfileValidationError &&
      /\.provisionprofile extension/u.test(err.message),
  )

  const dirAsProfile = path.join(dir, 'folder.provisionprofile')
  mkdirSync(dirAsProfile)
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: dirAsProfile,
      teamId: TEAM_ID,
    }),
    /not a safe bounded regular file/u,
  )

  const targetFile = path.join(dir, 'target.bin')
  writeFileSync(targetFile, 'cms')
  const symlinkProfile = path.join(dir, 'link.provisionprofile')
  symlinkSync(targetFile, symlinkProfile)
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: symlinkProfile,
      teamId: TEAM_ID,
    }),
    /not a safe bounded regular file/u,
  )

  const rawTooBig = path.join(dir, 'raw-too-big.provisionprofile')
  writeFileSync(rawTooBig, Buffer.alloc(PROFILE_INPUT_MAX_BYTES + 1, 1))
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: rawTooBig,
      teamId: TEAM_ID,
    }),
    /not a safe bounded regular file/u,
  )

  // Raw bytes fit under 48 KiB, but base64 expansion pushes it over 48 KiB.
  const base64TooBig = path.join(dir, 'base64-too-big.provisionprofile')
  writeFileSync(base64TooBig, Buffer.alloc(40 * 1024, 2))
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: base64TooBig,
      teamId: TEAM_ID,
    }),
    err =>
      err instanceof DeveloperIdProfileValidationError &&
      /exceeds 48 KiB/u.test(err.message),
  )
})

test('inspectDeveloperIdProfile rejects invalid CMS, plist, JSON, and non-object documents', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-errors-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const profilePath = path.join(dir, 'test.provisionprofile')
  writeFileSync(profilePath, Buffer.from('fake-cms-bytes'))

  // Omitting `run` uses default `runApplePrivateCommand`, which fails on fake bytes.
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: profilePath,
      teamId: TEAM_ID,
    }),
    err =>
      err instanceof DeveloperIdProfileValidationError &&
      /CMS envelope is invalid/u.test(err.message),
  )

  // plutil failure
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: profilePath,
      run: async (cmd, args) => {
        if (cmd === '/usr/bin/security') {
          const plistOut = args[args.indexOf('-o') + 1]!
          writeFileSync(plistOut, '<plist/>')
          return { code: 0, stdout: '' }
        }
        return { code: 1, stdout: '' }
      },
      teamId: TEAM_ID,
    }),
    err =>
      err instanceof DeveloperIdProfileValidationError &&
      /plist is invalid/u.test(err.message),
  )

  // invalid JSON
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: profilePath,
      run: async (cmd, args) => {
        if (cmd === '/usr/bin/security') {
          writeFileSync(args[args.indexOf('-o') + 1]!, '<plist/>')
          return { code: 0, stdout: '' }
        }
        if (cmd === '/usr/bin/plutil') {
          writeFileSync(args[args.indexOf('-o') + 1]!, '{not-json')
          return { code: 0, stdout: '' }
        }
        return { code: 1, stdout: '' }
      },
      teamId: TEAM_ID,
    }),
    err =>
      err instanceof DeveloperIdProfileValidationError &&
      /plist JSON is invalid/u.test(err.message),
  )

  // non-object JSON
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: profilePath,
      run: async (cmd, args) => {
        if (cmd === '/usr/bin/security') {
          writeFileSync(args[args.indexOf('-o') + 1]!, '<plist/>')
          return { code: 0, stdout: '' }
        }
        if (cmd === '/usr/bin/plutil') {
          writeFileSync(args[args.indexOf('-o') + 1]!, '["not-an-object"]')
          return { code: 0, stdout: '' }
        }
        return { code: 1, stdout: '' }
      },
      teamId: TEAM_ID,
    }),
    err =>
      err instanceof DeveloperIdProfileValidationError &&
      /document is not an object/u.test(err.message),
  )
})

test('inspectDeveloperIdProfile inspects valid profiles with certificates and handles openssl errors', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const rawBytes = Buffer.from('signed-provisioning-profile-payload')
  const profilePath = path.join(dir, 'valid.provisionprofile')
  writeFileSync(profilePath, rawBytes)

  const docWithCerts = makeValidDocument({
    DeveloperCertificates: [
      Buffer.from('bad-cert').toString('base64'),
      Buffer.from('good-cert').toString('base64'),
    ],
  })

  let opensslCall = 0
  const inspected = await inspectDeveloperIdProfile({
    expected: EXPECTED_CONFIG,
    identityFingerprint: FINGERPRINT,
    inputPath: profilePath,
    now: NOW,
    run: async (cmd, args) => {
      if (cmd === '/usr/bin/security') {
        writeFileSync(args[args.indexOf('-o') + 1]!, '<plist/>')
        return { code: 0, stdout: '' }
      }
      if (cmd === '/usr/bin/plutil') {
        writeFileSync(
          args[args.indexOf('-o') + 1]!,
          JSON.stringify(docWithCerts),
        )
        return { code: 0, stdout: '' }
      }
      if (cmd === '/usr/bin/openssl') {
        opensslCall += 1
        if (opensslCall === 1) {
          return { code: 1, stdout: '' }
        }
        return {
          code: 0,
          stdout: [
            `subject=CN=Developer ID Application: Vowen Inc. (${TEAM_ID}), OU=${TEAM_ID}`,
            `SHA1 Fingerprint=${FINGERPRINT}`,
            'notAfter=Jun  1 00:00:00 2028 GMT',
          ].join('\n'),
        }
      }
      return { code: 1, stdout: '' }
    },
    teamId: TEAM_ID,
  })

  assert.equal(opensslCall, 2)
  assert.deepEqual(inspected.bytes, rawBytes)
  assert.equal(inspected.summary.uuid, VALID_UUID)
  assert.equal(inspected.summary.bundleIdentifier, 'com.vowen.app')

  // Document with empty DeveloperCertificates fails certificate validation.
  const docNoCerts = makeValidDocument({ DeveloperCertificates: [] })
  await assert.rejects(
    inspectDeveloperIdProfile({
      expected: EXPECTED_CONFIG,
      inputPath: profilePath,
      now: NOW,
      run: async (cmd, args) => {
        if (cmd === '/usr/bin/security') {
          writeFileSync(args[args.indexOf('-o') + 1]!, '<plist/>')
          return { code: 0, stdout: '' }
        }
        if (cmd === '/usr/bin/plutil') {
          writeFileSync(
            args[args.indexOf('-o') + 1]!,
            JSON.stringify(docNoCerts),
          )
          return { code: 0, stdout: '' }
        }
        return { code: 1, stdout: '' }
      },
      teamId: TEAM_ID,
    }),
    DeveloperIdProfileValidationError,
  )
})

test('exportDeveloperIdProfileSecret rejects in-repo paths and oversized secrets, and writes bounded base64 outside repo', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-profile-export-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fakeRepoRoot = path.join(dir, 'repo')
  mkdirSync(fakeRepoRoot)

  const summary = {
    bundleIdentifier: 'com.vowen.app',
    expiresAt: new Date('2027-06-01T00:00:00Z'),
    name: 'vowen-app Developer ID',
    sha256: SHA256,
    teamId: TEAM_ID,
    uuid: VALID_UUID,
  }

  // Exact repo root path
  await assert.rejects(
    exportDeveloperIdProfileSecret({
      inspected: { bytes: Buffer.from('ok'), summary },
      outputPath: fakeRepoRoot,
      repoRoot: fakeRepoRoot,
    }),
    /must be outside the repository/u,
  )

  // Nested path inside repo root
  await assert.rejects(
    exportDeveloperIdProfileSecret({
      inspected: { bytes: Buffer.from('ok'), summary },
      outputPath: path.join(fakeRepoRoot, 'secret.b64'),
      repoRoot: fakeRepoRoot,
    }),
    /must be outside the repository/u,
  )

  // Oversized base64 payload
  await assert.rejects(
    exportDeveloperIdProfileSecret({
      inspected: { bytes: Buffer.alloc(40 * 1024, 3), summary },
      outputPath: path.join(dir, 'outside', 'too-big.b64'),
      repoRoot: fakeRepoRoot,
    }),
    /exceeds 48 KiB/u,
  )

  // Valid export using default REPO_ROOT (output in os.tmpdir() is outside REPO_ROOT)
  const payload = Buffer.from('valid-profile-bytes')
  const outFile = path.join(dir, 'nested', 'profile.b64')
  const writtenPath = await exportDeveloperIdProfileSecret({
    inspected: { bytes: payload, summary },
    outputPath: outFile,
  })
  assert.equal(writtenPath, path.resolve(outFile))
  assert.equal(readFileSync(writtenPath, 'utf8'), payload.toString('base64'))
  assert.equal(statSync(writtenPath).mode & 0o777, 0o600)
})
