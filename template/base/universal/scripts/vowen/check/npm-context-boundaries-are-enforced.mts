#!/usr/bin/env node
import fs from 'node:fs/promises'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { browserBridgeManifest } from '../ai/browser/bridge/extension/build.mts'
import { BROWSER_BRIDGE_ALLOWED_ORIGINS } from '../ai/browser/bridge/policy.mts'
import { NPM_CONTEXT_LIMITS } from '../ai/browser/bridge/extension/npm/context/types.mts'
import { projectInventoryContext } from '../registry/npm/account/inventory/projection.mts'
import {
  npmIdentityHasOrganization,
  npmIdentityMatches,
} from '../ai/browser/bridge/extension/npm/identity.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

function npmVisitScopeIsValid(manifest: Record<string, unknown>): boolean {
  const scripts = manifest['content_scripts']
  const visits = Array.isArray(scripts)
    ? scripts.filter(
        script =>
          isPlainObject(script) &&
          Array.isArray(script['js']) &&
          script['js'].includes('npm-visit.generated.js'),
      )
    : []
  const visit = visits[0]
  return (
    visits.length === 1 &&
    isPlainObject(visit) &&
    visit['all_frames'] === false &&
    visit['run_at'] === 'document_idle' &&
    JSON.stringify(visit['matches']) ===
      JSON.stringify(['https://www.npmjs.com/*'])
  )
}

export function npmContextContractViolations(manifest: unknown): string[] {
  const violations: string[] = []
  if (!isPlainObject(manifest)) {
    return ['invalid-manifest']
  }
  if (!npmVisitScopeIsValid(manifest)) {
    violations.push('npm-visit-scope')
  }
  const allowed = BROWSER_BRIDGE_ALLOWED_ORIGINS.map(
    origin => `${origin}/*`,
  ).toSorted()
  const hosts = manifest['host_permissions']
  if (
    !Array.isArray(hosts) ||
    JSON.stringify(hosts.toSorted()) !== JSON.stringify(allowed)
  ) {
    violations.push('host-permission-expansion')
  }
  const permissions = manifest['permissions']
  if (!Array.isArray(permissions) || !permissions.includes('storage')) {
    violations.push('missing-session-storage')
  }
  if (
    NPM_CONTEXT_LIMITS.aggregateBytes > 2 * 1024 * 1024 ||
    NPM_CONTEXT_LIMITS.pageBytes > 128 * 1024 ||
    NPM_CONTEXT_LIMITS.records > 128 ||
    NPM_CONTEXT_LIMITS.idleMs > 30 * 60_000
  ) {
    violations.push('storage-bounds')
  }
  const projection = projectInventoryContext('profile', {
    password: 1,
    token: 1,
    cookie: 1,
    user: { name: 'example-user' },
    memberships: { objects: [], total: 0 },
  })
  if (
    !projection.recognized ||
    !projection.complete ||
    ['password', 'token', 'cookie'].some(key =>
      Object.hasOwn(projection.context, key),
    )
  ) {
    violations.push('projection-boundary')
  }
  if (!npmIdentityContractValid(projection.context)) {
    violations.push('identity-boundary')
  }
  return violations
}

function npmIdentityContractValid(context: Record<string, unknown>): boolean {
  const identity = {
    principal: 'example-user',
    document: {
      documentId: 'example-document',
      tabId: 1,
      windowId: 1,
      route: '/settings/example-user/profile',
    },
    context,
  }
  if (
    !npmIdentityMatches(identity, identity) ||
    npmIdentityMatches(identity, undefined) ||
    npmIdentityMatches(identity, { ...identity, principal: 'other-user' }) ||
    npmIdentityMatches(identity, {
      ...identity,
      document: { ...identity.document, documentId: 'other-document' },
    }) ||
    npmIdentityHasOrganization(identity, 'example-org')
  ) {
    return false
  }
  return true
}

export async function checkNpmContextContract() {
  const source: unknown = JSON.parse(
    await fs.readFile(
      new URL('../ai/browser/bridge/extension/manifest.json', import.meta.url),
      'utf8',
    ),
  )
  const manifest = browserBridgeManifest(source, '0'.repeat(64), '0'.repeat(64))
  const violations = npmContextContractViolations(manifest)
  if (violations.length) {
    throw new Error(
      `npm context contract failed. Where: Keel browser extension. Saw: ${violations.join(', ')}; wanted exact npm scope, bounded session storage, and safe projections. Fix: restore the shared context contract before building.`,
    )
  }
  return { __proto__: null, valid: true }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks npm passive context scope, session budgets, and projection boundaries',
  help: 'Usage: node scripts/vowen/check/npm-context-boundaries-are-enforced.mts [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(
    async () => ({
      __proto__: null,
      data: await checkNpmContextContract(),
      exitCode: 0,
    }),
    SCRIPT_META,
  )
}
