import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  ApplyConfig,
  ApplyResult,
} from '../../../../.vowen/scripts/lockstep/auto-bump-apply.mts'
import type { Report } from '../../../../.vowen/scripts/lockstep/types.mts'

const REPO_ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const AUTO_BUMP_PATH = path.join(
  REPO_ROOT_DIR,
  '.vowen/scripts/lockstep/auto-bump.mts',
)
const SCRIPTS_DIR = path.join(REPO_ROOT_DIR, '.vowen/scripts')

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

interface AutoBumpMockState {
  applyBump?: ((config: ApplyConfig) => ApplyResult) | undefined
  isMainModule: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnSyncImpl?:
    | ((
        command: string,
        args: readonly string[],
        options: Record<string, unknown>,
      ) => { status: number | null; stdout: string; stderr: string })
    | undefined
  stdinContent: string
}

const INITIAL_REPO_ROOT = mkdtempSync(
  path.join(os.tmpdir(), 'lockstep-auto-bump-root-'),
)
const MOCK_KEY = Symbol.for('vowen.test.lockstepAutoBumpMocks')
const mockState: AutoBumpMockState = {
  isMainModule: true,
  repoRoot: INITIAL_REPO_ROOT,
  runMainCalls: [],
  scriptArgs: [],
  spawnCalls: [],
  stdinContent: '',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const AUTO_BUMP_URL = pathToFileURL(AUTO_BUMP_PATH).href
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:auto-bump-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.lockstepAutoBumpMocks')]
          export * from 'node:fs'
          export function readFileSync(file, options) {
            if (file === 0) {
              return state.stdinContent
            }
            return realFs.readFileSync(file, options)
          }
        `,
      }
    }
    if (url === 'mock:auto-bump-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepAutoBumpMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            if (state.spawnSyncImpl) {
              return state.spawnSyncImpl(command, args, options)
            }
            return { status: 0, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:auto-bump-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPaths from '${scriptUrl('paths.mts')}'
          const state = globalThis[Symbol.for('vowen.test.lockstepAutoBumpMocks')]
          export * from '${scriptUrl('paths.mts')}'
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:auto-bump-apply') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realApply from '${scriptUrl('lockstep/auto-bump-apply.mts')}'
          const state = globalThis[Symbol.for('vowen.test.lockstepAutoBumpMocks')]
          export const classifyTarget = realApply.classifyTarget
          export const gitmodulesBlockName = realApply.gitmodulesBlockName
          export const gitmodulesLabelForTag = realApply.gitmodulesLabelForTag
          export const gitmodulesRead = realApply.gitmodulesRead
          export const isSuspectBackward = realApply.isSuspectBackward
          export const writePinnedFields = realApply.writePinnedFields
          export function applyBump(config) {
            return state.applyBump ? state.applyBump(config) : realApply.applyBump(config)
          }
        `,
      }
    }
    if (url === 'mock:auto-bump-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepAutoBumpMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:auto-bump-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepAutoBumpMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:auto-bump-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realOut from '${scriptUrl('process/script-output.mts')}'
          const state = globalThis[Symbol.for('vowen.test.lockstepAutoBumpMocks')]
          export * from '${scriptUrl('process/script-output.mts')}'
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === AUTO_BUMP_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:auto-bump-fs' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:auto-bump-child-process' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:auto-bump-paths' }
      }
      if (specifier === './auto-bump-apply.mts') {
        return { shortCircuit: true, url: 'mock:auto-bump-apply' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:auto-bump-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:auto-bump-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:auto-bump-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const autoBump =
  await import('../../../../.vowen/scripts/lockstep/auto-bump.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(INITIAL_REPO_ROOT, { force: true, recursive: true })
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-auto-bump-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function captureWrites(
  t: test.TestContext,
  stream: NodeJS.WriteStream,
): string[] {
  const chunks: string[] = []
  t.mock.method(stream, 'write', (chunk: string | Uint8Array) => {
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  })
  return chunks
}

function makeVersionPinReport(
  id: string,
  overrides: Partial<Extract<Report, { kind: 'version-pin' }>> = {},
): Extract<Report, { kind: 'version-pin' }> {
  return {
    area: 'root',
    drift_count: 1,
    head_sha: 'b'.repeat(40),
    id,
    kind: 'version-pin',
    messages: ['drift'],
    pinned_sha: 'a'.repeat(40),
    pinned_tag: 'v1.0.0',
    severity: 'drift',
    upgrade_policy: 'track-latest',
    upstream: 'up',
    ...overrides,
  }
}

test('re-exports auto-bump-apply helpers and registers entrypoint via runMain', t => {
  assert.equal(typeof autoBump.applyBump, 'function')
  assert.equal(typeof autoBump.classifyTarget, 'function')
  assert.equal(typeof autoBump.gitmodulesBlockName, 'function')
  assert.equal(typeof autoBump.gitmodulesLabelForTag, 'function')
  assert.equal(typeof autoBump.gitmodulesRead, 'function')
  assert.equal(typeof autoBump.isSuspectBackward, 'function')
  assert.equal(typeof autoBump.writePinnedFields, 'function')

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal((entry.meta as { json: string }).json, 'native')

  const stderr = captureWrites(t, process.stderr)
  mockState.scriptArgs = []
  assert.equal(entry.fn(), 1)
  assert.match(stderr.join(''), /usage: auto-bump\.mts --plan/)
})

test('isStableTag filters prerelease, nightly, rc, snapshot, alpha, beta, dev, preview tags', () => {
  for (const tag of [
    'v1.2.3',
    '1.2.3',
    'pkg-2.0.0',
    'REL_17_9',
    'v1.0.0-fips',
  ]) {
    assert.equal(autoBump.isStableTag(tag), true, tag)
  }
  for (const tag of [
    'v1.2.3-alpha',
    'v1.2.3-alpha.1',
    'v1.2.3-beta_2',
    'v1.2.3-dev',
    'v1.2.3-nightly-1',
    'v1.2.3-preview2',
    'v1.2.3-RC1',
    'v1.2.3-snapshot',
  ]) {
    assert.equal(autoBump.isStableTag(tag), false, tag)
  }
})

test('parseTag parses underscore, dotted, two-component, and unparseable tags', () => {
  assert.deepEqual(autoBump.parseTag('curl-8_12_1'), {
    prefix: 'curl',
    raw: 'curl-8_12_1',
    version: { major: 8, minor: 12, patch: 1 },
  })
  assert.deepEqual(autoBump.parseTag('REL_17_9'), {
    prefix: 'REL',
    raw: 'REL_17_9',
    version: { major: 17, minor: 9, patch: 0 },
  })
  assert.deepEqual(autoBump.parseTag('v_1_2_3'), {
    prefix: 'v',
    raw: 'v_1_2_3',
    version: { major: 1, minor: 2, patch: 3 },
  })
  assert.deepEqual(autoBump.parseTag('v1.2.3'), {
    prefix: '',
    raw: 'v1.2.3',
    version: { major: 1, minor: 2, patch: 3 },
  })
  assert.deepEqual(autoBump.parseTag('liburing-2.15'), {
    prefix: 'liburing',
    raw: 'liburing-2.15',
    version: { major: 2, minor: 15, patch: 0 },
  })
  assert.equal(autoBump.parseTag('foo_bar_baz'), undefined)
  assert.equal(autoBump.parseTag('latest'), undefined)
})

test('compareSemVer compares major, minor, then patch', () => {
  assert.ok(
    autoBump.compareSemVer(
      { major: 2, minor: 0, patch: 0 },
      { major: 1, minor: 9, patch: 9 },
    ) > 0,
  )
  assert.ok(
    autoBump.compareSemVer(
      { major: 1, minor: 2, patch: 0 },
      { major: 1, minor: 3, patch: 0 },
    ) < 0,
  )
  assert.ok(
    autoBump.compareSemVer(
      { major: 1, minor: 2, patch: 4 },
      { major: 1, minor: 2, patch: 3 },
    ) > 0,
  )
  assert.equal(
    autoBump.compareSemVer(
      { major: 1, minor: 2, patch: 3 },
      { major: 1, minor: 2, patch: 3 },
    ),
    0,
  )
})

test('resolveTarget handles locked, unparseable pin, ambiguous sha-pin, no tags, up-to-date, major-gate, and track-latest', () => {
  assert.deepEqual(autoBump.resolveTarget('v1.0.0', ['v1.1.0'], 'locked'), {
    skipReason: 'upgrade_policy=locked — advisory only',
    targetTag: undefined,
  })
  assert.deepEqual(
    autoBump.resolveTarget('weird-pin', ['v1.1.0'], 'track-latest'),
    {
      skipReason: 'pinned tag weird-pin does not parse — human review',
      targetTag: undefined,
    },
  )
  assert.deepEqual(
    autoBump.resolveTarget(undefined, ['v1.0.0', 'pkg-2.0.0'], 'track-latest'),
    {
      skipReason:
        'sha-pinned row with 2 tag schemes (, pkg…) — ambiguous, human review',
      targetTag: undefined,
    },
  )
  assert.deepEqual(
    autoBump.resolveTarget(
      undefined,
      ['v1.0.0', 'v1.2.0-rc1', 'v1.1.0'],
      'track-latest',
    ),
    { targetTag: 'v1.1.0' },
  )
  assert.deepEqual(
    autoBump.resolveTarget(
      'v1.0.0',
      ['other-2.0.0', 'v2.0.0-alpha1'],
      'track-latest',
    ),
    {
      skipReason: 'no parseable stable tags found',
      targetTag: undefined,
    },
  )
  assert.deepEqual(
    autoBump.resolveTarget('v1.2.0', ['v1.0.0', 'v1.2.0'], 'track-latest'),
    {
      skipReason: 'already at the latest stable tag',
      targetTag: undefined,
    },
  )
  assert.deepEqual(
    autoBump.resolveTarget('v1.2.0', ['v1.3.0', 'v2.0.0'], 'major-gate'),
    {
      skipReason: 'major bump (1 → 2) needs human review — policy=major-gate',
      targetTag: undefined,
    },
  )
  assert.deepEqual(
    autoBump.resolveTarget('v1.2.0', ['v1.3.0', 'v1.4.0'], 'major-gate'),
    { targetTag: 'v1.4.0' },
  )
  assert.deepEqual(
    autoBump.resolveTarget('v1.2.0', ['v2.0.0'], 'track-latest'),
    { targetTag: 'v2.0.0' },
  )
})

test('planFromReport partitions ok, tag bumps, HEAD bumps, and advisory rows', () => {
  const reports: Report[] = [
    makeVersionPinReport('ok-row', { severity: 'ok' }),
    makeVersionPinReport('tag-bump', { upstream: 'up-tag' }),
    makeVersionPinReport('head-bump', {
      pinned_sha: 'a'.repeat(40),
      pinned_tag: undefined,
      upgrade_policy: 'track-latest',
      upstream: 'up-head',
    }),
    makeVersionPinReport('major-blocked', {
      pinned_tag: 'v1.0.0',
      upgrade_policy: 'major-gate',
      upstream: 'up-major',
    }),
    makeVersionPinReport('locked-row', {
      severity: 'drift',
      upgrade_policy: 'locked',
      upstream: 'up-locked',
    }),
    {
      area: 'root',
      drift: [],
      forked_at_sha: 'a'.repeat(40),
      id: 'fork-row',
      kind: 'file-fork',
      local: 'src/a.ts',
      messages: ['drift'],
      severity: 'error',
      upstream: 'up-fork',
      upstream_path: 'src/a.ts',
    },
  ]

  const plan = autoBump.planFromReport(
    reports,
    {
      'up-major': ['v2.0.0'],
      'up-tag': ['v1.0.0', 'v1.1.0'],
    },
    {
      'up-head': 'c'.repeat(40),
    },
  )

  assert.deepEqual(plan.auto, [
    {
      id: 'tag-bump',
      pinnedTag: 'v1.0.0',
      policy: 'track-latest',
      targetTag: 'v1.1.0',
      upstream: 'up-tag',
    },
    {
      id: 'head-bump',
      pinnedTag: undefined,
      policy: 'track-latest',
      targetSha: 'c'.repeat(40),
      targetTag: undefined,
      upstream: 'up-head',
    },
  ])
  assert.deepEqual(plan.advisory, [
    {
      id: 'major-blocked',
      kind: 'version-pin',
      note: 'major bump (1 → 2) needs human review — policy=major-gate',
    },
    {
      id: 'locked-row',
      kind: 'version-pin',
      note: 'drift — needs human review',
    },
    {
      id: 'fork-row',
      kind: 'file-fork',
      note: 'error — needs human review',
    },
  ])
})

test('resolveOwningManifest locates rows across root and included manifests', t => {
  const dir = makeTempDir(t)
  const rootPath = path.join(dir, 'lockstep.json')
  const subPath = path.join(dir, 'lockstep-sub.json')

  writeFileSync(
    subPath,
    JSON.stringify({
      rows: [
        {
          id: 'sub-pin',
          kind: 'version-pin',
          upgrade_policy: 'track-latest',
          upstream: 'sub-up',
        },
      ],
    }),
  )
  writeFileSync(
    rootPath,
    JSON.stringify({
      includes: ['./lockstep-sub.json'],
      rows: [
        {
          id: 'root-pin',
          kind: 'version-pin',
          upgrade_policy: 'track-latest',
          upstream: 'root-up',
        },
      ],
      upstreams: {
        'root-up': {
          repo: 'https://github.com/org/root',
          submodule: 'deps/root',
        },
        'sub-up': { repo: 'https://github.com/org/sub', submodule: 'deps/sub' },
      },
    }),
  )

  assert.equal(autoBump.resolveOwningManifest(rootPath, 'root-pin'), rootPath)
  assert.equal(autoBump.resolveOwningManifest(rootPath, 'sub-pin'), subPath)
  assert.equal(
    autoBump.resolveOwningManifest(rootPath, 'missing-pin'),
    undefined,
  )
})

test('gatherLocalTags and gatherOriginHeads probe each unique submodule once and handle failures', t => {
  const dir = makeTempDir(t)
  const manifestPath = path.join(dir, 'lockstep.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      rows: [],
      upstreams: {
        'up-fail': {
          repo: 'https://github.com/org/fail',
          submodule: 'deps/fail',
        },
        'up-ok': { repo: 'https://github.com/org/ok', submodule: 'deps/ok' },
      },
    }),
  )

  const reports: Report[] = [
    {
      area: 'root',
      drift: [],
      forked_at_sha: 'a'.repeat(40),
      id: 'ff-1',
      kind: 'file-fork',
      local: 'src/a.ts',
      messages: [],
      severity: 'drift',
      upstream: 'up-ok',
      upstream_path: 'src/a.ts',
    },
    makeVersionPinReport('pin-1', { upstream: 'up-ok' }),
    makeVersionPinReport('pin-1-dup', { upstream: 'up-ok' }),
    makeVersionPinReport('pin-missing', { upstream: 'up-missing' }),
    makeVersionPinReport('pin-fail', { upstream: 'up-fail' }),
  ]

  mockState.spawnCalls.length = 0
  mockState.spawnSyncImpl = (_cmd, args) => {
    const repoDir = args[1]
    if (repoDir === path.join(dir, 'deps/ok')) {
      if (args[2] === 'tag') {
        return { stderr: '', status: 0, stdout: 'v1.0.0\r\nv1.1.0\n\n' }
      }
      return { stderr: '', status: 0, stdout: '  deadbeef  \n' }
    }
    return { stderr: 'fatal', status: 128, stdout: '' }
  }

  const tags = autoBump.gatherLocalTags(manifestPath, reports, dir)
  assert.deepEqual(tags, {
    __proto__: null,
    'up-fail': [],
    'up-ok': ['v1.0.0', 'v1.1.0'],
  })

  const heads = autoBump.gatherOriginHeads(manifestPath, reports, dir)
  assert.deepEqual(heads, {
    __proto__: null,
    'up-ok': 'deadbeef',
  })
  assert.equal(mockState.spawnCalls.length, 4)
})

test('main handles --plan with report file, --tags override, stdin report, and invalid reports', t => {
  const dir = INITIAL_REPO_ROOT
  const manifestPath = path.join(dir, 'lockstep.json')
  const reportPath = path.join(dir, 'report.json')
  const tagsPath = path.join(dir, 'tags.json')
  t.after(() => {
    rmSync(manifestPath, { force: true })
    rmSync(reportPath, { force: true })
    rmSync(tagsPath, { force: true })
  })

  writeFileSync(
    manifestPath,
    JSON.stringify({
      rows: [
        {
          id: 'pin-1',
          kind: 'version-pin',
          pinned_tag: 'v1.0.0',
          upgrade_policy: 'track-latest',
          upstream: 'up',
        },
      ],
      upstreams: {
        up: { repo: 'https://github.com/org/up', submodule: 'deps/up' },
      },
    }),
  )
  writeFileSync(
    reportPath,
    JSON.stringify({
      reports: [makeVersionPinReport('pin-1')],
    }),
  )
  writeFileSync(tagsPath, JSON.stringify({ up: ['v1.0.0', 'v1.2.0'] }))

  mockState.spawnSyncImpl = () => ({ stderr: '', status: 1, stdout: '' })
  const stdout = captureWrites(t, process.stdout)
  assert.equal(
    autoBump.main([
      '--plan',
      '--report',
      reportPath,
      '--tags',
      tagsPath,
      '--manifest',
      manifestPath,
    ]),
    0,
  )
  const parsed1 = JSON.parse(stdout.join('')) as {
    auto: Array<{ targetTag: string }>
  }
  assert.equal(parsed1.auto[0]?.targetTag, 'v1.2.0')

  stdout.length = 0
  mockState.stdinContent = JSON.stringify({
    reports: [makeVersionPinReport('pin-1')],
  })
  mockState.spawnSyncImpl = (_cmd, args) =>
    args[2] === 'tag'
      ? { stderr: '', status: 0, stdout: 'v1.0.0\nv1.3.0\n' }
      : { stderr: '', status: 0, stdout: 'e'.repeat(40) }
  assert.equal(autoBump.main(['--plan']), 0)
  const parsed2 = JSON.parse(stdout.join('')) as {
    auto: Array<{ targetTag: string }>
  }
  assert.equal(parsed2.auto[0]?.targetTag, 'v1.3.0')

  mockState.stdinContent = JSON.stringify({ nope: true })
  assert.throws(
    () => autoBump.main(['--plan', '--report', '-']),
    /expected a lockstep report with a `reports\[\]` array/,
  )
})

test('main handles --apply validation, owning manifest resolution, and exit codes', t => {
  const dir = INITIAL_REPO_ROOT
  const rootManifest = path.join(dir, 'lockstep.json')
  const subManifest = path.join(dir, 'sub.json')
  t.after(() => {
    rmSync(rootManifest, { force: true })
    rmSync(subManifest, { force: true })
  })
  writeFileSync(
    subManifest,
    JSON.stringify({
      rows: [
        {
          id: 'sub-pin',
          kind: 'version-pin',
          upgrade_policy: 'track-latest',
          upstream: 'up',
        },
      ],
    }),
  )
  writeFileSync(
    rootManifest,
    JSON.stringify({
      includes: ['./sub.json'],
      rows: [],
      upstreams: {
        up: { repo: 'https://github.com/org/up', submodule: 'deps/up' },
      },
    }),
  )

  const stderr = captureWrites(t, process.stderr)
  assert.equal(autoBump.main(['--apply', '--id', 'sub-pin']), 1)
  assert.equal(
    autoBump.main([
      '--apply',
      '--id',
      'sub-pin',
      '--target-tag',
      'v1.1.0',
      '--target-sha',
      'a'.repeat(40),
    ]),
    1,
  )
  assert.match(stderr.join(''), /usage: auto-bump\.mts --apply/)

  const applyCalls: ApplyConfig[] = []
  mockState.applyBump = cfg => {
    applyCalls.push(cfg)
    return {
      committed: true,
      gitmodulesLabel: 'up-v1.1.0',
      pinnedSha: 'f'.repeat(40),
      state: 'bumped',
      submodulePath: 'deps/up',
      targetTag: 'v1.1.0',
    }
  }
  const stdout = captureWrites(t, process.stdout)
  assert.equal(
    autoBump.main([
      '--apply',
      '--id',
      'sub-pin',
      '--target-tag',
      'v1.1.0',
      '--manifest',
      rootManifest,
    ]),
    0,
  )
  assert.equal(applyCalls[0]?.manifestPath, subManifest)
  assert.equal((JSON.parse(stdout.join('')) as ApplyResult).state, 'bumped')

  stdout.length = 0
  mockState.applyBump = cfg => {
    applyCalls.push(cfg)
    return {
      committed: false,
      gitmodulesLabel: '',
      pinnedSha: '',
      state: 'skipped-no-row',
      submodulePath: undefined,
      targetTag: 'abcdef123456',
    }
  }
  assert.equal(
    autoBump.main([
      '--apply',
      '--id',
      'unknown-pin',
      '--target-sha',
      'abcdef1234567890',
    ]),
    1,
  )
  assert.equal(applyCalls[1]?.manifestPath, rootManifest)
  assert.equal(
    (JSON.parse(stdout.join('')) as ApplyResult).state,
    'skipped-no-row',
  )
})

test('CLI entrypoint responds to --describe --json via node --import registerHooks', t => {
  const dir = makeTempDir(t)
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
  )
  const env = { ...process.env }
  delete env['NODE_COMPILE_CACHE']
  const res = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, AUTO_BUMP_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', env, timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'auto-bump.mts')
  assert.match(parsed.description, /version-pin auto-bumps/)
})
