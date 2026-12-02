#!/usr/bin/env node
// Claude Code Stop hook: report a recent rejected Vowen API token.

import { existsSync, promises as fs } from 'node:fs'

import { defineHook, notify, runHook } from '../_shared/guard.mts'
import { verdictLine } from '../_shared/verdict.mts'

interface Finding {
  readonly message: string
}

const TOKEN_401_RE =
  /VOWEN_API_(?:KEY|TOKEN) validation got status of 401 from the Vowen API/

export async function checkToken401(
  transcriptPath: string,
): Promise<Finding | undefined> {
  if (!existsSync(transcriptPath)) return undefined
  let raw: string
  try {
    raw = await fs.readFile(transcriptPath, 'utf8')
  } catch {
    return undefined
  }
  const lines = raw.split(/\r?\n/u)
  let assistantTurnsSeen = 0
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (!line) continue
    let entry: {
      type?: string | undefined
      message?: { content?: unknown | undefined } | undefined
    }
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.type !== 'assistant') continue
    assistantTurnsSeen += 1
    if (assistantTurnsSeen > 1) break
    if (TOKEN_401_RE.test(JSON.stringify(entry.message?.content ?? ''))) {
      return {
        message:
          'Vowen API returned 401 (token invalid or expired). Run `node .vowen/scripts/setup/security/tools.mts --rotate` to rotate the keychain token.',
      }
    }
  }
  return undefined
}

export const hook = defineHook({
  check: async payload => {
    const transcriptPath = payload.transcript_path
    if (!transcriptPath) return undefined
    const finding = await checkToken401(transcriptPath)
    if (!finding) return undefined
    return notify(verdictLine('info', 'setup-security-tools', finding.message))
  },
  event: 'Stop',
  type: 'nudge',
})

void runHook(hook, import.meta.url)
