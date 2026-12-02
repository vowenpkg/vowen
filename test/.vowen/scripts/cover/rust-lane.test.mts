import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  appliesTo,
  run,
  rustLane,
  rustupFirstEnv,
} from '../../../../.vowen/scripts/cover/rust-lane.mts'
import type { CoverageBudgetPolicy } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import type {
  LaneCommandRunner,
  LaneLogger,
  LaneRunContext,
} from '../../../../.vowen/scripts/cover/lane-contract.mts'

function createFixture(t: test.TestContext, prefix = 'vowen-rust-lane-') {
  const base = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repoRoot = path.join(base, 'repo')
  const scratchDir = path.join(base, 'scratch')
  const detailDir = path.join(base, 'detail')
  mkdirSync(repoRoot, { recursive: true })
  return { base, repoRoot, scratchDir, detailDir }
}

function createLogger(): {
  logger: LaneLogger
  errors: string[]
  warns: string[]
  logs: string[]
} {
  const errors: string[] = []
  const warns: string[] = []
  const logs: string[] = []
  return {
    errors,
    warns,
    logs,
    logger: {
      error: m => errors.push(m),
      warn: m => warns.push(m),
      log: m => logs.push(m),
    },
  }
}

const DEFAULT_POLICY: CoverageBudgetPolicy = {
  baseMs: { fast: 5000, mid: 10_000, slow: 30_000 },
  effectiveMs: { fast: 5000, mid: 10_000, slow: 30_000 },
  allowances: {},
}

function makeCtx(
  dirs: { repoRoot: string; scratchDir: string; detailDir: string },
  logger: LaneLogger,
  runner: LaneCommandRunner,
  overrides: Partial<LaneRunContext> = {},
): LaneRunContext {
  let tick = 100
  return {
    budgetPolicy: DEFAULT_POLICY,
    detailDir: dirs.detailDir,
    logger,
    now: () => {
      tick += 5
      return tick
    },
    paths: ['crates/core'],
    repoRoot: dirs.repoRoot,
    runner,
    scratchDir: dirs.scratchDir,
    ...overrides,
  }
}

const SHOW_ENV_STDOUT = [
  'export RUSTFLAGS="-C instrument-coverage"',
  'export LLVM_PROFILE_FILE="/tmp/profraw/%p-%m.profraw"',
].join('\n')

function compilerArtifact(opts: {
  executable: string
  kind: string[]
  manifestPath?: string | undefined
  isTest?: boolean
  reason?: string
}): string {
  return JSON.stringify({
    reason: opts.reason ?? 'compiler-artifact',
    executable: opts.executable,
    profile: { test: opts.isTest ?? true },
    target: { kind: opts.kind },
    manifest_path: opts.manifestPath,
  })
}

test('rustupFirstEnv prepends or reorders ~/.cargo/bin only when shim directory exists', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-rustup-env-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))

  // Default homedir invocation exercises default parameter
  const defaultRes = rustupFirstEnv({ PATH: '/usr/bin' })
  assert.equal(typeof defaultRes, 'object')

  // Missing shim directory returns original object untouched
  const original: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
  assert.equal(rustupFirstEnv(original, base), original)

  const shimDir = path.join(base, '.cargo', 'bin')
  mkdirSync(shimDir, { recursive: true })

  // No PATH variable present
  assert.deepEqual(rustupFirstEnv({}, base), { PATH: shimDir })

  // PATH present without shimDir
  assert.deepEqual(rustupFirstEnv({ PATH: '/opt/bin:/usr/bin' }, base), {
    PATH: `${shimDir}${path.delimiter}/opt/bin:/usr/bin`,
  })

  // PATH already contains shimDir after another entry -> moved to front once
  assert.deepEqual(
    rustupFirstEnv(
      { PATH: `/opt/bin${path.delimiter}${shimDir}${path.delimiter}/usr/bin` },
      base,
    ),
    {
      PATH: `${shimDir}${path.delimiter}/opt/bin${path.delimiter}/usr/bin`,
    },
  )

  // Case-insensitive Path key (Windows style) is preserved
  assert.deepEqual(rustupFirstEnv({ Path: '/usr/bin' }, base), {
    Path: `${shimDir}${path.delimiter}/usr/bin`,
  })
})

