import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as HookDispatchModule from '../../../../.vowen/scripts/gen/hook-dispatch.mts'
import type { EligibleHook } from '../../../../.vowen/scripts/hooks/dispatch-scan.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/gen/hook-dispatch.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const VALIDATORS_SCRIPT_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../.vowen/scripts/gen/hook-validators.mts',
      import.meta.url,
    ),
  ),
).href
const REAL_PATHS_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/paths.mts', import.meta.url),
  ),
).href

const harnessDir = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-dispatch-harness-')),
)
after(() => {
  rmSync(harnessDir, { recursive: true, force: true })
})

const harnessRepo = path.join(harnessDir, 'repo')
const harnessHooksDir = path.join(harnessRepo, '.claude', 'hooks', 'vowen')
const harnessSharedDir = path.join(harnessHooksDir, '_shared')
const harnessCatalogHooksDir = path.join(
  harnessRepo,
  'packages',
  'ai',
  'catalog',
  'hooks',
  'vowen',
)

const pathsMockPath = path.join(harnessDir, 'paths-mock.mts')
writeFileSync(
  pathsMockPath,
  `export * from ${JSON.stringify(REAL_PATHS_URL)}
export let REPO_ROOT = ${JSON.stringify(harnessRepo)}
export let VOWEN_HOOKS_DIR = ${JSON.stringify(harnessHooksDir)}
export let CATALOG_VOWEN_HOOKS_DIR = ${JSON.stringify(harnessCatalogHooksDir)}
export let DISPATCH_TABLE_PATH = ${JSON.stringify(path.join(harnessSharedDir, 'dispatch-table.generated.mts'))}
export let DISPATCH_TABLE_SNAPSHOT_PATH = ${JSON.stringify(path.join(harnessSharedDir, 'dispatch-table.snapshot.generated.mts'))}
export let DISPATCH_TABLE_EXCLUDED_PATH = ${JSON.stringify(path.join(harnessSharedDir, 'dispatch-table.excluded.generated.mts'))}
export let DISPATCH_MANIFEST_PATH = ${JSON.stringify(path.join(harnessHooksDir, 'dispatch-manifest.generated.json'))}
export let HOOK_VALIDATORS_PATH = ${JSON.stringify(path.join(harnessSharedDir, 'validators.generated.mts'))}
export function __setTestPaths(next) {
  REPO_ROOT = next.repoRoot
  VOWEN_HOOKS_DIR = next.hooksDir
  CATALOG_VOWEN_HOOKS_DIR = next.catalogHooksDir
  DISPATCH_TABLE_PATH = next.dispatchTablePath
  DISPATCH_TABLE_SNAPSHOT_PATH = next.dispatchTableSnapshotPath
  DISPATCH_TABLE_EXCLUDED_PATH = next.dispatchTableExcludedPath
  DISPATCH_MANIFEST_PATH = next.dispatchManifestPath
  HOOK_VALIDATORS_PATH = next.hookValidatorsPath
}
`,
)

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      (ctx.parentURL === SCRIPT_URL ||
        ctx.parentURL === VALIDATORS_SCRIPT_URL) &&
      specifier === '../paths.mts'
    ) {
      return { shortCircuit: true, url: pathToFileURL(pathsMockPath).href }
    }
    return nextResolve(specifier, ctx)
  },
})

const pathsMock = (await import(pathToFileURL(pathsMockPath).href)) as {
  __setTestPaths: (next: {
    repoRoot: string
    hooksDir: string
    catalogHooksDir: string
    dispatchTablePath: string
    dispatchTableSnapshotPath: string
    dispatchTableExcludedPath: string
    dispatchManifestPath: string
    hookValidatorsPath: string
  }) => void
}

const savedArgv = [...process.argv]
const savedExitCode = process.exitCode
let dispatchMod: typeof HookDispatchModule
let describeStdout = ''
{
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      describeStdout += String(chunk)
      return true
    },
  )
  process.argv = [process.execPath, SCRIPT_PATH, '--describe']
  try {
    dispatchMod = await import(SCRIPT_URL)
  } finally {
    process.argv = savedArgv
    process.exitCode = savedExitCode
    stdoutMock.mock.restore()
  }
}

