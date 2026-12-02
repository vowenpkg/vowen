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
import { PassThrough } from 'node:stream'
import test, { mock } from 'node:test'
import { fileURLToPath } from 'node:url'

import { lint, runCli } from '../../../.vowen/scripts/comment-voice.mts'
import { clearPath, setPath } from '../../../.vowen/scripts/paths/runtime.mts'
import {
  closeVowenState,
  readCommentVoiceProfile,
  writeCommentVoiceProfile,
} from '../../../.vowen/scripts/state/db.mts'

const commentVoiceScriptPath = fileURLToPath(
  new URL('../../../.vowen/scripts/comment-voice.mts', import.meta.url),
)

function createTempStateDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-comment-voice-'))
  setPath('socket-state-dir', dir)
  closeVowenState()
  t.after(() => {
    closeVowenState()
    clearPath('socket-state-dir')
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function createFakeBinaries(
  t: test.TestContext,
  bins: Record<string, string>,
): string {
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cv-bin-'))
  const prevPath = process.env['PATH']
  for (const [name, script] of Object.entries(bins)) {
    const file = path.join(binDir, name)
    writeFileSync(file, `#!/bin/sh\n${script}\n`)
    chmodSync(file, 0o755)
  }
  process.env['PATH'] = prevPath ? `${binDir}:${prevPath}` : binDir
  t.after(() => {
    if (prevPath === undefined) {
      delete process.env['PATH']
    } else {
      process.env['PATH'] = prevPath
    }
    rmSync(binDir, { recursive: true, force: true })
  })
  return binDir
}

function setEnv(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('lint accepts clean questions, suggestion blocks, and thumbs logs', () => {
  assert.deepEqual(
    lint('Should we split this helper?\n\nContext goes here.', {
      thread: false,
    }),
    [],
  )

  assert.deepEqual(
    lint(
      '👍 - clean setup\r\n> quoted — em dash and keep it out\r\n```suggestion\r\nuse — em dash inside suggestion\r\n```',
      { thread: false },
    ),
    [],
  )

  assert.deepEqual(
    lint('```js\nconst a = "honestly — bad"\n```\n```suggestion\nfix()\n```', {
      thread: false,
    }),
    [],
  )
})

test('lint detects punctuation, banned phrases, and structural violations', () => {
  const findings = lint(
    [
      'First paragraph has no question.',
      '',
      'Second paragraph asks why? We should keep it out and honestly we made a mess.',
      'Also got it right and supersede.',
      'Extra sentence four pushes us over the limit.',
      'This — uses an em dash.',
      '👍 — bad thumbs format.',
      '👍 - agreed with this.',
      'This issue is still open.',
    ].join('\n'),
    { thread: false },
  )

  const rules = findings.map(f => f.rule)
  assert.ok(rules.includes('hyphens-only'))
  assert.ok(rules.includes('thumbs-format'))
  assert.ok(rules.includes('redundant-agreed'))
  assert.ok(rules.includes('banned-phrase'))
  assert.ok(rules.includes('question-leads'))
  assert.ok(rules.includes('three-sentences'))
  assert.ok(rules.includes('self-contained'))
})

test('lint enforces actionable rule and skips self-contained in thread mode', () => {
  const noAction = lint('Just an observation.', { thread: false })
  assert.deepEqual(
    noAction.map(f => f.rule),
    ['actionable'],
  )

  const emptyBody = lint('> only quote\n', { thread: false })
  assert.deepEqual(
    emptyBody.map(f => f.rule),
    ['actionable'],
  )

  const inThread = lint('Why is this still\nopen?', { thread: true })
  assert.deepEqual(inThread, [])
})

test('lint ignores banned phrases inside inline code and merges custom voice profile', () => {
  const inlineOnly = lint('Can we keep `honestly` in the test?', {
    thread: false,
  })
  assert.deepEqual(inlineOnly, [])

  const findings = lint('Can we honestly avoid foo-bar-baz here?', {
    profile: {
      bannedPhrases: [
        { pattern: '\\bnever-match-xyz\\b', reason: 'hedge framing - banned' },
        { pattern: '\\bfoo-bar-baz\\b', reason: 'custom banned token' },
      ],
    },
    thread: false,
  })
  assert.equal(findings.length, 1)
  assert.equal(findings[0]?.rule, 'banned-phrase')
  assert.match(findings[0]?.detail ?? '', /custom banned token/)

  const emptyProfile = lint('Honestly why?', {
    profile: {},
    thread: false,
  })
  assert.equal(emptyProfile[0]?.rule, 'banned-phrase')
})

test('runCli --rules prints default rules or stored profile', async t => {
  createTempStateDir(t)
  createFakeBinaries(t, {
    gh: 'echo "Logged in to github.com account octocat (keyring)"',
  })
  setEnv(t, { VOICE_PROFILE_JSON: undefined })

  const defaultLogs: string[] = []
  const defaultCode = await runCli(['--rules'], {
    log: line => defaultLogs.push(line),
  })
  assert.equal(defaultCode, 0)
  assert.match(defaultLogs.join('\n'), /Message rules \(enforced\):/)

  writeCommentVoiceProfile({
    collectedAt: 1_700_000_000_000,
    rules: { bannedPhrases: [{ pattern: '\\bbadword\\b', reason: 'custom' }] },
    userId: 'octocat',
  })

  const customLogs: string[] = []
  const customCode = await runCli(['--rules'], {
    log: line => customLogs.push(line),
  })
  assert.equal(customCode, 0)
  assert.match(customLogs[0] ?? '', /for octocat:/)
  assert.match(customLogs[1] ?? '', /badword/)
})

test('runCli resolves user identity via git fallback and unknown fallback', async t => {
  createTempStateDir(t)
  setEnv(t, { VOICE_PROFILE_JSON: undefined })

  createFakeBinaries(t, {
    gh: 'exit 1',
    git: 'echo "git-user@example.com"',
  })
  writeCommentVoiceProfile({
    collectedAt: 1_700_000_000_000,
    rules: { bannedPhrases: [{ pattern: '\\bgitbad\\b', reason: 'git rule' }] },
    userId: 'git-user@example.com',
  })

  const gitLogs: string[] = []
  const gitCode = await runCli(['--rules'], {
    log: line => gitLogs.push(line),
  })
  assert.equal(gitCode, 0)
  assert.match(gitLogs[0] ?? '', /for git-user@example\.com:/)

  // When both gh and git fail, identity falls back to "unknown".
  const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cv-empty-path-'))
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }))
  const prevPath = process.env['PATH']
  process.env['PATH'] = emptyDir
  t.after(() => {
    if (prevPath === undefined) {
      delete process.env['PATH']
    } else {
      process.env['PATH'] = prevPath
    }
  })

  const unknownLogs: string[] = []
  const unknownCode = await runCli(['--rules'], {
    log: line => unknownLogs.push(line),
  })
  assert.equal(unknownCode, 0)
  assert.match(unknownLogs.join('\n'), /Message rules \(enforced\):/)
})

