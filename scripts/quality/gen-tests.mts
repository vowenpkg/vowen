import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { run } from '../../packages/pasta/src/run.mts'
import { testSource } from '../../packages/check/quality/test-source.mts'
import { contracts, random } from './contracts.mts'
import {
  object,
  argument,
  multiple,
  string,
  flag,
  withDefault,
  parse,
} from '../cli/optique.mts'

export const meta = {
  describe: 'Generate property-based test suites from pasta contracts.',
  help: 'Usage: node scripts/quality/gen-tests.mts [--json] [seed] [rounds]',
  json: 'native',
} as const
export const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
)
export function generate({
  seed = 1,
  rounds = 64,
  directory = path.join(root, 'test/generated'),
} = {}) {
  if (
    !Number.isSafeInteger(seed) ||
    seed < 0 ||
    seed > 0xff_ff_ff_ff ||
    !Number.isSafeInteger(rounds) ||
    rounds < 1 ||
    rounds > 10_000
  ) {
    throw new Error('seed must be uint32; rounds must be 1..10000')
  }
  const r = random(seed),
    results = []
  mkdirSync(directory, { recursive: true })
  for (const contract of contracts) {
    const cases = Array.from({ length: rounds }, () => contract.generate(r))
    const hash = createHash('sha256')
      .update(JSON.stringify(cases))
      .digest('hex')
      .slice(0, 16)
    const filename = `${contract.id}-${seed}-${hash}.test.mts`
    const source = path
      .relative(directory, path.join(root, contract.source))
      .replaceAll(path.sep, '/')
    const raw = testSource(
      contract,
      'VOWEN_SOURCE',
      cases,
      contract.id + ' seed ' + seed,
    )
    const testTemplate = run(
      process.env.VOWEN_OXFMT || path.join(root, 'node_modules/.bin/oxfmt'),
      [
        '--config',
        path.join(root, '.oxfmtrc.json'),
        '--stdin-filepath',
        'generated.test.mts',
      ],
      { input: raw },
    )
    const importPath = source.startsWith('.') ? source : './' + source
    const file = testTemplate.replace(
      "'VOWEN_SOURCE'",
      () =>
        "'" + importPath.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'",
    )
    writeFileSync(path.join(directory, filename), file, { flag: 'w' })
    results.push({
      ...contract,
      generate: undefined,
      filename,
      cases: cases.length,
      fixtures: cases,
      testTemplate,
    })
  }
  return results
}
export function summarizeGenerated(generated) {
  return generated.map(entry => ({
    id: entry.id,
    filename: entry.filename,
    cases: entry.cases,
  }))
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const { args } = parse(
    object({
      json: withDefault(flag('--json'), false),
      args: multiple(argument(string())),
    }),
    'vowen test:generate',
  )
  if (args.length > 2 || args.some(x => !/^\d+$/.test(x))) {
    throw new Error(
      'Expected at most two nonnegative integers: seed and rounds',
    )
  }
  const generated = generate({
    seed: Number(args[0] ?? 1),
    rounds: Number(args[1] ?? 64),
  })
  mkdirSync(path.join(root, 'packages/check/quality'), { recursive: true })
  writeFileSync(
    path.join(root, 'packages/check/quality/fixtures.json'),
    JSON.stringify(generated, null, 2) + '\n',
  )
  console.log(JSON.stringify(summarizeGenerated(generated), null, 2))
}
