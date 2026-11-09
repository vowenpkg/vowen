#!/usr/bin/env node
import { getScriptArgs, scriptStdio } from '../process/script-output.mts'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn as spawnChild } from 'node:child_process'

import { getScriptLogger } from '../process/script-output.mts'
import { errorMessage } from '@fleet/lib-stable/errors/message'

import {
  AI_CLIENT_NAMES,
  AI_CLIENT_SHIM_MARKER,
  aiClientRoot,
  aiClientShim,
  planAiClient,
  resolveManagedAiClient,
} from './ai-client-tools.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import type { AiClientName, AiClientPlan } from './ai-client-tools.mts'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'

export { resolveManagedAiClient } from './ai-client-tools.mts'

const logger = getScriptLogger()
const INSTALLER = fileURLToPath(
  new URL('./lib/install-tool.mjs', import.meta.url),
)
const PLATFORM_HELPER = fileURLToPath(
  new URL('./lib/platform.mjs', import.meta.url),
)

export interface AiClientInstallerDeps {
  readonly run: (command: string, args: readonly string[]) => Promise<void>
}

async function runClientCommand(
  command: string,
  args: readonly string[],
): Promise<void> {
  const child = spawnChild(command, [...args], {
    stdio: scriptStdio('inherit'),
  })
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (exitCode, signal) => {
      if (exitCode !== 0) {
        reject(
          Object.assign(new Error(`Command failed: ${command}`), {
            code: exitCode,
            signal,
          }),
        )
        return
      }
      resolve(exitCode)
    })
  })
  if (code !== 0) {
    throw new Error(`AI client installation failed: ${command} exited ${code}.`)
  }
}

export function aiClientInstalled(plan: AiClientPlan): boolean {
  const receipt = path.join(plan.destination, 'receipt.json')
  if (
    !existsSync(receipt) ||
    !existsSync(path.join(plan.destination, plan.binary))
  ) {
    return false
  }
  try {
    const stored = JSON.parse(readFileSync(receipt, 'utf8')) as Record<
      string,
      unknown
    >
    return stored['url'] === plan.url && stored['integrity'] === plan.integrity
  } catch {
    return false
  }
}

async function installAiClientLocked(
  plan: AiClientPlan,
  deps: AiClientInstallerDeps = { run: runClientCommand },
): Promise<void> {
  if (
    existsSync(plan.shim) &&
    !readFileSync(plan.shim, 'utf8').includes(AI_CLIENT_SHIM_MARKER)
  ) {
    throw new Error(
      `${plan.name}: ${plan.shim} is not a keel-owned launcher. Move it before installing.`,
    )
  }
  if (!aiClientInstalled(plan)) {
    if (existsSync(plan.destination)) {
      throw new Error(
        `${plan.name}: existing rack directory does not match the approved pin. Inspect ${plan.destination} before retrying.`,
      )
    }
    const parent = path.dirname(plan.destination)
    mkdirSync(parent, { recursive: true })
    const stage = mkdtempSync(path.join(parent, '.install-'))
    try {
      await deps.run(process.execPath, [
        INSTALLER,
        plan.url,
        plan.integrity,
        stage,
        plan.binary,
      ])
      const executable = path.join(stage, plan.binary)
      if (!existsSync(executable)) {
        throw new Error(
          `${plan.name}: verified archive lacks ${plan.binary}. Correct the catalog binary path.`,
        )
      }
      chmodSync(executable, 0o755)
      writeFileSync(
        path.join(stage, 'receipt.json'),
        JSON.stringify({
          url: plan.url,
          integrity: plan.integrity,
          version: plan.version,
        }) + '\n',
      )
      renameSync(stage, plan.destination)
    } finally {
      if (existsSync(stage)) {
        safeDeleteSync(stage)
      }
    }
  }
  mkdirSync(path.dirname(plan.shim), { recursive: true })
  const next = `${plan.shim}.${process.pid}.tmp`
  writeFileSync(
    next,
    aiClientShim(plan.name, path.join(plan.destination, plan.binary), {
      windows: plan.shim.endsWith('.cmd'),
    }),
    { mode: 0o755 },
  )
  renameSync(next, plan.shim)
}

export async function installAiClient(
  plan: AiClientPlan,
  deps: AiClientInstallerDeps = { run: runClientCommand },
): Promise<void> {
  const lock = path.join(path.dirname(plan.shim), `.${plan.name}.install-lock`)
  mkdirSync(path.dirname(lock), { recursive: true })
  try {
    mkdirSync(lock)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error
    }
    throw new Error(
      `${plan.name}: another installation owns ${lock}. Wait for it to finish; inspect a stale lock before removing it.`,
    )
  }
  try {
    await installAiClientLocked(plan, deps)
  } finally {
    safeDeleteSync(lock)
  }
}

async function clientPlatform(): Promise<string> {
  const child = spawnChild(process.execPath, [PLATFORM_HELPER], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', chunk => {
    stdout += chunk
  })
  child.stderr?.on('data', chunk => {
    stderr += chunk
  })
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (exitCode, signal) => {
      if (exitCode !== 0) {
        reject(
          Object.assign(new Error(`Command failed: ${process.execPath}`), {
            code: exitCode,
            signal,
            stdout,
            stderr,
          }),
        )
        return
      }
      resolve(exitCode)
    })
  })
  if (code !== 0) {
    throw new Error('Cannot identify the host platform for AI clients.')
  }
  return stdout.trim()
}

export async function reconcileManagedAiClients(): Promise<number> {
  const selected = AI_CLIENT_NAMES.filter(
    name => resolveManagedAiClient(name) !== undefined,
  )
  if (selected.length === 0) {
    return 0
  }
  return await runAiClients('install', selected)
}

async function runAiClients(
  mode: string,
  names: readonly AiClientName[],
): Promise<number> {
  const platform = await clientPlatform()
  let failed = false
  for (const name of names) {
    try {
      const plan = planAiClient(name, platform)
      if (mode === 'install') {
        await installAiClient(plan)
      }
      const ready =
        aiClientInstalled(plan) && resolveManagedAiClient(name) !== undefined
      logger.log(
        `${name}@${plan.version}: ${ready ? 'ready' : 'not installed'} (${platform})`,
      )
      if (!ready) {
        failed = true
      }
    } catch (error) {
      logger.error(errorMessage(error))
      failed = true
    }
  }
  logger.log(`Managed client PATH: ${path.join(aiClientRoot(), 'bin')}`)
  return failed ? 1 : 0
}

export async function main(
  options?: { argv?: readonly string[] | undefined } | undefined,
): Promise<number> {
  const { argv = getScriptArgs() } = {
    __proto__: null,
    ...options,
  } as NonNullable<typeof options>
  const [mode = 'check', ...requested] = argv
  if (
    !['check', 'install'].includes(mode) ||
    requested.some(name => !AI_CLIENT_NAMES.includes(name as AiClientName))
  ) {
    logger.error(
      'Usage: setup:ai-clients [check|install] [codex|claude|opencode ...]. Approved pins advance through pnpm run update.',
    )
    return 2
  }
  return await runAiClients(
    mode,
    requested.length ? (requested as AiClientName[]) : AI_CLIENT_NAMES,
  )
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks or installs integrity-verified native AI clients from the keel tool catalog',
  help: 'Usage: pnpm run setup:ai-clients [check|install] [codex|claude|opencode ...]\n\nInstall opts into a managed rack. pnpm run update updates those opted-in clients after advancing approved pins. Existing PATH installations remain untouched.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
