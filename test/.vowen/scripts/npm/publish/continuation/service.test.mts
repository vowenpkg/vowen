import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { NpmContinuationState } from '../../../../../../.vowen/scripts/npm/publish/continuation/state.mts'

const MOCK_KEY = Symbol.for('vowen.test.continuationServiceMocks')

interface CaptureCall {
  command: string
  args: string[]
  cwd: string
}

interface ServiceMockState {
  unitRoot: string
  env: Record<string, string | undefined>
  captureCalls: CaptureCall[]
  captureHandler: (
    command: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
}

const mockState: ServiceMockState = {
  unitRoot: os.tmpdir(),
  env: {},
  captureCalls: [],
  captureHandler: async () => ({ code: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cont-service-unit-path') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.continuationServiceMocks')]
          export function serviceUnitPath(platform, opts) {
            return path.join(state.unitRoot, platform, \`\${opts?.name ?? opts?.label ?? 'unit'}.unit\`)
          }
        `,
      }
    }
    if (url === 'mock:cont-service-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.continuationServiceMocks')]
          export async function runCapture(command, args, cwd) {
            state.captureCalls.push({ command, args, cwd })
            return state.captureHandler(command, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:cont-service-env') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.continuationServiceMocks')]
          export function getEnvValue(name) {
            return state.env[name]
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/npm/publish/continuation/service.mts',
      )
    ) {
      if (specifier === '../../../ai/balancer/service.mts') {
        return { shortCircuit: true, url: 'mock:cont-service-unit-path' }
      }
      if (specifier === '../../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:cont-service-shared' }
      }
      if (specifier === '../../../env/rewire.mts') {
        return { shortCircuit: true, url: 'mock:cont-service-env' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { registerNpmContinuationService } =
  await import('../../../../../../.vowen/scripts/npm/publish/continuation/service.mts')

test.after(() => {
  hooks.deregister()
})

const STATE: NpmContinuationState = {
  schemaVersion: 1,
  id: 'a'.repeat(64),
  repository: 'vowen-org/vowen',
  sourceSha: 'b'.repeat(40),
  packageName: 'vowen',
  version: '1.2.3',
  stageId: '11111111-1111-4111-8111-111111111111',
  runId: 42,
  runAttempt: 1,
  coordinatorId: '22222222-2222-4222-8222-222222222222',
  state: 'pending',
  starts: 0,
}

function setPlatform(t: test.TestContext, platform: string): void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  })
  t.after(() => {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  })
}

test('registerNpmContinuationService rejects unsupported platforms', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cont-svc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  setPlatform(t, 'freebsd')

  await assert.rejects(
    () => registerNpmContinuationService(dir, STATE),
    /Npm continuation supervisor is unavailable\./,
  )
})

test('registerNpmContinuationService writes plist and kickstarts or bootstraps on darwin', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cont-darwin-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    mockState.captureCalls.length = 0
    mockState.env = {}
  })
  mockState.unitRoot = path.join(dir, 'units')
  mockState.env = { SHELL: '/bin/zsh' }
  setPlatform(t, 'darwin')

  // Case 1: launchctl print returns 0 (loaded) -> kickstart succeeds.
  mockState.captureHandler = async () => ({ code: 0, stdout: '' })
  await registerNpmContinuationService(dir, STATE)

  const unitPath = path.join(
    mockState.unitRoot,
    'darwin',
    `socket-npm-${STATE.id}.unit`,
  )
  assert.equal(existsSync(unitPath), true)
  const plist = readFileSync(unitPath, 'utf8')
  assert.match(plist, /dev\.vowen\.npm\./)
  assert.match(plist, /--continue-stage/)
  assert.match(plist, /\/bin\/zsh/)
  assert.equal(mockState.captureCalls[0]?.command, 'launchctl')
  assert.equal(mockState.captureCalls[0]?.args[0], 'print')
  assert.equal(mockState.captureCalls[1]?.args[0], 'kickstart')

  // Case 2: launchctl print returns 1 (not loaded) -> bootstrap succeeds; also without SHELL & getuid.
  mockState.captureCalls.length = 0
  mockState.env = {}
  const originalGetuid = Object.getOwnPropertyDescriptor(process, 'getuid')
  Object.defineProperty(process, 'getuid', {
    value: undefined,
    configurable: true,
  })
  t.after(() => {
    if (originalGetuid) {
      Object.defineProperty(process, 'getuid', originalGetuid)
    }
  })

  mockState.captureHandler = async (_cmd, args) => ({
    code: args[0] === 'print' ? 1 : 0,
    stdout: '',
  })
  await registerNpmContinuationService(dir, STATE)
  assert.equal(mockState.captureCalls[1]?.args[0], 'bootstrap')
  assert.equal(mockState.captureCalls[1]?.args[1], 'gui/')
  const plistDefaultShell = readFileSync(unitPath, 'utf8')
  assert.match(plistDefaultShell, /\/bin\/sh/)

  // Case 3: bootstrap fails -> throws registration error.
  mockState.captureHandler = async () => ({ code: 5, stdout: '' })
  await assert.rejects(
    () => registerNpmContinuationService(dir, STATE),
    /Npm continuation registration failed\..*Saw exit 5/,
  )
})

