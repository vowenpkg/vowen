import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ManagedScannerInvocation } from '../../../.vowen/scripts/setup/security/lib/managed-scanners.mts'
import type { SkillDiscovery } from '../../../.vowen/scripts/security/skillspector.mts'
import { parseSkillSpectorRuns as realParseSkillSpectorRuns } from '../../../.vowen/scripts/security/skillspector.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnResultLike {
  code: number | null
  stderr?: unknown
  stdout?: unknown
}

interface SecurityMockState {
  discoverSkillDirectories: (root: string) => Promise<SkillDiscovery>
  existsSync: (targetPath: string) => boolean
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  isWin32: () => boolean
  logs: Array<{ level: 'error' | 'info'; message: string }>
  resolveManagedAgentShield: () => ManagedScannerInvocation | undefined
  resolveManagedSkillSpector: () => ManagedScannerInvocation | undefined
  resolveManagedZizmor: () => ManagedScannerInvocation | undefined
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  spawnCalls: SpawnCall[]
  spawnHandler: (call: SpawnCall) => Promise<SpawnResultLike>
  which: (name: string) => Promise<string | undefined>
  withFilteredTlsChildEnv: <T>(
    fn: (env: NodeJS.ProcessEnv) => Promise<T>,
  ) => Promise<T>
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/security.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.security.mocks')

const state: SecurityMockState = {
  discoverSkillDirectories: async () => ({ directories: [], incomplete: [] }),
  existsSync: () => false,
  isMainModule: () => true,
  isWin32: () => false,
  logs: [],
  resolveManagedAgentShield: () => undefined,
  resolveManagedSkillSpector: () => undefined,
  resolveManagedZizmor: () => undefined,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  which: async () => undefined,
  withFilteredTlsChildEnv: async fn => fn({ MOCK_TLS: '1' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function existsSync(targetPath) {
  return state.existsSync(String(targetPath))
}
`)

const WHICH_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export async function which(name) {
  return state.which(name)
}
`)

const PLATFORM_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function isWin32() {
  return state.isWin32()
}
`)

const LOGGER_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function getDefaultLogger() {
  return {
    error(message) {
      state.logs.push({ level: 'error', message: String(message) })
    },
    info(message) {
      state.logs.push({ level: 'info', message: String(message) })
    },
  }
}
`)

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function spawn(command, args = [], options = {}) {
  const call = { command, args: [...args], options }
  state.spawnCalls.push(call)
  return state.spawnHandler(call)
}
`)

const VOWEN_ENV_MOCK_URL = inlineModule(`
export function vowenEnvRecord() {
  return { VOWEN_TEST_FLAG: '1' }
}
`)

const MANAGED_SCANNERS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function resolveManagedAgentShield() {
  return state.resolveManagedAgentShield()
}
export function resolveManagedSkillSpector() {
  return state.resolveManagedSkillSpector()
}
export function resolveManagedZizmor() {
  return state.resolveManagedZizmor()
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const TLS_ENV_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function withFilteredTlsChildEnv(fn) {
  return state.withFilteredTlsChildEnv(fn)
}
`)

const PATHS_MOCK_URL = inlineModule(`
export const REPO_ROOT = '/mock-repo'
`)

const PATHS_UTIL_MOCK_URL = inlineModule(`
export function sharedClaudeSkillsPath(root) {
  return root + '/.claude/skills'
}
`)

const SKILLSPECTOR_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.security.mocks')]
export function discoverSkillDirectories(root) {
  return state.discoverSkillDirectories(root)
}
export function parseSkillSpectorRuns(output) {
  return state.parseSkillSpectorRuns(output)
}
`)

;(
  globalThis[MOCK_SYMBOL] as SecurityMockState & {
    parseSkillSpectorRuns: typeof realParseSkillSpectorRuns
  }
).parseSkillSpectorRuns = realParseSkillSpectorRuns

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === './exe/path/which.mts') {
        return { shortCircuit: true, url: WHICH_MOCK_URL }
      }
      if (specifier === './constants/platform.mts') {
        return { shortCircuit: true, url: PLATFORM_MOCK_URL }
      }
      if (specifier === './logger/default.mts') {
        return { shortCircuit: true, url: LOGGER_MOCK_URL }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (
        specifier ===
        '../../packages/ai/catalog/hooks/vowen/shared/vowen/env.mts'
      ) {
        return { shortCircuit: true, url: VOWEN_ENV_MOCK_URL }
      }
      if (specifier === './setup/security/lib/managed-scanners.mts') {
        return { shortCircuit: true, url: MANAGED_SCANNERS_MOCK_URL }
      }
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === './process/tls-child-env.mts') {
        return { shortCircuit: true, url: TLS_ENV_MOCK_URL }
      }
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === './paths/util.mts') {
        return { shortCircuit: true, url: PATHS_UTIL_MOCK_URL }
      }
      if (specifier === './security/skillspector.mts') {
        return { shortCircuit: true, url: SKILLSPECTOR_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const ISOLATED_VOWEN_HOME = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-sec-test-home-'),
)
const HAD_INITIAL_VOWEN_HOME = Object.prototype.hasOwnProperty.call(
  process.env,
  'VOWEN_HOME',
)
const INITIAL_VOWEN_HOME = process.env['VOWEN_HOME']
process.env['VOWEN_HOME'] = ISOLATED_VOWEN_HOME

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  if (HAD_INITIAL_VOWEN_HOME) {
    process.env['VOWEN_HOME'] = INITIAL_VOWEN_HOME
  } else {
    delete process.env['VOWEN_HOME']
  }
  rmSync(ISOLATED_VOWEN_HOME, { force: true, recursive: true })
})

const securityModule = await import('../../../.vowen/scripts/security.mts')

function resetState(): void {
  state.discoverSkillDirectories = async () => ({
    directories: [],
    incomplete: [],
  })
  state.existsSync = () => false
  state.isWin32 = () => false
  state.logs.length = 0
  state.resolveManagedAgentShield = () => undefined
  state.resolveManagedSkillSpector = () => undefined
  state.resolveManagedZizmor = () => undefined
  state.spawnCalls.length = 0
  state.spawnHandler = async () => ({ code: 0, stderr: '', stdout: '' })
  state.which = async () => undefined
  state.withFilteredTlsChildEnv = async fn => fn({ MOCK_TLS: '1' })
}

function setArgv(t: test.TestContext, argv: string[]): void {
  const prevArgv = process.argv
  process.argv = argv
  t.after(() => {
    process.argv = prevArgv
  })
}

function cleanSkillReport(): string {
  return JSON.stringify({
    analysis_completeness: { is_complete: true },
    execution_successful: true,
    issues: [],
  })
}

function findingSkillReport(title = 'Unsafe script'): string {
  return JSON.stringify({
    analysis_completeness: { is_complete: true },
    execution_successful: true,
    issues: [
      {
        description: 'Avoid shell execution',
        file_path: 'SKILL.md',
        line_number: 4,
        rule_id: 'skill-exec',
        severity: 'HIGH',
        title,
      },
    ],
  })
}

test('entrypoint guard registers main runner with SCRIPT_META and executes main', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'native')
  assert.match(entry.meta.describe, /AgentShield, Zizmor, SkillSpector/)
  assert.match(entry.meta.help, /--json/)

  setArgv(t, ['node', 'security.mts', '--json'])
  await entry.fn()

  assert.equal(process.exitCode, undefined)
  assert.equal(state.logs.length, 1)
  assert.deepEqual(JSON.parse(state.logs[0]!.message), {
    byTool: {},
    findings: [],
    skipped: ['agentshield', 'zizmor', 'skillspector'],
  })
})

test('parseBrewVulnsJson handles valid, unfixed, malformed, and non-object inputs', () => {
  assert.deepEqual(securityModule.parseBrewVulnsJson('{bad json'), {
    findings: [],
    malformed: true,
    skippedFormulae: [],
  })
  assert.deepEqual(securityModule.parseBrewVulnsJson('null'), {
    findings: [],
    malformed: true,
    skippedFormulae: [],
  })
  assert.deepEqual(securityModule.parseBrewVulnsJson('{"findings":"no"}'), {
    findings: [],
    malformed: true,
    skippedFormulae: [],
  })
  assert.deepEqual(
    securityModule.parseBrewVulnsJson(
      JSON.stringify({
        findings: [null],
        skipped_formulae: ['openssl'],
      }),
    ),
    {
      findings: [],
      malformed: true,
      skippedFormulae: ['openssl'],
    },
  )
  assert.deepEqual(
    securityModule.parseBrewVulnsJson(
      JSON.stringify({
        findings: [{ formula: 'curl', patched: 'no', vulnerabilities: [] }],
        skipped_formulae: [],
      }),
    ),
    {
      findings: [],
      malformed: true,
      skippedFormulae: [],
    },
  )
  assert.deepEqual(
    securityModule.parseBrewVulnsJson(
      JSON.stringify({
        findings: [
          {
            formula: 'curl',
            patched: [],
            vulnerabilities: ['bad'],
          },
        ],
        skipped_formulae: [],
      }),
    ),
    {
      findings: [],
      malformed: true,
      skippedFormulae: [],
    },
  )
  assert.deepEqual(
    securityModule.parseBrewVulnsJson(
      JSON.stringify({
        findings: [
          {
            formula: 'curl',
            patched: [],
            vulnerabilities: [
              {
                fixed_versions: [123],
                id: 'CVE-1',
                severity: 'high',
                summary: 'bad',
              },
            ],
          },
        ],
        skipped_formulae: [],
      }),
    ),
    {
      findings: [],
      malformed: true,
      skippedFormulae: [],
    },
  )

  const parsed = securityModule.parseBrewVulnsJson(
    JSON.stringify({
      findings: [
        {
          formula: 'openssl',
          patched: [],
          vulnerabilities: [
            {
              fixed_versions: ['3.4.1', '3.4.2'],
              id: 'CVE-2026-0001',
              severity: 'HIGH',
              summary: 'Buffer issue',
            },
            {
              fixed_versions: [],
              id: 'CVE-2026-0002',
              severity: 'LOW',
              summary: 'Info leak',
            },
          ],
        },
      ],
      skipped_formulae: ['custom/tap/tool'],
    }),
  )
  assert.equal(parsed.malformed, false)
  assert.deepEqual(parsed.skippedFormulae, ['custom/tap/tool'])
  assert.deepEqual(parsed.findings, [
    {
      advisoryId: 'CVE-2026-0001',
      file: '.config/repo/Brewfile',
      fixedVersions: ['3.4.1', '3.4.2'],
      formula: 'openssl',
      message: 'Buffer issue; fixed in 3.4.1, 3.4.2',
      rule: 'CVE-2026-0001',
      severity: 'HIGH',
      summary: 'Buffer issue',
      tool: 'brew-vulns',
    },
    {
      advisoryId: 'CVE-2026-0002',
      file: '.config/repo/Brewfile',
      fixedVersions: [],
      formula: 'openssl',
      message: 'Info leak; no fixed version published',
      rule: 'CVE-2026-0002',
      severity: 'LOW',
      summary: 'Info leak',
      tool: 'brew-vulns',
    },
  ])
})

test('zizmor helpers and parseZizmorJson handle primary, fallback, ignored, and malformed entries', () => {
  assert.equal(securityModule.readZizmorSeverity({}), undefined)
  assert.equal(
    securityModule.readZizmorSeverity({ determinations: null }),
    undefined,
  )
  assert.equal(
    securityModule.readZizmorSeverity({ determinations: { severity: 42 } }),
    undefined,
  )
  assert.equal(
    securityModule.readZizmorSeverity({
      determinations: { severity: 'High' },
    }),
    'High',
  )

  assert.equal(
    securityModule.findPrimaryZizmorLocation({ locations: 'not-array' }),
    undefined,
  )
  const secondary = { symbolic: { kind: 'Related' } }
  const primary = { symbolic: { kind: 'Primary' } }
  assert.equal(
    securityModule.findPrimaryZizmorLocation({
      locations: [null, secondary, primary],
    }),
    primary,
  )
  assert.equal(
    securityModule.findPrimaryZizmorLocation({ locations: [secondary] }),
    secondary,
  )

  assert.deepEqual(securityModule.readZizmorFileAndLine({}), {
    file: undefined,
    line: undefined,
  })
  assert.deepEqual(
    securityModule.readZizmorFileAndLine({
      concrete: { location: { start_point: { row: 9 } } },
      symbolic: { key: { Local: { given_path: '.github/workflows/ci.yml' } } },
    }),
    {
      file: '.github/workflows/ci.yml',
      line: 10,
    },
  )

  assert.deepEqual(securityModule.toZizmorFinding({ ident: 'unpinned-uses' }), {
    file: undefined,
    line: undefined,
    message: 'unpinned-uses',
    rule: 'unpinned-uses',
    severity: undefined,
    tool: 'zizmor',
  })
  assert.deepEqual(securityModule.toZizmorFinding({}), {
    file: undefined,
    line: undefined,
    message: '',
    rule: undefined,
    severity: undefined,
    tool: 'zizmor',
  })

  assert.deepEqual(securityModule.parseZizmorJson('{bad'), [])
  assert.deepEqual(securityModule.parseZizmorJson('{}'), [])
  assert.deepEqual(
    securityModule.parseZizmorJson(
      JSON.stringify([
        null,
        'str',
        { ident: 'ignored-rule', ignored: true },
        {
          desc: 'Action is not pinned to a full commit SHA',
          determinations: { severity: 'Medium' },
          ident: 'unpinned-uses',
          locations: [
            {
              concrete: { location: { start_point: { row: 4 } } },
              symbolic: {
                key: { Local: { given_path: '.github/workflows/release.yml' } },
                kind: 'Primary',
              },
            },
          ],
        },
      ]),
    ),
    [
      {
        file: '.github/workflows/release.yml',
        line: 5,
        message: 'Action is not pinned to a full commit SHA',
        rule: 'unpinned-uses',
        severity: 'Medium',
        tool: 'zizmor',
      },
    ],
  )
})

test('parseAgentshieldOutput parses Pattern A, Pattern B, raw fallback, and blank lines', () => {
  const input = [
    '',
    '   ',
    'Detected: HIGH — prompt-injection: Untrusted input   .claude/CLAUDE.md:14',
    'Detected: MEDIUM - perm-wild: Broad bash allowance',
    '[LOW] .claude/settings.json:8: Missing deny rule',
    'Unstructured scanner warning',
  ].join('\r\n')

  assert.deepEqual(securityModule.parseAgentshieldOutput(input), [
    {
      file: '.claude/CLAUDE.md',
      line: 14,
      message: 'Untrusted input',
      rule: 'prompt-injection',
      severity: 'HIGH',
      tool: 'agentshield',
    },
    {
      file: undefined,
      line: undefined,
      message: 'Broad bash allowance',
      rule: 'perm-wild',
      severity: 'MEDIUM',
      tool: 'agentshield',
    },
    {
      file: '.claude/settings.json',
      line: 8,
      message: 'Missing deny rule',
      severity: 'LOW',
      tool: 'agentshield',
    },
    {
      message: 'Unstructured scanner warning',
      tool: 'agentshield',
    },
  ])

  // JSON output mode with findings, fallback fields, and skipped invalid entries.
  const jsonInput = JSON.stringify({
    findings: [
      null,
      'not-an-object',
      { message: '' },
      { message: 123 },
      {
        file: '.claude/settings.json',
        line: 12,
        message: 'Overbroad allow rule',
        rule: 'perm-broad',
        severity: 'HIGH',
      },
      {
        id: 'sec-key',
        title: 'Hardcoded token',
      },
      {
        description: 'Prompt injection vector',
        ruleId: 'prompt-inj',
      },
    ],
  })
  assert.deepEqual(securityModule.parseAgentshieldOutput(jsonInput), [
    {
      file: '.claude/settings.json',
      line: 12,
      message: 'Overbroad allow rule',
      rule: 'perm-broad',
      severity: 'HIGH',
      tool: 'agentshield',
    },
    {
      file: undefined,
      line: undefined,
      message: 'Hardcoded token',
      rule: 'sec-key',
      severity: undefined,
      tool: 'agentshield',
    },
    {
      file: undefined,
      line: undefined,
      message: 'Prompt injection vector',
      rule: 'prompt-inj',
      severity: undefined,
      tool: 'agentshield',
    },
  ])

  // JSON object without a findings array falls through to the line parser.
  assert.deepEqual(securityModule.parseAgentshieldOutput('{"status":"ok"}'), [
    { message: '{"status":"ok"}', tool: 'agentshield' },
  ])

  // Malformed JSON starting with '{' falls through to the line parser.
  assert.deepEqual(securityModule.parseAgentshieldOutput('{not-valid-json'), [
    { message: '{not-valid-json', tool: 'agentshield' },
  ])
})

test('scanWithSecurityTool handles missing binaries, JSON capture, and streaming failures', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  const envelope = { byTool: {}, findings: [], skipped: [] }

  assert.equal(
    await securityModule.scanWithSecurityTool({
      captureJson: false,
      envelope,
      scanner: {
        binary: 'demo-tool',
        parse: () => [],
        resolve: () => undefined,
        run: async () => ({ code: 0, rawStdout: '', stderr: '', stdout: '' }),
      },
    }),
    'ok',
  )
  assert.deepEqual(envelope.skipped, ['demo-tool'])
  assert.match(state.logs[0]!.message, /demo-tool not installed/)

  state.logs.length = 0
  assert.equal(
    await securityModule.scanWithSecurityTool({
      captureJson: true,
      envelope,
      scanner: {
        binary: 'demo-json',
        parse: out => [{ message: out.trim(), tool: 'demo-json' }],
        resolve: async () => ({ argsPrefix: ['--flag'], command: '/bin/demo' }),
        run: async config => ({
          code: 2,
          rawStdout: `${config.executable}:${config.argsPrefix.join(',')}`,
          stderr: '',
          stdout: `${config.executable}:${config.argsPrefix.join(',')}`,
        }),
      },
    }),
    'ok',
  )
  assert.deepEqual(envelope.byTool['demo-json'], { code: 2, count: 1 })
  assert.equal(envelope.findings[0]!.message, '/bin/demo:--flag')

  assert.equal(
    await securityModule.scanWithSecurityTool({
      captureJson: false,
      envelope,
      scanner: {
        binary: 'demo-fail',
        parse: () => [],
        resolve: () => ({ argsPrefix: [], command: '/bin/fail' }),
        run: async () => ({ code: 3, rawStdout: '', stderr: '', stdout: '' }),
      },
    }),
    'failed',
  )
  assert.equal(process.exitCode, 3)
})

test('main in streaming mode stops on agentshield failure and runs full pipeline when healthy', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  setArgv(t, ['node', 'security.mts'])
  state.resolveManagedAgentShield = () => ({
    argsPrefix: ['/dlx/agentshield.js'],
    command: '/usr/bin/node',
  })
  state.resolveManagedZizmor = () => ({
    argsPrefix: [],
    command: '/rack/zizmor',
  })
  state.spawnHandler = async call => {
    if (call.command === '/usr/bin/node') {
      throw { code: 4, stderr: 'bad', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: '' }
  }

  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 4)
  assert.equal(state.spawnCalls.length, 1)

  process.exitCode = undefined
  resetState()
  state.isWin32 = () => true
  state.resolveManagedAgentShield = () => ({
    argsPrefix: ['/dlx/agentshield.js'],
    command: '/usr/bin/node',
  })
  state.resolveManagedZizmor = () => ({
    argsPrefix: [],
    command: '/rack/zizmor',
  })
  state.resolveManagedSkillSpector = () => ({
    argsPrefix: ['run', 'skillspector'],
    command: '/rack/uv',
  })
  state.discoverSkillDirectories = async () => ({
    directories: [
      '/mock-repo/.claude/skills/alpha',
      '/mock-repo/.claude/skills/beta',
    ],
    incomplete: [],
  })
  state.spawnHandler = async call => {
    if (call.command === '/rack/uv') {
      if (call.args.includes('/mock-repo/.claude/skills/alpha')) {
        return {
          code: 2,
          stderr: '',
          stdout: findingSkillReport('Alpha issue'),
        }
      }
      return { code: 0, stderr: '', stdout: cleanSkillReport() }
    }
    return { code: 0, stderr: '', stdout: '' }
  }

  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 2)
  assert.deepEqual(state.spawnCalls[0]!.args, ['/dlx/agentshield.js', 'scan'])
  assert.equal(state.spawnCalls[0]!.options['shell'], true)
  assert.deepEqual(state.spawnCalls[1]!.args, ['.github/'])
  assert.equal(
    (state.spawnCalls[1]!.options['env'] as NodeJS.ProcessEnv)['MOCK_TLS'],
    '1',
  )
  assert.ok(
    state.logs.some(l => l.message.includes('SkillSpector scans 2/2 skills')),
  )
  assert.equal(
    (state.spawnCalls[2]!.options['env'] as NodeJS.ProcessEnv)[
      'VOWEN_TEST_FLAG'
    ],
    '1',
  )
})

test('main rethrows unexpected spawn errors that lack an exit code', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  setArgv(t, ['node', 'security.mts', '--json'])
  state.resolveManagedAgentShield = () => ({
    argsPrefix: [],
    command: '/bin/agentshield',
  })
  state.spawnHandler = async () => {
    throw new Error('unexpected spawn failure')
  }

  await assert.rejects(
    () => state.runMainCalls[0]!.fn(),
    /unexpected spawn failure/,
  )
})

test('main --json mode covers brew-vulns rejections, incomplete scans, summary printing, and exit codes', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  t.after(() => {
    process.exitCode = prevExitCode
    resetState()
  })

  setArgv(t, ['node', 'security.mts', '--json'])

  // 1. Brewfile present, brew missing on PATH -> skipped.
  state.existsSync = p => p === '.config/repo/Brewfile'
  state.which = async () => undefined
  await state.runMainCalls[0]!.fn()
  let envelope = JSON.parse(state.logs.at(-1)!.message)
  assert.deepEqual(envelope.skipped, [
    'agentshield',
    'zizmor',
    'brew-vulns',
    'skillspector',
  ])
  assert.equal(process.exitCode, undefined)

  // 2. Brew --version unreadable and failing with null code -> fallback exit code 1.
  resetState()
  process.exitCode = undefined
  state.existsSync = () => true
  state.which = async () => '/opt/homebrew/bin/brew'
  state.spawnHandler = async () => {
    throw { code: null, stderr: 'err', stdout: 'not-a-version' }
  }
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.logs.some(l => l.message.includes('Saw an unreadable version')),
  )

  // 3. Brew --version outdated (6.9.0) with code 0 -> rejected with code 1.
  resetState()
  process.exitCode = undefined
  state.existsSync = () => true
  state.which = async () => '/opt/homebrew/bin/brew'
  state.spawnHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: 'Homebrew 6.9.0\n',
  })
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 1)
  assert.ok(state.logs.some(l => l.message.includes('Saw 6.9.0')))

  // 4. Brew vulns malformed JSON with code 2 -> incomplete scan logged, exitCode 2.
  resetState()
  process.exitCode = undefined
  state.existsSync = () => true
  state.which = async () => '/opt/homebrew/bin/brew'
  state.spawnHandler = async call => {
    if (call.args[0] === '--version') {
      return { code: 0, stderr: '', stdout: 'Homebrew 7.0.0\n' }
    }
    return { code: 2, stderr: '', stdout: '{not-json' }
  }
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 2)
  assert.ok(state.logs.some(l => l.message.includes('Saw malformed JSON')))

  // 5. Brew vulns with findings + skipped formulae, zizmor, agentshield, skillspector (all clean except findings).
  resetState()
  process.exitCode = undefined
  state.existsSync = () => true
  state.which = async () => '/opt/homebrew/bin/brew'
  state.resolveManagedAgentShield = () => ({
    argsPrefix: [],
    command: '/bin/agentshield',
  })
  state.resolveManagedZizmor = () => ({
    argsPrefix: [],
    command: '/bin/zizmor',
  })
  state.resolveManagedSkillSpector = () => ({
    argsPrefix: [],
    command: '/bin/skillspector',
  })
  state.discoverSkillDirectories = async () => ({
    directories: ['/mock-repo/.claude/skills/gamma'],
    incomplete: [],
  })
  state.spawnHandler = async call => {
    if (call.command === '/bin/agentshield') {
      return {
        code: 0,
        stderr: '',
        stdout: 'raw warning without file or rule or severity\n',
      }
    }
    if (call.command === '/bin/zizmor') {
      assert.deepEqual(call.args, ['--format', 'json', '.github/'])
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify([
          {
            desc: 'Template injection',
            determinations: { severity: 'High' },
            ident: 'template-injection',
            locations: [
              {
                concrete: { location: { start_point: { row: 11 } } },
                symbolic: {
                  key: { Local: { given_path: '.github/workflows/build.yml' } },
                  kind: 'Primary',
                },
              },
            ],
          },
        ]),
      }
    }
    if (call.command === 'brew' && call.args[0] === '--version') {
      return { code: 0, stderr: '', stdout: 'Homebrew 7.1.0\n' }
    }
    if (call.command === 'brew' && call.args[0] === 'vulns') {
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          findings: [
            {
              formula: 'git',
              patched: [],
              vulnerabilities: [
                {
                  fixed_versions: ['2.49.1'],
                  id: 'CVE-2026-9999',
                  severity: 'HIGH',
                  summary: 'Submodule check bypass',
                },
              ],
            },
          ],
          skipped_formulae: ['untrusted/tap/pkg'],
        }),
      }
    }
    return { code: 0, stderr: '', stdout: cleanSkillReport() }
  }
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.logs.some(l =>
      l.message.includes('Saw unscanned formulae: untrusted/tap/pkg'),
    ),
  )
  assert.ok(
    state.logs.some(l => l.message.includes('agentshield findings (1):')),
  )
  assert.ok(state.logs.some(l => l.message.includes('zizmor findings (1):')))
  assert.ok(
    state.logs.some(l => l.message.includes('brew-vulns findings (1):')),
  )

  // 6. All tools pass with 0 findings + brew clean + skillspector findings when code=0 triggers anyNonzero -> exitCode 1.
  resetState()
  process.exitCode = undefined
  state.existsSync = () => true
  state.which = async () => '/opt/homebrew/bin/brew'
  state.resolveManagedSkillSpector = () => ({
    argsPrefix: [],
    command: '/bin/skillspector',
  })
  state.discoverSkillDirectories = async () => ({
    directories: ['/mock-repo/.claude/skills/delta'],
    incomplete: [],
  })
  state.spawnHandler = async call => {
    if (call.command === 'brew' && call.args[0] === '--version') {
      return { code: 0, stderr: '', stdout: 'Homebrew 7.2.0\n' }
    }
    if (call.command === 'brew' && call.args[0] === 'vulns') {
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({ findings: [], skipped_formulae: [] }),
      }
    }
    return { code: 0, stderr: '', stdout: findingSkillReport('Delta issue') }
  }
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 1)
  envelope = JSON.parse(state.logs.at(-1)!.message)
  assert.deepEqual(envelope.byTool['brew-vulns'], { code: 0, count: 0 })
  assert.deepEqual(envelope.byTool['skillspector'], { code: 1, count: 1 })
})

test('runSkillSpector records passing receipts and skips unchanged skills on subsequent runs', async t => {
  const prevExitCode = process.exitCode
  process.exitCode = undefined
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-sec-receipts-'))
  const tmpSkill = path.join(tmpHome, 'skills', 'clean-skill')
  mkdirSync(tmpSkill, { recursive: true })
  writeFileSync(path.join(tmpSkill, 'SKILL.md'), '# Clean Skill\n')

  const hadVowenHome = Object.prototype.hasOwnProperty.call(
    process.env,
    'VOWEN_HOME',
  )
  const prevVowenHome = process.env['VOWEN_HOME']
  process.env['VOWEN_HOME'] = tmpHome

  t.after(() => {
    process.exitCode = prevExitCode
    if (hadVowenHome) {
      process.env['VOWEN_HOME'] = prevVowenHome
    } else {
      delete process.env['VOWEN_HOME']
    }
    rmSync(tmpHome, { force: true, recursive: true })
    resetState()
  })

  // 1. First streaming run scans the real skill directory and records its receipt.
  resetState()
  setArgv(t, ['node', 'security.mts'])
  state.resolveManagedSkillSpector = () => ({
    argsPrefix: [],
    command: '/bin/skillspector',
  })
  state.discoverSkillDirectories = async () => ({
    directories: [tmpSkill],
    incomplete: [],
  })
  state.spawnHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: cleanSkillReport(),
  })
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.equal(state.spawnCalls.length, 1)

  // 2. Second streaming run finds the cached passing receipt and skips scanning.
  state.logs.length = 0
  state.spawnCalls.length = 0
  await state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.equal(state.spawnCalls.length, 0)
  assert.ok(
    state.logs.some(l =>
      l.message.includes(
        'SkillSpector: all 1 unchanged skills verified in cache; skipped scan.',
      ),
    ),
  )

  // 3. JSON mode also skips unchanged skills silently and reports code 0 / count 0.
  state.logs.length = 0
  state.spawnCalls.length = 0
  setArgv(t, ['node', 'security.mts', '--json'])
  await state.runMainCalls[0]!.fn()
  assert.equal(state.spawnCalls.length, 0)
  const envelope = JSON.parse(state.logs.at(-1)!.message)
  assert.deepEqual(envelope.byTool['skillspector'], { code: 0, count: 0 })

  // 4. --all bypasses the passing-skill receipt cache and re-scans.
  state.logs.length = 0
  state.spawnCalls.length = 0
  setArgv(t, ['node', 'security.mts', '--all'])
  await state.runMainCalls[0]!.fn()
  assert.equal(state.spawnCalls.length, 1)
})
