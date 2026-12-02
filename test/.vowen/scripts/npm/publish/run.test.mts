import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../../.vowen/scripts/process/main/run.mts'
import type { NpmPublishContext } from '../../../../../.vowen/scripts/registry/npm/publish-context.mts'

const MOCK_KEY = Symbol.for('vowen.test.npmPublishRunMocks')
const FULL_SHA = '0123456789abcdef0123456789abcdef01234567'
const OTHER_SHA = 'abcdef0123456789abcdef0123456789abcdef01'
const MOCK_REPO_ROOT = '/tmp/vowen-run-mock-root'

interface RunMockState {
  isMain: boolean
  isMainCalls: string[]
  runMainCalls: Array<{ main: () => Promise<void>; meta: ScriptMeta }>
  logs: string[]
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  journal:
    | {
        coverageToolingRef?: string | undefined
        resumePublish?: boolean | undefined
      }
    | undefined
  recordStoreCalls: number
  dispatchContextCalls: Array<Record<string, unknown>>
  dispatchContextResult: NpmPublishContext
  continuationWorkerCalls: Array<{ cwd: string; id: string }>
  dispatchWaitCalls: Array<Record<string, unknown>>
  dispatchWaitHandler: () => Promise<{ runId: number }>
  scheduleCalls: Array<Record<string, unknown>>
  scheduleHandler: () => Promise<
    { kind: 'pending-pull-request'; url: string } | { kind: 'scheduled' }
  >
  completeReservationCalls: Array<Record<string, unknown>>
  completeReservationHandler: (opts: {
    cwd: string
    pullRequestUrl: string
    repository: string
    resume: (
      coverageToolingRef: string,
      reservation: { title: string },
    ) => Promise<void>
  }) => Promise<void>
  workflowDispatchCalls: Array<Record<string, unknown>>
  workflowDispatchCode: number
  lockCalls: string[]
}

const defaultContext: NpmPublishContext = {
  packageName: 'vowen',
  taskName: 'publish:npm',
} as NpmPublishContext

