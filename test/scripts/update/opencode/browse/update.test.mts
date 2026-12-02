import assert from 'node:assert/strict'
import test from 'node:test'
import {
  main,
  updateBrowse,
} from '../../../../../scripts/update/opencode/browse/update.mts'

const store = (version = '2.3.4') => ({
  ok: true,
  text: async () => `Version</div><div>${version}</div>`,
})
const ready = (extra: Record<string, unknown> = {}) => ({
  relay: { version: '1.0.0' },
  extension: {
    connected: true,
    version: '2.3.4',
    protocolCompatible: true,
    origin: 'chrome-extension://mfnicocicmmlkpjnaffgihfjhdgjkdjg',
    ...extra,
  },
})

test('help prints usage without fetching or starting Browse', async () => {
  let output = ''
  await main(['--help'], {
    log: (text: string) => {
      output = text
    },
    fetch: () => {
      throw Error('must not fetch')
    },
  })
  assert.match(output, /--refresh/)
})

test('store HTTP and malformed-version responses fail early', async () => {
  await assert.rejects(
    updateBrowse({}, { fetch: async () => ({ ok: false, status: 503 }) }),
    /HTTP 503/,
  )
  await assert.rejects(
    updateBrowse(
      {},
      {
        fetch: async () => ({
          ok: true,
          text: async () => '<html>no version</html>',
        }),
      },
    ),
    /Could not read/,
  )
})

test('Browse updater restarts a stale relay and verifies connected extension without opening Chrome', async () => {
  let statuses = 0
  const commands: string[] = []
  const final = await updateBrowse(
    {},
    {
      fetch: async () => store(),
      delay: async () => {},
      log: () => {},
      execFileSync: (bin: string, args: string[]) => {
        commands.push(bin + ' ' + args.join(' '))
        if (bin === 'browse' && args[0] === 'version') return '1.0.0\n'
        if (bin === 'browse' && args[0] === 'status')
          return JSON.stringify(
            statuses++ === 0 ? { relay: { version: '0.9' } } : ready(),
          )
        return 'updated\n'
      },
    },
  )
  assert.equal(final.extension?.version, '2.3.4')
  assert.ok(commands.some(command => command === 'browse restart'))
  assert.equal(
    commands.some(command => command.startsWith('agent-browser')),
    false,
  )
})

test('version mismatch with explicit refresh connects by CDP and closes owned tab/session', async () => {
  const agentCalls: string[][] = []
  const statuses = [ready({ version: '2.0.0' }), ready(), ready()]
  let killed: unknown[] = []
  const final = await updateBrowse(
    { cdp: 'http://127.0.0.1:9222', refresh: true },
    {
      fetch: async () => store(),
      delay: async () => {},
      log: () => {},
      randomUUID: () => 'session-1',
      agentBrowserPath: () => 'agent-browser-fixture',
      nodeModulesBinPath: () => 'unused',
      kill: (...args: unknown[]) => {
        killed = args
      },
      execFileSync: (bin: string, args: string[]) => {
        if (bin === 'browse' && args[0] === 'version') return '1.0.0'
        if (bin === 'browse' && args[0] === 'status')
          return JSON.stringify(statuses.shift() ?? ready())
        if (bin === 'browse') return 'ok'
        agentCalls.push(args.slice(2))
        if (args[2] === 'eval') return 'Extension update check completed'
        if (args[2] === 'session')
          return JSON.stringify({
            data: { active: true, session: 'browse-update-session-1', pid: 23 },
          })
        return 'ok'
      },
    },
  )
  assert.equal(final.extension?.protocolCompatible, true)
  assert.deepEqual(
    agentCalls.map(args => args.slice(0, 2)),
    [
      ['connect', 'http://127.0.0.1:9222'],
      ['tab', 'new'],
      [
        'eval',
        `(async () => { const api = chrome.developerPrivate; const info = await api.getExtensionInfo('mfnicocicmmlkpjnaffgihfjhdgjkdjg'); if (info.id !== 'mfnicocicmmlkpjnaffgihfjhdgjkdjg' || info.state !== 'ENABLED') throw Error('Browse must be enabled in the attached Chrome profile.'); await api.autoUpdate(); return 'Extension update check completed' })()`,
      ],
      ['tab', 'close'],
      ['session', 'info'],
    ],
  )
  assert.deepEqual(killed, [23, 'SIGTERM'])
})

