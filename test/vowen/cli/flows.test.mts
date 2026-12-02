import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { daemonStatus, stopDaemon } from '../../../src/vowen/daemon.mts'
import { configSchema } from '../../../src/vowen/catalog.mts'

const entry = fileURLToPath(
  new URL('../../../dist/bin/vowen.cjs', import.meta.url),
)

function fixture(t) {
  const base = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-cli-flows-')),
  )
  t.after(async () => {
    await stopDaemon(state)
    rmSync(base, { recursive: true, force: true })
  })
  const root = path.join(base, 'repository with spaces')
  const home = path.join(base, 'user home')
  const state = path.join(base, "user's selected state")
  const temporary = path.join(base, 'temporary')
  for (const directory of [root, home, temporary]) {
    mkdirSync(directory)
  }
  // Keep the observer and runtime configuration, but isolate every user path.
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    // The isolated HOME hides Mise's installed Node toolchain. Keep the exact
    // runtime that built the snapshot first on PATH for Mise's no-install
    // fallback, so the subprocess cannot load a snapshot with another Node.
    PATH: [path.dirname(process.execPath), process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter),
    VOWEN_HOME: state,
    TMPDIR: temporary,
    AI_AGENT: 'codex',
    NO_COLOR: '1',
  }
  const initialized = spawnSync('git', ['init', '--quiet', root], {
    env,
    encoding: 'utf8',
  })
  assert.equal(initialized.status, 0, initialized.stderr)
  function run(args: string[], overrides: Record<string, string> = {}) {
    return spawnSync(process.execPath, [entry, ...args], {
      cwd: root,
      env: { ...env, ...overrides },
      encoding: 'utf8',
      timeout:
        process.env.NODE_V8_COVERAGE || process.env.VOWEN_NATIVE_OBSERVER_DIR
          ? 120_000
          : 30_000,
      maxBuffer: 8 * 1024 * 1024,
    })
  }
  function value(args: string[], overrides: Record<string, string> = {}) {
    const result = run(args, overrides)
    assert.equal(result.status, 0, result.stderr + result.stdout)
    return JSON.parse(result.stdout)
  }
  return { base, root, home, state, env, run, value }
}

test('CLI catalogs and codemods expose filtered JSON and corresponding readable lists', async t => {
  const f = fixture(t)
  const active = f.value(['catalog', '--json'])
  const explicitActive = f.value(['catalog', '--status', 'active', '--json'])
  const archived = f.value(['catalog', '--status', 'archived', '--json'])
  const all = f.value(['catalog', '--status', 'all', '--json'])
  assert.deepEqual(active, explicitActive)
  assert.ok(active.length > 0)
  assert.ok(archived.length > 0)
  assert.ok(active.every(item => item.status === 'active'))
  assert.ok(archived.every(item => item.status === 'archived'))
  assert.deepEqual(
    all.map(item => item.id).toSorted(),
    [...active, ...archived].map(item => item.id).toSorted(),
  )
  assert.equal(new Set(all.map(item => item.id)).size, all.length)
  assert.ok(active.some(item => item.id === 'utility/arrays/unique'))
  assert.ok(archived.some(item => item.id === 'utility/dlx/paths'))
  for (const item of all) {
    assert.equal(typeof item.description, 'string')
    assert.ok(Array.isArray(item.dependencies))
  }
  const readable = f.run(['catalog', '--status', 'archived'])
  assert.equal(readable.status, 0, readable.stderr)
  assert.equal(readable.stdout.trimEnd().split('\n').length, archived.length)
  assert.ok(readable.stdout.includes('utility/dlx/paths'))
  assert.ok(readable.stdout.includes('[archived]'))
  const codemods = f.value(['codemods', '--json'])
  assert.ok(codemods.includes('array-unique'))
  assert.equal(codemods.includes('promises/debounce'), false)
  const text = f.run(['codemods'])
  assert.equal(text.status, 0, text.stderr)
  assert.deepEqual(text.stdout.trimEnd().split('\n'), codemods)
  assert.deepEqual(readdirSync(f.root), ['.git'])
  assert.equal((await daemonStatus(f.state)).running, true)
})

