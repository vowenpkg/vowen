import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { parse } from '@optique/core/parser'

import { main, parser } from '../../../src/vowen/cli.mts'
import { apply, plan } from '../../../src/vowen/plan.mts'
import { VOWEN_PRESET_VERSION } from '../../../src/vowen/presets.mts'
import { mergePinnedDevDependencies } from '../../../src/vowen/repo-scripts.mts'

function makeTempGitRepo(t: test.TestContext, manifest?: object) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-presets-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gitInit = spawnSync('git', ['init', '--quiet', dir], {
    encoding: 'utf8',
  })
  assert.equal(gitInit.status, 0, gitInit.stderr)
  if (manifest) {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify(manifest, null, 2),
    )
  }
  return dir
}

test('CLI parser accepts --presets on setup and main applies pinned devDependencies', async t => {
  const parsed = parse(parser(), [
    'setup',
    '--presets',
    'fmt,check/ci',
    '--dry-run',
  ])
  assert.equal(parsed.success, true)
  if (parsed.success) {
    assert.equal(parsed.value.task, 'setup')
    assert.equal(parsed.value.presets, 'fmt,check/ci')
    assert.equal(parsed.value.dryRun, true)
  }

  const root = makeTempGitRepo(t, {
    name: 'demo-app',
    version: '0.0.0',
    private: true,
    devDependencies: {
      '@vowen/existing': '1.2.3',
    },
  })

  const logs: string[] = []
  const origLog = console.log
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '))
  try {
    await main([
      'setup',
      '--root',
      root,
      '--presets',
      ' fmt , check/ci ',
      '--dry-run',
      '--json',
    ])
    const preview = JSON.parse(logs.at(-1)!) as {
      presets: string[]
      snippets: string[]
    }
    assert.deepEqual(preview.presets, ['fmt/recommended', 'check/ci'])
    assert.ok(preview.snippets.includes('repository/commands'))
    assert.ok(preview.snippets.includes('action/check'))

    await main([
      'setup',
      '--root',
      root,
      '--presets',
      'fmt,check/ci',
      '--apply',
      '--json',
    ])
  } finally {
    console.log = origLog
  }

  const pkg = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as { devDependencies: Record<string, string> }
  assert.equal(pkg.devDependencies['@vowen/fmt'], VOWEN_PRESET_VERSION)
  assert.equal(pkg.devDependencies['@vowen/check'], VOWEN_PRESET_VERSION)
  assert.equal(pkg.devDependencies['@vowen/existing'], '1.2.3')
  assert.equal(pkg.devDependencies['@vowen/fmt']?.startsWith('^'), false)
  assert.equal(pkg.devDependencies['@vowen/fmt']?.startsWith('~'), false)

  const cfg = JSON.parse(
    readFileSync(path.join(root, '.vowen', 'config.json'), 'utf8'),
  ) as { presets: string[]; snippets: string[] }
  assert.deepEqual(cfg.presets, ['fmt/recommended', 'check/ci'])
  assert.ok(cfg.snippets.includes('settings/editorconfig'))

  // Re-planning with no new presets is idempotent and preserves config.presets.
  const second = plan(root)
  assert.deepEqual(second.presets, ['fmt/recommended', 'check/ci'])
  assert.ok(
    second.changes.every(change => change.status === 'unchanged'),
    're-planning after apply should be idempotent',
  )

  // Adding another preset later merges and deduplicates without clobbering.
  const third = plan(root, [], { presets: ['fmt', 'lint/ast-grep'] })
  assert.deepEqual(third.presets, [
    'fmt/recommended',
    'check/ci',
    'lint/ast-grep',
  ])
  apply(third)
  const updatedPkg = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as { devDependencies: Record<string, string> }
  assert.equal(updatedPkg.devDependencies['@vowen/lint'], VOWEN_PRESET_VERSION)
})

test('plan pins devDependencies for snippet-free presets and handles missing package.json cleanly', t => {
  const withManifest = makeTempGitRepo(t, {
    name: 'mcp-app',
    version: '0.0.0',
    private: true,
    dependencies: {
      '@vowen/existing-prod': '2.0.0',
    },
  })
  const proposal = plan(withManifest, [], { presets: ['mcp'] })
  assert.deepEqual(proposal.presets, ['mcp/recommended'])
  assert.deepEqual(proposal.snippets, [])
  apply(proposal)

  const pkg = JSON.parse(
    readFileSync(path.join(withManifest, 'package.json'), 'utf8'),
  ) as { devDependencies: Record<string, string> }
  assert.equal(pkg.devDependencies['@vowen/mcp'], VOWEN_PRESET_VERSION)

  // Calling mergePinnedDevDependencies when already pinned produces no diff.
  const noop = mergePinnedDevDependencies(withManifest, {
    '@vowen/mcp': '9.9.9',
    '@vowen/existing-prod': '9.9.9',
  })
  assert.ok(noop)
  assert.equal(noop.before, noop.after)

  // Without package.json, snippet-free preset does not throw and skips manifest edits.
  const withoutManifest = makeTempGitRepo(t)
  assert.equal(
    mergePinnedDevDependencies(withoutManifest, { '@vowen/mcp': '0.1.0' }),
    null,
  )
  const noPkgPlan = plan(withoutManifest, [], { presets: ['mcp'] })
  assert.deepEqual(noPkgPlan.presets, ['mcp/recommended'])
  assert.equal(
    noPkgPlan.changes.some(c => c.file === 'package.json'),
    false,
  )

  // Unknown preset fails loudly.
  assert.throws(
    () => plan(withManifest, [], { presets: ['does-not-exist'] }),
    /Unknown Vowen preset: does-not-exist/u,
  )
})

test('CLI rejects empty or whitespace-only --presets values', async t => {
  const root = makeTempGitRepo(t, {
    name: 'empty-presets-app',
    version: '0.0.0',
    private: true,
  })
  for (const raw of ['', ' , ']) {
    await assert.rejects(
      () => main(['setup', '--root', root, '--presets', raw, '--dry-run']),
      /Specify at least one preset with --presets/u,
    )
  }
})

test('bundled dist/bin/vowen.cjs setup --presets applies pinned devDependencies', t => {
  const root = makeTempGitRepo(t, {
    name: 'dist-cli-presets-app',
    version: '0.0.0',
    private: true,
  })
  const binPath = path.resolve(
    import.meta.dirname,
    '../../../dist/bin/vowen.cjs',
  )
  const run = spawnSync(
    process.execPath,
    [
      binPath,
      'setup',
      '--root',
      root,
      '--presets',
      'fmt,check/ci',
      '--apply',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stdout + run.stderr)
  const output = JSON.parse(run.stdout) as {
    presets: string[]
    snippets: string[]
  }
  assert.deepEqual(output.presets, ['fmt/recommended', 'check/ci'])
  assert.ok(output.snippets.includes('action/check'))

  const pkg = JSON.parse(
    readFileSync(path.join(root, 'package.json'), 'utf8'),
  ) as { devDependencies: Record<string, string> }
  assert.equal(pkg.devDependencies['@vowen/fmt'], VOWEN_PRESET_VERSION)
  assert.equal(pkg.devDependencies['@vowen/check'], VOWEN_PRESET_VERSION)
})
