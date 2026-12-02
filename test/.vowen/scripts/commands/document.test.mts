import assert from 'node:assert/strict'
import test from 'node:test'
import { serializeCommandMetadata } from '../../../../.vowen/scripts/commands/document.mts'
import type { CommandMetadata } from '../../../../.vowen/scripts/commands/document.mts'

test('serializeCommandMetadata formats metadata JSON with default indentation and trailing newline', () => {
  const metadata: CommandMetadata = {
    groups: {
      lint: {
        commands: {
          check: 'lint:check',
          fix: 'lint:fix',
          test: 'lint:test',
          update: 'lint:update',
        },
        sources: ['scripts/vowen/lint'],
        packages: ['oxlint'],
        externalTools: [],
      },
    },
    inactiveGroups: ['rust'],
    inactive: ['rust:check'],
    repository: ['custom'],
    scripts: {
      'lint:check': { body: 'oxlint' },
      'lint:fix': {},
    },
  }

  const serialized = serializeCommandMetadata(metadata)
  assert.ok(serialized.endsWith('\n'))
  assert.equal(serialized, `${JSON.stringify(metadata, undefined, 2)}\n`)
  assert.deepEqual(JSON.parse(serialized), metadata)
})
