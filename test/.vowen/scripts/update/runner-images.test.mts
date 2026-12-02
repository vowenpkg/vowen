import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import test, { after } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  UpdateSpawnOptions,
  UpdateSpawnResult,
} from '../../../../.vowen/scripts/update/process.mts'

interface RunnerMockState {
  defaultRepoRoot: string
  infoLogs: string[]
  errorLogs: string[]
  spawnCalls: Array<{
    command: string
    args: readonly string[]
    options: UpdateSpawnOptions | undefined
  }>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options?: UpdateSpawnOptions,
  ) => Promise<UpdateSpawnResult>
}

const MOCK_GLOBAL_KEY = '__vowenTestRunnerImagesMockState__'
const defaultRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-runner-main-'),
)
after(() => rmSync(defaultRepoRoot, { recursive: true, force: true }))

const mockState: RunnerMockState = {
  defaultRepoRoot,
  infoLogs: [],
  errorLogs: [],
  spawnCalls: [],
  spawnImpl: async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout: '{}',
    stderr: '',
  }),
}

Object.defineProperty(globalThis, MOCK_GLOBAL_KEY, {
  value: mockState,
  configurable: true,
})

const MOCK_URLS = {
  paths: pathToFileURL(path.join(defaultRepoRoot, '__mock__/paths.mjs')).href,
  process: pathToFileURL(path.join(defaultRepoRoot, '__mock__/process.mjs'))
    .href,
  scriptOutput: pathToFileURL(
    path.join(defaultRepoRoot, '__mock__/script-output.mjs'),
  ).href,
}

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/update/runner-images.mts')
    ) {
      if (specifier === './process.mts') {
        return { shortCircuit: true, url: MOCK_URLS.process }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: MOCK_URLS.paths }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: MOCK_URLS.scriptOutput }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_URLS.process) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export async function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === MOCK_URLS.paths) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export const REPO_ROOT = state.defaultRepoRoot
        `,
      }
    }
    if (url === MOCK_URLS.scriptOutput) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis[${JSON.stringify(MOCK_GLOBAL_KEY)}]
          export function getScriptArgs() {
            return []
          }
          export function getScriptLogger() {
            return {
              info(msg) { state.infoLogs.push(msg) },
              log(msg) { state.infoLogs.push(msg) },
              warn(msg) { state.errorLogs.push(msg) },
              error(msg) { state.errorLogs.push(msg) },
              fail(msg) { state.errorLogs.push(msg) },
            }
          }
          export function scriptStdio(stdio) {
            return stdio
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const runnerImages =
  await import('../../../../.vowen/scripts/update/runner-images.mts')
hooks.deregister()

function sampleReadme(ubuntuVersion = '26.04'): string {
  return [
    '| Image | Architecture | Label |',
    '| --- | --- | --- |',
    `| [![ubuntu](https://example.com/raw%2Fubuntu26.json)](https://example.com) | x64 | \`ubuntu-${ubuntuVersion}\` |`,
    '| [![macos](https://example.com/raw%2Fmacos-26-arm64.json)](https://example.com) | arm64 | `macos-26` |',
  ].join('\n')
}

function samplePolicy(ubuntuLabel = 'ubuntu-24.04') {
  return {
    schemaVersion: 1,
    roles: {
      'linux-x64': {
        os: 'ubuntu',
        architecture: 'x64',
        variant: '',
        label: ubuntuLabel,
        channel: 'ubuntu24',
        release: 'ubuntu24/20260901.1',
        publishedAt: '2026-09-01T00:00:00Z',
        aliases: ['ubuntu-latest'],
      },
      'macos-arm64': {
        os: 'macos',
        architecture: 'arm64',
        variant: '',
        label: 'macos-26',
        channel: 'macos-26-arm64',
        release: 'macos-26-arm64/20260901.1',
        publishedAt: '2026-09-01T00:00:00Z',
        aliases: ['macos-latest'],
      },
    },
    locations: [
      {
        file: '.github/workflows/ci.yml',
        path: ['jobs', 'test', 'runs-on'],
        role: 'linux-x64',
      },
    ],
  }
}

