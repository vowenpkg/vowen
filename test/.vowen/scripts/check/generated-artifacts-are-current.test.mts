import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { GeneratedArtifact } from '../../../../.vowen/scripts/check/_shared/generated-artifacts.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SpawnResult {
  code: number | null
}

interface GenArtifactsMockState {
  args: string[]
  artifacts: readonly GeneratedArtifact[]
  artifactsForTierCalls: boolean[]
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  groupDepth: number
  isMain: boolean
  logs: string[]
  readFileSyncOverride:
    | ((
        filePath: string,
        encoding: BufferEncoding,
        realRead: typeof readFileSync,
      ) => string)
    | undefined
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawnOverride:
    | ((
        command: string,
        args: readonly string[],
        options: unknown,
      ) => Promise<SpawnResult>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.generatedArtifactsAreCurrent')
const state: GenArtifactsMockState = {
  args: [],
  artifacts: [],
  artifactsForTierCalls: [],
  debugCalls: [],
  errors: [],
  fails: [],
  groupDepth: 0,
  isMain: true,
  logs: [],
  readFileSyncOverride: undefined,
  repoRoot: '',
  runMainCalls: [],
  spawnOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/generated-artifacts-are-current.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:gen-fs' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:gen-paths' }
      }
      if (specifier === './_shared/generated-artifacts.mts') {
        return { shortCircuit: true, url: 'mock:gen-registry' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:gen-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gen-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:gen-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gen-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gen-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:gen-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const s = globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')]
          export const existsSync = realFs.existsSync
          export const writeFileSync = realFs.writeFileSync
          export function readFileSync(filePath, encoding) {
            if (s.readFileSyncOverride) {
              return s.readFileSyncOverride(filePath, encoding, realFs.readFileSync)
            }
            return realFs.readFileSync(filePath, encoding)
          }
        `,
      }
    }
    if (url === 'mock:gen-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const s = globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
          export function resolveSyncScaffoldingManifestDir(repoRoot) {
            return path.join(repoRoot, 'scripts', 'repo', 'commit-sync', 'manifest')
          }
        `,
      }
    }
    if (url === 'mock:gen-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')]
          export function artifactsForTier(isVowen) {
            s.artifactsForTierCalls.push(isVowen)
            return s.artifacts
          }
        `,
      }
    }
    if (url === 'mock:gen-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { spawn as realSpawn } from '${CHILD_PROCESS_URL}'
          const s = globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')]
          export function spawn(command, args, options) {
            if (s.spawnOverride) {
              return s.spawnOverride(command, args, options)
            }
            return realSpawn(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:gen-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')]
          export function getScriptArgs() { return s.args }
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
              info: () => {},
              log: msg => s.logs.push(msg),
              warn: msg => s.logs.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:gen-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:gen-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')].isMain
          }
        `,
      }
    }
    if (url === 'mock:gen-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.generatedArtifactsAreCurrent')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  inspectArtifact,
  inspectArtifacts,
  isVowenCheckout,
  main,
  restoreOutputs,
  selfTestFailure,
  snapshotOutputs,
  staleOutputs,
  staleReport,
} =
  await import('../../../../.vowen/scripts/check/generated-artifacts-are-current.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-gen-artifacts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeArtifact(
  overrides: Partial<GeneratedArtifact> = {},
): GeneratedArtifact {
  return {
    consequence: 'downstream readers observe stale bytes',
    id: 'demo-artifact',
    outputs: ['out/generated.txt'],
    script: 'scripts/gen.mjs',
    tier: 'vowen',
    ...overrides,
  }
}

