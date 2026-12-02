import { parseArgs } from 'node:util'
import { configureVowenTokenSource } from '../auth/socket/setup.mts'
import { resolveVowenApiToken } from '../auth/socket/token.mts'
import type { VowenTokenResolution } from '../auth/socket/token.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { getScriptArgs } from '../process/script-output.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export function parseVowenTokenSetupArguments(args: string[]) {
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        source: { type: 'string' },
        account: { type: 'string' },
        realm: { type: 'string' },
        'op-account': { type: 'string' },
        'op-reference': { type: 'string' },
        refresh: { type: 'boolean' },
      },
    })
    if (values.source !== undefined && values.source !== 'one-password') {
      throw new Error()
    }
    const configuring = [
      values.source,
      values.account,
      values.realm,
      values['op-account'],
      values['op-reference'],
    ].some(value => value !== undefined)
    if (
      configuring &&
      (!values.source ||
        !values.account ||
        !values.realm ||
        !values['op-account'] ||
        !values['op-reference'])
    ) {
      throw new Error()
    }
    return values
  } catch {
    throw new Error(
      'Vowen token setup arguments are invalid. Where: setup:security. Wanted an explicit provider account, realm, 1Password account, and source reference. Fix: run setup-all --help.',
    )
  }
}

export async function setupVowenToken(
  options: {
    args?: string[] | undefined
    allowKeychainReadFallback?: boolean | undefined
  } = {},
): Promise<VowenTokenResolution> {
  const rawArgs = options.args ?? getScriptArgs()
  const args = parseVowenTokenSetupArguments(rawArgs)
  const expectedBindingId = args.source
    ? await configureVowenTokenSource({
        account: args.account!,
        realm: args.realm!,
        opAccount: args['op-account']!,
        opReference: args['op-reference']!,
      })
    : undefined
  const tokenOptions = {
    allowOnePassword: true,
    expectedBindingId,
    refresh: args.refresh === true,
    ...(args.refresh || args.source ? { env: {} } : {}),
  }
  let result = await resolveVowenApiToken(tokenOptions)
  if (
    !result.token &&
    (result.reason === 'keychain-read-failed' ||
      result.reason === 'keychain-readback-failed' ||
      result.reason === 'keychain-write-failed') &&
    options.allowKeychainReadFallback === true
  ) {
    result = await resolveVowenApiToken({
      ...tokenOptions,
      allowKeychain: false,
    })
  }
  if (!result.token) {
    const fix =
      result.reason === 'one-password-auth-pending'
        ? 'approve the pending 1Password request, then rerun setup once'
        : 'unlock the Keychain or configure the selected 1Password source'
    throw new Error(
      `Vowen token setup did not resolve a credential. Where: setup:security. Saw ${result.reason ?? 'credential-unavailable'}. Fix: ${fix}.`,
    )
  }
  return result
}

export async function main() {
  const result = await setupVowenToken()
  return { __proto__: null, data: { source: result.source }, exitCode: 0 }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'cache the selected Vowen 1Password credential in its scoped managed Keychain binding',
  help: 'Usage: pnpm run setup:security [--refresh] [--source one-password --account <provider-account> --realm <organization> --op-account <account-id> --op-reference op://<vault-id>/<item-id>/<field-id>]\nAn existing selection uses Keychain first. Missing cached values read only the bound 1Password field. Setup preserves other identities and source items.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
