import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { auditDirectory } from '../../../packages/prim/src/audit/index.mts'
import { buildVisitors } from '../../../packages/prim/src/audit/visitors.mts'
import {
  applyCodemod,
  rewriteFile,
} from '../../../packages/prim/src/codemod.mts'
import { collectRewrites } from '../../../packages/prim/src/collect-rewrites.mts'
import { apply, plan } from '../../../src/vowen/plan.mts'

const auditSource =
  "Object.keys({ a: 1 })\nMath.ceil(1.2)\nnew TypeError('example')\nservice.test('x')\nregex.test('x')\n"
const exported = new Set([
  'ObjectKeys',
  'MathCeil',
  'TypeErrorCtor',
  'RegExpPrototypeTest',
])
// Captured from the static API before archiving its optional integration.
const baselineFindings = [
  {
    primordial: 'ObjectKeys',
    pattern: 'Object.keys(...)',
    file: 'src/entry.mjs',
    line: 1,
    column: 1,
    kind: 'covered',
  },
  {
    primordial: 'MathCeil',
    pattern: 'Math.ceil(...)',
    file: 'src/entry.mjs',
    line: 2,
    column: 1,
    kind: 'covered',
  },
  {
    primordial: 'TypeErrorCtor',
    pattern: 'new TypeError(...)',
    file: 'src/entry.mjs',
    line: 3,
    column: 1,
    kind: 'covered',
  },
  {
    primordial: 'RegExpPrototypeTest',
    pattern: 'regex.test(...)  [guessed: RegExp]',
    file: 'src/entry.mjs',
    line: 5,
    column: 1,
    kind: 'covered',
  },
]
const policyError = /AI disambiguation is archived and unsupported/

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-static-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const scanDir = path.join(root, 'src')
  mkdirSync(scanDir)
  return { root, scanDir }
}

test('static audit preserves its captured findings and parse/strip diagnostics', async t => {
  const { root, scanDir } = fixture(t)
  writeFileSync(path.join(scanDir, 'entry.mjs'), auditSource)
  writeFileSync(path.join(scanDir, 'broken.mjs'), 'export const =')
  writeFileSync(path.join(scanDir, 'broken.mts'), 'const value: = 1')
  const findings = await auditDirectory({ exported, scanDir, targetRoot: root })
  assert.deepEqual([...findings], baselineFindings)
  assert.equal(findings.parseFailures, 1)
  assert.deepEqual(findings.parseFailureFiles, ['src/broken.mjs'])
  assert.equal(findings.stripFailures, 1)
  assert.deepEqual(findings.stripFailureFiles, ['src/broken.mts'])
})

test('AI opt-ins reject before missing-path reads or changes to existing source', async t => {
  const { root, scanDir } = fixture(t)
  const file = path.join(scanDir, 'entry.mjs')
  writeFileSync(file, auditSource)
  const common = { exported, targetRoot: root, aiDisambiguate: true }
  for (const selected of [path.join(root, 'missing'), scanDir]) {
    await assert.rejects(
      auditDirectory({ ...common, scanDir: selected }),
      policyError,
    )
    await assert.rejects(
      applyCodemod({
        ...common,
        scanDir: selected,
        includeGuessed: true,
        apply: true,
      }),
      policyError,
    )
    await assert.rejects(
      rewriteFile({
        ...common,
        absPath: path.join(selected, 'entry.mjs'),
        relPath: 'src/entry.mjs',
        includeGuessed: true,
        apply: true,
        nullable: new Set(),
        importStyle: { kind: 'esm', specifier: './primordials.mjs' },
      }),
      policyError,
    )
  }
  assert.equal(readFileSync(file, 'utf8'), auditSource)
  assert.deepEqual(readdirSync(root), ['src'])
  assert.deepEqual(readdirSync(scanDir), ['entry.mjs'])
})

test('low-level AI opt-ins reject before inspecting the AST or mutating caller results', () => {
  let inspected = false
  const ast = new Proxy(
    {},
    {
      get() {
        inspected = true
        throw new Error('AST was inspected')
      },
    },
  )
  const rewrites: Array<{ start: number; end: number; replacement: string }> =
    []
  const usedPrimordials = new Set<string>()
  assert.throws(
    () =>
      collectRewrites({
        aiDisambiguate: true,
        ast,
        exported,
        includeGuessed: true,
        isTsFile: false,
        nullable: new Set(),
        toChar: value => value,
        localName: value => value,
        rewrites,
        usedPrimordials,
        src: auditSource,
      }),
    policyError,
  )
  assert.equal(inspected, false)
  assert.deepEqual(rewrites, [])
  assert.equal(usedPrimordials.size, 0)
  const records: unknown[] = []
  assert.throws(
    () =>
      buildVisitors({
        aiDisambiguate: true,
        currentFile: {
          src: auditSource,
          relPath: 'entry.mjs',
          lineStarts: [0],
        },
        exported,
        record: (...args) => records.push(args),
        recordRedeclaration: (...args) => records.push(args),
      }),
    policyError,
  )
  assert.deepEqual(records, [])
})

