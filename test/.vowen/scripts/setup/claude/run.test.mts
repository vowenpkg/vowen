import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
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
import { fileURLToPath, pathToFileURL } from 'node:url'

const RUN_URL = new URL(
  '../../../../../.vowen/scripts/setup/claude/run.mts',
  import.meta.url,
).href
const PATHS_URL = new URL(
  '../../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const SPEC_PATHS_URL = new URL(
  '../../../../../.vowen/scripts/paths/setup/claude.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href
const REAL_SPEC_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/claude/config.json',
    import.meta.url,
  ),
)

interface ClaudeSetupMockState {
  errors: string[]
  globalConfigPath: string
  logs: string[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setPaths?: ((globalPath: string, userPath: string) => void) | undefined
  setSpecPath?: ((specPath: string) => void) | undefined
  specPath: string
  successes: string[]
  userSettingsPath: string
}

const MOCK_KEY = Symbol.for('vowen.test.setupClaudeRunMocks')
const mockState: ClaudeSetupMockState = {
  errors: [],
  globalConfigPath: '/tmp/nonexistent-claude.json',
  logs: [],
  runMainCalls: [],
  specPath: REAL_SPEC_PATH,
  successes: [],
  userSettingsPath: '/tmp/nonexistent-settings.json',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PATHS_URL) {
        return { shortCircuit: true, url: 'mock:claude-run-paths' }
      }
      if (resolved.url === SPEC_PATHS_URL) {
        return { shortCircuit: true, url: 'mock:claude-run-spec-path' }
      }
      if (resolved.url === SCRIPT_OUTPUT_URL) {
        return { shortCircuit: true, url: 'mock:claude-run-script-output' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:claude-run-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:claude-run-main' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:claude-run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupClaudeRunMocks')]
          export let CLAUDE_ACCOUNT_CONFIG = state.globalConfigPath
          export let CLAUDE_USER_SETTINGS = state.userSettingsPath
          state.setPaths = (globalPath, userPath) => {
            CLAUDE_ACCOUNT_CONFIG = globalPath
            CLAUDE_USER_SETTINGS = userPath
          }
        `,
      }
    }
    if (url === 'mock:claude-run-spec-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupClaudeRunMocks')]
          export let CLAUDE_SPEC_PATH = state.specPath
          state.setSpecPath = nextPath => {
            CLAUDE_SPEC_PATH = nextPath
          }
        `,
      }
    }
    if (url === 'mock:claude-run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupClaudeRunMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push(message),
              error: message => state.errors.push(message),
              success: message => state.successes.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:claude-run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:claude-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupClaudeRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  HARDENED_GLOBAL_CONFIG,
  HARDENED_USER_SETTINGS,
  applyHardening,
  applyUserSettingsHardening,
  claudeHardenedValues,
  globalConfigPath,
  hardenedGlobalConfigSummary,
  hardenedUserSettingsSummary,
  main,
  readClaudeHardeningSpec,
  userSettingsPath,
} = await import('../../../../../.vowen/scripts/setup/claude/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(dir: string): void {
  mockState.errors.length = 0
  mockState.logs.length = 0
  mockState.successes.length = 0
  mockState.globalConfigPath = path.join(dir, '.claude.json')
  mockState.userSettingsPath = path.join(dir, '.claude', 'settings.json')
  mockState.setPaths?.(mockState.globalConfigPath, mockState.userSettingsPath)
}

function buildHardenedUserSettings(): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  for (const [dottedKey, expected] of Object.entries(HARDENED_USER_SETTINGS)) {
    const segments = dottedKey.split('.')
    let cursor = root
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!
      if (!cursor[seg] || typeof cursor[seg] !== 'object') {
        cursor[seg] = {}
      }
      cursor = cursor[seg] as Record<string, unknown>
    }
    cursor[segments[segments.length - 1]!] = expected
  }
  return root
}

test('claudeHardenedValues extracts values and rejects invalid sections or entries', () => {
  assert.deepEqual(
    claudeHardenedValues(
      {
        alpha: { reason: 'one', value: true },
        beta: { reason: 'two', value: 'x' },
      },
      'globalConfig',
    ),
    { alpha: true, beta: 'x' },
  )

  assert.throws(
    () => claudeHardenedValues(null, 'globalConfig'),
    /Invalid Claude hardening spec.*globalConfig.*non-object/u,
  )
  assert.throws(
    () => claudeHardenedValues('bad', 'userSettings'),
    /Invalid Claude hardening spec.*userSettings.*non-object/u,
  )
  assert.throws(
    () => claudeHardenedValues({ key: null }, 'globalConfig'),
    /Invalid Claude hardening entry.*globalConfig\.key.*non-object/u,
  )
  assert.throws(
    () => claudeHardenedValues({ key: 42 }, 'userSettings'),
    /Invalid Claude hardening entry.*userSettings\.key.*non-object/u,
  )
  assert.throws(
    () =>
      claudeHardenedValues(
        { key: { reason: 'missing value' } },
        'globalConfig',
      ),
    /Invalid Claude hardening entry.*globalConfig\.key.*no value/u,
  )
})

