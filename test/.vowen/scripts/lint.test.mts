import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  escalatesForScope,
  fixScopeReminder,
  resolveExplicitFiles,
  shouldEscalate,
  zeroScopeNotice,
} from '../../../.vowen/scripts/lint.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const LINT_PATH = path.join(REPO_ROOT, '.vowen/scripts/lint.mts')
const LINT_URL = pathToFileURL(LINT_PATH).href

function createLintHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-cli-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const logPath = path.join(dir, 'events.jsonl')
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'lint-fixture', version: '1.0.0' }),
  )

  const writeWorkspaceFile = (relPath: string, content = 'export {}\n') => {
    const abs = path.join(dir, relPath)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }

  writeWorkspaceFile('src/a.ts')
  writeWorkspaceFile('src/b.ts')
  writeWorkspaceFile('src/ignored.ts')
  writeWorkspaceFile('src/never.ts')
  writeWorkspaceFile('.claude/agents/vowen/mirror.ts')
  writeWorkspaceFile('.config/oxlintrc.json', '{}\n')
  writeWorkspaceFile(
    'package.json',
    JSON.stringify({ name: 'lint-fixture', version: '1.0.0' }),
  )
  writeWorkspaceFile('docs/guide.md', '# Guide\n')
  writeWorkspaceFile('.github/workflows/ci.yml', 'name: ci\n')
  writeWorkspaceFile('assets/logo.png', 'png')

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

