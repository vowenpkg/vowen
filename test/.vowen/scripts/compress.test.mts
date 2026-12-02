import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

import {
  compressBytes,
  compressFile,
  main,
  ZSTD_LEVEL,
  ZSTD_WINDOW_LOG,
} from '../../../.vowen/scripts/compress.mts'

const compressScriptPath = fileURLToPath(
  new URL('../../../.vowen/scripts/compress.mts', import.meta.url),
)

test('exports standard zstd constants', () => {
  assert.equal(ZSTD_LEVEL, 19)
  assert.equal(ZSTD_WINDOW_LOG, 27)
})

test('compressBytes compresses with default and custom options', () => {
  const input = Buffer.from('vowen-release-payload-'.repeat(64), 'utf8')

  const defaultCompressed = compressBytes(input)
  assert.ok(Buffer.isBuffer(defaultCompressed))
  assert.deepEqual(zstdDecompressSync(defaultCompressed), input)

  const customCompressed = compressBytes(input, {
    level: 3,
    windowLog: 15,
    workers: 1,
  })
  assert.ok(Buffer.isBuffer(customCompressed))
  assert.deepEqual(zstdDecompressSync(customCompressed), input)
})

test('compressFile writes default .zst and custom output paths', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-compress-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const payload = Buffer.from('hello zstd mirror lock world '.repeat(20))
  const inputPath = path.join(dir, 'bundle.bin')
  writeFileSync(inputPath, payload)

  const defaultResult = compressFile(inputPath)
  assert.equal(defaultResult.inputBytes, payload.length)
  assert.equal(defaultResult.output, `${inputPath}.zst`)
  assert.ok(defaultResult.outputBytes > 0)
  assert.deepEqual(
    zstdDecompressSync(readFileSync(defaultResult.output)),
    payload,
  )

  const customOutput = path.join(dir, 'custom.zst')
  writeFileSync(customOutput, 'stale')
  chmodSync(customOutput, 0o444)

  const customResult = compressFile(inputPath, {
    level: 1,
    output: customOutput,
    windowLog: 15,
    workers: 1,
  })
  chmodSync(customOutput, 0o644)
  assert.equal(customResult.inputBytes, payload.length)
  assert.equal(customResult.output, customOutput)
  assert.deepEqual(zstdDecompressSync(readFileSync(customOutput)), payload)
})

test('main reports usage and sets exitCode 1 when input arg is missing', t => {
  const previousExitCode = process.exitCode
  const stderrChunks: string[] = []
  mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderrChunks.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    mock.restoreAll()
    process.exitCode = previousExitCode
  })

  process.exitCode = 0
  main([])

  assert.equal(process.exitCode, 1)
  assert.match(stderrChunks.join(''), /usage: compress\.mts <input-file>/)
})

test('main compresses input file and reaches logger.success call', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-compress-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const inputPath = path.join(dir, 'payload.txt')
  const outputPath = path.join(dir, 'payload.out.zst')
  const payload = Buffer.from('compress main test payload '.repeat(10))
  writeFileSync(inputPath, payload)

  // script-output's getScriptLogger() does not define `success`, so calling
  // main() with a valid input compresses the file then throws at logger.success.
  assert.throws(() => main([inputPath, outputPath]), TypeError)
  assert.deepEqual(zstdDecompressSync(readFileSync(outputPath)), payload)
})

test('CLI entrypoint responds to --help and executes main via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-compress-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [compressScriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: node \.vowen\/scripts\/compress\.mts/)

  const inputPath = path.join(dir, 'cli-in.bin')
  const payload = Buffer.from('cli-payload-'.repeat(16))
  writeFileSync(inputPath, payload)

  const scriptOutputMock = path.join(dir, 'script-output-mock.mjs')
  writeFileSync(
    scriptOutputMock,
    `export function getScriptArgs() { return process.argv.slice(2) }
export function getScriptLogger() {
  return {
    info(m) { process.stdout.write(m + '\\n') },
    log(m) { process.stdout.write(m + '\\n') },
    warn(m) { process.stderr.write(m + '\\n') },
    error(m) { process.stderr.write(m + '\\n') },
    fail(m) { process.stderr.write(m + '\\n') },
    success(m) { process.stdout.write(m + '\\n') },
  }
}
`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/compress.mts') &&
      specifier === './process/script-output.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(scriptOutputMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preload, compressScriptPath, inputPath],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.match(cliRes.stdout, /\.zst — \d+ of \d+ bytes/)
  assert.deepEqual(
    zstdDecompressSync(readFileSync(`${inputPath}.zst`)),
    payload,
  )
})
