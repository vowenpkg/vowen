import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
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
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  SoakBypass,
  Tool,
} from '../../../../.vowen/scripts/external-tools/update.mts'

interface OutputState {
  errors: string[]
  scriptArgs: string[]
  stdoutChunks: string[]
}

interface PathsState {
  pnpmWorkspaceYaml: string
  repoRoot: string
}

const OUTPUT_SYMBOL = Symbol.for('vowen.test.externalToolsPrune.output')
const PATHS_SYMBOL = Symbol.for('vowen.test.externalToolsPrune.paths')
const globals = globalThis as Record<symbol, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-external-tools-prune-root-'),
)
const defaultWorkspaceYaml = path.join(tempRepoRoot, 'pnpm-workspace.yaml')
writeFileSync(defaultWorkspaceYaml, 'minimumReleaseAge: 10080\n', 'utf8')

const pathsState: PathsState = {
  pnpmWorkspaceYaml: defaultWorkspaceYaml,
  repoRoot: tempRepoRoot,
}
globals[PATHS_SYMBOL] = pathsState

const outputState: OutputState = {
  errors: [],
  scriptArgs: [],
  stdoutChunks: [],
}
globals[OUTPUT_SYMBOL] = outputState

const SOAK_RULES_URL = pathToFileURL(
  path.resolve('.vowen/scripts/soak/rules.mts'),
).href

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.externalToolsPrune.output')
export function getScriptArgs() {
  return [...globalThis[sym].scriptArgs]
}
export function getScriptLogger() {
  return {
    info(m) { globalThis[sym].stdoutChunks.push(String(m) + '\\n') },
    log(m) { globalThis[sym].stdoutChunks.push(String(m) + '\\n') },
    warn(m) { globalThis[sym].errors.push(String(m)) },
    error(m) { globalThis[sym].errors.push(String(m)) },
    fail(m) { globalThis[sym].errors.push(String(m)) },
  }
}
export function writeScriptStdout(chunk) {
  globalThis[sym].stdoutChunks.push(String(chunk))
  return true
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.externalToolsPrune.paths')
export const REPO_ROOT = globalThis[sym].repoRoot
export const PNPM_WORKSPACE_YAML = globalThis[sym].pnpmWorkspaceYaml
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../soak-rules.mts' &&
      context.parentURL?.includes('/.vowen/scripts/')
    ) {
      return { shortCircuit: true, url: SOAK_RULES_URL }
    }
    if (
      context.parentURL?.endsWith('/.vowen/scripts/external-tools/prune.mts') &&
      specifier === '../process/script-output.mts'
    ) {
      return { shortCircuit: true, url: scriptOutputMockUrl }
    }
    if (
      (context.parentURL?.endsWith(
        '/.vowen/scripts/external-tools/_shared.mts',
      ) ||
        context.parentURL?.endsWith(
          '/.vowen/scripts/external-tools/prune.mts',
        )) &&
      specifier === '../paths.mts'
    ) {
      return { shortCircuit: true, url: pathsMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[OUTPUT_SYMBOL]
  delete globals[PATHS_SYMBOL]
})

const {
  isSoakBypassStale,
  isSoakBypassVersionMismatched,
  main,
  parseArgs,
  planManifestPrune,
} = await import('../../../../.vowen/scripts/external-tools/prune.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/external-tools/prune.mts',
    import.meta.url,
  ),
)

function resetOutput(scriptArgs: string[] = []): void {
  outputState.errors = []
  outputState.stdoutChunks = []
  outputState.scriptArgs = scriptArgs
}

function stdoutText(): string {
  return outputState.stdoutChunks.join('')
}

function cleanTempRepoManifests(): void {
  rmSync(path.join(tempRepoRoot, '.config'), { recursive: true, force: true })
  rmSync(path.join(tempRepoRoot, '.vowen'), { recursive: true, force: true })
}

test('parseArgs parses defaults, --target, --apply, and rejects invalid arguments', () => {
  resetOutput(['--target', 'custom.json', '--apply'])
  assert.deepEqual(parseArgs(), {
    apply: true,
    target: 'custom.json',
  })

  assert.deepEqual(parseArgs([]), {
    apply: false,
    target: undefined,
  })
  assert.deepEqual(parseArgs(['--target', 'manifest.json']), {
    apply: false,
    target: 'manifest.json',
  })
  assert.deepEqual(parseArgs(['--apply']), {
    apply: true,
    target: undefined,
  })

  assert.throws(() => parseArgs(['--target']), /--target requires a value/)
  assert.throws(() => parseArgs(['--bogus']), /Unknown argument: --bogus/)
})

