#!/usr/bin/env node
import { parseArgs } from 'node:util'

import { CI_CREDENTIAL_DEFINITIONS } from '../../auth/catalog.mts'
import { CI_SECRET_CREDENTIALS } from '../../github/ci/catalog.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { setupCredentials } from '../../setup/credentials.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'

export async function setupLocalCiSecrets(
  args: readonly string[],
  options: { setup?: typeof setupCredentials | undefined } = {},
): Promise<ScriptResult> {
  const { positionals, values } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: { list: { type: 'boolean' }, source: { type: 'string' } },
  })
  if (values.list && !positionals.length && values.source === undefined) {
    for (const secret of CI_SECRET_CREDENTIALS) {
      getScriptLogger().log(`${secret.name}: ${secret.purpose}`)
    }
    return { exitCode: 0, data: CI_SECRET_CREDENTIALS }
  }
  if (
    values.list ||
    !positionals.length ||
    (values.source !== undefined && values.source !== 'one-password')
  ) {
    throw new Error(
      'Local CI credential setup rejected its arguments. Wanted declared secret names and optional --source one-password. Fix: use setup:ci:local --list to list names.',
    )
  }
  const definitions = positionals.map(name => {
    const definition = CI_CREDENTIAL_DEFINITIONS.find(
      entry => entry.environment.name === name,
    )
    if (!definition) {
      throw new Error(
        'Local CI credential name is undeclared. Fix: choose a name from setup:ci:local --list.',
      )
    }
    return definition.definitionId
  })
  return await (options.setup ?? setupCredentials)([
    ...definitions,
    ...(values.source ? ['--source', values.source] : []),
  ])
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Select CI credential bindings through attended protected setup.',
  help: 'Usage: pnpm run setup:ci:local <SECRET_NAME...> [--source one-password] [--json]\nUse --list for declared names. All selected credentials activate together after verified imports. Source credentials remain unchanged.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => setupLocalCiSecrets(getScriptArgs()), SCRIPT_META)
}