const {
  DISPATCH_DIR,
  DISPATCH_ENTRY_PATH,
  DISPATCH_MANIFEST_PATH,
  DISPATCH_TABLE_PATH,
  generateDispatchManifestSource,
  generateDispatchTableSource,
  HOOK_BUNDLE_PATH,
  main,
  parseOutputRoot,
  renderDispatchManifest,
  renderDispatchTable,
  renderExcludedHints,
  resolveHookBundleOut,
  SCRIPT_META,
  TABLE_OUTPUTS,
  VOWEN_HOOKS_DIR,
  writeTemplateDispatchTables,
} = dispatchMod

function makeTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-dispatch-test-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function resetHarnessRepo(): void {
  rmSync(harnessRepo, { recursive: true, force: true })
  mkdirSync(harnessSharedDir, { recursive: true })
  pathsMock.__setTestPaths({
    repoRoot: harnessRepo,
    hooksDir: harnessHooksDir,
    catalogHooksDir: harnessCatalogHooksDir,
    dispatchTablePath: path.join(
      harnessSharedDir,
      'dispatch-table.generated.mts',
    ),
    dispatchTableSnapshotPath: path.join(
      harnessSharedDir,
      'dispatch-table.snapshot.generated.mts',
    ),
    dispatchTableExcludedPath: path.join(
      harnessSharedDir,
      'dispatch-table.excluded.generated.mts',
    ),
    dispatchManifestPath: path.join(
      harnessHooksDir,
      'dispatch-manifest.generated.json',
    ),
    hookValidatorsPath: path.join(harnessSharedDir, 'validators.generated.mts'),
  })
}

function seedEligibleHook(
  hooksDir: string,
  name: string,
  options: {
    events?: string | readonly string[]
    matcher?: readonly string[]
    snapshotExcluded?: boolean
    triggers?: readonly string[]
  } = {},
): void {
  const hookDir = path.join(hooksDir, name)
  mkdirSync(hookDir, { recursive: true })
  const eventLine =
    options.events === undefined
      ? ''
      : Array.isArray(options.events)
        ? `  event: [${options.events.map(e => `'${e}'`).join(', ')}],\n`
        : `  event: '${options.events}',\n`
  const matcherLine = options.matcher
    ? `  matcher: [${options.matcher.map(m => `'${m}'`).join(', ')}],\n`
    : ''
  const triggersLine = options.triggers
    ? `  triggers: [${options.triggers.map(tr => `'${tr}'`).join(', ')}],\n`
    : ''
  const header = options.snapshotExcluded
    ? '// @dispatch-snapshot-exclude\n'
    : ''
  writeFileSync(
    path.join(hookDir, 'index.mts'),
    `${header}import { defineHook, runHook } from '../_shared/hook-runner.mts'
export const hook = defineHook({
${eventLine}${matcherLine}${triggersLine}  check: () => ({ ok: true }),
})
void runHook(hook, import.meta.url)
`,
  )
}

test('entrypoint runs runMain on --describe and exports SCRIPT_META and path re-exports', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(describeStdout, /static hook dispatch table/u)
  assert.equal(TABLE_OUTPUTS.length, 3)
  assert.ok(DISPATCH_DIR.endsWith('_shared'))
  assert.ok(DISPATCH_ENTRY_PATH.endsWith('dispatch-entry.mts'))
  assert.ok(DISPATCH_MANIFEST_PATH.endsWith('dispatch-manifest.generated.json'))
  assert.ok(DISPATCH_TABLE_PATH.endsWith('dispatch-table.generated.mts'))
  assert.ok(VOWEN_HOOKS_DIR.length > 0)
  assert.ok(HOOK_BUNDLE_PATH.endsWith('vowen-pack.generated.cjs'))
  assert.equal(typeof resolveHookBundleOut(), 'string')
})

