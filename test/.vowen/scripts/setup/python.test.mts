import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  findUvProjects,
  isVendoredUvDir,
  pyprojectDeclaresUv,
  pythonSkipReason,
  setupPython,
} from '../../../../.vowen/scripts/setup/python.mts'

import type { Logger } from '../../../../.vowen/scripts/logger/logger.mts'
import type {
  RunCommand,
  RunCommandOptions,
  RunCommandResult,
} from '../../../../.vowen/scripts/setup/ecosystems.mts'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/python.mts', import.meta.url),
)

function createMockLogger(): {
  readonly fails: string[]
  readonly logger: Logger
  readonly logs: string[]
} {
  const logs: string[] = []
  const fails: string[] = []
  const logger = {
    fail(message: string) {
      fails.push(message)
    },
    log(message: string) {
      logs.push(message)
    },
  } as unknown as Logger
  return { fails, logger, logs }
}

test('pyprojectDeclaresUv detects [tool.uv] and [tool.uv.*] tables', () => {
  assert.equal(
    pyprojectDeclaresUv('[project]\nname = "app"\n[tool.uv]\n'),
    true,
  )
  assert.equal(pyprojectDeclaresUv('  [tool.uv.sources]  \n'), true)
  assert.equal(
    pyprojectDeclaresUv('[project]\nname = "app"\n[tool.poetry]\n'),
    false,
  )
  assert.equal(pyprojectDeclaresUv('# [tool.uv]\n[tool.uvx]\n'), false)
})

test('isVendoredUvDir detects .claude segments relative to root', () => {
  const root = path.resolve('/tmp/repo')
  assert.equal(isVendoredUvDir(root, path.join(root, '.claude')), true)
  assert.equal(
    isVendoredUvDir(root, path.join(root, '.claude', 'hooks', 'vowen')),
    true,
  )
  assert.equal(
    isVendoredUvDir(root, path.join(root, 'nested', '.claude', 'tool')),
    true,
  )
  assert.equal(isVendoredUvDir(root, path.join(root, 'apps', 'api')), false)
  assert.equal(isVendoredUvDir(root, root), false)
})

test('findUvProjects discovers uv.lock and [tool.uv] projects, skips .claude and vendored trees, and sorts', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-python-find-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // Root project with both uv.lock and [tool.uv] (should deduplicate).
  writeFileSync(path.join(root, 'uv.lock'), 'version = 1\n', 'utf8')
  writeFileSync(
    path.join(root, 'pyproject.toml'),
    '[project]\nname = "root"\n[tool.uv]\n',
    'utf8',
  )

  // Subproject with only pyproject.toml declaring [tool.uv.workspace].
  const pkgB = path.join(root, 'pkg-b')
  mkdirSync(pkgB, { recursive: true })
  writeFileSync(
    path.join(pkgB, 'pyproject.toml'),
    '[tool.uv.workspace]\nmembers = ["a"]\n',
    'utf8',
  )

  // Subproject with only uv.lock.
  const pkgA = path.join(root, 'pkg-a')
  mkdirSync(pkgA, { recursive: true })
  writeFileSync(path.join(pkgA, 'uv.lock'), 'version = 1\n', 'utf8')

  // Non-uv pyproject.toml should be ignored.
  const pkgOther = path.join(root, 'pkg-other')
  mkdirSync(pkgOther, { recursive: true })
  writeFileSync(
    path.join(pkgOther, 'pyproject.toml'),
    '[project]\nname = "other"\n[tool.setuptools]\n',
    'utf8',
  )

  // Vendored .claude uv project should be excluded.
  const claudeDir = path.join(root, '.claude', 'hooks')
  mkdirSync(claudeDir, { recursive: true })
  writeFileSync(path.join(claudeDir, 'uv.lock'), 'version = 1\n', 'utf8')
  writeFileSync(path.join(claudeDir, 'pyproject.toml'), '[tool.uv]\n', 'utf8')

  // node_modules should be excluded by findOwnFiles.
  const nodeModulesDir = path.join(root, 'node_modules', 'dep')
  mkdirSync(nodeModulesDir, { recursive: true })
  writeFileSync(path.join(nodeModulesDir, 'uv.lock'), 'version = 1\n', 'utf8')

  assert.deepEqual(findUvProjects(root), [root, pkgA, pkgB].toSorted())
})

test('pythonSkipReason computes skip message from project count', () => {
  assert.equal(
    pythonSkipReason({ projectCount: 0 }),
    'no uv project (no pyproject.toml with [tool.uv] and no uv.lock)',
  )
  assert.equal(pythonSkipReason({ projectCount: 1 }), undefined)
})

