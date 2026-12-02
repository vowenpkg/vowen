import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('audit data generator parses source and renders evidence into isolated files', t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-audit-data-'))
  const evidence = path.join(temporary, 'evidence')
  mkdirSync(evidence)
  const json = path.join(temporary, 'catalog-audit.json')
  const javascript = path.join(temporary, 'catalog-audit-data.js')
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  writeFileSync(
    path.join(evidence, 'catalog-checks.json'),
    JSON.stringify({
      runtime: 'v26.12.0',
      platform: 'darwin',
      arch: 'arm64',
      imports: [],
      replacements: [],
      permissions: { network: false },
    }),
  )
  const unitInventory = JSON.parse(
    readFileSync(path.join(root, 'test/config/pasta/unit.json'), 'utf8'),
  )
  const contractInventory = JSON.parse(
    readFileSync(
      path.join(root, 'test/config/pasta/contracts.json'),
      'utf8',
    ),
  )
  for (const [name, inventory] of [
    ['utilities-strict-results.json', unitInventory],
    ['extra-strict-results.json', contractInventory],
  ] as const) {
    const selected = inventory.selected[0]
    writeFileSync(
      path.join(evidence, name),
      JSON.stringify({
        numTotalTests: 2,
        numPassedTests: 2,
        numFailedTests: 0,
        testResults: [
          {
            name: `/tmp/${selected.file}`,
            status: 'passed',
            assertionResults: [{ status: 'passed' }, { status: 'passed' }],
          },
          {
            name: '/tmp/a-suite-not-in-the-inventory.test.mts',
            status: 'passed',
            assertionResults: [],
          },
        ],
      }),
    )
  }
  writeFileSync(
    path.join(evidence, 'vowen-tests.xml'),
    '<testsuite tests="1"><testcase/></testsuite>\n',
  )
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/audit/gen-data.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        VOWEN_ROLLDOWN_MODULE: path.join(
          root,
          'node_modules/rolldown/dist/index.mjs',
        ),
        VOWEN_AUDIT_EVIDENCE_DIR: evidence,
        VOWEN_AUDIT_JSON: json,
        VOWEN_AUDIT_JS: javascript,
      },
    },
  )
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const audit = JSON.parse(readFileSync(json, 'utf8'))
  assert.equal(audit.runtime, 'v26.12.0')
  assert.ok(audit.scope.sourceModules > 0)
  assert.ok(audit.modules.some(module => module.methods.length > 0))
  assert.ok(audit.modules.some(module => module.tests.length > 0))
  assert.match(readFileSync(javascript, 'utf8'), /^window\.VOWEN_AUDIT = /)

  const missingRuntime = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/audit/gen-data.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, VOWEN_ROLLDOWN_MODULE: '' },
    },
  )
  assert.notEqual(missingRuntime.status, 0)
  assert.match(missingRuntime.stderr, /Set VOWEN_ROLLDOWN_MODULE/)

  const localEvidence = path.join(evidence, 'vowen-tests.xml')
  writeFileSync(localEvidence, '<testsuite><failure/></testsuite>\n')
  const failedAudit = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/audit/gen-data.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_ROLLDOWN_MODULE: path.join(
          root,
          'node_modules/rolldown/dist/index.mjs',
        ),
        VOWEN_AUDIT_EVIDENCE_DIR: evidence,
        VOWEN_AUDIT_JSON: json,
        VOWEN_AUDIT_JS: javascript,
      },
    },
  )
  assert.notEqual(failedAudit.status, 0)
  assert.match(failedAudit.stderr, /must pass without skips/)
})