const LINT_URL = ${JSON.stringify(LINT_URL)}

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/.vowen/scripts/process/script-output.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json')
          }
          export function getScriptLogger() {
            const emit = level => msg => record({ kind: 'logger', level, msg })
            return {
              info: emit('info'),
              log: emit('log'),
              warn: emit('warn'),
              error: emit('error'),
              fail: emit('fail'),
              substep: emit('substep'),
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/env/agents.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function isAgent() {
            return process.env.TEST_IS_AGENT === '1'
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/constants/platform.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function isWin32() {
            return process.env.TEST_IS_WIN32 === '1'
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/paths.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const REPO_ROOT = process.env.TEST_REPO_ROOT
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/process/fixer-lock.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          import path from 'node:path'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function fixerLockPath(repoRoot) {
            return path.join(repoRoot, '.cache', 'vowen', 'fixer.lock.json')
          }
          export function describeHolder(holder) {
            return 'locked by ' + holder.pid + ' (' + holder.script + ')'
          }
          export function acquireFixerLock(lockPath, script) {
            record({ kind: 'acquireFixerLock', lockPath, script })
            if (process.env.TEST_LOCK_FAIL === '1') {
              return {
                acquired: false,
                holder: { pid: 999, script: 'other-fixer', since: '2026-01-01T00:00:00Z' },
              }
            }
            return {
              acquired: true,
              release() {
                record({ kind: 'releaseFixerLock' })
              },
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/lint/run.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function createLintRunners(ctx) {
            record({
              kind: 'createLintRunners',
              fix: ctx.fix,
              quiet: ctx.quiet,
              stdio: ctx.stdio,
              useShell: ctx.useShell,
            })
            return {
              runAll() {
                record({ kind: 'runAll' })
                return Number(process.env.TEST_RUN_ALL_STATUS ?? '0')
              },
              runFiles(lintable, opts) {
                record({ kind: 'runFiles', lintable, opts })
                return Number(process.env.TEST_RUN_FILES_STATUS ?? '0')
              },
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/lint/format-scope.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function isNeverGated(file) {
            const list = JSON.parse(process.env.TEST_NEVER_GATED ?? '[]')
            return list.includes(file)
          }
          export function filterFormatIgnored(files) {
            const ignored = new Set(JSON.parse(process.env.TEST_FORMAT_IGNORED ?? '[]'))
            return files.filter(file => !ignored.has(file))
          }
          export function getAllFiles() {
            return JSON.parse(process.env.TEST_ALL_FILES ?? '[]')
          }
          export function getModifiedFiles() {
            return JSON.parse(process.env.TEST_MODIFIED_FILES ?? '[]')
          }
          export function getStagedFiles() {
            return JSON.parse(process.env.TEST_STAGED_FILES ?? '[]')
          }
          export function getRangeFiles(spec) {
            record({ kind: 'getRangeFiles', spec })
            const map = JSON.parse(process.env.TEST_RANGE_FILES_MAP ?? '{}')
            return map[spec] ?? []
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/lint/workflow-names.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function workflowNameFiles({ files }) {
            const wanted = new Set(JSON.parse(process.env.TEST_NAME_FILES ?? '[]'))
            return files.filter(file => wanted.has(file))
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/lint/file-size-debt.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function collectSoftFileSizeFindings(files) {
            record({ kind: 'collectSoftFileSizeFindings', files })
            return JSON.parse(process.env.TEST_DEBT_FINDINGS ?? '[]')
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === LINT_URL) {
      return nextResolve(specifier, context)
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const runCli = (
    args: string[],
    envOverrides: Record<string, string | undefined> = {},
  ) => {
    writeFileSync(logPath, '')
    const baseEnv = { ...process.env }
    delete baseEnv['NODE_COMPILE_CACHE']
    const result = spawnSync(
      process.execPath,
      ['--import', hookPath, LINT_PATH, ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...baseEnv,
          TEST_IS_AGENT: '0',
          TEST_IS_WIN32: '0',
          TEST_LOG_PATH: logPath,
          TEST_REPO_ROOT: dir,
          ...envOverrides,
        },
      },
    )
    const content = readFileSync(logPath, 'utf8').trim()
    const events = content
      ? content
          .split('\n')
          .map(line => JSON.parse(line) as Record<string, unknown>)
      : []
    return {
      events,
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    }
  }

  return { dir, runCli }
}

test('shouldEscalate and escalatesForScope match escalation patterns and respect staged scope', () => {
  assert.equal(shouldEscalate([]), false)
  assert.equal(shouldEscalate(['src/index.ts', 'README.md']), false)

  const escalatingPaths = [
    '.config/oxlintrc.json',
    'scripts/build.mjs',
    'pnpm-lock.yaml',
    'tsconfig.json',
    'tsconfig.build.json',
    'package.json',
    'lockstep.schema.json',
  ]
  for (const file of escalatingPaths) {
    assert.equal(shouldEscalate([file]), true, `expected ${file} to escalate`)
    assert.equal(escalatesForScope('modified', [file]), true)
    assert.equal(escalatesForScope('all', [file]), true)
    assert.equal(escalatesForScope('staged', [file]), false)
  }
})

test('resolveExplicitFiles, zeroScopeNotice, and fixScopeReminder format expected outputs', () => {
  assert.deepEqual(
    resolveExplicitFiles([
      '--all',
      '--fix',
      '--range=HEAD~1..HEAD',
      'src/a.ts',
      'docs/b.md',
    ]),
    ['src/a.ts', 'docs/b.md'],
  )

  const emptyNotice = zeroScopeNotice('modified')
  assert.match(emptyNotice, /0 files checked — this is NOT a pass/)
  assert.match(emptyNotice, /Scope MODIFIED resolved to no lintable files/)

  const nonCodeNotice = zeroScopeNotice('staged', { candidateCount: 3 })
  assert.match(nonCodeNotice, /0 of 3 file\(s\) lintable — nothing to check/)
  assert.match(nonCodeNotice, /Scope STAGED held only generated/)
  assert.equal(nonCodeNotice.includes('NOT a pass'), false)

  const reminder = fixScopeReminder('staged')
  assert.match(reminder, /fix applied to STAGED files only/)
  assert.match(reminder, /pnpm run lint --fix --all\./)
})

test('lint CLI handles --describe and --help metadata without running lint', t => {
  const { runCli } = createLintHarness(t)

  const described = runCli(['--describe', '--json'])
  assert.equal(described.status, 0, described.stderr)
  const meta = JSON.parse(described.stdout) as {
    description: string
    name: string
    version: string
  }
  assert.equal(meta.name, 'lint.mts')
  assert.equal(meta.version, '1.0.0')
  assert.match(meta.description, /oxlint \+ oxfmt/)
  assert.equal(
    described.events.some(
      e => e['kind'] === 'runAll' || e['kind'] === 'runFiles',
    ),
    false,
  )

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(helped.stdout, /Usage: pnpm run lint/)
})

test('lint CLI explicit files scope filters mirrors, never-gated, ignored, and reports pass/fail', t => {
  const { runCli } = createLintHarness(t)

  const passRun = runCli(
    [
      'src/a.ts',
      'docs/guide.md',
      '.github/workflows/ci.yml',
      'src/ignored.ts',
      '.claude/agents/vowen/mirror.ts',
      'src/never.ts',
      'src/missing.ts',
      'assets/logo.png',
    ],
    {
      TEST_FORMAT_IGNORED: JSON.stringify(['src/ignored.ts']),
      TEST_NAME_FILES: JSON.stringify(['.github/workflows/ci.yml']),
      TEST_NEVER_GATED: JSON.stringify(['src/never.ts']),
      TEST_RUN_FILES_STATUS: '0',
    },
  )
  assert.equal(passRun.status, 0, passRun.stderr)

  const runnerInit = passRun.events.find(e => e['kind'] === 'createLintRunners')
  assert.deepEqual(runnerInit, {
    fix: false,
    kind: 'createLintRunners',
    quiet: false,
    stdio: 'inherit',
    useShell: false,
  })

  const runFilesEvent = passRun.events.find(e => e['kind'] === 'runFiles')
  assert.deepEqual(runFilesEvent, {
    kind: 'runFiles',
    lintable: ['src/a.ts'],
    opts: {
      formatFiles: ['src/a.ts', 'docs/guide.md', '.github/workflows/ci.yml'],
      markdownFiles: ['docs/guide.md'],
      nameFiles: ['.github/workflows/ci.yml'],
    },
  })

  const logMessages = passRun.events
    .filter(e => e['kind'] === 'logger')
    .map(e => `${String(e['level'])}:${String(e['msg'])}`)
  assert.ok(
    logMessages.some(m =>
      m.includes('log:3 format-ignored mirror file(s) skipped'),
    ),
  )
  assert.ok(
    logMessages.includes('log:Lint scope: explicit (3 of 8 files lintable)'),
  )
  assert.ok(logMessages.includes('log:Lint passed'))

  const failRun = runCli(['src/a.ts'], { TEST_RUN_FILES_STATUS: '1' })
  assert.equal(failRun.status, 1)
  assert.ok(
    failRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'fail' &&
        e['msg'] === 'Lint failed',
    ),
  )
})

test('lint CLI explicit zero-scope, quiet, agent, verbose, and win32 flags behave as expected', t => {
  const { runCli } = createLintHarness(t)

  // Non-code candidate set with --fix emits candidateCount > 0 notice and fix reminder.
  const zeroCandidates = runCli(['--fix', 'assets/logo.png', 'src/missing.ts'])
  assert.equal(zeroCandidates.status, 0, zeroCandidates.stderr)
  assert.ok(
    zeroCandidates.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        String(e['msg']).includes('0 of 2 file(s) lintable — nothing to check'),
    ),
  )
  assert.ok(
    zeroCandidates.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        String(e['msg']).includes('fix applied to EXPLICIT files only'),
    ),
  )
  assert.ok(zeroCandidates.events.some(e => e['kind'] === 'acquireFixerLock'))
  assert.ok(zeroCandidates.events.some(e => e['kind'] === 'releaseFixerLock'))

  // Agent mode suppresses routine log() calls while preserving warn() verdicts.
  const agentQuiet = runCli([], { TEST_IS_AGENT: '1' })
  assert.equal(agentQuiet.status, 0, agentQuiet.stderr)
  assert.deepEqual(
    agentQuiet.events.find(e => e['kind'] === 'createLintRunners'),
    {
      fix: false,
      kind: 'createLintRunners',
      quiet: true,
      stdio: 'pipe',
      useShell: false,
    },
  )
  assert.equal(
    agentQuiet.events.some(e => e['kind'] === 'logger' && e['level'] === 'log'),
    false,
  )
  assert.ok(
    agentQuiet.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'warn' &&
        String(e['msg']).includes('0 files checked — this is NOT a pass'),
    ),
  )

  // --verbose overrides agent quietness; isWin32() sets useShell: true.
  const agentVerboseWin = runCli(['--verbose', 'src/a.ts'], {
    TEST_IS_AGENT: '1',
    TEST_IS_WIN32: '1',
  })
  assert.equal(agentVerboseWin.status, 0, agentVerboseWin.stderr)
  assert.deepEqual(
    agentVerboseWin.events.find(e => e['kind'] === 'createLintRunners'),
    {
      fix: false,
      kind: 'createLintRunners',
      quiet: false,
      stdio: 'inherit',
      useShell: true,
    },
  )
  assert.ok(
    agentVerboseWin.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        e['msg'] === 'Lint passed',
    ),
  )

  // --quiet flag directly sets quiet: true outside agent sessions.
  const quietFlag = runCli(['--quiet', 'src/a.ts'])
  assert.equal(quietFlag.status, 0, quietFlag.stderr)
  assert.deepEqual(
    quietFlag.events.find(e => e['kind'] === 'createLintRunners'),
    {
      fix: false,
      kind: 'createLintRunners',
      quiet: true,
      stdio: 'pipe',
      useShell: false,
    },
  )
})

test('lint CLI --all mode covers file-size tech-debt clear, warning, block, and lint failures', t => {
  const { runCli } = createLintHarness(t)

  const allFiles = JSON.stringify([
    'src/a.ts',
    'src/ignored.ts',
    'src/never.ts',
    'src/missing.ts',
    '.claude/agents/vowen/mirror.ts',
    'docs/guide.md',
    'assets/logo.png',
  ])

  const clearRun = runCli(['--all'], {
    TEST_ALL_FILES: allFiles,
    TEST_FORMAT_IGNORED: JSON.stringify(['src/ignored.ts']),
    TEST_NEVER_GATED: JSON.stringify(['src/never.ts']),
    TEST_RUN_ALL_STATUS: '0',
  })
  assert.equal(clearRun.status, 0, clearRun.stderr)
  assert.deepEqual(
    clearRun.events.find(e => e['kind'] === 'collectSoftFileSizeFindings'),
    { files: ['src/a.ts'], kind: 'collectSoftFileSizeFindings' },
  )
  assert.ok(
    clearRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        e['msg'] === 'Lint passed',
    ),
  )

  const warningFindings = [
    { file: 'src/a.ts', lines: 520 },
    { file: 'src/b.ts', lines: 610 },
  ]
  const warningRun = runCli(['--all'], {
    TEST_ALL_FILES: allFiles,
    TEST_DEBT_FINDINGS: JSON.stringify(warningFindings),
  })
  assert.equal(warningRun.status, 0, warningRun.stderr)
  assert.ok(
    warningRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'warn' &&
        String(e['msg']).includes('File-size tech debt: 2 finding(s)'),
    ),
  )
  assert.ok(
    warningRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'substep' &&
        e['msg'] === 'src/a.ts (520 lines)',
    ),
  )
  assert.ok(
    warningRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        e['msg'] === 'Lint passed',
    ),
  )

  const blockFindings = Array.from({ length: 25 }, (_, i) => ({
    file: `src/file-${i}.ts`,
    lines: 501 + i,
  }))
  const blockRun = runCli(['--all'], {
    TEST_ALL_FILES: allFiles,
    TEST_DEBT_FINDINGS: JSON.stringify(blockFindings),
  })
  assert.equal(blockRun.status, 1)
  assert.ok(
    blockRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes('File-size tech-debt limit reached: 25'),
    ),
  )
  assert.ok(
    blockRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'fail' &&
        e['msg'] === 'Lint failed',
    ),
  )

  const lintFailRun = runCli(['--all'], {
    TEST_ALL_FILES: allFiles,
    TEST_RUN_ALL_STATUS: '1',
  })
  assert.equal(lintFailRun.status, 1)
  assert.ok(
    lintFailRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'fail' &&
        e['msg'] === 'Lint failed',
    ),
  )
})

