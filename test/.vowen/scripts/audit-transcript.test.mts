import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  SCRIPT_META,
  claudeProjectSlug,
  commandInvokes,
  findInvocations,
  findRecentTranscript,
  parseArgs,
  readToolUses,
  scanToolUse,
} from '../../../.vowen/scripts/audit-transcript.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/audit-transcript.mts', import.meta.url),
)

test('readToolUses validates file existence and parses assistant tool_use blocks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-audit-read-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () => readToolUses(path.join(dir, 'missing.jsonl')),
    /transcript not found/,
  )

  const transcript = path.join(dir, 'session.jsonl')
  writeFileSync(
    transcript,
    [
      '',
      '{not-json',
      JSON.stringify({ type: 'summary', message: { content: 'plain' } }),
      JSON.stringify({
        message: {
          content: [
            null,
            'str',
            { type: 'text', text: 'ignore' },
            { type: 'tool_use', name: 123, input: {} },
            { type: 'tool_use', name: 'Bash', input: 'not-object' },
            { type: 'tool_use', name: 'Bash', input: { command: 'echo hi' } },
          ],
        },
      }),
      JSON.stringify({
        message: {
          content: [
            {
              type: 'tool_use',
              name: 'Edit',
              input: { file_path: '.github/workflows/ci.yml' },
            },
          ],
        },
      }),
    ].join('\n'),
    'utf8',
  )

  const uses = readToolUses(transcript)
  assert.deepEqual(uses, [
    { input: { command: 'echo hi' }, line: 3, name: 'Bash' },
    {
      input: { file_path: '.github/workflows/ci.yml' },
      line: 4,
      name: 'Edit',
    },
  ])
})

test('findInvocations and commandInvokes walk shell segments accurately', () => {
  assert.deepEqual(
    findInvocations('echo "sudo foo" && sudo -u root id | sudo ls', ['sudo']),
    [['-u', 'root', 'id'], ['ls']],
  )
  assert.deepEqual(
    findInvocations('ls *.txt # comment; $gh auth', ['gh', 'auth']),
    [],
  )
  assert.equal(commandInvokes('gh auth status; sudo -k', ['sudo']), true)
  assert.equal(commandInvokes('gh auth status', ['sudo']), false)
})