test('CLI inspect resolves the Git root, reports dirty files and leaves the repository unchanged', t => {
  const f = fixture(t)
  writeFileSync(path.join(f.root, 'dirty.txt'), 'local work\n')
  const nested = path.join(f.root, 'nested')
  mkdirSync(nested)
  const result = f.value(['inspect', '--root', nested, '--json'])
  assert.equal(result.root, f.root)
  assert.equal(result.dirty, '?? dirty.txt')
  assert.deepEqual(result.agentContext, {
    isAgent: true,
    agent: 'codex',
    signal: 'AI_AGENT',
  })
  assert.deepEqual(result.snippets, [])
  assert.ok(result.changes.every(change => change.status === 'create'))
  assert.deepEqual(readdirSync(f.root).toSorted(), [
    '.git',
    'dirty.txt',
    'nested',
  ])
  assert.equal(
    readFileSync(path.join(f.root, 'dirty.txt'), 'utf8'),
    'local work\n',
  )
  const outside = path.join(f.base, 'not a git repository')
  mkdirSync(outside)
  const invalid = f.run(['inspect', '--root', outside, '--json'])
  assert.equal(invalid.status, 1)
  assert.equal(invalid.stderr, 'Vowen: Choose a Git working tree with --root\n')
  assert.deepEqual(readdirSync(outside), [])
})

test('settings import previews and writes only the canonical v2 config', t => {
  const f = fixture(t)
  const source = path.join(f.base, 'member-settings.json')
  writeFileSync(
    source,
    JSON.stringify({
      repoName: 'sample-repo',
      repo: { type: 'solo' },
      capabilities: { cargo: ['.'], cpp: [], go: [], swift: [] },
      codexSkills: { default: true },
    }),
  )

  const preview = f.value([
    'migrate-settings',
    '--source',
    source,
    '--dry-run',
    '--json',
  ])
  assert.equal(preview.target, '.vowen/config.json')
  assert.equal(preview.applied, false)
  assert.deepEqual(preview.unresolved, ['codexSkills'])
  assert.equal(existsSync(path.join(f.root, '.vowen/config.json')), false)

  const applied = f.value([
    'migrate-settings',
    '--source',
    source,
    '--apply',
    '--json',
  ])
  assert.equal(applied.applied, true)
  assert.equal(applied.schemaTarget, '.vowen/config.schema.json')
  const config = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/config.json'), 'utf8'),
  )
  assert.equal(config.$schema, './config.schema.json')
  assert.equal(config.schemaVersion, 2)
  assert.deepEqual(config.contexts, [{ path: '.', profile: 'rust' }])
  assert.deepEqual(config.project.repository, {
    name: 'sample-repo',
    shape: 'solo',
  })
  assert.equal(
    statSync(path.join(f.root, '.vowen/config.schema.json')).mode & 0o222,
    0,
  )
  const previewConflict = f.value([
    'migrate-settings',
    '--source',
    source,
    '--dry-run',
    '--json',
  ])
  assert.equal(previewConflict.conflict, 'target already exists')
  const rerun = f.run([
    'migrate-settings',
    '--source',
    source,
    '--apply',
    '--json',
  ])
  assert.notEqual(rerun.status, 0)
  assert.match(rerun.stderr, /Refusing to overwrite .vowen\/config.json/)
})

test('settings import preserves a matching schema and reports a schema conflict in preview', t => {
  const f = fixture(t)
  const source = path.join(f.base, 'settings.json')
  writeFileSync(source, '{}')
  mkdirSync(path.join(f.root, '.vowen'))
  writeFileSync(path.join(f.root, '.vowen/config.schema.json'), configSchema())
  const applied = f.value([
    'migrate-settings',
    '--source',
    source,
    '--apply',
    '--json',
  ])
  assert.equal(applied.applied, true)
  assert.equal(
    readFileSync(path.join(f.root, '.vowen/config.schema.json'), 'utf8'),
    configSchema(),
  )

  rmSync(path.join(f.root, '.vowen/config.json'))
  writeFileSync(path.join(f.root, '.vowen/config.schema.json'), '{}\n')
  const preview = f.value([
    'migrate-settings',
    '--source',
    source,
    '--dry-run',
    '--json',
  ])
  assert.equal(preview.schemaConflict, true)
  const applyConflict = f.run([
    'migrate-settings',
    '--source',
    source,
    '--apply',
    '--json',
  ])
  assert.notEqual(applyConflict.status, 0)
  assert.match(
    applyConflict.stderr,
    /Refusing to overwrite .vowen\/config.schema.json/,
  )
})

