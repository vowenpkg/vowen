import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createZipArchive } from '../../../../../.vowen/scripts/artifact/zip.mts'
import type { safeDelete } from '../../../../../.vowen/scripts/fs/safe.mts'
import {
  main,
  parseAppleSigningResultArgs,
  parseAppleSigningResultReceipt,
  validateAppleSigningResultRequest,
  verifyAppleSigningResult,
} from '../../../../../.vowen/scripts/registry/apple/signing-result.mts'

const REPO = 'example-org/vowen-cli'
const SOURCE_SHA = 'a'.repeat(40)
const SERVICE_SHA = 'b'.repeat(40)
const INPUT_FILE_SHA = 'c'.repeat(64)
const INPUT_ARCHIVE_SHA = 'd'.repeat(64)
const CERT_FINGERPRINT = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01'
const TEAM_ID = 'TEAM123456'
const REQUEST_ID = 'req-2026-01'
const RELEASE_ID = 4242
const UPLOADER_ID = 234_652_667

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function makeRequest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1 as const,
    requestId: REQUEST_ID,
    repository: REPO,
    sourceSha: SOURCE_SHA,
    producerRunId: 1001,
    producerRunAttempt: 1,
    inputArtifactId: 2002,
    inputArchiveSha256: INPUT_ARCHIVE_SHA,
    files: [{ path: 'binary' as const, sha256: INPUT_FILE_SHA }],
    profile: 'native-cli' as const,
    destinationDraftReleaseId: RELEASE_ID,
    ...overrides,
  }
}

function makeReceipt(
  outputBytes: Buffer,
  archiveBytes: Buffer,
  overrides: Record<string, unknown> = {},
) {
  return {
    schemaVersion: 1 as const,
    requestId: REQUEST_ID,
    repository: REPO,
    sourceSha: SOURCE_SHA,
    producerRunId: 1001,
    producerRunAttempt: 1,
    inputArtifactId: 2002,
    inputArchiveSha256: INPUT_ARCHIVE_SHA,
    inputFiles: [{ path: 'binary' as const, sha256: INPUT_FILE_SHA }],
    profile: 'native-cli' as const,
    outputArchiveSha256: sha256Hex(archiveBytes),
    outputFiles: [{ path: 'binary', sha256: sha256Hex(outputBytes) }],
    certificateFingerprint: CERT_FINGERPRINT,
    teamId: TEAM_ID,
    service: 'apple-signing' as const,
    serviceSha: SERVICE_SHA,
    serviceRunId: 3003,
    serviceRunAttempt: 1,
    ...overrides,
  }
}

function makeValidFixtures() {
  const binaryBytes = Buffer.concat([
    Buffer.from('cffaedfe', 'hex'),
    Buffer.from('signed-macho-payload'),
  ])
  const archiveBytes = createZipArchive([{ name: 'binary', data: binaryBytes }])
  const receipt = makeReceipt(binaryBytes, archiveBytes)
  const receiptBytes = Buffer.from(JSON.stringify(receipt), 'utf8')
  const request = makeRequest()
  return { archiveBytes, binaryBytes, receipt, receiptBytes, request }
}

function makeAssetRecord(
  id: number,
  name: string,
  bytes: Buffer,
  overrides: Record<string, unknown> = {},
) {
  return {
    id,
    name,
    state: 'uploaded',
    size: bytes.length,
    digest: `sha256:${sha256Hex(bytes)}`,
    uploader: { id: UPLOADER_ID },
    ...overrides,
  }
}