test('registerNpmContinuationService configures systemd user service on linux', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cont-linux-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    mockState.captureCalls.length = 0
    mockState.env = {}
  })
  mockState.unitRoot = path.join(dir, 'units')
  setPlatform(t, 'linux')

  // All 3 systemctl calls succeed.
  mockState.captureHandler = async () => ({ code: 0, stdout: '' })
  await registerNpmContinuationService(dir, STATE)
  assert.deepEqual(
    mockState.captureCalls.map(c => c.args),
    [
      ['--user', 'daemon-reload'],
      ['--user', 'enable', '--now', `socket-npm-${STATE.id}.service`],
      ['--user', 'start', `socket-npm-${STATE.id}.service`],
    ],
  )

  // Fail on daemon-reload (skips enable and start).
  mockState.captureCalls.length = 0
  mockState.captureHandler = async () => ({ code: 1, stdout: '' })
  await assert.rejects(
    () => registerNpmContinuationService(dir, STATE),
    /Saw exit 1/,
  )
  assert.equal(mockState.captureCalls.length, 1)

  // Fail on enable (skips start).
  mockState.captureCalls.length = 0
  mockState.captureHandler = async (_cmd, args) => ({
    code: args[1] === 'enable' ? 2 : 0,
    stdout: '',
  })
  await assert.rejects(
    () => registerNpmContinuationService(dir, STATE),
    /Saw exit 2/,
  )
  assert.equal(mockState.captureCalls.length, 2)

  // Fail on start.
  mockState.captureCalls.length = 0
  mockState.captureHandler = async (_cmd, args) => ({
    code: args[1] === 'start' ? 3 : 0,
    stdout: '',
  })
  await assert.rejects(
    () => registerNpmContinuationService(dir, STATE),
    /Saw exit 3/,
  )
  assert.equal(mockState.captureCalls.length, 3)
})

test('registerNpmContinuationService writes UTF-16LE XML and registers schtasks on win32', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cont-win32-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    mockState.captureCalls.length = 0
    mockState.env = {}
  })
  mockState.unitRoot = path.join(dir, 'units')
  setPlatform(t, 'win32')

  mockState.captureHandler = async () => ({ code: 0, stdout: '' })
  await registerNpmContinuationService(dir, STATE)

  const unitPath = path.join(
    mockState.unitRoot,
    'win32',
    `socket-npm-${STATE.id}.unit`,
  )
  const xml = readFileSync(unitPath, 'utf16le')
  assert.match(xml, /Continue vowen@1\.2\.3/)
  assert.deepEqual(
    mockState.captureCalls.map(c => c.args),
    [
      ['/Create', '/TN', `socket-npm-${STATE.id}`, '/XML', unitPath, '/F'],
      ['/Run', '/TN', `socket-npm-${STATE.id}`],
    ],
  )

  // Fail on /Create (skips /Run).
  mockState.captureCalls.length = 0
  mockState.captureHandler = async () => ({ code: 4, stdout: '' })
  await assert.rejects(
    () => registerNpmContinuationService(dir, STATE),
    /Saw exit 4/,
  )
  assert.equal(mockState.captureCalls.length, 1)

  // Fail on /Run.
  mockState.captureCalls.length = 0
  mockState.captureHandler = async (_cmd, args) => ({
    code: args[0] === '/Run' ? 6 : 0,
    stdout: '',
  })
  await assert.rejects(
    () => registerNpmContinuationService(dir, STATE),
    /Saw exit 6/,
  )
  assert.equal(mockState.captureCalls.length, 2)
})
