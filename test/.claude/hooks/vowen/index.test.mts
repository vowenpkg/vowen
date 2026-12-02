import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import moduleApi, { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { pathToFileURL } from 'node:url'

const repoRoot = process.cwd()
const indexPath = path.join(repoRoot, '.claude/hooks/vowen/index.cjs')
const packPath = path.join(
  repoRoot,
  '.claude/hooks/vowen/_dist/vowen-pack.generated.cjs',
)
const require = createRequire(import.meta.url)

const tempDir = mkdtempSync(path.join(tmpdir(), 'vowen-hook-index-test-'))
const stubPackPath = path.join(tempDir, 'stub-pack.cjs')
writeFileSync(
  stubPackPath,
  [
    "'use strict'",
    'if (globalThis.__vowenTestPackError !== undefined) {',
    '  throw globalThis.__vowenTestPackError',
    '}',
    'globalThis.__vowenTestPackLoaded = (globalThis.__vowenTestPackLoaded || 0) + 1',
    'module.exports = { ok: true }',
    '',
  ].join('\n'),
  'utf8',
)
const stubPackUrl = pathToFileURL(stubPackPath).href

// Redirect the relative bundle require to a temp stub so tests never execute
// the real bundle or touch repo state. Omit deregister in Node 26.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './_dist/vowen-pack.generated.cjs' &&
      context.parentURL?.endsWith('/.claude/hooks/vowen/index.cjs')
    ) {
      return { shortCircuit: true, url: stubPackUrl }
    }
    return nextResolve(specifier, context)
  },
})

function resetIndexCache(): void {
  delete require.cache[indexPath]
  delete require.cache[packPath]
  delete require.cache[stubPackPath]
}

after(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

test('hook loader loads bundle when compile cache and bundle succeed', t => {
  const originalArgv = process.argv
  const g = globalThis as Record<string, unknown>
  g['__vowenTestPackLoaded'] = 0
  delete g['__vowenTestPackError']

  t.after(() => {
    process.argv = originalArgv
    delete g['__vowenTestPackLoaded']
    delete g['__vowenTestPackError']
  })

  process.argv = ['node', indexPath, 'PreToolUse']
  resetIndexCache()
  require(indexPath)
  assert.equal(g['__vowenTestPackLoaded'], 1)
})

test('hook loader swallows compile cache errors and reports non-SessionStart bundle failure', t => {
  const originalArgv = process.argv
  const g = globalThis as Record<string, unknown>
  const stderrChunks: string[] = []
  const stdoutChunks: string[] = []
  const exitCodes: Array<number | string | null | undefined> = []

  t.mock.method(moduleApi, 'enableCompileCache', () => {
    throw new Error('compile cache disabled')
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk))
    return true
  })
  t.mock.method(process, 'exit', ((code?: number | string | null) => {
    exitCodes.push(code)
    return undefined as never
  }) as typeof process.exit)

  t.after(() => {
    process.argv = originalArgv
    delete g['__vowenTestPackError']
  })

  g['__vowenTestPackError'] = new Error('missing pack')
  process.argv = ['node', indexPath, 'PreToolUse']
  resetIndexCache()
  require(indexPath)

  assert.deepEqual(stderrChunks, [
    '[vowen-hook-dispatch] bundle load failed (fail-open): missing pack\n',
  ])
  assert.deepEqual(stdoutChunks, [])
  assert.deepEqual(exitCodes, [0])
})

test('hook loader emits SessionStart context on bundle failure and handles string errors and stdout failure', t => {
  const originalArgv = process.argv
  const g = globalThis as Record<string, unknown>
  const stderrChunks: string[] = []
  const stdoutChunks: string[] = []
  const exitCodes: Array<number | string | null | undefined> = []

  t.mock.method(moduleApi, 'enableCompileCache', () => ({ status: 0 }))
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk))
    return true
  })
  let shouldThrowStdout = false
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    if (shouldThrowStdout) {
      throw new Error('broken pipe')
    }
    stdoutChunks.push(String(chunk))
    return true
  })
  t.mock.method(process, 'exit', ((code?: number | string | null) => {
    exitCodes.push(code)
    return undefined as never
  }) as typeof process.exit)

  t.after(() => {
    process.argv = originalArgv
    delete g['__vowenTestPackError']
  })

  // Case 1: SessionStart emits JSON additionalContext on stdout
  g['__vowenTestPackError'] = new Error('corrupt bundle')
  process.argv = ['node', indexPath, 'SessionStart']
  resetIndexCache()
  require(indexPath)

  assert.equal(stderrChunks.length, 1)
  assert.match(stderrChunks[0]!, /corrupt bundle/)
  assert.equal(stdoutChunks.length, 1)
  const payload = JSON.parse(stdoutChunks[0]!) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string }
  }
  assert.equal(payload.hookSpecificOutput.hookEventName, 'SessionStart')
  assert.match(payload.hookSpecificOutput.additionalContext, /corrupt bundle/)

  // Case 2: non-Error thrown value + stdout.write throws (swallowed)
  shouldThrowStdout = true
  g['__vowenTestPackError'] = 'raw string failure'
  resetIndexCache()
  require(indexPath)

  assert.equal(stderrChunks.length, 2)
  assert.match(stderrChunks[1]!, /raw string failure/)
  assert.deepEqual(exitCodes, [0, 0])
})