function createHarness(
  fixtures: ReturnType<typeof makeValidFixtures>,
  options: {
    releaseResponse?: Buffer
    commitResponse?: Buffer
    signedAssetBytes?: Buffer
    receiptAssetBytes?: Buffer
    signedAssetOverrides?: Record<string, unknown>
    receiptAssetOverrides?: Record<string, unknown>
    assetsOverride?: unknown[]
    removeTreeShouldThrow?: boolean
  } = {},
) {
  const signedBytes = options.signedAssetBytes ?? fixtures.archiveBytes
  const receiptBytes = options.receiptAssetBytes ?? fixtures.receiptBytes
  const assets = options.assetsOverride ?? [
    makeAssetRecord(
      101,
      `${fixtures.request.requestId}.signed.zip`,
      signedBytes,
      options.signedAssetOverrides,
    ),
    makeAssetRecord(
      102,
      `${fixtures.request.requestId}.receipt.json`,
      receiptBytes,
      options.receiptAssetOverrides,
    ),
  ]

  const api = async (endpoint: string) => {
    if (
      endpoint ===
      `repos/${fixtures.request.repository}/releases/${fixtures.request.destinationDraftReleaseId}`
    ) {
      return (
        options.releaseResponse ??
        Buffer.from(
          JSON.stringify({
            id: fixtures.request.destinationDraftReleaseId,
            draft: true,
            tag_name: 'v1.0.0',
            assets,
          }),
          'utf8',
        )
      )
    }
    if (
      endpoint ===
      `repos/${fixtures.request.repository}/commits/${encodeURIComponent('v1.0.0')}`
    ) {
      return (
        options.commitResponse ??
        Buffer.from(JSON.stringify({ sha: fixtures.request.sourceSha }), 'utf8')
      )
    }
    throw new Error(`Unexpected endpoint: ${endpoint}`)
  }

  const downloads = new Map<string, Buffer>([
    [`repos/${fixtures.request.repository}/releases/assets/101`, signedBytes],
    [`repos/${fixtures.request.repository}/releases/assets/102`, receiptBytes],
  ])

  const stored = new Map<string, Buffer>()
  const download = async (endpoint: string, destination: string) => {
    const payload = downloads.get(endpoint)
    assert.ok(payload, `Unexpected download endpoint: ${endpoint}`)
    stored.set(destination, payload)
  }

  const tempDirs: string[] = []
  return {
    api,
    download,
    environment: {
      GITHUB_TOKEN: 'ghp_test_token',
      GITHUB_REPOSITORY: fixtures.request.repository,
    },
    expectedUploaderId: UPLOADER_ID,
    makeTempDir: async (prefix: string) => {
      const dir = mkdtempSync(prefix)
      tempDirs.push(dir)
      return dir
    },
    readFile: (async (filePath: string) => {
      const hit = stored.get(filePath)
      if (!hit) {
        throw new Error(`Unexpected readFile path: ${filePath}`)
      }
      return hit
    }) as typeof readFile,
    removeTree: (async (dir: string) => {
      rmSync(dir, { recursive: true, force: true })
      if (options.removeTreeShouldThrow) {
        throw new Error('cleanup failed')
      }
    }) as typeof safeDelete,
    verifyOutput: async () => ({
      teamId: TEAM_ID,
      signature: {
        teamId: TEAM_ID,
        verified: true as const,
        hardenedRuntime: true as const,
      },
    }),
    tempDirs,
  }
}