function setupRunnerTree(
  root: string,
  options: {
    useTemplate?: boolean | undefined
    policy?: unknown
    workflowLabel?: string | undefined
  } = {},
): { policyPath: string; workflowPath: string } {
  const base = options.useTemplate
    ? path.join(root, 'template/base/universal')
    : root
  const policyPath = path.join(
    base,
    '.github/actions/vowen/_shared/runner-images.json',
  )
  mkdirSync(path.dirname(policyPath), { recursive: true })
  writeFileSync(
    policyPath,
    JSON.stringify(options.policy ?? samplePolicy(), null, 2) + '\n',
  )
  const workflowPath = path.join(base, '.github/workflows/ci.yml')
  mkdirSync(path.dirname(workflowPath), { recursive: true })
  writeFileSync(
    workflowPath,
    [
      'jobs:',
      '  test:',
      `    runs-on: ${options.workflowLabel ?? 'ubuntu-24.04'}`,
      '',
    ].join('\n'),
  )
  return { policyPath, workflowPath }
}

function resetMocks(): void {
  mockState.infoLogs = []
  mockState.errorLogs = []
  mockState.spawnCalls = []
}

test('fetchRunnerImageMetadata parses valid GitHub API responses and rejects malformed payloads', async () => {
  resetMocks()
  mockState.spawnImpl = async (_cmd, args) => {
    if (args[1] === 'repos/actions/runner-images/readme') {
      return {
        code: 0,
        exitCode: 0,
        signal: null,
        stdout: JSON.stringify({
          encoding: 'base64',
          content: Buffer.from(sampleReadme(), 'utf8').toString('base64'),
        }),
        stderr: '',
      }
    }
    return {
      code: 0,
      exitCode: 0,
      signal: null,
      stdout: JSON.stringify([
        [
          {
            tag_name: 'ubuntu26/20261001.1',
            published_at: '2026-10-01T00:00:00Z',
            draft: false,
            prerelease: false,
          },
        ],
      ]),
      stderr: '',
    }
  }

  const metadata = await runnerImages.fetchRunnerImageMetadata()
  assert.match(metadata.readme, /ubuntu-26\.04/)
  assert.equal(metadata.releases.length, 1)
  assert.equal(metadata.releases[0]?.tag_name, 'ubuntu26/20261001.1')

  // Bad readme encoding
  mockState.spawnImpl = async (_cmd, args) => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout:
      args[1] === 'repos/actions/runner-images/readme'
        ? JSON.stringify({ encoding: 'utf8', content: 'abc' })
        : '[]',
    stderr: '',
  })
  await assert.rejects(
    runnerImages.fetchRunnerImageMetadata(),
    /Runner README response is invalid/,
  )

  // Bad pages pagination
  mockState.spawnImpl = async (_cmd, args) => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout:
      args[1] === 'repos/actions/runner-images/readme'
        ? JSON.stringify({
            encoding: 'base64',
            content: Buffer.from('x', 'utf8').toString('base64'),
          })
        : JSON.stringify(['not-an-array']),
    stderr: '',
  })
  await assert.rejects(
    runnerImages.fetchRunnerImageMetadata(),
    /Runner release pages are invalid/,
  )
})

test('updateRunnerImages validates flags and policy schema', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-runner-invalid-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  await assert.rejects(
    runnerImages.updateRunnerImages({ root, argv: ['--bogus'] }),
    /unrecognized flag/,
  )

  setupRunnerTree(root, {
    policy: { schemaVersion: 2, roles: {}, locations: [] },
  })
  await assert.rejects(
    runnerImages.updateRunnerImages({ root, argv: ['--soak-days=3'] }),
    /Runner policy is invalid/,
  )
})

test('updateRunnerImages updates policy and workflow in apply mode and preserves in dry-run', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-runner-apply-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { policyPath, workflowPath } = setupRunnerTree(root, {
    useTemplate: true,
  })
  const beforeWorkflow = readFileSync(workflowPath, 'utf8')
  const now = Date.parse('2026-10-20T00:00:00Z')
  const fetchMetadata = async () => ({
    readme: sampleReadme('26.04'),
    releases: [
      {
        tag_name: 'ubuntu26/20261001.1',
        published_at: '2026-10-01T00:00:00Z',
        draft: false,
        prerelease: false,
      },
    ],
  })

  const dryResult = await runnerImages.updateRunnerImages({
    root,
    argv: ['--soak-days', '5', '--dry-run'],
    fetchMetadata,
    now,
  })
  assert.equal(dryResult.dryRun, true)
  assert.equal(dryResult.changed.length, 2)
  assert.equal(dryResult.skipped.length, 1)
  assert.equal(readFileSync(workflowPath, 'utf8'), beforeWorkflow)

  const applyResult = await runnerImages.updateRunnerImages({
    root,
    argv: ['--soak-days=5'],
    fetchMetadata,
    now,
  })
  assert.equal(applyResult.dryRun, false)
  assert.equal(applyResult.changed.length, 2)
  assert.match(readFileSync(workflowPath, 'utf8'), /runs-on: ubuntu-26\.04/)
  assert.match(readFileSync(policyPath, 'utf8'), /"label": "ubuntu-26\.04"/)

  // Second run when already up to date produces no changes
  const noopResult = await runnerImages.updateRunnerImages({
    root,
    argv: ['--soak-days=5'],
    fetchMetadata,
    now,
  })
  assert.deepEqual(noopResult.changed, [])
})

