import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectDeclaredMirrors,
  derivedMirrorGlobs,
  extractMirrorBlock,
  LOCKSTEP_MIRRORS_BEGIN,
  LOCKSTEP_MIRRORS_END,
  mirrorGlob,
  renderMirrorBlock,
  spliceMirrorBlock,
} from '../../../../.vowen/scripts/lockstep/mirror-globs.mts'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-mirror-globs-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('collectDeclaredMirrors returns only file-fork rows with mirror: true', t => {
  const dir = makeTempDir(t)
  const rootPath = path.join(dir, 'lockstep.json')
  const subPath = path.join(dir, 'sub.json')

  writeFileSync(
    subPath,
    JSON.stringify({
      rows: [
        {
          deviations: ['verbatim mirror'],
          forked_at_sha: SHA_B,
          id: 'sub-mirror',
          kind: 'file-fork',
          local: 'conformance/shims/b.mts',
          mirror: true,
          upstream: 'u',
          upstream_path: 'src/b.mts',
        },
      ],
    }),
  )

  writeFileSync(
    rootPath,
    JSON.stringify({
      includes: ['sub.json'],
      rows: [
        {
          id: 'pin-one',
          kind: 'version-pin',
          upgrade_policy: 'locked',
          upstream: 'u',
        },
        {
          deviations: ['adapted'],
          forked_at_sha: SHA_A,
          id: 'non-mirror-default',
          kind: 'file-fork',
          local: 'src/fork1.mts',
          upstream: 'u',
          upstream_path: 'src/fork1.mts',
        },
        {
          deviations: ['adapted explicitly'],
          forked_at_sha: SHA_A,
          id: 'non-mirror-false',
          kind: 'file-fork',
          local: 'src/fork2.mts',
          mirror: false,
          upstream: 'u',
          upstream_path: 'src/fork2.mts',
        },
        {
          deviations: ['verbatim mirror'],
          forked_at_sha: SHA_A,
          id: 'root-mirror',
          kind: 'file-fork',
          local: './conformance/shims/a.mts',
          mirror: true,
          upstream: 'u',
          upstream_path: 'src/a.mts',
        },
      ],
      upstreams: {
        u: { repo: 'https://github.com/org/u', submodule: 'upstream/u' },
      },
    }),
  )

  assert.deepEqual(collectDeclaredMirrors(rootPath), [
    {
      id: 'root-mirror',
      local: './conformance/shims/a.mts',
      sha: SHA_A,
      upstreamPath: 'src/a.mts',
    },
    {
      id: 'sub-mirror',
      local: 'conformance/shims/b.mts',
      sha: SHA_B,
      upstreamPath: 'src/b.mts',
    },
  ])
})

test('mirrorGlob and derivedMirrorGlobs normalize, deduplicate, and sort globs', () => {
  assert.equal(
    mirrorGlob('conformance/shims/a.mts'),
    '**/conformance/shims/a.mts',
  )
  assert.equal(
    mirrorGlob('./conformance/shims/a.mts'),
    '**/conformance/shims/a.mts',
  )
  assert.equal(mirrorGlob('/leading/slash.mts'), '**/leading/slash.mts')
  assert.equal(mirrorGlob('win\\path\\file.mts'), '**/win/path/file.mts')

  assert.deepEqual(derivedMirrorGlobs([]), [])
  assert.deepEqual(
    derivedMirrorGlobs([
      {
        id: 'z',
        local: 'z/file.mts',
        sha: SHA_A,
        upstreamPath: 'z.mts',
      },
      {
        id: 'a1',
        local: './a/file.mts',
        sha: SHA_A,
        upstreamPath: 'a.mts',
      },
      {
        id: 'a2',
        local: 'a/file.mts',
        sha: SHA_A,
        upstreamPath: 'a.mts',
      },
    ]),
    ['**/a/file.mts', '**/z/file.mts'],
  )
})

test('extractMirrorBlock handles missing, inverted, and populated fenced blocks', () => {
  assert.equal(extractMirrorBlock('node_modules/\n'), undefined)
  assert.equal(
    extractMirrorBlock(`${LOCKSTEP_MIRRORS_BEGIN}\n**/a.mts\n`),
    undefined,
  )
  assert.equal(
    extractMirrorBlock(`${LOCKSTEP_MIRRORS_END}\n${LOCKSTEP_MIRRORS_BEGIN}\n`),
    undefined,
  )

  const content = [
    '# top comment',
    LOCKSTEP_MIRRORS_BEGIN,
    '',
    '  # interior comment',
    '  **/a.mts  ',
    '**/b.mts',
    LOCKSTEP_MIRRORS_END,
  ].join('\r\n')
  assert.deepEqual(extractMirrorBlock(content), ['**/a.mts', '**/b.mts'])
})

test('renderMirrorBlock and spliceMirrorBlock append, replace middle, replace EOF, and handle short header', () => {
  const emptyBlock = renderMirrorBlock([])
  assert.equal(
    emptyBlock.includes(`${LOCKSTEP_MIRRORS_BEGIN}\n${LOCKSTEP_MIRRORS_END}`),
    true,
  )

  const twoGlobs = ['**/a.mts', '**/b.mts']
  const rendered = renderMirrorBlock(twoGlobs)
  assert.deepEqual(extractMirrorBlock(rendered), twoGlobs)

  // Appending when no block exists.
  const appended = spliceMirrorBlock('dist/\ncoverage/\n\n', twoGlobs)
  assert.equal(appended, `dist/\ncoverage/\n\n${rendered}\n`)

  // Idempotent replace when block is at EOF.
  assert.equal(spliceMirrorBlock(appended, twoGlobs), appended)

  // Replace when block is followed by more ignore rules.
  const withTrailing = `${appended}tmp/\n`
  const updatedWithTrailing = spliceMirrorBlock(withTrailing, ['**/c.mts'])
  assert.equal(
    updatedWithTrailing,
    `dist/\ncoverage/\n\n${renderMirrorBlock(['**/c.mts'])}\ntmp/\n`,
  )

  // Replace when beginIdx < 5 (headerStart clamps to 0).
  const shortPrefix = `# header\n${LOCKSTEP_MIRRORS_BEGIN}\n**/old.mts\n${LOCKSTEP_MIRRORS_END}\n`
  const replacedShort = spliceMirrorBlock(shortPrefix, ['**/new.mts'])
  assert.equal(replacedShort, `\n\n${renderMirrorBlock(['**/new.mts'])}\n`)
})
