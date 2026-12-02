import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errorMessages: string[]
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.aiSpawnsHavePairedEffortMocks')
const mockState: MockState = {
  debugCalls: [],
  errorMessages: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ashpe-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:ashpe-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiSpawnsHavePairedEffortMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:ashpe-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiSpawnsHavePairedEffortMocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.errorMessages.push(msg),
              info: () => {},
              log: () => {},
              warn: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:ashpe-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiSpawnsHavePairedEffortMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ args, ns })
          }
        `,
      }
    }
    if (url === 'mock:ashpe-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiSpawnsHavePairedEffortMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/ai-spawns-have-paired-effort.mts')) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ashpe-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ashpe-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ashpe-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:ashpe-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ashpe-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  AI_SPAWN_SCAN_GLOBS,
  callKind,
  escalationPhrase,
  findSdkQueryCallSites,
  findSpawnCallSites,
  FLOOR_EFFORT,
  FLOOR_MODEL,
  hasAdjacentComment,
  KNOWN_MODELS,
  main,
  missingPinPhrase,
  objectSpan,
  propValue,
  scanBackendArgv,
  scanFile,
  scanPinnedSpawnCall,
  scanRepo,
  scanSpawnCalls,
  stringLiteral,
} =
  await import('../../../../.vowen/scripts/check/ai-spawns-have-paired-effort.mts')
hooks.deregister()

describe('ai-spawns-have-paired-effort', () => {
  afterEach(() => {
    mockState.debugCalls = []
    mockState.errorMessages = []
    mockState.setRepoRoot('')
    process.exitCode = undefined
  })

  it('registers entrypoint with runMain when loaded as main module', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ashpe-entry-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mockState.setRepoRoot(dir)

    assert.equal(mockState.runMainCalls.length, 1)
    const entry = mockState.runMainCalls[0]!
    assert.equal(entry.meta.json, 'result')
    await entry.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
  })

  it('objectSpan extracts balanced braces and returns empty string when unbalanced', () => {
    const text = "prefix { a: { b: 1 }, c: 'x' } suffix"
    assert.equal(objectSpan(text, text.indexOf('{')), "{ a: { b: 1 }, c: 'x' }")
    assert.equal(objectSpan('unbalanced { a: { b: 1 }', 11), '')
  })

  it('propValue extracts nested, comma-delimited, brace-delimited, and trailing values', () => {
    assert.equal(propValue('{ other: 1 }', 'model'), undefined)
    assert.equal(propValue('{ model, effort }', 'model'), undefined)
    assert.equal(
      propValue("{ customModel: 'x', model: fn(a, [1, { b: 2 }]) }", 'model'),
      'fn(a, [1, { b: 2 }])',
    )
    assert.equal(
      propValue("{ model: 'claude-haiku-4-5', effort: 'low' }", 'model'),
      "'claude-haiku-4-5'",
    )
    assert.equal(propValue("model: 'bare'", 'model'), "'bare'")
  })

  it('stringLiteral unwraps plain quoted strings and rejects non-literals', () => {
    assert.equal(stringLiteral(undefined), undefined)
    assert.equal(stringLiteral("'claude-haiku-4-5'"), 'claude-haiku-4-5')
    assert.equal(stringLiteral('"low"'), 'low')
    assert.equal(stringLiteral('`medium`'), 'medium')
    assert.equal(stringLiteral('tier.model'), undefined)
    assert.equal(stringLiteral("'a' + b"), undefined)
  })

  it('hasAdjacentComment detects inline and preceding comments within 4 non-blank lines', () => {
    assert.equal(
      hasAdjacentComment('', 0, "{\n  // justified\n  model: 'x'\n}"),
      true,
    )
    assert.equal(hasAdjacentComment('', 0, "{ /* inline */ model: 'x' }"), true)

    const withPreceding = [
      '// Needs opus for deep reasoning',
      '',
      'const opts = 1',
      'spawnAiAgent({',
    ].join('\n')
    assert.equal(
      hasAdjacentComment(
        withPreceding,
        withPreceding.indexOf('spawnAiAgent'),
        '{}',
      ),
      true,
    )

    const withBlockStar = [
      '/*',
      ' * Reasoning justification',
      ' */',
      'spawnAiAgent({',
    ].join('\n')
    assert.equal(
      hasAdjacentComment(
        withBlockStar,
        withBlockStar.indexOf('spawnAiAgent'),
        '{}',
      ),
      true,
    )

    const withOpenBlock = ['/* single line */', 'spawnAiAgent({'].join('\n')
    assert.equal(
      hasAdjacentComment(
        withOpenBlock,
        withOpenBlock.indexOf('spawnAiAgent'),
        '{}',
      ),
      true,
    )

    const tooFar = [
      '// comment too far above',
      'const a = 1',
      'const b = 2',
      'const c = 3',
      'const d = 4',
      'spawnAiAgent({',
    ].join('\n')
    assert.equal(
      hasAdjacentComment(tooFar, tooFar.indexOf('spawnAiAgent'), '{}'),
      false,
    )
  })

  it('findSpawnCallSites finds spawnAiAgent and spawn-shaped agent calls while skipping unbalanced or non-spawn bags', () => {
    const src = `
      agent({ notASpawn: true })
      agent({ unbalanced: 1
      spawnAiAgent({ model: '${FLOOR_MODEL}', effort: '${FLOOR_EFFORT}' })
      agent(prompt, { prompt, model, effort })
      agent({ prompt: 'hi' })
    `
    const sites = findSpawnCallSites(src)
    assert.equal(sites.length, 3)
    assert.equal(sites[0]!.isSpawnHelper, true)
    assert.equal(sites[0]!.hasModel, true)
    assert.equal(sites[0]!.hasEffort, true)
    assert.equal(sites[1]!.isSpawnHelper, false)
    assert.equal(sites[1]!.hasModel, true)
    assert.equal(sites[1]!.hasEffort, true)
    assert.equal(sites[2]!.isSpawnHelper, false)
    assert.equal(sites[2]!.hasModel, false)
    assert.equal(sites[2]!.hasEffort, false)
  })

  it('missingPinPhrase, escalationPhrase, and callKind format clear messages', () => {
    assert.equal(
      missingPinPhrase({
        callStart: 0,
        hasEffort: true,
        hasModel: true,
        isSpawnHelper: true,
        span: '',
      }),
      '',
    )
    assert.equal(
      missingPinPhrase({
        callStart: 0,
        hasEffort: false,
        hasModel: false,
        isSpawnHelper: true,
        span: '',
      }),
      '`model` and `effort`',
    )
    assert.equal(
      missingPinPhrase({
        callStart: 0,
        hasEffort: false,
        hasModel: true,
        isSpawnHelper: true,
        span: '',
      }),
      '`effort`',
    )
    assert.equal(
      missingPinPhrase({
        callStart: 0,
        hasEffort: true,
        hasModel: false,
        isSpawnHelper: true,
        span: '',
      }),
      '`model`',
    )

    assert.equal(escalationPhrase(FLOOR_MODEL, FLOOR_EFFORT), '')
    assert.equal(escalationPhrase(undefined, undefined), '')
    assert.equal(
      escalationPhrase('claude-sonnet-4-6', FLOOR_EFFORT),
      `model 'claude-sonnet-4-6' (floor '${FLOOR_MODEL}')`,
    )
    assert.equal(
      escalationPhrase(FLOOR_MODEL, 'medium'),
      `effort 'medium' (floor '${FLOOR_EFFORT}')`,
    )
    assert.equal(
      escalationPhrase('claude-opus-4-8', 'high'),
      `model 'claude-opus-4-8' (floor '${FLOOR_MODEL}') and effort 'high' (floor '${FLOOR_EFFORT}')`,
    )

    assert.equal(callKind(true), 'spawnAiAgent({…})')
    assert.equal(callKind(false), 'agent({…})')
    assert.equal(callKind(false, true), 'query({ options })')
  })

  it('findSdkQueryCallSites and scanSpawnCalls enforce model+effort on @anthropic-ai/claude-agent-sdk query calls', () => {
    // Non-SDK query() calls are ignored.
    assert.deepEqual(findSdkQueryCallSites("db.query({ sql: 'SELECT 1' })"), [])

    // Inline options object missing effort -> flagged.
    const inlineMissingEffort = `
      import { query } from '@anthropic-ai/claude-agent-sdk'
      query({ prompt: 'hi', options: { model: 'claude-haiku-4-5' } })
    `
    const inlineHits = scanSpawnCalls(inlineMissingEffort)
    assert.equal(inlineHits.length, 1)
    assert.match(inlineHits[0]!.detail, /query\(\{ options \}\) omits `effort`/)

    // Indirect named options object with arrow-function type annotation and
    // non-SDK db.query / function query declarations -> clean.
    const indirectClean = `
      import type { Options } from '@anthropic-ai/claude-agent-sdk'
      function query({ sql }: { sql: string }) { return sql }
      db.query({ sql: 'SELECT 1' })
      query({ unrelated: true })
      const options: Options & { onTool?: () => void } = {
        cwd: targetRoot,
        effort: 'low',
        model: 'claude-haiku-4-5',
      }
      query({ prompt, options })
    `
    assert.deepEqual(scanSpawnCalls(indirectClean), [])

    // Indirect explicitly-named options var missing effort + unbalanced query.
    const indirectBad = `
      import { query } from '@anthropic-ai/claude-agent-sdk'
      const sdkOpts = { model: 'claude-sonnet-4-6' }
      query({ prompt, options: sdkOpts })
      query({ unbalanced: 1
    `
    const indirectHits = scanSpawnCalls(indirectBad)
    assert.equal(indirectHits.length, 1)
    assert.match(
      indirectHits[0]!.detail,
      /query\(\{ options \}\) omits `effort`/,
    )
  })

  it('scanPinnedSpawnCall and scanSpawnCalls enforce unknown model, ladder pair, and escalation comments', () => {
    assert.ok(KNOWN_MODELS.has(FLOOR_MODEL))

    // Clean floor call + dynamic values + justified escalation + adaptive-only + non-tier known model.
    const clean = `
      spawnAiAgent({ model: '${FLOOR_MODEL}', effort: '${FLOOR_EFFORT}' })
      spawnAiAgent({ model: opts.model, effort: opts.effort })
      // Justified escalation to sonnet medium
      spawnAiAgent({ model: 'claude-sonnet-4-6', effort: 'medium' })
      // Adaptive-only model bypasses ladder row check
      spawnAiAgent({ model: 'claude-fable-5', effort: 'high' })
      // Non-tier known model has no ladder row
      spawnAiAgent({ model: 'claude-sonnet-4-5', effort: 'low' })
    `
    assert.deepEqual(scanSpawnCalls(clean), [])

    // Missing keys, unknown model, off-ladder pair, unjustified escalation.
    const bad = [
      'spawnAiAgent({ prompt: "x" })',
      "spawnAiAgent({ model: 'stale-unknown-model', effort: 'low' })",
      "spawnAiAgent({ model: 'claude-haiku-4-5', effort: 'high' })",
      "agent({ model: 'claude-sonnet-4-6', effort: 'medium' })",
    ].join('\n')
    const hits = scanSpawnCalls(bad)
    assert.equal(hits.length, 5)
    assert.match(hits[0]!.detail, /omits `model` and `effort`/)
    assert.match(hits[1]!.detail, /pins an unknown model 'stale-unknown-model'/)
    assert.match(hits[2]!.detail, /escalates above the floor/)
    assert.match(hits[3]!.detail, /pins an off-ladder pair/)
    assert.match(hits[4]!.detail, /escalates above the floor/)

    // Direct scanPinnedSpawnCall check on off-ladder returns early without adding duplicate escalation hit.
    const offLadder =
      "spawnAiAgent({ model: 'claude-opus-4-8', effort: 'low' })"
    const site = findSpawnCallSites(offLadder)[0]!
    const directHits = scanPinnedSpawnCall(offLadder, site)
    assert.equal(directHits.length, 1)
    assert.match(directHits[0]!.detail, /off-ladder pair/)
  })

  it('scanBackendArgv requires paired effort for claude/codex blocks and exempts kimi/gemini', () => {
    const pad = `// ${'x'.repeat(420)}`
    const src = `
      const runners = {
        claude: {
          run() {
            args.push('--model', m)
          },
        },
        ${pad}
        claudeOk: {
          bin: 'claude',
          run() {
            args.push('--model', m, '--effort', e)
          },
        },
        ${pad}
        claudeEnvBad: {
          envKey: 'CLAUDE_MODEL',
          run() {
            args.push('--model', m)
          },
        },
        ${pad}
        codex: {
          run() {
            args.push('--model', m)
          },
        },
        ${pad}
        codexOk: {
          envKey: 'CODEX_MODEL',
          run() {
            args.push('--model', m, '-c', 'model_reasoning_effort=low')
          },
        },
        ${pad}
        codexBinBad: {
          bin: 'codex',
          run() {
            args.push('--model', m)
          },
        },
        ${pad}
        kimi: {
          run() {
            args.push('--model', m)
          },
        },
      }
    `
    const hits = scanBackendArgv(src)
    assert.equal(hits.length, 4)
    for (const hit of hits) {
      assert.match(hit.detail, /without a paired effort flag/)
    }
  })

  it('scanFile, scanRepo, and main scan workspace files and set exitCode on violations', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ashpe-repo-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(scanFile(dir, 'scripts/missing.mts'), [])
    assert.ok(AI_SPAWN_SCAN_GLOBS.includes('scripts/**/*.mts'))

    const scriptRel = path.join('scripts', 'sample.mts')
    const scriptAbs = path.join(dir, scriptRel)
    mkdirSync(path.dirname(scriptAbs), { recursive: true })
    writeFileSync(
      scriptAbs,
      [
        'export function ok() {',
        `  return spawnAiAgent({ model: '${FLOOR_MODEL}', effort: '${FLOOR_EFFORT}' })`,
        '}',
      ].join('\n'),
      'utf8',
    )

    assert.deepEqual(scanRepo(dir), [])

    mockState.setRepoRoot(dir)
    await main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.errorMessages.length, 0)
    assert.equal(mockState.debugCalls.length, 1)

    // Introduce a violation on line 3.
    writeFileSync(
      scriptAbs,
      [
        'export function bad() {',
        '  const x = 1',
        `  return spawnAiAgent({ model: '${FLOOR_MODEL}' })`,
        '}',
      ].join('\n'),
      'utf8',
    )

    const repoViolations = scanRepo(dir)
    assert.equal(repoViolations.length, 1)
    assert.equal(repoViolations[0]!.file, scriptRel)
    assert.equal(repoViolations[0]!.line, 3)

    mockState.debugCalls = []
    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.errorMessages.some(msg => msg.includes(`${scriptRel}:3`)),
    )
  })
})
