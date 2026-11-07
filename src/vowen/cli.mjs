import constructs from '../../vendor/optique/dist/constructs.cjs'
import primitives from '../../vendor/optique/dist/primitives.cjs'
import modifiers from '../../vendor/optique/dist/modifiers.cjs'
import values from '../../vendor/optique/dist/valueparser.cjs'
import facade from '../../vendor/optique/dist/facade.cjs'
import messages from '../../vendor/optique/dist/message.cjs'
import { detectAgent } from '../../catalog/utilities/detect-agent.mjs'
import { createInterface } from 'node:readline/promises'
import { mkdirSync, chmodSync, realpathSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { catalog, SOURCE } from './catalog.mjs'
import { plan, apply, summary } from './plan.mjs'
import { snapshotPlan, buildSnapshot } from './snapshot.mjs'
import { codemodPlan, applyCodemod, codemods } from './codemod.mjs'
import { atomicWrite, json } from './files.mjs'
import { startGuide, guideTasks } from './guide.mjs'
const { object, or } = constructs
const { command, constant, option, argument, flag } = primitives
const { optional, multiple, withDefault } = modifiers
const { string, choice } = values
const { message } = messages
const DONE = Symbol('done')
const agents = ['claude', 'codex', 'copilot', 'cursor', 'gemini']
const common = () => ({
  root: withDefault(option('--root', string()), process.cwd()),
  json: withDefault(flag('--json'), false),
})
const writing = () => ({
  apply: withDefault(flag('--apply'), false),
  dryRun: withDefault(flag('--dry-run'), false),
})
export function parser() {
  return or(
    command(
      'codemods',
      object({
        task: constant('codemods'),
        json: withDefault(flag('--json'), false),
      }),
      {
        description: message`List function snippets for copy-and-paste insertion.`,
      },
    ),
    command(
      'codemod',
      object({
        task: constant('codemod'),
        ...common(),
        ...writing(),
        name: argument(string()),
        file: option('--file', string()),
      }),
      { description: message`Paste a function at a vowen:inline marker.` },
    ),
    command(
      'catalog',
      object({
        task: constant('catalog'),
        status: withDefault(
          option('--status', choice(['active', 'archived', 'all'])),
          'active',
        ),
        json: withDefault(flag('--json'), false),
      }),
      { description: message`List available snippets.` },
    ),
    command('inspect', object({ task: constant('inspect'), ...common() }), {
      description: message`Inspect a repository without changing it.`,
    }),
    command('guide', object({ task: constant('guide'), ...common() }), {
      description: message`Open the guided Vowen task menu.`,
    }),
    command(
      'inline',
      object({
        task: constant('inline'),
        ...common(),
        ...writing(),
        ids: multiple(argument(string())),
      }),
      {
        description: message`Generate selected snippets and their dependencies.`,
      },
    ),
    command('plan', object({ task: constant('plan'), ...common() }), {
      description: message`Preview updates to selected snippets.`,
    }),
    command(
      'setup',
      object({
        task: constant('setup'),
        ...common(),
        ...writing(),
        snippets: optional(option('--snippets', string())),
        agent: optional(option('--agent', choice(agents))),
        snapshot: withDefault(flag('--snapshot'), false),
        home: optional(option('--home', string())),
      }),
      { description: message`Choose repository tools in the setup wizard.` },
    ),
    command(
      'snapshot',
      object({
        task: constant('snapshot'),
        ...common(),
        ...writing(),
        home: optional(option('--home', string())),
      }),
      {
        description: message`Build this machine's V8 hook snapshot and launcher.`,
      },
    ),
    command(
      'jouet',
      object({
        task: constant('jouet'),
        ...common(),
        ...writing(),
        agent: option('--agent', choice(agents)),
      }),
      { description: message`Install verified Jouet hooks for an agent.` },
    ),
    command(
      'install',
      object({
        task: constant('install'),
        ...writing(),
        home: optional(option('--home', string())),
        json: withDefault(flag('--json'), false),
      }),
      { description: message`Create a user-local Vowen command.` },
    ),
  )
}
function print(value, asJson) {
  console.log(
    asJson
      ? json(value).trimEnd()
      : typeof value === 'string'
        ? value
        : json(value).trimEnd(),
  )
}
function showPlan(proposal, asJson) {
  if (asJson) {
    return print(summary(proposal), true)
  }
  console.log(`Vowen / ${proposal.root}`)
  for (const change of proposal.changes) {
    console.log(`  ${change.status.padEnd(10)} ${change.file}`)
  }
}
function gitRoot(root) {
  const result = spawnSync(
    'git',
    ['-C', root, 'rev-parse', '--show-toplevel'],
    { encoding: 'utf8' },
  )
  if (result.error || result.status !== 0) {
    throw new Error('Choose a Git working tree with --root')
  }
  return realpathSync(result.stdout.trim())
}
function jouet(root, agent, dryRun, asJson) {
  const args = [
    path.join(SOURCE, 'scripts/setup/jouet.mjs'),
    '--root',
    root,
    '--agent',
    agent,
  ]
  if (dryRun) {
    args.push('--dry-run')
  }
  if (asJson) {
    args.push('--json')
  }
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' })
  if (result.error || result.status !== 0) {
    throw new Error(
      `Jouet setup failed: ${result.error?.message || result.signal || result.status}`,
    )
  }
}
async function wizard(root) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    console.log(
      `Vowen / Setup wizard\n${root}\nChoose only the tools this repository needs.`,
    )
    const groups = [
      [
        'Utilities',
        [
          'utility/sha256',
          'utility/read-json',
          'utility/run',
          'utility/arrays/unique',
        ],
      ],
      ['GitHub Actions', ['action/check', 'action/debug']],
      ['Editor settings', ['settings/editorconfig']],
      ['Rust settings', ['settings/rustfmt', 'settings/clippy']],
      ['C++ settings', ['settings/clang-format', 'settings/clang-tidy']],
      ['Go settings', ['settings/golangci']],
      ['Hook dispatcher', ['hook/check']],
    ]
    const current = new Set(plan(root).snippets)
    groups.forEach(([name, ids], index) =>
      console.log(
        `${index + 1}. ${name} — ${ids.every(id => current.has(id)) ? 'Ready' : 'Setup needed'}`,
      ),
    )
    console.log(
      'Individual utilities are available through vowen catalog and vowen inline.',
    )
    const answer = await prompt.question(
      'Select groups (comma-separated numbers; Enter cancels): ',
    )
    if (!answer.trim()) {
      return null
    }
    const indexes = answer.split(',').map(s => Number(s.trim()) - 1)
    if (
      indexes.some(n => !Number.isInteger(n) || n < 0 || n >= groups.length)
    ) {
      throw new Error('Choose numbers from the menu')
    }
    const ids = indexes.flatMap(n => groups[n][1])
    const agentAnswer = (
      await prompt.question(`Jouet agent (${agents.join('/')}; Enter skips): `)
    ).trim()
    if (agentAnswer && !agents.includes(agentAnswer)) {
      throw new Error('Unknown agent')
    }
    const snapshot =
      ids.includes('hook/check') &&
      /^y(es)?$/i.test(
        (
          await prompt.question(
            'Build a local V8 snapshot and launcher? [y/N] ',
          )
        ).trim(),
      )
    return { ids, agent: agentAnswer || undefined, snapshot, prompt }
  } finally {
    prompt.close()
  }
}
export function requireSupportedNodeVersion(version = process.versions.node) {
  const major = Number(version.split('.')[0])
  if (!Number.isInteger(major) || major < 26) {
    throw new Error('Vowen requires Node.js 26+')
  }
}

