/**
 * @file Cross-CLI vowen-fork detection core. Non-Claude coding agents edit
 *   files through their own tools — Codex via an `apply_patch`
 *   envelope (a dedicated tool OR a `shell` heredoc), others via a direct
 *   file-path argument. This module turns any such tool call into the set of
 *   absolute paths it would write, then runs each through the Claude
 *   no-vowen-fork-guard `editCheck` — the ONE decision engine for "is this a
 *   vowen-canonical fork?" So every CLI enforces the identical rule from a
 *   single source of truth; the per-CLI entrypoints only translate
 *   stdin/stdout.
 */

import path from 'node:path'

import {
  APPLY_PATCH_FILE_MARKERS,
  applyPatchBaseDir,
  extractApplyPatchPaths,
} from '../../../packages/ai/catalog/hooks/vowen/_shared/apply-patch.mts'
import { editCheck } from '../../../packages/ai/catalog/hooks/vowen/_shared/vowen/fork.mts'
import type { AuthorizationPayloadIdentity } from '../../../packages/ai/catalog/hooks/vowen/_shared/authorization/source.mts'

export { APPLY_PATCH_FILE_MARKERS, applyPatchBaseDir, extractApplyPatchPaths }

export interface VowenForkFinding {
  readonly kind: 'block' | 'notify'
  readonly message: string
  readonly path: string
}

function vowenForkFinding(
  kind: VowenForkFinding['kind'],
  message: string,
  target: string,
): VowenForkFinding {
  return Object.assign(Object.create(null) as VowenForkFinding, {
    kind,
    message,
    path: target,
  })
}

export interface ExtractEditedTargetsConfig {
  readonly cwd: string
  readonly toolInput: unknown
  readonly toolName?: string | undefined
}

export interface FindVowenForkFindingConfig {
  readonly targets: readonly string[]
  readonly authorization?: AuthorizationPayloadIdentity | undefined
}

/**
 * Gather every string field of a tool input that might carry a shell command or
 * an apply_patch body: `command`, string or argv array, plus the freeform
 * `content` / `input` / `patch` / `text` fields different tools use.
 */
export function collectCommandText(toolInput: unknown): string {
  if (typeof toolInput === 'string') {
    return toolInput
  }
  if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) {
    return ''
  }
  const obj = toolInput as Record<string, unknown>
  const parts: string[] = []
  const command = obj['command']
  if (typeof command === 'string') {
    parts.push(command)
  } else if (Array.isArray(command)) {
    for (let i = 0, { length } = command; i < length; i += 1) {
      const arg = command[i]
      if (typeof arg === 'string') {
        parts.push(arg)
      }
    }
  }
  const textKeys = ['content', 'input', 'patch', 'text']
  for (let i = 0, { length } = textKeys; i < length; i += 1) {
    const value = obj[textKeys[i]!]
    if (typeof value === 'string') {
      parts.push(value)
    }
  }
  return parts.join('\n')
}

/**
 * Turn one tool call into the absolute paths it would write: direct file-path
 * arguments plus every path named in an apply_patch body found in its command /
 * freeform text. Deduplicated, resolved against `cwd`.
 */
export function extractEditedTargets(
  config: ExtractEditedTargetsConfig,
): string[] {
  const cfg = { __proto__: null, ...config } as ExtractEditedTargetsConfig
  const { cwd, toolInput } = cfg
  const targets = new Set<string>()
  if (
    toolInput !== null &&
    typeof toolInput === 'object' &&
    !Array.isArray(toolInput)
  ) {
    const obj = toolInput as Record<string, unknown>
    const directKeys = ['filePath', 'file_path', 'path']
    for (let i = 0, { length } = directKeys; i < length; i += 1) {
      const value = obj[directKeys[i]!]
      if (typeof value === 'string' && value) {
        targets.add(path.resolve(cwd, value))
      }
    }
  }
  const text = collectCommandText(toolInput)
  if (text.includes('*** ')) {
    const base = applyPatchBaseDir(text, cwd)
    const patchPaths = extractApplyPatchPaths(text)
    for (let i = 0, { length } = patchPaths; i < length; i += 1) {
      targets.add(path.resolve(base, patchPaths[i]!))
    }
  }
  return [...targets]
}

/**
 * Run each candidate path through the Claude no-vowen-fork-guard decision
 * engine, returning the first that would be blocked, with its message, or
 * `undefined` when all are allowed.
 */
export async function findVowenForkFinding(
  config: FindVowenForkFindingConfig,
): Promise<VowenForkFinding | undefined> {
  const cfg = { __proto__: null, ...config } as FindVowenForkFindingConfig
  const { targets, authorization } = cfg
  let notification: VowenForkFinding | undefined
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const abs = targets[i]!
    const verdict = await editCheck({
      ...authorization,
      tool_input: { file_path: abs },
      tool_name: 'Edit',
    })
    if (verdict?.kind === 'block') {
      return vowenForkFinding(verdict.kind, verdict.message, abs)
    }
    if (verdict?.kind === 'notify') {
      notification ??= vowenForkFinding(verdict.kind, verdict.message, abs)
    }
  }
  return notification
}
