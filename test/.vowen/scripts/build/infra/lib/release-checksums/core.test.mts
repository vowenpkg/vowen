import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  computeFileHash,
  getEmbeddedChecksum,
  getEmbeddedChecksums,
  parseChecksums,
  verifyExtractedFiles,
  verifyReleaseChecksum,
} from '../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/core.mts'
import { getDefaultLogger } from '../../../../../../../.vowen/scripts/logger/default.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-checksums-core-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function toSri(
  data: Buffer | string,
  algorithm: 'sha256' | 'sha384' | 'sha512' = 'sha256',
): string {
  const digest = createHash(algorithm).update(data).digest('base64')
  return `${algorithm}-${digest}`
}

function toHex(
  data: Buffer | string,
  algorithm: 'sha256' | 'sha384' | 'sha512' = 'sha256',
): string {
  return createHash(algorithm).update(data).digest('hex')
}

test('computeFileHash hashes files with default sha256 and explicit algorithms', async t => {
  const dir = createTempDir(t)
  const filePath = path.join(dir, 'sample.bin')
  const payload = Buffer.from('hello release checksums\n')
  writeFileSync(filePath, payload)

  assert.equal(await computeFileHash(filePath), toHex(payload, 'sha256'))
  assert.equal(
    await computeFileHash(filePath, 'sha384'),
    toHex(payload, 'sha384'),
  )
  assert.equal(
    await computeFileHash(filePath, 'sha512'),
    toHex(payload, 'sha512'),
  )
})

test('parseChecksums parses valid lines and ignores blanks and invalid lines', () => {
  const h1 = 'a'.repeat(64)
  const h2 = '0123456789abcdef'.repeat(4)
  const content = [
    '',
    '   ',
    '# comment header',
    `${'A'.repeat(64)}  uppercase-ignored.tar.gz`,
    `${'b'.repeat(63)}  too-short.tar.gz`,
    `${h1}  tool-linux-x64.tar.gz`,
    `  ${h2}\tdir/tool-darwin-arm64.tar.gz  `,
    'not-a-checksum-line',
  ].join('\r\n')

  const parsed = parseChecksums(content)
  assert.equal(Object.getPrototypeOf(parsed), null)
  assert.deepEqual(
    { ...parsed },
    {
      'dir/tool-darwin-arm64.tar.gz': h2,
      'tool-linux-x64.tar.gz': h1,
    },
  )
})

test('getEmbeddedChecksums and getEmbeddedChecksum handle missing, invalid, and cached manifests', t => {
  const dir = createTempDir(t)

  // Default manifest resolution when release-assets.json does not exist at repo root.
  assert.equal(getEmbeddedChecksums(), undefined)

  const missingPath = path.join(dir, 'missing.json')
  assert.equal(getEmbeddedChecksums({ manifestPath: missingPath }), undefined)
  assert.equal(
    getEmbeddedChecksum('lief', 'asset.tgz', { manifestPath: missingPath }),
    undefined,
  )

  const invalidPath = path.join(dir, 'invalid.json')
  writeFileSync(invalidPath, '{bad json')
  assert.equal(getEmbeddedChecksums({ manifestPath: invalidPath }), undefined)

  const manifestPath = path.join(dir, 'release-assets.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      broken: { tag: 'broken-v1' },
      lief: {
        checksums: {
          'lief-darwin.tar.gz': 'sha256-abc=',
        },
        tag: 'lief-v1',
      },
    }),
  )

  const loaded = getEmbeddedChecksums({ manifestPath })
  assert.equal(loaded?.['lief']?.tag, 'lief-v1')

  // Remove file on disk to confirm cached value is returned.
  rmSync(manifestPath)
  assert.equal(getEmbeddedChecksums({ manifestPath }), loaded)

  assert.equal(getEmbeddedChecksum('unknown', 'a', { manifestPath }), undefined)
  assert.equal(getEmbeddedChecksum('broken', 'a', { manifestPath }), undefined)
  assert.equal(
    getEmbeddedChecksum('lief', 'missing.tar.gz', { manifestPath }),
    undefined,
  )
  assert.deepEqual(
    getEmbeddedChecksum('lief', 'lief-darwin.tar.gz', { manifestPath }),
    { checksum: 'sha256-abc=', tag: 'lief-v1' },
  )
})

test('verifyExtractedFiles detects missing files, mismatches, and matches', async t => {
  const dir = createTempDir(t)
  const goodPath = path.join(dir, 'bin', 'good.txt')
  const badPath = path.join(dir, 'bad.txt')
  writeFileSync(badPath, 'wrong-bytes')
  const subDir = path.dirname(goodPath)
  await import('node:fs/promises').then(fs =>
    fs.mkdir(subDir, { recursive: true }),
  )
  writeFileSync(goodPath, 'good-bytes')

  const problems = await verifyExtractedFiles(dir, {
    files: {
      'bad.txt': toHex('expected-bytes'),
      'bin/good.txt': toHex('good-bytes'),
      'missing.txt': 'c'.repeat(64),
    },
  })

  assert.deepEqual(problems, [
    `sha256 mismatch: bad.txt (got ${toHex('wrong-bytes')}, want ${toHex('expected-bytes')})`,
    'missing file: missing.txt',
  ])

  const cleanProblems = await verifyExtractedFiles(dir, {
    files: {
      'bin/good.txt': toHex('good-bytes'),
    },
  })
  assert.deepEqual(cleanProblems, [])
})

