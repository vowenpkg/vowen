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
import { test } from 'node:test'
import {
  normalizeIgnoreFileContent,
  runAutofixCli,
  runSafeAutofixers,
} from '../../../../packages/check/code-is-law/fixers.mts'
import {
  SCOPED_CHECKS,
  discoverChangedFiles,
  runScopedChecks,
  runScopedChecksCli,
  selectScopedChecks,
} from '../../../../packages/check/code-is-law/scoped-runner.mts'

test('normalizeIgnoreFileContent and runSafeAutofixers fix ignore files, soak exclusions, fetch-allowlist, and catalog', () => {
  assert.equal(
    normalizeIgnoreFileContent('# c\r\ndist\\a\r\ndist/a\r\n'),
    '# c\ndist/a\n',
  )

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fixers-'))
  try {
    assert.equal(runAutofixCli([], root), 0)

    mkdirSync(path.join(root, '.config'), { recursive: true })
    mkdirSync(path.join(root, 'data'), { recursive: true })
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    writeFileSync(path.join(root, '.gitignore'), 'dist\\out\r\ndist/out\r\n')
    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      'minimumReleaseAgeExclude:\n  # removable: 2026-01-01\n  - old@1.0.0\n  - keep@2.0.0\n',
    )
    writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'packages:\n  keep@2.0.0: {}\n')
    writeFileSync(
      path.join(root, '.config/fetch-allowlist.json'),
      JSON.stringify({
        hosts: [{ host: 'api.github.com', scopes: ['runtime'] }],
        allowDomains: ['stale.example.com'],
      }),
    )
    writeFileSync(
      path.join(root, 'data/scripts-catalog.generated.json'),
      '{"stale":true}\n',
    )

    // Dry-run reports all 4 without mutating disk
    assert.equal(
      runAutofixCli(['--dry-run', '--today', '2026-12-07'], root),
      0,
    )
    assert.ok(readFileSync(path.join(root, '.gitignore'), 'utf8').includes('\r\n'))

    // Real run via CLI applies all 4 (covers FIXED output branch too)
    assert.equal(runAutofixCli(['--today', '2026-12-07'], root), 0)
    assert.equal(readFileSync(path.join(root, '.gitignore'), 'utf8'), 'dist/out\n')
    assert.ok(
      !readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8').includes('old@1.0.0'),
    )
    assert.deepEqual(
      JSON.parse(
        readFileSync(path.join(root, '.config/fetch-allowlist.json'), 'utf8'),
      ).allowDomains,
      ['api.github.com'],
    )
    assert.equal(runSafeAutofixers(root, { today: '2026-12-07' }).changedCount, 0)
    assert.equal(runAutofixCli(['--json'], root), 0)

    // Edge cases: malformed / non-object / incomplete allowlist JSON and no lockfile
    rmSync(path.join(root, 'pnpm-lock.yaml'))
    writeFileSync(path.join(root, '.config/fetch-allowlist.json'), '{bad')
    assert.equal(runSafeAutofixers(root).changedCount, 0)
    writeFileSync(path.join(root, '.config/fetch-allowlist.json'), '[]')
    assert.equal(runSafeAutofixers(root).changedCount, 0)
    writeFileSync(path.join(root, '.config/fetch-allowlist.json'), '{}')
    assert.equal(runSafeAutofixers(root).changedCount, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/fixers.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})

