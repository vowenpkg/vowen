import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  RUNNER_RESOURCE_SCRIPT_META,
  isRunnerResourceMain,
  readRunnerResource,
  runRunnerResourceMain,
  selectRunnerResourceScratch,
  spawnRunnerResourceCommand,
  writeRunnerResourceResult,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup-and-install/runner-resource-runtime.mts'

function captureStdio(t: { after: (fn: () => void) => void }): {
  stderr: string[]
  stdout: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  const origStdoutWrite = process.stdout.write.bind(process.stdout)
  const origStderrWrite = process.stderr.write.bind(process.stderr)

  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  }) as typeof process.stdout.write

  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
    )
    return true
  }) as typeof process.stderr.write

  t.after(() => {
    process.stdout.write = origStdoutWrite
    process.stderr.write = origStderrWrite
  })

  return { stderr, stdout }
}

function saveProcessState(t: { after: (fn: () => void) => void }): void {
  const origArgv = [...process.argv]
  const origExitCode = process.exitCode
  const origCwd = process.cwd()
  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
    process.chdir(origCwd)
  })
}

describe('readRunnerResource', () => {
  it('reads existing files, returns undefined for ENOENT, and throws on other read errors', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'runner-res-read-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const filePath = path.join(dir, 'mem.txt')
    writeFileSync(filePath, '1024\n')

    assert.equal(await readRunnerResource(filePath), '1024\n')
    assert.equal(
      await readRunnerResource(path.join(dir, 'missing.txt')),
      undefined,
    )
    await assert.rejects(
      () => readRunnerResource(dir),
      /Runner resource preparation failed/,
    )
  })
})

describe('selectRunnerResourceScratch', () => {
  it('selects the largest valid writable directory and skips invalid candidates', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'runner-res-scratch-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const realDir = path.join(dir, 'real')
    mkdirSync(realDir, { recursive: true })
    const defaultSelected = await selectRunnerResourceScratch([
      '',
      'relative/path',
      path.join(dir, 'missing'),
      realDir,
    ])
    assert.equal(defaultSelected.mount, realDir)
    assert.ok(defaultSelected.bytes >= 0)

    const fileCandidate = path.join(dir, 'file.txt')
    writeFileSync(fileCandidate, 'x')
    const symlinkDir = path.join(dir, 'link')
    symlinkSync(realDir, symlinkDir)

    const mockSystem = {
      async access(target: string): Promise<void> {
        if (target === '/unwritable') {
          throw new Error('EACCES')
        }
      },
      async lstat(target: string) {
        if (target === '/not-dir') {
          return { dev: 1, ino: 2, isDirectory: () => false }
        }
        if (target === '/bad-dev') {
          return { dev: -1, ino: 2, isDirectory: () => true }
        }
        return {
          dev: 10,
          ino: target === '/small' ? 1 : 2,
          isDirectory: () => true,
        }
      },
      async realpath(target: string): Promise<string> {
        if (target === '/dup') {
          return '/small'
        }
        return target
      },
      async statfs(target: string) {
        if (target === '/bad-bytes') {
          return { bavail: 10n, bsize: 2n ** 60n, type: 1n }
        }
        if (target === '/small') {
          return { bavail: 100n, bsize: 4096n, type: 2n }
        }
        return { bavail: 500n, bsize: 4096n, type: 3n }
      },
    }

    const picked = await selectRunnerResourceScratch(
      [
        '',
        'rel',
        '/small',
        '/dup',
        '/not-dir',
        '/unwritable',
        '/bad-dev',
        '/bad-bytes',
        '/large',
      ],
      mockSystem,
    )
    assert.equal(picked.mount, '/large')
    assert.equal(picked.bytes, 500 * 4096)
    assert.equal(picked.filesystemType, 3)

    await assert.rejects(
      () => selectRunnerResourceScratch(['rel', '/unwritable'], mockSystem),
      /Saw no writable filesystem/,
    )
  })
})

describe('isRunnerResourceMain', () => {
  it('checks process.argv[1] safely', t => {
    saveProcessState(t)

    const currentUrl = import.meta.url
    const currentPath = fileURLToPath(currentUrl)

    process.argv[1] = ''
    assert.equal(isRunnerResourceMain(currentUrl), false)

    process.argv[1] = '/nonexistent/runner-script.mts'
    assert.equal(isRunnerResourceMain(currentUrl), false)

    process.argv[1] = currentPath
    assert.equal(isRunnerResourceMain(currentUrl), true)
    assert.equal(
      isRunnerResourceMain(pathToFileURL('/tmp/other.mts').href),
      false,
    )
  })
})

