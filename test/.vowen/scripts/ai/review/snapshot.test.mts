import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { reviewSnapshotEntries } from '../../../../../.vowen/scripts/ai/review/snapshot.mts'

const SHA1_A = 'a'.repeat(40)
const SHA1_B = '0123456789abcdef0123456789abcdef01234567'
const SHA256_C = 'f'.repeat(64)

describe('reviewSnapshotEntries', () => {
  it('parses valid blob entries with 100644/100755 modes and 40..64 hex object IDs', () => {
    const entries = reviewSnapshotEntries([
      `100644 blob ${SHA1_A}\tsrc\\App.TS`,
      `100755 blob ${SHA1_B}\tscripts/run.sh`,
      `100644 blob ${SHA256_C}\t.gitignore`,
      `100644 blob ${SHA1_A}\tdocker/Dockerfile`,
      `100644 blob ${SHA1_B}\tMakefile`,
    ])

    assert.deepEqual(entries, [
      { objectId: SHA1_A, path: 'src/App.TS' },
      { objectId: SHA1_B, path: 'scripts/run.sh' },
      { objectId: SHA256_C, path: '.gitignore' },
      { objectId: SHA1_A, path: 'docker/Dockerfile' },
      { objectId: SHA1_B, path: 'Makefile' },
    ])
  })

  it('skips malformed records, unsupported types/modes, and invalid object IDs', () => {
    const entries = reviewSnapshotEntries([
      'no-tab-separator',
      `100644 tree ${SHA1_A}\tsrc/dir`,
      `160000 commit ${SHA1_A}\tvendor/submodule`,
      `120000 blob ${SHA1_A}\tsrc/link.ts`,
      `040000 blob ${SHA1_A}\tsrc/folder.ts`,
      '100644 blob \tsrc/missing-oid.ts',
      `100644 blob ${'a'.repeat(39)}\tsrc/short-oid.ts`,
      `100644 blob ${'a'.repeat(65)}\tsrc/long-oid.ts`,
      `100644 blob ${'A'.repeat(40)}\tsrc/upper-oid.ts`,
      `100644 blob ${'g'.repeat(40)}\tsrc/nonhex-oid.ts`,
    ])

    assert.deepEqual(entries, [])
  })

  it('skips excluded agent directories, prompt files, unsafe paths, and non-source files', () => {
    const entries = reviewSnapshotEntries([
      `100644 blob ${SHA1_A}\t.agents/skills/a.md`,
      `100644 blob ${SHA1_A}\tnested/.claude/settings.json`,
      `100644 blob ${SHA1_A}\t.codex/config.toml`,
      `100644 blob ${SHA1_A}\t.git/hooks/pre-commit.sh`,
      `100644 blob ${SHA1_A}\t.opencode/plugin.ts`,
      `100644 blob ${SHA1_A}\tAGENTS.md`,
      `100644 blob ${SHA1_A}\tdocs/claude.md`,
      `100644 blob ${SHA1_A}\t/etc/passwd.txt`,
      `100644 blob ${SHA1_A}\t../escape.ts`,
      `100644 blob ${SHA1_A}\t.`,
      `100644 blob ${SHA1_A}\tassets/logo.png`,
      `100644 blob ${SHA1_A}\tLICENSE`,
    ])

    assert.deepEqual(entries, [])
  })
})