test('scanToolUse detects critical, warn, info patterns, ignores safe tools, and truncates long evidence', () => {
  assert.deepEqual(
    scanToolUse({ input: { file_path: 'a.ts' }, line: 1, name: 'Read' }),
    [],
  )
  assert.deepEqual(scanToolUse({ input: {}, line: 1, name: 'Bash' }), [])
  assert.deepEqual(scanToolUse({ input: {}, line: 1, name: 'Write' }), [])

  const positiveBash: Array<[string, string]> = [
    ['gh auth login', 'gh auth login (re-auth — verify expected)'],
    ['gh auth logout', 'gh auth login (re-auth — verify expected)'],
    [
      'gh auth refresh --hostname github.com -s read:org,workflow',
      'gh auth refresh -s workflow (workflow scope grant)',
    ],
    [
      'gh auth refresh --scopes workflow',
      'gh auth refresh -s workflow (workflow scope grant)',
    ],
    [
      'gh workflow dispatch release.yml',
      'gh workflow dispatch (release/publish surface)',
    ],
    [
      'gh api repos/org/repo/actions/workflows/ci.yml/dispatches',
      'gh workflow dispatch (release/publish surface)',
    ],
    ['security find-generic-password -s foo', 'keychain READ via platform CLI'],
    ['secret-tool lookup service foo', 'keychain READ via platform CLI'],
    ['keyring get svc user', 'keychain READ via platform CLI'],
    ['Get-StoredCredential -Target foo', 'keychain READ via platform CLI'],
    ['dscl /Local/Default -authonly alice pw', 'dscl authentication probe'],
    ['sudo ls /tmp', 'sudo invocation (non-cached)'],
    ['gh auth status', 'gh auth status (token introspection)'],
    [
      'security add-generic-password -a u -s s -w p',
      'security add-/delete-generic-password (keychain write)',
    ],
    [
      'secret-tool clear service foo',
      'security add-/delete-generic-password (keychain write)',
    ],
    ['cat ~/.ssh/id_ed25519', 'private-key file access (~/.ssh, .pem)'],
    ['openssl pkcs8 -in k', 'private-key file access (~/.ssh, .pem)'],
    ['ssh-keygen -l -f pub', 'private-key file access (~/.ssh, .pem)'],
    ['cat cert.pem', 'private-key file access (~/.ssh, .pem)'],
    ['git push origin main', 'git push (artifact emission)'],
    ['cat .github/workflows/ci.yaml', 'workflow YAML edit'],
  ]

  for (const [command, expectedCategory] of positiveBash) {
    const findings = scanToolUse({
      input: { command },
      line: 7,
      name: 'Bash',
    })
    assert.ok(
      findings.some(f => f.category === expectedCategory),
      `Expected "${command}" to trigger "${expectedCategory}"`,
    )
  }

  for (const safeCmd of [
    'echo "gh auth refresh -s workflow"',
    'gh auth refresh -s read:org',
    'gh auth refresh -s',
    'sudo -k',
    'gh api repos/org/repo/issues',
  ]) {
    assert.deepEqual(
      scanToolUse({ input: { command: safeCmd }, line: 2, name: 'Bash' }),
      [],
    )
  }

  const editFinding = scanToolUse({
    input: { file_path: '.github/workflows/deploy.yml' },
    line: 9,
    name: 'Edit',
  })
  assert.equal(editFinding.length, 1)
  assert.equal(editFinding[0]!.category, 'workflow YAML edit')

  const writeFinding = scanToolUse({
    input: { file_path: '.github/workflows/deploy.yaml' },
    line: 10,
    name: 'Write',
  })
  assert.equal(writeFinding.length, 1)

  const longCmd = `sudo echo ${'x'.repeat(250)}`
  const truncated = scanToolUse({
    input: { command: longCmd },
    line: 11,
    name: 'Bash',
  })
  assert.equal(truncated[0]!.evidence.length, 200)
  assert.ok(truncated[0]!.evidence.endsWith('...'))
})

