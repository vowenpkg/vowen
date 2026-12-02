import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SecurityPinMockState {
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  runMainCalls: Array<{
    fn: () => number
    meta: ScriptMeta | undefined
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/resolve/security-pin.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.resolve.securityPin.mocks')
const MS_PER_DAY = 86_400_000

const state: SecurityPinMockState = {
  isMainModule: () => true,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.resolve.securityPin.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.resolve.securityPin.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { SOAK_DAYS, isSoaked, main, resolveSecurityPin } =
  await import('../../../../.vowen/scripts/resolve/security-pin.mts')

test('entrypoint guard registers main(getScriptArgs()) with SCRIPT_META', t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta?.describe,
    'resolves the exact soaked version a Dependabot security fix should pin to',
  )
  assert.equal(entry.meta?.json, 'native')
  assert.match(entry.meta?.help ?? '', /resolve-security-pin/)

  const originalArgv = process.argv
  const stderrChunks: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderrChunks.push(String(chunk))
      return true
    },
  )
  process.argv = [process.execPath, SCRIPT_PATH]
  try {
    assert.equal(entry.fn(), 1)
  } finally {
    process.argv = originalArgv
  }
  assert.match(stderrChunks.join(''), /Usage:/)
})

test('isSoaked enforces known publish dates and the 7-day soak boundary', () => {
  assert.equal(SOAK_DAYS, 7)
  const now = Date.UTC(2026, 5, 15, 0, 0, 0)
  const soakWindowMs = SOAK_DAYS * MS_PER_DAY
  const publishedAt = {
    '1.0.0': now - soakWindowMs,
    '1.0.1': now - soakWindowMs + 1,
    '1.0.2': now - soakWindowMs - 1000,
  }

  assert.equal(isSoaked('9.9.9', { now, publishedAt }), false)
  assert.equal(isSoaked('1.0.0', { now, publishedAt }), true)
  assert.equal(isSoaked('1.0.1', { now, publishedAt }), false)
  assert.equal(isSoaked('1.0.2', { now, publishedAt }), true)
})

test('resolveSecurityPin returns no-candidate for invalid firstPatched or missing soaked candidates', () => {
  const now = Date.UTC(2026, 5, 15, 0, 0, 0)
  const old = now - 10 * MS_PER_DAY

  const invalid = resolveSecurityPin({
    firstPatched: 'not-a-semver',
    now,
    publishedAt: { '1.0.0': old },
    publishedVersions: ['1.0.0'],
  })
  assert.deepEqual(invalid, {
    outcome: 'no-candidate',
    pinTarget: undefined,
    reason: 'could not parse a major version from first_patched `not-a-semver`',
  })

  const noCandidate = resolveSecurityPin({
    firstPatched: '2.0.0',
    now,
    publishedAt: {
      '1.9.0': old,
      '2.0.0-rc.1': old,
      '3.0.0': now - MS_PER_DAY,
    },
    publishedVersions: ['1.9.0', '2.0.0-rc.1', '3.0.0'],
  })
  assert.deepEqual(noCandidate, {
    outcome: 'no-candidate',
    pinTarget: undefined,
    reason: 'no stable, soaked release >= 2.0.0 found in the published set',
  })
})

test('resolveSecurityPin pins to the highest soaked in-major release and ignores pre-releases', () => {
  const now = Date.UTC(2026, 5, 15, 0, 0, 0)
  const old = now - 8 * MS_PER_DAY
  const fresh = now - 2 * MS_PER_DAY

  const partial = resolveSecurityPin({
    firstPatched: '1.2.3',
    now,
    publishedAt: {
      '1.2.2': old,
      '1.2.3': old,
      '1.2.4': old,
      '1.3.0': fresh,
      '1.3.0-rc.1': old,
      '2.0.0': old,
    },
    publishedVersions: [
      '1.2.2',
      '1.2.3',
      '1.2.4',
      '1.3.0-rc.1',
      '1.3.0',
      '2.0.0',
    ],
  })
  assert.deepEqual(partial, {
    outcome: 'resolved',
    pinTarget: '1.2.4',
    reason: 'highest soaked release in major 1 (>=1.2.3)',
  })

  const higher = resolveSecurityPin({
    firstPatched: '1.2.3',
    now,
    publishedAt: {
      '1.2.3': old,
      '1.3.0': old,
    },
    publishedVersions: ['1.2.3', '1.3.0'],
  })
  assert.equal(higher.outcome, 'resolved')
  assert.equal(higher.pinTarget, '1.3.0')
})

test('resolveSecurityPin returns awaiting-soak when in-major fixes exist but none have soaked', () => {
  const now = Date.UTC(2026, 5, 15, 0, 0, 0)
  const old = now - 10 * MS_PER_DAY
  const fresh = now - MS_PER_DAY

  const result = resolveSecurityPin({
    firstPatched: '4.1.0',
    now,
    publishedAt: {
      '4.1.0': fresh,
      '4.1.1': fresh,
      '5.0.0': old,
    },
    publishedVersions: ['4.1.0', '4.1.1', '5.0.0'],
  })
  assert.deepEqual(result, {
    outcome: 'awaiting-soak',
    pinTarget: undefined,
    reason: 'in-major fix(es) 4.1.0, 4.1.1 still inside the 7-day soak',
  })
})

