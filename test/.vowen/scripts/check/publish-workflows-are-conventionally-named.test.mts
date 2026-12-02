import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

interface MockState {
  collectTrackedFilesOverride?:
    | ((
        patterns: readonly string[],
        options?: Record<string, unknown>,
      ) => string[])
    | undefined
  fails: string[]
  groupDepth: number
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  warns: string[]
}

const STATE_SYMBOL = Symbol.for(
  'vowen.test.publishWorkflowsAreConventionallyNamed.state',
)
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-publish-workflows-'),
)

const state: MockState = {
  collectTrackedFilesOverride: undefined,
  fails: [],
  groupDepth: 0,
  logs: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
  warns: [],
}
globals[STATE_SYMBOL] = state

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.publishWorkflowsAreConventionallyNamed.state')
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.publishWorkflowsAreConventionallyNamed.state')
export function getScriptLogger() {
  return {
    log(m) { globalThis[sym].logs.push(String(m)) },
    warn(m) { globalThis[sym].warns.push(String(m)) },
    error(m) { globalThis[sym].fails.push(String(m)) },
    fail(m) { globalThis[sym].fails.push(String(m)) },
    group() { globalThis[sym].groupDepth += 1 },
    groupEnd() { globalThis[sym].groupDepth -= 1 },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.publishWorkflowsAreConventionallyNamed.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const trackedGlobsRealUrl = new URL(
  '../../../../.vowen/scripts/fs/tracked-globs.mts',
  import.meta.url,
).href

const trackedGlobsMockUrl = `data:text/javascript,${encodeURIComponent(`
import { collectTrackedFiles as realCollectTrackedFiles } from ${JSON.stringify(trackedGlobsRealUrl)}
const sym = Symbol.for('vowen.test.publishWorkflowsAreConventionallyNamed.state')
export async function collectTrackedFiles(patterns, options) {
  const override = globalThis[sym].collectTrackedFilesOverride
  if (override) {
    return override(patterns, options)
  }
  return realCollectTrackedFiles(patterns, options)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL ?? ''
    if (
      parent.endsWith(
        '/.vowen/scripts/check/publish-workflows-are-conventionally-named.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: isMainMockUrl }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: runMainMockUrl }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: trackedGlobsMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/publish-workflows-are-conventionally-named.mts')

const { classifyPublishWorkflow, extractsEnvironment, main, scanRepo } = mod

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

function setupEnv(t: test.TestContext, argv: string[] = []): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  const prevDebug = process.env['SOCKET_DEBUG']
  const hasDebug = Object.hasOwn(process.env, 'SOCKET_DEBUG')
  process.argv = [
    'node',
    'publish-workflows-are-conventionally-named.mts',
    ...argv,
  ]
  process.exitCode = undefined
  state.fails = []
  state.logs = []
  state.warns = []
  state.groupDepth = 0
  state.collectTrackedFilesOverride = undefined
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
    state.collectTrackedFilesOverride = undefined
    if (hasDebug) {
      process.env['SOCKET_DEBUG'] = prevDebug
    } else {
      delete process.env['SOCKET_DEBUG']
    }
  })
}

function writeWorkflow(root: string, rel: string, body: string): void {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, body, 'utf8')
}

test('extractsEnvironment handles inline, expression, object-form, and missing environments', () => {
  assert.equal(
    extractsEnvironment(
      'jobs:\n  pub:\n    environment: publish-npm\n',
      'publish-npm',
    ),
    true,
  )
  assert.equal(
    extractsEnvironment(
      "jobs:\n  pub:\n    environment: ${{ inputs.dry_run && 'dry' || 'publish-npm' }}\n",
      'publish-npm',
    ),
    true,
  )
  assert.equal(
    extractsEnvironment(
      'jobs:\n  pub:\n    environment:\n      name: cargo-publish\n      url: https://crates.io\n',
      'cargo-publish',
    ),
    true,
  )
  assert.equal(
    extractsEnvironment(
      'jobs:\n  prep:\n    environment: staging\n  pub:\n    environment:\n      name: cargo-publish\n',
      'cargo-publish',
    ),
    true,
  )
  assert.equal(
    extractsEnvironment(
      'jobs:\n  pub:\n    environment: release:github\n',
      'publish-npm',
    ),
    false,
  )
  assert.equal(
    extractsEnvironment(
      'jobs:\n  pub:\n    runs-on: ubuntu-latest\n',
      'publish-npm',
    ),
    false,
  )
})

