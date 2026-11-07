import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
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
import { plan, apply } from '../../src/vowen/plan.mjs'
import { stat } from '../../src/vowen/files.mjs'
import { applyCodemod, codemodPlan } from '../../src/vowen/codemod.mjs'
import { snapshotPlan, buildSnapshot } from '../../src/vowen/snapshot.mjs'
import { stateStore } from '../../src/vowen/mcp/state.mjs'

function directory(t, name = 'vowen-core-edge-') {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), name)))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function write(root, relative, value) {
  const file = path.join(root, relative)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, value)
  return file
}

async function catalogFixture(t) {
  const root = directory(t, 'vowen-catalog-input-')
  mkdirSync(path.join(root, 'src/vowen'), { recursive: true })
  for (const name of ['catalog', 'files', 'codemod']) {
    copyFileSync(
      fileURLToPath(new URL(`../../src/vowen/${name}.mjs`, import.meta.url)),
      path.join(root, 'src/vowen', name + '.mjs'),
    )
  }
  cpSync(
    fileURLToPath(new URL('../../catalog/utilities/', import.meta.url)),
    path.join(root, 'catalog/utilities'),
    { recursive: true },
  )
  const json = (relative, value) => write(root, relative, JSON.stringify(value))
  function registry(entries = [], contracts = []) {
    json('catalog/manifest.json', { schemaVersion: 1, entries })
    json('catalog/lifecycle.json', { entries: {}, modules: {} })
    json('catalog/quality/fixtures.json', contracts)
  }
  registry()
  const catalog = await import(
    pathToFileURL(path.join(root, 'src/vowen/catalog.mjs')).href
  )
  return { root, json, registry, catalog }
}

function entry(id, files = {}, extra = {}) {
  return {
    id,
    files,
    description: id,
    status: 'active',
    readiness: 'fixture',
    ...extra,
  }
}

test('copied catalog rejects unsupported versions and missing sources without changing inputs', async t => {
  const f = await catalogFixture(t)
  const invalid = { schemaVersion: 2, entries: [] }
  f.json('catalog/manifest.json', invalid)
  assert.throws(() => f.catalog.catalog(), {
    message: 'Unsupported catalog version',
  })
  assert.deepEqual(
    JSON.parse(
      readFileSync(path.join(f.root, 'catalog/manifest.json'), 'utf8'),
    ),
    invalid,
  )
  f.registry([entry('fixture/missing', { 'missing.mjs': 'lib/value.mjs' })])
  assert.throws(() => f.catalog.render(['fixture/missing']), {
    message: 'Missing catalog source: missing.mjs',
  })
  assert.equal(existsSync(path.join(f.root, 'catalog/missing.mjs')), false)
  assert.equal(existsSync(path.join(f.root, 'lib')), false)
})

test('copied catalog rejects conflicting outputs but accepts two sources with identical contents', async t => {
  const f = await catalogFixture(t)
  const first = 'export const value = 1\n'
  write(f.root, 'catalog/one.mjs', first)
  write(f.root, 'catalog/two.mjs', 'export const value = 2\n')
  f.registry([
    entry('fixture/a', { 'one.mjs': 'lib/shared.mjs' }),
    entry('fixture/b', { 'two.mjs': 'lib/shared.mjs' }),
  ])
  assert.throws(() => f.catalog.render(['fixture/a', 'fixture/b']), {
    message: 'Conflicting snippet outputs: lib/shared.mjs',
  })
  assert.equal(
    readFileSync(path.join(f.root, 'catalog/one.mjs'), 'utf8'),
    first,
  )
  write(f.root, 'catalog/two.mjs', first)
  const result = f.catalog.render(['fixture/b', 'fixture/a'])
  assert.equal(result.files.get('lib/shared.mjs'), first)
  assert.equal(result.files.size, 2)
  assert.deepEqual(
    JSON.parse(result.files.get('.vowen/context.json')).entries.map(
      item => item.id,
    ),
    ['fixture/a', 'fixture/b'],
  )
  assert.equal(existsSync(path.join(f.root, 'lib')), false)
})

