import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyFilenamePrefixGroups,
  findFilenamePrefixGroups,
} from '../../../../.vowen/scripts/naming/prefix-groups.mts'

test('findFilenamePrefixGroups detects sibling prefix groups and filters covered prefixes', () => {
  const groups = findFilenamePrefixGroups([
    'src/foo-bar-one.mts',
    'src/foo-bar-two.mts',
    'src/foo-bar-three.mts',
    'src/foo-baz-one.mts',
    // Same logical module in .d.ts and .ts should count once.
    'src/foo-baz-one.d.ts',
    // Empty token in hyphenation (`--`) is ignored.
    'src/foo--ignored.mts',
    // Non-source file is ignored.
    'src/foo-readme.md',
  ])

  assert.deepEqual(groups, [
    {
      __proto__: null,
      parent: 'src',
      prefix: 'foo',
      files: [
        'src/foo-bar-one.mts',
        'src/foo-bar-three.mts',
        'src/foo-bar-two.mts',
        'src/foo-baz-one.d.ts',
        'src/foo-baz-one.mts',
      ],
      logicalModules: [
        'foo-bar-one',
        'foo-bar-three',
        'foo-bar-two',
        'foo-baz-one',
      ],
      suggestedDirectory: 'src/foo',
      needsNamingReview: true,
      collisions: [],
    },
    {
      __proto__: null,
      parent: 'src',
      prefix: 'foo-bar',
      files: [
        'src/foo-bar-one.mts',
        'src/foo-bar-three.mts',
        'src/foo-bar-two.mts',
      ],
      logicalModules: ['foo-bar-one', 'foo-bar-three', 'foo-bar-two'],
      suggestedDirectory: 'src/foo-bar',
      needsNamingReview: true,
      collisions: [],
    },
  ])
})

test('findFilenamePrefixGroups suppresses outer prefix when fully covered by a deeper group', () => {
  const groups = findFilenamePrefixGroups([
    'src/alpha-beta-one.mts',
    'src/alpha-beta-two.mts',
    'src/alpha-beta-three.mts',
  ])

  assert.equal(groups.length, 1)
  assert.equal(groups[0]?.prefix, 'alpha-beta')
})

test('findFilenamePrefixGroups ignores generated, template-shadowed, check entrypoints, git hooks, and vendored files', () => {
  const groups = findFilenamePrefixGroups([
    // Generated / test / spec
    'src/gen-a.generated.ts',
    'src/gen-b.generated.ts',
    'src/gen-c.generated.ts',
    'src/spec-a.test.ts',
    'src/spec-b.spec.ts',
    'src/spec-c.test.ts',
    // Shadowed by template/base/universal/
    'src/twin-a.mts',
    'src/twin-b.mts',
    'src/twin-c.mts',
    'template/base/universal/src/twin-a.mts',
    'template/base/universal/src/twin-b.mts',
    'template/base/universal/src/twin-c.mts',
    // Direct check entrypoints
    'scripts/vowen/check/chk-a.mts',
    'scripts/vowen/check/chk-b.mts',
    'scripts/vowen/check/chk-c.mts',
    // Git hook entry names
    '.git-hooks/vowen/pre-commit.mts',
    '.git-hooks/vowen/pre-push.mts',
    '.git-hooks/vowen/pre-rebase.mts',
    // node_modules / NEVER_GATED_SEGMENTS (non-build)
    'node_modules/pkg/nm-a.ts',
    'node_modules/pkg/nm-b.ts',
    'node_modules/pkg/nm-c.ts',
    'vendor/vnd-a.ts',
    'vendor/vnd-b.ts',
    'vendor/vnd-c.ts',
  ])

  assert.deepEqual(
    groups.map(group => group.suggestedDirectory),
    ['template/base/universal/src/twin'],
  )
})

test('findFilenamePrefixGroups reports target and directory collisions and includes authored build scripts', () => {
  const groups = findFilenamePrefixGroups([
    'scripts/build/pack-a.mts',
    'scripts/build/pack-b.mts',
    'scripts/build/pack-c.mts',
    'scripts/build/pack',
    'scripts/build/pack/b.mts',
    'scripts/build/other-x.mts',
    'scripts/build/other-y.mts',
    'scripts/build/other-z.mts',
  ])

  assert.deepEqual(
    groups.map(group => ({
      dir: group.suggestedDirectory,
      collisions: group.collisions,
    })),
    [
      {
        dir: 'scripts/build/other',
        collisions: [],
      },
      {
        dir: 'scripts/build/pack',
        collisions: ['scripts/build/pack', 'scripts/build/pack/b.mts'],
      },
    ],
  )
})

test('classifyFilenamePrefixGroups labels new, expanded, and existing groups against baseline', () => {
  const findings = classifyFilenamePrefixGroups(
    [
      'src/new-a.mts',
      'src/new-b.mts',
      'src/new-c.mts',
      'src/exp-a.mts',
      'src/exp-b.mts',
      'src/exp-c.mts',
      'src/exp-d.mts',
      'src/same-a.mts',
      'src/same-b.mts',
      'src/same-c.mts',
    ],
    [
      'src/new-a.mts',
      'src/new-b.mts',
      'src/exp-a.mts',
      'src/exp-b.mts',
      'src/exp-c.mts',
      'src/same-c.mts',
      'src/same-b.mts',
      'src/same-a.mts',
    ],
  )

  assert.deepEqual(
    findings.map(finding => ({
      dir: finding.suggestedDirectory,
      status: finding.status,
      baselineModules: finding.baselineModules,
    })),
    [
      {
        dir: 'src/exp',
        status: 'expanded',
        baselineModules: ['exp-a', 'exp-b', 'exp-c'],
      },
      {
        dir: 'src/new',
        status: 'new',
        baselineModules: ['new-a', 'new-b'],
      },
      {
        dir: 'src/same',
        status: 'existing',
        baselineModules: ['same-a', 'same-b', 'same-c'],
      },
    ],
  )
})