test('updateRunnerImages detects concurrent edit and falls back to default fetchMetadata/now', async t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-runner-concurrent-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { policyPath } = setupRunnerTree(root)

  await assert.rejects(
    runnerImages.updateRunnerImages({
      root,
      argv: ['--soak-days=1'],
      now: Date.parse('2026-10-20T00:00:00Z'),
      fetchMetadata: async () => {
        const modified = samplePolicy('ubuntu-24.04')
        modified.roles['linux-x64'].release = 'concurrent-change'
        writeFileSync(policyPath, JSON.stringify(modified, null, 2) + '\n')
        return {
          readme: sampleReadme('26.04'),
          releases: [
            {
              tag_name: 'ubuntu26/20261001.1',
              published_at: '2026-10-01T00:00:00Z',
              draft: false,
              prerelease: false,
            },
          ],
        }
      },
    }),
    /Runner update encountered a concurrent edit/,
  )

  // Default fetchMetadata (via mocked spawn) and default now/SOAK_DAYS
  setupRunnerTree(root, {
    policy: samplePolicy('ubuntu-26.04'),
    workflowLabel: 'ubuntu-26.04',
  })
  mockState.spawnImpl = async (_cmd, args) => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout:
      args[1] === 'repos/actions/runner-images/readme'
        ? JSON.stringify({
            encoding: 'base64',
            content: Buffer.from(sampleReadme('26.04'), 'utf8').toString(
              'base64',
            ),
          })
        : JSON.stringify([
            [
              {
                tag_name: 'ubuntu26/20261001.1',
                published_at: '2026-01-01T00:00:00Z',
                draft: false,
                prerelease: false,
              },
              {
                tag_name: 'macos-26-arm64/20261001.1',
                published_at: '2026-01-01T00:00:00Z',
                draft: false,
                prerelease: false,
              },
            ],
          ]),
    stderr: '',
  })

  const defaultResult = await runnerImages.updateRunnerImages({
    root,
    argv: ['--dry-run'],
  })
  assert.equal(defaultResult.dryRun, true)
  assert.equal(mockState.spawnCalls.length, 2)
})

test('main logs JSON on success and error message on failure', async () => {
  resetMocks()
  const badExit = await runnerImages.main(['--unknown-flag'])
  assert.equal(badExit, 1)
  assert.equal(mockState.errorLogs.length, 1)
  assert.match(mockState.errorLogs[0] ?? '', /unrecognized flag/)

  setupRunnerTree(defaultRepoRoot, {
    policy: samplePolicy('ubuntu-26.04'),
    workflowLabel: 'ubuntu-26.04',
  })
  mockState.spawnImpl = async (_cmd, args) => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout:
      args[1] === 'repos/actions/runner-images/readme'
        ? JSON.stringify({
            encoding: 'base64',
            content: Buffer.from(sampleReadme('26.04'), 'utf8').toString(
              'base64',
            ),
          })
        : JSON.stringify([
            [
              {
                tag_name: 'ubuntu26/20261001.1',
                published_at: '2026-01-01T00:00:00Z',
                draft: false,
                prerelease: false,
              },
              {
                tag_name: 'macos-26-arm64/20261001.1',
                published_at: '2026-01-01T00:00:00Z',
                draft: false,
                prerelease: false,
              },
            ],
          ]),
    stderr: '',
  })

  const okExit = await runnerImages.main(['--dry-run'])
  assert.equal(okExit, 0)
  assert.equal(mockState.infoLogs.length, 1)
  const parsed = JSON.parse(mockState.infoLogs[0] ?? '{}') as {
    dryRun?: boolean
  }
  assert.equal(parsed.dryRun, true)
})

test('CLI entrypoint responds to --describe --json in isolated child process', () => {
  const scriptPath = path.resolve('.vowen/scripts/update/runner-images.mts')
  const child = spawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(child.status, 0)
  const parsed = JSON.parse(child.stdout) as { description?: string }
  assert.match(parsed.description ?? '', /pins managed hosted runner roles/)
})
