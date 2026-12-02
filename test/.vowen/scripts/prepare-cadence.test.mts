import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withEnvSync } from '../../../.vowen/scripts/env/rewire.mts'
import { SEED_REL } from '../../../.vowen/scripts/pack/fetcher.mts'
import { sharedTemplateBasePath } from '../../../.vowen/scripts/paths/util.mts'

interface PrepareCadenceMockState {
  existsSync?: ((filePath: string) => boolean) | undefined
  spawn?:
    | ((
        command: string,
        args?: readonly string[],
        options?: Record<string, unknown>,
      ) => Promise<unknown> & { process: { unref: () => void } })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.prepareCadence.test.mocks')
const mockState: PrepareCadenceMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const PREPARE_CADENCE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'prepare-cadence.mts'),
).href
const MOCK_QUERY = '?prepare-cadence-mock=1'

function scriptUrl(relPath: string): string {
  return pathToFileURL(path.join(SCRIPTS_DIR, relPath)).href
}

const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${scriptUrl('process/child-process.mts')}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.prepareCadence.test.mocks')]
export function spawn(command, args, options) {
  if (!state.spawn) {
    throw new Error('Unexpected unmocked spawn: ' + command)
  }
  return state.spawn(command, args, options)
}
`,
  ],
  [
    `node:fs${MOCK_QUERY}`,
    `