test('resolveSecurityPin returns cross-major with highest soaked cross-major candidate', () => {
  const now = Date.UTC(2026, 5, 15, 0, 0, 0)
  const old = now - 10 * MS_PER_DAY
  const fresh = now - MS_PER_DAY

  const result = resolveSecurityPin({
    firstPatched: '4.9.0',
    now,
    publishedAt: {
      '4.8.0': old,
      '5.0.0': old,
      '5.0.0-alpha.1': old,
      '5.1.0': old,
      '6.0.0': fresh,
    },
    publishedVersions: ['4.8.0', '5.0.0-alpha.1', '5.0.0', '5.1.0', '6.0.0'],
  })
  assert.deepEqual(result, {
    outcome: 'cross-major',
    pinTarget: '5.1.0',
    reason:
      'no in-major fix; highest soaked cross-major candidate is 5.1.0 (needs AI benignity check before crossing major 4)',
  })
})

test('main handles missing flags, { versions, time } files, missing time entries, and --now', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'security-pin-main-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stdoutChunks.push(String(chunk))
      return true
    },
  )
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderrChunks.push(String(chunk))
      return true
    },
  )

  assert.equal(main([]), 1)
  assert.equal(main(['--first-patched', '1.0.0']), 1)
  assert.equal(main(['--versions-file', path.join(dir, 'missing.json')]), 1)
  assert.equal(main(['--first-patched']), 1)
  assert.equal(stderrChunks.length, 4)

  const versionsWithPartialTime = path.join(dir, 'with-versions.json')
  writeFileSync(
    versionsWithPartialTime,
    JSON.stringify({
      time: {
        '1.0.0': '2026-06-01T00:00:00.000Z',
        '1.0.1': '2026-06-02T00:00:00.000Z',
        created: '2026-01-01T00:00:00.000Z',
        modified: '2026-06-02T00:00:00.000Z',
      },
      versions: ['1.0.0', '1.0.1', '1.0.2'],
    }),
  )

  const resolvedExit = main([
    '--first-patched',
    '1.0.1',
    '--now',
    '2026-06-15T00:00:00.000Z',
    '--versions-file',
    versionsWithPartialTime,
  ])
  assert.equal(resolvedExit, 0)
  const resolvedOut = JSON.parse(stdoutChunks.pop()!) as {
    outcome: string
    pinTarget: string | undefined
  }
  assert.equal(resolvedOut.outcome, 'resolved')
  assert.equal(resolvedOut.pinTarget, '1.0.1')

  const noTimeFile = path.join(dir, 'no-time.json')
  writeFileSync(noTimeFile, JSON.stringify({ versions: ['1.0.0'] }))
  const noTimeExit = main([
    '--first-patched',
    '1.0.0',
    '--now',
    '2026-06-15T00:00:00.000Z',
    '--versions-file',
    noTimeFile,
  ])
  assert.equal(noTimeExit, 1)
  const noTimeOut = JSON.parse(stdoutChunks.pop()!) as {
    outcome: string
    pinTarget: string | undefined
  }
  assert.equal(noTimeOut.outcome, 'awaiting-soak')
  assert.equal(noTimeOut.pinTarget, undefined)
})

test('main handles { time } JSON without versions array and defaults --now to Date.now()', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'security-pin-time-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const stdoutChunks: string[] = []
  t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stdoutChunks.push(String(chunk))
      return true
    },
  )

  const timeOnlyFile = path.join(dir, 'time-only.json')
  writeFileSync(
    timeOnlyFile,
    JSON.stringify({
      time: {
        '2.0.0': '2020-01-01T00:00:00.000Z',
        '2.1.0': new Date(Date.now() - MS_PER_DAY).toISOString(),
        created: '2019-01-01T00:00:00.000Z',
        modified: new Date().toISOString(),
      },
    }),
  )

  const exitCode = main([
    '--first-patched',
    '2.0.0',
    '--versions-file',
    timeOnlyFile,
  ])
  assert.equal(exitCode, 0)
  const parsed = JSON.parse(stdoutChunks.pop()!) as {
    outcome: string
    pinTarget: string | undefined
  }
  assert.equal(parsed.outcome, 'resolved')
  assert.equal(parsed.pinTarget, '2.0.0')
})

test('CLI entrypoint responds to --describe --json, --help, and --versions-file', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'security-pin-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'security-pin.mts')
  assert.equal(
    manifest.description,
    'resolves the exact soaked version a Dependabot security fix should pin to',
  )

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /--first-patched/)

  const versionsFile = path.join(dir, 'time.json')
  writeFileSync(
    versionsFile,
    JSON.stringify({
      time: {
        '1.0.0': '2026-05-01T00:00:00.000Z',
        created: '2026-05-01T00:00:00.000Z',
      },
    }),
  )
  const resolveRun = spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      '--first-patched',
      '1.0.0',
      '--versions-file',
      versionsFile,
      '--now',
      '2026-06-01T00:00:00.000Z',
    ],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(resolveRun.status, 0, resolveRun.stderr)
  const result = JSON.parse(resolveRun.stdout) as {
    outcome: string
    pinTarget: string
  }
  assert.equal(result.outcome, 'resolved')
  assert.equal(result.pinTarget, '1.0.0')
})
