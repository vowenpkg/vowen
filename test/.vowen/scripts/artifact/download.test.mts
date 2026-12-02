import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  ArtifactListEntry,
  ArtifactServiceConfig,
  BackendIds,
} from '../../../../.vowen/scripts/artifact/client.mts'

const DOWNLOAD_SCRIPT_URL = new URL(
  '../../../../.vowen/scripts/artifact/download.mts',
  import.meta.url,
).href
const MOCK_KEY = Symbol.for('vowen.artifact.download.test.mockState')

interface RecordedDownloadCall {
  dest: string
  name: string
}

interface MockState {
  config: ArtifactServiceConfig
  downloadCalls: RecordedDownloadCall[]
  downloadImpl: (name: string, dest: string) => Promise<string[]>
  errors: string[]
  ids: BackendIds
  listCalls: BackendIds[]
  listImpl: (ids: BackendIds) => Promise<ArtifactListEntry[]>
  logs: string[]
  readConfigImpl: () => ArtifactServiceConfig
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json?: string }
  }>
  scriptArgs: string[]
}

const mockState: MockState = {
  config: {
    baseUrl: 'https://results.example.test',
    token: 'tok',
  },
  downloadCalls: [],
  downloadImpl: async () => ['a.txt'],
  errors: [],
  ids: {
    workflowJobRunBackendId: 'job-1',
    workflowRunBackendId: 'run-1',
  },
  listCalls: [],
  listImpl: async () => [],
  logs: [],
  readConfigImpl: () => mockState.config,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const CLIENT_MOCK_URL = `${pathToFileURL(new URL('../../../../.vowen/scripts/artifact/client.mts', import.meta.url).pathname).href}?vowen-artifact-download-mock`
const OUTPUT_MOCK_URL = `${pathToFileURL(new URL('../../../../.vowen/scripts/process/script-output.mts', import.meta.url).pathname).href}?vowen-artifact-download-mock`
const IS_MAIN_MOCK_URL = `${pathToFileURL(new URL('../../../../.vowen/scripts/process/is-main-module.mts', import.meta.url).pathname).href}?vowen-artifact-download-mock`
const RUN_MAIN_MOCK_URL = `${pathToFileURL(new URL('../../../../.vowen/scripts/process/main/run.mts', import.meta.url).pathname).href}?vowen-artifact-download-mock`

registerHooks({
  load(url, context, nextLoad) {
    if (url === CLIENT_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.artifact.download.test.mockState')]
export async function downloadArtifact(name, dest) {
  state.downloadCalls.push({ name, dest })
  return await state.downloadImpl(name, dest)
}
export function readArtifactServiceConfig() {
  return state.readConfigImpl()
}
export function getBackendIdsFromToken() {
  return state.ids
}
export async function listArtifacts(ids) {
  state.listCalls.push(ids)
  return await state.listImpl(ids)
}
`,
      }
    }
    if (url === OUTPUT_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.artifact.download.test.mockState')]
const logger = {
  info: msg => state.logs.push(msg),
  log: msg => state.logs.push(msg),
  warn: msg => state.errors.push(msg),
  error: msg => state.errors.push(msg),
  fail: msg => state.errors.push(msg),
}
export function getScriptLogger() {
  return logger
}
export function getScriptArgs() {
  return state.scriptArgs
}
`,
      }
    }
    if (url === IS_MAIN_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === RUN_MAIN_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.artifact.download.test.mockState')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === DOWNLOAD_SCRIPT_URL) {
      if (specifier === './client.mts') {
        return { shortCircuit: true, url: CLIENT_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: OUTPUT_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { parseDownloadArgs, runArtifactDownload } =
  await import('../../../../.vowen/scripts/artifact/download.mts')

function resetMocks(): void {
  mockState.downloadCalls.length = 0
  mockState.downloadImpl = async () => ['a.txt']
  mockState.errors.length = 0
  mockState.listCalls.length = 0
  mockState.listImpl = async () => []
  mockState.logs.length = 0
  mockState.readConfigImpl = () => mockState.config
}

test('parseDownloadArgs parses required --path, optional --name, and rejects missing --path', () => {
  assert.deepEqual(parseDownloadArgs(['--path', '/tmp/artifacts']), {
    args: { dest: '/tmp/artifacts', name: undefined },
    usageError: undefined,
  })

  assert.deepEqual(
    parseDownloadArgs(['--name', 'dist', '--path', '/tmp/artifacts']),
    {
      args: { dest: '/tmp/artifacts', name: 'dist' },
      usageError: undefined,
    },
  )

  assert.deepEqual(
    parseDownloadArgs([
      '--unknown',
      '--path',
      '/tmp/artifacts',
      '--name',
      'dist',
    ]),
    {
      args: { dest: '/tmp/artifacts', name: 'dist' },
      usageError: undefined,
    },
  )

  for (const badArgv of [[], ['--name', 'dist'], ['--path']]) {
    const parsed = parseDownloadArgs(badArgv)
    assert.equal(parsed.args, undefined)
    assert.match(parsed.usageError ?? '', /--path names the directory/)
  }
})

test('runArtifactDownload returns 1 and logs usage error when --path is missing', async () => {
  resetMocks()
  const code = await runArtifactDownload(['--name', 'dist'])
  assert.equal(code, 1)
  assert.equal(mockState.logs.length, 0)
  assert.equal(mockState.errors.length, 1)
  assert.match(mockState.errors[0]!, /--path names the directory/)
})

test('runArtifactDownload downloads a single named artifact', async () => {
  resetMocks()
  mockState.downloadImpl = async () => ['bin/app', 'README.md']

  const code = await runArtifactDownload([
    '--name',
    'release-bin',
    '--path',
    '/tmp/out',
  ])
  assert.equal(code, 0)
  assert.deepEqual(mockState.downloadCalls, [
    { dest: '/tmp/out', name: 'release-bin' },
  ])
  assert.deepEqual(mockState.logs, [
    'Artifact downloaded: release-bin (2 file(s))',
  ])
  assert.deepEqual(mockState.errors, [])
})

test('runArtifactDownload handles nameless run with zero artifacts', async () => {
  resetMocks()
  mockState.listImpl = async () => []

  const code = await runArtifactDownload(['--path', '/tmp/out'])
  assert.equal(code, 0)
  assert.deepEqual(mockState.listCalls, [mockState.ids])
  assert.deepEqual(mockState.downloadCalls, [])
  assert.deepEqual(mockState.logs, [
    'No artifacts in this run; nothing downloaded.',
  ])
  assert.deepEqual(mockState.errors, [])
})

test('runArtifactDownload downloads every artifact into its own subdirectory when --name is omitted', async () => {
  resetMocks()
  mockState.listImpl = async () => [
    {
      databaseId: '1',
      name: 'linux-x64',
      size: '100',
      workflowJobRunBackendId: 'j1',
      workflowRunBackendId: 'r1',
    },
    {
      databaseId: '2',
      name: 'darwin-arm64',
      size: '200',
      workflowJobRunBackendId: 'j2',
      workflowRunBackendId: 'r1',
    },
  ]
  mockState.downloadImpl = async name =>
    name === 'linux-x64' ? ['vowen'] : ['vowen', 'vowen.dSYM']

  const code = await runArtifactDownload(['--path', '/tmp/all'])
  assert.equal(code, 0)
  assert.deepEqual(mockState.downloadCalls, [
    { dest: path.join('/tmp/all', 'linux-x64'), name: 'linux-x64' },
    { dest: path.join('/tmp/all', 'darwin-arm64'), name: 'darwin-arm64' },
  ])
  assert.deepEqual(mockState.logs, [
    'Artifact downloaded: linux-x64 (1 file(s))',
    'Artifact downloaded: darwin-arm64 (2 file(s))',
  ])
  assert.deepEqual(mockState.errors, [])
})

test('runArtifactDownload catches errors, logs error message, and returns 1', async () => {
  resetMocks()
  mockState.downloadImpl = async () => {
    throw new Error('artifact missing')
  }

  const code = await runArtifactDownload([
    '--name',
    'missing',
    '--path',
    '/tmp/out',
  ])
  assert.equal(code, 1)
  assert.deepEqual(mockState.errors, ['artifact missing'])

  resetMocks()
  mockState.readConfigImpl = () => {
    throw new Error('ACTIONS_RESULTS_URL missing')
  }
  const namelessCode = await runArtifactDownload(['--path', '/tmp/out'])
  assert.equal(namelessCode, 1)
  assert.deepEqual(mockState.errors, ['ACTIONS_RESULTS_URL missing'])
})

test('CLI entrypoint wires runArtifactDownload via runMain with script metadata', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /--name <name>/)

  resetMocks()
  mockState.scriptArgs = ['--name', 'pkg', '--path', '/tmp/cli-out']
  mockState.downloadImpl = async () => ['file.bin']
  const code = await entry.fn()
  assert.equal(code, 0)
  assert.deepEqual(mockState.downloadCalls, [
    { dest: '/tmp/cli-out', name: 'pkg' },
  ])
})
