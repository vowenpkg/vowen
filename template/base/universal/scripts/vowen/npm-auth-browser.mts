#!/usr/bin/env node
import { promises as fs } from 'node:fs'
import path from 'node:path'

import { runBrowserAuth } from './ai/browser/drive/run.mts'
import type { BrowserTask } from './ai/browser/bridge.mts'
import { npmAuthHelpText } from './ai/browser/drive/npmjs.com/auth/help-text.mts'
import { readNpmOnePasswordCredential } from './registry/npm/one-password-login.mts'
import { REPO_ROOT } from './paths.mts'
import { isMainModule } from './process/is-main-module.mts'
import { getScriptArgs } from './process/script-output.mts'
import { runMain } from './process/main/run.mts'
import type { ScriptMeta } from './process/main/run.mts'
import type { ScriptResult } from './process/script-result.mts'

const NPM_LOGIN_URL = 'https://www.npmjs.com/login'

export interface NpmAuthTarget {
  readonly account: string
  readonly organization: string
}

export interface ReadNpmAuthTargetOptions {
  readonly cwd?: string | undefined
}

export interface SetupNpmSignInOptions {
  readonly target?: NpmAuthTarget | undefined
}

export interface HandleNpmCredentialChallengeOptions {
  readonly readCredential?: typeof readNpmOnePasswordCredential | undefined
}

export interface NpmManifest {
  readonly config?:
    | {
        readonly npmAuth?:
          | {
              readonly account?: unknown | undefined
              readonly organization?: unknown | undefined
              readonly org?: unknown | undefined
            }
          | undefined
      }
    | undefined
  readonly name?: unknown | undefined
  readonly repository?:
    | { readonly url?: unknown | undefined }
    | string
    | undefined
}

export function resolveNpmAuthTarget(manifest: NpmManifest): NpmAuthTarget {
  const config = manifest.config?.npmAuth
  const account = typeof config?.account === 'string' ? config.account : ''
  const configuredOrg =
    typeof config?.organization === 'string'
      ? config.organization
      : typeof config?.org === 'string'
        ? config.org
        : ''
  const name = typeof manifest.name === 'string' ? manifest.name : ''
  const scope = name.startsWith('@') ? (name.slice(1).split('/')[0] ?? '') : ''
  return {
    account,
    organization: configuredOrg || scope,
  }
}

export async function readNpmAuthTarget(
  options: ReadNpmAuthTargetOptions = {},
): Promise<NpmAuthTarget> {
  const cwd = options.cwd ?? REPO_ROOT
  const source = await fs.readFile(path.join(cwd, 'package.json'), 'utf8')
  let manifest: NpmManifest
  try {
    manifest = JSON.parse(source) as NpmManifest
  } catch {
    throw new Error(
      'npm authentication target is invalid. Where: package.json. Saw malformed JSON; wanted the repository npm account and organization config. Fix: repair package.json and retry.',
    )
  }
  return resolveNpmAuthTarget(manifest)
}

export async function handleNpmCredentialChallenge(
  task: BrowserTask,
  username: string,
  challenge: 'otp' | 'password',
  options: HandleNpmCredentialChallengeOptions = {},
): Promise<boolean> {
  if (!username) {
    return false
  }
  const kind = challenge === 'otp' ? 'otp' : 'password'
  const readCredential = options.readCredential ?? readNpmOnePasswordCredential
  let value = await readCredential(username, kind)
  if (value) {
    try {
      const result = await task.action('npm.fill-login-credential', {
        kind,
        source: 'cli',
        username,
        value,
      })
      if (result['state'] === 'submitted') {
        return true
      }
      if (result['state'] === 'filled') {
        return false
      }
    } finally {
      value = undefined
    }
  }
  const result = await task.action('npm.fill-login-credential', {
    kind,
    source: 'extension',
    username,
  })
  return result['state'] === 'submitted'
}

export async function setupNpmSignIn(
  options: SetupNpmSignInOptions = {},
): Promise<string> {
  const resolvedTarget =
    options.target ?? (await readNpmAuthTarget({ cwd: REPO_ROOT }))
  const authInput = {
    account: resolvedTarget.account,
    org: resolvedTarget.organization,
  }
  const result = await runBrowserAuth({
    account: resolvedTarget.account || undefined,
    authCommand: 'npm:auth login',
    organization: resolvedTarget.organization || undefined,
    maxTransitionAttempts: 1,
    transitionDelayMs: 250,
    provider: 'npm',
    targetUrl: NPM_LOGIN_URL,
    taskName: 'npm-authentication',
    transitions: [
      {
        action: 'npm.advance-auth',
        input: authInput,
        step: 'account',
      },
    ],
    handleCredentialChallenge: (task, challenge) =>
      handleNpmCredentialChallenge(task, resolvedTarget.account, challenge),
    helpText: challenge => npmAuthHelpText(challenge, resolvedTarget.account),
    verify: async task => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const advanced = await task.action('npm.advance-auth', authInput)
        if (
          advanced['challenge'] === 'otp' ||
          advanced['challenge'] === 'password'
        ) {
          const submitted = await handleNpmCredentialChallenge(
            task,
            resolvedTarget.account,
            advanced['challenge'],
          )
          if (!submitted) {
            return false
          }
          continue
        }
        const verified = await task.action('npm.verify-auth', authInput)
        if (verified['verified'] === true) {
          return true
        }
        if (attempt < 5) {
          await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)))
        }
      }
      return false
    },
  })
  if (result.receipt.status !== 'completed') {
    throw new Error(
      `npm browser authentication ${result.receipt.status}. Where: Chrome AI Navigator. Saw an incomplete npm sign-in session; wanted a verified npm identity. Fix: rerun \`pnpm run npm:auth login\` and complete only the displayed challenge.`,
    )
  }
  return 'authenticated'
}

export async function main(): Promise<ScriptResult> {
  if (getScriptArgs().length > 0) {
    throw new Error(
      'npm browser authentication does not accept browser-selection flags',
    )
  }
  await setupNpmSignIn({})
  return { data: { authenticated: true }, exitCode: 0 }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'authenticates npm in one bounded Chrome AI Navigator session using repository account configuration',
  help: 'Usage: pnpm run npm:auth:browser',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
