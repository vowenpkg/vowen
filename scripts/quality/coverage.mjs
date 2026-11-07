import { readFileSync, writeFileSync } from 'node:fs'
import { contracts } from './contracts.mjs'
const audit = JSON.parse(readFileSync('catalog/quality/modules.json', 'utf8'))
const lifecycle = JSON.parse(readFileSync('catalog/lifecycle.json', 'utf8'))
const methods = audit.modules.flatMap(m =>
  m.methods
    .filter(f => ['function', 'method'].includes(f.kind))
    .map(f => {
      const contract = contracts.find(
        c =>
          c.source === 'catalog/utilities/' + m.id.replace(/\.mts$/, '.mjs') &&
          c.method === f.name,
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
console.log(
  JSON.stringify({
    methods: methods.length,
    withGenerator: methods.filter(m => m.fuzzContract).length,
    needsContract: methods.filter(m => !m.fuzzContract).length,
  }),
)
