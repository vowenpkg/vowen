import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'

interface LogEntry {
  level: 'error' | 'info' | 'log' | 'warn'
  message: string
}

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface RunMockState {
  credentialsCalls: Array<Record<string, unknown>>
  credentialsResult: Record<string, string>
  logs: LogEntry[]
  repoRoot: string
  runnerImageCalls: Array<{ root: string; env: NodeJS.ProcessEnv }>
  runnerImageResult: NodeJS.ProcessEnv | undefined
  spawnCalls: SpawnCall[]
  spawnResult: { code: number | null }
  withDockerCalls: number
}

const MOCK_KEY = Symbol.for('vowen.test.localCiRunMocks')
const mockState: RunMockState = {
  credentialsCalls: [],
  credentialsResult: {},
  logs: [],
  repoRoot: process.cwd(),
  runnerImageCalls: [],
  runnerImageResult: undefined,
  spawnCalls: [],
  spawnResult: { code: 0 },
  withDockerCalls: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ci-run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiRunMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:ci-run-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiRunMocks')]
          export async function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return { ...state.spawnResult, signal: null, stdout: '', stderr: '' }
          }
        `,
      }
    }
    if (url === 'mock:ci-run-docker') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiRunMocks')]
          export async function withLocalDockerBuilder(action) {
            state.withDockerCalls += 1
            return action({ PATH: '/usr/bin', DOCKER_ISOLATED: '1' })
          }
        `,
      }
    }
    if (url === 'mock:ci-run-runner-image') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiRunMocks')]
          export async function prepareLocalCiRunnerImage(root, env) {
            state.runnerImageCalls.push({ root, env })
            return state.runnerImageResult ?? { ...env, LOCAL_CI_RUNNER_IMAGE: 'prepared:1' }
          }
        `,
      }
    }
    if (url === 'mock:ci-run-credentials') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiRunMocks')]
          export async function loadLocalCiFnoxCredentials(config) {
            state.credentialsCalls.push(config)
            return state.credentialsResult
          }
        `,
      }
    }
    if (url === 'mock:ci-run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localCiRunMocks')]
          export function getScriptLogger() {
            return {
              info: m => state.logs.push({ level: 'info', message: String(m) }),
              log: m => state.logs.push({ level: 'log', message: String(m) }),
              warn: m => state.logs.push({ level: 'warn', message: String(m) }),
              error: m => state.logs.push({ level: 'error', message: String(m) }),
              fail: m => state.logs.push({ level: 'error', message: String(m) }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/ci/local/run.mts')) {
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:ci-run-paths' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:ci-run-child-process' }
      }
      if (specifier === './docker.mts') {
        return { shortCircuit: true, url: 'mock:ci-run-docker' }
      }
      if (specifier === './runner-image.mts') {
        return { shortCircuit: true, url: 'mock:ci-run-runner-image' }
      }
      if (specifier === './credentials.mts') {
        return { shortCircuit: true, url: 'mock:ci-run-credentials' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ci-run-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const tempRoot = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-run-root-')),
)
mockState.repoRoot = tempRoot

mkdirSync(path.join(tempRoot, 'node_modules/run-local-ci'), { recursive: true })
writeFileSync(
  path.join(tempRoot, 'package.json'),
  JSON.stringify({ name: 'temp-repo', private: true }),
)
writeFileSync(
  path.join(tempRoot, 'node_modules/run-local-ci/package.json'),
  JSON.stringify({
    name: 'run-local-ci',
    version: '0.0.0',
    exports: { './native-launcher': './native-launcher.mjs' },
  }),
)
writeFileSync(
  path.join(tempRoot, 'node_modules/run-local-ci/native-launcher.mjs'),
  'export {}\n',
)

after(() => {
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const {
  extractWorkflowTarget,
  isLockYmlTarget,
  listLockYmls,
  logTrialHint,
  main,
  reportLocalCiRequirements,
} = await import('../../../../../.vowen/scripts/ci/local/run.mts')

function resetState() {
  mockState.credentialsCalls = []
  mockState.credentialsResult = {}
  mockState.logs = []
  mockState.runnerImageCalls = []
  mockState.runnerImageResult = undefined
  mockState.spawnCalls = []
  mockState.spawnResult = { code: 0 }
  mockState.withDockerCalls = 0
}

async function withCapturedStdout<T>(
  fn: (chunks: string[]) => Promise<T> | T,
): Promise<{ result: T; stdout: string }> {
  const chunks: string[] = []
  const originalWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    chunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
    )
    return true
  }) as typeof process.stdout.write
  try {
    const result = await fn(chunks)
    return { result, stdout: chunks.join('') }
  } finally {
    process.stdout.write = originalWrite
  }
}

function withArgv(t: test.TestContext, args: string[]) {
  const original = process.argv
  process.argv = ['node', 'run.mts', ...args]
  t.after(() => {
    process.argv = original
  })
}

function withTempCwd(t: test.TestContext, dir: string) {
  const original = process.cwd()
  process.chdir(dir)
  t.after(() => {
    process.chdir(original)
  })
}

test('helper exports: isLockYmlTarget, extractWorkflowTarget, listLockYmls, logTrialHint', t => {
  resetState()
  assert.equal(isLockYmlTarget(undefined), false)
  assert.equal(isLockYmlTarget('.github/workflows/ci.yml'), false)
  assert.equal(isLockYmlTarget('.github/workflows/aw.lock.yml'), true)

  assert.equal(extractWorkflowTarget(['--all']), undefined)
  assert.equal(extractWorkflowTarget(['--workflow']), undefined)
  assert.equal(extractWorkflowTarget(['--workflow', 'a.yml']), 'a.yml')
  assert.equal(extractWorkflowTarget(['-w', 'b.yml']), 'b.yml')
  assert.equal(extractWorkflowTarget(['--workflow=c.yml']), 'c.yml')
  assert.equal(extractWorkflowTarget(['-w=d.yml']), 'd.yml')

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-locks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(listLockYmls(path.join(dir, 'missing')), [])

  writeFileSync(path.join(dir, 'z.lock.yml'), '')
  writeFileSync(path.join(dir, 'a.lock.yml'), '')
  writeFileSync(path.join(dir, 'ci.yml'), '')
  assert.deepEqual(listLockYmls(dir), ['a.lock.yml', 'z.lock.yml'])

  logTrialHint()
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]!.level, 'error')
  assert.match(mockState.logs[0]!.message, /gh aw trial/)
})

