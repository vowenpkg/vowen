import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, afterEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface CitationsMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  isMain: boolean
  loggerCalls: Array<{ level: string; message?: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  throwReadPaths: Set<string>
  throwStatPaths: Set<string>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/pnpm-run-citations-resolve.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_REPO_ROOT = path.resolve(import.meta.dirname, '../../../../')
const MOCK_SYMBOL = Symbol.for('vowen.test.pnpmRunCitationsResolve.mocks')

const initialTmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-pnpm-citations-init-'),
)

const state: CitationsMockState = {
  debugCalls: [],
  isMain: true,
  loggerCalls: [],
  repoRoot: initialTmpRoot,
  runMainCalls: [],
  throwReadPaths: new Set(),
  throwStatPaths: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import * as realFs from 'node:fs'
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.pnpmRunCitationsResolve.mocks')]
const realRoot = ${JSON.stringify(REAL_REPO_ROOT)}
function remap(targetPath) {
  const abs = path.resolve(String(targetPath))
  if (abs === realRoot || abs.startsWith(realRoot + path.sep)) {
    const rel = abs.slice(realRoot.length).replace(/^[/\\\\]/, '')
    return path.join(state.repoRoot, rel)
  }
  return abs
}
export function existsSync(targetPath) {
  return realFs.existsSync(remap(targetPath))
}
export function readdirSync(targetPath) {
  return realFs.readdirSync(remap(targetPath))
}
export function statSync(targetPath) {
  const mapped = remap(targetPath)
  if (state.throwStatPaths.has(mapped)) {
    throw new Error('EACCES: stat blocked')
  }
  return realFs.statSync(mapped)
}
export function readFileSync(targetPath, encoding) {
  const mapped = remap(targetPath)
  if (state.throwReadPaths.has(mapped)) {
    throw new Error('EACCES: read blocked')
  }
  return realFs.readFileSync(mapped, encoding)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunCitationsResolve.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    group() { state.loggerCalls.push({ level: 'group' }) },
    groupEnd() { state.loggerCalls.push({ level: 'groupEnd' }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunCitationsResolve.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunCitationsResolve.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.pnpmRunCitationsResolve.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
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
  rmSync(initialTmpRoot, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/pnpm-run-citations-resolve.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  state.debugCalls = []
  state.loggerCalls = []
  state.repoRoot = initialTmpRoot
  state.throwReadPaths.clear()
  state.throwStatPaths.clear()
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

function createTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-citations-repo-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('scriptPrefix and scriptExists handle exact names, colon prefixes, and wildcard globs', () => {
  assert.equal(mod.scriptPrefix('build:*'), 'build:')
  assert.equal(mod.scriptPrefix('cover:'), 'cover:')
  assert.equal(mod.scriptPrefix('test'), undefined)

  const scripts = ['build:app', 'cover:unit', 'lint']
  assert.equal(mod.scriptExists('lint', scripts), true)
  assert.equal(mod.scriptExists('missing', scripts), false)
  assert.equal(mod.scriptExists('build:*', scripts), true)
  assert.equal(mod.scriptExists('cover:', scripts), true)
  assert.equal(mod.scriptExists('check:*', scripts), false)
})

test('isVowenTierDoc and isAbsentShapeFamilyCitation classify vowen docs and build family', () => {
  assert.equal(mod.isVowenTierDoc('.claude/skills/vowen/ship/SKILL.md'), true)
  assert.equal(mod.isVowenTierDoc('.claude\\commands\\vowen\\release.md'), true)
  assert.equal(mod.isVowenTierDoc('.claude/skills/custom/SKILL.md'), false)

  assert.equal(mod.isAbsentShapeFamilyCitation('build', ['lint']), true)
  assert.equal(mod.isAbsentShapeFamilyCitation('build:all', ['lint']), true)
  assert.equal(
    mod.isAbsentShapeFamilyCitation('build:all', ['build', 'lint']),
    false,
  )
  assert.equal(
    mod.isAbsentShapeFamilyCitation('build', ['build:js', 'lint']),
    false,
  )
  assert.equal(mod.isAbsentShapeFamilyCitation('lint', ['test']), false)
})

test('scanDoc filters allowed-tools, placeholders, and absent-family vowen citations while reporting real misses', () => {
  const docText = [
    '---',
    '  allowed-tools: Bash(pnpm run missing:*)',
    '---',
    'Example: `pnpm run foo`, `pnpm run bar`, `pnpm run baz`, `pnpm run qux`',
    'Run `pnpm run build` and `pnpm run build:all` and `pnpm run lint`',
    'Missing `pnpm run gone` and `pnpm run also-gone`',
  ].join('\r\n')

  assert.deepEqual(
    mod.scanDoc('.claude/skills/vowen/release/SKILL.md', docText, ['lint']),
    [
      {
        doc: '.claude/skills/vowen/release/SKILL.md',
        line: 6,
        scriptName: 'gone',
      },
      {
        doc: '.claude/skills/vowen/release/SKILL.md',
        line: 6,
        scriptName: 'also-gone',
      },
    ],
  )

  assert.deepEqual(
    mod.scanDoc('.claude/skills/custom/SKILL.md', docText, ['lint']),
    [
      { doc: '.claude/skills/custom/SKILL.md', line: 5, scriptName: 'build' },
      {
        doc: '.claude/skills/custom/SKILL.md',
        line: 5,
        scriptName: 'build:all',
      },
      { doc: '.claude/skills/custom/SKILL.md', line: 6, scriptName: 'gone' },
      {
        doc: '.claude/skills/custom/SKILL.md',
        line: 6,
        scriptName: 'also-gone',
      },
    ],
  )
})

test('readScriptNames handles missing, scriptless, malformed, and valid package.json', t => {
  const missingRepo = createTempRepo(t)
  assert.deepEqual(mod.readScriptNames(missingRepo), [])

  const noScriptsRepo = createTempRepo(t)
  writeFileSync(path.join(noScriptsRepo, 'package.json'), '{"name":"x"}')
  assert.deepEqual(mod.readScriptNames(noScriptsRepo), [])

  const badJsonRepo = createTempRepo(t)
  writeFileSync(path.join(badJsonRepo, 'package.json'), '{invalid')
  assert.deepEqual(mod.readScriptNames(badJsonRepo), [])

  const validRepo = createTempRepo(t)
  writeFileSync(
    path.join(validRepo, 'package.json'),
    JSON.stringify({ scripts: { lint: 'oxlint', test: 'node --test' } }),
  )
  assert.deepEqual(mod.readScriptNames(validRepo), ['lint', 'test'])
})

test('scanRepo walks command and skill trees, skips excluded dirs and stat/read errors, and scans matching docs', t => {
  const repo = createTempRepo(t)
  writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ scripts: { lint: 'oxlint' } }),
  )

  const cmdDir = path.join(repo, '.claude', 'commands', 'sub')
  const skillDir = path.join(repo, '.claude', 'skills', 'demo')
  mkdirSync(cmdDir, { recursive: true })
  mkdirSync(skillDir, { recursive: true })
  mkdirSync(path.join(repo, '.claude', 'commands', 'node_modules'), {
    recursive: true,
  })
  mkdirSync(path.join(repo, '.claude', 'commands', '.hidden'), {
    recursive: true,
  })

  writeFileSync(
    path.join(repo, '.claude', 'commands', 'node_modules', 'ignored.md'),
    'pnpm run missing-ignored\n',
  )
  writeFileSync(
    path.join(repo, '.claude', 'commands', '.hidden', 'ignored.md'),
    'pnpm run missing-hidden\n',
  )
  writeFileSync(
    path.join(cmdDir, 'notes.txt'),
    'pnpm run missing-non-markdown\n',
  )
  writeFileSync(path.join(cmdDir, 'check.md'), 'Run `pnpm run lint`.\n')
  writeFileSync(path.join(skillDir, 'SKILL.md'), 'Run `pnpm run missing-a`.\n')
  writeFileSync(
    path.join(skillDir, 'reference.md'),
    'Run `pnpm run missing-b`.\n',
  )

  const statBlocked = path.join(skillDir, 'stat-blocked.md')
  writeFileSync(statBlocked, 'pnpm run missing-stat\n')
  state.throwStatPaths.add(statBlocked)

  const readBlocked = path.join(cmdDir, 'read-blocked.md')
  writeFileSync(readBlocked, 'pnpm run missing-read\n')
  state.throwReadPaths.add(readBlocked)

  const hits = mod.scanRepo(repo)
  assert.deepEqual(hits, [
    {
      doc: path.join('.claude', 'skills', 'demo', 'SKILL.md'),
      line: 1,
      scriptName: 'missing-a',
    },
    {
      doc: path.join('.claude', 'skills', 'demo', 'reference.md'),
      line: 1,
      scriptName: 'missing-b',
    },
  ])
})

test('entrypoint runs main cleanly, honors --quiet, reports failing citations, and CLI responds to --describe', t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /pnpm run citations/)
  assert.match(entry.meta.help, /pnpm-run-citations-resolve\.mts/)

  const repo = createTempRepo(t)
  state.repoRoot = repo
  writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ scripts: { lint: 'oxlint' } }),
  )
  const cmdDir = path.join(repo, '.claude', 'commands')
  mkdirSync(cmdDir, { recursive: true })
  writeFileSync(path.join(cmdDir, 'ok.md'), 'Run `pnpm run lint`.\n')

  process.argv = ['node', 'pnpm-run-citations-resolve.mts']
  process.exitCode = 0
  entry.fn()
  assert.equal(process.exitCode, 0)
  assert.equal(state.debugCalls.length, 1)
  assert.equal(state.debugCalls[0]!.namespaces, 'vowen:check')

  state.debugCalls = []
  process.argv = ['node', 'pnpm-run-citations-resolve.mts', '--quiet']
  entry.fn()
  assert.equal(state.debugCalls.length, 0)

  writeFileSync(path.join(cmdDir, 'bad.md'), 'Run `pnpm run missing-target`.\n')
  process.argv = ['node', 'pnpm-run-citations-resolve.mts']
  process.exitCode = 0
  entry.fn()
  assert.equal(process.exitCode, 1)
  assert.equal(state.loggerCalls.filter(c => c.level === 'fail').length, 2)
  assert.equal(state.loggerCalls.filter(c => c.level === 'group').length, 1)
  assert.equal(state.loggerCalls.filter(c => c.level === 'groupEnd').length, 1)
  assert.equal(state.loggerCalls.filter(c => c.level === 'error').length, 1)

  const cliResult = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(cliResult.status, 0, cliResult.stderr)
  assert.match(cliResult.stdout, /pnpm run citations/)
})