test('explicit static receiver guesses retain their results while custom receivers stay unchanged', async t => {
  const { root } = fixture(t)
  const file = path.join(root, 'entry.mjs')
  const source =
    "const regex = /x/; const service = { test() { return 'custom' } }; export const result = [regex.test('x'), service.test('x')]"
  writeFileSync(file, source)
  writeFileSync(
    path.join(root, 'primordials.mjs'),
    'export const RegExpPrototypeTest = Function.prototype.call.bind(RegExp.prototype.test)\n',
  )
  const options = {
    absPath: file,
    exported,
    targetRoot: root,
    relPath: 'entry.mjs',
    aiDisambiguate: false,
    apply: false,
    nullable: new Set<string>(),
    importStyle: { kind: 'esm' as const, specifier: './primordials.mjs' },
  }
  assert.equal(
    (await rewriteFile({ ...options, includeGuessed: false })).rewrites,
    0,
  )
  const result = await rewriteFile({ ...options, includeGuessed: true })
  assert.equal(result.rewrites, 1)
  assert.equal(result.skipped, 1)
  assert.ok(result.newSource)
  assert.equal(readFileSync(file, 'utf8'), source)
  const output = path.join(root, 'output.mjs')
  writeFileSync(output, result.newSource)
  assert.deepEqual((await import(pathToFileURL(output).href)).result, [
    true,
    'custom',
  ])
})

test('actual emitted tools omit archived implementation and run audit, mod, and lint locally', async t => {
  const { root, scanDir } = fixture(t)
  apply(
    plan(root, [
      'cli/prim',
      'utility/primordials/object',
      'utility/primordials/math',
      'utility/primordials/error',
      'utility/primordials/regexp',
    ]),
  )
  const tool = path.join(root, '.vowen/scripts/cli/prim')
  const archive = JSON.parse(
    readFileSync(path.join(tool, 'archive.json'), 'utf8'),
  )
  assert.equal(archive.status, 'archived')
  assert.equal(archive.installable, false)
  for (const file of archive.files) {
    assert.equal(existsSync(path.join(tool, file)), false)
    assert.equal(
      existsSync(new URL('../../../packages/prim/' + file, import.meta.url)),
      true,
    )
  }
  function run(command: string, ...args: string[]) {
    const result = spawnSync(
      process.execPath,
      [
        path.join(tool, 'bin/prim.mjs'),
        command,
        '--target',
        root,
        '--dir',
        'src',
        '--json',
        ...args,
      ],
      {
        cwd: root,
        env: { ...process.env, ANTHROPIC_API_KEY: 'vowen-unused-fixture' },
        encoding: 'utf8',
        timeout: 30_000,
      },
    )
    const payload = JSON.parse(result.stdout)
    assert.equal(
      result.status,
      command === 'lint' && payload.findings.length > 0 ? 1 : 0,
      result.stderr + result.stdout,
    )
    return payload
  }
  const file = path.join(scanDir, 'entry.mjs')
  writeFileSync(file, auditSource)
  assert.deepEqual(run('audit').findings, baselineFindings)
  const source =
    "export const keys = Object.keys({ a: 1 }); export const rounded = Math.ceil(1.2); export const message = new TypeError('example').message; const service = { test() { return 'custom' } }; export const custom = service.test('x'); export const optional = Object?.keys({ optional: true }); export const computed = Object['keys']({ computed: true })\n"
  writeFileSync(file, source)
  assert.equal(run('mod').rewriteCount, 3)
  assert.equal(readFileSync(file, 'utf8'), source)
  assert.equal(run('mod', '--apply').rewriteCount, 3)
  const result = await import(pathToFileURL(file).href)
  assert.deepEqual(result.keys, ['a'])
  assert.equal(result.rounded, 2)
  assert.equal(result.message, 'example')
  assert.equal(result.custom, 'custom')
  assert.deepEqual(result.optional, ['optional'])
  assert.deepEqual(result.computed, ['computed'])
  const applied = readFileSync(file, 'utf8')
  assert.equal(run('mod', '--apply').rewriteCount, 0)
  assert.equal(readFileSync(file, 'utf8'), applied)
  writeFileSync(
    path.join(scanDir, 'aliases.mjs'),
    'const { Array } = primordials\n',
  )
  const lint = run('lint').findings
  assert.equal(lint.length, 1)
  assert.equal(lint[0].expected, 'ArrayCtor')
  writeFileSync(
    path.join(scanDir, 'aliases.mjs'),
    'const { Array } = primordials\nconst { Set } = alternatePrimordials\n',
  )
  const defaults = run('lint').findings
  assert.equal(defaults.length, 1)
  assert.equal(defaults[0].expected, 'ArrayCtor')
  const alternate = run(
    'lint',
    '--primordials-source',
    'alternatePrimordials',
  ).findings
  assert.equal(alternate.length, 1)
  assert.equal(alternate[0].expected, 'SetCtor')
  assert.equal(existsSync(path.join(root, '.prim-cache')), false)
  const copied = await import(
    pathToFileURL(path.join(tool, 'src/index.mjs')).href
  )
  await assert.rejects(
    copied.auditDirectory({
      exported,
      scanDir,
      targetRoot: root,
      aiDisambiguate: true,
    }),
    policyError,
  )
  await assert.rejects(
    copied.applyCodemod({
      exported,
      scanDir,
      targetRoot: root,
      aiDisambiguate: true,
      apply: true,
      includeGuessed: true,
    }),
    policyError,
  )
  assert.equal(readFileSync(file, 'utf8'), applied)
})
