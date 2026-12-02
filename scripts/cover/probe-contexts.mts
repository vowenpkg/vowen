import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { object, argument, optional, string, parse } from '../cli/optique.mts'
import { throwIfSpawnFailed } from '../process/spawn-result.mts'

const { destination } = parse(
  object({ destination: optional(argument(string())) }),
  'vowen coverage:probe',
)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const started = performance.now()
const vitest = process.env.VOWEN_VITEST_DIR
if (!vitest) {
  throw new Error('Set VOWEN_VITEST_DIR to the existing Vitest installation')
}
const { parseAstAsync } = await import(
  pathToFileURL(path.resolve(vitest, 'dist/node.js'))
)
const subject = path.join(root, 'packages/pasta/src/primordials/map-set.mts')
const source = readFileSync(subject, 'utf8')
const selectors = new Map([
  ['MapPrototypeGetOrInsert', undefined],
  ['MapPrototypeGetOrInsertComputed', undefined],
])
for (const statement of (await parseAstAsync(source)).body) {
  const declaration =
    statement.type === 'ExportNamedDeclaration'
      ? statement.declaration
      : undefined
  if (declaration?.type !== 'VariableDeclaration') {
    continue
  }
  for (const entry of declaration.declarations) {
    if (selectors.has(entry.id.name)) {
      assert.equal(entry.init.type, 'ConditionalExpression')
      selectors.set(
        entry.id.name,
        source.slice(0, entry.init.start).split('\n').length,
      )
    }
  }
}
assert.ok([...selectors.values()].every(Number.isInteger))

const temporary = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-context-probe-')),
)
const child = `
  for (const name of ['getOrInsert', 'getOrInsertComputed']) {
    Object.defineProperty(Map.prototype, name, { configurable: true, writable: true, value: undefined })
  }
  const maps = await import(${JSON.stringify(pathToFileURL(subject).href)})
  if (maps.MapPrototypeGetOrInsert !== maps.mapGetOrInsertFallback || maps.MapPrototypeGetOrInsertComputed !== maps.mapGetOrInsertComputedFallback) {
    throw new Error('The actual fallback exports were not selected')
  }
  const values = new Map()
  if (maps.MapPrototypeGetOrInsert(values, 'value', 4) !== 4 || maps.MapPrototypeGetOrInsert(values, 'value', 9) !== 4) {
    throw new Error('Fallback insertion did not preserve the existing value')
  }
  if (maps.MapPrototypeGetOrInsertComputed(values, 'computed', () => 7) !== 7 || values.get('computed') !== 7) {
    throw new Error('Computed fallback insertion did not store its result')
  }
  process.stdout.write('fallback selected')
`
const wrapper = path.join(root, 'scripts/cover/bootstrap/context-provider.mts')
const cases = []
try {
  const mode = 'mixed'
  const fixture = path.join(temporary, `${mode}.test.mts`)
  writeFileSync(
    fixture,
    `
    import { spawnSync } from 'node:child_process'
    import { expect, it } from 'vitest'
    import * as maps from ${JSON.stringify(subject)}
    it('observes actual export selection', () => {
      expect(maps.MapPrototypeGetOrInsert).not.toBe(maps.mapGetOrInsertFallback)
      expect(maps.MapPrototypeGetOrInsertComputed).not.toBe(maps.mapGetOrInsertComputedFallback)
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(child)}], { encoding: 'utf8', env: process.env, timeout: 5000 })
      expect(result.status).toBe(0)
      expect(result.stdout).toBe('fallback selected')
    })
  `,
  )
  const directory = path.join(temporary, mode)
  const configuration = path.join(temporary, `${mode}.config.mjs`)
  writeFileSync(
    configuration,
    'export default ' +
      JSON.stringify({
        root,
        resolve: { alias: { vitest: path.resolve(vitest, 'dist/index.js') } },
        test: {
          dir: temporary,
          include: [`${mode}.test.mts`],
          pool: 'forks',
          maxWorkers: 1,
          coverage: {
            enabled: true,
            provider: 'custom',
            customProviderModule: wrapper,
            autoAttachSubprocess: true,
            include: ['packages/pasta/src/primordials/map-set.mts'],
            reporter: ['json'],
            reportsDirectory: directory,
          },
        },
      }),
  )
  // A coverage-instrumentation fixture owns its reports. It must not feed a
  // second Vitest instance's rewritten scripts into an outer native bucket.
  const baseEnvironment = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== 'NODE_OPTIONS'),
  )
  // An empty value prevents Node from propagating its parent's coverage path.
  const environment = { ...baseEnvironment, NODE_V8_COVERAGE: '' }
  const execution = spawnSync(
    process.execPath,
    [path.resolve(vitest, 'vitest.mjs'), 'run', '--config', configuration],
    {
      env: environment,
      encoding: 'utf8',
      timeout: 30_000,
    },
  )
  throwIfSpawnFailed(execution)
  assert.equal(execution.status, 0, execution.stdout + execution.stderr)
  const coverage = JSON.parse(
    readFileSync(path.join(directory, 'coverage-final.json'), 'utf8'),
  )
  assert.deepEqual(Object.keys(coverage), [subject])
  const file = coverage[subject]
  const counts = {}
  for (const [name, line] of selectors) {
    const branch = Object.entries(file.branchMap).find(
      ([, value]) =>
        value.type === 'cond-expr' && value.loc.start.line === line,
    )
    assert.ok(branch, `Missing selector coverage: ${name}`)
    counts[name] = file.b[branch[0]]
    assert.deepEqual(counts[name], [1, 1])
  }
  cases.push({
    mode,
    testsPassed: 1,
    selectors: counts,
    statements: Object.keys(file.s).length,
    functions: Object.keys(file.f).length,
    branches: Object.values(file.b).reduce(
      (sum, values) => sum + values.length,
      0,
    ),
  })
  const evidence = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: 'packages/pasta/src/primordials/map-set.mts',
    sourceSha256: createHash('sha256').update(source).digest('hex'),
    provider: 'scripts/cover/bootstrap/context-provider.mts',
    providerSha256: createHash('sha256')
      .update(readFileSync(wrapper))
      .digest('hex'),
    cases,
    nestedVitestLaunches: 1,
    elapsedMs: performance.now() - started,
    previousIndependentModes: 'coverage-context-probe-independent.json',
    note: 'Actual parent and owned-child export identities are asserted. Raw contexts remain separate until source mapping; no range, count or measured source is excluded.',
  }
  if (destination) {
    writeFileSync(destination, JSON.stringify(evidence, null, 2) + '\n')
  }
  process.stdout.write(JSON.stringify(evidence) + '\n')
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
