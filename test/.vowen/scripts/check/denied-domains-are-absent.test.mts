import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test, { after, afterEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  DENIED_DOMAINS,
  DENIED_FILENAMES,
  IOC_CITATION_MARKER,
  TAZE_FAST_NPM_META_HOST,
} from '../../../../packages/ai/catalog/hooks/vowen/_shared/denied-domains.mts'

interface DeniedMockState {
  files: Map<string, string>
  gitResult: { status: number | null; stdout: string | null | undefined }
  isMainModule: (importMetaUrl: string) => boolean
  loggerCalls: Array<{ level: string; message: string }>
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  unreadableFiles: Set<string>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/denied-domains-are-absent.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.deniedDomainsAreAbsent.mocks')

const state: DeniedMockState = {
  files: new Map(),
  gitResult: { status: 0, stdout: '' },
  isMainModule: () => true,
  loggerCalls: [],
  runMainCalls: [],
  unreadableFiles: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.deniedDomainsAreAbsent.mocks')]
export function existsSync(filePath) {
  const key = String(filePath).replaceAll('\\\\', '/')
  return state.files.has(key) || state.unreadableFiles.has(key)
}
export function readFileSync(filePath) {
  const key = String(filePath).replaceAll('\\\\', '/')
  if (state.unreadableFiles.has(key)) {
    throw new Error('EACCES: unreadable')
  }
  if (!state.files.has(key)) {
    throw new Error('ENOENT: missing')
  }
  return state.files.get(key)
}
`)

const GIT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.deniedDomainsAreAbsent.mocks')]
export function gitSync() {
  return state.gitResult
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.deniedDomainsAreAbsent.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.deniedDomainsAreAbsent.mocks')]
export function isMainModule(importMetaUrl) {
  return state.isMainModule(importMetaUrl)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.deniedDomainsAreAbsent.mocks')]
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
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: GIT_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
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
})

const mod =
  await import('../../../../.vowen/scripts/check/denied-domains-are-absent.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  state.files.clear()
  state.unreadableFiles.clear()
  state.gitResult = { status: 0, stdout: '' }
  state.loggerCalls = []
  process.exitCode = originalExitCode
})

const DENIED_HOST = DENIED_DOMAINS.find(
  entry => entry.host !== TAZE_FAST_NPM_META_HOST,
)!.host
const DENIED_FILENAME = DENIED_FILENAMES[0]!.name

test('isEgressSurface identifies workflows, fetch-allowlist, and lock.yml files', () => {
  assert.equal(mod.isEgressSurface('.github/workflows/ci.yml'), true)
  assert.equal(mod.isEgressSurface('.config/vowen/fetch-allowlist.json'), true)
  assert.equal(mod.isEgressSurface('.github/workflows/ci.lock.yml'), true)
  assert.equal(mod.isEgressSurface('nested/agent.lock.yml'), true)
  assert.equal(mod.isEgressSurface('src/index.mts'), false)
  assert.equal(mod.isEgressSurface('docs/security.md'), false)
})

test('isIocCitationDoc requires non-egress docs markdown with explicit marker', () => {
  const withMarker = `<!-- ${IOC_CITATION_MARKER} -->\n${DENIED_HOST}\n`
  assert.equal(mod.isIocCitationDoc('docs/advisory.md', withMarker), true)
  assert.equal(
    mod.isIocCitationDoc('nested/docs/sub/advisory.md', withMarker),
    true,
  )
  assert.equal(mod.isIocCitationDoc('docs/advisory.md', DENIED_HOST), false)
  assert.equal(mod.isIocCitationDoc('README.md', withMarker), false)
  assert.equal(
    mod.isIocCitationDoc('.github/workflows/ci.yml', withMarker),
    false,
  )
})

test('collectAllowDomains parses all allowDomains string arrays', () => {
  const text = [
    '"allowDomains": ["example.com", "sub.\\"quoted\\".org"]',
    'other: true',
    '"allowDomains": []',
    '"allowDomains": ["third.net"]',
  ].join('\n')
  assert.deepEqual(mod.collectAllowDomains(text), [
    'example.com',
    'sub.\\"quoted\\".org',
    'third.net',
  ])
  assert.deepEqual(mod.collectAllowDomains('no allowlist here'), [])
})

test('scanFile honors exemptions, catches domain/filename IOCs, and checks egress grants', () => {
  // Globally exempt paths
  assert.deepEqual(
    mod.scanFile('.claude/hooks/vowen/_shared/denied-domains.mts', DENIED_HOST),
    [],
  )
  assert.deepEqual(mod.scanFile('CHANGELOG.md', DENIED_HOST), [])
  assert.deepEqual(
    mod.scanFile('.claude/hooks/vowen/_dist/bundle.mjs', DENIED_HOST),
    [],
  )

  // IOC citation doc exemption
  assert.deepEqual(
    mod.scanFile(
      'docs/advisory.md',
      `<!-- ${IOC_CITATION_MARKER} -->\n${DENIED_HOST}\n${DENIED_FILENAME}\n`,
    ),
    [],
  )

  // Per-entry exemptPathRe applies on non-egress files, not on egress surfaces
  assert.deepEqual(
    mod.scanFile('patches/taze@1.0.0.patch', TAZE_FAST_NPM_META_HOST),
    [],
  )
  const egressTaze = mod.scanFile(
    '.github/workflows/ci.yml',
    `url: https://${TAZE_FAST_NPM_META_HOST}`,
  )
  assert.equal(egressTaze.length, 1)
  assert.match(egressTaze[0]!, /EGRESS surface/)

