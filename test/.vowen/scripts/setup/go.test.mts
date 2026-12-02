import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { goSkipReason, setupGo } from '../../../../.vowen/scripts/setup/go.mts'

import type { Logger } from '../../../../.vowen/scripts/logger/logger.mts'
import type {
  RunCommand,
  RunCommandOptions,
} from '../../../../.vowen/scripts/setup/ecosystems.mts'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/go.mts', import.meta.url),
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

function makeTempRepo(
  t: { after: (fn: () => void) => void },
  goModPaths: readonly string[],
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-setup-go-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const rel of goModPaths) {
    const full = path.join(dir, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, 'module example.com/test\n\ngo 1.22\n', 'utf8')
  }
  return dir
}

describe('go.mts', () => {
  it('computes goSkipReason from goModCount', () => {
    assert.equal(
      goSkipReason({ goModCount: 0 }),
      'no first-party go.mod (repo has no Go modules)',
    )
    assert.equal(goSkipReason({ goModCount: 1 }), undefined)
    assert.equal(goSkipReason({ goModCount: 3 }), undefined)
  })

  it('skips when repo has no go.mod files', async t => {
    const repoRoot = makeTempRepo(t, [])
    const { fails, logger, logs } = createMockLogger()
    let ran = false

    const res = await setupGo({
      commandExists: () => true,
      logger,
      repoRoot,
      runCommand: async () => {
        ran = true
        return { exitCode: 0, stderr: '', stdout: '' }
      },
    })

    assert.deepEqual(res, {
      ok: true,
      reason: 'no first-party go.mod (repo has no Go modules)',
      skipped: true,
    })
    assert.equal(ran, false)
    assert.equal(fails.length, 0)
    assert.deepEqual(logs, [
      'setup:go — skipped: no first-party go.mod (repo has no Go modules)',
    ])
  })

  it('fails loud when go.mod exists but go is not installed', async t => {
    const repoRoot = makeTempRepo(t, ['go.mod'])
    const { fails, logger, logs } = createMockLogger()
    let checked = ''

    const res = await setupGo({
      commandExists: async cmd => {
        checked = cmd
        return false
      },
      logger,
      repoRoot,
    })

    assert.equal(checked, 'go')
    assert.deepEqual(res, {
      ok: false,
      reason: 'go not installed',
      skipped: false,
    })
    assert.equal(logs.length, 0)
    assert.equal(fails.length, 1)
    assert.match(fails[0]!, /go is not installed/u)
  })

  it('fails loud when go mod download exits non-zero', async t => {
    const repoRoot = makeTempRepo(t, ['go.mod', 'services/api/go.mod'])
    const { fails, logger, logs } = createMockLogger()
    const cwds: Array<string | undefined> = []

    const runCommand: RunCommand = async (
      _cmd,
      _args,
      opts?: RunCommandOptions,
    ) => {
      cwds.push(opts?.cwd)
      return { exitCode: 2, stderr: 'checksum mismatch', stdout: '' }
    }

    const res = await setupGo({
      commandExists: () => true,
      logger,
      repoRoot,
      runCommand,
    })

    assert.deepEqual(res, {
      ok: false,
      reason: 'go mod download failed',
      skipped: false,
    })
    assert.equal(cwds.length, 1)
    assert.equal(logs.length, 1)
    assert.equal(fails.length, 1)
    assert.match(fails[0]!, /go mod download failed/u)
    assert.match(fails[0]!, /exit 2/u)
  })

  it('runs go mod download for root and nested go.mod directories', async t => {
    const repoRoot = makeTempRepo(t, ['go.mod', 'tools/cli/go.mod'])
    const { fails, logger, logs } = createMockLogger()
    const calls: Array<{
      args: readonly string[]
      command: string
      cwd?: string | undefined
    }> = []

    const runCommand: RunCommand = async (command, args, opts) => {
      calls.push({ args, command, cwd: opts?.cwd })
      return { exitCode: 0, stderr: '', stdout: '' }
    }

    const res = await setupGo({
      commandExists: () => true,
      logger,
      repoRoot,
      runCommand,
    })

    assert.deepEqual(res, { ok: true, skipped: false })
    assert.equal(fails.length, 0)
    assert.equal(calls.length, 2)
    assert.deepEqual(
      calls
        .map(c => ({
          command: c.command,
          args: c.args,
          rel: path.relative(repoRoot, c.cwd!) || '.',
        }))
        .toSorted((a, b) => a.rel.localeCompare(b.rel)),
      [
        { command: 'go', args: ['mod', 'download'], rel: '.' },
        {
          command: 'go',
          args: ['mod', 'download'],
          rel: path.join('tools', 'cli'),
        },
      ],
    )
    assert.ok(logs.some(line => line.includes('go mod download (.)')))
    assert.ok(
      logs.some(line =>
        line.includes(`go mod download (${path.join('tools', 'cli')})`),
      ),
    )
    assert.ok(
      logs.includes('setup:go — downloaded modules for 2 go.mod file(s).'),
    )
  })

  it('executes CLI entrypoint for --describe, ok exit 0, and failure exit 1', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /Go module dependencies/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-go-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const repoDir = path.join(dir, 'repo')
    mkdirSync(repoDir, { recursive: true })
    writeFileSync(
      path.join(repoDir, 'go.mod'),
      'module example.com/cli\n\ngo 1.22\n',
      'utf8',
    )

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
  const failDownload = process.env.MOCK_GO_FAIL === '1'
  return {
    commandExists: async () => true,
    logger: {
      log(msg) { process.stdout.write(msg + '\\n') },
      fail(msg) { process.stderr.write(msg + '\\n') },
    },
    platform: 'linux',
    repoRoot: ${JSON.stringify(repoDir)},
    runCommand: async () => ({
      exitCode: failDownload ? 1 : 0,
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
    if (ctx.parentURL?.endsWith('/.vowen/scripts/setup/go.mts') && specifier === './ecosystems.mts') {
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

    const okRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_GO_FAIL: '0' },
      },
    )
    assert.equal(okRun.status, 0, okRun.stderr)
    assert.match(okRun.stdout, /downloaded modules for 1 go\.mod file\(s\)/u)

    const failRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_GO_FAIL: '1' },
      },
    )
    assert.equal(failRun.status, 1)
    assert.match(failRun.stderr, /go mod download failed/u)
  })
})
