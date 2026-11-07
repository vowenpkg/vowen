// MIT licensed. See LICENSE in the generated library.

/**
 * @file The npm registry Org endpoints: who belongs to an org, at what role,
 *   and which teams exist inside it.
 *   Both reads fail open. An org membership list drives access decisions, and
 *   an empty list read as authoritative says "nobody is in this org", which is
 *   never true of a real org and would let a caller conclude a user's access
 *   was already removed when the request simply never landed.
 *   The two writes are governance operations, so npm rejects a granular access
 *   token created with `bypass_2fa: true` with a 403 regardless of how valid
 *   the token is.
 */

import {
  fetchRecord,
  fetchStringList,
  npmAuthHeaders,
  resolveRegistry,
  sendJsonRequest,
  sendNoContentRequest,
} from './client.mjs'

/**
 * A member's role within an org, in npm's own vocabulary.
 */

/**
 * What npm reports back after a membership change. An invite for a user who
 * was not already a member reports the same shape as a direct role change.
 */

/**
 * Every user in an org, mapped to their role.
 */
export async function fetchOrgMembership(orgName, options) {
  const opts = { __proto__: null, ...options }
  const registry = resolveRegistry(opts.registry)
  return await fetchRecord(
    `${registry}/-/org/${encodeURIComponent(orgName)}/user`,
    opts,
  )
}

/**
 * Every team in an org, as fully qualified `@scope:team` names.
 */
export async function fetchOrgTeams(orgName, options) {
  const opts = { __proto__: null, ...options }
  const registry = resolveRegistry(opts.registry)
  return await fetchStringList(
    `${registry}/-/org/${encodeURIComponent(orgName)}/team`,
    opts,
  )
}

/**
 * Remove a user from an org.
 */
export async function removeOrgMember(orgName, user, options) {
  const opts = { __proto__: null, ...options }
  const registry = resolveRegistry(opts.registry)
  return await sendNoContentRequest(
    `${registry}/-/org/${encodeURIComponent(orgName)}/user`,
    {
      body: JSON.stringify({ user }),
      headers: npmAuthHeaders(opts),
      method: 'DELETE',
    },
    opts,
  )
}

/**
 * Set a user's role in an org, inviting them when they are not a member yet.
 */
export async function setOrgMembership(orgName, params, options) {
  const opts = { __proto__: null, ...options }
  const registry = resolveRegistry(opts.registry)
  return await sendJsonRequest(
    `${registry}/-/org/${encodeURIComponent(orgName)}/user`,
    {
      body: JSON.stringify({ role: params.role, user: params.user }),
      headers: npmAuthHeaders(opts),
      method: 'PUT',
    },
    opts,
  )
}
