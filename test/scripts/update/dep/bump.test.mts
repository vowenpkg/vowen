import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  resolveReleaseFromPackument,
  updateCanonicalWorkspaceYaml,
  updateRepoWorkspaceYaml,
  updateWorkspacePeerOverrides,
} from '../../../../scripts/update/dep/bump-helpers.mts'
import type { NpmPackument } from '../../../../scripts/update/dep/bump-helpers.mts'
import {
  ensureAllowedVersionIncludesMajor,
  updatePackageJsonPins,
} from '../../../../scripts/update/dep/bump-package-json.mts'
import { selectVerifyCommand } from '../../../../scripts/update/dep/bump-verify.mts'
import {
  runDepBump,
  runDepBumpCli,
} from '../../../../scripts/update/dep/bump.mts'

const TS_PACKUMENT: NpmPackument = {
  name: 'typescript',
  'dist-tags': { latest: '7.1.2' },
  time: {
    '7.1.0': '2026-12-01T00:00:00.000Z',
    '7.1.2': '2026-12-17T12:00:00.000Z',
    '7.2.0-beta.1': '2026-12-18T00:00:00.000Z',
  },
  versions: {
    '7.1.0': {},
    '7.1.2': {
      optionalDependencies: {
        '@typescript/typescript-darwin-arm64': '7.1.2',
        '@typescript/typescript-linux-x64': '7.1.2',
        'unrelated-optional': '1.0.0',
      },
    },
    '7.2.0-beta.1': {},
  },
}

test('resolveReleaseFromPackument resolves stable version, publish date, soak window, and native optionalDependencies', () => {
  const fresh = resolveReleaseFromPackument({
    pkg: 'typescript',
    packument: TS_PACKUMENT,
    today: '2026-12-18',
  })
  assert.equal(fresh.version, '7.1.2')
  assert.equal(fresh.publishedDate, '2026-12-17')
  assert.equal(fresh.removableDate, '2026-12-24')
  assert.equal(fresh.needsSoakExclude, true)
  assert.deepEqual(fresh.nativeOptionalDeps, [
    '@typescript/typescript-darwin-arm64',
    '@typescript/typescript-linux-x64',
  ])
  assert.deepEqual(fresh.soakEntries, [
    'typescript@7.1.2',
    '@typescript/typescript-darwin-arm64@7.1.2',
    '@typescript/typescript-linux-x64@7.1.2',
  ])

  const soaked = resolveReleaseFromPackument({
    pkg: 'typescript',
    requestedVersion: '7.1.0',
    packument: TS_PACKUMENT,
    today: '2026-12-18',
  })
  assert.equal(soaked.needsSoakExclude, false)
})

test('ensureAllowedVersionIncludesMajor and updatePackageJsonPins handle pnpm, devEngines, semver ranges, and protocol specs', () => {
  assert.equal(
    ensureAllowedVersionIncludesMajor('5 || 6', '7.1.2'),
    '5 || 6 || 7',
  )
  assert.equal(
    ensureAllowedVersionIncludesMajor('5 || 6 || 7', '7.1.2'),
    '5 || 6 || 7',
  )
  assert.equal(ensureAllowedVersionIncludesMajor('*', '7.1.2'), '*')
  assert.equal(ensureAllowedVersionIncludesMajor('>=5 <8', '7.1.2'), '>=5 <8')
  assert.equal(ensureAllowedVersionIncludesMajor('<7', '7.1.2'), '<7 || 7')

  const pkgRes = updatePackageJsonPins(
    JSON.stringify({
      name: 'demo',
      packageManager: 'pnpm@12.25.0',
      engines: { pnpm: '>=12.25.0' },
      devEngines: {
        packageManager: [
          { name: 'npm', version: '>=11.21.3', onFail: 'error' },
          { name: 'pnpm', version: '>=12.25.0', onFail: 'error' },
        ],
      },
      dependencies: {
        foo: 'file:../foo',
        bar: 'npm:baz@1.0.0',
      },
      pnpm: {
        peerDependencyRules: { allowedVersions: { typescript: '5 || 6' } },
      },
    }),
    'pnpm',
    '12.28.0',
  )
  assert.equal(pkgRes.changed, true)
  const parsed = JSON.parse(pkgRes.updated) as {
    packageManager: string
    engines: { pnpm: string }
    devEngines: { packageManager: Array<{ name: string; version: string }> }
  }
  assert.equal(parsed.packageManager, 'pnpm@12.28.0')
  assert.equal(parsed.engines.pnpm, '>=12.28.0')
  assert.equal(parsed.devEngines.packageManager[1]?.version, '>=12.28.0')

  const protoUnchanged = updatePackageJsonPins(
    JSON.stringify({ dependencies: { foo: 'file:../foo' } }),
    'foo',
    '2.0.0',
  )
  assert.equal(protoUnchanged.changed, false)
})

