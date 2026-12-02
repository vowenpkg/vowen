import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'
import {
  IDENTITY_ALLOW_FILE,
  IDENTITY_ALLOW_LINE,
  IDENTITY_FIX,
  PLACEHOLDER_REAL_EMAIL,
  PLACEHOLDER_REAL_LOGIN,
  PLACEHOLDER_REAL_NAME,
} from '../../../../.vowen/scripts/test-support/fictional-identities.mts'

interface IdentityMockState {
  args: string[]
  collectedFiles: string[]
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  gitResults: Array<{ status: number | null; stdout: string | Buffer }>
  groupDepth: number
  infos: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.testIdentitiesAreFictional')
const state: IdentityMockState = {
  args: [],
  collectedFiles: [],
  debugs: [],
  errors: [],
  fails: [],
  gitResults: [],
  groupDepth: 0,
  infos: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/test-identities-are-fictional.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:identities-git' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:identities-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:identities-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:identities-debug' }
      }
      if (specifier === './fixture-names-are-descriptive.mts') {
        return { shortCircuit: true, url: 'mock:identities-collect' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:identities-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:identities-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:identities-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testIdentitiesAreFictional')]
          export function gitSync() {
            return s.gitResults.shift() ?? { status: 1, stdout: '' }
          }
        `,
      }
    }
    if (url === 'mock:identities-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testIdentitiesAreFictional')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:identities-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testIdentitiesAreFictional')]
          export function getScriptArgs() {
            return s.args
          }
          export function getScriptLogger() {
            return {
              info: msg => s.infos.push(msg),
              log: msg => s.infos.push(msg),
              warn: msg => s.errors.push(msg),
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
              group: () => { s.groupDepth += 1 },
              groupEnd: () => { s.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:identities-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testIdentitiesAreFictional')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:identities-collect') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testIdentitiesAreFictional')]
          export function collectTestFiles() {
            return s.collectedFiles
          }
        `,
      }
    }
    if (url === 'mock:identities-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.testIdentitiesAreFictional')].isMain
          }
        `,
      }
    }
    if (url === 'mock:identities-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.testIdentitiesAreFictional')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  gitIdentityValues,
  isLineStartFileReference,
  isReservedEmailDomain,
  isUrlAuthority,
  isVersionShapedDomain,
  main,
  scannableIdentityLines,
  scanEmailDomains,
  scanFilesForRealIdentities,
  scanPersonNames,
} =
  await import('../../../../.vowen/scripts/check/test-identities-are-fictional.mts')

const ORIGINAL_ARGV = process.argv.slice()

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-identities-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeTestFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

afterEach(() => {
  state.args = []
  state.collectedFiles = []
  state.debugs = []
  state.errors = []
  state.fails = []
  state.gitResults = []
  state.groupDepth = 0
  state.infos = []
  state.setRepoRoot?.('')
  process.argv = ORIGINAL_ARGV.slice()
  process.exitCode = undefined
})

describe('test-identities-are-fictional helpers', () => {
  it('registers entrypoint with runMain when loaded as main module', t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    state.collectedFiles = []
    state.gitResults = [
      { status: 1, stdout: '' },
      { status: 1, stdout: '' },
    ]
    process.argv = ['node', 'test-identities-are-fictional.mts', '--quiet']

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.equal(state.runMainCalls[0]?.fn(), 0)
  })

  it('reads string and Buffer git config values in gitIdentityValues', () => {
    state.gitResults = [
      { status: 0, stdout: 'Fixture Me\n' },
      { status: 0, stdout: Buffer.from(`${PLACEHOLDER_REAL_EMAIL}\n`) },
    ]
    assert.deepEqual(gitIdentityValues('/tmp/example-repo'), [
      'Fixture Me\n',
      `${PLACEHOLDER_REAL_EMAIL}\n`,
    ])

    state.gitResults = [
      { status: 1, stdout: '' },
      { status: 0, stdout: 'octocat' },
    ]
    assert.deepEqual(gitIdentityValues('/tmp/example-repo'), ['octocat'])
  })

  it('splits lines or returns empty on allow-file marker in scannableIdentityLines', () => {
    assert.deepEqual(scannableIdentityLines('one\r\ntwo\nthree'), [
      'one',
      'two',
      'three',
    ])
    assert.deepEqual(
      scannableIdentityLines(`// ${IDENTITY_ALLOW_FILE}\nauthorName: 'x'`),
      [],
    )
  })

  it('detects URL authorities vs email addresses in isUrlAuthority', () => {
    const httpsLine = `const url = 'https://user@${'host.org'}/repo'`
    const httpsMatch = `user@${'host.org'}`
    assert.equal(
      isUrlAuthority(httpsLine, httpsLine.indexOf(httpsMatch), httpsMatch),
      true,
    )

    const scpLine = `const remote = 'git@${'host.org'}:owner/repo.git'`
    const scpMatch = `git@${'host.org'}`
    assert.equal(
      isUrlAuthority(scpLine, scpLine.indexOf(scpMatch), scpMatch),
      true,
    )

    const mailLine = `const addr = 'user@${'host.org'}'`
    assert.equal(
      isUrlAuthority(mailLine, mailLine.indexOf(httpsMatch), httpsMatch),
      false,
    )
  })

  it('detects escaped newline file references in isLineStartFileReference', () => {
    const nonNLine = `admin@${'host.org'}`
    assert.equal(isLineStartFileReference(nonNLine, 0, nonNLine), false)

    const escapedNewline = `\\n@${'host.org'}`
    assert.equal(
      isLineStartFileReference(escapedNewline, 1, `n@${'host.org'}`),
      true,
    )

    const doubleEscaped = `\\\\n@${'host.org'}`
    assert.equal(
      isLineStartFileReference(doubleEscaped, 2, `n@${'host.org'}`),
      false,
    )
  })

  it('distinguishes version-shaped domains from hostnames', () => {
    assert.equal(isVersionShapedDomain('4.0.0.patch'), true)
    assert.equal(isVersionShapedDomain('mail.example.com'), false)
  })

  it('matches reserved email domains and their subdomains case-insensitively', () => {
    assert.equal(isReservedEmailDomain('EXAMPLE.COM'), true)
    assert.equal(isReservedEmailDomain('mail.example.org'), true)
    assert.equal(isReservedEmailDomain(`not-reserved.${'org'}`), false)
    assert.equal(isReservedEmailDomain(`myexample.${'com'}`), false)
  })
})

