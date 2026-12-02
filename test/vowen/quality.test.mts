import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  readdirSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { catalog, select } from '../../src/vowen/catalog.mts'
import { plan, apply } from '../../src/vowen/plan.mts'
import {
  codemods,
  codemodPlan,
  applyCodemod,
} from '../../src/vowen/codemod.mts'
import { generate } from '../../scripts/quality/gen-tests.mts'
import { runRound } from '../../scripts/quality/round.mts'
import { contracts } from '../../scripts/quality/contracts.mts'
import { runConsumerTests } from './helpers/consumer-tests.mts'
const fixtures = JSON.parse(
  readFileSync(
    new URL('../../packages/check/quality/fixtures.json', import.meta.url),
  ),
)
function directory(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen quality '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
test('lifecycle is explicit, archived dependencies remain resolvable and core helpers stay active', () => {
  for (const e of catalog()) {
    assert.ok(['active', 'archived'].includes(e.status), e.id)
  }
  assert.ok(catalog({ status: 'archived' }).length > 0)
  assert.equal(
    catalog().find(e => e.id === 'utility/promises/debounce').status,
    'archived',
  )
  assert.ok(select(['utility/promises/debounce']).length)
  for (const id of [
    'utility/paths/conversion',
    'utility/strings/lines',
    'utility/arrays/unique',
    'utility/run',
  ]) {
    assert.equal(catalog().find(e => e.id === id).status, 'active')
  }
  assert.ok(!codemods().includes('promises/debounce'))
  assert.ok(codemods({ archived: true }).includes('promises/debounce'))
})
test('generated unit tests are repeatable and reject invalid generation parameters', t => {
  const root = directory(t)
  const first = generate({ seed: 9, rounds: 12, directory: root })
  const content = first.map(c =>
    readFileSync(path.join(root, c.filename), 'utf8'),
  )
  const second = generate({ seed: 9, rounds: 12, directory: root })
  assert.deepEqual(second, first)
  assert.deepEqual(
    second.map(c => readFileSync(path.join(root, c.filename), 'utf8')),
    content,
  )
  assert.throws(() => generate({ seed: NaN, directory: root }))
  assert.throws(() => generate({ rounds: 0, directory: root }))
})

test('test generator CLI rejects malformed argument counts, values, and ranges', () => {
  const script = fileURLToPath(
    new URL('../../scripts/quality/gen-tests.mts', import.meta.url),
  )
  for (const args of [
    ['1', '2', '3'],
    ['seed'],
    ['4294967296'],
    ['1', '10001'],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.notEqual(result.status, 0, args.join(' '))
    assert.match(result.stderr, /Expected at most two|seed must be uint32/)
  }
})

test('seeded round runner executes generated cases in an isolated directory', t => {
  const root = mkdtempSync(path.join(process.cwd(), '.coverage-round-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const previousExitCode = process.exitCode
  try {
    const result = runRound({ seed: 23, rounds: 1, directory: root })
    assert.equal(result.status, 0)
    assert.equal(result.seed, 23)
    assert.ok(result.generated > 0)
  } finally {
    process.exitCode = previousExitCode
  }
})
test('every supported fuzz contract passes against emitted consumer code and travelling tests', t => {
  const root = directory(t)
  apply(plan(root, [...new Set(contracts.map(c => c.entry))]))
  const tests = readdirSync(path.join(root, '.vowen/tests')).map(name =>
    path.join(root, '.vowen/tests', name),
  )
  assert.equal(tests.length, contracts.length)
  const result = runConsumerTests(tests, { cwd: root })
  assert.equal(result.status, 0, JSON.stringify(result.summary) + result.stderr)
  const expected = fixtures.reduce(
    (count, contract) => count + contract.fixtures.length,
    0,
  )
  assert.equal(result.summary.counts.tests, expected)
  assert.equal(result.summary.counts.passed, expected)
  assert.equal(result.summary.counts.failed, 0)
  assert.equal(result.summary.counts.skipped, 0)
  const context = JSON.parse(
    readFileSync(path.join(root, '.vowen/context.json')),
  )
  assert.ok(
    context.entries.every(
      e => e.status && e.readiness && Array.isArray(e.tests),
    ),
  )
})
test('generated cases also pass after actual function insertion into consumer modules', async t => {
  const root = directory(t)
  for (const contract of contracts.filter(c => c.codemod)) {
    const filename = contract.id + '.mjs'
    writeFileSync(
      path.join(root, filename),
      `// vowen:inline ${contract.codemod}\nexport { ${contract.method} }\n`,
    )
    applyCodemod(root, codemodPlan(root, contract.codemod, filename))
    const mod = await import(pathToFileURL(path.join(root, filename)))
    for (const fixture of fixtures.find(f => f.id === contract.id).fixtures) {
      assert.deepEqual(mod[contract.method](...fixture.args), fixture.expected)
    }
  }
})
test('insertion rejects declaration conflicts, invalid target syntax and inline markers', t => {
  const root = directory(t)
  for (const source of [
    'const arrayUnique = 1;\n// vowen:inline array-unique\n',
    'this is invalid syntax\n// vowen:inline array-unique\n',
    'const marker = "// vowen:inline array-unique";\n',
  ]) {
    writeFileSync(path.join(root, 'target.mjs'), source)
    assert.throws(() => codemodPlan(root, 'array-unique', 'target.mjs'))
    assert.equal(readFileSync(path.join(root, 'target.mjs'), 'utf8'), source)
  }
})
test('all active standalone snippets parse when copied into an ES module', t => {
  const root = directory(t)
  for (const name of codemods()) {
    writeFileSync(path.join(root, 'target.mjs'), `// vowen:inline ${name}\n`)
    assert.doesNotThrow(() => codemodPlan(root, name, 'target.mjs'), name)
  }
})
