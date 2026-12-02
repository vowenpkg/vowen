#!/usr/bin/env node
/*
 * @file `setup:offload-providers` — provision the offload ladder's providers
 *   on a fresh machine. The model-fallback hook walks fireworks → synthetic →
 *   aiah → the Anthropic floor, and each rung is skipped when it is not set
 *   up, so a bare machine slides to the floor. This script is what turns a
 *   bare machine into a laddered one. THREE KINDS OF WORK, THREE HANDLINGS.
 *   What installs without a person (the pinned native OpenCode binary and
 *   the aiah npm CLI) it installs. What needs a BROWSER (Fireworks login) or a
 *   dashboard paste (the Synthetic and TypeSafe keys) it does not fake: those print as
 *   exact commands in a numbered queue at the end, one line per thing only a
 *   human can clear. What only needs checking (a credential's existence in
 *   the keychain, the aiah server answering) it checks read-only - no
 *   keychain prompt, no server started, no secret ever printed. `--check`
 *   reports without installing. Usage: `pnpm run` setup:offload-providers
 *   [--check].
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { spawn as spawnChild } from 'node:child_process'
import process from 'node:process'

import { getScriptLogger } from '../process/script-output.mts'
import { isWin32 } from '../constants/platform.mts'
import { getEnvValue } from '../paths/runtime.mts'
import { whichSync } from './security/lib/executable.mts'

import { CLAUDE_HOME } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import {
  aiahServerAnswers,
  aiahServerUrl,
  resolveAiahBin,
} from '../ai/aiah.mts'
import { runMain } from '../process/main/run.mts'

import {
  main as installAiClients,
  resolveManagedAiClient,
} from './ai-clients/index.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const AIAH_VERSION = '0.2.2'
export const AIAH_REPOSITORY = 'aiahpkg/aiah'
export const AIAH_TAG = `v${AIAH_VERSION}`
export const AIAH_RELEASE_URL = `https://github.com/${AIAH_REPOSITORY}/releases/tag/${AIAH_TAG}`

export const AIAH_PACKAGES: Readonly<Record<'browser' | 'core' | 'node', string>> =
  Object.freeze({
    __proto__: null,
    browser: `@aiah/browser@${AIAH_VERSION}`,
    core: `@aiah/core@${AIAH_VERSION}`,
    node: `@aiah/node@${AIAH_VERSION}`,
  }) as unknown as Readonly<Record<'browser' | 'core' | 'node', string>>

/**
 * The on-device provider package. Native AI clients use external-tools.json.
 */
export const CLI_PINS: Readonly<Record<string, string>> = {
  aiah: AIAH_PACKAGES.node,
}

export interface ProviderReadiness {
  readonly detail: string
  readonly name: string
  readonly ready: boolean
}

export interface MachineState {
  readonly codexServerUp: boolean
  readonly fireworksKey: boolean
  readonly aiahBin: boolean
  readonly aiahServerUp: boolean
  readonly opencodeBin: boolean
  readonly syntheticKey: boolean
  readonly typesafeKey: boolean
}

/**
 * The interactive queue for one machine state: the exact commands, in
 * clearing order, for the steps no script can do - a browser auth, a
 * dashboard paste, a server the operator chooses to run. Empty when every
 * rung is already set up.
 */
export function interactiveQueue(state: MachineState): string[] {
  const out: string[] = []
  if (!state.fireworksKey) {
    out.push(
      'fireworks: pnpm run ai-balancer:auth fireworks-ai  (creates and saves a vowen API key)',
    )
  }
  if (!state.syntheticKey) {
    out.push(
      'synthetic: copy the API key from https://synthetic.new/billing, then run pnpm run ai-balancer:auth synthetic',
    )
  }
  if (!state.typesafeKey) {
    out.push(
      'typesafe: pnpm run ai-balancer:auth typesafe  (stores the key in the OS credential store)',
    )
  }
  if (!state.opencodeBin) {
    out.push('opencode: pnpm run setup:ai-clients install opencode')
  }
  if (!state.aiahBin) {
    out.push(`aiah: pnpm add -g ${CLI_PINS['aiah']}`)
  }
  if (state.aiahBin && !state.aiahServerUp) {
    out.push(
      'aiah backend: start llama-server on 127.0.0.1:8080 with a model loaded (aiah answers 69 - clean skip - until one answers)',
    )
  }
  return out
}

/**
 * The readiness table for one machine state, in ladder order.
 */
export function readinessTable(state: MachineState): ProviderReadiness[] {
  return [
    {
      detail: state.fireworksKey
        ? 'fireworks-api-key slot present'
        : 'no fireworks credential in env or keychain',
      name: 'fireworks',
      ready: state.fireworksKey,
    },
    {
      detail: state.syntheticKey
        ? 'synthetic-api-key slot present'
        : 'no synthetic credential in env or keychain',
      name: 'synthetic',
      ready: state.syntheticKey,
    },
    {
      detail: state.typesafeKey
        ? 'typesafe-api-key slot present'
        : 'no TypeSafe credential in env or keychain',
      name: 'typesafe',
      ready: state.typesafeKey,
    },
    {
      detail: state.codexServerUp
        ? 'codex CLI present (uses its own sign-in)'
        : 'codex CLI absent (optional: the codex seat needs no vowen credential)',
      name: 'codex',
      ready: true,
    },
    {
      detail: state.aiahServerUp
        ? 'aiah bin + llama-server answering'
        : state.aiahBin
          ? 'aiah bin present, no llama-server answering on 127.0.0.1:8080'
          : 'aiah bin absent',
      name: 'aiah',
      ready: state.aiahBin && state.aiahServerUp,
    },
  ]
}

