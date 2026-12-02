import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { Finding } from '../../../../.vowen/scripts/check/paths/types.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface ArgsValues {
  explain: boolean
  json: boolean
  quiet: boolean
  'show-hashes': boolean
}

interface PathsCanonicalMockState {
  argsValues: ArgsValues
  debugs: Array<[string, string]>
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const initRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-paths-canonical-init-'),
)
mkdirSync(path.join(initRoot, '.config', 'repo'), { recursive: true })
writeFileSync(
  path.join(initRoot, '.config', 'repo', 'vowen.json'),
  JSON.stringify({
    pathsAllowlist: [
      {
        file: 'allowlisted.mts',
        reason: 'unit test allowlist coverage',
      },
    ],
  }),
  'utf8',
)

const MOCK_KEY = Symbol.for('vowen.test.pathsAreCanonical')
const state: PathsCanonicalMockState = {
  argsValues: {
    explain: false,
    json: false,
    quiet: false,
    'show-hashes': false,
  },
  debugs: [],
  isMain: true,
  repoRoot: initRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/paths-are-canonical.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:paths-canonical-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:paths-canonical-debug' }
      }
      if (specifier === 'node:util') {
        return { shortCircuit: true, url: 'mock:paths-canonical-util' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:paths-canonical-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:paths-canonical-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:paths-canonical-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreCanonical')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:paths-canonical-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreCanonical')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:paths-canonical-util') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreCanonical')]
          export function parseArgs() {
            return { values: s.argsValues }
          }
        `,
      }
    }
    if (url === 'mock:paths-canonical-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.pathsAreCanonical')].isMain
          }
        `,
      }
    }
    if (url === 'mock:paths-canonical-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsAreCanonical')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { collectPathFindings, logger, main, reportPathFindings } =
  await import('../../../../.vowen/scripts/check/paths-are-canonical.mts')
const { clearFindings, getFindings } =
  await import('../../../../.vowen/scripts/check/paths/state.mts')

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-canonical-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function captureStreams<T>(fn: () => T): {
  result: T
  stderr: string
  stdout: string
} {
  let stdout = ''
  let stderr = ''
  const outMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdout += String(chunk)
      return true
    },
  )
  const errMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderr += String(chunk)
      return true
    },
  )
  try {
    const result = fn()
    return { result, stderr, stdout }
  } finally {
    outMock.mock.restore()
    errMock.mock.restore()
  }
}

const SAMPLE_FINDING: Finding = {
  fix: 'Use canonical path helper',
  file: 'src/app.mts',
  line: 12,
  message: 'Multi-stage path constructed inline',
  rule: 'A',
  snippet: "path.join(root, 'build', 'prod', 'out', 'Final')",
}

