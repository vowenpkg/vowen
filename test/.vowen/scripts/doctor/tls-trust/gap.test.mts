import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { TlsTrustFinding } from '../../../../../.vowen/scripts/setup/tls/run.mts'

interface TlsGapMockState {
  inspectCalls: Array<{ homeDir?: string | undefined }>
  inspectImpl?:
    | ((options: {
        homeDir?: string | undefined
      }) => Promise<{ findings: TlsTrustFinding[] }>)
    | undefined
  installCalls: Array<{ homeDir?: string | undefined }>
  installImpl?:
    | ((options: { homeDir?: string | undefined }) => Promise<unknown>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.tls-trust-gap.test.mocks')
const mockState: TlsGapMockState = {
  inspectCalls: [],
  installCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const GAP_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/doctor/tls-trust/gap.mts',
)
const GAP_URL = pathToFileURL(GAP_PATH).href
const RUN_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/setup/tls/run.mts'),
).href
const MOCK_QUERY = '?tls-gap-mock=1'
const MOCK_RUN_URL = `${RUN_URL}${MOCK_QUERY}`

const WRAPPER_SOURCE = `
const state = globalThis[Symbol.for('vowen.tls-trust-gap.test.mocks')]
export async function inspectTlsTrust(options = {}) {
  state.inspectCalls.push(options)
  if (!state.inspectImpl) {
    return { findings: [] }
  }
  return state.inspectImpl(options)
}
export async function installTlsTrust(options = {}) {
  state.installCalls.push(options)
  if (state.installImpl) {
    return state.installImpl(options)
  }
  return {}
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === GAP_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === RUN_URL) {
        return { ...resolved, url: MOCK_RUN_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_RUN_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const { diagnoseTlsTrustGap } =
  await import('../../../../../.vowen/scripts/doctor/tls-trust/gap.mts')

function resetMocks(): void {
  mockState.inspectCalls.length = 0
  mockState.installCalls.length = 0
  mockState.inspectImpl = undefined
  mockState.installImpl = undefined
}

test('diagnoseTlsTrustGap defaults to fix=false and maps findings without installing', async () => {
  resetMocks()
  mockState.inspectImpl = async () => ({
    findings: [
      {
        fix: 'run setup',
        fixable: true,
        saw: 'missing bundle',
        wanted: 'present bundle',
        what: 'Missing TLS bundle',
        where: '/tmp/home/.vowen/tls',
      },
    ],
  })

  const findings = await diagnoseTlsTrustGap()
  assert.deepEqual(mockState.inspectCalls, [{ homeDir: undefined }])
  assert.equal(mockState.installCalls.length, 0)
  assert.deepEqual(findings, [
    {
      fix: 'run setup',
      fixable: true,
      saw: 'missing bundle',
      wanted: 'present bundle',
      what: 'Missing TLS bundle',
      where: '/tmp/home/.vowen/tls',
    },
  ])
})

test('diagnoseTlsTrustGap skips install when fix=true and no findings are fixable', async () => {
  resetMocks()
  mockState.inspectImpl = async () => ({
    findings: [
      {
        fix: 'review firewall CA',
        fixable: false,
        saw: 'mismatch',
        wanted: 'matching CA',
        what: 'Unfixable TLS warning',
        where: 'NODE_EXTRA_CA_CERTS',
      },
    ],
  })

  const findings = await diagnoseTlsTrustGap({
    fix: true,
    homeDir: '/tmp/custom-home',
  })
  assert.deepEqual(mockState.inspectCalls, [{ homeDir: '/tmp/custom-home' }])
  assert.equal(mockState.installCalls.length, 0)
  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.fixable, false)
})

test('diagnoseTlsTrustGap installs and re-inspects when fix=true and a finding is fixable', async () => {
  resetMocks()
  let pass = 0
  mockState.inspectImpl = async () => {
    pass += 1
    if (pass === 1) {
      return {
        findings: [
          {
            fix: 'repair state',
            fixable: true,
            saw: 'missing',
            wanted: 'present',
            what: 'State missing',
            where: '/tmp/home/state.json',
          },
        ],
      }
    }
    return { findings: [] }
  }

  const findings = await diagnoseTlsTrustGap({
    fix: true,
    homeDir: '/tmp/fixed-home',
  })
  assert.deepEqual(mockState.inspectCalls, [
    { homeDir: '/tmp/fixed-home' },
    { homeDir: '/tmp/fixed-home' },
  ])
  assert.deepEqual(mockState.installCalls, [{ homeDir: '/tmp/fixed-home' }])
  assert.deepEqual(findings, [])
})
