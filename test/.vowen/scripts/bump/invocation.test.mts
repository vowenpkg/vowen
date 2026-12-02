import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  BUMP_FLAGS,
  BUMP_USAGE,
  resolveBumpInvocation,
  unrecognizedFlags,
  unrecognizedFlagsMessage,
} from '../../../../.vowen/scripts/bump/invocation.mts'

describe('BUMP_FLAGS and BUMP_USAGE', () => {
  it('lists every accepted flag in BUMP_FLAGS and BUMP_USAGE', () => {
    assert.deepEqual([...BUMP_FLAGS].toSorted(), [
      'dry-run',
      'empty-changelog-entry',
      'help',
      'nightly-version',
      'release-as',
      'write-only',
    ])
    for (const flag of BUMP_FLAGS) {
      assert.match(BUMP_USAGE, new RegExp(`--${flag}\\b`))
    }
  })
})

describe('unrecognizedFlags', () => {
  it('returns empty array when all flags are known or positional', () => {
    assert.deepEqual(unrecognizedFlags([], BUMP_FLAGS), [])
    assert.deepEqual(
      unrecognizedFlags(
        [
          'positional',
          '-',
          '-h',
          '--dry-run',
          '--release-as=patch',
          '--write-only',
          '--empty-changelog-entry',
          'manual note',
          '--nightly-version=1.2.3-nightly.20261128.1',
          '--help',
        ],
        BUMP_FLAGS,
      ),
      [],
    )
  })

  it('collects unknown --flag tokens stripped of =value and stops at --', () => {
    assert.deepEqual(
      unrecognizedFlags(
        ['--dryrun', '--foo=bar', '--=empty', '--dry-run', '--', '--after-sep'],
        BUMP_FLAGS,
      ),
      ['--dryrun', '--foo'],
    )
  })
})

describe('resolveBumpInvocation', () => {
  it('returns usage when --help is passed, even alongside unknown flags', () => {
    assert.deepEqual(resolveBumpInvocation(['--help']), { kind: 'usage' })
    assert.deepEqual(resolveBumpInvocation(['--help', '--bogus']), {
      kind: 'usage',
    })
  })

  it('refuses unrecognized flags before running', () => {
    assert.deepEqual(resolveBumpInvocation(['--dryrun', '--extra=1']), {
      kind: 'refuse',
      unknownFlags: ['--dryrun', '--extra'],
    })
  })

  it('resolves default run options when argv is empty', () => {
    assert.deepEqual(resolveBumpInvocation([]), {
      kind: 'run',
      dryRun: false,
      emptyChangelogEntry: undefined,
      nightlyVersion: undefined,
      releaseAs: undefined,
      writeOnly: false,
    })
  })

  it('resolves all run flags and ignores tokens after --', () => {
    assert.deepEqual(
      resolveBumpInvocation([
        '--dry-run',
        '--write-only',
        '--release-as',
        'patch',
        '--empty-changelog-entry=Docs refresh',
        '--nightly-version',
        '1.2.3-nightly.20261128.1',
        '--',
        '--ignored-flag',
      ]),
      {
        kind: 'run',
        dryRun: true,
        emptyChangelogEntry: 'Docs refresh',
        nightlyVersion: '1.2.3-nightly.20261128.1',
        releaseAs: 'patch',
        writeOnly: true,
      },
    )
  })
})

describe('unrecognizedFlagsMessage', () => {
  it('includes unknown flags and sorted known flags', () => {
    const message = unrecognizedFlagsMessage(['--dryrun', '--bogus'])
    assert.match(message, /--dryrun, --bogus/)
    assert.match(
      message,
      /wanted one of: dry-run, empty-changelog-entry, help, nightly-version, release-as, write-only/,
    )
    assert.match(message, /--help for the full list/)
  })
})