describe('generated-artifacts-are-current', () => {
  afterEach(() => {
    state.args = []
    state.artifacts = []
    state.artifactsForTierCalls = []
    state.debugCalls = []
    state.errors = []
    state.fails = []
    state.groupDepth = 0
    state.logs = []
    state.readFileSyncOverride = undefined
    state.spawnOverride = undefined
  })

  it('detects vowen checkout by presence of commit-sync bundle.json', t => {
    const root = makeTempDir(t)
    assert.equal(isVowenCheckout(root), false)

    writeFile(
      path.join(root, 'scripts/repo/commit-sync/manifest/bundle.json'),
      '{}',
    )
    assert.equal(isVowenCheckout(root), true)
  })

  it('snapshots, detects stale changes, and restores locked outputs', t => {
    const root = makeTempDir(t)
    const existingPath = path.join(root, 'out/existing.txt')
    writeFile(existingPath, 'original\n')
    chmodSync(existingPath, 0o444)
    t.after(() => {
      if (existsSync(existingPath)) {
        chmodSync(existingPath, 0o644)
      }
    })

    const artifact = makeArtifact({
      outputs: ['out/existing.txt', 'out/missing.txt'],
    })
    const snap = snapshotOutputs(root, artifact)
    assert.equal(snap.get('out/existing.txt'), 'original\n')
    assert.equal(snap.get('out/missing.txt'), undefined)
    assert.deepEqual(staleOutputs(root, snap), [])

    chmodSync(existingPath, 0o644)
    writeFileSync(existingPath, 'mutated\n', 'utf8')
    chmodSync(existingPath, 0o444)
    writeFile(path.join(root, 'out/missing.txt'), 'created\n')

    assert.deepEqual(staleOutputs(root, snap), [
      'out/existing.txt',
      'out/missing.txt',
    ])

    restoreOutputs(root, snap)
    assert.equal(readFileSync(existingPath, 'utf8'), 'original\n')
    assert.equal(statSync(existingPath).mode & 0o777, 0o444)
    assert.equal(
      readFileSync(path.join(root, 'out/missing.txt'), 'utf8'),
      'created\n',
    )

    rmSync(path.join(root, 'out/existing.txt'), { force: true })
    assert.deepEqual(staleOutputs(root, snap), [
      'out/existing.txt',
      'out/missing.txt',
    ])
  })

  it('formats staleReport with What/Where/Saw/Why/Fix sections', () => {
    const artifact = makeArtifact({
      consequence: 'manifests go out of date',
      id: 'manifest-json',
      script: 'scripts/emit.mjs',
    })
    const report = staleReport(artifact, ['a.json', 'b.json'])
    assert.equal(
      report,
      [
        'What: the committed "manifest-json" artifact is STALE.',
        'Where: a.json, b.json',
        'Saw: the committed bytes differ from what scripts/emit.mjs renders now.',
        'Why: manifests go out of date.',
        'Fix: node scripts/emit.mjs',
      ].join('\n'),
    )
  })

  it('inspectArtifact handles missing generator, non-zero exit, null exit code, current, stale compare, and regenerate', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot!(root)

    // 1. Missing script
    const missingRes = await inspectArtifact(
      makeArtifact({ id: 'missing-gen', script: 'scripts/nope.mjs' }),
      'compare',
    )
    assert.equal(missingRes.isStale, false)
    assert.match(missingRes.failure!, /generator for "missing-gen" is missing/)

    // 2. Failing generator (real child process throws non-zero) restores prior output
    writeFile(path.join(root, 'out/generated.txt'), 'committed\n')
    writeFile(
      path.join(root, 'scripts/fail-gen.mjs'),
      `import { writeFileSync } from 'node:fs'\nwriteFileSync('out/generated.txt', 'dirty\\n')\nprocess.exit(1)\n`,
    )
    const failRes = await inspectArtifact(
      makeArtifact({ id: 'fail-gen', script: 'scripts/fail-gen.mjs' }),
      'compare',
    )
    assert.equal(failRes.isStale, false)
    assert.match(failRes.failure!, /generator for "fail-gen" exited 1/)
    assert.equal(
      readFileSync(path.join(root, 'out/generated.txt'), 'utf8'),
      'committed\n',
    )

    // 3. Generator resolves with non-zero code (without throwing)
    writeFile(path.join(root, 'scripts/gen.mjs'), '')
    state.spawnOverride = async () => ({ code: 2 })
    const resolvedFail = await inspectArtifact(makeArtifact(), 'compare')
    assert.equal(resolvedFail.isStale, false)
    assert.match(resolvedFail.failure!, /exited 2/)

    // 4. Generator resolves with null code (treated as 0) and current output
    state.spawnOverride = async () => ({ code: null })
    const nullCodeRes = await inspectArtifact(makeArtifact(), 'compare')
    assert.deepEqual(nullCodeRes, { isStale: false })

    // 5. Real child process: current output
    state.spawnOverride = undefined
    writeFile(
      path.join(root, 'scripts/gen.mjs'),
      `import { writeFileSync } from 'node:fs'\nwriteFileSync('out/generated.txt', 'fresh\\n')\n`,
    )
    writeFile(path.join(root, 'out/generated.txt'), 'fresh\n')
    assert.deepEqual(await inspectArtifact(makeArtifact(), 'compare'), {
      isStale: false,
    })

    // 6. Real child process: stale in compare mode restores original
    writeFile(path.join(root, 'out/generated.txt'), 'old\n')
    const staleCompare = await inspectArtifact(makeArtifact(), 'compare')
    assert.equal(staleCompare.isStale, true)
    assert.match(staleCompare.failure!, /STALE/)
    assert.equal(
      readFileSync(path.join(root, 'out/generated.txt'), 'utf8'),
      'old\n',
    )

    // 7. Real child process: stale in regenerate mode keeps new bytes
    const staleRegen = await inspectArtifact(makeArtifact(), 'regenerate')
    assert.deepEqual(staleRegen, { isStale: true })
    assert.equal(
      readFileSync(path.join(root, 'out/generated.txt'), 'utf8'),
      'fresh\n',
    )
  })

  it('inspectArtifacts collects all stale and failure results across entries', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot!(root)

    writeFile(path.join(root, 'out/a.txt'), 'stale-a\n')
    writeFile(
      path.join(root, 'scripts/gen-a.mjs'),
      `import { writeFileSync } from 'node:fs'\nwriteFileSync('out/a.txt', 'new-a\\n')\n`,
    )
    writeFile(path.join(root, 'out/b.txt'), 'same-b\n')
    writeFile(
      path.join(root, 'scripts/gen-b.mjs'),
      `import { writeFileSync } from 'node:fs'\nwriteFileSync('out/b.txt', 'same-b\\n')\n`,
    )

    const entries: GeneratedArtifact[] = [
      makeArtifact({
        id: 'art-a',
        outputs: ['out/a.txt'],
        script: 'scripts/gen-a.mjs',
      }),
      makeArtifact({
        id: 'art-missing',
        outputs: ['out/m.txt'],
        script: 'scripts/missing.mjs',
      }),
      makeArtifact({
        id: 'art-b',
        outputs: ['out/b.txt'],
        script: 'scripts/gen-b.mjs',
      }),
    ]

    const regenRes = await inspectArtifacts(entries, 'regenerate')
    assert.deepEqual(regenRes.staleIds, ['art-a'])
    assert.equal(regenRes.failures.length, 1)
    assert.deepEqual(state.logs, [
      '[generated-artifacts-are-current] regenerated art-a',
    ])
  })

  it('selfTestFailure detects missing output, undetected drift, and valid perturbation', t => {
    const root = makeTempDir(t)
    state.setRepoRoot!(root)

    const probe = makeArtifact({ outputs: ['out/probe.txt'] })
    assert.match(
      selfTestFailure([probe]),
      /SELF-TEST FAILED: the probe artifact has no committed output to perturb/,
    )

    writeFile(path.join(root, 'out/probe.txt'), 'committed\n')
    assert.equal(selfTestFailure([probe]), '')
    assert.equal(
      readFileSync(path.join(root, 'out/probe.txt'), 'utf8'),
      'committed\n',
    )

    state.readFileSyncOverride = () => 'committed\n'
    assert.match(
      selfTestFailure([probe]),
      /SELF-TEST FAILED: a perturbed artifact went undetected/,
    )
  })

  it('main covers empty tree, self-test failure, gate failures, --fix, --quiet, and runMain', async t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const root = makeTempDir(t)
    state.setRepoRoot!(root)

    // 1. Empty artifacts list
    state.artifacts = []
    state.args = []
    assert.equal(await state.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(state.artifactsForTierCalls, [false])
    assert.deepEqual(state.logs, [
      '[generated-artifacts-are-current] no checkable artifacts in this tree.',
    ])

    // 2. Self-test fails when probe output does not exist (and generator fails/missing)
    state.logs = []
    state.artifacts = [
      makeArtifact({
        id: 'probe',
        outputs: ['out/probe.txt'],
        script: 'scripts/missing.mjs',
      }),
    ]
    assert.equal(await main({ argv: ['--self-test'] }), 1)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /SELF-TEST FAILED/)

    // 3. Failure reporting with group/fail/groupEnd
    state.errors = []
    assert.equal(await main({ argv: [] }), 1)
    assert.deepEqual(state.errors, [
      '[generated-artifacts-are-current] FAILED:',
    ])
    assert.equal(state.fails.length, 1)
    assert.equal(state.groupDepth, 0)

    // 4. --fix with stale artifact and then already-current
    writeFile(path.join(root, 'out/probe.txt'), 'old\n')
    writeFile(
      path.join(root, 'scripts/gen-probe.mjs'),
      `import { writeFileSync } from 'node:fs'\nwriteFileSync('out/probe.txt', 'new\\n')\n`,
    )
    state.artifacts = [
      makeArtifact({
        id: 'probe',
        outputs: ['out/probe.txt'],
        script: 'scripts/gen-probe.mjs',
      }),
    ]

    state.debugCalls = []
    assert.equal(await main({ argv: ['--fix'] }), 0)
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /regenerated 1 stale artifact\(s\): probe/,
    )

    state.debugCalls = []
    assert.equal(await main({ argv: ['--fix'] }), 0)
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /every artifact was already current/,
    )

    // 5. Compare passing with --self-test, default, and --quiet
    state.debugCalls = []
    assert.equal(await main({ argv: ['--self-test'] }), 0)
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /1 generated artifact\(s\) match their generators\. Self-test passed\./,
    )

    state.debugCalls = []
    assert.equal(await main({ argv: [] }), 0)
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /1 generated artifact\(s\) match their generators\.$/,
    )

    state.debugCalls = []
    assert.equal(await main({ argv: ['--quiet'] }), 0)
    assert.equal(state.debugCalls.length, 0)
  })
})
