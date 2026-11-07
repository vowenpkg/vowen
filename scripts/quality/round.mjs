import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { generate, root } from './generate-tests.mjs'
import path from 'node:path'
const seed =
  process.env.VOWEN_FUZZ_SEED === undefined
    ? randomBytes(4).readUInt32LE()
    : Number(process.env.VOWEN_FUZZ_SEED)
const rounds = Number(process.env.VOWEN_FUZZ_ROUNDS ?? 64)
console.log(`Vowen unit-test generation: seed=${seed}, rounds=${rounds}`)
const generated = generate({ seed, rounds })
const result = spawnSync(
  process.execPath,
  [
    '--test',
    ...generated.map(c => path.join(root, 'test/generated', c.filename)),
  ],
  { stdio: 'inherit', timeout: 120_000 },
)
if (result.error) {
  console.error(result.error.message)
}
// Keep all new cases, including failures, for review and replay. Never snapshot failing output as expected.
process.exitCode = result.status ?? 1
