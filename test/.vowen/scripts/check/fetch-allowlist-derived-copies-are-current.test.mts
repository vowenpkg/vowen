import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  ALLOWLIST_REL,
  type AllowlistScope,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/fetch-allowlist.mts'

interface LoggerCall {
  level: string
  message: string
}

interface DerivedCopiesMockState {
  loggerCalls: LoggerCall[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/fetch-allowlist-derived-copies-are-current.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const UTILS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/check/_shared/utils.mts',
      import.meta.url,
    ),
  ),
).href
const MOCK_SYMBOL = Symbol.for(
  'vowen.test.fetchAllowlistDerivedCopiesAreCurrent.mocks',
)

const READER_REL = path.join(
  '.claude',
  'hooks',
  'vowen',
  '_shared',
  'fetch-allowlist.mts',
)

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-derived-copies-'))

const state: DerivedCopiesMockState = {
  loggerCalls: [],
  repoRoot: tmpBase,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const UTILS_MOCK_URL = inlineModule(`
import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from ${JSON.stringify(UTILS_URL)}
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistDerivedCopiesAreCurrent.mocks')]
export { getDefaultFormatting, stringifyWithFormatting }
export function getDefaultLogger() {
  return {
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    substep(message) { state.loggerCalls.push({ level: 'substep', message }) },
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
    step(message) { state.loggerCalls.push({ level: 'step', message }) },
  }
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistDerivedCopiesAreCurrent.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() { return true }
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fetchAllowlistDerivedCopiesAreCurrent.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: UTILS_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(tmpBase, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/fetch-allowlist-derived-copies-are-current.mts')

function makeAllowlistJson(
  hosts: Array<{ host: string; scopes: AllowlistScope[] }>,
  allowDomains: unknown[],
): string {
  return JSON.stringify(
    {
      allowDomains,
      hosts,
    },
    null,
    2,
  )
}

function makeReaderText(snapshotBody: string): string {
  return [
    '// header',
    '// <generated:snapshot-hosts>',
    snapshotBody,
    '// </generated:snapshot-hosts>',
    '// footer',
    '',
  ].join('\n')
}

function resetRepoFiles(): void {
  rmSync(path.join(tmpBase, '.config'), { force: true, recursive: true })
  rmSync(path.join(tmpBase, '.claude'), { force: true, recursive: true })
  rmSync(path.join(tmpBase, 'template'), { force: true, recursive: true })
}

function writeRepoFile(rel: string, content: string): void {
  const abs = path.join(tmpBase, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function withDebugNs(
  t: { after: (fn: () => void) => void },
  calls: Array<{ ns: string; args: unknown[] }>,
): void {
  const globals = globalThis as Record<string, unknown>
  const prev = globals['debugNs']
  globals['debugNs'] = (ns: string, ...args: unknown[]) => {
    calls.push({ args, ns })
  }
  t.after(() => {
    if (prev === undefined) {
      delete globals['debugNs']
    } else {
      globals['debugNs'] = prev
    }
  })
}

function runCapturedMain(
  t: { after: (fn: () => void) => void },
  argv: string[],
): number {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = argv
  process.exitCode = undefined
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
  assert.equal(state.runMainCalls.length, 1)
  state.runMainCalls[0]!.fn()
  const code = process.exitCode
  process.exitCode = prevExitCode
  process.argv = prevArgv
  return typeof code === 'number' ? code : 0
}

describe('fetch-allowlist-derived-copies-are-current', () => {
  it('writableSourceOf prefers template/base/universal when present', () => {
    resetRepoFiles()
    assert.equal(mod.writableSourceOf(tmpBase, ALLOWLIST_REL), ALLOWLIST_REL)
    const templated = path.join('template', 'base', 'universal', ALLOWLIST_REL)
    writeRepoFile(templated, '{}')
    assert.equal(mod.writableSourceOf(tmpBase, ALLOWLIST_REL), templated)
  })

  it('diffHosts performs order-insensitive set comparison', () => {
    assert.equal(
      mod.diffHosts(
        ['b.example.com', 'a.example.com'],
        ['a.example.com', 'b.example.com'],
      ),
      undefined,
    )
    assert.deepEqual(
      mod.diffHosts(
        ['a.example.com', 'extra.example.com'],
        ['a.example.com', 'missing.example.com'],
      ),
      {
        missing: ['missing.example.com'],
        unexpected: ['extra.example.com'],
      },
    )
  })

  it('renderSnapshot formats empty and non-empty scopes', () => {
    const rendered = mod.renderSnapshot({
      fetch: [],
      runtime: ['api.github.com', 'github.com'],
    })
    assert.equal(
      rendered,
      [
        'export const SNAPSHOT_HOSTS: Readonly<',
        '  Record<AllowlistScope, readonly string[]>',
        '> = {',
        '  fetch: [],',
        '  runtime: [',
        "    'api.github.com',",
        "    'github.com',",
        '  ],',
        '}',
      ].join('\n'),
    )
  })

  it('scopedHostsOf extracts hosts or throws when hosts array is missing', () => {
    assert.deepEqual(
      mod.scopedHostsOf({
        hosts: [
          { host: 'pypi.org', scopes: ['fetch'] },
          { host: 'github.com', scopes: ['fetch', 'runtime'] },
        ],
      }),
      {
        fetch: ['pypi.org', 'github.com'],
        runtime: ['github.com'],
      },
    )
    assert.throws(
      () => mod.scopedHostsOf({}),
      new RegExp(`${ALLOWLIST_REL} has no "hosts" array`, 'u'),
    )
  })

  it('findDrift detects clean copies, allowDomains drift, missing markers, host drift, and format-only drift', () => {
    const hosts: Array<{ host: string; scopes: AllowlistScope[] }> = [
      { host: 'pypi.org', scopes: ['fetch'] },
      { host: 'github.com', scopes: ['runtime'] },
    ]
    const scoped = { fetch: ['pypi.org'], runtime: ['github.com'] }
    const snapshot = mod.renderSnapshot(scoped)

    // Clean
    assert.deepEqual(
      mod.findDrift(
        makeAllowlistJson(hosts, ['github.com']),
        makeReaderText(snapshot),
      ),
      [],
    )

    // Missing markers & non-array allowDomains
    assert.deepEqual(
      mod.findDrift(JSON.stringify({ hosts }), '// no markers here'),
      [
        {
          copy: `${ALLOWLIST_REL} → allowDomains`,
          missing: ['github.com'],
          unexpected: [],
        },
        {
          copy: `${READER_REL} → SNAPSHOT_HOSTS`,
          missing: ['the <generated:snapshot-hosts> markers'],
          unexpected: [],
        },
      ],
    )

    // Host drift in both allowDomains (with non-string entry filtered out) and SNAPSHOT_HOSTS
    const driftedSnapshot = mod.renderSnapshot({
      fetch: ['pypi.org'],
      runtime: ['extra.example.com'],
    })
    assert.deepEqual(
      mod.findDrift(
        makeAllowlistJson(hosts, [123, 'extra.example.com']),
        makeReaderText(driftedSnapshot),
      ),
      [
        {
          copy: `${ALLOWLIST_REL} → allowDomains`,
          missing: ['github.com'],
          unexpected: ['extra.example.com'],
        },
        {
          copy: `${READER_REL} → SNAPSHOT_HOSTS`,
          missing: ['github.com'],
          unexpected: ['extra.example.com'],
        },
      ],
    )

    // Region text differs while host sets match (exercises diffHosts ?? fallback)
    const reorderedSnapshot = snapshot.replace(
      "    'github.com',",
      "    'github.com',\n    // extra comment",
    )
    assert.deepEqual(
      mod.findDrift(
        makeAllowlistJson(hosts, ['github.com']),
        makeReaderText(reorderedSnapshot),
      ),
      [
        {
          copy: `${READER_REL} → SNAPSHOT_HOSTS`,
          missing: [],
          unexpected: [],
        },
      ],
    )
  })

  it('applyFix updates drifted copies in live or templated paths and skips when current', () => {
    resetRepoFiles()
    const hosts: Array<{ host: string; scopes: AllowlistScope[] }> = [
      { host: 'pypi.org', scopes: ['fetch'] },
      { host: 'github.com', scopes: ['runtime'] },
    ]
    const currentAllowlist = makeAllowlistJson(hosts, ['github.com'])
    const currentReader = makeReaderText(
      mod.renderSnapshot({ fetch: ['pypi.org'], runtime: ['github.com'] }),
    )

    // Live paths when current -> no changes
    writeRepoFile(ALLOWLIST_REL, currentAllowlist)
    writeRepoFile(READER_REL, currentReader)
    assert.deepEqual(mod.applyFix(tmpBase), [])

    // Live paths when drifted -> rewrites both
    writeRepoFile(
      ALLOWLIST_REL,
      makeAllowlistJson(hosts, ['stale.example.com']),
    )
    writeRepoFile(
      READER_REL,
      makeReaderText(
        mod.renderSnapshot({ fetch: [], runtime: ['stale.example.com'] }),
      ),
    )
    assert.deepEqual(mod.applyFix(tmpBase), [ALLOWLIST_REL, READER_REL])
    assert.equal(
      readFileSync(path.join(tmpBase, ALLOWLIST_REL), 'utf8'),
      currentAllowlist,
    )
    assert.equal(
      readFileSync(path.join(tmpBase, READER_REL), 'utf8'),
      currentReader,
    )

    // Templated paths take precedence over live mirrors
    const templatedAllowlist = path.join(
      'template',
      'base',
      'universal',
      ALLOWLIST_REL,
    )
    const templatedReader = path.join(
      'template',
      'base',
      'universal',
      READER_REL,
    )
    writeRepoFile(
      templatedAllowlist,
      makeAllowlistJson(hosts, ['old.example.com']),
    )
    writeRepoFile(
      templatedReader,
      makeReaderText(mod.renderSnapshot({ fetch: [], runtime: [] })),
    )
    assert.deepEqual(mod.applyFix(tmpBase), [
      templatedAllowlist,
      templatedReader,
    ])
    assert.equal(
      readFileSync(path.join(tmpBase, templatedAllowlist), 'utf8'),
      currentAllowlist,
    )
    assert.equal(
      readFileSync(path.join(tmpBase, templatedReader), 'utf8'),
      currentReader,
    )
  })

  it('main handles absent allowlist, --fix, read/parse errors, --json, clean check, and drift failures', t => {
    const entry = state.runMainCalls[0]!
    assert.equal(entry.meta.json, 'native')
    assert.match(entry.meta.help, /--fix/u)
    assert.match(entry.meta.describe, /derived copies/u)

    const debugCalls: Array<{ ns: string; args: unknown[] }> = []
    withDebugNs(t, debugCalls)

    // 1. Absent allowlist -> exit 0
    resetRepoFiles()
    state.loggerCalls = []
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH]), 0)
    assert.deepEqual(state.loggerCalls, [
      {
        level: 'log',
        message: `[fetch-allowlist-derived-copies] no ${ALLOWLIST_REL} here (not applicable).`,
      },
    ])

    // 2. Missing reader file -> catch error -> exit 1
    writeRepoFile(
      ALLOWLIST_REL,
      makeAllowlistJson(
        [{ host: 'github.com', scopes: ['runtime'] }],
        ['github.com'],
      ),
    )
    state.loggerCalls = []
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH]), 1)
    assert.equal(state.loggerCalls[0]?.level, 'fail')
    assert.match(state.loggerCalls[0]?.message ?? '', /ENOENT/u)

    // 3. Drifted files -> default text mode reports missing and unexpected hosts -> exit 1
    const hosts: Array<{ host: string; scopes: AllowlistScope[] }> = [
      { host: 'pypi.org', scopes: ['fetch'] },
      { host: 'github.com', scopes: ['runtime'] },
    ]
    writeRepoFile(
      ALLOWLIST_REL,
      makeAllowlistJson(hosts, ['stale.example.com']),
    )
    writeRepoFile(
      READER_REL,
      makeReaderText(
        mod.renderSnapshot({
          fetch: ['pypi.org'],
          runtime: ['stale.example.com'],
        }),
      ),
    )
    state.loggerCalls = []
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH]), 1)
    assert.equal(state.loggerCalls.filter(c => c.level === 'fail').length, 2)
    assert.deepEqual(
      state.loggerCalls.filter(c => c.level === 'substep').map(c => c.message),
      [
        'missing: github.com',
        'not in hosts[]: stale.example.com',
        'missing: github.com',
        'not in hosts[]: stale.example.com',
      ],
    )
    assert.equal(state.loggerCalls.filter(c => c.level === 'error').length, 1)

    // 4. Drifted files with --json -> writes JSON to stdout and returns 1
    const stdoutChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    t.after(() => stdoutMock.mock.restore())
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH, '--json']), 1)
    const driftedJson = JSON.parse(stdoutChunks.join('')) as {
      findings: Array<{ copy: string }>
    }
    assert.equal(driftedJson.findings.length, 2)

    // 5. --fix regenerates drifted files and logs each changed file -> exit 0
    state.loggerCalls = []
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH, '--fix']), 0)
    assert.deepEqual(state.loggerCalls, [
      { level: 'log', message: `regenerated ${ALLOWLIST_REL}` },
      { level: 'log', message: `regenerated ${READER_REL}` },
    ])

    // 6. --fix when already current emits debugNs and returns 0
    debugCalls.length = 0
    state.loggerCalls = []
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH, '--fix']), 0)
    assert.equal(state.loggerCalls.length, 0)
    assert.equal(debugCalls.length, 1)
    assert.equal(debugCalls[0]?.ns, 'vowen:check')

    // 7. Clean check with --json writes empty findings and returns 0
    stdoutChunks.length = 0
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH, '--json']), 0)
    assert.deepEqual(JSON.parse(stdoutChunks.join('')), { findings: [] })

    // 8. Clean check without --json emits debugNs and returns 0
    debugCalls.length = 0
    state.loggerCalls = []
    assert.equal(runCapturedMain(t, ['node', SCRIPT_PATH]), 0)
    assert.equal(state.loggerCalls.length, 0)
    assert.equal(debugCalls.length, 1)
    assert.match(String(debugCalls[0]?.args[0]), /every derived copy matches/u)
  })

  it('CLI responds to --describe', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /allowlist derived copies/u)
  })
})