test('validateAppleSigningResultRequest validates all fields and returns null-prototype request', () => {
  const valid = validateAppleSigningResultRequest(makeRequest())
  assert.equal(Object.getPrototypeOf(valid), null)
  assert.equal(valid.requestId, REQUEST_ID)
  assert.equal(Object.getPrototypeOf(valid.files[0]), null)

  for (const nonObj of [null, 'str', 123, []]) {
    assert.throws(
      () => validateAppleSigningResultRequest(nonObj),
      /Signing request must be an object\./u,
    )
  }

  assert.throws(
    () => validateAppleSigningResultRequest(makeRequest({ schemaVersion: 2 })),
    /Signing request schema version is unsupported\./u,
  )
  assert.throws(
    () => validateAppleSigningResultRequest(makeRequest({ requestId: 42 })),
    /Signing request ID is invalid\./u,
  )
  assert.throws(
    () =>
      validateAppleSigningResultRequest(makeRequest({ requestId: '.invalid' })),
    /Apple signing request ID is invalid\./u,
  )
  assert.throws(
    () =>
      validateAppleSigningResultRequest(makeRequest({ profile: 'other-cli' })),
    /Signing request profile is unsupported\./u,
  )

  for (const badBinding of [
    { repository: '' },
    { repository: ' owner/repo ' },
    { sourceSha: 'bad-sha' },
    { sourceSha: { toString: () => SOURCE_SHA } },
    { inputArchiveSha256: 99 },
    { inputArchiveSha256: 'bad-digest' },
  ]) {
    assert.throws(
      () => validateAppleSigningResultRequest(makeRequest(badBinding)),
      /Signing request source binding is invalid\./u,
    )
  }

  for (const badFiles of [
    'not-array',
    [],
    [
      { path: 'binary', sha256: INPUT_FILE_SHA },
      { path: 'binary', sha256: INPUT_FILE_SHA },
    ],
  ]) {
    assert.throws(
      () => validateAppleSigningResultRequest(makeRequest({ files: badFiles })),
      /Signing request file set is invalid\./u,
    )
  }

  assert.throws(
    () => validateAppleSigningResultRequest(makeRequest({ files: ['bad'] })),
    /Signing request file must be an object\./u,
  )

  for (const badFileItem of [
    { path: 'other', sha256: INPUT_FILE_SHA },
    { path: 'binary', sha256: 123 },
    { path: 'binary', sha256: 'short' },
  ]) {
    assert.throws(
      () =>
        validateAppleSigningResultRequest(
          makeRequest({ files: [badFileItem] }),
        ),
      /Signing request file metadata is invalid\./u,
    )
  }

  for (const field of [
    'producerRunId',
    'producerRunAttempt',
    'inputArtifactId',
    'destinationDraftReleaseId',
  ]) {
    for (const badInt of [0, -1, 1.5, '1']) {
      assert.throws(
        () =>
          validateAppleSigningResultRequest(makeRequest({ [field]: badInt })),
        /Signing request workflow identifiers are invalid\./u,
      )
    }
  }
})

