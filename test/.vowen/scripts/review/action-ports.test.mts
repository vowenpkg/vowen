import assert from 'node:assert/strict'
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
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as ActionPortsModule from '../../../../.vowen/scripts/review/action-ports.mts'
import type { CompositePort } from '../../../../.vowen/scripts/github/action-port-map.mts'
import { upstreamSubmoduleName as realUpstreamSubmoduleName } from '../../../../.vowen/scripts/github/action-port-map.mts'

interface LogEntry {
  level:
    | 'error'
    | 'fail'
    | 'group'
    | 'groupEnd'
    | 'info'
    | 'log'
    | 'success'
    | 'warn'
  message: string
}

interface SpawnResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
}

interface ActionPortsMockState {
  isMainModule: boolean
  logs: LogEntry[]
  portMap: Record<string, readonly CompositePort[]>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<number>; meta: unknown }>
  scriptArgs: string[]
  scriptStdioCalls: unknown[]
  spawn: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<SpawnResult>
}

const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-action-ports-'))
const templatePortMapPath = path.join(
  tempRepoRoot,
  'template',
  'base',
  'universal',
  'scripts',
  'vowen',
  'github',
  'action-port-map.mts',
)
mkdirSync(path.dirname(templatePortMapPath), { recursive: true })

const MOCK_KEY = Symbol.for('vowen.review.actionPorts.test.mocks')
const mockState: ActionPortsMockState = {
  isMainModule: true,
  logs: [],
  portMap: {},
  repoRoot: tempRepoRoot,
  runMainCalls: [],
  scriptArgs: [],
  scriptStdioCalls: [],
  spawn: async () => {
    throw new Error('Unexpected unmocked spawn call')
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const ACTION_PORTS_URL = resolveUrl(
  '../../../../.vowen/scripts/review/action-ports.mts',
)
const SCRIPT_OUTPUT_URL = resolveUrl(
  '../../../../.vowen/scripts/process/script-output.mts',
)
const CHILD_PROCESS_URL = resolveUrl(
  '../../../../.vowen/scripts/process/child-process.mts',
)
const PATHS_URL = resolveUrl('../../../../.vowen/scripts/paths.mts')
const PORT_MAP_URL = resolveUrl(
  '../../../../.vowen/scripts/github/action-port-map.mts',
)
const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ACTION_PORTS_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === SCRIPT_OUTPUT_URL) {
        return { shortCircuit: true, url: 'mock:action-ports-script-output' }
      }
      if (resolved.url === CHILD_PROCESS_URL) {
        return { shortCircuit: true, url: 'mock:action-ports-child-process' }
      }
      if (resolved.url === PATHS_URL) {
        return { shortCircuit: true, url: 'mock:action-ports-paths' }
      }
      if (resolved.url === PORT_MAP_URL) {
        return { shortCircuit: true, url: 'mock:action-ports-port-map' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:action-ports-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:action-ports-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:action-ports-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.actionPorts.test.mocks')]
export function getScriptArgs() {
  return [...state.scriptArgs]
}
export function scriptStdio(stdio) {
  state.scriptStdioCalls.push(stdio)
  return stdio
}
export function getScriptLogger() {
  return {
    info: message => state.logs.push({ level: 'info', message }),
    log: message => state.logs.push({ level: 'log', message }),
    warn: message => state.logs.push({ level: 'warn', message }),
    error: message => state.logs.push({ level: 'error', message }),
    fail: message => state.logs.push({ level: 'fail', message }),
    success: message => state.logs.push({ level: 'success', message }),
    group: message => state.logs.push({ level: 'group', message }),
    groupEnd: () => state.logs.push({ level: 'groupEnd', message: '' }),
  }
}
`,
      }
    }
    if (url === 'mock:action-ports-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.actionPorts.test.mocks')]
export function spawn(command, args = [], options = {}) {
  return state.spawn(command, args, options)
}
`,
      }
    }
    if (url === 'mock:action-ports-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.actionPorts.test.mocks')]
export const REPO_ROOT = state.repoRoot
`,
      }
    }
    if (url === 'mock:action-ports-port-map') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from ${JSON.stringify(PORT_MAP_URL)}
const state = globalThis[Symbol.for('vowen.review.actionPorts.test.mocks')]
export const upstreamSubmoduleName = real.upstreamSubmoduleName
export const COMPOSITE_ACTION_PORTS = new Proxy(
  {},
  {
    get(_target, prop) {
      return state.portMap[prop]
    },
    has(_target, prop) {
      return Object.hasOwn(state.portMap, prop)
    },
    ownKeys() {
      return Object.keys(state.portMap)
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (!Object.hasOwn(state.portMap, prop)) return undefined
      return { enumerable: true, configurable: true, value: state.portMap[prop] }
    },
  },
)
`,
      }
    }
    if (url === 'mock:action-ports-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.actionPorts.test.mocks')]
