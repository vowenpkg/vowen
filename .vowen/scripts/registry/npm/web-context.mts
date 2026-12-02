#!/usr/bin/env node
/**
 * @file Unified `window.__context__` / `x-spiferack: 1` browser helper for
 *   npmjs.com settings and access pages. Reads structured JSON data instead of
 *   scraping DOM selectors.
 */

import process from 'node:process'
import { Value } from '@sinclair/typebox/value'

import { openBrowseTask } from '../../browser/browse/task.mts'
import type { BrowseTask } from '../../browser/browse/task.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import {
  readAccountPosture,
  redactContext,
} from './account/inventory.mts'
import type { AccountPosture } from './account/inventory.mts'
import {
  AccessContextSchema,
  ProfileContextSchema,
  StagedPackagesContextSchema,
} from './access-context-schema.mts'
import type {
  AccessContext,
  OidcConnection,
  ProfileContext,
  StagedPackagesContext,
} from './access-context-schema.mts'
import { parseOidcConnection } from './settings/trusted-publisher/parse.mts'
import type {
  TrustedPublisherCurrent,
  TrustedPublisherReadResult,
} from './settings/trusted-publisher/parse.mts'

const NPM_ORIGIN = 'https://www.npmjs.com'

export interface NpmWebContextResult<T> {
  readonly state:
    | 'ok'
    | 'challenge'
    | 'signed-out'
    | 'wrong-page'
    | 'invalid-context'
  readonly status?: number | undefined
  readonly context?: T | undefined
  readonly raw?: unknown
}

export function buildSpiferackFetchExpression(pathname: string): string {
  const quotedPathname = JSON.stringify(pathname)
  return `async () => {
    const targetPathname = ${quotedPathname};
    if (location.origin !== 'https://www.npmjs.com') {
      return { state: 'wrong-page' };
    }
    const bodyText = document.body?.innerText || '';
    const visible = el => el.getClientRects().length > 0;
    const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.form && visible(input));
    if (location.pathname.startsWith('/escalate') || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(bodyText)) {
      return { state: 'challenge' };
    }
    if (/sign in to npm/i.test(bodyText)) {
      return { state: 'signed-out' };
    }
    if (decodeURIComponent(location.pathname) === decodeURIComponent(targetPathname) && window.__context__) {
      const ctx = window.__context__.context !== undefined ? window.__context__.context : window.__context__;
      if (ctx && (ctx.action === '/escalate' || typeof ctx.escalateType === 'string' || ctx.publicKeyCredentialRequestOptions != null)) {
        return { state: 'challenge', status: 200, context: ctx };
      }
      return { state: 'ok', status: 200, context: ctx };
    }
    const res = await fetch(targetPathname, {
      credentials: 'same-origin',
      headers: { 'x-spiferack': '1' },
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { state: 'invalid-context', status: res.status };
    }
    const ctx = parsed && typeof parsed === 'object' && 'context' in parsed ? parsed.context : parsed;
    if (ctx && (ctx.action === '/escalate' || typeof ctx.escalateType === 'string' || ctx.publicKeyCredentialRequestOptions != null)) {
      return { state: 'challenge', status: res.status, context: ctx };
    }
    return { state: 'ok', status: res.status, context: ctx };
  }`
}

export function extractWindowContextExpression(): string {
  return `() => {
    const bodyText = document.body?.innerText || '';
    const visible = el => el.getClientRects().length > 0;
    const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.form && visible(input));
    const challenge = location.pathname.startsWith('/escalate') || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(bodyText);
    const ctx = window.__context__ ? (window.__context__.context !== undefined ? window.__context__.context : window.__context__) : null;
    return {
      origin: location.origin,
      pathname: location.pathname,
      challenge,
      context: ctx,
    };
  }`
}

export const REQUIRED_PUBLISHING_ACCESS = 'tfa-always-required'
export const REQUIRED_ORG_TFA_ENFORCED = true