const mockState: RunMockState = {
  isMain: true,
  isMainCalls: [],
  runMainCalls: [],
  logs: [],
  runCaptureHandler: async () => ({
    code: 0,
    stdout: 'https://github.com/vowen/vowen.git\n',
    stderr: '',
  }),
  journal: undefined,
  recordStoreCalls: 0,
  dispatchContextCalls: [],
  dispatchContextResult: defaultContext,
  continuationWorkerCalls: [],
  dispatchWaitCalls: [],
  dispatchWaitHandler: async () => ({ runId: 100 }),
  scheduleCalls: [],
  scheduleHandler: async () => ({ kind: 'scheduled' }),
  completeReservationCalls: [],
  completeReservationHandler: async () => {},
  workflowDispatchCalls: [],
  workflowDispatchCode: 0,
  lockCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (relativePath: string) =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const TARGET_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/npm/publish/run.mts', import.meta.url),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

const URLS = {
  isMain: resolveUrl(
    '../../../../../.vowen/scripts/process/is-main-module.mts',
  ),
  runMain: resolveUrl('../../../../../.vowen/scripts/process/main/run.mts'),
  remoteDispatch: resolveUrl(
    '../../../../../.vowen/scripts/registry/remote-dispatch.mts',
  ),
  registryShared: resolveUrl(
    '../../../../../.vowen/scripts/registry/shared.mts',
  ),
  paths: resolveUrl('../../../../../.vowen/scripts/paths.mts'),
  recordStore: resolveUrl(
    '../../../../../.vowen/scripts/release/record/github.mts',
  ),
  dispatchContext: resolveUrl(
    '../../../../../.vowen/scripts/registry/npm/publish-dispatch-context.mts',
  ),
  coordinator: resolveUrl(
    '../../../../../.vowen/scripts/npm/publish/coordinator.mts',
  ),
  reservation: resolveUrl(
    '../../../../../.vowen/scripts/npm/publish/release-reservation.mts',
  ),
  journal: resolveUrl('../../../../../.vowen/scripts/npm/publish/journal.mts'),
  schedule: resolveUrl(
    '../../../../../.vowen/scripts/npm/publish/continuation/schedule.mts',
  ),
  worker: resolveUrl(
    '../../../../../.vowen/scripts/npm/publish/continuation/worker.mts',
  ),
}

const MOCK_MODULES: Record<string, string> = {
  'mock:run-is-main': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export function isMainModule(url) {
      s.isMainCalls.push(url)
      return s.isMain
    }
  `,
  'mock:run-main': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export function runMain(main, meta) {
      s.runMainCalls.push({ main, meta })
    }
  `,
  'mock:run-remote-dispatch': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export async function runWorkflowDispatch(spec) {
      s.workflowDispatchCalls.push(spec)
      return s.workflowDispatchCode
    }
  `,
  'mock:run-registry-shared': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export const logger = {
      log(message) { s.logs.push(message) },
      warn(message) { s.logs.push(message) },
      fail(message) { s.logs.push(message) },
      info(message) { s.logs.push(message) },
      error(message) { s.logs.push(message) },
    }
    export async function runCapture(cmd, args, cwd) {
      return s.runCaptureHandler(cmd, args, cwd)
    }
  `,
  'mock:run-paths': `
    export const REPO_ROOT = ${JSON.stringify(MOCK_REPO_ROOT)}
  `,
  'mock:run-record-store': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export async function createReleaseRecordStore() {
      s.recordStoreCalls += 1
      return {}
    }
  `,
  'mock:run-dispatch-context': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export async function resolveNpmDispatchPublishContext(options) {
      s.dispatchContextCalls.push(options)
      return s.dispatchContextResult
    }
  `,
  'mock:run-coordinator': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export async function dispatchAndWaitForNpmPublish(options) {
      s.dispatchWaitCalls.push(options)
      return s.dispatchWaitHandler()
    }
  `,
  'mock:run-reservation': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export async function completeNpmReleaseReservation(options) {
      s.completeReservationCalls.push(options)
      return s.completeReservationHandler(options)
    }
  `,
  'mock:run-journal': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export function readNpmPublishJournal() { return s.journal }
    export async function withNpmPublishLock(cwd, fn) {
      s.lockCalls.push(cwd)
      return fn()
    }
  `,
  'mock:run-schedule': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export async function scheduleNpmPublishContinuation(options) {
      s.scheduleCalls.push(options)
      return s.scheduleHandler()
    }
  `,
  'mock:run-worker': `
    const s = globalThis[Symbol.for('vowen.test.npmPublishRunMocks')]
    export async function runNpmPublishContinuation(options) {
      s.continuationWorkerCalls.push(options)
    }
  `,
}

const URL_TO_MOCK: Record<string, string> = {
  [URLS.isMain]: 'mock:run-is-main',
  [URLS.runMain]: 'mock:run-main',
  [URLS.remoteDispatch]: 'mock:run-remote-dispatch',
  [URLS.registryShared]: 'mock:run-registry-shared',
  [URLS.paths]: 'mock:run-paths',
  [URLS.recordStore]: 'mock:run-record-store',
  [URLS.dispatchContext]: 'mock:run-dispatch-context',
  [URLS.coordinator]: 'mock:run-coordinator',
  [URLS.reservation]: 'mock:run-reservation',
  [URLS.journal]: 'mock:run-journal',
  [URLS.schedule]: 'mock:run-schedule',
  [URLS.worker]: 'mock:run-worker',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES[url]
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = URL_TO_MOCK[resolved.url]
      if (mockUrl !== undefined) {
        return { shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  NPM_PUBLISH_WORKFLOW,
  buildNpmPublishInputs,
  buildNpmPublishSpec,
  main,
  parseNpmPublishArgs,
  resumeArgsFromJournal,
} = await import('../../../../../.vowen/scripts/npm/publish/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(): void {
  mockState.logs.length = 0
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: 'https://github.com/vowen/vowen.git\n',
    stderr: '',
  })
  mockState.journal = undefined
  mockState.recordStoreCalls = 0
  mockState.dispatchContextCalls.length = 0
  mockState.dispatchContextResult = defaultContext
  mockState.continuationWorkerCalls.length = 0
  mockState.dispatchWaitCalls.length = 0
  mockState.dispatchWaitHandler = async () => ({ runId: 100 })
  mockState.scheduleCalls.length = 0
  mockState.scheduleHandler = async () => ({ kind: 'scheduled' })
  mockState.completeReservationCalls.length = 0
  mockState.completeReservationHandler = async () => {}
  mockState.workflowDispatchCalls.length = 0
  mockState.workflowDispatchCode = 0
  mockState.lockCalls.length = 0
}

function withArgv<T>(
  args: readonly string[],
  fn: () => Promise<T> | T,
): Promise<T> {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = ['node', TARGET_PATH, ...args]
  process.exitCode = undefined
  return Promise.resolve(fn()).finally(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('registers runMain when imported as main module', () => {
  assert.equal(NPM_PUBLISH_WORKFLOW, 'publish-npm.yml')
  assert.deepEqual(mockState.isMainCalls, [TARGET_URL])
  assert.equal(mockState.runMainCalls.length, 1)
  const { meta } = mockState.runMainCalls[0]!
  assert.equal(
    meta.describe,
    'stages npm packages and schedules supervised approval and release finalization',
  )
  assert.equal(meta.json, 'result')
  assert.match(meta.help ?? '', /--coverage-tooling-ref/)
})

test('parseNpmPublishArgs parses flags and rejects invalid combinations', () => {
  assert.deepEqual(parseNpmPublishArgs([]), {
    resumePublish: false,
    distTag: 'latest',
    nightlyVersion: undefined,
    coverageToolingRef: undefined,
    repo: undefined,
    ref: undefined,
  })

  assert.deepEqual(parseNpmPublishArgs(['--continue-stage', 'stage-42']), {
    continueStage: 'stage-42',
    resumePublish: false,
    distTag: 'latest',
    nightlyVersion: undefined,
    coverageToolingRef: undefined,
    repo: undefined,
    ref: undefined,
  })

  assert.deepEqual(
    parseNpmPublishArgs([
      '--dist-tag',
      'beta',
      '--release-as',
      '1.2.3-beta.1',
      '--repo',
      'org/pkg',
      '--ref',
      'main',
      '--nightly-version',
      '1.2.3-nightly.0',
      '--resume-publish',
      '--coverage-tooling-ref',
      FULL_SHA,
    ]),
    {
      resumePublish: true,
      distTag: 'beta',
      releaseAs: '1.2.3-beta.1',
      nightlyVersion: '1.2.3-nightly.0',
      coverageToolingRef: FULL_SHA,
      repo: 'org/pkg',
      ref: 'main',
    },
  )

  assert.throws(
    () => parseNpmPublishArgs(['--continue-stage', 'id', '--dist-tag', 'next']),
    /Invalid continuation arguments/,
  )
  assert.throws(
    () => parseNpmPublishArgs(['--release-as', 'bad']),
    /Invalid release target/,
  )
  assert.throws(
    () =>
      parseNpmPublishArgs([
        '--release-as',
        '1.2.3-rc.1',
        '--dist-tag',
        'latest',
      ]),
    /Release candidate 1\.2\.3-rc\.1 cannot use dist-tag latest/,
  )
})

test('resumeArgsFromJournal resumes valid journal pins and rejects missing pins', () => {
  const baseArgs = parseNpmPublishArgs([])
  assert.equal(resumeArgsFromJournal(baseArgs, undefined), baseArgs)
  assert.equal(
    resumeArgsFromJournal(baseArgs, { resumePublish: false }),
    baseArgs,
  )

  const withReleaseAs = parseNpmPublishArgs(['--release-as', 'patch'])
  assert.equal(
    resumeArgsFromJournal(withReleaseAs, {
      resumePublish: true,
      coverageToolingRef: FULL_SHA,
    }),
    withReleaseAs,
  )

  assert.throws(
    () =>
      resumeArgsFromJournal(baseArgs, {
        resumePublish: true,
        coverageToolingRef: 'short',
      }),
    /Resumable npm journal is missing its vowen-pack pin/,
  )
  assert.throws(
    () => resumeArgsFromJournal(baseArgs, { resumePublish: true }),
    /Resumable npm journal is missing its vowen-pack pin/,
  )

  assert.deepEqual(
    resumeArgsFromJournal(baseArgs, {
      resumePublish: true,
      coverageToolingRef: FULL_SHA,
    }),
    {
      ...baseArgs,
      coverageToolingRef: FULL_SHA,
      resumePublish: true,
    },
  )
})

test('buildNpmPublishInputs and buildNpmPublishSpec validate inputs and construct dispatch payloads', () => {
  assert.throws(
    () =>
      buildNpmPublishInputs(
        {
          distTag: 'latest',
          releaseAs: 'bad',
          repo: undefined,
          ref: undefined,
        },
        defaultContext,
      ),
    /Invalid release target/,
  )
  assert.throws(
    () =>
      buildNpmPublishInputs(
        {
          distTag: 'latest',
          resumePublish: true,
          repo: undefined,
          ref: undefined,
        },
        defaultContext,
      ),
    /Invalid coverage tooling configuration/,
  )
  assert.throws(
    () =>
      buildNpmPublishInputs(
        {
          distTag: 'latest',
          releaseAs: 'patch',
          nightlyVersion: '1.0.0-nightly.1',
          repo: undefined,
          ref: undefined,
        },
        defaultContext,
      ),
    /Release target conflicts with nightly or resume options/,
  )
  assert.throws(
    () =>
      buildNpmPublishInputs(
        {
          distTag: 'latest',
          releaseAs: '1.2.3-beta.1',
          repo: undefined,
          ref: undefined,
        },
        defaultContext,
      ),
    /Release candidate 1\.2\.3-beta\.1 cannot use dist-tag latest/,
  )
  assert.throws(
    () =>
      buildNpmPublishInputs(
        {
          distTag: 'latest',
          nightlyVersion: '1.2.3-nightly.1',
          repo: undefined,
          ref: undefined,
        },
        defaultContext,
      ),
    /Nightly dispatch requires --dist-tag nightly/,
  )
  assert.throws(
    () =>
      buildNpmPublishInputs(
        {
          distTag: 'latest',
          resumePublish: true,
          coverageToolingRef: 'not-a-sha',
          repo: undefined,
          ref: undefined,
        },
        defaultContext,
      ),
    /Invalid coverage tooling reference/,
  )

  assert.deepEqual(
    buildNpmPublishSpec(
      {
        distTag: 'nightly',
        nightlyVersion: '1.2.3-nightly.1',
        repo: 'vowen/vowen',
        ref: 'main',
      },
      defaultContext,
    ),
    {
      workflow: 'publish-npm.yml',
      repo: 'vowen/vowen',
      ref: 'main',
      inputs: {
        'dist-tag': 'nightly',
        'task-name': 'publish:npm',
        'nightly-version': '1.2.3-nightly.1',
      },
    },
  )

  assert.deepEqual(
    buildNpmPublishInputs(
      {
        distTag: 'latest',
        resumePublish: true,
        coverageToolingRef: FULL_SHA,
        repo: undefined,
        ref: undefined,
      },
      defaultContext,
    ),
    {
      'dist-tag': 'latest',
      'task-name': 'publish:npm',
      'resume-publish': 'true',
      'coverage-tooling-ref': FULL_SHA,
    },
  )
})

test('main runs continuation worker immediately when --continue-stage is passed', async () => {
  resetState()
  await withArgv(['--continue-stage', 'stage-abc'], main)
  assert.deepEqual(mockState.continuationWorkerCalls, [
    { cwd: MOCK_REPO_ROOT, id: 'stage-abc' },
  ])
  assert.equal(mockState.recordStoreCalls, 0)
})

test('main rejects unidentifiable origin remote or cross-repo publish without special mode', async () => {
  resetState()
  mockState.runCaptureHandler = async () => ({
    code: 1,
    stdout: '',
    stderr: 'fatal',
  })
  await assert.rejects(
    () => withArgv([], main),
    /Cannot identify this checkout repository from origin/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: 'https://example.com/not-github',
    stderr: '',
  })
  await assert.rejects(
    () => withArgv([], main),
    /Cannot identify this checkout repository from origin/,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: 'git@github.com:vowen/vowen.git\n',
    stderr: '',
  })
  await assert.rejects(
    () => withArgv(['--repo', 'other/repo'], main),
    /Cannot complete approval from .* for remote repository other\/repo/,
  )
})

test('main dispatches workflow directly for special modes and forwards non-zero exit code', async () => {
  resetState()
  mockState.workflowDispatchCode = 0
  await withArgv(['--repo', 'other/repo', '--ref', 'release/1.0'], async () => {
    await main()
    assert.equal(process.exitCode, undefined)
  })
  assert.equal(mockState.workflowDispatchCalls.length, 1)
  assert.equal(mockState.lockCalls.length, 0)
  assert.match(mockState.logs[0] ?? '', /, repo other\/repo/)

  resetState()
  mockState.workflowDispatchCode = 3
  await withArgv(
    ['--dist-tag', 'nightly', '--nightly-version', '1.2.3-nightly.5'],
    async () => {
      await main()
      assert.equal(process.exitCode, 3)
    },
  )
  assert.equal(mockState.workflowDispatchCalls.length, 1)
})

test('main completes standard publish flow when continuation schedules without pending PR', async () => {
  resetState()
  await withArgv(['--repo', 'VOWEN/VOWEN'], main)
  assert.equal(mockState.recordStoreCalls, 1)
  assert.deepEqual(mockState.lockCalls, [MOCK_REPO_ROOT])
  assert.equal(mockState.dispatchWaitCalls.length, 1)
  assert.equal(mockState.scheduleCalls.length, 1)
  assert.equal(mockState.completeReservationCalls.length, 0)
  assert.match(
    mockState.logs.at(-1) ?? '',
    /Staged npm publishing continues under the user supervisor/,
  )
})

test('main handles pending-pull-request reservation resume success and failure', async () => {
  resetState()
  let scheduleCount = 0
  mockState.scheduleHandler = async () => {
    scheduleCount += 1
    return scheduleCount === 1
      ? {
          kind: 'pending-pull-request',
          url: 'https://github.com/vowen/vowen/pull/7',
        }
      : { kind: 'scheduled' }
  }
  let waitCount = 0
  mockState.dispatchWaitHandler = async () => {
    waitCount += 1
    return { runId: waitCount === 1 ? 101 : 102 }
  }
  mockState.completeReservationHandler = async opts => {
    await opts.resume(OTHER_SHA, { title: 'chore: release 1.2.3' })
  }

  await withArgv(['--release-as', 'patch'], main)
  assert.equal(mockState.dispatchWaitCalls.length, 2)
  assert.equal(mockState.scheduleCalls.length, 2)
  assert.deepEqual(
    (
      mockState.dispatchWaitCalls[1]!['spec'] as {
        inputs: Record<string, string>
      }
    ).inputs,
    {
      'dist-tag': 'latest',
      'task-name': 'publish:npm',
      'resume-publish': 'true',
      'coverage-tooling-ref': OTHER_SHA,
    },
  )
  assert.ok(
    mockState.logs.some(line =>
      line.includes(
        'Squash-merged verified npm release reservation chore: release 1.2.3',
      ),
    ),
  )

  // Resumed workflow still returning pending-pull-request throws
  resetState()
  mockState.scheduleHandler = async () => ({
    kind: 'pending-pull-request',
    url: 'https://github.com/vowen/vowen/pull/8',
  })
  mockState.completeReservationHandler = async opts => {
    await opts.resume(OTHER_SHA, { title: 'chore: release 1.2.4' })
  }
  await assert.rejects(
    () => withArgv(['--release-as', 'patch'], main),
    /Resumed npm workflow did not stage the signed release reservation\./,
  )
})

test('CLI entrypoint answers --describe --json without running publish', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-run-dispatch-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/npm/publish/run.mts')) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url.endsWith('/.vowen/scripts/npm/publish/coordinator.mts')) {
        return { shortCircuit: true, url: 'mock:child-coordinator' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:child-coordinator') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function dispatchAndWaitForNpmPublish() { throw new Error("unexpected dispatch") }',
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(hookPath).href,
      TARGET_PATH,
      '--describe',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(result.stdout) as {
    description?: string
    name?: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(
    manifest.description,
    'stages npm packages and schedules supervised approval and release finalization',
  )

  const helpResult = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(hookPath).href, TARGET_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(helpResult.stdout, /Usage: pnpm run publish:npm \[flags\]/)
})
