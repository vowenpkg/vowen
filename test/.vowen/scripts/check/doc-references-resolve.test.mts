import assert from 'node:assert/strict'
import {
  chmodSync,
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
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const defaultRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-doc-refs-'))

const MOCK_KEY = Symbol.for('vowen.test.docReferencesResolve')
const mockState = {
  debugs: [] as Array<[string, string]>,
  errors: [] as string[],
  fails: [] as string[],
  repoRoot: defaultRepoRoot,
  runMainCalls: [] as Array<{ fn: () => void; meta: ScriptMeta }>,
  setRepoRoot: undefined as ((value: string) => void) | undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/doc-references-resolve.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:drr-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.docReferencesResolve')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:drr-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.docReferencesResolve')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:drr-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.docReferencesResolve')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:drr-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:drr-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.docReferencesResolve')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:drr-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:drr-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:drr-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:drr-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:drr-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { isVowenOwnedRef, lineIsCrossRepoExempt, main, scanDoc, scanRepo } =
  await import('../../../../.vowen/scripts/check/doc-references-resolve.mts')

const originalArgv = process.argv
const originalExitCode = process.exitCode

afterEach(() => {
  process.argv = originalArgv
  process.exitCode = originalExitCode
  mockState.debugs = []
  mockState.errors = []
  mockState.fails = []
  mockState.setRepoRoot!(defaultRepoRoot)
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(defaultRepoRoot, { force: true, recursive: true })
})

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-drr-repo-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): string {
  const fullPath = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
  return fullPath
}

describe('isVowenOwnedRef', () => {
  it('matches vowen-owned prefixes and rejects host-repo paths', () => {
    assert.equal(isVowenOwnedRef('.vowen/scripts/check/foo.mts'), true)
    assert.equal(isVowenOwnedRef('scripts/repo/sync.mts'), true)
    assert.equal(isVowenOwnedRef('.claude/hooks/run.mjs'), true)
    assert.equal(isVowenOwnedRef('scripts/test262.mts'), false)
    assert.equal(isVowenOwnedRef('test/runner.mts'), false)
    assert.equal(isVowenOwnedRef(''), false)
  })
})

describe('lineIsCrossRepoExempt', () => {
  it('recognizes inline, preceding-line, and blank-separated opt-out markers', () => {
    const inlineLines = [
      'node scripts/repo/sync.mts # oxlint-disable-line socket/no-cross-repo-path',
    ]
    assert.equal(lineIsCrossRepoExempt(inlineLines, 0), true)

    const nextLine = [
      '# oxlint-disable-next-line socket/no-cross-repo-path',
      'node scripts/repo/sync.mts',
    ]
    assert.equal(lineIsCrossRepoExempt(nextLine, 1), true)

    const blankSeparated = [
      '<!-- oxlint-disable-next-line socket/no-cross-repo-path -->',
      '',
      '   ',
      'node scripts/repo/sync.mts',
    ]
    assert.equal(lineIsCrossRepoExempt(blankSeparated, 3), true)
  })

  it('returns false when no marker precedes the line without non-blank interruption', () => {
    const interrupted = [
      '# oxlint-disable-next-line socket/no-cross-repo-path',
      'some other command',
      '',
      'node scripts/repo/sync.mts',
    ]
    assert.equal(lineIsCrossRepoExempt(interrupted, 3), false)
    assert.equal(
      lineIsCrossRepoExempt(['', 'node scripts/repo/sync.mts'], 1),
      false,
    )
    assert.equal(
      lineIsCrossRepoExempt(['node scripts/repo/sync.mts'], 0),
      false,
    )
    assert.equal(lineIsCrossRepoExempt(['only one line'], 5), false)
  })
})

describe('scanDoc', () => {
  it('finds missing vowen-owned script references across prose, tables, and CRLF', t => {
    const repoRoot = makeTempRepo(t)
    writeRepoFile(repoRoot, '.vowen/scripts/exists.mts', '')
    writeRepoFile(repoRoot, '.claude/hooks/ok.mjs', '')

    const doc = [
      '# Skill guide',
      'Run `node .vowen/scripts/exists.mts` or `node scripts/host-only.mts`.',
      'Skip `node -e "console.log(1)"` and `node --version`.',
      '<!-- oxlint-disable-next-line socket/no-cross-repo-path -->',
      '',
      'Run `node scripts/repo/cross-repo.mts`',
      '| `node .claude/hooks/ok.mjs` | `node .vowen/scripts/missing-a.mts` | `node scripts/repo/missing-b.mts` |',
    ].join('\r\n')

    const hits = scanDoc('.claude/skills/demo/SKILL.md', doc, repoRoot)
    assert.deepEqual(hits, [
      {
        doc: '.claude/skills/demo/SKILL.md',
        line: 7,
        scriptPath: '.vowen/scripts/missing-a.mts',
      },
      {
        doc: '.claude/skills/demo/SKILL.md',
        line: 7,
        scriptPath: 'scripts/repo/missing-b.mts',
      },
    ])
  })
})