  // Non-egress domain + filename IOC findings
  const nonEgressFindings = mod.scanFile(
    'src/bad.ts',
    `const a = '${DENIED_HOST}'\nconst b = '${DENIED_FILENAME}'\n`,
  )
  assert.equal(nonEgressFindings.length, 2)
  assert.match(nonEgressFindings[0]!, /references a vowen-DENIED domain\./)
  assert.match(nonEgressFindings[1]!, /vowen-DENIED filename IOC/)

  // Wildcard egress grant catching denied domain without literal host
  const grantFindings = mod.scanFile(
    '.config/vowen/fetch-allowlist.json',
    JSON.stringify({ allowDomains: ['*.go2cloud.org'] }),
  )
  assert.equal(grantFindings.length, 1)
  assert.match(grantFindings[0]!, /egress grant `\*\.go2cloud\.org` covers/)
})

test('trackedFiles parses NUL-delimited git output and handles failures', () => {
  state.gitResult = { status: 1, stdout: 'ignored\0' }
  assert.deepEqual(mod.trackedFiles('.'), [])

  state.gitResult = { status: 0, stdout: undefined }
  assert.deepEqual(mod.trackedFiles('.'), [])

  state.gitResult = { status: 0, stdout: 'a.mts\0\0b.mts\0' }
  assert.deepEqual(mod.trackedFiles('.'), ['a.mts', 'b.mts'])
})

test('main skips missing/unreadable files and reports clean, singular, and plural violations', () => {
  // Clean tree with missing and unreadable tracked entries
  state.gitResult = {
    status: 0,
    stdout: 'missing.mts\0unreadable.mts\0clean.mts\0',
  }
  state.unreadableFiles.add('unreadable.mts')
  state.files.set('clean.mts', 'export const ok = true\n')

  process.exitCode = 0
  mod.main()
  assert.equal(process.exitCode, 0)
  assert.deepEqual(state.loggerCalls, [
    {
      level: 'log',
      message:
        'denied domains are absent: no tracked file references one, no egress grant covers one.',
    },
  ])

  // Single violation -> singular message
  state.loggerCalls = []
  state.files.set('clean.mts', `https://${DENIED_HOST}\n`)
  mod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'fail').length,
    1,
  )
  assert.match(
    state.loggerCalls.filter(call => call.level === 'error')[1]!.message,
    /^1 denied-domain violation\./,
  )

  // Multiple violations -> plural message
  state.loggerCalls = []
  state.gitResult = { status: 0, stdout: 'clean.mts\0' }
  state.files.set('clean.mts', `${DENIED_HOST}\n${DENIED_FILENAME}\n`)
  process.exitCode = 0
  mod.main()
  assert.equal(process.exitCode, 1)
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'fail').length,
    2,
  )
  assert.match(
    state.loggerCalls.filter(call => call.level === 'error')[1]!.message,
    /^2 denied-domain violations\./,
  )
})

test('entrypoint registers runMain and CLI responds to --describe', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'checks no tracked file or egress grant carries a denied domain or IOC filename',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /denied-domains-are-absent\.mts/)

  state.gitResult = { status: 0, stdout: '' }
  process.exitCode = 0
  entry.fn()
  assert.equal(process.exitCode, 0)

  const cliResult = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(cliResult.status, 0, cliResult.stderr)
  assert.match(cliResult.stdout, /denied domain or IOC filename/)
})