test('reportLocalCiRequirements writes stdout JSON and optionally saves requirements.generated.json', async t => {
  const workflowRel = '.github/workflows/sample-req.yml'
  const workflowAbs = path.join(tempRoot, workflowRel)
  mkdirSync(path.dirname(workflowAbs), { recursive: true })
  writeFileSync(
    workflowAbs,
    `name: Sample
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo "\${{ secrets.GITHUB_TOKEN }} \${{ vars.CUSTOM_FLAG }}"
`,
  )
  t.after(() => {
    rmSync(path.join(tempRoot, '.cache'), { recursive: true, force: true })
    rmSync(workflowAbs, { force: true })
  })

  const { result: code1, stdout: stdout1 } = await withCapturedStdout(() =>
    reportLocalCiRequirements(workflowRel),
  )
  assert.equal(code1, 0)
  const report = JSON.parse(stdout1) as {
    workflow: string
    secrets: Array<{ name: string }>
    variables: Array<{ name: string }>
  }
  assert.equal(report.workflow, workflowRel)
  assert.deepEqual(
    report.secrets.map(s => s.name),
    ['GITHUB_TOKEN'],
  )
  assert.deepEqual(
    report.variables.map(v => v.name),
    ['CUSTOM_FLAG'],
  )
  const generatedPath = path.join(
    tempRoot,
    '.cache/vowen/local-ci/requirements.generated.json',
  )
  assert.equal(existsSync(generatedPath), false)

  const { result: code2, stdout: stdout2 } = await withCapturedStdout(() =>
    reportLocalCiRequirements(workflowRel, { save: true }),
  )
  assert.equal(code2, 0)
  assert.equal(existsSync(generatedPath), true)
  assert.equal(readFileSync(generatedPath, 'utf8'), stdout2)
})

test('main handles --requirements-file errors, --requirements validation, and .lock.yml rejection', async t => {
  // --requirements-file without --requirements (plain and --json)
  resetState()
  withArgv(t, ['--requirements-file'])
  const plainReqFile = await withCapturedStdout(() => main())
  assert.equal(plainReqFile.result, 1)
  assert.equal(plainReqFile.stdout, '')
  assert.match(mockState.logs[0]!.message, /needs --requirements/)

  resetState()
  withArgv(t, ['--requirements-file', '--json'])
  const jsonReqFile = await withCapturedStdout(() => main())
  assert.equal(jsonReqFile.result, 1)
  const jsonErr = JSON.parse(jsonReqFile.stdout) as {
    exitCode: number
    error: string
  }
  assert.equal(jsonErr.exitCode, 1)
  assert.match(
    jsonErr.error,
    /Requirements file requested without --requirements/,
  )

  // --requirements with missing, multiple, or dash-prefixed workflows, plus --var-file
  const varsFile = path.join(tempRoot, 'vars.json')
  writeFileSync(varsFile, JSON.stringify({ PUBLIC_VAR: 'ok' }))
  t.after(() => rmSync(varsFile, { force: true }))

  for (const args of [
    ['--requirements', '--var-file', varsFile],
    ['--requirements', '--workflow', 'a.yml', '-w', 'b.yml'],
    ['--requirements', '--workflow', '-bad'],
  ]) {
    resetState()
    withArgv(t, args)
    assert.equal(await main(), 1)
    assert.match(mockState.logs.at(-1)!.message, /need one workflow/)
  }

  // Valid --requirements with --requirements-file
  const reqWorkflow = '.github/workflows/req-main.yml'
  mkdirSync(path.join(tempRoot, '.github/workflows'), { recursive: true })
  writeFileSync(
    path.join(tempRoot, reqWorkflow),
    'name: Req\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
  )
  t.after(() => {
    rmSync(path.join(tempRoot, reqWorkflow), { force: true })
    rmSync(path.join(tempRoot, '.cache'), { recursive: true, force: true })
  })
  resetState()
  withTempCwd(t, tempRoot)
  withArgv(t, [
    '--requirements',
    '--requirements-file',
    '--workflow',
    reqWorkflow,
  ])
  const validReq = await withCapturedStdout(() => main())
  assert.equal(validReq.result, 0)

  // Explicit .lock.yml target rejected
  resetState()
  withArgv(t, ['run', '--workflow', '.github/workflows/agent.lock.yml'])
  assert.equal(await main(), 1)
  assert.match(mockState.logs[0]!.message, /cannot run the gh-aw lock file/)
  assert.match(mockState.logs[1]!.message, /gh aw trial/)
})

