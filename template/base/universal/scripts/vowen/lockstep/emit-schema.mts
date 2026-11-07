/**
 * @file Emit `.config/vowen/lockstep.schema.json` from the TypeBox schema. The
 *   TypeBox schema in `scripts/vowen/lockstep/schema.mts` is the source of
 *   truth. TypeBox schemas are JSON Schema natively — no conversion library
 *   needed, just serialize the schema object and add the draft-2020-12 meta
 *   headers. The schema is keel-identical, so it lives under `.config/vowen/`
 *   (segregated from the repo-owned `.config/repo/lockstep.json` manifest). Run
 *   via `pnpm run lockstep:emit-schema` when the schema changes.
 */

import { scriptStdio } from '../process/script-output.mts'
import path from 'node:path'

import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { getScriptLogger } from '../process/script-output.mts'

import { LOCKSTEP_SCHEMA, REPO_ROOT } from '../paths.mts'
import { LockstepManifestSchema } from './schema.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { writeThroughMirrorLock } from '../fs/mirror-lock.mts'
import { runMain } from '../process/main/run.mts'

import type { ScriptMeta } from '../process/main/run.mts'

const logger = getScriptLogger()

const rootDir = REPO_ROOT
const outPath = LOCKSTEP_SCHEMA

// TypeBox schemas carry JSON Schema shape directly, plus a Symbol-keyed
// [Kind] marker that JSON.stringify drops. Spreading the schema first
// then layering the canonical $schema / $id / title on top gives a clean
// draft-2020-12 document with the Keel-specific headers.
export function buildLockstepSchemaDocument(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://github.com/example-org/lockstep.schema.json',
    title: 'lockstep manifest',
    ...LockstepManifestSchema,
  }
}

export async function main(): Promise<void> {
  writeThroughMirrorLock(
    outPath,
    JSON.stringify(buildLockstepSchemaDocument(), null, 2) + '\n',
  )

  // Format the output through the package.json wrapper (it owns the config +
  // ignore set; never a bare oxfmt invocation). Without this, `pnpm run check
  // --all` would flag the emitted schema as drifted on every repo that
  // re-emits it. The schema is in IDENTICAL_FILES, so the formatted form is
  // the byte-canonical form keel-wide.
  await spawn('pnpm', ['run', 'format', outPath], {
    cwd: rootDir,
    shell: isWin32(),
    stdio: scriptStdio('inherit'),
  })

  logger.success(`wrote ${path.relative(rootDir, outPath)}`)
}

// Shared with the lockstep-emit-schema.mts entry shim.
export const SCRIPT_META: ScriptMeta = {
  describe: 'emits .config/vowen/lockstep.schema.json from the TypeBox schema',
  help: 'Usage: pnpm run lockstep:emit-schema',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
