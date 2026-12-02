import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/codeql/run.mts', import.meta.url),
)

function createCliHarness(t: test.TestContext): {
  dir: string
  preloadPath: string
  runCli: (
    args: readonly string[],
    envOverrides?: Record<string, string | undefined>,
  ) => ReturnType<typeof spawnSync<string>>
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codeql-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const pathsMock = path.join(dir, 'paths.mjs')
  const prepareMock = path.join(dir, 'prepare.mjs')
  const applyMock = path.join(dir, 'apply.mjs')
  const auditMock = path.join(dir, 'audit.mjs')
  const evidenceMock = path.join(dir, 'evidence.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMock,
    `import process from 'node:process'
export const REPO_ROOT = process.env.TEST_REPO_ROOT ?? '/tmp/mock-repo'
`,
    'utf8',
  )
  writeFileSync(
    prepareMock,
    `export async function prepareCodeqlBundle(repositoryRoot, config) {
  return { status: 'prepared', repositoryRoot, config }
}
`,
    'utf8',
  )
  writeFileSync(
    applyMock,
    `export async function applyCodeqlProposal(repositoryRoot, config) {
  return { status: 'applied', repositoryRoot, config }
}
`,
    'utf8',
  )
  writeFileSync(
    auditMock,
    `import process from 'node:process'
export async function auditTriggeredWorkflows(config) {
  const blocked = process.env.TEST_AUDIT_STATUS === 'blocked'
  return {
    schemaVersion: 1,
    status: blocked ? 'blocked' : 'safe',
    digest: 'abc123',
    workflows: [],
    problems: blocked ? ['unsafe workflow'] : [],
    config,
  }
}
`,
    'utf8',
  )
  writeFileSync(
    evidenceMock,
    `export async function validateSarifPair(repositoryRoot, bundle, baselineSarif, candidateSarif) {
  return { status: 'validated', repositoryRoot, bundle, baselineSarif, candidateSarif }
}
export async function createCodeqlReceipt(config) {
  return { status: 'validated', config }
}
`,
    'utf8',
  )

  const targetUrl = pathToFileURL(SCRIPT_PATH).href
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(targetUrl)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === './prepare.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(prepareMock).href)} }
      }
      if (specifier === './apply.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(applyMock).href)} }
      }
      if (specifier === './workflow-audit.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(auditMock).href)} }
      }
      if (specifier === './evidence.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(evidenceMock).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const runCli = (
    args: readonly string[],
    envOverrides: Record<string, string | undefined> = {},
  ) =>
    spawnSync(
      process.execPath,
      ['--import', preloadPath, SCRIPT_PATH, ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, TEST_REPO_ROOT: dir, ...envOverrides },
        timeout: 15_000,
      },
    )

  return { dir, preloadPath, runCli }
}

test('importing run.mts as non-main module does not execute main', async () => {
  const mod = await import('../../../../.vowen/scripts/codeql/run.mts')
  assert.equal(typeof mod, 'object')
})

test('run.mts supports --describe and --help metadata flags', t => {
  const { runCli } = createCliHarness(t)

  const describeRes = runCli(['--describe', '--json'])
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as {
    name: string
    description: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /CodeQL alert repair proposals/)

  const helpRes = runCli(['--help'])
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: node \.vowen\/scripts\/codeql\/run\.mts/)
})

