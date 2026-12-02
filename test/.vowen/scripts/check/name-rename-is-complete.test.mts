import assert from 'node:assert/strict'
import {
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

interface NameRenameMockState {
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.nameRenameIsComplete')
const state: NameRenameMockState = {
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
  path.join(SCRIPTS_DIR, 'check/name-rename-is-complete.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:name-rename-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:name-rename-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:name-rename-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:name-rename-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:name-rename-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nameRenameIsComplete')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:name-rename-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nameRenameIsComplete')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:name-rename-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.nameRenameIsComplete')].isMain
          }
        `,
      }
    }
    if (url === 'mock:name-rename-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.nameRenameIsComplete')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  collectRenameRecords,
  collectScanFiles,
  findIncompleteRenames,
  main,
  oldNameFileExists,
  oldNameReferenced,
} = await import('../../../../.vowen/scripts/check/name-rename-is-complete.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-name-rename-'))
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
  state.errors = []
  state.fails = []
  process.exitCode = undefined
})

describe('name-rename-is-complete', () => {
  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.match(
      state.runMainCalls[0]?.meta.help ?? '',
      /name-rename-is-complete\.mts/,
    )
  })

  it('collectScanFiles walks vowen dirs, skips build/node_modules/.git and dangling symlinks, and includes AGENTS.md', t => {
    const repo = makeTempDir(t)
    const script = writeRepoFile(repo, 'scripts/vowen/check/a.mts', '// ok\n')
    const hook = writeRepoFile(
      repo,
      '.claude/hooks/vowen/h/index.mts',
      '// hook\n',
    )
    const doc = writeRepoFile(
      repo,
      'docs/vowen/agents.md/guide.md',
      '# Guide\n',
    )
    const plugin = writeRepoFile(
      repo,
      '.config/oxlint-plugin/manifest.json',
      '{}',
    )
    const agents = writeRepoFile(repo, 'AGENTS.md', '# Agents\n')
    // Non-matching extension and skipped directories should be ignored.
    writeRepoFile(repo, 'scripts/vowen/notes.txt', 'ignored')
    writeRepoFile(repo, 'scripts/vowen/node_modules/pkg/a.mts', 'ignored')
    writeRepoFile(repo, 'scripts/vowen/.gitkeep', 'ignored')
    writeRepoFile(repo, 'scripts/repo/dist/out.mts', 'ignored')
    // Dangling symlink in scanned dir should be skipped without throwing.
    symlinkSync(
      path.join(repo, 'does-not-exist.mts'),
      path.join(repo, 'scripts/vowen/dangling.mts'),
    )

    const files = collectScanFiles(repo)
    assert.deepEqual(
      files.toSorted(),
      [script, hook, doc, plugin, agents].toSorted(),
    )
  })

  it('collectScanFiles omits AGENTS.md when absent and handles empty repo', t => {
    const repo = makeTempDir(t)
    assert.deepEqual(collectScanFiles(repo), [])
  })

  it('collectRenameRecords extracts markers and skips unreadable files', t => {
    const repo = makeTempDir(t)
    const f1 = writeRepoFile(
      repo,
      'scripts/vowen/new-check.mts',
      '// renamed-from: `old-check.mts`\n// renamed-from: socket/old-rule\n',
    )
    const missing = path.join(repo, 'scripts/vowen/missing.mts')
    const records = collectRenameRecords([f1, missing], repo)
    assert.deepEqual(records, [
      {
        file: path.join('scripts', 'vowen', 'new-check.mts'),
        oldName: 'old-check.mts',
      },
      {
        file: path.join('scripts', 'vowen', 'new-check.mts'),
        oldName: 'socket/old-rule',
      },
    ])
  })

  it('oldNameFileExists detects hook dir, lint rule, and vowen/repo scripts', t => {
    const repo = makeTempDir(t)
    assert.equal(oldNameFileExists(repo, 'absent-name'), false)

    writeRepoFile(repo, '.claude/hooks/vowen/old-hook/index.mts', '')
    assert.equal(oldNameFileExists(repo, 'old-hook'), true)

    writeRepoFile(repo, '.config/oxlint-plugin/rules/old-rule.mts', '')
    assert.equal(oldNameFileExists(repo, 'socket/old-rule'), true)

    writeRepoFile(repo, 'scripts/vowen/check/old-vowen-script.mts', '')
    assert.equal(oldNameFileExists(repo, 'old-vowen-script.mts'), true)

    writeRepoFile(repo, 'scripts/repo/old-repo-script.mts', '')
    assert.equal(oldNameFileExists(repo, 'old-repo-script'), true)
  })

  it('oldNameReferenced ignores renamed-from lines and unreadable files, and detects real references', t => {
    const repo = makeTempDir(t)
    const markerOnly = writeRepoFile(
      repo,
      'scripts/vowen/new-name.mts',
      '// renamed-from: old-name\n// nothing else here\n',
    )
    const missing = path.join(repo, 'missing.mts')
    assert.equal(oldNameReferenced([missing, markerOnly], 'old-name'), false)

    const refFile = writeRepoFile(
      repo,
      'docs/vowen/agents.md/guide.md',
      'Call old-name when checking.\n',
    )
    assert.equal(
      oldNameReferenced([markerOnly, refFile], 'socket/old-name.mts'),
      true,
    )
  })

  it('findIncompleteRenames reports live files and remaining references', t => {
    const repo = makeTempDir(t)
    const newFile = writeRepoFile(
      repo,
      'scripts/vowen/new-one.mts',
      '// renamed-from: live-old\n// renamed-from: ref-old\n// renamed-from: clean-old\n',
    )
    writeRepoFile(repo, 'scripts/vowen/live-old.mts', '// still here\n')
    const docFile = writeRepoFile(
      repo,
      'AGENTS.md',
      'Still mentions ref-old in docs.\n',
    )
    const files = [newFile, docFile]
    const records = collectRenameRecords(files, repo)
    const incomplete = findIncompleteRenames(records, files, repo)
    assert.equal(incomplete.length, 2)
    assert.match(incomplete[0]!.reason, /still exists as a live file/)
    assert.match(incomplete[1]!.reason, /still referenced/)
  })

  it('main sets exitCode 0 when no rename markers exist', t => {
    const repo = makeTempDir(t)
    writeRepoFile(repo, 'scripts/vowen/clean.mts', '// no marker\n')
    state.setRepoRoot!(repo)
    process.exitCode = 1
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.fails.length, 0)
  })

  it('main returns cleanly when all recorded renames are complete', t => {
    const repo = makeTempDir(t)
    writeRepoFile(
      repo,
      'scripts/vowen/new-check.mts',
      '// renamed-from: retired-check\n',
    )
    state.setRepoRoot!(repo)
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(state.fails.length, 0)
    assert.equal(state.errors.length, 0)
  })

  it('main logs failure and sets exitCode 1 via runMain callback when incomplete renames exist', t => {
    const repo = makeTempDir(t)
    writeRepoFile(
      repo,
      'scripts/vowen/new-check.mts',
      '// renamed-from: lingering-check\n',
    )
    writeRepoFile(repo, 'scripts/repo/lingering-check.mts', '// still exists\n')
    state.setRepoRoot!(repo)
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /1 half-finished rename/)
    assert.equal(state.errors.length, 2)
    assert.match(state.errors[0]!, /lingering-check/)
  })
})
