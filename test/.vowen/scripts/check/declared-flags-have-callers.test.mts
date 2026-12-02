import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it, mock } from 'node:test'
import { fileURLToPath } from 'node:url'

const MOCK_KEY = Symbol.for('vowen.test.declaredFlagsHaveCallersMocks')

const defaultTempRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-declared-flags-main-'),
)

const mockState = {
  errors: [] as string[],
  logs: [] as string[],
  repoRoot: defaultTempRepo,
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
  warns: [] as string[],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:declared-flags-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.declaredFlagsHaveCallersMocks')].repoRoot`,
      }
    }
    if (url === 'mock:declared-flags-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:declared-flags-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.declaredFlagsHaveCallersMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:declared-flags-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.declaredFlagsHaveCallersMocks')]
          export function getScriptArgs(options = {}) {
            const argv = options.argv ?? process.argv.slice(2)
            return argv.filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            return {
              log: message => state.logs.push(String(message)),
              warn: message => state.warns.push(String(message)),
              error: message => state.errors.push(String(message)),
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
        '/.vowen/scripts/check/declared-flags-have-callers.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:declared-flags-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:declared-flags-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:declared-flags-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: 'mock:declared-flags-script-output',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/declared-flags-have-callers.mts')

const {
  SCRIPT_META,
  UNIVERSAL_FLAGS,
  auditScripts,
  buildCorpus,
  buildInvocationNames,
  extractDeclaredFlags,
  extractHelpString,
  extractWorkflowCommands,
  findFlagCallers,
  findFlagExemption,
  flagInBacktickSpan,
  hasAnnotation,
  hasMainModuleGuard,
  main,
} = mod

after(() => {
  hooks.deregister()
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  rmSync(defaultTempRepo, { force: true, recursive: true })
})

function writeRepoFile(repoRoot: string, relPath: string, content: string) {
  const fullPath = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

function makeTempRepo(prefix = 'vowen-declared-flags-'): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

function resetLogs(): void {
  mockState.errors.length = 0
  mockState.logs.length = 0
  mockState.warns.length = 0
}

describe('declared-flags-have-callers helpers', () => {
  it('extractHelpString handles all quote forms and missing metadata', () => {
    assert.equal(extractHelpString('const x = 1'), undefined)
    assert.equal(
      extractHelpString('export const SCRIPT_META = { describe: "x" }'),
      undefined,
    )
    assert.equal(
      extractHelpString(
        'export const SCRIPT_META = { help: `Usage: foo [--bar]` }',
      ),
      'Usage: foo [--bar]',
    )
    assert.equal(
      extractHelpString('export const SCRIPT_META = { help: `unclosed }'),
      undefined,
    )
    assert.equal(
      extractHelpString(
        "export const SCRIPT_META = { help: 'Usage: foo [--baz]' }",
      ),
      'Usage: foo [--baz]',
    )
    assert.equal(
      extractHelpString("export const SCRIPT_META = { help: 'unclosed }"),
      undefined,
    )
    assert.equal(
      extractHelpString(
        'export const SCRIPT_META = { help: "Usage: foo [--qux]" }',
      ),
      'Usage: foo [--qux]',
    )
    assert.equal(
      extractHelpString('export const SCRIPT_META = { help: "unclosed }'),
      undefined,
    )
    assert.equal(
      extractHelpString('export const SCRIPT_META = { help: helpVar }'),
      undefined,
    )
  })

  it('extractDeclaredFlags excludes universal flags and deduplicates', () => {
    for (const universal of UNIVERSAL_FLAGS) {
      assert.deepEqual(extractDeclaredFlags(`Usage: ${universal}`), [])
    }
    assert.deepEqual(
      extractDeclaredFlags(
        'Usage: cmd [--quiet] [--alpha] [--beta-1] [--alpha] [--json]',
      ),
      ['--alpha', '--beta-1'],
    )
  })

  it('hasMainModuleGuard and hasAnnotation detect guards and markers', () => {
    assert.equal(
      hasMainModuleGuard('if (isMainModule(import.meta.url)) main()'),
      true,
    )
    assert.equal(hasMainModuleGuard('main()'), false)
    assert.equal(
      hasAnnotation('// manual-flag: --custom\nconst a = 1', '--custom'),
      'manual-flag: --custom',
    )
    assert.equal(hasAnnotation('const a = 1', '--custom'), undefined)
  })

  it('buildInvocationNames includes mirror paths and matching pnpm scripts', () => {
    assert.deepEqual(
      buildInvocationNames('template/base/universal/scripts/foo.mts', {
        check: 'node scripts/foo.mts --dry-run',
        other: 'node scripts/other.mts',
      }),
      [
        'template/base/universal/scripts/foo.mts',
        'scripts/foo.mts',
        'pnpm run check',
        'pnpm check',
      ],
    )
    assert.deepEqual(
      buildInvocationNames('scripts/repo/bar.mts', {
        bar: 'node scripts/repo/bar.mts --flag',
      }),
      ['scripts/repo/bar.mts', 'pnpm run bar', 'pnpm bar'],
    )
  })

  it('extractWorkflowCommands walks nested structures and ignores non-string run', () => {
    const yaml = `
name: ci
on: push
jobs:
  build:
    env: null
    steps:
      - run: node scripts/a.mts --one
      - uses: actions/checkout@v4
      - run: 123
      - nested:
          - run: pnpm check --two
`
    assert.deepEqual(extractWorkflowCommands(yaml), [
      'node scripts/a.mts --one',
      'pnpm check --two',
    ])
  })

  it('flagInBacktickSpan checks word boundaries inside closed backtick spans', () => {
    assert.equal(flagInBacktickSpan('no backticks --foo', '--foo'), false)
    assert.equal(flagInBacktickSpan('unclosed `node cmd --foo', '--foo'), false)
    assert.equal(flagInBacktickSpan('`node cmd --foo-bar`', '--foo'), false)
    assert.equal(
      flagInBacktickSpan('`node cmd --foo-bar --foo`', '--foo'),
      true,
    )
    assert.equal(
      flagInBacktickSpan('`first` and `node cmd --foo`', '--foo'),
      true,
    )
  })

  it('findFlagCallers works with precomputed evidence and uncached entries', () => {
    assert.equal(
      findFlagCallers(
        '--custom',
        ['scripts/target.mts'],
        [
          {
            path: '/a/caller.mts',
            content: 'execFileSync("node", ["scripts/target.mts", "--custom"])',
            kind: 'script',
          },
          {
            path: '/a/hook.mts',
            content: 'spawnSync("node", ["scripts/other.mts"])',
            kind: 'hook',
          },
          {
            path: '/a/doc.md',
            content: 'node scripts/target.mts --other',
            kind: 'doc',
          },
          {
            path: '/a/cached.mts',
            content: '',
            kind: 'script',
            evidence: [['node', 'scripts/other.mts']],
          },
        ],
      ),
      true,
    )
    assert.equal(
      findFlagCallers(
        '--missing',
        ['scripts/target.mts'],
        [
          {
            path: '/a/doc.md',
            content: 'node scripts/target.mts --other',
            kind: 'doc',
          },
        ],
      ),
      false,
    )
  })

  it('findFlagExemption matches doc exemptions and handles incomplete backticks', t => {
    const repo = makeTempRepo()
    t.after(() => rmSync(repo, { force: true, recursive: true }))

    assert.equal(
      findFlagExemption('--dry-run', ['scripts/a.mts'], repo),
      undefined,
    )

    writeRepoFile(
      repo,
      'docs/vowen/agents.md/unclosed.md',
      'Contains `--dry-run` and `unclosed',
    )
    writeRepoFile(
      repo,
      'docs/repo/agents.md/guide.md',
      'Run `other` then `node scripts/a.mts --dry-run` manually.',
    )
    writeRepoFile(
      repo,
      'docs/repo/agents.md/no-invocation.md',
      'Mentions `--no-invocation` without naming the script, followed by plain text',
    )
    writeRepoFile(
      repo,
      'docs/repo/agents.md/ends-with-backtick.md',
      'Ends right at `--ends-with-backtick`',
    )

    assert.deepEqual(findFlagExemption('--dry-run', ['scripts/a.mts'], repo), {
      script: 'scripts/a.mts',
      flag: '--dry-run',
      reason: 'doc',
      source: path.join('docs', 'repo', 'agents.md', 'guide.md'),
    })
    assert.equal(
      findFlagExemption('--no-invocation', ['scripts/a.mts'], repo),
      undefined,
    )
    assert.equal(
      findFlagExemption('--ends-with-backtick', ['scripts/a.mts'], repo),
      undefined,
    )
    assert.equal(
      findFlagExemption('--absent', ['scripts/a.mts'], repo),
      undefined,
    )
  })
})

describe('buildCorpus and auditScripts', () => {
  it('buildCorpus collects scripts, hooks, workflows, docs, and package scripts safely', t => {
    const repo = makeTempRepo()
    t.after(() => rmSync(repo, { force: true, recursive: true }))

    assert.deepEqual(buildCorpus(repo), [])

    writeRepoFile(repo, 'package.json', '{invalid json')
    writeRepoFile(repo, '.github/workflows/broken.yml', ':\n  - [unclosed')
    writeRepoFile(
      repo,
      '.github/workflows/ci.yaml',
      'jobs:\n  t:\n    steps:\n      - run: echo ok\n',
    )
    writeRepoFile(repo, '.github/workflows/ignore.txt', 'ignored')
    writeRepoFile(
      repo,
      'template/base/universal/.claude/hooks/vowen/sub/hook.mts',
      'execSync("echo hi")',
    )
    writeRepoFile(repo, 'docs/plain.md', 'No code fences here')
    writeRepoFile(
      repo,
      'docs/nested/readme.md',
      '```sh\nnode scripts/a.mts --flag\n```',
    )
    writeRepoFile(repo, 'docs/ignore.txt', 'ignored')
    writeRepoFile(repo, 'scripts/repo/types.d.mts', 'export type X = string')

    const brokenCorpus = buildCorpus(repo)
    assert.equal(
      brokenCorpus.some(e => e.kind === 'hook'),
      true,
    )
    assert.equal(
      brokenCorpus.some(e => e.kind === 'workflow'),
      true,
    )
    assert.equal(
      brokenCorpus.some(e => e.kind === 'doc' && e.path.endsWith('readme.md')),
      true,
    )
    assert.equal(
      brokenCorpus.some(e => e.path.endsWith('plain.md')),
      false,
    )

    writeRepoFile(repo, 'package.json', JSON.stringify({ name: 'no-scripts' }))
    const noScriptsCorpus = buildCorpus(repo)
    assert.equal(
      noScriptsCorpus.some(e => e.kind === 'pkg'),
      false,
    )

    writeRepoFile(
      repo,
      'package.json',
      JSON.stringify({ scripts: { lint: 'oxlint .' } }),
    )
    const withScriptsCorpus = buildCorpus(repo)
    assert.equal(
      withScriptsCorpus.some(e => e.kind === 'pkg'),
      true,
    )
  })

  it('auditScripts skips non-CLI/shared files, resolves exemptions, and ignores self/test-only callers', t => {
    const repo = makeTempRepo()
    t.after(() => rmSync(repo, { force: true, recursive: true }))

    // Missing package.json first
    writeRepoFile(
      repo,
      'template/base/universal/scripts/alpha.mts',
      [
        'import { isMainModule } from "../process/is-main-module.mts"',
        '// manual-flag: --annotated',
        'export const SCRIPT_META = { help: `Usage: alpha [--annotated] [--doc-flag] [--called] [--self-only] [--test-and-real]` }',
        'if (isMainModule(import.meta.url)) { execFileSync("node", ["scripts/alpha.mts", "--self-only", "--test-and-real"]) }',
      ].join('\n'),
    )
    // _shared script should be skipped
    writeRepoFile(
      repo,
      'template/base/universal/scripts/_shared/helper.mts',
      [
        'import { isMainModule } from "../process/is-main-module.mts"',
        'export const SCRIPT_META = { help: "Usage: helper [--unused-in-shared]" }',
        'if (isMainModule(import.meta.url)) {}',
      ].join('\n'),
    )
    // Script without help or without isMainModule should be skipped
    writeRepoFile(
      repo,
      'scripts/repo/no-help.mts',
      'import { isMainModule } from "x"; if (isMainModule(import.meta.url)) {}',
    )
    writeRepoFile(
      repo,
      'scripts/repo/no-guard.mts',
      'export const SCRIPT_META = { help: "Usage: no-guard [--unused]" }',
    )
    // Caller script calls --called and --test-and-real
    writeRepoFile(
      repo,
      'scripts/repo/caller.mts',
      'execFileSync("node", ["scripts/alpha.mts", "--called", "--test-and-real"])',
    )
    // Doc exemption for --doc-flag
    writeRepoFile(
      repo,
      'docs/vowen/agents.md/manual.md',
      'Use `node scripts/alpha.mts --doc-flag` manually.',
    )

    const resultNoPkg = auditScripts(repo)
    assert.equal(resultNoPkg.ok, false)
    assert.equal(resultNoPkg.mode, 'report')
    assert.deepEqual(resultNoPkg.findings, [
      {
        script: path.join(
          'template',
          'base',
          'universal',
          'scripts',
          'alpha.mts',
        ),
        flag: '--self-only',
      },
    ])
    assert.deepEqual(resultNoPkg.exempt, [
      {
        script: path.join(
          'template',
          'base',
          'universal',
          'scripts',
          'alpha.mts',
        ),
        flag: '--annotated',
        reason: 'annotation',
        source: path.join(
          'template',
          'base',
          'universal',
          'scripts',
          'alpha.mts',
        ),
      },
      {
        script: path.join(
          'template',
          'base',
          'universal',
          'scripts',
          'alpha.mts',
        ),
        flag: '--doc-flag',
        reason: 'doc',
        source: path.join('docs', 'vowen', 'agents.md', 'manual.md'),
      },
    ])

    // Invalid package.json and package.json without scripts
    writeRepoFile(repo, 'package.json', '{bad')
    assert.equal(auditScripts(repo).ok, false)

    writeRepoFile(repo, 'package.json', JSON.stringify({}))
    assert.equal(auditScripts(repo).ok, false)

    writeRepoFile(
      repo,
      'package.json',
      JSON.stringify({
        scripts: { checkAlpha: 'node scripts/alpha.mts --pkg' },
      }),
    )
    assert.equal(auditScripts(repo).ok, false)
  })
})

describe('main and CLI entrypoint', () => {
  it('skips in member checkout when template/base/universal is absent', t => {
    const repo = makeTempRepo()
    t.after(() => rmSync(repo, { force: true, recursive: true }))

    resetLogs()
    assert.equal(main({ argv: [], repoRoot: repo }), 0)
    assert.equal(mockState.logs.length, 1)
    assert.match(mockState.logs[0]!, /skipping in member checkout/)

    resetLogs()
    assert.equal(main({ argv: ['--quiet'], repoRoot: repo }), 0)
    assert.equal(mockState.logs.length, 0)
  })

  it('handles --self-test with and without --json', t => {
    const repo = makeTempRepo()
    t.after(() => rmSync(repo, { force: true, recursive: true }))
    mkdirSync(path.join(repo, 'template', 'base', 'universal'), {
      recursive: true,
    })

    resetLogs()
    assert.equal(main({ argv: ['--self-test'], repoRoot: repo }), 0)

    const written: string[] = []
    const writeMock = mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        written.push(String(chunk))
        return true
      },
    )
    t.after(() => writeMock.mock.restore())

    assert.equal(main({ argv: ['--self-test', '--json'], repoRoot: repo }), 0)
    assert.equal(written.length, 1)
    assert.deepEqual(JSON.parse(written[0]!), {
      ok: true,
      mode: 'report',
      findings: [],
      exempt: [],
    })
  })

  it('handles passing audit, report-only findings, --json output, and runMain guard', t => {
    const repo = makeTempRepo()
    t.after(() => rmSync(repo, { force: true, recursive: true }))
    mkdirSync(path.join(repo, 'template', 'base', 'universal'), {
      recursive: true,
    })

    // Passing audit
    resetLogs()
    assert.equal(main({ argv: [], repoRoot: repo }), 0)
    assert.equal(mockState.warns.length, 0)

    // Audit with findings
    writeRepoFile(
      repo,
      'scripts/repo/orphan.mts',
      [
        'import { isMainModule } from "../process/is-main-module.mts"',
        'export const SCRIPT_META = { help: "Usage: orphan [--orphan-flag]" }',
        'if (isMainModule(import.meta.url)) {}',
      ].join('\n'),
    )

    resetLogs()
    assert.equal(main({ argv: [], repoRoot: repo }), 0)
    assert.equal(mockState.warns.length, 1)
    assert.match(mockState.warns[0]!, /report-only: 1 declared flag/)

    const written: string[] = []
    const writeMock = mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        written.push(String(chunk))
        return true
      },
    )
    t.after(() => writeMock.mock.restore())

    assert.equal(main({ argv: ['--json'], repoRoot: repo }), 0)
    assert.equal(written.length, 1)
    const parsed = JSON.parse(written[0]!) as {
      ok: boolean
      findings: Array<{ flag: string; script: string }>
    }
    assert.equal(parsed.ok, false)
    assert.equal(parsed.findings.length, 1)
    assert.equal(parsed.findings[0]!.flag, '--orphan-flag')

    resetLogs()
    assert.equal(main({ argv: [], mode: 'strict', repoRoot: repo }), 1)
    assert.equal(mockState.errors.length, 1)
    assert.match(
      mockState.errors[0]!,
      /1 declared flag\(s\) have no vowen caller/,
    )
    assert.equal(main({ argv: ['--json'], mode: 'strict', repoRoot: repo }), 1)

    // Verify isMainModule registered runMain and invoke its callback with mocked REPO_ROOT
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta, SCRIPT_META)
    const prevRepoRoot = mockState.repoRoot
    mockState.repoRoot = repo
    t.after(() => {
      mockState.repoRoot = prevRepoRoot
    })
    resetLogs()
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
  })

  it('CLI entrypoint runs via node --import registerHooks and handles self-test failure', t => {
    const repo = makeTempRepo()
    t.after(() => rmSync(repo, { force: true, recursive: true }))
    mkdirSync(path.join(repo, 'template', 'base', 'universal'), {
      recursive: true,
    })

    const targetPath = fileURLToPath(
      new URL(
        '../../../../.vowen/scripts/check/declared-flags-have-callers.mts',
        import.meta.url,
      ),
    )
    const preloadPath = path.join(repo, 'preload.mjs')
    const pathsMockUrl = `data:text/javascript,${encodeURIComponent(
      `export const REPO_ROOT = ${JSON.stringify(repo)}`,
    )}`
    const astUtilMockUrl = `data:text/javascript,${encodeURIComponent(
      `
export function buildInvocationMatcher() { return [] }
export function invocationEvidenceHasFlag() { return true }
export function invocationMatcherHasFlag() { return false }
export function invocationMatcherHasInvocation() { return false }
export function shellInvocationEvidence() { return [] }
export function sourceInvocationEvidence() { return [] }
`,
    )}`

    writeFileSync(
      preloadPath,
      `
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const targetUrl = pathToFileURL(${JSON.stringify(targetPath)}).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathsMockUrl)} }
      }
      if (specifier === './_shared/ast/util.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(astUtilMockUrl)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
      'utf8',
    )

    const res = spawnSync(
      process.execPath,
      ['--import', preloadPath, targetPath, '--self-test'],
      {
        cwd: repo,
        encoding: 'utf8',
        timeout: 15_000,
      },
    )
    assert.equal(res.status, 1)
    assert.match(
      res.stderr,
      /SELF-TEST FAILED: synthetic unused flag wrongly marked as called/,
    )
  })
})
