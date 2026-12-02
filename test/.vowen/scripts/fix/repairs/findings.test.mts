import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { FixContext } from '../../../../../.vowen/scripts/fix/plan.mts'
import {
  collectFixMissingHandlers,
  type FixFindingDeps,
} from '../../../../../.vowen/scripts/fix/repairs/findings.mts'

function makeContext(overrides: Partial<FixContext> = {}): FixContext {
  return {
    all: false,
    args: [],
    domain: 'fix',
    dryRun: false,
    files: [],
    jsOnly: false,
    noAi: false,
    repoOnly: false,
    root: '/tmp/fake-root',
    scope: 'explicit',
    ...overrides,
  }
}

function makeDeps(overrides: Partial<FixFindingDeps> = {}): FixFindingDeps {
  return {
    collectOptionsViolations: () => ({
      scanned: 0,
      staleBaseline: [],
      violations: [],
    }),
    scanReportPaths: async () => ({
      filesScanned: 0,
      findings: [],
    }),
    scanTestMirrors: () => ({
      paths: [],
      summary: {
        conforming: 0,
        exempt: 0,
        move: 0,
        quarantine: 0,
        split: 0,
        total: 0,
      },
      violations: [],
    }),
    scanWin32Portability: () => [],
    ...overrides,
  }
}

test('collectFixMissingHandlers returns all finding categories when context.all is true', async () => {
  const mirrorCalls: Array<{
    enforcePaths?: boolean | undefined
    root: string
  }> = []

  const deps = makeDeps({
    collectOptionsViolations: () => ({
      scanned: 2,
      staleBaseline: ['scripts/stale.mts#oldFn'],
      violations: [
        {
          detail: 'Function `badFn` has trailing boolean flag',
          line: 10,
          relPath: 'scripts/options-bad.mts',
        },
      ],
    }),
    scanReportPaths: async () => ({
      filesScanned: 1,
      findings: [{ file: 'scripts/report.mts', line: 12 }],
    }),
    scanTestMirrors: (root, options) => {
      mirrorCalls.push({ enforcePaths: options?.enforcePaths, root })
      if (!options?.enforcePaths) {
        return {
          paths: [],
          summary: {
            conforming: 0,
            exempt: 0,
            move: 0,
            quarantine: 0,
            split: 0,
            total: 0,
          },
          violations: [
            {
              detail: 'move',
              kind: 'rename',
              testPath: 'test/single-move.test.mts',
            },
            {
              detail: 'split',
              kind: 'split',
              testPath: 'test/multi-split.test.mts',
            },
            {
              detail: 'quarantine',
              kind: 'rename',
              testPath: 'test/no-subject.test.mts',
            },
            {
              detail: 'conforming-but-flagged',
              kind: 'rename',
              testPath: 'test/conforming.test.mts',
            },
          ],
        }
      }
      return {
        paths: [
          // Filtered out: not in testViolations
          {
            expectedPaths: ['test/unflagged.test.mts'],
            kind: 'split',
            reason: 'Not in violations set',
            subjectSources: ['src/a.mts'],
            testPath: 'test/unflagged.test.mts',
          },
          // Filtered out: conforming
          {
            expectedPaths: ['test/conforming.test.mts'],
            kind: 'conforming',
            reason: 'Conforming',
            subjectSources: ['src/conforming.mts'],
            testPath: 'test/conforming.test.mts',
          },
          // Filtered out: single-source single-expected move
          {
            expectedPaths: ['test/src/a.test.mts'],
            kind: 'move',
            reason: 'Move to mirror path',
            subjectSources: ['src/a.mts'],
            testPath: 'test/single-move.test.mts',
          },
          // Kept: split with subject sources
          {
            expectedPaths: ['test/a.test.mts', 'test/b.test.mts'],
            kind: 'split',
            reason: 'Imports multiple sources',
            subjectSources: ['src/a.mts', 'src/b.mts'],
            testPath: 'test/multi-split.test.mts',
          },
          // Kept: quarantine with empty subjectSources fallback
          {
            expectedPaths: [],
            kind: 'quarantine',
            reason: 'Orphaned test',
            subjectSources: [],
            testPath: 'test/no-subject.test.mts',
          },
        ],
        summary: {
          conforming: 1,
          exempt: 0,
          move: 1,
          quarantine: 1,
          split: 2,
          total: 5,
        },
        violations: [],
      }
    },
    scanWin32Portability: () => [
      {
        file: 'scripts/win.mts',
        line: 5,
        rule: 'platform-literal',
        snippet: "process.platform === 'win32'",
      },
    ],
  })

  const handlers = await collectFixMissingHandlers(
    makeContext({ all: true, root: '/tmp/repo-root' }),
    { deps },
  )

  assert.deepEqual(mirrorCalls, [
    { enforcePaths: undefined, root: '/tmp/repo-root' },
    { enforcePaths: true, root: '/tmp/repo-root' },
  ])
  assert.deepEqual(
    handlers.map(h => ({ ...h })),
    [
      {
        checkId: 'report-paths-are-helper-built',
        locations: ['scripts/report.mts:12'],
        reason: 'The report path needs a semantic helper import.',
        suggestedHandler: 'scripts/repo/fix/repairs/report-paths.mts',
      },
      {
        checkId: 'source-is-win32-portable:platform-literal',
        locations: ['scripts/win.mts:5'],
        reason: "process.platform === 'win32'",
        suggestedHandler: 'scripts/repo/fix/repairs/win32-portability.mts',
      },
      {
        checkId: 'options-objects-are-last',
        locations: ['scripts/options-bad.mts'],
        reason: 'Function `badFn` has trailing boolean flag',
        suggestedHandler: 'scripts/repo/fix/repairs/options-objects.mts',
      },
      {
        checkId: 'options-objects-are-last:stale-baseline',
        locations: ['scripts/stale.mts#oldFn'],
        reason: 'The trailing-parameter baseline entry is stale.',
        suggestedHandler: 'scripts/repo/fix/repairs/options-objects.mts',
      },
      {
        checkId: 'tests-are-mirror-named:split',
        locations: ['test/multi-split.test.mts'],
        reason: 'Imports multiple sources: src/a.mts, src/b.mts',
        suggestedHandler: 'scripts/repo/fix/test-paths.mts',
      },
      {
        checkId: 'tests-are-mirror-named:quarantine',
        locations: ['test/no-subject.test.mts'],
        reason: 'Orphaned test: no subject source',
        suggestedHandler: 'scripts/repo/fix/test-paths.mts',
      },
    ],
  )
})

