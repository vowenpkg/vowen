import test from 'node:test'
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
import { pathToFileURL } from 'node:url'
import { apply, plan } from '../../../../src/vowen/plan.mts'
import {
  auditReportMode,
  findLocalPrimordials,
  isSplitPrimordials,
  validateCommand,
} from '../../../../packages/prim/src/cli.mts'

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-controls-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  apply(plan(root, ['cli/prim']))
  const bin = path.join(root, '.vowen/scripts/cli/prim/bin/prim.mjs')
  function run(...args) {
    return spawnSync(process.execPath, [bin, ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    })
  }
  function write(name, source) {
    const file = path.join(root, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, source)
    return file
  }
  return { root, run, write }
}

test('emitted CLI describes itself in text and JSON and consistently answers help requests', t => {
  const { run } = fixture(t)
  const description =
    'Audit and migrate JavaScript built-in usage to primordials, and lint primordials style'
  const plain = run('--describe')
  assert.equal(plain.status, 0, plain.stderr)
  assert.equal(plain.stdout.trim(), description)
  let help
  for (const flags of [[], ['help'], ['--help'], ['-h'], ['lint', '--help']]) {
    const result = run(...flags)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(
      result.stdout.startsWith(
        'prim — audit & migrate JavaScript built-in usage to primordials',
      ),
    )
    help ??= result.stdout
    assert.equal(result.stdout, help)
  }
  for (const flags of [
    ['--json'],
    ['help', '--json'],
    ['--describe', '--json'],
    ['--json', '--describe'],
    ['lint', '--help', '--json'],
  ]) {
    const result = run(...flags)
    assert.equal(result.status, 0, result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.deepEqual(Object.keys(payload).toSorted(), ['describe', 'help'])
    assert.equal(payload.describe, description)
    assert.equal(payload.help.trim(), help.trim())
  }
})

test('emitted CLI reports invalid commands, flags, paths and surfaces without modifying input', t => {
  const { root, run, write } = fixture(t)
  const file = write(
    'src/entry.mjs',
    'export const value = Object.keys({ a: 1 })',
  )
  const original = readFileSync(file, 'utf8')
  for (const [args, message] of [
    [['missing'], 'unknown command: missing'],
    [['audit', '--bogus'], 'Unexpected option or subcommand'],
    [['audit', '--target'], 'requires `STRING`'],
    [['audit', '--target', path.join(root, 'absent')], 'target not found'],
    [['audit'], '`dist/` not found'],
    [['audit', '--dir', 'src', '--surface', 'absent.mjs'], 'absent.mjs'],
  ]) {
    const result = run(...args)
    assert.equal(result.status, 1, result.stderr)
    assert.ok(result.stderr.includes(message), result.stderr)
    assert.equal(readFileSync(file, 'utf8'), original)
  }
  assert.equal(validateCommand('audit'), 'audit')
  assert.equal(validateCommand('lint'), 'lint')
  assert.equal(validateCommand('mod'), 'mod')
})

test('emitted audit partitions coverage and gaps and identifies skipped parse and TypeScript files', t => {
  const { run, write } = fixture(t)
  write('surface.mjs', 'export const ObjectKeys = Object.keys')
  write(
    'dist/entry.mjs',
    'const ObjectKeys = Object.keys; Object.keys({ a: 1 }); Math.ceil(1.2)',
  )
  write('dist/broken.mjs', 'export const =')
  write('dist/broken.mts', 'const value: =')
  const all = run('audit', '--surface', 'surface.mjs', '--json')
  assert.equal(all.status, 0, all.stderr)
  const baseline = JSON.parse(all.stdout)
  assert.deepEqual(
    new Set(baseline.findings.map(f => f.kind)),
    new Set(['covered', 'gap', 'redeclaration']),
  )
  assert.deepEqual(baseline.parseFailureFiles, ['dist/broken.mjs'])
  assert.deepEqual(baseline.stripFailureFiles, ['dist/broken.mts'])
  assert.equal(all.stderr.includes('Audit is incomplete'), false)
  for (const [flags, mode, kinds] of [
    [['--coverage'], 'coverage', ['covered', 'redeclaration']],
    [['--gaps'], 'gaps', ['gap']],
    [['--coverage', '--gaps'], 'audit', ['covered', 'gap', 'redeclaration']],
  ]) {
    const result = run('audit', '--surface', 'surface.mjs', '--json', ...flags)
    assert.equal(result.status, 0, result.stderr)
    const payload = JSON.parse(result.stdout)
    assert.equal(payload.mode, mode)
    assert.deepEqual(
      payload.findings,
      baseline.findings.filter(f => kinds.includes(f.kind)),
    )
  }
  const human = run('audit', '--surface', 'surface.mjs')
  assert.equal(human.status, 0, human.stderr)
  assert.ok(
    human.stderr.includes('2 file(s) skipped and excluded from findings'),
  )
  assert.ok(human.stderr.includes('parse-failed (1):\n    dist/broken.mjs'))
  assert.ok(human.stderr.includes('ts-strip-failed (1):\n    dist/broken.mts'))
  assert.deepEqual(
    [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ].map(([coverage, gaps]) => auditReportMode(coverage, gaps)),
    ['audit', 'coverage', 'gaps', 'audit'],
  )
})

test('emitted lint defaults detect constructor violations and repeated explicit sources replace defaults', t => {
  const { run, write } = fixture(t)
  write(
    'src/entry.mjs',
    'const { Array } = primordials; const { Set } = alternate; const { Map } = another',
  )
  const defaults = run('lint', '--json')
  assert.equal(defaults.status, 1, defaults.stderr)
  assert.deepEqual(
    JSON.parse(defaults.stdout).findings.map(f => f.name),
    ['Array'],
  )
  const explicit = run(
    'lint',
    '--json',
    '--primordials-source',
    'alternate',
    '--primordials-source',
    'another',
  )
  assert.equal(explicit.status, 1, explicit.stderr)
  assert.deepEqual(
    JSON.parse(explicit.stdout).findings.map(f => f.name),
    ['Set', 'Map'],
  )
  write('src/entry.mjs', 'const { Array: ArrayCtor } = primordials')
  const clean = run('lint', '--json')
  assert.equal(clean.status, 0, clean.stderr)
  assert.deepEqual(JSON.parse(clean.stdout).findings, [])
})

test('emitted mod uses relative local helper imports and retains helper bytes in single-file and split layouts', async t => {
  for (const split of [false, true]) {
    const { root, run, write } = fixture(t)
    const helperSource = 'export const ObjectKeys = Object.keys\n'
    const helper = write(
      split ? 'src/primordials/object.mjs' : 'src/primordials.mjs',
      helperSource,
    )
    const entry = write(
      'src/nested/entry.mjs',
      'export const value = Object.keys({ a: 1, b: 2 })\n',
    )
    const preview = run('mod', '--surface', helper, '--json')
    assert.equal(preview.status, 0, preview.stderr)
    assert.equal(JSON.parse(preview.stdout).rewriteCount, 1)
    assert.equal(
      readFileSync(entry, 'utf8'),
      'export const value = Object.keys({ a: 1, b: 2 })\n',
    )
    const applied = run('mod', '--surface', helper, '--apply', '--json')
    assert.equal(applied.status, 0, applied.stderr)
    assert.equal(JSON.parse(applied.stdout).applied, true)
    assert.deepEqual((await import(pathToFileURL(entry).href)).value, [
      'a',
      'b',
    ])
    assert.equal(readFileSync(helper, 'utf8'), helperSource)
    assert.equal(
      findLocalPrimordials(path.join(root, 'src/nested')),
      split ? path.dirname(helper) : helper,
    )
  }
})

test('local surface discovery stays within one parent and ignores empty or unrelated directories', t => {
  const { root, write } = fixture(t)
  const scan = path.join(root, 'src/nested')
  mkdirSync(scan, { recursive: true })
  assert.equal(findLocalPrimordials(scan), undefined)
  const grandparent = write(
    'primordials.mjs',
    'export const ObjectKeys = Object.keys',
  )
  assert.equal(findLocalPrimordials(scan), undefined)
  assert.equal(isSplitPrimordials(grandparent), false)
  assert.equal(isSplitPrimordials(path.join(root, 'missing')), false)
  const split = path.join(scan, 'primordials')
  mkdirSync(split)
  assert.equal(findLocalPrimordials(scan), undefined)
  write('src/nested/primordials/README.md', 'context')
  mkdirSync(path.join(split, 'ignored.mjs'))
  assert.equal(findLocalPrimordials(scan), undefined)
  write(
    'src/nested/primordials/object.mjs',
    'export const ObjectKeys = Object.keys',
  )
  assert.equal(findLocalPrimordials(scan), split)
  assert.equal(isSplitPrimordials(split), true)
  const preferred = write('src/nested/primordials.cjs', 'module.exports = {}')
  assert.equal(findLocalPrimordials(scan), preferred)
})

test('emitted mod resolves same-directory single and split helper layouts', async t => {
  for (const split of [false, true]) {
    const { root, run, write } = fixture(t)
    const helper = write(
      split ? 'src/primordials/object.mjs' : 'src/primordials.mjs',
      'export const ObjectKeys = Object.keys',
    )
    const entry = write(
      'src/entry.mjs',
      'export const value = Object.keys({ local: true })',
    )
    const result = run('mod', '--surface', helper, '--apply', '--json')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).rewriteCount, 1)
    assert.deepEqual((await import(pathToFileURL(entry).href)).value, ['local'])
    assert.equal(
      findLocalPrimordials(path.join(root, 'src')),
      split ? path.dirname(helper) : helper,
    )
  }
})

test('emitted human audit distinguishes a complete scan from each individual failure category', t => {
  for (const category of ['complete', 'parse', 'strip']) {
    const { run, write } = fixture(t)
    write('surface.mjs', 'export const ObjectKeys = Object.keys')
    write('dist/entry.mjs', 'Object.keys({ a: 1 })')
    if (category === 'parse') {
      write('dist/broken.mjs', 'export const =')
    } else if (category === 'strip') {
      write('dist/broken.mts', 'const value: =')
    }
    const result = run('audit', '--surface', 'surface.mjs')
    assert.equal(result.status, 0, result.stderr)
    assert.equal(
      result.stderr.includes('Audit is incomplete'),
      category !== 'complete',
    )
    assert.equal(
      result.stderr.includes('  parse-failed (1):'),
      category === 'parse',
    )
    assert.equal(
      result.stderr.includes('  ts-strip-failed (1):'),
      category === 'strip',
    )
  }
})
