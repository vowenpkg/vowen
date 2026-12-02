import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

const tmpEntryRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-git-fetch-entry-'),
)

const MOCK_KEY = Symbol.for('vowen.test.gitFetchBootstrapsMocks')
const mockState = {
  fails: [] as string[],
  repoRoot: tmpEntryRepo,
  runMainCalls: [] as Array<{
    fn: () => void
    meta: ScriptMeta
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:git-fetch-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.gitFetchBootstrapsMocks')].repoRoot`,
      }
    }
    if (url === 'mock:git-fetch-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:git-fetch-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitFetchBootstrapsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:git-fetch-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.gitFetchBootstrapsMocks')]
          export function getScriptLogger() {
            return {
              fail: message => state.fails.push(message),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/git-fetch-bootstraps-are-lock-stepped.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:git-fetch-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:git-fetch-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:git-fetch-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:git-fetch-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  BOOTSTRAP_SITES,
  END_MARKER,
  FETCH_ARGS_PLACEHOLDER,
  START_MARKER,
  collapseFetchArgsSetup,
  extractBootstrapBlock,
  extractBootstrapBlocks,
  findBootstrapDrift,
  main,
  runCheck,
} =
  await import('../../../../.vowen/scripts/check/git-fetch-bootstraps-are-lock-stepped.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpEntryRepo, { recursive: true, force: true })
})

function makeBootstrapLines(fetchArgsLine = 'DEPTH=1'): string[] {
  return [
    START_MARKER,
    'git remote add origin https://github.com/org/repo.git',
    fetchArgsLine,
    'if [ -n "${GITHUB_TOKEN}" ]; then',
    '  git fetch -q origin',
    'fi',
    END_MARKER,
  ]
}

