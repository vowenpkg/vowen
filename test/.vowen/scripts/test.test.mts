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
  isDelegatedWorkspace,
  log,
  totalTestFileCount,
  workspaceHasScript,
} from '../../../.vowen/scripts/test.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const TEST_SCRIPT_PATH = path.join(REPO_ROOT, '.vowen/scripts/test.mts')
const TEST_SCRIPT_URL = pathToFileURL(TEST_SCRIPT_PATH).href

type HarnessEvent = Record<string, unknown>

function createTestCliHarness(t: test.TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-test-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const hookPath = path.join(dir, 'hooks.mjs')
  const logPath = path.join(dir, 'events.jsonl')

  const writeWorkspaceFile = (relPath: string, content = 'export {}\n') => {
    const abs = path.join(dir, relPath)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
    return abs
  }

  writeWorkspaceFile(
    'package.json',
    JSON.stringify({ name: 'test-fixture', version: '1.0.0' }),
  )
  writeWorkspaceFile('src/a.ts')
  writeWorkspaceFile('test/a.test.mts')
  writeWorkspaceFile('test/b.test.mts')
  writeWorkspaceFile('test/bun.test.mts')

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'

const TEST_SCRIPT_URL = ${JSON.stringify(TEST_SCRIPT_URL)}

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
    if (url.endsWith('/.vowen/scripts/lib/ensure-node.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function ensurePinnedNode() {
            appendFileSync(
              process.env.TEST_LOG_PATH,
              JSON.stringify({ kind: 'ensurePinnedNode' }) + '\\\\n',
            )
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/lib/workspace-installation.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function assertWorkspaceDependenciesInstalled(repoRoot) {
            appendFileSync(
              process.env.TEST_LOG_PATH,
              JSON.stringify({ kind: 'assertDeps', repoRoot }) + '\\\\n',
            )
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/process/active-run-marker.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function hasLivePeerActiveRun() {
            return process.env.TEST_LIVE_ACTIVE_RUN === '1'
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/process/job/heavy/admission.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function hasHeavyJobAdmission() {
            return process.env.TEST_HEAVY_ADMISSION === '1'
          }
          export async function withHeavyJob({ run }) {
            return await run()
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/test/runtime/session.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export async function configuredCapacityWorkers(opts) {
            record({ kind: 'configuredCapacityWorkers', args: opts.args })
            return 4
          }
          export class CapacitySession {
            constructor(options) {
              this.options = options
            }
            async refresh() {
              await this.options.workers()
              return this.budget(1000)
            }
            budget(baseMs) {
              return {
                effectiveMs: Number(process.env.TEST_BUDGET_MS ?? baseMs),
                reason: 'test',
                multiplier: 1,
              }
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/test-runner/run-and-report.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function createVitestRunner(ctx) {
            return (vitestArgs, label, options) => {
              ctx.capacityBudget?.(1000)
              if (process.env.TEST_TRIGGER_WARN === '1') {
                ctx.warn('vitest warning')
              }
              record({
                kind: 'runVitest',
                vitestArgs,
                label,
                options,
                passthroughArgs: ctx.passthroughArgs,
                rerunHint: ctx.rerunHint,
                stdio: ctx.stdio,
                useShell: ctx.useShell,
              })
              return Number(process.env.TEST_VITEST_STATUS ?? '0')
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/process/child-process.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function spawnSync(cmd, cmdArgs, options) {
            appendFileSync(
              process.env.TEST_LOG_PATH,
              JSON.stringify({
                kind: 'spawnSync',
                cmd,
                cmdArgs,
                shell: options?.shell,
                stdio: options?.stdio,
              }) + '\\\\n',
            )
            const failScript = process.env.TEST_PNPM_FAIL_SCRIPT ?? ''
            const script = cmdArgs[cmdArgs.length - 1]
            return {
              status: failScript === 'all' || failScript === script ? 1 : 0,
            }
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/globs/match.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function globSync(patterns) {
            if (Array.isArray(patterns) && patterns[0] === '**/package.json') {
              return JSON.parse(process.env.TEST_MANIFEST_PATHS ?? '[]')
            }
            return JSON.parse(process.env.TEST_GLOB_TEST_FILES ?? '[]')
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/test-runner/git-files.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          export function getModifiedFiles() {
            return JSON.parse(process.env.TEST_MODIFIED_FILES ?? '[]')
          }
          export function getStagedFiles() {
            return JSON.parse(process.env.TEST_STAGED_FILES ?? '[]')
          }
          export function getUntrackedFiles() {
            return JSON.parse(process.env.TEST_UNTRACKED_FILES ?? '[]')
          }
          export function resolveCiBaseRef() {
            return process.env.TEST_CI_BASE_REF ?? ''
          }
          export function gitText(args) {
            appendFileSync(
              process.env.TEST_LOG_PATH,
              JSON.stringify({ kind: 'gitText', args }) + '\\\\n',
            )
            if (args.includes('--name-only')) {
              const raw = process.env.TEST_CI_DIFF_FILES
              return raw === '__UNDEF__' ? undefined : (raw ?? '')
            }
            if (args.includes('-U0')) {
              const raw = process.env.TEST_CI_DIFF_TEXT
              return raw === '__UNDEF__' ? undefined : (raw ?? '')
            }
            return undefined
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/test-runner/mirror-resolver.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export const TEST_EXTENSIONS = '{mts,ts,mjs,cjs,js,tsx,jsx}'
          export function isTestFile(filePath) {
            return /\\\\.(?:spec|test)\\\\.[cm]?[jt]sx?$/.test(filePath)
          }
          export function findMirrorTests(sourcePath) {
            const map = JSON.parse(process.env.TEST_MIRROR_MAP ?? '{}')
            return map[sourcePath] ?? []
          }
          export function buildStagedTestFiles(stagedFiles, untrackedFiles, finder) {
            const untracked = new Set(untrackedFiles)
            const out = new Set()
            for (const f of stagedFiles) {
              if (isTestFile(f)) {
                out.add(f)
              } else {
                for (const m of finder(f)) {
                  if (!untracked.has(m)) {
                    out.add(m)
                  }
                }
              }
            }
            return [...out]
          }
        \`,
      }
    }
    if (url.endsWith('/.vowen/scripts/test-runner/bun-tests.mts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs'
          import path from 'node:path'
          function record(entry) {
            appendFileSync(process.env.TEST_LOG_PATH, JSON.stringify(entry) + '\\\\n')
          }
          export function readBunTestFiles() {
            if (process.env.TEST_BUN_READ_ERROR === '1') {
              throw new Error('bad bunTests config')
            }
            return JSON.parse(process.env.TEST_BUN_FILES ?? '[]')
          }
          export function resolveBunTestFiles(value, _repoRoot, exists) {
            for (const f of value) {
              exists(path.join(process.env.TEST_REPO_ROOT, f))
            }
            return value
          }
          export function selectBunTestFiles(configured, requested) {
            if (process.env.TEST_BUN_SELECTED !== undefined) {
              return JSON.parse(process.env.TEST_BUN_SELECTED)
            }
            if (requested.length === 0) {
              return []
            }
            const set = new Set(configured)
            const matched = requested.filter(f => set.has(f))
            return matched
          }
          export function selectBunTestsForFullSuite(configured) {
            return [...configured]
          }
          export function bunTestFilesForCi(configured, changedFiles) {
            if (changedFiles.length === 0) {
              return []
            }
            if (process.env.TEST_BUN_CI_SELECTED !== undefined) {
              return JSON.parse(process.env.TEST_BUN_CI_SELECTED)
            }
            return []
          }
          export function shardBunTestFiles(files, shard) {
            record({ kind: 'shardBunTestFiles', files, shard })
            return [...files]
          }
          export async function runConfiguredBunTests(files, _repoRoot, timeoutMs, stdio, shellMode) {
            record({ kind: 'runConfiguredBunTests', files, timeoutMs, stdio, shellMode })
            return JSON.parse(process.env.TEST_BUN_RESULT ?? '{"available":true,"status":0}')
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TEST_SCRIPT_URL) {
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
    delete baseEnv['VOWEN_LANE']
    const result = spawnSync(
      process.execPath,
      ['--import', hookPath, TEST_SCRIPT_PATH, ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...baseEnv,
          TEST_IS_WIN32: '0',
          TEST_LOG_PATH: logPath,
          TEST_REPO_ROOT: dir,
          ...envOverrides,
        },
      },
    )
    const content = readFileSync(logPath, 'utf8').trim()
    const events = content
      ? content.split('\n').map(line => JSON.parse(line) as HarnessEvent)
      : []
    return {
      events,
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    }
  }

  return { dir, runCli, writeWorkspaceFile }
}

test('totalTestFileCount counts src and test specs while respecting excludes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-test-count-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const touch = (relPath: string) => {
    const abs = path.join(dir, relPath)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, 'export {}\n', 'utf8')
  }

  touch('src/foo.test.mts')
  touch('packages/pkg-a/test/bar.test.ts')
  touch('node_modules/dep/test/ignored.test.mts')
  touch('.claude/hooks/test/ignored.test.mts')
  touch('template/pkg/test/ignored.test.mts')
  touch('scripts/sub/test/ignored.test.mts')

  assert.equal(totalTestFileCount({ rootPath: dir }), 2)
})

test('exported log, isDelegatedWorkspace, and workspaceHasScript work safely in-process', t => {
  assert.equal(typeof isDelegatedWorkspace(), 'boolean')
  assert.equal(
    typeof workspaceHasScript('__definitely_missing_script__'),
    'boolean',
  )
  const writeMock = t.mock.method(process.stdout, 'write', () => true)
  log('in-process log message')
  assert.equal(writeMock.mock.calls.length > 0, true)
})

test('CLI supports --describe --json and --help without running tests', t => {
  const { runCli } = createTestCliHarness(t)

  const described = runCli(['--describe', '--json'])
  assert.equal(described.status, 0, described.stderr)
  const meta = JSON.parse(described.stdout) as {
    description: string
    name: string
    version: string
  }
  assert.equal(meta.name, 'test.mts')
  assert.equal(meta.version, '1.0.0')
  assert.match(meta.description, /vitest suite/)
  assert.equal(
    described.events.some(e => e['kind'] === 'runVitest'),
    false,
  )

  const helped = runCli(['--help'])
  assert.equal(helped.status, 0, helped.stderr)
  assert.match(helped.stdout, /Usage: pnpm test/)
})

test('CLI bare invocation defaults to fast lane and explicit --lane overrides it', t => {
  const { runCli } = createTestCliHarness(t)

  const fastRun = runCli([], { TEST_TRIGGER_WARN: '1' })
  assert.equal(fastRun.status, 0, fastRun.stderr)
  const vitestFast = fastRun.events.find(e => e['kind'] === 'runVitest')
  assert.ok(vitestFast)
  assert.equal(vitestFast['label'], 'lane:fast')
  assert.deepEqual(vitestFast['vitestArgs'], ['run'])
  assert.equal(vitestFast['rerunHint'], 'pnpm test')
  assert.equal(vitestFast['useShell'], false)
  assert.equal(
    fastRun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'warn' &&
        e['msg'] === 'vitest warning',
    ),
    true,
  )

  const midRun = runCli(['--lane=mid'], { TEST_IS_WIN32: '1' })
  assert.equal(midRun.status, 0, midRun.stderr)
  const vitestMid = midRun.events.find(e => e['kind'] === 'runVitest')
  assert.ok(vitestMid)
  assert.equal(vitestMid['label'], 'lane:mid')
  assert.equal(vitestMid['rerunHint'], 'pnpm test --lane=mid')
  assert.equal(vitestMid['useShell'], true)
})

test('CLI validates args, bun config, shard combinations, and active-run gate', t => {
  const { runCli } = createTestCliHarness(t)

  const badShard = runCli(['--shard=bad'])
  assert.equal(badShard.status, 1)
  assert.equal(
    badShard.events.some(e => e['kind'] === 'logger' && e['level'] === 'error'),
    true,
  )

  const badBun = runCli([], { TEST_BUN_READ_ERROR: '1' })
  assert.equal(badBun.status, 1)
  assert.equal(
    badBun.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes('bad bunTests config'),
    ),
    true,
  )

  const shardWithFile = runCli(['--shard=1/2', 'test/a.test.mts'])
  assert.equal(shardWithFile.status, 1)
  assert.equal(
    shardWithFile.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes(
          'cannot be combined with explicit file paths',
        ),
    ),
    true,
  )

  const shardWithoutAll = runCli(['--changed', '--shard=1/2'])
  assert.equal(shardWithoutAll.status, 1)
  assert.equal(
    shardWithoutAll.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes('Test sharding requires full-suite scope'),
    ),
    true,
  )

  const blockedActive = runCli(['--all'], { TEST_LIVE_ACTIVE_RUN: '1' })
  assert.equal(blockedActive.status, 1)
  assert.equal(
    blockedActive.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes('refusing to start vitest'),
    ),
    true,
  )

  const stagedSkippedActive = runCli(['--staged'], {
    TEST_LIVE_ACTIVE_RUN: '1',
  })
  assert.equal(stagedSkippedActive.status, 0)
  assert.equal(
    stagedSkippedActive.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'log' &&
        String(e['msg']).includes('skipping the staged test lane'),
    ),
    true,
  )

  const forcedActive = runCli(['--all', '--force-during-active-run'], {
    TEST_LIVE_ACTIVE_RUN: '1',
  })
  assert.equal(forcedActive.status, 0, forcedActive.stderr)
})

test('CLI --all handles normal, sharded, monorepo zero-tests, and delegated workspace paths', t => {
  const { runCli, writeWorkspaceFile } = createTestCliHarness(t)

  const allSharded = runCli(['--all', '--shard=1/2', '--quiet'])
  assert.equal(allSharded.status, 0, allSharded.stderr)
  const vitestAll = allSharded.events.find(e => e['kind'] === 'runVitest')
  assert.ok(vitestAll)
  assert.equal(vitestAll['label'], 'all (shard 1/2)')
  assert.deepEqual(vitestAll['vitestArgs'], ['run', '--shard', '1/2'])
  assert.equal(vitestAll['stdio'], 'pipe')

  // Delegated workspace (pnpm-workspace.yaml present, no root vitest config)
  writeWorkspaceFile('pnpm-workspace.yaml', 'packages:\n  - packages/*\n')
  const invalidPkg = writeWorkspaceFile(
    'packages/bad/package.json',
    '{bad json',
  )
  const unitPkg = writeWorkspaceFile(
    'packages/unit/package.json',
    JSON.stringify({ scripts: { 'test:unit': 'vitest' } }),
  )
  const testPkg = writeWorkspaceFile(
    'packages/plain/package.json',
    JSON.stringify({ scripts: { test: 'vitest' } }),
  )
  const emptyPkg = writeWorkspaceFile(
    'packages/none/package.json',
    JSON.stringify({ name: 'none' }),
  )

  const unitPass = runCli(['--all'], {
    TEST_MANIFEST_PATHS: JSON.stringify([invalidPkg, emptyPkg, unitPkg]),
  })
  assert.equal(unitPass.status, 0, unitPass.stderr)
  assert.equal(
    unitPass.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('workspace per-package `test:unit`'),
    ),
    true,
  )

  const fallbackTestPass = runCli(['--all'], {
    TEST_MANIFEST_PATHS: JSON.stringify([emptyPkg, testPkg]),
  })
  assert.equal(fallbackTestPass.status, 0, fallbackTestPass.stderr)
  assert.equal(
    fallbackTestPass.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('workspace per-package `test`'),
    ),
    true,
  )

  const probeFail = runCli(['--all'], {
    TEST_MANIFEST_PATHS: JSON.stringify([unitPkg]),
    TEST_PNPM_FAIL_SCRIPT: 'test:unit',
  })
  assert.equal(probeFail.status, 1)
  assert.equal(
    probeFail.events.some(
      e => e['kind'] === 'logger' && e['msg'] === 'Tests failed',
    ),
    true,
  )

  const noScriptsFail = runCli(['--all'], {
    TEST_MANIFEST_PATHS: JSON.stringify([emptyPkg]),
  })
  assert.equal(noScriptsFail.status, 1)
  assert.equal(
    noScriptsFail.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('no workspace package defines'),
    ),
    true,
  )

  // Monorepo with root vitest config and zero discovered test files -> fail loud
  writeWorkspaceFile('.config/repo/vitest.config.mts', 'export default {}\n')
  const zeroMonorepo = runCli(['--all'], {
    TEST_GLOB_TEST_FILES: '[]',
  })
  assert.equal(zeroMonorepo.status, 1)
  assert.equal(
    zeroMonorepo.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('zero test files resolve'),
    ),
    true,
  )
})

test('CLI explicit files handle missing test files, bun-only files, and vitest files', t => {
  const { runCli } = createTestCliHarness(t)

  const missing = runCli(['test/missing.test.mts'])
  assert.equal(missing.status, 1)
  assert.equal(
    missing.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes('test/missing.test.mts'),
    ),
    true,
  )

  const bunOnly = runCli(['test/bun.test.mts'], {
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_BUN_SELECTED: JSON.stringify(['test/bun.test.mts']),
  })
  assert.equal(bunOnly.status, 0, bunOnly.stderr)
  assert.equal(
    bunOnly.events.some(e => e['kind'] === 'runVitest'),
    false,
  )
  assert.equal(
    bunOnly.events.some(e => e['kind'] === 'runConfiguredBunTests'),
    true,
  )

  const mixedFiles = runCli(['test/a.test.mts', 'src/a.ts'], {
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_BUN_SELECTED: JSON.stringify(['test/bun.test.mts']),
  })
  assert.equal(mixedFiles.status, 0, mixedFiles.stderr)
  const vitestRun = mixedFiles.events.find(e => e['kind'] === 'runVitest')
  assert.ok(vitestRun)
  assert.equal(vitestRun['label'], 'files (2)')
  assert.deepEqual(vitestRun['options'], {
    namedTestFiles: ['test/a.test.mts'],
  })
})

test('CLI --ci covers empty baseRef, failed diff, skipped docs, non-1 shard, and related runs', t => {
  const { runCli } = createTestCliHarness(t)

  const noBaseRef = runCli(['--ci'], {
    TEST_CI_BASE_REF: '',
  })
  assert.equal(noBaseRef.status, 0, noBaseRef.stderr)
  assert.equal(
    noBaseRef.events.some(
      e => e['kind'] === 'logger' && String(e['msg']).includes('CI scope: all'),
    ),
    true,
  )

  const diffFailed = runCli(['--ci'], {
    TEST_CI_BASE_REF: 'origin/main',
    TEST_CI_DIFF_FILES: '__UNDEF__',
    TEST_CI_DIFF_TEXT: '__UNDEF__',
  })
  assert.equal(diffFailed.status, 0, diffFailed.stderr)
  assert.equal(
    diffFailed.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('diff command failed'),
    ),
    true,
  )

  const skippedDocs = runCli(['--ci'], {
    TEST_CI_BASE_REF: 'origin/main',
    TEST_CI_DIFF_FILES: 'README.md\r\ndist/bundle.test.mts\n',
    TEST_CI_DIFF_TEXT: '',
  })
  assert.equal(skippedDocs.status, 0, skippedDocs.stderr)
  assert.equal(
    skippedDocs.events.some(
      e =>
        e['kind'] === 'logger' && String(e['msg']).includes('CI scope: skip'),
    ),
    true,
  )
  assert.equal(
    skippedDocs.events.some(e => e['kind'] === 'runVitest'),
    false,
  )

  const shardTwo = runCli(['--ci', '--all', '--shard=2/2'], {
    TEST_BUN_CI_SELECTED: JSON.stringify(['test/bun.test.mts']),
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_CI_BASE_REF: 'origin/main',
    TEST_CI_DIFF_FILES: 'src/a.ts\n',
    TEST_CI_DIFF_TEXT: 'diff --git a/src/a.ts b/src/a.ts\n+const x = 1\n',
  })
  assert.equal(shardTwo.status, 0, shardTwo.stderr)
  assert.equal(
    shardTwo.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('Vitest narrowed scope runs on shard 1'),
    ),
    true,
  )

  const relatedRun = runCli(['--ci', '--all', '--shard=1/2'], {
    TEST_BUN_CI_SELECTED: JSON.stringify(['test/bun.test.mts']),
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_CI_BASE_REF: 'origin/main',
    TEST_CI_DIFF_FILES: 'src/a.ts\n',
    TEST_CI_DIFF_TEXT: 'diff --git a/src/a.ts b/src/a.ts\n+const x = 1\n',
  })
  assert.equal(relatedRun.status, 0, relatedRun.stderr)
  const vitestRelated = relatedRun.events.find(e => e['kind'] === 'runVitest')
  assert.ok(vitestRelated)
  assert.equal(vitestRelated['label'], 'related (1 file(s))')
  assert.deepEqual(vitestRelated['vitestArgs'], [
    'run',
    'related',
    'src/a.ts',
    '--passWithNoTests',
  ])
})

test('CLI scoped lanes cover --staged and --changed (empty, delegated, escalated, normal, failures)', t => {
  const { runCli, writeWorkspaceFile } = createTestCliHarness(t)

  // Empty staged files (generated excluded)
  const emptyStaged = runCli(['--staged'], {
    TEST_STAGED_FILES: JSON.stringify(['dist/gen.ts']),
  })
  assert.equal(emptyStaged.status, 0, emptyStaged.stderr)
  assert.equal(
    emptyStaged.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('No staged source files'),
    ),
    true,
  )

  // Staged files that resolve only to bun test (filtered out -> zero vitest targets)
  const stagedBunOnly = runCli(['--staged'], {
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_STAGED_FILES: JSON.stringify(['test/bun.test.mts']),
  })
  assert.equal(stagedBunOnly.status, 0, stagedBunOnly.stderr)
  assert.equal(
    stagedBunOnly.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('No staged test files or mirror tests'),
    ),
    true,
  )

  // Staged source + mirror test + staged test
  const stagedNormal = runCli(['--staged'], {
    TEST_MIRROR_MAP: JSON.stringify({ 'src/a.ts': ['test/a.test.mts'] }),
    TEST_STAGED_FILES: JSON.stringify(['src/a.ts', 'test/b.test.mts']),
    TEST_UNTRACKED_FILES: '[]',
  })
  assert.equal(stagedNormal.status, 0, stagedNormal.stderr)
  const vitestStaged = stagedNormal.events.find(e => e['kind'] === 'runVitest')
  assert.ok(vitestStaged)
  assert.equal(vitestStaged['label'], 'staged (2 test file(s))')
  assert.deepEqual(vitestStaged['vitestArgs'], [
    'run',
    'test/a.test.mts',
    'test/b.test.mts',
    '--passWithNoTests',
    '--no-file-parallelism',
    '--isolate',
  ])
  const workersEvent = stagedNormal.events.find(
    e => e['kind'] === 'configuredCapacityWorkers',
  )
  assert.ok(workersEvent)
  assert.deepEqual(workersEvent['args'], ['--no-file-parallelism'])

  // Modified escalated
  const escalated = runCli(['--changed'], {
    TEST_MODIFIED_FILES: JSON.stringify(['package.json']),
  })
  assert.equal(escalated.status, 0, escalated.stderr)
  assert.equal(
    escalated.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('Config files changed; escalating'),
    ),
    true,
  )

  // Modified normal + non-zero exit propagation
  const changedFail = runCli(['--changed'], {
    TEST_MODIFIED_FILES: JSON.stringify(['src/a.ts']),
    TEST_VITEST_STATUS: '1',
  })
  assert.equal(changedFail.status, 1)
  const vitestChanged = changedFail.events.find(e => e['kind'] === 'runVitest')
  assert.ok(vitestChanged)
  assert.equal(vitestChanged['label'], 'changed')

  // Delegated workspace under --changed
  writeWorkspaceFile('pnpm-workspace.yaml', 'packages:\n  - packages/*\n')
  const unitPkg = writeWorkspaceFile(
    'packages/unit/package.json',
    JSON.stringify({ scripts: { 'test:unit': 'vitest' } }),
  )
  const changedDelegated = runCli(['--changed'], {
    TEST_MANIFEST_PATHS: JSON.stringify([unitPkg]),
    TEST_MODIFIED_FILES: JSON.stringify(['src/a.ts']),
  })
  assert.equal(changedDelegated.status, 0, changedDelegated.stderr)
})

test('CLI runBunTests reports passthrough conflict, unavailable bun, error/stderr, and non-zero status', t => {
  const { runCli } = createTestCliHarness(t)

  const passthroughConflict = runCli(['--all', '--reporter', 'json'], {
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
  })
  assert.equal(passthroughConflict.status, 1)
  assert.equal(
    passthroughConflict.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes(
          'Vitest diagnostic options cannot be applied',
        ),
    ),
    true,
  )

  const unavailableWithMsg = runCli(['--all'], {
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_BUN_RESULT: JSON.stringify({
      available: false,
      error: 'missing bun binary',
      status: 1,
    }),
  })
  assert.equal(unavailableWithMsg.status, 1)
  assert.equal(
    unavailableWithMsg.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes('missing bun binary'),
    ),
    true,
  )

  const unavailableFallback = runCli(['--all'], {
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_BUN_RESULT: JSON.stringify({
      available: false,
      status: 1,
    }),
  })
  assert.equal(unavailableFallback.status, 1)
  assert.equal(
    unavailableFallback.events.some(
      e =>
        e['kind'] === 'logger' &&
        e['level'] === 'error' &&
        String(e['msg']).includes('Bun unavailable.'),
    ),
    true,
  )

  const bunFailedWithOutput = runCli(['--all'], {
    TEST_BUN_FILES: JSON.stringify(['test/bun.test.mts']),
    TEST_BUN_RESULT: JSON.stringify({
      available: true,
      error: 'bun timed out',
      status: 1,
      stderr: 'bun stderr details',
    }),
  })
  assert.equal(bunFailedWithOutput.status, 1)
  assert.equal(
    bunFailedWithOutput.events.some(
      e => e['kind'] === 'logger' && e['msg'] === 'bun timed out',
    ),
    true,
  )
  assert.equal(
    bunFailedWithOutput.events.some(
      e => e['kind'] === 'logger' && e['msg'] === 'bun stderr details',
    ),
    true,
  )
  assert.equal(
    bunFailedWithOutput.events.some(
      e =>
        e['kind'] === 'logger' &&
        String(e['msg']).includes('Bun tests failed or exceeded'),
    ),
    true,
  )
})
