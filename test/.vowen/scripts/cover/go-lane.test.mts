import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import type test from 'node:test'

import type { CoverageBudgetPolicy } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import {
  appliesTo,
  coverageFromGoProfile,
  goLane,
  run,
} from '../../../../.vowen/scripts/cover/go-lane.mts'
import type {
  LaneCommandRunner,
  LaneLogger,
  LaneRunContext,
} from '../../../../.vowen/scripts/cover/lane-contract.mts'

const BUDGET_POLICY: CoverageBudgetPolicy = {
  baseMs: { fast: 30_000, mid: 60_000, slow: 120_000 },
  effectiveMs: { fast: 30_000, mid: 60_000, slow: 120_000 },
  allowances: {},
}

function createFixture(t: test.TestContext) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-go-lane-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repoRoot = path.join(base, 'repo')
  const scratchDir = path.join(base, 'scratch')
  const detailDir = path.join(base, 'detail')
  mkdirSync(repoRoot, { recursive: true })
  return { base, repoRoot, scratchDir, detailDir }
}

function createLogger() {
  const errors: string[] = []
  const warns: string[] = []
  const logs: string[] = []
  const logger: LaneLogger = {
    error: m => errors.push(m),
    warn: m => warns.push(m),
    log: m => logs.push(m),
  }
  return { logger, errors, warns, logs }
}

function makeCtx(
  fixture: ReturnType<typeof createFixture>,
  overrides: Partial<LaneRunContext> & { runner: LaneCommandRunner },
): { ctx: LaneRunContext; errors: string[] } {
  const { logger, errors } = createLogger()
  return {
    errors,
    ctx: {
      budgetPolicy: BUDGET_POLICY,
      paths: ['services/api'],
      repoRoot: fixture.repoRoot,
      scratchDir: fixture.scratchDir,
      detailDir: fixture.detailDir,
      logger,
      now: (() => {
        let tick = 100
        return () => {
          tick += 10
          return tick
        }
      })(),
      ...overrides,
    },
  }
}