test('isSoakBypassStale checks live soak window first and falls back to removable', t => {
  const now = Date.parse('2026-11-29T12:00:00Z')
  const soakMinutes = 60

  // Parseable published date: stale at exact boundary and past boundary, fresh before boundary
  assert.equal(
    isSoakBypassStale(
      {
        version: '1.0.0',
        published: '2026-11-29T11:00:00Z',
        removable: '2099-01-01',
      },
      soakMinutes,
      now,
    ),
    true,
  )
  assert.equal(
    isSoakBypassStale(
      {
        version: '1.0.0',
        published: '2026-11-29T11:30:00Z',
        removable: '2020-01-01',
      },
      soakMinutes,
      now,
    ),
    false,
  )

  // Unparseable published date falls back to removable
  assert.equal(
    isSoakBypassStale(
      {
        version: '1.0.0',
        published: 'not-a-date',
        removable: '2026-11-29T12:00:00Z',
      },
      soakMinutes,
      now,
    ),
    true,
  )
  assert.equal(
    isSoakBypassStale(
      {
        version: '1.0.0',
        published: '',
        removable: '2026-11-29T12:00:01Z',
      },
      soakMinutes,
      now,
    ),
    false,
  )

  // Both unparseable -> false
  assert.equal(
    isSoakBypassStale(
      {
        version: '1.0.0',
        published: 'invalid',
        removable: 'also-invalid',
      },
      soakMinutes,
      now,
    ),
    false,
  )

  // Default now parameter uses Date.now()
  t.mock.method(Date, 'now', () => now)
  assert.equal(
    isSoakBypassStale(
      {
        version: '1.0.0',
        published: '2026-11-29T10:00:00Z',
        removable: '2026-11-29',
      },
      soakMinutes,
    ),
    true,
  )
})

test('isSoakBypassVersionMismatched compares pinned string version against bypass version', () => {
  const bypass: SoakBypass = {
    version: '1.2.0',
    published: '2026-11-29T00:00:00Z',
    removable: '2026-12-06',
  }
  assert.equal(isSoakBypassVersionMismatched(bypass, '1.2.0'), false)
  assert.equal(isSoakBypassVersionMismatched(bypass, '1.3.0'), true)
  assert.equal(isSoakBypassVersionMismatched(bypass, undefined), false)
})

test('planManifestPrune classifies version-mismatch, soak-cleared, and keeps active entries', t => {
  const now = Date.parse('2026-11-29T12:00:00Z')
  t.mock.method(Date, 'now', () => now)

  const tools = {
    noBypass: {
      origin: 'npm',
      repository: 'npm:no-bypass',
      version: '1.0.0',
    },
    active: {
      origin: 'npm',
      repository: 'npm:active',
      version: '2.0.0',
      soakBypass: {
        version: '2.0.0',
        published: '2026-11-29T11:30:00Z',
        removable: '2026-12-06',
      },
    },
    mismatchedFresh: {
      origin: 'npm',
      repository: 'npm:mismatched',
      version: '3.1.0',
      soakBypass: {
        version: '3.0.0',
        published: '2026-11-29T11:55:00Z',
        removable: '2026-12-06',
      },
    },
    cleared: {
      origin: 'npm',
      repository: 'npm:cleared',
      version: '4.0.0',
      soakBypass: {
        version: '4.0.0',
        published: '2026-11-20T00:00:00Z',
        removable: '2026-11-27',
      },
    },
    nonStringVersionStale: {
      version: 123,
      soakBypass: {
        version: '1.0.0',
        published: '2026-11-20T00:00:00Z',
        removable: '2026-11-27',
      },
    },
  } as unknown as Readonly<Record<string, Tool>>

  // Call with default `now` to exercise default parameter
  const planned = planManifestPrune(tools, 60)
  assert.deepEqual(
    planned.map(item => ({ name: item.name, reason: item.reason })),
    [
      { name: 'mismatchedFresh', reason: 'version-mismatch' },
      { name: 'cleared', reason: 'soak-cleared' },
      { name: 'nonStringVersionStale', reason: 'soak-cleared' },
    ],
  )
  assert.deepEqual(planned[0]!.updated, {
    origin: 'npm',
    repository: 'npm:mismatched',
    version: '3.1.0',
  })
  assert.equal('soakBypass' in planned[0]!.updated, false)
})

