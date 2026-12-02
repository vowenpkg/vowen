import assert from 'node:assert/strict'
import test from 'node:test'

import { parseActionsLock } from '../../../../../.vowen/scripts/workflow/actions-lock/parse.mts'

const SHA1_A = 'a'.repeat(40)
const SHA1_B = 'b'.repeat(40)
const SHA256_A = 'c'.repeat(64)

function depYaml(
  key: string,
  options: {
    commit?: string
    hostname?: string
    ownerId?: number | string
    ref?: string
    repoId?: number | string
    uses?: readonly string[]
  } = {},
): string {
  const lines = [`  ${JSON.stringify(key)}:`]
  if (options.hostname !== undefined) {
    lines.push(`    hostname: ${JSON.stringify(options.hostname)}`)
  }
  lines.push(
    `    ref: ${JSON.stringify(options.ref ?? 'v4')}`,
    `    commit: ${JSON.stringify(options.commit ?? `sha1-${SHA1_A}`)}`,
    `    owner_id: ${options.ownerId ?? 1}`,
    `    repo_id: ${options.repoId ?? 10}`,
  )
  if (options.uses !== undefined) {
    lines.push('    uses:')
    for (const child of options.uses) {
      lines.push(`      - ${JSON.stringify(child)}`)
    }
  }
  return lines.join('\n')
}

test('parseActionsLock parses valid v0.0.2 and v0.0.3 lockfiles and normalizes keys', () => {
  const v2 = parseActionsLock(
    [
      'version: v0.0.2',
      'workflows:',
      '  .github/workflows/ci.yaml:',
      '    - Actions/Checkout@v4',
      'dependencies:',
      depYaml('Actions/Checkout@v4'),
    ].join('\n'),
    'github.com',
  )

  assert.equal(v2.version, 'v0.0.2')
  assert.deepEqual(v2.workflows.get('.github/workflows/ci.yaml'), [
    'actions/checkout@v4',
  ])
  assert.deepEqual(v2.dependencies.get('actions/checkout@v4'), {
    key: 'actions/checkout@v4',
    owner: 'Actions',
    repository: 'Checkout',
    ref: 'v4',
    commit: `sha1-${SHA1_A}`,
    hostname: 'github.com',
    ownerId: 1,
    repositoryId: 10,
    uses: [],
  })

  const v3NoDeps = parseActionsLock(
    ['version: v0.0.3', 'workflows: {}'].join('\n'),
    'github.com',
  )
  assert.equal(v3NoDeps.version, 'v0.0.3')
  assert.equal(v3NoDeps.workflows.size, 0)
  assert.equal(v3NoDeps.dependencies.size, 0)

  const v3Diamond = parseActionsLock(
    [
      'version: v0.0.3',
      'workflows:',
      '  .github/workflows/ci.yml:',
      '    - org/root@v1',
      'dependencies:',
      depYaml('org/root@v1', {
        hostname: 'github.com',
        ref: 'v1',
        uses: ['org/left@v1', 'org/right@v1'],
      }),
      depYaml('org/left@v1', {
        ref: 'v1',
        commit: `sha256-${SHA256_A}`,
        uses: ['org/leaf@v1'],
      }),
      depYaml('org/right@v1', {
        ref: 'v1',
        commit: `sha1-${SHA1_B}`,
        uses: ['org/leaf@v1'],
      }),
      depYaml('org/leaf@v1', {
        ref: 'v1',
      }),
    ].join('\n'),
    'github.com',
  )
  assert.equal(v3Diamond.dependencies.size, 4)
  assert.deepEqual(v3Diamond.dependencies.get('org/root@v1')?.uses, [
    'org/left@v1',
    'org/right@v1',
  ])
})

