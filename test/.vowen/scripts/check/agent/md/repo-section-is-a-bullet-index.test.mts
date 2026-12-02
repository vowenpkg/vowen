import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_URL_SUFFIX =
  '/.vowen/scripts/check/agent/md/repo-section-is-a-bullet-index.mts'
const MOCK_KEY = Symbol.for('vowen.test.repoSectionBulletIndexMocks')

interface RepoSectionMockState {
  isMain: boolean
  loggerWrites: string[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
  stderrWrites: string[]
}

const mockState: RepoSectionMockState = {
  isMain: true,
  loggerWrites: [],
  runMainCalls: [],
  setRepoRoot: () => {},
  stderrWrites: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:repo-sec-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoSectionBulletIndexMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:repo-sec-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoSectionBulletIndexMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:repo-sec-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoSectionBulletIndexMocks')]
          const logger = {
            write(msg) { state.loggerWrites.push(msg) },
            info(msg) { state.loggerWrites.push(msg) },
            log(msg) { state.loggerWrites.push(msg) },
            warn(msg) { state.stderrWrites.push(msg) },
            error(msg) { state.stderrWrites.push(msg) },
            fail(msg) { state.stderrWrites.push(msg) },
          }
          export function getScriptLogger() { return logger }
          export function writeScriptStderr(msg) {
            state.stderrWrites.push(String(msg))
            return true
          }
        `,
      }
    }
    if (url === 'mock:repo-sec-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.repoSectionBulletIndexMocks')]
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
        return { shortCircuit: true, url: 'mock:repo-sec-is-main' }
      }
      if (specifier === '../../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:repo-sec-run-main' }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:repo-sec-script-output' }
      }
      if (specifier === '../../../paths.mts') {
        return { shortCircuit: true, url: 'mock:repo-sec-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const TARGET_MODULE_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/check/agent/md/repo-section-is-a-bullet-index.mts',
    import.meta.url,
  ),
)

const {
  BULLET_MAX_CHARS,
  REPO_SECTION_HEADING,
  auditRepoSection,
  findRepoSectionBounds,
  main,
} = await import(TARGET_MODULE_PATH)

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-repo-sec-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function resetOutput(): void {
  mockState.loggerWrites = []
  mockState.stderrWrites = []
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', t => {
  resetOutput()
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /bullet index/)
  entry.fn()
  assert.equal(mockState.loggerWrites.length, 1)
  assert.match(mockState.loggerWrites[0]!, /no AGENTS\.md/)
})

test('findRepoSectionBounds prefers <repo> markers and falls back to heading or undefined', () => {
  assert.equal(REPO_SECTION_HEADING, '## 🏗️')
  assert.equal(BULLET_MAX_CHARS, 200)

  assert.equal(findRepoSectionBounds(['# Intro', '- rule']), undefined)

  const headingLines = ['# Intro', '## 🏗️ Repo Rules', '- one', '- two']
  assert.deepEqual(findRepoSectionBounds(headingLines), {
    end: 4,
    start: 1,
  })

  const markerLines = [
    '<!-- <repo> -->',
    '## 🏗️ Repo Rules',
    '- one',
    '<!-- </repo> -->',
    'trailing prose ignored',
  ]
  assert.deepEqual(findRepoSectionBounds(markerLines), {
    end: 3,
    start: 0,
  })
})

test('auditRepoSection handles absent sections, clean bullet indexes, fences, structural lines, and all findings', () => {
  assert.deepEqual(auditRepoSection('# Top\nJust prose.\n'), [])

  const clean = [
    '<!-- <repo> -->',
    '## 🏗️ Repo Rules',
    'One orienting sentence for the section.',
    '',
    '<!-- comment -->',
    '| col | val |',
    '> blockquote line',
    '- Short rule.',
    '  indented continuation',
    '```ts',
    'prose inside code fence should be ignored',
    'second line inside code fence also ignored',
    '```',
    '### Subsection',
    'One orienting sentence for subsection.',
    '- Another short rule.',
    '<!-- </repo> -->',
  ].join('\r\n')
  assert.deepEqual(auditRepoSection(clean), [])

  const longWithRepoDoc = `- ${'a'.repeat(BULLET_MAX_CHARS)} see docs/repo/agents.md/topic.md`
  const longWithVowenDoc = `- ${'b'.repeat(BULLET_MAX_CHARS)} see docs/vowen/agents.md/topic.md`
  const longWithoutDoc = `- ${'c'.repeat(BULLET_MAX_CHARS + 5)}`

  const dirty = [
    '## 🏗️ Repo Rules',
    'First orienting sentence is allowed.',
    'Second prose line triggers prose_paragraph.',
    longWithRepoDoc,
    longWithVowenDoc,
    longWithoutDoc,
  ].join('\n')

  const findings = auditRepoSection(dirty)
  assert.equal(findings.length, 5)
  assert.deepEqual(
    findings.map(f => ({ kind: f.kind, line: f.line })),
    [
      { kind: 'prose_paragraph', line: 3 },
      { kind: 'bullet_too_long', line: 4 },
      { kind: 'bullet_too_long', line: 5 },
      { kind: 'bullet_too_long', line: 6 },
      { kind: 'no_detail_link', line: 6 },
    ],
  )
})

test('main reports missing AGENTS.md, clean AGENTS.md, and findings with exitCode 1', t => {
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })

  resetOutput()
  main()
  assert.equal(mockState.loggerWrites.length, 1)
  assert.match(mockState.loggerWrites[0]!, /no AGENTS\.md/)
  assert.equal(mockState.stderrWrites.length, 0)

  const claudeMd = path.join(dir, 'AGENTS.md')
  writeFileSync(claudeMd, '## 🏗️ Repo\n- Keep it short.\n')
  resetOutput()
  main()
  assert.equal(mockState.loggerWrites.length, 1)
  assert.match(mockState.loggerWrites[0]!, /is a bullet index/)
  assert.equal(mockState.stderrWrites.length, 0)

  writeFileSync(
    claudeMd,
    ['## 🏗️ Repo', 'First line.', 'Second prose line.'].join('\n'),
  )
  resetOutput()
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.loggerWrites.length, 0)
  const errText = mockState.stderrWrites.join('')
  assert.match(errText, /1 finding\(s\)/)
  assert.match(errText, /AGENTS\.md:3 prose_paragraph/)
  assert.match(errText, /Fix: one rule per/)
})