test('main returns exit code 1 when no manifests exist', async () => {
  cleanTempRepoManifests()
  resetOutput([])
  const code = await main()
  assert.equal(code, 1)
  assert.deepEqual(outputState.errors, [
    'No external-tools.json manifests found.',
  ])
})

test('main handles unreadable manifests and manifests with nothing to prune', async t => {
  cleanTempRepoManifests()
  t.after(cleanTempRepoManifests)

  const configDir = path.join(tempRepoRoot, '.config')
  const repoConfigDir = path.join(configDir, 'repo')
  mkdirSync(repoConfigDir, { recursive: true })

  // Manifest with missing `tools` property (triggers `editable.content.tools ?? {}`)
  writeFileSync(path.join(configDir, 'external-tools.json'), '{}\n', 'utf8')
  // Invalid JSON manifest (skipped with error)
  writeFileSync(
    path.join(repoConfigDir, 'external-tools.json'),
    '{invalid',
    'utf8',
  )

  resetOutput()
  const code = await main([])
  assert.equal(code, 0)
  assert.equal(outputState.errors.length, 1)
  assert.match(outputState.errors[0]!, /Skipping unreadable/)
  assert.equal(stdoutText(), 'No obsolete soakBypass entries to prune.\n')
})

test('main dry-run prints planned prunes without modifying manifest files', async t => {
  cleanTempRepoManifests()
  t.after(cleanTempRepoManifests)

  const now = Date.parse('2026-11-29T12:00:00Z')
  t.mock.method(Date, 'now', () => now)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prune-dry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const manifestPath = path.join(dir, 'external-tools.json')
  const original = `${JSON.stringify(
    {
      tools: {
        alpha: {
          origin: 'npm',
          repository: 'npm:alpha',
          version: '2.0.0',
          soakBypass: {
            version: '1.9.0',
            published: '2026-11-29T11:50:00Z',
            removable: '2026-12-06',
          },
        },
        beta: {
          origin: 'npm',
          repository: 'npm:beta',
          version: '1.0.0',
          soakBypass: {
            version: '1.0.0',
            published: '2026-11-01T00:00:00Z',
            removable: '2026-11-08',
          },
        },
      },
    },
    null,
    2,
  )}\n`
  writeFileSync(manifestPath, original, 'utf8')

  resetOutput()
  const code = await main(['--target', manifestPath])
  assert.equal(code, 0)

  const out = stdoutText()
  assert.match(out, /\(would prune 2\)/)
  assert.match(
    out,
    /alpha: soakBypass version-mismatch — names 1\.9\.0, entry pins 2\.0\.0/,
  )
  assert.match(
    out,
    /beta: soakBypass soak-cleared — soak cleared \(removable 2026-11-08\)/,
  )
  assert.match(out, /Dry run\. Pass --apply to write\./)
  assert.equal(readFileSync(manifestPath, 'utf8'), original)
})

