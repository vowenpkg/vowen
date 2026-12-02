import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  commandGroupProblems,
  readCommandMetadata,
  repairSurfaceProblems,
} from '../../../../.vowen/scripts/commands/metadata.mts'
import type { CommandMetadata } from '../../../../.vowen/scripts/commands/metadata.mts'
import { COMMAND_GROUP_METADATA_PATH } from '../../../../.vowen/scripts/commands/types.mts'
import type { CommandGroup } from '../../../../.vowen/scripts/commands/types.mts'

function makeTempRoot(t: test.TestContext, prefix = 'vowen-cmd-meta-'): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function writeMetadataFile(root: string, payload: unknown): void {
  const target = path.join(root, COMMAND_GROUP_METADATA_PATH)
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(payload))
}

function writeVowenConfig(root: string, payload: unknown): void {
  const target = path.join(root, '.config', 'repo', 'vowen.json')
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, JSON.stringify(payload))
}

function makeGroup(overrides: Partial<CommandGroup> = {}): CommandGroup {
  return {
    commands: {
      check: 'lint:check',
      fix: 'lint:fix',
      test: 'lint:test',
      update: 'lint:update',
    },
    sources: ['scripts/vowen/lint'],
    packages: ['oxlint'],
    externalTools: [],
    ...overrides,
  }
}

function makeValidMetadataPayload() {
  return {
    groups: {
      lint: makeGroup(),
    },
    scripts: {
      'lint:check': { body: 'oxlint' },
      'lint:fix': { body: 'oxlint --fix' },
      'lint:test': { body: 'node .vowen/scripts/commands/run.mts lint test' },
      'lint:update': {},
    },
  }
}

test('readCommandMetadata rejects incomplete metadata documents', t => {
  for (const payload of [
    null,
    {},
    { groups: { lint: makeGroup() } },
    { groups: [], scripts: {} },
    { groups: {}, scripts: {} },
  ]) {
    const root = makeTempRoot(t)
    writeMetadataFile(root, payload)
    assert.throws(
      () => readCommandMetadata(root),
      /Command metadata is incomplete at .*command-groups\.generated\.json; run vowen:update/,
    )
  }
})

test('readCommandMetadata validates group input arrays and command implementations', t => {
  for (const badGroup of [
    { ...makeGroup(), sources: 'scripts/vowen/lint' },
    { ...makeGroup(), packages: null },
    { ...makeGroup(), externalTools: {} },
  ]) {
    const root = makeTempRoot(t)
    writeMetadataFile(root, {
      groups: { lint: badGroup },
      scripts: makeValidMetadataPayload().scripts,
    })
    assert.throws(
      () => readCommandMetadata(root),
      /Command metadata has invalid inputs for lint/,
    )
  }

  for (const [mutatedGroup, mutatedScripts, expected] of [
    [
      { ...makeGroup(), commands: undefined },
      makeValidMetadataPayload().scripts,
      /Command metadata has no lint check implementation/,
    ],
    [
      makeGroup({
        commands: {
          check: 'lint:check',
          fix: 42 as unknown as string,
          test: 'lint:test',
          update: 'lint:update',
        },
      }),
      makeValidMetadataPayload().scripts,
      /Command metadata has no lint fix implementation/,
    ],
    [
      makeGroup(),
      {
        'lint:check': { body: 'oxlint' },
        'lint:fix': { body: 'oxlint --fix' },
        'lint:update': {},
      },
      /Command metadata has no lint test implementation/,
    ],
    [
      makeGroup(),
      {
        'lint:check': { body: 'oxlint' },
        'lint:fix': { body: 'oxlint --fix' },
        'lint:test': { body: 'node test.mts' },
        'lint:update': { body: 123 },
      },
      /Command metadata has no lint update implementation/,
    ],
  ] as const) {
    const root = makeTempRoot(t)
    writeMetadataFile(root, {
      groups: { lint: mutatedGroup },
      scripts: mutatedScripts,
    })
    assert.throws(() => readCommandMetadata(root), expected)
  }
})

