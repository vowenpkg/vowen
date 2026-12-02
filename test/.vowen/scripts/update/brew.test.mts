import assert from 'node:assert/strict'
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

interface LogCall {
  readonly level:
    | 'error'
    | 'group'
    | 'groupEnd'
    | 'info'
    | 'substep'
    | 'success'
    | 'warn'
  readonly message?: string | undefined
}

interface BrewMockState {
  fetchGitHubCalls: string[]
  fetchGitHubHandler: (url: string) => Promise<unknown>
  logs: LogCall[]
  runMainCalls: Array<{
    fn: () => Promise<unknown> | unknown
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  setBrewSoakExcludes: (
    excludes: ReadonlyArray<{ name: string; reason: string }>,
  ) => void
  setRepoRoot: (value: string) => void
  setTemplateBaseDir: (value: string) => void
  tapPinsPath: string
}

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const BREW_PARSE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'update/brew-parse.mts'),
).href
const SOAK_EXCLUDES_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'constants/soak-excludes.mts'),
).href

const MOCK_KEY = Symbol.for('vowen.test.brewUpdateMocks')
const mockState: BrewMockState = {
  fetchGitHubCalls: [],
  fetchGitHubHandler: async () => [],
  logs: [],
  runMainCalls: [],
  scriptArgs: [],
  setBrewSoakExcludes: () => {},
  setRepoRoot: () => {},
  setTemplateBaseDir: () => {},
  tapPinsPath: '',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:brew-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewUpdateMocks')]
          const logger = {
            info(message) { state.logs.push({ level: 'info', message }) },
            warn(message) { state.logs.push({ level: 'warn', message }) },
            error(message) { state.logs.push({ level: 'error', message }) },
            success(message) { state.logs.push({ level: 'success', message }) },
            substep(message) { state.logs.push({ level: 'substep', message }) },
            group() { state.logs.push({ level: 'group' }) },
            groupEnd() { state.logs.push({ level: 'groupEnd' }) },
          }
          export function getScriptArgs() {
            return [...state.scriptArgs]
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:brew-github-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewUpdateMocks')]
          export async function fetchGitHub(url) {
            state.fetchGitHubCalls.push(url)
            return await state.fetchGitHubHandler(url)
          }
        `,
      }
    }
    if (url === 'mock:brew-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewUpdateMocks')]
          export let REPO_ROOT = ''
          export let TEMPLATE_BASE_DIR = ''
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
          state.setTemplateBaseDir = value => {
            TEMPLATE_BASE_DIR = value
          }
        `,
      }
    }
    if (url === 'mock:brew-soak-excludes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { isSoakExcluded } from ${JSON.stringify(SOAK_EXCLUDES_URL)}
          const state = globalThis[Symbol.for('vowen.test.brewUpdateMocks')]
          export let BREW_SOAK_EXCLUDES = []
          state.setBrewSoakExcludes = excludes => {
            BREW_SOAK_EXCLUDES = excludes
          }
        `,
      }
    }
    if (url === 'mock:brew-parse-wrapper') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(BREW_PARSE_URL)}
          const state = globalThis[Symbol.for('vowen.test.brewUpdateMocks')]
          export function brewTapPinsPath() {
            return state.tapPinsPath
          }
        `,
      }
    }
    if (url === 'mock:brew-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:brew-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brewUpdateMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/brew.mts')) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:brew-script-output' }
      }
      if (specifier === '../github/request.mts') {
        return { shortCircuit: true, url: 'mock:brew-github-request' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:brew-paths' }
      }
      if (specifier === '../constants/soak-excludes.mts') {
        return { shortCircuit: true, url: 'mock:brew-soak-excludes' }
      }
      if (specifier === './brew-parse.mts') {
        return { shortCircuit: true, url: 'mock:brew-parse-wrapper' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:brew-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:brew-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { brewfilePath, main, parseBrewfile } =
  await import('../../../../.vowen/scripts/update/brew.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.fetchGitHubCalls.length = 0
  mockState.fetchGitHubHandler = async () => []
  mockState.logs.length = 0
  mockState.scriptArgs.length = 0
  mockState.setBrewSoakExcludes([])
  mockState.setRepoRoot('')
  mockState.setTemplateBaseDir('')
  mockState.tapPinsPath = ''
}

test('module entrypoint registers runMain and re-exports brew-parse helpers', async t => {
  resetMocks()
  assert.equal(typeof parseBrewfile, 'function')
  assert.equal(typeof brewfilePath, 'function')
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /Homebrew soak/)
  assert.match(entry.meta.help, /--write-manifest/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-brew-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRepoRoot(dir)
  mockState.scriptArgs = ['--soak-days', '7', '--dry-run']
  const code = await entry.fn()
  assert.equal(code, 0)
  assert.match(mockState.logs[0]!.message!, /no brew usage found/)
})

test('main rejects unknown flags and returns 2 on missing or invalid --soak-days', async () => {
  resetMocks()
  await assert.rejects(() => main(['--bogus']), /unrecognized flag --bogus/)

  const code = await main(['--dry-run'])
  assert.equal(code, 2)
  assert.equal(mockState.logs[0]!.level, 'error')
  assert.match(mockState.logs[0]!.message!, /Missing or invalid --soak-days/)
})

test('main --write-manifest writes Brewfile from CI brew install sites', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-brew-manifest-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRepoRoot(dir)

  mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
  mkdirSync(path.join(dir, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(dir, '.github', 'workflows', 'ci.yml'),
    [
      'steps:',
      '  - run: brew install jq',
      '  - run: brew install --cask docker',
    ].join('\n'),
  )

  const code = await main(['--soak-days', '7', '--write-manifest'])
  assert.equal(code, 0)

  const written = readFileSync(brewfilePath(dir), 'utf8')
  assert.match(written, /# soak-days: 7/)
  assert.match(written, /cask "docker"/)
  assert.match(written, /brew "jq"/)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message?.includes('wrote Brewfile from 2 discovered CI tool(s)'),
    ),
  )
})

test('main default apply mode updates tap pins with and without canonical template file', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-brew-apply-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const templateDir = path.join(dir, 'template')
  const canonical = path.join(
    templateDir,
    '.vowen',
    'scripts',
    'constants',
    'brew-tap-pins.mts',
  )
  const tapPins = path.join(dir, 'live', 'brew-tap-pins.mts')
  mkdirSync(path.dirname(tapPins), { recursive: true })

  mockState.setTemplateBaseDir(templateDir)
  mockState.tapPinsPath = tapPins
  mockState.fetchGitHubHandler = async url => {
    if (url.includes('homebrew-cask')) {
      return [
        {
          commit: { committer: { date: '2026-10-01T00:00:00Z' } },
          sha: '1111111111111111111111111111111111111111',
        },
      ]
    }
    return [
      {
        commit: { committer: { date: '2026-10-02T00:00:00Z' } },
        sha: '2222222222222222222222222222222222222222',
      },
    ]
  }

  // Without canonical template file
  const code1 = await main(['--soak-days', '7'])
  assert.equal(code1, 0)
  assert.equal(mockState.fetchGitHubCalls.length, 2)
  assert.match(
    readFileSync(tapPins, 'utf8'),
    /1111111111111111111111111111111111111111/,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message?.includes(
          'advanced 2 tap pin(s) to the newest commit >= 7d old',
        ),
    ),
  )

  // With canonical template file present
  mkdirSync(path.dirname(canonical), { recursive: true })
  writeFileSync(canonical, '// placeholder\n')
  mockState.logs.length = 0
  mockState.fetchGitHubCalls.length = 0

  const code2 = await main(['--soak-days', '14'])
  assert.equal(code2, 0)
  assert.equal(readFileSync(canonical, 'utf8'), readFileSync(tapPins, 'utf8'))
  assert.match(
    readFileSync(canonical, 'utf8'),
    /2222222222222222222222222222222222222222/,
  )
})

