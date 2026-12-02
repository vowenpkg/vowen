import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { locations } from '../../src/vowen/daemon.mts'

const ROOT = path.resolve(import.meta.dirname, '../..')

function runEntry(
  entry: string,
  args: string[],
  options: { input?: string; env?: NodeJS.ProcessEnv } = {},
) {
  return spawnSync(process.execPath, [path.join(ROOT, entry), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15_000,
    input: options.input,
    env: options.env ?? process.env,
  })
}

async function waitForSocket(
  socketPath: string,
  childExited: { value: boolean; code: number | null; stderr: string },
) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (childExited.value) {
      throw new Error(
        `Daemon exited early (${childExited.code}): ${childExited.stderr}`,
      )
    }
    if (existsSync(socketPath)) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for daemon socket ${socketPath}`)
}

test('bin/vowen.mts runs CLI commands and reports errors with exit code 1', () => {
  const ok = runEntry('bin/vowen.mts', ['contexts', '--json'])
  assert.equal(ok.status, 0, ok.stderr)
  const contexts = JSON.parse(ok.stdout)
  assert.equal(typeof contexts, 'object')
  assert.ok(contexts !== null)

  const bad = runEntry('bin/vowen.mts', ['setup', '--apply', '--dry-run'])
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /Vowen: Choose either --apply or --dry-run/)
})

test('bin/vowen-mcp.mts handles help, usage errors, and JSON-RPC stdio', t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-bin-mcp-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  for (const helpFlag of ['--help', '-h']) {
    const help = runEntry('bin/vowen-mcp.mts', [helpFlag])
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /vowen-mcp/)
  }

  for (const badArgs of [['--bogus'], ['--home'], ['--home', home, 'extra']]) {
    const bad = runEntry('bin/vowen-mcp.mts', badArgs)
    assert.equal(bad.status, 1)
    assert.match(
      bad.stderr,
      /Vowen MCP: Usage: vowen-mcp \[--home <private-vowen-directory>\]/,
    )
  }

  const request =
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover' }) + '\n'
  const servedWithHome = runEntry('bin/vowen-mcp.mts', ['--home', home], {
    input: request,
  })
  assert.equal(servedWithHome.status, 0, servedWithHome.stderr)
  const response = JSON.parse(servedWithHome.stdout.trim())
  assert.equal(response.id, 1)
  assert.ok(Array.isArray(response.result?.supportedVersions))

  const servedDefault = runEntry('bin/vowen-mcp.mts', [], {
    input: '',
    env: { ...process.env, HOME: home, USERPROFILE: home, VOWEN_HOME: home },
  })
  assert.equal(servedDefault.status, 0, servedDefault.stderr)
})

test('bin/vowen-daemon.mts validates arguments and serves until stopped', async t => {
  const homeExplicit = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-bin-daemon-a-'),
  )
  const homeDefault = mkdtempSync(path.join(os.tmpdir(), 'vowen-bin-daemon-b-'))
  const children: Array<ReturnType<typeof spawn>> = []
  t.after(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
    }
    rmSync(homeExplicit, { recursive: true, force: true })
    rmSync(homeDefault, { recursive: true, force: true })
  })

  for (const badArgs of [
    ['--bogus'],
    ['--home'],
    ['--home', homeExplicit, 'extra'],
  ]) {
    const bad = runEntry('bin/vowen-daemon.mts', badArgs)
    assert.equal(bad.status, 1)
    assert.match(
      bad.stderr,
      /Vowen daemon: Usage: vowen-daemon \[--home <private-vowen-directory>\]/,
    )
  }

  for (const [args, home, env] of [
    [['--home', homeExplicit], homeExplicit, process.env],
    [
      [],
      homeDefault,
      {
        ...process.env,
        HOME: homeDefault,
        USERPROFILE: homeDefault,
        VOWEN_HOME: homeDefault,
      },
    ],
  ] as const) {
    const socketPath = locations(home).socket
    const child = spawn(
      process.execPath,
      [path.join(ROOT, 'bin/vowen-daemon.mts'), ...args],
      {
        cwd: ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    children.push(child)
    let stderr = ''
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    const exited = { value: false, code: null as number | null, stderr: '' }
    const exitPromise = new Promise<{
      code: number | null
      signal: NodeJS.Signals | null
    }>(resolve => {
      child.once('exit', (code, signal) => {
        exited.value = true
        exited.code = code
        exited.stderr = stderr
        resolve({ code, signal })
      })
    })
    await waitForSocket(socketPath, exited)
    child.kill('SIGTERM')
    const exitResult = await exitPromise
    assert.equal(exitResult.code, 0, stderr)
    assert.equal(exitResult.signal, null, stderr)
  }
})
