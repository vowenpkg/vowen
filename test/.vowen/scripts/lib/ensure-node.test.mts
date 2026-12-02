import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

interface SpawnSyncCall {
  args: readonly string[]
  command: string
  options: {
    env?: NodeJS.ProcessEnv
    stdio?: string
  }
}

interface EnsureNodeMockState {
  argv: string[]
  env: NodeJS.ProcessEnv
  execPath: string
  exitCodes: number[]
  spawnCalls: SpawnSyncCall[]
  spawnResult: { status: number | null }
  versions: { node: string }
}

const MOCK_KEY = Symbol.for('vowen.test.ensureNodeMocks')

const mockState: EnsureNodeMockState = {
  argv: ['/usr/local/bin/node', 'script.mts', '--flag'],
  env: {},
  execPath: '/pinned/bin/node',
  exitCodes: [],
  spawnCalls: [],
  spawnResult: { status: 0 },
  versions: { node: '26.12.0' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ensure-node-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ensureNodeMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnResult
          }
        `,
      }
    }
    if (url === 'mock:ensure-node-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import realProcess from 'node:process'
          const state = globalThis[Symbol.for('vowen.test.ensureNodeMocks')]
          const proxyProcess = new Proxy(realProcess, {
            get(target, prop) {
              if (prop === 'env') return state.env
              if (prop === 'versions') return state.versions
              if (prop === 'execPath') return state.execPath
              if (prop === 'argv') return state.argv
              if (prop === 'exit') return code => state.exitCodes.push(code)
              const value = Reflect.get(target, prop, target)
              return typeof value === 'function' ? value.bind(target) : value
            },
          })
          export default proxyProcess
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/lib/ensure-node.mts')) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:ensure-node-child-process' }
      }
      if (specifier === 'node:process') {
        return { shortCircuit: true, url: 'mock:ensure-node-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

function loadEnsureNode() {
  return import('../../../../.vowen/scripts/lib/ensure-node.mts')
}

let ensureNodeModule: Awaited<ReturnType<typeof loadEnsureNode>> | undefined

async function getEnsureNode() {
  ensureNodeModule ??= await loadEnsureNode()
  return ensureNodeModule
}

function resetMocks(overrides?: Partial<EnsureNodeMockState>): void {
  mockState.argv = overrides?.argv ?? [
    '/usr/local/bin/node',
    'script.mts',
    '--check',
  ]
  mockState.env = overrides?.env ?? {}
  mockState.execPath = overrides?.execPath ?? '/pinned/bin/node'
  mockState.exitCodes = []
  mockState.spawnCalls = []
  mockState.spawnResult = overrides?.spawnResult ?? { status: 0 }
  mockState.versions = overrides?.versions ?? { node: '26.12.0' }
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ensure-node-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('nodeReexecPlan only re-execs when below floor, not already re-execed, and pinned node exists', async () => {
  const { NODE_FLOOR_MAJOR, nodeReexecPlan } = await getEnsureNode()

  assert.equal(NODE_FLOOR_MAJOR, 24)
  assert.deepEqual(
    nodeReexecPlan({
      alreadyReexec: true,
      currentMajor: 20,
      floorMajor: 24,
      pinnedNode: '/fnm/v26/node',
    }),
    { reexec: false },
  )
  assert.deepEqual(
    nodeReexecPlan({
      alreadyReexec: false,
      currentMajor: 24,
      floorMajor: 24,
      pinnedNode: '/fnm/v26/node',
    }),
    { reexec: false },
  )
  assert.deepEqual(
    nodeReexecPlan({
      alreadyReexec: false,
      currentMajor: 22,
      floorMajor: 24,
      pinnedNode: undefined,
    }),
    { reexec: false },
  )
  assert.deepEqual(
    nodeReexecPlan({
      alreadyReexec: false,
      currentMajor: 22,
      floorMajor: 24,
      pinnedNode: '/fnm/v26/node',
    }),
    { node: '/fnm/v26/node', reexec: true },
  )
})

test('envWithExecutableFirst prepends executable dir, deduplicates entries, and normalizes Path casing', async () => {
  const { envWithExecutableFirst } = await getEnsureNode()

  const added = envWithExecutableFirst({
    delimiter: ':',
    env: {},
    executablePath: '/opt/node/bin/node',
  })
  assert.equal(added['PATH'], '/opt/node/bin')

  const deduped = envWithExecutableFirst({
    delimiter: ';',
    env: {
      PATH: '/usr/bin;/opt/node/bin;/bin',
      Path: '/legacy/bin',
    },
    executablePath: '/opt/node/bin/node',
  })
  assert.equal(deduped['PATH'], '/opt/node/bin;/usr/bin;/bin')
  assert.equal('Path' in deduped, false)

  const preservedFirstKey = envWithExecutableFirst({
    env: {
      Path: `/usr/local/bin${path.delimiter}/usr/bin`,
      PATH: '/ignored',
    },
    executablePath: '/custom/bin/node',
  })
  assert.equal(
    preservedFirstKey['Path'],
    `/custom/bin${path.delimiter}/usr/local/bin${path.delimiter}/usr/bin`,
  )
  assert.equal('PATH' in preservedFirstKey, false)
})

test('majorOf, pickFnmNode, fnmVersionsDir, and fnmBinFor resolve highest qualifying fnm binary', async () => {
  const { fnmBinFor, fnmVersionsDir, majorOf, pickFnmNode } =
    await getEnsureNode()

  assert.equal(majorOf('v26.4.0'), 26)
  assert.equal(majorOf('24.0.0'), 24)
  assert.equal(majorOf('lts-iron'), undefined)

  assert.equal(
    pickFnmNode({
      binOf: v => `/fnm/${v}`,
      entries: ['system', 'v20.11.0', 'v25.1.0', 'v26.2.0', 'v24.9.0'],
      floorMajor: 24,
    }),
    '/fnm/v26.2.0',
  )
  assert.equal(
    pickFnmNode({
      binOf: v => `/fnm/${v}`,
      entries: ['v20.0.0', 'invalid'],
      floorMajor: 24,
    }),
    undefined,
  )

  assert.equal(
    fnmVersionsDir({ FNM_DIR: '/tmp/custom-fnm' }, '/home/tester'),
    path.join('/tmp/custom-fnm', 'node-versions'),
  )
  assert.equal(
    fnmVersionsDir({}, '/home/tester'),
    path.join('/home/tester', '.local', 'share', 'fnm', 'node-versions'),
  )
  assert.equal(
    fnmBinFor('/fnm/node-versions', 'v26.2.0'),
    path.join('/fnm/node-versions', 'v26.2.0', 'installation', 'bin', 'node'),
  )
})

test('ensurePinnedNode aligns PATH when current node qualifies or versionsDir is unreadable', async t => {
  const { ensurePinnedNode } = await getEnsureNode()
  const root = makeTempDir(t)
  t.mock.method(os, 'homedir', () => root)

  // Missing versionsDir + qualifying node + lowercase path env key
  resetMocks({
    env: { path: '/usr/bin' },
    execPath: '/pinned/v26/bin/node',
    versions: { node: '26.12.0' },
  })
  ensurePinnedNode()
  assert.equal(
    mockState.env['PATH'],
    `/pinned/v26/bin${path.delimiter}/usr/bin`,
  )
  assert.equal(mockState.spawnCalls.length, 0)
  assert.equal(mockState.exitCodes.length, 0)

  // versionsDir exists as a regular file -> readdirSync throws, caught cleanly; invalid version falls back to 0
  const fnmFile = path.join(root, 'fnm-as-file')
  mkdirSync(fnmFile, { recursive: true })
  writeFileSync(path.join(fnmFile, 'node-versions'), 'not-a-dir')
  resetMocks({
    env: { FNM_DIR: fnmFile },
    execPath: '/fallback/bin/node',
    versions: { node: 'invalid' },
  })
  ensurePinnedNode()
  assert.equal(mockState.env['PATH'], '/fallback/bin')
  assert.equal(mockState.spawnCalls.length, 0)
})

test('ensurePinnedNode skips re-exec when candidate binary is missing or REEXEC_GUARD_ENV is set', async t => {
  const { REEXEC_GUARD_ENV, ensurePinnedNode } = await getEnsureNode()
  const root = makeTempDir(t)
  const fnmDir = path.join(root, 'fnm')
  const candidateDir = path.join(fnmDir, 'node-versions', 'v26.0.0')
  mkdirSync(candidateDir, { recursive: true })

  // Candidate directory exists without installation/bin/node -> does not re-exec
  resetMocks({
    env: { FNM_DIR: fnmDir, PATH: '/usr/bin' },
    execPath: '/current/bin/node',
    versions: { node: '22.0.0' },
  })
  ensurePinnedNode()
  assert.equal(mockState.spawnCalls.length, 0)
  assert.equal(mockState.env['PATH'], `/current/bin${path.delimiter}/usr/bin`)

  // Now create the candidate binary, but set REEXEC_GUARD_ENV=1 -> loop guard prevents re-exec
  const candidateBin = path.join(candidateDir, 'installation', 'bin', 'node')
  mkdirSync(path.dirname(candidateBin), { recursive: true })
  writeFileSync(candidateBin, '')
  resetMocks({
    env: { FNM_DIR: fnmDir, PATH: '/usr/bin' },
    execPath: '/current/bin/node',
    versions: { node: '22.0.0' },
  })
  withEnvSync({ [REEXEC_GUARD_ENV]: '1' }, () => {
    ensurePinnedNode()
  })
  assert.equal(mockState.spawnCalls.length, 0)
  assert.equal(mockState.exitCodes.length, 0)
})

test('ensurePinnedNode re-execs below-floor process under qualifying fnm node and forwards exit status', async t => {
  const { REEXEC_GUARD_ENV, ensurePinnedNode } = await getEnsureNode()
  const root = makeTempDir(t)
  const fnmDir = path.join(root, 'fnm')
  const candidateBin = path.join(
    fnmDir,
    'node-versions',
    'v26.3.0',
    'installation',
    'bin',
    'node',
  )
  mkdirSync(path.dirname(candidateBin), { recursive: true })
  writeFileSync(candidateBin, '')

  resetMocks({
    argv: ['/old/bin/node', '/repo/cli.mts', '--flag'],
    env: { FNM_DIR: fnmDir, PATH: '/usr/bin' },
    spawnResult: { status: 42 },
    versions: { node: '22.14.0' },
  })
  withEnvSync({ [REEXEC_GUARD_ENV]: undefined }, () => {
    ensurePinnedNode()
  })

  assert.equal(mockState.spawnCalls.length, 1)
  const call = mockState.spawnCalls[0]!
  assert.equal(call.command, candidateBin)
  assert.deepEqual(call.args, ['/repo/cli.mts', '--flag'])
  assert.equal(call.options.stdio, 'inherit')
  assert.equal(call.options.env?.[REEXEC_GUARD_ENV], '1')
  assert.equal(
    call.options.env?.['PATH'],
    `${path.dirname(candidateBin)}${path.delimiter}/usr/bin`,
  )
  assert.deepEqual(mockState.exitCodes, [42])

  // Null exit status falls back to 1
  resetMocks({
    env: { FNM_DIR: fnmDir },
    spawnResult: { status: null },
    versions: { node: '20.0.0' },
  })
  withEnvSync({ [REEXEC_GUARD_ENV]: undefined }, () => {
    ensurePinnedNode()
  })
  assert.deepEqual(mockState.exitCodes, [1])
})
