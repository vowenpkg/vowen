import { installChildTeardown } from '../../process/lifecycle.mts'
import type { ActionsLockMode } from './actions-lock.mts'
import { runActionsLockCommand } from './actions-lock.mts'

export async function runActionsLockMain(mode: ActionsLockMode) {
  installChildTeardown()
  return runActionsLockCommand(mode)
}
