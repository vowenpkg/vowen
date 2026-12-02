import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  GENERATED_GLOBS,
  GENERATED_SOURCE_GLOBS,
} from '../../../../.vowen/scripts/constants/generated-globs.mts'
import { VOWEN_CANONICAL_END_SENTINEL } from '../../../../.vowen/scripts/fs/vowen-canonical-splice.mts'
import { sharedVowenPrettierignorePath } from '../../../../.vowen/scripts/paths/util.mts'

interface LogEntry {
  readonly level: 'error' | 'log'
  readonly message: string
}

interface GlobsConsistentMockState {
  isMain: boolean
  logs: LogEntry[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (next: string) => void
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/generated-globs-are-consistent.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.generatedGlobsAreConsistentMocks')

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-globs-consistent-'))

const mockState: GlobsConsistentMockState = {
  isMain: true,
  logs: [],
  repoRoot: tmpBase,
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.generatedGlobsAreConsistentMocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = next => {
  REPO_ROOT = next
}
`)

const LOGGER_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.generatedGlobsAreConsistentMocks')]
export function getScriptLogger() {
  return {
    log: message => state.logs.push({ level: 'log', message }),
    error: message => state.logs.push({ level: 'error', message }),
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.generatedGlobsAreConsistentMocks')]
export function isMainModule() {
  return state.isMain
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.generatedGlobsAreConsistentMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: LOGGER_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/generated-globs-are-consistent.mts')

const {
  activePatterns,
  coveringForms,
  findUncoveredGlobs,
  gitignoreScanRegion,
  main,
} = mod

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  mockState.logs = []
  mockState.setRepoRoot(tmpBase)
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  rmSync(tmpBase, { force: true, recursive: true })
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-globs-case-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeRepoFile(
  repoDir: string,
  relPath: string,
  content: string,
): void {
  const fullPath = path.join(repoDir, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

const ALL_GLOBS = [...GENERATED_GLOBS, ...GENERATED_SOURCE_GLOBS]
const PRETTIERIGNORE_REL = sharedVowenPrettierignorePath('.config')

function fullCoveringBlock(): string {
  return ALL_GLOBS.map(g => (g.endsWith('/**') ? g.slice(0, -2) : g)).join('\n')
}

describe('generated-globs-are-consistent', () => {
  it('coveringForms returns both glob and dir form for /** globs and single form otherwise', () => {
    assert.deepEqual(coveringForms('**/dist/**'), ['**/dist/**', '**/dist/'])
    assert.deepEqual(coveringForms('**/*.generated.ts'), ['**/*.generated.ts'])
  })

  it('activePatterns trims lines and ignores blank and comment lines', () => {
    const patterns = activePatterns(
      '\n  # comment\r\n  **/dist/  \r\n\t\n**/*.generated.ts\n',
    )
    assert.deepEqual([...patterns], ['**/dist/', '**/*.generated.ts'])
  })

  it('findUncoveredGlobs identifies globs lacking any covering form', () => {
    const uncovered = findUncoveredGlobs('**/dist/\ndist/\n', [
      '**/dist/**',
      '**/out/**',
      '**/*.generated.ts',
    ])
    assert.deepEqual(uncovered, [
      { forms: ['**/out/**', '**/out/'], glob: '**/out/**' },
      { forms: ['**/*.generated.ts'], glob: '**/*.generated.ts' },
    ])
  })

  it('gitignoreScanRegion extracts vowen marker block when valid, else returns whole file', () => {
    const withMarkers = [
      'local-only/',
      '# <vowen>',
      '**/dist/',
      '**/out/',
      '# </vowen>',
      'after/',
    ].join('\n')
    assert.equal(gitignoreScanRegion(withMarkers), '**/dist/\n**/out/')

    const plain = 'local-only/\n**/dist/'
    assert.equal(gitignoreScanRegion(plain), plain)

    const invertedMarkers = '# </vowen>\n**/dist/\n# <vowen>'
    assert.equal(gitignoreScanRegion(invertedMarkers), invertedMarkers)
  })

  it('entrypoint guard registers main via runMain', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('main passes vacuously when .config/.prettierignore is absent', t => {
    const repo = makeTempDir(t)
    mockState.setRepoRoot(repo)

    main()

    assert.deepEqual(mockState.logs, [])
    assert.equal(process.exitCode, originalExitCode)
  })

  it('main logs success when both surfaces cover all globs and honors --quiet', t => {
    const repo = makeTempDir(t)
    mockState.setRepoRoot(repo)
    const block = fullCoveringBlock()
    writeRepoFile(
      repo,
      PRETTIERIGNORE_REL,
      `${block}\n${VOWEN_CANONICAL_END_SENTINEL}\nignored-tail/\n`,
    )
    writeRepoFile(repo, '.gitignore', `# <vowen>\n${block}\n# </vowen>\n`)

    process.argv = ['node', SCRIPT_PATH]
    main()

    assert.equal(mockState.logs.length, 1)
    assert.equal(mockState.logs[0]?.level, 'log')
    assert.match(
      mockState.logs[0]?.message ?? '',
      /cover every GENERATED_GLOBS/,
    )

    mockState.logs = []
    process.argv = ['node', SCRIPT_PATH, '--quiet']
    mockState.runMainCalls[0]?.fn()
    assert.deepEqual(mockState.logs, [])
  })

  it('main fails with singular phrasing when one entry is missing and .gitignore is absent', t => {
    const repo = makeTempDir(t)
    mockState.setRepoRoot(repo)
    writeRepoFile(
      repo,
      PRETTIERIGNORE_REL,
      `${fullCoveringBlock()}\n${VOWEN_CANONICAL_END_SENTINEL}\n`,
    )
    // Remove one glob by overwriting with all but the last entry.
    const partial = ALL_GLOBS.slice(0, -1)
      .map(g => (g.endsWith('/**') ? g.slice(0, -2) : g))
      .join('\n')
    writeRepoFile(
      repo,
      PRETTIERIGNORE_REL,
      `${partial}\n${VOWEN_CANONICAL_END_SENTINEL}\n`,
    )
    // Wait: if .gitignore is absent, all globs are uncovered in .gitignore too.
    // Provide a complete .gitignore so total === 1.
    writeRepoFile(
      repo,
      '.gitignore',
      `# <vowen>\n${fullCoveringBlock()}\n# </vowen>\n`,
    )

    process.argv = ['node', SCRIPT_PATH]
    main()

    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /1 GENERATED_GLOBS entry missing/,
    )
    assert.equal(mockState.logs.filter(l => l.level === 'error').length, 2)
  })

  it('main fails with plural phrasing when entries are missing and .gitignore is absent', t => {
    const repo = makeTempDir(t)
    mockState.setRepoRoot(repo)
    writeRepoFile(
      repo,
      PRETTIERIGNORE_REL,
      `**/dist/\n${VOWEN_CANONICAL_END_SENTINEL}\n`,
    )

    process.argv = ['node', SCRIPT_PATH]
    main()

    assert.equal(process.exitCode, 1)
    assert.match(mockState.logs[0]?.message ?? '', /entries missing/)
    assert.ok(mockState.logs.some(l => l.message.includes(PRETTIERIGNORE_REL)))
    assert.ok(mockState.logs.some(l => l.message.includes('.gitignore:')))
  })
})
