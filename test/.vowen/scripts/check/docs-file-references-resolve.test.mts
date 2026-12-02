import assert from 'node:assert/strict'
import {
  chmodSync,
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

const MOCK_KEY = Symbol.for('vowen.test.docsFileReferencesResolveMocks')

const defaultTempRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-docs-file-refs-main-'),
)

const mockState = {
  repoRoot: defaultTempRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>,
  warns: [] as string[],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:docs-refs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.docsFileReferencesResolveMocks')]
          export let REPO_ROOT = state.repoRoot
          export function setRepoRoot(nextRoot) {
            REPO_ROOT = nextRoot
            state.repoRoot = nextRoot
          }
        `,
      }
    }
    if (url === 'mock:docs-refs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:docs-refs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.docsFileReferencesResolveMocks')]
          export function isJsonRequested(argv = process.argv) { return argv.includes('--json') }
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:docs-refs-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.docsFileReferencesResolveMocks')]
          export function getScriptLogger() {
            return {
              log: () => {},
              warn: message => state.warns.push(String(message)),
              error: () => {},
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/docs-file-references-resolve.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:docs-refs-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:docs-refs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:docs-refs-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:docs-refs-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const pathsMock = (await import('mock:docs-refs-paths' as string)) as {
  setRepoRoot: (nextRoot: string) => void
}

const mod =
  await import('../../../../.vowen/scripts/check/docs-file-references-resolve.mts')

const {
  ALLOWLIST,
  classifyCandidates,
  citesExcludedTree,
  collectDocPaths,
  declaredDocumentationChecks,
  declaredHubFindings,
  extractCandidates,
  hasNonPathSyntax,
  isRepoPathCandidate,
  main,
  markdownHeadingIds,
  markdownLinkTargets,
  matchesKnownRepoTree,
  normalizeCandidate,
  resolveSharedModuleReference,
  runDocsReferenceAudit,
} = mod

after(() => {
  hooks.deregister()
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  rmSync(defaultTempRepo, { force: true, recursive: true })
})

function makeTempRepo(
  t: { after: (fn: () => void) => void },
  prefix = 'vowen-docs-refs-',
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function writeRepoFile(repoRoot: string, relPath: string, content: string) {
  const fullPath = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

describe('docs-file-references-resolve pure helpers', () => {
  it('normalizeCandidate trims whitespace, trailing punctuation, and line suffixes', () => {
    assert.equal(normalizeCandidate('  src/index.ts:12:4, '), 'src/index.ts')
    assert.equal(normalizeCandidate('docs/guide.md:99!'), 'docs/guide.md')
    assert.equal(normalizeCandidate('src/app.mts).'), 'src/app.mts')
    assert.equal(normalizeCandidate('src/app.mts'), 'src/app.mts')
  })

  it('hasNonPathSyntax rejects non-path, placeholder, URL, and absolute shapes', () => {
    assert.equal(hasNonPathSyntax('plain-name'), true)
    assert.equal(hasNonPathSyntax('helpers/example.ts'), true)
    assert.equal(hasNonPathSyntax('docs/path/to/file.md'), true)
    assert.equal(hasNonPathSyntax('path/to/thing'), true)
    assert.equal(hasNonPathSyntax('src/<name>.ts'), true)
    assert.equal(hasNonPathSyntax('src/*.ts'), true)
    assert.equal(hasNonPathSyntax('src/{a,b}.ts'), true)
    assert.equal(hasNonPathSyntax('$HOME/file.ts'), true)
    assert.equal(hasNonPathSyntax('src/foo(bar).ts'), true)
    assert.equal(hasNonPathSyntax('src/my file.ts'), true)
    assert.equal(hasNonPathSyntax('/abs/path.ts'), true)
    assert.equal(hasNonPathSyntax('~/file.ts'), true)
    assert.equal(hasNonPathSyntax('https://example.com/a.md'), true)
    assert.equal(hasNonPathSyntax('git@github.com:org/repo.git'), true)
    assert.equal(hasNonPathSyntax('src/valid.ts'), false)
  })

  it('resolveSharedModuleReference resolves only known shared prefixes when present', () => {
    assert.equal(
      resolveSharedModuleReference('other/file.mts', () => true),
      undefined,
    )
    assert.equal(
      resolveSharedModuleReference(
        'process/run.mts',
        rel => rel === '.vowen/scripts/process/run.mts',
      ),
      '.vowen/scripts/process/run.mts',
    )
    assert.equal(
      resolveSharedModuleReference(
        'paths.mts',
        rel => rel === '.vowen/scripts/paths.mts',
      ),
      '.vowen/scripts/paths.mts',
    )
    assert.equal(
      resolveSharedModuleReference('process/missing.mts', () => false),
      undefined,
    )
  })

  it('citesExcludedTree, matchesKnownRepoTree, and isRepoPathCandidate classify paths', () => {
    assert.equal(citesExcludedTree('src/'), true)
    assert.equal(citesExcludedTree('docs/'), true)
    assert.equal(citesExcludedTree('.git/index.lock'), true)
    assert.equal(citesExcludedTree('.vowen/scripts/a.mts'), true)
    assert.equal(citesExcludedTree('.github/workflows/ci.yml'), false)
    assert.equal(citesExcludedTree('.claude/agents/a.md'), false)
    assert.equal(citesExcludedTree('.config/repo/vowen.json'), false)
    assert.equal(citesExcludedTree('docs/../secret.md'), true)
    assert.equal(citesExcludedTree('src/index.ts'), false)

    assert.equal(matchesKnownRepoTree('docs/subdir'), true)
    assert.equal(matchesKnownRepoTree('lib/util.mts'), true)
    assert.equal(matchesKnownRepoTree('other/image.png'), false)

    assert.equal(isRepoPathCandidate('src/index.ts'), true)
    assert.equal(isRepoPathCandidate('src/'), false)
    assert.equal(isRepoPathCandidate('https://a.b/c.ts'), false)
    assert.equal(isRepoPathCandidate('foo/bar.png'), false)
  })

  it('extractCandidates collects inline code and link targets while honoring ignore markers', () => {
    const md = [
      'Use `src/a.ts:10` and [link](docs/b.md#section "title").',
      'Skip [frag-only](#local) and keep `docs/c.md`.',
      'Ignored `docs/dead.md` docs-refs-ignore',
    ].join('\n')
    assert.deepEqual(extractCandidates(md), [
      'src/a.ts:10',
      'docs/b.md',
      'docs/c.md',
    ])
  })

  it('classifyCandidates filters, deduplicates, allowlists, and resolves shared modules', () => {
    assert.deepEqual(ALLOWLIST, [])
    const existing = new Set([
      'src/ok.ts',
      '.vowen/scripts/process/main/run.mts',
    ])
    const findings = classifyCandidates(
      [
        'not-a-path',
        'src/ok.ts:12',
        'src/missing.ts:1',
        'src/missing.ts:2',
        'src/allowed.ts',
        'process/main/run.mts',
        'scripts/missing.mts',
        'template/missing.mts',
        'process/nope.mts',
      ],
      rel => existing.has(rel),
      ['src/allowed.ts'],
    )
    assert.deepEqual(findings, [
      { raw: 'src/missing.ts:1', path: 'src/missing.ts' },
      { raw: 'scripts/missing.mts', path: 'scripts/missing.mts' },
      { raw: 'template/missing.mts', path: 'template/missing.mts' },
      { raw: 'process/nope.mts', path: 'process/nope.mts' },
    ])
  })

  it('markdownLinkTargets extracts inline, image, and reference links', () => {
    const md = [
      '[inline](docs/a.md)',
      '![img](docs/b.png)',
      '[ref][my-ref]',
      '![imgref][my-img]',
      '[missing][unknown-ref]',
      '[empty]()',
      '',
      '[my-ref]: docs/ref.md',
      '[my-img]: docs/img.png',
    ].join('\n')
    assert.deepEqual(markdownLinkTargets(md), [
      'docs/a.md',
      'docs/b.png',
      'docs/ref.md',
      'docs/img.png',
    ])
  })

  it('markdownHeadingIds deduplicates repeated heading slugs', () => {
    const md = [
      '# Intro & Overview!',
      '## Setup',
      '## Setup',
      '### Setup',
    ].join('\n')
    assert.deepEqual(Array.from(markdownHeadingIds(md)), [
      'intro-overview',
      'setup',
      'setup-1',
      'setup-2',
    ])
  })
})

describe('docs-file-references-resolve filesystem and hub checks', () => {
  it('collectDocPaths collects root docs and nested markdown while skipping dot-dirs, node_modules, and broken symlinks', t => {
    const repo = makeTempRepo(t)
    writeRepoFile(repo, 'AGENTS.md', '# Agents')
    writeRepoFile(repo, 'README.md', '# Readme')
    writeRepoFile(repo, 'docs/guide.md', '# Guide')
    writeRepoFile(repo, 'docs/sub/nested.md', '# Nested')
    writeRepoFile(repo, 'docs/sub/notes.txt', 'ignored')
    writeRepoFile(repo, 'docs/.hidden/secret.md', 'ignored')
    writeRepoFile(repo, 'docs/node_modules/pkg/readme.md', 'ignored')
    symlinkSync(
      path.join(repo, 'docs/does-not-exist.md'),
      path.join(repo, 'docs/broken-link.md'),
    )

    const paths = collectDocPaths(repo).map(p => path.relative(repo, p))
    assert.deepEqual(paths.toSorted(), [
      'AGENTS.md',
      'README.md',
      'docs/guide.md',
      'docs/sub/nested.md',
    ])
  })

  it('collectDocPaths handles missing root docs and missing docs directory', t => {
    const repo = makeTempRepo(t)
    assert.deepEqual(collectDocPaths(repo), [])
  })

  it('declaredDocumentationChecks handles missing/invalid config and sorts declared check names', t => {
    const repo = makeTempRepo(t)
    assert.deepEqual(declaredDocumentationChecks(repo), [])

    writeRepoFile(repo, '.config/repo/vowen.json', '{not json')
    assert.deepEqual(declaredDocumentationChecks(repo), [])

    writeRepoFile(repo, '.config/repo/vowen.json', JSON.stringify([]))
    assert.deepEqual(declaredDocumentationChecks(repo), [])

    writeRepoFile(
      repo,
      '.config/repo/vowen.json',
      JSON.stringify({ docs: { surfaces: 'not-array' } }),
    )
    assert.deepEqual(declaredDocumentationChecks(repo), [])

    writeRepoFile(
      repo,
      '.config/repo/vowen.json',
      JSON.stringify({
        docs: {
          surfaces: [
            null,
            { check: 'ignored-no-hub' },
            {
              hub: 'docs/a.md',
              check: 'check:z',
              generate: 'gen:a',
              sources: ['a.ts', 123],
            },
            { hub: 'docs/b.md', check: 'check:a' },
            { hub: 'docs/c.md' },
          ],
        },
      }),
    )
    assert.deepEqual(declaredDocumentationChecks(repo), ['check:a', 'check:z'])
  })

  it('declaredHubFindings handles missing README.md with and without declared surfaces', t => {
    const emptyRepo = makeTempRepo(t)
    assert.deepEqual(declaredHubFindings(emptyRepo), [])

    const repo = makeTempRepo(t)
    writeRepoFile(
      repo,
      '.config/repo/vowen.json',
      JSON.stringify({ docs: { surfaces: [{ hub: 'docs/README.md' }] } }),
    )
    assert.deepEqual(declaredHubFindings(repo), [
      {
        doc: '.config/repo/vowen.json',
        finding: { raw: 'README.md', path: 'README.md' },
      },
    ])
  })

  it('declaredHubFindings validates README Documentation links, scripts, sources, and external/escaping hubs', t => {
    const repo = makeTempRepo(t)
    writeRepoFile(
      repo,
      '.config/repo/vowen.json',
      JSON.stringify({
        docs: {
          surfaces: [
            {
              hub: 'https://example.com/docs',
              generate: 'missing-gen',
              check: 'ok-check',
              sources: ['src/ok.ts', 'src/missing.ts', '../outside.ts'],
            },
            {
              hub: '../escape.md',
            },
            {
              hub: 'docs/dir-not-file.md',
            },
          ],
        },
      }),
    )
    writeRepoFile(repo, 'src/ok.ts', 'export {}\n')
    mkdirSync(path.join(repo, 'docs/dir-not-file.md'), { recursive: true })
    writeRepoFile(
      repo,
      'package.json',
      JSON.stringify({ scripts: { 'ok-check': 'echo ok' } }),
    )
    writeRepoFile(
      repo,
      'README.md',
      [
        '# Project',
        '## Usage',
        '### Documentation',
        '- [External](https://example.com/docs)',
        '- [Dir](docs/dir-not-file.md)',
        '### Other',
        '- [Ignored](../outside-doc-section.md)',
      ].join('\n'),
    )

    const findings = declaredHubFindings(repo)
    assert.deepEqual(findings, [
      {
        doc: '.config/repo/vowen.json',
        finding: {
          raw: 'missing-gen',
          path: 'package.json#scripts.missing-gen',
        },
      },
      {
        doc: '.config/repo/vowen.json',
        finding: { raw: 'src/missing.ts', path: 'src/missing.ts' },
      },
      {
        doc: '.config/repo/vowen.json',
        finding: { raw: '../outside.ts', path: '../outside.ts' },
      },
      {
        doc: 'README.md',
        finding: { raw: '../escape.md', path: 'README.md#Documentation' },
      },
      {
        doc: '.config/repo/vowen.json',
        finding: { raw: '../escape.md', path: '../escape.md' },
      },
      {
        doc: 'README.md',
        finding: { raw: 'docs/dir-not-file.md', path: 'docs/dir-not-file.md' },
      },
    ])
  })

  it('declaredHubFindings handles missing or invalid package.json and missing Usage/Documentation heading', t => {
    const repo = makeTempRepo(t)
    writeRepoFile(
      repo,
      '.config/repo/vowen.json',
      JSON.stringify({
        docs: {
          surfaces: [{ hub: 'docs/hub.md', check: 'docs:check' }],
        },
      }),
    )
    writeRepoFile(repo, 'package.json', '{bad json')
    writeRepoFile(repo, 'docs/hub.md', '# Hub\n')
    writeRepoFile(
      repo,
      'README.md',
      ['# Project', '## Usage', '## Next Section', '### Documentation'].join(
        '\n',
      ),
    )

    const findings1 = declaredHubFindings(repo)
    assert.deepEqual(findings1, [
      {
        doc: '.config/repo/vowen.json',
        finding: { raw: 'docs:check', path: 'package.json#scripts.docs:check' },
      },
      {
        doc: 'README.md',
        finding: { raw: 'docs/hub.md', path: 'README.md#Documentation' },
      },
    ])

    // Valid package.json without scripts object + Documentation at EOF
    writeRepoFile(repo, 'package.json', JSON.stringify({ name: 'demo' }))
    writeRepoFile(
      repo,
      'README.md',
      ['## Usage', '### Documentation', '- [Hub](docs/hub.md)'].join('\n'),
    )
    const findings2 = declaredHubFindings(repo)
    assert.deepEqual(findings2, [
      {
        doc: '.config/repo/vowen.json',
        finding: { raw: 'docs:check', path: 'package.json#scripts.docs:check' },
      },
    ])
  })

  it('declaredHubFindings traverses hub docs and checks external, invalid, fragment, anchor, and excluded targets', t => {
    const repo = makeTempRepo(t)
    writeRepoFile(
      repo,
      '.config/repo/vowen.json',
      JSON.stringify({
        docs: {
          surfaces: [{ hub: 'docs/hub.md' }],
        },
      }),
    )
    writeRepoFile(
      repo,
      'README.md',
      ['## Usage', '### Documentation', '- [Hub](docs/hub.md)'].join('\n'),
    )
    writeRepoFile(repo, 'package.json', JSON.stringify({ scripts: {} }))

    writeRepoFile(
      repo,
      'docs/hub.md',
      [
        '# Hub',
        '<a id="explicit-id"></a>',
        '<a name="explicit-name"></a>',
        '- [External HTTPS](https://example.com)',
        '- [External Mail](mailto:test@example.com)',
        '- [Protocol Relative](//example.com/x)',
        '- [Bad URI](%E0%A4%A)',
        '- [Escape](../../outside.md)',
        '- [Missing](missing.md)',
        '- [Local Heading](#hub)',
        '- [Local Explicit ID](#explicit-id)',
        '- [Local Explicit Name](#explicit-name)',
        '- [Missing Frag](guide.md#no-such-heading)',
        '- [Valid Frag With Query](guide.md#install?foo=1)',
        '- [Non-md With Frag](asset.txt#ignored)',
        '- [Dir As Md With Frag](dir-as-md.md#frag)',
        '- [Fixture Excluded](__fixtures__/sample.md)',
        '- [Cycle Back](hub.md)',
      ].join('\n'),
    )
    writeRepoFile(
      repo,
      'docs/guide.md',
      '# Guide\n\n## Install\n\nBack to [Hub](hub.md).\n',
    )
    writeRepoFile(repo, 'docs/asset.txt', 'hello\n')
    mkdirSync(path.join(repo, 'docs/dir-as-md.md'), { recursive: true })
    writeRepoFile(
      repo,
      'docs/__fixtures__/sample.md',
      '[Broken](missing-in-fixture.md)\n',
    )

    const findings = declaredHubFindings(repo)
    assert.deepEqual(findings, [
      { doc: 'docs/hub.md', finding: { raw: '%E0%A4%A', path: '%E0%A4%A' } },
      {
        doc: 'docs/hub.md',
        finding: { raw: '../../outside.md', path: '../../outside.md' },
      },
      {
        doc: 'docs/hub.md',
        finding: { raw: 'missing.md', path: 'docs/missing.md' },
      },
      {
        doc: 'docs/hub.md',
        finding: {
          raw: 'guide.md#no-such-heading',
          path: 'docs/guide.md#no-such-heading',
        },
      },
      {
        doc: 'docs/hub.md',
        finding: {
          raw: 'dir-as-md.md#frag',
          path: 'docs/dir-as-md.md#frag',
        },
      },
    ])
  })
})

describe('docs-file-references-resolve audit and CLI main', () => {
  it('runDocsReferenceAudit returns empty findings on clean repo and reports dead refs and hub findings', t => {
    const cleanRepo = makeTempRepo(t)
    writeRepoFile(cleanRepo, 'src/exists.ts', 'export {}\n')
    writeRepoFile(cleanRepo, 'README.md', 'See `src/exists.ts`.\n')

    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    pathsMock.setRepoRoot(cleanRepo)
    process.exitCode = undefined
    const cleanResult = runDocsReferenceAudit()
    assert.deepEqual(cleanResult, { data: { findings: [] } })
    assert.equal(process.exitCode, undefined)

    const dirtyRepo = makeTempRepo(t)
    writeRepoFile(
      dirtyRepo,
      '.config/repo/vowen.json',
      JSON.stringify({ docs: { surfaces: [{ hub: 'docs/hub.md' }] } }),
    )
    writeRepoFile(dirtyRepo, 'README.md', 'See `src/missing-file.ts`.\n')
    // Directory named AGENTS.md passes existsSync in collectDocPaths and causes readFileSync to throw EISDIR
    mkdirSync(path.join(dirtyRepo, 'AGENTS.md'), { recursive: true })

    pathsMock.setRepoRoot(dirtyRepo)
    process.exitCode = undefined
    const dirtyResult = runDocsReferenceAudit()
    assert.equal(process.exitCode, 1)
    assert.deepEqual(dirtyResult.data.findings, [
      {
        doc: 'README.md',
        finding: { raw: 'docs/hub.md', path: 'README.md#Documentation' },
      },
      {
        doc: 'README.md',
        finding: { raw: 'docs/hub.md', path: 'docs/hub.md' },
      },
      {
        doc: 'README.md',
        finding: { raw: 'src/missing-file.ts', path: 'src/missing-file.ts' },
      },
    ])
  })

  it('main handles normal mode (clean & findings) and --json mode, and isMainModule registers runMain', t => {
    const repo = makeTempRepo(t)
    writeRepoFile(repo, 'README.md', 'See `src/dead-ref.ts`.\n')

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    const origWrite = process.stdout.write.bind(process.stdout)
    const stdoutChunks: string[] = []

    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
      process.stdout.write = origWrite
    })

    pathsMock.setRepoRoot(repo)
    mockState.warns.length = 0

    // Non-JSON mode with findings logs warning
    process.argv = ['node', 'docs-file-references-resolve.mts']
    main()
    assert.equal(mockState.warns.length, 1)
    assert.match(mockState.warns[0]!, /1 unresolved reference/)

    // Non-JSON mode with clean repo emits no warning
    writeRepoFile(repo, 'README.md', 'All good.\n')
    mockState.warns.length = 0
    main()
    assert.equal(mockState.warns.length, 0)

    // --json mode writes JSON payload to stdout
    writeRepoFile(repo, 'README.md', 'See `src/dead-ref.ts`.\n')
    process.argv = ['node', 'docs-file-references-resolve.mts', '--json']
    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
      stdoutChunks.push(String(chunk))
      return true
    }) as typeof process.stdout.write

    main()
    const parsed = JSON.parse(stdoutChunks.join('')) as {
      findings: Array<{ doc: string; finding: { raw: string; path: string } }>
    }
    assert.deepEqual(parsed.findings, [
      {
        doc: 'README.md',
        finding: { raw: 'src/dead-ref.ts', path: 'src/dead-ref.ts' },
      },
    ])

    // Verify isMainModule registered runMain and invoke the callback
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'native')
    stdoutChunks.length = 0
    mockState.runMainCalls[0]!.fn()
    assert.ok(stdoutChunks.join('').includes('src/dead-ref.ts'))
  })

  it('handles chmod-unreadable README gracefully if not root', t => {
    if (process.getuid?.() === 0) {
      return
    }
    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-docs-refs-chmod-'))
    const readmePath = path.join(repo, 'README.md')
    writeRepoFile(repo, 'README.md', '# Unreadable\n')
    chmodSync(readmePath, 0o000)
    t.after(() => {
      chmodSync(readmePath, 0o644)
      rmSync(repo, { force: true, recursive: true })
    })
    assert.deepEqual(declaredHubFindings(repo), [])
  })
})
