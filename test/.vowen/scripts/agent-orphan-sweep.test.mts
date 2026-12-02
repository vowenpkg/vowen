import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  AGENT_HOST_PATTERNS,
  AUTH_FLOW_HOST_PATTERNS,
  DEFAULT_MIN_AGE_MINUTES,
  SCRIPT_META,
  TERM_GRACE_MS,
  isAgentHost,
  isAuthFlowHost,
  parseAgentProcessTable,
  parseEtimeMinutes,
  planSweep,
  selectOrphanRoots,
  signalPid,
} from '../../../.vowen/scripts/agent-orphan-sweep.mts'
import type { AgentProcessEntry } from '../../../.vowen/scripts/agent-orphan-sweep.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/agent-orphan-sweep.mts', import.meta.url),
)

function makeEntry(
  overrides: Partial<AgentProcessEntry> & { pid: number },
): AgentProcessEntry {
  return {
    ageMinutes: 10,
    command: 'claude',
    ppid: 1,
    rssMb: 100,
    tty: '-',
    ...overrides,
  }
}

function createHarness(dir: string): { hookPath: string; killLogPath: string } {
  const hookPath = path.join(dir, 'hook.mjs')
  const killLogPath = path.join(dir, 'kill-log.json')
  writeFileSync(killLogPath, '[]', 'utf8')
  writeFileSync(
    hookPath,
    `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import process from 'node:process'

if (process.env.VOWEN_TEST_MOCK_KILL === '1') {
  const logPath = process.env.VOWEN_TEST_KILL_LOG
  const aliveSet = new Set(
    (process.env.VOWEN_TEST_KILL_ALIVE_PIDS || '')
      .split(',')
      .filter(Boolean)
      .map(Number),
  )
  process.kill = (pid, signal) => {
    const entries = JSON.parse(readFileSync(logPath, 'utf8'))
    entries.push({ pid, signal })
    writeFileSync(logPath, JSON.stringify(entries), 'utf8')
    if (aliveSet.has(pid)) {
      return true
    }
    const err = new Error('ESRCH')
    err.code = 'ESRCH'
    throw err
  }
}

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'node:timers/promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const setTimeout = async () => {};',
      }
    }
    if (
      process.env.VOWEN_TEST_PS_RESULT &&
      url.endsWith('/.vowen/scripts/process/child-process.mts')
    ) {
      return {
        format: 'module',
        shortCircuit: true,
        source:
          'export function spawnSync() { return JSON.parse(process.env.VOWEN_TEST_PS_RESULT); }',
      }
    }
    if (
      process.env.VOWEN_TEST_MOCK_LOGGER === '1' &&
      url.endsWith('/.vowen/scripts/process/script-output.mts')
    ) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import process from 'node:process';
          export function getScriptArgs() {
            return process.argv.slice(2).filter(arg => arg !== '--json');
          }
          export function getScriptLogger() {
            const emit = (level, msg) => process.stdout.write(level + ':' + msg + '\\\\n');
            return {
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              success: m => emit('success', m),
            };
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )
  return { hookPath, killLogPath }
}

test('constants and script metadata expose expected defaults', () => {
  assert.equal(DEFAULT_MIN_AGE_MINUTES, 5)
  assert.equal(TERM_GRACE_MS, 3000)
  assert.ok(AGENT_HOST_PATTERNS.length >= 3)
  assert.ok(AUTH_FLOW_HOST_PATTERNS.length >= 4)
  assert.equal(SCRIPT_META.json, 'result')
  assert.ok(SCRIPT_META.help.includes('--min-age'))
  assert.ok(SCRIPT_META.help.includes('--fix'))
})

test('parseEtimeMinutes handles empty, mm:ss, hh:mm:ss, dd-hh:mm:ss, and malformed values', () => {
  assert.equal(parseEtimeMinutes(''), 0)
  assert.equal(parseEtimeMinutes('   '), 0)
  assert.equal(parseEtimeMinutes('05:30'), 5.5)
  assert.equal(parseEtimeMinutes('01:02:30'), 62.5)
  assert.equal(parseEtimeMinutes('2-03:04:30'), 2 * 1440 + 3 * 60 + 4.5)
  assert.equal(parseEtimeMinutes('1-05:00'), 1445)
  assert.equal(parseEtimeMinutes('bad'), 0)
  assert.equal(parseEtimeMinutes('--:--:--'), 0)
})

test('parseAgentProcessTable parses valid ps rows and ignores headers/blank lines', () => {
  const table = [
    '  PID  PPID TTY      ELAPSED   RSS COMMAND',
    '',
    '  101     1 -          10:30 20480 /Users/dev/.local/bin/claude --resume\r',
    '  102   101 ??      01:00:00  4096 node chrome-devtools-mcp',
    'not a row',
  ].join('\n')

  const entries = parseAgentProcessTable(table)
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0], {
    ageMinutes: 10.5,
    command: '/Users/dev/.local/bin/claude --resume',
    pid: 101,
    ppid: 1,
    rssMb: 20,
    tty: '-',
  })
  assert.deepEqual(entries[1], {
    ageMinutes: 60,
    command: 'node chrome-devtools-mcp',
    pid: 102,
    ppid: 101,
    rssMb: 4,
    tty: '??',
  })
})

test('isAgentHost and isAuthFlowHost match expected command patterns', () => {
  assert.equal(isAgentHost('claude'), true)
  assert.equal(isAgentHost('/usr/local/bin/claude --print'), true)
  assert.equal(isAgentHost('opencode'), true)
  assert.equal(isAgentHost('/bin/opencode2 run'), true)
  assert.equal(isAgentHost('codex'), true)
  assert.equal(isAgentHost('claude-helper'), false)
  assert.equal(isAgentHost('node server.mjs'), false)

  assert.equal(isAuthFlowHost('gh-auth.mts'), true)
  assert.equal(isAuthFlowHost('/repo/scripts/npm/auth/run.mts --flag'), true)
  assert.equal(isAuthFlowHost('gh auth login'), true)
  assert.equal(isAuthFlowHost('/usr/bin/npm auth login'), true)
  assert.equal(isAuthFlowHost('gh auth status'), false)
})

test('selectOrphanRoots enforces ppid=1, no TTY, minAge, agent host, and protectedPids', () => {
  const entries: AgentProcessEntry[] = [
    makeEntry({
      pid: 10,
      ppid: 1,
      tty: '-',
      ageMinutes: 10,
      command: 'claude',
    }),
    makeEntry({
      pid: 11,
      ppid: 1,
      tty: '?',
      ageMinutes: 5,
      command: 'opencode',
    }),
    makeEntry({ pid: 12, ppid: 1, tty: '??', ageMinutes: 6, command: 'codex' }),
    // Non-orphan ppid
    makeEntry({
      pid: 13,
      ppid: 50,
      tty: '-',
      ageMinutes: 10,
      command: 'claude',
    }),
    // Has TTY
    makeEntry({
      pid: 14,
      ppid: 1,
      tty: 'ttys001',
      ageMinutes: 20,
      command: 'claude',
    }),
    // Too young
    makeEntry({
      pid: 15,
      ppid: 1,
      tty: '-',
      ageMinutes: 4.9,
      command: 'claude',
    }),
    // Non-agent command
    makeEntry({ pid: 16, ppid: 1, tty: '-', ageMinutes: 30, command: 'node' }),
    // Protected pid
    makeEntry({
      pid: 17,
      ppid: 1,
      tty: '-',
      ageMinutes: 30,
      command: 'claude',
    }),
  ]

  const roots = selectOrphanRoots(entries, {
    minAgeMinutes: 5,
    protectedPids: new Set([17]),
  })
  assert.deepEqual(
    roots.map(r => r.pid),
    [10, 11, 12],
  )
})

test('planSweep collects full descendant subtrees and excludes self ancestor chain', () => {
  const entries: AgentProcessEntry[] = [
    makeEntry({ pid: 1, ppid: 0, command: 'launchd', rssMb: 10 }),
    makeEntry({ pid: 100, ppid: 1, command: 'claude', rssMb: 200 }),
    makeEntry({ pid: 101, ppid: 100, command: 'node mcp', rssMb: 150 }),
    makeEntry({ pid: 102, ppid: 101, command: 'chrome', rssMb: 500 }),
    // Self chain (would even look like a descendant if attached under 100, verify excluded)
    makeEntry({ pid: 200, ppid: 1, command: 'claude', rssMb: 100 }),
    makeEntry({ pid: 201, ppid: 200, command: 'node runner', rssMb: 50 }),
  ]

  const plan = planSweep(entries, 5, 201)
  assert.deepEqual(
    plan.roots.map(r => r.pid),
    [100],
  )
  assert.deepEqual(
    [...plan.treePids].toSorted((a, b) => a - b),
    [100, 101, 102],
  )
  assert.equal(plan.reclaimedMb, 850)
})

test('signalPid returns true on success and false when process.kill throws', t => {
  const killMock = t.mock.method(process, 'kill', () => true)
  assert.equal(signalPid(12_345, 'SIGTERM'), true)
  assert.equal(killMock.mock.callCount(), 1)

  t.mock.restoreAll()
  t.mock.method(process, 'kill', () => {
    throw new Error('ESRCH')
  })
  assert.equal(signalPid(12_345, 'SIGKILL'), false)
})

test('readProcessTable and reapAbandonedAuthFlows handle ps failures and auth trees', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-lib-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { hookPath, killLogPath } = createHarness(dir)
  const driverPath = path.join(dir, 'driver.mjs')

  writeFileSync(
    driverPath,
    `import assert from 'node:assert/strict'
import {
  readProcessTable,
  reapAbandonedAuthFlows,
} from ${JSON.stringify(SCRIPT_PATH)}

const mode = process.env.VOWEN_DRIVER_MODE
if (mode === 'ps-fail') {
  assert.deepEqual(readProcessTable(), [])
} else if (mode === 'ps-nonstring') {
  assert.deepEqual(readProcessTable(), [])
} else if (mode === 'reap-none') {
  const res = await reapAbandonedAuthFlows()
  assert.deepEqual(res, { commands: [], reaped: 0 })
} else if (mode === 'reap-auth') {
  const res = await reapAbandonedAuthFlows({ minAgeMinutes: 5 })
  assert.equal(res.reaped, 2)
  assert.deepEqual(res.commands, ['claude /repo/scripts/gh-auth.mts --device'])
}
`,
    'utf8',
  )

  execFileSync(process.execPath, ['--import', hookPath, driverPath], {
    env: {
      ...process.env,
      VOWEN_DRIVER_MODE: 'ps-fail',
      VOWEN_TEST_PS_RESULT: JSON.stringify({ status: 1, stdout: '' }),
    },
  })

  execFileSync(process.execPath, ['--import', hookPath, driverPath], {
    env: {
      ...process.env,
      VOWEN_DRIVER_MODE: 'ps-nonstring',
      VOWEN_TEST_PS_RESULT: JSON.stringify({ status: 0, stdout: null }),
    },
  })

  execFileSync(process.execPath, ['--import', hookPath, driverPath], {
    env: {
      ...process.env,
      VOWEN_DRIVER_MODE: 'reap-none',
      VOWEN_TEST_PS_RESULT: JSON.stringify({
        status: 0,
        stdout: '  500     1 - 10:00 10240 claude --resume\n',
      }),
    },
  })

  writeFileSync(killLogPath, '[]', 'utf8')
  execFileSync(process.execPath, ['--import', hookPath, driverPath], {
    env: {
      ...process.env,
      VOWEN_DRIVER_MODE: 'reap-auth',
      VOWEN_TEST_KILL_ALIVE_PIDS: '500,501',
      VOWEN_TEST_KILL_LOG: killLogPath,
      VOWEN_TEST_MOCK_KILL: '1',
      VOWEN_TEST_PS_RESULT: JSON.stringify({
        status: 0,
        stdout: [
          '  500     1 - 10:00 10240 claude /repo/scripts/gh-auth.mts --device',
          '  501   500 - 10:00  2048 gh auth login',
        ].join('\n'),
      }),
    },
  })

  const kills = JSON.parse(readFileSync(killLogPath, 'utf8')) as Array<{
    pid: number
    signal: string
  }>
  assert.deepEqual(kills, [
    { pid: 500, signal: 'SIGTERM' },
    { pid: 501, signal: 'SIGTERM' },
    { pid: 500, signal: 'SIGKILL' },
    { pid: 501, signal: 'SIGKILL' },
  ])
})

test('CLI main handles --describe, empty ps, clean table, dry-run, and --fix with/without survivors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { hookPath, killLogPath } = createHarness(dir)

  const describeOut = execFileSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.ok(describeOut.includes('abandoned agent session'))

  const emptyOut = execFileSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_MOCK_LOGGER: '1',
        VOWEN_TEST_PS_RESULT: JSON.stringify({ status: 1, stdout: '' }),
      },
    },
  )
  assert.ok(
    emptyOut.includes('warn:agent-orphan-sweep: no process table available'),
  )

  const cleanOut = execFileSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH, '--min-age', '10'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_MOCK_LOGGER: '1',
        VOWEN_TEST_PS_RESULT: JSON.stringify({
          status: 0,
          stdout: '  200     1 - 05:00 10240 claude\n',
        }),
      },
    },
  )
  assert.ok(
    cleanOut.includes(
      'success:agent-orphan-sweep: no abandoned agent sessions older than 10m.',
    ),
  )

  const dryRunOut = execFileSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH, '--min-age'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_MOCK_LOGGER: '1',
        VOWEN_TEST_PS_RESULT: JSON.stringify({
          status: 0,
          stdout: '  300     1 - 10:00 1048576 claude --dangerously-skip\n',
        }),
      },
    },
  )
  assert.ok(dryRunOut.includes('log:  orphan pid=300 age=10m 1024MB'))
  assert.ok(
    dryRunOut.includes(
      'warn:agent-orphan-sweep: would reclaim 1 abandoned session(s), 1 process(es), 1.00 GB',
    ),
  )

  writeFileSync(killLogPath, '[]', 'utf8')
  const fixExitedOut = execFileSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH, '--fix', '--min-age', 'invalid'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_KILL_ALIVE_PIDS: '',
        VOWEN_TEST_KILL_LOG: killLogPath,
        VOWEN_TEST_MOCK_KILL: '1',
        VOWEN_TEST_MOCK_LOGGER: '1',
        VOWEN_TEST_PS_RESULT: JSON.stringify({
          status: 0,
          stdout: '  300     1 - 10:00 524288 codex\n',
        }),
      },
    },
  )
  assert.ok(
    fixExitedOut.includes(
      'success:agent-orphan-sweep: reclaimed 1 abandoned session(s), 1 process(es), 0.50 GB.',
    ),
  )

  writeFileSync(killLogPath, '[]', 'utf8')
  const fixSurvivorOut = execFileSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH, '--fix'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_TEST_KILL_ALIVE_PIDS: '300',
        VOWEN_TEST_KILL_LOG: killLogPath,
        VOWEN_TEST_MOCK_KILL: '1',
        VOWEN_TEST_MOCK_LOGGER: '1',
        VOWEN_TEST_PS_RESULT: JSON.stringify({
          status: 0,
          stdout: '  300     1 - 10:00 524288 codex\n',
        }),
      },
    },
  )
  assert.ok(fixSurvivorOut.includes('(1 needed SIGKILL).'))
})
