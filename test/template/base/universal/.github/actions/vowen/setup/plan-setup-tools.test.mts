import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

import {
  planChecksumsEnvExports,
  planPnpmEnvExports,
  toolsNamespace,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-tools.mts'

const TARGET_PATH = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-tools.mts',
    import.meta.url,
  ),
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href

interface WorkerResult {
  exitCode: number | string | undefined
  stderr: string
  stdout: string
}

function runEntrypointWorker(
  argv1: string,
  argv2: string | undefined,
  envOverrides: Record<string, string | undefined>,
): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      `
      import process from 'node:process'
      import { parentPort, workerData } from 'node:worker_threads'

      process.argv[1] = workerData.argv1
      if (workerData.argv2 === undefined) {
        process.argv.length = 2
      } else {
        process.argv[2] = workerData.argv2
      }
      for (const [key, value] of Object.entries(workerData.envOverrides)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
      let stdout = ''
      let stderr = ''
      const origStdoutWrite = process.stdout.write.bind(process.stdout)
      const origStderrWrite = process.stderr.write.bind(process.stderr)
      process.stdout.write = chunk => {
        stdout += String(chunk)
        return true
      }
      process.stderr.write = chunk => {
        stderr += String(chunk)
        return true
      }
      try {
        await import(workerData.targetUrl)
      } finally {
        process.stdout.write = origStdoutWrite
        process.stderr.write = origStderrWrite
      }
      parentPort.postMessage({ exitCode: process.exitCode, stdout, stderr })
      `,
      {
        eval: true,
        workerData: { argv1, argv2, envOverrides, targetUrl: TARGET_URL },
      },
    )
    worker.on('message', resolve)
    worker.on('error', reject)
  })
}

