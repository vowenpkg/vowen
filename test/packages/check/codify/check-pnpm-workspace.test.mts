import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import YAML from 'yaml'
import {
  checkPnpmWorkspace,
  checkPnpmWorkspaceText,
  checkPnpmWorkspaceWarnings,
  runCheckPnpmWorkspaceCli,
} from '../../../../packages/check/codify/check-pnpm-workspace.mts'
import {
  migratePnpmWorkspaceFile,
  migratePnpmWorkspaceText,
  runMigratePnpmWorkspaceCli,
} from '../../../../packages/check/codify/pnpm-workspace-migrate.mts'

test('checkPnpmWorkspaceText catches duplicate packages, parent traversal, plaintext URLs, and conflicts', () => {
  const clean = [
    '# workspace',
    'packages:',
    '  - packages/*',
    'minimumReleaseAge: 10080',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(clean), [])

  const bad = [
    '<<<<<<< HEAD',
    'packages:',
    '  - packages/*',
    '  - packages/*',
    '  - ../outside/*',
    'overrides:',
    '  foo: http://evil.example/foo.tgz',
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(bad).map(v => v.rule),
    [
      'workspace-conflict-marker',
      'workspace-duplicate-package',
      'workspace-parent-traversal',
      'workspace-plaintext-url',
    ],
  )
})

test('checkPnpmWorkspace runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpmws-'))
  try {
    assert.equal(checkPnpmWorkspace(root).present, false)
    assert.equal(runCheckPnpmWorkspaceCli([], root), 0)

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    )
    assert.equal(runCheckPnpmWorkspaceCli([], root), 0)
    assert.equal(runCheckPnpmWorkspaceCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - ../escape\n',
    )
    assert.equal(runCheckPnpmWorkspaceCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-pnpm-workspace.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkPnpmWorkspace().ok, true)
})