test('renderExcludedHints handles empty, null sentinel, and merged sorted tools', () => {
  assert.equal(
    renderExcludedHints([]),
    `export const EXCLUDED_HOOK_HINTS: Record<\n` +
      `  string,\n` +
      `  readonly string[] | null\n` +
      `> = {\n` +
      `  __proto__: null,\n` +
      `} as Record<string, readonly string[] | null>\n`,
  )

  const hooks: EligibleHook[] = [
    {
      events: ['PreToolUse', 'Stop'],
      global: false,
      name: 'any-tool',
      snapshotExcluded: true,
      tools: [],
      triggers: [],
    },
    {
      events: ['PreToolUse'],
      global: false,
      name: 'ignored-because-null',
      snapshotExcluded: true,
      tools: ['Bash'],
      triggers: [],
    },
    {
      events: ['PostToolUse'],
      global: false,
      name: 'tool-a',
      snapshotExcluded: true,
      tools: ['Write', 'Edit'],
      triggers: [],
    },
    {
      events: ['PostToolUse'],
      global: false,
      name: 'tool-b',
      snapshotExcluded: true,
      tools: ['Bash', 'Edit'],
      triggers: [],
    },
    {
      events: ['UserPromptSubmit'],
      global: false,
      name: 'prompt-tool',
      snapshotExcluded: true,
      tools: ['Read'],
      triggers: [],
    },
    {
      events: ['UserPromptSubmit'],
      global: false,
      name: 'prompt-any',
      snapshotExcluded: true,
      tools: [],
      triggers: [],
    },
  ]

  const hints = renderExcludedHints(hooks)
  assert.ok(hints.includes("  'PostToolUse': ['Bash', 'Edit', 'Write'],\n"))
  assert.ok(hints.includes("  'PreToolUse': null,\n"))
  assert.ok(hints.includes("  'Stop': null,\n"))
  assert.ok(hints.includes("  'UserPromptSubmit': null,\n"))
})

test('renderDispatchTable renders full, snapshot, and excluded variants', () => {
  const emptyTable = renderDispatchTable([])
  assert.ok(emptyTable.includes('every bundle-safe vowen hook'))
  assert.ok(emptyTable.includes('__proto__: null,\n} as unknown as Record'))

  const alpha: EligibleHook = {
    events: ['PreToolUse', 'Stop'],
    global: false,
    name: 'alpha',
    snapshotExcluded: false,
    tools: ['Bash', 'Write'],
    triggers: [],
  }
  const beta: EligibleHook = {
    events: ['Stop'],
    global: true,
    name: 'beta',
    snapshotExcluded: true,
    tools: [],
    triggers: [],
  }
  const all = [alpha, beta]

  const full = renderDispatchTable(all, 'full', all)
  assert.ok(full.includes("import { hook as hook0 } from '../alpha/index.mts'"))
  assert.ok(full.includes("import { hook as hook1 } from '../beta/index.mts'"))
  assert.ok(
    full.includes(
      "    { name: 'alpha', check: hook0.check, tools: ['Bash', 'Write'] },",
    ),
  )
  assert.ok(
    full.includes(
      "    { name: 'beta', check: hook1.check, tools: undefined },",
    ),
  )
  assert.ok(full.includes("  'Stop': null,"))

  const snapshot = renderDispatchTable([alpha], 'snapshot', all)
  assert.ok(snapshot.includes('Snapshot-SAFE hooks only'))
  assert.ok(!snapshot.includes("from '../beta/index.mts'"))
  assert.ok(snapshot.includes("  'Stop': null,"))

  const excluded = renderDispatchTable([beta], 'excluded', all)
  assert.ok(excluded.includes('Snapshot-EXCLUDED hooks only'))
  assert.ok(!excluded.includes("from '../alpha/index.mts'"))
})

