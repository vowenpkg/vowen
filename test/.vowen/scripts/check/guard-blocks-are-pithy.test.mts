import assert from 'node:assert/strict'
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
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface PithyMockState {
  debugs: Array<[string, string]>
  extraTrackedFiles: string[]
  fails: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.guardBlocksArePithy')
const globals = globalThis as Record<PropertyKey, unknown>

const defaultTempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-guard-pithy-root-'),
)

const state: PithyMockState = {
  debugs: [],
  extraTrackedFiles: [],
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: defaultTempRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/guard-blocks-are-pithy.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:pithy-paths' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:pithy-utils' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:pithy-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:pithy-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:pithy-run-main' }
      }
      if (specifier === '../fs/tracked-globs.mts') {
        return { shortCircuit: true, url: 'mock:pithy-tracked-globs' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:pithy-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.guardBlocksArePithy')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:pithy-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.guardBlocksArePithy')]
          export function getDefaultLogger() {
            return {
              error: msg => s.fails.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
              step: msg => s.logs.push(String(msg)),
              substep: msg => s.fails.push('  ' + String(msg)),
              warn: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:pithy-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.guardBlocksArePithy')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:pithy-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.guardBlocksArePithy')].isMain
          }
        `,
      }
    }
    if (url === 'mock:pithy-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.guardBlocksArePithy')]
          export function isJsonRequested(argv) {
            return Array.isArray(argv) && argv.includes('--json')
          }
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:pithy-tracked-globs') {
      const realTrackedGlobsUrl = pathToFileURL(
        path.resolve(
          import.meta.dirname,
          '../../../../.vowen/scripts/fs/tracked-globs.mts',
        ),
      ).href
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { collectTrackedFiles as realCollect } from ${JSON.stringify(realTrackedGlobsUrl)}
          const s = globalThis[Symbol.for('vowen.test.guardBlocksArePithy')]
          export async function collectTrackedFiles(patterns, opts) {
            const files = await realCollect(patterns, opts)
            return s.extraTrackedFiles.length > 0
              ? [...files, ...s.extraTrackedFiles]
              : files
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  fixUppercaseLabels,
  formatFailure,
  hookNameOf,
  hookSourceFiles,
  main,
  scanHookFile,
  scanRepo,
  uppercaseLabelFiles,
} = await import('../../../../.vowen/scripts/check/guard-blocks-are-pithy.mts')

after(() => {
  hook.deregister()
  rmSync(defaultTempRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

afterEach(() => {
  state.debugs.length = 0
  state.extraTrackedFiles.length = 0
  state.fails.length = 0
  state.logs.length = 0
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-guard-pithy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): string {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

async function withArgv<T>(argv: string[], fn: () => Promise<T>): Promise<T> {
  const previous = process.argv
  process.argv = ['node', 'guard-blocks-are-pithy.mts', ...argv]
  try {
    return await fn()
  } finally {
    process.argv = previous
  }
}

const CLEAN_HOOK = (hookName: string) =>
  [
    'export function block() {',
    `  return ['${hookName}: blocked - reason', 'fix: do the thing'].join('\\n')`,
    '}',
  ].join('\n')

const BAD_HOOK = (hookName: string) =>
  [
    'export function block() {',
    `  return ['${hookName}: blocked \u2014 reason', '', 'fix: do the thing'].join('\\n')`,
    '}',
  ].join('\n')

describe('guard-blocks-are-pithy', () => {
  it('hookNameOf extracts directory name and handles short paths', () => {
    assert.equal(
      hookNameOf('packages/ai/catalog/hooks/vowen/my-hook/index.mts'),
      'my-hook',
    )
    assert.equal(
      hookNameOf('.claude\\hooks\\repo\\repo-hook\\index.mts'),
      'repo-hook',
    )
    assert.equal(hookNameOf('index.mts'), '')
  })

  it('hookSourceFiles selects template + repo hooks when template dir exists, or live tree otherwise', async t => {
    const templateRoot = makeTempDir(t)
    writeRepoFile(
      templateRoot,
      'packages/ai/catalog/hooks/vowen/alpha/index.mts',
      CLEAN_HOOK('alpha'),
    )
    writeRepoFile(
      templateRoot,
      '.claude/hooks/vowen/mirror-alpha/index.mts',
      CLEAN_HOOK('mirror-alpha'),
    )
    writeRepoFile(
      templateRoot,
      '.claude/hooks/repo/beta/index.mts',
      CLEAN_HOOK('beta'),
    )
    assert.deepEqual(await hookSourceFiles(templateRoot), [
      '.claude/hooks/repo/beta/index.mts',
      'packages/ai/catalog/hooks/vowen/alpha/index.mts',
    ])

    const memberRoot = makeTempDir(t)
    writeRepoFile(
      memberRoot,
      '.claude/hooks/vowen/gamma/index.mts',
      CLEAN_HOOK('gamma'),
    )
    writeRepoFile(
      memberRoot,
      '.claude/hooks/repo/delta/index.mts',
      CLEAN_HOOK('delta'),
    )
    assert.deepEqual(await hookSourceFiles(memberRoot), [
      '.claude/hooks/repo/delta/index.mts',
      '.claude/hooks/vowen/gamma/index.mts',
    ])
  })

  it('scanHookFile and scanRepo handle missing files, clean hooks, and findings', async t => {
    const root = makeTempDir(t)
    assert.deepEqual(scanHookFile(root, 'missing/index.mts'), [])

    writeRepoFile(
      root,
      'packages/ai/catalog/hooks/vowen/clean-one/index.mts',
      CLEAN_HOOK('clean-one'),
    )
    writeRepoFile(
      root,
      'packages/ai/catalog/hooks/vowen/bad-one/index.mts',
      BAD_HOOK('bad-one'),
    )

    const scan = await scanRepo(root)
    assert.equal(scan.filesScanned, 2)
    assert.ok(scan.findings.length >= 2)
    assert.equal(
      scan.findings[0]?.file,
      'packages/ai/catalog/hooks/vowen/bad-one/index.mts',
    )

    const formatted = formatFailure(scan)
    assert.match(
      formatted,
      /hook block message\(s\) break the quiet-guards contract\./,
    )
    assert.match(
      formatted,
      /packages\/ai\/catalog\/hooks\/vowen\/bad-one\/index\.mts/,
    )
    assert.match(formatted, /Fix: rewrite the block named above/)
  })

  it('uppercaseLabelFiles and fixUppercaseLabels detect, skip unreadable files, and lower labels', async t => {
    const templateRoot = makeTempDir(t)
    writeRepoFile(
      templateRoot,
      'packages/ai/catalog/hooks/vowen/upper/helper.mts',
      [
        "const lines = ['upper: bad - reason', 'Saw: bad', 'Where: here', 'Fix: run it']",
      ].join('\n'),
    )
    writeRepoFile(
      templateRoot,
      'packages/ai/catalog/hooks/vowen/lower/index.mts',
      CLEAN_HOOK('lower'),
    )
    state.extraTrackedFiles.push(
      'packages/ai/catalog/hooks/vowen/missing/index.mts',
    )

    const flagged = await uppercaseLabelFiles(templateRoot)
    state.extraTrackedFiles.length = 0
    assert.deepEqual(flagged, [
      'packages/ai/catalog/hooks/vowen/upper/helper.mts',
    ])

    const changed = await fixUppercaseLabels(templateRoot)
    assert.deepEqual(changed, [
      'packages/ai/catalog/hooks/vowen/upper/helper.mts',
    ])
    const updated = readFileSync(
      path.join(
        templateRoot,
        'packages/ai/catalog/hooks/vowen/upper/helper.mts',
      ),
      'utf8',
    )
    assert.ok(updated.includes('saw: bad'))
    assert.ok(updated.includes('where: here'))
    assert.ok(updated.includes('fix: run it'))
    assert.deepEqual(await uppercaseLabelFiles(templateRoot), [])

    const memberRoot = makeTempDir(t)
    writeRepoFile(
      memberRoot,
      '.claude/hooks/vowen/member-upper/index.mts',
      "const msg = ['Fix: member']\n",
    )
    assert.deepEqual(await uppercaseLabelFiles(memberRoot), [
      '.claude/hooks/vowen/member-upper/index.mts',
    ])
  })

  it('main handles entrypoint registration, --fix, uppercase failure, --json, prose failure, and clean pass', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'native')

    // 1. Clean pass via captured runMain callback (logs debugNs when not --quiet)
    const cleanRoot = makeTempDir(t)
    writeRepoFile(
      cleanRoot,
      'packages/ai/catalog/hooks/vowen/clean-hook/index.mts',
      CLEAN_HOOK('clean-hook'),
    )
    state.setRepoRoot?.(cleanRoot)
    assert.equal(
      await withArgv(
        [],
        async () => (await state.runMainCalls[0]!.fn()) as number,
      ),
      0,
    )
    assert.deepEqual(state.debugs, [
      ['vowen:check', 'Guard blocks are pithy in 1 hook source file(s).'],
    ])

    // 2. Clean pass with --quiet suppresses debugNs
    state.debugs.length = 0
    assert.equal(await withArgv(['--quiet'], () => main()), 0)
    assert.deepEqual(state.debugs, [])

    // 3. Clean --json returns 0 and emits scan JSON
    assert.equal(await withArgv(['--json'], () => main()), 0)
    assert.equal(state.logs.length, 1)
    assert.deepEqual(JSON.parse(state.logs[0]!), {
      filesScanned: 1,
      findings: [],
    })

    // 4. Findings with --json returns 1
    const badRoot = makeTempDir(t)
    writeRepoFile(
      badRoot,
      'packages/ai/catalog/hooks/vowen/bad-hook/index.mts',
      BAD_HOOK('bad-hook'),
    )
    state.setRepoRoot?.(badRoot)
    state.logs.length = 0
    assert.equal(await withArgv(['--json'], () => main()), 1)
    const badJson = JSON.parse(state.logs[0]!) as {
      filesScanned: number
      findings: unknown[]
    }
    assert.equal(badJson.filesScanned, 1)
    assert.ok(badJson.findings.length > 0)

    // 5. Findings without --json logs formatted failure and returns 1
    assert.equal(await withArgv([], () => main()), 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /break the quiet-guards contract\./)

    // 6. Uppercase labels without --fix fails with remediation message
    const upperRoot = makeTempDir(t)
    writeRepoFile(
      upperRoot,
      'packages/ai/catalog/hooks/vowen/upper-hook/index.mts',
      [
        'export function block() {',
        "  return ['upper-hook: blocked - why', 'Fix: run cmd'].join('\\n')",
        '}',
      ].join('\n'),
    )
    state.setRepoRoot?.(upperRoot)
    state.fails.length = 0
    assert.equal(await withArgv([], () => main()), 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /carry uppercase block labels/)
    assert.match(state.fails[1]!, /--fix/)

    // 7. --fix lowers uppercase labels, logs changed files, and returns 0
    state.logs.length = 0
    assert.equal(await withArgv(['--fix'], () => main()), 0)
    assert.deepEqual(state.logs, [
      'fix: lowered block labels in packages/ai/catalog/hooks/vowen/upper-hook/index.mts',
    ])
    assert.equal(await withArgv(['--quiet'], () => main()), 0)
  })
})