describe('runRunnerResourceMain and writeRunnerResourceResult', () => {
  it('handles --describe, -h/--help, unsupported --json, bare --, and execution success/errors', async t => {
    saveProcessState(t)
    const dir = mkdtempSync(path.join(os.tmpdir(), 'runner-res-main-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const io = captureStdio(t)

    process.argv = ['node', '/tmp/setup-runner-resources.mts', '--describe']
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    assert.equal(io.stdout.pop(), `${RUNNER_RESOURCE_SCRIPT_META.describe}\n`)
    assert.equal(process.exitCode, 0)

    process.argv = [
      'node',
      '/tmp/setup-runner-resources.mts',
      '--describe',
      '--json',
    ]
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    const manifestInRepo = JSON.parse(io.stdout.pop()!) as {
      name: string
      version: string
      description: string
    }
    assert.equal(manifestInRepo.name, 'setup-runner-resources.mts')
    assert.equal(
      manifestInRepo.description,
      RUNNER_RESOURCE_SCRIPT_META.describe,
    )
    assert.ok(manifestInRepo.version.length > 0)

    const noPkgDir = path.join(dir, 'no-pkg')
    mkdirSync(noPkgDir, { recursive: true })
    process.chdir(noPkgDir)
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    const manifestNoPkg = JSON.parse(io.stdout.pop()!) as { version: string }
    assert.equal(manifestNoPkg.version, '0.0.0')

    const emptyPkgDir = path.join(dir, 'empty-pkg')
    mkdirSync(emptyPkgDir, { recursive: true })
    writeFileSync(path.join(emptyPkgDir, 'package.json'), '{}')
    process.chdir(emptyPkgDir)
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    const manifestEmptyPkg = JSON.parse(io.stdout.pop()!) as { version: string }
    assert.equal(manifestEmptyPkg.version, '0.0.0')

    process.argv = ['node', '/tmp/setup-runner-resources.mts', '-h']
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    assert.equal(
      io.stdout.pop(),
      `${RUNNER_RESOURCE_SCRIPT_META.describe}\n\n${RUNNER_RESOURCE_SCRIPT_META.help}\n`,
    )

    process.argv = ['node', '/tmp/setup-runner-resources.mts', '--help']
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    assert.equal(
      io.stdout.pop(),
      `${RUNNER_RESOURCE_SCRIPT_META.describe}\n\n${RUNNER_RESOURCE_SCRIPT_META.help}\n`,
    )

    process.argv = ['node', '/tmp/setup-runner-resources.mts', '--json']
    await runRunnerResourceMain(async () => {}, {
      describe: 'no json',
      help: 'help',
    })
    assert.deepEqual(JSON.parse(io.stdout.pop()!), {
      error: 'This script has not declared JSON execution support.',
      exitCode: 1,
      ok: false,
    })
    assert.equal(process.exitCode, 1)

    process.argv = ['node', '', '--']
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    assert.match(io.stderr.pop()!, /the argv for script/)
    assert.equal(process.exitCode, 1)

    process.argv = ['node', '/tmp/setup-runner-resources.mts', '--', '--json']
    await runRunnerResourceMain(async () => {}, RUNNER_RESOURCE_SCRIPT_META)
    const ddJson = JSON.parse(io.stdout.pop()!) as {
      ok: boolean
      exitCode: number
      error: string
    }
    assert.equal(ddJson.ok, false)
    assert.equal(ddJson.exitCode, 1)
    assert.match(ddJson.error, /setup-runner-resources\.mts/)

    process.exitCode = undefined
    process.argv = ['node', '/tmp/setup-runner-resources.mts']
    await runRunnerResourceMain(async () => {
      writeRunnerResourceResult({ swapBytes: 0 })
    }, RUNNER_RESOURCE_SCRIPT_META)
    assert.equal(io.stdout.pop(), 'Runner resources: {"swapBytes":0}\n')
    assert.equal(process.exitCode, 0)

    process.argv = ['node', '/tmp/setup-runner-resources.mts', '--json']
    await runRunnerResourceMain(async () => {
      writeRunnerResourceResult({ swapBytes: 1024 })
    }, RUNNER_RESOURCE_SCRIPT_META)
    assert.equal(io.stdout.pop(), '{"swapBytes":1024}\n')

    process.argv = ['node', '/tmp/setup-runner-resources.mts']
    await runRunnerResourceMain(async () => {
      throw new Error('failed setup')
    }, RUNNER_RESOURCE_SCRIPT_META)
    assert.equal(io.stderr.pop(), 'failed setup\n')
    assert.equal(process.exitCode, 1)

    process.argv = ['node', '/tmp/setup-runner-resources.mts', '--json']
    await runRunnerResourceMain(async () => {
      throw 'raw-string-error'
    }, RUNNER_RESOURCE_SCRIPT_META)
    assert.deepEqual(JSON.parse(io.stdout.pop()!), {
      error: 'raw-string-error',
      exitCode: 1,
      ok: false,
    })
    assert.equal(process.exitCode, 1)
  })
})

describe('spawnRunnerResourceCommand', () => {
  it('resolves exit codes, spawn errors, signal exits, and timeouts', async () => {
    const ok = await spawnRunnerResourceCommand(
      process.execPath,
      ['-e', 'process.exit(0)'],
      'ignore',
      5000,
    )
    assert.deepEqual(ok, { code: 0 })

    const nonZero = await spawnRunnerResourceCommand(
      process.execPath,
      ['-e', 'process.exit(3)'],
      'ignore',
      5000,
    )
    assert.deepEqual(nonZero, { code: 3 })

    const signaled = await spawnRunnerResourceCommand(
      process.execPath,
      ['-e', 'process.kill(process.pid, "SIGKILL")'],
      'ignore',
      5000,
    )
    assert.deepEqual(signaled, { code: -1 })

    const missing = await spawnRunnerResourceCommand(
      '/nonexistent/vowen-missing-binary',
      [],
      'ignore',
      5000,
    )
    assert.deepEqual(missing, { code: -1 })

    const timedOut = await spawnRunnerResourceCommand(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 5000)'],
      'ignore',
      30,
    )
    assert.deepEqual(timedOut, { code: -1 })

    const origKill = process.kill
    let killCount = 0
    process.kill = ((pid: number, signal?: string | number) => {
      killCount += 1
      if (killCount === 1 && pid < 0) {
        throw new Error('ESRCH')
      }
      return origKill.call(process, pid, signal)
    }) as typeof process.kill
    try {
      const fallbackTimeout = await spawnRunnerResourceCommand(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 5000)'],
        'ignore',
        30,
      )
      assert.deepEqual(fallbackTimeout, { code: -1 })
      assert.ok(killCount >= 1)
    } finally {
      process.kill = origKill
    }
  })
})