test('parseAppleSigningResultReceipt validates size, JSON, fields, and file lists', () => {
  const { binaryBytes, archiveBytes } = makeValidFixtures()
  const baseReceipt = makeReceipt(binaryBytes, archiveBytes)

  assert.throws(
    () => parseAppleSigningResultReceipt(Buffer.alloc(0)),
    /Signing receipt exceeds its byte limit\./u,
  )
  assert.throws(
    () => parseAppleSigningResultReceipt(Buffer.alloc(65_537, 0x61)),
    /Signing receipt exceeds its byte limit\./u,
  )
  assert.throws(
    () => parseAppleSigningResultReceipt(Buffer.from('{bad json', 'utf8')),
    /Signing receipt is not valid JSON\./u,
  )
  assert.throws(
    () => parseAppleSigningResultReceipt(Buffer.from('[]', 'utf8')),
    /Signing receipt must be an object\./u,
  )

  const parsed = parseAppleSigningResultReceipt(
    Buffer.from(JSON.stringify({ ...baseReceipt, app: 'vowen' }), 'utf8'),
  )
  assert.equal(Object.getPrototypeOf(parsed), null)
  assert.equal(parsed.teamId, TEAM_ID)

  assert.throws(
    () =>
      parseAppleSigningResultReceipt(
        Buffer.from(JSON.stringify({ ...baseReceipt, extra: 1 }), 'utf8'),
      ),
    /Signing receipt contains unsupported fields\./u,
  )

  for (const badSource of [
    { schemaVersion: 2 },
    { requestId: 123 },
    { repository: '' },
    { sourceSha: 123 },
    { sourceSha: 'bad' },
    { inputArchiveSha256: 123 },
    { inputArchiveSha256: 'bad' },
    { profile: 'bad' },
  ]) {
    assert.throws(
      () =>
        parseAppleSigningResultReceipt(
          Buffer.from(JSON.stringify({ ...baseReceipt, ...badSource }), 'utf8'),
        ),
      /Signing receipt source metadata is invalid\./u,
    )
  }

  for (const badMeta of [
    { outputArchiveSha256: 123 },
    { outputArchiveSha256: 'bad' },
    { certificateFingerprint: 123 },
    { certificateFingerprint: 'bad' },
    { teamId: 123 },
    { teamId: 'bad' },
    { service: 'other' },
    { serviceSha: 123 },
    { serviceSha: 'bad' },
    { producerRunId: 0 },
    { producerRunAttempt: 0 },
    { inputArtifactId: 0 },
    { serviceRunId: 0 },
    { serviceRunAttempt: 0 },
  ]) {
    assert.throws(
      () =>
        parseAppleSigningResultReceipt(
          Buffer.from(JSON.stringify({ ...baseReceipt, ...badMeta }), 'utf8'),
        ),
      /Signing receipt metadata is invalid\./u,
    )
  }

  for (const badLists of [
    { inputFiles: 'not-array' },
    { outputFiles: 'not-array' },
  ]) {
    assert.throws(
      () =>
        parseAppleSigningResultReceipt(
          Buffer.from(JSON.stringify({ ...baseReceipt, ...badLists }), 'utf8'),
        ),
      /Signing receipt file lists are invalid\./u,
    )
  }

  assert.throws(
    () =>
      parseAppleSigningResultReceipt(
        Buffer.from(
          JSON.stringify({ ...baseReceipt, inputFiles: [1] }),
          'utf8',
        ),
      ),
    /Signing receipt input file must be an object\./u,
  )
  for (const badInputFile of [
    { path: 1, sha256: INPUT_FILE_SHA },
    { path: 'binary', sha256: 1 },
    { path: 'binary', sha256: 'bad' },
  ]) {
    assert.throws(
      () =>
        parseAppleSigningResultReceipt(
          Buffer.from(
            JSON.stringify({ ...baseReceipt, inputFiles: [badInputFile] }),
            'utf8',
          ),
        ),
      /Signing receipt input file is invalid\./u,
    )
  }
  assert.throws(
    () =>
      parseAppleSigningResultReceipt(
        Buffer.from(
          JSON.stringify({
            ...baseReceipt,
            inputFiles: [{ path: 'other', sha256: INPUT_FILE_SHA }],
          }),
          'utf8',
        ),
      ),
    /Signing receipt input file path is invalid\./u,
  )

  assert.throws(
    () =>
      parseAppleSigningResultReceipt(
        Buffer.from(
          JSON.stringify({ ...baseReceipt, outputFiles: [null] }),
          'utf8',
        ),
      ),
    /Signing receipt output file must be an object\./u,
  )
  for (const badOutputFile of [
    { path: 1, sha256: INPUT_FILE_SHA },
    { path: 'binary', sha256: 1 },
    { path: 'binary', sha256: 'bad' },
  ]) {
    assert.throws(
      () =>
        parseAppleSigningResultReceipt(
          Buffer.from(
            JSON.stringify({ ...baseReceipt, outputFiles: [badOutputFile] }),
            'utf8',
          ),
        ),
      /Signing receipt output file is invalid\./u,
    )
  }
})

test('verifyAppleSigningResult succeeds on valid fixtures and swallows cleanup errors', async () => {
  const fixtures = makeValidFixtures()
  const harness = createHarness(fixtures, { removeTreeShouldThrow: true })

  const result = await verifyAppleSigningResult(fixtures.request, harness)
  assert.equal(result.verified, true)
  assert.equal(result.repository, REPO)
  assert.equal(result.requestId, REQUEST_ID)
  assert.equal(result.profile, 'native-cli')
  assert.equal(result.releaseId, RELEASE_ID)
  assert.equal(result.signedArchiveSha256, sha256Hex(fixtures.archiveBytes))
  assert.deepEqual(
    result.outputFiles.map(f => ({ path: f.path, sha256: f.sha256 })),
    [{ path: 'binary', sha256: sha256Hex(fixtures.binaryBytes) }],
  )
  assert.equal(result.signature.teamId, TEAM_ID)
  assert.equal(harness.tempDirs.length, 1)
})

