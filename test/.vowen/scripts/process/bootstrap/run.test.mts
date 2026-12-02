import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  runMainMinimal,
  runMainMinimalAsync,
} from '../../../../../.vowen/scripts/process/bootstrap/run.mts'
import type { ScriptMeta } from '../../../../../.vowen/scripts/process/bootstrap/run.mts'
import { abortScript } from '../../../../../.vowen/scripts/process/script-result.mts'

const BASE_META: ScriptMeta = {
  describe: 'Test script description',
  help: 'Usage: test-script [options]',
}

function setupProcessHarness(
  t: test.TestContext,
  argv: string[],
  cwd?: string,
): { stdout: string[]; stderr: string[] } {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  const origCwd = process.cwd()
  const stdout: string[] = []
  const stderr: string[] = []

  process.argv = argv
  process.exitCode = undefined
  if (cwd !== undefined) {
    process.chdir(cwd)
  }

  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    stdout.push(String(chunk))
    return true
  })
  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr.push(String(chunk))
    return true
  })

  t.after(() => {
    process.argv = origArgv
    process.exitCode = origExitCode
    process.chdir(origCwd)
  })

  return { stdout, stderr }
}

test('runMainMinimalAsync handles --help and --describe without calling main', async t => {
  const { stdout } = setupProcessHarness(t, [
    'node',
    '/tmp/my-tool.mts',
    '--help',
  ])
  let called = false
  await runMainMinimalAsync(() => {
    called = true
  }, BASE_META)
  assert.equal(called, false)
  assert.equal(process.exitCode, 0)
  assert.equal(
    stdout.join(''),
    'Test script description\n\nUsage: test-script [options]\n',
  )

  stdout.length = 0
  process.argv = ['node', '/tmp/my-tool.mts', '--describe']
  process.exitCode = undefined
  await runMainMinimalAsync(() => {
    called = true
  }, BASE_META)
  assert.equal(called, false)
  assert.equal(process.exitCode, 0)
  assert.equal(stdout.join(''), 'Test script description\n')
})

test('runMainMinimalAsync handles --describe --json with package.json version and fallbacks', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-bootstrap-ver-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  // Missing package.json -> 0.0.0 and missing argv[1] -> 'script'
  const { stdout } = setupProcessHarness(t, ['node'], tmp)
  process.argv = ['node']
  // With --describe --json and missing argv[1]
  process.argv.push('--describe', '--json')
  // Need process.argv[1] undefined for fallback 'script'
  process.argv = ['node']
  process.argv[2] = '--describe'
  process.argv[3] = '--json'

  await runMainMinimalAsync(() => {}, BASE_META)
  const missingPkgManifest = JSON.parse(stdout.join('')) as {
    name: string
    version: string
    description: string
  }
  assert.equal(missingPkgManifest.name, 'script')
  assert.equal(missingPkgManifest.version, '0.0.0')
  assert.equal(missingPkgManifest.description, BASE_META.describe)

  // Valid package.json version
  stdout.length = 0
  writeFileSync(
    path.join(tmp, 'package.json'),
    JSON.stringify({ version: '2.5.1' }),
    'utf8',
  )
  process.argv = ['node', '/dir/alpha.mts', '--describe', '--json']
  await runMainMinimalAsync(() => {}, BASE_META)
  const validManifest = JSON.parse(stdout.join('')) as {
    name: string
    version: string
  }
  assert.equal(validManifest.name, 'alpha.mts')
  assert.equal(validManifest.version, '2.5.1')

  // Non-string version in package.json -> 0.0.0
  stdout.length = 0
  writeFileSync(
    path.join(tmp, 'package.json'),
    JSON.stringify({ version: 42 }),
    'utf8',
  )
  await runMainMinimalAsync(() => {}, BASE_META)
  const badVerManifest = JSON.parse(stdout.join('')) as { version: string }
  assert.equal(badVerManifest.version, '0.0.0')
})

test('runMainMinimalAsync rejects bare -- and undeclared --json', async t => {
  const { stdout, stderr } = setupProcessHarness(t, [
    'node',
    '/tmp/tool.mts',
    '--',
    '--flag',
  ])
  await runMainMinimalAsync(() => {}, BASE_META)
  assert.equal(process.exitCode, 1)
  assert.match(stderr.join(''), /bare `--`/)
  assert.equal(stdout.length, 0)

  stderr.length = 0
  process.exitCode = undefined
  process.argv = ['node', '/tmp/tool.mts', '--json']
  await runMainMinimalAsync(() => {}, BASE_META)
  assert.equal(process.exitCode, 1)
  const parsed = JSON.parse(stdout.join('')) as {
    ok: boolean
    exitCode: number
    error: string
  }
  assert.equal(parsed.ok, false)
  assert.equal(parsed.exitCode, 1)
  assert.match(parsed.error, /JSON execution support/)
})

test('runMainMinimalAsync handles return codes, void, ScriptResult, and errors', async t => {
  const { stdout, stderr } = setupProcessHarness(t, ['node', '/tmp/tool.mts'])

  // Void return with unset exitCode -> 0
  await runMainMinimalAsync(() => {}, BASE_META)
  assert.equal(process.exitCode, 0)

  // Void return when main already set exitCode -> preserved
  process.exitCode = undefined
  await runMainMinimalAsync(() => {
    process.exitCode = 4
  }, BASE_META)
  assert.equal(process.exitCode, 4)

  // Numeric return
  process.exitCode = undefined
  await runMainMinimalAsync(() => 3, BASE_META)
  assert.equal(process.exitCode, 3)

  // ScriptResult with error in non-json mode -> writes stderr
  stderr.length = 0
  process.exitCode = undefined
  await runMainMinimalAsync(() => ({ exitCode: 2, error: 'boom' }), BASE_META)
  assert.equal(process.exitCode, 2)
  assert.equal(stderr.join(''), 'boom\n')

  // JSON 'result' mode with object result
  stdout.length = 0
  process.exitCode = undefined
  process.argv = ['node', '/tmp/tool.mts', '--json']
  await runMainMinimalAsync(() => ({ exitCode: 0, data: { count: 2 } }), {
    ...BASE_META,
    json: 'result',
  })
  assert.equal(process.exitCode, 0)
  assert.deepEqual(JSON.parse(stdout.join('')), {
    ok: true,
    exitCode: 0,
    data: { count: 2 },
  })

  // JSON 'result' mode with void return
  stdout.length = 0
  process.exitCode = undefined
  await runMainMinimalAsync(() => {}, { ...BASE_META, json: 'result' })
  assert.deepEqual(JSON.parse(stdout.join('')), {
    ok: true,
    exitCode: 0,
  })

  // JSON 'native' mode does not wrap result
  stdout.length = 0
  process.exitCode = undefined
  await runMainMinimalAsync(() => 0, { ...BASE_META, json: 'native' })
  assert.equal(stdout.length, 0)
  assert.equal(process.exitCode, 0)

  // ScriptExit in non-json mode
  stderr.length = 0
  process.exitCode = undefined
  process.argv = ['node', '/tmp/tool.mts']
  await runMainMinimalAsync(() => {
    abortScript(7)
  }, BASE_META)
  assert.equal(process.exitCode, 7)
  assert.match(stderr.join(''), /exit code 7/)
})

test('runMainMinimal triggers runMainMinimalAsync', t => {
  const { stdout } = setupProcessHarness(t, [
    'node',
    '/tmp/tool.mts',
    '--describe',
  ])
  runMainMinimal(() => {}, BASE_META)
  assert.equal(process.exitCode, 0)
  assert.equal(stdout.join(''), 'Test script description\n')
})
