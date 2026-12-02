import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

interface MockState {
  errors: string[]
  infos: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const STATE_SYMBOL = Symbol.for('vowen.test.checksAreWired.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-checks-are-wired-'),
)

const state: MockState = {
  errors: [],
  infos: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[STATE_SYMBOL] = state

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.checksAreWired.state')
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.checksAreWired.state')
export function getScriptLogger() {
  return {
    info(m) { globalThis[sym].infos.push(String(m)) },
    error(m) { globalThis[sym].errors.push(String(m)) },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.checksAreWired.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/check/checks-are-wired.mts')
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
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/checks-are-wired.mts')

const {
  OFF_RUNNER_CHECKS,
  RUNNER_RELATIVE_PATHS,
  checkDir,
  checkScripts,
  checksAreWired,
  inertChecks,
  main,
  runnerText,
} = mod

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
})

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): void {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function seedAllRunners(
  repoRoot: string,
  overrides: Readonly<Record<string, string>> = {},
): void {
  for (const rel of RUNNER_RELATIVE_PATHS) {
    writeRepoFile(repoRoot, rel, overrides[rel] ?? `// ${rel}\n`)
  }
}

function resetTempRepoRoot(): void {
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
}

test('checkDir resolves default REPO_ROOT and explicit repoRoot', () => {
  assert.equal(checkDir(), path.join(tempRepoRoot, 'scripts', 'vowen', 'check'))
  const customRoot = path.join(os.tmpdir(), 'custom-root')
  assert.equal(
    checkDir({ repoRoot: customRoot }),
    path.join(customRoot, 'scripts', 'vowen', 'check'),
  )
})

test('checkScripts returns empty array when check directory is absent and sorted .mts files otherwise', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-check-scripts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(checkScripts({ repoRoot: dir }), [])

  writeRepoFile(dir, 'scripts/vowen/check/zeta.mts', '// zeta\n')
  writeRepoFile(dir, 'scripts/vowen/check/alpha.mts', '// alpha\n')
  writeRepoFile(dir, 'scripts/vowen/check/README.md', '# readme\n')
  assert.deepEqual(checkScripts({ repoRoot: dir }), ['alpha.mts', 'zeta.mts'])
})

test('runnerText throws when any runner file is missing and concatenates runners plus checks when present', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-runner-text-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeRepoFile(dir, 'package.json', '{"scripts":{}}')
  assert.throws(
    () => runnerText({ repoRoot: dir }),
    /checks-are-wired: runner file\(s\) missing:.*Update RUNNER_RELATIVE_PATHS/,
  )

  seedAllRunners(dir, { 'package.json': 'RUNNER_PKG_TOKEN' })
  writeRepoFile(dir, 'scripts/vowen/check/one.mts', 'CHECK_ONE_TOKEN')
  const combined = runnerText({ repoRoot: dir })
  assert.ok(combined.includes('RUNNER_PKG_TOKEN'))
  assert.ok(combined.includes('CHECK_ONE_TOKEN'))
})

test('inertChecks ignores OFF_RUNNER_CHECKS, ignores self-mentions, and detects unwired checks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-inert-checks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const offRunnerName = Object.keys(OFF_RUNNER_CHECKS)[0]!
  seedAllRunners(dir, {
    'package.json': 'wired-by-runner.mts',
  })
  writeRepoFile(
    dir,
    `scripts/vowen/check/${offRunnerName}`,
    `// ${offRunnerName}\n`,
  )
  writeRepoFile(
    dir,
    'scripts/vowen/check/wired-by-runner.mts',
    '// wired-by-runner.mts invokes wired-by-check.mts\n',
  )
  writeRepoFile(
    dir,
    'scripts/vowen/check/wired-by-check.mts',
    '// wired-by-check.mts\n',
  )
  writeRepoFile(
    dir,
    'scripts/vowen/check/inert-self-mention.mts',
    '// @file inert-self-mention.mts\nexport const name = "inert-self-mention.mts"\n',
  )

  assert.deepEqual(inertChecks({ repoRoot: dir }), ['inert-self-mention.mts'])
})

test('checksAreWired handles empty check dir, inert checks, and all-wired checks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-wired-result-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const emptyResult = checksAreWired({ repoRoot: dir })
  assert.equal(emptyResult.passed, true)
  assert.equal(emptyResult.results[0]?.name, 'check directory is present')
  assert.match(emptyResult.results[0]?.message ?? '', /nothing to wire/)

  seedAllRunners(dir, { 'package.json': 'wired.mts' })
  writeRepoFile(dir, 'scripts/vowen/check/wired.mts', '// wired.mts\n')
  writeRepoFile(dir, 'scripts/vowen/check/unwired.mts', '// unwired.mts\n')

  const failResult = checksAreWired({ repoRoot: dir })
  assert.equal(failResult.passed, false)
  assert.match(
    failResult.results[0]?.message ?? '',
    /1 check\(s\) that no runner invokes: unwired\.mts/,
  )

  writeRepoFile(dir, 'package.json', 'wired.mts\nunwired.mts\n')
  const passResult = checksAreWired({ repoRoot: dir })
  assert.equal(passResult.passed, true)
  assert.match(
    passResult.results[0]?.message ?? '',
    /2 checks, all reachable from a runner/,
  )
})

test('main uses default REPO_ROOT, handles --quiet and noisy modes, and wires runMain entrypoint', async t => {
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  resetTempRepoRoot()
  seedAllRunners(tempRepoRoot, { 'package.json': 'alpha.mts' })
  writeRepoFile(tempRepoRoot, 'scripts/vowen/check/alpha.mts', '// alpha.mts\n')

  // Passing without --quiet (invoked via captured runMain entrypoint)
  state.infos = []
  state.errors = []
  process.argv = ['node', 'checks-are-wired.mts']
  assert.equal(await state.runMainCalls[0]!.fn(), 0)
  assert.equal(state.infos.length, 1)
  assert.match(state.infos[0]!, /✓ 1 checks, all reachable from a runner/)
  assert.deepEqual(state.errors, [])

  // Passing with --quiet
  state.infos = []
  state.errors = []
  process.argv = ['node', 'checks-are-wired.mts', '--quiet']
  assert.equal(await main(), 0)
  assert.deepEqual(state.infos, [])
  assert.deepEqual(state.errors, [])

  // Failing without --quiet
  writeRepoFile(tempRepoRoot, 'scripts/vowen/check/beta.mts', '// beta.mts\n')
  state.infos = []
  state.errors = []
  process.argv = ['node', 'checks-are-wired.mts']
  assert.equal(await main(), 1)
  assert.equal(state.infos.length, 1)
  assert.match(
    state.infos[0]!,
    /✗ 1 check\(s\) that no runner invokes: beta\.mts/,
  )
  assert.deepEqual(state.errors, [])

  // Failing with --quiet
  state.infos = []
  state.errors = []
  process.argv = ['node', 'checks-are-wired.mts', '--quiet']
  assert.equal(await main(), 1)
  assert.deepEqual(state.infos, [])
  assert.deepEqual(state.errors, ['checks-are-wired: inert checks found'])
})
