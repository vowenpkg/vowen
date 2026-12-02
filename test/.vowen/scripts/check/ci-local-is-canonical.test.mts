import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

const CANONICAL_LOCAL_CI =
  'node .vowen/scripts/ci/local/run.mts run --all --quiet --github-token --pause-on-failure'

interface MockState {
  errors: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const STATE_SYMBOL = Symbol.for('vowen.test.ciLocalIsCanonical.state')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-ci-local-canonical-'),
)

const state: MockState = {
  errors: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[STATE_SYMBOL] = state

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciLocalIsCanonical.state')
export const REPO_ROOT = globalThis[sym].repoRoot
`)}`

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciLocalIsCanonical.state')
export function getScriptLogger() {
  return {
    error(m) { globalThis[sym].errors.push(String(m)) },
  }
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
export function isMainModule() { return true }
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciLocalIsCanonical.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/ci-local-is-canonical.mts',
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
    }
    return nextResolve(specifier, context)
  },
})

const { ciLocalScript, main, templateDockerfilePath } =
  await import('../../../../.vowen/scripts/check/ci-local-is-canonical.mts')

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

function resetTempRepoRoot(): void {
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
}

test('ciLocalScript reads scripts["ci:local"] or returns undefined when missing', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-local-pkg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(ciLocalScript(dir), undefined)

  writeRepoFile(dir, 'package.json', JSON.stringify({ name: 'demo' }))
  assert.equal(ciLocalScript(dir), undefined)

  writeRepoFile(
    dir,
    'package.json',
    JSON.stringify({ scripts: { test: 'node --test' } }),
  )
  assert.equal(ciLocalScript(dir), undefined)

  writeRepoFile(
    dir,
    'package.json',
    JSON.stringify({ scripts: { 'ci:local': CANONICAL_LOCAL_CI } }),
  )
  assert.equal(ciLocalScript(dir), CANONICAL_LOCAL_CI)
})

test('templateDockerfilePath locates template/base/universal/.github/local-ci.Dockerfile when present', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-local-dockerfile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(templateDockerfilePath(dir), undefined)

  const expectedPath = path.join(
    dir,
    'template',
    'base',
    'universal',
    '.github',
    'local-ci.Dockerfile',
  )
  writeRepoFile(
    dir,
    'template/base/universal/.github/local-ci.Dockerfile',
    'FROM node:24\n',
  )
  assert.equal(templateDockerfilePath(dir), expectedPath)
})

test('main passes when ci:local and Dockerfile are absent or canonical, and fails on drift', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]?.meta.json, 'result')

  // Absent package.json + absent Dockerfiles -> pass via runMain entrypoint
  resetTempRepoRoot()
  state.errors = []
  process.exitCode = undefined
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.errors, [])

  // Canonical ci:local + identical Dockerfile -> pass
  writeRepoFile(
    tempRepoRoot,
    'package.json',
    JSON.stringify({ scripts: { 'ci:local': CANONICAL_LOCAL_CI } }),
  )
  writeRepoFile(
    tempRepoRoot,
    '.github/local-ci.Dockerfile',
    'FROM node:24-alpine\n',
  )
  writeRepoFile(
    tempRepoRoot,
    'template/base/universal/.github/local-ci.Dockerfile',
    'FROM node:24-alpine\n',
  )
  state.errors = []
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.errors, [])

  // Drifted ci:local + drifted Dockerfile -> fail with 2 findings
  writeRepoFile(
    tempRepoRoot,
    'package.json',
    JSON.stringify({ scripts: { 'ci:local': 'pnpm test' } }),
  )
  writeRepoFile(
    tempRepoRoot,
    '.github/local-ci.Dockerfile',
    'FROM node:22-alpine\n',
  )
  state.errors = []
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.errors.length, 3)
  assert.equal(state.errors[0], 'ci-local-is-canonical: 2 finding(s):')
  assert.match(state.errors[1]!, /scripts\.ci:local must be the canonical/)
  assert.match(state.errors[2]!, /\.github\/local-ci\.Dockerfile drifted/)
})
