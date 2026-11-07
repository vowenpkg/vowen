import process from 'node:process'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'

import { authorizeOnePasswordTerminal } from '@fleet/lib-stable/secrets/one-password'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import { withOnePasswordRead } from '../auth/one-password/request.mts'
import { CredentialOperationError } from '../auth/operation-error.mts'

import { writeCredentialOtpBinding } from '../auth/otp/bindings.mts'
import { probeOnePasswordReadiness } from '../auth/one-password/readiness.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { getScriptArgs, getScriptLogger } from '../process/script-output.mts'
import type { ScriptResult } from '../process/script-result.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

export const SCRIPT_META: ScriptMeta = {
  describe: 'Authorize the current terminal through the 1Password desktop app.',
  help: 'Usage: pnpm run setup:1password --account <account-address-or-id> [--bind-otp]\nRun in a terminal with 1Password unlocked. Approve terminal access. Add --bind-otp to bind one GitHub OTP item to its exact username.',
  json: 'result',
}

export function parseOnePasswordAccount(argv: string[]): string {
  let account: string | undefined
  try {
    const { values } = parseArgs({
      args: argv,
      allowPositionals: false,
      strict: true,
      options: {
        account: { type: 'string' },
        'bind-otp': { type: 'boolean', default: false },
      },
    })
    account = values.account
  } catch {
    throw new Error(
      '1Password setup accepts --account <account-address-or-id>. Check the setup:1password arguments.',
    )
  }
  if (!account) {
    throw new Error(
      '1Password setup requires an account. Run setup:1password --account <account-address-or-id> from an attached terminal.',
    )
  }
  return account
}

async function runOpJson(
  args: string[],
): Promise<Record<string, unknown> | unknown[]> {
  const accountIndex = args.indexOf('--account')
  return await withOnePasswordRead(
    accountIndex < 0 ? '' : (args[accountIndex + 1] ?? ''),
    args,
    async () => {
      let result: ReturnType<typeof spawnSync>
      try {
        result = spawnSync('op', args, {
          encoding: 'utf8',
          stdio: 'pipe',
          stdioString: true,
          timeout: 15_000,
        })
      } catch {
        throw new CredentialOperationError('one-password-auth-pending')
      }
      if (result.status !== 0 || typeof result.stdout !== 'string') {
        throw new CredentialOperationError('one-password-auth-pending')
      }
      try {
        const value: unknown = JSON.parse(result.stdout)
        if (
          typeof value !== 'object' ||
          value === null ||
          (!Array.isArray(value) &&
            Object.getPrototypeOf(value) !== Object.prototype)
        ) {
          throw new Error()
        }
        return value as Record<string, unknown> | unknown[]
      } catch {
        throw new Error('1Password returned invalid account metadata.')
      }
    },
    { resultKind: 'json' },
  )
}

function records(
  value: Record<string, unknown> | unknown[],
): Array<Record<string, unknown>> {
  const entries = Array.isArray(value) ? value : value['items']
  if (!Array.isArray(entries)) {
    throw new Error('1Password returned an invalid selection list.')
  }
  return entries.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  )
}

async function chooseRecord(
  prompt: ReturnType<typeof createInterface>,
  title: string,
  choices: ReadonlyArray<Record<string, unknown>>,
  label: (choice: Record<string, unknown>) => string,
): Promise<Record<string, unknown>> {
  if (choices.length === 0) {
    throw new Error(`1Password has no ${title.toLowerCase()} to select.`)
  }
  for (let index = 0, { length } = choices; index < length; index += 1) {
    logger.log(`${index + 1}. ${label(choices[index]!)}`)
  }
  const response = await prompt.question(`${title} [1-${choices.length}]: `)
  const index = Number(response) - 1
  if (!Number.isSafeInteger(index) || index < 0 || index >= choices.length) {
    throw new Error(`Select one listed ${title.toLowerCase()}.`)
  }
  return choices[index]!
}

function itemMatchesIdentity(
  item: Record<string, unknown>,
  fields: ReadonlyArray<Record<string, unknown>>,
  subject: string,
  realm: string,
): boolean {
  const hasSubject = fields.some(
    field =>
      (field['purpose'] === 'USERNAME' ||
        String(field['label']).toLowerCase() === 'username') &&
      field['value'] === subject,
  )
  const urls = item['urls']
  const hasRealm =
    Array.isArray(urls) &&
    urls.some(entry => {
      if (typeof entry !== 'object' || entry === null) {
        return false
      }
      const href = (entry as Record<string, unknown>)['href']
      try {
        return typeof href === 'string' && new URL(href).origin === realm
      } catch {
        return false
      }
    })
  return hasSubject && hasRealm
}

async function promptOtpIdentity(
  prompt: ReturnType<typeof createInterface>,
): Promise<{ provider: string; realm: string; subject: string }> {
  const provider = (await prompt.question('Provider key (github): ')).trim()
  const realmInput = (
    await prompt.question('Provider origin (https://github.com): ')
  ).trim()
  const subject = (await prompt.question('Exact provider username: ')).trim()
  let realm: string
  try {
    const url = new URL(realmInput)
    if (url.protocol !== 'https:' || url.origin !== realmInput) {
      throw new Error()
    }
    realm = url.origin
  } catch {
    throw new Error('Provider origin must be one exact HTTPS origin.')
  }
  if (provider !== 'github' || realm !== 'https://github.com' || !subject) {
    throw new Error(
      'OTP binding currently supports one exact GitHub account on github.com.',
    )
  }
  return { provider, realm, subject }
}

