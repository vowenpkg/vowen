import { format } from 'node:util'

import { getDefaultLogger as getHookLogger } from '../../../../../../../template/base/universal/.git-hooks/_shared/runtime.mts'

interface SkillLogger {
  debug(...args: unknown[]): SkillLogger
  error(...args: unknown[]): SkillLogger
  fail(...args: unknown[]): SkillLogger
  group(...label: unknown[]): SkillLogger
  groupEnd(): SkillLogger
  info(...args: unknown[]): SkillLogger
  log(...args: unknown[]): SkillLogger
  substep(...args: unknown[]): SkillLogger
  success(...args: unknown[]): SkillLogger
  warn(...args: unknown[]): SkillLogger
}

let defaultLogger: SkillLogger | undefined

export function getDefaultLogger(): SkillLogger {
  if (defaultLogger === undefined) {
    defaultLogger = createSkillLogger()
  }
  return defaultLogger
}

function createSkillLogger(): SkillLogger {
  const hookLogger = getHookLogger()
  let indentation = ''
  const logger: SkillLogger = {
    debug(...args) {
      hookLogger.debug(`${indentation}${format(...args)}`)
      return logger
    },
    error(...args) {
      hookLogger.error(`${indentation}${format(...args)}`)
      return logger
    },
    fail(...args) {
      hookLogger.fail(`${indentation}${format(...args)}`)
      return logger
    },
    group(...label) {
      if (label.length > 0) {
        logger.log(...label)
      }
      indentation += '  '
      return logger
    },
    groupEnd() {
      indentation = indentation.slice(0, -2)
      return logger
    },
    info(...args) {
      hookLogger.info(`${indentation}${format(...args)}`)
      return logger
    },
    log(...args) {
      console.log(`${indentation}${format(...args)}`)
      return logger
    },
    substep(...args) {
      hookLogger.substep(`${indentation}${format(...args)}`)
      return logger
    },
    success(...args) {
      hookLogger.success(`${indentation}${format(...args)}`)
      return logger
    },
    warn(...args) {
      hookLogger.warn(`${indentation}${format(...args)}`)
      return logger
    },
  }
  return logger
}