test('run.mts dispatches prepare, apply, audit, compare, and receipt subcommands', t => {
  const { dir, runCli } = createCliHarness(t)

  // prepare without --alert (and with --json and positional arg ignored by optionsFrom)
  const prepDefault = runCli([
    'prepare',
    'ignored-arg',
    '--output',
    path.join(dir, 'bundle.json'),
    '--json',
  ])
  assert.equal(prepDefault.status, 0, prepDefault.stderr)
  assert.deepEqual(JSON.parse(prepDefault.stdout), {
    status: 'prepared',
    repositoryRoot: dir,
    config: { output: path.join(dir, 'bundle.json') },
  })

  // prepare with --alert
  const prepAlert = runCli([
    'prepare',
    '--alert',
    '42',
    '--output',
    path.join(dir, 'bundle42.json'),
  ])
  assert.equal(prepAlert.status, 0, prepAlert.stderr)
  assert.deepEqual(JSON.parse(prepAlert.stdout), {
    status: 'prepared',
    repositoryRoot: dir,
    config: { alertNumber: 42, output: path.join(dir, 'bundle42.json') },
  })

  // apply
  const applyRes = runCli([
    'apply',
    '--bundle',
    'b.json',
    '--proposal',
    'p.json',
    '--output',
    'c.json',
  ])
  assert.equal(applyRes.status, 0, applyRes.stderr)
  assert.deepEqual(JSON.parse(applyRes.stdout), {
    status: 'applied',
    repositoryRoot: dir,
    config: { bundleFile: 'b.json', proposalFile: 'p.json', output: 'c.json' },
  })

  // audit safe (exit 0) and blocked (exit 1)
  const auditOutSafe = path.join(dir, 'audit-safe.json')
  const auditSafe = runCli([
    'audit',
    '--default-branch',
    'main',
    '--output',
    auditOutSafe,
  ])
  assert.equal(auditSafe.status, 0, auditSafe.stderr)
  assert.equal(
    (JSON.parse(readFileSync(auditOutSafe, 'utf8')) as { status: string })
      .status,
    'safe',
  )

  const auditOutBlocked = path.join(dir, 'audit-blocked.json')
  const auditBlocked = runCli(
    ['audit', '--default-branch', 'main', '--output', auditOutBlocked],
    { TEST_AUDIT_STATUS: 'blocked' },
  )
  assert.equal(auditBlocked.status, 1)
  assert.equal(
    (JSON.parse(readFileSync(auditOutBlocked, 'utf8')) as { status: string })
      .status,
    'blocked',
  )

  // compare
  const validBundle = path.join(dir, 'valid-bundle.json')
  writeFileSync(validBundle, JSON.stringify({ schemaVersion: 1 }), 'utf8')
  const compareRes = runCli([
    'compare',
    '--bundle',
    validBundle,
    '--baseline-sarif',
    'base.sarif',
    '--candidate-sarif',
    'cand.sarif',
  ])
  assert.equal(compareRes.status, 0, compareRes.stderr)
  assert.deepEqual(JSON.parse(compareRes.stdout), {
    status: 'validated',
    repositoryRoot: dir,
    bundle: { schemaVersion: 1 },
    baselineSarif: 'base.sarif',
    candidateSarif: 'cand.sarif',
  })

  // receipt
  const receiptRes = runCli([
    'receipt',
    '--bundle',
    'b.json',
    '--candidate-binding',
    'cb.json',
    '--candidate-source-root',
    'cand-src',
    '--audit-digest',
    'digest',
    '--baseline-database',
    'base-db',
    '--candidate-database',
    'cand-db',
    '--baseline-sarif',
    'base.sarif',
    '--candidate-sarif',
    'cand.sarif',
    '--output',
    'receipt.json',
  ])
  assert.equal(receiptRes.status, 0, receiptRes.stderr)
  assert.equal(
    (JSON.parse(receiptRes.stdout) as { status: string }).status,
    'validated',
  )
})

test('run.mts fails softly with clear errors on invalid flags, missing options, bad bundle, and unknown command', t => {
  const { dir, runCli } = createCliHarness(t)

  const arrayBundle = path.join(dir, 'array-bundle.json')
  writeFileSync(arrayBundle, '[]', 'utf8')

  const errorCases: Array<{ args: string[]; pattern: RegExp }> = [
    {
      args: ['prepare', '--output'],
      pattern: /missing a value or is repeated: --output/,
    },
    {
      args: ['prepare', '--output', '--alert', '1'],
      pattern: /missing a value or is repeated: --output/,
    },
    {
      args: ['prepare', '--output', 'a.json', '--output', 'b.json'],
      pattern: /missing a value or is repeated: --output/,
    },
    { args: ['prepare'], pattern: /CodeQL command requires --output\./ },
    {
      args: ['prepare', '--alert', '0', '--output', 'a.json'],
      pattern: /--alert must be a positive alert number/,
    },
    {
      args: ['prepare', '--alert', 'abc', '--output', 'a.json'],
      pattern: /--alert must be a positive alert number/,
    },
    {
      args: [
        'compare',
        '--bundle',
        arrayBundle,
        '--baseline-sarif',
        'base.sarif',
        '--candidate-sarif',
        'cand.sarif',
      ],
      pattern: /CodeQL bundle is not an object\./,
    },
    {
      args: ['unknown'],
      pattern: /Usage: codeql <prepare\|apply\|audit\|compare\|receipt>/,
    },
    {
      args: [],
      pattern: /Usage: codeql <prepare\|apply\|audit\|compare\|receipt>/,
    },
  ]

  for (const { args, pattern } of errorCases) {
    const res = runCli(args)
    assert.equal(res.status, 1, `Expected exit 1 for args: ${args.join(' ')}`)
    assert.match(res.stderr, pattern)
  }
})
