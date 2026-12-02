import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { DeliveryCandidate } from '../../../../../.vowen/scripts/git/commit/candidate.mts'
import type { DeliveryRecord } from '../../../../../.vowen/scripts/git/commit/state.mts'
import type { DeliveryRunConfig } from '../../../../../.vowen/scripts/git/commit/transaction/run.mts'
import type { DeliveryPrRoute } from '../../../../../.vowen/scripts/github/pr/run.mts'

interface CommitRunMockState {
  captureDeliveryCandidate?:
    | ((repoRoot: string, paths: readonly string[]) => DeliveryCandidate)
    | undefined
  deliveryGit?:
    | ((repoRoot: string, args: readonly string[]) => string)
    | undefined
  getScriptArgs?: (() => string[]) | undefined
  readDeliveryRecord?: ((id: string) => DeliveryRecord) | undefined
  repoRoot?: string | undefined
  resolveDeliveryPrRoute?:
    | ((config: Record<string, unknown>) => Promise<DeliveryPrRoute>)
    | undefined
  runDelivery?:
    | ((config: DeliveryRunConfig) => Promise<DeliveryRecord>)
    | undefined
  setRepoRoot?: ((value: string) => void) | undefined
  stdoutWrites: string[]
}

const MOCK_KEY = Symbol.for('vowen.git.commit.run.test.mocks')
const mockState: CommitRunMockState = { stdoutWrites: [] }
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const RUN_PATH = path.join(SCRIPTS_DIR, 'git/commit/run.mts')
const TARGET_URL = pathToFileURL(RUN_PATH).href

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const MOCK_BY_REAL_URL = new Map<string, string>([
  [scriptUrl('paths.mts'), 'mock:commit-run-paths'],
  [scriptUrl('process/script-output.mts'), 'mock:commit-run-script-output'],
  [scriptUrl('git/commit/candidate.mts'), 'mock:commit-run-candidate'],
  [scriptUrl('github/pr/run.mts'), 'mock:commit-run-pr'],
  [scriptUrl('git/commit/state.mts'), 'mock:commit-run-state'],
  [scriptUrl('git/commit/transaction/run.mts'), 'mock:commit-run-tx'],
])

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:commit-run-paths',
    `
import * as real from '${scriptUrl('paths.mts')}'
const state = globalThis[Symbol.for('vowen.git.commit.run.test.mocks')]
export let REPO_ROOT = state.repoRoot ?? real.REPO_ROOT
state.setRepoRoot = value => { REPO_ROOT = value }
`,
  ],
  [
    'mock:commit-run-script-output',
    `
import * as real from '${scriptUrl('process/script-output.mts')}'
const state = globalThis[Symbol.for('vowen.git.commit.run.test.mocks')]
export function getScriptArgs(options) {
  return state.getScriptArgs ? state.getScriptArgs() : real.getScriptArgs(options)
}
export function writeScriptStdout(chunk) {
  state.stdoutWrites.push(String(chunk))
  return true
}
`,
  ],
  [
    'mock:commit-run-candidate',
    `
const state = globalThis[Symbol.for('vowen.git.commit.run.test.mocks')]
export function captureDeliveryCandidate(repoRoot, paths) {
  if (!state.captureDeliveryCandidate) {
    throw new Error('Unexpected unmocked captureDeliveryCandidate')
  }
  return state.captureDeliveryCandidate(repoRoot, paths)
}
export function deliveryGit(repoRoot, args) {
  if (!state.deliveryGit) {
    throw new Error('Unexpected unmocked deliveryGit')
  }
  return state.deliveryGit(repoRoot, args)
}
`,
  ],
  [
    'mock:commit-run-pr',
    `
const state = globalThis[Symbol.for('vowen.git.commit.run.test.mocks')]
export async function resolveDeliveryPrRoute(config) {
  if (!state.resolveDeliveryPrRoute) {
    throw new Error('Unexpected unmocked resolveDeliveryPrRoute')
  }
  return state.resolveDeliveryPrRoute(config)
}
`,
  ],
  [
    'mock:commit-run-state',
    `
const state = globalThis[Symbol.for('vowen.git.commit.run.test.mocks')]
export function readDeliveryRecord(id) {
  if (!state.readDeliveryRecord) {
    throw new Error('Unexpected unmocked readDeliveryRecord')
  }
  return state.readDeliveryRecord(id)
}
`,
  ],
  [
    'mock:commit-run-tx',
    `
const state = globalThis[Symbol.for('vowen.git.commit.run.test.mocks')]
export function validateDeliveryId(id) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id)) {
    throw new Error('Invalid delivery ID.')
  }
}
export async function runDelivery(config) {
  if (!state.runDelivery) {
    throw new Error('Unexpected unmocked runDelivery')
  }
  return state.runDelivery(config)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = MOCK_BY_REAL_URL.get(resolved.url)
      if (mockUrl !== undefined) {
        return { shortCircuit: true, url: mockUrl }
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

const commitRun =
  await import('../../../../../.vowen/scripts/git/commit/run.mts')

const VALID_ID = '11111111-1111-4111-8111-111111111111'

function makeRecord(overrides: Partial<DeliveryRecord> = {}): DeliveryRecord {
  return {
    id: VALID_ID,
    repoRoot: '/tmp/repo',
    commonDir: '/tmp/repo/.git',
    message: 'feat(git): run test',
    paths: ['a.txt'],
    initialHead: 'a'.repeat(40),
    verification: 'unknown',
    cleanup: 'pending',
    route: {
      repo: 'owner/repo',
      defaultBranch: 'main',
      headRepo: 'owner/repo',
      sourceBranch: 'feat/x',
      route: 'pr',
    },
    phase: 'pr-delivered',
    timings: {},
    delivered: true,
    ...overrides,
  }
}

test.beforeEach(() => {
  mockState.captureDeliveryCandidate = undefined
  mockState.deliveryGit = undefined
  mockState.getScriptArgs = undefined
  mockState.readDeliveryRecord = undefined
  mockState.resolveDeliveryPrRoute = undefined
  mockState.runDelivery = undefined
  mockState.stdoutWrites.length = 0
})

test('SCRIPT_META describes the CLI contract', () => {
  assert.equal(commitRun.SCRIPT_META.json, 'result')
  assert.match(commitRun.SCRIPT_META.describe, /signed commit/u)
  assert.match(commitRun.SCRIPT_META.help ?? '', /git:commit/u)
})

test('parseDeliveryCli parses flags, doctor positionals, repoRoot, and rejects invalid prNumber', () => {
  mockState.setRepoRoot?.('/tmp/default-repo')
  mockState.getScriptArgs = () => [
    '--message',
    'feat(git): ok',
    '--pr',
    '--pr-number',
    '42',
    '--target-repo',
    'upstream/repo',
    'src/a.ts',
  ]
  const parsed = commitRun.parseDeliveryCli()
  assert.equal(parsed.doctor, false)
  assert.equal(parsed.prNumber, 42)
  assert.equal(parsed.repoRoot, path.resolve('/tmp/default-repo'))
  assert.deepEqual(parsed.paths, ['src/a.ts'])

  mockState.getScriptArgs = () => [
    '--repo-root',
    '/tmp/custom-repo',
    'doctor',
    'src/b.ts',
  ]
  const doctorParsed = commitRun.parseDeliveryCli()
  assert.equal(doctorParsed.doctor, true)
  assert.equal(doctorParsed.prNumber, undefined)
  assert.equal(doctorParsed.repoRoot, path.resolve('/tmp/custom-repo'))
  assert.deepEqual(doctorParsed.paths, ['src/b.ts'])

  for (const badPr of ['0', '--pr-number=-3', '1.5', 'abc']) {
    mockState.getScriptArgs = () =>
      badPr.startsWith('--') ? [badPr] : ['--pr-number', badPr]
    assert.throws(
      () => commitRun.parseDeliveryCli(),
      /Invalid PR number\. Fix: pass a positive integer\./u,
    )
  }
})

test('validateDeliveryCli rejects conflicting resume and fix combinations', () => {
  const resumeConflicts: string[][] = [
    ['--resume', VALID_ID, 'file.txt'],
    ['--resume', VALID_ID, '--message', 'fix: x'],
    ['--resume', VALID_ID, '--pr'],
    ['--resume', VALID_ID, '--pr-number', '5'],
    ['--resume', VALID_ID, '--target-repo', 'o/r'],
  ]
  for (const args of resumeConflicts) {
    mockState.getScriptArgs = () => args
    const cfg = commitRun.parseDeliveryCli()
    assert.throws(
      () => commitRun.validateDeliveryCli(cfg),
      /Resume options change delivery identity\./u,
    )
  }

  for (const badFix of [
    ['--fix', '--resume', VALID_ID],
    ['doctor', '--fix'],
  ]) {
    mockState.getScriptArgs = () => badFix
    const cfg = commitRun.parseDeliveryCli()
    assert.throws(
      () => commitRun.validateDeliveryCli(cfg),
      /Doctor fix needs a saved delivery\./u,
    )
  }

  mockState.getScriptArgs = () => ['doctor', '--fix', '--resume', VALID_ID]
  commitRun.validateDeliveryCli(commitRun.parseDeliveryCli())
})

test('main handles doctor --resume, doctor route checks, delivery runs, and doctor --fix --resume', async () => {
  // 1. doctor --resume <id>
  const saved = makeRecord()
  mockState.readDeliveryRecord = id => {
    assert.equal(id, VALID_ID)
    return saved
  }
  mockState.getScriptArgs = () => ['doctor', '--resume', VALID_ID]
  const docResume = await commitRun.main()
  assert.equal(docResume.exitCode, 0)
  assert.equal(docResume.data, saved)

  // 2. doctor (blocked route, no paths) -> exitCode 1, candidate undefined
  mockState.deliveryGit = () => 'feat/x\n'
  mockState.resolveDeliveryPrRoute = async () => ({
    repo: 'owner/repo',
    defaultBranch: 'main',
    headRepo: 'owner/repo',
    sourceBranch: 'feat/x',
    route: 'blocked',
  })
  mockState.getScriptArgs = () => ['doctor', '--repo-root', '/tmp/r']
  const docBlocked = await commitRun.main()
  assert.equal(docBlocked.exitCode, 1)
  assert.deepEqual(docBlocked.data, {
    route: {
      repo: 'owner/repo',
      defaultBranch: 'main',
      headRepo: 'owner/repo',
      sourceBranch: 'feat/x',
      route: 'blocked',
    },
    candidate: undefined,
  })

  // 3. doctor with paths and pr route -> exitCode 0, candidate populated
  mockState.resolveDeliveryPrRoute = async () => ({
    repo: 'owner/repo',
    defaultBranch: 'main',
    headRepo: 'owner/repo',
    sourceBranch: 'feat/x',
    route: 'pr',
  })
  mockState.captureDeliveryCandidate = () => ({
    head: 'a'.repeat(40),
    tree: 'b'.repeat(40),
    paths: ['file.txt'],
  })
  mockState.getScriptArgs = () => [
    'doctor',
    '--repo-root',
    '/tmp/r',
    'file.txt',
  ]
  const docOk = await commitRun.main()
  assert.equal(docOk.exitCode, 0)
  assert.equal(
    (docOk.data as { candidate: DeliveryCandidate }).candidate.paths[0],
    'file.txt',
  )

  // 4. Normal delivery success
  mockState.runDelivery = async config => {
    assert.equal(config.message, 'feat(git): ship')
    return makeRecord({ phase: 'pr-delivered', delivered: true })
  }
  mockState.getScriptArgs = () => [
    '--repo-root',
    '/tmp/r',
    '--message',
    'feat(git): ship',
    'file.txt',
  ]
  const delivered = await commitRun.main()
  assert.equal(delivered.exitCode, 0)
  assert.equal(mockState.stdoutWrites[0], `${VALID_ID}: pr-delivered\n`)

  // 5. doctor --fix --resume with error -> exitCode 1 and error printed
  mockState.stdoutWrites.length = 0
  mockState.runDelivery = async config => {
    assert.equal(config.resumeId, VALID_ID)
    return makeRecord({
      phase: 'failed',
      delivered: false,
      error: 'push rejected',
    })
  }
  mockState.getScriptArgs = () => ['doctor', '--fix', '--resume', VALID_ID]
  const failed = await commitRun.main()
  assert.equal(failed.exitCode, 1)
  assert.equal(
    mockState.stdoutWrites[0],
    `${VALID_ID}: failed — push rejected\n`,
  )
})

test('CLI entrypoint responds to --describe --json via node --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-commit-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
  )
  const childEnv = { ...process.env }
  delete childEnv['NODE_V8_COVERAGE']
  const run = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, env: childEnv, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(run.status, 0, run.stderr)
  const manifest = JSON.parse(run.stdout) as {
    name: string
    description: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.match(manifest.description, /signed commit/u)
})
