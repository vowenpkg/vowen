import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { spawn as spawnPty } from 'node-pty'
import {
  finishSetup,
  installCommand,
  main,
  requireSupportedNodeVersion,
} from '../../../src/vowen/cli.mts'
import {
  callDaemon,
  daemonStatus,
  startDaemon,
  stopDaemon,
} from '../../../src/vowen/daemon.mts'
import { snapshotPlan } from '../../../src/vowen/snapshot.mts'
import { agentsPlan, applyAgents } from '../../../src/vowen/agents.mts'
import {
  guideTasks,
  runCommand,
  runTask,
  currentRevision,
  readState,
  saveState,
  startGuide,
} from '../../../src/vowen/guide.mts'
import { launchSetup } from '../../../src/vowen/wizard/launch.mts'
import {
  atomicWrite,
  contents,
  safePath,
  stat,
} from '../../../src/vowen/files.mts'
import { discoverRepositoryContexts } from '../../../src/vowen/context.mts'
import {
  scrollMenuToIndex,
  selectOnMouseDown,
} from '../../../src/vowen/wizard/app.mts'

function fixture(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-source-cli-'))
  const root = path.join(base, 'repository')
  const home = path.join(base, 'home')
  const envHome = path.join(base, 'env-home')
  mkdirSync(root)
  mkdirSync(home)
  mkdirSync(envHome)
  const git = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8' })
  assert.equal(git.status, 0, git.stderr)
  const previousHome = process.env.VOWEN_HOME
  process.env.VOWEN_HOME = envHome
  t.after(async () => {
    await stopDaemon(home)
    await stopDaemon(envHome)
    if (previousHome === undefined) {
      delete process.env.VOWEN_HOME
    } else {
      process.env.VOWEN_HOME = previousHome
    }
    rmSync(base, { recursive: true, force: true })
  })
  return { base, root, home }
}

async function capture(action) {
  const lines = []
  const previous = console.log
  console.log = (...values) => lines.push(values.join(' '))
  try {
    await action()
  } finally {
    console.log = previous
  }
  return lines.join('\n')
}

test('source CLI routes read-only and preview commands through source modules', async t => {
  const f = fixture(t)
  const guide = JSON.parse(
    await capture(() => main(['guide', '--root', f.root, '--json'])),
  )
  assert.deepEqual(
    guide.map(task => task.id),
    guideTasks().map(task => task.id),
  )
  const catalog = JSON.parse(await capture(() => main(['catalog', '--json'])))
  assert.ok(catalog.length > 0)
  const catalogText = await capture(() => main(['catalog']))
  assert.match(catalogText, /\[active\]/)
  const guideText = await capture(() => main(['guide', '--root', f.root]))
  assert.match(guideText, /Vowen guide tasks:/)
  const codemods = JSON.parse(await capture(() => main(['codemods', '--json'])))
  assert.ok(codemods.includes('array-unique'))
  assert.match(await capture(() => main(['codemods'])), /array-unique/)
  const contexts = JSON.parse(
    await capture(() => main(['contexts', '--root', f.root, '--json'])),
  )
  assert.equal(contexts.contexts.length, 0)

  const setup = JSON.parse(
    await capture(() =>
      main([
        'setup',
        '--root',
        f.root,
        '--snippets',
        'utility/sha256',
        '--dry-run',
        '--json',
      ]),
    ),
  )
  assert.ok(
    setup.changes.some(
      change =>
        change.file.endsWith('sha256.mts') && change.status === 'create',
    ),
  )
  assert.equal(existsSync(path.join(f.root, '.vowen')), false)

  const setupWithRuntime = await capture(() =>
    main([
      'setup',
      '--root',
      f.root,
      '--agent',
      'codex',
      '--snapshot',
      '--home',
      f.home,
      '--dry-run',
    ]),
  )
  assert.match(setupWithRuntime, /Install verified Jouet hooks for codex/)
  assert.match(setupWithRuntime, /Build machine-local hooks under/)
  assert.equal(existsSync(path.join(f.root, '.vowen')), false)

  const inspect = JSON.parse(
    await capture(() => main(['inspect', '--root', f.root, '--json'])),
  )
  assert.equal(inspect.root, realpathSync(f.root))
  assert.match(
    await capture(() => main(['inspect', '--root', f.root])),
    /"root"/,
  )
  const plan = JSON.parse(
    await capture(() => main(['plan', '--root', f.root, '--json'])),
  )
  assert.equal(plan.root, realpathSync(f.root))
  const inline = JSON.parse(
    await capture(() =>
      main([
        'inline',
        '--root',
        f.root,
        'utility/sha256',
        '--dry-run',
        '--json',
      ]),
    ),
  )
  assert.ok(inline.changes.some(change => change.file.endsWith('sha256.mts')))
  const personal = path.join(f.base, 'personal')
  mkdirSync(personal)
  writeFileSync(path.join(personal, 'AGENTS.md'), 'Use clear names.\n')
  const agents = JSON.parse(
    await capture(() =>
      main([
        'agents',
        '--root',
        f.root,
        '--source',
        path.join(personal, 'AGENTS.md'),
        '--dry-run',
        '--json',
      ]),
    ),
  )
  assert.equal(agents.applied, false)
  const appliedAgents = JSON.parse(
    await capture(() =>
      main([
        'agents',
        '--root',
        f.root,
        '--source',
        path.join(personal, 'AGENTS.md'),
        '--apply',
        '--json',
      ]),
    ),
  )
  assert.equal(appliedAgents.applied, true)
  assert.equal(existsSync(path.join(f.root, '.vowen/AGENTS.md')), true)
  assert.throws(() => snapshotPlan(f.root, f.home), /Generate a hook first/)
  await assert.rejects(
    main(['snapshot', '--root', f.root, '--dry-run', '--json']),
    /Generate a hook first/,
  )
  const install = JSON.parse(
    await capture(() =>
      main(['install', '--home', f.home, '--dry-run', '--json']),
    ),
  )
  assert.equal(install.applied, false)
  assert.equal(existsSync(path.join(f.home, 'bin/vowen')), false)

  await capture(() =>
    main([
      'jouet',
      '--root',
      f.root,
      '--agent',
      'codex',
      '--dry-run',
      '--json',
    ]),
  )
  assert.equal(existsSync(path.join(f.root, '.vowen')), true)
  assert.equal(existsSync(path.join(f.root, '.vowen/AGENTS.md')), true)
  const daemon = JSON.parse(
    await capture(() => main(['daemon', 'status', '--home', f.home, '--json'])),
  )
  assert.deepEqual(daemon, { running: false })
  await capture(() => main(['daemon', 'start', '--home', f.home, '--json']))
  assert.match(await capture(() => main(['codemods'])), /array-unique/)
  await capture(() => main(['daemon', 'stop', '--home', f.home, '--json']))
})

