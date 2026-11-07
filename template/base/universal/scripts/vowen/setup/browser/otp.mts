#!/usr/bin/env node
/**
 * @file Inspect browser OTP prompts and check approved Keel OTP sources.
 */

import { parseArgs } from 'node:util'
import {
  readCredentialOtpBinding,
  readCredentialOtpCode,
} from '../../auth/otp/bindings.mts'
import {
  discoverCredentialOtpBinding,
  verifyCredentialOtpBinding,
} from '../../auth/otp/discovery.mts'
import { mcpBrowserAuthOriginAllowed } from '../../ai/browser/bridge/protocol.mts'
import type { BrowserBridgeResponse } from '../../ai/browser/bridge/protocol.mts'
import {
  browserOtpBinding,
  browserOtpInspectionIdentity,
} from '../../ai/browser/bridge/otp.mts'

import { sendBrowserBridgeRequest } from '../../ai/browser/bridge/transport.mts'
import { verifyBrowserBridgeInstallation } from '../../ai/browser/bridge/installation.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'

type OtpOperation = 'session.otp-inspect' | 'session.otp-submit'

async function verifiedSourceFingerprint(): Promise<string> {
  const installation = await verifyBrowserBridgeInstallation()
  if (!installation.valid || !installation.sourceFingerprint) {
    throw new Error(
      'Browser bridge installation is invalid. Where: ai:drive:otp. Saw: no verified source fingerprint; wanted a current installed generation. Fix: run `pnpm run ai:drive:setup`, then retry.',
    )
  }
  return installation.sourceFingerprint
}

async function runOtpOperation(
  operation: OtpOperation,
  fingerprint: string,
  config: {
    provider: string
    realm: string
    sessionId: string
    sessionRevision: number
  },
): Promise<Record<string, unknown>> {
  const status = await sendBrowserBridgeRequest({
    operation: 'browser.status',
    sourceFingerprint: fingerprint,
  })
  const browserIds = status.result?.['browserIds']
  if (
    !status.ok ||
    !Array.isArray(browserIds) ||
    browserIds.length !== 1 ||
    typeof browserIds[0] !== 'string'
  ) {
    throw new Error(
      'OTP browser is ambiguous. Where: ai:drive:otp. Saw no unique connected browser; wanted one browser. Fix: connect one Keel browser, then retry.',
    )
  }
  const context = { __proto__: null, ...config }
  const browserId = browserIds[0]
  const inspected = await sendBrowserBridgeRequest({
    operation: 'session.otp-inspect',
    payload: { browserId, provider: context.provider, realm: context.realm },
    sessionId: context.sessionId,
    sessionRevision: context.sessionRevision,
    sourceFingerprint: fingerprint,
  })
  if (!inspected.ok) {
    throw new Error(inspected.error?.message ?? 'Bridge request failed.')
  }
  if (operation === 'session.otp-inspect') {
    return inspected.result ?? {}
  }
  return submitInspectedOtp(inspected, browserId, fingerprint, context)
}

async function submitInspectedOtp(
  inspected: BrowserBridgeResponse,
  browserId: string,
  fingerprint: string,
  config: {
    provider: string
    realm: string
    sessionId: string
    sessionRevision: number
  },
): Promise<Record<string, unknown>> {
  const context = { __proto__: null, ...config }
  const identity = browserOtpInspectionIdentity(context, inspected)
  if (!identity || identity.realm !== context.realm) {
    return { __proto__: null, state: 'attended' }
  }
  const binding = await browserOtpBinding(identity, 'mcp:auth')
  if (!binding) {
    return { __proto__: null, state: 'attended' }
  }
  let otp: string | undefined
  try {
    otp = await readCredentialOtpCode(binding)
    if (!otp) {
      return { __proto__: null, state: 'attended' }
    }
    const submitted = await sendBrowserBridgeRequest({
      operation: 'session.otp-submit',
      payload: { browserId, ...identity, otp },
      sessionId: context.sessionId,
      sessionRevision: inspected.sessionRevision ?? context.sessionRevision,
      sourceFingerprint: fingerprint,
    })
    return {
      __proto__: null,
      state:
        submitted.ok && submitted.result?.['state'] === 'submitted'
          ? 'submitted'
          : 'attended',
    }
  } finally {
    otp = undefined
  }
}

