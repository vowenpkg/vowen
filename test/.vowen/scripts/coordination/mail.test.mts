import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { resolveCoordinationIdentity } from '../../../../.vowen/scripts/coordination/identity.mts'
import {
  main,
  parseMailOptions,
} from '../../../../.vowen/scripts/coordination/mail.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'

const MAIL_SCRIPT_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/coordination/mail.mts',
)

function createMailSandbox(t: test.TestContext): {
  readonly errors: string[]
  readonly logs: string[]
  readonly tempDir: string
  readonly vowenHome: string
} {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mail-test-'))
  const vowenHome = path.join(tempDir, 'vowen-home')
  setPath('socket-user-dir', vowenHome)
  clearPath('socket-tool-cache-dir')

  const logs: string[] = []
  const errors: string[] = []
  const logger = getDefaultLogger()
  t.mock.method(logger, 'log', (...args: unknown[]) => {
    logs.push(args.map(String).join(' '))
    return logger
  })
  t.mock.method(logger, 'error', (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
    return logger
  })

  t.after(() => {
    clearPath('socket-user-dir')
    clearPath('socket-tool-cache-dir')
    rmSync(tempDir, { recursive: true, force: true })
  })

  return { errors, logs, tempDir, vowenHome }
}

function withProcessArgv<T>(args: readonly string[], fn: () => T): T {
  const previousArgv = process.argv
  process.argv = [process.execPath, MAIL_SCRIPT_PATH, ...args]
  try {
    return fn()
  } finally {
    process.argv = previousArgv
  }
}

function withClearedSessionEnv<T>(fn: () => T): T {
  return withEnvSync(
    {
      CLAUDE_CODE_SESSION_ID: undefined,
      CODEX_SESSION_ID: undefined,
      CODEX_THREAD_ID: undefined,
      OPENCODE_SESSION_ID: undefined,
    },
    fn,
  )
}

test('parseMailOptions parses valid flags, positional args, and rejects invalid input', () => {
  assert.throws(
    () => parseMailOptions('bad', []),
    /mail needs one of: send, inbox, read, ack\./,
  )

  assert.deepEqual(
    parseMailOptions('send', [
      '--harness',
      'codex',
      '--session',
      'sess-1',
      '--to',
      '0123456789abcdef',
      '--text',
      'hello world',
      'extra',
    ]),
    {
      harness: 'codex',
      positional: ['extra'],
      sessionId: 'sess-1',
      text: 'hello world',
      to: '0123456789abcdef',
    },
  )

  assert.deepEqual(parseMailOptions('inbox', []), {
    harness: undefined,
    positional: [],
    sessionId: undefined,
    text: undefined,
    to: undefined,
  })

  assert.throws(
    () => parseMailOptions('send', ['--harness']),
    /Invalid --harness value\./,
  )
  assert.throws(
    () =>
      parseMailOptions('send', ['--harness', 'codex', '--harness', 'claude']),
    /Invalid --harness value\./,
  )
  assert.throws(
    () => parseMailOptions('send', ['--session']),
    /Invalid --session value\. Pass --session only once with a session ID\./,
  )
  assert.throws(
    () => parseMailOptions('send', ['--session', 's1', '--session', 's2']),
    /Invalid --session value\. Pass --session only once with a session ID\./,
  )
  assert.throws(
    () => parseMailOptions('send', ['--to', '-bad']),
    /Pass --to once with a recipient actor ID\./,
  )
  assert.throws(
    () => parseMailOptions('send', ['--to', 'a', '--to', 'b']),
    /Pass --to once with a recipient actor ID\./,
  )
  assert.throws(
    () => parseMailOptions('send', ['--text', '-dash']),
    /Pass --text once with a message that does not start with a dash\./,
  )
  assert.throws(
    () => parseMailOptions('send', ['--text', 'a', '--text', 'b']),
    /Pass --text once with a message that does not start with a dash\./,
  )
  assert.throws(
    () => parseMailOptions('inbox', ['--unknown']),
    /Unknown mail option: --unknown/,
  )
  assert.throws(
    () =>
      parseMailOptions('inbox', ['--harness', 'invalid', '--session', 's1']),
    /Invalid explicit session identity\./,
  )
  assert.throws(
    () => parseMailOptions('inbox', ['--harness', 'codex']),
    /Invalid explicit session identity\./,
  )
})

