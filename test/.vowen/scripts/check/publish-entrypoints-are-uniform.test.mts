import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface UniformMockState {
  errorMessages: string[]
  infoMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<{ data: unknown; exitCode: number }>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot?: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.publish-entrypoints-are-uniform.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/publish-entrypoints-are-uniform.mts'),
).href

const initialRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-publish-uniform-init-'),
)
const mockState: UniformMockState = {
  errorMessages: [],
  infoMessages: [],
  repoRoot: initialRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:publish-uniform-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.publish-entrypoints-are-uniform.test.mocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
            state.repoRoot = dir
          }
        `,
      }
    }
    if (url === 'mock:publish-uniform-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.publish-entrypoints-are-uniform.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              info: msg => state.infoMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:publish-uniform-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:publish-uniform-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.publish-entrypoints-are-uniform.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:publish-uniform-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:publish-uniform-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:publish-uniform-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:publish-uniform-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  PUBLISH_ENTRY_PATHS,
  REQUIRED_FLAGS,
  UNIFORMITY_BACKLOG,
  isSanctionedPublishName,
  main,
  missingFlags,
  publishEntrypointsAreUniform,
  uniformityFindings,
} =
  await import('../../../../.vowen/scripts/check/publish-entrypoints-are-uniform.mts')

const VALID_ENTRY_SOURCE = `
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

const SCRIPT_META = {
  describe: 'test publish script',
  help: 'Usage: test',
  json: 'result',
}

