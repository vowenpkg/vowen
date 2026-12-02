import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as ResumeModule from '../../../../../.vowen/scripts/ci/fix/resume.mts'
import type { CiFixReceipt } from '../../../../../.vowen/scripts/ci/fix/run.mts'

interface MockResumeState {
  configCalls: string[]
  configResult: { branch: string; repo: string }
  pendingCalls: Array<{
    config: { branch: string; repo: string }
    diagnosticsPath: string
    snapshot: { id: string }
  }>
  pendingResult: unknown
  snapshotCalls: Array<{
    generatedArtifacts?: readonly string[] | undefined
  }>
  snapshotResult: { id: string }
}

const STATE_KEY = Symbol.for('vowen.test.ciFixResume.state')
const state: MockResumeState = {
  configCalls: [],
  configResult: { branch: 'main', repo: 'acme/vowen' },
  pendingCalls: [],
  pendingResult: undefined,
  snapshotCalls: [],
  snapshotResult: { id: 'snap-1' },
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../../.vowen/scripts/ci/fix/resume.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === './delivery.mts') {
      return { shortCircuit: true, url: 'mock:ci-fix-resume-delivery' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:ci-fix-resume-delivery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.ciFixResume.state')]
          export function ciFixDeliveryConfig(branch) {
            s.configCalls.push(branch)
            return s.configResult
          }
          export async function readCiFixSnapshot(options) {
            s.snapshotCalls.push(options)
            return s.snapshotResult
          }
          export function readPendingCiFixDelivery(diagnosticsPath, config, snapshot) {
            s.pendingCalls.push({ diagnosticsPath, config, snapshot })
            return s.pendingResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { readResumableCiFix, readVerifiedCiFixReceipt } = (await import(
  TARGET_URL
)) as typeof ResumeModule

function makeReceipt(
  diagnosticsPath: string,
  overrides: Record<string, unknown> = {},
): CiFixReceipt {
  return {
    branch: 'main',
    changedFiles: ['src/index.ts'],
    delivered: false,
    diagnosticsPath,
    exitCode: 1,
    phases: [{ id: 'gates', exitCode: 0 }],
    remoteVerified: false,
    repair: {
      attempt: 1,
      exitCode: 0,
      generatedArtifacts: ['dist/out.js'],
      results: [],
    },
    verifiedSnapshot: 'snap-1',
    ...overrides,
  } as CiFixReceipt
}

describe('ci/fix/resume', () => {
  after(() => {
    hook.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[STATE_KEY]
  })

  beforeEach(() => {
    state.configCalls = []
    state.configResult = { branch: 'main', repo: 'acme/vowen' }
    state.pendingCalls = []
    state.pendingResult = undefined
    state.snapshotCalls = []
    state.snapshotResult = { id: 'snap-1' }
  })

  it('returns undefined when receipt.json is missing, unreadable, or malformed', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-resume-missing-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(readVerifiedCiFixReceipt('main', dir), undefined)

    writeFileSync(path.join(dir, 'receipt.json'), '{bad', 'utf8')
    assert.equal(readVerifiedCiFixReceipt('main', dir), undefined)

    writeFileSync(path.join(dir, 'receipt.json'), 'null', 'utf8')
    assert.equal(readVerifiedCiFixReceipt('main', dir), undefined)

    writeFileSync(path.join(dir, 'receipt.json'), '"text"', 'utf8')
    assert.equal(readVerifiedCiFixReceipt('main', dir), undefined)
  })

  it('rejects receipts failing verification invariants', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-resume-invalid-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const write = (overrides: Record<string, unknown>) => {
      writeFileSync(
        path.join(dir, 'receipt.json'),
        JSON.stringify(makeReceipt(dir, overrides)),
        'utf8',
      )
    }

    const cases: Array<Record<string, unknown>> = [
      { branch: 'other' },
      { diagnosticsPath: '/other/path' },
      { remoteVerified: true },
      { remoteVerified: undefined },
      { verifiedSnapshot: 123 },
      { repair: undefined },
      { repair: { attempt: 1, exitCode: 1, results: [] } },
      {
        repair: {
          attempt: 1,
          exitCode: 0,
          missingHandlers: ['lint'],
          results: [],
        },
      },
      { phases: 'not-array' },
      { phases: [] },
      { phases: [{ id: 'gates', exitCode: 1 }] },
      { changedFiles: 'not-array' },
    ]

    for (const invalid of cases) {
      write(invalid)
      assert.equal(
        readVerifiedCiFixReceipt('main', dir),
        undefined,
        `expected undefined for ${JSON.stringify(invalid)}`,
      )
    }
  })

  it('strips deliveryError and resets exitCode on verified receipt', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-resume-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const raw = makeReceipt(dir, {
      deliveryError: 'transient network timeout',
      exitCode: 1,
    })
    writeFileSync(path.join(dir, 'receipt.json'), JSON.stringify(raw), 'utf8')

    const verified = readVerifiedCiFixReceipt('main', dir)
    assert.ok(verified)
    assert.equal(verified.exitCode, 0)
    assert.equal('deliveryError' in verified, false)
    assert.equal(verified.verifiedSnapshot, 'snap-1')
  })

  it('resolves resumable state only when snapshot and pending delivery match', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-resume-flow-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(await readResumableCiFix('main', dir), undefined)
    assert.equal(state.snapshotCalls.length, 0)

    const receipt = makeReceipt(dir, { exitCode: 1 })
    writeFileSync(
      path.join(dir, 'receipt.json'),
      JSON.stringify(receipt),
      'utf8',
    )

    state.snapshotResult = { id: 'different-snapshot' }
    assert.equal(await readResumableCiFix('main', dir), undefined)
    assert.deepEqual(state.snapshotCalls, [
      { generatedArtifacts: ['dist/out.js'] },
    ])
    assert.equal(state.pendingCalls.length, 0)

    state.snapshotResult = { id: 'snap-1' }
    state.pendingResult = undefined
    assert.equal(await readResumableCiFix('main', dir), undefined)
    assert.deepEqual(state.configCalls, ['main'])
    assert.equal(state.pendingCalls.length, 1)

    state.pendingResult = {
      destination: 'main',
      pushedSha: 'a'.repeat(40),
      repo: 'acme/vowen',
      snapshot: 'snap-1',
      sourceBranch: 'main',
    }
    const resumable = await readResumableCiFix('main', dir)
    assert.ok(resumable)
    assert.equal(resumable.exitCode, 0)
    assert.equal(resumable.verifiedSnapshot, 'snap-1')
  })
})