test('renderDispatchManifest groups by event and matcher, preserves tool order, and sorts names', () => {
  const hooks: EligibleHook[] = [
    {
      events: ['PreToolUse'],
      global: false,
      name: 'zeta',
      snapshotExcluded: false,
      tools: ['Write', 'Edit'],
      triggers: [],
    },
    {
      events: ['PreToolUse'],
      global: false,
      name: 'alpha',
      snapshotExcluded: false,
      tools: ['Write', 'Edit'],
      triggers: ['t1', 't2'],
    },
    {
      events: ['PreToolUse'],
      global: false,
      name: 'mu',
      snapshotExcluded: false,
      tools: ['Write', 'Edit'],
      triggers: [],
    },
    {
      events: ['PreToolUse'],
      global: false,
      name: 'mu',
      snapshotExcluded: false,
      tools: ['Write', 'Edit'],
      triggers: [],
    },
    {
      events: ['PreToolUse'],
      global: false,
      name: 'beta',
      snapshotExcluded: false,
      tools: ['Edit', 'Write'],
      triggers: [],
    },
    {
      events: ['Stop', 'SessionStart'],
      global: false,
      name: 'gamma',
      snapshotExcluded: false,
      tools: [],
      triggers: [],
    },
  ]

  const json = renderDispatchManifest(hooks)
  assert.ok(json.endsWith('\n'))
  const parsed = JSON.parse(json) as Record<
    string,
    Array<{ matcher: string; hooks: unknown[] }>
  >
  assert.deepEqual(Object.keys(parsed), ['PreToolUse', 'SessionStart', 'Stop'])
  assert.deepEqual(parsed.PreToolUse, [
    { matcher: 'Edit|Write', hooks: ['vowen/beta/index.mts'] },
    {
      matcher: 'Write|Edit',
      hooks: [
        { path: 'vowen/alpha/index.mts', triggers: ['t1', 't2'] },
        'vowen/mu/index.mts',
        'vowen/mu/index.mts',
        'vowen/zeta/index.mts',
      ],
    },
  ])
  assert.deepEqual(parsed.SessionStart, [
    { matcher: '', hooks: ['vowen/gamma/index.mts'] },
  ])
  assert.deepEqual(parsed.Stop, [
    { matcher: '', hooks: ['vowen/gamma/index.mts'] },
  ])
})

test('generateDispatchTableSource and generateDispatchManifestSource scan hook dirs', t => {
  const dir = makeTempDir(t)
  const hooksDir = path.join(dir, 'hooks')
  mkdirSync(path.join(hooksDir, '_shared'), { recursive: true })
  mkdirSync(path.join(hooksDir, 'ineligible'), { recursive: true })
  writeFileSync(path.join(hooksDir, 'ineligible', 'index.mts'), 'export {}\n')

  seedEligibleHook(hooksDir, 'snap', {
    events: 'PreToolUse',
    matcher: ['Bash'],
  })
  seedEligibleHook(hooksDir, 'excl', {
    events: 'Stop',
    snapshotExcluded: true,
    triggers: ['stop-check'],
  })

  const full = generateDispatchTableSource(hooksDir)
  const snapshot = generateDispatchTableSource(hooksDir, 'snapshot')
  const excluded = generateDispatchTableSource(hooksDir, 'excluded')
  const manifest = generateDispatchManifestSource(hooksDir)

  assert.ok(full.includes("name: 'snap'"))
  assert.ok(full.includes("name: 'excl'"))
  assert.ok(snapshot.includes("name: 'snap'"))
  assert.ok(!snapshot.includes("name: 'excl',"))
  assert.ok(excluded.includes("name: 'excl'"))
  assert.ok(!excluded.includes("name: 'snap',"))
  assert.ok(manifest.includes('vowen/excl/index.mts'))
  assert.ok(manifest.includes('stop-check'))
})

test('parseOutputRoot extracts --output, -o, and --output= values', () => {
  assert.equal(parseOutputRoot(['node', 'script.mts']), undefined)
  assert.equal(
    parseOutputRoot(['node', 'script.mts', '--output', '/tmp/out']),
    '/tmp/out',
  )
  assert.equal(
    parseOutputRoot(['node', 'script.mts', '-o', '/tmp/short']),
    '/tmp/short',
  )
  assert.equal(
    parseOutputRoot(['node', 'script.mts', '--output=/tmp/inline']),
    '/tmp/inline',
  )
  assert.equal(
    parseOutputRoot(['node', 'script.mts', '--check', '--output']),
    undefined,
  )
})

