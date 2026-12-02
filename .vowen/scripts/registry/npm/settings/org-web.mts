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
 *   persist per account through vowen-lib's cacache, REDACTED first via the
 *   account-inventory filter before persistence.
 */

import { openBrowseTask } from '../../../browser/browse/task.mts'
import { npmWhoami } from '../auth-identity.mts'
import {
  browseHandoffContinued,
  verifyNpmBrowseIdentity,
} from '../npm-browse-identity.mts'
import { logger } from '../../shared.mts'
import { redactContext, REDACTED } from '../account/inventory.mts'

const NPM_ORIGIN = 'https://www.npmjs.com'

const CACHE_KEY_PREFIX = 'vowen:npm-org-context'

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
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/iu.test(org)) {
    throw new TypeError('Invalid npm organization name.')
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,213}$/iu.test(entity)) {
    throw new TypeError('Invalid npm invite account or email.')
  }
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/iu.test(team)) {
    throw new TypeError('Invalid npm team name.')
  }
  const account = await npmWhoami()
  if (!account) throw new Error('npm CLI identity is unavailable.')
  const task = await openBrowseTask({
    allowedOrigins: [NPM_ORIGIN],
    group: 'npm-org-invite',
    targetUrl: `${NPM_ORIGIN}/settings/${encodeURIComponent(org)}/invite`,
  })
  try {
    await verifyNpmBrowseIdentity(task, account)
    const read = async () =>
      await task.call<Record<string, unknown>>('eval', {
        expression: `async arg => {
          if (location.origin !== arg.origin || location.pathname !== arg.path) return { state: 'wrong-page' };
          const response = await fetch(location.pathname + location.search, { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json', 'x-spiferack': '1' } });
          const body = await response.text();
          if (/verify you are human|just a moment|cloudflare/i.test(body)) return { state: 'challenge' };
          if (!response.ok) return { state: response.status === 401 || response.status === 403 ? 'auth' : 'error' };
          let payload; try { payload = JSON.parse(body); } catch { return { state: 'error' }; }
          const context = payload?.context || {};
          const members = Array.isArray(context.list?.objects) ? context.list.objects.flatMap(item => typeof item.user?.name === 'string' ? [item.user.name] : []) : [];
          const invites = Array.isArray(context.pendingInvitations) ? context.pendingInvitations : Array.isArray(context.invitations) ? context.invitations : [];
          const pending = invites.flatMap(item => typeof item.name === 'string' ? [item.name] : []);
          return { state: 'ok', members, pending };
        }`,
        arg: {
          origin: NPM_ORIGIN,
          path: `/settings/${encodeURIComponent(org)}/invite`,
        },
      })
    let before = await read()
    if (before['state'] === 'challenge') {
      const handoff = await task.handoff(
        `Complete npm verification for ${org}, including any OTP, in Chrome. Vowen will not read or submit credentials.`,
      )
      if (!browseHandoffContinued(handoff)) {
        throw new Error(
          'npm organization invitation verification was not completed.',
        )
      }
      await verifyNpmBrowseIdentity(task, account)
      before = await read()
    }
    if (before['state'] !== 'ok') {
      throw new Error(
        `Could not read npm organization state (${String(before['state'])}).`,
      )
    }
    if (
      !Array.isArray(before['members']) ||
      !Array.isArray(before['pending'])
    ) {
      throw new Error('npm organization response omitted member state.')
    }
    if ((before['members'] as string[]).includes(entity))
      return 'already-member'
    if ((before['pending'] as string[]).includes(entity))
      return 'already-invited'
    const result = await task.call<Record<string, unknown>>('eval', {
      expression: `arg => {
        if (location.origin !== arg.origin || location.pathname !== arg.path) return { state: 'wrong-page' };
        const forms = [...document.querySelectorAll('form[action*="/invite"]')];
        if (forms.length !== 1) return { state: 'form-ambiguous' };
        const form = forms[0];
        const action = new URL(form.action, location.href);
        if (action.origin !== arg.origin || action.pathname !== arg.path || form.method.toLowerCase() !== 'post') return { state: 'form-untrusted' };
        const data = new FormData(form);
        data.set('entity', arg.entity); data.set('team', arg.team); data.set('role', 'developer');
        return fetch(form.action, { body: data, credentials: 'same-origin', method: form.method || 'POST' }).then(response => ({ state: response.ok ? 'submitted' : 'failed', status: response.status }));
      }`,
      arg: {
        origin: NPM_ORIGIN,
        path: `/settings/${encodeURIComponent(org)}/invite`,
        entity,
        team,
      },
    })
    if (result['state'] !== 'submitted') {
      throw new Error(
        `npm invitation form submit failed (${String(result['state'])}).`,
      )
    }
    await verifyNpmBrowseIdentity(task, account)
    const after = await read()
    if (after['state'] !== 'ok') {
      throw new Error(
        `npm invitation could not be verified (${String(after['state'])}).`,
      )
    }
    if (!Array.isArray(after['members']) || !Array.isArray(after['pending'])) {
      throw new Error('npm organization response omitted verification state.')
    }
    const outcome = (after['pending'] as string[]).includes(entity)
      ? 'invited'
      : (after['members'] as string[]).includes(entity)
        ? 'already-member'
        : undefined
    if (!outcome)
      throw new Error('npm invitation is not present after submission.')
    if (outcome === 'invited') {
      logger.success(`${org}: invited ${entity} — pending their acceptance`)
    }
    return outcome
  } finally {
    await task.close()
  }
}

/**
 * Persist a REDACTED per-account snapshot of org contexts through
 * vowen-lib's cacache, so team detail survives between sessions without
 * caching a credential. Dynamic import keeps cacache off the module's
 * load path for callers that never snapshot.
 */
export async function saveOrgSnapshot(
  account: string,
  contexts: OrgWebContext[],
): Promise<void> {
  const { put } = await import('../vowen-helpers.mts')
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
  const { safeGet } = await import('../vowen-helpers.mts')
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
