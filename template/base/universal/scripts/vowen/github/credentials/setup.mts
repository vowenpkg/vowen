import { parseArgs } from 'node:util'
import { mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { safeDelete } from '@fleet/lib-stable/fs/safe'

import { setupLocalCiSecrets } from '../../ci/local/setup.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import { getScriptArgs } from '../../process/script-output.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'
import { githubAppCredentialNames } from './util.mts'
import { mintLocalGithubAppToken } from './mint.mts'
import type { GithubCredentialRole } from './util.mts'

export async function inspectGithubAppInstallation(
  config: { role: GithubCredentialRole; repo: string },
  mint: typeof mintLocalGithubAppToken = mintLocalGithubAppToken,
): Promise<ScriptResult> {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'github-app-permissions-'),
  )
  try {
    const output = path.join(directory, 'installation.json')
    const exitCode = await mint({ ...config, output, inspectPermissions: true })
    if (exitCode !== 0)
      return { exitCode, data: { role: config.role, inspected: false } }
    const metadata = JSON.parse(await readFile(output, 'utf8'))
    return { exitCode: 0, data: { role: config.role, installation: metadata } }
  } catch {
    throw new Error(
      'App permission inspection failed. Where: protected installation reader. Saw unavailable metadata; wanted a completed read-only response. Fix: verify the selected App credential binding and retry.',
    )
  } finally {
    await safeDelete(directory)
  }
}

export async function setupGithubAppCredentials(
  argv: readonly string[],
  options: {
    setup?: typeof setupLocalCiSecrets | undefined
    inspect?: typeof inspectGithubAppInstallation | undefined
  } = {},
): Promise<ScriptResult> {
  const setup = options.setup ?? setupLocalCiSecrets
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: {
      role: { type: 'string' },
      source: { type: 'string' },
      repo: { type: 'string' },
      'inspect-permissions': { type: 'boolean' },
    },
  })
  const { role, source } = values
  if (
    (role !== 'pr' && role !== 'release') ||
    (source !== undefined &&
      !['one-password', '1password', 'op'].includes(source))
  ) {
    throw new Error(
      'GitHub App credential setup rejected its arguments. Where: setup:github:app. Saw an unsupported role or source; wanted --role pr|release and optional --source one-password|1password|op. Fix: select one App role and retry.',
    )
  }
  if (values['inspect-permissions']) {
    if (source || !values.repo)
      throw new Error(
        'Permission inspection requires --repo owner/name and no --source.',
      )
    return await (options.inspect ?? inspectGithubAppInstallation)({
      role,
      repo: values.repo,
    })
  }
  if (values.repo) throw new Error('--repo requires --inspect-permissions.')
  const names = githubAppCredentialNames(role)
  const imported = [names.clientId, names.privateKey]
  const result = await setup([
    ...imported,
    ...(source ? ['--source', 'one-password'] : []),
  ])
  return {
    exitCode: result.exitCode ?? 1,
    data: { role, imported: result.exitCode === 0 ? imported : [] },
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Set up one GitHub App credential pair through 1Password import or protected Keychain entry.',
  help: 'Usage: pnpm run setup:github:app --role pr|release [--source one-password|1password|op] [--json]\nInspect grants: pnpm run setup:github:app:inspect --role pr|release --repo owner/name --json\nInspection reads installation metadata through protected credentials without minting a token.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => setupGithubAppCredentials(getScriptArgs()), SCRIPT_META)
}