test('source CLI returns the parser error code without continuing dispatch', async () => {
  const errors: string[] = []
  const previousError = console.error
  const previousExitCode = process.exitCode
  console.error = (...values) => errors.push(values.join(' '))
  process.exitCode = 0
  try {
    await main(['--unknown-option'])
    assert.equal(process.exitCode, 1)
    assert.match(errors.join('\n'), /Unexpected option or subcommand/)
  } finally {
    console.error = previousError
    process.exitCode = previousExitCode
  }
})

test('source CLI resolves agent and install homes from environment defaults', async t => {
  const f = fixture(t)
  writeFileSync(path.join(f.home, 'AGENTS.md'), 'Use clear names.\n')
  mkdirSync(path.join(f.base, '.vowen'))
  writeFileSync(path.join(f.base, '.vowen/AGENTS.md'), 'Use clear names.\n')
  const previousVowenHome = process.env.VOWEN_HOME
  const previousHome = process.env.HOME
  process.env.VOWEN_HOME = f.home
  process.env.HOME = f.base
  t.after(() => {
    if (previousVowenHome === undefined) {
      delete process.env.VOWEN_HOME
    } else {
      process.env.VOWEN_HOME = previousVowenHome
    }
    if (previousHome === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = previousHome
    }
  })
  const envSource = JSON.parse(
    await capture(() =>
      main(['agents', '--root', f.root, '--dry-run', '--json']),
    ),
  )
  assert.equal(envSource.source, path.join(f.home, 'AGENTS.md'))
  const installed = JSON.parse(
    await capture(() => main(['install', '--dry-run', '--json'])),
  )
  assert.equal(installed.command, path.join(f.home, 'bin/vowen'))
  const envSnapshot = JSON.parse(
    await capture(() =>
      main(['setup', '--root', f.root, '--snapshot', '--dry-run', '--json']),
    ),
  )
  assert.equal(
    envSnapshot.steps.find(step => step.phase === 'snapshot').home,
    f.home,
  )

  process.env.VOWEN_HOME = ''
  const homeSource = JSON.parse(
    await capture(() =>
      main(['agents', '--root', f.root, '--dry-run', '--json']),
    ),
  )
  assert.equal(homeSource.source, path.join(f.base, '.vowen/AGENTS.md'))
  const homeInstall = JSON.parse(
    await capture(() => main(['install', '--dry-run', '--json'])),
  )
  assert.equal(homeInstall.command, path.join(f.base, '.vowen/bin/vowen'))
  const homeSnapshot = JSON.parse(
    await capture(() =>
      main(['setup', '--root', f.root, '--snapshot', '--dry-run', '--json']),
    ),
  )
  assert.equal(
    homeSnapshot.steps.find(step => step.phase === 'snapshot').home,
    path.join(f.base, '.vowen'),
  )
})

test('wizard scrolls the menu only when the selected item leaves the viewport', () => {
  const calls: number[] = []
  const menu = {
    scrollTop: 3,
    height: 4,
    scrollTo: (top: number) => calls.push(top),
  }
  scrollMenuToIndex(menu as never, 1, [0, 1, 2, 3, 4, 5, 6])
  scrollMenuToIndex(menu as never, 7, [0, 1, 2, 3, 4, 5, 6, 7])
  scrollMenuToIndex(menu as never, 3, [0, 1, 2, 3, 4, 5, 6])
  scrollMenuToIndex(menu as never, 8, [0, 1, 2, 3, 4, 5, 6])
  assert.deepEqual(calls, [1, 4])
})

test('wizard mouse actions select the requested item', () => {
  const selected: number[] = []
  selectOnMouseDown(2, index => selected.push(index))()
  selectOnMouseDown(6, index => selected.push(index))()
  assert.deepEqual(selected, [2, 6])
})

test('source CLI reports an inspect Git status failure', async t => {
  const f = fixture(t)
  writeFileSync(path.join(f.root, '.git/index'), 'invalid local index\n')
  await assert.rejects(
    main(['inspect', '--root', f.root, '--json']),
    /fatal:.*index/u,
  )
})

test('source CLI rejects non-repositories and conflicting setup modes', async t => {
  const f = fixture(t)
  const outside = path.join(f.base, 'not-a-repository')
  mkdirSync(outside)
  await assert.rejects(
    main(['inspect', '--root', outside]),
    /Choose a Git working tree with --root/,
  )
  await assert.rejects(
    main([
      'setup',
      '--root',
      f.root,
      '--snippets',
      'utility/sha256',
      '--apply',
      '--dry-run',
    ]),
    /Choose either --apply or --dry-run/,
  )
})

test('source CLI requires explicit options when setup cannot prompt', async t => {
  const f = fixture(t)
  await assert.rejects(
    main(['setup', '--root', f.root]),
    /Agent and noninteractive setup need --snippets or --presets and --apply or --dry-run/,
  )
  await assert.rejects(
    main(['migrate-settings', '--root', f.root, '--dry-run']),
    /migrate-settings requires --source/,
  )
  assert.match(await capture(() => main(['--help'])), /Usage: vowen/)
  assert.match(
    await capture(() => main(['--completion', 'bash'])),
    /complete -F _vowen -- vowen/,
  )
})

test('source CLI previews GitHub coverage opt-in and records setup completion', async t => {
  const f = fixture(t)
  const output = await capture(() =>
    main(['setup', '--root', f.root, '--github-coverage', '--dry-run']),
  )
  assert.match(
    output,
    /Enable GitHub Code Quality and upload cumulative line coverage/,
  )
  assert.match(output, /vowen-code-coverage\.yml/)

  const calls: unknown[][] = []
  await finishSetup(
    { json: true },
    f.root,
    undefined,
    false,
    true,
    async (...args: unknown[]) => calls.push(args),
  )
  assert.deepEqual(calls, [[f.root, { enable: true }]])
  const completed = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(completed.phase, 'setup')
  assert.equal(completed.state, 'complete')

  await assert.rejects(
    finishSetup({ json: true }, f.root, undefined, false, true, async () => {
      throw new Error('setup denied')
    }),
    /setup denied/,
  )
  const paused = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(paused.phase, 'github-code-coverage')
  assert.equal(paused.state, 'paused')
})