test('readClaudeHardeningSpec reads valid spec and rejects invalid JSON or shapes', t => {
  const realSpec = readClaudeHardeningSpec()
  assert.deepEqual(realSpec.globalConfig, HARDENED_GLOBAL_CONFIG)
  assert.deepEqual(realSpec.userSettings, HARDENED_USER_SETTINGS)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-spec-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const badJsonPath = path.join(dir, 'bad.json')
  writeFileSync(badJsonPath, '{not-json')
  const nonObjPath = path.join(dir, 'null.json')
  writeFileSync(nonObjPath, 'null')
  const primPath = path.join(dir, 'prim.json')
  writeFileSync(primPath, '"hello"')

  try {
    mockState.setSpecPath?.(badJsonPath)
    assert.throws(
      () => readClaudeHardeningSpec(),
      /Invalid Claude hardening spec.*unparseable JSON/u,
    )

    mockState.setSpecPath?.(nonObjPath)
    assert.throws(
      () => readClaudeHardeningSpec(),
      /Invalid Claude hardening spec.*non-object/u,
    )

    mockState.setSpecPath?.(primPath)
    assert.throws(
      () => readClaudeHardeningSpec(),
      /Invalid Claude hardening spec.*non-object/u,
    )
  } finally {
    mockState.setSpecPath?.(REAL_SPEC_PATH)
  }
})

test('path getters and summary helpers reflect configured paths and spec entries', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-paths-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  assert.equal(globalConfigPath(), path.join(dir, '.claude.json'))
  assert.equal(userSettingsPath(), path.join(dir, '.claude', 'settings.json'))

  const globalSummary = hardenedGlobalConfigSummary()
  for (const [key, value] of Object.entries(HARDENED_GLOBAL_CONFIG)) {
    assert.ok(globalSummary.includes(`${key}: ${JSON.stringify(value)}`))
  }

  const userSummary = hardenedUserSettingsSummary()
  for (const [key, value] of Object.entries(HARDENED_USER_SETTINGS)) {
    assert.ok(userSummary.includes(`${key}: ${JSON.stringify(value)}`))
  }
})

test('applyUserSettingsHardening creates intermediates, replaces non-objects, and preserves other keys', () => {
  const already = { ...buildHardenedUserSettings(), customKey: 'keep' }
  assert.deepEqual(applyUserSettingsHardening(already), [])
  assert.equal(already.customKey, 'keep')

  const settings: Record<string, unknown> = {
    attribution: 'not-an-object',
    pluginConfigs: ['array-instead-of-object'],
    unrelated: { nested: 123 },
  }
  const changed = applyUserSettingsHardening(settings)
  assert.deepEqual(changed, Object.keys(HARDENED_USER_SETTINGS))
  assert.deepEqual(settings['unrelated'], { nested: 123 })
  assert.deepEqual(applyUserSettingsHardening(settings), [])
})

test('applyHardening sets drifted or missing global keys and preserves other keys', () => {
  const already = { ...HARDENED_GLOBAL_CONFIG, theme: 'dark' }
  assert.deepEqual(applyHardening(already), [])
  assert.equal(already.theme, 'dark')

  const config: Record<string, unknown> = {
    copyOnSelect: false,
    userId: 'abc',
  }
  const changed = applyHardening(config)
  assert.deepEqual(changed, Object.keys(HARDENED_GLOBAL_CONFIG))
  assert.equal(config['copyOnSelect'], HARDENED_GLOBAL_CONFIG['copyOnSelect'])
  assert.equal(config['userId'], 'abc')
})

test('main skips absent files without setting exitCode', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-absent-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  const prevExitCode = process.exitCode
  try {
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [
      '~/.claude/settings.json absent — the client writes it on first run; skipping.',
      '~/.claude.json absent — the client writes it on first run; skipping (the check tolerates absence).',
    ])
    assert.deepEqual(mockState.errors, [])
    assert.deepEqual(mockState.successes, [])
  } finally {
    process.exitCode = prevExitCode
  }
})

test('main logs errors and sets exitCode 1 when JSON files are invalid', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-badjson-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  mkdirSync(path.dirname(mockState.userSettingsPath), { recursive: true })
  writeFileSync(mockState.userSettingsPath, '{bad settings')
  writeFileSync(mockState.globalConfigPath, '{bad global')

  const prevExitCode = process.exitCode
  try {
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errors.length, 2)
    assert.match(
      mockState.errors[0]!,
      /~\/\.claude\/settings\.json is not valid JSON/u,
    )
    assert.match(mockState.errors[1]!, /~\/\.claude\.json is not valid JSON/u)
  } finally {
    process.exitCode = prevExitCode
  }
})

