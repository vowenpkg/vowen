import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CargoPackage } from '../../../../../.vowen/scripts/registry/cargo/shared.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import type { NightlyReleaseDecision } from '../../../../../.vowen/scripts/release/nightly/decision.mts'
import type {
  NightlyPlanDeps,
  NightlyPlanInput,
} from '../../../../../.vowen/scripts/release/nightly/plan.mts'

interface NightlyCliMockState {
  args: string[]
  cargoPackagesImpl: (cwd: string) => Promise<CargoPackage[]>
  logs: Array<{
    level: 'error' | 'fail' | 'info' | 'log' | 'warn'
    message: string
  }>
  npmLayoutImpl: (root: string) => Partial<NpmWorkspaceLayout>
  planCalls: Array<{ deps: NightlyPlanDeps; input: NightlyPlanInput }>
  planImpl: (
    input: NightlyPlanInput,
    deps: NightlyPlanDeps,
  ) => Promise<NightlyReleaseDecision>
  repoRoot: string
}

const tempBase = mkdtempSync(path.join(os.tmpdir(), 'nightly-cli-test-'))

const MOCK_KEY = Symbol.for('vowen.test.nightlyCliMocks')
const mockState: NightlyCliMockState = {
  args: [],
  cargoPackagesImpl: async () => [],
  logs: [],
  npmLayoutImpl: () => ({
    kind: 'single',
    subject: { name: 'demo-pkg', private: false, redirected: false },
    versionSource: {
      name: 'demo-pkg',
      relManifestPath: 'package.json',
      version: '1.2.3',
    },
  }),
  planCalls: [],
  planImpl: async () => ({ reason: 'no changes' }),
  repoRoot: tempBase,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CLI_PATH = path.join(SCRIPTS_DIR, 'release/nightly/cli.mts')
const CLI_URL = pathToFileURL(CLI_PATH).href
const PLAN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'release/nightly/plan.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:nightly-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nightlyCliMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:nightly-cli-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nightlyCliMocks')]
          const logger = {
            info(message) { state.logs.push({ level: 'info', message }) },
            log(message) { state.logs.push({ level: 'log', message }) },
            warn(message) { state.logs.push({ level: 'warn', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
            fail(message) { state.logs.push({ level: 'fail', message }) },
          }
          export function getScriptArgs() {
            return [...state.args]
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:nightly-cli-cargo-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nightlyCliMocks')]
          export async function readPublishableCargoPackages(cwd) {
            return state.cargoPackagesImpl(cwd)
          }
        `,
      }
    }
    if (url === 'mock:nightly-cli-npm-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.nightlyCliMocks')]
          export function resolveNpmWorkspaceLayout(root) {
            return state.npmLayoutImpl(root)
          }
        `,
      }
    }
    if (url === 'mock:nightly-cli-plan') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { nightlyTargetFromManifest } from '${PLAN_URL}'
          const state = globalThis[Symbol.for('vowen.test.nightlyCliMocks')]
          export const NIGHTLY_PLAN_DEPS = {
            currentTree: async () => 'a'.repeat(40),
            previousVersion: async () => ({ reachable: true }),
            publishedTree: async () => 'b'.repeat(40),
          }
          export async function planNightlyRelease(input, deps) {
            state.planCalls.push({ input, deps })
            return state.planImpl(input, deps)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CLI_URL) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:nightly-cli-paths' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:nightly-cli-script-output' }
      }
      if (specifier === '../../registry/cargo/shared.mts') {
        return { shortCircuit: true, url: 'mock:nightly-cli-cargo-shared' }
      }
      if (specifier === '../../registry/npm/workspace.mts') {
        return { shortCircuit: true, url: 'mock:nightly-cli-npm-workspace' }
      }
      if (specifier === './plan.mts') {
        return { shortCircuit: true, url: 'mock:nightly-cli-plan' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, nightlySubject } =
  await import('../../../../../.vowen/scripts/release/nightly/cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempBase, { force: true, recursive: true })
})

function resetMocks(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tempBase, 'case-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  mockState.args = []
  mockState.logs.length = 0
  mockState.planCalls.length = 0
  mockState.repoRoot = dir
  mockState.cargoPackagesImpl = async () => [
    {
      manifestPath: path.join(dir, 'Cargo.toml'),
      name: 'demo-crate',
      version: '0.4.0',
    },
  ]
  mockState.npmLayoutImpl = () => ({
    kind: 'single',
    subject: { name: 'demo-pkg', private: false, redirected: false },
    versionSource: {
      name: 'demo-pkg',
      relManifestPath: 'package.json',
      version: '1.2.3',
    },
  })
  mockState.planImpl = async () => ({
    reason: 'Current tree matches the previous published nightly.',
  })
  return dir
}

