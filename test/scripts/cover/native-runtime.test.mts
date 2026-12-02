import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  attributeNativeObservations,
  assertFreshNativeSources,
  convertNativeCoverage,
  mergeNativeCoverage,
  nativeCoverageFiles,
  nativeCoverageTools,
  nativeSourceVersions,
} from '../../../scripts/cover/native.mts'

const tools = await nativeCoverageTools(
  process.env.VOWEN_ROLLDOWN_MODULE,
  process.env.VOWEN_VITEST_DIR,
)

function fixture(t) {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-native-fixture-')),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const directory of [
    'src/vowen/nested',
    'scripts/nested',
    'bin',
    'packages/pasta/src/values',
    'packages/pasta/src/archived',
    'packages/pasta/src',
    'packages/pasta/rolldown/plugins',
    'packages/prim/src',
  ]) {
    mkdirSync(path.join(root, directory), { recursive: true })
  }
  const entries = {
    'src/vowen/nested/value.mjs':
      'export function choose(value) { return value ? "yes" : "no" }\n',
    'scripts/nested/launch.mts': 'export const label: string = "script";\n',
    'bin/unexecuted.mjs':
      'export function never(value) { return value ? 10 : 20 }\n',
    'packages/pasta/src/values/choose.mjs':
      'export function imported(value) { return value ? "socket" : "empty" }\n',
    'packages/pasta/src/archived/missing.mjs':
      'export const archived = () => "unexecuted"\n',
    'packages/pasta/src/value.cjs':
      'exports.double = function(value) { return value * 2 }\n',
    'packages/pasta/rolldown/plugins/value.mjs':
      'export const plugin = () => "plugin"\n',
    'packages/prim/src/value.mts':
      'const emoji: string = "😀"; export function typed(value: boolean): string { return value ? emoji : "empty" }\n',
  }
  for (const [file, source] of Object.entries(entries)) {
    writeFileSync(path.join(root, file), source)
  }
  // Nonexecutable assets and extensions outside the stated scope stay outside it.
  writeFileSync(path.join(root, 'packages/prim/src/data.json'), '{}\n')
  return { root, files: Object.keys(entries).toSorted() }
}

function execute(root, flag) {
  const directory = path.join(root, 'raw-' + flag)
  const source = [
    'import { choose } from ' +
      JSON.stringify(
        pathToFileURL(path.join(root, 'src/vowen/nested/value.mjs')).href,
      ),
    'import utility from ' +
      JSON.stringify(
        pathToFileURL(path.join(root, 'packages/pasta/src/value.cjs')).href,
      ),
    'import { typed } from ' +
      JSON.stringify(
        pathToFileURL(path.join(root, 'packages/prim/src/value.mts')).href,
      ),
    'import { imported } from ' +
      JSON.stringify(
        pathToFileURL(path.join(root, 'packages/pasta/src/values/choose.mjs'))
          .href,
      ),
    'console.log(choose(' +
      flag +
      '), utility.double(3), typed(' +
      flag +
      '), imported(' +
      flag +
      '))',
  ].join('\n')
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', source],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, NODE_V8_COVERAGE: directory },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, flag ? 'yes 6 😀 socket\n' : 'no 6 empty empty\n')
  return readdirSync(directory).map(file =>
    JSON.parse(readFileSync(path.join(directory, file), 'utf8')),
  )
}