test('resolveReleaseFromPackument prefers highest semver stable over newer-timestamp backport and YAML helpers handle named catalogs and missing soak blocks', () => {
  const rel = resolveReleaseFromPackument({
    pkg: 'demo',
    packument: {
      name: 'demo',
      'dist-tags': { latest: '7.0.0-beta.1' },
      time: {
        '6.5.0': '2026-12-10T00:00:00.000Z',
        '5.9.9': '2026-12-15T00:00:00.000Z',
        '7.0.0-beta.1': '2026-12-18T00:00:00.000Z',
      },
      versions: { '6.5.0': {}, '5.9.9': {}, '7.0.0-beta.1': {} },
    },
    today: '2026-12-18',
  })
  assert.equal(rel.version, '6.5.0')

  const canonical = [
    'catalog:',
    "  'typescript': 7.1.0",
    'minimumReleaseAgeExclude:',
    "  'typescript@7.1.0': 2026-12-01",
    '',
  ].join('\n')
  const pnpmRelease = resolveReleaseFromPackument({
    pkg: 'pnpm',
    packument: {
      name: 'pnpm',
      'dist-tags': { latest: '12.28.0' },
      time: { '12.28.0': '2026-12-17T00:00:00.000Z' },
      versions: { '12.28.0': {} },
    },
    today: '2026-12-18',
  })
  assert.equal(updateCanonicalWorkspaceYaml(canonical, pnpmRelease), canonical)

  const repoWs = [
    'minimumReleaseAge: 10080',
    'catalogs:',
    '  tooling:',
    "    'typescript': 7.1.0",
    '',
  ].join('\n')
  const freshTs = resolveReleaseFromPackument({
    pkg: 'typescript',
    packument: TS_PACKUMENT,
    today: '2026-12-18',
  })
  const updatedRepoWs = updateRepoWorkspaceYaml(repoWs, freshTs)
  assert.match(updatedRepoWs, /    'typescript': 7\.1\.2/u)
  assert.match(updatedRepoWs, /^minimumReleaseAgeExclude:/mu)
  assert.match(updatedRepoWs, /typescript@7\.1\.2/u)
})