test('classifyPublishWorkflow returns null for empty, non-publish, ambiguous, and dry-run-only workflows', () => {
  assert.equal(classifyPublishWorkflow('ci.yml', '   \n\t  '), null)
  assert.equal(
    classifyPublishWorkflow(
      'ci.yml',
      'name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm test\n',
    ),
    null,
  )
  // Ambiguous multi-target body (npm + cargo) -> null
  assert.equal(
    classifyPublishWorkflow(
      'publish-all.yml',
      'jobs:\n  pub:\n    steps:\n      - run: npm publish\n      - run: cargo publish\n',
    ),
    null,
  )
  // Every publish run line carries --dry-run -> null
  assert.equal(
    classifyPublishWorkflow(
      'dry-run.yml',
      'jobs:\n  check:\n    steps:\n      - run: pnpm publish --dry-run\n      - run: npm publish --dry-run --tag beta\n',
    ),
    null,
  )
})

test('classifyPublishWorkflow validates npm, cargo, and go publishers and reports drift issues', () => {
  // Valid npm workflow with variant and .yaml extension
  assert.deepEqual(
    classifyPublishWorkflow(
      '.github/workflows/publish-npm-cli-exe.yaml',
      [
        'permissions:',
        '  id-token: write',
        'jobs:',
        '  publish:',
        '    environment: publish-npm',
        '    steps:',
        '      - run: pnpm stage publish',
      ].join('\n'),
    ),
    {
      target: 'npm',
      expectedEnvironment: 'publish-npm',
      filenameOk: true,
      environmentOk: true,
      oidcOk: true,
      ok: true,
      issues: [],
    },
  )

  // Valid cargo workflow via run.mts
  assert.deepEqual(
    classifyPublishWorkflow(
      '.github/workflows/publish-cargo.yml',
      [
        'permissions:',
        '  id-token: write',
        'jobs:',
        '  publish:',
        '    environment:',
        '      name: cargo-publish',
        '    steps:',
        '      - run: node scripts/vowen/registry/cargo/publish/run.mts',
      ].join('\n'),
    ),
    {
      target: 'cargo',
      expectedEnvironment: 'cargo-publish',
      filenameOk: true,
      environmentOk: true,
      oidcOk: true,
      ok: true,
      issues: [],
    },
  )

  // Valid go workflow
  assert.deepEqual(
    classifyPublishWorkflow(
      '.github/workflows/publish-go.yml',
      [
        'permissions:',
        '  id-token: write',
        'jobs:',
        '  publish:',
        '    environment: go-publish',
        '    steps:',
        '      - run: node scripts/vowen/go-publish.mts',
      ].join('\n'),
    ),
    {
      target: 'go',
      expectedEnvironment: 'go-publish',
      filenameOk: true,
      environmentOk: true,
      oidcOk: true,
      ok: true,
      issues: [],
    },
  )

  // Non-conventional npm workflow missing environment and OIDC
  const drifting = classifyPublishWorkflow(
    '.github/workflows/provenance.yml',
    [
      'jobs:',
      '  publish:',
      '    steps:',
      '      - run: node scripts/vowen/npm/publish/run-cli.mts',
    ].join('\n'),
  )
  assert.deepEqual(drifting, {
    target: 'npm',
    expectedEnvironment: 'publish-npm',
    filenameOk: false,
    environmentOk: false,
    oidcOk: false,
    ok: false,
    issues: [
      'filename "provenance.yml" should match publish-npm[-<variant>].yml',
      'publish job should bind environment: publish-npm',
      'workflow should grant id-token: write (OIDC trusted publishing)',
    ],
  })
})