import * as real from 'node:fs'
const state = globalThis[Symbol.for('vowen.prepareCadence.test.mocks')]
export const mkdirSync = real.mkdirSync
export const readFileSync = real.readFileSync
export const writeFileSync = real.writeFileSync
export function existsSync(filePath) {
  return state.existsSync ? state.existsSync(filePath) : real.existsSync(filePath)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === PREPARE_CADENCE_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const wrapperSource = WRAPPER_SOURCES.get(url)
    if (wrapperSource !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source: wrapperSource,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  PACK_ENSURE_ARGS,
  isPackConsumerCheckout,
  packEnsureScriptPath,
  probePackFreshness,
  readCadenceStamp,
  resolveProbeRepoRoot,
  shouldRunCadence,
  writeCadenceStamp,
} = await import('../../../.vowen/scripts/prepare-cadence.mts')

function resetMocks(): void {
  mockState.existsSync = undefined
  mockState.spawn = undefined
}

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('PACK_ENSURE_ARGS passes --quiet to dep-0 ensure-current', () => {
  assert.deepEqual(PACK_ENSURE_ARGS, ['--quiet'])
})

test('readCadenceStamp parses positive finite timestamps and rejects invalid or missing files', t => {
  const dir = makeTempDir(t, 'vowen-cadence-read-')

  assert.equal(readCadenceStamp(path.join(dir, 'missing.stamp')), undefined)
  assert.equal(readCadenceStamp(dir), undefined)

  const validFile = path.join(dir, 'valid.stamp')
  writeFileSync(validFile, '  1700000000123 \n', 'utf8')
  assert.equal(readCadenceStamp(validFile), 1_700_000_000_123)

  for (const [name, content] of [
    ['empty', '   '],
    ['zero', '0'],
    ['negative', '-42'],
    ['nan', 'not-a-timestamp'],
    ['infinity', 'Infinity'],
  ] as const) {
    const stampPath = path.join(dir, `${name}.stamp`)
    writeFileSync(stampPath, content, 'utf8')
    assert.equal(readCadenceStamp(stampPath), undefined, `case ${name}`)
  }
})

test('shouldRunCadence checks missing stamp, future clock skew, and TTL boundary', () => {
  const ttl = 4 * 60 * 60 * 1000
  const now = 1_700_000_000_000

  assert.equal(shouldRunCadence(undefined, now, ttl), true)
  assert.equal(shouldRunCadence(now + 1, now, ttl), true)
  assert.equal(shouldRunCadence(now - ttl, now, ttl), true)
  assert.equal(shouldRunCadence(now - ttl - 1, now, ttl), true)
  assert.equal(shouldRunCadence(now - ttl + 1, now, ttl), false)
  assert.equal(shouldRunCadence(now, now, ttl), false)
})

test('writeCadenceStamp creates parent directories, writes timestamp, and ignores write errors', t => {
  const dir = makeTempDir(t, 'vowen-cadence-write-')
  const nestedStamp = path.join(dir, 'nested', 'state', 'cadence.stamp')

  writeCadenceStamp(nestedStamp, 1_700_000_123_456)
  assert.equal(existsSync(nestedStamp), true)
  assert.equal(readFileSync(nestedStamp, 'utf8'), '1700000123456')

  // Parent path is a regular file, so mkdirSync fails and is swallowed.
  const blockingFile = path.join(dir, 'blocker')
  writeFileSync(blockingFile, 'x', 'utf8')
  assert.doesNotThrow(() => {
    writeCadenceStamp(path.join(blockingFile, 'child.stamp'), 1_700_000_999_999)
  })
})

test('isPackConsumerCheckout distinguishes producer checkouts, consumer checkouts, and bare directories', t => {
  const dir = makeTempDir(t, 'vowen-cadence-consumer-')

  assert.equal(isPackConsumerCheckout(dir), false)

  const seedAbs = path.join(dir, SEED_REL)
  mkdirSync(path.dirname(seedAbs), { recursive: true })
  writeFileSync(seedAbs, 'export {}\n', 'utf8')
  assert.equal(isPackConsumerCheckout(dir), true)
  assert.equal(packEnsureScriptPath(dir), seedAbs)

  mkdirSync(sharedTemplateBasePath(dir), { recursive: true })
  assert.equal(isPackConsumerCheckout(dir), false)
})

test('packEnsureScriptPath returns seed path only when seed exists', t => {
  const dir = makeTempDir(t, 'vowen-cadence-seed-')
  assert.equal(packEnsureScriptPath(dir), undefined)

  const seedAbs = path.join(dir, SEED_REL)
  mkdirSync(path.dirname(seedAbs), { recursive: true })
  writeFileSync(seedAbs, 'export {}\n', 'utf8')
  assert.equal(packEnsureScriptPath(dir), seedAbs)
})

test('resolveProbeRepoRoot prefers non-empty CLAUDE_PROJECT_DIR and falls back on empty or unset', () => {
  const fallback = '/fallback/repo'

  assert.equal(
    withEnvSync({ CLAUDE_PROJECT_DIR: '/runner/project' }, () =>
      resolveProbeRepoRoot(fallback),
    ),
    '/runner/project',
  )
  assert.equal(
    withEnvSync({ CLAUDE_PROJECT_DIR: '' }, () =>
      resolveProbeRepoRoot(fallback),
    ),
    fallback,
  )
  assert.equal(
    withEnvSync({ CLAUDE_PROJECT_DIR: undefined }, () =>
      resolveProbeRepoRoot(fallback),
    ),
    fallback,
  )
})

test('probePackFreshness spawns detached child for consumer checkouts and fails open on errors', async t => {
  resetMocks()
  t.after(resetMocks)

  const dir = makeTempDir(t, 'vowen-cadence-probe-')
  assert.equal(probePackFreshness(dir), false)

  const seedAbs = path.join(dir, SEED_REL)
  mkdirSync(path.dirname(seedAbs), { recursive: true })
  writeFileSync(seedAbs, 'export {}\n', 'utf8')

  // Seed disappears between isPackConsumerCheckout and packEnsureScriptPath.
  let seedChecks = 0
  mockState.existsSync = filePath => {
    if (filePath === seedAbs) {
      seedChecks += 1
      return seedChecks === 1
    }
    return existsSync(filePath)
  }
  assert.equal(probePackFreshness(dir), false)
  mockState.existsSync = undefined

  // Detached child succeeds and unrefs, swallowing async rejection via .catch.
  let unrefCalls = 0
  let spawnCmd = ''
  let spawnArgs: readonly string[] | undefined
  let spawnOptions: Record<string, unknown> | undefined
  mockState.spawn = (cmd, args, options) => {
    spawnCmd = cmd
    spawnArgs = args
    spawnOptions = options
    const child = Promise.reject(
      new Error('background exit'),
    ) as Promise<unknown> & {
      process: { unref: () => void }
    }
    child.process = {
      unref() {
        unrefCalls += 1
      },
    }
    return child
  }

  assert.equal(probePackFreshness(dir), true)
  assert.equal(spawnCmd, process.execPath)
  assert.deepEqual(spawnArgs, [seedAbs, ...PACK_ENSURE_ARGS])
  assert.deepEqual(spawnOptions, {
    cwd: dir,
    detached: true,
    stdio: 'ignore',
  })
  assert.equal(unrefCalls, 1)
  // Allow microtask queue to flush child.catch handler cleanly.
  await new Promise<void>(resolve => setImmediate(resolve))

  // Synchronous spawn throw fails open with false.
  mockState.spawn = () => {
    throw new Error('spawn failed')
  }
  assert.equal(probePackFreshness(dir), false)
})
