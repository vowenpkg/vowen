import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  auditAdoptedRepos,
  discoverAdoptedRepos,
  runAdoptedCli,
} from '../../../scripts/vowen/adopted.mts'
import { parseCatalogHolds } from '../../../scripts/vowen/pin-policy.mts'
import {
  parseWorkspacePackagePatterns,
  resolveWorkspacePackageJsonPaths,
} from '../../../scripts/vowen/workspace-packages.mts'

test('discoverAdoptedRepos and auditAdoptedRepos find sibling adopted repos and report pin drift', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-adopted-'))
  try {
    const vowenRoot = path.join(base, 'vowen')
    const appA = path.join(base, 'app-a')
    const appB = path.join(base, 'app-b')
    const unrelated = path.join(base, 'unrelated')

    mkdirSync(path.join(vowenRoot, '.config'), { recursive: true })
    writeFileSync(
      path.join(vowenRoot, '.config/pnpm-workspace.vowen.yaml'),
      [
        'catalog:',
        "  'typescript': 7.1.2",
        "  'vitest': 5.1.2",
        'catalogOptional:',
        "  'sharp': 0.35.6",
        '',
      ].join('\n'),
    )

    mkdirSync(path.join(appA, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(appA, 'pnpm-workspace.yaml'),
      [
        'catalog:',
        "  'typescript': 7.1.0-beta",
        "  'vitest': 5.1.2",
        'catalogs:',
        '  media:',
        "    'sharp': 0.35.4",
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(appA, 'package.json'),
      JSON.stringify({
        name: 'app-a',
        devDependencies: {
          typescript: 'catalog:',
          sharp: '0.35.5',
        },
      }),
    )

    mkdirSync(appB, { recursive: true })
    writeFileSync(path.join(appB, 'vowen.config.json'), '{}')
    writeFileSync(
      path.join(appB, 'package.json'),
      JSON.stringify({
        name: 'app-b',
        devDependencies: {
          '@vowen/cli': '0.1.0',
          typescript: '7.1.2',
        },
      }),
    )

    mkdirSync(unrelated, { recursive: true })
    writeFileSync(
      path.join(unrelated, 'package.json'),
      JSON.stringify({
        name: 'unrelated',
        devDependencies: { typescript: '5.0.0' },
      }),
    )

    const discovered = discoverAdoptedRepos({
      baseDir: base,
      excludeDir: vowenRoot,
    })
    assert.deepEqual(
      discovered.map(r => r.name),
      ['app-a', 'app-b'],
    )

    const auditAll = auditAdoptedRepos({ rootDir: vowenRoot, baseDir: base })
    assert.equal(auditAll.ok, false)
    assert.equal(auditAll.drifts.length, 3)
    assert.ok(
      auditAll.drifts.some(
        d =>
          d.repo === 'app-a' &&
          d.pkg === 'typescript' &&
          d.source === 'catalog' &&
          d.repoVersion === '7.1.0-beta' &&
          d.canonicalVersion === '7.1.2',
      ),
    )
    assert.ok(
      auditAll.drifts.some(
        d =>
          d.repo === 'app-a' &&
          d.pkg === 'sharp' &&
          d.source === 'package.json' &&
          d.repoVersion === '0.35.5' &&
          d.canonicalVersion === '0.35.6',
      ),
    )

    const auditVitest = auditAdoptedRepos({
      rootDir: vowenRoot,
      baseDir: base,
      pkg: 'vitest',
    })
    assert.equal(auditVitest.ok, true)
    assert.equal(auditVitest.drifts.length, 0)

    assert.equal(
      runAdoptedCli(['--list', '--base-dir', base, '--json'], vowenRoot),
      0,
    )
    assert.equal(
      runAdoptedCli(['--audit', '--base-dir', base, '--json'], vowenRoot),
      1,
    )
    assert.equal(
      runAdoptedCli(
        ['--audit', '--base-dir', base, '--pkg', 'vitest'],
        vowenRoot,
      ),
      0,
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('discoverAdoptedRepos and auditAdoptedRepos inspect workspace member package.json pins', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-adopted-ws-'))
  try {
    const vowenRoot = path.join(base, 'vowen')
    const frakt = path.join(base, 'frakt')
    const globMono = path.join(base, 'glob-mono')

    mkdirSync(path.join(vowenRoot, '.config'), { recursive: true })
    writeFileSync(
      path.join(vowenRoot, '.config/pnpm-workspace.vowen.yaml'),
      ['catalog:', "  'typescript': 7.1.2", ''].join('\n'),
    )

    mkdirSync(path.join(frakt, '.vowen'), { recursive: true })
    mkdirSync(path.join(frakt, 'app/report-ui'), { recursive: true })
    writeFileSync(
      path.join(frakt, 'pnpm-workspace.yaml'),
      'packages: [app, app/report-ui]\n',
    )
    writeFileSync(
      path.join(frakt, 'package.json'),
      JSON.stringify({ name: 'frakt', private: true }),
    )
    writeFileSync(
      path.join(frakt, 'app/package.json'),
      JSON.stringify({
        name: 'frakt-app',
        devDependencies: { typescript: '7.1.0' },
      }),
    )
    writeFileSync(
      path.join(frakt, 'app/report-ui/package.json'),
      JSON.stringify({
        name: 'frakt-report-ui',
        devDependencies: { typescript: '7.1.2' },
      }),
    )

    mkdirSync(path.join(globMono, '.vowen'), { recursive: true })
    mkdirSync(path.join(globMono, 'packages/core'), { recursive: true })
    mkdirSync(path.join(globMono, 'packages/fixtures'), { recursive: true })
    writeFileSync(
      path.join(globMono, 'pnpm-workspace.yaml'),
      ['packages:', "  - 'packages/*'", "  - '!packages/fixtures'", ''].join(
        '\n',
      ),
    )
    writeFileSync(
      path.join(globMono, 'packages/core/package.json'),
      JSON.stringify({
        name: 'core',
        devDependencies: { typescript: '7.0.0' },
      }),
    )
    writeFileSync(
      path.join(globMono, 'packages/fixtures/package.json'),
      JSON.stringify({
        name: 'fixtures',
        devDependencies: { typescript: '5.0.0' },
      }),
    )

    const discovered = discoverAdoptedRepos({
      baseDir: base,
      excludeDir: vowenRoot,
    })
    const fraktInfo = discovered.find(r => r.name === 'frakt')
    assert.deepEqual(fraktInfo?.workspacePackages, [
      'app/package.json',
      'app/report-ui/package.json',
    ])
    assert.equal(
      fraktInfo?.workspacePackagePins['app/package.json']?.['typescript'],
      '7.1.0',
    )

    const globInfo = discovered.find(r => r.name === 'glob-mono')
    assert.deepEqual(globInfo?.workspacePackages, [
      'packages/core/package.json',
    ])

    const audit = auditAdoptedRepos({
      rootDir: vowenRoot,
      baseDir: base,
      pkg: 'typescript',
    })
    assert.equal(audit.ok, false)
    assert.deepEqual(
      audit.drifts.map(d => ({
        repo: d.repo,
        source: d.source,
        repoVersion: d.repoVersion,
      })),
      [
        { repo: 'frakt', source: 'app/package.json', repoVersion: '7.1.0' },
        {
          repo: 'glob-mono',
          source: 'packages/core/package.json',
          repoVersion: '7.0.0',
        },
      ],
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('workspace-packages parser handles header comments, brace globs in flow arrays, character classes, and skips dot-dirs', () => {
  assert.deepEqual(
    parseWorkspacePackagePatterns(
      'packages: # workspace members\n  - app\n  - app/report-ui\n',
    ),
    ['app', 'app/report-ui'],
  )
  assert.deepEqual(
    parseWorkspacePackagePatterns('packages: ["packages/{a,b}", app]\n'),
    ['packages/{a,b}', 'app'],
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ws-globs-'))
  try {
    mkdirSync(path.join(dir, '.vowen'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/alpha'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/beta'), { recursive: true })
    mkdirSync(path.join(dir, 'packages/gamma'), { recursive: true })
    writeFileSync(path.join(dir, '.vowen/package.json'), '{}')
    writeFileSync(path.join(dir, 'packages/alpha/package.json'), '{}')
    writeFileSync(path.join(dir, 'packages/beta/package.json'), '{}')
    writeFileSync(path.join(dir, 'packages/gamma/package.json'), '{}')

    assert.deepEqual(
      resolveWorkspacePackageJsonPaths(dir, 'packages:\n  - "*"\n'),
      [],
    )
    assert.deepEqual(
      resolveWorkspacePackageJsonPaths(dir, 'packages: ["packages/[ab]*"]\n'),
      ['packages/alpha/package.json', 'packages/beta/package.json'],
    )
    assert.deepEqual(
      resolveWorkspacePackageJsonPaths(
        dir,
        'packages: ["packages/{alpha,gamma}"]\n',
      ),
      ['packages/alpha/package.json', 'packages/gamma/package.json'],
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('adopted CLI supports --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['scripts/vowen/adopted.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /adopted/i)
})

test('auditAdoptedRepos detects exact override pin drift while ignoring :peer, scoped, and range overrides', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-adopted-overrides-'))
  try {
    const vowenRoot = path.join(base, 'vowen')
    const sibling = path.join(base, 'acorn-ag')
    mkdirSync(path.join(vowenRoot, '.config'), { recursive: true })
    writeFileSync(
      path.join(vowenRoot, '.config/pnpm-workspace.vowen.yaml'),
      [
        'catalog:',
        "  'rolldown': 1.5.1",
        "  'typescript': 7.1.2",
        "  'oxfmt': 0.82.0",
        "  'oxlint': 1.97.0",
        '',
      ].join('\n'),
    )

    mkdirSync(path.join(sibling, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(sibling, 'pnpm-workspace.yaml'),
      [
        'overrides:',
        '  rolldown: 1.5.0',
        "  'typescript:peer': '5 || 6 || 7'",
        "  'parent>rolldown': 1.4.0",
        "  'rolldown@1': 1.4.9",
        "  oxfmt: '^0.80.0'",
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(sibling, 'package.json'),
      JSON.stringify({ name: 'acorn-ag' }),
    )

    const audit = auditAdoptedRepos({ rootDir: vowenRoot, baseDir: base })
    assert.equal(audit.ok, false)
    assert.deepEqual(
      audit.drifts.map(d => ({
        repo: d.repo,
        source: d.source,
        pkg: d.pkg,
        repoVersion: d.repoVersion,
        canonicalVersion: d.canonicalVersion,
        status: d.status,
      })),
      [
        {
          repo: 'acorn-ag',
          source: 'overrides',
          pkg: 'rolldown',
          repoVersion: '1.5.0',
          canonicalVersion: '1.5.1',
          status: 'behind',
        },
      ],
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('auditAdoptedRepos classifies ahead, held, patched, and behind drifts and only fails on behind', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-adopted-classify-'))
  try {
    const vowenRoot = path.join(base, 'vowen')
    const aheadRepo = path.join(base, 'acorn-ag')
    const patchedRepo = path.join(base, 'aiah')
    const heldRepo = path.join(base, 'ffi-pty')
    const behindHeldRepo = path.join(base, 'old-nock')

    mkdirSync(path.join(vowenRoot, '.config'), { recursive: true })
    writeFileSync(
      path.join(vowenRoot, '.config/pnpm-workspace.vowen.yaml'),
      [
        'catalog:',
        "  '@types/node': 26.6.7",
        "  'magic-string': 1.4.3",
        "  'vitest': 5.1.2",
        "  'nock': 14.0.17",
        'catalogHolds:',
        "  'nock':",
        '    heldAt: 14.0.17',
        '',
      ].join('\n'),
    )

    mkdirSync(path.join(aheadRepo, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(aheadRepo, 'pnpm-workspace.yaml'),
      [
        'catalog:',
        "  '@types/node': ^26.6.11",
        '  magic-string: 1.4.5',
        '  vitest: ^5.1.2',
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(aheadRepo, 'package.json'),
      JSON.stringify({ name: 'acorn-ag' }),
    )

    mkdirSync(path.join(patchedRepo, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(patchedRepo, 'pnpm-workspace.yaml'),
      [
        'catalog:',
        '  vitest: 5.0.3',
        'patchedDependencies:',
        '  unused: error',
        '  rules:',
        '    vitest@5.0.3: patches/aiah/vitest@5.0.3.patch',
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(patchedRepo, 'package.json'),
      JSON.stringify({ name: 'aiah' }),
    )

    mkdirSync(path.join(heldRepo, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(heldRepo, 'package.json'),
      JSON.stringify({
        name: 'ffi-pty',
        devDependencies: { nock: '15.0.7' },
      }),
    )

    // Without behindHeldRepo: only ahead / patched / held exist -> audit passes (ok: true, exit 0)
    const cleanAudit = auditAdoptedRepos({ rootDir: vowenRoot, baseDir: base })
    assert.equal(cleanAudit.ok, true)
    assert.equal(cleanAudit.actionableDrifts.length, 0)
    assert.deepEqual(cleanAudit.counts, {
      behind: 0,
      ahead: 3,
      held: 1,
      patched: 1,
    })
    assert.equal(runAdoptedCli(['--audit', '--base-dir', base], vowenRoot), 0)

    // A repo genuinely behind a held package's heldAt version IS flagged as behind
    mkdirSync(path.join(behindHeldRepo, '.vowen'), { recursive: true })
    writeFileSync(
      path.join(behindHeldRepo, 'package.json'),
      JSON.stringify({
        name: 'old-nock',
        devDependencies: { nock: '14.0.16' },
      }),
    )
    const dirtyAudit = auditAdoptedRepos({ rootDir: vowenRoot, baseDir: base })
    assert.equal(dirtyAudit.ok, false)
    assert.equal(dirtyAudit.counts.behind, 1)
    assert.equal(dirtyAudit.actionableDrifts[0]?.repo, 'old-nock')
    assert.equal(dirtyAudit.actionableDrifts[0]?.status, 'behind')
    assert.equal(runAdoptedCli(['--audit', '--base-dir', base], vowenRoot), 1)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('parseCatalogHolds tolerates comments, inline comments, and flow mappings', () => {
  const yaml = [
    'catalogHolds: # deliberate holds',
    '  # note: keep nock pinned until 15.x fixes undici',
    "  'nock': # temporary hold",
    '    heldAt: 14.0.17 # exact',
    "  'legacy-pkg': { heldAt: '2.3.4' }",
    'catalogOptional:',
    "  'sharp': 0.35.6",
    '',
  ].join('\n')
  assert.deepEqual(parseCatalogHolds(yaml), {
    nock: '14.0.17',
    'legacy-pkg': '2.3.4',
  })
})
