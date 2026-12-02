import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { DISTRIBUTION } from './catalog.mts'
import { atomicWrite, contents, json } from './files.mts'

const ENTRY = path.join(DISTRIBUTION, 'bin/vowen.mts')
const TASKS = [
  {
    id: 'setup',
    name: 'Set up this repository',
    description: 'Choose snippets, review the preview, and apply them.',
    next: 'Run inspect to review the selected tools.',
  },
  {
    id: 'inspect',
    name: 'Inspect this repository',
    description: 'Review selected snippets and local changes.',
    next: 'Choose setup to add or update tools.',
  },
  {
    id: 'catalog',
    name: 'Browse the snippet catalog',
    description: 'List available actions, hooks, settings, and utilities.',
    next: 'Choose setup to select snippets for this repository.',
  },
  {
    id: 'jouet',
    name: 'Set up Jouet agent hooks',
    description: 'Preview a pinned, verified Jouet release for one harness.',
    next: 'Run inspect to review the installed repository tools.',
  },
  {
    id: 'snapshot',
    name: 'Build a local V8 hook launcher',
    description: 'Create a machine-local launcher for the generated hook.',
    next: 'Use the printed launcher path with your hook command.',
  },
  {
    id: 'install',
    name: 'Install the Vowen command for this machine',
    description: 'Preview the user-local wrapper and confirm before writing.',
    next: 'Add ~/.vowen/bin to PATH and keep this source checkout available.',
  },
]
const AGENTS = ['claude', 'codex', 'copilot', 'cursor', 'gemini']
const TASK_IDS = new Set(TASKS.map(task => task.id))

export function guideTasks() {
  return TASKS.map(({ id, name, description, next }) => ({
    id,
    name,
    description,
    next,
  }))
}

export async function startGuide(root) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log('Vowen guide tasks:')
    for (const [index, task] of TASKS.entries()) {
      console.log(`  ${index + 1}. ${task.name} — ${task.description}`)
    }
    console.log('Run `vowen guide --json` for machine-readable task details.')
    return
  }

  const revision = currentRevision(root)
  const previous = readState(root)
  console.log(`Vowen / Guided tasks\n${root}`)
  if (previous) {
    const state =
      previous.status === 'running'
        ? 'was interrupted while running'
        : `was ${previous.status}`
    const oldRevision =
      previous.revision === revision ? '' : ' on an earlier checkout revision'
    console.log(
      `Last task ${previous.taskId} ${state}${oldRevision}. Its effects were not replayed.`,
    )
  }

  while (true) {
    console.log('')
    for (const [index, task] of TASKS.entries()) {
      console.log(`  ${index + 1}. ${task.name} — ${task.description}`)
    }
    const answer = (await question('Choose a task (Enter quits): ')).trim()
    if (!answer) {
      return
    }
    const index = Number(answer) - 1
    if (!Number.isInteger(index) || index < 0 || index >= TASKS.length) {
      console.log(`Choose a number from 1 to ${TASKS.length}.`)
      continue
    }
    const task = TASKS[index]
    saveState(root, revision, task.id, 'running')
    try {
      const completed = await runTask(task.id, root)
      if (completed) {
        saveState(root, revision, task.id, 'completed')
        console.log(`Done. ${task.next}`)
      } else {
        saveState(root, revision, task.id, 'stopped')
        console.log('No changes were applied.')
      }
    } catch (error) {
      saveState(root, revision, task.id, 'failed')
      console.log(`Task failed: ${error.message}`)
    }
  }
}

async function runJouetTask(root, execute, ask, approve) {
  const agent = (
    await ask(`Agent (${AGENTS.join('/')}; Enter cancels): `)
  ).trim()
  if (!agent) {
    return false
  }
  if (!AGENTS.includes(agent)) {
    throw new Error(`Choose one of: ${AGENTS.join(', ')}`)
  }
  const args = ['jouet', '--root', root, '--agent', agent]
  runCommand(args, execute)
  if (!(await approve('Install this Jouet setup? [y/N] '))) {
    return false
  }
  return runCommand([...args, '--apply'], execute)
}

async function runPlanTask(task, root, execute, approve) {
  const args = task === 'snapshot' ? ['snapshot', '--root', root] : ['install']
  runCommand(args, execute)
  if (!(await approve('Apply this plan? [y/N] '))) {
    return false
  }
  return runCommand([...args, '--apply'], execute)
}

export async function runTask(
  task,
  root,
  { execute = spawnSync, ask = question, approve = confirm } = {},
) {
  const directTasks = {
    setup: ['setup', '--root', root],
    inspect: ['inspect', '--root', root],
    catalog: ['catalog'],
  }
  if (Object.hasOwn(directTasks, task)) {
    return runCommand(directTasks[task], execute)
  }
  if (task === 'jouet') {
    return runJouetTask(root, execute, ask, approve)
  }
  if (task === 'snapshot' || task === 'install') {
    return runPlanTask(task, root, execute, approve)
  }
  throw new Error(`Unknown guided task: ${task}`)
}

async function question(message) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    return await prompt.question(message)
  } finally {
    prompt.close()
  }
}

async function confirm(message) {
  return /^y(es)?$/i.test((await question(message)).trim())
}

export function runCommand(args, execute = spawnSync) {
  const result = execute(process.execPath, [ENTRY, ...args], {
    stdio: 'inherit',
  })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    if (result.signal) {
      throw new Error(`command stopped by ${result.signal}`)
    }
    throw new Error(`command exited with status ${result.status ?? 'unknown'}`)
  }
  return true
}

export function currentRevision(root, execute = spawnSync) {
  const result = execute('git', ['-C', root, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : 'unknown'
}

export function readState(root) {
  try {
    const text = contents(root, '.vowen/guide-state.json')
    if (!text) {
      return null
    }
    const state = JSON.parse(text)
    if (
      state.schemaVersion !== 1 ||
      state.checkout !== realpathSync(root) ||
      typeof state.revision !== 'string' ||
      !TASK_IDS.has(state.taskId) ||
      !['running', 'completed', 'failed', 'stopped'].includes(state.status)
    ) {
      return null
    }
    const updated = Date.parse(state.updatedAt)
    const now = Date.now()
    if (
      !Number.isFinite(updated) ||
      updated > now + 5 * 60 * 1000 ||
      now - updated > 30 * 24 * 60 * 60 * 1000
    ) {
      return null
    }
    return state
  } catch {
    return null
  }
}

export function saveState(root, revision, taskId, status) {
  try {
    atomicWrite(
      root,
      '.vowen/guide-state.json',
      json({
        schemaVersion: 1,
        checkout: realpathSync(root),
        revision,
        taskId,
        status,
        updatedAt: new Date().toISOString(),
      }),
    )
  } catch (error) {
    console.error(`Could not save Vowen guide history: ${error.message}`)
  }
}
