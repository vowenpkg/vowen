import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { AiCliProbe } from '../../../../.vowen/scripts/ai-lint-fix/health.mts'
import type { OdaiFixOutcome } from '../../../../.vowen/scripts/ai-lint-fix/odai-fix.mts'
import type { OxlintFile } from '../../../../.vowen/scripts/ai-lint-fix/oxlint-json.mts'
import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface ClaudeFixCall {
  cwd: string
  effort: string
  model: string
  prompt: string
}

interface LintFixMockState {
  installChildTeardownCalls: number
  isMainModuleResult: boolean
  logs: LogEntry[]
  odaiFixCalls: Array<{
    cwd: string
    filePath: string
    ruleIds: readonly string[]
  }>
  probeAiCli: (cwd: string) => Promise<AiCliProbe>
  runClaudeFix: (
    prompt: string,
    cwd: string,
    model: string,
    effort: string,
  ) => Promise<{
    argv: readonly string[]
    exitCode: number
    stderr: string
    stdout: string
  }>
  runLintJson: (passthrough: readonly string[]) => Promise<OxlintFile[]>
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  runOdaiLintFix: (
    filePath: string,
    ruleIds: readonly string[],
    cwd: string,
  ) => Promise<OdaiFixOutcome>
  scriptArgs: string[]
  claudeFixCalls: ClaudeFixCall[]
  lintJsonCalls: Array<readonly string[]>
}

const MOCK_KEY = Symbol.for('vowen.ai.lint-fix.test.mocks')
const mockState: LintFixMockState = {
  claudeFixCalls: [],
  installChildTeardownCalls: 0,
  isMainModuleResult: true,
  lintJsonCalls: [],
  logs: [],
  odaiFixCalls: [],
  probeAiCli: async () => ({ ok: false, reason: 'not-on-path', tried: [] }),
  runClaudeFix: async () => ({
    argv: ['claude'],
    exitCode: 0,
    stderr: '',
    stdout: '',
  }),
  runLintJson: async () => [],
  runMainCalls: [],
  runOdaiLintFix: async () => ({ outcome: 'skipped', reason: 'no bin' }),
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_PATH = path.join(SCRIPTS_DIR, 'ai/lint-fix.mts')
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const CLAUDE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai-lint-fix/claude.mts'),
).href
const HEALTH_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai-lint-fix/health.mts'),
).href
const RULE_GUIDANCE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai-lint-fix/rule-guidance.mts'),
).href
const ODAI_FIX_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai-lint-fix/odai-fix.mts'),
).href
const OXLINT_JSON_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai-lint-fix/oxlint-json.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const LIFECYCLE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/lifecycle.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?lint-fix-mock=1'