test('parseActionsLock rejects unsupported home hostnames, oversized payloads, and invalid YAML', () => {
  assert.throws(
    () => parseActionsLock('version: v0.0.3\nworkflows: {}\n', ''),
    /unsupported actions\.lock home hostname ""/,
  )
  assert.throws(
    () => parseActionsLock('version: v0.0.3\nworkflows: {}\n', 'ghe.internal'),
    /unsupported actions\.lock home hostname "ghe\.internal"/,
  )

  const oversized = 'a'.repeat(8 * 1024 * 1024 + 1)
  assert.throws(
    () => parseActionsLock(oversized, 'github.com'),
    /actions\.lock exceeds the 8388608-byte size limit/,
  )

  assert.throws(
    () => parseActionsLock('version: [unclosed', 'github.com'),
    /invalid actions\.lock YAML:/,
  )
  assert.throws(
    () => parseActionsLock('version: v0.0.3\nversion: v0.0.3\n', 'github.com'),
    /invalid actions\.lock YAML:/,
  )
})

test('parseActionsLock validates root fields and lockfile versions', () => {
  assert.throws(
    () => parseActionsLock('null', 'github.com'),
    /lockfile must be a mapping/,
  )
  assert.throws(
    () => parseActionsLock('- a', 'github.com'),
    /lockfile must be a mapping/,
  )
  assert.throws(
    () => parseActionsLock('!!set { a: null }', 'github.com'),
    /lockfile must be a plain mapping/,
  )
  assert.throws(
    () =>
      parseActionsLock(
        'version: v0.0.3\nworkflows: {}\nextra: 1\n',
        'github.com',
      ),
    /lockfile has unsupported field "extra"/,
  )
  assert.throws(
    () => parseActionsLock('version: ""\nworkflows: {}\n', 'github.com'),
    /version must be a non-empty trimmed string/,
  )
  assert.throws(
    () =>
      parseActionsLock('version: " v0.0.3 "\nworkflows: {}\n', 'github.com'),
    /version must be a non-empty trimmed string/,
  )
  assert.throws(
    () => parseActionsLock('version: v0.0.1\nworkflows: {}\n', 'github.com'),
    /actions\.lock version v0\.0\.1 is not supported; convert it with gh actions-lock/,
  )
  assert.throws(
    () => parseActionsLock('version: v0.0.4\nworkflows: {}\n', 'github.com'),
    /unsupported actions\.lock version "v0\.0\.4"/,
  )
})

test('parseActionsLock validates workflows mapping, paths, and dependency key lists', () => {
  assert.throws(
    () => parseActionsLock('version: v0.0.3\nworkflows: []\n', 'github.com'),
    /workflows must be a mapping/,
  )

  const badPaths = [
    '.github/workflows//ci.yml',
    '.github/workflows/./ci.yml',
    'workflows/ci.yml',
    '.github/workflows/ci.txt',
    '.github/workflows/ci test.yml',
    '.github/workflows/..',
  ]
  for (const badPath of badPaths) {
    assert.throws(
      () =>
        parseActionsLock(
          `version: v0.0.3\nworkflows:\n  ${JSON.stringify(badPath)}: []\n`,
          'github.com',
        ),
      /invalid workflow path/,
    )
  }

  assert.throws(
    () =>
      parseActionsLock(
        'version: v0.0.3\nworkflows:\n  .github/workflows/ci.yml: bad\n',
        'github.com',
      ),
    /workflow "\.github\/workflows\/ci\.yml" must map to a list of dependency keys/,
  )
  assert.throws(
    () =>
      parseActionsLock(
        'version: v0.0.3\nworkflows:\n  .github/workflows/ci.yml:\n    - 123\n',
        'github.com',
      ),
    /workflow "\.github\/workflows\/ci\.yml" must map to a list of dependency keys/,
  )
  assert.throws(
    () =>
      parseActionsLock(
        'version: v0.0.3\nworkflows:\n  .github/workflows/ci.yml:\n    - ./local\n',
        'github.com',
      ),
    /workflow "\.github\/workflows\/ci\.yml" contains invalid dependency key "\.\/local":/,
  )
})

