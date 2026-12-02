import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply as applyPlan, plan } from '../../src/vowen/plan.mts'

if (process.platform === 'win32') {
  throw new Error(
    'Wizard PTY integration requires POSIX; Windows terminal behavior is not covered by this driver',
  )
}
const python = process.env.VOWEN_PYTHON || 'python3'
const available = spawnSync(
  python,
  [
    '-c',
    'import pty, select, sys; assert sys.version_info.major == 3; print("vowen-pty-ready")',
  ],
  {
    encoding: 'utf8',
    timeout: 5000,
  },
)
if (
  available.error ||
  available.status !== 0 ||
  available.stdout.trim() !== 'vowen-pty-ready'
) {
  throw new Error(
    'Wizard PTY integration needs an existing Python 3 with the pty module. Set VOWEN_PYTHON to its executable or put python3 on PATH. ' +
      (available.error?.message || available.stderr),
  )
}

const entry = fileURLToPath(
  new URL('../../dist/bin/vowen.mts', import.meta.url),
)
const driver = fileURLToPath(
  new URL('./helpers/wizard-pty.py', import.meta.url),
)
const groups = 'Select groups (comma-separated numbers; Enter cancels): '
const agent = 'Jouet agent (claude/codex/copilot/cursor/gemini; Enter skips): '
const snapshot = 'Build a local V8 snapshot for hook startup? [y/N] '
const apply = 'Apply this setup? [y/N] '
const agentMarkers = [
  'AI_AGENT',
  'CURSOR_TRACE_ID',
  'CURSOR_AGENT',
  'GEMINI_CLI',
  'CODEX_SANDBOX',
  'CODEX_CI',
  'CODEX_THREAD_ID',
  'ANTIGRAVITY_AGENT',
  'AUGMENT_AGENT',
  'OPENCODE',
  'OPENCODE_CLIENT',
  'OPENCODE_TERMINAL',
  'CLAUDECODE',
  'CLAUDE_CODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_IS_COWORK',
  'REPL_ID',
  'COPILOT_MODEL',
  'COPILOT_ALLOW_ALL',
  'CURSOR_EXTENSION_HOST_ROLE',
]

type WizardAnswer = { prompt: string; answer: string }

function fixture(t) {
  const base = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-wizard-pty-')),
  )
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'repository with spaces')
  const home = path.join(base, 'home')
  const state = path.join(base, 'private-state')
  const temporary = path.join(base, 'temporary')
  for (const directory of [root, home, temporary]) {
    mkdirSync(directory)
  }
  // Clear only the public UI detection markers. Keep the real Node coverage
  // preload and output directories supplied by either quality runner.
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    VOWEN_HOME: state,
    TMPDIR: temporary,
    TERM: 'xterm',
    NO_COLOR: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    ...Object.fromEntries(agentMarkers.map(marker => [marker, ''])),
  }
  const initialized = spawnSync('git', ['init', '--quiet', root], {
    env,
    encoding: 'utf8',
  })
  assert.equal(initialized.status, 0, initialized.stderr)
  function dialog(responses: WizardAnswer[]) {
    const result = spawnSync(python, [driver], {
      env,
      encoding: 'utf8',
      input: JSON.stringify({
        node: process.execPath,
        entry,
        cwd: root,
        responses,
        timeoutSeconds: 15,
      }),
      // The bridge owns a shorter timeout and kills/reaps only its PTY group.
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024,
    })
    assert.equal(result.error, undefined, result.error?.message)
    assert.equal(result.status, 0, result.stderr)
    const observed = JSON.parse(result.stdout)
    assert.equal(observed.timedOut, false, observed.transcript)
    assert.equal(
      observed.answeredPrompts,
      responses.length,
      observed.transcript,
    )
    assert.ok(observed.transcript.includes('Vowen / Setup wizard'))
    return observed
  }
  return { root, home, state, dialog }
}

function assertNoWrites(f) {
  assert.deepEqual(readdirSync(f.root), ['.git'])
  assert.deepEqual(readdirSync(f.home), [])
  assert.equal(existsSync(f.state), false)
}

test('POSIX PTY wizard accepts Enter to cancel without writes', t => {
  const f = fixture(t)
  const result = f.dialog([{ prompt: groups, answer: '' }])
  assert.equal(result.exitCode, 0, result.transcript)
  assert.equal(result.transcript.includes('Apply this setup?'), false)
  assertNoWrites(f)
})

test('POSIX PTY wizard rejects an invalid group without writes', t => {
  const f = fixture(t)
  const result = f.dialog([{ prompt: groups, answer: '0' }])
  assert.equal(result.exitCode, 1, result.transcript)
  assert.ok(result.transcript.includes('Vowen: Choose numbers from the menu'))
  assertNoWrites(f)
})

