import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'

interface SecurityReportMockState {
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  stdoutChunks: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.securityReportMocks')
const mockState: SecurityReportMockState = {
  runMainCalls: [],
  scriptArgs: [],
  stdoutChunks: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sec-report-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:sec-report-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityReportMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:sec-report-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.securityReportMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function writeScriptStdout(chunk) {
            state.stdoutChunks.push(String(chunk))
            return true
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/lib/security-report.mts')
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sec-report-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sec-report-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sec-report-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { computeGrade, main, renderHandoff } =
  await import('../../../../.vowen/scripts/lib/security-report.mts')
hooks.deregister()

test('computeGrade maps finding counts to A-F grades', () => {
  assert.equal(computeGrade({ critical: 0, high: 0, medium: 5, low: 10 }), 'A')
  assert.equal(computeGrade({ critical: 0, high: 1, medium: 0, low: 0 }), 'B')
  assert.equal(computeGrade({ critical: 0, high: 3, medium: 2, low: 0 }), 'B')
  assert.equal(computeGrade({ critical: 0, high: 4, medium: 0, low: 0 }), 'C')
  assert.equal(computeGrade({ critical: 1, high: 0, medium: 0, low: 0 }), 'C')
  assert.equal(computeGrade({ critical: 2, high: 0, medium: 0, low: 0 }), 'D')
  assert.equal(computeGrade({ critical: 3, high: 5, medium: 0, low: 0 }), 'D')
  assert.equal(computeGrade({ critical: 4, high: 0, medium: 0, low: 0 }), 'F')
})

test('renderHandoff computes grade when omitted and honors explicit grade', () => {
  const computed = renderHandoff({
    counts: { critical: 0, high: 2, medium: 1, low: 3 },
    skill: 'scanning-security',
    status: 'pass',
    summary: 'No blockers found.',
  })
  assert.equal(
    computed,
    [
      '=== HANDOFF: scanning-security ===',
      'Status: pass',
      'Grade: B',
      'Findings: {critical: 0, high: 2, medium: 1, low: 3}',
      'Summary: No blockers found.',
      '=== END HANDOFF ===',
    ].join('\n'),
  )

  const explicit = renderHandoff({
    counts: { critical: 0, high: 0, medium: 0, low: 0 },
    grade: 'C',
    skill: 'scanning-security',
    status: 'fail',
    summary: 'Manual downgrade.',
  })
  assert.ok(explicit.includes('Grade: C\n'))
  assert.ok(explicit.includes('Status: fail\n'))
})

test('main handles grade subcommand and validates --from counts JSON', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sec-report-grade-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mockState.stdoutChunks = []
  const countsPath = path.join(dir, 'counts.json')
  writeFileSync(
    countsPath,
    JSON.stringify({ critical: 1, high: 'bad', medium: 2 }),
    'utf8',
  )
  assert.equal(main(['grade', '--from', countsPath]), 0)
  assert.deepEqual(mockState.stdoutChunks, ['C\n'])

  assert.throws(() => main(['grade']), {
    message: /no --from <counts\.json> given/,
  })

  const nonObjectPath = path.join(dir, 'null.json')
  writeFileSync(nonObjectPath, 'null', 'utf8')
  assert.throws(() => main(['grade', '--from', nonObjectPath]), {
    message: /is not a JSON object of counts/,
  })
})

test('main handles handoff subcommand and unknown/missing subcommands', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sec-report-handoff-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const stderrWrites: string[] = []
  t.mock.method(process.stderr, 'write', (chunk: unknown) => {
    stderrWrites.push(String(chunk))
    return true
  })

  mockState.stdoutChunks = []
  const envPath = path.join(dir, 'envelope.json')
  writeFileSync(
    envPath,
    JSON.stringify({
      counts: { critical: 0, high: 0, medium: 0, low: 1 },
      skill: 'scanning-security',
      status: 'pass',
      summary: 'Clean scan.',
    }),
    'utf8',
  )
  assert.equal(main(['handoff', '--from', envPath]), 0)
  assert.equal(mockState.stdoutChunks.length, 1)
  assert.ok(mockState.stdoutChunks[0]!.includes('Grade: A\n'))

  assert.equal(main(['handoff']), 1)
  assert.match(
    stderrWrites.at(-1) ?? '',
    /handoff: --from <envelope\.json> is required/,
  )

  assert.equal(main(['bogus']), 1)
  assert.match(stderrWrites.at(-1) ?? '', /unknown subcommand bogus\./)

  assert.equal(main([]), 1)
  assert.match(stderrWrites.at(-1) ?? '', /unknown subcommand \(none\)\./)
})

test('module entrypoint registers runMain callback and invokes main with getScriptArgs', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sec-report-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(mockState.runMainCalls.length, 1)
  const call = mockState.runMainCalls[0]!
  assert.equal(call.meta.json, 'result')
  assert.ok(call.meta.help.includes('security-report.mts'))

  const countsPath = path.join(dir, 'counts.json')
  writeFileSync(countsPath, JSON.stringify({ critical: 0, high: 0 }), 'utf8')
  mockState.scriptArgs = ['grade', '--from', countsPath]
  mockState.stdoutChunks = []

  const exitCode = call.fn()
  assert.equal(exitCode, 0)
  assert.deepEqual(mockState.stdoutChunks, ['A\n'])
  mock.reset()
})