test('main reports already-hardened files without creating backups', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-clean-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  mkdirSync(path.dirname(mockState.userSettingsPath), { recursive: true })
  writeFileSync(
    mockState.userSettingsPath,
    JSON.stringify(buildHardenedUserSettings()),
  )
  writeFileSync(
    mockState.globalConfigPath,
    JSON.stringify(HARDENED_GLOBAL_CONFIG),
  )

  const prevExitCode = process.exitCode
  try {
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.errors.length, 0)
    assert.equal(mockState.successes.length, 2)
    assert.match(
      mockState.successes[0]!,
      /^User Claude settings already hardened/u,
    )
    assert.match(
      mockState.successes[1]!,
      /^Global Claude config already hardened/u,
    )
    assert.equal(
      existsSync(`${mockState.userSettingsPath}.bak-vowen-hardening`),
      false,
    )
    assert.equal(
      existsSync(`${mockState.globalConfigPath}.bak-vowen-hardening`),
      false,
    )
  } finally {
    process.exitCode = prevExitCode
  }
})

test('main backs up and hardens drifted settings and global config', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-apply-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetState(dir)
  mkdirSync(path.dirname(mockState.userSettingsPath), { recursive: true })
  const initialUser = { extra: true, fastMode: true }
  const initialGlobal = { copyOnSelect: false, installMethod: 'npm' }
  writeFileSync(mockState.userSettingsPath, JSON.stringify(initialUser))
  writeFileSync(mockState.globalConfigPath, JSON.stringify(initialGlobal))

  const prevExitCode = process.exitCode
  try {
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.errors.length, 0)
    assert.equal(mockState.successes.length, 2)
    assert.match(mockState.successes[0]!, /^Hardened user Claude settings:/u)
    assert.match(mockState.successes[1]!, /^Hardened global Claude config:/u)

    const userBackup = JSON.parse(
      readFileSync(`${mockState.userSettingsPath}.bak-vowen-hardening`, 'utf8'),
    )
    assert.deepEqual(userBackup, initialUser)

    const globalBackup = JSON.parse(
      readFileSync(`${mockState.globalConfigPath}.bak-vowen-hardening`, 'utf8'),
    )
    assert.deepEqual(globalBackup, initialGlobal)

    const updatedUser = JSON.parse(
      readFileSync(mockState.userSettingsPath, 'utf8'),
    ) as Record<string, unknown>
    assert.equal(updatedUser['extra'], true)
    assert.equal(updatedUser['fastMode'], HARDENED_USER_SETTINGS['fastMode'])

    const updatedGlobal = JSON.parse(
      readFileSync(mockState.globalConfigPath, 'utf8'),
    ) as Record<string, unknown>
    assert.equal(updatedGlobal['installMethod'], 'npm')
    assert.equal(
      updatedGlobal['copyOnSelect'],
      HARDENED_GLOBAL_CONFIG['copyOnSelect'],
    )
  } finally {
    process.exitCode = prevExitCode
  }
})

test('entrypoint registers runMain with SCRIPT_META and invokes main()', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /Claude/)
  assert.match(entry.meta.help, /claude\.mts/)

  resetState(dir)
  const prevExitCode = process.exitCode
  try {
    process.exitCode = undefined
    entry.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.logs.length, 2)
  } finally {
    process.exitCode = prevExitCode
  }
})

test('CLI entrypoint runs in isolated child process via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-claude-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const script = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/setup/claude/run.mts',
      import.meta.url,
    ),
  )
  const globalCfg = path.join(dir, '.claude.json')
  const userCfg = path.join(dir, '.claude', 'settings.json')
  mkdirSync(path.dirname(userCfg), { recursive: true })
  writeFileSync(userCfg, JSON.stringify({ fastMode: true }))
  writeFileSync(globalCfg, JSON.stringify({ copyOnSelect: false }))

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  const loggerMock = path.join(dir, 'logger-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMock,
    `export const CLAUDE_ACCOUNT_CONFIG = ${JSON.stringify(globalCfg)}
export const CLAUDE_USER_SETTINGS = ${JSON.stringify(userCfg)}
`,
  )
  writeFileSync(
    loggerMock,
    `export function getScriptLogger() {
  return {
    log: msg => process.stdout.write(msg + '\\n'),
    error: msg => process.stderr.write(msg + '\\n'),
    success: msg => process.stdout.write(msg + '\\n'),
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/setup/claude/run.mts')) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(loggerMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preload, script, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  const manifest = JSON.parse(describeRes.stdout) as { description: string }
  assert.match(manifest.description, /Claude/)

  const runRes = spawnSync(process.execPath, ['--import', preload, script], {
    encoding: 'utf8',
  })
  assert.equal(runRes.status, 0, runRes.stderr)
  assert.match(runRes.stdout, /Hardened user Claude settings/u)
  assert.match(runRes.stdout, /Hardened global Claude config/u)
  assert.equal(
    (JSON.parse(readFileSync(globalCfg, 'utf8')) as Record<string, unknown>)[
      'copyOnSelect'
    ],
    HARDENED_GLOBAL_CONFIG['copyOnSelect'],
  )
})