describe('cover/go-lane', () => {
  describe('appliesTo', () => {
    it('reads declared go capability paths or undefined', () => {
      assert.deepEqual(appliesTo({ capabilities: { go: ['services/api'] } }), [
        'services/api',
      ])
      assert.deepEqual(appliesTo({ capabilities: { go: [] } }), [])
      assert.equal(
        appliesTo({ capabilities: { cargo: ['crates/core'] } }),
        undefined,
      )
      assert.equal(appliesTo(null), undefined)
    })
  })

  describe('coverageFromGoProfile', () => {
    it('merges duplicate blocks by max hits and computes fixed-2 percentage', () => {
      const profile = [
        '',
        'mode: atomic',
        'example.com/pkg/a.go:1.10,3.2 2 0',
        'example.com/pkg/b.go:10.2,12.2 3 4',
        '   ',
        'mode: atomic',
        'example.com/pkg/a.go:1.10,3.2 2 1',
        'example.com/pkg/b.go:10.2,12.2 3 0',
      ].join('\r\n')

      assert.deepEqual(coverageFromGoProfile(profile), {
        covered: 5,
        pct: '100.00',
        total: 5,
      })
      assert.deepEqual(coverageFromGoProfile(''), {
        covered: 0,
        pct: '0.00',
        total: 0,
      })
      assert.deepEqual(
        coverageFromGoProfile(
          'mode: set\nexample.com/a.go:1.1,2.2 4 0\nexample.com/b.go:1.1,2.2 4 2',
        ),
        {
          covered: 4,
          pct: '50.00',
          total: 8,
        },
      )
    })

    it('rejects missing headers, conflicting modes, malformed rows, invalid coords, statement conflicts, and overflow', () => {
      assert.throws(
        () => coverageFromGoProfile('example.com/a.go:1.1,2.2 1 1'),
        /Missing Go coverage header at row 1/,
      )
      assert.throws(
        () => coverageFromGoProfile('mode: atomic\nmode: count'),
        /Conflicting Go coverage mode at row 2: expected atomic/,
      )
      assert.throws(
        () => coverageFromGoProfile('mode: atomic\nbad-row'),
        /Invalid Go coverage row 2/,
      )

      const badCoordRows = [
        'example.com/a.go:0.1,1.2 1 0',
        'example.com/a.go:1.0,1.2 1 0',
        'example.com/a.go:3.1,2.2 1 0',
        'example.com/a.go:1.1,2.0 1 0',
        'example.com/a.go:2.5,2.3 1 0',
        `example.com/a.go:1.1,2.2 ${String(Number.MAX_SAFE_INTEGER)}0 0`,
      ]
      for (const row of badCoordRows) {
        assert.throws(
          () => coverageFromGoProfile(`mode: count\n${row}`),
          /Invalid Go coverage values at row 2/,
        )
      }

      assert.throws(
        () =>
          coverageFromGoProfile(
            [
              'mode: atomic',
              'example.com/a.go:1.1,2.2 2 1',
              'example.com/a.go:1.1,2.2 3 1',
            ].join('\n'),
          ),
        /Conflicting Go coverage statement count at row 3: expected 2, saw 3/,
      )

      assert.throws(
        () =>
          coverageFromGoProfile(
            [
              'mode: atomic',
              `example.com/a.go:1.1,2.2 ${Number.MAX_SAFE_INTEGER} 1`,
              'example.com/b.go:1.1,2.2 1 1',
            ].join('\n'),
          ),
        /exceeds the safe integer range/,
      )
    })
  })

  describe('run and goLane', () => {
    it('exports expected lane metadata', () => {
      assert.equal(goLane.id, 'go')
      assert.equal(goLane.capability, 'go')
      assert.equal(goLane.appliesTo, appliesTo)
      assert.equal(goLane.run, run)
    })

    it('compiles and runs test binaries and merges root coverage', async t => {
      const fixture = createFixture(t)
      const pkgDir = path.join(fixture.repoRoot, 'services/api/cmd')
      const depDir = path.join(fixture.repoRoot, 'services/api/internal')
      mkdirSync(pkgDir, { recursive: true })
      mkdirSync(depDir, { recursive: true })

      const invocations: Array<{ cmd: string; args: string[]; cwd: string }> =
        []
      const { ctx, errors } = makeCtx(fixture, {
        paths: ['services/api'],
        speedLane: 'fast',
        runner: async (cmd, args, config) => {
          invocations.push({ cmd, args, cwd: config.cwd })
          if (cmd === 'go' && args[0] === 'list') {
            return {
              exitCode: 0,
              stdout: [
                `example.com/api/cmd\t${pkgDir}\t1\t1`,
                `example.com/api/internal\t${depDir}\t0\t0`,
              ].join('\r\n'),
              stderr: '',
            }
          }
          if (cmd === 'go' && args[0] === 'test') {
            return { exitCode: 0, stdout: '', stderr: '' }
          }
          const coverArg = args.find(arg =>
            arg.startsWith('-test.coverprofile='),
          )
          assert.ok(coverArg)
          const outPath = coverArg.slice('-test.coverprofile='.length)
          writeFileSync(
            outPath,
            [
              'mode: atomic',
              'example.com/api/cmd/main.go:1.1,4.2 3 1',
              'example.com/api/internal/util.go:1.1,3.2 1 0',
            ].join('\n'),
            'utf8',
          )
          return {
            exitCode: 0,
            stdout: '--- PASS: TestMain (0.00s)\nPASS\n',
            stderr: '',
          }
        },
      })

      const result = await run(ctx)
      assert.deepEqual(errors, [])
      assert.equal(result.exitCode, 0)
      assert.equal(result.laneId, 'go')
      assert.equal(result.capability, 'go')
      assert.equal(result.measured, true)
      assert.equal(result.skippedReason, undefined)
      assert.deepEqual(result.summary, {
        covered: 3,
        pct: '75.00',
        total: 4,
      })
      assert.ok(result.detailPath && existsSync(result.detailPath))
      assert.match(
        readFileSync(result.detailPath, 'utf8'),
        /example\.com\/api\/internal\//,
      )
      assert.equal(result.timing?.roots.length, 1)
      assert.equal(result.timing?.roots[0]?.root, 'services/api')
      assert.equal(result.timing?.roots[0]?.total, 4)
      assert.equal(invocations.length, 3)
      assert.equal(invocations[1]?.args[0], 'test')
      assert.equal(invocations[1]?.args[6], 'example.com/api/cmd')
    })

    it('returns notApplicable when speedLane excludes fast executors', async t => {
      const fixture = createFixture(t)
      mkdirSync(path.join(fixture.repoRoot, 'services/api'), {
        recursive: true,
      })
      const calls: string[] = []
      const { ctx, errors } = makeCtx(fixture, {
        speedLane: 'mid',
        runner: async (cmd, args) => {
          calls.push(`${cmd} ${args[0]}`)
          return {
            exitCode: 0,
            stdout: 'example.com/api\t/tmp/api\t1\t0',
            stderr: '',
          }
        },
      })

      const result = await run(ctx)
      assert.deepEqual(errors, [])
      assert.deepEqual(calls, ['go list'])
      assert.equal(result.exitCode, 0)
      assert.equal(result.measured, false)
      assert.equal(
        result.skippedReason,
        'No Go executors in the selected speed lane',
      )
    })

    it('fails cleanly when paths is empty', async t => {
      const fixture = createFixture(t)
      const { ctx } = makeCtx(fixture, {
        paths: [],
        runner: async () => {
          throw new Error('should not be called')
        },
      })

      const result = await run(ctx)
      assert.equal(result.exitCode, 1)
      assert.equal(result.measured, false)
      assert.equal(result.skippedReason, 'Go coverage evidence unavailable')
      assert.deepEqual(result.summary, { covered: 0, pct: '0.00', total: 0 })
    })

    it('handles go list failures, invalid package rows, and empty discovery', async t => {
      const fixture = createFixture(t)
      mkdirSync(path.join(fixture.repoRoot, 'services/api'), {
        recursive: true,
      })

      const stderrFail = makeCtx(fixture, {
        runner: async () => ({
          exitCode: 2,
          stdout: '',
          stderr: 'go binary missing',
        }),
      })
      const r1 = await run(stderrFail.ctx)
      assert.equal(r1.exitCode, 2)
      assert.deepEqual(stderrFail.errors, [
        'go binary missing',
        'go binary missing',
      ])

      const fallbackFail = makeCtx(fixture, {
        runner: async () => ({
          exitCode: 1,
          stdout: '',
          stderr: '',
        }),
      })
      const r2 = await run(fallbackFail.ctx)
      assert.equal(r2.exitCode, 1)
      assert.deepEqual(fallbackFail.errors, [
        'Native command failed: go',
        'Go package discovery failed; setup:go is required',
      ])

      const invalidOutput = makeCtx(fixture, {
        runner: async () => ({
          exitCode: 0,
          stdout: 'example.com/api\t/dir\tnotanumber\t0',
          stderr: '',
        }),
      })
      const r3 = await run(invalidOutput.ctx)
      assert.equal(r3.exitCode, 1)
      assert.deepEqual(invalidOutput.errors, [
        'Invalid Go package discovery output',
      ])

      const emptyOutput = makeCtx(fixture, {
        runner: async () => ({
          exitCode: 0,
          stdout: '   \n  ',
          stderr: '',
        }),
      })
      const r4 = await run(emptyOutput.ctx)
      assert.equal(r4.exitCode, 1)
      assert.deepEqual(emptyOutput.errors, ['No Go packages discovered'])
    })

    it('handles test compilation failures, missing/invalid profiles, and absent packages', async t => {
      const fixture = createFixture(t)
      const pkgDir = path.join(fixture.repoRoot, 'services/api')
      mkdirSync(pkgDir, { recursive: true })

      // Compilation failure with stderr and without stderr
      const compileStderr = makeCtx(fixture, {
        runner: async (_cmd, args) => {
          if (args[0] === 'list') {
            return {
              exitCode: 0,
              stdout: `example.com/api\t${pkgDir}\t1\t0`,
              stderr: '',
            }
          }
          return { exitCode: 1, stdout: '', stderr: 'compile error' }
        },
      })
      const cr1 = await run(compileStderr.ctx)
      assert.equal(cr1.exitCode, 1)
      assert.deepEqual(compileStderr.errors, ['compile error', 'compile error'])

      const compileFallback = makeCtx(fixture, {
        runner: async (_cmd, args) => {
          if (args[0] === 'list') {
            return {
              exitCode: 0,
              stdout: `example.com/api\t${pkgDir}\t1\t0`,
              stderr: '',
            }
          }
          return { exitCode: 1, stdout: '', stderr: '' }
        },
      })
      const cr2 = await run(compileFallback.ctx)
      assert.equal(cr2.exitCode, 1)
      assert.deepEqual(compileFallback.errors, [
        'Native command failed: go',
        'Instrumented Go compilation failed',
      ])

      // Test binary produces no profile file at all
      const missingOut = makeCtx(fixture, {
        runner: async (cmd, args) => {
          if (cmd === 'go' && args[0] === 'list') {
            return {
              exitCode: 0,
              stdout: `example.com/api\t${pkgDir}\t1\t0`,
              stderr: '',
            }
          }
          if (cmd === 'go' && args[0] === 'test') {
            return { exitCode: 0, stdout: '', stderr: '' }
          }
          return { exitCode: 0, stdout: '--- PASS: TestOk (0.00s)', stderr: '' }
        },
      })
      const mr = await run(missingOut.ctx)
      assert.equal(mr.exitCode, 1)
      assert.deepEqual(missingOut.errors, [
        'Go package absent from coverage: example.com/api',
      ])

      // Test binary writes non-atomic mode -> packageExitCode becomes 1, and untested dep is absent
      const wrongMode = makeCtx(fixture, {
        runner: async (cmd, args) => {
          if (cmd === 'go' && args[0] === 'list') {
            return {
              exitCode: 0,
              stdout: [
                `example.com/api\t${pkgDir}\t1\t0`,
                `example.com/api/untested\t${pkgDir}/untested\t0\t0`,
              ].join('\n'),
              stderr: '',
            }
          }
          if (cmd === 'go' && args[0] === 'test') {
            return { exitCode: 0, stdout: '', stderr: '' }
          }
          const outPath = args
            .find(arg => arg.startsWith('-test.coverprofile='))!
            .slice('-test.coverprofile='.length)
          writeFileSync(
            outPath,
            'mode: set\nexample.com/api/main.go:1.1,2.2 2 1\n',
            'utf8',
          )
          return { exitCode: 0, stdout: '--- PASS: TestOk (0.00s)', stderr: '' }
        },
      })
      const wr = await run(wrongMode.ctx)
      assert.equal(wr.exitCode, 1)
      assert.deepEqual(wrongMode.errors, [
        'Go package absent from coverage: example.com/api/untested',
      ])
    })

    it('uses .test.exe binary suffix when platform is win32', async t => {
      const fixture = createFixture(t)
      const pkgDir = path.join(fixture.repoRoot, 'services/api')
      mkdirSync(pkgDir, { recursive: true })

      const origDesc = Object.getOwnPropertyDescriptor(process, 'platform')
      t.after(() => {
        if (origDesc) {
          Object.defineProperty(process, 'platform', origDesc)
        }
      })
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        configurable: true,
      })

      const seenBinaries: string[] = []
      const { ctx } = makeCtx(fixture, {
        runner: async (cmd, args) => {
          if (cmd === 'go' && args[0] === 'list') {
            return {
              exitCode: 0,
              stdout: `example.com/api\t${pkgDir}\t1\t0`,
              stderr: '',
            }
          }
          if (cmd === 'go' && args[0] === 'test') {
            seenBinaries.push(args[5]!)
            return { exitCode: 0, stdout: '', stderr: '' }
          }
          seenBinaries.push(cmd)
          const outPath = args
            .find(arg => arg.startsWith('-test.coverprofile='))!
            .slice('-test.coverprofile='.length)
          writeFileSync(
            outPath,
            'mode: atomic\nexample.com/api/main.go:1.1,2.2 2 2\n',
            'utf8',
          )
          return {
            exitCode: 0,
            stdout: '--- PASS: TestWin (0.00s)',
            stderr: '',
          }
        },
      })

      const result = await run(ctx)
      assert.equal(result.exitCode, 0)
      assert.equal(seenBinaries.length, 2)
      assert.ok(seenBinaries[0]!.endsWith('.test.exe'))
      assert.equal(seenBinaries[1], seenBinaries[0])
    })
  })
})