export function readOrgTfaPosture(context: unknown): {
  readonly org: string | undefined
  readonly tfaEnforced: boolean
  readonly tfaDisabledCount: number | undefined
  readonly compliant: boolean
} {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return {
      org: undefined,
      tfaEnforced: false,
      tfaDisabledCount: undefined,
      compliant: false,
    }
  }
  const rec = context as Record<string, unknown>
  const scope =
    rec['scope'] && typeof rec['scope'] === 'object' && !Array.isArray(rec['scope'])
      ? (rec['scope'] as Record<string, unknown>)
      : undefined
  const parent =
    scope?.['parent'] &&
    typeof scope['parent'] === 'object' &&
    !Array.isArray(scope['parent'])
      ? (scope['parent'] as Record<string, unknown>)
      : undefined
  const tfaEnforced = parent?.['tfa_enforced'] === true
  const org =
    typeof parent?.['name'] === 'string'
      ? parent['name']
      : typeof rec['scopeName'] === 'string'
        ? rec['scopeName']
        : undefined
  const memberCounts =
    rec['memberCounts'] &&
    typeof rec['memberCounts'] === 'object' &&
    !Array.isArray(rec['memberCounts'])
      ? (rec['memberCounts'] as Record<string, unknown>)
      : undefined
  const tfaDisabledCount =
    typeof memberCounts?.['tfa_disabled'] === 'number'
      ? memberCounts['tfa_disabled']
      : typeof memberCounts?.['tfaDisabled'] === 'number'
        ? memberCounts['tfaDisabled']
        : undefined
  return {
    org,
    tfaEnforced,
    tfaDisabledCount,
    compliant: tfaEnforced === REQUIRED_ORG_TFA_ENFORCED,
  }
}

export function readPublishingAccessPosture(context: unknown): {
  readonly publishingAccess: string | undefined
  readonly compliant: boolean
} {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return { publishingAccess: undefined, compliant: false }
  }
  const formData = (context as Record<string, unknown>)['formData']
  if (!formData || typeof formData !== 'object' || Array.isArray(formData)) {
    return { publishingAccess: undefined, compliant: false }
  }
  const pkgSettings = (formData as Record<string, unknown>)['package-settings']
  if (
    !pkgSettings ||
    typeof pkgSettings !== 'object' ||
    Array.isArray(pkgSettings)
  ) {
    return { publishingAccess: undefined, compliant: false }
  }
  const pubAccess = (pkgSettings as Record<string, unknown>)['publishingAccess']
  const value =
    pubAccess && typeof pubAccess === 'object' && !Array.isArray(pubAccess)
      ? (pubAccess as Record<string, unknown>)['value']
      : undefined
  const publishingAccess = typeof value === 'string' ? value : undefined
  return {
    publishingAccess,
    compliant: publishingAccess === REQUIRED_PUBLISHING_ACCESS,
  }
}

export function isNpmEscalationContext(context: unknown): boolean {
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return false
  }
  const rec = context as Record<string, unknown>
  return (
    rec['action'] === '/escalate' ||
    (typeof rec['escalateType'] === 'string' && rec['escalateType'].length > 0) ||
    rec['publicKeyCredentialRequestOptions'] != null
  )
}

export async function readNpmWebContext<T>(
  task: BrowseTask,
  pathname: string,
  validate?: (ctx: unknown) => T | undefined,
): Promise<NpmWebContextResult<T>> {
  const res = await task.call<Record<string, unknown>>('eval', {
    expression: buildSpiferackFetchExpression(pathname),
  })
  const state = res['state']
  if (
    state === 'challenge' ||
    state === 'signed-out' ||
    state === 'wrong-page' ||
    state === 'invalid-context'
  ) {
    return {
      state,
      status: typeof res['status'] === 'number' ? res['status'] : undefined,
      raw: res['context'],
    }
  }
  const rawCtx = res['context']
  const redactedRaw = redactContext(rawCtx)
  if (isNpmEscalationContext(rawCtx)) {
    return {
      state: 'challenge',
      status: typeof res['status'] === 'number' ? res['status'] : 200,
      raw: redactedRaw,
    }
  }
  if (!validate) {
    return {
      state: 'ok',
      status: typeof res['status'] === 'number' ? res['status'] : 200,
      context: redactedRaw as T,
      raw: redactedRaw,
    }
  }
  const validated = validate(rawCtx)
  if (validated === undefined) {
    return {
      state: 'invalid-context',
      status: typeof res['status'] === 'number' ? res['status'] : undefined,
      raw: redactedRaw,
    }
  }
  return {
    state: 'ok',
    status: typeof res['status'] === 'number' ? res['status'] : 200,
    context: validated,
    raw: redactedRaw,
  }
}

export function mapOidcConnectionToCurrent(
  conn: OidcConnection,
): TrustedPublisherCurrent {
  const perms = conn.permissions ?? []
  const parsed = parseOidcConnection(
    JSON.stringify({ oidcConnections: [conn] }),
  )
  if (parsed) {
    return parsed
  }
  return {
    ...(conn.config_id ? { id: conn.config_id } : {}),
    provider: 'github',
    permissions: perms,
    repositoryOwner: conn.config.repository_owner,
    repositoryName: conn.config.repository_name,
    workflowFilename: conn.config.workflow,
    environmentName: conn.config.environment_name ?? '',
    allowManageDistTags: perms.includes('manageDistTags'),
    allowNpmPublish: perms.includes('createPackageVersion'),
  }
}