test('nightlySubject resolves single npm package and rejects invalid layouts', async t => {
  resetMocks(t)

  assert.deepEqual(await nightlySubject('npm'), {
    name: 'demo-pkg',
    version: '1.2.3',
  })

  mockState.npmLayoutImpl = () => ({ kind: 'multi' })
  await assert.rejects(
    () => nightlySubject('npm'),
    /Npm nightly requires one canonical package bump/,
  )

  mockState.npmLayoutImpl = () => ({
    kind: 'single',
    subject: { name: '', private: false, redirected: false },
  })
  await assert.rejects(
    () => nightlySubject('npm'),
    /Npm nightly requires one canonical package bump/,
  )

  mockState.npmLayoutImpl = () => ({
    kind: 'single',
    subject: { name: 'demo', private: true, redirected: false },
  })
  await assert.rejects(
    () => nightlySubject('npm'),
    /Npm nightly requires one canonical package bump/,
  )

  mockState.npmLayoutImpl = () => ({
    kind: 'single',
    subject: { name: 'demo', private: false, redirected: true },
  })
  await assert.rejects(
    () => nightlySubject('npm'),
    /Npm nightly requires one canonical package bump/,
  )

  mockState.npmLayoutImpl = () => ({
    kind: 'single',
    subject: { name: 'demo-pkg', private: false, redirected: false },
    versionSource: {
      name: 'demo-pkg',
      relManifestPath: 'package.json',
      version: '1.2.3',
    },
  })
  mkdirSync(path.join(tempBase, 'scripts/repo'), { recursive: true })
  const bumpPath = path.join(tempBase, 'scripts/repo/bump.mts')
  writeFileSync(bumpPath, '// bump\n')
  t.after(() =>
    rmSync(path.join(tempBase, 'scripts'), { force: true, recursive: true }),
  )
  await assert.rejects(
    () => nightlySubject('npm'),
    /Npm nightly requires one canonical package bump/,
  )
  rmSync(path.join(tempBase, 'scripts'), { force: true, recursive: true })
})

test('nightlySubject resolves single cargo crate and rejects zero or multiple crates', async t => {
  resetMocks(t)

  assert.deepEqual(await nightlySubject('cargo'), {
    name: 'demo-crate',
    version: '0.4.0',
  })

  mockState.cargoPackagesImpl = async () => []
  await assert.rejects(
    () => nightlySubject('cargo'),
    /Cargo nightly requires one publishable crate.*Saw 0; wanted 1/,
  )

  mockState.cargoPackagesImpl = async () => [
    { manifestPath: 'a/Cargo.toml', name: 'a', version: '0.1.0' },
    { manifestPath: 'b/Cargo.toml', name: 'b', version: '0.1.0' },
  ]
  await assert.rejects(
    () => nightlySubject('cargo'),
    /Cargo nightly requires one publishable crate.*Saw 2; wanted 1/,
  )
})

