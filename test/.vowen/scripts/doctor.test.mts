import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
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

import type { DoctorFinding } from '../../../.vowen/scripts/doctor/catalog/gap.mts'
import type { DoctorHookReport } from '../../../.vowen/scripts/doctor/hook-probes.mts'
import type { ScriptResult } from '../../../.vowen/scripts/process/script-result.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'group' | 'groupEnd' | 'info' | 'log' | 'warn'
  message?: string | undefined
}

interface DoctorMockState {
  diagnoseTlsTrustGap?:
    | ((options?: {
        fix?: boolean | undefined
        homeDir?: string | undefined
      }) => Promise<DoctorFinding[]>)
    | undefined
  findApiToken?:
    | (() => Promise<{
        token: string | undefined
        source:
          | 'env'
          | 'keychain'
          | 'one-password'
          | 'secret-manager'
          | undefined
      }>)
    | undefined
  getScriptArgs?: (() => string[]) | undefined
  getVowenDlxDir?: (() => string) | undefined
  isWin32?: (() => boolean) | undefined
  logs: LogEntry[]
  probeXcodeLicense?:
    | (() => Promise<
        { exitCode: number; stderr: string; stdout: string } | undefined
      >)
    | undefined
  readyToLand?:
    | ((argv: readonly string[], cwd: string) => Promise<boolean>)
    | undefined
  repoRoot?: string | undefined
  runDoctorHookProbes?:
    | ((config: { repoRoot: string }) => DoctorHookReport)
    | undefined
  runDoctorResourceProbes?:
    | ((config: {
        args: readonly string[]
        repoRoot: string
      }) => Promise<ScriptResult>)
    | undefined
  runFix?:
    | ((
        command: string,
        args: readonly string[],
        options?: { root?: string | undefined },
      ) => Promise<{ exitCode: number }>)
    | undefined
  runGitHygieneProbes?:
    | ((config: { cwd: string; doFix: boolean }) => DoctorFinding[])
    | undefined
  runWorktreeProbes?:
    | ((config: { cwd: string; doFix: boolean }) => Promise<DoctorFinding[]>)
    | undefined
  setRepoRoot?: ((value: string) => void) | undefined
  spawn?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => Promise<{
        code: number | null
        signal: NodeJS.Signals | null
        stderr: string | Buffer
        stdout: string | Buffer
      }>)
    | undefined
  spawnSync?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        status: number | null
        stderr: string | Buffer | null
        stdout: string | Buffer | null
      })
    | undefined
  whichSync?:
    | ((
        binName: string,
        options?: Record<string, unknown>,
      ) => string | string[] | null)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.doctor.test.mocks')
