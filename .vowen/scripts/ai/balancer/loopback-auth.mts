import crypto from 'node:crypto'

import {
  clearCache,
  readSecret,
  writeSecret,
} from '../../auth/keychain/store.mts'

export const TYPESAFE_LOOPBACK_CAPABILITY_ACCOUNT =
  'typesafe-loopback-capability'
export const TYPESAFE_LOOPBACK_CAPABILITY_SERVICE = 'socket-vowen-offload'
export const TYPESAFE_LOOPBACK_CAPABILITY_BYTES = 32

export interface TypeSafeLoopbackCapabilityDependencies {
  readonly random?: ((size: number) => Buffer) | undefined
  readonly read?: typeof readSecret | undefined
  readonly write?: typeof writeSecret | undefined
}

export function isTypeSafeLoopbackCapability(
  value: string | undefined,
): value is string {
  return (
    value !== undefined &&
    value.length === TYPESAFE_LOOPBACK_CAPABILITY_BYTES * 2 &&
    /^[0-9a-f]+$/u.test(value)
  )
}

export async function readTypeSafeLoopbackCapability(
  dependencies: TypeSafeLoopbackCapabilityDependencies = {},
): Promise<string | undefined> {
  const { read = readSecret } = dependencies
  const value = await read({
    account: TYPESAFE_LOOPBACK_CAPABILITY_ACCOUNT,
    service: TYPESAFE_LOOPBACK_CAPABILITY_SERVICE,
  })
  return isTypeSafeLoopbackCapability(value) ? value : undefined
}

export async function installTypeSafeLoopbackCapability(
  dependencies: TypeSafeLoopbackCapabilityDependencies = {},
): Promise<void> {
  const {
    random = crypto.randomBytes,
    read = readSecret,
    write = writeSecret,
  } = dependencies
  const existing = await readTypeSafeLoopbackCapability({ read })
  if (existing !== undefined) {
    return
  }
  const value = random(TYPESAFE_LOOPBACK_CAPABILITY_BYTES).toString('hex')
  await write({
    account: TYPESAFE_LOOPBACK_CAPABILITY_ACCOUNT,
    service: TYPESAFE_LOOPBACK_CAPABILITY_SERVICE,
    value,
  })
  clearCache()
}
