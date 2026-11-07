/*
 * @file Reads the npm account-settings inventory through a signed-in browser
 *   session, redacting every payload as it arrives.
 *
 *   The settings pages are session-only: no registry credential can see the
 *   staged queue or the 2FA device inventory, so the read goes
 *   through an attended browser-bridge task. The session and human-verification PAUSE come
 *   from the browser bridge — this file adds no launch logic of its own,
 *   and never retries into a bot challenge.
 *
 *   The sweep is cumulative rather than a fixed list: the profile page's own
 *   `memberships` decide which org pages are read next, so the inventory
 *   follows the account instead of a hard-coded roster that drifts.
 *
 *   The bridge omits credential fields before returning each payload.
 *   `redactContext` applies a second filter and rejects any credential-shaped
 *   value that reaches this boundary after a vendor response changes.
 *
 *   The browser I/O is isolated here; the pure catalog, redaction, and
 *   posture read live in `../inventory.mts` and are unit-tested there.
 */

import crypto from 'node:crypto'
import process from 'node:process'

import {
  parseInventoryOptions,
  runInventorySnapshotOptions,
} from './options.mts'

import { validateSettingsContext } from '../../account-context-schema.mts'
import type { ContextValidation } from '../../account-context-schema.mts'
import type { AccountPosture } from '../inventory.mts'
import { collectNpmInventory } from './collect.mts'
import { inventoryPrincipal } from './projection.mts'
import type {
  InventoryRequest,
  InventoryResponse,
  NpmInventoryResult,
} from './types.mts'
export { inventoryFindings } from './collect.mts'
import { withBrowserTask } from '../../../../ai/browser/bridge.mts'
import type { BrowserTask } from '../../../../ai/browser/bridge.mts'
import { logger } from '../../../shared.mts'
import { isMainModule } from '../../../../process/is-main-module.mts'
import { runMain } from '../../../../process/main/run.mts'
import type { ScriptMeta } from '../../../../process/main/run.mts'

const NPM_ORIGIN = 'https://www.npmjs.com'

/**
 * One swept page's result. `context` is present only on a clean read.
 */
export interface InventoryEntry {
  readonly __proto__: null
  context?: Record<string, unknown> | undefined
  error?: string | undefined
  id: string
  status: number
  url: string
  /**
   * How the payload measured against its page's schema. Absent on a failed
   * read, since there was no payload to check.
   */
  validation?: ContextValidation | undefined
}

/**
 * The whole sweep. `findings` names what an operator should act on.
 */
export interface AccountInventory {
  account: string
  collectedAt: string
  profileId: string
  entries: InventoryEntry[]
  findings: string[]
  posture: AccountPosture | undefined
  state?: NpmInventoryResult['state'] | undefined
  pending?: InventoryRequest[] | undefined
}

async function readInventoryPage(
  task: BrowserTask,
  request: InventoryRequest,
): Promise<InventoryResponse> {
  let result = await task.action('npm.account.read-page', {
    account: request.account,
    pageId: request.pageId,
  })
  if (result['state'] === 'challenge') {
    const { outcome } = await task.help(
      `Complete npm human verification for ${request.pageId}, then choose Completed.`,
    )
    if (outcome === 'completed') {
      result = await task.action('npm.account.read-page', {
        account: request.account,
        pageId: request.pageId,
      })
    }
  }
  const state = result['state']
  return {
    state:
      state === 'auth' ||
      state === 'challenge' ||
      state === 'ok' ||
      state === 'rate-limited'
        ? state
        : 'error',
    status: typeof result['status'] === 'number' ? result['status'] : 0,
    context: result['context'],
    principal: inventoryPrincipal(result['principal']),
    authenticatedAccount: inventoryPrincipal(result['authenticatedAccount']),
    complete:
      typeof result['complete'] === 'boolean' ? result['complete'] : undefined,
    recognized:
      typeof result['recognized'] === 'boolean'
        ? result['recognized']
        : undefined,
  }
}