test('scoped-runner selects relevant checks by changed files, git status, and group', () => {
  assert.ok(SCOPED_CHECKS.length >= 15)
  assert.equal(selectScopedChecks([]).length, 0)
  assert.ok(selectScopedChecks([], 'parity').length === 1)

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-scoped-'))
  try {
    // Non-git dir returns empty changed files
    assert.deepEqual(discoverChangedFiles(root), [])

    // Exercise every matcher via --files + --list-checks
    assert.equal(runScopedChecksCli(['--list-checks'], root), 0)
    assert.equal(runScopedChecksCli(['--list-checks', '--json'], root), 0)

    const allFiles = [
      'AGENTS.md',
      'skills/a/SKILL.md',
      '.github/workflows/ci.yml',
      'package.json',
      '.oxlintrc.json',
      '.config/.markdownlint-cli2.jsonc',
      '.config/taze.config.mts',
      'vitest.config.mts',
      'rolldown.config.mts',
      'tsconfig.json',
      '.gitignore',
      'Dockerfile',
      'pnpm-workspace.yaml',
      '.npmrc',
      'packages/check/code-is-law/x.mts',
      'redis.conf',
    ]
    const passSummary = runScopedChecks(root, { files: allFiles })
    assert.equal(passSummary.ok, true)
    assert.equal(passSummary.executedChecks.length, SCOPED_CHECKS.length)
    assert.equal(
      runScopedChecksCli(['--files', '.npmrc,.mise.toml'], root),
      0,
    )
    assert.equal(
      runScopedChecksCli(['--group', 'parity', '--json'], root),
      0,
    )

    // Failing check via --files
    writeFileSync(path.join(root, 'redis.conf'), 'protected-mode no\n')
    assert.equal(runScopedChecksCli(['--files', 'redis.conf'], root), 1)

    // Exercise file-scoped fast-paths (file-size, secrets, rolldown) and group fallbacks.
    mkdirSync(path.join(root, 'packages/check/code-is-law'), { recursive: true })
    writeFileSync(
      path.join(root, 'packages/check/code-is-law/huge.mts'),
      'export const x = 1\n'.repeat(550),
    )
    writeFileSync(
      path.join(root, 'packages/check/code-is-law/small.mts'),
      'export const y = 2\n',
    )
    writeFileSync(
      path.join(root, 'rolldown.config.mts'),
      'export default { output: { minify: true } }\n',
    )
    writeFileSync(
      path.join(root, 'secret.ts'),
      `export const tok = '${'ghp_' + 'A'.repeat(36)}'\n`,
    )
    const scopedFail = runScopedChecks(root, {
      files: [
        'packages/check/code-is-law/huge.mts',
        'packages/check/code-is-law/small.mts',
        'packages/check/code-is-law/readme.md',
        'packages/check/code-is-law/missing.mts',
        'rolldown.config.mts',
        'docs/rolldown.md',
        'missing.config.mts',
        'secret.ts',
        'image.png',
        'missing.ts',
      ],
    })
    assert.equal(scopedFail.ok, false)
    assert.equal(
      scopedFail.executedChecks.find(c => c.id === 'file-size')?.ok,
      false,
    )
    assert.equal(
      scopedFail.executedChecks.find(c => c.id === 'rolldown-config')?.ok,
      false,
    )
    assert.equal(
      scopedFail.executedChecks.find(c => c.id === 'secrets')?.ok,
      false,
    )

    // Empty-file group runs hit the fallback paths for file-size, secrets, rolldown.
    assert.equal(runScopedChecks(root, { files: [], group: 'vowen' }).ok, false)
    assert.equal(runScopedChecks(root, { files: [], group: 'security' }).ok, true)
    assert.equal(runScopedChecks(root, { files: [], group: 'js' }).ok, false)

    // Git discovery including staged + rename format
    spawnSync('git', ['init', '-q'], { cwd: root })
    spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: root })
    writeFileSync(path.join(root, 'a.txt'), 'hi\n')
    spawnSync('git', ['add', 'a.txt'], { cwd: root })
    spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: root })
    spawnSync('git', ['mv', 'a.txt', 'b.txt'], { cwd: root })
    assert.deepEqual(discoverChangedFiles(root, false), [
      'b.txt',
      'packages/',
      'redis.conf',
      'rolldown.config.mts',
      'secret.ts',
    ])
    assert.deepEqual(discoverChangedFiles(root, true), ['b.txt'])
    assert.equal(runScopedChecksCli(['--staged'], root), 0)
    assert.equal(runScopedChecks(root).changedFiles.includes('b.txt'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/scoped-runner.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
