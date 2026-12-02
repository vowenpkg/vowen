import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/gitmodules-contract.mts', import.meta.url),
)

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface ContractMockState {
  logs: LogCall[]
}

const MOCK_KEY = Symbol.for('vowen.test.gitmodulesContractMocks')
const mockState: ContractMockState = {
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:gitmodules-contract-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitmodulesContractMocks')]
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/gitmodules-contract.mts')
    ) {
      if (specifier === './process/script-output.mts') {
        return {
          shortCircuit: true,
          url: 'mock:gitmodules-contract-script-output',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

// Note: gitmodules-contract.mts binds `REPO_ROOT` by value from `./paths.mts`
// at import time, so we point `path.join` to our temp repo root per test via
// `t.mock.method(path, 'join', ...)` or a per-test temp REPO_ROOT.
const { main } = await import('../../../.vowen/scripts/gitmodules-contract.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('main prints contract and exits 0 without --audit', t => {
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })

  mockState.logs.length = 0
  process.argv = ['node', SCRIPT_PATH]
  const code = main()
  assert.equal(code, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'log')
  assert.match(
    mockState.logs[0]?.message ?? '',
    /The \.gitmodules pin-comment contract/,
  )
})

test('main --audit returns 0 when repo has no .gitmodules', t => {
  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'gitmodules-none-'))
  t.after(() => rmSync(tmpRepo, { recursive: true, force: true }))

  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
  t.mock.method(path, 'join', (...parts: string[]) => {
    if (parts.at(-1) === '.gitmodules') {
      return `${tmpRepo}/.gitmodules`
    }
    return parts.join('/')
  })

  mockState.logs.length = 0
  process.argv = ['node', SCRIPT_PATH, '--audit']
  const code = main()
  assert.equal(code, 0)
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'success' &&
        entry.message.includes('No .gitmodules in this repo'),
    ),
  )
})

test('main --audit returns 0 when all entries satisfy the pin contract', t => {
  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'gitmodules-pass-'))
  t.after(() => rmSync(tmpRepo, { recursive: true, force: true }))

  const gitmodulesPath = `${tmpRepo}/.gitmodules`
  writeFileSync(
    gitmodulesPath,
    [
      '# alpha-v1.2.3 (2026-01-01) sha256:abc',
      '[submodule "alpha"]',
      '\tpath = vendor/alpha',
      '\turl = https://example.com/alpha.git',
      '',
      '# no-release-tag: snapshot only',
      '# beta-v2026.02.01 (2026-02-01) sha256:def',
      '[submodule "beta"]',
      '\tpath = vendor/beta',
      '\turl = https://example.com/beta.git',
      '',
    ].join('\n'),
    'utf8',
  )

  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
  t.mock.method(path, 'join', (...parts: string[]) => {
    if (parts.at(-1) === '.gitmodules') {
      return gitmodulesPath
    }
    return parts.join('/')
  })

  mockState.logs.length = 0
  process.argv = ['node', SCRIPT_PATH, '--audit']
  const code = main()
  assert.equal(code, 0)
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('Audit of 2 entry(ies):'),
    ),
  )
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('ok    alpha  (1 comment line(s) above)'),
    ),
  )
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('ok    beta  (2 comment line(s) above)'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'success' &&
        entry.message.includes('Every entry satisfies the contract.'),
    ),
  )
})

test('main --audit returns 1 when any entry violates the pin contract', t => {
  const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'gitmodules-fail-'))
  t.after(() => rmSync(tmpRepo, { recursive: true, force: true }))

  const gitmodulesPath = `${tmpRepo}/.gitmodules`
  writeFileSync(
    gitmodulesPath,
    [
      '# okpkg-v1.0.0',
      '[submodule "okpkg"]',
      '\tpath = vendor/okpkg',
      '\turl = https://example.com/okpkg.git',
      '',
      '# missing version prefix',
      '[submodule "badpkg"]',
      '\tpath = vendor/badpkg',
      '\turl = https://example.com/badpkg.git',
      '',
    ].join('\n'),
    'utf8',
  )

  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
  t.mock.method(path, 'join', (...parts: string[]) => {
    if (parts.at(-1) === '.gitmodules') {
      return gitmodulesPath
    }
    return parts.join('/')
  })

  mockState.logs.length = 0
  process.argv = ['node', SCRIPT_PATH, '--audit']
  const code = main()
  assert.equal(code, 1)
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('ok    okpkg  (1 comment line(s) above)'),
    ),
  )
  assert.ok(
    mockState.logs.some(entry =>
      entry.message.includes('FAIL  badpkg  (1 comment line(s) above)'),
    ),
  )
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'error' &&
        entry.message.includes(
          '1 entry(ies) have no matching comment on the line immediately above.',
        ),
    ),
  )
})

test('CLI supports --describe and --help safely', () => {
  const describeRes = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /\.gitmodules pin-comment contract/)

  const helpRes = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /--audit/)
})
