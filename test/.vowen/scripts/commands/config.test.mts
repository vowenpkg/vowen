import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  commandGroupActive,
  commandMemberConfig,
  validateRepoCommandGroup,
} from '../../../../.vowen/scripts/commands/config.mts'
import type { CommandGroup } from '../../../../.vowen/scripts/commands/types.mts'

function makeGroup(overrides: Partial<CommandGroup> = {}): CommandGroup {
  return {
    commands: {
      check: 'custom:check',
      fix: 'custom:fix',
      test: 'custom:test',
      update: 'custom:update',
    },
    sources: [],
    packages: [],
    externalTools: [],
    tests: ['test/repo/custom.test.mts'],
    ...overrides,
  }
}

test('commandMemberConfig returns empty object when vowen.json is absent', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cmd-config-empty-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.deepEqual(commandMemberConfig(root), {})
})

test('commandMemberConfig parses .config/repo/vowen.json when present', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cmd-config-present-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const configDir = path.join(root, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(
    path.join(configDir, 'vowen.json'),
    JSON.stringify({
      capabilities: { cargo: ['crates/app'] },
      scripts: {
        commandGroups: {
          custom: makeGroup(),
        },
      },
    }),
  )

  const loaded = commandMemberConfig(root)
  assert.deepEqual(loaded.capabilities, { cargo: ['crates/app'] })
  assert.ok(loaded.scripts?.commandGroups?.custom)
})

test('commandGroupActive checks capability requirements against member config', () => {
  const noReq = makeGroup()
  assert.equal(commandGroupActive(noReq, {}), true)

  const emptyReq = makeGroup({ requires: [] })
  assert.equal(commandGroupActive(emptyReq, {}), true)

  const cargoReq = makeGroup({ requires: ['cargo'] })
  assert.equal(commandGroupActive(cargoReq, {}), false)
  assert.equal(
    commandGroupActive(cargoReq, { capabilities: { cargo: [] } }),
    false,
  )
  assert.equal(
    commandGroupActive(cargoReq, { capabilities: { cargo: ['crates/a'] } }),
    true,
  )

  const multiReq = makeGroup({ requires: ['cargo', 'go'] })
  assert.equal(
    commandGroupActive(multiReq, { capabilities: { cargo: ['crates/a'] } }),
    false,
  )
  assert.equal(
    commandGroupActive(multiReq, {
      capabilities: { cargo: ['crates/a'], go: ['cmd/a'] },
    }),
    true,
  )
})

test('validateRepoCommandGroup accepts valid groups and rejects invalid names, shapes, commands, tests, and capabilities', () => {
  assert.doesNotThrow(() =>
    validateRepoCommandGroup(
      'custom-1',
      makeGroup({
        tests: ['test/repo/custom.test.mts', 'test/repo/other.spec.ts'],
        requires: ['cargo', 'cpp', 'go', 'swift'],
      }),
    ),
  )

  assert.throws(
    () => validateRepoCommandGroup('BadName', makeGroup()),
    /Invalid repository command group: BadName/,
  )
  assert.throws(
    () => validateRepoCommandGroup('custom', null as unknown as CommandGroup),
    /Invalid repository command group: custom/,
  )
  assert.throws(
    () =>
      validateRepoCommandGroup('custom', {
        ...makeGroup(),
        commands: undefined as unknown as CommandGroup['commands'],
      }),
    /Invalid repository command group: custom/,
  )
  assert.throws(
    () =>
      validateRepoCommandGroup('custom', {
        ...makeGroup(),
        tests: 'test/a.test.mts' as unknown as string[],
      }),
    /Invalid repository command group: custom/,
  )
  assert.throws(
    () => validateRepoCommandGroup('custom', makeGroup({ tests: [] })),
    /Invalid repository command group: custom/,
  )

  assert.throws(
    () =>
      validateRepoCommandGroup(
        'custom',
        makeGroup({
          commands: {
            check: 'BadCheck',
            fix: 'custom:fix',
            test: 'custom:test',
            update: 'custom:update',
          },
        }),
      ),
    /Missing custom check command/,
  )
  assert.throws(
    () =>
      validateRepoCommandGroup(
        'custom',
        makeGroup({
          commands: {
            check: 'custom:check',
            fix: undefined as unknown as string,
            test: 'custom:test',
            update: 'custom:update',
          },
        }),
      ),
    /Missing custom fix command/,
  )

  for (const badPath of [
    123 as unknown as string,
    'src/custom.test.mts',
    'test//custom.test.mts',
    'test/../custom.test.mts',
    'test\\custom.test.mts',
    'test/custom.mts',
  ]) {
    assert.throws(
      () => validateRepoCommandGroup('custom', makeGroup({ tests: [badPath] })),
      /Invalid custom test path/,
    )
  }

  assert.throws(
    () =>
      validateRepoCommandGroup('custom', {
        ...makeGroup(),
        requires: 'go' as unknown as string[],
      }),
    /Invalid custom capability requirement/,
  )
  assert.throws(
    () =>
      validateRepoCommandGroup('custom', makeGroup({ requires: ['python'] })),
    /Invalid custom capability requirement/,
  )
})