test('verifyAppleSigningResult validates environment and expectedUploaderId', async t => {
  const fixtures = makeValidFixtures()
  const harness = createHarness(fixtures)

  await assert.rejects(
    () =>
      verifyAppleSigningResult(fixtures.request, {
        ...harness,
        environment: { GITHUB_TOKEN: '', GITHUB_REPOSITORY: REPO },
      }),
    /Signing result verification requires the member repository token and matching repository\./u,
  )
  await assert.rejects(
    () =>
      verifyAppleSigningResult(fixtures.request, {
        ...harness,
        environment: { GITHUB_TOKEN: 'tok', GITHUB_REPOSITORY: 'other/repo' },
      }),
    /Signing result verification requires the member repository token and matching repository\./u,
  )
  await assert.rejects(
    () =>
      verifyAppleSigningResult(fixtures.request, {
        ...harness,
        environment: undefined,
        environmentProvider: () => undefined,
      }),
    /Signing result verification requires the member repository token and matching repository\./u,
  )
  await assert.rejects(
    () =>
      verifyAppleSigningResult(fixtures.request, {
        ...harness,
        expectedUploaderId: 0,
      }),
    /Release App uploader identity is not pinned\./u,
  )

  const resultFromProvider = await verifyAppleSigningResult(fixtures.request, {
    ...harness,
    environment: undefined,
    environmentProvider: () => ({
      GITHUB_TOKEN: 'tok',
      GITHUB_REPOSITORY: REPO,
    }),
  })
  assert.equal(resultFromProvider.verified, true)

  const prevToken = process.env['GITHUB_TOKEN']
  const prevRepo = process.env['GITHUB_REPOSITORY']
  t.after(() => {
    if (prevToken === undefined) {
      delete process.env['GITHUB_TOKEN']
    } else {
      process.env['GITHUB_TOKEN'] = prevToken
    }
    if (prevRepo === undefined) {
      delete process.env['GITHUB_REPOSITORY']
    } else {
      process.env['GITHUB_REPOSITORY'] = prevRepo
    }
  })
  process.env['GITHUB_TOKEN'] = 'env-tok'
  process.env['GITHUB_REPOSITORY'] = REPO
  const resultFromProcessEnv = await verifyAppleSigningResult(
    fixtures.request,
    {
      ...harness,
      environment: undefined,
      expectedUploaderId: undefined,
    },
  )
  assert.equal(resultFromProcessEnv.verified, true)
})

test('verifyAppleSigningResult validates GitHub release, commit, and asset metadata', async () => {
  const fixtures = makeValidFixtures()

  const baseRelease = (overrides: Record<string, unknown>) =>
    Buffer.from(
      JSON.stringify({
        id: RELEASE_ID,
        draft: true,
        tag_name: 'v1.0.0',
        assets: [],
        ...overrides,
      }),
      'utf8',
    )

  for (const releaseResponse of [
    Buffer.from('not-json', 'utf8'),
    Buffer.from('[]', 'utf8'),
  ]) {
    await assert.rejects(
      () =>
        verifyAppleSigningResult(
          fixtures.request,
          createHarness(fixtures, { releaseResponse }),
        ),
      /GitHub draft release response/u,
    )
  }

  for (const badRelease of [
    { id: RELEASE_ID + 1 },
    { draft: false },
    { tag_name: '' },
    { tag_name: ' v1.0.0 ' },
    { assets: 'not-array' },
  ]) {
    await assert.rejects(
      () =>
        verifyAppleSigningResult(
          fixtures.request,
          createHarness(fixtures, {
            releaseResponse: baseRelease(badRelease),
          }),
        ),
      /Signing result destination is not the source draft release\./u,
    )
  }

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          commitResponse: Buffer.from('not-json', 'utf8'),
        }),
      ),
    /GitHub draft release commit response is invalid\./u,
  )

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          commitResponse: Buffer.from(
            JSON.stringify({ sha: 'f'.repeat(40) }),
            'utf8',
          ),
        }),
      ),
    /Signing result release tag does not match the request source\./u,
  )

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, { assetsOverride: ['bad-asset'] }),
      ),
    /Release asset must be an object\./u,
  )

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, { assetsOverride: [] }),
      ),
    /Signing result release must contain exactly one .*\.signed\.zip asset\./u,
  )

  const signedAsset = makeAssetRecord(
    101,
    `${REQUEST_ID}.signed.zip`,
    fixtures.archiveBytes,
  )
  const receiptAsset = makeAssetRecord(
    102,
    `${REQUEST_ID}.receipt.json`,
    fixtures.receiptBytes,
  )
  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          assetsOverride: [signedAsset, signedAsset, receiptAsset],
        }),
      ),
    /Signing result release must contain exactly one .*\.signed\.zip asset\./u,
  )

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          signedAssetOverrides: { uploader: 'bad' },
        }),
      ),
    /Release asset uploader must be an object\./u,
  )

  for (const badAsset of [
    { id: 0 },
    { state: 'new' },
    { size: 0 },
    { size: 100 * 1024 * 1024 + 1 },
    { digest: 123 },
    { digest: 'sha256:bad' },
    { uploader: { id: 999 } },
  ]) {
    await assert.rejects(
      () =>
        verifyAppleSigningResult(
          fixtures.request,
          createHarness(fixtures, { signedAssetOverrides: badAsset }),
        ),
      /Signing result .* asset metadata is invalid\./u,
    )
  }

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          signedAssetOverrides: { size: fixtures.archiveBytes.length + 1 },
        }),
      ),
    /Downloaded signing result .* asset digest is invalid\./u,
  )

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          signedAssetOverrides: { digest: `sha256:${'0'.repeat(64)}` },
        }),
      ),
    /Downloaded signing result .* asset digest is invalid\./u,
  )
})

