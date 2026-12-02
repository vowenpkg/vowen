import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as BumpModule from '../../../../../.vowen/scripts/registry/npm/bump.mts'

interface MockState {
  abandonmentCalls: Array<Record<string, unknown>>
  abandonmentImpl: () => Promise<void>
  changelogPath: string
  commitCalls: Array<Record<string, unknown>>
  commitImpl: () => Promise<string>
  deleteRefCalls: Array<Record<string, unknown>>
  discardCalls: unknown[]
  envMap: Record<string, string | undefined>
  layout: {
    kind: 'multi' | 'single'
    packages: Array<{ name: string }>
    subject?: { name: string }
  }
  logs: Array<{ level: 'log' | 'success'; message: string }>
  openBranchCalls: Array<Record<string, unknown>>
  openPrCalls: unknown[]
  openPrImpl: () => Promise<string>
  pkgVersion: string
  releaseEnv: {
    mainBranch: string
    releaseToken: string
    repo: string
    token: string
  }
  rootPath: string
  runCaptureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
    options?: Record<string, unknown>,
  ) => Promise<{ code: number; stderr?: string; stdout: string }>
  runInheritCalls: Array<{ args: string[]; cmd: string; cwd: string }>
  runInheritHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<number>
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-bump-test-'))
const MOCK_KEY = Symbol.for('vowen.test.npmBumpMocks')

const mockState: MockState = {
  abandonmentCalls: [],
  abandonmentImpl: async () => {},
  changelogPath: path.join(tempRoot, 'CHANGELOG.md'),
  commitCalls: [],
  commitImpl: async () => 'cccccccccccccccccccccccccccccccccccccccc',
  deleteRefCalls: [],
  discardCalls: [],
  envMap: {},
  layout: { kind: 'single', packages: [], subject: { name: '@vowen/pkg' } },
  logs: [],
  openBranchCalls: [],
  openPrCalls: [],
  openPrImpl: async () => 'https://github.com/vowen/vowen/pull/42',
  pkgVersion: '1.2.3',
  releaseEnv: {
    mainBranch: 'main',
    releaseToken: 'release-tok',
    repo: 'vowen/vowen',
    token: 'pr-tok',
  },
  rootPath: tempRoot,
  runCaptureHandler: async () => ({ code: 0, stdout: '' }),
  runInheritCalls: [],
  runInheritHandler: async () => 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const targetUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/npm/bump.mts'),
).href

const WRAPPER_SOURCES = new Map<string, string>([
  [
    'mock:bump-env',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export function getEnvValue(name) {
        return state.envMap[name]
      }
    `,
  ],
  [
    'mock:bump-commit-api',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export async function commitViaGithubApi(input) {
        state.commitCalls.push(input)
        return await state.commitImpl()
      }
    `,
  ],
  [
    'mock:bump-git-refs',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export async function deleteBranchRef(input) {
        state.deleteRefCalls.push(input)
      }
    `,
  ],
  [
    'mock:bump-subject',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export function resolveReleaseSubject() {
        return { changelogPath: state.changelogPath }
      }
    `,
  ],
  [
    'mock:bump-release-branch',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export async function discardReleaseBranch(branch) {
        state.discardCalls.push(branch)
      }
      export async function openReleaseBranch(input) {
        state.openBranchCalls.push(input)
        return {
          branch: 'npm-publish-v' + input.version,
          env: input.env,
          version: input.version,
        }
      }
      export async function openReleasePullRequest(branch, sha) {
        state.openPrCalls.push({ branch, sha })
        return await state.openPrImpl()
      }
      export function resolveReleaseEnv() {
        return state.releaseEnv
      }
    `,
  ],
  [
    'mock:bump-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export const logger = {
        log: message => state.logs.push({ level: 'log', message }),
        success: message => state.logs.push({ level: 'success', message }),
      }
      export const rootPath = state.rootPath
      export async function runCapture(cmd, args, cwd, options) {
        return await state.runCaptureHandler(cmd, args, cwd, options)
      }
      export async function runInherit(cmd, args, cwd) {
        state.runInheritCalls.push({ args: [...args], cmd, cwd })
        return await state.runInheritHandler(cmd, args, cwd)
      }
    `,
  ],
  [
    'mock:bump-npm-shared',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export function readPackageJson() {
        return { name: '@vowen/pkg', version: state.pkgVersion }
      }
    `,
  ],
  [
    'mock:bump-workspace',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export function resolveNpmWorkspaceLayout() {
        return state.layout
      }
    `,
  ],
  [
    'mock:bump-record',
    `
      const state = globalThis[Symbol.for('vowen.test.npmBumpMocks')]
      export async function assertNpmReleaseNotAbandoned(input) {
        state.abandonmentCalls.push(input)
        return await state.abandonmentImpl()
      }
    `,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      const mapping: Record<string, string> = {
        '../../env/rewire.mts': 'mock:bump-env',
        '../../lib/commit-via-github-api.mts': 'mock:bump-commit-api',
        '../../lib/github-git-refs.mts': 'mock:bump-git-refs',
        '../../release/subject.mts': 'mock:bump-subject',
        '../release-branch.mts': 'mock:bump-release-branch',
        '../shared.mts': 'mock:bump-shared',
        './shared.mts': 'mock:bump-npm-shared',
        './workspace.mts': 'mock:bump-workspace',
        '../../release/record/npm.mts': 'mock:bump-record',
      }
      const mapped = mapping[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  isReservedNpmBumpSubject,
  readReservedNpmReleaseSource,
  resolveBumpScript,
  runBump,
} =
  (await import('../../../../../.vowen/scripts/registry/npm/bump.mts')) as typeof BumpModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.abandonmentCalls = []
  mockState.abandonmentImpl = async () => {}
  mockState.changelogPath = path.join(tempRoot, 'CHANGELOG.md')
  mockState.commitCalls = []
  mockState.commitImpl = async () => 'cccccccccccccccccccccccccccccccccccccccc'
  mockState.deleteRefCalls = []
  mockState.discardCalls = []
  mockState.envMap = {}
  mockState.layout = {
    kind: 'single',
    packages: [],
    subject: { name: '@vowen/pkg' },
  }
  mockState.logs = []
  mockState.openBranchCalls = []
  mockState.openPrCalls = []
  mockState.openPrImpl = async () => 'https://github.com/vowen/vowen/pull/42'
  mockState.pkgVersion = '1.2.3'
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '' })
  mockState.runInheritCalls = []
  mockState.runInheritHandler = async () => 0
}

