import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import { findEmbeddedAgentDirectives as realFindEmbeddedAgentDirectives } from '../../../../packages/ai/catalog/hooks/vowen/_shared/untrusted/directive-scan.mts'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-comment-markers-suite-'),
)

const MOCK_KEY = Symbol.for('vowen.test.commentMarkersMocks')
const mockState = {
  debugCalls: [] as Array<{ args: unknown[]; ns: string }>,
  fails: [] as string[],
  logs: [] as string[],
  realFindEmbeddedAgentDirectives,
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
  scannerOverride: null as ((text: string) => unknown[]) | null,
  spawnStdout: '' as string | undefined,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:markers-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.commentMarkersMocks')].repoRoot`,
      }
    }
    if (url === 'mock:markers-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:markers-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentMarkersMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:markers-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentMarkersMocks')]
          export function getScriptLogger() {
            return {
              fail: message => state.fails.push(message),
              log: message => state.logs.push(message),
            }
          }
        `,
      }
    }
    if (url === 'mock:markers-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentMarkersMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:markers-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentMarkersMocks')]
          export async function spawn() {
            return { stdout: state.spawnStdout }
          }
        `,
      }
    }
    if (url === 'mock:markers-directive-scan') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentMarkersMocks')]
          export function findEmbeddedAgentDirectives(text) {
            if (state.scannerOverride) {
              return state.scannerOverride(text)
            }
            return state.realFindEmbeddedAgentDirectives(text)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/comment-markers-are-honeypot-inert.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:markers-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:markers-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:markers-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:markers-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:markers-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:markers-child-process' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/untrusted/directive-scan.mts'
      ) {
        return { shortCircuit: true, url: 'mock:markers-directive-scan' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  KNOWN_BAD,
  MARKER_NAMESPACE,
  NAMESPACED_NAMES,
  SANCTIONED_MARKERS,
  findStrayNamespaced,
  findUnknownNamespaced,
  main,
  scanAll,
} =
  await import('../../../../.vowen/scripts/check/comment-markers-are-honeypot-inert.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('comment-markers-are-honeypot-inert', () => {
  it('detects unknown namespaced markers using default or explicit known lists', () => {
    assert.equal(MARKER_NAMESPACE, 'wh')
    assert.deepEqual(NAMESPACED_NAMES, ['fold'])

    const text = [
      '<!-- wh:fold allow -->',
      '<!-- wh:unknown-1 arg -->',
      '<!--wh:typo-2 -->',
      '<!-- other:marker -->',
    ].join('\n')

    assert.deepEqual(findUnknownNamespaced(text), ['unknown-1', 'typo-2'])
    assert.deepEqual(findUnknownNamespaced(text, ['fold', 'unknown-1']), [
      'typo-2',
    ])
  })

  it('scans all sanctioned markers clean, all known-bad markers dirty, and handles nullish scanner returns', () => {
    const sanctioned = scanAll(SANCTIONED_MARKERS)
    assert.equal(sanctioned.length, SANCTIONED_MARKERS.length)
    assert.ok(sanctioned.every(verdict => verdict.hits === 0))

    const knownBad = scanAll(KNOWN_BAD)
    assert.equal(knownBad.length, KNOWN_BAD.length)
    assert.ok(knownBad.every(verdict => verdict.hits > 0))

    const nullish = scanAll(
      ['<!-- a -->'],
      () => undefined as unknown as unknown[],
    )
    assert.equal(nullish[0]?.hits, 0)
  })

  it('finds stray namespaced markers across tracked files while skipping self, missing files, and directories', async t => {
    t.after(() => {
      mockState.spawnStdout = ''
    })

    mockState.spawnStdout = undefined
    assert.deepEqual(await findStrayNamespaced(), [])

    writeFileSync(
      path.join(tmpMainRepo, 'comment-markers-are-honeypot-inert.mts'),
      '<!-- wh:self-example -->\n',
      'utf8',
    )
    mkdirSync(path.join(tmpMainRepo, 'dir-entry'), { recursive: true })
    writeFileSync(
      path.join(tmpMainRepo, 'clean.md'),
      '<!-- wh:fold allow -->\n',
      'utf8',
    )
    writeFileSync(
      path.join(tmpMainRepo, 'dirty.md'),
      '<!-- wh:bogus-a -->\n<!-- wh:bogus-b -->\n',
      'utf8',
    )

    mockState.spawnStdout = [
      'comment-markers-are-honeypot-inert.mts',
      'missing.md',
      'dir-entry',
      'clean.md',
      'dirty.md',
      '',
    ].join('\0')

    assert.deepEqual(await findStrayNamespaced(), [
      'dirty.md: wh:bogus-a',
      'dirty.md: wh:bogus-b',
    ])
  })

  it('runs main() cleanly when all three arms hold and reports failures across all three arms when violated', async t => {
    const previousExitCode = process.exitCode
    t.after(() => {
      process.exitCode = previousExitCode
      mockState.scannerOverride = null
      mockState.spawnStdout = ''
      mockState.debugCalls.length = 0
      mockState.fails.length = 0
      mockState.logs.length = 0
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    writeFileSync(
      path.join(tmpMainRepo, 'ok.md'),
      '<!-- wh:fold allow -->\n',
      'utf8',
    )
    mockState.spawnStdout = 'ok.md\0'
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]?.args[0]),
      /no stray wh: markers/,
    )

    writeFileSync(
      path.join(tmpMainRepo, 'stray.md'),
      '<!-- wh:unregistered -->\n',
      'utf8',
    )
    mockState.spawnStdout = 'stray.md\0'
    mockState.scannerOverride = text =>
      SANCTIONED_MARKERS.includes(text) ? [{ label: 'test' }] : []

    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 3)
    assert.match(mockState.fails[0]!, /unregistered wh: marker/)
    assert.match(
      mockState.fails[1]!,
      /a sanctioned marker reads as an agent directive/,
    )
    assert.match(
      mockState.fails[2]!,
      /the directive scanner MISSED a known-bad comment/,
    )
    assert.ok(
      mockState.logs.some(line => line.includes('stray.md: wh:unregistered')),
    )
    assert.ok(mockState.logs.some(line => line.includes('1 hit(s)')))
    assert.ok(mockState.logs.some(line => line.includes(KNOWN_BAD[0]!)))
  })
})
