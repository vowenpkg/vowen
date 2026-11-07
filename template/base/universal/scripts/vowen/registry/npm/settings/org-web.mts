/**
 * @file The npm ORG web-context lane — used ONLY where no npm or pnpm command
 *   exists. The CLI-first lane map, probed 2026-08-08: package owner ops ride
 *   `npm owner` through the web-auth wrapper (works); org member READS ride
 *   `npm org ls` (works); org role WRITES by the bot account die in npm's own
 *   web-auth handshake (the registry 404s the done-poll); `pnpm owner` hits an
 *   owners route npmjs does not serve; `pnpm team add` requires the user to
 *   already be a member. That leaves org INVITATIONS, pending-invite reads, and
 *   team detail with no CLI at all — this module covers exactly those, the same
 *   way the web UI does. Every npm settings page ships its state as
 *   `window.__context__`, and an `x-spiferack: 1` fetch returns that same
 *   payload as JSON: members with roles, pending invitations, and teams. The
 *   invite uses the page's existing form through a bounded browser action.
 *   Both read and write run inside the
 *   seeded browser session through its bounded browser task so the page's own
 *   cookies authenticate, and every write is verified by RE-READING the
 *   pending-invitation list — npm's bot management is known to silently drop
 *   some driven-browser writes, and a write that cannot be read back is a
 *   failure, never a success (`verify-state-before-acting`). Context snapshots
 *   persist per account through keel-lib's cacache, REDACTED first via the
 *   account-inventory filter before persistence.
 */

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'

import { withBrowserTask } from '../../../ai/browser/bridge.mts'
import { redactContext, REDACTED } from '../account/inventory.mts'

const logger = getDefaultLogger()

const NPM_ORIGIN = 'https://www.npmjs.com'

const CACHE_KEY_PREFIX = 'keel:npm-org-context'

export interface OrgMember {
  role: string
  user: string
}

export interface OrgWebContext {
  members: OrgMember[]
  org: string
  pendingInvitations: string[]
  raw: unknown
}

interface SpiferackEnvelope {
  context?:
    | {
        invitations?: Array<{ name?: string | undefined }> | undefined
        list?:
          | {
              objects?:
                | Array<{
                    role?: string | undefined
                    user?: { name?: string | undefined } | undefined
                  }>
                | undefined
            }
          | undefined
        pendingInvitations?: Array<{ name?: string | undefined }> | undefined
      }
    | undefined
}

function omitRedactedFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(omitRedactedFields)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  const output: Record<string, unknown> = Object.create(null)
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== REDACTED) {
      output[key] = omitRedactedFields(entry)
    }
  }
  return output
}

/**
 * Parse a spiferack JSON body defensively — npm renames envelope keys
 * without notice, so both observed pending-invite spellings are read.
 */
export function parseOrgContext(org: string, body: string): OrgWebContext {
  let parsed: SpiferackEnvelope = {}
  try {
    parsed = JSON.parse(body) as SpiferackEnvelope
  } catch {
    // A non-JSON body reads as an empty context; the caller fail-closes
    // on missing page state before any write.
  }
  const ctx = parsed.context
  const members: OrgMember[] = []
  const objects = ctx?.list?.objects
  if (Array.isArray(objects)) {
    for (let i = 0, { length } = objects; i < length; i += 1) {
      const o = objects[i]!
      const user = o.user?.name
      if (user) {
        members.push({ role: o.role ?? '', user })
      }
    }
  }
  const invites = ctx?.pendingInvitations ?? ctx?.invitations ?? []
  const pendingInvitations = Array.isArray(invites)
    ? invites.map(i => i.name ?? '').filter(Boolean)
    : []
  return {
    members,
    org,
    pendingInvitations,
    raw: omitRedactedFields(redactContext(parsed)),
  }
}

/**
 * Send an org invitation through the bounded page form, verified by
 * re-reading the pending-invitation list. Returns 'already-member',
 * 'already-invited', or 'invited'; throws when the write cannot be
 * confirmed from the re-read.
 */
export async function sendOrgInvite(
  org: string,
  entity: string,
  team = 'developers',
): Promise<'already-invited' | 'already-member' | 'invited'> {
  return await withBrowserTask(
    {
      targetUrl: `${NPM_ORIGIN}/settings/${encodeURIComponent(org)}/invite`,
      taskName: 'npm-org-invite',
    },
    async task => {
      let result = await task.action('npm.org.invite', { entity, org, team })
      if (result['state'] === 'challenge') {
        const { outcome } = await task.help(
          `Complete npm human verification for ${org}, then choose Completed.`,
        )
        if (outcome !== 'completed') {
          throw new Error(`npm org invite challenge ${outcome}`)
        }
        result = await task.action('npm.org.invite', { entity, org, team })
      }
      const inviteOutcome = result['outcome']
      if (
        result['state'] !== 'ok' ||
        (inviteOutcome !== 'already-invited' &&
          inviteOutcome !== 'already-member' &&
          inviteOutcome !== 'invited')
      ) {
        throw new Error(
          `Org invite failed. Where: npm browser bridge for ${org}. Saw: ${String(result['state'])}; wanted a verified invite state. Fix: verify owner access and retry.`,
        )
      }
      if (inviteOutcome === 'invited') {
        logger.success(`${org}: invited ${entity} — pending their acceptance`)
      }
      return inviteOutcome
    },
  )
}

/**
 * Persist a REDACTED per-account snapshot of org contexts through
 * keel-lib's cacache, so team detail survives between sessions without
 * caching a credential. Dynamic import keeps cacache off the module's
 * load path for callers that never snapshot.
 */
export async function saveOrgSnapshot(
  account: string,
  contexts: OrgWebContext[],
): Promise<void> {
  const { put } = await import('@fleet/lib-stable/cacache/write')
  const redacted = contexts.map(c => ({
    __proto__: null,
    ...c,
    raw: redactContext(c.raw),
  }))
  await put(
    `${CACHE_KEY_PREFIX}:${account}`,
    JSON.stringify({ contexts: redacted, savedAt: Date.now() }),
  )
}

/**
 * The last saved snapshot for an account, or undefined when none exists.
 */
export async function loadOrgSnapshot(
  account: string,
): Promise<unknown | undefined> {
  const { safeGet } = await import('@fleet/lib-stable/cacache/read')
  const entry = await safeGet(`${CACHE_KEY_PREFIX}:${account}`)
  if (!entry) {
    return undefined
  }
  try {
    return JSON.parse(String(entry.data))
  } catch {
    return undefined
  }
}