test('native V8 conversion measures real MJS, CJS and stripped MTS execution and keeps missing files at zero', async t => {
  const { root, files } = fixture(t)
  assert.deepEqual(nativeCoverageFiles(root), files)
  const first = execute(root, true)
  const partial = await convertNativeCoverage(root, files, first, tools)
  assert.equal(Object.keys(partial.coverage).length, files.length)
  assert.deepEqual(partial.unexecutedFiles, [
    'bin/unexecuted.mjs',
    'packages/pasta/rolldown/plugins/value.mjs',
    'packages/pasta/src/archived/missing.mjs',
    'scripts/nested/launch.mts',
  ])
  for (const file of partial.unexecutedFiles) {
    const summary = partial.summary[path.join(root, file)]
    assert.equal(summary.statements.covered, 0)
    assert.equal(summary.functions.covered, 0)
    assert.ok(summary.statements.total > 0)
  }
  const chosen = path.join(root, 'src/vowen/nested/value.mjs')
  assert.equal(partial.summary[chosen].branches.covered, 1)
  assert.equal(partial.summary[chosen].branches.total, 2)
  assert.equal(
    partial.summary[path.join(root, 'packages/pasta/src/value.cjs')].functions
      .pct,
    100,
  )
  const second = execute(root, false)
  const complementary = await convertNativeCoverage(root, files, second, tools)
  const beforeMerge = structuredClone([partial, complementary])
  const merged = mergeNativeCoverage(
    root,
    files,
    [partial, complementary],
    tools,
  )
  const combined = await convertNativeCoverage(
    root,
    files,
    [...first, ...second],
    tools,
  )
  assert.deepEqual(merged, combined)
  assert.deepEqual([partial, complementary], beforeMerge)
  const altered = structuredClone(complementary)
  altered.coverage[chosen].statementMap[0].start.line += 1
  assert.throws(
    () => mergeNativeCoverage(root, files, [partial, altered], tools),
    {
      message:
        'Native coverage maps differ: src/vowen/nested/value.mjs statementMap',
    },
  )
  const omitted = structuredClone(complementary)
  delete omitted.coverage[chosen]
  assert.throws(
    () => mergeNativeCoverage(root, files, [partial, omitted], tools),
    {
      message:
        'Native coverage merge is missing source: src/vowen/nested/value.mjs',
    },
  )
  assert.throws(() => mergeNativeCoverage(root, files, [], tools), {
    message: 'Native coverage merge requires converted inputs',
  })
  assert.equal(combined.summary[chosen].branches.pct, 100)
  assert.equal(
    combined.summary[path.join(root, 'packages/prim/src/value.mts')].branches
      .pct,
    100,
  )
  assert.equal(
    combined.summary.total.statements.total,
    partial.summary.total.statements.total,
  )
  assert.equal(
    combined.summary.total.branches.total,
    partial.summary.total.branches.total,
  )
  assert.ok(combined.summary.total.statements.pct < 100)
  assert.equal(
    combined.summary[path.join(root, 'packages/pasta/src/values/choose.mjs')]
      .branches.pct,
    100,
  )
  assert.equal(combined.measuredScripts, 8)
})

function executeObserved(root, source) {
  const directory = path.join(root, 'observations')
  const environment = { ...process.env }
  environment.NODE_V8_COVERAGE = ''
  const observer = new URL(
    '../../../scripts/quality/native-observer.mts',
    import.meta.url,
  ).href
  const result = spawnSync(
    process.execPath,
    ['--import', observer, '--input-type=module', '-e', source],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...environment, VOWEN_NATIVE_OBSERVER_DIR: directory },
    },
  )
  assert.equal(result.status, 0, result.stderr)
  const reports = readdirSync(directory).map(file =>
    JSON.parse(readFileSync(path.join(directory, file), 'utf8')),
  )
  assert.equal(reports.length, 1)
  assert.deepEqual(reports[0].errors, [])
  return { reports, stdout: result.stdout }
}

