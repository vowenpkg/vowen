import { existsSync, readdirSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveClaudeProjectsDir } from '../../../../../../../.vowen/scripts/paths.mts'

export interface TranscriptPathInput {
  readonly transcriptPath?: string | undefined
  readonly environment?:
    | Readonly<Record<string, string | undefined>>
    | undefined
}

const MAX_SCAN_DEPTH = 8

function findByBasename(root: string, basename: string): string | undefined {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]
  let newest: { path: string; mtimeMs: number } | undefined
  while (queue.length) {
    const current = queue.pop()!
    let entries
    try {
      entries = readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const candidate = path.join(current.dir, entry.name)
      if (entry.isFile() && entry.name === basename) {
        try {
          const mtimeMs = statSync(candidate).mtimeMs
          if (!newest || mtimeMs > newest.mtimeMs) {
            newest = { path: candidate, mtimeMs }
          }
        } catch {}
      } else if (entry.isDirectory() && current.depth < MAX_SCAN_DEPTH) {
        queue.push({ dir: candidate, depth: current.depth + 1 })
      }
    }
  }
  return newest?.path
}

function findHarnessTranscript(
  transcriptPath: string | undefined,
  basename: string | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (!transcriptPath || !basename) {
    return undefined
  }
  const home = environment['HOME'] ?? os.homedir()
  if (
    transcriptPath.includes(`${path.sep}.codex${path.sep}sessions${path.sep}`)
  ) {
    return findByBasename(
      path.join(
        environment['CODEX_HOME'] ?? path.join(home, '.codex'),
        'sessions',
      ),
      basename,
    )
  }
  if (
    transcriptPath.startsWith(`${resolveClaudeProjectsDir(home)}${path.sep}`)
  ) {
    return findByBasename(resolveClaudeProjectsDir(home), basename)
  }
  return findByBasename(path.dirname(transcriptPath), basename)
}

export function resolveTranscriptPath(
  input: TranscriptPathInput | string | undefined,
): string | undefined {
  const rawTranscriptPath: unknown =
    typeof input === 'string' ? input : input?.transcriptPath
  // A malformed hook payload may carry a non-string transcript_path; treat it
  // as absent and fail closed to the search below rather than crash on it.
  const transcriptPath: string | undefined =
    typeof rawTranscriptPath === 'string' ? rawTranscriptPath : undefined
  const environment =
    typeof input === 'string' || input === undefined
      ? process.env
      : (input.environment ?? process.env)
  if (transcriptPath && existsSync(transcriptPath)) {
    return transcriptPath
  }
  const basename = transcriptPath?.endsWith('.jsonl')
    ? path.basename(transcriptPath)
    : undefined
  const found = findHarnessTranscript(transcriptPath, basename, environment)
  if (found) {
    return found
  }
  const configured =
    environment['CODEX_ROLLOUT_PATH'] ?? environment['VOWEN_AUTHORIZATION_PATH']
  return configured && existsSync(configured) ? configured : undefined
}