test('readCommandMetadata registers repository groups and deactivates unmet capability groups', t => {
  const root = makeTempRoot(t)
  writeMetadataFile(root, {
    groups: {
      lint: makeGroup(),
      rust: makeGroup({
        commands: {
          check: 'rust:check',
          fix: 'rust:fix',
          test: 'rust:test',
          update: 'lint:update',
        },
        requires: ['cargo'],
      }),
    },
    scripts: {
      'lint:check': { body: 'oxlint' },
      'lint:fix': { body: 'oxlint --fix' },
      'lint:test': { body: 'node .vowen/scripts/commands/run.mts lint test' },
      'lint:update': {},
      'rust:check': { body: 'cargo check' },
      'rust:fix': { body: 'cargo clippy --fix' },
      'rust:test': { body: 'cargo test' },
    },
  })

  // Without vowen.json, rust is inactive while shared command lint:update stays active.
  const withoutConfig = readCommandMetadata(root)
  assert.deepEqual(Object.keys(withoutConfig.groups), ['lint'])
  assert.deepEqual(withoutConfig.inactiveGroups, ['rust'])
  assert.deepEqual(withoutConfig.inactive, [
    'rust:check',
    'rust:fix',
    'rust:test',
  ])
  assert.deepEqual(withoutConfig.repository, [])
  assert.ok(withoutConfig.scripts['lint:update'])
  assert.equal(withoutConfig.scripts['rust:check'], undefined)

  // With vowen.json registering a repository group and leaving capabilities empty.
  writeVowenConfig(root, {
    scripts: {
      commandGroups: {
        custom: {
          commands: {
            check: 'custom:check',
            fix: 'custom:fix',
            test: 'custom:test',
            update: 'custom:update',
          },
          sources: ['ignored/source'],
          packages: ['ignored-pkg'],
          externalTools: ['ignored-tool'],
          tests: ['test/repo/custom.test.mts'],
        },
      },
    },
  })
  const withRepoGroup = readCommandMetadata(root)
  assert.deepEqual(withRepoGroup.repository, ['custom'])
  assert.deepEqual(withRepoGroup.groups['custom']?.sources, [])
  assert.deepEqual(withRepoGroup.groups['custom']?.packages, [])
  assert.deepEqual(withRepoGroup.groups['custom']?.externalTools, [])
  assert.deepEqual(withRepoGroup.scripts['custom:test'], {
    body: 'node .vowen/scripts/commands/run.mts custom test',
  })
  assert.deepEqual(withRepoGroup.scripts['custom:check'], {})
  assert.deepEqual(withRepoGroup.scripts['custom:fix'], {})
  assert.deepEqual(withRepoGroup.scripts['custom:update'], {})

  // With empty scripts object in vowen.json and cargo capability enabled.
  writeVowenConfig(root, {
    capabilities: { cargo: ['crates/core'] },
    scripts: {},
  })
  const withCargo = readCommandMetadata(root)
  assert.deepEqual(Object.keys(withCargo.groups).toSorted(), ['lint', 'rust'])
  assert.deepEqual(withCargo.inactiveGroups, [])
  assert.deepEqual(withCargo.inactive, [])
})

test('readCommandMetadata rejects repository groups that override vowen groups or commands', t => {
  const overrideRoot = makeTempRoot(t)
  writeMetadataFile(overrideRoot, makeValidMetadataPayload())
  writeVowenConfig(overrideRoot, {
    scripts: {
      commandGroups: {
        lint: {
          commands: {
            check: 'c1',
            fix: 'f1',
            test: 't1',
            update: 'u1',
          },
          sources: [],
          packages: [],
          externalTools: [],
          tests: ['test/repo/lint.test.mts'],
        },
      },
    },
  })
  assert.throws(
    () => readCommandMetadata(overrideRoot),
    /Repository command group overrides vowen group: lint/,
  )

  const conflictRoot = makeTempRoot(t)
  writeMetadataFile(conflictRoot, makeValidMetadataPayload())
  writeVowenConfig(conflictRoot, {
    scripts: {
      commandGroups: {
        custom: {
          commands: {
            check: 'lint:check',
            fix: 'custom:fix',
            test: 'custom:test',
            update: 'custom:update',
          },
          sources: [],
          packages: [],
          externalTools: [],
          tests: ['test/repo/custom.test.mts'],
        },
      },
    },
  })
  assert.throws(
    () => readCommandMetadata(conflictRoot),
    /Repository command conflicts with an existing operation: lint:check/,
  )
})