test('runCli --collect-voice handles non-TTY and TTY interactive collection', async t => {
  createTempStateDir(t)
  createFakeBinaries(t, {
    gh: 'echo "Logged in to github.com account collector (keyring)"',
  })

  const origIsTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  Object.defineProperty(process.stdin, 'isTTY', {
    configurable: true,
    value: false,
  })
  t.after(() => {
    if (origIsTTY) {
      Object.defineProperty(process.stdin, 'isTTY', origIsTTY)
    } else {
      delete (process.stdin as { isTTY?: boolean }).isTTY
    }
  })

  const nonTtyLogs: string[] = []
  const nonTtyCode = await runCli(['--collect-voice', 'explicit-user'], {
    log: line => nonTtyLogs.push(line),
  })
  assert.equal(nonTtyCode, 0)
  assert.match(nonTtyLogs.join('\n'), /stdin is not a TTY/)

  const nonTtyResolvedLogs: string[] = []
  const nonTtyResolvedCode = await runCli(['--collect-voice'], {
    log: line => nonTtyResolvedLogs.push(line),
  })
  assert.equal(nonTtyResolvedCode, 0)
  assert.match(nonTtyResolvedLogs.join('\n'), /stdin is not a TTY/)

  // Interactive TTY collection via mocked process.stdin PassThrough.
  const fakeStdin = new PassThrough() as PassThrough & { isTTY?: boolean }
  fakeStdin.isTTY = true
  const origStdinDesc = Object.getOwnPropertyDescriptor(process, 'stdin')
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value: fakeStdin,
  })
  mock.method(process.stderr, 'write', () => true)
  t.after(() => {
    mock.restoreAll()
    if (origStdinDesc) {
      Object.defineProperty(process, 'stdin', origStdinDesc)
    }
  })

  const ttyLogs: string[] = []
  const collectPromise = runCli(['--collect-voice', 'tty-user'], {
    log: line => ttyLogs.push(line),
  })
  setImmediate(() => {
    fakeStdin.write('ban-me\n')
    fakeStdin.end()
  })
  const ttyCode = await collectPromise
  assert.equal(ttyCode, 0)
  assert.ok(ttyLogs.includes('Profile saved.'))
  const saved = readCommentVoiceProfile('tty-user')
  assert.ok(saved)
  assert.deepEqual(saved.rules, {
    bannedPhrases: [{ pattern: 'ban-me', reason: 'ban-me' }],
  })
})