const WRAPPERS = new Map<string, string>([
  [
    `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function getScriptLogger() {
  return {
    info(message) { state.logs.push({ level: 'info', message }) },
    log(message) { state.logs.push({ level: 'log', message }) },
    warn(message) { state.logs.push({ level: 'warn', message }) },
    error(message) { state.logs.push({ level: 'error', message }) },
    fail(message) { state.logs.push({ level: 'fail', message }) },
  }
}
`,
  ],
  [
    `${CLAUDE_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export async function runClaudeFix(prompt, cwd, model, effort) {
  state.claudeFixCalls.push({ prompt, cwd, model, effort })
  return state.runClaudeFix(prompt, cwd, model, effort)
}
`,
  ],
  [
    `${HEALTH_URL}${MOCK_QUERY}`,
    `
export {
  buildNoOpAbortMessage,
  classifyAiFailure,
  createNoOpTracker,
  fileDigest,
  NO_OP_ABORT_THRESHOLD,
} from ${JSON.stringify(HEALTH_URL)}
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export async function probeAiCli(cwd) {
  return state.probeAiCli(cwd)
}
`,
  ],
  [
    `${ODAI_FIX_URL}${MOCK_QUERY}`,
    `
import { RULE_MODEL_TIER } from ${JSON.stringify(RULE_GUIDANCE_URL)}
const HAIKU_RULES = new Set(
  Object.keys(RULE_MODEL_TIER).filter(r => RULE_MODEL_TIER[r] === 'haiku'),
)
export function bucketRulesFor(ruleIds) {
  const seen = new Set()
  for (let i = 0, { length } = ruleIds; i < length; i += 1) {
    const id = ruleIds[i]
    if (HAIKU_RULES.has(id)) {
      seen.add(id)
    }
  }
  return [...seen]
}
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export async function runOdaiLintFix(filePath, ruleIds, cwd) {
  state.odaiFixCalls.push({ filePath, ruleIds, cwd })
  return state.runOdaiLintFix(filePath, ruleIds, cwd)
}
`,
  ],
  [
    `${OXLINT_JSON_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export async function runLintJson(passthrough) {
  state.lintJsonCalls.push(passthrough)
  return state.runLintJson(passthrough)
}
`,
  ],
  [
    `${IS_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export function isMainModule() {
  return state.isMainModuleResult
}
`,
  ],
  [
    `${LIFECYCLE_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export function installChildTeardown() {
  state.installChildTeardownCalls += 1
}
`,
  ],
  [
    `${RUN_MAIN_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.ai.lint-fix.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = `${resolved.url}${MOCK_QUERY}`
      if (WRAPPERS.has(mockUrl)) {
        return { ...resolved, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPERS.get(url)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const { buildAiSkipMessage, main, parseArgs } =
  await import('../../../../.vowen/scripts/ai/lint-fix.mts')

function setupTempRepo(t: { after: (fn: () => void) => void }): string {
  const origCwd = process.cwd()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-fix-'))
  mkdirSync(path.join(dir, '.config'), { recursive: true })
  writeFileSync(path.join(dir, '.config/oxlintrc.json'), '{}')
  process.chdir(dir)
  t.after(() => {
    process.chdir(origCwd)
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeFinding(
  filePath: string,
  ruleId = 'vowen/prefer-undefined-over-null',
  severity = 2,
): OxlintFile {
  return {
    filePath,
    messages: [
      {
        column: 1,
        line: 1,
        message: 'fix finding',
        ruleId,
        severity,
      },
    ],
  }
}

describe('lint-fix', () => {
  const initialExitCode = process.exitCode

  beforeEach(() => {
    process.exitCode = undefined
    mockState.claudeFixCalls = []
    mockState.lintJsonCalls = []
    mockState.logs = []
    mockState.odaiFixCalls = []
    mockState.probeAiCli = async () => ({
      ok: false,
      reason: 'not-on-path',
      tried: [],
    })
    mockState.runClaudeFix = async () => ({
      argv: ['claude'],
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
    mockState.runLintJson = async () => []
    mockState.runOdaiLintFix = async () => ({
      outcome: 'skipped',
      reason: 'no bin',
    })
    mockState.scriptArgs = []
  })

  afterEach(() => {
    process.exitCode = initialExitCode
  })

  it('registers child teardown and invokes runMain when loaded as main module', async () => {
    assert.equal(mockState.installChildTeardownCalls, 1)
    assert.equal(mockState.runMainCalls.length, 1)
    mockState.scriptArgs = ['--no-ai']
    await (mockState.runMainCalls[0]!.fn as () => Promise<void>)()
    assert.equal(mockState.lintJsonCalls.length, 0)
  })

  it('parses --no-ai, --staged, --all, and passthrough flags', () => {
    assert.deepEqual(
      parseArgs(['--no-ai', '--staged', '--all', '--quiet', 'src/a.ts']),
      {
        all: true,
        noAi: true,
        passthrough: ['--staged', '--all', '--quiet', 'src/a.ts'],
        staged: true,
      },
    )
    assert.deepEqual(parseArgs([]), {
      all: false,
      noAi: false,
      passthrough: [],
      staged: false,
    })
  })

  it('formats skip message with tried agents or fallback', () => {
    const withTried = buildAiSkipMessage(
      { ok: false, reason: 'launcher-broken', tried: ['claude', 'codex'] },
      3,
      2,
    )
    assert.match(withTried, /tried: claude and codex/)
    assert.match(withTried, /3 finding\(s\) across 2 file\(s\)/)

    const withoutTried = buildAiSkipMessage(
      { ok: false, reason: 'not-on-path' },
      1,
      1,
    )
    assert.match(withoutTried, /tried: none on PATH/)
  })

  it('returns early on --no-ai, SKIP_AI_FIX=1, missing config, and zero findings', async t => {
    mockState.scriptArgs = ['--no-ai']
    await main()
    assert.equal(mockState.lintJsonCalls.length, 0)

    mockState.scriptArgs = []
    await withEnv({ SKIP_AI_FIX: '1' }, async () => {
      await main()
    })
    assert.equal(mockState.lintJsonCalls.length, 0)

    const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-nocfg-'))
    const origCwd = process.cwd()
    process.chdir(emptyDir)
    try {
      await withEnv({ SKIP_AI_FIX: '0' }, async () => {
        await main()
      })
    } finally {
      process.chdir(origCwd)
      rmSync(emptyDir, { recursive: true, force: true })
    }
    assert.equal(mockState.lintJsonCalls.length, 0)

    setupTempRepo(t)
    mockState.runLintJson = async () => []
    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })
    assert.equal(mockState.lintJsonCalls.length, 1)
    assert.equal(mockState.logs.length, 0)
  })

  it('runs keyless fixes when no AI CLI is available and handles skip, fail, and success', async t => {
    const dir = setupTempRepo(t)
    const file1 = path.join(dir, 'a.mts')
    const file2 = path.join(dir, 'b.mts')
    const file3 = path.join(dir, 'c.mts')
    const file4 = path.join(dir, 'd.mts')
    writeFileSync(file1, 'export const a = null\n')
    writeFileSync(file2, 'export const b = null\n')
    writeFileSync(file3, 'export const c = null\n')
    writeFileSync(file4, 'export const d = null\n')

    let lintCall = 0
    mockState.runLintJson = async () => {
      lintCall += 1
      if (lintCall === 1) {
        return [
          makeFinding(file1, 'vowen/prefer-async-spawn'),
          makeFinding(file2, 'vowen/prefer-undefined-over-null'),
          makeFinding(file3, 'vowen/prefer-undefined-over-null'),
          makeFinding(file4, 'vowen/prefer-undefined-over-null'),
        ]
      }
      return [makeFinding(file1, 'vowen/prefer-async-spawn')]
    }
    mockState.runOdaiLintFix = async filePath => {
      if (filePath === file2) {
        return { outcome: 'fixed' }
      }
      if (filePath === file3) {
        return { outcome: 'failed', reason: 'bad patch' }
      }
      return { outcome: 'skipped', reason: 'no backend' }
    }

    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })

    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.odaiFixCalls.length, 3)
    assert.ok(
      mockState.logs.some(
        l => l.level === 'warn' && l.message.includes('keyless fix failed'),
      ),
    )
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'log' &&
          l.message.includes('keyless on-device fixed findings in 1 file(s)'),
      ),
    )
    assert.ok(
      mockState.logs.some(
        l => l.level === 'info' && l.message.includes('no runnable AI client'),
      ),
    )
  })

  it('sets exitCode=1 when keyless fixes regress lint count or skip with zero fixes', async t => {
    const dir = setupTempRepo(t)
    const file1 = path.join(dir, 'a.mts')
    writeFileSync(file1, 'export const a = null\n')

    // Case 1: keylessFixed === 0 skips re-lint
    mockState.runLintJson = async () => [
      makeFinding(file1, 'vowen/prefer-undefined-over-null'),
    ]
    mockState.runOdaiLintFix = async () => ({
      outcome: 'skipped',
      reason: 'no bin',
    })
    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })
    assert.equal(mockState.lintJsonCalls.length, 1)
    assert.equal(process.exitCode, undefined)

    // Case 2: keyless fix makes lint worse -> exitCode = 1
    mockState.logs = []
    mockState.lintJsonCalls = []
    let call = 0
    mockState.runLintJson = async () => {
      call += 1
      if (call === 1) {
        return [makeFinding(file1, 'vowen/prefer-undefined-over-null')]
      }
      return [
        {
          filePath: file1,
          messages: [
            makeFinding(file1, 'vowen/prefer-undefined-over-null').messages[0]!,
            makeFinding(file1, 'vowen/prefer-undefined-over-null').messages[0]!,
          ],
        },
      ]
    }
    mockState.runOdaiLintFix = async () => ({ outcome: 'fixed' })
    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'warn' && l.message.includes('keyless fixes regressed'),
      ),
    )
  })

  it('runs keyed AI fixes, edits files, and reports success or regression', async t => {
    const dir = setupTempRepo(t)
    const file1 = path.join(dir, 'edited.mts')
    writeFileSync(file1, 'export const x = null\n')

    mockState.probeAiCli = async () => ({
      agent: 'claude',
      bin: '/usr/bin/claude',
      ok: true,
      tried: ['claude'],
    })

    let lintCall = 0
    mockState.runLintJson = async () => {
      lintCall += 1
      if (lintCall === 1) {
        return [makeFinding(file1, 'vowen/prefer-undefined-over-null')]
      }
      return []
    }
    mockState.runClaudeFix = async () => {
      writeFileSync(file1, 'export const x = undefined\n')
      return { argv: ['claude'], exitCode: 0, stderr: '', stdout: 'ok' }
    }

    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })
    assert.equal(process.exitCode, undefined)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'log' &&
          l.message.includes('AI-fix attempted 1 findings across 1 files'),
      ),
    )

    // Regression case: afterCount > beforeCount
    mockState.logs = []
    lintCall = 0
    mockState.runLintJson = async () => {
      lintCall += 1
      if (lintCall === 1) {
        return [makeFinding(file1, 'vowen/prefer-undefined-over-null')]
      }
      return [
        {
          filePath: file1,
          messages: [
            makeFinding(file1, 'vowen/prefer-undefined-over-null').messages[0]!,
            makeFinding(file1, 'vowen/prefer-undefined-over-null').messages[0]!,
          ],
        },
      ]
    }
    mockState.runClaudeFix = async () => {
      writeFileSync(file1, 'export const x = undefined // v2\n')
      return { argv: ['claude'], exitCode: 0, stderr: '', stdout: 'ok' }
    }

    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'warn' &&
          l.message.includes('AI-fix introduced regressions'),
      ),
    )
  })

  it('handles single no-op followed by edit and aborts on consecutive no-op streak', async t => {
    const dir = setupTempRepo(t)
    const file1 = path.join(dir, 'noop1.mts')
    const file2 = path.join(dir, 'noop2.mts')
    const file3 = path.join(dir, 'noop3.mts')
    writeFileSync(file1, 'export const a = null\n')
    writeFileSync(file2, 'export const b = null\n')
    writeFileSync(file3, 'export const c = null\n')

    mockState.probeAiCli = async () => ({
      agent: 'claude',
      bin: '/usr/bin/claude',
      ok: true,
      tried: ['claude'],
    })

    // Single no-op at end of batch -> finishes with totalNoOps > 0 warning + exitCode=1
    mockState.runLintJson = async () => [
      makeFinding(file1, 'vowen/prefer-undefined-over-null'),
    ]
    mockState.runClaudeFix = async () => ({
      argv: ['claude'],
      exitCode: 0,
      stderr: '',
      stdout: 'did nothing',
    })
    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'warn' &&
          l.message.includes('AI-fix finished with 1 no-op spawn(s)'),
      ),
    )

    // Two consecutive no-ops -> aborts early leaving file3 unattempted
    process.exitCode = undefined
    mockState.logs = []
    mockState.claudeFixCalls = []
    mockState.runLintJson = async () => [
      makeFinding(file1, 'vowen/prefer-undefined-over-null'),
      makeFinding(file2, 'vowen/prefer-undefined-over-null'),
      makeFinding(file3, 'vowen/prefer-undefined-over-null'),
    ]
    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.claudeFixCalls.length, 2)
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'error' &&
          l.message.includes('2 consecutive no-op spawns'),
      ),
    )
  })

  it('handles unclassified spawn errors and aborts on 2 consecutive classified environmental failures', async t => {
    const dir = setupTempRepo(t)
    const file1 = path.join(dir, 'err1.mts')
    const file2 = path.join(dir, 'err2.mts')
    const file3 = path.join(dir, 'err3.mts')
    const file4 = path.join(dir, 'err4.mts')
    writeFileSync(file1, 'export const a = null\n')
    writeFileSync(file2, 'export const b = null\n')
    writeFileSync(file3, 'export const c = null\n')
    writeFileSync(file4, 'export const d = null\n')

    mockState.probeAiCli = async () => ({
      agent: 'claude',
      bin: '/usr/bin/claude',
      ok: true,
      tried: ['claude'],
    })

    mockState.runLintJson = async () => [
      makeFinding(file1),
      makeFinding(file2),
      makeFinding(file3),
      makeFinding(file4),
    ]
    let call = 0
    mockState.runClaudeFix = async () => {
      call += 1
      if (call === 1) {
        // unclassified failure -> resets streak
        return {
          argv: ['claude'],
          exitCode: 2,
          stderr: 'API rate limit exceeded',
          stdout: '',
        }
      }
      // classified workspace-trust failure twice in a row -> aborts before file4
      return {
        argv: ['claude'],
        exitCode: 1,
        stderr: 'Do you trust the files in this folder?',
        stdout: '',
      }
    }

    await withEnv({ SKIP_AI_FIX: '0' }, async () => {
      await main()
    })

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.claudeFixCalls.length, 3)
    assert.ok(
      mockState.logs.some(
        l => l.level === 'warn' && l.message.includes('AI-fix exited 2'),
      ),
    )
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'error' &&
          l.message.includes('2 consecutive workspace-trust failures'),
      ),
    )
    assert.ok(
      mockState.logs.some(
        l =>
          l.level === 'warn' &&
          l.message.includes('AI-fix finished with 3 subprocess errors'),
      ),
    )
  })

  it('executes CLI entrypoint cleanly in a subprocess via registerHooks preload', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-lint-fix-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const preloadPath = path.join(dir, 'preload.mjs')
    const runtimeUrl = pathToFileURL(
      path.join(SCRIPTS_DIR, 'ai-lint-fix/runtime.mts'),
    ).href
    const childProcessUrl = pathToFileURL(
      path.join(SCRIPTS_DIR, 'process/child-process.mts'),
    ).href
    const mockRuntimeUrl = `${runtimeUrl}?cli-preload=1`
    writeFileSync(
      preloadPath,
      `
import { registerHooks } from 'node:module'
const runtimeUrl = ${JSON.stringify(runtimeUrl)}
const mockRuntimeUrl = ${JSON.stringify(mockRuntimeUrl)}
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url === runtimeUrl && context.parentURL !== mockRuntimeUrl) {
      return { ...resolved, url: mockRuntimeUrl }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === mockRuntimeUrl) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from \${JSON.stringify(runtimeUrl)}
          export { spawn } from ${JSON.stringify(childProcessUrl)}
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    )

    const preloadHref = pathToFileURL(preloadPath).href
    const descResult = nodeSpawnSync(
      process.execPath,
      ['--import', preloadHref, TARGET_PATH, '--describe', '--json'],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(descResult.status, 0, descResult.stderr)
    const manifest = JSON.parse(descResult.stdout) as { description?: string }
    assert.match(manifest.description ?? '', /AI-fix the lint findings/)

    const noAiResult = nodeSpawnSync(
      process.execPath,
      ['--import', preloadHref, TARGET_PATH, '--no-ai'],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(noAiResult.status, 0, noAiResult.stderr)
  })
})