test('repairSurfaceProblems flags legacy green skill and command surfaces', t => {
  const root = makeTempRoot(t)
  assert.deepEqual(repairSurfaceProblems(root), [])

  const skillsDir = path.join(root, '.claude', 'skills', 'vowen')
  const commandsDir = path.join(root, '.claude', 'commands', 'vowen')
  mkdirSync(skillsDir, { recursive: true })
  mkdirSync(commandsDir, { recursive: true })

  writeFileSync(path.join(skillsDir, 'fix.md'), '# ok')
  writeFileSync(path.join(skillsDir, 'green.md'), '# bad')
  writeFileSync(path.join(skillsDir, 'green-ci-local.md'), '# bad')
  writeFileSync(path.join(commandsDir, 'other.md'), '# ok')
  writeFileSync(path.join(commandsDir, 'get-green.md'), '# bad')
  writeFileSync(path.join(commandsDir, 'greening-ci'), '# bad')

  const found = repairSurfaceProblems(root)
  assert.equal(found.length, 4)
  assert.ok(
    found.includes('Repair surface must route through fix: skills/green.md'),
  )
  assert.ok(
    found.includes(
      'Repair surface must route through fix: skills/green-ci-local.md',
    ),
  )
  assert.ok(
    found.includes(
      'Repair surface must route through fix: commands/get-green.md',
    ),
  )
  assert.ok(
    found.includes(
      'Repair surface must route through fix: commands/greening-ci',
    ),
  )
})

test('commandGroupProblems validates clean metadata and catches source, repository, naming, inactive, and body problems', () => {
  const cleanMetadata: CommandMetadata = {
    groups: {
      lint: makeGroup(),
      custom: {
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
      },
    },
    inactiveGroups: ['rust'],
    inactive: ['rust:check'],
    repository: ['custom', 'missing-repo-group'],
    scripts: {
      'lint:check': { body: 'oxlint' },
      'lint:fix': { body: 'oxlint --fix' },
      'lint:test': { body: 'node .vowen/scripts/commands/run.mts lint test' },
      'lint:update': {},
      'custom:check': {},
      'custom:fix': {},
      'custom:test': {
        body: 'node .vowen/scripts/commands/run.mts custom test',
      },
      'custom:update': {},
    },
  }

  const cleanScripts = {
    'lint:check': 'oxlint',
    'lint:fix': 'oxlint --fix',
    'lint:test': 'node .vowen/scripts/commands/run.mts lint test',
    'lint:update': 'node update-lint.mts',
    'custom:check': 'custom-check-cmd',
    'custom:fix': 'custom-fix-cmd',
    'custom:test': 'node .vowen/scripts/commands/run.mts custom test',
    'custom:update': 'custom-update-cmd',
  }

  assert.deepEqual(
    commandGroupProblems(cleanMetadata, cleanScripts, {
      entryFiles: [
        'scripts/vowen/lint/fix.mts',
        'scripts/vowen/rust/fix.mts',
        'scripts/vowen/lint/check.mts',
      ],
    }),
    [],
  )

  const minimalMetadata: CommandMetadata = {
    groups: {
      lint: makeGroup(),
    },
    scripts: {
      'lint:check': { body: 'oxlint' },
      'lint:fix': { body: 'oxlint --fix' },
      'lint:test': { body: 'node .vowen/scripts/commands/run.mts lint test' },
      'lint:update': {},
    },
  }

  const minimalScripts = {
    'lint:check': 'oxlint',
    'lint:fix': 'oxlint --fix',
    'lint:test': 'node .vowen/scripts/commands/run.mts lint test',
    'lint:update': 'node update-lint.mts',
  }

  assert.deepEqual(commandGroupProblems(minimalMetadata, minimalScripts), [])

  const minimalProblems = commandGroupProblems(
    minimalMetadata,
    { 'lint:check': 'oxlint' },
    { entryFiles: ['scripts/vowen/unknown/fix.mts'] },
  )
  assert.ok(
    minimalProblems.includes('Unregistered command group source: unknown'),
  )

  const problemList = commandGroupProblems(
    cleanMetadata,
    {
      ...cleanScripts,
      'custom:fix': 'node .vowen/scripts/commands/run.mts custom fix',
      'custom:update': 123,
      'ghost:fix': 'node ghost.mts',
      green: 'echo bad',
      'get-green': 'echo bad',
      'lint:green': 'echo bad',
      'rust:check': 'cargo check',
      'lint:check': 'wrong-body',
      'lint:fix': '',
      'lint:test': undefined,
    },
    {
      entryFiles: ['scripts/vowen/orphan/fix.mts'],
    },
  )

  assert.deepEqual(problemList, [
    'Unregistered command group source: orphan',
    'Recursive repository command: custom:fix',
    'Unregistered command group: ghost',
    'Removed command remains: green',
    'Removed command remains: get-green',
    'Removed command remains: lint:green',
    'Inactive command remains: rust:check',
    'lint:check: expected oxlint',
    'lint:fix: expected oxlint --fix',
    'lint:test: expected node .vowen/scripts/commands/run.mts lint test',
    'custom:update: expected undefined',
  ])
})