test('checkPnpmWorkspaceText validates pnpm v12.30+ configDependencies, top-level include, and patchedDependencies metadata', () => {
  const valid = [
    'packages:',
    '  - packages/*',
    'configDependencies:',
    "  '@pnpm/security-patches': 1.0.0+sha512-abcdef012345==",
    "  '@vowen/security-patches': '0.1.0+sha256-abcdef012345=='",
    '  pnpm/security-patches:',
    '    version: 1.0.0',
    '    integrity: sha256-abcdef012345==',
    '    include:',
    '      - patchedDependencies',
    '      - overrides',
    'include:',
    "  '@pnpm/security-patches': [patchedDependencies, allowUnusedPatches]",
    "  '@vowen/security-patches':",
    '    - patchedDependencies',
    'patchedDependencies:',
    '  unused: warn',
    '  rules:',
    "    'foo@1.2.3':",
    '      path: patches/repo/foo@1.2.3.patch',
    '      unused: ignore # optional peer dep',
    '      fixes: [GHSA-abcd-efgh-ijkl]',
    "    'bar@2.0.0':",
    '      path: patches/repo/bar@2.0.0.patch',
    '      unused: error',
    '      fixes:',
    '        - GHSA-1234-5678-90ab',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(valid), [])

  const validFlat = [
    'patchedDependencies:',
    "  'foo@1.2.3': patches/repo/foo@1.2.3.patch",
    "  'bar@2.0.0':",
    '    path: patches/repo/bar@2.0.0.patch',
    '    unused: ignore',
    '    fixes: [GHSA-abcd-efgh-ijkl]',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(validFlat), [])

  const validRulesBeforeUnused = [
    'patchedDependencies:',
    '  rules:',
    "    'foo@1.2.3':",
    '      path: ./foo@1.2.3.patch',
    '  unused: ignore',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(validRulesBeforeUnused), [])

  const invalid = [
    'configDependencies:',
    "  '@pnpm/security-patches': 1.0.0",
    "  '@vowen/security-patches':",
    '    version: 1.0.0',
    '    include: []',
    '  bad-inc:',
    '    version: 1.0.0+sha512-ok==',
    '    include:',
    '      - hooks',
    'include:',
    "  '@pnpm/security-patches': []",
    '  bad-top:',
    '    - hooks',
    'patchedDependencies:',
    '  unused: bogus',
    "  'foo@1.2.3':",
    '    path: patches/repo/foo@1.2.3.patch',
    '    unused: skip',
    '    fixes: [CVE-2026-0001]',
    "  'bar@2.0.0':",
    '    path: patches/repo/bar@2.0.0.patch',
    '    fixes: []',
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(invalid).map(v => v.rule),
    [
      'workspace-config-dep-missing-integrity',
      'workspace-config-dep-missing-integrity',
      'workspace-invalid-config-dep-include',
      'workspace-invalid-config-dep-include',
      'workspace-invalid-config-dep-include',
      'workspace-invalid-config-dep-include',
      'workspace-invalid-patched-unused',
      'workspace-invalid-patched-unused',
      'workspace-invalid-patched-unused',
      'workspace-invalid-patch-fixes',
      'workspace-invalid-patch-fixes',
    ],
  )

  // Valid unused mode without patchedDependencies.rules must fail (matches pnpm@12.30.1).
  const unusedWithoutRules = [
    'patchedDependencies:',
    '  unused: ignore',
    "  'foo@1.2.3':",
    '    path: ./foo@1.2.3.patch',
  ].join('\n')
  const unusedWithoutRulesViolations = checkPnpmWorkspaceText(unusedWithoutRules)
  assert.deepEqual(
    unusedWithoutRulesViolations.map(v => v.rule),
    ['workspace-invalid-patched-unused'],
  )
  assert.match(
    unusedWithoutRulesViolations[0]!.message,
    /patchedDependencies\.unused requires patchedDependencies\.rules/u,
  )

  // Mixing direct patch entries with patchedDependencies.rules must fail.
  const mixedRules = [
    'patchedDependencies:',
    '  unused: ignore',
    '  rules:',
    "    'foo@1.2.3': ./foo@1.2.3.patch",
    "  'bar@2.0.0': ./bar@2.0.0.patch",
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(mixedRules).map(v => v.rule),
    ['workspace-invalid-patched-unused'],
  )

  // Inline flow mappings on configDependencies, include, patchedDependencies, rules, and patch entries are validated.
  const flowValid = [
    "configDependencies: { '@vowen/security-patches': '0.1.0+sha512-abcdef==' }",
    "include: { '@vowen/security-patches': [patchedDependencies], './patches/local.yaml': [patchedDependencies] }",
    "patchedDependencies: { unused: ignore, rules: { 'foo@1.2.3': { path: ./foo.patch, fixes: [GHSA-abcd-efgh-ijkl] } } }",
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(flowValid), [])

  const flowInvalid = [
    "configDependencies: { '@vowen/security-patches': 0.1.0 }",
    "include: { '@vowen/security-patches': [hooks], '../outside.yaml': [patchedDependencies] }",
    'patchedDependencies:',
    '  unused: ignore',
    '  rules:',
    "    'foo@1.2.3': { path: ./foo.patch, unused: bogus, fixes: [BAD-ID] }",
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(flowInvalid).map(v => v.rule),
    [
      'workspace-config-dep-missing-integrity',
      'workspace-invalid-config-dep-include',
      'workspace-parent-traversal',
      'workspace-invalid-patched-unused',
      'workspace-invalid-patch-fixes',
    ],
  )

  // Non-mapping patchedDependencies.rules (scalar or sequence) must fail.
  const nonMapRules = [
    'patchedDependencies:',
    '  unused: ignore',
    '  rules: bogus',
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(nonMapRules).map(v => v.rule),
    ['workspace-invalid-patched-unused'],
  )
})

test('checkPnpmWorkspaceText handles inline comments on object headers, multi-line flow arrays, zero-indented bullets, and quoted keys', () => {
  const complexValid = [
    'configDependencies: # security patch packs',
    "  '@pnpm/security-patches': 1.0.0+sha512-abcdef012345== # static patches only",
    "  'pnpm/extra-patches':",
    '    integrity: sha384-abcdef012345==',
    'include: # static includes',
    "  '@pnpm/security-patches': [",
    '    patchedDependencies, # allow security patches',
    '  ]',
    "  'pnpm/extra-patches':",
    '  - patchedDependencies',
    'patchedDependencies: # local compatibility and security patches',
    "  'foo:sub#1@1.2.3': # security patch",
    '    path: patches/repo/foo@1.2.3.patch',
    '    unused: ignore',
    '    fixes: [GHSA-abcd-efgh-ijkl] # tracks [CVE-2026-0001]',
    "  'bar@2.0.0':",
    '    path: patches/repo/bar@2.0.0.patch',
    '    fixes: [',
    '      GHSA-1234-5678-90ab,',
    '    ]',
    "  'baz@3.0.0':",
    '    path: patches/repo/baz@3.0.0.patch',
    '    fixes:',
    '    - GHSA-9876-5432-10fe',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(complexValid), [])

  const complexInvalid = [
    'configDependencies:',
    "  '@pnpm/security-patches': 1.0.0 # unverified",
    'include:',
    "  '@pnpm/security-patches': [",
    '    hooks,',
    '  ]',
    'patchedDependencies:',
    "  'foo@1.0.0':",
    '    path: patches/repo/foo@1.0.0.patch',
    '    fixes: [',
    '      BAD-ID,',
    '    ]',
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(complexInvalid).map(v => v.rule),
    [
      'workspace-config-dep-missing-integrity',
      'workspace-invalid-config-dep-include',
      'workspace-invalid-patch-fixes',
    ],
  )
})

