import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { contracts } from '../quality/contracts.mts'

interface ScriptMeta {
  readonly describe: string
  readonly help: string
  readonly json?: 'native' | 'result' | undefined
  readonly intents?: readonly string[] | undefined
}

function isMainModule(
  importMetaUrl: string,
  entryPath = process.argv[1],
): boolean {
  if (!entryPath) {
    return false
  }
  try {
    return (
      realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(entryPath)
    )
  } catch {
    return false
  }
}

function runMain(main: () => number | void, meta: ScriptMeta): void {
  const args = process.argv.slice(2)
  if (args.includes('--describe')) {
    if (args.includes('--json')) {
      console.log(
        JSON.stringify({
          describe: meta.describe,
          help: meta.help,
          json: meta.json ?? null,
        }),
      )
    } else {
      console.log(meta.describe)
    }
    process.exitCode = 0
    return
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`${meta.describe}\n\n${meta.help}`)
    process.exitCode = 0
    return
  }
  try {
    const code = main()
    if (typeof code === 'number') {
      process.exitCode = code
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

export function buildMethodQualityInventory(): {
  methods: number
  withGenerator: number
  needsContract: number
} {
  const audit = JSON.parse(
    readFileSync('packages/check/quality/modules.json', 'utf8'),
  )
  const lifecycle = JSON.parse(
    readFileSync('src/vowen/catalog/lifecycle.json', 'utf8'),
  )
  const contractByKey = new Map(
    contracts.map(c => [`${c.source}\0${c.method}`, c]),
  )
  const methods = audit.modules.flatMap(m =>
    m.methods
      .filter(f => ['function', 'method'].includes(f.kind))
      .map(f => {
        const contract = contractByKey.get(
          `packages/pasta/src/${m.id}\0${f.name}`,
        )
        return {
          module: m.id,
          method: f.name,
          line: f.line,
          exported: f.exported,
          status: lifecycle.modules[m.id].status,
          fuzzContract: contract?.id ?? null,
          testGeneration: contract ? 'contract generator' : 'needs contract',
          requiredContext: m.storageCoupling
            ? 'caller-selected directory and isolated filesystem fixtures'
            : m.category === 'process'
              ? 'temporary cwd, bounded child processes, platform fixtures'
              : m.category === 'promises'
                ? 'fake clock, cancellation and cleanup model'
                : 'input domain, expected behavior, errors and mutation contract',
          upstreamModuleEvidence: m.tests.length > 0,
        }
      }),
  )
  writeFileSync(
    'docs/audit/method-quality.json',
    JSON.stringify(
      {
        schemaVersion: 1,
        note: 'Module suites are not per-method coverage. Missing contracts block a claim of complete fuzz coverage.',
        methods,
      },
      null,
      2,
    ) + '\n',
  )
  const summary = {
    methods: methods.length,
    withGenerator: methods.filter(m => m.fuzzContract).length,
    needsContract: methods.filter(m => !m.fuzzContract).length,
  }
  console.log(JSON.stringify(summary))
  return summary
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Generate docs/audit/method-quality.json inventory of pasta module methods and fuzz contracts',
  help: 'Usage: node scripts/cover/inventory.mts [--json]',
  json: 'native',
  intents: [
    'generate method quality inventory',
    'audit fuzz contract coverage inventory',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => {
    buildMethodQualityInventory()
    return 0
  }, SCRIPT_META)
}