test('lint CLI --range, --modified, and --staged scopes handle empty, escalated, and normal runs', t => {
  const { runCli } = createLintHarness(t)

  // Empty range with --fix.
  const emptyRange = runCli(['--fix', '--range=A..B'], {
    TEST_RANGE_FILES_MAP: JSON.stringify({ 'A..B': [] }),
  })
  assert.equal(emptyRange.status, 0, emptyRange.stderr)
  assert.ok(
    emptyRange.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'warn' &&
        String(e['msg']).includes('Scope RANGE resolved to no lintable files'),
    ),
  )
  assert.ok(
    emptyRange.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        String(e['msg']).includes('fix applied to RANGE files only'),
    ),
  )

  // Escalating range (passing and failing).
  const escalatedRangePass = runCli(['--range=A..B', '--range=B..C'], {
    TEST_ALL_FILES: JSON.stringify(['src/a.ts']),
    TEST_RANGE_FILES_MAP: JSON.stringify({
      'A..B': ['src/a.ts'],
      'B..C': ['.config/oxlintrc.json'],
    }),
  })
  assert.equal(escalatedRangePass.status, 0, escalatedRangePass.stderr)
  assert.ok(escalatedRangePass.events.some(e => e['kind'] === 'runAll'))
  assert.ok(
    escalatedRangePass.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        e['msg'] === 'Config files changed; escalating to full lint.',
    ),
  )

  const escalatedRangeFail = runCli(['--range=A..B'], {
    TEST_ALL_FILES: JSON.stringify(['src/a.ts']),
    TEST_RANGE_FILES_MAP: JSON.stringify({ 'A..B': ['package.json'] }),
    TEST_RUN_ALL_STATUS: '1',
  })
  assert.equal(escalatedRangeFail.status, 1)
  assert.ok(
    escalatedRangeFail.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'fail' &&
        e['msg'] === 'Lint failed',
    ),
  )

  // Normal multi-range deduplicates overlapping paths.
  const normalRange = runCli(['--range=A..B', '--range=B..C'], {
    TEST_RANGE_FILES_MAP: JSON.stringify({
      'A..B': ['src/a.ts', 'src/b.ts'],
      'B..C': ['src/b.ts'],
    }),
  })
  assert.equal(normalRange.status, 0, normalRange.stderr)
  assert.deepEqual(
    normalRange.events.find(e => e['kind'] === 'runFiles'),
    {
      kind: 'runFiles',
      lintable: ['src/a.ts', 'src/b.ts'],
      opts: {
        formatFiles: ['src/a.ts', 'src/b.ts'],
        markdownFiles: [],
        nameFiles: [],
      },
    },
  )

  // Modified empty with --fix.
  const modifiedEmptyFix = runCli(['--fix'], { TEST_MODIFIED_FILES: '[]' })
  assert.equal(modifiedEmptyFix.status, 0, modifiedEmptyFix.stderr)
  assert.ok(
    modifiedEmptyFix.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        String(e['msg']).includes('fix applied to MODIFIED files only'),
    ),
  )

  // Modified escalating (pass and fail).
  const modifiedEscalatePass = runCli(['--modified'], {
    TEST_ALL_FILES: JSON.stringify(['src/a.ts']),
    TEST_MODIFIED_FILES: JSON.stringify(['package.json']),
  })
  assert.equal(modifiedEscalatePass.status, 0, modifiedEscalatePass.stderr)
  assert.ok(modifiedEscalatePass.events.some(e => e['kind'] === 'runAll'))

  const modifiedEscalateFail = runCli([], {
    TEST_ALL_FILES: JSON.stringify(['src/a.ts']),
    TEST_MODIFIED_FILES: JSON.stringify(['package.json']),
    TEST_RUN_ALL_STATUS: '1',
  })
  assert.equal(modifiedEscalateFail.status, 1)
  assert.ok(
    modifiedEscalateFail.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'fail' &&
        e['msg'] === 'Lint failed',
    ),
  )

  // Modified normal.
  const modifiedNormal = runCli([], {
    TEST_MODIFIED_FILES: JSON.stringify(['src/a.ts']),
  })
  assert.equal(modifiedNormal.status, 0, modifiedNormal.stderr)
  assert.ok(
    modifiedNormal.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        e['msg'] === 'Lint scope: modified (1 of 1 files lintable)',
    ),
  )

  // Staged with config file does NOT escalate.
  const stagedNoEscalate = runCli(['--staged'], {
    TEST_STAGED_FILES: JSON.stringify(['package.json', 'src/a.ts']),
  })
  assert.equal(stagedNoEscalate.status, 0, stagedNoEscalate.stderr)
  assert.equal(
    stagedNoEscalate.events.some(e => e['kind'] === 'runAll'),
    false,
  )
  assert.ok(
    stagedNoEscalate.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        e['msg'] === 'Lint scope: staged (2 of 2 files lintable)',
    ),
  )
})

test('lint CLI --fix fails fast when fixer lock is held and releases lock after run', t => {
  const { runCli } = createLintHarness(t)

  const contended = runCli(['--fix', 'src/a.ts'], { TEST_LOCK_FAIL: '1' })
  assert.equal(contended.status, 1)
  assert.ok(
    contended.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'fail' &&
        e['msg'] === 'lint: locked by 999 (other-fixer)',
    ),
  )
  assert.equal(
    contended.events.some(e => e['kind'] === 'runFiles'),
    false,
  )

  const acquired = runCli(['--fix', 'src/a.ts'])
  assert.equal(acquired.status, 0, acquired.stderr)
  assert.ok(acquired.events.some(e => e['kind'] === 'acquireFixerLock'))
  assert.ok(acquired.events.some(e => e['kind'] === 'releaseFixerLock'))
  assert.ok(
    acquired.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        String(e['msg']).includes('fix applied to EXPLICIT files only'),
    ),
  )
})
