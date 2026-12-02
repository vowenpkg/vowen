import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface RecordedTest {
  fn: () => Promise<void> | void
  name: string
}

interface VitestHarnessState {
  afterAlls: Array<() => Promise<void> | void>
  tests: RecordedTest[]
}

const HARNESS_KEY = Symbol.for('vowen.test.e2eCommentVoiceVitest')
const harnessState: VitestHarnessState = {
  afterAlls: [],
  tests: [],
}
;(globalThis as Record<PropertyKey, unknown>)[HARNESS_KEY] = harnessState

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../template/base/universal/test/vowen/e2e/comment-voice.test.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === 'vitest') {
      return { shortCircuit: true, url: 'mock:e2e-comment-voice-vitest' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:e2e-comment-voice-vitest') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import assert from 'node:assert/strict'
          const state = globalThis[Symbol.for('vowen.test.e2eCommentVoiceVitest')]
          export function afterAll(fn) { state.afterAlls.push(fn) }
          export function describe(_name, fn) { fn() }
          export function it(name, fn) { state.tests.push({ name, fn }) }
          export function expect(actual) {
            return {
              toBe(expected) { assert.strictEqual(actual, expected) },
              toContain(substr) {
                assert.ok(String(actual).includes(substr), 'Expected ' + String(actual) + ' to contain ' + substr)
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

await import(TARGET_URL)

function runSubprocessVariant(
  t: it.TestContext,
  options: {
    expectThrowOnImport?: boolean
    platform?: string
    spawnRejectError?: boolean
    spawnSyncResult: { status: number | null; stdout: unknown }
  },
): { exitCode: number | null; stdout: string; stderr: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'e2e-cv-variant-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const runnerPath = path.join(dir, 'run.mts')
  writeFileSync(
    runnerPath,
    `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

const targetUrl = pathToFileURL(${JSON.stringify(TARGET_PATH)}).href
const childProcessUrl = pathToFileURL(${JSON.stringify(
      path.resolve(
        path.dirname(TARGET_PATH),
        '../../../../../../.vowen/scripts/process/child-process.mts',
      ),
    )}).href

const tests = []
const afterAlls = []
globalThis[Symbol.for('vowen.test.e2eCommentVoiceVariant')] = {
  afterAlls,
  tests,
  opts: ${JSON.stringify(options)},
}

Object.defineProperty(process.versions, 'bun', { value: '1.0.0', configurable: true })
${
  options.platform
    ? `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(options.platform)}, configurable: true })`
    : ''
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === 'vitest') {
        return { shortCircuit: true, url: 'mock:variant-vitest' }
      }
      if (specifier.endsWith('/child-process.mts')) {
        return { shortCircuit: true, url: 'mock:variant-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:variant-vitest') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          const state = globalThis[Symbol.for('vowen.test.e2eCommentVoiceVariant')]
          export function afterAll(fn) { state.afterAlls.push(fn) }
          export function describe(_name, fn) { fn() }
          export function it(name, fn) { state.tests.push({ name, fn }) }
          export function expect() {
            return { toBe() {}, toContain() {} }
          }
        \`,
      }
    }
    if (url === 'mock:variant-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          const state = globalThis[Symbol.for('vowen.test.e2eCommentVoiceVariant')]
          export function spawnSync() {
            return state.opts.spawnSyncResult
          }
          export function spawn() {
            const p = state.opts.spawnRejectError
              ? Promise.reject(new Error('spawn failure'))
              : Promise.resolve({ code: 0, stdout: 'Reaction rule: Message rules (enforced): copy: pbcopy < x\\\\nclean (warnings only)' })
            p.process = { stdin: { write() {}, end() {} } }
            return p
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})

try {
  await import(targetUrl)
  if (${Boolean(options.expectThrowOnImport)}) {
    process.exit(2)
  }
  for (const t of tests) {
    try {
      await t.fn()
    } catch (err) {
      if (${Boolean(options.spawnRejectError)} && err instanceof Error && err.message === 'spawn failure') {
        console.log('CAUGHT_SPAWN_FAILURE')
        break
      }
      throw err
    }
  }
  for (const fn of afterAlls) {
    await fn()
  }
} catch (err) {
  for (const fn of afterAlls) {
    await fn()
  }
  if (${Boolean(options.expectThrowOnImport)}) {
    console.log(err instanceof Error ? err.message : String(err))
    process.exit(0)
  }
  throw err
}
`,
    'utf8',
  )

  const res = spawnSync(process.execPath, [runnerPath], {
    encoding: 'utf8',
    env: { ...process.env, TEMP: os.tmpdir(), TMP: os.tmpdir() },
  })
  return {
    exitCode: res.status,
    stderr: res.stderr ?? '',
    stdout: res.stdout ?? '',
  }
}

describe('e2e/comment-voice.test.mts', () => {
  it('executes all registered e2e tests and afterAll cleanup', async () => {
    assert.equal(harnessState.tests.length, 4)
    try {
      for (const recorded of harnessState.tests) {
        await recorded.fn()
      }
    } finally {
      for (const hook of harnessState.afterAlls) {
        await hook()
      }
    }
  })

  it('covers bun runtime node binary resolution and non-exit-code spawn error rethrow', t => {
    const okRun = runSubprocessVariant(t, {
      spawnRejectError: true,
      spawnSyncResult: { status: 0, stdout: '/usr/local/bin/node\n' },
    })
    assert.equal(okRun.exitCode, 0, okRun.stderr)
    assert.ok(okRun.stdout.includes('CAUGHT_SPAWN_FAILURE'))

    const missingRun = runSubprocessVariant(t, {
      expectThrowOnImport: true,
      platform: 'win32',
      spawnSyncResult: { status: 1, stdout: '' },
    })
    assert.equal(missingRun.exitCode, 0, missingRun.stderr)
    assert.ok(
      missingRun.stdout.includes(
        'no node binary on PATH to host the Node-targeted CLI',
      ),
      `unexpected stdout: ${missingRun.stdout}`,
    )
  })
})
