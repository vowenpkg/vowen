import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import type { EnforcerInventory } from '../../../../../../.vowen/scripts/check/agent/md/rules-are-enforced.mts'

const TARGET_URL_SUFFIX =
  '/.vowen/scripts/check/agent/md/rules-are-enforced.mts'
const MOCK_KEY = Symbol.for('vowen.test.rulesAreEnforcedMocks')

interface RulesMockState {
  debugMessages: Array<{ msg: string; ns: string }>
  errorMessages: string[]
  infoMessages: string[]
  isMain: boolean
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const mockState: RulesMockState = {
  debugMessages: [],
  errorMessages: [],
  infoMessages: [],
  isMain: true,
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:rules-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.rulesAreEnforcedMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:rules-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.rulesAreEnforcedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:rules-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.rulesAreEnforcedMocks')]
          const logger = {
            info(msg) { state.infoMessages.push(msg) },
            log(msg) { state.infoMessages.push(msg) },
            warn(msg) { state.errorMessages.push(msg) },
            error(msg) { state.errorMessages.push(msg) },
            fail(msg) { state.errorMessages.push(msg) },
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === 'mock:rules-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.rulesAreEnforcedMocks')]
          export function debugNs(ns, msg) {
            state.debugMessages.push({ ns, msg })
          }
        `,
      }
    }
    if (url === 'mock:rules-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.rulesAreEnforcedMocks')]
          export let REPO_ROOT = ${JSON.stringify(os.tmpdir())}
          state.setRepoRoot = (dir) => { REPO_ROOT = dir }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(TARGET_URL_SUFFIX)) {
      if (specifier === '../../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:rules-is-main' }
      }
      if (specifier === '../../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:rules-run-main' }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:rules-script-output' }
      }
      if (specifier === '../../debug.mts') {
        return { shortCircuit: true, url: 'mock:rules-debug' }
      }
      if (specifier === '../../../paths.mts') {
        return { shortCircuit: true, url: 'mock:rules-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const TARGET_MODULE_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/check/agent/md/rules-are-enforced.mts',
    import.meta.url,
  ),
)

const {
  auditFile,
  expandNames,
  linkedDetailDocs,
  loadInventory,
  main,
  optOutCategory,
  paragraphIsEnforced,
  sirenParagraphs,
  textCitesEnforcer,
} = await import(TARGET_MODULE_PATH)

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rules-enforced-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function resetLogs(): void {
  mockState.debugMessages = []
  mockState.infoMessages = []
  mockState.errorMessages = []
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async t => {
  resetLogs()
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /executable enforcer/)
  await entry.fn()
  assert.equal(mockState.debugMessages.length, 1)
  assert.match(mockState.debugMessages[0]!.msg, /No AGENTS\.md/)
})

test('expandNames handles single names and brace-delimited lists', () => {
  assert.deepEqual(expandNames('my-hook'), ['my-hook'])
  assert.deepEqual(expandNames('{alpha, beta, , gamma}'), [
    'alpha',
    'beta',
    'gamma',
  ])
})

test('sirenParagraphs extracts 🚨 bullets in vowenOnly mode and 🚨 paragraphs by ### section in doc mode', () => {
  const agentsBody = [
    '- 🚨 ignored before vowen block',
    '<!-- <vowen> -->',
    'Plain intro line 🚨 ignored because not a bullet',
    '- Soft bullet without siren',
    '- 🚨 Hard vowen rule one',
    '<!-- </vowen> -->',
    '- 🚨 ignored after vowen block',
  ].join('\n')

  const vowenParas = sirenParagraphs('AGENTS.md', agentsBody, {
    vowenOnly: true,
  })
  assert.deepEqual(vowenParas, [
    {
      file: 'AGENTS.md',
      line: 5,
      sectionText: '- 🚨 Hard vowen rule one',
      text: '- 🚨 Hard vowen rule one',
    },
  ])

  const docBody = [
    '# Title',
    '',
    '🚨 Top paragraph before any section',
    '',
    '### First Section',
    '🚨 Rule A line 1',
    'Rule A line 2',
    '',
    'Soft paragraph',
    '',
    'Detail: `.claude/hooks/vowen/guard/`',
    '### Second Section',
    '🚨 Rule B',
  ].join('\n')

  const docParas = sirenParagraphs('docs/vowen/agents.md/ex.md', docBody, {
    vowenOnly: false,
  })
  assert.equal(docParas.length, 3)
  assert.equal(docParas[0]!.line, 3)
  assert.equal(docParas[1]!.line, 6)
  assert.match(
    docParas[1]!.sectionText,
    /Detail: `\.claude\/hooks\/vowen\/guard\/`/,
  )
  assert.equal(docParas[2]!.line, 13)
})

test('textCitesEnforcer matches hooks, lint rules (socket and typescript), and scripts', () => {
  const baseInv = {
    hookNames: new Set(['guard-hook', 'repo-hook']),
    scriptPaths: new Set(['vowen/check/ok.mts', 'repo/sync.mts']),
    socketRules: new Set(['no-bad']),
    tsRules: new Set(['no-explicit-any']),
    vowenRules: new Set(['no-bad']),
  } as unknown as EnforcerInventory

  assert.equal(
    textCitesEnforcer('See .claude/hooks/vowen/guard-hook/.', baseInv),
    true,
  )
  assert.equal(
    textCitesEnforcer('See .claude/hooks/repo/{missing, repo-hook}/.', baseInv),
    true,
  )
  assert.equal(
    textCitesEnforcer('Rule `socket/no-bad` applies.', baseInv),
    true,
  )
  assert.equal(
    textCitesEnforcer('Rule `typescript/no-explicit-any` applies.', baseInv),
    true,
  )
  assert.equal(
    textCitesEnforcer('Run scripts/vowen/check/ok.mts.', baseInv),
    true,
  )
  assert.equal(textCitesEnforcer('Run scripts/repo/sync.mts.', baseInv), true)

  // Plugin-absent repo: empty vowenRules fails open for socket/ citations.
  const pluginAbsentInv = {
    ...baseInv,
    socketRules: new Set<string>(),
    vowenRules: new Set<string>(),
  } as unknown as EnforcerInventory
  assert.equal(
    textCitesEnforcer('Rule `socket/unregistered` applies.', pluginAbsentInv),
    true,
  )

  // Non-matching citations return false.
  assert.equal(
    textCitesEnforcer(
      'Missing .claude/hooks/vowen/unknown/, `socket/unknown`, `typescript/unknown`, scripts/vowen/unknown.mts.',
      baseInv,
    ),
    false,
  )
})

test('linkedDetailDocs, paragraphIsEnforced, optOutCategory, and auditFile cover detail fallback and opt-outs', () => {
  const text =
    'See [topic](docs/vowen/agents.md/topic.md) and `.claude/skills/my-skill/SKILL.md` and `docs/vowen/agents.md/topic.md`.'
  assert.deepEqual(linkedDetailDocs(text), [
    'docs/vowen/agents.md/topic.md',
    '.claude/skills/my-skill/SKILL.md',
  ])

  const inv: EnforcerInventory = {
    hookNames: new Set(['real-hook']),
    scriptPaths: new Set(),
    socketRules: new Set(),
    tsRules: new Set(),
  }

  assert.equal(
    paragraphIsEnforced(
      'Direct .claude/hooks/vowen/real-hook/',
      inv,
      () => undefined,
    ),
    true,
  )
  assert.equal(
    paragraphIsEnforced(
      'See [topic](docs/vowen/agents.md/topic.md)',
      inv,
      rel =>
        rel === 'docs/vowen/agents.md/topic.md'
          ? 'Enforced by .claude/hooks/vowen/real-hook/'
          : undefined,
    ),
    true,
  )
  assert.equal(
    paragraphIsEnforced(
      'See [missing](docs/vowen/agents.md/missing.md)',
      inv,
      () => undefined,
    ),
    false,
  )

  assert.equal(
    optOutCategory('<!-- enforcement: off-machine — needs physical device -->'),
    'off-machine',
  )
  assert.equal(
    optOutCategory('<!-- ENFORCEMENT: HUMAN-REVIEW - reviewer checks PR -->'),
    'human-review',
  )
  assert.equal(optOutCategory('<!-- enforcement: off-machine -->'), undefined)

  const longUnenforced = `🚨 ${'x'.repeat(140)}`
  const body = [
    '<!-- <vowen> -->',
    '- 🚨 Enforced via .claude/hooks/vowen/real-hook/',
    '- 🚨 Opted out <!-- enforcement: installer — runs off host -->',
    `- ${longUnenforced}`,
    '<!-- </vowen> -->',
  ].join('\n')

  const result = auditFile('AGENTS.md', body, inv, {
    readDoc: () => undefined,
    vowenOnly: true,
  })
  assert.equal(result.checked, 3)
  assert.equal(result.optOuts.length, 1)
  assert.equal(result.optOuts[0]!.category, 'installer')
  assert.equal(result.findings.length, 1)
  assert.equal(result.findings[0]!.excerpt.length, 120)
})

test('loadInventory reads hooks, lint rules, and scripts from a repo tree', t => {
  const dir = makeTempDir(t)
  mkdirSync(path.join(dir, '.claude', 'hooks', 'vowen', 'alpha'), {
    recursive: true,
  })
  writeFileSync(
    path.join(dir, '.claude', 'hooks', 'vowen', 'alpha', 'index.mts'),
    '',
  )
  mkdirSync(path.join(dir, '.config', 'oxlint-plugin', 'vowen', 'rule-a'), {
    recursive: true,
  })
  writeFileSync(
    path.join(dir, '.config', 'oxlintrc.json'),
    JSON.stringify({ rules: { 'typescript/no-foo': 'error' } }),
  )
  mkdirSync(path.join(dir, 'scripts', 'vowen', 'check'), { recursive: true })
  writeFileSync(path.join(dir, 'scripts', 'vowen', 'check', 'run.mts'), '')

  const inv = loadInventory(dir)
  assert.equal(inv.hookNames.has('alpha'), true)
  assert.equal(inv.socketRules.has('rule-a'), true)
  assert.equal(inv.tsRules.has('no-foo'), true)
  assert.equal(inv.scriptPaths.has('vowen/check/run.mts'), true)
})

test('main covers missing AGENTS.md, bundle-only repo, passing run with cache/opt-outs/docs, and failing run', async t => {
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })

  // 1. No AGENTS.md
  resetLogs()
  await main()
  assert.equal(mockState.debugMessages.length, 1)
  assert.match(mockState.debugMessages[0]!.msg, /No AGENTS\.md/)

  // 2. AGENTS.md exists, no vowen hook source (bundle-only)
  writeFileSync(
    path.join(dir, 'AGENTS.md'),
    '<!-- <vowen> -->\n<!-- </vowen> -->\n',
  )
  resetLogs()
  await main()
  assert.equal(mockState.debugMessages.length, 1)
  assert.match(mockState.debugMessages[0]!.msg, /bundle-only/)

  // 3. Full repo with hook source, detail docs (cache hit + missing), opt-outs, and passing rules
  mkdirSync(path.join(dir, '.claude', 'hooks', 'vowen', 'real-hook'), {
    recursive: true,
  })
  writeFileSync(
    path.join(dir, '.claude', 'hooks', 'vowen', 'real-hook', 'index.mts'),
    '',
  )
  mkdirSync(path.join(dir, 'docs', 'vowen', 'agents.md'), { recursive: true })
  writeFileSync(
    path.join(dir, 'docs', 'vowen', 'agents.md', 'detail.md'),
    '### Detail\n🚨 Enforced by .claude/hooks/vowen/real-hook/\n',
  )
  writeFileSync(
    path.join(dir, 'AGENTS.md'),
    [
      '<!-- <vowen> -->',
      '- 🚨 Rule 1 [detail](docs/vowen/agents.md/detail.md)',
      '- 🚨 Rule 2 [detail](docs/vowen/agents.md/detail.md)',
      '- 🚨 Rule 3 <!-- enforcement: human-review — manual check -->',
      '<!-- </vowen> -->',
    ].join('\n'),
  )

  resetLogs()
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.errorMessages.length, 0)
  assert.equal(mockState.infoMessages.length, 2)
  assert.match(mockState.infoMessages[0]!, /1 rule\(s\) opted out/)
  assert.equal(mockState.debugMessages.length, 1)
  assert.match(mockState.debugMessages[0]!.msg, /all 4 🚨 rule\(s\)/)

  // 4. Failing run with missing detail doc and unenforced rule in vowen doc
  writeFileSync(
    path.join(dir, 'AGENTS.md'),
    [
      '<!-- <vowen> -->',
      '- 🚨 Broken rule [missing](docs/vowen/agents.md/missing.md)',
      '<!-- </vowen> -->',
    ].join('\n'),
  )
  resetLogs()
  process.exitCode = undefined
  await main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.errorMessages.some(m => m.includes('code-is-law gap (1)')),
  )
  assert.ok(mockState.errorMessages.some(m => m.includes('AGENTS.md:2')))
})
