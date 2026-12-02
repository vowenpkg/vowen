import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface SpawnResponse {
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

interface WorkflowSourceMockState {
  calls: SpawnCall[]
  responses: SpawnResponse[]
}

const MOCK_KEY = Symbol.for('vowen.test.workflowSourceMocks')
const mockState: WorkflowSourceMockState = {
  calls: [],
  responses: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:workflow-source-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.workflowSourceMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.calls.push({ command, args, options })
            const next = state.responses.shift()
            if (!next) {
              throw new Error('Unexpected spawnSync call')
            }
            return next
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/ci/workflow-source.mts') &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:workflow-source-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const { readCiWorkflowPolicy } =
  await import('../../../../.vowen/scripts/ci/workflow-source.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const REPO = { owner: 'acme', repo: 'vowen' }

function resetMocks(responses: SpawnResponse[]): void {
  mockState.calls.length = 0
  mockState.responses = [...responses]
}

test('readCiWorkflowPolicy returns empty jobs for ci-gates.yml and passes GH_PROMPT_DISABLED=1', () => {
  resetMocks([
    {
      status: 0,
      stdout: JSON.stringify([{ name: 'lint.yml' }, { name: 'ci-gates.yml' }]),
    },
  ])

  const policy = readCiWorkflowPolicy(REPO, 'abc123')
  assert.deepEqual(policy, { workflow: 'ci-gates.yml', jobs: [] })
  assert.equal(mockState.calls.length, 1)
  assert.equal(mockState.calls[0]?.command, 'gh')
  assert.deepEqual(mockState.calls[0]?.args, [
    'api',
    'repos/acme/vowen/contents/.github/workflows',
    '--method',
    'GET',
    '-f',
    'ref=abc123',
  ])
  assert.equal(
    (
      mockState.calls[0]?.options['env'] as Record<string, string> | undefined
    )?.['GH_PROMPT_DISABLED'],
    '1',
  )
})

test('readCiWorkflowPolicy decodes base64 ci.yml contents and parses workflow policy', () => {
  const workflowYaml = `
name: 'ci: verify'
jobs:
  check:
    name: Check
    steps:
      - name: Run check
        run: pnpm check
`
  const b64 = Buffer.from(workflowYaml, 'utf8').toString('base64')
  // Include embedded newlines as returned by GitHub Contents API.
  const chunkedB64 = `${b64.slice(0, 12)}\n${b64.slice(12)}\n`

  resetMocks([
    {
      status: 0,
      stdout: JSON.stringify([{ name: 'ci.yml' }]),
    },
    {
      status: 0,
      stdout: JSON.stringify({
        encoding: 'base64',
        content: chunkedB64,
      }),
    },
  ])

  const policy = readCiWorkflowPolicy(REPO, 'def456')
  assert.equal(policy.workflow, 'ci.yml')
  assert.equal(policy.jobs.length, 1)
  assert.equal(policy.jobs[0]?.name, 'Check')
  assert.deepEqual(policy.jobs[0]?.steps, ['Run check'])
  assert.deepEqual(mockState.calls[1]?.args, [
    'api',
    'repos/acme/vowen/contents/.github/workflows/ci.yml',
    '--method',
    'GET',
    '-f',
    'ref=def456',
  ])
})

test('readCiWorkflowPolicy formats gh failures with stderr, numeric exit code, or default exit 1', () => {
  resetMocks([{ status: 2, stderr: '  not found  ' }])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha1'),
    /GitHub read failed\. Saw: not found\. Fix: resolve GitHub access and retry\./,
  )

  resetMocks([{ status: 3, stderr: '   ' }])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha2'),
    /GitHub read failed\. Saw: gh exit 3\. Fix: resolve GitHub access and retry\./,
  )

  resetMocks([{ status: null, stderr: undefined }])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha3'),
    /GitHub read failed\. Saw: gh exit 1\. Fix: resolve GitHub access and retry\./,
  )
})

test('readCiWorkflowPolicy rejects invalid JSON, directory listings, workflow counts, and file contents', () => {
  // Invalid JSON (including undefined stdout)
  resetMocks([{ status: 0, stdout: undefined }])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha'),
    /GitHub returned invalid JSON for a CI workflow read\./,
  )

  // Directory response not an array
  resetMocks([{ status: 0, stdout: '{"message":"nope"}' }])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha'),
    /GitHub returned an invalid workflow directory\./,
  )

  // Zero supported workflows
  resetMocks([
    {
      status: 0,
      stdout: JSON.stringify(['bad', { name: 'release.yml' }]),
    },
  ])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha'),
    /Base commit must contain exactly one supported CI workflow: ci-gates\.yml or ci\.yml\./,
  )

  // Both supported workflows present
  resetMocks([
    {
      status: 0,
      stdout: JSON.stringify([{ name: 'ci.yml' }, { name: 'ci-gates.yml' }]),
    },
  ])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha'),
    /Base commit must contain exactly one supported CI workflow: ci-gates\.yml or ci\.yml\./,
  )

  // Second response is not a plain object
  resetMocks([
    { status: 0, stdout: JSON.stringify([{ name: 'ci.yml' }]) },
    { status: 0, stdout: '[]' },
  ])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha'),
    /GitHub returned an invalid CI workflow record\./,
  )

  // Missing base64 encoding or string content
  resetMocks([
    { status: 0, stdout: JSON.stringify([{ name: 'ci.yml' }]) },
    { status: 0, stdout: JSON.stringify({ encoding: 'utf8', content: 'abc' }) },
  ])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha'),
    /GitHub returned invalid CI workflow contents\./,
  )

  resetMocks([
    { status: 0, stdout: JSON.stringify([{ name: 'ci.yml' }]) },
    {
      status: 0,
      stdout: JSON.stringify({ encoding: 'base64', content: 123 }),
    },
  ])
  assert.throws(
    () => readCiWorkflowPolicy(REPO, 'sha'),
    /GitHub returned invalid CI workflow contents\./,
  )
})
