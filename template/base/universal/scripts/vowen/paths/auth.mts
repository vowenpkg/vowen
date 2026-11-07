import path from 'node:path'
import os from 'node:os'
import process from 'node:process'

import { getFleetAppStateDir as getKeelAppStateDir } from '@fleet/lib-stable/paths/socket'

export function credentialProfileDirectory(): string {
  return getKeelAppStateDir('credentials')
}

export interface CredentialProfileLockOptions {
  readonly profilePath?: string | undefined
}

export function credentialProfileLockPath(
  options: CredentialProfileLockOptions = {},
): string {
  const profilePath = options.profilePath ?? credentialProfilePath()
  return `${profilePath}.lock`
}

export function credentialMigrationDirectory(): string {
  return path.join(credentialProfileDirectory(), 'migrations')
}

export function credentialMigrationPath(operationId: string): string {
  if (!/^[a-f0-9]{64}$/u.test(operationId)) {
    throw new Error(
      'Credential migration operation ID is invalid. Where: credential migration path. Saw an invalid operation ID. Fix: use the canonical 64-character hexadecimal operation ID.',
    )
  }
  return path.join(credentialMigrationDirectory(), `${operationId}.json`)
}

export function credentialBindingLockPath(bindingId: string): string {
  if (!/^[a-f0-9]{64}$/u.test(bindingId)) {
    throw new Error(
      'Credential binding ID is invalid. Where: credential lock path. Saw an invalid binding ID. Fix: use the canonical 64-character hexadecimal binding ID.',
    )
  }
  return path.join(credentialProfileDirectory(), 'locks', `${bindingId}.json`)
}

export function credentialProfilePath(): string {
  return path.join(credentialProfileDirectory(), 'profile.json')
}

export function credentialKeychainAttentionPath(): string {
  return path.join(credentialProfileDirectory(), 'keychain-attention.json')
}

export function credentialKeychainPromptIpcDirectory(): string {
  return path.join(
    os.tmpdir(),
    `socket-keychain-prompt-${process.getuid?.() ?? process.pid}`,
  )
}

export function credentialKeychainPromptKeelPath(): string {
  return path.join(credentialKeychainPromptIpcDirectory(), 'coordinator.sock')
}

export function credentialOtpBindingsPath(): string {
  return path.join(credentialProfileDirectory(), 'otp-bindings.json')
}

export function credentialOnePasswordSourcePath(bindingId: string): string {
  if (!/^[a-f0-9]{64}$/u.test(bindingId)) {
    throw new Error(
      'Credential source binding is invalid. Where: credential source path. Saw an invalid binding ID. Fix: select a catalog binding before source setup.',
    )
  }
  return path.join(
    credentialProfileDirectory(),
    'one-password',
    `${bindingId}.json`,
  )
}