export function main() {
  return 0
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
`

const VALID_LOCAL_ARGV_SOURCE = `
import process from 'node:process'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'

const SCRIPT_META = {
  describe: 'test local publish script',
  help: 'Usage: test',
  json: 'result',
}

export function main() {
  const local = process.argv.includes('--local')
  return local ? 0 : 0
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
`

function writeRepoFile(repoRoot: string, rel: string, source: string): void {
  const abs = path.join(repoRoot, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, source, 'utf8')
}

function seedBaselineRepo(repoRoot: string): void {
  writeRepoFile(repoRoot, '.vowen/scripts/brew-publish.mts', VALID_ENTRY_SOURCE)
  writeRepoFile(repoRoot, 'scripts/repo/github-release.mts', VALID_ENTRY_SOURCE)
  writeRepoFile(
    repoRoot,
    'scripts/repo/publish-prebake.mts',
    VALID_ENTRY_SOURCE,
  )
  writeRepoFile(
    repoRoot,
    'scripts/repo/publish/vowen-pack.mts',
    VALID_ENTRY_SOURCE,
  )
  writeRepoFile(repoRoot, 'scripts/repo/publish/perry.mts', VALID_ENTRY_SOURCE)
}

const savedArgv = [...process.argv]

afterEach(() => {
  mockState.errorMessages.length = 0
  mockState.infoMessages.length = 0
  mockState.setRepoRoot?.(initialRepo)
  process.argv = [...savedArgv]
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initialRepo, { recursive: true, force: true })
})

describe('publish-entrypoints-are-uniform', () => {
  it('exports inventory, required flags, and shrink-only backlog constants', () => {
    assert.ok(PUBLISH_ENTRY_PATHS.includes('.vowen/scripts/brew-publish.mts'))
    assert.deepEqual(REQUIRED_FLAGS, ['--describe', '--json', '--local'])
    assert.ok(
      Array.isArray(UNIFORMITY_BACKLOG['.vowen/scripts/brew-publish.mts']),
    )
  })

  it('isSanctionedPublishName validates naming shapes and rejects protocol suffixes', () => {
    assert.equal(
      isSanctionedPublishName('.vowen/scripts/brew-publish.mts'),
      true,
    )
    assert.equal(
      isSanctionedPublishName('scripts/repo/publish-prebake.mts'),
      true,
    )
    assert.equal(
      isSanctionedPublishName('scripts/repo/publish/vowen-pack.mts'),
      true,
    )
    assert.equal(
      isSanctionedPublishName('scripts\\repo\\publish\\vowen-pack.mts'),
      true,
    )
    assert.equal(
      isSanctionedPublishName('scripts/vowen/npm/publish/run.mts'),
      true,
    )

    assert.equal(
      isSanctionedPublishName('scripts/repo/publish-foo-oci.mts'),
      false,
    )
    assert.equal(
      isSanctionedPublishName('scripts/repo/foo-publish-http.mts'),
      false,
    )
    assert.equal(
      isSanctionedPublishName('scripts/repo/foo-publish-https.mts'),
      false,
    )
    assert.equal(
      isSanctionedPublishName('scripts/repo/foo-publish-api.mts'),
      false,
    )
    assert.equal(
      isSanctionedPublishName('scripts/repo/github-release.mts'),
      false,
    )
  })

  it('missingFlags checks file presence, --describe, --json, and --local handling', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-missing-flags-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(missingFlags(dir, '.vowen/scripts/brew-publish.mts'), [])

    writeRepoFile(
      dir,
      '.vowen/scripts/brew-publish.mts',
      'export const x = 1\n',
    )
    assert.deepEqual(missingFlags(dir, '.vowen/scripts/brew-publish.mts'), [
      '--describe',
      '--json',
      '--local',
    ])

    writeRepoFile(dir, '.vowen/scripts/npm/publish/run.mts', VALID_ENTRY_SOURCE)
    assert.deepEqual(
      missingFlags(dir, '.vowen/scripts/npm/publish/run.mts'),
      [],
    )

    writeRepoFile(
      dir,
      '.vowen/scripts/brew-publish.mts',
      VALID_LOCAL_ARGV_SOURCE,
    )
    assert.deepEqual(missingFlags(dir, '.vowen/scripts/brew-publish.mts'), [])

    const parseArgsLocalSource = `
      import { parseArgs } from 'node:util'
      import { isMainModule } from '../process/is-main-module.mts'
      import { runMain } from '../process/main/run.mts'
      const SCRIPT_META = { describe: 'x', help: 'x', json: 'result' }
      function otherCall(arg) { return arg }
      export function main() {
        otherCall({ options: { local: { type: 'boolean' } } })
        parseArgs({ options: { 'local': { 'type': 'boolean' } } })
      }
      if (isMainModule(import.meta.url)) {
        runMain(() => main(), SCRIPT_META)
      }
    `
    writeRepoFile(dir, 'scripts/repo/publish-prebake.mts', parseArgsLocalSource)
    assert.deepEqual(missingFlags(dir, 'scripts/repo/publish-prebake.mts'), [])

    const nonBoolParseArgsSource = `
      import { parseArgs } from 'node:util'
      import { isMainModule } from '../process/is-main-module.mts'
      import { runMain } from '../process/main/run.mts'
      const SCRIPT_META = { describe: 'x', help: 'x', json: 'result' }
      export function main() {
        parseArgs({ options: { local: { type: 'string' } } })
      }
      if (isMainModule(import.meta.url)) {
        runMain(() => main(), SCRIPT_META)
      }
    `
    writeRepoFile(
      dir,
      'scripts/repo/publish-prebake.mts',
      nonBoolParseArgsSource,
    )
    assert.deepEqual(missingFlags(dir, 'scripts/repo/publish-prebake.mts'), [
      '--local',
    ])
  })

  it('uniformityFindings and publishEntrypointsAreUniform handle clean, unlisted drift, and fixed backlog entries', t => {
    const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-uniform-empty-'))
    t.after(() => rmSync(emptyDir, { recursive: true, force: true }))
    assert.deepEqual(uniformityFindings({ repoRoot: emptyDir }), {
      fixed: [],
      unlisted: [],
    })

    const baselineDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-uniform-base-'),
    )
    t.after(() => rmSync(baselineDir, { recursive: true, force: true }))
    seedBaselineRepo(baselineDir)

    assert.deepEqual(uniformityFindings({ repoRoot: baselineDir }), {
      fixed: [],
      unlisted: [],
    })
    const baselineResult = publishEntrypointsAreUniform({
      repoRoot: baselineDir,
    })
    assert.equal(baselineResult.passed, true)
    assert.equal(baselineResult.results.length, 1)
    assert.equal(baselineResult.results[0]!.name, 'publish entries are uniform')

    writeRepoFile(
      baselineDir,
      'scripts/repo/publish/vowen-pack.mts',
      'export const broken = true\n',
    )
    writeRepoFile(
      baselineDir,
      '.vowen/scripts/brew-publish.mts',
      VALID_LOCAL_ARGV_SOURCE,
    )

    const driftFindings = uniformityFindings({ repoRoot: baselineDir })
    assert.deepEqual(driftFindings.fixed, [
      '.vowen/scripts/brew-publish.mts (--local)',
    ])
    assert.deepEqual(driftFindings.unlisted, [
      'scripts/repo/publish/vowen-pack.mts (--describe)',
      'scripts/repo/publish/vowen-pack.mts (--json)',
    ])

    const driftResult = publishEntrypointsAreUniform({ repoRoot: baselineDir })
    assert.equal(driftResult.passed, false)
    assert.equal(driftResult.results.length, 2)
    assert.equal(driftResult.results[0]!.name, 'no new publish-surface drift')
    assert.equal(
      driftResult.results[1]!.name,
      'the backlog holds no stale entries',
    )
  })

  it('main and runMain entrypoint cover normal and --quiet modes for passing and failing repos', async t => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)

    const cleanDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-uniform-main-clean-'),
    )
    t.after(() => rmSync(cleanDir, { recursive: true, force: true }))
    seedBaselineRepo(cleanDir)

    mockState.setRepoRoot?.(cleanDir)
    process.argv = ['node', 'publish-entrypoints-are-uniform.mts']
    const passRes = await entry.fn()
    assert.equal(passRes.exitCode, 0)
    assert.equal(mockState.infoMessages.length, 1)
    assert.match(mockState.infoMessages[0]!, /✓/)

    mockState.infoMessages.length = 0
    process.argv = ['node', 'publish-entrypoints-are-uniform.mts', '--quiet']
    const passQuiet = await main()
    assert.equal(passQuiet.exitCode, 0)
    assert.equal(mockState.infoMessages.length, 0)
    assert.equal(mockState.errorMessages.length, 0)

    writeRepoFile(
      cleanDir,
      'scripts/repo/publish/vowen-pack.mts',
      'export const broken = true\n',
    )
    process.argv = ['node', 'publish-entrypoints-are-uniform.mts']
    const failLoud = await main()
    assert.equal(failLoud.exitCode, 1)
    assert.equal(mockState.infoMessages.length, 1)
    assert.match(mockState.infoMessages[0]!, /✗/)
    assert.equal(mockState.errorMessages.length, 0)

    mockState.infoMessages.length = 0
    process.argv = ['node', 'publish-entrypoints-are-uniform.mts', '--quiet']
    const failQuiet = await main()
    assert.equal(failQuiet.exitCode, 1)
    assert.equal(mockState.infoMessages.length, 0)
    assert.deepEqual(mockState.errorMessages, [
      'publish-entrypoints-are-uniform: publish surface drifted',
    ])
  })
})