test('verifyAppleSigningResult detects receipt/request mismatches, bad archives, and output verifier mismatches', async () => {
  const fixtures = makeValidFixtures()

  const receiptWithOverrides = (overrides: Record<string, unknown>) =>
    Buffer.from(JSON.stringify({ ...fixtures.receipt, ...overrides }), 'utf8')

  for (const mismatch of [
    { requestId: 'other-req' },
    { repository: 'other/repo' },
    { sourceSha: 'e'.repeat(40) },
    { producerRunId: 999 },
    { producerRunAttempt: 2 },
    { inputArtifactId: 999 },
    { inputArchiveSha256: 'e'.repeat(64) },
    { inputFiles: [] },
    { inputFiles: [{ path: 'binary', sha256: 'e'.repeat(64) }] },
  ]) {
    await assert.rejects(
      () =>
        verifyAppleSigningResult(
          fixtures.request,
          createHarness(fixtures, {
            receiptAssetBytes: receiptWithOverrides(mismatch),
          }),
        ),
      /Signing receipt does not match the producer request\./u,
    )
  }

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          receiptAssetBytes: receiptWithOverrides({
            outputArchiveSha256: '0'.repeat(64),
          }),
        }),
      ),
    /Signed output archive digest does not match the receipt\./u,
  )

  for (const badEntries of [
    [],
    [
      { name: 'binary', data: fixtures.binaryBytes },
      { name: 'extra', data: Buffer.from('x') },
    ],
    [{ name: 'not-binary', data: fixtures.binaryBytes }],
  ]) {
    const badZip = createZipArchive(badEntries)
    await assert.rejects(
      () =>
        verifyAppleSigningResult(
          fixtures.request,
          createHarness(fixtures, {
            signedAssetBytes: badZip,
            receiptAssetBytes: receiptWithOverrides({
              outputArchiveSha256: sha256Hex(badZip),
            }),
          }),
        ),
      /Signed output archive has an unexpected file set\./u,
    )
  }

  await assert.rejects(
    () =>
      verifyAppleSigningResult(
        fixtures.request,
        createHarness(fixtures, {
          receiptAssetBytes: receiptWithOverrides({ outputFiles: [] }),
        }),
      ),
    /Signing receipt output file set is invalid\./u,
  )

  for (const badOutFiles of [
    [{ path: 'other', sha256: sha256Hex(fixtures.binaryBytes) }],
    [{ path: 'binary', sha256: '0'.repeat(64) }],
  ]) {
    await assert.rejects(
      () =>
        verifyAppleSigningResult(
          fixtures.request,
          createHarness(fixtures, {
            receiptAssetBytes: receiptWithOverrides({
              outputFiles: badOutFiles,
            }),
          }),
        ),
      /Signed output file digest does not match the receipt\./u,
    )
  }

  const badTeamHarness = createHarness(fixtures)
  badTeamHarness.verifyOutput = async () => ({
    teamId: 'OTHERTEAM1',
    signature: {
      teamId: 'OTHERTEAM1',
      verified: true,
      hardenedRuntime: true,
    },
  })
  await assert.rejects(
    () => verifyAppleSigningResult(fixtures.request, badTeamHarness),
    /Independent Apple verification does not match the receipt\./u,
  )
})