test('main validates --ecosystem and plans npm/cargo nightlies with GITHUB_OUTPUT', async t => {
  const dir = resetMocks(t)
  const prevGithubOutput = process.env['GITHUB_OUTPUT']
  t.after(() => {
    if (prevGithubOutput === undefined) {
      delete process.env['GITHUB_OUTPUT']
    } else {
      process.env['GITHUB_OUTPUT'] = prevGithubOutput
    }
  })

  mockState.args = []
  await assert.rejects(() => main(), /Invalid nightly ecosystem.*Saw none/)

  mockState.args = ['--ecosystem', 'pypi']
  await assert.rejects(() => main(), /Invalid nightly ecosystem.*Saw pypi/)

  // npm with ready nightly version + GITHUB_OUTPUT file
  const ghOutputPath = path.join(dir, 'github-output.txt')
  process.env['GITHUB_OUTPUT'] = ghOutputPath
  mockState.args = ['--ecosystem', 'npm']
  mockState.planImpl = async input => ({
    reason: 'Current tree changed since the previous published nightly.',
    version: `${input.targetVersion}-nightly.${input.date}.1`,
  })

  const npmResult = await main()
  assert.equal(npmResult.exitCode, 0)
  assert.equal(npmResult.data?.['ecosystem'], 'npm')
  assert.equal(npmResult.data?.['name'], 'demo-pkg')
  assert.equal(npmResult.data?.['skip'], false)
  assert.match(
    String(npmResult.data?.['version']),
    /^1\.3\.0-nightly\.\d{8}\.1$/,
  )
  assert.equal(mockState.planCalls[0]?.input.targetVersion, '1.3.0')
  const ghOut = readFileSync(ghOutputPath, 'utf8')
  assert.match(ghOut, /^skip=false\nversion=1\.3\.0-nightly\.\d{8}\.1\n$/u)
  assert.match(mockState.logs[0]?.message ?? '', /^Nightly 1\.3\.0-nightly\./)

  // cargo with explicit --target, skipped nightly, and GITHUB_OUTPUT unset
  mockState.logs.length = 0
  mockState.planCalls.length = 0
  delete process.env['GITHUB_OUTPUT']
  mockState.args = ['--ecosystem', 'cargo', '--target', '2.0.0']
  mockState.planImpl = async () => ({
    reason: 'Current tree matches the previous published nightly.',
  })

  const cargoResult = await main()
  assert.deepEqual(cargoResult, {
    data: {
      ecosystem: 'cargo',
      name: 'demo-crate',
      reason: 'Current tree matches the previous published nightly.',
      skip: true,
      version: undefined,
    },
    exitCode: 0,
  })
  assert.equal(mockState.planCalls[0]?.input.targetVersion, '2.0.0')
  assert.equal(
    mockState.logs[0]?.message,
    'Current tree matches the previous published nightly.',
  )

  // skipped nightly with GITHUB_OUTPUT set writes skip=true and empty version
  const skipOutPath = path.join(dir, 'github-output-skip.txt')
  process.env['GITHUB_OUTPUT'] = skipOutPath
  await main()
  assert.equal(readFileSync(skipOutPath, 'utf8'), 'skip=true\nversion=\n')
})

test('cli.mts entrypoint handles --describe --json, --help, and runMain execution', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nightly-cli-entry-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'cli.mts')
  assert.match(manifest.description, /npm or Cargo nightly/)

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run release:nightly:plan/)

  const pathsMock = path.join(dir, 'paths.mjs')
  const workspaceMock = path.join(dir, 'workspace.mjs')
  const planMock = path.join(dir, 'plan.mjs')
  const preloadPath = path.join(dir, 'preload.mjs')

  writeFileSync(pathsMock, `export const REPO_ROOT = ${JSON.stringify(dir)}\n`)
  writeFileSync(
    workspaceMock,
    `export function resolveNpmWorkspaceLayout() {
  return {
    kind: 'single',
    subject: { name: 'entry-pkg', private: false, redirected: false },
    versionSource: { name: 'entry-pkg', relManifestPath: 'package.json', version: '0.1.0' },
  }
}
`,
  )
  writeFileSync(
    planMock,
    `export const NIGHTLY_PLAN_DEPS = {}
export function nightlyTargetFromManifest() { return '0.2.0' }
export async function planNightlyRelease() {
  return { reason: 'Up to date.' }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const cliUrl = ${JSON.stringify(CLI_URL)}
const mocks = {
  '../../paths.mts': ${JSON.stringify(pathToFileURL(pathsMock).href)},
  '../../registry/npm/workspace.mts': ${JSON.stringify(pathToFileURL(workspaceMock).href)},
  './plan.mts': ${JSON.stringify(pathToFileURL(planMock).href)},
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === cliUrl && mocks[specifier]) {
      return { shortCircuit: true, url: mocks[specifier] }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const outFile = path.join(dir, 'gh-out.txt')
  const run = spawnSync(
    process.execPath,
    ['--import', preloadPath, CLI_PATH, '--ecosystem', 'npm', '--json'],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: outFile },
    },
  )
  assert.equal(run.status, 0, run.stderr)
  const parsed = JSON.parse(run.stdout) as {
    data: {
      ecosystem: string
      name: string
      skip: boolean
    }
    exitCode: number
    ok: boolean
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.exitCode, 0)
  assert.equal(parsed.data.ecosystem, 'npm')
  assert.equal(parsed.data.name, 'entry-pkg')
  assert.equal(parsed.data.skip, true)
  assert.equal(readFileSync(outFile, 'utf8'), 'skip=true\nversion=\n')
})