export async function readAccountInventory(
  options?: { quiet?: boolean | undefined } | undefined,
): Promise<AccountInventory> {
  return await withBrowserTask(
    { targetUrl: `${NPM_ORIGIN}/settings/`, taskName: 'npm-account-inventory' },
    async task => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const result = await task.action('npm.advance-auth', {
          account: '',
          org: '',
        })
        if (result['state'] === 'identified' || result['challenge']) {
          break
        }
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      return collectAccountInventory(task, options)
    },
  )
}

export async function collectAccountInventory(
  task: BrowserTask,
  options?: { quiet?: boolean | undefined } | undefined,
): Promise<AccountInventory> {
  const opts = { __proto__: null, ...options } as typeof options
  let firstProfile: InventoryResponse | undefined
  let firstIdentity = true
  const collected = await collectNpmInventory({
    identity: async () => {
      const response = await readInventoryPage(task, {
        pageId: 'profile',
        account: 'self',
      })
      if (firstIdentity) {
        firstProfile = response
        firstIdentity = false
      }
      return response.state === 'ok' ? response.authenticatedAccount : undefined
    },
    now: Date.now,
    transport: async request => {
      const response =
        firstProfile && request.pageId === 'profile'
          ? firstProfile
          : await readInventoryPage(task, request)
      firstProfile = undefined
      if (!opts?.quiet) {
        logger.log(`Read ${request.pageId} for ${request.account}.`)
      }
      return response
    },
  })
  return {
    ...collected,
    entries: collected.entries.map(entry => ({
      __proto__: null,
      ...entry,
      validation: validateSettingsContext(entry.id, entry.context),
    })),
    profileId: crypto.createHash('sha256').update(task.browserId).digest('hex'),
  }
}

// Print the sweep. `--json` emits the redacted inventory for a consumer;
// the default prints the posture and findings for a human.
async function main(): Promise<void> {
  const options = parseInventoryOptions(process.argv.slice(2))
  const wantsJson = options.json ?? false
  const inventory = await readAccountInventory({ quiet: wantsJson })
  const comparison = await runInventorySnapshotOptions(inventory, options)
  if (wantsJson) {
    logger.log(
      JSON.stringify(
        comparison ? { inventory, comparison } : inventory,
        undefined,
        2,
      ),
    )
    return
  }
  if (comparison) {
    logger.log(JSON.stringify(comparison, undefined, 2))
  }
  logger.log('')
  logger.log(
    `npm account inventory for ${inventory.account || 'unknown account'} (${inventory.state})`,
  )
  for (const entry of inventory.entries) {
    const state = entry.error
      ? `FAILED — ${entry.error}`
      : `HTTP ${entry.status}`
    logger.log(`  ${entry.id}: ${state}`)
  }
  const { posture } = inventory
  if (posture) {
    logger.log('')
    logger.log(`  two-factor mode: ${posture.twoFactorMode ?? 'unknown'}`)
    logger.log(`  webauthn keys: ${posture.webauthnDeviceCount ?? 'unknown'}`)
    logger.log(`  audit log: ${posture.auditLogEnabled ?? 'unknown'}`)
    logger.log(
      `  staged publishing: ${posture.stagedPublishingEnabled ?? 'unknown'}`,
    )
    logger.log(`  org roles: ${posture.orgRoles.length}`)
  }
  if (inventory.findings.length) {
    logger.log('')
    logger.log('Findings:')
    for (const finding of inventory.findings) {
      logger.log(`  - ${finding}`)
    }
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'reads the npm account-settings inventory through a signed-in browser session, redacting every payload',
  help: `Usage: node scripts/vowen/registry/npm/account/inventory/read.mts [flags]

  --json  emit the redacted inventory as JSON instead of the human summary
  --snapshot <path>  save a redacted snapshot outside the checkout
  --compare <path>  compare a saved snapshot with the live collection`,
  json: 'native',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