describe('scanPersonNames and scanEmailDomains', () => {
  it('flags non-fictional person names and honours allow markers', () => {
    const content = [
      `// ${IDENTITY_ALLOW_LINE} authorName: '${PLACEHOLDER_REAL_NAME}'`,
      `const a = { author_name: 'Jane Doe', committerName: 'octocat' }`,
      `const b = { fullName: 'Jane Doe', realName: '${PLACEHOLDER_REAL_NAME}' }`,
      `const c = { authorName: '${PLACEHOLDER_REAL_NAME}', realName: 'Another Nonfictional' }`,
    ].join('\n')

    const findings = scanPersonNames(content)
    assert.equal(findings.length, 2)
    assert.equal(findings[0]?.identity, 'person-name')
    assert.equal(findings[0]?.lineNumber, 3)
    assert.equal(findings[1]?.lineNumber, 4)
  })

  it('flags non-reserved email domains while skipping allowed shapes', () => {
    const nonReserved = `member@${'registrable-domain.org'}`
    const content = [
      `// ${IDENTITY_ALLOW_LINE} ${nonReserved}`,
      `const ok = '${PLACEHOLDER_REAL_EMAIL}'`,
      `const patch = 'patches/pkg@4.0.0.patch'`,
      `const ref = '\\n@${'registrable-domain.org'}'`,
      `const remote = 'git@${'registrable-domain.org'}:owner/repo.git'`,
      `const mixed = 'ok@example.com and ${nonReserved} and second@${'registrable-domain.org'}'`,
    ].join('\n')

    const findings = scanEmailDomains(content)
    assert.equal(findings.length, 1)
    assert.equal(findings[0]?.identity, 'email-domain')
    assert.equal(findings[0]?.lineNumber, 6)
  })
})