test('checkPnpmWorkspaceText and checkPnpmWorkspaceWarnings validate pnpm 13-ready virtualStoreType and :peer overrides', () => {
  const pnpm13Ready = [
    'packages:',
    '  - packages/*',
    'virtualStoreType: global',
    'overrides:',
    "  'typescript:peer': '5 || 6 || 7'",
    "  'some-pkg>react:peer': '^18 || ^19'",
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(pnpm13Ready), [])
  assert.deepEqual(checkPnpmWorkspaceWarnings(pnpm13Ready), [])

  const projectStore = 'virtualStoreType: project # explicit project store\n'
  assert.deepEqual(checkPnpmWorkspaceText(projectStore), [])
  assert.deepEqual(checkPnpmWorkspaceWarnings(projectStore), [])

  const invalidLocal = 'virtualStoreType: local\n'
  assert.deepEqual(
    checkPnpmWorkspaceText(invalidLocal).map(v => v.rule),
    ['workspace-invalid-virtual-store-type'],
  )

  const badStoreType = 'virtualStoreType: invalid-mode\n'
  assert.deepEqual(
    checkPnpmWorkspaceText(badStoreType).map(v => v.rule),
    ['workspace-invalid-virtual-store-type'],
  )

  const conflict = [
    'enableGlobalVirtualStore: true',
    'virtualStoreType: global',
  ].join('\n')
  assert.deepEqual(
    checkPnpmWorkspaceText(conflict).map(v => v.rule),
    ['workspace-conflicting-virtual-store'],
  )

  const legacyCompat = [
    'packages:',
    '  - packages/*',
    'enableGlobalVirtualStore: true',
    'peerDependencyRules:',
    '  allowedVersions:',
    "    typescript: '5 || 6'",
    'configDependencies:',
    "  '@example/rules': 1.0.0+sha512-abcdef012345==",
    'include:',
    "  '@example/rules': [peerDependencyRules, overrides]",
  ].join('\n')
  // Legacy settings remain compatible (zero hard violations) while emitting deprecation warnings.
  assert.deepEqual(checkPnpmWorkspaceText(legacyCompat), [])
  assert.deepEqual(
    checkPnpmWorkspaceWarnings(legacyCompat).map(w => w.rule),
    [
      'workspace-deprecated-global-virtual-store',
      'workspace-deprecated-peer-dependency-rules',
      'workspace-deprecated-peer-dependency-rules',
    ],
  )
  assert.match(
    checkPnpmWorkspaceWarnings('enableGlobalVirtualStore: false\n')[0]!.message,
    /virtualStoreType: project/u,
  )
})

test('checkPnpmWorkspaceWarnings flags pnpm 13-removed settings and $var override refs', () => {
  const removed = [
    'packages:',
    '  - packages/*',
    'allowBuilds:',
    '  node-pty: true',
    'onlyBuiltDependencies:',
    '  - esbuild',
    'overrides:',
    '  foo: $foo',
  ].join('\n')
  assert.deepEqual(checkPnpmWorkspaceText(removed), [])
  assert.deepEqual(
    checkPnpmWorkspaceWarnings(removed).map(w => w.rule),
    [
      'workspace-deprecated-pnpm13-setting',
      'workspace-deprecated-pnpm13-setting',
      'workspace-deprecated-override-var',
    ],
  )
})