test('resolveBumpScript prefers repo overlay over canonical vowen bump script', () => {
  resetMocks()
  const overlayDir = mkdtempSync(path.join(tempRoot, 'overlay-'))
  const canonicalDir = mkdtempSync(path.join(tempRoot, 'canonical-'))
  const repoBump = path.join(overlayDir, 'scripts', 'repo', 'bump.mts')
  mkdirSync(path.dirname(repoBump), { recursive: true })
  writeFileSync(repoBump, '// overlay')

  assert.equal(resolveBumpScript(overlayDir), repoBump)
  assert.equal(
    resolveBumpScript(canonicalDir),
    path.join(canonicalDir, 'scripts', 'vowen', 'release', 'bump', 'run.mts'),
  )
  assert.equal(
    resolveBumpScript(),
    path.join(tempRoot, 'scripts', 'vowen', 'release', 'bump', 'run.mts'),
  )
})

test('isReservedNpmBumpSubject accepts exact subject and PR-numbered suffix only', () => {
  assert.equal(
    isReservedNpmBumpSubject('chore: bump version to 1.2.3', '1.2.3'),
    true,
  )
  assert.equal(
    isReservedNpmBumpSubject('chore: bump version to 1.2.3 (#456)', '1.2.3'),
    true,
  )
  assert.equal(isReservedNpmBumpSubject('feat: something else', '1.2.3'), false)
  assert.equal(
    isReservedNpmBumpSubject('chore: bump version to 1.2.3-rc.1', '1.2.3'),
    false,
  )
  assert.equal(
    isReservedNpmBumpSubject('chore: bump version to 1.2.3 (#0)', '1.2.3'),
    false,
  )
  assert.equal(
    isReservedNpmBumpSubject('chore: bump version to 1.2.3 (#abc)', '1.2.3'),
    false,
  )
})

