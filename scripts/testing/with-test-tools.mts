import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)

if (args.length === 0) {
  throw new Error('Provide a Node test command')
}

const rollDown = path.resolve(
  process.env.VOWEN_ROLLDOWN_MODULE ||
    path.join(root, 'node_modules/rolldown/dist/index.mjs'),
)
const vitest = path.resolve(
  process.env.VOWEN_VITEST_DIR || path.join(root, 'node_modules/vitest'),
)
const requiredPaths = [
  rollDown,
  path.join(vitest, 'vitest.mjs'),
  path.resolve(vitest, '../@vitest/coverage-v8/dist/provider.js'),
]
for (const requiredPath of requiredPaths) {
  if (!existsSync(requiredPath)) {
    throw new Error(`Missing test tool file: ${requiredPath}`)
  }
}

const result = spawnSync(process.execPath, args, {
  cwd: root,
  env: {
    ...process.env,
    VOWEN_ROLLDOWN_MODULE: rollDown,
    VOWEN_VITEST_DIR: vitest,
  },
  stdio: 'inherit',
})
if (result.error) {
  throw result.error
}
process.exitCode = result.status ?? 1