export function parseAccessContextToReadResult(
  context: unknown,
): TrustedPublisherReadResult | undefined {
  if (isNpmEscalationContext(context)) {
    return undefined
  }
  if (!Value.Check(AccessContextSchema, context)) {
    return undefined
  }
  const ctx = context as AccessContext
  const rawConnections = ctx.oidcConnections ?? []
  const live: OidcConnection[] = []
  for (let i = 0; i < rawConnections.length; i += 1) {
    const conn = rawConnections[i]!
    if (!conn.deleted) {
      live.push(conn)
    }
  }
  if (live.length === 0) {
    return { state: 'unconfigured', bindings: [] }
  }
  const bindings: TrustedPublisherCurrent[] = []
  for (let i = 0; i < live.length; i += 1) {
    bindings.push(mapOidcConnectionToCurrent(live[i]!))
  }
  if (bindings.length > 1) {
    return {
      state: 'reconcile-required',
      bindings,
    }
  }
  return {
    state: 'configured',
    current: bindings[0]!,
    bindings,
  }
}

export async function readNpmAccessContext(
  task: BrowseTask,
  pkg: string,
): Promise<NpmWebContextResult<TrustedPublisherReadResult>> {
  return await readNpmWebContext(
    task,
    `/package/${encodeURIComponent(pkg)}/access`,
    parseAccessContextToReadResult,
  )
}

export async function readNpmStagedPackagesContext(
  task: BrowseTask,
  account: string,
): Promise<NpmWebContextResult<StagedPackagesContext>> {
  return await readNpmWebContext(
    task,
    `/settings/${encodeURIComponent(account)}/packages`,
    ctx =>
      Value.Check(StagedPackagesContextSchema, ctx)
        ? (ctx as StagedPackagesContext)
        : undefined,
  )
}

export async function readNpmProfilePackagesContext(
  task: BrowseTask,
  account: string,
): Promise<NpmWebContextResult<ProfileContext>> {
  return await readNpmWebContext(
    task,
    `/~${encodeURIComponent(account)}`,
    ctx =>
      Value.Check(ProfileContextSchema, ctx)
        ? (ctx as ProfileContext)
        : undefined,
  )
}

export async function readNpmAccountPostureContext(
  task: BrowseTask,
  account: string,
): Promise<NpmWebContextResult<AccountPosture>> {
  return await readNpmWebContext(
    task,
    `/settings/${encodeURIComponent(account)}/tfa`,
    ctx => readAccountPosture(redactContext(ctx)),
  )
}

export async function main(): Promise<number> {
  const args = getScriptArgs().filter(a => a !== '--json')
  const mode = args[0]
  const target = args[1]
  if (
    !target ||
    (mode !== 'access' &&
      mode !== 'staged' &&
      mode !== 'profile' &&
      mode !== 'posture')
  ) {
    console.error(
      'Usage: node web-context.mts <access|staged|profile|posture> <pkg|account> [--json]',
    )
    return 1
  }
  const targetUrl =
    mode === 'access'
      ? `${NPM_ORIGIN}/package/${encodeURIComponent(target)}/access`
      : mode === 'staged'
        ? `${NPM_ORIGIN}/settings/${encodeURIComponent(target)}/packages`
        : mode === 'posture'
          ? `${NPM_ORIGIN}/settings/${encodeURIComponent(target)}/tfa`
          : `${NPM_ORIGIN}/~${encodeURIComponent(target)}`
  const task = await openBrowseTask({
    allowedOrigins: [NPM_ORIGIN],
    group: 'npm-web-context',
    targetUrl,
  })
  try {
    const result =
      mode === 'access'
        ? await readNpmAccessContext(task, target)
        : mode === 'staged'
          ? await readNpmStagedPackagesContext(task, target)
          : mode === 'posture'
            ? await readNpmAccountPostureContext(task, target)
            : await readNpmProfilePackagesContext(task, target)
    console.log(JSON.stringify(result, null, 2))
    return result.state === 'ok' ? 0 : 1
  } finally {
    await task.close().catch(() => undefined)
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Read npmjs.com window.__context__ / x-spiferack: 1 payloads for access, staged, or profile pages',
  help: 'Usage: node web-context.mts <access|staged|profile> <pkg|account> [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  void runMain(main, SCRIPT_META)
}