test('collectFixMissingHandlers returns all findings when context.repoOnly is true', async () => {
  const deps = makeDeps({
    scanReportPaths: async () => ({
      filesScanned: 1,
      findings: [{ file: 'scripts/report.mts', line: 3 }],
    }),
  })

  const handlers = await collectFixMissingHandlers(
    makeContext({ all: false, files: [], repoOnly: true }),
    { deps },
  )

  assert.equal(handlers.length, 1)
  assert.equal(handlers[0]!.checkId, 'report-paths-are-helper-built')
})

test('collectFixMissingHandlers filters findings by normalized context.files when neither all nor repoOnly is set', async () => {
  const deps = makeDeps({
    collectOptionsViolations: () => ({
      scanned: 1,
      staleBaseline: ['scripts/keep.mts#sym', 'scripts/drop.mts#sym'],
      violations: [],
    }),
    scanReportPaths: async () => ({
      filesScanned: 2,
      findings: [
        { file: 'scripts/report-keep.mts', line: 7 },
        { file: 'scripts/report-drop.mts', line: 9 },
      ],
    }),
  })

  const handlers = await collectFixMissingHandlers(
    makeContext({
      all: false,
      files: ['scripts\\report-keep.mts', 'scripts/keep.mts'],
      repoOnly: false,
    }),
    { deps },
  )

  assert.deepEqual(
    handlers.map(h => h.locations),
    [['scripts/report-keep.mts:7'], ['scripts/keep.mts#sym']],
  )
})

test('collectFixMissingHandlers works with defaultDeps on an empty isolated temp directory', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-findings-empty-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const handlers = await collectFixMissingHandlers(
    makeContext({ all: true, root: dir }),
  )

  assert.deepEqual(handlers, [])
})