test('verifyReleaseChecksum handles all five verification outcomes and quiet flag', async t => {
  const dir = createTempDir(t)
  const payload = Buffer.from('verified-binary-payload')
  const filePath = path.join(dir, 'tool.tar.gz')
  writeFileSync(filePath, payload)

  const manifestPath = path.join(dir, 'release-assets.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      emptyTool: {
        checksums: {},
        tag: 'empty-v1',
      },
      mytool: {
        checksums: {
          'bad-pin.tar.gz': 'not-a-valid-pin',
          'good.tar.gz': toSri(payload, 'sha256'),
          'mismatch.tar.gz': toSri('different-payload', 'sha256'),
        },
        tag: 'mytool-v1',
      },
    }),
  )

  const logger = getDefaultLogger()
  const failCalls: unknown[][] = []
  const warnCalls: unknown[][] = []
  t.mock.method(logger, 'fail', (...args: unknown[]) => {
    failCalls.push(args)
    return logger
  })
  t.mock.method(logger, 'warn', (...args: unknown[]) => {
    warnCalls.push(args)
    return logger
  })

  // 1. Valid match.
  const validResult = await verifyReleaseChecksum({
    assetName: 'good.tar.gz',
    filePath,
    manifestPath,
    tool: 'mytool',
  })
  assert.deepEqual(validResult, {
    actual: toHex(payload, 'sha256'),
    expected: toSri(payload, 'sha256'),
    source: 'embedded',
    valid: true,
  })

  // 2. Digest mismatch.
  const mismatchResult = await verifyReleaseChecksum({
    assetName: 'mismatch.tar.gz',
    filePath,
    manifestPath,
    tool: 'mytool',
  })
  assert.deepEqual(mismatchResult, {
    actual: toHex(payload, 'sha256'),
    expected: toSri('different-payload', 'sha256'),
    source: 'embedded',
    valid: false,
  })

  // 3. Malformed pin (loud and quiet).
  failCalls.length = 0
  const malformedLoud = await verifyReleaseChecksum({
    assetName: 'bad-pin.tar.gz',
    filePath,
    manifestPath,
    tool: 'mytool',
  })
  assert.deepEqual(malformedLoud, {
    expected: 'not-a-valid-pin',
    source: 'embedded',
    valid: false,
  })
  assert.equal(failCalls.length, 2)

  failCalls.length = 0
  const malformedQuiet = await verifyReleaseChecksum({
    assetName: 'bad-pin.tar.gz',
    filePath,
    manifestPath,
    quiet: true,
    tool: 'mytool',
  })
  assert.deepEqual(malformedQuiet, malformedLoud)
  assert.equal(failCalls.length, 0)

  // 4. Tool listed, asset missing (loud and quiet).
  failCalls.length = 0
  const missingAssetLoud = await verifyReleaseChecksum({
    assetName: 'other.tar.gz',
    filePath,
    manifestPath,
    tool: 'mytool',
  })
  assert.deepEqual(missingAssetLoud, { source: 'embedded', valid: false })
  assert.equal(failCalls.length, 2)

  failCalls.length = 0
  const missingAssetQuiet = await verifyReleaseChecksum({
    assetName: 'other.tar.gz',
    filePath,
    manifestPath,
    quiet: true,
    tool: 'mytool',
  })
  assert.deepEqual(missingAssetQuiet, { source: 'embedded', valid: false })
  assert.equal(failCalls.length, 0)

  // 5a. Tool unlisted (or empty checksums), allowUnlisted: true (loud and quiet).
  warnCalls.length = 0
  const allowLoud = await verifyReleaseChecksum({
    allowUnlisted: true,
    assetName: 'any.tar.gz',
    filePath,
    manifestPath,
    tool: 'emptyTool',
  })
  assert.deepEqual(allowLoud, { skipped: true, valid: true })
  assert.equal(warnCalls.length, 1)

  warnCalls.length = 0
  const allowQuiet = await verifyReleaseChecksum({
    allowUnlisted: true,
    assetName: 'any.tar.gz',
    filePath,
    manifestPath,
    quiet: true,
    tool: 'unlisted',
  })
  assert.deepEqual(allowQuiet, { skipped: true, valid: true })
  assert.equal(warnCalls.length, 0)

  // 5b. Tool unlisted, fail closed (loud and quiet).
  failCalls.length = 0
  const denyLoud = await verifyReleaseChecksum({
    assetName: 'any.tar.gz',
    filePath,
    manifestPath,
    tool: 'unlisted',
  })
  assert.deepEqual(denyLoud, { skipped: true, valid: false })
  assert.equal(failCalls.length, 1)

  failCalls.length = 0
  const denyQuiet = await verifyReleaseChecksum({
    assetName: 'any.tar.gz',
    filePath,
    manifestPath,
    quiet: true,
    tool: 'unlisted',
  })
  assert.deepEqual(denyQuiet, { skipped: true, valid: false })
  assert.equal(failCalls.length, 0)
})
