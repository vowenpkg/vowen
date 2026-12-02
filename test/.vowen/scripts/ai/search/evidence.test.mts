import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { SearchEvidence } from '../../../../../.vowen/scripts/ai/search/types.mts'

interface EvidenceMockState {
  smallStatSuffix?: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.searchEvidenceMocks')
const mockState: EvidenceMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const EVIDENCE_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/ai/search/evidence.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === EVIDENCE_URL &&
      specifier === 'node:fs/promises'
    ) {
      return { shortCircuit: true, url: 'mock:search-evidence-fs' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:search-evidence-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.searchEvidenceMocks')]
          export const open = realFs.open
          export const realpath = realFs.realpath
          export async function stat(target, ...rest) {
            const info = await realFs.stat(target, ...rest)
            if (state.smallStatSuffix && String(target).endsWith(state.smallStatSuffix)) {
              return { isFile: () => info.isFile(), size: 10 }
            }
            return info
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { validateSearchEvidence } =
  await import('../../../../../.vowen/scripts/ai/search/evidence.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function createRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-search-evidence-'))
  t.after(() => {
    mockState.smallStatSuffix = undefined
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

describe('validateSearchEvidence', () => {
  it('accepts valid file and line-matched excerpts and normalizes paths', async t => {
    const root = createRepo(t)
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(
      path.join(root, 'src', 'app.ts'),
      'const first = 1\r\nconst second = 2\r\n',
      'utf8',
    )

    const controller = new AbortController()
    const entries: SearchEvidence[] = [
      { path: 'src\\app.ts', line: 2, text: '  second = 2  ' },
      { path: 'src/app.ts', text: 'first = 1' },
      { path: 'src/app.ts', text: '' },
    ]

    const accepted = await validateSearchEvidence(
      root,
      entries,
      controller.signal,
    )
    assert.deepEqual(accepted, [
      { path: 'src/app.ts', line: 2, text: '  second = 2  ' },
      { path: 'src/app.ts', text: 'first = 1' },
      { path: 'src/app.ts', text: '' },
    ])
  })

  it('rejects malformed, out-of-root, symlink-escaping, missing, directory, and oversized files', async t => {
    const outer = createRepo(t)
    const root = path.join(outer, 'repo')
    const outsideFile = path.join(outer, 'outside.txt')
    mkdirSync(path.join(root, 'src'), { recursive: true })
    mkdirSync(path.join(root, 'sub'), { recursive: true })
    writeFileSync(outsideFile, 'secret outside\n', 'utf8')
    writeFileSync(path.join(root, 'src', 'valid.ts'), 'hello\nworld\n', 'utf8')
    writeFileSync(
      path.join(root, 'src', 'huge.ts'),
      'a'.repeat(1024 * 1024 + 1),
      'utf8',
    )
    writeFileSync(
      path.join(root, 'src', 'racy-huge.ts'),
      'b'.repeat(1024 * 1024 + 1),
      'utf8',
    )
    symlinkSync(outsideFile, path.join(root, 'src', 'escape-link.ts'))

    mockState.smallStatSuffix = 'racy-huge.ts'

    const entries: SearchEvidence[] = [
      { path: 123 as unknown as string, text: 'hello' },
      { path: 'src/valid.ts', text: null as unknown as string },
      { path: 'src/valid\0.ts', text: 'hello' },
      { path: '.', text: 'hello' },
      { path: '../outside.txt', text: 'secret' },
      { path: 'src/missing.ts', text: 'hello' },
      { path: 'src/escape-link.ts', text: 'secret' },
      { path: 'sub', text: 'anything' },
      { path: 'src/huge.ts', text: 'aaaa' },
      { path: 'src/racy-huge.ts', text: 'bbbb' },
      { path: 'src/valid.ts', line: 0, text: 'hello' },
      { path: 'src/valid.ts', line: 1.5, text: 'hello' },
      { path: 'src/valid.ts', line: 99, text: 'hello' },
      { path: 'src/valid.ts', line: 1, text: 'world' },
      { path: 'src/valid.ts', text: 'not-present' },
      { path: 'src/valid.ts', line: 1, text: 'hello' },
    ]

    const accepted = await validateSearchEvidence(
      root,
      entries,
      new AbortController().signal,
    )
    assert.deepEqual(accepted, [
      { path: 'src/valid.ts', line: 1, text: 'hello' },
    ])
  })

  it('rejects excluded directories, dotenv variants, pem/key files, and symlinks to excluded targets', async t => {
    const root = createRepo(t)
    const excludedPaths = [
      '.git/config',
      '.env',
      '.env.local',
      'node_modules/pkg/index.js',
      'dist/out.js',
      'build/out.js',
      'coverage/lcov.info',
      '.cache/data.json',
      'secrets/token.txt',
      'credentials/creds.json',
      'certs/server.pem',
      'certs/private.key',
    ]
    for (const rel of excludedPaths) {
      const full = path.join(root, rel)
      mkdirSync(path.dirname(full), { recursive: true })
      writeFileSync(full, 'secret-data\n', 'utf8')
    }
    mkdirSync(path.join(root, 'src'), { recursive: true })
    symlinkSync(path.join(root, '.env'), path.join(root, 'src', 'env-link.txt'))

    const entries: SearchEvidence[] = [
      ...excludedPaths.map(rel => ({ path: rel, text: 'secret-data' })),
      { path: 'src/env-link.txt', text: 'secret-data' },
    ]
    const accepted = await validateSearchEvidence(
      root,
      entries,
      new AbortController().signal,
    )
    assert.deepEqual(accepted, [])
  })

  it('truncates long UTF-8 excerpts without splitting multi-byte characters', async t => {
    const root = createRepo(t)
    // 511 ASCII 'a' bytes + 2-byte 'é' (0xc3 0xa9): byte 512 falls on continuation byte 0xa9
    const lineContent = `${'a'.repeat(511)}é`
    writeFileSync(path.join(root, 'utf8.txt'), lineContent, 'utf8')

    const accepted = await validateSearchEvidence(
      root,
      [{ path: 'utf8.txt', line: 1, text: lineContent }],
      new AbortController().signal,
    )
    assert.equal(accepted.length, 1)
    assert.equal(accepted[0]?.text, 'a'.repeat(511))
  })

  it('deduplicates entries, enforces record cap, byte budget, and abort signal', async t => {
    const root = createRepo(t)
    // Keep total absolute path well under PATH_MAX (1024) while relative path is ~600 bytes
    const nestedDir = path.join(
      root,
      'a'.repeat(200),
      'b'.repeat(200),
      'c'.repeat(200),
    )
    mkdirSync(nestedDir, { recursive: true })
    const longRelBase = path.relative(root, nestedDir)
    const excerpt = 'x'.repeat(512)
    const longEntries: SearchEvidence[] = []
    for (let i = 0; i < 30; i += 1) {
      const name = `f${String(i).padStart(2, '0')}.txt`
      writeFileSync(path.join(nestedDir, name), excerpt, 'utf8')
      longEntries.push({
        path: path.join(longRelBase, name),
        line: 1,
        text: excerpt,
      })
    }
    const smallFile = path.join(root, 's.txt')
    writeFileSync(smallFile, 'ok\n', 'utf8')

    // Each long entry costs 609 + 512 + 32 = 1153 bytes -> 28 * 1153 = 32284 <= 32768 (remaining = 484)
    // Entry 29 & 30 exceed remaining (1153 > 484) and are skipped; s.txt (5 + 2 + 32 = 39) fits!
    const budgetResult = await validateSearchEvidence(
      root,
      [...longEntries, { path: 's.txt', line: 1, text: 'ok' }],
      new AbortController().signal,
    )
    assert.equal(budgetResult.length, 29)
    assert.equal(budgetResult.at(-1)?.path, 's.txt')

    // Record cap (MAX_RECORDS = 32) and deduplication
    const manyEntries: SearchEvidence[] = []
    for (let i = 0; i < 35; i += 1) {
      const name = `r${i}.txt`
      writeFileSync(path.join(root, name), 'match\n', 'utf8')
      manyEntries.push({ path: name, line: 1, text: 'match' })
    }
    const capped = await validateSearchEvidence(
      root,
      [manyEntries[0]!, manyEntries[0]!, ...manyEntries.slice(1)],
      new AbortController().signal,
    )
    assert.equal(capped.length, 32)

    // Pre-aborted signal stops immediately
    const aborted = new AbortController()
    aborted.abort('stop')
    const abortedResult = await validateSearchEvidence(
      root,
      [{ path: 's.txt', line: 1, text: 'ok' }],
      aborted.signal,
    )
    assert.deepEqual(abortedResult, [])
  })
})