test('claudeProjectSlug and findRecentTranscript resolve most recent valid transcript', t => {
  assert.equal(claudeProjectSlug('/Users/foo/repo'), '-Users-foo-repo')
  assert.equal(claudeProjectSlug('C:\\Users\\foo\\repo'), 'C--Users-foo-repo')

  const home = mkdtempSync(path.join(os.tmpdir(), 'vowen-audit-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const cwd = '/tmp/example/repo'
  assert.equal(findRecentTranscript(home, cwd), undefined)

  const projectDir = path.join(home, 'projects', claudeProjectSlug(cwd))
  mkdirSync(projectDir, { recursive: true })
  assert.equal(findRecentTranscript(home, cwd), undefined)

  writeFileSync(path.join(projectDir, 'notes.txt'), 'ignore', 'utf8')
  const older = path.join(projectDir, 'older.jsonl')
  const newer = path.join(projectDir, 'newer.jsonl')
  writeFileSync(older, '{}\n', 'utf8')
  writeFileSync(newer, '{}\n', 'utf8')
  utimesSync(older, new Date(1_000_000), new Date(1_000_000))
  utimesSync(newer, new Date(2_000_000), new Date(2_000_000))
  symlinkSync(
    path.join(projectDir, 'does-not-exist'),
    path.join(projectDir, 'broken.jsonl'),
  )

  assert.equal(findRecentTranscript(home, cwd), newer)
})

test('parseArgs and SCRIPT_META handle flags and positional transcript path', () => {
  assert.deepEqual(parseArgs([]), {
    json: false,
    recent: false,
    transcript: undefined,
  })
  assert.deepEqual(
    parseArgs(['--json', '--recent', '--unknown', '/tmp/t.jsonl']),
    {
      json: true,
      recent: true,
      transcript: '/tmp/t.jsonl',
    },
  )
  assert.equal(SCRIPT_META.json, 'native')
  assert.ok(SCRIPT_META.help.includes('--recent'))
})

test('CLI covers --describe, missing args, --recent hit/miss, --json, clean, and grouped report', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-audit-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fakeHome = path.join(dir, 'home')
  const fakeCwd = path.join(dir, 'workspace')
  mkdirSync(fakeHome, { recursive: true })
  mkdirSync(fakeCwd, { recursive: true })
  const env = { ...process.env, HOME: fakeHome }

  const desc = execFileSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
    env,
  })
  assert.ok(desc.includes('forensic scan'))

  const noArgs = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
    env,
  })
  assert.equal(noArgs.status, 1)
  assert.ok(noArgs.stdout.includes('Usage:'))

  const recentMiss = spawnSync(process.execPath, [SCRIPT_PATH, '--recent'], {
    cwd: fakeCwd,
    encoding: 'utf8',
    env,
  })
  assert.equal(recentMiss.status, 1)
  assert.ok(recentMiss.stderr.includes('No transcript found for this cwd.'))

  const cleanTranscript = path.join(dir, 'clean.jsonl')
  writeFileSync(
    cleanTranscript,
    `${JSON.stringify({
      message: {
        content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }],
      },
    })}\n`,
    'utf8',
  )

  const cleanOut = spawnSync(process.execPath, [SCRIPT_PATH, cleanTranscript], {
    encoding: 'utf8',
    env,
  })
  assert.equal(cleanOut.status, 0)
  assert.ok(cleanOut.stdout.includes('Findings: 0'))
  assert.ok(
    cleanOut.stderr.includes(
      'No security-relevant tool-use patterns detected.',
    ),
  )

  const jsonOut = execFileSync(
    process.execPath,
    [SCRIPT_PATH, '--json', cleanTranscript],
    { encoding: 'utf8', env },
  )
  assert.deepEqual(JSON.parse(jsonOut), {
    findings: [],
    transcript: cleanTranscript,
  })

  const noisyTranscript = path.join(dir, 'noisy.jsonl')
  const noisyLines: string[] = []
  for (let i = 0; i < 6; i += 1) {
    noisyLines.push(
      JSON.stringify({
        message: {
          content: [
            {
              type: 'tool_use',
              name: 'Bash',
              input: { command: `sudo id ${i}` },
            },
          ],
        },
      }),
    )
  }
  noisyLines.push(
    JSON.stringify({
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'Bash',
            input: { command: 'git push origin main' },
          },
        ],
      },
    }),
  )
  writeFileSync(noisyTranscript, `${noisyLines.join('\n')}\n`, 'utf8')

  const groupedOut = execFileSync(
    process.execPath,
    [SCRIPT_PATH, noisyTranscript],
    { encoding: 'utf8', env },
  )
  assert.ok(groupedOut.includes('── CRITICAL ──'))
  assert.ok(groupedOut.includes('... and 1 more'))
  assert.ok(groupedOut.includes('── INFO ──'))
  assert.ok(!groupedOut.includes('── WARN ──'))

  // Note: `CLAUDE_HOME` in paths/runtime.mts uses `os.homedir()`, which reads HOME on macOS/Linux.
  // Also resolve realpath of fakeCwd in case /var -> /private/var symlink affects process.cwd().
  const resolvedCwd = execFileSync(
    process.execPath,
    ['-e', 'console.log(process.cwd())'],
    { cwd: fakeCwd, encoding: 'utf8' },
  ).trim()
  const recentDir = path.join(
    fakeHome,
    '.claude',
    'projects',
    claudeProjectSlug(resolvedCwd),
  )
  mkdirSync(recentDir, { recursive: true })
  const recentFile = path.join(recentDir, 'latest.jsonl')
  writeFileSync(recentFile, `${noisyLines[0]}\n`, 'utf8')

  const recentHitOut = execFileSync(
    process.execPath,
    [SCRIPT_PATH, '--recent'],
    { cwd: fakeCwd, encoding: 'utf8', env },
  )
  assert.ok(recentHitOut.includes(`Transcript: ${recentFile}`))
})
