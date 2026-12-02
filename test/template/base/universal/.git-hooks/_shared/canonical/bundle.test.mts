import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  canonicalBundleBytesMatch,
  canonicalBundleCopyMatches,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/bundle.mts'
import type { CanonicalIndexEntry } from '../../../../../../../template/base/universal/.git-hooks/_shared/canonical/git.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'canonical-bundle-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function initAllowedMemberRepo(
  t: test.TestContext,
  remote = 'https://github.com/example-org/abitious.git',
): string {
  const dir = makeTempDir(t)
  const init = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' })
  assert.equal(init.status, 0, init.stderr)
  const addRemote = spawnSync('git', ['remote', 'add', 'origin', remote], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(addRemote.status, 0, addRemote.stderr)
  return dir
}

function makeEntry(text: string, mode = '100644'): CanonicalIndexEntry {
  return {
    content: Buffer.from(text),
    mode,
    oid: 'a'.repeat(40),
  }
}

test('canonicalBundleBytesMatch validates ref, manifest, scoping, path safety, mode, and sha256', () => {
  const sha = '1'.repeat(40)
  const ref = `vowen-pack-${sha}`
  const content = 'canonical content\n'
  const entry = makeEntry(content)
  const digest = crypto.hash('sha256', entry.content, 'hex')

  const validManifest = {
    capabilityScopedFiles: [{ files: ['other.txt'] }],
    conditionalScopedFiles: undefined,
    files: { 'dir/file.txt': digest },
    shapeScopedFiles: [{ files: ['another.txt'] }],
    templateSha: sha,
  }

  assert.equal(
    canonicalBundleBytesMatch(ref, 'dir/file.txt', entry, validManifest),
    true,
  )

  // Invalid ref format or mismatched templateSha
  assert.equal(
    canonicalBundleBytesMatch('bad-ref', 'dir/file.txt', entry, validManifest),
    false,
  )
  assert.equal(
    canonicalBundleBytesMatch(ref, 'dir/file.txt', entry, {
      ...validManifest,
      templateSha: '2'.repeat(40),
    }),
    false,
  )
  assert.equal(
    canonicalBundleBytesMatch(ref, 'dir/file.txt', entry, null),
    false,
  )

  // Scoped file rejections (non-array group, non-array group.files, file listed in scoped group)
  assert.equal(
    canonicalBundleBytesMatch(ref, 'dir/file.txt', entry, {
      ...validManifest,
      capabilityScopedFiles: 'not-an-array',
    }),
    false,
  )
  assert.equal(
    canonicalBundleBytesMatch(ref, 'dir/file.txt', entry, {
      ...validManifest,
      capabilityScopedFiles: [{ files: 'not-an-array' }],
    }),
    false,
  )
  assert.equal(
    canonicalBundleBytesMatch(ref, 'dir/file.txt', entry, {
      ...validManifest,
      conditionalScopedFiles: [{ files: ['dir/file.txt'] }],
    }),
    false,
  )

  // Unsafe path, non-100644 mode, invalid digest, digest mismatch
  assert.equal(
    canonicalBundleBytesMatch(ref, '../bad.txt', entry, {
      ...validManifest,
      files: { '../bad.txt': digest },
    }),
    false,
  )
  assert.equal(
    canonicalBundleBytesMatch(
      ref,
      'dir/file.txt',
      makeEntry(content, '100755'),
      validManifest,
    ),
    false,
  )
  assert.equal(
    canonicalBundleBytesMatch(ref, 'dir/file.txt', entry, {
      ...validManifest,
      files: { 'dir/file.txt': 'not-hex' },
    }),
    false,
  )
  assert.equal(
    canonicalBundleBytesMatch(
      ref,
      'dir/file.txt',
      makeEntry('modified\n'),
      validManifest,
    ),
    false,
  )
})

test('canonicalBundleCopyMatches rejects disallowed origins, missing/oversized/malformed bundle-applied, and works with injected fetchManifest', t => {
  const nonRepo = makeTempDir(t)
  const entry = makeEntry('hello\n')
  assert.equal(canonicalBundleCopyMatches(nonRepo, 'a.txt', entry), false)

  const member = initAllowedMemberRepo(t)
  // Missing bundle-applied
  assert.equal(canonicalBundleCopyMatches(member, 'a.txt', entry), false)

  const appliedPath = path.join(member, '.cache/vowen/vowen/bundle-applied')
  mkdirSync(path.dirname(appliedPath), { recursive: true })

  // Oversized bundle-applied (> 128 bytes)
  writeFileSync(appliedPath, 'x'.repeat(129), 'utf8')
  assert.equal(canonicalBundleCopyMatches(member, 'a.txt', entry), false)

  // Invalid ref inside bundle-applied
  writeFileSync(appliedPath, 'invalid-ref\n', 'utf8')
  assert.equal(canonicalBundleCopyMatches(member, 'a.txt', entry), false)

  // Valid ref with injected fetchManifest
  const sha = 'a'.repeat(40)
  const ref = `vowen-pack-${sha}`
  writeFileSync(appliedPath, `${ref}\n`, 'utf8')
  const digest = crypto.hash('sha256', entry.content, 'hex')
  assert.equal(
    canonicalBundleCopyMatches(member, 'a.txt', entry, {
      fetchManifest: (m, r) => {
        assert.equal(m, member)
        assert.equal(r, ref)
        return { files: { 'a.txt': digest }, templateSha: sha }
      },
    }),
    true,
  )
})

test('canonicalBundleCopyMatches exercises default fetchManifest script execution and caching', t => {
  const entry = makeEntry('synced bytes\n')
  const digest = crypto.hash('sha256', entry.content, 'hex')

  // 1. Failing proof script (non-zero exit status)
  const failingMember = initAllowedMemberRepo(t)
  const sha1 = 'b'.repeat(40)
  mkdirSync(path.join(failingMember, '.cache/vowen/vowen'), { recursive: true })
  writeFileSync(
    path.join(failingMember, '.cache/vowen/vowen/bundle-applied'),
    `vowen-pack-${sha1}\n`,
    'utf8',
  )
  mkdirSync(path.join(failingMember, '.vowen/scripts/pack'), {
    recursive: true,
  })
  writeFileSync(
    path.join(failingMember, '.vowen/scripts/pack/canonical-proof.mts'),
    'process.exit(1)\n',
    'utf8',
  )
  assert.equal(canonicalBundleCopyMatches(failingMember, 'a.txt', entry), false)

  // 2. Proof script returning mismatched templateSha
  const mismatchMember = initAllowedMemberRepo(t)
  const sha2 = 'c'.repeat(40)
  mkdirSync(path.join(mismatchMember, '.cache/vowen/vowen'), {
    recursive: true,
  })
  writeFileSync(
    path.join(mismatchMember, '.cache/vowen/vowen/bundle-applied'),
    `vowen-pack-${sha2}\n`,
    'utf8',
  )
  mkdirSync(path.join(mismatchMember, '.vowen/scripts/pack'), {
    recursive: true,
  })
  writeFileSync(
    path.join(mismatchMember, '.vowen/scripts/pack/canonical-proof.mts'),
    `console.log(JSON.stringify({ templateSha: '${'d'.repeat(40)}', files: { 'a.txt': '${digest}' } }))\n`,
    'utf8',
  )
  assert.equal(
    canonicalBundleCopyMatches(mismatchMember, 'a.txt', entry),
    false,
  )

  // 3. Proof script returning matching manifest and caching across repeated calls
  const okMember = initAllowedMemberRepo(t)
  const sha3 = 'e'.repeat(40)
  mkdirSync(path.join(okMember, '.cache/vowen/vowen'), { recursive: true })
  writeFileSync(
    path.join(okMember, '.cache/vowen/vowen/bundle-applied'),
    `vowen-pack-${sha3}\n`,
    'utf8',
  )
  mkdirSync(path.join(okMember, '.vowen/scripts/pack'), { recursive: true })
  const scriptPath = path.join(
    okMember,
    '.vowen/scripts/pack/canonical-proof.mts',
  )
  writeFileSync(
    scriptPath,
    `console.log('ignored header')\nconsole.log(JSON.stringify({ templateSha: '${sha3}', files: { 'a.txt': '${digest}' } }))\n`,
    'utf8',
  )
  assert.equal(canonicalBundleCopyMatches(okMember, 'a.txt', entry), true)

  // Replace script with failing one; cached manifest should still return true.
  writeFileSync(scriptPath, 'process.exit(1)\n', 'utf8')
  assert.equal(canonicalBundleCopyMatches(okMember, 'a.txt', entry), true)
})