describe('scanRepo', () => {
  it('handles missing doc roots cleanly', t => {
    const emptyRepo = makeTempRepo(t)
    assert.deepEqual(scanRepo(emptyRepo), [])
  })

  it('walks skills and commands while skipping dotfiles, node_modules, dangling symlinks, and unreadable files', t => {
    const repoRoot = makeTempRepo(t)
    writeRepoFile(repoRoot, '.vowen/scripts/ok.mts', '')

    // Valid skill and command docs (one clean, two with missing refs)
    writeRepoFile(
      repoRoot,
      '.claude/skills/alpha/SKILL.md',
      'Run `node .vowen/scripts/ok.mts`\n',
    )
    writeRepoFile(
      repoRoot,
      '.claude/skills/beta/SKILL.md',
      'Run `node .vowen/scripts/missing-skill.mts`\n',
    )
    writeRepoFile(
      repoRoot,
      '.claude/skills/beta/README.md',
      'Ignored `node .vowen/scripts/ignored.mts`\n',
    )
    writeRepoFile(
      repoRoot,
      '.claude/commands/group/cmd.md',
      'Run `node .claude/missing-cmd.mts`\n',
    )
    writeRepoFile(
      repoRoot,
      '.claude/commands/group/notes.txt',
      'Ignored `node .vowen/scripts/ignored.mts`\n',
    )

    // Ignored directories
    writeRepoFile(
      repoRoot,
      '.claude/skills/node_modules/pkg/SKILL.md',
      'Run `node .vowen/scripts/ignored-nm.mts`\n',
    )
    writeRepoFile(
      repoRoot,
      '.claude/commands/.hidden/skip.md',
      'Run `node .vowen/scripts/ignored-dot.mts`\n',
    )

    // Dangling symlink triggers statSync catch in walkDocs
    symlinkSync(
      path.join(repoRoot, 'does-not-exist'),
      path.join(repoRoot, '.claude/commands/dangling.md'),
    )

    // Unreadable file triggers readFileSync catch in scanRepo
    const unreadable = writeRepoFile(
      repoRoot,
      '.claude/commands/unreadable.md',
      'Run `node .vowen/scripts/unreadable.mts`\n',
    )
    chmodSync(unreadable, 0o000)
    let hits
    try {
      hits = scanRepo(repoRoot)
    } finally {
      chmodSync(unreadable, 0o644)
    }
    assert.deepEqual(hits, [
      {
        doc: path.join('.claude', 'skills', 'beta', 'SKILL.md'),
        line: 1,
        scriptPath: '.vowen/scripts/missing-skill.mts',
      },
      {
        doc: path.join('.claude', 'commands', 'group', 'cmd.md'),
        line: 1,
        scriptPath: '.claude/missing-cmd.mts',
      },
    ])
  })
})

describe('main and entrypoint wiring', () => {
  it('registers SCRIPT_META with runMain at import time', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    const call = mockState.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /skill and command docs/)
    assert.match(call.meta.help, /--quiet/)
  })

  it('passes cleanly via runMain callback and suppresses debug output with --quiet', t => {
    const cleanRoot = makeTempRepo(t)
    writeRepoFile(cleanRoot, '.vowen/scripts/real.mts', '')
    writeRepoFile(
      cleanRoot,
      '.claude/skills/ok/SKILL.md',
      'Run `node .vowen/scripts/real.mts`\n',
    )
    mockState.setRepoRoot!(cleanRoot)

    process.argv = ['node', 'doc-references-resolve.mts']
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, originalExitCode)
    assert.deepEqual(mockState.debugs, [
      [
        'vowen:check',
        '[check-doc-references-resolve] every node-script reference in skill/command docs resolves.',
      ],
    ])

    mockState.debugs = []
    process.argv = ['node', 'doc-references-resolve.mts', '--quiet']
    main()
    assert.equal(mockState.debugs.length, 0)
    assert.equal(process.exitCode, originalExitCode)
  })

  it('reports missing references and sets exitCode 1', t => {
    const badRoot = makeTempRepo(t)
    writeRepoFile(
      badRoot,
      '.claude/commands/broken.md',
      'Run `node .vowen/scripts/ghost.mts`\n',
    )
    mockState.setRepoRoot!(badRoot)

    process.argv = ['node', 'doc-references-resolve.mts']
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 2)
    assert.match(
      mockState.fails[0]!,
      /skill\/command docs reference scripts that do not exist/,
    )
    assert.match(
      mockState.fails[1]!,
      /\.claude\/commands\/broken\.md:1 → node \.vowen\/scripts\/ghost\.mts \(file not found\)/,
    )
    assert.equal(mockState.errors.length, 1)
    assert.match(mockState.errors[0]!, /rots silently/)
  })
})