test('automatic connect path skips PID termination for unrelated or invalid sessions', async () => {
  const calls: string[][] = []
  const statuses = [ready({ version: '2.0.0' }), ready(), ready()]
  let killed = 0
  await updateBrowse(
    { refresh: true },
    {
      fetch: async () => store(),
      delay: async () => {},
      log: () => {},
      randomUUID: () => 's',
      agentBrowserPath: () => 'agent',
      kill: () => {
        killed++
      },
      execFileSync: (bin: string, args: string[]) => {
        if (bin === 'browse' && args[0] === 'version') return '1.0.0'
        if (bin === 'browse' && args[0] === 'status')
          return JSON.stringify(statuses.shift() ?? ready())
        if (bin === 'browse') return 'ok'
        calls.push(args.slice(2))
        if (args[2] === 'session')
          return JSON.stringify({
            data: { active: true, session: 'other', pid: 23 },
          })
        return 'ok'
      },
    },
  )
  assert.deepEqual(calls[0], ['--auto-connect', 'get', 'url'])
  assert.equal(killed, 0)
  const matching = [ready({ version: '2.0.0' }), ready(), ready()]
  await updateBrowse(
    { refresh: true },
    {
      fetch: async () => store(),
      delay: async () => {},
      log: () => {},
      randomUUID: () => 's',
      agentBrowserPath: () => 'agent',
      kill: () => {
        killed++
      },
      execFileSync: (bin: string, args: string[]) => {
        if (bin === 'browse' && args[0] === 'version') return '1.0.0'
        if (bin === 'browse' && args[0] === 'status')
          return JSON.stringify(matching.shift() ?? ready())
        if (bin === 'browse') return 'ok'
        if (args[2] === 'session')
          return JSON.stringify({
            data: { active: true, session: 'browse-update-s', pid: '23' },
          })
        return 'ok'
      },
    },
  )
  assert.equal(killed, 0, 'non-integer process IDs are never signaled')
})

test('origin mismatch, wait timeout, tab failure and eval failure clean up ownership safely', async () => {
  await assert.rejects(
    updateBrowse(
      {},
      {
        fetch: async () => store(),
        log: () => {},
        execFileSync: (bin: string, args: string[]) =>
          args[0] === 'version'
            ? '1.0.0'
            : JSON.stringify(ready({ origin: 'chrome-extension://wrong' })),
      },
    ),
    /does not match/,
  )
  await assert.rejects(
    updateBrowse(
      {},
      {
        fetch: async () => store(),
        log: () => {},
        maxAttempts: 1,
        execFileSync: (bin: string, args: string[]) =>
          args[0] === 'version'
            ? '1.0.0'
            : JSON.stringify({ relay: {}, extension: {} }),
        delay: async () => {},
      },
    ),
    /did not reconnect/,
  )

  for (const failing of ['tab', 'eval']) {
    const actions: string[] = []
    let killed = 0
    const statuses = [ready({ version: '2.0.0' }), ready()]
    await assert.rejects(
      updateBrowse(
        { refresh: true },
        {
          fetch: async () => store(),
          log: () => {},
          delay: async () => {},
          randomUUID: () => 'f',
          agentBrowserPath: () => 'agent',
          kill: () => {
            killed++
          },
          execFileSync: (bin: string, args: string[]) => {
            if (bin === 'browse' && args[0] === 'version') return '1.0.0'
            if (bin === 'browse' && args[0] === 'status')
              return JSON.stringify(statuses.shift() ?? ready())
            if (bin === 'browse') return 'ok'
            const command = args[2] === 'tab' ? args[3] : args[2]
            actions.push(command)
            if (
              (failing === 'tab' && args[2] === 'tab' && args[3] === 'new') ||
              command === failing
            )
              throw Error(failing + ' failed')
            if (command === 'session')
              return JSON.stringify({
                data: {
                  active: true,
                  session: 'browse-update-f',
                  pid: failing === 'tab' ? 1 : 99,
                },
              })
            return 'ok'
          },
        },
      ),
      new RegExp(failing + ' failed'),
    )
    assert.ok(actions.includes('session'))
    if (failing === 'eval') assert.ok(actions.includes('close'))
    else assert.equal(actions.includes('close'), false)
    assert.equal(killed, failing === 'tab' ? 0 : 1)
  }
})

test('final verification timeout reports protocol or version mismatch', async () => {
  const statuses = [
    ready(),
    ready({ protocolCompatible: false }),
    ready({ protocolCompatible: false }),
  ]
  await assert.rejects(
    updateBrowse(
      {},
      {
        fetch: async () => store(),
        log: () => {},
        maxAttempts: 1,
        delay: async () => {},
        execFileSync: (bin: string, args: string[]) => {
          if (bin === 'browse' && args[0] === 'version') return '1.0.0'
          if (bin === 'browse' && args[0] === 'status')
            return JSON.stringify(
              statuses.shift() ?? ready({ protocolCompatible: false }),
            )
          return 'ok'
        },
      },
    ),
    /compatible protocol/,
  )
})
