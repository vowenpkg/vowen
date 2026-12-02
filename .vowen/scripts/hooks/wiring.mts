/*
 * @file Single source of the Vowen hook-dispatch command vocabulary. The
 *   synced settings use the ordinary Node entrypoint; local setup may replace
 *   it with the Mise wrapper shim for the pinned snapshot blob. The sync
 *   merge recognizes either form and treats them as the same dispatch slot.
 *   PURE: no imports, I/O, or side effects.
 */

export const DISPATCH_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'SessionStart',
  'Stop',
] as const

export const INDEX_REL = '.claude/hooks/vowen/index.cjs'

/**
 * The ordinary Node dispatch command, used by synced settings.
 */
export function baselineCommand(event: string): string {
  return `node "$CLAUDE_PROJECT_DIR"/${INDEX_REL} ${event}`
}

/**
 * Is this one of the generated Mise snapshot commands for the given event?
 * Blob paths are per-machine, so recognition matches the stable command shape
 * rather than a particular path.
 */
export function isMiseSnapshotCommand(command: string, event: string): boolean {
  return command === `vowen-hook-snapshot ${event}`
}

export function isDispatchCommand(command: string, event: string): boolean {
  return (
    command === baselineCommand(event) || isMiseSnapshotCommand(command, event)
  )
}

/**
 * Invoke the named Mise wrapper shim for an event.
 */
export function miseSnapshotCommand(event: string): string {
  return `vowen-hook-snapshot ${event}`
}

export interface HookEntry {
  type?: string | undefined
  command?: string | undefined
  [key: string]: unknown
}
export interface MatcherEntry {
  matcher?: string | undefined
  hooks?: HookEntry[] | undefined
  [key: string]: unknown
}
export interface DispatchSettings {
  hooks?: Record<string, MatcherEntry[] | undefined> | undefined
  [key: string]: unknown
}

/**
 * Rewrite each recognized dispatch command to the form returned by `make`.
 */
export function rewriteDispatchCommands(
  settings: DispatchSettings,
  make: (event: string) => string,
): number {
  let changed = 0
  const hooks = settings.hooks ?? {}
  for (let i = 0, { length } = DISPATCH_EVENTS; i < length; i += 1) {
    const event = DISPATCH_EVENTS[i]!
    const matchers = hooks[event] ?? []
    for (let m = 0, ml = matchers.length; m < ml; m += 1) {
      const entries = matchers[m]!.hooks ?? []
      for (let j = 0, hl = entries.length; j < hl; j += 1) {
        const entry = entries[j]!
        if (
          entry.type === 'command' &&
          entry.command &&
          isDispatchCommand(entry.command, event)
        ) {
          const next = make(event)
          if (entry.command !== next) {
            entry.command = next
            changed += 1
          }
        }
      }
    }
  }
  return changed
}
