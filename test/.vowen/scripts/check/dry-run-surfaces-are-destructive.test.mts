import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/dry-run-surfaces-are-destructive.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const PATHS_URL = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-dry-run-suite-'))

interface LogEntry {
  level: 'fail' | 'log'
  message: string
}

interface MockState {
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.dryRunSurfacesMocks')
const mockState: MockState = {
  logs: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?dry-run-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dryRunSurfacesMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dryRunSurfacesMocks')]
          const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.dryRunSurfacesMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const {
  auditDryRunSurfaces,
  entitlementsPath,
  fileHandlesDryRun,
  listSourceFiles,
  loadEntitlements,
  main,
} =
  await import('../../../../.vowen/scripts/check/dry-run-surfaces-are-destructive.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

function writeEntitlements(repoRoot: string, payload: unknown): string {
  const filePath = path.join(
    repoRoot,
    '.vowen/scripts/check/dry-run-entitled-surfaces.json',
  )
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(payload), 'utf8')
  return filePath
}

describe('dry-run-surfaces-are-destructive', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
    mockState.logs.length = 0
  })

  it('resolves entitlementsPath and validates loadEntitlements payloads', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dry-run-ent-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const expected = path.join(
      dir,
      '.vowen/scripts/check/dry-run-entitled-surfaces.json',
    )
    assert.equal(entitlementsPath(dir), expected)
    assert.throws(() => loadEntitlements(dir))

    writeEntitlements(dir, { surfaces: [] })
    assert.equal(entitlementsPath(dir), expected)
    assert.throws(() => loadEntitlements(dir), /dry-run entitlements are empty/)

    writeFileSync(expected, 'null', 'utf8')
    assert.throws(() => loadEntitlements(dir), /dry-run entitlements are empty/)

    writeFileSync(expected, JSON.stringify({ surfaces: 'bad' }), 'utf8')
    assert.throws(() => loadEntitlements(dir), /dry-run entitlements are empty/)

    writeEntitlements(dir, {
      surfaces: ['.vowen/scripts/clean.mts'],
    })
    assert.deepEqual(loadEntitlements(dir), {
      surfaces: ['.vowen/scripts/clean.mts'],
    })
  })

  it('lists source files recursively while ignoring missing dirs, non-script files, and broken symlinks', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dry-run-list-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    assert.deepEqual(listSourceFiles(path.join(dir, 'missing'), dir), [])

    const scriptsDir = path.join(dir, '.vowen', 'scripts')
    const nestedDir = path.join(scriptsDir, 'nested')
    mkdirSync(nestedDir, { recursive: true })
    writeFileSync(path.join(scriptsDir, 'b.mts'), 'export {}\n', 'utf8')
    writeFileSync(
      path.join(scriptsDir, 'a.cjs'),
      'module.exports = {}\n',
      'utf8',
    )
    writeFileSync(path.join(scriptsDir, 'notes.md'), '# ignore\n', 'utf8')
    writeFileSync(path.join(nestedDir, 'c.ts'), 'export {}\n', 'utf8')
    symlinkSync(
      path.join(dir, 'does-not-exist'),
      path.join(scriptsDir, 'broken.mts'),
    )

    assert.deepEqual(listSourceFiles(scriptsDir, dir), [
      path.join('.vowen', 'scripts', 'a.cjs'),
      path.join('.vowen', 'scripts', 'b.mts'),
      path.join('.vowen', 'scripts', 'nested', 'c.ts'),
    ])
  })

  it('checks fileHandlesDryRun and audits dry-run entitlements', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dry-run-audit-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const dryRunFile = path.join(dir, 'yes.mts')
    const plainFile = path.join(dir, 'no.mts')
    writeFileSync(dryRunFile, "const flag = '--dry-run'\n", 'utf8')
    writeFileSync(plainFile, 'const ok = true\n', 'utf8')
    assert.equal(fileHandlesDryRun(dryRunFile), true)
    assert.equal(fileHandlesDryRun(plainFile), false)
    assert.equal(fileHandlesDryRun(path.join(dir, 'absent.mts')), false)

    const entitledRel = '.vowen/scripts/clean.mts'
    const lostFlagRel = '.vowen/scripts/lost.mts'
    const rogueRel = '.vowen/scripts/rogue.mts'
    const goneRel = '.vowen/scripts/gone.mts'
    const cleanRel = '.vowen/scripts/helper.mts'

    writeEntitlements(dir, {
      surfaces: [entitledRel, lostFlagRel, goneRel],
    })

    for (const [rel, content] of [
      [entitledRel, "if (args.includes('--dry-run')) {}\n"],
      [lostFlagRel, 'export function run() {}\n'],
      [rogueRel, "if (args.includes('--dry-run')) {}\n"],
      [cleanRel, 'export const x = 1\n'],
    ] as const) {
      const abs = path.join(dir, rel)
      mkdirSync(path.dirname(abs), { recursive: true })
      writeFileSync(abs, content, 'utf8')
    }

    for (const rel of [entitledRel, lostFlagRel]) {
      const tpl = path.join(dir, 'template/base/universal', rel)
      mkdirSync(path.dirname(tpl), { recursive: true })
      writeFileSync(tpl, '// template mirror\n', 'utf8')
    }

    const findings = auditDryRunSurfaces(dir)
    assert.equal(findings.length, 3)
    assert.match(
      findings[0]!,
      /lost\.mts: entitled to --dry-run but the flag is gone/,
    )
    assert.match(
      findings[1]!,
      /rogue\.mts: handles --dry-run but is not entitled/,
    )
    assert.match(findings[2]!, /gone\.mts: entitled but the file is gone/)
  })

  it('runs main() and entrypoint guard for both passing and failing trees', async () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    const entitledRel = '.vowen/scripts/clean.mts'
    writeEntitlements(tmpRoot, { surfaces: [entitledRel] })
    const livePath = path.join(tmpRoot, entitledRel)
    const tplPath = path.join(tmpRoot, 'template/base/universal', entitledRel)
    mkdirSync(path.dirname(livePath), { recursive: true })
    mkdirSync(path.dirname(tplPath), { recursive: true })
    writeFileSync(livePath, "const x = '--dry-run'\n", 'utf8')
    writeFileSync(tplPath, "const x = '--dry-run'\n", 'utf8')

    process.exitCode = 0
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message: 'dry-run surfaces: current — entitlements match the tree.',
      },
    ])

    mockState.logs.length = 0
    writeFileSync(livePath, 'const x = 1\n', 'utf8')
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'fail')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /dry-run-surfaces: \.vowen\/scripts\/clean\.mts: entitled to --dry-run/,
    )
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /dry-run-surfaces-are-destructive\.mts/)
  })
})