export function isMainModule() {
  return state.isMainModule
}
`,
      }
    }
    if (url === 'mock:action-ports-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.actionPorts.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const mod = (await import(ACTION_PORTS_URL)) as typeof ActionPortsModule

test.after(() => {
  hooks.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks() {
  mockState.logs = []
  mockState.portMap = {}
  mockState.scriptArgs = []
  mockState.scriptStdioCalls = []
  mockState.spawn = async () => {
    throw new Error('Unexpected unmocked spawn call')
  }
}

function makeGitmoduleEntry(
  overrides: Partial<{
    name: string
    branch: string | undefined
    ref: string | undefined
  }> = {},
) {
  return {
    name: overrides.name ?? 'upstream/actions-checkout',
    line: 1,
    path: 'upstream/actions-checkout',
    url: 'https://github.com/actions/checkout.git',
    branch: overrides.branch,
    ref: overrides.ref,
    shallow: true,
    sparse: undefined,
    sparseMode: undefined,
    hasSparse: false,
    verify: undefined,
    fullCheckoutReason: undefined,
    headerSha: undefined,
    headerDate: undefined,
    headerPrefix: undefined,
  }
}

test('entrypoint registers main with SCRIPT_META when isMainModule is true', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const meta = mockState.runMainCalls[0]!.meta as {
    describe: string
    help: string
    json: string
  }
  assert.match(meta.describe, /composite ports/i)
  assert.match(meta.help, /--advance/)
  assert.equal(meta.json, 'result')
})

test('parseActionYmlSurface parses inputs and outputs with CRLF and ignores nested/other sections', () => {
  const yml = [
    "name: 'Example'",
    'inputs:',
    '  # comment inside inputs',
    '  fetch-depth:',
    '    description: Depth to fetch',
    '    required: false',
    '  ref_name:',
    '    default: main',
    'outputs:',
    '  commit-sha:',
    '    description: Resolved commit',
    'runs:',
    '  using: composite',
    '  steps:',
    '    - run: echo ok',
  ].join('\r\n')

  assert.deepEqual(mod.parseActionYmlSurface(yml), {
    inputs: ['fetch-depth', 'ref_name'],
    outputs: ['commit-sha'],
  })
  assert.deepEqual(mod.parseActionYmlSurface(''), {
    inputs: [],
    outputs: [],
  })
})

test('diffSurface computes added and removed inputs and outputs', () => {
  const delta = mod.diffSurface(
    { inputs: ['a', 'b'], outputs: ['x'] },
    { inputs: ['b', 'c'], outputs: ['y'] },
  )
  assert.deepEqual(delta, {
    addedInputs: ['c'],
    removedInputs: ['a'],
    addedOutputs: ['y'],
    removedOutputs: ['x'],
  })
})

test('fetchActionYml decodes base64 content and surfaces gh errors', async () => {
  resetMocks()
  const calls: Array<{ cmd: string; args: readonly string[] }> = []
  mockState.spawn = async (cmd, args) => {
    calls.push({ cmd, args })
    return {
      code: 0,
      signal: null,
      stdout: `${Buffer.from('inputs:\n  token:\n', 'utf8').toString('base64')}\n`,
      stderr: '',
    }
  }
  const content = await mod.fetchActionYml('actions/checkout', 'v4.0.0')
  assert.equal(content, 'inputs:\n  token:\n')
  assert.deepEqual(calls, [
    {
      cmd: 'gh',
      args: [
        'api',
        'repos/actions/checkout/contents/action.yml?ref=v4.0.0',
        '--jq',
        '.content',
      ],
    },
  ])
  assert.deepEqual(mockState.scriptStdioCalls, [['ignore', 'pipe', 'pipe']])

  mockState.spawn = async () => ({
    code: 1,
    signal: null,
    stdout: 'stdout err',
    stderr: '  stderr err  ',
  })
  await assert.rejects(
    () => mod.fetchActionYml('actions/checkout', 'v4.0.0'),
    /gh api repos\/actions\/checkout\/contents\/action\.yml\?ref=v4\.0\.0 failed \(exit 1\): stderr err/,
  )

  mockState.spawn = async () => ({
    code: 2,
    signal: null,
    stdout: '  fallback stdout err  ',
    stderr: '   ',
  })
  await assert.rejects(
    () => mod.fetchActionYml('actions/checkout', 'v4.0.0'),
    /failed \(exit 2\): fallback stdout err/,
  )
})

test('findBehindPorts filters branch-pinned, missing, branchless, and current ports in sorted order', () => {
  const portMap: Record<string, readonly CompositePort[]> = {
    'z-port': [{ portedAt: 'v1.0.0', upstream: 'owner/z' }],
    'a-port': [
      { portedAt: 'main', portedSha: 'abc', upstream: 'owner/branch-pinned' },
      { portedAt: 'v1.0.0', upstream: 'owner/a' },
    ],
    'm-missing': [{ portedAt: 'v1.0.0', upstream: 'owner/missing' }],
    'n-no-branch': [{ portedAt: 'v1.0.0', upstream: 'owner/no-branch' }],
    'c-current': [{ portedAt: 'v2.0.0', upstream: 'owner/current' }],
  }
  const entries = [
    makeGitmoduleEntry({
      name: realUpstreamSubmoduleName('owner/z'),
      branch: 'v1.1.0',
    }),
    makeGitmoduleEntry({
      name: realUpstreamSubmoduleName('owner/a'),
      branch: 'v1.2.0',
    }),
    makeGitmoduleEntry({
      name: realUpstreamSubmoduleName('owner/branch-pinned'),
      branch: 'other',
    }),
    makeGitmoduleEntry({
      name: realUpstreamSubmoduleName('owner/no-branch'),
      branch: undefined,
    }),
    makeGitmoduleEntry({
      name: realUpstreamSubmoduleName('owner/current'),
      branch: 'v2.0.0',
    }),
  ]

  const behind = mod.findBehindPorts(entries, portMap)
  assert.deepEqual(
    behind.map(b => ({ composite: b.composite, pinTag: b.pinTag })),
    [
      { composite: 'a-port', pinTag: 'v1.2.0' },
      { composite: 'z-port', pinTag: 'v1.1.0' },
    ],
  )
})

test('advancePortedAt handles unknown composite, lock-step, missing line, and successful update', () => {
  resetMocks()
  const portMap: Record<string, readonly CompositePort[]> = {
    checkout: [
      { portedAt: 'main', portedSha: 'deadbeef', upstream: 'actions/toolkit' },
      { portedAt: 'v4.0.0', upstream: 'actions/checkout' },
    ],
    empty: [],
  }
  const mapPath = path.join(tempRepoRoot, 'custom-port-map.mts')

  assert.equal(
    mod.advancePortedAt('missing', [], { portMap, portMapPath: mapPath }),
    1,
  )
  assert.match(mockState.logs.at(-1)!.message, /no port-map entry/)

  mockState.logs = []
  const currentEntries = [
    makeGitmoduleEntry({
      name: realUpstreamSubmoduleName('actions/checkout'),
      branch: 'v4.0.0',
    }),
  ]
  assert.equal(
    mod.advancePortedAt('checkout', currentEntries, {
      portMap,
      portMapPath: mapPath,
    }),
    0,
  )
  assert.match(mockState.logs.at(-1)!.message, /already in lock-step/)

  mockState.logs = []
  const behindEntries = [
    makeGitmoduleEntry({
      name: realUpstreamSubmoduleName('actions/checkout'),
      branch: 'v4.1.0',
    }),
  ]
  writeFileSync(
    mapPath,
    "export const MAP = {\n  checkout: 'different shape',\n}\n",
  )
  assert.equal(
    mod.advancePortedAt('checkout', behindEntries, {
      portMap,
      portMapPath: mapPath,
    }),
    1,
  )
  assert.match(
    mockState.logs.at(-1)!.message,
    /could not find the expected map line/,
  )

  mockState.logs = []
  writeFileSync(
    mapPath,
    "export const MAP = {\n  'checkout': [{ portedAt: 'v4.0.0', upstream: 'actions/checkout' }],\n}\n",
  )
  assert.equal(
    mod.advancePortedAt('checkout', behindEntries, {
      portMap,
      portMapPath: mapPath,
    }),
    0,
  )
  const updated = readFileSync(mapPath, 'utf8')
  assert.match(updated, /portedAt: 'v4\.1\.0'/)
  assert.equal(mockState.logs[0]!.level, 'success')
  assert.match(
    mockState.logs[0]!.message,
    /advanced portedAt v4\.0\.0 -> v4\.1\.0/,
  )
  assert.ok(mockState.logs.some(entry => entry.level === 'group'))
  assert.ok(mockState.logs.some(entry => entry.level === 'groupEnd'))
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'log' &&
        entry.message.includes(
          'fix(vowen): advance checkout portedAt to v4.1.0',
        ),
    ),
  )
})

test('main handles --advance missing arg, --advance success, current read mode, and behind reports', async () => {
  const runMainEntry = mockState.runMainCalls[0]!.fn

  // --advance without composite name
  resetMocks()
  mockState.scriptArgs = ['--advance']
  assert.equal(await runMainEntry(), 1)
  assert.equal(mockState.logs[0]!.level, 'fail')
  assert.match(mockState.logs[0]!.message, /--advance needs a composite name/)

  // Write fake .gitmodules and template port map in tempRepoRoot
  writeFileSync(
    path.join(tempRepoRoot, '.gitmodules'),
    [
      '[submodule "upstream/actions-checkout"]',
      '  path = upstream/actions-checkout',
      '  url = https://github.com/actions/checkout.git',
      '  branch = v4.2.0',
      '  shallow = true',
      '[submodule "upstream/actions-cache"]',
      '  path = upstream/actions-cache',
      '  url = https://github.com/actions/cache.git',
      '  branch = v3.1.0',
      '  shallow = true',
      '[submodule "upstream/actions-setup-node"]',
      '  path = upstream/actions-setup-node',
      '  url = https://github.com/actions/setup-node.git',
      '  branch = v4.1.0',
      '  shallow = true',
      '',
    ].join('\n'),
  )
  writeFileSync(
    templatePortMapPath,
    "export const COMPOSITE_ACTION_PORTS = {\n  'checkout': [{ portedAt: 'v4.0.0', upstream: 'actions/checkout' }],\n}\n",
  )

  // --advance <composite> using default TEMPLATE_PORT_MAP and COMPOSITE_ACTION_PORTS
  resetMocks()
  mockState.portMap = {
    checkout: [{ portedAt: 'v4.0.0', upstream: 'actions/checkout' }],
  }
  mockState.scriptArgs = ['--advance', 'checkout']
  assert.equal(await runMainEntry(), 0)
  assert.match(
    readFileSync(templatePortMapPath, 'utf8'),
    /portedAt: 'v4\.2\.0'/,
  )

  // Read mode: all current
  resetMocks()
  mockState.portMap = {
    checkout: [{ portedAt: 'v4.2.0', upstream: 'actions/checkout' }],
  }
  assert.equal(await runMainEntry(), 0)
  assert.equal(mockState.logs[0]!.level, 'success')
  assert.match(mockState.logs[0]!.message, /All composite ports are current/)

  // Read mode: behind ports covering added/removed inputs, no key change, and fetch error
  resetMocks()
  mockState.portMap = {
    checkout: [{ portedAt: 'v4.0.0', upstream: 'actions/checkout' }],
    cache: [{ portedAt: 'v3.0.0', upstream: 'actions/cache' }],
    setup: [{ portedAt: 'v4.0.0', upstream: 'actions/setup-node' }],
  }
  const b64 = (yml: string) => Buffer.from(yml, 'utf8').toString('base64')
  mockState.spawn = async (_cmd, args) => {
    const url = args[1] ?? ''
    if (url.includes('actions/cache') && url.includes('v3.0.0')) {
      return {
        code: 0,
        signal: null,
        stdout: b64('inputs:\n  old:\n  keep:\n'),
        stderr: '',
      }
    }
    if (url.includes('actions/cache') && url.includes('v3.1.0')) {
      return {
        code: 0,
        signal: null,
        stdout: b64('inputs:\n  keep:\n  new:\n'),
        stderr: '',
      }
    }
    if (url.includes('actions/checkout')) {
      return {
        code: 0,
        signal: null,
        stdout: b64('inputs:\n  ref:\n'),
        stderr: '',
      }
    }
    return { code: 1, signal: null, stdout: '', stderr: 'offline' }
  }

  assert.equal(await runMainEntry(), 1)
  assert.equal(mockState.logs[0]!.level, 'fail')
  const report = mockState.logs[0]!.message
  assert.match(report, /added inputs: new/)
  assert.match(report, /removed inputs: old/)
  assert.match(report, /surface diff: no input\/output keys changed\./)
  assert.match(report, /surface diff: UNAVAILABLE/)
  assert.match(report, /offline/)
})