describe('plan-setup-tools.mjs', () => {
  it('toolsNamespace returns "tools" when nested or empty string for flat schema', () => {
    assert.equal(toolsNamespace(true), 'tools')
    assert.equal(toolsNamespace(false), '')
  })

  it('planChecksumsEnvExports gates VOWEN_TOOL_CHECKSUMS_FILE on extendedEnv === "true"', () => {
    assert.deepEqual(
      planChecksumsEnvExports({
        extendedEnv: 'true',
        toolsDest: '/tmp/vowen-tools.json',
      }),
      ['VOWEN_TOOL_CHECKSUMS_FILE=/tmp/vowen-tools.json'],
    )
    assert.deepEqual(
      planChecksumsEnvExports({
        extendedEnv: 'false',
        toolsDest: '/tmp/vowen-tools.json',
      }),
      [],
    )
    assert.deepEqual(
      planChecksumsEnvExports({
        extendedEnv: '',
        toolsDest: '',
      }),
      [],
    )
  })

  it('planPnpmEnvExports emits all provenance vars only when extendedEnv === "true"', () => {
    assert.deepEqual(
      planPnpmEnvExports({
        asset: 'pnpm-linux-x64',
        extendedEnv: 'true',
        integrity: 'sha512-abc',
        platform: 'linux-x64',
        pnpmBin: '/runner/bin/pnpm',
        pnpmDir: '/runner/bin',
        version: '10.1.0',
      }),
      [
        'VOWEN_TOOL_PNPM_VERSION=10.1.0',
        'VOWEN_TOOL_PNPM_PLATFORM=linux-x64',
        'VOWEN_TOOL_PNPM_ASSET=pnpm-linux-x64',
        'VOWEN_TOOL_PNPM_INTEGRITY=sha512-abc',
        'VOWEN_TOOL_PNPM_BIN=/runner/bin/pnpm',
        'VOWEN_TOOL_PNPM_DIR=/runner/bin',
      ],
    )
    assert.deepEqual(
      planPnpmEnvExports({
        asset: 'pnpm-linux-x64',
        extendedEnv: 'false',
        integrity: 'sha512-abc',
        platform: 'linux-x64',
        pnpmBin: '/runner/bin/pnpm',
        pnpmDir: '/runner/bin',
        version: '10.1.0',
      }),
      [],
    )
  })

  it('entrypoint handles namespace, pnpm-checksums-env, pnpm-env, unknown subcommands, and non-entrypoint invocations', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-plan-setup-tools-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const nestedToolsFile = path.join(dir, 'nested-tools.json')
    const flatToolsFile = path.join(dir, 'flat-tools.json')
    const otherFile = path.join(dir, 'other.mjs')
    const symlinkPath = path.join(dir, 'symlink-plan.mjs')
    writeFileSync(
      nestedToolsFile,
      JSON.stringify({ tools: { pnpm: { version: '10.1.0' } } }),
    )
    writeFileSync(
      flatToolsFile,
      JSON.stringify({ pnpm: { version: '10.1.0' } }),
    )
    writeFileSync(otherFile, '')
    symlinkSync(TARGET_PATH, symlinkPath)

    const emptyArgv = await runEntrypointWorker('', 'namespace', {})
    assert.equal(emptyArgv.exitCode, undefined)
    assert.equal(emptyArgv.stdout, '')
    assert.equal(emptyArgv.stderr, '')

    const missingArgv = await runEntrypointWorker(
      path.join(dir, 'nonexistent.mjs'),
      'namespace',
      {},
    )
    assert.equal(missingArgv.exitCode, undefined)
    assert.equal(missingArgv.stdout, '')

    const nonMatchingArgv = await runEntrypointWorker(
      otherFile,
      'namespace',
      {},
    )
    assert.equal(nonMatchingArgv.exitCode, undefined)
    assert.equal(nonMatchingArgv.stdout, '')

    const nestedNs = await runEntrypointWorker(TARGET_PATH, 'namespace', {
      TOOLS_FILE: nestedToolsFile,
    })
    assert.equal(nestedNs.exitCode, 0)
    assert.equal(nestedNs.stdout, 'tools\n')
    assert.equal(nestedNs.stderr, '')

    const symlinkNs = await runEntrypointWorker(symlinkPath, 'namespace', {
      TOOLS_FILE: flatToolsFile,
    })
    assert.equal(symlinkNs.exitCode, 0)
    assert.equal(symlinkNs.stdout, '\n')

    const missingToolsNs = await runEntrypointWorker(TARGET_PATH, 'namespace', {
      TOOLS_FILE: undefined,
    })
    assert.equal(missingToolsNs.exitCode, 0)
    assert.equal(missingToolsNs.stdout, '\n')

    const checksumsOn = await runEntrypointWorker(
      TARGET_PATH,
      'pnpm-checksums-env',
      {
        EXTENDED_ENV: 'true',
        TOOLS_DEST: '/tmp/tools.json',
      },
    )
    assert.equal(checksumsOn.exitCode, 0)
    assert.equal(
      checksumsOn.stdout,
      'VOWEN_TOOL_CHECKSUMS_FILE=/tmp/tools.json\n',
    )

    const checksumsOff = await runEntrypointWorker(
      TARGET_PATH,
      'pnpm-checksums-env',
      {
        EXTENDED_ENV: undefined,
        TOOLS_DEST: undefined,
      },
    )
    assert.equal(checksumsOff.exitCode, 0)
    assert.equal(checksumsOff.stdout, '')

    const pnpmEnvOn = await runEntrypointWorker(TARGET_PATH, 'pnpm-env', {
      ASSET: 'pnpm-darwin-arm64',
      EXTENDED_ENV: 'true',
      INTEGRITY: 'sha512-xyz',
      PLATFORM: 'darwin-arm64',
      PNPM_BIN: '/opt/pnpm/pnpm',
      PNPM_DIR: '/opt/pnpm',
      PNPM_VERSION: '10.2.0',
    })
    assert.equal(pnpmEnvOn.exitCode, 0)
    assert.equal(
      pnpmEnvOn.stdout,
      [
        'VOWEN_TOOL_PNPM_VERSION=10.2.0',
        'VOWEN_TOOL_PNPM_PLATFORM=darwin-arm64',
        'VOWEN_TOOL_PNPM_ASSET=pnpm-darwin-arm64',
        'VOWEN_TOOL_PNPM_INTEGRITY=sha512-xyz',
        'VOWEN_TOOL_PNPM_BIN=/opt/pnpm/pnpm',
        'VOWEN_TOOL_PNPM_DIR=/opt/pnpm',
        '',
      ].join('\n'),
    )

    const pnpmEnvOff = await runEntrypointWorker(TARGET_PATH, 'pnpm-env', {
      ASSET: undefined,
      EXTENDED_ENV: undefined,
      INTEGRITY: undefined,
      PLATFORM: undefined,
      PNPM_BIN: undefined,
      PNPM_DIR: undefined,
      PNPM_VERSION: undefined,
    })
    assert.equal(pnpmEnvOff.exitCode, 0)
    assert.equal(pnpmEnvOff.stdout, '')

    const unknownCmd = await runEntrypointWorker(TARGET_PATH, 'bogus', {})
    assert.equal(unknownCmd.exitCode, 1)
    assert.equal(unknownCmd.stdout, '')
    assert.equal(
      unknownCmd.stderr,
      '× plan-setup-tools.mjs: unknown subcommand "bogus".\n',
    )

    const missingCmd = await runEntrypointWorker(TARGET_PATH, undefined, {})
    assert.equal(missingCmd.exitCode, 1)
    assert.equal(
      missingCmd.stderr,
      '× plan-setup-tools.mjs: unknown subcommand "".\n',
    )
  })
})
