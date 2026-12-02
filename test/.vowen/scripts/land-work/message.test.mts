import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { commitMessage } from '../../../../.vowen/scripts/land-work/message.mts'

describe('commitMessage', () => {
  it('formats single-file groups with normalized path fallback or trimmed aiSubject', () => {
    assert.equal(
      commitMessage({
        paths: ['src\\lib\\helper.mts'],
        scope: 'lib',
        type: 'fix',
      }),
      'fix(lib): update src/lib/helper.mts',
    )

    assert.equal(
      commitMessage(
        {
          paths: ['src/lib/helper.mts'],
          scope: 'lib',
          type: 'fix',
        },
        'ignored summary for single-file group',
        '  avoid null deref in helper  ',
      ),
      'fix(lib): avoid null deref in helper',
    )

    assert.equal(
      commitMessage(
        {
          paths: ['README.md'],
          scope: 'docs',
          type: 'docs',
        },
        undefined,
        '   ',
      ),
      'docs(docs): update README.md',
    )
  })

  it('formats multi-file groups with short areas, sorted directory digest, and optional aiSummary/aiSubject', () => {
    const msg = commitMessage({
      paths: [
        'README.md',
        'package.json',
        'src/index.ts',
        'packages/core/src/a.ts',
        'packages/core/src/b.ts',
      ],
      scope: 'core',
      type: 'feat',
    })

    assert.equal(
      msg,
      [
        'feat(core): update (root), core/src, src (5 files)',
        '',
        '- (root): README.md, package.json',
        '- packages/core/src: a.ts, b.ts',
        '- src: index.ts',
      ].join('\n'),
    )

    const withAi = commitMessage(
      {
        paths: ['src/a.ts', 'src/b.ts'],
        scope: 'core',
        type: 'refactor',
      },
      '  Consolidate shared helpers.  ',
      '  merge duplicate core helpers  ',
    )

    assert.equal(
      withAi,
      [
        'refactor(core): merge duplicate core helpers',
        '',
        'Consolidate shared helpers.',
        '',
        '- src: a.ts, b.ts',
      ].join('\n'),
    )

    const whitespaceAi = commitMessage(
      {
        paths: ['src/a.ts', 'src/b.ts'],
        scope: 'core',
        type: 'chore',
      },
      '   ',
      '   ',
    )
    assert.equal(
      whitespaceAi,
      ['chore(core): update src (2 files)', '', '- src: a.ts, b.ts'].join('\n'),
    )
  })

  it('truncates subject areas, per-directory file lists, and directory digest counts at bounds', () => {
    // 10 files in dir01 (exceeds MAX_FILES_PER_DIR = 8) plus 1 file each in dir02..dir21 -> 21 dirs (> MAX_BODY_DIRS = 20, +1 more directory)
    const dir01Files = Array.from(
      { length: 10 },
      (_, idx) => `dir01/file-${String(idx).padStart(2, '0')}.ts`,
    )
    const otherDirs21 = Array.from(
      { length: 20 },
      (_, idx) => `dir${String(idx + 2).padStart(2, '0')}/item.ts`,
    )
    const msg21 = commitMessage({
      paths: [...dir01Files, ...otherDirs21],
      scope: 'repo',
      type: 'chore',
    })
    const [subject21, , ...digestLines21] = msg21.split('\n')
    assert.equal(
      subject21,
      'chore(repo): update dir01, dir02, dir03 +18 more (30 files)',
    )
    assert.equal(digestLines21.length, 21)
    assert.equal(
      digestLines21[0],
      '- dir01: file-00.ts, file-01.ts, file-02.ts, file-03.ts, file-04.ts, file-05.ts, file-06.ts, file-07.ts, +2 more',
    )
    assert.equal(digestLines21[20], '- +1 more directory')

    // 22 dirs -> plural "+2 more directories"
    const dirs22 = Array.from(
      { length: 22 },
      (_, idx) => `area${String(idx + 1).padStart(2, '0')}/f.ts`,
    )
    const msg22 = commitMessage({
      paths: dirs22,
      scope: 'repo',
      type: 'chore',
    })
    const lines22 = msg22.split('\n')
    assert.equal(lines22.at(-1), '- +2 more directories')
  })
})