test('source setup adds repository command guidance when a package manifest exists', async t => {
  const f = fixture(t)
  writeFileSync(
    path.join(f.root, 'package.json'),
    JSON.stringify({ name: 'coverage-fixture', private: true }),
  )
  const output = await capture(() =>
    main([
      'setup',
      '--root',
      f.root,
      '--snippets',
      'utility/sha256',
      '--apply',
    ]),
  )
  assert.match(output, /Next: pnpm install, then pnpm run check/)
  assert.ok(existsSync(path.join(f.root, '.vowen/setup-progress.json')))
})

test('source CLI validates mutually exclusive and malformed command options', async t => {
  const f = fixture(t)
  await assert.rejects(
    main([
      'setup',
      '--root',
      f.root,
      '--apply',
      '--dry-run',
      '--snippets',
      'utility/sha256',
    ]),
    /Choose either --apply or --dry-run/,
  )
  await assert.rejects(
    main(['migrate-settings', '--root', f.root]),
    /migrate-settings requires --source/,
  )
  await assert.rejects(
    main(['migrate-settings', '--root', f.root, '--source', f.root]),
    /regular file/,
  )
  await assert.rejects(
    main([
      'setup',
      '--root',
      f.root,
      '--snippets',
      'missing/snippet',
      '--dry-run',
      '--json',
    ]),
    /Unknown snippet/,
  )
})

test('source CLI reports setup subprocess errors and pauses progress for recovery', async t => {
  const f = fixture(t)
  const progress = path.join(f.root, '.vowen/setup-progress.json')
  const failingRuntime = path.join(f.base, 'failing-node')
  writeFileSync(failingRuntime, '#!/bin/sh\nexit 1\n')
  chmodSync(failingRuntime, 0o755)
  const runtime = process.execPath
  Object.defineProperty(process, 'execPath', {
    configurable: true,
    value: failingRuntime,
  })
  try {
    await assert.rejects(
      main(['jouet', '--root', f.root, '--agent', 'codex', '--dry-run']),
      /Jouet setup failed:/,
    )
    await assert.rejects(
      main([
        'setup',
        '--root',
        f.root,
        '--snippets',
        'utility/sha256',
        '--agent',
        'codex',
        '--apply',
        '--json',
      ]),
      /Jouet setup failed:/,
    )
  } finally {
    Object.defineProperty(process, 'execPath', {
      configurable: true,
      value: runtime,
    })
  }
  assert.equal(JSON.parse(readFileSync(progress, 'utf8')).state, 'paused')
})

test('source CLI renders setup plans and writes the machine command only in the fixture home', async t => {
  const f = fixture(t)
  const setupOutput = await capture(() =>
    main([
      'setup',
      '--root',
      f.root,
      '--snippets',
      'utility/sha256',
      '--dry-run',
    ]),
  )
  assert.match(setupOutput, /Vowen \/ /)
  assert.match(setupOutput, /sha256\.mts/)
  const installOutput = await capture(() =>
    main(['install', '--home', f.home, '--apply', '--json']),
  )
  assert.equal(JSON.parse(installOutput).applied, true)
  assert.ok(existsSync(path.join(f.home, 'bin/vowen')))
  const windows = installCommand({
    platform: 'win32',
    node: 'C:\\Program Files\\node.exe',
    entry: 'C:\\repo\\bin\\vowen.mjs',
  })
  assert.equal(windows.file, 'bin/vowen.cmd')
  assert.match(windows.contents, /@echo off/)
  assert.throws(() => requireSupportedNodeVersion('25.9.0'), /Node\.js 26\+/)
  assert.throws(
    () => requireSupportedNodeVersion('not-a-version'),
    /Node\.js 26\+/,
  )
})

test('visual setup launcher rejects malformed selections without entering the UI', () => {
  assert.throws(
    () => launchSetup([1 as unknown as string]),
    /Visual setup failed/,
  )
  assert.throws(
    () => launchSetup([], () => ({ error: new Error('spawn unavailable') })),
    /spawn unavailable/,
  )
  assert.equal(
    launchSetup([], () => ({ status: 0, output: ['', '', '', ''] })),
    null,
  )
})

