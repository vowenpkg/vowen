import assert from 'node:assert/strict'
import {
  chmodSync,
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

import { computeFileHash } from '../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/core.mts'
import {
  hashDirectory,
  updateReleaseAssets,
  writeChecksumsFile,
} from '../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/producer.mts'
import { parseHash } from '../../../../../../../.vowen/scripts/crypto/integrity.mts'

test('hashDirectory hashes regular files and skips directories and symlinks', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-producer-hash-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const alphaPath = path.join(dir, 'alpha.tar.gz')
  const betaPath = path.join(dir, 'beta.zip')
  writeFileSync(alphaPath, 'alpha-bytes')
  writeFileSync(betaPath, 'beta-bytes')
  mkdirSync(path.join(dir, 'nested'))
  writeFileSync(path.join(dir, 'nested', 'ignored.txt'), 'nested')
  symlinkSync(alphaPath, path.join(dir, 'alpha-link.tar.gz'))

  const result = await hashDirectory(dir)
  assert.equal(Object.getPrototypeOf(result), null)
  assert.deepEqual(Object.keys(result).toSorted(), ['alpha.tar.gz', 'beta.zip'])
  assert.equal(result['alpha.tar.gz'], await computeFileHash(alphaPath))
  assert.equal(result['beta.zip'], await computeFileHash(betaPath))
})

test('updateReleaseAssets creates a new manifest and updates an existing locked manifest', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-producer-manifest-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const manifestPath = path.join(dir, 'release-assets.json')
  const sampleFile = path.join(dir, 'tool.tar.gz')
  writeFileSync(sampleFile, 'tool-payload')
  const hexHash = await computeFileHash(sampleFile)
  const expectedSri = parseHash(hexHash).sri

  // Missing manifest starts fresh without description when omitted.
  updateReleaseAssets({
    manifestPath,
    tool: 'lief',
    tag: 'lief-v1',
    checksums: {
      'tool.tar.gz': hexHash,
    },
  })

  const created = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.deepEqual(created['lief'], {
    tag: 'lief-v1',
    checksums: {
      'tool.tar.gz': expectedSri,
    },
  })

  // Existing manifest preserves $schema, $comment, and other tool blocks, even when read-only.
  const seeded = {
    $schema: './release-assets.schema.json',
    $comment: 'keep me',
    other: {
      tag: 'other-v0',
      checksums: { 'other.bin': expectedSri },
    },
  }
  writeFileSync(manifestPath, JSON.stringify(seeded, null, 2))
  chmodSync(manifestPath, 0o444)
  t.after(() => {
    try {
      chmodSync(manifestPath, 0o644)
    } catch {
      // Ignore cleanup errors if already removed.
    }
  })

  updateReleaseAssets({
    manifestPath,
    tool: 'opentui',
    tag: 'opentui-v2',
    description: 'OpenTUI native bindings',
    checksums: {
      'opentui.tgz': expectedSri,
    },
  })

  const updated = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.equal(updated['$schema'], './release-assets.schema.json')
  assert.equal(updated['$comment'], 'keep me')
  assert.deepEqual(updated['other'], seeded.other)
  assert.deepEqual(updated['opentui'], {
    description: 'OpenTUI native bindings',
    tag: 'opentui-v2',
    checksums: {
      'opentui.tgz': expectedSri,
    },
  })
})

test('writeChecksumsFile supports alphabetical ordering, custom order with missing entries, quiet mode, and mirror lock', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-producer-write-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const inputDir = path.join(dir, 'artifacts')
  mkdirSync(inputDir)
  const fileA = path.join(inputDir, 'a.bin')
  const fileB = path.join(inputDir, 'b.bin')
  writeFileSync(fileB, 'bravo')
  writeFileSync(fileA, 'alpha')

  const hashA = await computeFileHash(fileA)
  const hashB = await computeFileHash(fileB)

  // Default alphabetical order + logging enabled.
  const defaultOut = path.join(dir, 'checksums-alpha.txt')
  const stderrChunks: string[] = []
  const stderrMock = t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    },
  )

  const returned = await writeChecksumsFile({
    inputDir,
    outputPath: defaultOut,
  })
  assert.equal(returned['a.bin'], hashA)
  assert.equal(returned['b.bin'], hashB)
  assert.equal(
    readFileSync(defaultOut, 'utf8'),
    `${hashA}  a.bin\n${hashB}  b.bin\n`,
  )
  assert.ok(stderrChunks.join('').includes('Wrote 2 checksums'))

  // Custom order with a missing entry logs a warning when quiet is false.
  const customOut = path.join(dir, 'checksums-custom.txt')
  writeFileSync(customOut, 'stale')
  chmodSync(customOut, 0o444)
  t.after(() => {
    try {
      chmodSync(customOut, 0o644)
    } catch {
      // Ignore cleanup errors.
    }
  })

  await writeChecksumsFile({
    inputDir,
    outputPath: customOut,
    order: ['b.bin', 'missing.bin', 'a.bin'],
    quiet: false,
  })
  assert.equal(
    readFileSync(customOut, 'utf8'),
    `${hashB}  b.bin\n${hashA}  a.bin\n`,
  )
  assert.equal(statSync(customOut).mode & 0o777, 0o444)
  assert.ok(
    stderrChunks
      .join('')
      .includes('No file matched ordering entry: missing.bin'),
  )

  // Quiet mode suppresses both info and warn output even with missing entries.
  stderrChunks.length = 0
  const quietOut = path.join(dir, 'checksums-quiet.txt')
  await writeChecksumsFile({
    inputDir,
    outputPath: quietOut,
    order: ['missing.bin', 'a.bin'],
    quiet: true,
  })
  assert.equal(readFileSync(quietOut, 'utf8'), `${hashA}  a.bin\n`)
  assert.equal(stderrChunks.length, 0)

  stderrMock.mock.restore()
})