test('POSIX PTY wizard rejects an unknown agent without writes', t => {
  const f = fixture(t)
  const result = f.dialog([
    { prompt: groups, answer: '3' },
    { prompt: agent, answer: 'not-an-agent' },
  ])
  assert.equal(result.exitCode, 1, result.transcript)
  assert.ok(result.transcript.includes('Vowen: Unknown agent'))
  assertNoWrites(f)
})

test('POSIX PTY wizard previews a selected agent but declining apply performs no installation', t => {
  const f = fixture(t)
  const result = f.dialog([
    { prompt: groups, answer: '3' },
    { prompt: agent, answer: 'codex' },
    { prompt: apply, answer: 'n' },
  ])
  assert.equal(result.exitCode, 0, result.transcript)
  assert.ok(
    result.transcript.includes(
      'Install verified Jouet hooks for codex (requires network).',
    ),
  )
  assert.ok(
    result.transcript.includes(
      'Preview only. Add --apply to write these files.',
    ),
  )
  assert.equal(
    result.transcript.includes('Build a local V8 snapshot for hook startup?'),
    false,
  )
  assertNoWrites(f)
})

test('POSIX PTY wizard previews a requested hook snapshot but declining apply makes no files', t => {
  const f = fixture(t)
  const result = f.dialog([
    { prompt: groups, answer: '7' },
    { prompt: agent, answer: '' },
    { prompt: snapshot, answer: 'yes' },
    { prompt: apply, answer: 'n' },
  ])
  assert.equal(result.exitCode, 0, result.transcript)
  assert.ok(result.transcript.includes('.vowen/scripts/hooks/dispatch.cjs'))
  assert.ok(
    result.transcript.includes(
      'Build machine-local hooks under ' + f.state + '.',
    ),
  )
  assert.ok(
    result.transcript.includes(
      'Preview only. Add --apply to write these files.',
    ),
  )
  assertNoWrites(f)
})

test('POSIX PTY wizard applies the selected local settings and records completed setup', t => {
  const f = fixture(t)
  const result = f.dialog([
    { prompt: groups, answer: '3' },
    { prompt: agent, answer: '' },
    { prompt: apply, answer: 'yes' },
  ])
  assert.equal(result.exitCode, 0, result.transcript)
  assert.deepEqual(readdirSync(f.root).toSorted(), [
    '.editorconfig',
    '.git',
    '.vowen',
  ])
  assert.ok(
    readFileSync(path.join(f.root, '.editorconfig'), 'utf8').includes(
      'root = true',
    ),
  )
  const config = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/config.json'), 'utf8'),
  )
  assert.deepEqual(config.snippets, ['settings/editorconfig'])
  const progress = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(progress.schemaVersion, 1)
  assert.equal(progress.phase, 'setup')
  assert.equal(progress.state, 'complete')
  assert.equal(Number.isNaN(Date.parse(progress.updated)), false)
  assert.deepEqual(readdirSync(f.home), [])
  assert.equal(existsSync(f.state), false)
})

test('POSIX PTY wizard reports existing local settings as ready and cancellation preserves them', t => {
  const f = fixture(t)
  applyPlan(plan(f.root, ['settings/editorconfig']))
  const settings = readFileSync(path.join(f.root, '.editorconfig'), 'utf8')
  const config = readFileSync(path.join(f.root, '.vowen/config.json'), 'utf8')
  const result = f.dialog([{ prompt: groups, answer: '' }])
  assert.equal(result.exitCode, 0, result.transcript)
  assert.ok(result.transcript.includes('3. Editor settings — Ready'))
  assert.equal(
    readFileSync(path.join(f.root, '.editorconfig'), 'utf8'),
    settings,
  )
  assert.equal(
    readFileSync(path.join(f.root, '.vowen/config.json'), 'utf8'),
    config,
  )
  assert.equal(
    existsSync(path.join(f.root, '.vowen/setup-progress.json')),
    false,
  )
})

test('POSIX PTY wizard rejects fractional and above-menu choices without writes', t => {
  for (const answer of ['1.5', '8']) {
    const f = fixture(t)
    const result = f.dialog([{ prompt: groups, answer }])
    assert.equal(result.exitCode, 1, result.transcript)
    assert.ok(result.transcript.includes('Vowen: Choose numbers from the menu'))
    assertNoWrites(f)
  }
})

test('POSIX PTY wizard can decline a hook snapshot and leave apply confirmation at its safe default', t => {
  const f = fixture(t)
  const result = f.dialog([
    { prompt: groups, answer: '7' },
    { prompt: agent, answer: '' },
    { prompt: snapshot, answer: 'n' },
    { prompt: apply, answer: '' },
  ])
  assert.equal(result.exitCode, 0, result.transcript)
  assert.ok(result.transcript.includes('.vowen/scripts/hooks/dispatch.cjs'))
  assert.equal(
    result.transcript.includes('Build machine-local hooks under'),
    false,
  )
  assert.ok(
    result.transcript.includes(
      'Preview only. Add --apply to write these files.',
    ),
  )
  assertNoWrites(f)
})