test('verifyAppleSigningResult exercises defaultAppleSigningOutputVerifier with fake codesign or non-Mach-O', async t => {
  const fixtures = makeValidFixtures()
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'apple-codesign-mock-'))
  t.after(() => rmSync(binDir, { recursive: true, force: true }))

  const codesignPath = path.join(binDir, 'codesign')
  writeFileSync(
    codesignPath,
    `#!/bin/sh
echo "TeamIdentifier=${TEAM_ID}" >&2
echo "CodeDirectory v=20500 size=512 flags=0x10000(runtime) hashes=10+2" >&2
exit 0
`,
    'utf8',
  )
  chmodSync(codesignPath, 0o755)

  const prevPath = process.env['PATH']
  t.after(() => {
    if (prevPath === undefined) {
      delete process.env['PATH']
    } else {
      process.env['PATH'] = prevPath
    }
  })
  process.env['PATH'] = `${binDir}${path.delimiter}${prevPath ?? ''}`

  const defaultHarness = createHarness(fixtures)
  const harnessWithoutVerifyOutput = {
    ...defaultHarness,
    verifyOutput: undefined,
  }

  if (process.platform === 'darwin') {
    const verified = await verifyAppleSigningResult(
      fixtures.request,
      harnessWithoutVerifyOutput,
    )
    assert.equal(verified.verified, true)
    assert.equal(verified.signature.teamId, TEAM_ID)
    assert.equal(verified.signature.hardenedRuntime, true)
  } else {
    await assert.rejects(
      () =>
        verifyAppleSigningResult(fixtures.request, harnessWithoutVerifyOutput),
      /Apple signature verification requires macOS\./u,
    )
  }

  const nonMachoBytes = Buffer.from('plain-text-not-macho')
  const nonMachoZip = createZipArchive([
    { name: 'binary', data: nonMachoBytes },
  ])
  const nonMachoReceipt = Buffer.from(
    JSON.stringify(makeReceipt(nonMachoBytes, nonMachoZip)),
    'utf8',
  )
  const nonMachoHarness = createHarness(fixtures, {
    signedAssetBytes: nonMachoZip,
    receiptAssetBytes: nonMachoReceipt,
  })
  const nonMachoWithoutVerify = {
    ...nonMachoHarness,
    verifyOutput: undefined,
  }
  await assert.rejects(
    () => verifyAppleSigningResult(fixtures.request, nonMachoWithoutVerify),
    process.platform === 'darwin'
      ? /Apple signature binary must be a thin Mach-O file\./u
      : /Apple signature verification requires macOS\./u,
  )
})

test('parseAppleSigningResultArgs accepts --request <path> and rejects invalid options', () => {
  assert.deepEqual(parseAppleSigningResultArgs(['--request', 'req.json']), {
    requestPath: 'req.json',
    usageError: undefined,
  })

  for (const badArgv of [
    [],
    ['--request'],
    ['--other', 'req.json'],
    ['--request', ''],
    ['--request', ' req.json '],
    ['--request', '--json'],
    ['--request', 'req.json', 'extra'],
  ]) {
    const parsed = parseAppleSigningResultArgs(badArgv)
    assert.equal(parsed.requestPath, undefined)
    assert.match(
      parsed.usageError ?? '',
      /Signing result arguments are invalid/u,
    )
  }
})

