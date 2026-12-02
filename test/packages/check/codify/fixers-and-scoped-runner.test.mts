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
} from '../../../../packages/check/codify/fixers.mts'
import {
  SCOPED_CHECKS,
  discoverChangedFiles,
  runScopedChecks,
  runScopedChecksCli,
  selectScopedChecks,
} from '../../../../packages/check/codify/scoped-runner.mts'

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
    writeFileSync(
      path.join(root, 'pnpm-lock.yaml'),
      'packages:\n  keep@2.0.0: {}\n',
    )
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
    assert.equal(runAutofixCli(['--dry-run', '--today', '2026-12-07'], root), 0)
    assert.ok(
      readFileSync(path.join(root, '.gitignore'), 'utf8').includes('\r\n'),
    )

    // Real run via CLI applies all 4 (covers FIXED output branch too)
    assert.equal(runAutofixCli(['--today', '2026-12-07'], root), 0)
    assert.equal(
      readFileSync(path.join(root, '.gitignore'), 'utf8'),
      'dist/out\n',
    )
    assert.ok(
      !readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8').includes(
        'old@1.0.0',
      ),
    )
    assert.deepEqual(
      JSON.parse(
        readFileSync(path.join(root, '.config/fetch-allowlist.json'), 'utf8'),
      ).allowDomains,
      ['api.github.com'],
    )
    assert.equal(
      runSafeAutofixers(root, { today: '2026-12-07' }).changedCount,
      0,
    )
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
    ['packages/check/codify/fixers.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})

test('runSafeAutofixers executes fixCommands with dry-run, deduplication, and exit status', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fixcmds-'))
  try {
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    writeFileSync(path.join(root, 'scripts', 'ok.mts'), 'process.exit(0)\n')
    writeFileSync(path.join(root, 'scripts', 'fail.mts'), 'process.exit(2)\n')

    const drySummary = runSafeAutofixers(root, {
      dryRun: true,
      fixCommands: ['node scripts/ok.mts', 'node scripts/ok.mts', '   '],
    })
    assert.equal(drySummary.actions.length, 1)
    assert.equal(drySummary.actions[0]?.applied, false)
    assert.match(
      drySummary.actions[0]?.detail ?? '',
      /^Would execute fixCommand:/,
    )

    const runSummary = runSafeAutofixers(root, {
      dryRun: false,
      fixCommands: [
        'node scripts/ok.mts',
        'node scripts/fail.mts',
        `${process.execPath} -e process.exit(0)`,
      ],
    })
    assert.equal(runSummary.actions.length, 3)
    assert.equal(runSummary.actions[0]?.applied, true)
    assert.match(runSummary.actions[0]?.detail ?? '', /^Executed fixCommand:/)
    assert.equal(runSummary.actions[1]?.applied, false)
    assert.match(
      runSummary.actions[1]?.detail ?? '',
      /^fixCommand failed \(exit 2\):/,
    )
    assert.equal(runSummary.actions[2]?.applied, false)
    assert.match(
      runSummary.actions[2]?.detail ?? '',
      /^Rejected fixCommand outside committed-script \/ pnpm-run allowlist:/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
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
      'sgconfig.yml',
      '.config/.markdownlint-cli2.jsonc',
      '.config/taze.config.mts',
      'vitest.config.mts',
      'rolldown.config.mts',
      'tsconfig.json',
      '.gitignore',
      'Dockerfile',
      'pnpm-workspace.yaml',
      '.npmrc',
      'packages/check/codify/x.mts',
      'docs/guide.md',
      'redis.conf',
    ]
    const passSummary = runScopedChecks(root, { files: allFiles })
    assert.equal(passSummary.ok, true)
    assert.equal(passSummary.executedChecks.length, SCOPED_CHECKS.length)
    assert.deepEqual(
      selectScopedChecks(['.config/ast-grep/rules/no-eval-call.yml']).map(
        c => c.id,
      ),
      ['ast-grep-config', 'ghcr', 'secrets'],
    )
    assert.equal(runScopedChecksCli(['--files', '.npmrc,.mise.toml'], root), 0)
    assert.equal(runScopedChecksCli(['--group', 'parity', '--json'], root), 0)

    // Failing check via --files
    writeFileSync(path.join(root, 'redis.conf'), 'protected-mode no\n')
    assert.equal(runScopedChecksCli(['--files', 'redis.conf'], root), 1)

    // Exercise file-scoped fast-paths (file-size, secrets, rolldown) and group fallbacks.
    mkdirSync(path.join(root, 'packages/check/codify'), {
      recursive: true,
    })
    writeFileSync(
      path.join(root, 'packages/check/codify/huge.mts'),
      'export const x = 1\n'.repeat(550),
    )
    writeFileSync(
      path.join(root, 'packages/check/codify/small.mts'),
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
        'packages/check/codify/huge.mts',
        'packages/check/codify/small.mts',
        'packages/check/codify/readme.md',
        'packages/check/codify/missing.mts',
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
    assert.equal(
      runScopedChecks(root, { files: [], group: 'security' }).ok,
      true,
    )
    assert.equal(runScopedChecks(root, { files: [], group: 'js' }).ok, false)

    // Git discovery including staged + rename format
    spawnSync('git', ['init', '-q'], { cwd: root })
    spawnSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: root,
    })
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
    ['packages/check/codify/scoped-runner.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})

test('runSafeAutofixers refreshes stale data/actions-registry.generated.json in dependency order', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-fixers-reg-'))
  try {
    mkdirSync(path.join(root, 'scripts'), { recursive: true })
    mkdirSync(path.join(root, 'data'), { recursive: true })
    writeFileSync(
      path.join(root, 'scripts/demo.mts'),
      "#!/usr/bin/env node\nconst meta = { describe: 'Demo CLI', help: 'Usage: demo', json: 'native' }\n",
    )
    writeFileSync(path.join(root, 'data/scripts-catalog.generated.json'), '{}')
    writeFileSync(path.join(root, 'data/actions-registry.generated.json'), '{}')

    const summary = runSafeAutofixers(root)
    const fixerNames = summary.actions.map(a => a.fixer)
    assert.ok(fixerNames.includes('refresh-script-catalog'))
    assert.ok(fixerNames.includes('refresh-actions-registry'))
    assert.ok(
      fixerNames.indexOf('refresh-script-catalog') <
        fixerNames.indexOf('refresh-actions-registry'),
    )
    assert.equal(runSafeAutofixers(root).changedCount, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
