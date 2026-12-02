import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-pr-refs-suite-'))

const MOCK_KEY = Symbol.for('vowen.test.prRefsInDocsMocks')
const mockState = {
  repoRoot: tmpRoot,
  markdownFiles: [] as string[],
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pr-refs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prRefsInDocsMocks')]
          export let REPO_ROOT = state.repoRoot
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    if (url === 'mock:pr-refs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:pr-refs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prRefsInDocsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:pr-refs-collect-md') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.prRefsInDocsMocks')]
          export function collectMarkdownFiles() {
            return state.markdownFiles
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/pr-refs-in-docs-are-linked.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pr-refs-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pr-refs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pr-refs-run-main' }
      }
      if (specifier === './prose-parenthetical-asides-are-absent.mts') {
        return { shortCircuit: true, url: 'mock:pr-refs-collect-md' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  PR_REF_LINK_ALLOW_FILE,
  PR_REF_LINK_ALLOW_LINE,
  collectLoneRefHits,
  collectVerbFramedRefHits,
  findUnlinkedRefs,
  main,
  maskNonProse,
  scanFilesForUnlinkedRefs,
  scanMarkdownForUnlinkedRefs,
  scanMarkdownLineForRefs,
  withGlobalFlag,
} =
  await import('../../../../.vowen/scripts/check/pr-refs-in-docs-are-linked.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('pr-refs-in-docs-are-linked', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    mockState.markdownFiles = []
    ;(
      mockState as typeof mockState & { setRepoRoot?: (v: string) => void }
    ).setRepoRoot?.(tmpRoot)
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
  })

  it('adds global flag only when absent', () => {
    assert.equal(withGlobalFlag('i'), 'ig')
    assert.equal(withGlobalFlag('gi'), 'gi')
    assert.equal(withGlobalFlag(''), 'g')
  })

  it('masks inline code, markdown links, bare URLs, and HTML comments with equal-length spaces', () => {
    const raw =
      'Code `fixes #1` inline [#2](https://x.test/2) ref [#3][r] empty [#4][] url <https://x.test/#5> bare https://x.test/#6 <!-- #7 --> tail #88'
    const masked = maskNonProse(raw)
    assert.equal(masked.length, raw.length)
    assert.equal(
      masked.trim(),
      'Code            inline                        ref         empty        url                     bare                               tail #88',
    )
  })

  it('collects verb-framed refs and respects covered offsets', () => {
    const line = 'Fixes #12 and landed in #34'
    const covered = new Set<number>([6])
    const hits = collectVerbFramedRefHits(line, 3, covered)
    assert.deepEqual(hits, [{ line: 3, col: 25, ref: '#34' }])
    assert.ok(covered.has(24))
  })

  it('collects lone refs only with process words and without upstream Node context or cross-repo shorthand', () => {
    assert.deepEqual(collectLoneRefHits('See #42', 'See #42', 1, new Set()), [])
    assert.deepEqual(
      collectLoneRefHits(
        'Landed #51575 on the 22.x line',
        'Landed #51575 on the 22.x line',
        1,
        new Set(),
      ),
      [],
    )
    assert.deepEqual(
      collectLoneRefHits(
        'Merged #42 in node v22.3.0',
        'Merged #42 in node v22.3.0',
        1,
        new Set(),
      ),
      [],
    )
    assert.deepEqual(
      collectLoneRefHits(
        'Merged #42 from nodejs/node',
        'Merged #42 from nodejs/node',
        1,
        new Set(),
      ),
      [],
    )

    const covered = new Set<number>([10])
    const raw = 'Merged #1 #42 pnpm/pnpm#13479 and/or #99'
    const hits = collectLoneRefHits(raw, raw, 5, covered)
    assert.deepEqual(hits, [{ line: 5, col: 38, ref: '#99' }])
  })

  it('scans a line combining Tier-1 and Tier-2 hits in column order without duplicates', () => {
    const line = 'Merged #99 after fixes #12 and landed in #45'
    const hits = scanMarkdownLineForRefs(line, 2)
    assert.deepEqual(hits, [
      { line: 2, col: 8, ref: '#99' },
      { line: 2, col: 24, ref: '#12' },
      { line: 2, col: 42, ref: '#45' },
    ])

    const dedup = scanMarkdownLineForRefs('fixes #12 was merged', 4)
    assert.deepEqual(dedup, [{ line: 4, col: 7, ref: '#12' }])
  })

  it('scans markdown documents honoring fences, link definitions, and escape hatches', () => {
    assert.deepEqual(
      scanMarkdownForUnlinkedRefs(`${PR_REF_LINK_ALLOW_FILE}\nfixes #12`),
      [],
    )

    const doc = [
      '```md',
      'fixes #10',
      '```',
      '~~~',
      'closes #11',
      '~~~',
      `fixes #12 ${PR_REF_LINK_ALLOW_LINE}`,
      '[ref]: https://example.com fixes #13',
      'Compliant [#14](https://example.com/pull/14).',
      'Real bug fixes #55 and merged #66.',
    ].join('\r\n')

    assert.deepEqual(scanMarkdownForUnlinkedRefs(doc), [
      { line: 10, col: 16, ref: '#55' },
      { line: 10, col: 31, ref: '#66' },
    ])
  })

  it('scans relative markdown files, ignores missing files, and delegates findUnlinkedRefs', () => {
    const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pr-refs-repo-'))
    try {
      mkdirSync(path.join(repoDir, 'docs'), { recursive: true })
      writeFileSync(path.join(repoDir, 'docs', 'b.md'), 'fixes #22\n', 'utf8')
      writeFileSync(path.join(repoDir, 'docs', 'a.md'), 'merged #33\n', 'utf8')

      const offenders = scanFilesForUnlinkedRefs(repoDir, [
        'docs/b.md',
        'docs/missing.md',
        'docs/a.md',
      ])
      assert.deepEqual(offenders, ['docs/a.md:1:8 #33', 'docs/b.md:1:7 #22'])

      mockState.markdownFiles = ['docs/b.md', 'docs/a.md']
      assert.deepEqual(findUnlinkedRefs(repoDir), [
        'docs/a.md:1:8 #33',
        'docs/b.md:1:7 #22',
      ])
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('registers entrypoint via runMain and exercises main() pass, quiet, scoped, and fail paths', t => {
    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    assert.match(entry.meta.help, /--quiet/)

    const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pr-refs-main-'))
    t.after(() => rmSync(repoDir, { recursive: true, force: true }))
    mkdirSync(path.join(repoDir, 'docs'), { recursive: true })
    writeFileSync(
      path.join(repoDir, 'docs', 'clean.md'),
      'See [#12](https://example.com/pull/12).\n',
      'utf8',
    )
    writeFileSync(
      path.join(repoDir, 'docs', 'bad.md'),
      'Follow-up to #42.\n',
      'utf8',
    )
    ;(
      mockState as typeof mockState & { setRepoRoot?: (v: string) => void }
    ).setRepoRoot?.(repoDir)

    const stderrLines: string[] = []
    const infoLines: unknown[][] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrLines.push(String(chunk))
      return true
    })
    t.mock.method(console, 'info', (...args: unknown[]) => {
      infoLines.push(args)
    })

    // Passing run via findUnlinkedRefs (default paths) and SOCKET_DEBUG enabled.
    mockState.markdownFiles = ['docs/clean.md']
    process.argv = ['node', 'pr-refs-in-docs-are-linked.mts']
    process.env['SOCKET_DEBUG'] = 'vowen:check'
    assert.equal(entry.fn(), 0)
    assert.ok(infoLines.length > 0)

    // Passing run with --quiet suppresses debugNs.
    infoLines.length = 0
    process.argv = ['node', 'pr-refs-in-docs-are-linked.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(infoLines.length, 0)

    // Failing run with explicit path args (ignoring flag args).
    process.argv = [
      'node',
      'pr-refs-in-docs-are-linked.mts',
      'docs/bad.md',
      '--quiet',
    ]
    assert.equal(main(), 1)
    assert.equal(process.exitCode, 1)
    const combinedStderr = stderrLines.join('')
    assert.match(combinedStderr, /docs\/bad\.md:1:14 #42/)
    assert.match(combinedStderr, /pr-ref-link: allow/)
  })
})