export async function main(): Promise<Record<string, unknown>> {
  const args = getScriptArgs()
  if (args[0] === 'source-check') {
    return browserOtpSourceCheck(args.slice(1))
  }
  if (!['inspect', 'submit'].includes(args[0] ?? '')) {
    throw new Error(
      `OTP command is invalid. Where: ai:drive:otp. Saw: ${args.join(' ') || 'no command'}; wanted inspect or submit. Fix: run \`pnpm run ai:drive:otp submit\`.`,
    )
  }
  const context = parseOtpContext(args.slice(1))
  const fingerprint = await verifiedSourceFingerprint()
  const operation: OtpOperation =
    args[0] === 'inspect' ? 'session.otp-inspect' : 'session.otp-submit'
  return runOtpOperation(operation, fingerprint, context)
}

function parseOtpContext(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      provider: { type: 'string' },
      realm: { type: 'string' },
      'session-id': { type: 'string' },
      'session-revision': { type: 'string' },
    },
  })
  const provider = values.provider
  const realm = values.realm
  const sessionId = values['session-id']
  const revisionText = values['session-revision']
  const sessionRevision = Number(revisionText)
  if (
    positionals.length ||
    !provider ||
    !realm ||
    !sessionId ||
    sessionId.length > 128 ||
    !revisionText ||
    !/^\d+$/u.test(revisionText) ||
    !Number.isSafeInteger(sessionRevision) ||
    (!(provider === 'github' && realm === 'https://github.com') &&
      !mcpBrowserAuthOriginAllowed(provider, realm))
  ) {
    throw new Error(
      'OTP context is missing or invalid. Where: ai:drive:otp. Saw incomplete session identity; wanted an approved provider, realm, session ID, and revision. Fix: pass --provider, --realm, --session-id, and --session-revision from the active browser task.',
    )
  }
  return {
    __proto__: null,
    provider,
    realm,
    sessionId,
    sessionRevision,
  }
}

export async function browserOtpSourceCheck(
  args: string[],
): Promise<Record<string, unknown>> {
  let values: {
    provider?: string | undefined
    realm?: string | undefined
    subject?: string | undefined
  }
  try {
    values = parseArgs({
      args,
      options: {
        provider: { type: 'string' },
        realm: { type: 'string' },
        subject: { type: 'string' },
      },
      strict: true,
    }).values
  } catch {
    throw new Error(
      'OTP source check is invalid. Where: ai:drive:otp source-check. Saw: invalid flags; wanted provider, realm, and subject. Fix: use the documented flags.',
    )
  }
  const { provider, realm, subject } = values
  if (
    !provider ||
    !realm ||
    !subject ||
    subject.length > 512 ||
    /[\u0000-\u001f\u007f]/u.test(subject) ||
    !(
      (provider === 'github' && realm === 'https://github.com') ||
      mcpBrowserAuthOriginAllowed(provider, realm)
    )
  ) {
    throw new Error(
      'OTP source check is invalid. Where: ai:drive:otp source-check. Saw: missing identity or an unapproved realm; wanted a registered provider and exact account. Fix: use the documented flags.',
    )
  }
  const identity = { provider, realm, subject }
  const saved = await readCredentialOtpBinding(identity).catch(() => undefined)
  const binding =
    saved && (await verifyCredentialOtpBinding(saved))
      ? saved
      : await discoverCredentialOtpBinding(identity)
  let code: string | undefined
  try {
    code = binding ? await readCredentialOtpCode(binding) : undefined
    return {
      __proto__: null,
      status: code ? 'available' : 'unavailable',
      sourceMatch: Boolean(binding),
    }
  } finally {
    code = undefined
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'inspects browser OTP prompts or checks approved Keel OTP availability',
  help: 'Usage: pnpm run ai:drive:otp <inspect|submit> --provider <provider> --realm <origin> --session-id <active-session> --session-revision <revision>\n       pnpm run ai:drive:otp source-check --provider <provider> --realm <origin> --subject <account>',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(
    async () => ({ __proto__: null, exitCode: 0, data: await main() }),
    SCRIPT_META,
  )
}
