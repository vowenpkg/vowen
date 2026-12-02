import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import { collectTrackedFiles as realCollectTrackedFiles } from '../../../../.vowen/scripts/fs/tracked-globs.mts'

const SAMPLE_UUID_A = '11111111-1111-4111-8111-111111111111'
const SAMPLE_UUID_B = '22222222-2222-4222-8222-222222222222'
const SAMPLE_UUID_C = '33333333-3333-4333-8333-333333333333'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-identity-suite-'))
const tmpHome = path.join(tmpRoot, 'home')
const tmpMainRepo = path.join(tmpRoot, 'main-repo')
mkdirSync(tmpHome, { recursive: true })
mkdirSync(tmpMainRepo, { recursive: true })

const MOCK_KEY = Symbol.for('vowen.test.identityMocks')
const mockState = {
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>,
  trackedOverride: null as string[] | null,
  realCollectTrackedFiles,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:identity-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.identityMocks')].repoRoot`,
      }
    }
    if (url === 'mock:identity-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:identity-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.identityMocks')]
          export function isJsonRequested(argv) { return argv.includes('--json') }
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:identity-tracked-globs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.identityMocks')]
          export async function collectTrackedFiles(patterns, config) {
            if (state.trackedOverride !== null) {
              return state.trackedOverride
            }
            return await state.realCollectTrackedFiles(patterns, config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/account-identity-is-not-committed.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:identity-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:identity-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:identity-run-main' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:identity-tracked-globs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DIGEST_LENGTH,
  ORG_KEYED_CACHES,
  SKIP_EXTENSIONS,
  clientProfilePath,
  collectLocalUuids,
  digestOf,
  main,
  renderReport,
  report,
  scanRepo,
  scanText,
} =
  await import('../../../../.vowen/scripts/check/account-identity-is-not-committed.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('account-identity-is-not-committed', () => {
  it('derives stable fixed-length sha256 digests and resolves clientProfilePath', t => {
    const digest = digestOf(SAMPLE_UUID_A)
    assert.equal(digest.length, DIGEST_LENGTH)
    assert.match(digest, /^[0-9a-f]{12}$/)
    assert.equal(digest, digestOf(SAMPLE_UUID_A))
    assert.notEqual(digest, digestOf(SAMPLE_UUID_B))

    assert.ok(ORG_KEYED_CACHES.includes('s1mAccessCache'))
    assert.ok(SKIP_EXTENSIONS.has('.png'))

    t.mock.method(os, 'homedir', () => tmpHome)
    assert.equal(clientProfilePath(), path.join(tmpHome, '.claude.json'))
  })

  it('collects local UUIDs from oauthAccount and org-keyed caches, failing soft on missing or invalid JSON', t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-identity-prof-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    assert.equal(collectLocalUuids(path.join(tmpDir, 'missing.json')).size, 0)

    const invalidPath = path.join(tmpDir, 'invalid.json')
    writeFileSync(invalidPath, '{not valid json', 'utf8')
    assert.equal(collectLocalUuids(invalidPath).size, 0)

    const validPath = path.join(tmpDir, 'valid.json')
    writeFileSync(
      validPath,
      JSON.stringify({
        oauthAccount: {
          accountUuid: SAMPLE_UUID_A,
          organizationUuid: SAMPLE_UUID_B,
        },
        fableOverageConsentV2: {
          [SAMPLE_UUID_C]: true,
          '': 'ignored-empty-key',
        },
        overageCreditGrantCache: null,
        passesEligibilityCache: 'not-an-object',
        s1mAccessCache: {
          [SAMPLE_UUID_B]: { ok: true },
        },
      }),
      'utf8',
    )

    assert.deepEqual(
      [...collectLocalUuids(validPath)].toSorted(),
      [SAMPLE_UUID_A, SAMPLE_UUID_B, SAMPLE_UUID_C].toSorted(),
    )

    const partialPath = path.join(tmpDir, 'partial.json')
    writeFileSync(
      partialPath,
      JSON.stringify({
        oauthAccount: {
          accountUuid: '',
          organizationUuid: 123,
        },
      }),
      'utf8',
    )
    assert.equal(collectLocalUuids(partialPath).size, 0)
  })

  it('scans text across LF and CRLF lines and renders a value-free report', () => {
    const digestA = digestOf(SAMPLE_UUID_A)
    const needles = new Map<string, 'uuid' | 'digest'>([
      [SAMPLE_UUID_A, 'uuid'],
      [digestA, 'digest'],
    ])

    const hits = scanText(
      `clean line\r\ncontains ${SAMPLE_UUID_A}\r\ncontains ${digestA}\n`,
      'src/example.mts',
      needles,
    )
    assert.deepEqual(hits, [
      { file: 'src/example.mts', kind: 'uuid', line: 2 },
      { file: 'src/example.mts', kind: 'digest', line: 3 },
    ])

    const rendered = renderReport({
      filesScanned: 1,
      hits,
      uuidsKnown: 1,
    })
    assert.match(rendered, /src\/example\.mts:2 - a uuid for a local org/)
    assert.match(rendered, /src\/example\.mts:3 - a digest for a local org/)
    assert.equal(rendered.includes(SAMPLE_UUID_A), false)
    assert.equal(rendered.includes(digestA), false)
  })

  it('scans a repo directory, skipping empty profiles, skipped extensions, and unreadable files', async t => {
    const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-identity-repo-'))
    t.after(() => {
      mockState.trackedOverride = null
      rmSync(tmpRepo, { recursive: true, force: true })
    })

    const emptyProfileResult = await scanRepo(tmpRepo, new Set())
    assert.deepEqual(emptyProfileResult, {
      filesScanned: 0,
      hits: [],
      skipped: 'no-profile',
      uuidsKnown: 0,
    })

    const noFilesResult = await scanRepo(tmpRepo, new Set([SAMPLE_UUID_A]))
    assert.deepEqual(noFilesResult, {
      filesScanned: 0,
      hits: [],
      uuidsKnown: 1,
    })

    mkdirSync(path.join(tmpRepo, 'nested'), { recursive: true })
    writeFileSync(path.join(tmpRepo, 'clean.txt'), 'hello world\n', 'utf8')
    writeFileSync(
      path.join(tmpRepo, 'logo.PNG'),
      `ignored ${SAMPLE_UUID_A}`,
      'utf8',
    )
    writeFileSync(
      path.join(tmpRepo, 'nested', 'leak.txt'),
      `leaked ${digestOf(SAMPLE_UUID_A)}\n`,
      'utf8',
    )

    const result = await scanRepo(tmpRepo, new Set([SAMPLE_UUID_A]))
    assert.equal(result.filesScanned, 2)
    assert.deepEqual(result.hits, [
      { file: 'nested/leak.txt', kind: 'digest', line: 1 },
    ])

    mockState.trackedOverride = ['clean.txt', 'missing-file.txt']
    const skippedUnreadable = await scanRepo(tmpRepo, new Set([SAMPLE_UUID_A]))
    assert.equal(skippedUnreadable.filesScanned, 1)
    assert.deepEqual(skippedUnreadable.hits, [])
  })

  it('formats json, skip, failure, quiet, and debugNs report modes', async t => {
    await new Promise(resolve => setImmediate(resolve))
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    const globals = globalThis as Record<string, unknown>
    const previousDebugNs = globals['debugNs']
    const debugCalls: unknown[][] = []

    try {
      report({ filesScanned: 3, hits: [], uuidsKnown: 1 }, { json: true })
      assert.equal(stdoutChunks.length, 1)
      assert.deepEqual(JSON.parse(stdoutChunks[0]!), {
        filesScanned: 3,
        hits: [],
        uuidsKnown: 1,
      })

      stdoutChunks.length = 0
      report({
        filesScanned: 0,
        hits: [],
        skipped: 'no-profile',
        uuidsKnown: 0,
      })
      assert.match(stdoutChunks[0] ?? '', /SKIPPED: no local client profile/)

      report({
        filesScanned: 2,
        hits: [{ file: 'a.txt', kind: 'uuid', line: 4 }],
        uuidsKnown: 1,
      })
      assert.equal(stderrChunks.length, 2)
      assert.match(stderrChunks[0] ?? '', /a committed file carries an account/)
      assert.match(stderrChunks[1] ?? '', /a\.txt:4 - a uuid for a local org/)

      stdoutChunks.length = 0
      stderrChunks.length = 0
      report({ filesScanned: 2, hits: [], uuidsKnown: 1 }, { quiet: true })
      assert.deepEqual(stdoutChunks, [])
      assert.deepEqual(stderrChunks, [])

      assert.throws(
        () => report({ filesScanned: 2, hits: [], uuidsKnown: 1 }),
        ReferenceError,
      )

      globals['debugNs'] = (...args: unknown[]) => {
        debugCalls.push(args)
      }
      report({ filesScanned: 2, hits: [], uuidsKnown: 1 })
    } finally {
      if (previousDebugNs === undefined) {
        delete globals['debugNs']
      } else {
        globals['debugNs'] = previousDebugNs
      }
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }

    assert.equal(debugCalls.length, 1)
    assert.equal(debugCalls[0]?.[0], 'vowen:check')
    assert.match(
      String(debugCalls[0]?.[1]),
      /none of 1 local org identit\(ies\) appear in 2 tracked file\(s\)\./,
    )
  })

  it('wires main() and isMainModule entrypoint guard', async t => {
    await new Promise(resolve => setImmediate(resolve))
    t.mock.method(os, 'homedir', () => tmpHome)
    const originalArgv = process.argv
    const stdoutChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(process.stderr, 'write', () => true)

    try {
      assert.equal(mockState.runMainCalls.length, 1)
      assert.equal(mockState.runMainCalls[0]?.meta.json, 'native')

      process.argv = ['node', 'account-identity-is-not-committed.mts']
      assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
      assert.match(stdoutChunks.join(''), /SKIPPED/)

      writeFileSync(
        path.join(tmpHome, '.claude.json'),
        JSON.stringify({
          oauthAccount: { accountUuid: SAMPLE_UUID_A },
        }),
        'utf8',
      )
      writeFileSync(
        path.join(tmpMainRepo, 'clean.txt'),
        'nothing secret here\n',
        'utf8',
      )
      process.argv = [
        'node',
        'account-identity-is-not-committed.mts',
        '--quiet',
      ]
      assert.equal(await main(), 0)

      stdoutChunks.length = 0
      writeFileSync(
        path.join(tmpMainRepo, 'leak.txt'),
        `uuid=${SAMPLE_UUID_A}\n`,
        'utf8',
      )
      process.argv = ['node', 'account-identity-is-not-committed.mts', '--json']
      assert.equal(await main(), 1)
      const parsed = JSON.parse(stdoutChunks.join('')) as {
        hits: Array<{ file: string; kind: string; line: number }>
      }
      assert.equal(parsed.hits.length, 1)
    } finally {
      process.argv = originalArgv
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }
  })
})