test('plain interactive setup applies the selected group only inside its repository fixture', async t => {
  const f = fixture(t)
  const child = spawnPty(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { main } from ${JSON.stringify(new URL('../../../src/vowen/cli.mts', import.meta.url).href)}; await main(['setup', '--root', ${JSON.stringify(f.root)}])`,
    ],
    {
      cols: 100,
      rows: 35,
      name: 'xterm-256color',
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        VOWEN_PLAIN: '1',
        ...Object.fromEntries(
          [
            'AI_AGENT',
            'CURSOR_TRACE_ID',
            'CURSOR_AGENT',
            'CURSOR_EXTENSION_HOST_ROLE',
            'GEMINI_CLI',
            'CODEX_SANDBOX',
            'CODEX_CI',
            'CODEX_THREAD_ID',
            'ANTIGRAVITY_AGENT',
            'AUGMENT_AGENT',
            'OPENCODE',
            'OPENCODE_CLIENT',
            'OPENCODE_TERMINAL',
            'CLAUDE_CODE_IS_COWORK',
            'CLAUDECODE',
            'CLAUDE_CODE',
            'CLAUDE_CODE_ENTRYPOINT',
            'REPL_ID',
            'COPILOT_MODEL',
            'COPILOT_ALLOW_ALL',
          ].map(name => [name, '']),
        ),
      },
    },
  )
  let output = ''
  child.onData(chunk => {
    output += chunk
  })
  const exited = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('setup wizard timed out')),
      10_000,
    )
    child.onExit(event => {
      clearTimeout(timer)
      resolve(event.exitCode)
    })
  })
  t.after(() => child.kill())
  async function waitFor(text: string) {
    const deadline = Date.now() + 5000
    while (!output.includes(text)) {
      if (Date.now() > deadline) {
        throw new Error(`setup wizard did not print ${text}: ${output}`)
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  await waitFor('Select groups')
  child.write('1\r')
  await waitFor('Jouet agent')
  child.write('\r')
  await waitFor('Apply this setup?')
  child.write('y\r')
  assert.equal(await exited, 0)
  assert.ok(existsSync(path.join(f.root, '.vowen/config.json')))
  assert.ok(existsSync(path.join(f.root, '.vowen/setup-progress.json')))
  assert.match(output, /Setup files installed/)
})

test('visual setup reviews through keyboard navigation without applying changes', async t => {
  const f = fixture(t)
  const child = spawnPty(
    process.execPath,
    [
      '--experimental-ffi',
      '--input-type=module',
      '-e',
      `import { main } from ${JSON.stringify(new URL('../../../src/vowen/cli.mts', import.meta.url).href)}; await main(['setup', '--root', ${JSON.stringify(f.root)}])`,
    ],
    {
      cols: 100,
      rows: 24,
      name: 'xterm-256color',
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        VOWEN_PLAIN: '0',
        ...Object.fromEntries(
          [
            'AI_AGENT',
            'CURSOR_TRACE_ID',
            'CURSOR_AGENT',
            'CURSOR_EXTENSION_HOST_ROLE',
            'GEMINI_CLI',
            'CODEX_SANDBOX',
            'CODEX_CI',
            'CODEX_THREAD_ID',
            'ANTIGRAVITY_AGENT',
            'AUGMENT_AGENT',
            'OPENCODE',
            'OPENCODE_CLIENT',
            'OPENCODE_TERMINAL',
            'CLAUDE_CODE_IS_COWORK',
            'CLAUDECODE',
            'CLAUDE_CODE',
            'CLAUDE_CODE_ENTRYPOINT',
            'REPL_ID',
            'COPILOT_MODEL',
            'COPILOT_ALLOW_ALL',
          ].map(name => [name, '']),
        ),
      },
    },
  )
  let output = ''
  child.onData(chunk => {
    output += chunk
  })
  const exited = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('visual setup timed out')),
      15_000,
    )
    child.onExit(event => {
      clearTimeout(timer)
      resolve(event.exitCode)
    })
  })
  t.after(() => child.kill())
  async function waitFor(text: string) {
    const deadline = Date.now() + 7000
    while (!output.includes(text)) {
      if (Date.now() > deadline) {
        throw new Error(`visual setup did not print ${text}: ${output}`)
      }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  await waitFor('Hook startup cache')
  for (let index = 0; index < 12; index++) {
    child.write('\x1b[B')
  }
  child.write('\x1b[5~\x1b[6~\t\t\r')
  await waitFor('Apply this setup?')
  child.write('n\r')
  assert.equal(await exited, 0)
  assert.equal(existsSync(path.join(f.root, '.vowen/config.json')), false)
})

test('plain setup wizard cancels cleanly and rejects invalid group and agent choices', async t => {
  const f = fixture(t)
  const entry = new URL('../../../src/vowen/cli.mts', import.meta.url).href
  const markerNames = [
    'AI_AGENT',
    'CURSOR_TRACE_ID',
    'CURSOR_AGENT',
    'CURSOR_EXTENSION_HOST_ROLE',
    'GEMINI_CLI',
    'CODEX_SANDBOX',
    'CODEX_CI',
    'CODEX_THREAD_ID',
    'ANTIGRAVITY_AGENT',
    'AUGMENT_AGENT',
    'OPENCODE',
    'OPENCODE_CLIENT',
    'OPENCODE_TERMINAL',
    'CLAUDE_CODE_IS_COWORK',
    'CLAUDECODE',
    'CLAUDE_CODE',
    'CLAUDE_CODE_ENTRYPOINT',
    'REPL_ID',
    'COPILOT_MODEL',
    'COPILOT_ALLOW_ALL',
  ]
  async function launch() {
    const child = spawnPty(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { main } from ${JSON.stringify(entry)}; await main(['setup', '--root', ${JSON.stringify(f.root)}])`,
      ],
      {
        cols: 100,
        rows: 35,
        name: 'xterm-256color',
        env: {
          ...process.env,
          TERM: 'xterm-256color',
          VOWEN_PLAIN: '1',
          ...Object.fromEntries(markerNames.map(name => [name, ''])),
        },
      },
    )
    let output = ''
    child.onData(chunk => {
      output += chunk
    })
    const exited = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('setup wizard timed out')),
        5000,
      )
      child.onExit(event => {
        clearTimeout(timer)
        resolve(event.exitCode)
      })
    })
    return {
      child,
      output: () => output,
      exited,
      waitFor: async (text: string) => {
        const deadline = Date.now() + 3000
        while (!output.includes(text)) {
          if (Date.now() > deadline) {
            throw new Error(`setup wizard did not print ${text}: ${output}`)
          }
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      },
    }
  }

  const cancelled = await launch()
  await cancelled.waitFor('Select groups')
  cancelled.child.write('\r')
  assert.equal(await cancelled.exited, 0)
  assert.equal(existsSync(path.join(f.root, '.vowen/config.json')), false)

  const invalidGroup = await launch()
  await invalidGroup.waitFor('Select groups')
  invalidGroup.child.write('99\r')
  assert.notEqual(await invalidGroup.exited, 0)
  assert.match(invalidGroup.output(), /Choose numbers from the menu/)
  assert.equal(existsSync(path.join(f.root, '.vowen/config.json')), false)

  const invalidAgent = await launch()
  await invalidAgent.waitFor('Select groups')
  invalidAgent.child.write('1\r')
  await invalidAgent.waitFor('Jouet agent')
  invalidAgent.child.write('not-an-agent\r')
  assert.notEqual(await invalidAgent.exited, 0)
  assert.match(invalidAgent.output(), /Unknown agent/)
  assert.equal(existsSync(path.join(f.root, '.vowen/config.json')), false)
})

test('source CLI migrates legacy settings with preview, apply, and overwrite protection', async t => {
  const f = fixture(t)
  const source = path.join(f.base, 'legacy.json')
  writeFileSync(
    source,
    JSON.stringify({
      repoName: 'demo-project',
      repo: { type: 'mono' },
      build: { from: 'npm-registry', type: 'js' },
      unknownLegacySetting: true,
    }),
  )
  const preview = JSON.parse(
    await capture(() =>
      main([
        'migrate-settings',
        '--root',
        f.root,
        '--source',
        source,
        '--dry-run',
        '--json',
      ]),
    ),
  )
  assert.equal(preview.applied, false)
  assert.ok(preview.unresolved.includes('unknownLegacySetting'))
  assert.equal(existsSync(path.join(f.root, '.vowen/config.json')), false)

  const applied = JSON.parse(
    await capture(() =>
      main([
        'migrate-settings',
        '--root',
        f.root,
        '--source',
        source,
        '--apply',
        '--json',
      ]),
    ),
  )
  assert.equal(applied.applied, true)
  assert.equal(
    JSON.parse(readFileSync(path.join(f.root, '.vowen/config.json'), 'utf8'))
      .project.repository.name,
    'demo-project',
  )
  rmSync(path.join(f.root, '.vowen/config.json'))
  const schemaMatches = JSON.parse(
    await capture(() =>
      main([
        'migrate-settings',
        '--root',
        f.root,
        '--source',
        source,
        '--apply',
        '--json',
      ]),
    ),
  )
  assert.equal(schemaMatches.applied, true)
  await assert.rejects(
    main([
      'migrate-settings',
      '--root',
      f.root,
      '--source',
      source,
      '--apply',
      '--json',
    ]),
    /Refusing to overwrite/,
  )
})