test('copied catalog validates hook names, hook sources and travelling-test source mappings', async t => {
  const f = await catalogFixture(t)
  f.registry([
    entry('fixture/hook', {}, { hook: 'bad-name', source: 'missing.cjs' }),
  ])
  assert.throws(() => f.catalog.render(['fixture/hook']), {
    message: 'Invalid hook name',
  })
  f.registry([
    entry('fixture/hook', {}, { hook: 'validName', source: 'missing.cjs' }),
  ])
  assert.throws(() => f.catalog.render(['fixture/hook']), {
    message: 'Missing hook: missing.cjs',
  })
  f.registry(
    [entry('fixture/contract')],
    [
      {
        id: 'missing-contract',
        entry: 'fixture/contract',
        source: 'catalog/orphan.mjs',
        fixtures: [],
        testTemplate: '',
      },
    ],
  )
  assert.throws(() => f.catalog.render(['fixture/contract']), {
    message: 'Missing consumer source for missing-contract',
  })
  assert.equal(existsSync(path.join(f.root, 'scripts')), false)
})

test('copied catalog emits executable travelling tests when the source is a quoted sibling path', async t => {
  const f = await catalogFixture(t)
  const target = ".vowen/tests/value's file.mjs"
  write(f.root, 'catalog/value.mjs', 'export const value = 42\n')
  f.registry(
    [entry('fixture/neighbor', { 'value.mjs': target })],
    [
      {
        id: 'neighbor',
        entry: 'fixture/neighbor',
        source: 'catalog/value.mjs',
        fixtures: [],
        testTemplate:
          "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { writeFileSync } from 'node:fs'\nimport { value } from 'VOWEN_SOURCE'\ntest('copied value', () => { assert.equal(value, 42); writeFileSync('executed.json', JSON.stringify({ value })) })\n",
      },
    ],
  )
  const result = f.catalog.render(['fixture/neighbor'])
  const consumer = directory(t, 'vowen-catalog-consumer-')
  for (const [file, content] of result.files) {
    write(consumer, file, content)
  }
  const env = { ...process.env, HOME: consumer, USERPROFILE: consumer }
  // A new Node test runner must not inherit its parent's internal child marker.
  // Even an empty NODE_TEST_CONTEXT makes Node silently skip recursive runs.
  delete env.NODE_TEST_CONTEXT
  const executed = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '.vowen/tests/neighbor.test.mts'],
    {
      cwd: consumer,
      encoding: 'utf8',
      env,
      timeout: 10_000,
    },
  )
  assert.equal(executed.status, 0, executed.stderr + executed.stdout)
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(consumer, 'executed.json'), 'utf8')),
    { value: 42 },
  )
  assert.equal(
    readFileSync(path.join(consumer, target), 'utf8'),
    'export const value = 42\n',
  )
})

test('copied codemod catalog ignores non-JavaScript files while retaining nested function names', async t => {
  const f = await catalogFixture(t)
  write(f.root, 'catalog/codemods/functions/readme.txt', 'not a function\n')
  write(
    f.root,
    'catalog/codemods/functions/one.js',
    'function one() { return 1 }\n',
  )
  write(
    f.root,
    'catalog/codemods/functions/nested/two.js',
    'function two() { return 2 }\n',
  )
  const mod = await import(
    pathToFileURL(path.join(f.root, 'src/vowen/codemod.mjs')).href
  )
  assert.deepEqual(mod.codemods(), ['nested/two', 'one'])
})

test('plan rejects malformed config and lock shapes before any consumer write', t => {
  const cases = [
    [
      { schemaVersion: 0, snippets: [] },
      { schemaVersion: 1, files: {} },
    ],
    [
      { schemaVersion: 1, snippets: 'not an array' },
      { schemaVersion: 1, files: {} },
    ],
    [
      { schemaVersion: 1, snippets: [] },
      { schemaVersion: 0, files: {} },
    ],
    [
      { schemaVersion: 1, snippets: [] },
      { schemaVersion: 1, files: null },
    ],
    [
      { schemaVersion: 1, snippets: [] },
      { schemaVersion: 1, files: 'not a map' },
    ],
  ]
  for (const [config, lock] of cases) {
    const root = directory(t)
    const configText = JSON.stringify(config)
    const lockText = JSON.stringify(lock)
    write(root, '.vowen/config.json', configText)
    write(root, '.vowen/snippets.lock.json', lockText)
    assert.throws(() => plan(root, ['utility/sha256']), {
      message: 'Unsupported Vowen config or lock',
    })
    assert.deepEqual(readdirSync(root), ['.vowen'])
    assert.equal(
      readFileSync(path.join(root, '.vowen/config.json'), 'utf8'),
      configText,
    )
    assert.equal(
      readFileSync(path.join(root, '.vowen/snippets.lock.json'), 'utf8'),
      lockText,
    )
  }
})