test('setupPython skips when no uv projects exist and fails when uv is missing', async t => {
  const emptyRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-python-empty-'))
  t.after(() => rmSync(emptyRepo, { recursive: true, force: true }))

  const skipLog = createMockLogger()
  const skipped = await setupPython({
    commandExists: () => true,
    logger: skipLog.logger,
    repoRoot: emptyRepo,
  })
  assert.deepEqual(skipped, {
    ok: true,
    reason: 'no uv project (no pyproject.toml with [tool.uv] and no uv.lock)',
    skipped: true,
  })
  assert.match(skipLog.logs[0] ?? '', /setup:python — skipped:/u)

  const uvRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-python-missing-uv-'))
  t.after(() => rmSync(uvRepo, { recursive: true, force: true }))
  writeFileSync(path.join(uvRepo, 'uv.lock'), 'version = 1\n', 'utf8')

  const missingLog = createMockLogger()
  const missing = await setupPython({
    commandExists: async () => false,
    logger: missingLog.logger,
    repoRoot: uvRepo,
  })
  assert.deepEqual(missing, {
    ok: false,
    reason: 'uv not installed',
    skipped: false,
  })
  assert.equal(missingLog.fails.length, 1)
  assert.match(missingLog.fails[0] ?? '', /uv is not installed/u)
})

test('setupPython runs uv sync --locked per project and fails fast on non-zero exit', async t => {
  const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-python-sync-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const appDir = path.join(repo, 'apps', 'api')
  mkdirSync(appDir, { recursive: true })
  writeFileSync(path.join(repo, 'uv.lock'), 'version = 1\n', 'utf8')
  writeFileSync(path.join(appDir, 'uv.lock'), 'version = 1\n', 'utf8')

  const calls: Array<{
    args: readonly string[]
    command: string
    options?: RunCommandOptions | undefined
  }> = []
  const okLogger = createMockLogger()
  const runOk: RunCommand = async (
    command,
    args,
    options,
  ): Promise<RunCommandResult> => {
    calls.push({ args, command, options })
    return { exitCode: 0, stderr: '', stdout: '' }
  }

  const okRes = await setupPython({
    commandExists: () => true,
    logger: okLogger.logger,
    repoRoot: repo,
    runCommand: runOk,
  })
  assert.deepEqual(okRes, { ok: true, skipped: false })
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map(c => ({
      args: c.args,
      command: c.command,
      cwd: c.options?.cwd,
    })),
    [
      { args: ['sync', '--locked'], command: 'uv', cwd: repo },
      { args: ['sync', '--locked'], command: 'uv', cwd: appDir },
    ],
  )
  assert.match(okLogger.logs[0] ?? '', /\(\.\)$/u)
  assert.match(okLogger.logs[1] ?? '', /\(apps[/\\]api\)$/u)
  assert.match(okLogger.logs[2] ?? '', /synced 2 uv project\(s\)\./u)

  const failCalls: string[] = []
  const failLogger = createMockLogger()
  const failRes = await setupPython({
    commandExists: () => true,
    logger: failLogger.logger,
    repoRoot: repo,
    runCommand: async (_cmd, _args, options) => {
      failCalls.push(options?.cwd ?? '')
      return { exitCode: 2, stderr: 'lock mismatch', stdout: '' }
    },
  })
  assert.deepEqual(failRes, {
    ok: false,
    reason: 'uv sync failed',
    skipped: false,
  })
  assert.deepEqual(failCalls, [repo])
  assert.equal(failLogger.fails.length, 1)
  assert.match(failLogger.fails[0] ?? '', /exit 2/u)
})

test('CLI entrypoint executes --describe, ok exit 0, and failure exit 1', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-python-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir, { recursive: true })
  writeFileSync(path.join(repoDir, 'uv.lock'), 'version = 1\n', 'utf8')

  const ecoMock = path.join(dir, 'mock-ecosystems.mjs')
  const preload = path.join(dir, 'preload.mjs')
  const realEcoUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../.vowen/scripts/setup/ecosystems.mts',
        import.meta.url,
      ),
    ),
  ).href

  writeFileSync(
    ecoMock,
    `import { skipResult } from ${JSON.stringify(realEcoUrl)}
export { skipResult }
export function resolveEcosystemOptions() {
  return {
    commandExists: async () => true,
    logger: {
      log(msg) { process.stdout.write(msg + '\\n') },
      fail(msg) { process.stderr.write(msg + '\\n') },
    },
    platform: 'darwin',
    repoRoot: ${JSON.stringify(repoDir)},
    runCommand: async () => ({
      exitCode: process.env.MOCK_PYTHON_FAIL === '1' ? 1 : 0,
      stdout: '',
      stderr: '',
    }),
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/python.mts') && specifier === './ecosystems.mts') {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(ecoMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  assert.match(describeRun.stdout, /uv\.lock/u)

  const okRun = spawnSync(process.execPath, ['--import', preload, scriptPath], {
    encoding: 'utf8',
    env: { ...process.env, MOCK_PYTHON_FAIL: '0' },
  })
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.match(okRun.stdout, /synced 1 uv project\(s\)\./u)

  const failRun = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath],
    {
      encoding: 'utf8',
      env: { ...process.env, MOCK_PYTHON_FAIL: '1' },
    },
  )
  assert.equal(failRun.status, 1)
  assert.match(failRun.stderr, /uv sync --locked failed/u)
})