test('source CLI refuses to overwrite a conflicting schema during settings migration', async t => {
  const f = fixture(t)
  const source = path.join(f.base, 'legacy.json')
  writeFileSync(source, JSON.stringify({ repoName: 'demo-project' }))
  mkdirSync(path.join(f.root, '.vowen'))
  writeFileSync(
    path.join(f.root, '.vowen/config.schema.json'),
    '{ stale schema }',
  )
  const preview = JSON.parse(
    await capture(() =>
      main([
        'migrate-settings',
        '--root',
        f.root,
        '--source',
        source,
        '--dry-run',
        '--json',
      ]),
    ),
  )
  assert.equal(preview.schemaConflict, true)
  mkdirSync(path.join(f.root, '.vowen'), { recursive: true })
  writeFileSync(path.join(f.root, '.vowen/config.json'), '{}')
  const targetPreview = JSON.parse(
    await capture(() =>
      main([
        'migrate-settings',
        '--root',
        f.root,
        '--source',
        source,
        '--dry-run',
        '--json',
      ]),
    ),
  )
  assert.equal(targetPreview.conflict, 'target already exists')
  rmSync(path.join(f.root, '.vowen/config.json'))
  await assert.rejects(
    main([
      'migrate-settings',
      '--root',
      f.root,
      '--source',
      source,
      '--apply',
      '--json',
    ]),
    /Refusing to overwrite \.vowen\/config\.schema\.json/,
  )
})

test('source CLI applies snippets and codemods only inside the selected repository', async t => {
  const f = fixture(t)
  await capture(() =>
    main([
      'setup',
      '--root',
      f.root,
      '--snippets',
      'utility/sha256',
      '--apply',
      '--json',
    ]),
  )
  assert.ok(existsSync(path.join(f.root, '.vowen/setup-progress.json')))
  assert.ok(existsSync(path.join(f.root, '.vowen/config.json')))
  const file = 'example.mjs'
  const filePath = path.join(f.root, file)
  writeFileSync(
    filePath,
    '// vowen:inline array-unique\nexport const result = []\n',
  )
  const preview = JSON.parse(
    await capture(() =>
      main([
        'codemod',
        '--root',
        f.root,
        '--file',
        file,
        'array-unique',
        '--dry-run',
        '--json',
      ]),
    ),
  )
  assert.equal(preview.applied, false)
  assert.match(readFileSync(filePath, 'utf8'), /vowen:inline array-unique/)
  await capture(() =>
    main([
      'codemod',
      '--root',
      f.root,
      '--file',
      file,
      'array-unique',
      '--apply',
      '--json',
    ]),
  )
  assert.match(readFileSync(filePath, 'utf8'), /function arrayUnique/)
})

