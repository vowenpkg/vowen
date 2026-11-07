import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { utilitySources, assertSourceSnapshot } from './source-snapshot.mjs'
import { nativeCoverageFiles, nativeScope } from './run-native-coverage.mjs'
import { object, flag, withDefault, parse } from '../cli/optique.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const { authored, check } = parse(
  object({
    authored: withDefault(flag('--authored'), false),
    check: withDefault(flag('--check'), false),
  }),
  'vowen coverage',
)
const vitest = process.env.VOWEN_VITEST_DIR
if (!vitest) {
  throw new Error('Set VOWEN_VITEST_DIR to the existing Vitest installation')
}
const require = createRequire(
  path.resolve(vitest, '../@vitest/coverage-v8/dist/index.js'),
)
const { createCoverageMap } = require('istanbul-lib-coverage')
const map = createCoverageMap({})
for (const directory of [
  'strict-execution-coverage',
  'extra-strict-execution-coverage',
]) {
  const snapshot = JSON.parse(
    readFileSync(
      path.join(root, 'docs/audit', directory, 'source-snapshot.json'),
      'utf8',
    ),
  )
  assertSourceSnapshot(root, snapshot, utilitySources(root))
  map.merge(
    JSON.parse(
      readFileSync(
        path.join(root, 'docs/audit', directory, 'coverage-final.json'),
        'utf8',
      ),
    ),
  )
}
if (authored) {
  const directory = path.join(
    root,
    'docs/audit/native-strict-execution-coverage',
  )
  const scope = JSON.parse(
    readFileSync(path.join(directory, 'scope.json'), 'utf8'),
  )
  if (scope.nativeExitCode !== 0 || scope.observerExitCode !== 0) {
    throw new Error('Native and copied-source coverage suites must both pass')
  }
  const versions = JSON.parse(
    readFileSync(path.join(directory, scope.sourceVersions), 'utf8'),
  )
  assertSourceSnapshot(
    root,
    Object.fromEntries(versions.map(({ file, sha256 }) => [file, sha256])),
    nativeCoverageFiles(root),
  )
  map.merge(
    JSON.parse(
      readFileSync(path.join(directory, 'coverage-final.json'), 'utf8'),
    ),
  )
}
const summary = { total: map.getCoverageSummary().toJSON() }
for (const file of map.files().toSorted()) {
  summary[file] = map.fileCoverageFor(file).toSummary().toJSON()
}
const destination = path.join(
  root,
  authored
    ? 'docs/audit/combined-core-execution-coverage'
    : 'docs/audit/combined-strict-execution-coverage',
)
mkdirSync(destination, { recursive: true })
writeFileSync(
  path.join(destination, 'coverage-final.json'),
  JSON.stringify(map.toJSON()) + '\n',
)
writeFileSync(
  path.join(destination, 'coverage-summary.json'),
  JSON.stringify(summary) + '\n',
)
const evidence = {
  scope: [
    ...new Set([
      'catalog/utilities/**/*.mjs',
      'catalog/utilities/*.{mjs,cjs}',
      ...(authored ? nativeScope : []),
    ]),
  ],
  ignoredDirectivesHonored: false,
  total: summary.total,
  wholeProjectComplete: false,
  limitations: [
    authored
      ? 'This report combines measured utilities and authored core; templates, replacements, other catalog families and archived raw sources still require separate evidence.'
      : 'This report covers imported executable utilities, not all Vowen CLI, MCP, templates, replacements or archived raw sources.',
    'Execution coverage does not establish a fuzz generator for each method.',
    'Node-specific execution does not establish Windows or browser equivalence.',
  ],
}
writeFileSync(
  path.join(destination, 'scope.json'),
  JSON.stringify(evidence, null, 2) + '\n',
)
console.log(JSON.stringify(evidence, null, 2))
if (check) {
  if (
    ['lines', 'statements', 'functions', 'branches'].some(
      metric => summary.total[metric].covered !== summary.total[metric].total,
    )
  ) {
    process.exitCode = 1
  }
}
