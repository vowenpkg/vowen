import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  admissibleLadder,
  BALANCER_PORT,
  configuredRung,
  DEFAULT_REPORT_MODEL,
  inspectRunningProxy,
  listeningPid,
  main,
  pinnedPrimaryFromEnviron,
  PRIMARY_ENV,
  proxyServesRepo,
  readCommand,
  stalenessNote,
} from '../../../../../.vowen/scripts/ai/balancer/active-rung.mts'
import type { RunningProxy } from '../../../../../.vowen/scripts/ai/balancer/active-rung.mts'
import { PURPOSE_ENV } from '../../../../../.vowen/scripts/ai/balancer/rung-policy.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/ai/balancer/active-rung.mts',
    import.meta.url,
  ),
)

function createFakeProcessTools(
  dir: string,
  config: {
    readonly pidOutput?: string | undefined
    readonly lstartOutput?: string | undefined
    readonly cwdOutput?: string | undefined
    readonly environOutput?: string | undefined
  },
): string {
  const lsofScript = path.join(dir, 'lsof')
  const psScript = path.join(dir, 'ps')
  writeFileSync(
    lsofScript,
    `#!/bin/sh
case "$*" in
  *-iTCP:*)
    cat <<'VOWEN_EOF'
${config.pidOutput ?? ''}
VOWEN_EOF
    ;;
  *-Fn*)
    cat <<'VOWEN_EOF'
${config.cwdOutput ?? ''}
VOWEN_EOF
    ;;
esac
`,
  )
  writeFileSync(
    psScript,
    `#!/bin/sh
case "$1" in
  -o)
    cat <<'VOWEN_EOF'
${config.lstartOutput ?? ''}
VOWEN_EOF
    ;;
  eww)
    cat <<'VOWEN_EOF'
${config.environOutput ?? ''}
VOWEN_EOF
    ;;
esac
`,
  )
  chmodSync(lsofScript, 0o755)
  chmodSync(psScript, 0o755)
  return dir
}

test('readCommand returns stdout on success and empty string on failure', async () => {
  const out = await readCommand(process.execPath, [
    '-e',
    'process.stdout.write("ok-line\\n")',
  ])
  assert.equal(out, 'ok-line\n')

  const failed = await readCommand(process.execPath, ['-e', 'process.exit(2)'])
  assert.equal(failed, '')

  const missing = await readCommand('definitely-missing-command-vowen-test', [])
  assert.equal(missing, '')
})

test('readCommand handles Uint8Array and non-buffer stdout via child-process hooks', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-readcmd-hook-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const childMockPath = path.join(tmp, 'child-process-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')
  writeFileSync(
    childMockPath,
    `export async function spawn(command) {
  if (command === 'bytes') {
    return { stdout: new TextEncoder().encode('from-bytes\\n') }
  }
  return { stdout: 12345 }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/active-rung.mts') &&
      specifier === '../../process/child-process.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(childMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { readCommand } from ${JSON.stringify(pathToFileURL(scriptPath).href)}
assert.equal(await readCommand('bytes', []), 'from-bytes\\n')
assert.equal(await readCommand('other', []), '')
`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
})

test('listeningPid and inspectRunningProxy parse lsof and ps outputs safely', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-active-rung-tools-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const savedPath = process.env.PATH
  t.after(() => {
    process.env.PATH = savedPath
  })

  // 1. Empty lsof output -> undefined
  const emptyDir = mkdtempSync(path.join(tmp, 'empty-'))
  createFakeProcessTools(emptyDir, { pidOutput: '' })
  process.env.PATH = `${emptyDir}:${savedPath ?? ''}`
  assert.equal(await listeningPid(), undefined)
  assert.equal(await inspectRunningProxy(), undefined)

  // 2. Non-numeric pid -> undefined
  const badPidDir = mkdtempSync(path.join(tmp, 'badpid-'))
  createFakeProcessTools(badPidDir, { pidOutput: 'not-a-pid\n' })
  process.env.PATH = `${badPidDir}:${savedPath ?? ''}`
  assert.equal(await listeningPid({ port: BALANCER_PORT + 1 }), undefined)

  // 3. Valid pid with existing cwd and pinned primary
  const validDir = mkdtempSync(path.join(tmp, 'valid-'))
  createFakeProcessTools(validDir, {
    cwdOutput: `p4242\nn${tmp}\n`,
    environOutput: `4242 node ${PRIMARY_ENV}=anthropic PATH=/usr/bin`,
    lstartOutput: 'Mon Nov 28 10:00:00 2026\n',
    pidOutput: '4242\n',
  })
  process.env.PATH = `${validDir}:${savedPath ?? ''}`
  assert.equal(await listeningPid({ port: 7780 }), 4242)
  const proxy = await inspectRunningProxy({ port: 7780 })
  assert.deepEqual(proxy, {
    cwd: tmp,
    cwdExists: true,
    pid: 4242,
    pinnedPrimary: 'anthropic',
    startedAt: 'Mon Nov 28 10:00:00 2026',
  })

  // 4. Valid pid with missing cwd line, empty lstart, no pin
  const sparseDir = mkdtempSync(path.join(tmp, 'sparse-'))
  createFakeProcessTools(sparseDir, {
    cwdOutput: 'p9999\n',
    environOutput: '9999 node PATH=/usr/bin',
    lstartOutput: '',
    pidOutput: '9999\n',
  })
  process.env.PATH = `${sparseDir}:${savedPath ?? ''}`
  const sparseProxy = await inspectRunningProxy()
  assert.deepEqual(sparseProxy, {
    cwd: undefined,
    cwdExists: false,
    pid: 9999,
    pinnedPrimary: undefined,
    startedAt: undefined,
  })
})

