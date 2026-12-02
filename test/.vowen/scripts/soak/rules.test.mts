import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  excludeEntryMatches,
  isSoakExcluded,
  parseSoakRules,
  readSoakRules,
} from '../../../../.vowen/scripts/soak/rules.mts'

describe('soak rules', () => {
  describe('parseSoakRules', () => {
    it('returns zero minutes and empty exclude when keys are absent', () => {
      assert.deepEqual(parseSoakRules(''), { minutes: 0, exclude: [] })
      assert.deepEqual(parseSoakRules('packages:\n  - packages/*\n'), {
        minutes: 0,
        exclude: [],
      })
    })

    it('parses unquoted, quoted, indented, and commented minimumReleaseAge', () => {
      assert.equal(parseSoakRules('minimumReleaseAge: 10080\n').minutes, 10_080)
      assert.equal(
        parseSoakRules("  minimumReleaseAge: '1440' # 1 day\n").minutes,
        1440,
      )
      assert.equal(
        parseSoakRules('minimumReleaseAge: "4320" # 3 days\n').minutes,
        4320,
      )
    })

    it('parses minimumReleaseAgeExclude entries across quotes, comments, CRLF, and stops at next top-level key', () => {
      const yaml = [
        'packages:',
        "  - 'packages/*'",
        '',
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        '  # published: 2026-01-01 | removable: 2026-01-08',
        "  - '@scope/*'",
        '  - "socket-*" # glob comment',
        '  - lodash@4.17.21',
        "  - '@vowen/core@1.0.0' # scoped pin",
        '',
        '  ignoredIndentedCommentOrNote',
        'catalog:',
        "  - 'should-not-be-included'",
        '  lodash: ^4.17.21',
      ].join('\r\n')

      assert.deepEqual(parseSoakRules(yaml), {
        minutes: 10_080,
        exclude: [
          '@scope/*',
          'socket-*',
          'lodash@4.17.21',
          '@vowen/core@1.0.0',
        ],
      })
    })
  })

  describe('readSoakRules', () => {
    it('reads and parses pnpm-workspace.yaml from disk', t => {
      const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-rules-'))
      t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

      const yamlPath = path.join(tmpdir, 'pnpm-workspace.yaml')
      writeFileSync(
        yamlPath,
        [
          'minimumReleaseAge: 10080',
          'minimumReleaseAgeExclude:',
          "  - 'compromise@14.15.1'",
          '',
        ].join('\n'),
      )

      assert.deepEqual(readSoakRules(yamlPath), {
        minutes: 10_080,
        exclude: ['compromise@14.15.1'],
      })
    })
  })

  describe('excludeEntryMatches', () => {
    it('matches prefix globs', () => {
      assert.equal(excludeEntryMatches('@scope/*', '@scope/pkg', '1.0.0'), true)
      assert.equal(
        excludeEntryMatches('@scope/*', '@other/pkg', '1.0.0'),
        false,
      )
      assert.equal(excludeEntryMatches('socket-*', 'socket-cli'), true)
      assert.equal(excludeEntryMatches('socket-*', 'other-cli'), false)
    })

    it('matches bare package names including scoped packages at any version', () => {
      assert.equal(excludeEntryMatches('lodash', 'lodash', '4.17.21'), true)
      assert.equal(excludeEntryMatches('lodash', 'lodash', undefined), true)
      assert.equal(excludeEntryMatches('lodash', 'underscore', '1.0.0'), false)
      assert.equal(
        excludeEntryMatches('@scope/pkg', '@scope/pkg', '2.0.0'),
        true,
      )
      assert.equal(
        excludeEntryMatches('@scope/pkg', '@scope/pkg', undefined),
        true,
      )
      assert.equal(
        excludeEntryMatches('@scope/pkg', '@scope/other', '2.0.0'),
        false,
      )
    })

    it('matches pinned name@version only when both name and version match', () => {
      assert.equal(
        excludeEntryMatches('compromise@14.15.1', 'compromise', '14.15.1'),
        true,
      )
      assert.equal(
        excludeEntryMatches('compromise@14.15.1', 'compromise', '14.15.0'),
        false,
      )
      assert.equal(
        excludeEntryMatches('compromise@14.15.1', 'compromise', undefined),
        false,
      )
      assert.equal(
        excludeEntryMatches('compromise@14.15.1', 'other', '14.15.1'),
        false,
      )
      assert.equal(
        excludeEntryMatches('@scope/pkg@1.2.3', '@scope/pkg', '1.2.3'),
        true,
      )
      assert.equal(
        excludeEntryMatches('@scope/pkg@1.2.3', '@scope/pkg', '1.2.4'),
        false,
      )
    })
  })

  describe('isSoakExcluded', () => {
    it('returns true if any exclude rule matches and false otherwise', () => {
      const exclude = ['@vowen/*', 'lodash', 'compromise@14.15.1']
      assert.equal(isSoakExcluded('@vowen/utils', '0.1.0', exclude), true)
      assert.equal(isSoakExcluded('lodash', undefined, exclude), true)
      assert.equal(isSoakExcluded('compromise', '14.15.1', exclude), true)
      assert.equal(isSoakExcluded('compromise', '14.15.2', exclude), false)
      assert.equal(isSoakExcluded('unknown', '1.0.0', exclude), false)
      assert.equal(isSoakExcluded('lodash', '4.17.21', []), false)
    })
  })
})
