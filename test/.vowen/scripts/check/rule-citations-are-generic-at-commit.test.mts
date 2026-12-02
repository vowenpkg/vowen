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
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface RuleCitationsMockState {
  debugCalls: Array<{ ns: string; msg: string }>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.ruleCitationsAreGenericAtCommit')
const state: RuleCitationsMockState = {
  debugCalls: [],
  errors: [],
  fails: [],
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
  path.join(SCRIPTS_DIR, 'check/rule-citations-are-generic-at-commit.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:rule-citations-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:rule-citations-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:rule-citations-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:rule-citations-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:rule-citations-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:rule-citations-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.ruleCitationsAreGenericAtCommit')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:rule-citations-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.ruleCitationsAreGenericAtCommit')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              error: msg => s.errors.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:rule-citations-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.ruleCitationsAreGenericAtCommit')]
          export function debugNs(ns, msg) {
            s.debugCalls.push({ ns, msg })
          }
        `,
      }
    }
    if (url === 'mock:rule-citations-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.ruleCitationsAreGenericAtCommit')].isMain
          }
        `,
      }
    }
    if (url === 'mock:rule-citations-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.ruleCitationsAreGenericAtCommit')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { isExempt, main, scanRepo } =
  await import('../../../../.vowen/scripts/check/rule-citations-are-generic-at-commit.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-rule-citations-'))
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

afterEach(() => {
  state.debugCalls = []
  state.errors = []
  state.fails = []
  process.exitCode = undefined
})

describe('rule-citations-are-generic-at-commit', () => {
  it('registers entrypoint with runMain when loaded as main module', t => {
    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    state.runMainCalls[0]?.fn()
    assert.equal(process.exitCode, undefined)
  })

  it('isExempt identifies self-exempt fragments across path separators', () => {
    assert.equal(
      isExempt('.claude/hooks/vowen/_shared/dated-citation.mts'),
      true,
    )
    assert.equal(
      isExempt(
        '.claude\\hooks\\vowen\\rule-citations-are-generic-at-edit\\README.md',
      ),
      true,
    )
    assert.equal(
      isExempt('.vowen/scripts/check/rule-citations-are-generic-at-commit.mts'),
      true,
    )
    assert.equal(isExempt('.claude/skills/foo/SKILL.md'), false)
    assert.equal(isExempt('CLAUDE.md'), false)
  })

  it('scanRepo skips missing dirs, SKIP_DIRS, dangling symlinks, non-rule markdown, exempt files, and unreadable files', t => {
    const missing = path.join(makeTempDir(t), 'does-not-exist')
    assert.deepEqual(scanRepo(missing), [])

    const repo = makeTempDir(t)
    // Non-.md file and non-rule-prose .md file are ignored.
    writeRepoFile(repo, 'notes.txt', '**Why:** incident on 2026-06-07\n')
    writeRepoFile(repo, 'README.md', '**Why:** incident on 2026-06-07\n')
    // SKIP_DIRS entry is ignored even if it holds a rule-prose surface.
    writeRepoFile(
      repo,
      'node_modules/.claude/skills/dep/SKILL.md',
      '**Why:** incident on 2026-06-07\n',
    )
    // Self-exempt rule-prose surface is skipped.
    writeRepoFile(
      repo,
      '.claude/hooks/vowen/rule-citations-are-generic-at-edit/README.md',
      '**Why:** incident on 2026-06-07\n',
    )
    // Dangling symlink triggers statSync catch in collectMarkdownFiles.
    symlinkSync(
      path.join(repo, 'nonexistent-target.md'),
      path.join(repo, 'dangling.md'),
    )
    // Unreadable rule-prose file triggers readFileSync catch in scanRepo.
    const unreadable = writeRepoFile(
      repo,
      '.claude/skills/locked/SKILL.md',
      '**Why:** incident on 2026-06-07\n',
    )
    chmodSync(unreadable, 0o000)

    // Valid generic rule prose produces no findings.
    writeRepoFile(
      repo,
      'CLAUDE.md',
      '**Why:** e.g. a sync that shipped without its reconciled lockfile.\n',
    )
    // Dated incident citation in rule prose produces a finding.
    writeRepoFile(
      repo,
      '.claude/skills/real/SKILL.md',
      'Line 1\n**Why:** regression on 2026-06-07 broke sync.\n',
    )

    const findings = scanRepo(repo)
    assert.equal(findings.length, 1)
    assert.deepEqual(findings[0], {
      file: path.join('.claude', 'skills', 'real', 'SKILL.md'),
      label: 'ISO date (YYYY-MM-DD)',
      line: 2,
      text: '**Why:** regression on 2026-06-07 broke sync.',
    })
  })

  it('main handles clean repo (default and --quiet) and dated findings', t => {
    const origArgv = process.argv
    t.after(() => {
      process.argv = origArgv
    })

    const repo = makeTempDir(t)
    state.setRepoRoot!(repo)
    writeRepoFile(repo, 'CLAUDE.md', '**Why:** timeless generic example.\n')

    // Clean without --quiet -> logs debugNs.
    process.argv = ['node', 'rule-citations-are-generic-at-commit.mts']
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]?.ns, 'vowen:check')
    assert.match(
      state.debugCalls[0]?.msg ?? '',
      /all rule citations are generic/,
    )

    // Clean with --quiet -> suppresses debugNs.
    state.debugCalls = []
    process.argv = [
      'node',
      'rule-citations-are-generic-at-commit.mts',
      '--quiet',
    ]
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.debugCalls, [])

    // Findings present -> logs fail + error and sets exitCode 1.
    writeRepoFile(
      repo,
      'CLAUDE.md',
      'Past incident at commit abc1234 broke the build.\n',
    )
    process.argv = ['node', 'rule-citations-are-generic-at-commit.mts']
    main()
    assert.equal(process.exitCode, 1)
    assert.match(state.fails[0] ?? '', /dated-incident citations in rule prose/)
    assert.match(state.fails[1] ?? '', /CLAUDE\.md:1 — commit SHA/)
    assert.match(state.errors[0] ?? '', /Past incident at commit abc1234/)
  })
})