test('migratePnpmWorkspaceText rewrites allowBuilds, enableGlobalVirtualStore, and injects pnpm 13 defaults idempotently', () => {
  const legacy = [
    'packages:',
    '  - packages/*',
    'enableGlobalVirtualStore: true # keep comment',
    'allowBuilds:',
    '  # Native binding comment',
    "  '@swc/core': true",
    '  esbuild: false # disabled',
    '',
    '# Next section comment',
    'saveTypes: true',
    '',
  ].join('\n')

  const res = migratePnpmWorkspaceText(legacy)
  assert.equal(res.changed, true)
  assert.deepEqual(res.changes, [
    'enableGlobalVirtualStore->virtualStoreType:global',
    'allowBuilds->permissions',
    'inject:autoDedupe',
    'inject:failIfNoMatch',
    'inject:lockfile.includeResolutionSettings',
  ])
  assert.match(res.updated, /^virtualStoreType: global # keep comment$/mu)
  assert.match(
    res.updated,
    /^permissions:\n {2}# Native binding comment\n {2}'@swc\/core':\n {4}build: true\n {2}esbuild:\n {4}build: false # disabled\n\n# Next section comment\nsaveTypes: true/mu,
  )
  assert.match(res.updated, /^autoDedupe: true$/mu)
  assert.match(res.updated, /^failIfNoMatch: true$/mu)
  assert.match(res.updated, /^lockfile:\n {2}includeResolutionSettings: true$/mu)
  assert.deepEqual(checkPnpmWorkspaceText(res.updated), [])
  assert.deepEqual(checkPnpmWorkspaceWarnings(res.updated), [])

  // Strictly idempotent on second run
  const second = migratePnpmWorkspaceText(res.updated)
  assert.equal(second.changed, false)
  assert.equal(second.updated, res.updated)
  assert.deepEqual(second.changes, [])
})

test('migratePnpmWorkspaceText handles merge into existing permissions, flow allowBuilds, false global store, conflict removal, and existing lockfile block', () => {
  const existingPerms = [
    'enableGlobalVirtualStore: false',
    'virtualStoreType: project',
    'permissions:',
    '  node-pty:',
    '    build: true',
    'allowBuilds: { node-pty: false, esbuild: true }',
    'lockfile:',
    '  format: yaml',
    'autoDedupe: false',
    'failIfNoMatch: false',
    '',
  ].join('\n')

  const merged = migratePnpmWorkspaceText(existingPerms)
  assert.equal(merged.changed, true)
  assert.doesNotMatch(merged.updated, /^enableGlobalVirtualStore:/mu)
  assert.doesNotMatch(merged.updated, /^allowBuilds:/mu)
  assert.match(merged.updated, /^ {2}esbuild:\n {4}build: true$/mu)
  // Existing node-pty permission is preserved without duplicate
  assert.equal(merged.updated.match(/node-pty:/gu)?.length, 1)
  assert.match(
    merged.updated,
    /^lockfile:\n {2}format: yaml\n {2}includeResolutionSettings: true$/mu,
  )
  // Explicit false defaults are respected
  assert.match(merged.updated, /^autoDedupe: false$/mu)
  assert.match(merged.updated, /^failIfNoMatch: false$/mu)
  assert.deepEqual(checkPnpmWorkspaceText(merged.updated), [])
  assert.deepEqual(checkPnpmWorkspaceWarnings(merged.updated), [])

  // Empty allowBuilds and enableGlobalVirtualStore: false without virtualStoreType
  const emptyAndFalse = [
    'enableGlobalVirtualStore: false',
    'allowBuilds: {}',
    'lockfile: {}',
  ].join('\n')
  const res2 = migratePnpmWorkspaceText(emptyAndFalse)
  assert.match(res2.updated, /^virtualStoreType: project$/mu)
  assert.doesNotMatch(res2.updated, /^allowBuilds:/mu)
  assert.match(res2.updated, /^lockfile:\n {2}includeResolutionSettings: true$/mu)
  assert.equal(migratePnpmWorkspaceText(res2.updated).changed, false)

  // CLI and file helper edge cases
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-migrate-'))
  try {
    assert.equal(migratePnpmWorkspaceFile(root).present, false)
    assert.equal(runMigratePnpmWorkspaceCli([], root), 0)
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'allowBuilds:\n  esbuild: true\n',
    )
    assert.equal(runMigratePnpmWorkspaceCli(['--dry-run'], root), 0)
    assert.match(
      readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8'),
      /^allowBuilds:/mu,
    )
    assert.equal(runMigratePnpmWorkspaceCli(['--json'], root), 0)
    assert.match(
      readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8'),
      /^permissions:/mu,
    )
    assert.equal(runMigratePnpmWorkspaceCli([], root), 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('migratePnpmWorkspaceText preserves valid YAML on scalar lockfile, flow permissions, invalid flow allowBuilds, 4-space indent, and existing permission blocks without build', () => {
  // lockfile: false stays valid and untouched (lockfile explicitly disabled)
  const lockFalse = migratePnpmWorkspaceText('lockfile: false\n')
  assert.deepEqual(YAML.parse(lockFalse.updated), {
    lockfile: false,
    autoDedupe: true,
    failIfNoMatch: true,
  })
  assert.equal(migratePnpmWorkspaceText(lockFalse.updated).changed, false)

  // lockfile: true expands cleanly to block mapping
  const lockTrue = migratePnpmWorkspaceText('lockfile: true\n')
  assert.deepEqual(YAML.parse(lockTrue.updated), {
    lockfile: { includeResolutionSettings: true },
    autoDedupe: true,
    failIfNoMatch: true,
  })
  assert.equal(migratePnpmWorkspaceText(lockTrue.updated).changed, false)

  // permissions: {} + allowBuilds expands to valid YAML block
  const flowEmptyPerms = migratePnpmWorkspaceText(
    'permissions: {}\nallowBuilds:\n  esbuild: true\n',
  )
  assert.deepEqual(YAML.parse(flowEmptyPerms.updated), {
    permissions: { esbuild: { build: true } },
    autoDedupe: true,
    failIfNoMatch: true,
    lockfile: { includeResolutionSettings: true },
  })
  assert.equal(migratePnpmWorkspaceText(flowEmptyPerms.updated).changed, false)

  // Malformed flow allowBuilds does not silently drop entries
  const badFlow = migratePnpmWorkspaceText(
    'allowBuilds: { esbuild: true, node-pty: bogus }\n',
  )
  assert.deepEqual(YAML.parse(badFlow.updated), {
    allowBuilds: { esbuild: true, 'node-pty': 'bogus' },
    autoDedupe: true,
    failIfNoMatch: true,
    lockfile: { includeResolutionSettings: true },
  })

  // 4-space indented permissions and lockfile stay valid YAML with matching indentation
  const fourSpace = migratePnpmWorkspaceText(
    [
      'permissions:',
      '    node-pty:',
      '        build: true',
      'allowBuilds:',
      '    node-pty: false',
      '    esbuild: true',
      'lockfile:',
      '    format: yaml',
      '',
    ].join('\n'),
  )
  assert.deepEqual(YAML.parse(fourSpace.updated), {
    permissions: {
      'node-pty': { build: true },
      esbuild: { build: true },
    },
    lockfile: { format: 'yaml', includeResolutionSettings: true },
    autoDedupe: true,
    failIfNoMatch: true,
  })
  assert.equal(migratePnpmWorkspaceText(fourSpace.updated).changed, false)

  // Existing permissions.<pkg> without build: receives build: even when it is
  // the last package in permissions: AND new packages are also appended.
  const mergeMissingBuild = migratePnpmWorkspaceText(
    [
      'permissions:',
      '  node-pty:',
      '    network: true',
      'allowBuilds:',
      '  node-pty: true',
      '  esbuild: false',
      '  # trailing comment',
      '',
    ].join('\n'),
  )
  assert.deepEqual(YAML.parse(mergeMissingBuild.updated), {
    permissions: {
      'node-pty': { network: true, build: true },
      esbuild: { build: false },
    },
    autoDedupe: true,
    failIfNoMatch: true,
    lockfile: { includeResolutionSettings: true },
  })
  assert.match(mergeMissingBuild.updated, /# trailing comment/u)
  assert.equal(
    migratePnpmWorkspaceText(mergeMissingBuild.updated).changed,
    false,
  )

  // Existing flow permissions.<pkg> without build: receives build: cleanly
  const flowPkgPerm = migratePnpmWorkspaceText(
    'permissions:\n  node-pty: { network: true }\nallowBuilds:\n  node-pty: true\n',
  )
  assert.deepEqual(YAML.parse(flowPkgPerm.updated), {
    permissions: { 'node-pty': { network: true, build: true } },
    autoDedupe: true,
    failIfNoMatch: true,
    lockfile: { includeResolutionSettings: true },
  })

  // Nested lockfile subkey does not prevent injecting top-level includeResolutionSettings
  const nestedLock = migratePnpmWorkspaceText(
    'lockfile:\n  nested:\n    includeResolutionSettings: false\n',
  )
  assert.deepEqual(YAML.parse(nestedLock.updated), {
    lockfile: {
      nested: { includeResolutionSettings: false },
      includeResolutionSettings: true,
    },
    autoDedupe: true,
    failIfNoMatch: true,
  })
  assert.equal(migratePnpmWorkspaceText(nestedLock.updated).changed, false)
})