test('main --apply writes pruned manifests and reports read-only skipped mirrors', async t => {
  cleanTempRepoManifests()

  const now = Date.parse('2026-11-29T12:00:00Z')
  t.mock.method(Date, 'now', () => now)

  const repoConfigDir = path.join(tempRepoRoot, '.config', 'repo')
  const setupDir = path.join(tempRepoRoot, '.vowen', 'scripts', 'setup')
  mkdirSync(repoConfigDir, { recursive: true })
  mkdirSync(setupDir, { recursive: true })

  const writableManifest = path.join(repoConfigDir, 'external-tools.json')
  const readonlyManifest = path.join(setupDir, 'external-tools.json')

  writeFileSync(
    writableManifest,
    `${JSON.stringify(
      {
        tools: {
          ripgrep: {
            origin: 'gh-asset',
            repository: 'github:BurntSushi/ripgrep',
            version: '14.1.0',
            soakBypass: {
              version: '14.1.0',
              published: '2026-11-01T00:00:00Z',
              removable: '2026-11-08',
            },
          },
          activeTool: {
            origin: 'npm',
            repository: 'npm:active-tool',
            version: '1.0.0',
            soakBypass: {
              version: '1.0.0',
              published: '2026-11-29T11:50:00Z',
              removable: '2026-12-06',
            },
          },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  writeFileSync(
    readonlyManifest,
    `${JSON.stringify(
      {
        tools: {
          fd: {
            origin: 'gh-asset',
            repository: 'github:sharkdp/fd',
            version: '10.1.0',
            soakBypass: {
              version: '10.0.0',
              published: '2026-11-29T11:50:00Z',
              removable: '2026-12-06',
            },
          },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  chmodSync(readonlyManifest, 0o444)
  t.after(() => {
    chmodSync(readonlyManifest, 0o644)
    cleanTempRepoManifests()
  })

  const warnings: string[] = []
  t.mock.method(console, 'warn', (msg?: unknown) => {
    warnings.push(String(msg))
  })

  resetOutput()
  const code = await main(['--apply'])
  assert.equal(code, 0)

  const out = stdoutText()
  assert.match(out, /--- \.config\/repo\/external-tools\.json \(prune 1\)/)
  assert.match(out, /Wrote \.config\/repo\/external-tools\.json/)
  assert.match(
    out,
    /--- \.vowen\/scripts\/setup\/external-tools\.json \(prune 1\)/,
  )
  assert.doesNotMatch(out, /Dry run\. Pass --apply to write\./)

  const updated = JSON.parse(readFileSync(writableManifest, 'utf8')) as {
    tools: Record<string, Record<string, unknown>>
  }
  assert.equal('soakBypass' in updated.tools['ripgrep']!, false)
  assert.equal('soakBypass' in updated.tools['activeTool']!, true)

  assert.ok(warnings.length >= 2)
  assert.match(warnings[0]!, /\[external-tools prune\] --fix skipped \d+/)
  assert.ok(
    warnings
      .slice(1)
      .some(line => line.includes('.vowen/scripts/setup/external-tools.json')),
  )
})

test('prune CLI entrypoint serves --help, --describe, and executes --apply against a temp manifest', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-prune-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const workspaceYaml = path.join(dir, 'pnpm-workspace.yaml')
  writeFileSync(workspaceYaml, 'minimumReleaseAge: 10080\n', 'utf8')

  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../soak-rules.mts' && context.parentURL?.includes('/.vowen/scripts/')) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(SOAK_RULES_URL)},
      }
    }
    if ((context.parentURL?.endsWith('/.vowen/scripts/external-tools/_shared.mts') || context.parentURL?.endsWith('/.vowen/scripts/external-tools/prune.mts')) && specifier === '../paths.mts') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(
          `export const REPO_ROOT = ${JSON.stringify(dir)}\nexport const PNPM_WORKSPACE_YAML = ${JSON.stringify(workspaceYaml)}\n`,
        )}),
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )
  const preloadUrl = pathToFileURL(preload).href

  const helpRes = spawnSync(
    process.execPath,
    ['--import', preloadUrl, SCRIPT_PATH, '--help'],
    { encoding: 'utf8' },
  )
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/external-tools\/prune\.mts/,
  )

  const describeRes = spawnSync(
    process.execPath,
    ['--import', preloadUrl, SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(describeRes.stdout, /drop obsolete soakBypass blocks/)

  const target = path.join(dir, 'tools.json')
  writeFileSync(
    target,
    `${JSON.stringify(
      {
        tools: {
          jq: {
            origin: 'gh-asset',
            repository: 'github:jqlang/jq',
            version: '1.7.1',
            soakBypass: {
              version: '1.7.1',
              published: '2020-01-01T00:00:00Z',
              removable: '2020-01-08',
            },
          },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  const applyRes = spawnSync(
    process.execPath,
    ['--import', preloadUrl, SCRIPT_PATH, '--target', target, '--apply'],
    { encoding: 'utf8' },
  )
  assert.equal(applyRes.status, 0, applyRes.stderr)
  assert.match(applyRes.stdout, /Wrote /)

  const parsed = JSON.parse(readFileSync(target, 'utf8')) as {
    tools: Record<string, Record<string, unknown>>
  }
  assert.equal('soakBypass' in parsed.tools['jq']!, false)
})