function writeRelFile(root: string, relPath: string, content: string): void {
  const full = path.join(root, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

describe('git-fetch-bootstraps-are-lock-stepped', () => {
  it('extracts single and multiple bootstrap blocks and rejects invalid markers', () => {
    assert.equal(extractBootstrapBlock('no markers here'), undefined)
    assert.equal(extractBootstrapBlocks('no markers here'), undefined)
    assert.equal(
      extractBootstrapBlocks(`${START_MARKER}\nonly start`),
      undefined,
    )
    assert.equal(extractBootstrapBlocks(`only end\n${END_MARKER}`), undefined)
    assert.equal(
      extractBootstrapBlocks(`${END_MARKER}\n${START_MARKER}`),
      undefined,
    )

    const single = [
      '  # outside comment',
      `  ${START_MARKER}\r`,
      '  # inside comment',
      '',
      '  git remote add origin https://github.com/org/repo.git  ',
      `  ${END_MARKER}`,
    ].join('\n')

    assert.deepEqual(extractBootstrapBlock(single), [
      START_MARKER,
      'git remote add origin https://github.com/org/repo.git',
      END_MARKER,
    ])

    const multi = [
      START_MARKER,
      'echo first',
      END_MARKER,
      START_MARKER,
      'echo second',
      END_MARKER,
    ].join('\n')

    assert.equal(extractBootstrapBlock(multi), undefined)
    assert.deepEqual(extractBootstrapBlocks(multi), [
      [START_MARKER, 'echo first', END_MARKER],
      [START_MARKER, 'echo second', END_MARKER],
    ])
  })

  it('collapses site-specific fetch args setup when anchors are ordered', () => {
    const missingFrom = [
      START_MARKER,
      'if [ -n "${GITHUB_TOKEN}" ]; then',
      END_MARKER,
    ]
    assert.deepEqual(collapseFetchArgsSetup(missingFrom), missingFrom)

    const missingUntil = [
      START_MARKER,
      'git remote add origin https://github.com/org/repo.git',
      END_MARKER,
    ]
    assert.deepEqual(collapseFetchArgsSetup(missingUntil), missingUntil)

    const inverted = [
      START_MARKER,
      'if [ -n "${GITHUB_TOKEN}" ]; then',
      'git remote add origin https://github.com/org/repo.git',
      END_MARKER,
    ]
    assert.deepEqual(collapseFetchArgsSetup(inverted), inverted)

    const valid = makeBootstrapLines('REF=main\nDEPTH=5').flatMap(line =>
      line.split('\n'),
    )
    assert.deepEqual(collapseFetchArgsSetup(valid), [
      START_MARKER,
      'git remote add origin https://github.com/org/repo.git',
      FETCH_ARGS_PLACEHOLDER,
      'if [ -n "${GITHUB_TOKEN}" ]; then',
      '  git fetch -q origin',
      'fi',
      END_MARKER,
    ])
  })

  it('detects cross-family shape drift and within-family workflow drift', () => {
    assert.deepEqual(findBootstrapDrift([]), [])
    assert.deepEqual(
      findBootstrapDrift([
        {
          family: 'composite-action',
          lines: makeBootstrapLines('DEPTH="${INPUT_DEPTH}"'),
          relPath: BOOTSTRAP_SITES[0]!.relPath,
        },
      ]),
      [],
    )

    // Matching cross-family shape and identical workflow copies -> no drift
    assert.deepEqual(
      findBootstrapDrift([
        {
          family: 'composite-action',
          lines: makeBootstrapLines('DEPTH="${INPUT_DEPTH}"'),
          relPath: BOOTSTRAP_SITES[0]!.relPath,
        },
        {
          family: 'workflow-bootstrap',
          lines: makeBootstrapLines('DEPTH=1'),
          relPath: BOOTSTRAP_SITES[1]!.relPath,
        },
        {
          family: 'workflow-bootstrap',
          lines: makeBootstrapLines('DEPTH=1'),
          relPath: BOOTSTRAP_SITES[2]!.relPath,
        },
      ]),
      [],
    )

    // Drifted shapes (shorter and longer) and workflow-only divergence
    const refLines = makeBootstrapLines('DEPTH="${INPUT_DEPTH}"')
    const shorter = refLines.slice(0, -1)
    const longer = [...refLines, 'extra-line']
    const workflowDiverged = makeBootstrapLines('DEPTH=2')

    const issues = findBootstrapDrift([
      {
        family: 'composite-action',
        lines: refLines,
        relPath: 'action.yml',
      },
      {
        family: 'composite-action',
        lines: shorter,
        relPath: 'short.yml',
      },
      {
        family: 'composite-action',
        lines: longer,
        relPath: 'long.yml',
      },
      {
        family: 'workflow-bootstrap',
        lines: makeBootstrapLines('DEPTH=1'),
        relPath: 'wf-a.yml',
      },
      {
        family: 'workflow-bootstrap',
        lines: workflowDiverged,
        relPath: 'wf-b.yml',
      },
    ])

    assert.equal(issues.length, 3)
    assert.equal(issues[0]?.relPath, 'short.yml')
    assert.match(issues[0]!.detail, /saw:\s+<absent line>/)
    assert.equal(issues[1]?.relPath, 'long.yml')
    assert.match(issues[1]!.detail, /wanted:\s+<absent line>/)
    assert.equal(issues[2]?.relPath, 'wf-b.yml')
    assert.match(
      issues[2]!.detail,
      /first-step bootstrap drifted from wf-a\.yml/,
    )
  })

  it('passes runCheck for empty roots and aligned multi-root templates', t => {
    const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-fetch-ok-'))
    t.after(() => {
      rmSync(tmpRepo, { recursive: true, force: true })
      mockState.fails.length = 0
    })
    mockState.fails.length = 0

    assert.equal(runCheck(tmpRepo), 0)
    assert.equal(mockState.fails.length, 0)

    const compositeYaml = [
      'name: checkout',
      'runs:',
      '  steps:',
      '    - env:',
      '        TRIGGER_REF: ${{ github.sha }}',
      '        OPTIONAL_NULL: null',
      '        RETRIES: 2',
      '      run: |',
      ...makeBootstrapLines('DEPTH="${INPUT_DEPTH}"').map(l => `        ${l}`),
      '        echo "${TRIGGER_REF}"',
    ].join('\n')

    const workflowYaml = [
      'name: workflow',
      'jobs:',
      '  run:',
      '    steps:',
      '      - run: |',
      ...makeBootstrapLines('DEPTH=1').map(l => `          ${l}`),
    ].join('\n')

    const ciGateYaml = [
      'name: ci-gates',
      'env:',
      '  TRIGGER_REF: ${{ github.sha }}',
      'jobs:',
      '  gate:',
      '    steps:',
      '      - run: echo "${TRIGGER_REF}"',
    ].join('\n')

    const checkDistYaml = [
      'name: check-dist',
      'on: [push]',
      'jobs:',
      '  check:',
      '    steps:',
      '      - run: echo ok',
    ].join('\n')

    // Populate live root and template roots
    writeRelFile(
      tmpRepo,
      '.github/actions/vowen/checkout/action.yml',
      compositeYaml,
    )
    writeRelFile(
      tmpRepo,
      '.github/workflows/release-reconcile.yml',
      workflowYaml,
    )
    writeRelFile(tmpRepo, '.github/workflows/sweep-jobs.yml', workflowYaml)
    writeRelFile(tmpRepo, '.github/workflows/ci-gates.yml', ciGateYaml)
    writeRelFile(tmpRepo, '.github/workflows/check-dist.yml', checkDistYaml)
    writeRelFile(
      tmpRepo,
      'template/base/universal/.github/workflows/ci-gates.yml',
      ciGateYaml,
    )
    writeRelFile(
      tmpRepo,
      'template/preset/universal/.github/workflows/sweep-jobs.yml',
      workflowYaml,
    )
    writeRelFile(
      tmpRepo,
      'template/base/conditional/github-action/.github/actions/vowen/checkout/action.yml',
      compositeYaml,
    )

    assert.equal(runCheck(tmpRepo), 0)
    assert.equal(mockState.fails.length, 0)
  })

  it('reports markerless files, bootstrap drift, and mutable or invalid TRIGGER_REF configs', t => {
    const tmpRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-fetch-fail-'))
    t.after(() => {
      rmSync(tmpRepo, { recursive: true, force: true })
      mockState.fails.length = 0
    })

    // Case 1: markerless only
    mockState.fails.length = 0
    writeRelFile(
      tmpRepo,
      '.github/workflows/release-reconcile.yml',
      'name: missing-markers\n',
    )
    assert.equal(runCheck(tmpRepo), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /Missing marker block:/)
    assert.equal(mockState.fails[0]!.includes('Drifted copies:'), false)

    // Case 2: drifted / mutable TRIGGER_REF without markerless
    mockState.fails.length = 0
    writeRelFile(
      tmpRepo,
      '.github/workflows/release-reconcile.yml',
      [
        'name: release',
        'steps:',
        '  - run: |',
        ...makeBootstrapLines('DEPTH=1').map(l => `      ${l}`),
      ].join('\n'),
    )
    writeRelFile(
      tmpRepo,
      '.github/workflows/ci-gates.yml',
      'env:\n  TRIGGER_REF: ${{ github.ref }}\n',
    )
    writeRelFile(
      tmpRepo,
      '.github/workflows/check-dist.yml',
      'steps:\n  - run: echo "${TRIGGER_REF}"\n',
    )
    writeRelFile(
      tmpRepo,
      'template/base/universal/.github/workflows/ci-gates.yml',
      'invalid: [yaml\n',
    )
    assert.equal(runCheck(tmpRepo), 1)
    assert.equal(mockState.fails.length, 1)
    assert.equal(mockState.fails[0]!.includes('Missing marker block:'), false)
    assert.match(mockState.fails[0]!, /Drifted copies:/)
    assert.match(
      mockState.fails[0]!,
      /default checkout must bind TRIGGER_REF to \$\{\{ github\.sha \}\}/,
    )

    // Case 3: both markerless and drifted copies
    mockState.fails.length = 0
    writeRelFile(
      tmpRepo,
      '.github/workflows/sweep-jobs.yml',
      'name: no-markers\n',
    )
    assert.equal(runCheck(tmpRepo), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /Missing marker block:/)
    assert.match(mockState.fails[0]!, /Drifted copies:/)
  })

  it('registers entrypoint with runMain and sets process.exitCode in main()', t => {
    const previousExitCode = process.exitCode
    t.after(() => {
      process.exitCode = previousExitCode
      mockState.fails.length = 0
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)

    writeRelFile(
      tmpEntryRepo,
      '.github/workflows/ci-gates.yml',
      'env:\n  TRIGGER_REF: ${{ github.ref }}\n',
    )
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
  })
})
