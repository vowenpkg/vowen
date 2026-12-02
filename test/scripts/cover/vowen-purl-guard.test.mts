import assert from 'node:assert/strict'
import * as realChildProcess from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface MockSpawnResult {
  status: number | null
  stdout?: string
  stderr?: string
}

type SpawnHandler = (
  command: string,
  args?: readonly string[],
  options?: realChildProcess.SpawnSyncOptions,
) => MockSpawnResult

const MOCK_KEY = Symbol.for('vowen.test.purlGuardCoverMocks')
const mockState: {
  calls: Array<{
    command: string
    args: readonly string[]
    options?: realChildProcess.SpawnSyncOptions
  }>
  spawnSync?: SpawnHandler
} = {
  calls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:purl-guard-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realCp from 'node:child_process'
          const state = globalThis[Symbol.for('vowen.test.purlGuardCoverMocks')]
          export * from 'node:child_process'
          export function spawnSync(command, args = [], options) {
            state.calls.push({ command, args, options })
            if (state.spawnSync) {
              return state.spawnSync(command, args, options)
            }
            return realCp.spawnSync(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/scripts/cover/vowen-purl-guard.mts') &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: 'mock:purl-guard-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  findExecutableBinaries,
  parseLlvmCovTotalLinePct,
  runPurlGuardCoverage,
} = await import('../../../scripts/cover/vowen-purl-guard.mts')

const scriptPath = fileURLToPath(
  new URL('../../../scripts/cover/vowen-purl-guard.mts', import.meta.url),
)

describe('scripts/cover/vowen-purl-guard.mts', () => {
  it('parseLlvmCovTotalLinePct extracts TOTAL line coverage and rejects invalid reports', () => {
    const report = [
      'Filename                      Regions    Missed Regions     Cover   Functions  Missed Functions  Executed       Lines      Missed Lines     Cover',
      '---------------------------------------------------------------------------------------------------------------------------------------------------',
      'src/main.rs                       120                 2    98.33%          14                 0   100.00%          95                 1    98.95%',
      '---------------------------------------------------------------------------------------------------------------------------------------------------',
      'TOTAL                             120                 2    98.33%          14                 0   100.00%         200                 1    99.50%',
    ].join('\n')

    assert.equal(parseLlvmCovTotalLinePct(report), 99.5)
    assert.throws(
      () => parseLlvmCovTotalLinePct('no total line here\n'),
      /Could not parse TOTAL line coverage from llvm-cov report\./u,
    )
  })

  it('findExecutableBinaries finds sorted matching executable binaries and ignores artifacts', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-purl-bins-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))

    const nested = path.join(root, 'deps')
    mkdirSync(nested, { recursive: true })

    const binMain = path.join(root, 'vowen-purl-guard')
    const binDep = path.join(nested, 'vowen_purl_guard-abc123')
    const nonExec = path.join(nested, 'vowen-purl-guard')
    const depFile = path.join(nested, 'vowen_purl_guard-abc123.d')
    const rmetaFile = path.join(nested, 'vowen_purl_guard-abc123.rmeta')
    const unrelated = path.join(nested, 'other-tool')

    for (const file of [
      binMain,
      binDep,
      nonExec,
      depFile,
      rmetaFile,
      unrelated,
    ]) {
      writeFileSync(file, 'stub')
    }
    chmodSync(binMain, 0o755)
    chmodSync(binDep, 0o755)
    chmodSync(nonExec, 0o644)
    chmodSync(depFile, 0o755)
    chmodSync(rmetaFile, 0o755)
    chmodSync(unrelated, 0o755)

    assert.deepEqual(findExecutableBinaries(root), [binDep, binMain].toSorted())
  })

  it('runPurlGuardCoverage reports failures across each subprocess stage', t => {
    t.after(() => {
      mockState.spawnSync = undefined
      mockState.calls.length = 0
    })

    // Stage 1: JS coverage fails (non-zero and null status)
    for (const status of [1, null]) {
      mockState.calls.length = 0
      mockState.spawnSync = () => ({ status })
      assert.throws(
        () => runPurlGuardCoverage(),
        /purl-guard JS coverage failed \(exit 1\)\./u,
      )
    }

    // Stage 2: rustc --print sysroot fails
    mockState.spawnSync = (cmd, args) => {
      if (cmd === process.execPath) {
        return { status: 0 }
      }
      if (args?.includes('sysroot')) {
        return { status: 1, stdout: '' }
      }
      return { status: 0, stdout: '' }
    }
    assert.throws(
      () => runPurlGuardCoverage(),
      /Could not resolve rustc sysroot for llvm-cov\./u,
    )

    // Stage 3: rustc -vV missing host triple
    mockState.spawnSync = (cmd, args) => {
      if (cmd === process.execPath) {
        return { status: 0 }
      }
      if (args?.includes('sysroot')) {
        return { status: 0, stdout: '/rust/sysroot\n' }
      }
      if (args?.includes('-vV')) {
        return { status: 0, stdout: 'rustc 1.85.0\n' }
      }
      return { status: 0, stdout: '' }
    }
    assert.throws(
      () => runPurlGuardCoverage(),
      /Could not resolve rustc host triple for llvm-cov\./u,
    )

    // Stage 4: cargo test fails (non-zero and null status)
    for (const status of [2, null]) {
      mockState.spawnSync = (cmd, args) => {
        if (cmd === process.execPath) {
          return { status: 0 }
        }
        if (args?.includes('sysroot')) {
          return { status: 0, stdout: '/rust/sysroot\n' }
        }
        if (args?.includes('-vV')) {
          return { status: 0, stdout: 'host: aarch64-apple-darwin\n' }
        }
        if (args?.[0] === 'test') {
          return { status }
        }
        return { status: 0 }
      }
      assert.throws(
        () => runPurlGuardCoverage(),
        new RegExp(
          `purl-guard Rust tests failed \\(exit ${status ?? 1}\\)\\.`,
          'u',
        ),
      )
    }

    // Stage 5: llvm-profdata merge fails
    mockState.spawnSync = (cmd, args) => {
      if (cmd === process.execPath) {
        return { status: 0 }
      }
      if (args?.includes('sysroot')) {
        return { status: 0, stdout: '/rust/sysroot\n' }
      }
      if (args?.includes('-vV')) {
        return { status: 0, stdout: 'host: aarch64-apple-darwin\n' }
      }
      if (args?.[0] === 'test') {
        return { status: 0 }
      }
      if (cmd.endsWith('llvm-profdata')) {
        return { status: 1 }
      }
      return { status: 0 }
    }
    assert.throws(() => runPurlGuardCoverage(), /llvm-profdata merge failed\./u)

    // Stage 6: llvm-cov report fails
    mockState.spawnSync = (cmd, args) => {
      if (cmd === process.execPath) {
        return { status: 0 }
      }
      if (args?.includes('sysroot')) {
        return { status: 0, stdout: '/rust/sysroot\n' }
      }
      if (args?.includes('-vV')) {
        return { status: 0, stdout: 'host: aarch64-apple-darwin\n' }
      }
      if (args?.[0] === 'test') {
        const targetDir = args[args.indexOf('--target-dir') + 1]!
        mkdirSync(path.join(targetDir, 'debug'), { recursive: true })
        return { status: 0 }
      }
      if (cmd.endsWith('llvm-profdata')) {
        return { status: 0 }
      }
      if (cmd.endsWith('llvm-cov')) {
        return { status: 1, stderr: 'bad profile' }
      }
      return { status: 0 }
    }
    assert.throws(
      () => runPurlGuardCoverage(),
      /llvm-cov report failed: bad profile/u,
    )
  })

  it('runPurlGuardCoverage validates threshold, cleans up temp dir, and returns coverage', t => {
    const stdoutChunks: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    })
    t.after(() => {
      mockState.spawnSync = undefined
      mockState.calls.length = 0
    })

    let observedTmpDir = ''
    let reportPct = '97.25%'

    mockState.spawnSync = (cmd, args, options) => {
      if (cmd === process.execPath) {
        return { status: 0 }
      }
      if (args?.includes('sysroot')) {
        return { status: 0, stdout: '/rust/sysroot\n' }
      }
      if (args?.includes('-vV')) {
        return { status: 0, stdout: 'host: aarch64-apple-darwin\n' }
      }
      if (args?.[0] === 'test') {
        const targetDir = args[args.indexOf('--target-dir') + 1]!
        observedTmpDir = path.dirname(targetDir)
        const debugDeps = path.join(targetDir, 'debug', 'deps')
        mkdirSync(debugDeps, { recursive: true })
        const bin = path.join(debugDeps, 'vowen-purl-guard')
        writeFileSync(bin, 'bin')
        chmodSync(bin, 0o755)
        writeFileSync(path.join(observedTmpDir, 'cov-1.profraw'), 'raw')
        assert.equal(options?.env?.RUSTFLAGS, '-C instrument-coverage')
        return { status: 0 }
      }
      if (cmd.endsWith('llvm-profdata')) {
        assert.ok(args?.some(arg => arg.endsWith('cov-1.profraw')))
        return { status: 0 }
      }
      if (cmd.endsWith('llvm-cov')) {
        assert.ok(args?.includes('--object'))
        return {
          status: 0,
          stdout: `TOTAL 10 0 100.00% 5 0 100.00% 100 1 ${reportPct}\n`,
        }
      }
      return { status: 0 }
    }

    assert.throws(
      () => runPurlGuardCoverage(99),
      /purl-guard Rust line coverage 97\.25% is below 99%\./u,
    )
    assert.equal(existsSync(observedTmpDir), false)

    stdoutChunks.length = 0
    reportPct = '99.75%'
    const result = runPurlGuardCoverage(99)
    assert.deepEqual(result, { jsPassed: true, rustLinePct: 99.75 })
    assert.match(stdoutChunks.join(''), /99\.75%/u)
    assert.equal(existsSync(observedTmpDir), false)
  })

  it('executes CLI entrypoint when invoked directly', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-purl-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const cpMock = path.join(dir, 'mock-cp.mjs')
    const preload = path.join(dir, 'preload.mjs')

    writeFileSync(
      cpMock,
      `import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
export function spawnSync(cmd, args = []) {
  if (cmd === process.execPath) return { status: 0 }
  if (args.includes('sysroot')) return { status: 0, stdout: '/rust/sysroot\\n' }
  if (args.includes('-vV')) return { status: 0, stdout: 'host: aarch64-apple-darwin\\n' }
  if (args[0] === 'test') {
    const targetDir = args[args.indexOf('--target-dir') + 1]
    const tmpDir = path.dirname(targetDir)
    mkdirSync(path.join(targetDir, 'debug'), { recursive: true })
    const bin = path.join(targetDir, 'debug', 'vowen-purl-guard')
    writeFileSync(bin, 'bin')
    chmodSync(bin, 0o755)
    writeFileSync(path.join(tmpDir, 'cov.profraw'), 'raw')
    return { status: 0 }
  }
  if (cmd.endsWith('llvm-profdata')) return { status: 0 }
  if (cmd.endsWith('llvm-cov')) {
    return { status: 0, stdout: 'TOTAL 10 0 100.00% 5 0 100.00% 100 0 100.00%\\n' }
  }
  return { status: 0 }
}
`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/scripts/cover/vowen-purl-guard.mts') && specifier === 'node:child_process') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const cli = realChildProcess.spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      { encoding: 'utf8' },
    )
    assert.equal(cli.status, 0, cli.stderr)
    assert.match(cli.stdout, /100\.00%/u)
  })
})
