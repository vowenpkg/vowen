// Run reviewed utility behavior suites against Vowen's generated modules.
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const vitest = process.env.VOWEN_VITEST_DIR
if (!vitest)
  throw new Error(
    'Set VOWEN_VITEST_DIR to an existing vitest package directory; no installation is performed',
  )
const inventory = JSON.parse(
  readFileSync(path.join(root, 'test/config/utilities-unit.json'), 'utf8'),
)
const include = inventory.selected
  .filter(e =>
    e.modules.every(m =>
      /^(arrays|strings|objects|paths|regexps|sorts|words|url|json|env\/boolean|constants\/|primordials\/|packages\/(advisory|name|spec))/.test(
        m,
      ),
    ),
  )
  .map(e => e.file)
const temp = mkdtempSync(path.join(os.tmpdir(), 'vowen-utilities-tests-'))
try {
  const config = path.join(temp, 'vitest.config.mjs')
  writeFileSync(
    config,
    `export default ${JSON.stringify({ resolve: { alias: { vitest: path.resolve(vitest, 'dist/index.js') } }, test: { include, pool: 'forks', maxWorkers: 1, fileParallelism: false, reporters: ['json'], outputFile: path.join(root, 'docs/audit/utilities-results.json'), testTimeout: 2000, hookTimeout: 2000 } })}`,
  )
  writeFileSync(
    path.join(root, 'docs/audit/executed-utilities-files.json'),
    JSON.stringify(include, null, 2) + '\n',
  )
  const result = spawnSync(
    process.execPath,
    [path.resolve(vitest, 'vitest.mjs'), 'run', '--config', config],
    { cwd: root, stdio: 'inherit' },
  )
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(temp, { recursive: true, force: true })
}