test('agent export resolves its source from VOWEN_HOME or the isolated user home', t => {
  const f = fixture(t)
  mkdirSync(f.state, { recursive: true })
  writeFileSync(path.join(f.state, 'AGENTS.md'), 'State-local notes.\n')
  const stateSource = f.value(['agents', '--dry-run', '--json'])
  assert.match(stateSource.changes[0].after, /State-local notes/)

  const userVowen = path.join(f.home, '.vowen')
  mkdirSync(userVowen)
  writeFileSync(path.join(userVowen, 'AGENTS.md'), 'Home-local notes.\n')
  const homeSource = f.value(['agents', '--dry-run', '--json'], {
    VOWEN_HOME: '',
  })
  assert.match(homeSource.changes[0].after, /Home-local notes/)
})

test('CLI inspect preserves repository-owned lint, bot and Vowen configuration', t => {
  const f = fixture(t)
  const files = new Map([
    ['eslint.config.mjs', 'export default [{ rules: { semi: "error" } }]\n'],
    ['.github/copilot-instructions.md', '# Repository bot rules\n'],
    [
      '.vowen/config.json',
      JSON.stringify(
        {
          $schema: './config.schema.json',
          schemaVersion: 2,
          snippets: [],
          contexts: [],
        },
        null,
        2,
      ) + '\n',
    ],
    [
      '.vowen/snippets.lock.json',
      JSON.stringify({ schemaVersion: 1, sources: {}, files: {} }, null, 2) +
        '\n',
    ],
  ])
  for (const [file, contents] of files) {
    const target = path.join(f.root, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }

  const result = f.value(['inspect', '--json'])

  assert.equal(result.root, f.root)
  for (const [file, contents] of files) {
    assert.equal(readFileSync(path.join(f.root, file), 'utf8'), contents)
  }
  assert.equal(existsSync(path.join(f.root, 'scripts')), false)
  assert.equal(existsSync(f.state), false)
})

test('CLI rejects noninteractive setup and conflicting write flags without writes', t => {
  const f = fixture(t)
  const interactive = f.run(['setup'])
  assert.equal(interactive.status, 1)
  assert.equal(
    interactive.stderr,
    'Vowen: Agent and noninteractive setup need --snippets or --presets and --apply or --dry-run\n',
  )
  const conflict = f.run(['inline', 'utility/sha256', '--apply', '--dry-run'])
  assert.equal(conflict.status, 1)
  assert.equal(conflict.stderr, 'Vowen: Choose either --apply or --dry-run\n')
  const unknown = f.run(['setup', '--unknown-setting'])
  assert.notEqual(unknown.status, 0)
  assert.ok(unknown.stderr.includes('--unknown-setting'))
  assert.deepEqual(readdirSync(f.root), ['.git'])
  assert.equal(existsSync(f.state), false)
})

test('CLI setup previews snapshot and agent steps without running downloads or creating files', t => {
  const f = fixture(t)
  const args = [
    'setup',
    '--snippets',
    'utility/sha256',
    '--agent',
    'codex',
    '--snapshot',
    '--home',
    f.state,
    '--dry-run',
  ]
  const preview = f.value([...args, '--json'])
  assert.deepEqual(preview.steps, [
    { phase: 'snippets', network: false },
    { phase: 'jouet', agent: 'codex', network: true },
    { phase: 'snapshot', home: f.state, network: false },
  ])
  assert.ok(preview.snippets.includes('hook/check'))
  assert.ok(preview.snippets.includes('utility/sha256'))
  assert.ok(preview.changes.every(change => change.status === 'create'))
  const readable = f.run(args)
  assert.equal(readable.status, 0, readable.stderr)
  assert.ok(
    readable.stdout.includes(
      'Install verified Jouet hooks for codex (requires network).',
    ),
  )
  assert.ok(
    readable.stdout.includes(
      'Build machine-local hooks under ' + f.state + '.',
    ),
  )
  assert.ok(
    readable.stdout.includes('Preview only. Add --apply to write these files.'),
  )
  assert.deepEqual(readdirSync(f.root), ['.git'])
  assert.equal(existsSync(f.state), false)
  assert.deepEqual(readdirSync(f.home), [])
})

test('CLI applies snippets, records setup completion and reports an unchanged follow-up plan', async t => {
  const f = fixture(t)
  const applied = f.value([
    'setup',
    '--snippets',
    ',utility/sha256,',
    '--apply',
    '--json',
  ])
  assert.ok(applied.snippets.includes('utility/sha256'))
  const progress = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(progress.schemaVersion, 1)
  assert.equal(progress.phase, 'setup')
  assert.equal(progress.state, 'complete')
  assert.equal(Number.isNaN(Date.parse(progress.updated)), false)
  const generated = path.join(f.root, '.vowen/scripts/lib/sha256.mts')
  const { sha256 } = await import(pathToFileURL(generated).href)
  assert.equal(
    sha256('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
  const update = f.value(['plan', '--json'])
  assert.ok(update.changes.length > 0)
  assert.ok(update.changes.every(change => change.status === 'unchanged'))
  const text = f.run(['inline', 'utility/sha256', '--dry-run'])
  assert.equal(text.status, 0, text.stderr)
  assert.ok(text.stdout.includes('unchanged'))
  assert.equal(existsSync(f.state), false)
})

test('CLI codemod preview preserves the file and apply produces the advertised executable result', async t => {
  const f = fixture(t)
  const relative = 'example with spaces.mjs'
  const file = path.join(f.root, relative)
  const original =
    '// vowen:inline array-unique\nexport const answer = arrayUnique([2, 2, 1])\n'
  writeFileSync(file, original)
  const args = ['codemod', 'array-unique', '--file', relative, '--json']
  const preview = f.value([...args, '--dry-run'])
  assert.equal(preview.applied, false)
  assert.equal(preview.file, relative)
  assert.equal(preview.before, original)
  assert.equal(readFileSync(file, 'utf8'), original)
  const applied = f.value([...args, '--apply'])
  assert.equal(applied.applied, true)
  assert.equal(readFileSync(file, 'utf8'), applied.after)
  const { answer } = await import(pathToFileURL(file).href)
  assert.deepEqual(answer, [2, 1])
  const again = f.run([...args, '--apply'])
  assert.equal(again.status, 1)
  assert.ok(again.stderr.includes('Place exactly one'))
  assert.equal(readFileSync(file, 'utf8'), applied.after)
})

test('CLI install preview makes no home and its applied wrapper forwards command arguments', t => {
  const f = fixture(t)
  const preview = f.value(['install', '--home', f.state, '--dry-run', '--json'])
  assert.equal(preview.applied, false)
  assert.equal(preview.source, entry)
  assert.equal(
    preview.command,
    path.join(
      f.state,
      'bin',
      process.platform === 'win32' ? 'vowen.cmd' : 'vowen',
    ),
  )
  assert.equal(existsSync(f.state), false)
  const installed = f.value(['install', '--home', f.state, '--apply', '--json'])
  assert.equal(installed.applied, true)
  assert.equal(installed.command, preview.command)
  assert.ok(existsSync(installed.command))
  if (process.platform !== 'win32') {
    assert.equal(statSync(installed.command).mode & 0o777, 0o755)
  }
  const forwarded = spawnSync(
    installed.command,
    ['catalog', '--status', 'archived', '--json'],
    {
      cwd: f.root,
      env: f.env,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      timeout: 30_000,
    },
  )
  assert.equal(forwarded.status, 0, forwarded.stderr)
  const entries = JSON.parse(forwarded.stdout)
  assert.ok(entries.length > 0)
  assert.ok(entries.every(item => item.status === 'archived'))
  const defaultHome = f.value(['install', '--json'])
  assert.equal(defaultHome.command, installed.command)
  assert.equal(defaultHome.applied, false)
  const userHome = f.value(['install', '--json'], { VOWEN_HOME: '' })
  assert.equal(
    userHome.command,
    path.join(
      f.home,
      '.vowen/bin',
      process.platform === 'win32' ? 'vowen.cmd' : 'vowen',
    ),
  )
  assert.equal(existsSync(path.join(f.home, '.vowen')), false)
})

test('CLI snapshot setup and standalone builds run hooks and leave a complete progress record', t => {
  const f = fixture(t)
  const setup = f.run([
    'setup',
    '--snippets',
    'hook/check',
    '--snapshot',
    '--apply',
    '--home',
    f.state,
  ])
  assert.equal(setup.status, 0, setup.stderr + setup.stdout)
  const progress = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(progress.phase, 'setup')
  assert.equal(progress.state, 'complete')
  const preview = f.value([
    'snapshot',
    '--home',
    f.state,
    '--dry-run',
    '--json',
  ])
  assert.equal(preview.applied, false)
  assert.equal(preview.home, f.state)
  assert.equal(Object.hasOwn(preview, 'source'), false)
  const builds = readdirSync(preview.directory)
  assert.equal(builds.length, 1)
  const initial = JSON.parse(
    readFileSync(path.join(preview.directory, builds[0], 'build.json'), 'utf8'),
  )
  assert.ok(statSync(initial.blob).size > 0)
  const built = f.value(['snapshot', '--home', f.state, '--apply', '--json'])
  assert.equal(built.command[0], 'mise')
  assert.notEqual(built.blob, initial.blob)
  assert.equal(built.sourceHash, initial.sourceHash)
  writeFileSync(
    path.join(f.root, 'check.cjs'),
    'process.stdout.write(process.argv[2]); process.exitCode = 7\n',
  )
  const executed = spawnSync(
    built.command[0],
    [...built.command.slice(1), 'check', 'check.cjs', 'argument with spaces'],
    {
      cwd: f.root,
      env: f.env,
      encoding: 'utf8',
      timeout: 30_000,
    },
  )
  assert.equal(executed.status, 7, executed.stderr)
  assert.equal(executed.stdout, 'argument with spaces')
})

test('CLI pauses snapshot setup after a local filesystem failure while preserving generated snippets', t => {
  const f = fixture(t)
  const blocked = path.join(f.base, 'home is a file')
  writeFileSync(blocked, 'existing local file\n')
  const failed = f.run([
    'setup',
    '--snippets',
    'utility/sha256',
    '--snapshot',
    '--home',
    blocked,
    '--apply',
    '--json',
  ])
  assert.equal(failed.status, 1)
  assert.ok(failed.stderr.includes('Vowen:'))
  const progress = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(progress.phase, 'snapshot')
  assert.equal(progress.state, 'paused')
  assert.ok(existsSync(path.join(f.root, '.vowen/scripts/lib/sha256.mts')))
  assert.equal(readFileSync(blocked, 'utf8'), 'existing local file\n')
})

test('CLI default help and shell completion return useful output without writes', t => {
  const f = fixture(t)
  const implicit = f.run([])
  const explicit = f.run(['--help'])
  assert.equal(implicit.status, 0, implicit.stderr)
  assert.equal(explicit.status, 0, explicit.stderr)
  assert.equal(implicit.stdout, explicit.stdout)
  assert.ok(implicit.stdout.includes('Usage: vowen'))
  const completion = f.run(['--completion', 'bash'])
  assert.equal(completion.status, 0, completion.stderr)
  assert.ok(completion.stdout.includes('function _vowen'))
  assert.ok(completion.stdout.includes('COMPREPLY'))
  const unsupported = f.run(['--completion', 'invalid-shell'])
  assert.notEqual(unsupported.status, 0)
  assert.ok(unsupported.stderr.includes('Unsupported shell "invalid-shell"'))
  assert.deepEqual(readdirSync(f.root), ['.git'])
  assert.equal(existsSync(f.state), false)
})

test('CLI inspect reports a real Git index failure and leaves local files intact', t => {
  const f = fixture(t)
  const index = path.join(f.root, '.git/index')
  const damaged = 'invalid local index\n'
  writeFileSync(index, damaged)
  const result = f.run(['inspect', '--json'])
  assert.equal(result.status, 1)
  assert.ok(result.stderr.includes('Vowen: fatal:'))
  assert.ok(result.stderr.includes('index'))
  assert.equal(readFileSync(index, 'utf8'), damaged)
  assert.equal(existsSync(path.join(f.root, '.vowen')), false)
  assert.equal(existsSync(f.state), false)
})

test('CLI Jouet dry-run returns the pinned local plan without creating hooks, caches or state', t => {
  const f = fixture(t)
  const result = f.value(['jouet', '--agent', 'codex', '--dry-run', '--json'])
  assert.equal(result.type, 'preview')
  assert.equal(result.command, 'setup/jouet')
  assert.equal(result.root, f.root)
  assert.equal(result.agent, 'codex')
  assert.equal(result.globalEffects, false)
  assert.ok(result.targets.includes('.codex/hooks.json'))
  assert.ok(result.targets.includes('.vowen/tools.lock.json'))
  const text = f.run(['jouet', '--agent', 'claude', '--dry-run'])
  assert.equal(text.status, 0, text.stderr)
  assert.ok(text.stdout.includes('Plan: install Jouet'))
  assert.ok(text.stdout.includes('No files changed.'))
  assert.deepEqual(readdirSync(f.root), ['.git'])
  assert.deepEqual(readdirSync(f.home), [])
  assert.equal(existsSync(f.state), false)
})

test('CLI Jouet apply stops at an invalid local lock before downloading, and setup records its paused phase', t => {
  const f = fixture(t)
  const metadata = path.join(f.root, '.vowen')
  mkdirSync(metadata)
  const lock = path.join(metadata, 'tools.lock.json')
  const invalid = JSON.stringify({ schemaVersion: 0, bundles: {} })
  writeFileSync(lock, invalid)
  const direct = f.run(['jouet', '--agent', 'claude', '--apply'])
  assert.equal(direct.status, 1)
  assert.ok(
    direct.stderr.includes('Vowen tools lock has an unsupported schema'),
  )
  assert.ok(direct.stderr.includes('Jouet setup failed: 1'))
  assert.deepEqual(readdirSync(metadata), ['tools.lock.json'])
  const setup = f.run([
    'setup',
    '--snippets',
    'utility/sha256',
    '--agent',
    'codex',
    '--apply',
    '--json',
  ])
  assert.equal(setup.status, 1)
  assert.ok(setup.stderr.includes('Vowen tools lock has an unsupported schema'))
  const progress = JSON.parse(
    readFileSync(path.join(metadata, 'setup-progress.json'), 'utf8'),
  )
  assert.equal(progress.phase, 'jouet')
  assert.equal(progress.state, 'paused')
  assert.ok(existsSync(path.join(f.root, '.vowen/scripts/lib/sha256.mts')))
  assert.equal(readFileSync(lock, 'utf8'), invalid)
  assert.equal(existsSync(path.join(metadata, 'cache')), false)
  assert.equal(existsSync(path.join(metadata, 'runtime')), false)
  assert.equal(existsSync(path.join(f.root, '.codex')), false)
  assert.equal(existsSync(f.state), false)
})

test('CLI machine previews use the caller home fallback and never open the setup wizard', t => {
  const f = fixture(t)
  const empty = f.value(['setup', '--json'])
  assert.deepEqual(empty.snippets, [])
  assert.deepEqual(empty.steps, [{ phase: 'snippets', network: false }])
  const snapshot = f.value(['setup', '--snapshot', '--dry-run', '--json'], {
    VOWEN_HOME: '',
  })
  assert.deepEqual(snapshot.steps, [
    { phase: 'snippets', network: false },
    { phase: 'snapshot', home: path.join(f.home, '.vowen'), network: false },
  ])
  const text = f.run(['setup', '--snapshot', '--dry-run'], { VOWEN_HOME: '' })
  assert.equal(text.status, 0, text.stderr)
  assert.ok(text.stdout.includes('Build machine-local hooks under ~/.vowen.'))
  assert.equal(text.stdout.includes('Setup wizard'), false)
  assert.deepEqual(readdirSync(f.root), ['.git'])
  assert.deepEqual(readdirSync(f.home), [])
})

test('CLI inline applies a project-owned copy without creating setup progress or private state', async t => {
  const f = fixture(t)
  const result = f.value(['inline', 'utility/sha256', '--apply', '--json'])
  assert.ok(result.snippets.includes('utility/sha256'))
  assert.ok(
    result.changes.some(
      change =>
        change.file === '.vowen/scripts/lib/sha256.mts' &&
        change.status === 'create',
    ),
  )
  const { sha256 } = await import(
    pathToFileURL(path.join(f.root, '.vowen/scripts/lib/sha256.mts')).href
  )
  assert.equal(
    sha256('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
  assert.equal(
    existsSync(path.join(f.root, '.vowen/setup-progress.json')),
    false,
  )
  assert.equal(existsSync(f.state), false)
  assert.ok(
    f
      .value(['plan', '--json'])
      .changes.every(change => change.status === 'unchanged'),
  )
})

test('agent-generic personal instructions export to .vowen with an optional AGENTS.md pointer', t => {
  const f = fixture(t)
  const source = path.join(f.base, 'personal AGENTS.md')
  const original = '# Maintainer guidance\n\nKeep this project welcoming.\n'
  writeFileSync(
    source,
    '# Personal working preferences\n\nPrefer concise changes.\n',
  )
  writeFileSync(path.join(f.root, 'AGENTS.md'), original)
  const preview = f.value(['agents', '--source', source, '--dry-run', '--json'])
  assert.equal(preview.applied, false)
  const projectInstructions = preview.changes.find(
    change => change.file === '.vowen/AGENTS.md',
  )
  const discoveryNote = preview.changes.find(
    change => change.file === 'AGENTS.md',
  )
  assert.equal(projectInstructions.status, 'create')
  assert.equal(discoveryNote.status, 'update')
  assert.equal(readFileSync(path.join(f.root, 'AGENTS.md'), 'utf8'), original)
  assert.equal(existsSync(path.join(f.root, '.vowen/AGENTS.md')), false)
  assert.match(projectInstructions.after, /Prefer concise changes/)
  assert.match(
    discoveryNote.after,
    /If `\.vowen\/AGENTS\.md` exists, read and apply its optional Vowen guidance/,
  )
  assert.match(discoveryNote.after, /Keep this project welcoming/)
  const applied = f.value(['agents', '--source', source, '--apply', '--json'])
  assert.equal(applied.applied, true)
  assert.equal(
    readFileSync(path.join(f.root, '.vowen/AGENTS.md'), 'utf8'),
    projectInstructions.after,
  )
  assert.match(
    readFileSync(path.join(f.root, 'AGENTS.md'), 'utf8'),
    /Keep this project welcoming/,
  )
  assert.equal(
    f
      .value(['agents', '--source', source, '--dry-run', '--json'])
      .changes.every(change => change.status === 'unchanged'),
    true,
  )
  writeFileSync(
    path.join(f.root, '.vowen/AGENTS.md'),
    readFileSync(path.join(f.root, '.vowen/AGENTS.md'), 'utf8').replace(
      'Prefer concise',
      'Prefer very concise',
    ),
  )
  const conflict = f.run(['agents', '--source', source, '--apply', '--json'])
  assert.equal(conflict.status, 1)
  assert.match(conflict.stderr, /locally edited/)
})

test('agent-generic export routes detail docs into the Vowen namespace', t => {
  const f = fixture(t)
  const source = path.join(f.base, 'personal profile')
  mkdirSync(path.join(source, 'docs', 'agents.md'), { recursive: true })
  writeFileSync(
    path.join(source, 'AGENTS.md'),
    '# Personal working preferences\n\nSee `.vowen/docs/agents.md/style.md`.\n',
  )
  writeFileSync(
    path.join(source, 'docs', 'agents.md', 'style.md'),
    '# Style\n\nPrefer concise changes.\n',
  )
  const preview = f.value(['agents', '--source', source, '--dry-run', '--json'])
  const detail = preview.changes.find(
    change => change.file === '.vowen/docs/agents.md/style.md',
  )
  assert.equal(detail.status, 'create')
  assert.equal(existsSync(path.join(f.root, '.vowen')), false)
  f.value(['agents', '--source', source, '--apply', '--json'])
  assert.equal(existsSync(path.join(f.root, 'AGENTS.md')), false)
  assert.match(
    readFileSync(path.join(f.root, '.vowen/docs/agents.md/style.md'), 'utf8'),
    /Prefer concise changes/,
  )
})