describe('scanFilesForRealIdentities and main', () => {
  it('scans files across all three tiers and ignores unreadable files', t => {
    const root = makeTempDir(t)
    writeTestFile(
      path.join(root, 'test/clean.test.mts'),
      `export const user = { login: 'octocat', authorName: 'Jane Doe', email: 'jane@example.com' }\n`,
    )
    writeTestFile(
      path.join(root, 'test/dirty.test.mts'),
      [
        `const login = '${PLACEHOLDER_REAL_LOGIN}'`,
        `const authorName = '${PLACEHOLDER_REAL_NAME}'`,
        `const email = 'user@${'registrable-domain.org'}'`,
      ].join('\n'),
    )

    const result = scanFilesForRealIdentities(
      root,
      ['test/missing.test.mts', 'test/clean.test.mts', 'test/dirty.test.mts'],
      [PLACEHOLDER_REAL_LOGIN],
    )

    assert.deepEqual(result.report, [
      'test/dirty.test.mts:1 — names a real identity, not a fixture',
      'test/dirty.test.mts:2 — names a real person, not a fictional one, not a fixture',
      'test/dirty.test.mts:3 — mails a domain that is not reserved, not a fixture',
    ])
  })

  it('runs main with collected files, no git identity, and logs debug on clean pass', t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    writeTestFile(
      path.join(root, 'test/sample.test.mts'),
      `export const login = 'octocat'\n`,
    )
    state.collectedFiles = ['test/sample.test.mts']
    state.gitResults = [
      { status: 1, stdout: '' },
      { status: 1, stdout: '' },
    ]
    process.argv = ['node', 'test-identities-are-fictional.mts']

    const code = main()
    assert.equal(code, 0)
    assert.equal(state.infos.length, 1)
    assert.match(state.infos[0]!, /no git identity to compare against/)
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]?.[0], 'vowen:check')
  })

  it('runs main with explicit paths and --quiet flag on clean pass', t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    writeTestFile(
      path.join(root, 'test/beta.test.mts'),
      `export const login = 'octocat'\n`,
    )
    state.args = ['test/beta.test.mts', '--quiet']
    state.gitResults = [
      { status: 1, stdout: '' },
      { status: 1, stdout: '' },
    ]
    process.argv = ['node', 'test-identities-are-fictional.mts', '--quiet']

    const code = main()
    assert.equal(code, 0)
    assert.equal(state.infos.length, 0)
    assert.equal(state.debugs.length, 0)
  })

  it('reports failures and sets exitCode 1 when findings are present', t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    writeTestFile(
      path.join(root, 'test/leak.test.mts'),
      `const authorName = '${PLACEHOLDER_REAL_NAME}'\n`,
    )
    state.args = ['test\\leak.test.mts']
    state.gitResults = [
      { status: 0, stdout: 'Fixture Me' },
      { status: 0, stdout: `${PLACEHOLDER_REAL_LOGIN}@example.com` },
    ]
    process.argv = ['node', 'test-identities-are-fictional.mts']

    const code = main()
    assert.equal(code, 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.groupDepth, 0)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /test fixtures name a real identity/)
    assert.equal(state.errors.length, 3)
    assert.match(state.errors[0]!, /^test\/leak\.test\.mts:1 —/)
    assert.equal(state.errors[1], IDENTITY_FIX)
    assert.match(state.errors[2]!, new RegExp(IDENTITY_ALLOW_LINE))
  })
})