test('pinnedPrimaryFromEnviron, configuredRung, admissibleLadder, proxyServesRepo, and stalenessNote', () => {
  assert.equal(
    pinnedPrimaryFromEnviron(`FOO=1 ${PRIMARY_ENV}=synthetic BAR=2`),
    'synthetic',
  )
  assert.equal(pinnedPrimaryFromEnviron('FOO=1 BAR=2'), undefined)

  const defaultRung = configuredRung()
  assert.equal(defaultRung.purpose, 'general')
  assert.equal(defaultRung.verdict.admitted, true)

  const customModelRung = configuredRung('unknown-non-anthropic-model', {
    [PURPOSE_ENV]: 'config-repair',
  })
  assert.equal(customModelRung.purpose, 'config-repair')
  assert.equal(customModelRung.wireModel, defaultRung.effective)

  const generalLadder = admissibleLadder()
  const repairLadder = admissibleLadder(DEFAULT_REPORT_MODEL, {
    [PURPOSE_ENV]: 'config-repair',
  })
  assert.ok(generalLadder.length > 0)
  assert.ok(repairLadder.length >= generalLadder.length)

  const running: RunningProxy = {
    cwd: '/repo/a',
    cwdExists: true,
    pid: 100,
    pinnedPrimary: 'fireworks-ai',
    startedAt: 'now',
  }
  assert.equal(proxyServesRepo(running, '/repo/a'), true)
  assert.equal(proxyServesRepo(running, '/repo/b'), false)
  assert.equal(
    proxyServesRepo({ ...running, cwdExists: false }, '/repo/a'),
    false,
  )

  assert.equal(stalenessNote(undefined, 'fireworks-ai'), undefined)
  assert.equal(stalenessNote(running, 'fireworks-ai'), undefined)
  assert.equal(
    stalenessNote({ ...running, pinnedPrimary: undefined }, 'fireworks-ai'),
    undefined,
  )
  assert.match(
    stalenessNote({ ...running, pinnedPrimary: 'anthropic' }, 'fireworks-ai')!,
    /STALE: pid 100 is pinned to anthropic/,
  )
  assert.match(
    stalenessNote(
      { ...running, cwd: '/gone', cwdExists: false },
      'fireworks-ai',
    )!,
    /from \/gone, which no longer exists/,
  )
  assert.match(
    stalenessNote(
      { ...running, cwd: undefined, cwdExists: false },
      'fireworks-ai',
    )!,
    /from an unknown directory, which no longer exists/,
  )
})