test('writeTemplateDispatchTables handles early return, missing dir, outputRoot, and onlyIfMissing', t => {
  const dir = makeTempDir(t)
  const sameHooksDir = path.join(dir, 'shared-hooks')
  seedEligibleHook(sameHooksDir, 'tmpl', { events: 'Stop' })
  pathsMock.__setTestPaths({
    repoRoot: dir,
    hooksDir: sameHooksDir,
    catalogHooksDir: sameHooksDir,
    dispatchTablePath: path.join(
      sameHooksDir,
      '_shared',
      'dispatch-table.generated.mts',
    ),
    dispatchTableSnapshotPath: path.join(
      sameHooksDir,
      '_shared',
      'dispatch-table.snapshot.generated.mts',
    ),
    dispatchTableExcludedPath: path.join(
      sameHooksDir,
      '_shared',
      'dispatch-table.excluded.generated.mts',
    ),
    dispatchManifestPath: path.join(
      sameHooksDir,
      'dispatch-manifest.generated.json',
    ),
    hookValidatorsPath: path.join(
      sameHooksDir,
      '_shared',
      'validators.generated.mts',
    ),
  })

  // Early return when !onlyIfMissing && outputRoot === REPO_ROOT && VOWEN_HOOKS_DIR === CATALOG_VOWEN_HOOKS_DIR.
  writeTemplateDispatchTables()
  assert.equal(
    existsSync(
      path.join(sameHooksDir, '_shared', 'dispatch-table.generated.mts'),
    ),
    false,
  )

  // Distinct catalog dir, but template _shared directory does not exist in repoRoot -> no-op.
  const liveHooksDir = path.join(dir, '.claude', 'hooks', 'vowen')
  const catalogHooksDir = path.join(
    dir,
    'packages',
    'ai',
    'catalog',
    'hooks',
    'vowen',
  )
  seedEligibleHook(catalogHooksDir, 'tmpl', { events: 'Stop' })
  pathsMock.__setTestPaths({
    repoRoot: dir,
    hooksDir: liveHooksDir,
    catalogHooksDir,
    dispatchTablePath: path.join(
      liveHooksDir,
      '_shared',
      'dispatch-table.generated.mts',
    ),
    dispatchTableSnapshotPath: path.join(
      liveHooksDir,
      '_shared',
      'dispatch-table.snapshot.generated.mts',
    ),
    dispatchTableExcludedPath: path.join(
      liveHooksDir,
      '_shared',
      'dispatch-table.excluded.generated.mts',
    ),
    dispatchManifestPath: path.join(
      liveHooksDir,
      'dispatch-manifest.generated.json',
    ),
    hookValidatorsPath: path.join(
      liveHooksDir,
      '_shared',
      'validators.generated.mts',
    ),
  })
  writeTemplateDispatchTables()
  const catalogShared = path.join(catalogHooksDir, '_shared')
  assert.equal(existsSync(catalogShared), false)

  // Create template _shared dir in repoRoot -> writes all 3 variants + manifest.
  mkdirSync(catalogShared, { recursive: true })
  writeTemplateDispatchTables()
  assert.equal(
    existsSync(path.join(catalogShared, 'dispatch-table.generated.mts')),
    true,
  )
  assert.equal(
    existsSync(
      path.join(catalogShared, 'dispatch-table.snapshot.generated.mts'),
    ),
    true,
  )
  assert.equal(
    existsSync(
      path.join(catalogShared, 'dispatch-table.excluded.generated.mts'),
    ),
    true,
  )
  assert.equal(
    existsSync(path.join(catalogShared, 'dispatch-manifest.generated.json')),
    true,
  )

  // Explicit outputRoot creates destination dir and supports onlyIfMissing.
  const outRoot = path.join(dir, 'out-root')
  const outShared = path.join(
    outRoot,
    'packages',
    'ai',
    'catalog',
    'hooks',
    'vowen',
    '_shared',
  )
  mkdirSync(outShared, { recursive: true })
  const sentinelTable = path.join(outShared, 'dispatch-table.generated.mts')
  const sentinelManifest = path.join(
    outShared,
    'dispatch-manifest.generated.json',
  )
  writeFileSync(sentinelTable, '// keep-table\n')
  writeFileSync(sentinelManifest, '{"keep":true}\n')

  writeTemplateDispatchTables({ onlyIfMissing: true, outputRoot: outRoot })
  assert.equal(readFileSync(sentinelTable, 'utf8'), '// keep-table\n')
  assert.equal(readFileSync(sentinelManifest, 'utf8'), '{"keep":true}\n')
  assert.equal(
    existsSync(path.join(outShared, 'dispatch-table.snapshot.generated.mts')),
    true,
  )
  assert.equal(
    existsSync(path.join(outShared, 'dispatch-table.excluded.generated.mts')),
    true,
  )

  // Fresh outputRoot without pre-existing _shared dir creates it and writes all files.
  const freshOut = path.join(dir, 'fresh-out')
  writeTemplateDispatchTables({ outputRoot: freshOut })
  assert.equal(
    existsSync(
      path.join(
        freshOut,
        'packages',
        'ai',
        'catalog',
        'hooks',
        'vowen',
        '_shared',
        'dispatch-manifest.generated.json',
      ),
    ),
    true,
  )
})