export async function main(args = process.argv.slice(2)) {
  requireSupportedNodeVersion()
  const options = facade.runParserSync(parser(), 'vowen', defaultArgs(args), {
    help: { option: { names: ['-h', '--help'] }, onShow: () => DONE },
    completion: { option: true, onShow: () => DONE },
    onError: code => {
      process.exitCode = code
      return DONE
    },
    brief: message`Repository tools, inlined from a local catalog.`,
  })
  if (options === DONE) {
    return
  }
  if (options.apply && options.dryRun) {
    throw new Error('Choose either --apply or --dry-run')
  }
  if (options.task === 'codemods') {
    return listCodemods(options)
  }
  if (options.task === 'catalog') {
    return listCatalog(options)
  }
  if (options.task === 'install') {
    return install(options)
  }
  const root = gitRoot(options.root)
  if (options.task === 'guide') {
    return guide(options, root)
  }
  if (options.task === 'codemod') {
    const proposal = codemodPlan(root, options.name, options.file)
    if (options.apply) {
      applyCodemod(root, proposal)
    }
    return print({ ...proposal, applied: Boolean(options.apply) }, options.json)
  }
  if (options.task === 'inspect') {
    const dirty = spawnSync('git', ['-C', root, 'status', '--short'], {
      encoding: 'utf8',
    })
    if (dirty.status !== 0) {
      throw new Error(dirty.stderr)
    }
    return print(
      {
        root,
        agentContext: detectAgent(),
        dirty: dirty.stdout.trimEnd(),
        ...summary(plan(root)),
      },
      options.json,
    )
  }
  if (options.task === 'snapshot') {
    return showSnapshot(options, root)
  }
  if (options.task === 'jouet') {
    return jouet(root, options.agent, !options.apply, options.json)
  }
  return await setup(options, root)
}
function guide(options, root) {
  if (options.json) {
    return print(guideTasks(), true)
  }
  return startGuide(root)
}
async function prepareSetup(options, root) {
  let ids =
    options.ids ||
    (options.snippets ? options.snippets.split(',').filter(Boolean) : [])
  let agent = options.agent
  let snapshot = options.snapshot
  const interactive = isInteractive(options)
  if (interactive) {
    if (
      detectAgent().isAgent ||
      !process.stdin.isTTY ||
      !process.stdout.isTTY
    ) {
      throw new Error(
        'Agent and noninteractive setup need --snippets and --apply or --dry-run',
      )
    }
    const selected = await wizard(root)
    if (!selected) {
      return
    }
    ;({ ids, agent, snapshot } = selected)
  }
  if (snapshot && !ids.includes('hook/check')) {
    ids.push('hook/check')
  }
  return { ids, agent, snapshot, interactive }
}
async function setup(options, root) {
  const selection = await prepareSetup(options, root)
  if (!selection) {
    return
  }
  const { ids, agent, snapshot, interactive } = selection
  let doApply = options.apply
  const proposal = plan(root, ids)
  proposal.steps = [
    { phase: 'snippets', network: false },
    ...(agent ? [{ phase: 'jouet', agent, network: true }] : []),
    ...(snapshot
      ? [
          {
            phase: 'snapshot',
            home: path.resolve(
              options.home ||
                process.env.VOWEN_HOME ||
                path.join(os.homedir(), '.vowen'),
            ),
            network: false,
          },
        ]
      : []),
  ]
  showPlan(proposal, options.json)
  showSetupSteps(options, agent, snapshot)
  if (interactive) {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stdout,
    })
    try {
      doApply = /^y(es)?$/i.test(
        (await prompt.question('Apply this setup? [y/N] ')).trim(),
      )
    } finally {
      prompt.close()
    }
  }
  if (!doApply) {
    if (!options.json) {
      console.log('Preview only. Add --apply to write these files.')
    }
    return
  }
  apply(proposal)
  if (options.task === 'setup') {
    finishSetup(options, root, agent, snapshot)
  }
}

