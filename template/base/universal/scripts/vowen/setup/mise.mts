#!/usr/bin/env node
/**
 * @file Install the verified keel mise prerequisite, then optionally run a
 *   mise command through its policy-bearing Keel shim.
 */

import { scriptStdio } from '../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

// prefer-async-spawn: sync-required -- mise setup reports inline status
import { spawnSync } from 'node:child_process'
import { isWin32 } from '@fleet/lib-stable/constants/platform'

import { getScriptArgs } from '../process/script-output.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import {
  MISE_INSTALLER_PATH,
  MISE_SHIM_PATH,
  NODE_VERSION_PATH,
  REPO_ROOT,
} from '../paths.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

interface MiseCommandResult {
  readonly status: number | null
}

interface MiseRuntimeConfig {
  readonly nodeExecutable?: string | undefined
  readonly nodeVersion?: string | undefined
  readonly readNodeVersion?: (() => string) | undefined
  readonly runCommand?:
    | ((command: string, args: readonly string[]) => MiseCommandResult)
    | undefined
}

function runSystemCommand(
  command: string,
  args: readonly string[],
): MiseCommandResult {
  return spawnSync(command, [...args], {
    cwd: REPO_ROOT,
    shell: isWin32() && command === MISE_SHIM_PATH,
    stdio: scriptStdio('inherit'),
  })
}

export function miseNodeLinkArgs(
  version: string,
  executable: string,
): string[] {
  return [
    'link',
    '--force',
    `node@${version}`,
    path.dirname(path.dirname(executable)),
  ]
}

function linkPinnedNode(config: MiseRuntimeConfig): number {
  const readNodeVersion =
    config.readNodeVersion ??
    (() => readFileSync(NODE_VERSION_PATH, 'utf8').trim())
  const wanted = readNodeVersion()
  const saw = config.nodeVersion ?? process.versions.node
  const executable = config.nodeExecutable ?? process.execPath
  const runCommand = config.runCommand ?? runSystemCommand
  if (!wanted || saw !== wanted) {
    logger.fail(
      [
        'What: mise cannot link the keel Node runtime.',
        `Where: ${NODE_VERSION_PATH}.`,
        `Saw: Node ${saw}; wanted: ${wanted || 'an exact pin'}.`,
        'Fix: activate the pinned Node, then re-run setup:mise.',
      ].join('\n'),
    )
    return 1
  }
  const linked = runCommand(
    MISE_SHIM_PATH,
    miseNodeLinkArgs(wanted, executable),
  )
  return linked.status ?? 1
}

export function runMise(
  args: readonly string[],
  options: MiseRuntimeConfig = {},
): number {
  const cfg = { __proto__: null, ...options }
  const runCommand = cfg.runCommand ?? runSystemCommand
  const installed = runCommand(process.execPath, [MISE_INSTALLER_PATH])
  if (installed.status !== 0) {
    return 1
  }
  if (args.length === 0 || args[0] === '--bootstrap') {
    return linkPinnedNode(cfg)
  }
  const invocation = runCommand(MISE_SHIM_PATH, args)
  return invocation.status ?? 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'installs the SRI-pinned keel mise binary and runs optional arguments under the locked safe policy',
  help: `Usage: pnpm run setup:mise [<mise arguments>]

  With no mise arguments, installs mise and links the active exact Node pin.`,
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runMise(getScriptArgs()), SCRIPT_META)
}