test('main renders text and JSON for absent, healthy, and stale proxies', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-active-rung-main-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const savedPath = process.env.PATH
  const savedArgv = process.argv
  t.after(() => {
    process.env.PATH = savedPath
    process.argv = savedArgv
  })

  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  const stdoutMock = mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    },
  )
  const stderrMock = mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    stdoutMock.mock.restore()
    stderrMock.mock.restore()
  })

  // 1. No running proxy, text mode, trailing --model without value
  const noProxyDir = mkdtempSync(path.join(tmp, 'noproxy-'))
  createFakeProcessTools(noProxyDir, { pidOutput: '' })
  process.env.PATH = `${noProxyDir}:${savedPath ?? ''}`
  process.argv = ['node', 'active-rung.mts', '--model']
  assert.equal(await main(), 0)
  const noProxyOut = stdoutChunks.join('')
  assert.match(noProxyOut, /nothing is listening on :7778/)
  assert.match(noProxyOut, /Ladder admitted for purpose general/)

  // 2. Healthy running proxy, text mode, explicit --model
  stdoutChunks.length = 0
  const okDir = mkdtempSync(path.join(tmp, 'okproxy-'))
  createFakeProcessTools(okDir, {
    cwdOutput: `p500\nn${tmp}\n`,
    environOutput: `500 ${PRIMARY_ENV}=fireworks-ai`,
    lstartOutput: 'Mon Nov 28 10:00:00 2026',
    pidOutput: '500\n',
  })
  process.env.PATH = `${okDir}:${savedPath ?? ''}`
  process.argv = ['node', 'active-rung.mts', '--model', 'claude-haiku-4-5']
  assert.equal(await main(), 0)
  const okOut = stdoutChunks.join('')
  assert.match(okOut, /for claude-haiku-4-5/)
  assert.match(okOut, /pid           500/)
  assert.match(okOut, /pinned to     fireworks-ai/)

  // 3. Stale running proxy (missing cwd, unknown fields), text mode -> exit 1
  stdoutChunks.length = 0
  stderrChunks.length = 0
  const staleDir = mkdtempSync(path.join(tmp, 'staleproxy-'))
  createFakeProcessTools(staleDir, {
    cwdOutput: 'p600\n',
    environOutput: '600',
    lstartOutput: '',
    pidOutput: '600\n',
  })
  process.env.PATH = `${staleDir}:${savedPath ?? ''}`
  process.argv = ['node', 'active-rung.mts']
  assert.equal(await main(), 1)
  const staleOut = stdoutChunks.join('')
  assert.match(staleOut, /started       unknown/)
  assert.match(staleOut, /cwd           unknown  \(MISSING\)/)
  assert.match(staleOut, /pinned to     \(no pin\)/)
  assert.match(stderrChunks.join(''), /STALE: pid 600/)

  // 4. JSON mode
  stdoutChunks.length = 0
  stderrChunks.length = 0
  process.argv = ['node', 'active-rung.mts', '--json']
  assert.equal(await main(), 1)
  const parsed = JSON.parse(stdoutChunks.join('')) as {
    configured: { effective: string }
    model: string
    running: RunningProxy
    stale: string
  }
  assert.equal(parsed.model, DEFAULT_REPORT_MODEL)
  assert.equal(parsed.running.pid, 600)
  assert.match(parsed.stale, /STALE: pid 600/)
})

test('CLI entrypoint handles env pins, free seat fallback, and JSON output', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-active-rung-cli-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  createFakeProcessTools(tmp, {
    cwdOutput: `p700\nn${tmp}\n`,
    environOutput: `700 ${PRIMARY_ENV}=fireworks-ai`,
    lstartOutput: 'Mon Nov 28 11:00:00 2026',
    pidOutput: '700\n',
  })

  const freeRes = spawnSync(
    process.execPath,
    [scriptPath, '--model', 'claude-sonnet-4-5'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${tmp}:${process.env.PATH ?? ''}`,
        [PRIMARY_ENV]: 'github-copilot',
        [PURPOSE_ENV]: 'config-repair',
      },
    },
  )
  assert.equal(freeRes.status, 1, freeRes.stderr)
  assert.match(freeRes.stdout, /\(AI_BALANCER_PRIMARY_PROVIDER\)/)
  assert.match(freeRes.stdout, /\(AI_BALANCER_PURPOSE\)/)
  assert.match(freeRes.stdout, /seat          FREE/)
  assert.match(freeRes.stderr, /STALE: pid 700 is pinned to fireworks-ai/)

  const rerouteRes = spawnSync(process.execPath, [scriptPath, '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${tmp}:${process.env.PATH ?? ''}`,
      [PRIMARY_ENV]: 'github-copilot',
    },
  })
  assert.equal(rerouteRes.status, 1, rerouteRes.stderr)
  assert.equal(rerouteRes.stdout, '')
  const parsed = JSON.parse(rerouteRes.stderr) as {
    configured: { admitted: boolean; effective: string; pinned: string }
  }
  assert.equal(parsed.configured.admitted, false)
  assert.equal(parsed.configured.pinned, 'github-copilot')
  assert.equal(parsed.configured.effective, 'anthropic')
})