// Platform selection is lexical: callers can prepare a Windows command on POSIX.
export function installCommand({
  platform = process.platform,
  node = process.execPath,
  entry,
}) {
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
  return platform === 'win32'
    ? {
        file: 'bin/vowen.cmd',
        contents: `@echo off\r\n"${node}" "${entry}" %*\r\n`,
      }
    : {
        file: 'bin/vowen',
        contents: `#!/bin/sh\nexec ${quote(node)} ${quote(entry)} "$@"\n`,
      }
}

function install(options) {
  const home = path.resolve(
    options.home || process.env.VOWEN_HOME || path.join(os.homedir(), '.vowen'),
  )
  const entry = path.join(SOURCE, 'bin/vowen.mjs')
  const wrapper = installCommand({ entry })
  const { file } = wrapper
  if (options.apply) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    atomicWrite(home, file, wrapper.contents, 0o755)
    chmodSync(path.join(home, file), 0o755)
  }
  return print(
    {
      applied: options.apply,
      command: path.join(home, file),
      source: entry,
      next: `Add ${path.join(home, 'bin')} to PATH. Keep this source checkout available.`,
    },
    options.json,
  )
}

function listCatalog(options) {
  const entries = catalog({
    status: options.status === 'all' ? undefined : options.status,
  }).map(({ id, description, dependencies, status, readiness }) => ({
    id,
    description,
    status,
    readiness,
    dependencies: dependencies || [],
  }))
  return print(
    options.json
      ? entries
      : entries
          .map(e => `${e.id.padEnd(35)} [${e.status}] ${e.description}`)
          .join('\n'),
    options.json,
  )
}

function finishSetup(options, root, agent, snapshot) {
  const progress = (phase, state) =>
    atomicWrite(
      root,
      '.vowen/setup-progress.json',
      json({
        schemaVersion: 1,
        phase,
        state,
        updated: new Date().toISOString(),
      }),
    )
  let phase = 'snippets'
  try {
    progress(phase, 'complete')
    if (agent) {
      phase = 'jouet'
      progress(phase, 'running')
      jouet(root, agent, false, options.json)
    }
    if (snapshot) {
      phase = 'snapshot'
      progress(phase, 'running')
      print(buildSnapshot(root, options.home), options.json)
    }
    progress('setup', 'complete')
  } catch (error) {
    progress(phase, 'paused')
    throw error
  }
}

function isInteractive(options) {
  return (
    options.task === 'setup' &&
    !options.apply &&
    !options.dryRun &&
    !options.json &&
    !options.snippets &&
    !options.agent &&
    !options.snapshot
  )
}

function listCodemods(options) {
  return print(options.json ? codemods() : codemods().join('\n'), options.json)
}

function showSnapshot(options, root) {
  const preview = snapshotPlan(root, options.home)
  return print(
    options.apply
      ? buildSnapshot(root, options.home)
      : { ...preview, source: undefined, applied: false },
    options.json,
  )
}

function defaultArgs(args) {
  return args.length
    ? args
    : process.stdin.isTTY && process.stdout.isTTY && !detectAgent().isAgent
      ? ['guide']
      : ['--help']
}

function showSetupSteps(options, agent, snapshot) {
  if (agent && !options.json) {
    console.log(
      `  Install verified Jouet hooks for ${agent} (requires network).`,
    )
  }
  if (snapshot && !options.json) {
    console.log(
      `  Build machine-local hooks under ${options.home || process.env.VOWEN_HOME || '~/.vowen'}.`,
    )
  }
}