test('main doctor inspects, initializes, and validates arguments in text and json modes', t => {
  const { errors, logs } = createMailSandbox(t)

  // Uninitialized check (text)
  assert.equal(
    withProcessArgv([], () => main({ argv: ['doctor'] })),
    0,
  )
  assert.equal(
    logs.at(-1),
    'Coordination storage is not initialized. Run mail doctor --fix.',
  )

  // Uninitialized check (json via process.argv fallback)
  assert.equal(
    withProcessArgv(['doctor', '--json'], () => main()),
    0,
  )
  assert.deepEqual(JSON.parse(logs.at(-1)!), {
    fixed: false,
    initialized: false,
  })

  // Invalid doctor argument
  assert.equal(
    withProcessArgv([], () => main({ argv: ['doctor', '--bad'] })),
    2,
  )
  assert.equal(errors.at(-1), 'mail doctor accepts only --fix.')

  // Initialize with --fix (text)
  assert.equal(
    withProcessArgv([], () => main({ argv: ['doctor', '--fix'] })),
    0,
  )
  assert.equal(logs.at(-1), 'Coordination storage is ready.')

  // Initialize with --fix (json)
  assert.equal(
    withProcessArgv(['--json'], () => main({ argv: ['doctor', '--fix'] })),
    0,
  )
  assert.deepEqual(JSON.parse(logs.at(-1)!), {
    fixed: true,
    initialized: true,
  })

  // Initialized check without --fix (text and json)
  assert.equal(
    withProcessArgv([], () => main({ argv: ['doctor'] })),
    0,
  )
  assert.equal(logs.at(-1), 'Coordination storage is ready.')

  assert.equal(
    withProcessArgv(['--json'], () => main({ argv: ['doctor'] })),
    0,
  )
  assert.deepEqual(JSON.parse(logs.at(-1)!), {
    fixed: false,
    initialized: true,
  })
})

test('main executes send, inbox, read, and ack flows in text and json modes', t => {
  const { errors, logs } = createMailSandbox(t)

  const alice = resolveCoordinationIdentity(
    {},
    { harness: 'codex', sessionId: 'alice-session' },
  )!
  const bob = resolveCoordinationIdentity(
    {},
    { harness: 'claude', sessionId: 'bob-session' },
  )!

  withClearedSessionEnv(() => {
    // Missing verb -> parseMailOptions error
    assert.equal(
      withProcessArgv([], () => main({ argv: [] })),
      2,
    )
    assert.equal(errors.at(-1), 'mail needs one of: send, inbox, read, ack.')

    // Missing session identity
    assert.equal(
      withProcessArgv([], () => main({ argv: ['inbox'] })),
      2,
    )
    assert.match(errors.at(-1)!, /Mailbox actions need a session identity\./)

    // Register Bob by checking inbox (text)
    assert.equal(
      withProcessArgv([], () =>
        main({
          argv: ['inbox', '--harness', 'claude', '--session', 'bob-session'],
        }),
      ),
      0,
    )
    assert.match(logs.at(-1)!, /This session:/)

    // Send from Alice to Bob (json)
    assert.equal(
      withProcessArgv(['--json'], () =>
        main({
          argv: [
            'send',
            '--harness',
            'codex',
            '--session',
            'alice-session',
            '--to',
            bob.actorId,
            '--text',
            'Ping Bob',
          ],
        }),
      ),
      0,
    )
    const sentJson = JSON.parse(logs.at(-1)!) as {
      id: string
      recipientPresence: string
      status: string
    }
    assert.equal(sentJson.status, 'pending')
    assert.equal(sentJson.recipientPresence, 'recently seen')

    // Send from Alice to Bob (text)
    assert.equal(
      withProcessArgv([], () =>
        main({
          argv: [
            'send',
            '--harness',
            'codex',
            '--session',
            'alice-session',
            '--to',
            bob.actorId,
            '--text',
            'Second message',
          ],
        }),
      ),
      0,
    )
    assert.match(
      logs.at(-1)!,
      /^Queued message .+; recipient session recently seen\.$/,
    )

    // Bob checks inbox (json)
    assert.equal(
      withProcessArgv(['--json'], () =>
        main({
          argv: ['inbox', '--harness', 'claude', '--session', 'bob-session'],
        }),
      ),
      0,
    )
    const inboxJson = JSON.parse(logs.at(-1)!) as {
      actorId: string
      messages: Array<{ id: string; fromActorId: string }>
    }
    assert.equal(inboxJson.actorId, bob.actorId)
    assert.equal(inboxJson.messages.length, 2)
    assert.equal(inboxJson.messages[0]?.fromActorId, alice.actorId)

    const firstId = sentJson.id

    // Bob reads message (text, then json)
    assert.equal(
      withProcessArgv([], () =>
        main({
          argv: [
            'read',
            firstId,
            '--harness',
            'claude',
            '--session',
            'bob-session',
          ],
        }),
      ),
      0,
    )
    assert.match(logs.at(-1)!, /Ping Bob/)

    assert.equal(
      withProcessArgv(['--json'], () =>
        main({
          argv: [
            'read',
            firstId,
            '--harness',
            'claude',
            '--session',
            'bob-session',
          ],
        }),
      ),
      0,
    )
    const readJson = JSON.parse(logs.at(-1)!) as {
      id: string
      status: string
      text: string
    }
    assert.equal(readJson.id, firstId)
    assert.equal(readJson.status, 'read')
    assert.equal(readJson.text, 'Ping Bob')

    // Bob acknowledges message (text, then json)
    assert.equal(
      withProcessArgv([], () =>
        main({
          argv: [
            'ack',
            firstId,
            '--harness',
            'claude',
            '--session',
            'bob-session',
          ],
        }),
      ),
      0,
    )
    assert.match(logs.at(-1)!, /acknowledged/)

    assert.equal(
      withProcessArgv(['--json'], () =>
        main({
          argv: [
            'ack',
            firstId,
            '--harness',
            'claude',
            '--session',
            'bob-session',
          ],
        }),
      ),
      0,
    )
    const ackJson = JSON.parse(logs.at(-1)!) as {
      acknowledged: boolean
      id: string
      status: string
    }
    assert.equal(ackJson.id, firstId)
    assert.equal(ackJson.status, 'acknowledged')
    assert.equal(ackJson.acknowledged, true)
  })
})

