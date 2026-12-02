import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPatchContent,
  checkPatches,
  runCheckPatchesCli,
} from '../../../../packages/check/codify/check-patches.mts'

test('checkPatchContent validates diff headers, personal paths, and conflict markers', () => {
  const clean = [
    '--- a/index.js',
    '+++ b/index.js',
    '@@ -1,1 +1,1 @@',
    '-const a = "/Users/jdoe/demo"',
    '+const a = 2',
  ].join('\n')
  assert.deepEqual(checkPatchContent('patches/demo.patch', clean), [])

  const bad = ['<<<<<<< HEAD', 'path: /Users/realperson/repo'].join('\n')
  assert.deepEqual(
    checkPatchContent('patches/bad.patch', bad).map(v => v.rule),
    ['patch-empty-or-invalid', 'patch-conflict-marker', 'patch-personal-path'],
  )
})

test('checkPatches scans temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-patches-'))
  try {
    assert.equal(runCheckPatchesCli([], root), 0)

    mkdirSync(path.join(root, 'patches'), { recursive: true })
    writeFileSync(
      path.join(root, 'patches/foo.patch'),
      '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n',
    )
    assert.equal(checkPatches(root).checkedPatches, 1)
    assert.equal(runCheckPatchesCli([], root), 0)
    assert.equal(runCheckPatchesCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'patches/empty.patch'), '')
    assert.equal(runCheckPatchesCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/codify/check-patches.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkPatches().ok, true)
})

test('checkPatches validates pnpm v12.30+ patchedDependencies metadata, top-level include, and security-patches config.yaml', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-patches-v1230-'))
  try {
    mkdirSync(path.join(root, 'patches/repo'), { recursive: true })
    writeFileSync(
      path.join(root, 'patches/repo/foo@1.2.3.patch'),
      '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-old\n+new\n',
    )
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        'configDependencies:',
        "  '@pnpm/security-patches': 1.0.0+sha512-abcdef==",
        'include:',
        "  '@pnpm/security-patches':",
        '    - patchedDependencies',
        '    - allowUnusedPatches',
        'patchedDependencies:',
        '  unused: ignore',
        '  rules:',
        "    'foo@1.2.3':",
        '      path: patches/repo/foo@1.2.3.patch',
        '      fixes:',
        '        - GHSA-abcd-efgh-ijkl',
      ].join('\n'),
    )
    assert.equal(checkPatches(root).ok, true)

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        'configDependencies:',
        "  '@pnpm/security-patches': 1.0.0",
        'include:',
        "  '@pnpm/security-patches': [patchedDependencies]",
        "  '@unlisted/patches': [patchedDependencies]",
        'patchedDependencies:',
        '  unused: nope',
        "  'missing@1.0.0':",
        '    path: patches/repo/missing@1.0.0.patch',
        '    unused: badmode',
        '    fixes: [NOT-A-GHSA]',
        "  'nopath@1.0.0':",
        '    fixes: []',
      ].join('\n'),
    )
    assert.deepEqual(
      checkPatches(root).violations.map(v => v.rule),
      [
        'patch-config-dep-unverified',
        'patch-config-dep-unverified',
        'patch-invalid-unused',
        'patch-invalid-unused',
        'patch-missing-file',
        'patch-invalid-unused',
        'patch-invalid-advisory-id',
        'patch-missing-file',
        'patch-invalid-advisory-id',
      ],
    )

    // Inline comments, multi-line flow arrays, zero-indented bullets, and trailing comment brackets
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        'configDependencies: # security patches',
        "  '@pnpm/security-patches': 1.0.0+sha512-abcdef== # static pack",
        'include: # static include',
        "  '@pnpm/security-patches': [",
        '    patchedDependencies,',
        '  ]',
        'patchedDependencies: # local patches',
        "  'foo@1.2.3': # inline comment on header",
        '    path: patches/repo/foo@1.2.3.patch',
        '    fixes: [GHSA-abcd-efgh-ijkl] # tracks [CVE-2026-0001]',
      ].join('\n'),
    )
    assert.deepEqual(checkPatches(root).violations, [])

    // Unverified configDependencies using top-level multi-line flow array or zero-indented bullet must not bypass
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        'configDependencies:',
        "  '@pnpm/security-patches': 1.0.0",
        '  pnpm/security-patches: 1.0.0',
        'include:',
        "  '@pnpm/security-patches': [",
        '    patchedDependencies,',
        '  ]',
        '  pnpm/security-patches:',
        '  - patchedDependencies',
      ].join('\n'),
    )
    assert.deepEqual(
      checkPatches(root).violations.map(v => v.rule),
      ['patch-config-dep-unverified', 'patch-config-dep-unverified'],
    )

    // packages/security-patches/patches/config.yaml is validated relative to its own directory
    writeFileSync(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
    mkdirSync(path.join(root, 'packages/security-patches/patches'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages/security-patches/patches/foo@1.2.3.patch'),
      '--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-old\n+new\n',
    )
    writeFileSync(
      path.join(root, 'packages/security-patches/patches/config.yaml'),
      [
        'patchedDependencies:',
        '  unused: ignore',
        '  rules:',
        "    'foo@1.2.3':",
        '      path: ./foo@1.2.3.patch',
      ].join('\n'),
    )
    assert.deepEqual(checkPatches(root).violations, [])

    // Invalid packages/security-patches/patches/config.yaml (unused without rules) fails checkPatches
    writeFileSync(
      path.join(root, 'packages/security-patches/patches/config.yaml'),
      [
        'patchedDependencies:',
        '  unused: ignore',
        "  'foo@1.2.3':",
        '    path: ./foo@1.2.3.patch',
      ].join('\n'),
    )
    assert.deepEqual(
      checkPatches(root).violations.map(v => [v.file, v.rule]),
      [['packages/security-patches/patches/config.yaml', 'patch-invalid-unused']],
    )

    // Restore valid security-patches config, then verify flow include, local relative include, and non-map rules
    writeFileSync(
      path.join(root, 'packages/security-patches/patches/config.yaml'),
      [
        'patchedDependencies:',
        '  unused: ignore',
        '  rules:',
        "    'foo@1.2.3':",
        '      path: ./foo@1.2.3.patch',
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'patches/local-patches.yaml'),
      [
        'patchedDependencies:',
        '  unused: ignore',
        '  rules:',
        "    'foo@1.2.3':",
        '      path: ./repo/foo@1.2.3.patch',
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      "include: { './patches/local-patches.yaml': [patchedDependencies] }\n",
    )
    assert.deepEqual(checkPatches(root).violations, [])

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      [
        "configDependencies: { '@pnpm/security-patches': 1.0.0 }",
        "include: { '@pnpm/security-patches': [patchedDependencies], '../escape.yaml': [patchedDependencies] }",
        'patchedDependencies:',
        '  unused: ignore',
        '  rules: bogus',
      ].join('\n'),
    )
    assert.deepEqual(
      checkPatches(root).violations.map(v => v.rule),
      [
        'patch-missing-file',
        'patch-config-dep-unverified',
        'patch-invalid-unused',
      ],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
