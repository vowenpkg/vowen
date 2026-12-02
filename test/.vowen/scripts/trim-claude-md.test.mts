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
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { sharedTemplateBaseAgentsMdPath } from '../../../.vowen/scripts/paths/util.mts'

interface TrimMockState {
  infos: string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  warns: string[]
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/trim-claude-md.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.trimClaudeMd.mocks')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-trim-claude-md-'))

const state: TrimMockState = {
  infos: [],
  isMainModule: () => true,
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.trimClaudeMd.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.trimClaudeMd.mocks')]
export function getScriptLogger() {
  return {
    error(msg) { state.warns.push(msg) },
    fail(msg) { state.warns.push(msg) },
    info(msg) { state.infos.push(msg) },
    log(msg) { state.logs.push(msg) },
    warn(msg) { state.warns.push(msg) },
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.trimClaudeMd.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.trimClaudeMd.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(tempRoot, { force: true, recursive: true })
})

const trimModule = await import('../../../.vowen/scripts/trim-claude-md.mts')

function resetLogs(): void {
  state.infos = []
  state.logs = []
  state.warns = []
}

function writeTempFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeVowenDoc(bodyLines: string[], outside = ''): string {
  return [outside, '<!-- <vowen> -->', ...bodyLines, '<!-- </vowen> -->']
    .filter(Boolean)
    .join('\n')
}

test('claudeMdFiles returns root AGENTS.md and template base AGENTS.md', () => {
  const files = trimModule.claudeMdFiles('/tmp/example-repo')
  assert.deepEqual(files, [
    path.join('/tmp/example-repo', 'AGENTS.md'),
    sharedTemplateBaseAgentsMdPath('/tmp/example-repo'),
  ])
})

test('entrypoint guard registers main runner with SCRIPT_META', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(
    entry.meta.describe,
    /trims the CLAUDE\.md vowen-canonical block/,
  )
  assert.match(
    entry.meta.help,
    /Usage: node \.vowen\/scripts\/trim-claude-md\.mts/,
  )

  resetLogs()
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  try {
    entry.fn()
  } finally {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  }
})

test('reportFile handles missing files, markerless files, under-cap files, and over-cap files', t => {
  const dir = mkdtempSync(path.join(tempRoot, 'report-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  resetLogs()
  assert.equal(trimModule.reportFile(path.join(dir, 'missing.md')), false)
  assert.equal(state.logs.length, 0)
  assert.equal(state.warns.length, 0)

  const noBlockFile = path.join(dir, 'no-block.md')
  writeTempFile(noBlockFile, '# Plain doc\n')
  assert.equal(trimModule.reportFile(noBlockFile), false)
  assert.equal(state.logs.length, 0)

  const okFile = path.join(dir, 'ok.md')
  writeTempFile(
    okFile,
    makeVowenDoc(['- Short rule. [guide](docs/vowen/agents.md/guide.md)']),
  )
  assert.equal(trimModule.reportFile(okFile), false)
  assert.equal(state.logs.length, 1)
  assert.match(state.logs[0]!, /vowen block \d+\/\d+ bytes \(ok\)\.$/)

  resetLogs()
  const overFile = path.join(dir, 'over.md')
  const fatBullet = `- ${'A'.repeat(16_000)}; ${'B'.repeat(16_000)}. [guide](docs/vowen/agents.md/guide.md)`
  writeTempFile(overFile, makeVowenDoc([fatBullet]))
  assert.equal(trimModule.reportFile(overFile), true)
  assert.equal(state.warns.length, 1)
  assert.match(
    state.warns[0]!,
    /over by \d+; 1 clause-trim\(s\) would fit it\./,
  )
})

test('main reports without --apply and sets exitCode 1 when a block is over cap', t => {
  const [rootAgents, templateAgents] = trimModule.claudeMdFiles(tempRoot)
  t.after(() => {
    rmSync(rootAgents!, { force: true })
    rmSync(path.join(tempRoot, 'template'), { force: true, recursive: true })
  })

  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })

  // Under cap: exitCode stays undefined/unchanged.
  resetLogs()
  writeTempFile(
    rootAgents!,
    makeVowenDoc(['- Compact rule. [guide](docs/vowen/agents.md/guide.md)']),
  )
  writeTempFile(
    templateAgents!,
    makeVowenDoc(['- Compact rule. [guide](docs/vowen/agents.md/guide.md)']),
  )
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  trimModule.main()
  assert.equal(process.exitCode, undefined)
  assert.equal(state.logs.length, 2)
  assert.equal(state.warns.length, 0)

  // Over cap: sets exitCode = 1.
  resetLogs()
  const fatBullet = `- ${'C'.repeat(16_000)}; ${'D'.repeat(16_000)}. [guide](docs/vowen/agents.md/guide.md)`
  writeTempFile(rootAgents!, makeVowenDoc([fatBullet]))
  process.argv = ['node', SCRIPT_PATH]
  process.exitCode = undefined
  trimModule.main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.warns.length, 1)
})

test('main --apply reports no-op when clean, and logs normalized and trimmed lines when dirty', t => {
  const [rootAgents, templateAgents] = trimModule.claudeMdFiles(tempRoot)
  t.after(() => {
    rmSync(rootAgents!, { force: true })
    rmSync(path.join(tempRoot, 'template'), { force: true, recursive: true })
  })

  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  // Nothing to trim.
  resetLogs()
  writeTempFile(
    rootAgents!,
    makeVowenDoc(['- Clean rule. [guide](docs/vowen/agents.md/guide.md)']),
  )
  process.argv = ['node', SCRIPT_PATH, '--apply']
  trimModule.main()
  assert.deepEqual(state.logs, [
    'trim-claude-md: nothing to trim (every block under cap).',
  ])
  assert.equal(state.infos.length, 0)

  // One file only normalized (no lossy trims); second file only lossy-trimmed (not normalized).
  resetLogs()
  writeTempFile(
    rootAgents!,
    makeVowenDoc([
      '- Trailing spaces   ',
      '',
      '',
      '- Another rule. [guide](docs/vowen/agents.md/guide.md)',
    ]),
  )
  const fatBullet = `- ${'E'.repeat(16_000)}; ${'F'.repeat(16_000)}. [guide](docs/vowen/agents.md/guide.md)`
  writeTempFile(templateAgents!, makeVowenDoc([fatBullet]))

  process.argv = ['node', SCRIPT_PATH, '--apply']
  trimModule.main()

  assert.equal(state.infos.length, 2)
  assert.match(state.infos[0]!, /^AGENTS\.md: normalized \(non-lossy/)
  assert.match(
    state.infos[1]!,
    /template\/base\/universal\/AGENTS\.md L2: trimmed last clause of the fattest bullet$/,
  )
  assert.doesNotMatch(readFileSync(templateAgents!, 'utf8'), /F{100}/)
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-trim-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'trim-claude-md.mts')

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/trim-claude-md\.mts/,
  )
})