test('source CLI builds a local snapshot after applying the hook snippet', async t => {
  const f = fixture(t)
  const output = await capture(() =>
    main([
      'setup',
      '--root',
      f.root,
      '--snippets',
      'hook/check',
      '--snapshot',
      '--home',
      f.home,
      '--apply',
      '--json',
    ]),
  )
  assert.match(output, /"phase": "snapshot"/)
  assert.match(output, /"command": \[\s*"mise"/)
  const snapshot = JSON.parse(
    await capture(() =>
      main([
        'snapshot',
        '--root',
        f.root,
        '--home',
        f.home,
        '--apply',
        '--json',
      ]),
    ),
  )
  assert.ok(snapshot.blob)
  const preview = JSON.parse(
    await capture(() =>
      main(['snapshot', '--root', f.root, '--home', f.home, '--json']),
    ),
  )
  assert.equal(preview.applied, false)
  const progress = JSON.parse(
    readFileSync(path.join(f.root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(progress.phase, 'setup')
  assert.equal(progress.state, 'complete')
})

test('daemon source server answers status, catalog, ping, and stop requests', async t => {
  const f = fixture(t)
  const child = (await import('node:child_process')).spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { serveDaemon } from ${JSON.stringify(new URL('../../../src/vowen/daemon.mts', import.meta.url).href)}; await serveDaemon(${JSON.stringify(f.home)})`,
    ],
    { stdio: 'ignore', env: { ...process.env } },
  )
  t.after(() => {
    if (!child.killed) {
      child.kill('SIGTERM')
    }
  })
  let state
  for (let attempt = 0; attempt < 100; attempt++) {
    state = await daemonStatus(f.home)
    if (state.running) {
      break
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(state.running, true)
  assert.deepEqual(await startDaemon(f.home), state)
  const catalog = await callDaemon(f.home, 'catalog_list', { status: 'active' })
  assert.ok(Array.isArray(catalog))
  await assert.rejects(callDaemon(f.home, 'not_a_tool'), /Unknown tool/)
  if (process.platform !== 'win32') {
    const digest = createHash('sha256')
      .update(path.resolve(f.home))
      .digest('hex')
      .slice(0, 24)
    const socketPath = `/tmp/vowen-${process.getuid()}-${digest}.sock`
    const request = raw =>
      new Promise((resolve, reject) => {
        const socket = net.createConnection(socketPath)
        let response = ''
        socket.once('error', reject)
        socket.once('connect', () => socket.end(raw))
        socket.on('data', chunk => {
          response += chunk
          if (response.includes('\n')) {
            socket.destroy()
            resolve(JSON.parse(response.slice(0, response.indexOf('\n'))))
          }
        })
      })
    assert.deepEqual(await request('{"operation":"ping"}\n'), {
      ok: true,
      result: { running: true },
    })
    assert.match((await request('{}\n')).error, /Invalid daemon request/)
    assert.match((await request('{bad json}\n')).error, /JSON/)
    assert.match(
      (await request(' '.repeat(1_048_577) + '\n')).error,
      /exceeds 1 MiB/,
    )
    assert.match(
      (await request('{"operation":"unknown"}\n')).error,
      /Unknown daemon operation/,
    )
    assert.match(
      (await request('{"operation":"call","name":42}\n')).error,
      /Invalid daemon operation/,
    )
  }
  assert.deepEqual(await stopDaemon(f.home), { running: false })
  await new Promise(resolve => child.once('exit', resolve))
})

test('agents export plans, preserves local text, and rejects edited owned blocks', t => {
  const f = fixture(t)
  const source = path.join(f.base, 'personal')
  mkdirSync(path.join(source, 'docs/agents.md'), { recursive: true })
  writeFileSync(path.join(source, 'AGENTS.md'), 'Use clear names.\n')
  writeFileSync(path.join(f.root, 'AGENTS.md'), 'Repository guidance')
  writeFileSync(
    path.join(source, 'docs/agents.md', 'testing.md'),
    'Test behavior.\n',
  )
  const proposal = agentsPlan(f.root, source)
  assert.ok(proposal.changes.some(change => change.file === '.vowen/AGENTS.md'))
  assert.ok(proposal.changes.some(change => change.file.endsWith('testing.md')))
  assert.ok(applyAgents(proposal).length > 0)
  assert.match(
    readFileSync(path.join(f.root, 'AGENTS.md'), 'utf8'),
    /^Repository guidance\n\n/,
  )
  const stable = agentsPlan(f.root, source)
  assert.ok(stable.changes.every(change => change.status === 'unchanged'))
  assert.deepEqual(applyAgents(stable), [])
  const owned = path.join(f.root, '.vowen/AGENTS.md')
  writeFileSync(
    owned,
    readFileSync(owned, 'utf8').replace('Use clear names.', 'Edited locally.'),
  )
  assert.throws(() => agentsPlan(f.root, source), /locally edited/)
})

test('agents source and document validation rejects unsafe and malformed inputs', t => {
  const f = fixture(t)
  assert.throws(
    () => agentsPlan(f.root, path.join(f.base, 'missing')),
    /does not exist/,
  )
  const empty = path.join(f.base, 'empty')
  mkdirSync(empty)
  writeFileSync(path.join(empty, 'AGENTS.md'), '  \n')
  assert.throws(() => agentsPlan(f.root, empty), /source is empty/)
  const linked = path.join(f.base, 'linked.md')
  symlinkSync(path.join(empty, 'AGENTS.md'), linked)
  assert.throws(
    () => agentsPlan(f.root, linked),
    /symlink or unexpected source type/,
  )

  const docsAsFile = path.join(f.base, 'docs-file')
  mkdirSync(path.join(docsAsFile, 'docs'), { recursive: true })
  writeFileSync(path.join(docsAsFile, 'AGENTS.md'), 'Personal guidance.\n')
  writeFileSync(path.join(docsAsFile, 'docs/agents.md'), 'not a directory')
  assert.throws(() => agentsPlan(f.root, docsAsFile), /Expected a directory/)

  const nested = path.join(f.base, 'nested')
  mkdirSync(path.join(nested, 'docs/agents.md/references'), { recursive: true })
  writeFileSync(path.join(nested, 'AGENTS.md'), 'Personal guidance.\n')
  writeFileSync(
    path.join(nested, 'docs/agents.md/references/detail.md'),
    'Nested guidance.\n',
  )
  assert.ok(
    agentsPlan(f.root, nested).changes.some(change =>
      change.file.endsWith('references/detail.md'),
    ),
  )
  writeFileSync(
    path.join(nested, 'docs/agents.md/references/notes.txt'),
    'unsupported',
  )
  assert.throws(
    () => agentsPlan(f.root, nested),
    /Unsupported personal agent doc/,
  )
})

test('agents apply rejects stale previews and conflicting ownership markers', t => {
  const f = fixture(t)
  const source = path.join(f.base, 'preferences.md')
  writeFileSync(source, 'Use safe defaults.\n')
  const proposal = agentsPlan(f.root, source)
  mkdirSync(path.join(f.root, '.vowen'), { recursive: true })
  writeFileSync(
    path.join(f.root, '.vowen/AGENTS.md'),
    'Changed after preview.\n',
  )
  assert.throws(() => applyAgents(proposal), /File changed since preview/)

  writeFileSync(
    path.join(f.root, 'AGENTS.md'),
    `<!-- /vowen:agent-discovery -->\n<!-- vowen:agent-discovery sha256=${'a'.repeat(64)} -->\n`,
  )
  assert.throws(() => agentsPlan(f.root, source), /conflicting Vowen markers/)
})

test('source filesystem helpers reject unsafe paths and preserve read-only modes during atomic writes', t => {
  const f = fixture(t)
  assert.equal(stat(path.join(f.root, 'missing')), null)
  assert.equal(contents(f.root, 'missing.json'), null)
  for (const relative of [
    '',
    '../outside',
    '.git/config',
    'folder\\file',
    'a//b',
  ]) {
    assert.throws(() => safePath(f.root, relative), /Unsafe path/)
  }
  mkdirSync(path.join(f.root, 'folder'))
  assert.throws(() => safePath(f.root, 'folder'), /unexpected file type/)
  writeFileSync(path.join(f.root, 'plain-file'), 'file')
  assert.throws(
    () => safePath(f.root, 'plain-file/child'),
    /unexpected file type/,
  )
  symlinkSync(path.join(f.root, 'plain-file'), path.join(f.root, 'linked-file'))
  assert.throws(
    () => safePath(f.root, 'linked-file'),
    /symlink or unexpected file type/,
  )

  const readonly = path.join(f.root, 'readonly.txt')
  writeFileSync(readonly, 'before')
  chmodSync(readonly, 0o444)
  atomicWrite(f.root, 'readonly.txt', 'after')
  assert.equal(readFileSync(readonly, 'utf8'), 'after')
  assert.equal(stat(readonly)?.mode && stat(readonly)!.mode & 0o777, 0o444)

  const failurePath = path.join(f.root, 'readonly-failure.txt')
  writeFileSync(failurePath, 'before')
  chmodSync(failurePath, 0o400)
  const originalWrite = fs.writeFileSync
  fs.writeFileSync = ((file, ...args) => {
    if (String(file).endsWith('.tmp')) {
      throw new Error('injected temporary write failure')
    }
    return originalWrite(file, ...args)
  }) as typeof fs.writeFileSync
  syncBuiltinESMExports()
  try {
    assert.throws(
      () => atomicWrite(f.root, 'readonly-failure.txt', 'after'),
      /injected temporary write failure/,
    )
    const writableFailurePath = path.join(f.root, 'writable-failure.txt')
    writeFileSync(writableFailurePath, 'before')
    assert.throws(
      () => atomicWrite(f.root, 'writable-failure.txt', 'after'),
      /injected temporary write failure/,
    )
    assert.equal(readFileSync(writableFailurePath, 'utf8'), 'before')
  } finally {
    fs.writeFileSync = originalWrite
    syncBuiltinESMExports()
  }
  assert.equal(
    stat(failurePath)?.mode && stat(failurePath)!.mode & 0o777,
    0o400,
  )
  assert.equal(readFileSync(failurePath, 'utf8'), 'before')
})

test('context discovery honors npm markers and stops at nested repositories', t => {
  const f = fixture(t)
  writeFileSync(
    path.join(f.root, 'package.json'),
    JSON.stringify({ packageManager: 'npm@11.0.0' }),
  )
  mkdirSync(path.join(f.root, 'packages', 'nested', '.git'), {
    recursive: true,
  })
  writeFileSync(path.join(f.root, 'packages', 'nested', 'package.json'), '{}')
  writeFileSync(
    path.join(f.root, 'packages', 'nested', 'package-lock.json'),
    '{}',
  )
  const discovered = discoverRepositoryContexts(f.root)
  assert.ok(
    discovered.contexts.some(
      context => context.path === '.' && context.conditions.includes('npm'),
    ),
  )
  assert.ok(
    !discovered.contexts.some(context => context.path.startsWith('packages/')),
  )
  assert.deepEqual(discovered.topology.nestedRepositories, ['packages/nested'])

  const second = path.join(f.root, 'unmarked')
  mkdirSync(second)
  writeFileSync(path.join(second, 'package.json'), '{')
  assert.throws(
    () => discoverRepositoryContexts(f.root),
    /Cannot inspect .*package\.json/,
  )
})

test('agent export rejects reversed owned markers', t => {
  const f = fixture(t)
  const source = path.join(f.base, 'preferences.md')
  writeFileSync(source, 'Use safe defaults.\n')
  writeFileSync(
    path.join(f.root, 'AGENTS.md'),
    '<!-- /vowen:agent-discovery -->\n<!-- vowen:agent-discovery sha256=bad -->\n',
  )
  assert.throws(() => agentsPlan(f.root, source), /conflicting Vowen markers/)
})

test('guide prints its noninteractive menu and leaves repository state untouched', async t => {
  const f = fixture(t)
  const output = await capture(() => startGuide(f.root))
  assert.match(output, /Vowen guide tasks:/)
  assert.match(output, /Run `vowen guide --json`/)
})

test('guide task dispatch preserves previews, confirmations, and subprocess errors', async t => {
  const f = fixture(t)
  const calls: unknown[][] = []
  const execute = (...args: unknown[]) => {
    calls.push(args)
    return { status: 0 }
  }
  assert.equal(await runTask('setup', f.root, { execute }), true)
  assert.equal(await runTask('inspect', f.root, { execute }), true)
  assert.equal(await runTask('catalog', f.root, { execute }), true)
  assert.equal(
    await runTask('snapshot', f.root, { execute, approve: async () => false }),
    false,
  )
  assert.equal(
    await runTask('snapshot', f.root, { execute, approve: async () => true }),
    true,
  )
  assert.equal(
    await runTask('install', f.root, { execute, approve: async () => true }),
    true,
  )
  assert.equal(
    await runTask('jouet', f.root, {
      execute,
      ask: async () => 'codex',
      approve: async () => true,
    }),
    true,
  )
  assert.ok(calls.some(([, args]) => args.includes('--apply')))
  await assert.rejects(runTask('unsupported', f.root), /Unknown guided task/)
  assert.throws(
    () => runCommand([], () => ({ error: new Error('spawn failed') })),
    /spawn failed/,
  )
  assert.throws(() => runCommand([], () => ({ status: 1 })), /status 1/)
  assert.throws(
    () => runCommand([], () => ({ status: null, signal: 'SIGTERM' })),
    /SIGTERM/,
  )
  assert.throws(() => runCommand([], () => ({ status: null })), /unknown/)
  assert.equal(
    currentRevision(f.root, () => ({ status: 0, stdout: 'abc123\n' })),
    'abc123',
  )
  assert.equal(
    currentRevision(f.root, () => ({ status: 1 })),
    'unknown',
  )
})

test('guide save failures stay silent to callers and report a concise error', t => {
  const f = fixture(t)
  writeFileSync(path.join(f.root, '.vowen'), 'not a directory')
  const errors: string[] = []
  const previous = console.error
  console.error = (...values) => errors.push(values.join(' '))
  try {
    saveState(f.root, 'revision', 'inspect', 'running')
  } finally {
    console.error = previous
  }
  assert.equal(errors.length, 1)
  assert.match(errors[0], /Could not save Vowen guide history/)
})

test('guide read state ignores malformed JSON directly', t => {
  const f = fixture(t)
  const statePath = path.join(f.root, '.vowen/guide-state.json')
  mkdirSync(path.dirname(statePath), { recursive: true })
  writeFileSync(statePath, '{')
  assert.equal(readState(f.root), null)
})

test('guide ignores malformed, foreign-checkout, and expired history', async t => {
  const f = fixture(t)
  const statePath = path.join(f.root, '.vowen/guide-state.json')
  mkdirSync(path.dirname(statePath), { recursive: true })
  const runWithState = async (value, expectedHistory?: string) => {
    writeFileSync(statePath, JSON.stringify(value))
    const child = spawnPty(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { startGuide } from ${JSON.stringify(new URL('../../../src/vowen/guide.mts', import.meta.url).href)}; await startGuide(${JSON.stringify(f.root)})`,
      ],
      {
        cols: 100,
        rows: 25,
        name: 'xterm-256color',
        env: { ...process.env, VOWEN_HOME: f.home },
      },
    )
    let output = ''
    child.onData(chunk => {
      output += chunk
    })
    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('guide PTY timed out: ' + output)),
        5000,
      )
      child.onExit(event => {
        clearTimeout(timer)
        resolve(event.exitCode)
      })
    })
    try {
      await new Promise(resolve => {
        const deadline = Date.now() + 3000
        const poll = () =>
          output.includes('Choose a task (Enter quits):') ||
          Date.now() > deadline
            ? resolve(undefined)
            : setTimeout(poll, 10)
        poll()
      })
      child.write('\r')
      assert.equal(await exited, 0)
      if (expectedHistory) {
        assert.match(output, new RegExp(expectedHistory))
      } else {
        assert.doesNotMatch(output, /Last task/)
      }
    } finally {
      child.kill()
    }
  }
  const state = {
    schemaVersion: 1,
    checkout: realpathSync(f.root),
    revision: 'abc',
    taskId: 'inspect',
    status: 'completed',
    updatedAt: new Date().toISOString(),
  }
  await runWithState('{ malformed')
  await runWithState({ ...state, checkout: f.home })
  await runWithState({
    ...state,
    updatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
  })
  await runWithState(
    { ...state, revision: 'earlier', status: 'running' },
    'Last task inspect was interrupted while running on an earlier checkout revision',
  )
})