test('runDepBump supports --check, --apply, catalogHolds refusal, and --adopted sibling repo updates', async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-dep-bump-'))
  try {
    const vowenRoot = path.join(base, 'vowen')
    const sibling = path.join(base, 'sibling-app')
    mkdirSync(path.join(vowenRoot, '.config'), { recursive: true })
    mkdirSync(path.join(sibling, '.vowen'), { recursive: true })

    const canonicalPath = path.join(
      vowenRoot,
      '.config/pnpm-workspace.vowen.yaml',
    )
    writeFileSync(
      canonicalPath,
      [
        'catalog:',
        "  'nock': 14.0.17",
        "  'typescript': 7.1.0",
        'catalogHolds:',
        "  'nock':",
        '    heldAt: 14.0.17',
        'minimumReleaseAgeExclude:',
        "  'typescript@7.1.0': 2026-12-01",
        "  '@typescript/typescript-darwin-arm64@7.1.0': 2026-12-01",
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(vowenRoot, 'package.json'),
      JSON.stringify({ name: 'vowen', devDependencies: {} }),
    )

    const siblingWsPath = path.join(sibling, 'pnpm-workspace.yaml')
    writeFileSync(
      siblingWsPath,
      [
        'catalog:',
        "  'typescript': 7.1.0",
        'minimumReleaseAgeExclude:',
        '  # published: 2026-12-01 | removable: 2026-12-08',
        "  - 'typescript@7.1.0'",
        'peerDependencyRules:',
        '  allowedVersions:',
        "    typescript: '5 || 6'",
        '',
      ].join('\n'),
    )
    const siblingPkgPath = path.join(sibling, 'package.json')
    writeFileSync(
      siblingPkgPath,
      JSON.stringify({
        name: 'sibling-app',
        scripts: { typecheck: 'echo ok' },
        devDependencies: { typescript: 'catalog:' },
        pnpm: {
          peerDependencyRules: {
            allowedVersions: { typescript: '5 || 6' },
          },
        },
      }),
    )

    // Refuses held package
    const heldResult = await runDepBump({
      pkg: 'nock',
      version: '15.0.0',
      rootDir: vowenRoot,
      today: '2026-12-18',
      fetchPackument: async () => ({
        name: 'nock',
        'dist-tags': { latest: '15.0.0' },
        time: { '15.0.0': '2026-12-10T00:00:00Z' },
        versions: { '15.0.0': {} },
      }),
    })
    assert.equal(heldResult.ok, false)
    assert.match(heldResult.error ?? '', /held at 14\.0\.17/u)

    // --check mode plans without mutating files
    const checkSummary = await runDepBump({
      pkg: 'typescript',
      adopted: true,
      apply: false,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => TS_PACKUMENT,
    })
    assert.equal(checkSummary.ok, true)
    assert.equal(checkSummary.mode, 'check')
    assert.equal(checkSummary.canonicalChanged, true)
    assert.equal(checkSummary.adopted.length, 1)
    assert.deepEqual(checkSummary.adopted[0]?.touchedFiles, [
      'package.json',
      'pnpm-workspace.yaml',
    ])
    assert.match(readFileSync(canonicalPath, 'utf8'), /'typescript': 7\.1\.0/u)

    // --apply mode mutates canonical + adopted sibling + runs pnpm install & verify
    const ranCommands: string[] = []
    const applySummary = await runDepBump({
      pkg: 'typescript',
      adopted: true,
      apply: true,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => TS_PACKUMENT,
      runCommand: (bin, args, cwd) => {
        ranCommands.push(`${path.basename(cwd)}:${bin} ${args.join(' ')}`)
        return { status: 0, output: 'ok' }
      },
    })
    assert.equal(applySummary.ok, true)
    assert.equal(applySummary.mode, 'apply')
    const updatedCanonical = readFileSync(canonicalPath, 'utf8')
    assert.match(updatedCanonical, /'typescript': 7\.1\.2/u)
    assert.match(updatedCanonical, /'typescript@7\.1\.2': 2026-12-17/u)
    assert.match(
      updatedCanonical,
      /'@typescript\/typescript-darwin-arm64@7\.1\.2': 2026-12-17/u,
    )
    assert.doesNotMatch(updatedCanonical, /typescript@7\.1\.0/u)

    const updatedSiblingWs = readFileSync(siblingWsPath, 'utf8')
    assert.match(updatedSiblingWs, /'typescript': 7\.1\.2/u)
    assert.match(updatedSiblingWs, /typescript@7\.1\.2/u)
    assert.match(updatedSiblingWs, /@typescript\/typescript-linux-x64@7\.1\.2/u)
    assert.match(updatedSiblingWs, /5 \|\| 6 \|\| 7/u)

    const updatedSiblingPkg = JSON.parse(
      readFileSync(siblingPkgPath, 'utf8'),
    ) as {
      pnpm: { peerDependencyRules: { allowedVersions: { typescript: string } } }
    }
    assert.equal(
      updatedSiblingPkg.pnpm.peerDependencyRules.allowedVersions.typescript,
      '5 || 6 || 7',
    )
    assert.deepEqual(ranCommands, [
      'sibling-app:pnpm install',
      'sibling-app:pnpm run typecheck',
    ])

    // Re-running --check after --apply is strictly idempotent
    const recheckSummary = await runDepBump({
      pkg: 'typescript',
      adopted: true,
      apply: false,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => TS_PACKUMENT,
    })
    assert.equal(recheckSummary.ok, true)
    assert.equal(recheckSummary.canonicalChanged, false)
    assert.deepEqual(recheckSummary.rootChangedFiles, [])
    assert.deepEqual(recheckSummary.adopted, [])

    // Missing pkg arg, conflicting flags, and unknown flags fail cleanly
    assert.equal(await runDepBumpCli([], vowenRoot), 1)
    assert.equal(await runDepBumpCli(['--json'], vowenRoot), 1)
    assert.equal(
      await runDepBumpCli(
        ['typescript', '--check', '--apply', '--json'],
        vowenRoot,
      ),
      1,
    )
    assert.equal(
      await runDepBumpCli(['typescript', '--bogus', '--json'], vowenRoot),
      1,
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('updateCanonicalWorkspaceYaml and updateRepoWorkspaceYaml are strictly idempotent when already up to date', () => {
  const freshTs = resolveReleaseFromPackument({
    pkg: 'typescript',
    packument: TS_PACKUMENT,
    today: '2026-12-18',
  })

  // Canonical YAML with entries at the bottom in arbitrary order and mixed quoting
  const canonicalUpToDate = [
    'catalog:',
    "  'typescript': 7.1.2",
    'minimumReleaseAgeExclude:',
    "  'other@1.0.0': 2026-12-01",
    "  '@typescript/typescript-linux-x64@7.1.2': 2026-12-17",
    "  'typescript@7.1.2': 2026-12-17",
    "  '@typescript/typescript-darwin-arm64@7.1.2': 2026-12-17",
    '',
  ].join('\n')
  assert.equal(
    updateCanonicalWorkspaceYaml(canonicalUpToDate, freshTs),
    canonicalUpToDate,
  )

  // Repo YAML with unquoted/quoted entries, no `# published:` comments, and arbitrary order
  const repoUpToDate = [
    'minimumReleaseAge: 10080',
    'catalog:',
    '  typescript: 7.1.2 # pinned',
    'minimumReleaseAgeExclude:',
    '  - other@1.0.0',
    "  - '@typescript/typescript-linux-x64@7.1.2'",
    '  - typescript@7.1.2',
    '  - "@typescript/typescript-darwin-arm64@7.1.2"',
    '',
  ].join('\n')
  assert.equal(updateRepoWorkspaceYaml(repoUpToDate, freshTs), repoUpToDate)

  // Partial soak coverage adds only the missing entry and preserves existing lines
  const repoPartial = [
    'minimumReleaseAge: 10080',
    'catalog:',
    '  typescript: 7.1.2',
    'minimumReleaseAgeExclude:',
    '  - typescript@7.1.2',
    "  - '@typescript/typescript-darwin-arm64@7.1.2'",
    '',
  ].join('\n')
  const repoCompleted = updateRepoWorkspaceYaml(repoPartial, freshTs)
  assert.notEqual(repoCompleted, repoPartial)
  assert.match(repoCompleted, /^ {2}- typescript@7\.1\.2$/mu)
  assert.match(repoCompleted, /@typescript\/typescript-linux-x64@7\.1\.2/u)
  assert.equal(updateRepoWorkspaceYaml(repoCompleted, freshTs), repoCompleted)
})

test('runDepBump updates workspace member package.json pins and stays idempotent', async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-dep-bump-ws-'))
  try {
    const vowenRoot = path.join(base, 'vowen')
    const mono = path.join(base, 'frakt-mono')
    mkdirSync(path.join(vowenRoot, '.config'), { recursive: true })
    mkdirSync(path.join(mono, '.vowen'), { recursive: true })
    mkdirSync(path.join(mono, 'app/report-ui'), { recursive: true })
    mkdirSync(path.join(mono, 'ignored-pkg'), { recursive: true })

    writeFileSync(
      path.join(vowenRoot, '.config/pnpm-workspace.vowen.yaml'),
      [
        'catalog:',
        "  'typescript': 7.1.2",
        'minimumReleaseAgeExclude:',
        "  'typescript@7.1.2': 2026-12-17",
        "  '@typescript/typescript-darwin-arm64@7.1.2': 2026-12-17",
        "  '@typescript/typescript-linux-x64@7.1.2': 2026-12-17",
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(vowenRoot, 'package.json'),
      JSON.stringify({ name: 'vowen' }),
    )

    const monoWsPath = path.join(mono, 'pnpm-workspace.yaml')
    writeFileSync(
      monoWsPath,
      [
        'packages: [app, app/report-ui]',
        'minimumReleaseAge: 10080',
        'minimumReleaseAgeExclude:',
        '  - typescript@7.1.0',
        '',
      ].join('\n'),
    )
    writeFileSync(
      path.join(mono, 'package.json'),
      JSON.stringify({ name: 'frakt-root', private: true }),
    )
    const appPkgPath = path.join(mono, 'app/package.json')
    writeFileSync(
      appPkgPath,
      JSON.stringify({
        name: 'frakt-app',
        devDependencies: { typescript: '7.1.0' },
      }),
    )
    const uiPkgPath = path.join(mono, 'app/report-ui/package.json')
    writeFileSync(
      uiPkgPath,
      JSON.stringify({
        name: 'frakt-report-ui',
        devDependencies: { typescript: '7.1.2' },
      }),
    )
    const ignoredPkgPath = path.join(mono, 'ignored-pkg/package.json')
    writeFileSync(
      ignoredPkgPath,
      JSON.stringify({
        name: 'ignored-pkg',
        devDependencies: { typescript: '5.0.0' },
      }),
    )

    const checkRes = await runDepBump({
      pkg: 'typescript',
      adopted: true,
      apply: false,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => TS_PACKUMENT,
    })
    assert.equal(checkRes.ok, true)
    assert.equal(checkRes.canonicalChanged, false)
    assert.equal(checkRes.adopted.length, 1)
    assert.deepEqual(checkRes.adopted[0]?.touchedFiles, [
      'app/package.json',
      'pnpm-workspace.yaml',
    ])

    const applyRes = await runDepBump({
      pkg: 'typescript',
      adopted: true,
      apply: true,
      skipInstall: true,
      skipVerify: true,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => TS_PACKUMENT,
    })
    assert.equal(applyRes.ok, true)
    assert.equal(
      (
        JSON.parse(readFileSync(appPkgPath, 'utf8')) as {
          devDependencies: { typescript: string }
        }
      ).devDependencies.typescript,
      '7.1.2',
    )
    assert.equal(
      (
        JSON.parse(readFileSync(ignoredPkgPath, 'utf8')) as {
          devDependencies: { typescript: string }
        }
      ).devDependencies.typescript,
      '5.0.0',
    )
    const updatedMonoWs = readFileSync(monoWsPath, 'utf8')
    assert.doesNotMatch(updatedMonoWs, /typescript@7\.1\.0/u)
    assert.match(updatedMonoWs, /typescript@7\.1\.2/u)
    assert.match(updatedMonoWs, /@typescript\/typescript-darwin-arm64@7\.1\.2/u)

    const secondCheck = await runDepBump({
      pkg: 'typescript',
      adopted: true,
      apply: false,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => TS_PACKUMENT,
    })
    assert.equal(secondCheck.ok, true)
    assert.equal(secondCheck.canonicalChanged, false)
    assert.deepEqual(secondCheck.adopted, [])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('updateRepoWorkspaceYaml handles flow-style soak arrays, multi-version OR specs, empty-after-prune, and catalog comment preservation', () => {
  const freshTs = resolveReleaseFromPackument({
    pkg: 'typescript',
    packument: TS_PACKUMENT,
    today: '2026-12-18',
  })
  const soakedTs = resolveReleaseFromPackument({
    pkg: 'typescript',
    requestedVersion: '7.1.0',
    packument: TS_PACKUMENT,
    today: '2026-12-18',
  })

  // Flow-style minimumReleaseAgeExclude already containing all family entries is strictly idempotent
  const flowUpToDate = [
    'minimumReleaseAge: 10080',
    'minimumReleaseAgeExclude: [typescript@7.1.2, "@typescript/typescript-darwin-arm64@7.1.2", "@typescript/typescript-linux-x64@7.1.2"]',
    'catalog:',
    '  typescript: 7.1.2',
    '',
  ].join('\n')
  assert.equal(updateRepoWorkspaceYaml(flowUpToDate, freshTs), flowUpToDate)

  // Flow-style minimumReleaseAgeExclude with unrelated entries expands in-place without duplicate keys
  const flowWithOther = [
    'minimumReleaseAge: 10080',
    'minimumReleaseAgeExclude: [foo@1.0.0]',
    'catalog:',
    "  typescript: '7.1.0' # keep comment",
    '',
  ].join('\n')
  const updatedFlow = updateRepoWorkspaceYaml(flowWithOther, freshTs)
  assert.equal(
    updatedFlow.match(/^minimumReleaseAgeExclude:/gmu)?.length,
    1,
    'must not emit duplicate minimumReleaseAgeExclude key',
  )
  assert.match(updatedFlow, /^ {2}- foo@1\.0\.0$/mu)
  assert.match(updatedFlow, /^ {2}typescript: '7\.1\.2' # keep comment$/mu)
  assert.equal(updateRepoWorkspaceYaml(updatedFlow, freshTs), updatedFlow)

  // Multi-version OR syntax prunes stale version without duplicating target version
  const orSyntax = [
    'minimumReleaseAge: 10080',
    'catalog:',
    '  typescript: 7.1.2',
    'minimumReleaseAgeExclude:',
    '  - "typescript@7.1.0 || 7.1.2"',
    '  - "@typescript/typescript-darwin-arm64@7.1.2"',
    '  - "@typescript/typescript-linux-x64@7.1.2"',
    '',
  ].join('\n')
  const afterOr = updateRepoWorkspaceYaml(orSyntax, freshTs)
  assert.equal(afterOr.match(/typescript@7\.1\.2/gu)?.length, 1)
  assert.doesNotMatch(afterOr, /7\.1\.0/u)
  assert.equal(updateRepoWorkspaceYaml(afterOr, freshTs), afterOr)

  // Pruning the last entry in minimumReleaseAgeExclude produces valid empty array syntax
  const onlyTsSoak = [
    'minimumReleaseAge: 10080',
    'minimumReleaseAgeExclude:',
    '  - typescript@7.1.0',
    'catalog:',
    '  typescript: 7.1.0',
    '',
  ].join('\n')
  const prunedEmpty = updateRepoWorkspaceYaml(onlyTsSoak, soakedTs)
  assert.match(prunedEmpty, /^minimumReleaseAgeExclude: \[\]$/mu)
  assert.equal(updateRepoWorkspaceYaml(prunedEmpty, soakedTs), prunedEmpty)
})

test('updateWorkspacePeerOverrides, updateRepoWorkspaceYaml, and updatePackageJsonPins support pnpm 13 :peer overrides', () => {
  const freshTs = resolveReleaseFromPackument({
    pkg: 'typescript',
    packument: TS_PACKUMENT,
    today: '2026-12-18',
  })

  const wsWithPeerOverrides = [
    'minimumReleaseAge: 10080',
    'virtualStoreType: global',
    'overrides: # pnpm 13 peer rules',
    "  'typescript:peer': '5 || 6'",
    "  'eslint-plugin>typescript:peer': '5 || 6' # keep comment",
    "  'eslint-plugin@>=1 <3>typescript:peer': '5 || 6'",
    "  'drop-pkg>typescript:peer': '-'",
    "  'ref-pkg>typescript:peer': '$typescript'",
    "  'typescript@5:peer': '5'",
    "  'other:peer': '1 || 2'",
    '',
  ].join('\n')

  const peerOnly = updateWorkspacePeerOverrides(
    wsWithPeerOverrides,
    'typescript',
    '7.1.2',
  )
  assert.match(peerOnly, /'typescript:peer': '5 \|\| 6 \|\| 7'/u)
  assert.match(
    peerOnly,
    /'eslint-plugin>typescript:peer': '5 \|\| 6 \|\| 7' # keep comment/u,
  )
  assert.match(
    peerOnly,
    /'eslint-plugin@>=1 <3>typescript:peer': '5 \|\| 6 \|\| 7'/u,
  )
  // Removal ('-'), root-ref ('$pkg'), version-pinned peer selector, and unrelated package stay untouched
  assert.match(peerOnly, /'drop-pkg>typescript:peer': '-'/u)
  assert.match(peerOnly, /'ref-pkg>typescript:peer': '\$typescript'/u)
  assert.match(peerOnly, /'typescript@5:peer': '5'/u)
  assert.match(peerOnly, /'other:peer': '1 \|\| 2'/u)
  // Strictly idempotent
  assert.equal(
    updateWorkspacePeerOverrides(peerOnly, 'typescript', '7.1.2'),
    peerOnly,
  )

  // updateRepoWorkspaceYaml updates :peer overrides and attaches soak excludes
  const updatedWs = updateRepoWorkspaceYaml(wsWithPeerOverrides, freshTs)
  assert.match(updatedWs, /'typescript:peer': '5 \|\| 6 \|\| 7'/u)
  assert.match(updatedWs, /^minimumReleaseAgeExclude:/mu)
  assert.match(updatedWs, /typescript@7\.1\.2/u)
  assert.equal(updateRepoWorkspaceYaml(updatedWs, freshTs), updatedWs)

  // Non-exact plain overrides ('$ref', ranges, '-') must not be overwritten
  const wsWithNonExactOverrides = [
    'overrides:',
    "  typescript: '$typescript'",
    '',
  ].join('\n')
  assert.equal(
    updateRepoWorkspaceYaml(wsWithNonExactOverrides, freshTs),
    wsWithNonExactOverrides,
  )

  // package.json pnpm.overrides :peer entries are also updated if present
  const pkgPeerRes = updatePackageJsonPins(
    JSON.stringify({
      name: 'compat-pkg',
      pnpm: {
        overrides: {
          'typescript:peer': '5 || 6',
          'foo>typescript:peer': '5 || 6',
          'drop>typescript:peer': '-',
          'ref>typescript:peer': '$typescript',
          'other:peer': '1 || 2',
        },
      },
    }),
    'typescript',
    '7.1.2',
  )
  assert.equal(pkgPeerRes.changed, true)
  const parsedPkg = JSON.parse(pkgPeerRes.updated) as {
    pnpm: { overrides: Record<string, string> }
  }
  assert.equal(parsedPkg.pnpm.overrides['typescript:peer'], '5 || 6 || 7')
  assert.equal(parsedPkg.pnpm.overrides['foo>typescript:peer'], '5 || 6 || 7')
  assert.equal(parsedPkg.pnpm.overrides['drop>typescript:peer'], '-')
  assert.equal(parsedPkg.pnpm.overrides['ref>typescript:peer'], '$typescript')
  assert.equal(parsedPkg.pnpm.overrides['other:peer'], '1 || 2')
  assert.equal(
    updatePackageJsonPins(pkgPeerRes.updated, 'typescript', '7.1.2').changed,
    false,
  )
})

test('selectVerifyCommand handles repository-commands.json, missing root test/ dir, and workspace member fallbacks', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-verify-cmd-'))
  try {
    // Repo like frakt: root test delegates to repository/commands.mts test with no root test/ dir,
    // and root exposes test:fast -> picks pnpm run test:fast
    const fraktLike = path.join(base, 'frakt-like')
    mkdirSync(path.join(fraktLike, '.config'), { recursive: true })
    writeFileSync(
      path.join(fraktLike, 'package.json'),
      JSON.stringify({
        name: 'frakt-like',
        scripts: {
          'test:fast': 'pnpm --filter @frakt/core run test:fast',
          test: 'node .vowen/scripts/repository/commands.mts test',
        },
      }),
    )
    writeFileSync(
      path.join(fraktLike, '.config/repository-commands.json'),
      JSON.stringify({
        tasks: { lint: [['pnpm', 'exec', 'oxlint', '.']] },
        testPatterns: ['test/**/*.test.mts'],
      }),
    )
    assert.deepEqual(selectVerifyCommand(fraktLike), [
      'pnpm',
      ['run', 'test:fast'],
    ])

    // Monorepo without root test:fast AND without root test/ dir -> skips broken root test,
    // falls back to workspace member script
    const wsFallback = path.join(base, 'ws-fallback')
    mkdirSync(path.join(wsFallback, '.config'), { recursive: true })
    mkdirSync(path.join(wsFallback, 'app'), { recursive: true })
    writeFileSync(
      path.join(wsFallback, 'pnpm-workspace.yaml'),
      'packages:\n  - app\n',
    )
    writeFileSync(
      path.join(wsFallback, 'package.json'),
      JSON.stringify({
        name: 'ws-root',
        scripts: {
          test: 'node .vowen/scripts/repository/commands.mts test',
          'check:code-is-law': 'node .vowen/scripts/code-is-law/check.mts',
        },
      }),
    )
    writeFileSync(
      path.join(wsFallback, '.config/repository-commands.json'),
      JSON.stringify({
        tasks: { lint: [['pnpm', 'exec', 'oxlint', '.']] },
        testPatterns: ['test/**/*.test.mts'],
      }),
    )
    writeFileSync(
      path.join(wsFallback, 'app/package.json'),
      JSON.stringify({
        name: '@ws/core',
        scripts: { 'test:fast': 'vitest run' },
      }),
    )
    assert.deepEqual(selectVerifyCommand(wsFallback), [
      'pnpm',
      ['--filter', '@ws/core', 'run', 'test:fast'],
    ])

    // Explicit tasks.test in repository-commands.json makes root pnpm test runnable even without test/ dir
    const explicitTask = path.join(base, 'explicit-task')
    mkdirSync(path.join(explicitTask, '.config'), { recursive: true })
    writeFileSync(
      path.join(explicitTask, 'package.json'),
      JSON.stringify({
        name: 'explicit-task',
        scripts: { test: 'node .vowen/scripts/repository/commands.mts test' },
      }),
    )
    writeFileSync(
      path.join(explicitTask, '.config/repository-commands.json'),
      JSON.stringify({
        tasks: { test: [['pnpm', 'exec', 'vitest', 'run']] },
      }),
    )
    assert.deepEqual(selectVerifyCommand(explicitTask), ['pnpm', ['test']])

    // Root test/ directory present makes repository/commands.mts test runnable
    const withRootTestDir = path.join(base, 'with-test-dir')
    mkdirSync(path.join(withRootTestDir, 'test'), { recursive: true })
    writeFileSync(
      path.join(withRootTestDir, 'package.json'),
      JSON.stringify({
        name: 'with-test-dir',
        scripts: { test: 'node .vowen/scripts/repository/commands.mts test' },
      }),
    )
    assert.deepEqual(selectVerifyCommand(withRootTestDir), ['pnpm', ['test']])

    // Fallback to repository-commands.json tasks.lint when package.json has no scripts
    const configOnly = path.join(base, 'config-only')
    mkdirSync(path.join(configOnly, '.config'), { recursive: true })
    writeFileSync(
      path.join(configOnly, '.config/repository-commands.json'),
      JSON.stringify({
        tasks: { lint: [['pnpm', 'exec', 'oxlint', '.']] },
      }),
    )
    assert.deepEqual(selectVerifyCommand(configOnly), [
      'pnpm',
      ['exec', 'oxlint', '.'],
    ])

    // Default npm placeholder test script is skipped in favor of workspace/config fallbacks
    const placeholder = path.join(base, 'placeholder')
    mkdirSync(path.join(placeholder, '.config'), { recursive: true })
    writeFileSync(
      path.join(placeholder, 'package.json'),
      JSON.stringify({
        name: 'placeholder',
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
    )
    writeFileSync(
      path.join(placeholder, '.config/repository-commands.json'),
      JSON.stringify({
        tasks: { lint: [['pnpm', 'exec', 'oxlint', '.']] },
      }),
    )
    assert.deepEqual(selectVerifyCommand(placeholder), [
      'pnpm',
      ['exec', 'oxlint', '.'],
    ])
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('runDepBump guards against downgrading ahead repos and skips repo-local patchedDependencies unless forced', async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-dep-bump-guards-'))
  try {
    const vowenRoot = path.join(base, 'vowen')
    const aheadSibling = path.join(base, 'acorn-ag')
    const patchedSibling = path.join(base, 'aiah')
    const behindSibling = path.join(base, 'behind-app')
    mkdirSync(path.join(vowenRoot, '.config'), { recursive: true })
    mkdirSync(path.join(aheadSibling, '.vowen'), { recursive: true })
    mkdirSync(path.join(patchedSibling, '.vowen'), { recursive: true })
    mkdirSync(path.join(behindSibling, '.vowen'), { recursive: true })

    writeFileSync(
      path.join(vowenRoot, '.config/pnpm-workspace.vowen.yaml'),
      ['catalog:', "  'magic-string': 1.4.2", "  'vitest': 5.0.3", ''].join(
        '\n',
      ),
    )
    writeFileSync(
      path.join(vowenRoot, 'package.json'),
      JSON.stringify({ name: 'vowen' }),
    )

    const aheadWsPath = path.join(aheadSibling, 'pnpm-workspace.yaml')
    const aheadWsOriginal = [
      'minimumReleaseAge: 10080',
      'catalog:',
      '  magic-string: 1.4.5',
      '  vitest: ^5.1.2',
      '',
    ].join('\n')
    writeFileSync(aheadWsPath, aheadWsOriginal)
    writeFileSync(
      path.join(aheadSibling, 'package.json'),
      JSON.stringify({
        name: 'acorn-ag',
        devDependencies: { 'magic-string': '^1.4.5' },
      }),
    )

    const patchedWsPath = path.join(patchedSibling, 'pnpm-workspace.yaml')
    const patchedWsOriginal = [
      'catalog:',
      '  vitest: 5.0.3',
      'patchedDependencies:',
      '  vitest@5.0.3: patches/aiah/vitest@5.0.3.patch',
      '',
    ].join('\n')
    writeFileSync(patchedWsPath, patchedWsOriginal)
    writeFileSync(
      path.join(patchedSibling, 'package.json'),
      JSON.stringify({ name: 'aiah' }),
    )

    const behindWsPath = path.join(behindSibling, 'pnpm-workspace.yaml')
    writeFileSync(
      behindWsPath,
      ['catalog:', '  magic-string: 1.4.1', '  vitest: 5.0.3', ''].join('\n'),
    )
    writeFileSync(
      path.join(behindSibling, 'package.json'),
      JSON.stringify({ name: 'behind-app' }),
    )

    const magicPackument: NpmPackument = {
      name: 'magic-string',
      'dist-tags': { latest: '1.4.3' },
      time: { '1.4.3': '2026-12-17T00:00:00Z' },
      versions: { '1.4.3': {} },
    }
    const vitestPackument: NpmPackument = {
      name: 'vitest',
      'dist-tags': { latest: '5.1.2' },
      time: { '5.1.2': '2026-12-17T00:00:00Z' },
      versions: { '5.1.2': {} },
    }

    // Bumping magic-string to 1.4.3 updates behind-app but refuses to downgrade acorn-ag (1.4.5)
    const magicApply = await runDepBump({
      pkg: 'magic-string',
      adopted: true,
      apply: true,
      skipInstall: true,
      skipVerify: true,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => magicPackument,
    })
    assert.equal(magicApply.ok, true)
    assert.deepEqual(
      magicApply.adopted.map(r => r.repo),
      ['behind-app'],
    )
    assert.deepEqual(
      magicApply.skippedAdopted.map(s => ({ repo: s.repo, reason: s.reason })),
      [{ repo: 'acorn-ag', reason: 'ahead' }],
    )
    assert.equal(readFileSync(aheadWsPath, 'utf8'), aheadWsOriginal)
    assert.match(readFileSync(behindWsPath, 'utf8'), /magic-string: 1\.4\.3/u)

    // Bumping vitest to 5.1.2 updates behind-app, skips aiah (patched) and acorn-ag (^5.1.2 floor)
    const vitestCheck = await runDepBump({
      pkg: 'vitest',
      adopted: true,
      apply: false,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => vitestPackument,
    })
    assert.equal(vitestCheck.ok, true)
    assert.deepEqual(
      vitestCheck.adopted.map(r => r.repo),
      ['behind-app'],
    )
    assert.deepEqual(
      vitestCheck.skippedAdopted.map(s => ({ repo: s.repo, reason: s.reason })),
      [
        { repo: 'acorn-ag', reason: 'ahead' },
        { repo: 'aiah', reason: 'patched' },
      ],
    )
    assert.equal(readFileSync(patchedWsPath, 'utf8'), patchedWsOriginal)

    // Passing force: true explicitly overrides both guards
    const forcedVitest = await runDepBump({
      pkg: 'vitest',
      adopted: true,
      apply: true,
      force: true,
      skipInstall: true,
      skipVerify: true,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => vitestPackument,
    })
    assert.equal(forcedVitest.ok, true)
    assert.deepEqual(forcedVitest.skippedAdopted, [])
    assert.deepEqual(
      forcedVitest.adopted.map(r => r.repo),
      ['acorn-ag', 'aiah', 'behind-app'],
    )
    assert.match(readFileSync(patchedWsPath, 'utf8'), /vitest: 5\.1\.2/u)

    // Package manager downgrade guard: never downgrade pnpm@12.30.1 -> 12.28.0 unless forced,
    // report skippedAhead, and preserve integrity hash on no-op target version match
    const pnpmNoDowngrade = updatePackageJsonPins(
      JSON.stringify({
        name: 'demo',
        packageManager: 'pnpm@12.30.1',
        engines: { pnpm: '>=12.30.1' },
      }),
      'pnpm',
      '12.28.0',
    )
    assert.equal(pnpmNoDowngrade.changed, false)
    assert.equal(pnpmNoDowngrade.skippedAhead, true)

    const pnpmWithHash = updatePackageJsonPins(
      JSON.stringify({
        name: 'demo',
        packageManager: 'pnpm@12.30.1+sha512.abcdef',
      }),
      'pnpm',
      '12.30.1',
    )
    assert.equal(pnpmWithHash.changed, false)
    assert.equal(pnpmWithHash.skippedAhead, false)

    // Canonical catalog downgrade is refused unless forced (prevents canonical/root split-brain)
    const canonicalDowngrade = await runDepBump({
      pkg: 'magic-string',
      version: '1.4.2',
      apply: true,
      skipInstall: true,
      skipVerify: true,
      rootDir: vowenRoot,
      baseDir: base,
      today: '2026-12-18',
      fetchPackument: async () => ({
        name: 'magic-string',
        'dist-tags': { latest: '1.4.3' },
        time: { '1.4.2': '2026-12-10T00:00:00Z' },
        versions: { '1.4.2': {} },
      }),
    })
    assert.equal(canonicalDowngrade.ok, false)
    assert.match(canonicalDowngrade.error ?? '', /Refusing to downgrade/u)

    // Ahead repo soak excludes must NOT be pruned when another catalog/file already matches target
    const mixedAheadWs = [
      'minimumReleaseAge: 10080',
      'catalog:',
      '  magic-string: 1.4.5',
      'minimumReleaseAgeExclude:',
      '  - magic-string@1.4.5',
      '',
    ].join('\n')
    const freshMagic = resolveReleaseFromPackument({
      pkg: 'magic-string',
      packument: magicPackument,
      today: '2026-12-18',
    })
    assert.equal(
      updateRepoWorkspaceYaml(mixedAheadWs, freshMagic, {
        forceSoakBlock: true,
      }),
      mixedAheadWs,
    )
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('bump CLI supports --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['scripts/update/dep/bump.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /Bump a dependency/u)
})