test('runCli lints file, VOICE_PROFILE_JSON, --voice-profile, copyLine branches, and exit codes', async t => {
  const dir = createTempStateDir(t)
  createFakeBinaries(t, {
    gh: 'echo "Logged in to github.com account reviewer (keyring)"',
  })

  const draftFile = path.join(dir, 'draft.md')
  const profileFile = path.join(dir, 'profile.json')
  writeFileSync(
    profileFile,
    JSON.stringify({
      bannedPhrases: [{ pattern: '\\bcustom-ban\\b', reason: 'from file' }],
    }),
  )

  // 1. Violation from --voice-profile + file path, returns 1.
  writeFileSync(draftFile, 'Why use custom-ban here?')
  const errLogs: string[] = []
  const errCode = await runCli([draftFile, '--voice-profile', profileFile], {
    log: line => errLogs.push(line),
  })
  assert.equal(errCode, 1)
  assert.match(errLogs.join('\n'), /1 violation\(s\)/)

  // 2. Clean with FORCE_HYPERLINK=1 -> OSC 8 hyperlink copy line, VOICE_PROFILE_JSON.
  setEnv(t, {
    FORCE_HYPERLINK: '1',
    NO_HYPERLINK: undefined,
    VOICE_PROFILE_JSON: JSON.stringify({
      bannedPhrases: [{ pattern: '\\benv-ban\\b', reason: 'from env' }],
    }),
  })
  writeFileSync(draftFile, 'Why not do this?\n\nLooks solid.')
  const oscLogs: string[] = []
  const oscCode = await runCli([draftFile], {
    log: line => oscLogs.push(line),
  })
  assert.equal(oscCode, 0)
  assert.match(
    oscLogs[0] ?? '',
    /\u001B\]8;;x-vowen-security--vowen:\/\/copy\?/,
  )
  assert.equal(oscLogs[1], 'clean')

  // 3. Warnings-only with NO_HYPERLINK=1 -> pbcopy temp file + clean (warnings only).
  process.env['FORCE_HYPERLINK'] = undefined
  delete process.env['FORCE_HYPERLINK']
  process.env['NO_HYPERLINK'] = '1'
  delete process.env['VOICE_PROFILE_JSON']
  const warnLogs: string[] = []
  const warnCode = await runCli(['--voice-profile'], {
    log: line => warnLogs.push(line),
    readStdin: async () => 'Why is this still open?',
  })
  assert.equal(warnCode, 0)
  assert.match(warnLogs[0] ?? '', /^WARN {2}self-contained:/)
  const copyMsg = warnLogs[1] ?? ''
  assert.match(copyMsg, /^copy: pbcopy < /)
  const tempDraftPath = copyMsg.replace(/^copy: pbcopy < /, '')
  t.after(() =>
    rmSync(path.dirname(tempDraftPath), { recursive: true, force: true }),
  )
  assert.equal(readFileSync(tempDraftPath, 'utf8'), 'Why is this still open?')
  assert.equal(warnLogs[2], '\nclean (warnings only)')
})

test('runCli defaults io.log and io.readStdin when omitted', async t => {
  createTempStateDir(t)
  createFakeBinaries(t, {
    gh: 'echo "Logged in to github.com account defaultio (keyring)"',
  })
  setEnv(t, {
    FORCE_HYPERLINK: '1',
    NO_HYPERLINK: undefined,
    VOICE_PROFILE_JSON: undefined,
  })

  const consoleLogs: string[] = []
  mock.method(console, 'log', (...args: unknown[]) => {
    consoleLogs.push(args.map(String).join(' '))
  })

  const fakeStdin = new PassThrough()
  const origStdinDesc = Object.getOwnPropertyDescriptor(process, 'stdin')
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value: fakeStdin,
  })
  t.after(() => {
    mock.restoreAll()
    if (origStdinDesc) {
      Object.defineProperty(process, 'stdin', origStdinDesc)
    }
  })

  const runPromise = runCli(['--thread'])
  setImmediate(() => {
    fakeStdin.emit('data', 'Why is this still open?')
    fakeStdin.emit('end')
  })
  const code = await runPromise
  assert.equal(code, 0)
  assert.equal(consoleLogs.at(-1), 'clean')
})

test('CLI entrypoint runs --help and --rules in isolated subprocess', t => {
  const stateDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cv-cli-state-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const env = { ...process.env, VOWEN_STATE_DIR: stateDir }
  delete env['VOICE_PROFILE_JSON']

  const helpRes = spawnSync(
    process.execPath,
    [commentVoiceScriptPath, '--help'],
    {
      encoding: 'utf8',
      env,
    },
  )
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/comment-voice\.mts/,
  )

  const rulesRes = spawnSync(
    process.execPath,
    [commentVoiceScriptPath, '--rules'],
    {
      encoding: 'utf8',
      env,
    },
  )
  assert.equal(rulesRes.status, 0, rulesRes.stderr)
  assert.match(rulesRes.stdout, /Message rules \(enforced\):/)
})
