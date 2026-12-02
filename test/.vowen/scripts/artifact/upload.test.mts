import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

interface UploadCall {
  name: string
  options: { retentionDays?: number | undefined } | undefined
  paths: readonly string[]
}

interface UploadMockState {
  calls: UploadCall[]
  impl: (
    name: string,
    paths: readonly string[],
    options?: { retentionDays?: number | undefined } | undefined,
  ) => Promise<number>
}

interface LoggerMockState {
  errors: string[]
  logs: string[]
}

const UPLOAD_URL = new URL(
  '../../../../.vowen/scripts/artifact/upload.mts',
  import.meta.url,
).href

const UPLOAD_SCRIPT_PATH = fileURLToPath(UPLOAD_URL)
const CLIENT_URL = new URL(
  '../../../../.vowen/scripts/artifact/client.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href

const MOCK_CLIENT_URL = `${CLIENT_URL}?vowen-artifact-upload-client-mock`
const MOCK_SCRIPT_OUTPUT_URL = `${SCRIPT_OUTPUT_URL}?vowen-artifact-upload-output-mock`

const CLIENT_MOCK_KEY = Symbol.for('vowen.artifact.upload.test.clientMock')
const LOGGER_MOCK_KEY = Symbol.for('vowen.artifact.upload.test.loggerMock')

const clientMock: UploadMockState = {
  calls: [],
  impl: async () => 1,
}
const loggerMock: LoggerMockState = {
  errors: [],
  logs: [],
}

;(globalThis as Record<PropertyKey, unknown>)[CLIENT_MOCK_KEY] = clientMock
;(globalThis as Record<PropertyKey, unknown>)[LOGGER_MOCK_KEY] = loggerMock

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === UPLOAD_URL && specifier === './client.mts') {
      return {
        shortCircuit: true,
        url: MOCK_CLIENT_URL,
      }
    }
    if (
      context.parentURL === UPLOAD_URL &&
      specifier === '../process/script-output.mts'
    ) {
      return {
        shortCircuit: true,
        url: MOCK_SCRIPT_OUTPUT_URL,
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_CLIENT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.artifact.upload.test.clientMock')]
export async function uploadArtifact(name, paths, options) {
  state.calls.push({ name, paths, options })
  return await state.impl(name, paths, options)
}
`,
      }
    }
    if (url === MOCK_SCRIPT_OUTPUT_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
export { getScriptArgs } from ${JSON.stringify(SCRIPT_OUTPUT_URL)}
const logs = globalThis[Symbol.for('vowen.artifact.upload.test.loggerMock')]
export function getScriptLogger() {
  return {
    info(message) { logs.logs.push(message) },
    log(message) { logs.logs.push(message) },
    warn(message) { logs.errors.push(message) },
    error(message) { logs.errors.push(message) },
    fail(message) { logs.errors.push(message) },
  }
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const { parseUploadArgs, runArtifactUpload } =
  await import('../../../../.vowen/scripts/artifact/upload.mts')

function resetMocks(impl: UploadMockState['impl'] = async () => 1): void {
  clientMock.calls.length = 0
  clientMock.impl = impl
  loggerMock.logs.length = 0
  loggerMock.errors.length = 0
}

test('parseUploadArgs parses required, repeatable, and optional flags', () => {
  assert.deepEqual(
    parseUploadArgs(['--name', 'my-artifact', '--path', 'dist/a.txt']),
    {
      args: {
        name: 'my-artifact',
        paths: ['dist/a.txt'],
        ifNoFilesFound: 'error',
      },
      usageError: undefined,
    },
  )

  assert.deepEqual(
    parseUploadArgs([
      '--name',
      'multi',
      '--path',
      'dist/a.txt',
      '--path',
      'dist/b.txt',
      '--retention-days',
      '14',
      '--if-no-files-found',
      'ignore',
    ]),
    {
      args: {
        name: 'multi',
        paths: ['dist/a.txt', 'dist/b.txt'],
        ifNoFilesFound: 'ignore',
        retentionDays: 14,
      },
      usageError: undefined,
    },
  )

  assert.deepEqual(
    parseUploadArgs([
      '--name',
      'explicit-error',
      '--path',
      'out',
      '--if-no-files-found',
      'error',
      '--unknown-flag',
    ]),
    {
      args: {
        name: 'explicit-error',
        paths: ['out'],
        ifNoFilesFound: 'error',
      },
      usageError: undefined,
    },
  )

  assert.deepEqual(
    parseUploadArgs([
      '--name',
      'ignored-policy',
      '--path',
      'out',
      '--if-no-files-found',
      'warn',
    ]),
    {
      args: {
        name: 'ignored-policy',
        paths: ['out'],
        ifNoFilesFound: 'error',
      },
      usageError: undefined,
    },
  )
})

test('parseUploadArgs rejects invalid retention days, missing --name, and missing --path', () => {
  for (const invalidDays of ['0', '401', 'abc', '1.5', '']) {
    const res = parseUploadArgs([
      '--name',
      'a',
      '--path',
      'b',
      '--retention-days',
      invalidDays,
    ])
    assert.equal(res.args, undefined)
    assert.match(res.usageError!, /Invalid artifact retention/)
  }

  const missingName = parseUploadArgs(['--path', 'dist'])
  assert.equal(missingName.args, undefined)
  assert.match(missingName.usageError!, /--name absent/)

  const missingPath = parseUploadArgs(['--name', 'bundle'])
  assert.equal(missingPath.args, undefined)
  assert.match(missingPath.usageError!, /no --path/)

  const danglingPath = parseUploadArgs(['--name', 'bundle', '--path'])
  assert.equal(danglingPath.args, undefined)
  assert.match(danglingPath.usageError!, /no --path/)
})

test('runArtifactUpload handles invalid args and successful uploads', async () => {
  resetMocks()
  assert.equal(await runArtifactUpload([]), 1)
  assert.equal(clientMock.calls.length, 0)
  assert.equal(loggerMock.errors.length, 1)
  assert.match(loggerMock.errors[0]!, /--name absent/)

  resetMocks(async () => 42)
  const code = await runArtifactUpload([
    '--name',
    'build-out',
    '--path',
    'dist',
    '--retention-days',
    '7',
  ])
  assert.equal(code, 0)
  assert.deepEqual(clientMock.calls, [
    {
      name: 'build-out',
      paths: ['dist'],
      options: { retentionDays: 7 },
    },
  ])
  assert.deepEqual(loggerMock.logs, ['Artifact uploaded: build-out (id 42)'])
  assert.deepEqual(loggerMock.errors, [])
})

test('runArtifactUpload handles ERR_ARTIFACT_NO_FILES and other errors according to policy', async () => {
  const noFilesErr = Object.assign(new Error('no files matched'), {
    code: 'ERR_ARTIFACT_NO_FILES',
  })

  resetMocks(async () => {
    throw noFilesErr
  })
  assert.equal(
    await runArtifactUpload([
      '--name',
      'empty-ok',
      '--path',
      'missing',
      '--if-no-files-found',
      'ignore',
    ]),
    0,
  )
  assert.deepEqual(loggerMock.logs, [
    'Artifact skipped: empty-ok (no files, --if-no-files-found=ignore)',
  ])
  assert.deepEqual(loggerMock.errors, [])

  resetMocks(async () => {
    throw noFilesErr
  })
  assert.equal(
    await runArtifactUpload(['--name', 'empty-fail', '--path', 'missing']),
    1,
  )
  assert.deepEqual(loggerMock.logs, [])
  assert.deepEqual(loggerMock.errors, ['no files matched'])

  resetMocks(async () => {
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
  })
  assert.equal(
    await runArtifactUpload([
      '--name',
      'perm-fail',
      '--path',
      'dist',
      '--if-no-files-found',
      'ignore',
    ]),
    1,
  )
  assert.deepEqual(loggerMock.errors, ['permission denied'])

  resetMocks(async () => {
    throw new Error('service unreachable')
  })
  assert.equal(
    await runArtifactUpload([
      '--name',
      'net-fail',
      '--path',
      'dist',
      '--if-no-files-found',
      'ignore',
    ]),
    1,
  )
  assert.deepEqual(loggerMock.errors, ['service unreachable'])
})

test('CLI subprocess handles --describe --json, --help, and usage errors without side effects', () => {
  const describeResult = spawnSync(
    process.execPath,
    [UPLOAD_SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  const manifest = JSON.parse(describeResult.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'upload.mts')
  assert.match(manifest.description, /uploads the given paths/)

  const helpResult = spawnSync(
    process.execPath,
    [UPLOAD_SCRIPT_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpResult.status, 0)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/artifact\/upload\.mts/,
  )

  const badArgsResult = spawnSync(process.execPath, [UPLOAD_SCRIPT_PATH], {
    encoding: 'utf8',
  })
  assert.equal(badArgsResult.status, 1)
  assert.match(badArgsResult.stderr, /--name absent/)
})