test('readReservedNpmReleaseSource surfaces git probe failure reasons, history mismatch, dirty checkout, and success', async () => {
  const sha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

  const failureCases: Array<{ stderr: string | undefined; expected: string }> =
    [
      {
        stderr: 'fatal: not a git repository',
        expected: 'not-a-git-repository',
      },
      {
        stderr: 'fatal: detected dubious ownership',
        expected: 'dubious-ownership',
      },
      { stderr: 'fatal: permission denied', expected: 'other-stderr' },
      { stderr: undefined, expected: 'empty-stderr' },
    ]
  for (const { expected, stderr } of failureCases) {
    resetMocks()
    mockState.runCaptureHandler = async (_cmd, args) => {
      if (args[0] === 'diff') {
        return { code: 128, stderr, stdout: '' }
      }
      return { code: 0, stdout: '' }
    }
    await assert.rejects(
      () => readReservedNpmReleaseSource({ root: tempRoot }),
      new RegExp(`diff --name-only exited 128 \\(${expected}\\)`, 'u'),
    )
  }

  // History mismatch (empty log)
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${sha}\n` }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(
    () => readReservedNpmReleaseSource({ root: tempRoot }),
    /reserved release history mismatch/u,
  )

  // History mismatch (wrong subject)
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${sha}\n` }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0wrong subject\n` }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(
    () => readReservedNpmReleaseSource({ root: tempRoot }),
    /reserved release history mismatch/u,
  )

  // Dirty checkout
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${sha}\n` }
    }
    if (args[0] === 'log') {
      return {
        code: 0,
        stdout: `${sha}\0chore: bump version to 1.2.3 (#12)\n`,
      }
    }
    if (args[0] === 'status') {
      return { code: 0, stdout: ' M package.json\n' }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(
    () => readReservedNpmReleaseSource({ root: tempRoot }),
    /reserved release checkout is dirty/u,
  )

  // Clean success
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${sha}\n` }
    }
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'package.json\n' }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0chore: bump version to 1.2.3\n` }
    }
    return { code: 0, stdout: '' }
  }
  const source = await readReservedNpmReleaseSource()
  assert.deepEqual(source, {
    files: ['package.json'],
    sourceSha: sha,
    version: '1.2.3',
  })
})

test('runBump handles resumePublish dryRun, validation errors, verified build reuse, and artifact rebuilds', async () => {
  const sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

  // resumePublish dryRun
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${sha}\n` }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0chore: bump version to 1.2.3\n` }
    }
    return { code: 0, stdout: '' }
  }
  assert.equal(await runBump({ dryRun: true, resumePublish: true }), undefined)
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: `[bump] dry-run — reserved 1.2.3 at ${sha}.` },
  ])

  // Verified build SHA outside GitHub Actions
  resetMocks()
  mockState.envMap = { VOWEN_VERIFIED_PUBLISH_BUILD_SHA: sha }
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0chore: bump version to 1.2.3\n` }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(
    () => runBump({ dryRun: false, resumePublish: true }),
    /verified publish build SHA requires GitHub Actions/u,
  )

  // Verified build SHA mismatch
  resetMocks()
  mockState.envMap = {
    GITHUB_ACTIONS: 'true',
    VOWEN_VERIFIED_PUBLISH_BUILD_SHA:
      'dddddddddddddddddddddddddddddddddddddddd',
  }
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0chore: bump version to 1.2.3\n` }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(
    () => runBump({ dryRun: false, resumePublish: true }),
    /verified publish build SHA does not match the reserved source/u,
  )

  // Changed files during resume
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'package.json\n' }
    }
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0chore: bump version to 1.2.3\n` }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(
    () => runBump({ dryRun: false, resumePublish: true }),
    /reserved release resume changed files/u,
  )

  // Multi-package layout + reuseVerifiedBuild: true
  resetMocks()
  mockState.layout = {
    kind: 'multi',
    packages: [{ name: '@vowen/a' }, { name: '@vowen/b' }],
  }
  mockState.envMap = {
    GITHUB_ACTIONS: 'true',
    VOWEN_VERIFIED_PUBLISH_BUILD_SHA: sha,
  }
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0chore: bump version to 1.2.3\n` }
    }
    return { code: 0, stdout: '' }
  }
  const reused = await runBump({ dryRun: false, resumePublish: true })
  assert.equal(reused?.sha, sha)
  assert.equal(mockState.abandonmentCalls.length, 2)
  assert.equal(mockState.runInheritCalls.length, 0)
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('reusing verified publish build'),
    ),
  )

  // reuseVerifiedBuild: false -> rebuildPublishArtifacts succeeds, then fails on build error
  resetMocks()
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'log') {
      return { code: 0, stdout: `${sha}\0chore: bump version to 1.2.3\n` }
    }
    return { code: 0, stdout: '' }
  }
  const rebuilt = await runBump({ dryRun: false, resumePublish: true })
  assert.equal(rebuilt?.sha, sha)
  assert.deepEqual(
    mockState.runInheritCalls.map(call => call.args),
    [
      ['run', 'build'],
      ['run', '--if-present', 'build:publish'],
    ],
  )

  mockState.runInheritHandler = async (_cmd, args) =>
    args.includes('build:publish') ? 3 : 0
  await assert.rejects(
    () => runBump({ dryRun: false, resumePublish: true }),
    /post-bump build:publish exited 3/u,
  )
})

