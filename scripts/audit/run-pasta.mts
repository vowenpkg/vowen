// Run reviewed utility behavior suites against Vowen's generated modules.
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  mkdirSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { throwIfSpawnFailed } from '../process/spawn-result.mts'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { vitestConfigSource } from '../testing/vitest-snapshots.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function main(): number {
  const vitest = process.env.VOWEN_VITEST_DIR
  if (!vitest) {
    throw new Error(
      'Set VOWEN_VITEST_DIR to an existing vitest package directory; no installation is performed',
    )
  }
  const inventory = JSON.parse(
    readFileSync(path.join(root, 'test/config/pasta/unit.json'), 'utf8'),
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
  mkdirSync(path.join(root, 'docs/audit'), { recursive: true })
  try {
    const config = path.join(temp, 'vitest.config.mjs')
    const configValue = {
      resolve: { alias: { vitest: path.resolve(vitest, 'dist/index.js') } },
      test: {
        include,
        pool: 'forks',
        maxWorkers: 1,
        fileParallelism: false,
        reporters: ['json'],
        outputFile: path.join(root, 'docs/audit/utilities-results.json'),
        testTimeout: 2000,
        hookTimeout: 2000,
      },
    }
    writeFileSync(config, vitestConfigSource(configValue, root, root))
    writeFileSync(
      path.join(root, 'docs/audit/executed-utilities-files.json'),
      JSON.stringify(include, null, 2) + '\n',
    )
    const result = spawnSync(
      process.execPath,
      [path.resolve(vitest, 'vitest.mjs'), 'run', '--config', config],
      { cwd: root, stdio: 'inherit' },
    )
    throwIfSpawnFailed(result)
    return result.status ?? 1
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Run reviewed pasta utility behavior audit suites against generated modules',
  help: 'Usage: node scripts/audit/run-pasta.mts [--strict] [--json]',
  json: 'result',
  intents: ['audit pasta utility suites', 'run inlinables audit'],
}

if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