test('main handles bundle-only, singular/plural generate, and all --check branches', async t => {
  resetHarnessRepo()
  const logs: string[] = []
  const errors: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    logs.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    errors.push(String(chunk))
    return true
  })
  const origArgv = [...process.argv]
  const origExitCode = process.exitCode
  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
  })

  // Bundle-only repo -> logs skip message and returns.
  process.argv = [process.execPath, SCRIPT_PATH]
  await main()
  assert.match(logs.join(''), /no vowen hook source \(bundle-only\)/u)

  // Seed 1 eligible hook + template catalog -> tests singular "1 bundle-safe hook".
  logs.length = 0
  seedEligibleHook(harnessHooksDir, 'one', {
    events: 'PreToolUse',
    matcher: ['Bash'],
  })
  seedEligibleHook(harnessCatalogHooksDir, 'one', {
    events: 'PreToolUse',
    matcher: ['Bash'],
  })
  mkdirSync(path.join(harnessCatalogHooksDir, '_shared'), { recursive: true })
  await main()
  assert.match(logs.join(''), /1 bundle-safe hook, 0 snapshot-excluded\./u)
  assert.equal(
    existsSync(path.join(harnessSharedDir, 'validators.generated.mts')),
    true,
  )

  // Seed 2nd eligible hook (@dispatch-snapshot-exclude) -> tests plural "2 bundle-safe hooks".
  logs.length = 0
  seedEligibleHook(harnessHooksDir, 'two', {
    events: 'Stop',
    snapshotExcluded: true,
  })
  await main()
  assert.match(logs.join(''), /2 bundle-safe hooks, 1 snapshot-excluded\./u)

  // --check when current -> exitCode remains 0 and logs current message.
  logs.length = 0
  process.argv = [process.execPath, SCRIPT_PATH, '--check']
  process.exitCode = 0
  await main()
  assert.equal(process.exitCode, 0)
  assert.match(logs.join(''), /dispatch tables \+ manifest are current\./u)

  // --check when a table is stale -> exitCode 2.
  errors.length = 0
  process.exitCode = 0
  const fullTablePath = path.join(
    harnessSharedDir,
    'dispatch-table.generated.mts',
  )
  const savedFullTable = readFileSync(fullTablePath, 'utf8')
  writeFileSync(fullTablePath, '// stale\n')
  await main()
  assert.equal(process.exitCode, 2)
  assert.match(errors.join(''), /dispatch-table\.generated\.mts is stale/u)

  // --check when a table is missing -> readFileSync catch -> exitCode 2.
  errors.length = 0
  process.exitCode = 0
  rmSync(fullTablePath)
  await main()
  assert.equal(process.exitCode, 2)
  assert.match(errors.join(''), /dispatch-table\.generated\.mts is stale/u)
  writeFileSync(fullTablePath, savedFullTable)

  // --check when manifest is stale -> exitCode 2.
  errors.length = 0
  process.exitCode = 0
  const manifestPath = path.join(
    harnessHooksDir,
    'dispatch-manifest.generated.json',
  )
  const savedManifest = readFileSync(manifestPath, 'utf8')
  writeFileSync(manifestPath, '{}\n')
  await main()
  assert.equal(process.exitCode, 2)
  assert.match(errors.join(''), /dispatch-manifest\.generated\.json is stale/u)

  // --check when manifest is missing -> readFileSync catch -> exitCode 2.
  errors.length = 0
  process.exitCode = 0
  rmSync(manifestPath)
  await main()
  assert.equal(process.exitCode, 2)
  assert.match(errors.join(''), /dispatch-manifest\.generated\.json is stale/u)
  writeFileSync(manifestPath, savedManifest)
})