async function resolveOnePasswordAccountId(account: string): Promise<string> {
  const rows = records(await runOpJson(['account', 'list', '--format', 'json']))
  const matches = rows.filter(row =>
    ['accountUuid', 'url', 'email', 'shorthand'].some(
      key => row[key] === account,
    ),
  )
  const accountId = String(matches[0]?.['accountUuid'] ?? '')
  if (matches.length !== 1 || !accountId) {
    throw new Error('The selected 1Password account did not resolve uniquely.')
  }
  return accountId
}

async function chooseOtpBindingItem(
  prompt: ReturnType<typeof createInterface>,
  accountId: string,
  subject: string,
  realm: string,
): Promise<{ vaultId: string; itemId: string; fieldId: string }> {
  const vaults = records(
    await runOpJson([
      'vault',
      'list',
      '--account',
      accountId,
      '--format',
      'json',
    ]),
  )
  const vault = await chooseRecord(prompt, 'Vault', vaults, choice =>
    String(choice['name'] ?? choice['id'] ?? 'unnamed vault'),
  )
  const vaultId = String(vault['id'] ?? '')
  if (!vaultId) {
    throw new Error('The selected 1Password vault has no stable identifier.')
  }
  const items = records(
    await runOpJson([
      'item',
      'list',
      '--vault',
      vaultId,
      '--account',
      accountId,
      '--format',
      'json',
    ]),
  )
  const item = await chooseRecord(prompt, 'Login item', items, choice =>
    String(choice['title'] ?? choice['id'] ?? 'unnamed item'),
  )
  const itemId = String(item['id'] ?? '')
  if (!itemId) {
    throw new Error('The selected 1Password item has no stable identifier.')
  }
  const itemValue = await runOpJson([
    'item',
    'get',
    itemId,
    '--vault',
    vaultId,
    '--account',
    accountId,
    '--format',
    'json',
  ])
  if (Array.isArray(itemValue)) {
    throw new Error('The selected 1Password item metadata is invalid.')
  }
  const fields = Array.isArray(itemValue['fields'])
    ? itemValue['fields'].filter(
        (field): field is Record<string, unknown> =>
          typeof field === 'object' && field !== null && !Array.isArray(field),
      )
    : []
  if (!itemMatchesIdentity(itemValue, fields, subject, realm)) {
    throw new Error(
      'The selected item username or website does not match the provider identity.',
    )
  }
  const otpFields = fields.filter(field =>
    ['OTP', 'TOTP'].includes(String(field['type']).toUpperCase()),
  )
  if (otpFields.length !== 1) {
    throw new Error(
      'The selected 1Password item must contain exactly one OTP field.',
    )
  }
  const fieldId = String(otpFields[0]!['id'] ?? '')
  if (!fieldId) {
    throw new Error('The selected OTP field has no stable identifier.')
  }
  return { vaultId, itemId, fieldId }
}

async function bindOtpItem(account: string): Promise<void> {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    const { provider, realm, subject } = await promptOtpIdentity(prompt)
    const accountId = await resolveOnePasswordAccountId(account)
    const item = await chooseOtpBindingItem(prompt, accountId, subject, realm)
    await writeCredentialOtpBinding({
      provider,
      realm,
      subject,
      accountId,
      ...item,
    })
    logger.log(`Saved the exact ${provider} OTP binding for ${subject}.`)
  } finally {
    prompt.close()
  }
}

export async function main(
  options: { argv?: string[] | undefined } = {},
): Promise<ScriptResult> {
  const argv = options.argv ?? getScriptArgs()
  const account = parseOnePasswordAccount(getScriptArgs({ argv }))
  const { values } = parseArgs({
    args: getScriptArgs({ argv }),
    allowPositionals: false,
    strict: true,
    options: {
      account: { type: 'string' },
      'bind-otp': { type: 'boolean', default: false },
    },
  })
  const readiness = await probeOnePasswordReadiness(account)
  if (
    readiness !== 'ready' &&
    readiness !== 'cli-unavailable' &&
    process.stdin.isTTY &&
    process.stderr.isTTY
  ) {
    logger.log(
      'If 1Password requests CLI access, choose "Authorize with Touch ID". I cannot supply your biometric authentication.',
    )
  }
  const result =
    readiness === 'ready'
      ? { status: 'authorized' as const }
      : readiness === 'cli-unavailable'
        ? { status: 'cli-unavailable' as const }
        : await withOnePasswordRead(
            account,
            ['terminal-authorize'],
            async (): Promise<
              Awaited<ReturnType<typeof authorizeOnePasswordTerminal>>
            > => {
              const authorization = await authorizeOnePasswordTerminal({
                account,
                timeoutMs: 60_000,
              })
              if (
                authorization.status === 'authorization-failed' ||
                authorization.status === 'timed-out'
              ) {
                throw new CredentialOperationError('one-password-auth-pending')
              }
              return authorization
            },
            { resultKind: 'authorization' },
          )
  switch (result.status) {
    case 'authorized':
      if (values['bind-otp']) {
        await bindOtpItem(account)
      }
      return { exitCode: 0, data: result }
    case 'not-interactive':
      logger.error(
        '1Password setup needs an attached terminal. Run this command from iTerm2 or another terminal application.',
      )
      break
    case 'cli-unavailable':
      logger.error(
        '1Password CLI is unavailable on PATH. Install the op executable and retry setup.',
      )
      break
    case 'timed-out':
      logger.error(
        '1Password CLI approval timed out. Approve terminal access in 1Password, then retry setup.',
      )
      break
    case 'authorization-failed':
      logger.error(
        '1Password terminal authorization failed. Check desktop CLI integration and approve terminal access before retrying.',
      )
      break
  }
  return { exitCode: 1, data: result }
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