test('main --dry-run reports cleared, held, excluded, unresolved, skipped, and empty summary branches', async t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-brew-plan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.setRepoRoot(dir)

  // Empty repo
  assert.equal(await main(['--soak-days', '7', '--dry-run']), 0)
  assert.ok(
    mockState.logs.some(l => l.message?.includes('no brew usage found')),
  )

  // Minimal repo with only cleared + held tools (so unresolved/excluded/skipped are 0)
  mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
  writeFileSync(
    path.join(dir, '.github', 'workflows', 'ci.yml'),
    [
      'steps:',
      '  - run: brew install old-tool',
      '  - run: brew install new-tool',
    ].join('\n'),
  )
  const oldDate = new Date(Date.now() - 20 * 86_400_000).toISOString()
  const newDate = new Date(Date.now() - 2 * 86_400_000).toISOString()
  mockState.fetchGitHubHandler = async url => {
    if (url.includes('/old-tool.rb')) {
      return [{ commit: { committer: { date: oldDate } } }]
    }
    return [{ commit: { committer: { date: newDate } } }]
  }
  mockState.logs.length = 0
  assert.equal(await main(['--soak-days', '7', '--dry-run']), 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message === 'update/brew: 1 cleared, 1 held (soak 7d).',
    ),
  )

  // Full matrix: cleared formula & cask, held formula & cask, excluded formula & cask,
  // unresolved explicit cask, skipped bare alias, and fetch failures / malformed GH payloads
  mkdirSync(path.join(dir, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(dir, '.github', 'workflows', 'ci.yml'),
    [
      'steps:',
      '  - run: brew install old-formula new-formula fallback-cask bare-alias excl-formula',
      '  - run: brew install --cask held-cask missing-cask excl-cask',
    ].join('\n'),
  )
  writeFileSync(
    brewfilePath(dir),
    ['brew "cleared-explicit"', 'cask "cleared-cask"'].join('\n'),
  )
  mockState.setBrewSoakExcludes([
    { name: 'excl-formula', reason: 'test formula exclude' },
    { name: 'excl-cask', reason: 'test cask exclude' },
  ])
  mockState.fetchGitHubHandler = async url => {
    if (
      url.includes('/old-formula.rb') ||
      url.includes('/cleared-explicit.rb')
    ) {
      return [{ commit: { committer: { date: oldDate } } }]
    }
    if (url.includes('/cleared-cask.rb')) {
      return [{ commit: { committer: { date: oldDate } } }]
    }
    if (url.includes('/new-formula.rb') || url.includes('/held-cask.rb')) {
      return [{ commit: { committer: { date: newDate } } }]
    }
    if (url.includes('homebrew-core') && url.includes('/fallback-cask.rb')) {
      throw new Error('404 not in core')
    }
    if (url.includes('homebrew-cask') && url.includes('/fallback-cask.rb')) {
      return [{ commit: { committer: { date: oldDate } } }]
    }
    if (url.includes('homebrew-core') && url.includes('/bare-alias.rb')) {
      return [{ commit: { committer: { date: 123 } } }]
    }
    if (url.includes('homebrew-cask') && url.includes('/bare-alias.rb')) {
      return [null]
    }
    return []
  }

  mockState.logs.length = 0
  assert.equal(await main(['--soak-days', '7', '--dry-run']), 0)

  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' && l.message?.startsWith('cleared: old-formula'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' &&
        l.message?.startsWith('cleared: cask cleared-cask'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'substep' && l.message?.startsWith('held: cask held-cask'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message?.includes('unresolved: cask missing-cask'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'substep' && l.message === 'excluded: excl-formula',
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'substep' && l.message === 'excluded: cask excl-cask',
    ),
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' &&
        l.message ===
          'update/brew: 4 cleared, 2 held, 1 unresolved, 2 excluded, 1 skipped (alias / not a single formula) (soak 7d).',
    ),
  )
})