test('CLI child process executes entrypoint against isolated temp repo via registerHooks', t => {
  const repoRoot = makeTempDir(t)
  const hooksDir = path.join(repoRoot, '.claude', 'hooks', 'vowen')
  const sharedDir = path.join(hooksDir, '_shared')
  const catalogHooksDir = path.join(
    repoRoot,
    'packages',
    'ai',
    'catalog',
    'hooks',
    'vowen',
  )
  mkdirSync(sharedDir, { recursive: true })
  seedEligibleHook(hooksDir, 'cli-hook', {
    events: 'PreToolUse',
    matcher: ['Bash'],
  })
  seedEligibleHook(catalogHooksDir, 'cli-hook', {
    events: 'PreToolUse',
    matcher: ['Bash'],
  })

  const childPathsMock = path.join(repoRoot, 'child-paths.mjs')
  const preloadPath = path.join(repoRoot, 'preload.mjs')
  const manifestPath = path.join(hooksDir, 'dispatch-manifest.generated.json')
  writeFileSync(
    childPathsMock,
    `export * from ${JSON.stringify(REAL_PATHS_URL)}
export const REPO_ROOT = ${JSON.stringify(repoRoot)}
export const VOWEN_HOOKS_DIR = ${JSON.stringify(hooksDir)}
export const CATALOG_VOWEN_HOOKS_DIR = ${JSON.stringify(catalogHooksDir)}
export const DISPATCH_TABLE_PATH = ${JSON.stringify(path.join(sharedDir, 'dispatch-table.generated.mts'))}
export const DISPATCH_TABLE_SNAPSHOT_PATH = ${JSON.stringify(path.join(sharedDir, 'dispatch-table.snapshot.generated.mts'))}
export const DISPATCH_TABLE_EXCLUDED_PATH = ${JSON.stringify(path.join(sharedDir, 'dispatch-table.excluded.generated.mts'))}
export const DISPATCH_MANIFEST_PATH = ${JSON.stringify(manifestPath)}
export const HOOK_VALIDATORS_PATH = ${JSON.stringify(path.join(sharedDir, 'validators.generated.mts'))}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      (ctx.parentURL === ${JSON.stringify(SCRIPT_URL)} ||
        ctx.parentURL === ${JSON.stringify(VALIDATORS_SCRIPT_URL)}) &&
      specifier === '../paths.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childPathsMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const outRoot = path.join(repoRoot, 'out')
  const genRes = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--output', outRoot],
    { encoding: 'utf8' },
  )
  assert.equal(genRes.status, 0, genRes.stderr)
  assert.match(genRes.stdout, /1 bundle-safe hook, 0 snapshot-excluded\./u)
  assert.equal(
    existsSync(
      path.join(
        outRoot,
        'packages',
        'ai',
        'catalog',
        'hooks',
        'vowen',
        '_shared',
        'dispatch-table.generated.mts',
      ),
    ),
    true,
  )

  const checkOk = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(checkOk.status, 0, checkOk.stderr)
  assert.match(checkOk.stdout, /dispatch tables \+ manifest are current\./u)

  rmSync(manifestPath)
  const checkMissing = spawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(checkMissing.status, 2)
  assert.match(
    checkMissing.stderr,
    /dispatch-manifest\.generated\.json is stale/u,
  )
})