/**
 * Whether a keychain slot EXISTS, without reading its value: a
 * find-generic-password with no -g never displays the secret and never
 * prompts for one. Exit 0 means present; anything else means absent.
 */
async function keychainSlotExists(account: string): Promise<boolean> {
  const result = await runCaptured('security', [
    'find-generic-password',
    '-s',
    'socket-vowen-offload',
    '-a',
    account,
  ]).catch(() => undefined)
  return result !== undefined && result.code === 0
}

/**
 * Whether the settings file's custom headers carry a Fireworks key. The
 * settings env is a THIRD home for the credential after env and keychain -
 * it is how this machine's Claude Code routes to Fireworks directly, and a
 * prereq that missed it would send the operator to log in again over a key
 * they already have.
 */
function settingsHeadersCarryFireworksKey(home: string = CLAUDE_HOME): boolean {
  try {
    const settings = JSON.parse(
      readFileSync(path.join(home, 'settings.json'), 'utf8'),
    ) as { env?: Record<string, unknown> | undefined }
    const headers = settings.env?.['ANTHROPIC_CUSTOM_HEADERS']
    return (
      typeof headers === 'string' && headers.includes('X-Fireworks-Api-Key:')
    )
  } catch {
    return false
  }
}

function binExists(name: string): boolean {
  return typeof whichSync(name, { nothrow: true }) === 'string'
}

/**
 * Read the machine's current state. Every check is read-only.
 */
export async function readMachineState(): Promise<MachineState> {
  const {
    0: fireworksKey,
    1: syntheticKey,
    2: codexServerUp,
    3: serverUp,
    4: typesafeKey,
  } = await Promise.all([
    getEnvValue('FIREWORKS_API_KEY') !== undefined ||
    settingsHeadersCarryFireworksKey()
      ? Promise.resolve(true)
      : keychainSlotExists('fireworks-api-key'),
    getEnvValue('SYNTHETIC_API_KEY') !== undefined
      ? Promise.resolve(true)
      : keychainSlotExists('synthetic-api-key'),
    Promise.resolve(binExists('codex')),
    aiahServerAnswers(aiahServerUrl()),
    getEnvValue('TYPESAFE_API_KEY') !== undefined
      ? Promise.resolve(true)
      : keychainSlotExists('typesafe-api-key'),
  ])
  return {
    codexServerUp,
    fireworksKey,
    aiahBin: resolveAiahBin() !== undefined,
    aiahServerUp: serverUp,
    opencodeBin:
      resolveManagedAiClient('opencode') !== undefined || binExists('opencode'),
    syntheticKey,
    typesafeKey,
  }
}

async function installCli(spec: string): Promise<boolean> {
  // pnpm from the repo root, never npx/dlx: the add is global but the binary
  // resolution is pnpm's own, and the version is the pin above, not "latest".
  const result = await runCaptured('pnpm', ['add', '-g', spec], {
    shell: isWin32(),
  }).catch(() => undefined)
  return result !== undefined && result.code === 0
}

async function runCaptured(
  command: string,
  args: readonly string[],
  options: { shell?: boolean | undefined } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = spawnChild(command, [...args], {
    shell: options.shell,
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
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) {
        resolve({ code, stdout, stderr })
        return
      }
      reject(
        Object.assign(new Error(`Command failed: ${command}`), {
          code,
          signal,
          stdout,
          stderr,
        }),
      )
    })
  })
}

export async function main(): Promise<number> {
  const checkOnly = process.argv.includes('--check')
  let state = await readMachineState()
  for (const line of readinessTable(state)) {
    logger.log(
      `  ${line.ready ? 'READY  ' : 'MISSING'} ${line.name.padEnd(10)} ${line.detail}`,
    )
  }
  if (!checkOnly) {
    if (!state.opencodeBin) {
      await installAiClients({ argv: ['install', 'opencode'] })
    }
    // Install what installs without a person, then re-read so the queue
    // prints only what is genuinely left.
    for (const [name, spec] of Object.entries(CLI_PINS)) {
      const present = name === 'aiah' ? state.aiahBin : state.opencodeBin
      if (!present) {
        logger.log(`installing ${spec}…`)
        const ok = await installCli(spec)
        logger[ok ? 'success' : 'warn'](
          ok
            ? `${name} installed`
            : `${name} install failed - the queue names the manual step`,
        )
      }
    }
    state = await readMachineState()
  }
  const remaining = interactiveQueue(state)
  if (remaining.length === 0) {
    logger.success(
      'setup:offload-providers — every configured AI provider is set up.',
    )
    return 0
  }
  logger.log('')
  logger.log('Steps only a human can clear, in order:')
  for (let i = 0, { length } = remaining; i < length; i += 1) {
    logger.log(`  ${i + 1}. ${remaining[i]!}`)
  }
  logger.log('')
  logger.log(
    'A keychain write may ask for the login password once; a browser step opens in your default browser. Nothing here was written or started.',
  )
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'provision the offload ladder providers: installs the CLIs, checks credentials read-only, and prints the interactive steps',
  help: `Usage: pnpm run setup:offload-providers [--check]

Installs opencode from its pinned native release and aiah from npm, checks the fireworks
Synthetic and TypeSafe credential slots (existence only - never reads a secret), and
probes the aiah llama-server. Everything a script cannot do - browser login,
dashboard key paste, choosing to run a server - prints as an exact numbered
command at the end. --check reports without installing.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
