import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  CLIPBOARD_COMMANDS,
  copyToClipboard,
  copyUrlPrefix,
  decodeCopyText,
  main,
} from '../../../.vowen/scripts/clipboard-decode.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/clipboard-decode.mts', import.meta.url),
)

test('CLIPBOARD_COMMANDS and copyUrlPrefix define expected platform commands and scheme', () => {
  assert.deepEqual(CLIPBOARD_COMMANDS['darwin'], [['pbcopy']])
  assert.deepEqual(CLIPBOARD_COMMANDS['win32'], [['clip.exe']])
  assert.equal(CLIPBOARD_COMMANDS['linux']?.length, 3)
  assert.equal(copyUrlPrefix(), 'x-vowen-security--vowen://copy?text=')
})

test('decodeCopyText decodes valid copy URLs and bare payloads, and rejects malformed inputs', () => {
  assert.equal(decodeCopyText(undefined), undefined)
  assert.equal(decodeCopyText(''), undefined)
  assert.equal(
    decodeCopyText('x-vowen-security--vowen://copy?text='),
    undefined,
  )
  assert.equal(
    decodeCopyText('x-vowen-security--vowen://copy?text=hello%20world'),
    'hello world',
  )
  assert.equal(
    decodeCopyText('x-vowen-security--vowen://copy?text=a%2Bb%25c'),
    'a+b%c',
  )
  assert.equal(decodeCopyText('bare%20phrase%21'), 'bare phrase!')
  assert.equal(decodeCopyText('https://example.com/copy?text=hi'), undefined)
  assert.equal(
    decodeCopyText('x-vowen-security--vowen://next-model?provider=x'),
    undefined,
  )
  assert.equal(
    decodeCopyText('x-vowen-security--vowen://copy?text=%E0%A4%A'),
    undefined,
  )
  assert.equal(decodeCopyText('%A'), undefined)
})

test('copyToClipboard returns false for unknown platforms', () => {
  assert.equal(copyToClipboard('hello', 'freebsd'), false)
})

test('main handles invalid inputs and --print mode without trailing newline', t => {
  const origArgv = process.argv
  const chunks: string[] = []
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
    chunks.push(String(chunk))
    return true
  })
  t.after(() => {
    process.argv = origArgv
  })

  process.argv = [process.execPath, SCRIPT_PATH]
  assert.equal(main([]), 1)
  assert.equal(main(['https://bad.example']), 1)
  assert.equal(main(['--print']), 1)
  assert.equal(
    main(['--print', 'x-vowen-security--vowen://copy?text=approve%20now']),
    0,
  )
  assert.equal(chunks.join(''), 'approve now')
})

test('copyToClipboard and CLI entrypoint handle darwin, linux fallbacks, win32, and --help', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-clip-cli-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))

  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/clipboard-decode\.mts/,
  )

  const printResult = spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      '--print',
      'x-vowen-security--vowen://copy?text=exact%20phrase%2B1',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(printResult.status, 0, printResult.stderr)
  assert.equal(printResult.stdout, 'exact phrase+1')

  const childMock = path.join(tmpdir, 'child-process-mock.mjs')
  const preload = path.join(tmpdir, 'preload.mjs')
  const callsLog = path.join(tmpdir, 'calls.jsonl')

  writeFileSync(
    childMock,
    `import { appendFileSync } from 'node:fs'
import process from 'node:process'
export function spawnSync(binary, args, options) {
  appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ binary, args, input: options?.input }) + '\\n')
  const mode = process.env.TEST_CLIP_MODE
  if (mode === 'throw-then-succeed') {
    if (binary === 'wl-copy') {
      throw new Error('ENOENT')
    }
    if (binary === 'xclip') {
      return { status: 1 }
    }
    return { status: 0 }
  }
  if (mode === 'all-fail') {
    return { status: 1 }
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
    if (
      ctx.parentURL?.endsWith('/.vowen/scripts/clipboard-decode.mts') &&
      specifier === './process/child-process.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliOk = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      SCRIPT_PATH,
      'x-vowen-security--vowen://copy?text=hello%20clip',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_CLIP_MODE: 'ok' },
    },
  )
  assert.equal(cliOk.status, 0, cliOk.stderr)

  const cliFail = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      SCRIPT_PATH,
      'x-vowen-security--vowen://copy?text=hello%20clip',
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, TEST_CLIP_MODE: 'all-fail' },
    },
  )
  assert.equal(cliFail.status, 1)

  const runner = path.join(tmpdir, 'run-platforms.mjs')
  writeFileSync(
    runner,
    `import assert from 'node:assert/strict'
import process from 'node:process'
import { copyToClipboard } from ${JSON.stringify(pathToFileURL(SCRIPT_PATH).href)}

process.env.TEST_CLIP_MODE = 'ok'
assert.equal(copyToClipboard('darwin-text', 'darwin'), true)
assert.equal(copyToClipboard('win-text', 'win32'), true)

process.env.TEST_CLIP_MODE = 'throw-then-succeed'
assert.equal(copyToClipboard('linux-text', 'linux'), true)

process.env.TEST_CLIP_MODE = 'all-fail'
assert.equal(copyToClipboard('fail-text', 'linux'), false)
`,
  )
  const platformCheck = spawnSync(
    process.execPath,
    ['--import', preload, runner],
    { encoding: 'utf8' },
  )
  assert.equal(platformCheck.status, 0, platformCheck.stderr)
})