test('parseActionsLock validates dependencies count, keys, fields, hostnames, and uses', () => {
  assert.throws(
    () =>
      parseActionsLock(
        'version: v0.0.3\nworkflows: {}\ndependencies: []\n',
        'github.com',
      ),
    /dependencies must be a mapping/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        'version: v0.0.3\nworkflows: {}\ndependencies:\n  invalid: {}\n',
        'github.com',
      ),
    /invalid dependency key "invalid":/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('Actions/Checkout@v4'),
          depYaml('actions/checkout@v4'),
        ].join('\n'),
        'github.com',
      ),
    /duplicate dependency key "actions\/checkout@v4"/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        'version: v0.0.3\nworkflows: {}\ndependencies:\n  actions/checkout@v4: 123\n',
        'github.com',
      ),
    /dependency "actions\/checkout@v4" must be a mapping/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          '  actions/checkout@v4:',
          '    extra: 1',
        ].join('\n'),
        'github.com',
      ),
    /dependency "actions\/checkout@v4" has unsupported field "extra"/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('actions/checkout@v4', { commit: 'sha1-nothex' }),
        ].join('\n'),
        'github.com',
      ),
    /dependency "actions\/checkout@v4" has an invalid commit digest/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('actions/checkout@v4', { ownerId: 0 }),
        ].join('\n'),
        'github.com',
      ),
    /actions\/checkout@v4\.owner_id must be a positive safe integer/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('actions/checkout@v4', { repoId: 1.5 }),
        ].join('\n'),
        'github.com',
      ),
    /actions\/checkout@v4\.repo_id must be a positive safe integer/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.2',
          'workflows: {}',
          'dependencies:',
          depYaml('actions/checkout@v4', { hostname: 'github.com' }),
        ].join('\n'),
        'github.com',
      ),
    /dependency "actions\/checkout@v4" cannot set hostname in v0\.0\.2/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('actions/checkout@v4', { hostname: 'github.com/sub' }),
        ].join('\n'),
        'github.com',
      ),
    /dependency "actions\/checkout@v4" has an invalid hostname/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('actions/checkout@v4', { hostname: 'example.com' }),
        ].join('\n'),
        'github.com',
      ),
    /dependency "actions\/checkout@v4" uses unsupported hostname "example\.com"/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          '  actions/checkout@v4:',
          '    ref: v4',
          `    commit: sha1-${SHA1_A}`,
          '    owner_id: 1',
          '    repo_id: 10',
          '    uses: not-a-list',
        ].join('\n'),
        'github.com',
      ),
    /actions\/checkout@v4\.uses must be a list of strings/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          '  actions/checkout@v4:',
          '    ref: v4',
          `    commit: sha1-${SHA1_A}`,
          '    owner_id: 1',
          '    repo_id: 10',
          '    uses:',
          '      - 42',
        ].join('\n'),
        'github.com',
      ),
    /actions\/checkout@v4\.uses must be a list of strings/,
  )
})

test('parseActionsLock rejects too many dependencies', t => {
  const originalKeys = Object.keys
  t.mock.method(Object, 'keys', (value: object) =>
    Object.hasOwn(value, '__many__')
      ? Array.from({ length: 50_001 }, () => '')
      : originalKeys(value),
  )
  const source =
    'version: v0.0.3\nworkflows: {}\ndependencies:\n  __many__: {}\n'
  assert.throws(
    () => parseActionsLock(source, 'github.com'),
    /actions\.lock exceeds the 50000-dependency limit/,
  )
})

test('parseActionsLock validates missing dependencies and dependency cycles', () => {
  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows:',
          '  .github/workflows/ci.yml:',
          '    - actions/checkout@v4',
        ].join('\n'),
        'github.com',
      ),
    /workflow "\.github\/workflows\/ci\.yml" references missing dependency "actions\/checkout@v4"/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('org/a@v1', { ref: 'v1', uses: ['org/missing@v1'] }),
        ].join('\n'),
        'github.com',
      ),
    /dependency "org\/a@v1" references missing dependency "org\/missing@v1"/,
  )

  assert.throws(
    () =>
      parseActionsLock(
        [
          'version: v0.0.3',
          'workflows: {}',
          'dependencies:',
          depYaml('org/a@v1', { ref: 'v1', uses: ['org/b@v1'] }),
          depYaml('org/b@v1', { ref: 'v1', uses: ['org/a@v1'] }),
        ].join('\n'),
        'github.com',
      ),
    /actions\.lock dependency cycle includes "org\/a@v1"/,
  )
})
