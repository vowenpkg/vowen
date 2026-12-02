import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  detectPublishEcosystems,
  repositoryScripts,
  scriptNames,
  updateStages,
} from '../../../src/vowen/repo-scripts.mts'
import { plan, apply } from '../../../src/vowen/plan.mts'

function fixture(manifest: object) {
  const root = mkdtempSync(join(tmpdir(), 'vowen-commands-'))
  writeFileSync(join(root, 'package.json'), JSON.stringify(manifest))
  return root
}

test('adoption supplies complete commands and exact tools without running or changing existing scripts', () => {
  const root = fixture({
    name: 'example',
    scripts: {
      test: 'custom-test',
      lint: 'eslint .',
      cover: 'custom-coverage',
    },
    devDependencies: {
      eslint: '9.0.0',
      oxfmt: '0.65.0',
      prettier: '3.0.0',
    },
  })
  try {
    const changes = repositoryScripts(root)
    const manifest = JSON.parse(changes[0]!.after)
    for (const name of scriptNames) {
      assert.equal(typeof manifest.scripts[name], 'string')
    }
    assert.equal(manifest.scripts.test, 'custom-test')
    assert.equal(manifest.scripts.lint, 'eslint .')
    assert.equal(manifest.scripts.cover, 'custom-coverage')
    assert.equal(
      manifest.scripts.coverage,
      'node .vowen/scripts/repository/commands.mts coverage',
    )
    assert.equal(JSON.parse(changes[1]!.after).tasks.coverage, undefined)
    assert.deepEqual(JSON.parse(changes[1]!.after).tasks.format, [
      ['pnpm', 'exec', 'prettier', '--write', '.'],
    ])
    assert.deepEqual(JSON.parse(changes[1]!.after).tasks['format:check'], [
      ['pnpm', 'exec', 'prettier', '--check', '.'],
    ])
    assert.equal(manifest.devDependencies.oxfmt, '0.65.0')
    assert.equal(manifest.devDependencies['oxlint-plugin-slimdeer'], '0.6.1')
    assert.equal(manifest.devDependencies.c8, '12.0.0')
    assert.equal(
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.fix,
      undefined,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('repository command adoption requires an existing package manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'vowen-commands-no-package-'))
  try {
    assert.throws(() => repositoryScripts(root), /require package\.json/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('adoption creates one canonical coverage command without replacing a custom coverage script', () => {
  const root = fixture({
    scripts: {
      cover: 'node scripts/custom-cover.mjs --all',
      'coverage:report': 'node scripts/report-coverage.mjs',
    },
  })
  try {
    const changes = repositoryScripts(root)
    const manifest = JSON.parse(changes[0]!.after)
    assert.equal(manifest.scripts.cover, 'node scripts/custom-cover.mjs --all')
    assert.equal(
      manifest.scripts.coverage,
      'node .vowen/scripts/repository/commands.mts coverage',
    )
    assert.equal(
      manifest.scripts['coverage:report'],
      'node scripts/report-coverage.mjs',
    )
    assert.doesNotMatch(manifest.scripts.coverage, /run cover(?:\s|$)/)
    assert.equal(JSON.parse(changes[1]!.after).tasks.coverage, undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('adoption preserves a repository-defined canonical coverage command', () => {
  const root = fixture({
    scripts: {
      cover: 'node scripts/custom-cover.mjs',
      coverage: 'node scripts/coverage.mjs --full',
    },
  })
  try {
    const manifest = JSON.parse(repositoryScripts(root)[0]!.after)
    assert.equal(manifest.scripts.cover, 'node scripts/custom-cover.mjs')
    assert.equal(manifest.scripts.coverage, 'node scripts/coverage.mjs --full')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('plan applies editable manifest/config, preserves custom recipes, and is idempotent', () => {
  const root = fixture({ name: 'example' })
  try {
    const preview = plan(root, ['repository/commands'])
    assert.ok(preview.changes.some(change => change.file === 'package.json'))
    apply(preview)
    assert.ok(plan(root).changes.every(change => change.status === 'unchanged'))
    const file = join(root, '.config/repository-commands.json')
    writeFileSync(
      file,
      JSON.stringify({ tasks: { check: [['custom-check']] } }),
    )
    assert.equal(repositoryScripts(root)[1]!.after, readFileSync(file, 'utf8'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('adoption respects existing coverage scope and detects Vitest and fuzz scripts', () => {
  const root = fixture({
    scripts: { 'test:fuzz': 'property-runner' },
    devDependencies: { vitest: '5.1.0' },
  })
  try {
    mkdirSync(join(root, '.config'))
    writeFileSync(join(root, '.config/coverage.json'), '{"threshold":99}')
    const changes = repositoryScripts(root)
    const config = JSON.parse(changes[1]!.after)
    assert.deepEqual(config.tasks.test, [['pnpm', 'exec', 'vitest', 'run']])
    assert.deepEqual(config.tasks.fuzz, [['pnpm', 'run', 'test:fuzz']])
    assert.equal(changes[2]!.after, '{"threshold":99}')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('invalid manifests and changes after preview fail before writing', () => {
  const root = fixture({ scripts: [] })
  try {
    assert.throws(() => repositoryScripts(root), /scripts must/)
    writeFileSync(join(root, 'package.json'), '{}')
    const preview = plan(root, ['repository/commands'])
    writeFileSync(join(root, 'package.json'), '{"name":"changed"}')
    assert.throws(() => apply(preview), /changed since preview/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('setup automatically adopts commands and the inlined test entrypoint executes a real test', () => {
  const root = fixture({ name: 'new-project' })
  try {
    assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0)
    const entry = new URL('../../../bin/vowen.mts', import.meta.url).pathname
    const setup = spawnSync(
      process.execPath,
      [
        entry,
        'setup',
        '--root',
        root,
        '--snippets',
        'settings/editorconfig',
        '--apply',
        '--json',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(setup.status, 0, setup.stderr)
    assert.ok(JSON.parse(setup.stdout).snippets.includes('repository/commands'))
    mkdirSync(join(root, 'test'))
    writeFileSync(
      join(root, 'test/behavior.test.mts'),
      "import {test} from 'node:test'; import assert from 'node:assert/strict'; test('real behavior', () => assert.equal(2 + 2, 4));",
    )
    const run = spawnSync(
      process.execPath,
      ['.vowen/scripts/repository/commands.mts', 'test'],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      },
    )
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /real behavior/)
    const fuzz = spawnSync(
      process.execPath,
      ['.vowen/scripts/repository/commands.mts', 'fuzz'],
      { cwd: root, encoding: 'utf8' },
    )
    assert.equal(fuzz.status, 1)
    assert.match(fuzz.stderr, /No fuzz tests found/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('update reuses the gated shared updater without inventing unsupported bypass or preview flags', () => {
  const root = fixture({})
  try {
    mkdirSync(join(root, '.vowen/scripts'), { recursive: true })
    writeFileSync(
      join(root, '.vowen/scripts/update.mts'),
      '// existing gated updater',
    )
    const config = JSON.parse(repositoryScripts(root)[1]!.after)
    assert.deepEqual(config.updateStages[0].gate, [['pnpm', 'run', 'check']])
    assert.deepEqual(config.updateStages[0].apply, [
      ['node', '.vowen/scripts/update.mts'],
    ])
    assert.equal(config.updateStages[1].name, 'vowen')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('fresh setup keeps native lint in the shared flow and does not add watch or native aliases', () => {
  const root = fixture({})
  try {
    const changes = repositoryScripts(root, [
      'settings/clang-tidy',
      'settings/clang-format',
    ])
    const manifest = JSON.parse(changes[0]!.after)
    const config = JSON.parse(changes[1]!.after)
    assert.equal(Object.hasOwn(manifest.scripts, 'test:watch'), false)
    assert.equal(Object.hasOwn(manifest.scripts, 'lint:native'), false)
    assert.ok(manifest.scripts['check:publish'])
    assert.ok(manifest.scripts['check:release'])
    assert.ok(config.fileTools.lint.some(tool => tool.name === 'C/C++'))
    assert.ok(config.fileTools.format.some(tool => tool.name === 'C/C++'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('dependency update stages prefer explicit scripts and use shared fallbacks', t => {
  const root = mkdtempSync(join(tmpdir(), 'vowen-update-stages-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const update = () => updateStages(root, {})[0]

  assert.deepEqual(update().gate, [])
  assert.deepEqual(update().apply, [])

  mkdirSync(join(root, '.vowen/scripts'), { recursive: true })
  writeFileSync(join(root, '.vowen/scripts/update.mts'), '')
  assert.deepEqual(update().gate, [['pnpm', 'run', 'check']])
  assert.deepEqual(update().apply, [['node', '.vowen/scripts/update.mts']])

  const explicit = updateStages(root, {
    'update:check': 'custom:check',
    'update:dependencies': 'custom:update',
  })[0]
  assert.deepEqual(explicit.gate, [['pnpm', 'run', 'update:check']])
  assert.deepEqual(explicit.apply, [['pnpm', 'run', 'update:dependencies']])
})

test('fresh setup with Rust settings registers Rust lint and format fileTools', () => {
  const root = fixture({})
  try {
    const changes = repositoryScripts(root, [
      'settings/clippy',
      'settings/rustfmt',
    ])
    const config = JSON.parse(changes[1]!.after)
    assert.ok(config.fileTools.lint.some(tool => tool.name === 'Rust'))
    assert.ok(config.fileTools.format.some(tool => tool.name === 'Rust'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('detectPublishEcosystems identifies npm, cargo, and brew ecosystems accurately', () => {
  const npmRoot = fixture({ name: 'public-pkg' })
  try {
    assert.deepEqual(detectPublishEcosystems(npmRoot), {
      npm: true,
      cargo: false,
      brew: false,
    })
  } finally {
    rmSync(npmRoot, { recursive: true, force: true })
  }

  const privateRoot = fixture({ name: 'private-pkg', private: true })
  try {
    assert.deepEqual(detectPublishEcosystems(privateRoot), {
      npm: false,
      cargo: false,
      brew: false,
    })
    mkdirSync(join(privateRoot, 'packages/pub'), { recursive: true })
    writeFileSync(
      join(privateRoot, 'packages/pub/package.json'),
      JSON.stringify({ name: '@scope/pub' }),
    )
    assert.equal(detectPublishEcosystems(privateRoot).npm, true)
  } finally {
    rmSync(privateRoot, { recursive: true, force: true })
  }

  const cargoRoot = fixture({ name: 'cargo-pkg', private: true })
  try {
    writeFileSync(
      join(cargoRoot, 'Cargo.toml'),
      '[package]\nname = "demo"\nversion = "0.1.0"\n',
    )
    assert.deepEqual(detectPublishEcosystems(cargoRoot), {
      npm: false,
      cargo: true,
      brew: false,
    })
    writeFileSync(
      join(cargoRoot, 'Cargo.toml'),
      '[package]\nname = "demo"\nversion = "0.1.0"\npublish = false\n',
    )
    assert.equal(detectPublishEcosystems(cargoRoot).cargo, false)
  } finally {
    rmSync(cargoRoot, { recursive: true, force: true })
  }

  const brewRoot = fixture({ name: 'brew-pkg', private: true })
  try {
    mkdirSync(join(brewRoot, 'Formula'))
    assert.equal(detectPublishEcosystems(brewRoot).brew, true)
  } finally {
    rmSync(brewRoot, { recursive: true, force: true })
  }
})

test('repositoryScripts and plan gate publish:npm, publish:cargo, and publish:brew by ecosystem', () => {
  const npmOnly = fixture({ name: 'npm-only' })
  try {
    const manifest = JSON.parse(
      repositoryScripts(npmOnly, ['workflow/publish-npm'])[0]!.after,
    )
    assert.equal(
      manifest.scripts['publish:npm'],
      'node .vowen/scripts/publish/npm.mts',
    )
    assert.equal(manifest.scripts['publish:cargo'], undefined)
    assert.equal(manifest.scripts['publish:brew'], undefined)
    assert.throws(
      () => plan(npmOnly, ['workflow/publish-cargo']),
      /requires a publishable Cargo\.toml/,
    )
  } finally {
    rmSync(npmOnly, { recursive: true, force: true })
  }

  const privateCargo = fixture({ name: 'cargo-repo', private: true })
  try {
    writeFileSync(
      join(privateCargo, 'Cargo.toml'),
      '[package]\nname = "demo"\nversion = "0.1.0"\n',
    )
    assert.throws(
      () => plan(privateCargo, ['workflow/publish-npm']),
      /requires at least one publishable package\.json/,
    )
    const manifest = JSON.parse(
      repositoryScripts(privateCargo, ['workflow/publish-cargo'])[0]!.after,
    )
    assert.equal(
      manifest.scripts['publish:cargo'],
      'node .vowen/scripts/publish/cargo.mts',
    )
    assert.equal(manifest.scripts['publish:npm'], undefined)
  } finally {
    rmSync(privateCargo, { recursive: true, force: true })
  }

  const brewRepo = fixture({ name: 'brew-repo', private: true })
  try {
    const manifest = JSON.parse(
      repositoryScripts(brewRepo, ['workflow/publish-brew'])[0]!.after,
    )
    assert.equal(
      manifest.scripts['publish:brew'],
      'node .vowen/scripts/publish/brew.mts',
    )
    assert.equal(
      manifest.scripts['publish:brew:setup'],
      'node .vowen/scripts/publish/setup-brew.mts',
    )
  } finally {
    rmSync(brewRepo, { recursive: true, force: true })
  }
})
