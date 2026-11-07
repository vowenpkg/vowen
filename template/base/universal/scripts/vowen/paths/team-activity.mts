/**
 * @file One-reference path resolvers for the team-activity monitor. All
 *   operator data lives under a single umbrella
 *   `~/.vowen/_keel/hooks/…`, resolved via the canonical
 *   `getKeelAppDir('keel')` helper — never a hand-rolled home join.
 *   Watch config + state + MCP input files sit under `team-activity/`; per-user
 *   voice cards under `voice/`. Mantra: 1 path, 1 reference.
 */

import os from 'node:os'
import path from 'node:path'

import { getFleetAppDir as getKeelAppDir } from '@fleet/lib-stable/paths/socket'

// `~/.vowen/_keel/hooks` — the umbrella for keel-automation runtime data.
export function keelHooksDir(): string {
  return path.join(getKeelAppDir('keel'), 'hooks')
}

// `…/hooks/team-activity` — watch configs, state, and MCP input files.
export function teamActivityDir(): string {
  return path.join(keelHooksDir(), 'team-activity')
}

// The default config path for a named watch, the wizard writes here.
export function configPathFor(name: string): string {
  return path.join(teamActivityDir(), `${name}.json`)
}

// Script-owned sibling state file for a given config path.
export function statePathFor(configPath: string): string {
  return `${configPath}.state.json`
}

// `…/hooks/voice` — per-user voice/tone/leadership cards (Phase 3).
export function voiceDir(): string {
  return path.join(keelHooksDir(), 'voice')
}

// The voice card path for a GitHub login.
export function voiceCardPath(login: string): string {
  return path.join(voiceDir(), `${login}.md`)
}

// Expand a leading `~/` so a config value carries no hardcoded home prefix.
export function expandHome(p: string): string {
  return p.startsWith('~/') ? `${os.homedir()}/${p.slice(2)}` : p
}