test('stat propagates a real non-directory filesystem error instead of reporting a missing file', t => {
  const root = directory(t)
  const file = write(root, 'plain-file', 'owned bytes\n')
  assert.throws(
    () => stat(path.join(file, 'child')),
    error => error.code === 'ENOTDIR',
  )
  assert.equal(readFileSync(file, 'utf8'), 'owned bytes\n')
})

test('codemod plans reject unknown names, unsuitable extensions and missing targets without writes', t => {
  const root = directory(t)
  write(root, 'notes.txt', 'keep this text\n')
  assert.throws(() => codemodPlan(root, 'not-a-function', 'notes.txt'), {
    message:
      'Unknown function codemod. Run vowen codemods to list available functions.',
  })
  assert.throws(() => codemodPlan(root, 'array-unique', 'notes.txt'), {
    message: 'Function codemods require a JavaScript or TypeScript file',
  })
  assert.throws(() => codemodPlan(root, 'array-unique', 'missing.mjs'), {
    message: 'The target file must already exist',
  })
  assert.equal(
    readFileSync(path.join(root, 'notes.txt'), 'utf8'),
    'keep this text\n',
  )
  assert.deepEqual(readdirSync(root), ['notes.txt'])
})

test('codemods preserve edits after preview and execute inserted code in a real TypeScript module', async t => {
  const root = directory(t)
  const relative = 'typed.mts'
  const file = write(
    root,
    relative,
    'const values: number[] = [3, 3, 1]\n// vowen:inline array-unique\nexport const answer = arrayUnique(values)\n',
  )
  const proposal = codemodPlan(root, 'array-unique', relative)
  const local = 'export const answer: string = "local edit"\n'
  writeFileSync(file, local)
  assert.throws(() => applyCodemod(root, proposal), {
    message: 'Codemod target changed after preview',
  })
  assert.equal(readFileSync(file, 'utf8'), local)
  writeFileSync(file, proposal.before)
  applyCodemod(root, proposal)
  assert.deepEqual((await import(pathToFileURL(file).href)).answer, [3, 1])
})

test('snapshot planning requires a generated hook and its default home follows only the child environment', t => {
  const root = directory(t)
  const home = directory(t)
  assert.throws(() => snapshotPlan(root, home), {
    message: 'Generate a hook first: vowen inline hook/check --apply',
  })
  apply(plan(root, ['hook/check']))
  const module = new URL('../../src/vowen/snapshot.mjs', import.meta.url).href
  const code = `import { snapshotPlan } from ${JSON.stringify(module)}; console.log(JSON.stringify(snapshotPlan(${JSON.stringify(root)})))`
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code],
    {
      env: { ...process.env, HOME: home, USERPROFILE: home, VOWEN_HOME: '' },
      encoding: 'utf8',
      timeout: 10_000,
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).home, path.join(home, '.vowen'))
  assert.equal(existsSync(path.join(home, '.vowen')), false)
})

test('snapshot failure cleans its new build directory and preserves existing sibling artifacts', t => {
  const root = directory(t)
  const home = directory(t)
  write(
    root,
    'scripts/vowen/hooks/dispatch.cjs',
    'throw new Error("owned snapshot failure")\n',
  )
  const preview = snapshotPlan(root, home)
  const keep = write(
    preview.directory,
    'build-existing/keep.bin',
    'prior owned artifact\n',
  )
  assert.throws(
    () => buildSnapshot(root, home),
    error => error.message.includes('owned snapshot failure'),
  )
  assert.equal(readFileSync(keep, 'utf8'), 'prior owned artifact\n')
  assert.deepEqual(readdirSync(preview.directory), ['build-existing'])
})

