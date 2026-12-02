import os from 'node:os'

import {
  detectSparkle,
  disableSparkle,
  SPARKLE_APPS,
} from '../../../../../packages/ai/catalog/hooks/vowen/_shared/sparkle-auto-update.mts'

export type PromptLogger = {
  warn: (...args: [message: unknown, ...args: unknown[]]) => void
}

export function disableSparkleAutoUpdate(operatorLogger: PromptLogger): void {
  if (os.platform() !== 'darwin') return
  for (const app of SPARKLE_APPS) {
    const before = detectSparkle(app)
    if (before.state === 'absent' || before.state === 'disabled') continue
    if (!disableSparkle(app)) {
      operatorLogger.warn(
        `  Failed to disable ${app.name} Sparkle auto-update; run manually: ` +
          `defaults write ${app.domain} SUEnableAutomaticChecks -bool false`,
      )
    }
  }
}