describe('paths-are-canonical', () => {
  afterEach(() => {
    clearFindings()
    state.debugs = []
    state.argsValues.explain = false
    state.argsValues.json = false
    state.argsValues.quiet = false
    state.argsValues['show-hashes'] = false
    state.setRepoRoot?.(initRoot)
  })

  after(() => {
    rmSync(initRoot, { recursive: true, force: true })
  })

  it('wires main entrypoint via runMain when executed as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'native')
    assert.match(state.runMainCalls[0]!.meta.help, /--show-hashes/)
  })

  it('exposes logger methods writing formatted lines to stdout/stderr', () => {
    const { stderr, stdout } = captureStreams(() => {
      logger.error('err-msg')
      logger.log('log-msg')
      logger.step('step-msg')
      logger.substep('sub-msg')
      logger.success('ok-msg')
    })
    assert.equal(stderr, 'err-msg\n')
    assert.equal(stdout, 'log-msg\n→ step-msg\n  sub-msg\n✔ ok-msg\n')
  })

  it('collectPathFindings scans code, workflows, and scripts while skipping exempt and test files', t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)

    // Code files: non-exempt .mts/.cts, exempt paths.mts, non-matching .txt
    writeFile(
      path.join(root, 'src/a.mts'),
      "const p = path.join(root, 'build', 'dev', 'out', 'Final')\n",
    )
    writeFile(
      path.join(root, 'src/b.cts'),
      "const p = path.join(root, 'build', 'dev', 'out', 'Final')\n",
    )
    writeFile(
      path.join(root, 'src/paths.mts'),
      "const p = path.join(root, 'build', 'dev', 'out', 'Final')\n",
    )
    writeFile(path.join(root, 'src/readme.txt'), 'ignored\n')

    // Workflows: non-exempt .yml, exempt path under .github/workflows, non-yml
    writeFile(
      path.join(root, '.github/workflows/ci.yml'),
      [
        'steps:',
        '  - name: Build',
        '    run: |',
        '      echo build/${{ matrix.mode }}/linux/out/Final',
        '      echo build/${{ matrix.mode }}/linux/out/Final',
      ].join('\n'),
    )
    writeFile(
      path.join(root, '.github/workflows/scripts/vowen/check/paths/exempt.yml'),
      [
        'steps:',
        '  - name: Build',
        '    run: |',
        '      echo build/${{ matrix.mode }}/linux/out/Final',
        '      echo build/${{ matrix.mode }}/linux/out/Final',
      ].join('\n'),
    )
    writeFile(path.join(root, '.github/workflows/notes.txt'), 'ignored\n')

    // Scripts/Makefiles/Dockerfiles + exempt script + test/*.sh excluded
    const repeatedScript = [
      'echo build/prod/linux/out/Final',
      'echo build/prod/linux/out/Final',
    ].join('\n')
    writeFile(path.join(root, 'Makefile'), 'all:\n\techo ok\n')
    writeFile(path.join(root, 'build.mk'), 'VAR=1\n')
    writeFile(path.join(root, 'app.Dockerfile'), 'FROM node:22\n')
    writeFile(path.join(root, 'Dockerfile'), 'FROM node:22\n')
    writeFile(path.join(root, 'tool.glibc'), 'FROM node:22\n')
    writeFile(path.join(root, 'tool.musl'), 'FROM node:22\n')
    writeFile(path.join(root, 'scripts/run.sh'), repeatedScript)
    writeFile(path.join(root, 'test/helper.sh'), repeatedScript)
    writeFile(
      path.join(root, 'scripts/vowen/check/paths/exempt.sh'),
      repeatedScript,
    )

    collectPathFindings()
    const findings = getFindings()

    // Code files a.mts + b.cts promoted to Rule F
    const ruleF = findings.filter(f => f.rule === 'F')
    assert.equal(ruleF.length, 2)
    // Workflow ci.yml triggered Rule C (exempt.yml did not)
    assert.equal(
      findings.some(f => f.file.includes('ci.yml')),
      true,
    )
    assert.equal(
      findings.some(f => f.file.includes('exempt.yml')),
      false,
    )
    // Non-exempt script run.sh triggered Rule G; test/helper.sh & exempt.sh did not
    assert.equal(
      findings.some(f => f.file.includes('run.sh')),
      true,
    )
    assert.equal(
      findings.some(f => f.file.includes('helper.sh')),
      false,
    )
    assert.equal(
      findings.some(f => f.file.includes('exempt.sh')),
      false,
    )
  })

  it('collectPathFindings skips workflow scan when .github/workflows is absent', t => {
    const root = makeTempDir(t)
    state.setRepoRoot?.(root)
    writeFile(path.join(root, 'src/clean.mts'), 'export const x = 1\n')

    collectPathFindings()
    assert.equal(getFindings().length, 0)
  })

  it('reportPathFindings renders JSON output for clean and blocking states', () => {
    state.argsValues.json = true

    const clean = captureStreams(() => reportPathFindings([], []))
    assert.equal(clean.result, 0)
    assert.deepEqual(JSON.parse(clean.stdout), {
      allowlisted: 0,
      findings: [],
    })

    const failing = captureStreams(() =>
      reportPathFindings([SAMPLE_FINDING, SAMPLE_FINDING], [SAMPLE_FINDING]),
    )
    assert.equal(failing.result, 1)
    assert.deepEqual(JSON.parse(failing.stdout), {
      allowlisted: 1,
      findings: [SAMPLE_FINDING],
    })
  })

  it('reportPathFindings handles clean, allowlisted-only, and quiet modes', () => {
    const clean = captureStreams(() => reportPathFindings([], []))
    assert.equal(clean.result, 0)
    assert.equal(clean.stdout, '')
    assert.equal(state.debugs.length, 1)

    state.debugs = []
    const allowlisted = captureStreams(() =>
      reportPathFindings([SAMPLE_FINDING], []),
    )
    assert.equal(allowlisted.result, 0)
    assert.match(allowlisted.stdout, /1 finding\(s\) allowlisted/)
    assert.equal(state.debugs.length, 1)

    state.debugs = []
    state.argsValues.quiet = true
    const quiet = captureStreams(() => reportPathFindings([SAMPLE_FINDING], []))
    assert.equal(quiet.result, 0)
    assert.equal(quiet.stdout, '')
    assert.equal(state.debugs.length, 0)
  })

  it('reportPathFindings renders human failures with default, --show-hashes, and --explain flags', () => {
    const defaultRun = captureStreams(() =>
      reportPathFindings([SAMPLE_FINDING], [SAMPLE_FINDING]),
    )
    assert.equal(defaultRun.result, 1)
    assert.match(defaultRun.stderr, /FAILED — 1 finding\(s\)/)
    assert.match(defaultRun.stdout, /Run with --explain/)
    assert.doesNotMatch(defaultRun.stdout, /snippet_hash:/)
    assert.doesNotMatch(defaultRun.stdout, /Fix:/)

    state.argsValues['show-hashes'] = true
    state.argsValues.explain = true
    const detailedRun = captureStreams(() =>
      reportPathFindings([SAMPLE_FINDING], [SAMPLE_FINDING]),
    )
    assert.equal(detailedRun.result, 1)
    assert.match(detailedRun.stdout, /snippet_hash: [0-9a-f]{12}/)
    assert.match(detailedRun.stdout, /Fix: Use canonical path helper/)
    assert.doesNotMatch(detailedRun.stdout, /Run with --explain/)
  })

  it('main filters findings against allowlist and runs via captured runMain callback', t => {
    const allowlistedRoot = makeTempDir(t)
    writeFile(
      path.join(allowlistedRoot, 'src/allowlisted.mts'),
      "const p = path.join(root, 'build', 'dev', 'out', 'Final')\n",
    )
    state.setRepoRoot?.(allowlistedRoot)

    const allowlistedRun = captureStreams(() => state.runMainCalls[0]!.fn())
    assert.equal(allowlistedRun.result, 0)
    assert.match(allowlistedRun.stdout, /1 finding\(s\) allowlisted/)

    clearFindings()
    const blockingRoot = makeTempDir(t)
    writeFile(
      path.join(blockingRoot, 'src/blocking.mts'),
      "const p = path.join(root, 'build', 'dev', 'out', 'Final')\n",
    )
    state.setRepoRoot?.(blockingRoot)

    const blockingRun = captureStreams(() => main())
    assert.equal(blockingRun.result, 1)
    assert.match(blockingRun.stderr, /FAILED — 1 finding\(s\)/)
  })
})