test('main handles argv, disk request reading, and verification execution', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-signing-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fixtures = makeValidFixtures()
  const requestPath = path.join(dir, 'request.json')
  writeFileSync(requestPath, JSON.stringify(fixtures.request), 'utf8')

  await assert.rejects(
    () => main({ argv: ['--request'] }),
    /Signing result arguments are invalid/u,
  )

  const harness = createHarness(fixtures)
  const resultFromDisk = await main({
    argv: ['--request', requestPath, '--json'],
    dependencies: harness,
  })
  assert.equal(resultFromDisk.exitCode, 0)
  assert.equal(resultFromDisk.data.verified, true)

  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })
  process.argv = ['node', 'signing-result.mts', '--request', requestPath]
  const resultFromProcessArgv = await main({
    dependencies: createHarness(fixtures),
    readRequest: async () => fixtures.request,
  })
  assert.equal(resultFromProcessArgv.exitCode, 0)
  assert.equal(resultFromProcessArgv.data.requestId, REQUEST_ID)
})

test('CLI entrypoint handles --describe, --help, missing args, and mocked execution', t => {
  const scriptPath = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/registry/apple/signing-result.mts',
      import.meta.url,
    ),
  )

  const describeRes = spawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as { description?: string }
  assert.match(manifest.description ?? '', /Apple signing assets and receipt/u)

  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /signing:verify-result/u)

  const missingArgsRes = spawnSync(process.execPath, [scriptPath], {
    encoding: 'utf8',
  })
  assert.equal(missingArgsRes.status, 1)
  assert.match(missingArgsRes.stderr, /Signing result arguments are invalid/u)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'apple-signing-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fixtures = makeValidFixtures()
  const requestPath = path.join(dir, 'request.json')
  writeFileSync(requestPath, JSON.stringify(fixtures.request), 'utf8')
  const archivePath = path.join(dir, 'signed.zip')
  const receiptPath = path.join(dir, 'receipt.json')
  writeFileSync(archivePath, fixtures.archiveBytes)
  writeFileSync(receiptPath, fixtures.receiptBytes)

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'

const sourceSha = ${JSON.stringify(SOURCE_SHA)}
const teamId = ${JSON.stringify(TEAM_ID)}
const archivePath = ${JSON.stringify(archivePath)}
const receiptPath = ${JSON.stringify(receiptPath)}
const releasePayload = ${JSON.stringify({
      id: RELEASE_ID,
      draft: true,
      tag_name: 'v1.0.0',
      assets: [
        makeAssetRecord(101, `${REQUEST_ID}.signed.zip`, fixtures.archiveBytes),
        makeAssetRecord(
          102,
          `${REQUEST_ID}.receipt.json`,
          fixtures.receiptBytes,
        ),
      ],
    })}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/apple/signing-result.mts') &&
      specifier === '../github-dispatch.mts'
    ) {
      return { shortCircuit: true, url: 'mock:github-dispatch' }
    }
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/apple/signing-result.mts') &&
      specifier === './signature.mts'
    ) {
      return { shortCircuit: true, url: 'mock:apple-signature' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { copyFileSync } from 'node:fs'
          export async function requestGithubDispatchApi(endpoint) {
            if (endpoint.includes('/releases/')) {
              return Buffer.from(\${JSON.stringify(JSON.stringify(releasePayload))}, 'utf8')
            }
            return Buffer.from(\${JSON.stringify(JSON.stringify({ sha: sourceSha }))}, 'utf8')
          }
          export async function downloadGithubDispatchApi(endpoint, destination) {
            const source = endpoint.endsWith('/101')
              ? \${JSON.stringify(archivePath)}
              : \${JSON.stringify(receiptPath)}
            copyFileSync(source, destination)
          }
        \`,
      }
    }
    if (url === 'mock:apple-signature') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export async function verifyAppleSignature() {
          return { teamId: \${JSON.stringify(teamId)}, verified: true, hardenedRuntime: true }
        }\`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--request', requestPath, '--json'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_TOKEN: 'cli-token',
        GITHUB_REPOSITORY: REPO,
      },
    },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  const cliOut = JSON.parse(cliRes.stdout) as {
    ok?: boolean
    exitCode?: number
    data?: {
      verified?: boolean
      requestId?: string
    }
  }
  assert.equal(cliOut.ok, true)
  assert.equal(cliOut.exitCode, 0)
  assert.equal(cliOut.data?.verified, true)
  assert.equal(cliOut.data?.requestId, REQUEST_ID)
})
