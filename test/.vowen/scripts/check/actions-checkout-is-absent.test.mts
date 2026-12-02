import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { findActionsCheckoutUses } from '../../../../.vowen/scripts/check/actions-checkout-is-absent.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/check/actions-checkout-is-absent.mts',
)

function createCheckoutCliHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-acia-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hook.mjs')
  const pathsUtilUrl = pathToFileURL(
    path.join(REPO_ROOT, '.vowen/scripts/paths/util.mts'),
  ).href
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:paths-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from ${JSON.stringify(pathsUtilUrl)}
          export function sharedGithubWorkflowsPath() {
            return process.env.TEST_WORKFLOWS_DIR
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/check/actions-checkout-is-absent.mts') &&
      specifier === '../paths/util.mts'
    ) {
      return { shortCircuit: true, url: 'mock:paths-util' }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  return {
    run(workflowsDir: string, args: string[] = []) {
      return spawnSync(
        process.execPath,
        ['--import', hookPath, SCRIPT_PATH, ...args],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            TEST_WORKFLOWS_DIR: workflowsDir,
          },
        },
      )
    },
  }
}

test('findActionsCheckoutUses returns empty for empty dir and compliant workflows', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-acia-clean-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.deepEqual(findActionsCheckoutUses({ workflowsDir: root }), [])

  mkdirSync(path.join(root, 'nested'), { recursive: true })
  writeFileSync(path.join(root, 'README.md'), 'uses: actions/checkout@v4\n')
  writeFileSync(
    path.join(root, 'ci.yml'),
    [
      'jobs:',
      '  build:',
      '    steps:',
      '      # uses: actions/checkout@v4',
      '      - uses: ./.github/actions/vowen/checkout',
      '',
    ].join('\n'),
  )
  writeFileSync(
    path.join(root, 'release.yaml'),
    'steps:\n  - uses: ./.github/actions/vowen/checkout\n',
  )

  assert.deepEqual(findActionsCheckoutUses({ workflowsDir: root }), [])
})

test('findActionsCheckoutUses detects actions/checkout@ in .yml and .yaml sorted by file and line', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-acia-hits-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeFileSync(
    path.join(root, 'z.yml'),
    [
      'steps:',
      '  - uses: actions/checkout@v4',
      '  - uses: ./.github/actions/vowen/checkout',
      '    uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683',
    ].join('\r\n'),
  )
  writeFileSync(
    path.join(root, 'a.yaml'),
    ['steps:', '  uses: actions/checkout@v3', ''].join('\n'),
  )

  assert.deepEqual(findActionsCheckoutUses({ workflowsDir: root }), [
    'a.yaml:2',
    'z.yml:2',
    'z.yml:4',
  ])
})

test('CLI exits 0 for compliant workflows and 1 with offenders for violations', t => {
  const harness = createCheckoutCliHarness(t)

  const cleanDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-acia-cli-clean-'))
  t.after(() => rmSync(cleanDir, { recursive: true, force: true }))
  writeFileSync(
    path.join(cleanDir, 'ok.yml'),
    'steps:\n  - uses: ./.github/actions/vowen/checkout\n',
  )

  const cleanRes = harness.run(cleanDir)
  assert.equal(cleanRes.status, 0)
  assert.equal(cleanRes.stderr, '')

  const badDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-acia-cli-bad-'))
  t.after(() => rmSync(badDir, { recursive: true, force: true }))
  writeFileSync(
    path.join(badDir, 'bad.yml'),
    'steps:\n  - uses: actions/checkout@v4\n',
  )

  const badRes = harness.run(badDir)
  assert.equal(badRes.status, 1)
  assert.match(badRes.stderr, /\[actions-checkout-is-absent\]/)
  assert.match(badRes.stderr, /\.github\/workflows\/bad\.yml:2/)
})

test('CLI answers --help and --describe', () => {
  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/check\/actions-checkout-is-absent\.mts/,
  )

  const descRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(descRes.status, 0)
  assert.match(descRes.stdout, /actions-checkout-is-absent/)
})
