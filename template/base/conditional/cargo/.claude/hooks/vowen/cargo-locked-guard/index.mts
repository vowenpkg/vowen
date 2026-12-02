#!/usr/bin/env node
// @capability cargo
// Claude Code PreToolUse(Bash) / PostToolUse(Edit|Write) hook — cargo-locked-guard.
// Cargo commands that resolve or build dependencies must respect Cargo.lock.
// Manifest dependency edits prompt review of build-time code because Cargo has
// no `no-build` switch equivalent to uv's setting.

import {
  bashGuard,
  block,
  defineHook,
  editGuard,
  notify,
  runHook,
} from '../_shared/guard.mts'
import type { ToolCallPayload } from '../_shared/payload.mts'
import { parseCommands } from '../_shared/shell/command.mts'
import {
  cargoManifestEditNudge,
  findUnlockedCargoInvocations as findUnlockedCommands,
  type UnlockedCargoInvocation,
  touchesCargoDependencySurface,
} from './policy.mts'

export { cargoSubcommand, touchesCargoDependencySurface } from './policy.mts'
export type { UnlockedCargoInvocation } from './policy.mts'

/**
 * Find Cargo dependency/build commands that could resolve without the lock.
 */
export function findUnlockedCargoInvocations(
  command: string,
): UnlockedCargoInvocation[] {
  return findUnlockedCommands(parseCommands(command))
}

export function checkCargoLock(command: string) {
  const findings = findUnlockedCargoInvocations(command)
  if (findings.length === 0) {
    return undefined
  }
  const names = [...new Set(findings.map(finding => finding.subcommand))]
  return block(
    `cargo-locked-guard: Cargo ${names.join(', ')} needs --locked. Add it before --; use cargo update for an intentional lockfile refresh.`,
  )
}

export function checkCargoManifestEdit(
  filePath: string,
  content: string | undefined,
) {
  const message = cargoManifestEditNudge(filePath, content)
  if (!message) {
    return undefined
  }
  return notify(message)
}

const bashCheck = bashGuard(checkCargoLock, { vowenOnly: true })
const editCheck = editGuard(checkCargoManifestEdit)

export async function check(payload: ToolCallPayload) {
  if (payload.tool_name === 'Bash') {
    return bashCheck(payload)
  }
  return editCheck(payload)
}

export const hook = defineHook({
  check,
  event: ['PreToolUse', 'PostToolUse'],
  matcher: ['Bash', 'Edit', 'MultiEdit', 'Write'],
  scope: 'convention',
  type: 'guard',
})

void runHook(hook, import.meta.url)
