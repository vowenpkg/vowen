import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { generate, root } from './gen-tests.mts'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
export function resolveRoundSeed(configured, environment, bytes = randomBytes) {
  if (configured !== undefined) {
    return configured
  }
  if (environment !== undefined) {
    return Number(environment)
  }
  return bytes(4).readUInt32LE()
}

export function runRound(options = {}, dependencies = {}) {
  const environment = dependencies.environment ?? process.env
  const seed = resolveRoundSeed(
    options.seed,
    environment.VOWEN_FUZZ_SEED,
    dependencies.randomBytes ?? randomBytes,
  )
  const rounds = options.rounds ?? Number(environment.VOWEN_FUZZ_ROUNDS ?? 64)
  const directory = options.directory ?? path.join(root, 'test/generated')
  const log = dependencies.log ?? console.log
  const error = dependencies.error ?? console.error
  const generateCases = dependencies.generate ?? generate
  const run = dependencies.spawnSync ?? spawnSync
  log(`Vowen unit-test generation: seed=${seed}, rounds=${rounds}`)
  const generated = generateCases({ seed, rounds, directory })
  const childEnvironment = { ...environment }
  delete childEnvironment.NODE_TEST_CONTEXT
  const result = run(
    process.execPath,
    ['--test', ...generated.map(c => path.join(directory, c.filename))],
    { stdio: 'inherit', timeout: 120_000, env: childEnvironment },
  )
  if (result.error) {
    error(result.error.message)
  }
  // Keep all new cases, including failures, for review and replay. Never snapshot failing output as expected.
  process.exitCode = result.status ?? 1
  return {
    seed,
    rounds,
    generated: generated.length,
    status: result.status ?? 1,
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runRound()
}