test('inspector attributes byte-identical core, utility and MTS copies after ordinary cleanup removes them', async t => {
  const { root, files } = fixture(t)
  const consumer = path.join(root, 'consumer')
  const source = [
    'import { cpSync, mkdirSync, rmSync } from "node:fs"',
    'import { pathToFileURL } from "node:url"',
    `mkdirSync(${JSON.stringify(consumer)})`,
    `cpSync("src/vowen/nested/value.mjs", ${JSON.stringify(path.join(consumer, 'value.mjs'))})`,
    `cpSync("packages/prim/src/value.mts", ${JSON.stringify(path.join(consumer, 'value.mts'))})`,
    `cpSync("packages/pasta/src/values/choose.mjs", ${JSON.stringify(path.join(consumer, 'utility.mjs'))})`,
    `const { choose } = await import(pathToFileURL(${JSON.stringify(path.join(consumer, 'value.mjs'))}))`,
    `const { typed } = await import(pathToFileURL(${JSON.stringify(path.join(consumer, 'value.mts'))}))`,
    `const { imported } = await import(pathToFileURL(${JSON.stringify(path.join(consumer, 'utility.mjs'))}))`,
    'console.log(choose(true), typed(false), imported(false))',
    `rmSync(${JSON.stringify(consumer)}, { recursive: true })`,
    'console.log("cleanup finished")',
  ].join('\n')
  const observed = executeObserved(root, source)
  assert.equal(observed.stdout, 'yes empty empty\ncleanup finished\n')
  assert.equal(existsSync(consumer), false)
  const attribution = attributeNativeObservations(root, files, observed.reports)
  const copies = attribution.evidence.accepted.filter(entry => entry.copy)
  assert.deepEqual(copies.map(entry => entry.sourceFile).toSorted(), [
    'packages/pasta/src/values/choose.mjs',
    'packages/prim/src/value.mts',
    'src/vowen/nested/value.mjs',
  ])
  assert.deepEqual(
    new Set(copies.map(entry => entry.method)),
    new Set(['exact-javascript-bytes', 'node-typescript-strip-and-source-url']),
  )
  const converted = await convertNativeCoverage(
    root,
    files,
    attribution.reports,
    tools,
  )
  assert.equal(
    converted.summary[path.join(root, 'src/vowen/nested/value.mjs')].branches
      .covered,
    1,
  )
  assert.equal(
    converted.summary[path.join(root, 'packages/prim/src/value.mts')].branches
      .covered,
    1,
  )
  assert.equal(
    converted.summary[path.join(root, 'bin/unexecuted.mjs')].statements.covered,
    0,
  )
  assert.equal(
    converted.summary[
      path.join(root, 'packages/pasta/src/archived/missing.mjs')
    ].statements.covered,
    0,
  )
  assert.equal(
    converted.summary[path.join(root, 'packages/pasta/src/values/choose.mjs')]
      .branches.covered,
    1,
  )
})

