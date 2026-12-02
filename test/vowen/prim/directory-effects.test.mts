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
import { auditDirectory } from '../../../packages/prim/src/audit/index.mts'
import {
  applyCodemod,
  rewriteFile,
  walkDir,
} from '../../../packages/prim/src/codemod.mts'

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-effects-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function write(name, source) {
    const file = path.join(root, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, source)
    return file
  }
  return { root, write }
}

test('directory auditing honors configurable skip lists and reports independent parse failures without serializing metadata', async t => {
  const { root, write } = fixture(t)
  write('src/entry.mts', 'const count: number = 1; Object.keys({ count })')
  write('src/nested/extra.mjs', 'Math.ceil(1.2)')
  write('src/node_modules/ignored.mjs', 'Object.values({})')
  write('src/external/ignored.mjs', 'Object.values({})')
  write('src/.cache/ignored.mjs', 'Object.values({})')
  write('src/primordials.mjs', 'Object.values({})')
  write('src/readme.txt', 'Object.values({})')
  write('src/broken.mjs', 'const =')
  write('src/broken.mts', 'const value: =')
  const options = {
    targetRoot: root,
    scanDir: path.join(root, 'src'),
    exported: new Set(['ObjectKeys']),
  }
  const findings = await auditDirectory(options)
  assert.deepEqual(
    findings.map(f => [f.file, f.primordial, f.kind]),
    [
      ['src/entry.mts', 'ObjectKeys', 'covered'],
      ['src/nested/extra.mjs', 'MathCeil', 'gap'],
    ],
  )
  assert.equal(findings.parseFailures, 1)
  assert.equal(findings.stripFailures, 1)
  assert.equal(Object.keys(findings).includes('parseFailures'), false)
  assert.deepEqual(JSON.parse(JSON.stringify(findings)), [...findings])
  const custom = await auditDirectory({
    ...options,
    skipDirs: ['nested', '.cache', 'external', 'node_modules'],
    skipFiles: ['entry.mts', 'broken.mts', 'broken.mjs'],
  })
  assert.deepEqual(
    custom.map(f => [f.file, f.primordial]),
    [['src/primordials.mjs', 'ObjectValues']],
  )
  assert.deepEqual(custom.parseFailureFiles, [])
  assert.deepEqual(custom.stripFailureFiles, [])
})

test('audit warning interception suppresses its experimental message and forwards independent warning overloads', () => {
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict';
    const forwarded = []; process.emitWarning = (...args) => forwarded.push(args);
    await import(process.argv[1]);
    process.emitWarning('stripTypeScriptTypes fixture', 'ExperimentalWarning');
    const suppressed = new Error('stripTypeScriptTypes fixture'); suppressed.name = 'ExperimentalWarning'; process.emitWarning(suppressed);
    process.emitWarning('ordinary string'); process.emitWarning('another warning', 'CustomWarning');
    const error = new Error('ordinary error'); process.emitWarning(error);
    assert.deepEqual(forwarded, [['ordinary string'], ['another warning', 'CustomWarning'], [error]]);
  `,
      new URL('../../../packages/prim/src/audit/index.mts', import.meta.url)
        .href,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  )
  assert.equal(child.status, 0, child.stderr + child.stdout)
})

test('codemod walker handles nested sources and caller skip policies', t => {
  const { root, write } = fixture(t)
  const entry = write('src/entry.mjs', 'Object.keys({})')
  const nested = write('src/nested/entry.cts', 'const value: number = 1')
  write('src/primordials.mjs', 'Object.keys({})')
  write('src/external/entry.mjs', 'Object.keys({})')
  write('src/node_modules/entry.mjs', 'Object.keys({})')
  write('src/.cache/entry.mjs', 'Object.keys({})')
  write('src/readme.md', 'context')
  assert.deepEqual([...walkDir(path.join(root, 'src'))], [entry, nested])
  assert.deepEqual(
    [
      ...walkDir(
        path.join(root, 'src'),
        ['nested', 'external', 'node_modules', '.cache'],
        ['entry.mjs'],
      ),
    ],
    [path.join(root, 'src/primordials.mjs')],
  )
})

test('per-file rewrite rejects malformed input, retains unchanged bytes and executes supplied source without disk reads', async t => {
  const { root, write } = fixture(t)
  const base = {
    aiDisambiguate: false,
    apply: false,
    exported: new Set(['ObjectKeys']),
    importStyle: { kind: 'esm', specifier: './helper.mjs' },
    includeGuessed: false,
    nullable: new Set(),
    targetRoot: root,
  }
  for (const [name, source] of [
    ['bad.mts', 'const value: ='],
    ['bad.mjs', 'const ='],
    ['unchanged.mjs', 'export const value = 42'],
  ]) {
    const file = write(name, source)
    assert.deepEqual(
      await rewriteFile({ ...base, absPath: file, relPath: name, apply: true }),
      { rewrites: 0, importAdded: false, skipped: 0 },
    )
    assert.equal(readFileSync(file, 'utf8'), source)
  }
  write('helper.mjs', 'export const ObjectKeys = Object.keys')
  const absPath = path.join(root, 'supplied.mjs')
  const result = await rewriteFile({
    ...base,
    absPath,
    relPath: 'supplied.mjs',
    source: "export const value = Object.keys({ 'é中😀': 1 })",
  })
  assert.equal(result.rewrites, 1)
  assert.equal(result.importAdded, true)
  writeFileSync(absPath, result.newSource)
  assert.deepEqual((await import(pathToFileURL(absPath).href)).value, ['é中😀'])
})

test('two-phase codemod rejects a cyclic batch before effects and protects the local helper tree', async t => {
  const { root, write } = fixture(t)
  const helper = write(
    'src/primordials/object.mjs',
    'export const ObjectKeys = Object.keys',
  )
  const original =
    "import './b.mjs'; export const value = Object.keys({ a: 1 })"
  const a = write('src/a.mjs', original)
  write('src/b.mjs', "import './a.mjs'; export const other = 1")
  const result = await applyCodemod({
    apply: true,
    exported: new Set(['ObjectKeys']),
    includeGuessed: false,
    scanDir: path.join(root, 'src'),
    targetRoot: root,
    localPrimordialsPath: path.dirname(helper),
    importStyle: { kind: 'esm', specifier: './primordials/object.mjs' },
  })
  assert.equal(result.validationFailed, true)
  assert.equal(
    result.validationFindings.some(f => f.kind === 'cycle'),
    true,
  )
  assert.equal(readFileSync(a, 'utf8'), original)
  assert.equal(
    readFileSync(helper, 'utf8'),
    'export const ObjectKeys = Object.keys',
  )
  assert.deepEqual(result.files, [])
})