test('scanRepo scans real temp workflow tree and skips missing or unreadable entries', async t => {
  setupEnv(t)
  const fixtureRoot = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-scan-workflows-'),
  )
  t.after(() => {
    rmSync(fixtureRoot, { recursive: true, force: true })
  })

  writeWorkflow(
    fixtureRoot,
    '.github/workflows/publish-npm.yml',
    [
      'permissions:',
      '  id-token: write',
      'jobs:',
      '  publish:',
      '    environment: publish-npm',
      '    steps:',
      '      - run: pnpm stage publish',
    ].join('\n'),
  )
  writeWorkflow(
    fixtureRoot,
    '.github/workflows/ci.yml',
    'jobs:\n  test:\n    steps:\n      - run: pnpm test\n',
  )
  writeWorkflow(
    fixtureRoot,
    '.github/workflows/legacy-release.yaml',
    'jobs:\n  pub:\n    steps:\n      - run: cargo publish\n',
  )

  const realFindings = await scanRepo(fixtureRoot)
  assert.deepEqual(realFindings, [
    {
      file: '.github/workflows/legacy-release.yaml',
      target: 'cargo',
      issues: [
        'filename "legacy-release.yaml" should match cargo-publish[-<variant>].yml',
        'publish job should bind environment: cargo-publish',
        'workflow should grant id-token: write (OIDC trusted publishing)',
      ],
    },
  ])

  // Also cover !existsSync and readFileSync catch branches when tracked list includes missing/dir paths
  mkdirSync(path.join(fixtureRoot, '.github/workflows/unreadable-dir.yml'), {
    recursive: true,
  })
  state.collectTrackedFilesOverride = () => [
    '.github/workflows/does-not-exist.yml',
    '.github/workflows/unreadable-dir.yml',
    '.github/workflows/publish-npm.yml',
  ]
  const skippedFindings = await scanRepo(fixtureRoot)
  assert.deepEqual(skippedFindings, [])
})

test('main reports clean runs with/without --quiet and reports drift in report-only mode', async t => {
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // Clean run without --quiet (exercises debugNs call)
  setupEnv(t)
  writeWorkflow(
    tempRepoRoot,
    '.github/workflows/publish-npm.yml',
    [
      'permissions:',
      '  id-token: write',
      'jobs:',
      '  publish:',
      '    environment: publish-npm',
      '    steps:',
      '      - run: pnpm stage publish',
    ].join('\n'),
  )
  const cleanViaEntrypoint = await state.runMainCalls[0]!.fn()
  assert.equal(cleanViaEntrypoint, 0)
  assert.deepEqual(state.warns, [])

  // Clean run with --quiet
  setupEnv(t, ['--quiet'])
  assert.equal(await main(), 0)
  assert.deepEqual(state.warns, [])

  // Drifting workflow -> report-only warns and returns 0
  setupEnv(t)
  writeWorkflow(
    tempRepoRoot,
    '.github/workflows/bad-npm.yml',
    'jobs:\n  pub:\n    steps:\n      - run: npm publish\n',
  )
  assert.equal(await main(), 0)
  assert.equal(state.groupDepth, 0)
  assert.ok(
    state.warns.some(w =>
      w.includes(
        '1 publish workflow(s) drift from the publish-<target> convention (report-only):',
      ),
    ),
  )
  assert.ok(
    state.warns.some(w => w.includes('.github/workflows/bad-npm.yml  [npm]')),
  )
  assert.ok(
    state.logs.some(l =>
      l.includes('Fix: rename the workflow to publish-<target>[-variant].yml'),
    ),
  )
})