test('POSIX snapshot shell fallback runs caller hooks when the compiler is missing or exits unsuccessfully', t => {
  for (const compiler of ['missing', 'failure']) {
    const base = directory(t)
    const root = path.join(base, "caller's project")
    const home = path.join(base, "caller's home")
    const bin = path.join(base, 'bin')
    mkdirSync(root)
    mkdirSync(bin)
    apply(plan(root, ['hook/check']))
    if (compiler === 'failure') {
      const cc = write(bin, 'cc', '#!/bin/sh\nexit 42\n')
      chmodSync(cc, 0o755)
    }
    const code = `import { buildSnapshot } from ${JSON.stringify(new URL('../../src/vowen/snapshot.mjs', import.meta.url).href)}; console.log(JSON.stringify(buildSnapshot(${JSON.stringify(root)}, ${JSON.stringify(home)})))`
    const env = {
      ...process.env,
      PATH: bin,
      HOME: base,
      USERPROFILE: base,
      VOWEN_HOME: home,
    }
    const built = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', code],
      { env, encoding: 'utf8', timeout: 30_000 },
    )
    assert.equal(built.status, 0, built.stderr)
    const result = JSON.parse(built.stdout)
    assert.equal(result.kind, 'shell')
    assert.ok(statSync(result.blob).size > 0)
    write(
      root,
      'check.cjs',
      'process.stdout.write(process.argv[2]); process.exitCode = 7\n',
    )
    const executed = spawnSync(
      result.launcher,
      ['check', 'check.cjs', 'owned argument with spaces'],
      { cwd: root, env, encoding: 'utf8', timeout: 10_000 },
    )
    assert.equal(executed.status, 7, executed.stderr)
    assert.equal(executed.stdout, 'owned argument with spaces')
  }
})

test('MCP state propagates a caller clock failure without publishing tracking metadata', t => {
  const home = directory(t)
  const expected = new Error('caller clock unavailable')
  assert.throws(
    () =>
      stateStore(home, () => {
        throw expected
      }),
    error => error === expected,
  )
  assert.deepEqual(readdirSync(path.join(home, 'state/mcp')), [])
})

test('MCP state reports a removed owned usage directory instead of claiming a recorded use', t => {
  const store = stateStore(directory(t), () => 100)
  rmSync(store.directory, { recursive: true })
  assert.throws(
    () => store.record('utility/sha256', 'copied', 'operation'),
    error => error.code === 'ENOENT',
  )
  assert.equal(existsSync(store.directory), false)
})

test('MCP legacy events without ordering tokens precede an explicit same-time status event', t => {
  const store = stateStore(directory(t), () => 100)
  const events = [
    { id: 'utility/sha256', kind: 'archived', at: 200, order: '1' },
    { id: 'utility/sha256', kind: 'copied', at: 200 },
    { id: 'utility/sha256', kind: 'copied', at: 200 },
  ]
  const files = events.map((event, index) =>
    write(
      store.directory,
      `00000000-0000-0000-0000-${String(index).padStart(12, '0')}.json`,
      JSON.stringify(event),
    ),
  )
  const before = files.map(file => readFileSync(file, 'utf8'))
  const usage = store.stats().get('utility/sha256')
  assert.equal(usage.copied, 2)
  assert.equal(usage.status, 'archived')
  assert.equal(usage.copiesSinceStatus, 0)
  assert.equal(usage.lastUsedAt, 200)
  assert.deepEqual(
    files.map(file => readFileSync(file, 'utf8')),
    before,
  )
})

test('MCP command rejects malformed arguments and confines its default state to the caller home', t => {
  const home = directory(t)
  const command = fileURLToPath(
    new URL('../../bin/vowen-mcp.mjs', import.meta.url),
  )
  const env = { ...process.env, HOME: home, USERPROFILE: home, VOWEN_HOME: '' }
  for (const args of [
    ['--unknown'],
    ['--home'],
    ['--home', ''],
    ['--other', home],
    ['--home', home, 'extra'],
  ]) {
    const result = spawnSync(process.execPath, [command, ...args], {
      env,
      encoding: 'utf8',
      timeout: 10_000,
    })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.equal(
      result.stderr,
      'Vowen MCP: Usage: vowen-mcp [--home <private-vowen-directory>]\n',
    )
    assert.deepEqual(readdirSync(home), [])
  }
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n'
  const valid = spawnSync(process.execPath, [command], {
    env,
    input,
    encoding: 'utf8',
    timeout: 10_000,
  })
  assert.equal(valid.status, 0, valid.stderr)
  assert.deepEqual(JSON.parse(valid.stdout), {
    jsonrpc: '2.0',
    id: 1,
    result: {},
  })
  const started = JSON.parse(
    readFileSync(path.join(home, '.vowen/state/mcp/started.json'), 'utf8'),
  )
  assert.equal(Number.isFinite(started.startedAt), true)
  assert.deepEqual(readdirSync(home), ['.vowen'])
})
