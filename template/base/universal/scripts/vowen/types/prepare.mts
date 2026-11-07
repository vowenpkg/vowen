import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { withHeavyJob } from '../process/job/heavy/admission.mts'
import { resolvePnpmCommand } from '../process/pnpm-command.mts'

export function hasTypePreparation(repoDir: string): boolean {
  const manifestPath = path.join(repoDir, 'package.json')
  if (!existsSync(manifestPath)) {
    return false
  }
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (
    typeof manifest !== 'object' ||
    manifest === null ||
    !('scripts' in manifest)
  ) {
    return false
  }
  const { scripts } = manifest
  if (
    typeof scripts !== 'object' ||
    scripts === null ||
    !('type:prepare' in scripts)
  ) {
    return false
  }
  const script = scripts['type:prepare']
  if (typeof script !== 'string' || !script.trim()) {
    throw new Error(
      `Type preparation is invalid. Where: ${manifestPath} scripts.type:prepare. Saw an invalid script; wanted a nonempty command. Fix: declare a script that generates the required type-check inputs.`,
    )
  }
  return true
}

export async function runPreparedTypeCheck(config: {
  readonly repoDir: string
  readonly check: () => Promise<number>
}): Promise<number> {
  const { repoDir, check } = config
  return await withHeavyJob({
    job: 'type',
    root: repoDir,
    async run() {
      if (hasTypePreparation(repoDir)) {
        const { command, args } = resolvePnpmCommand(['run', 'type:prepare'])
        const result = await spawn(command, args, {
          cwd: repoDir,
          stdio: 'inherit',
          throws: false,
        })
        if (result.code !== 0) {
          return result.code
        }
      }
      return await check()
    },
  })
}