test('main validates per-verb argument errors and handles non-Error throws', t => {
  const { errors, logs } = createMailSandbox(t)

  withEnvSync(
    {
      CLAUDE_CODE_SESSION_ID: undefined,
      CODEX_SESSION_ID: 'env-codex-session',
      CODEX_THREAD_ID: undefined,
      OPENCODE_SESSION_ID: undefined,
    },
    () => {
      // send missing --to / --text or having positional args
      assert.equal(
        withProcessArgv([], () =>
          main({ argv: ['send', '--to', '0123456789abcdef'] }),
        ),
        2,
      )
      assert.equal(
        errors.at(-1),
        'mail send needs --to <actor-id> and --text <message>.',
      )

      assert.equal(
        withProcessArgv([], () =>
          main({
            argv: [
              'send',
              '--to',
              '0123456789abcdef',
              '--text',
              'hi',
              'extra-pos',
            ],
          }),
        ),
        2,
      )
      assert.equal(
        errors.at(-1),
        'mail send needs --to <actor-id> and --text <message>.',
      )

      // inbox rejecting positional / --to / --text
      assert.equal(
        withProcessArgv([], () => main({ argv: ['inbox', 'extra'] })),
        2,
      )
      assert.equal(
        errors.at(-1),
        'mail inbox accepts only session identity options.',
      )

      assert.equal(
        withProcessArgv([], () =>
          main({ argv: ['inbox', '--to', '0123456789abcdef'] }),
        ),
        2,
      )
      assert.equal(
        errors.at(-1),
        'mail inbox accepts only session identity options.',
      )

      // read/ack missing id, extra positional, or --to/--text
      assert.equal(
        withProcessArgv([], () => main({ argv: ['read'] })),
        2,
      )
      assert.equal(errors.at(-1), 'mail read needs a message ID.')

      assert.equal(
        withProcessArgv([], () => main({ argv: ['ack', 'id1', 'id2'] })),
        2,
      )
      assert.equal(errors.at(-1), 'mail ack needs a message ID.')

      assert.equal(
        withProcessArgv([], () =>
          main({ argv: ['read', 'id1', '--text', 'nope'] }),
        ),
        2,
      )
      assert.equal(errors.at(-1), 'mail read needs a message ID.')
    },
  )

  // Non-Error throw in non-JSON mode and JSON error formatting
  const logger = getDefaultLogger()
  let callCount = 0
  t.mock.method(logger, 'log', (...args: unknown[]) => {
    callCount += 1
    if (callCount === 1) {
      throw 'non-error-throw'
    }
    if (callCount === 2) {
      throw new Error('json-boom')
    }
    logs.push(args.map(String).join(' '))
    return logger
  })

  assert.equal(
    withProcessArgv([], () => main({ argv: ['doctor'] })),
    2,
  )
  assert.equal(errors.at(-1), 'Mailbox action failed.')

  assert.equal(
    withProcessArgv(['--json'], () => main({ argv: ['doctor'] })),
    2,
  )
  assert.deepEqual(JSON.parse(logs.at(-1)!), {
    error: 'json-boom',
    exitCode: 2,
    ok: false,
  })
})

test('CLI entrypoint executes --describe --json and doctor --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-mail-cli-'))
  const vowenHome = path.join(dir, 'vowen-home')
  const fakeRepo = path.join(dir, 'repo')
  mkdirSync(fakeRepo, { recursive: true })
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptUrl = pathToFileURL(MAIL_SCRIPT_PATH).href
  const pathsUrl = pathToFileURL(
    path.resolve(import.meta.dirname, '../../../../.vowen/scripts/paths.mts'),
  ).href

  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(scriptUrl)}
const realPaths = ${JSON.stringify(pathsUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:mail-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export * from \${JSON.stringify(realPaths)}; export const REPO_ROOT = \${JSON.stringify(${JSON.stringify(fakeRepo)})};\`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:mail-cli-paths' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const env = {
    ...process.env,
    VOWEN_HOME: vowenHome,
  }

  const describeRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, MAIL_SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', env, timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'mail.mts')

  const doctorRun = spawnSync(
    process.execPath,
    ['--import', preloadPath, MAIL_SCRIPT_PATH, 'doctor', '--json'],
    { cwd: dir, encoding: 'utf8', env, timeout: 15_000 },
  )
  assert.equal(doctorRun.status, 0, doctorRun.stderr)
  assert.deepEqual(JSON.parse(doctorRun.stdout), {
    fixed: false,
    initialized: false,
  })
})