test('runBump handles standard bump dry-run, script/lockfile errors, changelog errors, PR creation, and no-diff branch cleanup', async () => {
  const parentSha = '1111111111111111111111111111111111111111'
  const treeSha = '2222222222222222222222222222222222222222'

  // Bump script fails
  resetMocks()
  mockState.runInheritHandler = async () => 9
  await assert.rejects(
    () =>
      runBump({
        dryRun: true,
        nightlyVersion: '1.2.3-nightly.1',
        releaseAs: 'minor',
      }),
    /bump script exited 9/u,
  )
  assert.ok(mockState.runInheritCalls[0]?.args.includes('--release-as'))
  assert.ok(mockState.runInheritCalls[0]?.args.includes('--nightly-version'))
  assert.ok(mockState.runInheritCalls[0]?.args.includes('--dry-run'))

  // Dry run succeeds
  resetMocks()
  assert.equal(await runBump({ dryRun: true }), undefined)
  assert.deepEqual(mockState.logs, [
    { level: 'log', message: '[bump] dry-run — previewed, nothing committed.' },
  ])

  // Lockfile regen fails
  resetMocks()
  mockState.runInheritHandler = async cmd => (cmd === 'pnpm' ? 4 : 0)
  await assert.rejects(
    () => runBump({ dryRun: false }),
    /lockfile regen exited 4/u,
  )

  // Changelog git ls-files fails
  resetMocks()
  const changelogFile = path.join(tempRoot, 'CHANGELOG.md')
  writeFileSync(changelogFile, '# Changelog\n')
  mockState.changelogPath = changelogFile
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'package.json\n' }
    }
    if (args[0] === 'ls-files') {
      return { code: 128, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(
    () => runBump({ dryRun: false }),
    /changelog status failed for CHANGELOG\.md: git exited 128/u,
  )

  // PR creation with untracked changelog + changed package.json
  resetMocks()
  writeFileSync(path.join(tempRoot, 'package.json'), '{"version":"1.2.3"}\n')
  writeFileSync(changelogFile, '# Changelog\n')
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'package.json\n' }
    }
    if (args[0] === 'ls-files') {
      return { code: 0, stdout: 'CHANGELOG.md\0' }
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return { code: 0, stdout: `${parentSha}\n` }
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') {
      return { code: 0, stdout: `${treeSha}\n` }
    }
    return { code: 0, stdout: '' }
  }
  const prResult = await runBump({ dryRun: false })
  assert.equal(
    prResult?.pullRequestUrl,
    'https://github.com/vowen/vowen/pull/42',
  )
  assert.equal(prResult?.sha, 'cccccccccccccccccccccccccccccccccccccccc')
  assert.equal(mockState.commitCalls.length, 1)
  const committedFiles = mockState.commitCalls[0]?.['files'] as Array<{
    path: string
  }>
  assert.deepEqual(
    committedFiles.map(file => file.path),
    ['package.json', 'CHANGELOG.md'],
  )

  // Commit failure before reserved=true discards release branch
  resetMocks()
  mockState.commitImpl = async () => {
    throw new Error('commit failed')
  }
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'package.json\n' }
    }
    if (args[0] === 'ls-files') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return { code: 0, stdout: `${parentSha}\n` }
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') {
      return { code: 0, stdout: `${treeSha}\n` }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(() => runBump({ dryRun: false }), /commit failed/u)
  assert.equal(mockState.discardCalls.length, 1)

  // PR failure AFTER reserved=true does NOT discard release branch
  resetMocks()
  mockState.openPrImpl = async () => {
    throw new Error('pr failed')
  }
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'diff') {
      return { code: 0, stdout: 'package.json\n' }
    }
    if (args[0] === 'ls-files') {
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return { code: 0, stdout: `${parentSha}\n` }
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') {
      return { code: 0, stdout: `${treeSha}\n` }
    }
    return { code: 0, stdout: '' }
  }
  await assert.rejects(() => runBump({ dryRun: false }), /pr failed/u)
  assert.equal(mockState.discardCalls.length, 0)

  // No changed files -> deletes temp release branch and rebuilds publish artifacts
  resetMocks()
  rmSync(changelogFile, { force: true })
  mockState.runCaptureHandler = async (_cmd, args) => {
    if (args[0] === 'diff') {
      return { code: 0, stdout: '\n' }
    }
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
      return { code: 0, stdout: `${parentSha}\n` }
    }
    return { code: 0, stdout: '' }
  }
  const noDiffResult = await runBump({ dryRun: false })
  assert.deepEqual(noDiffResult?.sha, parentSha)
  assert.equal(noDiffResult?.pullRequestUrl, undefined)
  assert.equal(mockState.deleteRefCalls.length, 1)
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('no bump PR is needed'),
    ),
  )
})