const mockState: DoctorMockState = { logs: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const DOCTOR_PATH = path.join(SCRIPTS_DIR, 'doctor.mts')
const DOCTOR_URL = pathToFileURL(DOCTOR_PATH).href

const REL_SPECIFIER_FIXUPS = new Map<string, string>([
  ['./doctor-hook-probes.mts', './doctor/hook-probes.mts'],
  ['./doctor-resource-probes.mts', './doctor/resource-probes.mts'],
  ['./doctor-worktree-probes.mts', './doctor/worktree-probes.mts'],
])

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_QUERY = '?doctor-mock=1'

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/script-output.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
const loggerProxy = {
  info(message) { state.logs.push({ level: 'info', message }) },
  log(message) { state.logs.push({ level: 'log', message }) },
  warn(message) { state.logs.push({ level: 'warn', message }) },
  error(message) { state.logs.push({ level: 'error', message }) },
  fail(message) { state.logs.push({ level: 'fail', message }) },
  group() { state.logs.push({ level: 'group' }) },
  groupEnd() { state.logs.push({ level: 'groupEnd' }) },
}
export function getScriptLogger() {
  return loggerProxy
}
export function getScriptArgs(options) {
  return state.getScriptArgs ? state.getScriptArgs() : real.getScriptArgs(options)
}
`,
  ],
  [
    `${scriptUrl('constants/platform.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('constants/platform.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export function isWin32() {
  return state.isWin32 ? state.isWin32() : real.isWin32()
}
`,
  ],
  [
    `${scriptUrl('exe/path/which.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('exe/path/which.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export function whichSync(binName, options) {
  return state.whichSync ? state.whichSync(binName, options) : real.whichSync(binName, options)
}
`,
  ],
  [
    `${scriptUrl('paths/runtime.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('paths/runtime.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export function getVowenDlxDir() {
  return state.getVowenDlxDir ? state.getVowenDlxDir() : real.getVowenDlxDir()
}
`,
  ],
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('process/child-process.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export const isSpawnError = real.isSpawnError
export function spawn(command, args, options) {
  if (!state.spawn) {
    throw new Error('Unexpected unmocked spawn: ' + command)
  }
  return state.spawn(command, args, options)
}
export function spawnSync(command, args, options) {
  if (!state.spawnSync) {
    throw new Error('Unexpected unmocked spawnSync: ' + command)
  }
  return state.spawnSync(command, args, options)
}
`,
  ],
  [
    `${scriptUrl('doctor/tls-trust/gap.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export async function diagnoseTlsTrustGap(options) {
  return state.diagnoseTlsTrustGap ? state.diagnoseTlsTrustGap(options) : []
}
`,
  ],
  [
    `${scriptUrl('setup/security/lib/api-token.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export async function findApiToken(options) {
  return state.findApiToken
    ? state.findApiToken(options)
    : { token: 'test-token', source: 'env' }
}
`,
  ],
  [
    `${scriptUrl('doctor/git/probes.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('doctor/git/probes.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export function runGitHygieneProbes(config) {
  return state.runGitHygieneProbes
    ? state.runGitHygieneProbes(config)
    : real.runGitHygieneProbes(config)
}
`,
  ],
  [
    `${scriptUrl('doctor/hook-probes.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('doctor/hook-probes.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export function runDoctorHookProbes(config) {
  return state.runDoctorHookProbes
    ? state.runDoctorHookProbes(config)
    : real.runDoctorHookProbes(config)
}
`,
  ],
  [
    `${scriptUrl('doctor/resource-probes.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('doctor/resource-probes.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export async function runDoctorResourceProbes(config) {
  return state.runDoctorResourceProbes
    ? state.runDoctorResourceProbes(config)
    : real.runDoctorResourceProbes(config)
}
`,
  ],
  [
    `${scriptUrl('doctor/worktree-probes.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('doctor/worktree-probes.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export async function readyToLand(argv, cwd) {
  return state.readyToLand ? state.readyToLand(argv, cwd) : real.readyToLand(argv, cwd)
}
export async function runWorktreeProbes(config) {
  return state.runWorktreeProbes
    ? state.runWorktreeProbes(config)
    : real.runWorktreeProbes(config)
}
`,
  ],
  [
    `${scriptUrl('setup/xcode-license.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('setup/xcode-license.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export const xcodeLicenseFailure = real.xcodeLicenseFailure
export const xcodeLicenseIsAccepted = real.xcodeLicenseIsAccepted
export async function probeXcodeLicense(options) {
  return state.probeXcodeLicense ? state.probeXcodeLicense(options) : undefined
}
`,
  ],
  [
    `${scriptUrl('fix/run.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export async function runFix(command, args, options) {
  if (!state.runFix) {
    throw new Error('Unexpected unmocked runFix')
  }
  return state.runFix(command, args, options)
}
`,
  ],
  [
    `${scriptUrl('paths.mts')}${MOCK_QUERY}`,
    `
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.doctor.test.mocks')]
export let REPO_ROOT = state.repoRoot ?? real.REPO_ROOT
state.setRepoRoot = value => { REPO_ROOT = value }
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === DOCTOR_URL) {
      const target = REL_SPECIFIER_FIXUPS.get(specifier) ?? specifier
      const resolved = nextResolve(target, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const doctor = await import('../../../.vowen/scripts/doctor.mts')

function resetMocks(): void {
  mockState.diagnoseTlsTrustGap = undefined
  mockState.findApiToken = undefined
  mockState.getScriptArgs = undefined
  mockState.getVowenDlxDir = undefined
  mockState.isWin32 = undefined
  mockState.logs.length = 0
  mockState.probeXcodeLicense = undefined
  mockState.readyToLand = undefined
  mockState.runDoctorHookProbes = undefined
  mockState.runDoctorResourceProbes = undefined
  mockState.runFix = undefined
  mockState.runGitHygieneProbes = undefined
  mockState.runWorktreeProbes = undefined
  mockState.spawn = undefined
  mockState.spawnSync = undefined
  mockState.whichSync = undefined
  process.exitCode = undefined
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-doctor-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeSpawnError(fields: {
  code?: number | string | undefined
  stderr?: string | undefined
  stdout?: string | undefined
}): Error {
  return Object.assign(new Error('spawn failed'), fields)
}

function makeFinding(overrides: Partial<DoctorFinding> = {}): DoctorFinding {
  return {
    fix: 'Fix line',
    fixable: false,
    saw: 'bad state',
    wanted: 'good state',
    what: 'Something failed',
    where: 'some/file',
    ...overrides,
  }
}

test.beforeEach(() => {
  resetMocks()
})

test('printFinding formats finding fields and splits multiline fix lines', () => {
  doctor.printFinding(
    makeFinding({
      fix: 'Line one\nLine two\r\nLine three',
      saw: 'saw-val',
      what: 'what-val',
      where: 'where-val',
    }),
    2,
  )

  assert.deepEqual(mockState.logs, [
    { level: 'error', message: '' },
    { level: 'info', message: 'Finding 3:' },
    { level: 'info', message: '  What:  what-val' },
    { level: 'info', message: '  Where: where-val' },
    { level: 'info', message: '  Saw:   saw-val' },
    { level: 'info', message: 'Fix:' },
    { level: 'group' },
    { level: 'info', message: 'Line one' },
    { level: 'info', message: 'Line two' },
    { level: 'info', message: 'Line three' },
    { level: 'groupEnd' },
  ])
})

test('readPinnedTrufflehogVersion handles missing, valid, incomplete, and malformed configs', t => {
  const dir = makeTempDir(t)
  assert.equal(doctor.readPinnedTrufflehogVersion(dir), undefined)

  const cfgPath = path.join(
    dir,
    '.vowen/scripts/setup/security/external-tools.json',
  )
  mkdirSync(path.dirname(cfgPath), { recursive: true })

  writeFileSync(
    cfgPath,
    JSON.stringify({ tools: { trufflehog: { version: '3.90.0' } } }),
  )
  assert.equal(doctor.readPinnedTrufflehogVersion(dir), '3.90.0')

  writeFileSync(cfgPath, JSON.stringify({ tools: {} }))
  assert.equal(doctor.readPinnedTrufflehogVersion(dir), undefined)

  writeFileSync(cfgPath, '{not valid json')
  assert.equal(doctor.readPinnedTrufflehogVersion(dir), undefined)
})

test('dlxToolCandidates returns empty for absent dir and finds matching binaries one level deep', t => {
  const dir = makeTempDir(t)
  assert.deepEqual(
    doctor.dlxToolCandidates(path.join(dir, 'missing'), 'trufflehog'),
    [],
  )

  const dlxDir = path.join(dir, 'dlx')
  const binA = path.join(dlxDir, 'abc123', 'trufflehog')
  const binB = path.join(dlxDir, 'def456', 'trufflehog')
  mkdirSync(path.dirname(binA), { recursive: true })
  mkdirSync(path.dirname(binB), { recursive: true })
  writeFileSync(binA, '')
  writeFileSync(binB, '')
  writeFileSync(path.join(dlxDir, 'abc123', 'other'), '')

  const found = doctor.dlxToolCandidates(dlxDir, 'trufflehog').toSorted()
  assert.deepEqual(found, [binA, binB].toSorted())
})

test('resolveTrufflehogBinaries handles PATH, dlx deduplication, non-string which, and win32', t => {
  const dir = makeTempDir(t)
  const dlxDir = path.join(dir, 'dlx')
  const posixBin = path.join(dlxDir, 'hash1', 'trufflehog')
  const winBin = path.join(dlxDir, 'hash1', 'trufflehog.exe')
  mkdirSync(path.dirname(posixBin), { recursive: true })
  writeFileSync(posixBin, '')
  writeFileSync(winBin, '')

  mockState.getVowenDlxDir = () => dlxDir
  mockState.isWin32 = () => false
  mockState.whichSync = () => posixBin

  assert.deepEqual(doctor.resolveTrufflehogBinaries(), [posixBin])

  mockState.whichSync = () => '/usr/local/bin/trufflehog'
  assert.deepEqual(doctor.resolveTrufflehogBinaries(), [
    '/usr/local/bin/trufflehog',
    posixBin,
  ])

  mockState.isWin32 = () => true
  mockState.whichSync = () => null
  assert.deepEqual(doctor.resolveTrufflehogBinaries(), [winBin])
})

test('runSecretScan covers missing pin, version mismatch, clean scan, verified spawnError, failed spawnError, and non-spawn error', async t => {
  const dir = makeTempDir(t)
  const missingRes = await doctor.runSecretScan(dir)
  assert.equal(missingRes.length, 1)
  assert.match(missingRes[0]!.what, /TruffleHog/u)

  const cfgPath = path.join(
    dir,
    '.vowen/scripts/setup/security/external-tools.json',
  )
  mkdirSync(path.dirname(cfgPath), { recursive: true })
  writeFileSync(
    cfgPath,
    JSON.stringify({ tools: { trufflehog: { version: '3.90.0' } } }),
  )

  const dlxDir = path.join(dir, 'dlx')
  const binPath = path.join(dlxDir, 'h1', 'trufflehog')
  mkdirSync(path.dirname(binPath), { recursive: true })
  writeFileSync(binPath, '')
  mockState.getVowenDlxDir = () => dlxDir
  mockState.isWin32 = () => false
  mockState.whichSync = () => null

  // Candidate does not match pinned version (including nullish stdout/stderr).
  mockState.spawnSync = () => ({ status: 0, stdout: null, stderr: null })
  const wrongVer = await doctor.runSecretScan(dir)
  assert.equal(wrongVer.length, 1)
  assert.match(wrongVer[0]!.what, /TruffleHog/u)

  // Candidate matches via stderr, clean scan (stdout undefined).
  mockState.spawnSync = () => ({
    status: 0,
    stdout: undefined as unknown as string,
    stderr: 'trufflehog 3.90.0\n',
  })
  mockState.spawn = async () => ({
    code: 0,
    signal: null,
    stdout: undefined as unknown as string,
    stderr: '',
  })
  assert.deepEqual(await doctor.runSecretScan(dir), [])

  // Spawn succeeds with JSONL finding.
  const findingJson = JSON.stringify({
    DetectorName: 'AWS',
    Verified: true,
    SourceMetadata: { Data: { Git: { file: 'secret.txt', line: 4 } } },
  })
  mockState.spawn = async () => ({
    code: 0,
    signal: null,
    stdout: `${findingJson}\n`,
    stderr: '',
  })
  const hitRes = await doctor.runSecretScan(dir)
  assert.equal(hitRes.length, 1)
  assert.match(hitRes[0]!.what, /Secret/iu)

  // TruffleHog exits non-zero (isSpawnError) WITH JSONL findings on stdout.
  mockState.spawn = async () => {
    throw makeSpawnError({ code: 183, stdout: `${findingJson}\n` })
  }
  const spawnErrWithOut = await doctor.runSecretScan(dir)
  assert.equal(spawnErrWithOut.length, 1)
  assert.match(spawnErrWithOut[0]!.what, /Secret/iu)

  // TruffleHog exits non-zero (isSpawnError) WITHOUT stdout.
  mockState.spawn = async () => {
    throw makeSpawnError({ code: 2, stdout: undefined })
  }
  const spawnErrEmpty = await doctor.runSecretScan(dir)
  assert.equal(spawnErrEmpty.length, 1)
  assert.equal(spawnErrEmpty[0]!.what, 'Secret scan failed to complete')

  // Non-spawn error falls back to tool-missing finding.
  mockState.spawn = async () => {
    throw new Error('unexpected failure')
  }
  const nonSpawnErr = await doctor.runSecretScan(dir)
  assert.equal(nonSpawnErr.length, 1)
  assert.match(nonSpawnErr[0]!.what, /TruffleHog/u)
})

test('applyCatalogAndPinGapFixes diagnoses and optionally fixes catalog and pin-shadow gaps', t => {
  const dir = makeTempDir(t)
  const workspaceYamlPath = path.join(dir, 'pnpm-workspace.yaml')
  const pkgPath = path.join(dir, 'packages/app/package.json')
  mkdirSync(path.dirname(pkgPath), { recursive: true })

  const workspaceYaml = [
    'packages:',
    '  - packages/*',
    '',
    'catalog:',
    '  lodash: ^4.17.21',
    '',
  ].join('\n')
  const pkgContent =
    JSON.stringify(
      {
        name: 'app',
        dependencies: {
          lodash: '4.17.20',
          react: 'catalog:',
          unknownPkg: 'catalog:',
        },
      },
      null,
      2,
    ) + '\n'
  const vowenYaml = ['catalog:', '  react: ^19.0.0', ''].join('\n')

  writeFileSync(workspaceYamlPath, workspaceYaml)
  writeFileSync(pkgPath, pkgContent)

  const reportOnly = doctor.applyCatalogAndPinGapFixes({
    cwd: dir,
    doFix: false,
    vowenYaml,
    packageJsons: [{ content: pkgContent, path: 'packages/app/package.json' }],
    workspaceYaml,
    workspaceYamlPath,
  })
  assert.equal(reportOnly.catalogFixCount, 1)
  assert.equal(reportOnly.catalogFixed, false)
  // Fixable react + unfixable unknownPkg + fixable lodash shadow = 3 findings.
  assert.equal(reportOnly.findings.length, 3)

  const fixed = doctor.applyCatalogAndPinGapFixes({
    cwd: dir,
    doFix: true,
    vowenYaml,
    packageJsons: [{ content: pkgContent, path: 'packages/app/package.json' }],
    workspaceYaml,
    workspaceYamlPath,
  })
  assert.equal(fixed.catalogFixCount, 1)
  assert.equal(fixed.catalogFixed, true)
  // Only the unfixable unknownPkg remains.
  assert.equal(fixed.findings.length, 1)
  assert.match(fixed.findings[0]!.what, /unknownPkg/u)

  assert.match(readFileSync(workspaceYamlPath, 'utf8'), /'react': \^19\.0\.0/u)
  assert.match(readFileSync(pkgPath, 'utf8'), /"lodash": "catalog:"/u)

  // Clean workspace: no fixes, no findings.
  const cleanWorkspace = ['catalog:', '  react: ^19.0.0', ''].join('\n')
  const cleanPkg = JSON.stringify({ dependencies: { react: 'catalog:' } })
  const cleanRes = doctor.applyCatalogAndPinGapFixes({
    cwd: dir,
    doFix: true,
    vowenYaml,
    packageJsons: [{ content: cleanPkg, path: 'package.json' }],
    workspaceYaml: cleanWorkspace,
    workspaceYamlPath,
  })
  assert.equal(cleanRes.catalogFixCount, 0)
  assert.equal(cleanRes.catalogFixed, false)
  assert.deepEqual(cleanRes.findings, [])
})

test('diagnoseWorkspaceFileDrift detects lockfile drift and reports or fixes Brewfile drift', t => {
  const dir = makeTempDir(t)
  const workspaceYaml = ['catalog:', '  oxfmt: 0.80.0', ''].join('\n')

  // No lockfile and no Brewfile -> empty.
  assert.deepEqual(
    doctor.diagnoseWorkspaceFileDrift({
      cwd: dir,
      doFix: false,
      workspaceYaml,
    }),
    [],
  )

  // Add drifted pnpm-lock.yaml and drifted Brewfile.
  writeFileSync(
    path.join(dir, 'pnpm-lock.yaml'),
    [
      'lockfileVersion: "9.0"',
      'catalogs:',
      '  default:',
      '    oxfmt:',
      '      specifier: 0.79.0',
      '      version: 0.79.0',
      '',
    ].join('\n'),
  )
  const brewfile = path.join(dir, '.config', 'repo', 'Brewfile')
  mkdirSync(path.dirname(brewfile), { recursive: true })
  writeFileSync(brewfile, '# stale brewfile\n')

  const findingsReport = doctor.diagnoseWorkspaceFileDrift({
    cwd: dir,
    doFix: false,
    workspaceYaml,
  })
  assert.equal(findingsReport.length, 2)
  assert.match(findingsReport[0]!.what, /Lockfile catalog drift/u)
  assert.match(findingsReport[1]!.what, /Brewfile drifted/u)

  const findingsFixed = doctor.diagnoseWorkspaceFileDrift({
    cwd: dir,
    doFix: true,
    workspaceYaml,
  })
  assert.equal(findingsFixed.length, 1)
  assert.match(findingsFixed[0]!.what, /Lockfile catalog drift/u)
  assert.notEqual(readFileSync(brewfile, 'utf8'), '# stale brewfile\n')
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message?.includes('regenerated Brewfile'),
    ),
  )
})

test('probeInstallSoakWindow handles success, empty spawn error, soak violations, non-soak error, and non-spawn error', async () => {
  mockState.isWin32 = () => false
  mockState.spawn = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
  assert.deepEqual(await doctor.probeInstallSoakWindow(), [])

  mockState.isWin32 = () => true
  mockState.spawn = async (_cmd, _args, options) => {
    assert.equal(options?.['shell'], true)
    throw makeSpawnError({ code: 1, stderr: undefined, stdout: undefined })
  }
  assert.deepEqual(await doctor.probeInstallSoakWindow(), [])

  mockState.spawn = async () => {
    throw makeSpawnError({
      code: 1,
      stderr:
        'ERR_PNPM_NO_MATURE_MATCHING_VERSION\n  foo@1.2.3 was published at 2026-11-28, within the minimumReleaseAge cutoff',
      stdout: '',
    })
  }
  const soakFindings = await doctor.probeInstallSoakWindow()
  assert.equal(soakFindings.length, 1)
  assert.match(soakFindings[0]!.what, /Soak-window install failure/u)

  mockState.spawn = async () => {
    throw makeSpawnError({ code: 1, stderr: '', stdout: 'network timeout' })
  }
  const nonSoakFindings = await doctor.probeInstallSoakWindow()
  assert.equal(nonSoakFindings.length, 1)
  assert.equal(
    nonSoakFindings[0]!.what,
    'pnpm install probe failed (non-soak error)',
  )

  mockState.spawn = async () => {
    throw new Error('plain boom')
  }
  const plainErrFindings = await doctor.probeInstallSoakWindow()
  assert.equal(plainErrFindings.length, 1)
  assert.match(plainErrFindings[0]!.saw, /plain boom/u)
})

test('reportDoctorFindings handles empty findings, --fix hint, and suppressed hint', () => {
  doctor.reportDoctorFindings({
    catalogFixCount: 0,
    doFix: false,
    findings: [],
  })
  assert.deepEqual(mockState.logs, [
    { level: 'info', message: 'Vowen doctor: no issues found.' },
  ])

  mockState.logs.length = 0
  doctor.reportDoctorFindings({
    catalogFixCount: 1,
    doFix: false,
    findings: [makeFinding()],
  })
  assert.ok(
    mockState.logs.some(
      l => l.level === 'info' && l.message?.includes('--fix'),
    ),
  )

  mockState.logs.length = 0
  doctor.reportDoctorFindings({
    catalogFixCount: 1,
    doFix: true,
    findings: [makeFinding()],
  })
  assert.equal(
    mockState.logs.some(
      l => l.level === 'info' && l.message?.includes('--fix'),
    ),
    false,
  )
})

test('diagnoseXcodeLicense handles undefined, accepted, and rejected probes', async () => {
  assert.deepEqual(await doctor.diagnoseXcodeLicense(), [])
  assert.deepEqual(
    await doctor.diagnoseXcodeLicense({
      probe: async () => ({ exitCode: 0, stdout: '/usr/bin/git', stderr: '' }),
    }),
    [],
  )
  const failed = await doctor.diagnoseXcodeLicense({
    probe: async () => ({
      exitCode: 69,
      stdout: '',
      stderr: 'You have not agreed to the Xcode license agreements',
    }),
  })
  assert.equal(failed.length, 1)
  assert.equal(failed[0]!.what, 'Xcode license blocks developer tools')
})

test('main handles --hooks outcomes, conflicts, --resources, unknown args, --fix delegation, and not-ready / missing workspace', async t => {
  const dir = makeTempDir(t)
  mockState.setRepoRoot?.(dir)

  // --hooks with combined flag throws.
  await assert.rejects(
    () => doctor.main({ args: ['--hooks', '--fix'], root: dir }),
    /cannot be combined with other flags/u,
  )

  const hookCases: Array<{
    expectedExit: 0 | 1
    outcome: DoctorHookReport['outcome']
  }> = [
    { outcome: 'bundle-missing', expectedExit: 1 },
    { outcome: 'identity-missing', expectedExit: 1 },
    { outcome: 'empty-or-unverified', expectedExit: 0 },
    { outcome: 'records-read', expectedExit: 0 },
  ]
  for (const hc of hookCases) {
    process.exitCode = undefined
    const res = await doctor.main({
      args: ['--hooks'],
      root: dir,
      runHookProbes: () => ({
        bundlePresent: hc.outcome !== 'bundle-missing',
        configuredAdapterTimeoutMs: 5000,
        event: 'PreToolUse',
        identityPresent: hc.outcome !== 'identity-missing',
        outcome: hc.outcome,
        parserElapsedMs: 1,
        recordCount: hc.outcome === 'records-read' ? 2 : 0,
        rolloutBytes: undefined,
      }),
    })
    assert.equal(res.exitCode, hc.expectedExit)
    assert.equal(process.exitCode, hc.expectedExit)
  }

  // --hooks using default runDoctorHookProbes (mocked via registerHooks).
  mockState.runDoctorHookProbes = () => ({
    bundlePresent: true,
    configuredAdapterTimeoutMs: 5000,
    event: 'PreToolUse',
    identityPresent: true,
    outcome: 'records-read',
    parserElapsedMs: 0,
    recordCount: 1,
    rolloutBytes: 10,
  })
  const defaultHooks = await doctor.main({ args: ['--hooks'], root: dir })
  assert.equal(defaultHooks.exitCode, 0)

  // --resources with injected runResourceProbes and with default fallback.
  const resInjected = await doctor.main({
    args: ['--resources'],
    root: dir,
    runResourceProbes: async () => ({ data: { ok: true }, exitCode: 1 }),
  })
  assert.equal(resInjected.exitCode, 1)
  assert.equal(process.exitCode, 1)

  mockState.runDoctorResourceProbes = async () => ({
    data: { ok: true },
    exitCode: 0,
  })
  const resDefault = await doctor.main({ args: ['--resources'], root: dir })
  assert.equal(resDefault.exitCode, 0)

  // Unknown argument throws.
  await assert.rejects(
    () => doctor.main({ args: ['--nope'], root: dir }),
    /Unknown doctor argument: --nope/u,
  )

  // --fix without --from-fix delegates to options.runFix or dynamic import.
  const delegatedInjected = await doctor.main({
    args: ['--fix'],
    root: dir,
    runFix: async () => ({ exitCode: 1 }),
  })
  assert.equal(delegatedInjected.exitCode, 1)
  assert.deepEqual(
    (delegatedInjected.data as { delegated: boolean }).delegated,
    true,
  )

  mockState.runFix = async () => ({ exitCode: 0 })
  const delegatedDefault = await doctor.main({ args: ['--fix'], root: dir })
  assert.equal(delegatedDefault.exitCode, 0)

  // readyToLand returning false stops early.
  mockState.readyToLand = async () => false
  const notReady = await doctor.main({
    args: ['--await-quiescent'],
    root: dir,
  })
  assert.equal(notReady.exitCode, 1)
  assert.equal((notReady.data as { status: string }).status, 'not-ready')

  // Missing pnpm-workspace.yaml stops early.
  mockState.readyToLand = async () => true
  const noWorkspace = await doctor.main({ args: [], root: dir })
  assert.equal(noWorkspace.exitCode, 1)
  assert.equal(
    (noWorkspace.data as { status: string }).status,
    'workspace-missing',
  )
})

test('main runs full diagnostic pass across clean and finding-producing workspaces', async t => {
  // 1a. No root package.json, no packages: list, and missing vowenYaml -> reports Vowen catalog file missing.
  const cleanDir = makeTempDir(t)
  mockState.setRepoRoot?.(cleanDir)
  mockState.getScriptArgs = () => []
  writeFileSync(path.join(cleanDir, 'pnpm-workspace.yaml'), 'catalog:\n')

  const missingVowenResult = await doctor.main()
  assert.equal(missingVowenResult.exitCode, 1)
  assert.equal(
    (missingVowenResult.data as { findings: DoctorFinding[] }).findings[0]
      ?.what,
    'Vowen catalog file missing',
  )

  // 1b. Adding .config/vowen/pnpm-workspace.vowen.yaml yields a completely clean pass.
  const sharedVowenPath = path.join(
    cleanDir,
    '.config/vowen/pnpm-workspace.vowen.yaml',
  )
  mkdirSync(path.dirname(sharedVowenPath), { recursive: true })
  writeFileSync(sharedVowenPath, 'catalog:\n')
  const cleanResult = await doctor.main()
  assert.deepEqual(cleanResult, { data: { findings: [] }, exitCode: 0 })

  // 2. Full pass with packages, !excludes, root package.json, vowenYaml, --fix + --from-fix, --probe-install, --probe-secrets, and all probe findings.
  const fullDir = makeTempDir(t)
  writeFileSync(
    path.join(fullDir, 'pnpm-workspace.yaml'),
    [
      'packages:',
      '  - packages/*',
      '  - "!packages/ignored"',
      '',
      'catalog:',
      '  zod: ^3.23.0',
      '',
    ].join('\n'),
  )
  writeFileSync(
    path.join(fullDir, 'pnpm-workspace.vowen.yaml'),
    ['catalog:', '  react: ^19.0.0', ''].join('\n'),
  )
  writeFileSync(
    path.join(fullDir, 'package.json'),
    JSON.stringify({ name: 'root', dependencies: { react: 'catalog:' } }),
  )
  mkdirSync(path.join(fullDir, 'packages/app'), { recursive: true })
  writeFileSync(
    path.join(fullDir, 'packages/app/package.json'),
    JSON.stringify({ name: 'app', dependencies: { zod: '3.22.0' } }),
  )
  mkdirSync(path.join(fullDir, 'packages/ignored'), { recursive: true })
  writeFileSync(
    path.join(fullDir, 'packages/ignored/package.json'),
    JSON.stringify({ name: 'ignored', dependencies: { bad: 'catalog:' } }),
  )

  mockState.diagnoseTlsTrustGap = async () => [makeFinding({ what: 'tls-gap' })]
  mockState.runGitHygieneProbes = () => [makeFinding({ what: 'git-gap' })]
  mockState.runWorktreeProbes = async () => [
    makeFinding({ what: 'worktree-gap' }),
  ]
  mockState.findApiToken = async () => ({ token: undefined, source: undefined })
  mockState.spawn = async () => ({
    code: 0,
    signal: null,
    stdout: '',
    stderr: '',
  })
  mockState.whichSync = () => null
  mockState.getVowenDlxDir = () => path.join(fullDir, 'missing-dlx')

  const fullResult = await doctor.main({
    args: ['--fix', '--from-fix', '--probe-install', '--probe-secrets'],
    fromFix: true,
    probeXcode: async () => ({
      exitCode: 69,
      stdout: '',
      stderr: 'license agreement required',
    }),
    root: fullDir,
  })
  assert.equal(fullResult.exitCode, 1)
  assert.equal(process.exitCode, 1)
  const findings = (fullResult.data as { findings: DoctorFinding[] }).findings
  const whats = findings.map(f => f.what)
  assert.ok(whats.includes('tls-gap'))
  assert.ok(whats.includes('Xcode license blocks developer tools'))
  assert.ok(whats.includes('git-gap'))
  assert.ok(whats.includes('worktree-gap'))
  assert.ok(
    whats.includes('Vowen API calls cannot authenticate without a token'),
  )
  assert.ok(whats.some(w => w.includes('TruffleHog')))

  // Also cover keychain and one-password token sources (no token finding).
  for (const source of ['keychain', 'one-password'] as const) {
    mockState.diagnoseTlsTrustGap = async () => []
    mockState.runGitHygieneProbes = () => []
    mockState.runWorktreeProbes = async () => []
    mockState.findApiToken = async () => ({ token: 'tok', source })
    const res = await doctor.main({ args: [], root: fullDir })
    assert.equal(res.exitCode, 0)
  }
})

test('CLI entrypoint runs fail-soft under isMainModule when invoked via node --import registerHooks', t => {
  const dir = makeTempDir(t)
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const doctorUrl = pathToFileURL(${JSON.stringify(DOCTOR_PATH)}).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === doctorUrl) {
      if (specifier === './doctor-hook-probes.mts') return nextResolve('./doctor/hook-probes.mts', context)
      if (specifier === './doctor-resource-probes.mts') return nextResolve('./doctor/resource-probes.mts', context)
      if (specifier === './doctor-worktree-probes.mts') return nextResolve('./doctor/worktree-probes.mts', context)
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, DOCTOR_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'doctor.mts')
})
