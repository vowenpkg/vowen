/**
 * @file Emit `keel-schema.json` from the TypeBox source. Run via
 *   `pnpm run keel:emit-schema` from a keel repo (the worktree
 *   where TypeBox is installed). Mirrors the lockstep emit pattern. The schema
 *   is a per-repo artifact derived from the keel-canonical TypeBox source: it
 *   is written next to the per-repo config at `.config/repo/`, whose `$schema`
 *   ref is the sibling `./keel-schema.json`. `.config/repo/` is
 *   the repo-owned tier, not cascaded, so every repo emits its own copy from
 *   the identical source rather than receiving a byte-mirrored one.
 */

import { scriptStdio } from './process/script-output.mts'
import path from 'node:path'

import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { getScriptLogger } from './process/script-output.mts'

import { REPO_ROOT } from './paths.mts'
import { KeelConfigSchema } from './vowen-schema.mts'
import { isMainModule } from './process/is-main-module.mts'
import { writeThroughMirrorLock } from './fs/mirror-lock.mts'
import { runMain } from './process/main/run.mts'

import type { ScriptMeta } from './process/main/run.mts'

const logger = getScriptLogger()

// Schema lives in `.config/repo/` next to the per-repo
// `.config/repo/keel.json` it describes — the marker's
// `$schema` ref is the sibling `./keel-schema.json`.
const outPath = path.join(
  REPO_ROOT,
  '.config',
  'repo',
  'keel-schema.json',
)

export function buildKeelSchemaDocument(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://github.com/example-org/wheelhouse-schema.json',
    title: 'keel per-repo config',
    ...KeelConfigSchema,
  }
}

export async function main(): Promise<void> {
  writeThroughMirrorLock(
    outPath,
    JSON.stringify(buildKeelSchemaDocument(), null, 2) + '\n',
  )

  // Format the output through the package.json wrapper (it owns the config +
  // ignore set; never a bare oxfmt invocation). Without this, `pnpm run check
  // --all` would flag the emitted schema as drifted on every repo that
  // re-emits it.
  await spawn('pnpm', ['run', 'fmt:js', outPath], {
    cwd: REPO_ROOT,
    shell: isWin32(),
    stdio: scriptStdio('inherit'),
  })

  logger.success(`wrote ${path.relative(REPO_ROOT, outPath)}`)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'emits .config/repo/keel-schema.json from the TypeBox source',
  help: 'Usage: pnpm run keel:emit-schema',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
