import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { findUnsegmentedEntries } from '../../../../.vowen/scripts/check/actions-are-segmented.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/check/actions-are-segmented.mts',
)

function createSegCliHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-aas-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hook.mjs')
  const pathsUtilUrl = pathToFileURL(
    path.join(REPO_ROOT, '.vowen/scripts/paths/util.mts'),
  ).href
  writeFileSync(
    hookPath,
    `import path from 'node:path'
import { registerHooks } from 'node:module'

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:paths-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import path from 'node:path'
          export * from ${JSON.stringify(pathsUtilUrl)}
          export function sharedGithubActionsPath() {
            return path.join(process.env.TEST_REPO_ROOT, '.github', 'actions')
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/check/actions-are-segmented.mts') &&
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
    run(
      repoRoot: string,
      args: string[] = [],
      extraEnv: Record<string, string> = {},
    ) {
      return spawnSync(
        process.execPath,
        ['--import', hookPath, SCRIPT_PATH, ...args],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            TEST_REPO_ROOT: repoRoot,
            ...extraEnv,
          },
        },
      )
    },
  }
}

test('findUnsegmentedEntries returns empty for missing, empty, or properly segmented dirs', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-aas-unit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.deepEqual(findUnsegmentedEntries(path.join(root, 'missing')), [])

  const actionsDir = path.join(root, '.github', 'actions')
  mkdirSync(path.join(actionsDir, 'vowen'), { recursive: true })
  mkdirSync(path.join(actionsDir, 'repo'), { recursive: true })
  writeFileSync(path.join(actionsDir, '.gitkeep'), '', 'utf8')
  writeFileSync(path.join(actionsDir, '.DS_Store'), '', 'utf8')

  assert.deepEqual(findUnsegmentedEntries(actionsDir), [])
})

test('findUnsegmentedEntries reports flat directories, stray files, and non-dir segment names', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-aas-bad-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const actionsDir = path.join(root, '.github', 'actions')
  mkdirSync(path.join(actionsDir, 'repo'), { recursive: true })
  mkdirSync(path.join(actionsDir, 'flat-action'), { recursive: true })
  writeFileSync(path.join(actionsDir, 'vowen'), 'not a directory', 'utf8')
  writeFileSync(path.join(actionsDir, 'README.md'), 'stray file', 'utf8')

  assert.deepEqual(findUnsegmentedEntries(actionsDir), [
    'README.md',
    'flat-action',
    'vowen',
  ])
})

test('CLI passes for compliant repo and respects --quiet with SOCKET_DEBUG', t => {
  const harness = createSegCliHarness(t)
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-aas-pass-'))
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }))

  mkdirSync(path.join(repoRoot, '.github', 'actions', 'vowen'), {
    recursive: true,
  })
  mkdirSync(path.join(repoRoot, '.github', 'actions', 'repo'), {
    recursive: true,
  })

  const verbose = harness.run(repoRoot, [], { SOCKET_DEBUG: 'vowen:check' })
  assert.equal(verbose.status, 0)
  assert.match(
    verbose.stdout,
    /\.github\/actions\/ is segmented into vowen\/ \+ repo\/\./,
  )

  const quiet = harness.run(repoRoot, ['--quiet'], {
    SOCKET_DEBUG: 'vowen:check',
  })
  assert.equal(quiet.status, 0)
  assert.equal(quiet.stdout, '')
})

test('CLI fails with singular and plural diagnostics on unsegmented entries', t => {
  const harness = createSegCliHarness(t)

  const singleRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-aas-one-'))
  t.after(() => rmSync(singleRoot, { recursive: true, force: true }))
  mkdirSync(path.join(singleRoot, '.github', 'actions', 'flat-one'), {
    recursive: true,
  })

  const singleRes = harness.run(singleRoot)
  assert.equal(singleRes.status, 1)
  assert.match(
    singleRes.stderr,
    /\.github\/actions\/ has 1 unsegmented entry: flat-one\./,
  )
  assert.match(singleRes.stderr, /Every local action lives under/)

  const multiRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-aas-multi-'))
  t.after(() => rmSync(multiRoot, { recursive: true, force: true }))
  mkdirSync(path.join(multiRoot, '.github', 'actions', 'alpha'), {
    recursive: true,
  })
  mkdirSync(path.join(multiRoot, '.github', 'actions', 'beta'), {
    recursive: true,
  })

  const multiRes = harness.run(multiRoot)
  assert.equal(multiRes.status, 1)
  assert.match(
    multiRes.stderr,
    /\.github\/actions\/ has 2 unsegmented entries: alpha, beta\./,
  )
})

test('CLI answers --help and --describe', () => {
  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/check\/actions-are-segmented\.mts \[--quiet\]/,
  )

  const descRes = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(descRes.status, 0)
  assert.match(descRes.stdout, /actions-are-segmented/)
})
