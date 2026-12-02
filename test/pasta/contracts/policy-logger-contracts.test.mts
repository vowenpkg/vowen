import { afterEach, expect, it, vi } from 'vitest'
import {
  assertSigstoreRuntime,
  snapshotSigstorePolicy,
} from '../../../packages/pasta/src/attestations/_internal/policy.mts'
import { parseLoggerOptions } from '../../../packages/pasta/src/logger/options.mts'
import {
  getBoundConsoleEntries,
  globalConsole,
} from '../../../packages/pasta/src/logger/shared.mts'
import { THEMES } from '../../../packages/pasta/src/term/themes/presets.mts'
afterEach(() => vi.restoreAllMocks())

it.each(['v24.15.0', 'v24.99.0', 'v26.0.0', 'v30.0.0'])(
  'accepts the supported verification runtime %s',
  version => {
    expect(assertSigstoreRuntime(version)).toBeUndefined()
  },
)
it.each(['v24.14.9', 'v25.0.0', 'v23.0.0', 'invalid'])(
  'rejects the unsupported verification runtime %s',
  version => {
    expect(() => assertSigstoreRuntime(version)).toThrow(
      'Sigstore verification requires Node ^24.15.0 or >=26.0.0',
    )
  },
)

it.each(['timestamp-authority', 'transparency-log'])(
  'captures literal policy claims independently of later caller mutations for %s',
  evidence => {
    const policy = {
      issuer: 'https://issuer.test',
      identity: 'workflow/release',
      evidence,
      certificateClaims: { '1.2.3': 'expected', '2.5.4.3': 'subject' },
    }
    const snapshot = snapshotSigstorePolicy(policy)
    policy.issuer = 'changed'
    policy.certificateClaims['1.2.3'] = 'changed'
    expect({ ...snapshot }).toEqual({
      issuer: 'https://issuer.test',
      identity: 'workflow/release',
      evidence,
      certificateClaims: [
        ['1.2.3', 'expected'],
        ['2.5.4.3', 'subject'],
      ],
      requiredClaims: ['1.2.3', '2.5.4.3'],
    })
    expect(
      snapshotSigstorePolicy({
        issuer: 'issuer',
        identity: 'identity',
        evidence,
      }).requiredClaims,
    ).toEqual([])
  },
)

it.each([
  { issuer: '', identity: 'identity', evidence: 'transparency-log' },
  { issuer: 12, identity: 'identity', evidence: 'transparency-log' },
  { issuer: 'issuer', identity: '', evidence: 'transparency-log' },
  { issuer: 'issuer', identity: /identity/, evidence: 'transparency-log' },
])('rejects nonliteral or missing issuer/identity fields %#', policy => {
  expect(() => snapshotSigstorePolicy(policy)).toThrow(
    'requires a literal issuer and identity',
  )
})
it('rejects unsupported evidence and malformed certificate claims', () => {
  const policy = {
    issuer: 'issuer',
    identity: 'identity',
    evidence: 'transparency-log',
  }
  expect(() =>
    snapshotSigstorePolicy({ ...policy, evidence: 'other' }),
  ).toThrow('timestamp-authority or transparency-log evidence')
  for (const certificateClaims of [
    { '3.1': 'value' },
    { '1.01': 'value' },
    { '1.2': '' },
    { '1.2': 12 },
  ]) {
    expect(() =>
      snapshotSigstorePolicy({ ...policy, certificateClaims }),
    ).toThrow('require OIDs and nonempty strings')
  }
})

it.each([
  { arguments_: [] },
  { arguments_: [null] },
  { arguments_: [12] },
  { arguments_: ['message'] },
])('normalizes absent or non-object logger arguments %#', ({ arguments_ }) => {
  const parsed = parseLoggerOptions(arguments_)
  expect(Object.getPrototypeOf(parsed.options)).toBeNull()
  expect(Object.keys(parsed.options)).toEqual([])
  expect(parsed.originalStdout).toBeUndefined()
  expect(parsed.theme).toBeUndefined()
})

it('preserves the caller stream and selected theme while isolating normalized options', () => {
  const stream = { write() {} }
  const theme = { name: 'caller-theme' }
  const options = { stdout: stream, theme }
  const parsed = parseLoggerOptions([options])
  expect(parsed.options).not.toBe(options)
  expect(Object.getPrototypeOf(parsed.options)).toBeNull()
  expect(parsed.originalStdout).toBe(stream)
  expect(parsed.theme).toBe(theme)
  const name = Object.keys(THEMES)[0]
  expect(parseLoggerOptions([{ theme: name }]).theme).toBe(THEMES[name])
  expect(parseLoggerOptions([{ theme: 'unknown-theme' }]).theme).toBeUndefined()
  expect(parseLoggerOptions([{}]).theme).toBeUndefined()
})

it('memoizes console methods bound to their captured console receiver', () => {
  const calls: unknown[][] = []
  vi.spyOn(globalConsole, 'log').mockImplementation(function (...arguments_) {
    expect(this).toBe(globalConsole)
    calls.push(arguments_)
  })
  const entries = getBoundConsoleEntries()
  const log = entries.find(([name]) => name === 'log')![1]
  log.call({ different: true }, 'fixture', 42)
  expect(calls).toEqual([['fixture', 42]])
  expect(getBoundConsoleEntries()).toBe(entries)
})