test('interactive guide validates choices, records completed work, and restores history', async t => {
  const f = fixture(t)
  const guideUrl = new URL('../../../src/vowen/guide.mts', import.meta.url).href
  async function runGuide() {
    const child = spawnPty(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { startGuide } from ${JSON.stringify(guideUrl)}; await startGuide(${JSON.stringify(f.root)})`,
      ],
      {
        cols: 100,
        rows: 35,
        name: 'xterm-256color',
        env: {
          ...process.env,
          TERM: 'xterm-256color',
          VOWEN_HOME: f.home,
          VOWEN_PLAIN: '0',
        },
      },
    )
    let output = ''
    child.onData(chunk => {
      output += chunk
    })
    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('guide PTY timed out')),
        10_000,
      )
      child.onExit(event => {
        clearTimeout(timer)
        resolve(event.exitCode)
      })
    })
    async function waitFor(value, from = 0) {
      const deadline = Date.now() + 5000
      while (!output.slice(from).includes(value)) {
        if (Date.now() > deadline) {
          throw new Error(`guide did not print ${value}: ${output}`)
        }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      return output.length
    }
    return { child, output: () => output, exited, waitFor }
  }

  const first = await runGuide()
  try {
    let offset = await first.waitFor('Choose a task (Enter quits):')
    first.child.write('9\r')
    offset = await first.waitFor('Choose a number from 1 to 6.', offset)
    first.child.write('2\r')
    offset = await first.waitFor('Choose a task (Enter quits):', offset)
    first.child.write('\r')
    assert.equal(await first.exited, 0)
    const state = JSON.parse(
      readFileSync(path.join(f.root, '.vowen/guide-state.json'), 'utf8'),
    )
    assert.equal(state.taskId, 'inspect')
    assert.equal(state.status, 'completed')
  } finally {
    first.child.kill()
  }

  const second = await runGuide()
  try {
    await second.waitFor('Last task inspect was completed')
    let offset = await second.waitFor('Choose a task (Enter quits):')
    second.child.write('9\r')
    offset = await second.waitFor('Choose a number from 1 to 6.', offset)
    second.child.write('6\r')
    offset = await second.waitFor('Apply this plan?', offset)
    second.child.write('n\r')
    offset = await second.waitFor('Choose a task (Enter quits):', offset)
    second.child.write('\r')
    assert.equal(await second.exited, 0)
    const stopped = JSON.parse(
      readFileSync(path.join(f.root, '.vowen/guide-state.json'), 'utf8'),
    )
    assert.equal(stopped.taskId, 'install')
    assert.equal(stopped.status, 'stopped')
  } finally {
    second.child.kill()
  }

  const third = await runGuide()
  try {
    let offset = await third.waitFor('Choose a task (Enter quits):')
    third.child.write('4\r')
    offset = await third.waitFor(
      'Agent (claude/codex/copilot/cursor/gemini; Enter cancels):',
      offset,
    )
    third.child.write('codex\r')
    offset = await third.waitFor('Install this Jouet setup?', offset)
    third.child.write('n\r')
    offset = await third.waitFor('Choose a task (Enter quits):', offset)
    third.child.write('4\r')
    offset = await third.waitFor(
      'Agent (claude/codex/copilot/cursor/gemini; Enter cancels):',
      offset,
    )
    third.child.write('unknown\r')
    offset = await third.waitFor(
      'Choose one of: claude, codex, copilot, cursor, gemini',
      offset,
    )
    third.child.write('\r')
    assert.equal(await third.exited, 0)
    const failed = JSON.parse(
      readFileSync(path.join(f.root, '.vowen/guide-state.json'), 'utf8'),
    )
    assert.equal(failed.taskId, 'jouet')
    assert.equal(failed.status, 'failed')
  } finally {
    third.child.kill()
  }

  const fourth = await runGuide()
  try {
    let offset = await fourth.waitFor('Choose a task (Enter quits):')
    fourth.child.write('3\r')
    offset = await fourth.waitFor('Choose a task (Enter quits):', offset)
    const catalog = JSON.parse(
      readFileSync(path.join(f.root, '.vowen/guide-state.json'), 'utf8'),
    )
    assert.equal(catalog.taskId, 'catalog')
    assert.equal(catalog.status, 'completed')
    fourth.child.write('4\r')
    offset = await fourth.waitFor(
      'Agent (claude/codex/copilot/cursor/gemini; Enter cancels):',
      offset,
    )
    fourth.child.write('\r')
    offset = await fourth.waitFor('Choose a task (Enter quits):', offset)
    fourth.child.write('\r')
    assert.equal(await fourth.exited, 0)
    const cancelled = JSON.parse(
      readFileSync(path.join(f.root, '.vowen/guide-state.json'), 'utf8'),
    )
    assert.equal(cancelled.taskId, 'jouet')
    assert.equal(cancelled.status, 'stopped')
  } finally {
    fourth.child.kill()
  }

  await capture(() =>
    main(['inline', '--root', f.root, 'hook/check', '--apply']),
  )
  const snapshot = await runGuide()
  try {
    let offset = await snapshot.waitFor('Choose a task (Enter quits):')
    snapshot.child.write('5\r')
    offset = await snapshot.waitFor('Apply this plan?', offset)
    snapshot.child.write('n\r')
    offset = await snapshot.waitFor('Choose a task (Enter quits):', offset)
    snapshot.child.write('\r')
    assert.equal(await snapshot.exited, 0)
    const stopped = JSON.parse(
      readFileSync(path.join(f.root, '.vowen/guide-state.json'), 'utf8'),
    )
    assert.equal(stopped.taskId, 'snapshot')
    assert.equal(stopped.status, 'stopped')
  } finally {
    snapshot.child.kill()
  }

  rmSync(path.join(f.root, '.git'), { recursive: true, force: true })
  const fifth = await runGuide()
  try {
    let offset = await fifth.waitFor('Choose a task (Enter quits):')
    fifth.child.write('2\r')
    offset = await fifth.waitFor('Choose a task (Enter quits):', offset)
    assert.match(fifth.output(), /Vowen: Choose a Git working tree with --root/)
    assert.match(fifth.output(), /Task failed: command exited with status 1/)
    fifth.child.write('\r')
    assert.equal(await fifth.exited, 0)
    const failed = JSON.parse(
      readFileSync(path.join(f.root, '.vowen/guide-state.json'), 'utf8'),
    )
    assert.equal(failed.taskId, 'inspect')
    assert.equal(failed.status, 'failed')
  } finally {
    fifth.child.kill()
  }
})