test('main runs discovery mode, workflow validation, runner image, credentials, and spawn', async t => {
  const workDir = path.join(tempRoot, 'workspace')
  const workflowsDir = path.join(workDir, '.github/workflows')
  mkdirSync(workflowsDir, { recursive: true })
  writeFileSync(
    path.join(workflowsDir, 'ci.yml'),
    'name: CI\non: push\ncache-mode: read\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo lint\n',
  )
  writeFileSync(path.join(workflowsDir, 'ignored.txt'), 'not yaml')
  writeFileSync(path.join(workflowsDir, 'agent.lock.yml'), 'name: Lock\n')
  const varsFile = path.join(workDir, 'public-vars.json')
  writeFileSync(varsFile, JSON.stringify({ FOO: 'bar' }))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  withTempCwd(t, workDir)

  // 1. Discovery mode (--all) with lock files present, non-'run' subcommand
  resetState()
  withArgv(t, ['list', '--all', '--var-file', varsFile])
  assert.equal(await main(), 0)
  assert.equal(mockState.logs.filter(l => l.level === 'warn').length, 2)
  assert.equal(mockState.withDockerCalls, 1)
  assert.equal(mockState.runnerImageCalls.length, 0)
  assert.equal(mockState.credentialsCalls.length, 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]!.command, process.execPath)
  assert.ok(
    mockState.spawnCalls[0]!.args.includes(
      path.join(tempRoot, 'node_modules/run-local-ci/native-launcher.mjs'),
    ),
  )

  // 2. Explicit target with --all stripped, 'run' subcommand with credentials and SOCKET_API_TOKEN
  resetState()
  mockState.credentialsResult = { SOCKET_API_TOKEN: 'vowen_tok_xyz' }
  mockState.spawnResult = { code: 2 }
  withArgv(t, ['run', '--workflow', '.github/workflows/ci.yml', '--all'])
  assert.equal(await main(), 2)
  assert.equal(mockState.runnerImageCalls.length, 1)
  assert.equal(mockState.credentialsCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]!.args.includes('--all'), false)
  const spawnEnv = mockState.spawnCalls[0]!.options['env'] as NodeJS.ProcessEnv
  assert.equal(spawnEnv['SOCKET_API_TOKEN'], 'vowen_tok_xyz')
  assert.equal(spawnEnv['LOCAL_CI_RUNNER_IMAGE'], 'prepared:1')

  // 3. 'run' without --workflow, and spawn returning null code -> 1
  rmSync(path.join(workflowsDir, 'agent.lock.yml'), { force: true })
  resetState()
  mockState.spawnResult = { code: null }
  withArgv(t, ['run', '-a'])
  assert.equal(await main(), 1)
  assert.equal(mockState.logs.filter(l => l.level === 'warn').length, 0)
  assert.equal(mockState.runnerImageCalls.length, 1)
  assert.equal(mockState.credentialsCalls.length, 0)

  // 4. Non-discovery, non-target invocation with missing .github/workflows
  rmSync(workflowsDir, { recursive: true, force: true })
  resetState()
  withArgv(t, ['status'])
  assert.equal(await main(), 0)
  assert.equal(mockState.runnerImageCalls.length, 0)
})

test('CLI entrypoint executes fail-soft under isMainModule via node --import', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const runPath = path.resolve(process.cwd(), '.vowen/scripts/ci/local/run.mts')

  const describeRun = spawnSync(
    process.execPath,
    [runPath, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const described = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(described.name, 'run.mts')

  const failRun = spawnSync(
    process.execPath,
    [runPath, '--requirements-file', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(failRun.status, 1)
  const errPayload = JSON.parse(failRun.stdout) as {
    exitCode: number
    error: string
  }
  assert.equal(errPayload.exitCode, 1)
  assert.match(
    errPayload.error,
    /Requirements file requested without --requirements/,
  )
})