test('appliesTo and rustLane expose cargo capability contract', () => {
  assert.equal(appliesTo({}), undefined)
  assert.deepEqual(appliesTo({ capabilities: { cargo: ['crates/*'] } }), [
    'crates/*',
  ])
  assert.equal(rustLane.id, 'rust')
  assert.equal(rustLane.capability, 'cargo')
  assert.equal(rustLane.appliesTo, appliesTo)
  assert.equal(rustLane.run, run)
})

test('run fails loudly when paths expand to zero directories', async t => {
  const dirs = createFixture(t)
  const { logger } = createLogger()
  let called = 0
  const result = await run(
    makeCtx(
      dirs,
      logger,
      async () => {
        called += 1
        return { exitCode: 0, stdout: '', stderr: '' }
      },
      { paths: ['crates/*'] },
    ),
  )

  assert.equal(called, 0)
  assert.equal(result.exitCode, 1)
  assert.equal(result.measured, false)
  assert.equal(result.skippedReason, 'Rust coverage evidence unavailable')
  assert.equal(result.summary?.total, 0)
  assert.equal(readFileSync(result.detailPath!, 'utf8'), '')
})

test('run prepares, executes unit and integration targets, and merges root LCOV', async t => {
  const dirs = createFixture(t)
  const crateDir = path.join(dirs.repoRoot, 'crates', 'core')
  mkdirSync(path.join(crateDir, 'src'), { recursive: true })
  const { logger, errors } = createLogger()

  const calls: Array<{
    cmd: string
    args: string[]
    cwd: string
    env: NodeJS.ProcessEnv | undefined
  }> = []

  const unitExe = path.join(dirs.scratchDir, 'unit-bin')
  const integExe = path.join(dirs.scratchDir, 'integ-bin')

  const runner: LaneCommandRunner = async (cmd, args, cfg) => {
    calls.push({ cmd, args, cwd: cfg.cwd, env: cfg.env })
    if (cmd === 'cargo' && args[1] === 'show-env') {
      return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
    }
    if (cmd === 'cargo' && args[1] === 'clean') {
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (cmd === 'cargo' && args[0] === 'test') {
      return {
        exitCode: 0,
        stdout: [
          'null',
          '123',
          JSON.stringify({ reason: 'build-finished', success: true }),
          compilerArtifact({
            executable: '/tmp/non-test',
            kind: ['bin'],
            isTest: false,
          }),
          compilerArtifact({
            executable: unitExe,
            kind: ['lib'],
            manifestPath: path.join(crateDir, 'Cargo.toml'),
          }),
          compilerArtifact({
            executable: integExe,
            kind: ['test'],
          }),
        ].join('\n'),
        stderr: '',
      }
    }
    if (cmd === unitExe || cmd === integExe) {
      return {
        exitCode: 0,
        stdout: 'test result: ok. 3 passed; 0 failed; 0 ignored',
        stderr: '',
      }
    }
    if (cmd === 'cargo' && args[1] === 'report') {
      const outPath = args[args.indexOf('--output-path') + 1]!
      writeFileSync(
        outPath,
        [
          'SF:crates/core/src/lib.rs',
          'DA:1,1',
          'DA:2,1',
          'DA:3,0',
          'LF:3',
          'LH:2',
          'end_of_record',
          '',
        ].join('\n'),
        'utf8',
      )
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`)
  }

  const result = await run(
    makeCtx(dirs, logger, runner, { paths: ['crates/core'] }),
  )

  assert.deepEqual(errors, [])
  assert.equal(result.exitCode, 0)
  assert.equal(result.laneId, 'rust')
  assert.equal(result.capability, 'cargo')
  assert.equal(result.measured, true)
  assert.equal(result.skippedReason, undefined)
  assert.deepEqual(result.summary, { covered: 2, total: 3, pct: '66.67' })
  assert.equal(existsSync(result.detailPath!), true)
  assert.equal(existsSync(path.join(dirs.detailDir, 'rust-0.lcov')), true)
  assert.equal(result.timing?.roots[0]?.total, 3)

  // Verify unit and integration speeds were accounted separately
  const lanes = result.timing?.executions.map(e => e.lane).toSorted()
  assert.deepEqual(lanes, ['fast', 'slow'])

  // Verify env propagation on clean & test executables
  const cleanCall = calls.find(c => c.cmd === 'cargo' && c.args[1] === 'clean')
  assert.equal(cleanCall?.env?.['RUSTFLAGS'], '-C instrument-coverage')
  assert.equal(
    cleanCall?.env?.['CARGO_TARGET_DIR'],
    path.join(dirs.scratchDir, 'rust-target-0'),
  )
})

test('run supports speedLane filtering and reports notApplicable when no executors match', async t => {
  const dirs = createFixture(t)
  mkdirSync(path.join(dirs.repoRoot, 'crates/core'), { recursive: true })
  const { logger } = createLogger()

  const buildStdout = [
    compilerArtifact({ executable: '/tmp/unit', kind: ['lib'] }),
    compilerArtifact({ executable: '/tmp/integ', kind: ['test'] }),
  ].join('\n')

  const runner: LaneCommandRunner = async (cmd, args) => {
    if (cmd === 'cargo' && args[1] === 'show-env') {
      return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
    }
    if (cmd === 'cargo' && args[1] === 'clean') {
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (cmd === 'cargo' && args[0] === 'test') {
      return { exitCode: 0, stdout: buildStdout, stderr: '' }
    }
    if (cmd === '/tmp/unit') {
      return {
        exitCode: 0,
        stdout: 'test result: ok. 1 passed; 0 failed',
        stderr: '',
      }
    }
    if (cmd === 'cargo' && args[1] === 'report') {
      const outPath = args[args.indexOf('--output-path') + 1]!
      writeFileSync(
        outPath,
        'SF:crates/core/src/lib.rs\nLF:2\nLH:2\nend_of_record\n',
        'utf8',
      )
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`)
  }

  // mid speedLane has no Rust executors -> notApplicable, exitCode 0
  const midResult = await run(
    makeCtx(dirs, logger, runner, { speedLane: 'mid' }),
  )
  assert.equal(midResult.exitCode, 0)
  assert.equal(midResult.measured, false)
  assert.equal(
    midResult.skippedReason,
    'No Rust executors in the selected speed lane',
  )

  // fast speedLane executes only /tmp/unit (not /tmp/integ)
  const fastResult = await run(
    makeCtx(dirs, logger, runner, { speedLane: 'fast' }),
  )
  assert.equal(fastResult.exitCode, 0)
  assert.equal(fastResult.measured, true)
  assert.deepEqual(
    fastResult.timing?.executions.map(e => e.lane),
    ['fast'],
  )
})

test('run handles preparation failures and empty artifact discovery', async t => {
  const dirs = createFixture(t)
  mkdirSync(path.join(dirs.repoRoot, 'crates/core'), { recursive: true })

  // 1. show-env failure (with stderr and without stderr)
  for (const stderr of ['missing llvm-cov', '']) {
    const { logger, errors } = createLogger()
    const res = await run(
      makeCtx(dirs, logger, async () => ({
        exitCode: 1,
        stdout: '',
        stderr,
      })),
    )
    assert.equal(res.exitCode, 1)
    assert.ok(
      errors.some(e => e.includes(stderr || 'cargo llvm-cov is required')),
    )
  }

  // 2. clean failure (with stderr and without stderr)
  for (const stderr of ['clean failed', '']) {
    const { logger, errors } = createLogger()
    const res = await run(
      makeCtx(dirs, logger, async (_cmd, args) => {
        if (args[1] === 'show-env') {
          return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr }
      }),
    )
    assert.equal(res.exitCode, 1)
    assert.ok(
      errors.some(e => e.includes(stderr || 'Coverage preparation failed')),
    )
  }

  // 3. test --no-run failure (with stderr and without stderr)
  for (const stderr of ['compile failed', '']) {
    const { logger, errors } = createLogger()
    const res = await run(
      makeCtx(dirs, logger, async (_cmd, args) => {
        if (args[1] === 'show-env') {
          return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
        }
        if (args[1] === 'clean') {
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        return { exitCode: 1, stdout: '', stderr }
      }),
    )
    assert.equal(res.exitCode, 1)
    assert.ok(
      errors.some(e => e.includes(stderr || 'Instrumented compilation failed')),
    )
  }

  // 4. zero discovered test artifacts
  {
    const { logger, errors } = createLogger()
    const res = await run(
      makeCtx(dirs, logger, async (_cmd, args) => {
        if (args[1] === 'show-env') {
          return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      }),
    )
    assert.equal(res.exitCode, 1)
    assert.ok(
      errors.some(e =>
        e.includes('No instrumented Rust test executors discovered'),
      ),
    )
  }
})

test('run handles execution budget exhaustion before preparation and before executor launch', async t => {
  const dirs = createFixture(t)
  mkdirSync(path.join(dirs.repoRoot, 'crates/core'), { recursive: true })

  // Exhausted before preparation
  {
    const { logger, errors } = createLogger()
    const res = await run(
      makeCtx(
        dirs,
        logger,
        async () => {
          throw new Error('should not run')
        },
        {
          speedLane: 'fast',
          spentMs: { fast: 5000 },
        },
      ),
    )
    assert.equal(res.exitCode, 124)
    assert.ok(errors.some(e => e.includes('budget exhausted')))
  }

  // Fast still has budget so preparation runs, but slow artifact hits exhausted slow budget
  // -> phases.executedCount() === beforeExecutors in collectRustRoot
  {
    const { logger } = createLogger()
    let reportCalled = false
    const res = await run(
      makeCtx(
        dirs,
        logger,
        async (cmd, args) => {
          if (cmd === 'cargo' && args[1] === 'show-env') {
            return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
          }
          if (cmd === 'cargo' && args[1] === 'clean') {
            return { exitCode: 0, stdout: '', stderr: '' }
          }
          if (cmd === 'cargo' && args[0] === 'test') {
            return {
              exitCode: 0,
              stdout: compilerArtifact({
                executable: '/tmp/slow-integ',
                kind: ['test'],
              }),
              stderr: '',
            }
          }
          if (cmd === 'cargo' && args[1] === 'report') {
            reportCalled = true
          }
          throw new Error(`Unexpected command: ${cmd}`)
        },
        {
          spentMs: { fast: 0, slow: 30_000 },
        },
      ),
    )
    assert.equal(reportCalled, false)
    assert.equal(res.exitCode, 124)
    assert.equal(res.timing?.roots[0]?.total, 0)
  }
})

test('run handles missing lcov, outside-root lcov, report errors, and failing test executors', async t => {
  const dirs = createFixture(t)
  mkdirSync(path.join(dirs.repoRoot, 'crates/core'), { recursive: true })

  // 1. Report unlinks outPath (missing) and returns non-zero exit code
  {
    const { logger, errors } = createLogger()
    const res = await run(
      makeCtx(dirs, logger, async (cmd, args) => {
        if (cmd === 'cargo' && args[1] === 'show-env') {
          return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
        }
        if (cmd === 'cargo' && args[1] === 'clean') {
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (cmd === 'cargo' && args[0] === 'test') {
          return {
            exitCode: 0,
            stdout: compilerArtifact({
              executable: '/tmp/unit',
              kind: ['lib'],
            }),
            stderr: '',
          }
        }
        if (cmd === '/tmp/unit') {
          return {
            exitCode: 0,
            stdout: 'test result: ok. 1 passed; 0 failed',
            stderr: '',
          }
        }
        if (cmd === 'cargo' && args[1] === 'report') {
          const outPath = args[args.indexOf('--output-path') + 1]!
          unlinkSync(outPath)
          return { exitCode: 2, stdout: '', stderr: 'report error' }
        }
        throw new Error(`Unexpected command: ${cmd}`)
      }),
    )
    assert.equal(res.exitCode, 2)
    assert.ok(errors.some(e => e.includes('no coverage report was written')))
  }

  // 2. Executor fails AND report writes LCOV only for a file outside the root -> no-lines
  {
    const { logger, errors } = createLogger()
    const res = await run(
      makeCtx(dirs, logger, async (cmd, args) => {
        if (cmd === 'cargo' && args[1] === 'show-env') {
          return { exitCode: 0, stdout: SHOW_ENV_STDOUT, stderr: '' }
        }
        if (cmd === 'cargo' && args[1] === 'clean') {
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        if (cmd === 'cargo' && args[0] === 'test') {
          return {
            exitCode: 0,
            stdout: compilerArtifact({
              executable: '/tmp/unit',
              kind: ['lib'],
            }),
            stderr: '',
          }
        }
        if (cmd === '/tmp/unit') {
          return {
            exitCode: 1,
            stdout: 'test result: FAILED. 0 passed; 1 failed',
            stderr: 'assertion failed',
          }
        }
        if (cmd === 'cargo' && args[1] === 'report') {
          const outPath = args[args.indexOf('--output-path') + 1]!
          writeFileSync(
            outPath,
            'SF:crates/other/src/lib.rs\nLF:2\nLH:2\nend_of_record\n',
            'utf8',
          )
          return { exitCode: 0, stdout: '', stderr: '' }
        }
        throw new Error(`Unexpected command: ${cmd}`)
      }),
    )
    assert.equal(res.exitCode, 1)
    assert.ok(
      errors.some(e =>
        e.includes('holds file records but zero measurable lines'),
      ),
    )
  }
})