test('inspector keeps same-URL reloads separate and refuses a mutated copy', async t => {
  const { root, files } = fixture(t)
  const consumer = path.join(root, 'consumer.cjs')
  const source = [
    'import { cpSync, rmSync, writeFileSync } from "node:fs"',
    'import { createRequire } from "node:module"',
    'const require = createRequire(import.meta.url)',
    `const file = ${JSON.stringify(consumer)}`,
    'cpSync("packages/pasta/src/value.cjs", file)',
    'console.log(require(file).double(3))',
    'delete require.cache[require.resolve(file)]',
    'writeFileSync(file, "exports.double = function(value) { return value * 100 }\\n")',
    'console.log(require(file).double(3))',
    'rmSync(file)',
    'console.log("cleanup finished")',
  ].join('\n')
  const observed = executeObserved(root, source)
  assert.equal(observed.stdout, '6\n300\ncleanup finished\n')
  assert.equal(existsSync(consumer), false)
  const url = pathToFileURL(consumer).href
  const scripts = observed.reports[0].result.filter(entry => entry.url === url)
  assert.equal(scripts.length, 2)
  assert.notEqual(scripts[0].scriptId, scripts[1].scriptId)
  const attribution = attributeNativeObservations(root, files, observed.reports)
  const accepted = attribution.evidence.accepted.filter(
    entry => entry.loadedURL === url,
  )
  const rejected = attribution.evidence.rejected.filter(
    entry => entry.loadedURL === url,
  )
  assert.equal(accepted.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(accepted[0].sourceFile, 'packages/pasta/src/value.cjs')
  assert.equal(rejected[0].reason, 'no-byte-identical-authored-source')
  assert.notEqual(accepted[0].loadedHash, rejected[0].loadedHash)
  const converted = await convertNativeCoverage(
    root,
    files,
    attribution.reports,
    tools,
  )
  assert.equal(
    converted.summary[path.join(root, 'packages/pasta/src/value.cjs')].functions
      .covered,
    1,
  )
})

test('native coverage refuses source offsets that cannot describe the executed file', async t => {
  const { root, files } = fixture(t)
  const file = path.join(root, files[0])
  await assert.rejects(
    convertNativeCoverage(
      root,
      files,
      [
        {
          result: [
            {
              url: pathToFileURL(file).href,
              functions: [
                {
                  functionName: '',
                  isBlockCoverage: true,
                  ranges: [{ startOffset: 0, endOffset: 1_000_000, count: 1 }],
                },
              ],
            },
          ],
        },
      ],
      tools,
    ),
    { message: 'Native coverage source offset mismatch: ' + file },
  )
})

test('source version evidence detects a changed authored file before publishing coverage', t => {
  const { root, files } = fixture(t)
  const versions = nativeSourceVersions(root, root, files, tools.parseSync)
  assert.equal(versions.length, files.length)
  assert.doesNotThrow(() => assertFreshNativeSources(root, versions))
  const file = 'packages/pasta/src/value.cjs'
  writeFileSync(path.join(root, file), 'exports.double = value => value * 3\n')
  assert.throws(() => assertFreshNativeSources(root, versions), {
    message: 'Authored source changed during coverage collection: ' + file,
  })
})

test('inspector attribution refuses coverage without matching loaded-source identity', t => {
  const { root, files } = fixture(t)
  assert.throws(
    () =>
      attributeNativeObservations(root, files, [
        {
          pid: 1,
          threadId: 0,
          sources: [],
          result: [
            {
              scriptId: 'missing',
              url: pathToFileURL(path.join(root, files[0])).href,
              functions: [],
            },
          ],
          errors: [],
        },
      ]),
    { message: 'Inspector coverage has no matching loaded source: missing' },
  )
})

test('native conversion preserves recorded logical and nullish branches after the zero baseline', async t => {
  const { root, files } = fixture(t)
  const relative = 'src/vowen/nested/logical.mjs'
  const file = path.join(root, relative)
  writeFileSync(
    file,
    'export function chooseDefaults(options = {}) {\n' +
      '  const label = options.label ?? "default"\n' +
      '  return label && (options.suffix || "fallback")\n' +
      '}\n',
  )
  const raw = path.join(root, 'logical-raw')
  const source =
    'import { chooseDefaults } from ' +
    JSON.stringify(pathToFileURL(file).href) +
    '\n' +
    'console.log(JSON.stringify([chooseDefaults(), chooseDefaults({ label: "custom", suffix: "value" }), chooseDefaults({ label: "" })]))'
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', source],
    {
      env: { ...process.env, NODE_V8_COVERAGE: raw },
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ['fallback', 'value', ''])
  const reports = readdirSync(raw).map(name =>
    JSON.parse(readFileSync(path.join(raw, name), 'utf8')),
  )
  const scope = [...files, relative].toSorted()
  const first = await convertNativeCoverage(root, scope, reports, tools)
  const second = await convertNativeCoverage(root, scope, reports, tools)
  assert.equal(first.summary[file].branches.pct, 100)
  assert.equal(first.summary[file].functions.pct, 100)
  const data = first.coverage[file]
  const logical = Object.entries(data.branchMap).filter(
    ([, entry]) => entry.type === 'binary-expr',
  )
  assert.ok(logical.length > 0)
  for (const [id] of logical) {
    assert.ok(data.b[id].every(count => count > 0))
  }
  assert.deepEqual(first.coverage[file], second.coverage[file])
  assert.equal(
    first.summary[path.join(root, 'packages/pasta/src/archived/missing.mjs')]
      .statements.covered,
    0,
  )
})
