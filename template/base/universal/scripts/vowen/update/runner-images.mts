import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { REPO_ROOT } from '../paths.mts'
import { SOAK_DAYS } from '../constants/soak.mts'
import {
  parseRunnerImageReleases,
  planRunnerImagePolicy,
} from '../github/runner-images.mts'
import type {
  RunnerImagePolicy,
  RunnerImageRelease,
} from '../github/runner-images.mts'
import { planRunnerWorkflowChanges } from '../github/runner-workflows.mts'
import {
  getScriptArgs,
  getScriptLogger,
  scriptStdio,
} from '../process/script-output.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { assertKnownFlags, isDryRun, requireSoakDays } from './_shared.mts'

export interface RunnerImageMetadata {
  readme: string
  releases: RunnerImageRelease[]
}

export async function fetchRunnerImageMetadata(): Promise<RunnerImageMetadata> {
  const outputs = await Promise.all([
    spawn('gh', ['api', 'repos/actions/runner-images/readme'], {
      stdio: scriptStdio(['ignore', 'pipe', 'pipe']),
      stdioString: true,
    }),
    spawn(
      'gh',
      [
        'api',
        '--paginate',
        '--slurp',
        'repos/actions/runner-images/releases?per_page=100',
      ],
      { stdio: scriptStdio(['ignore', 'pipe', 'pipe']), stdioString: true },
    ),
  ])
  const readme = JSON.parse(String(outputs[0].stdout)) as {
    encoding?: string | undefined
    content?: string | undefined
  }
  if (readme.encoding !== 'base64' || typeof readme.content !== 'string') {
    throw new Error(
      'Runner README response is invalid. Where: GitHub API. Saw no base64 content; wanted the advertised-label table. Fix: verify GitHub access and retry.',
    )
  }
  const pages: unknown = JSON.parse(String(outputs[1].stdout))
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
    throw new Error(
      'Runner release pages are invalid. Where: GitHub API. Saw invalid pagination; wanted complete release arrays. Fix: verify GitHub access and retry.',
    )
  }
  return {
    readme: Buffer.from(readme.content, 'base64').toString('utf8'),
    releases: parseRunnerImageReleases(pages.flat()),
  }
}

export async function updateRunnerImages(config: {
  readonly root: string
  readonly argv: readonly string[]
  readonly fetchMetadata?: (() => Promise<RunnerImageMetadata>) | undefined
  readonly now?: number | undefined
}): Promise<{ changed: string[]; skipped: string[]; dryRun: boolean }> {
  assertKnownFlags(config.argv, { value: ['--soak-days'] })
  const soakDays = config.argv.some(
    arg => arg === '--soak-days' || arg.startsWith('--soak-days='),
  )
    ? requireSoakDays(config.argv, 'update/runner-images')
    : SOAK_DAYS
  const dryRun = isDryRun(config.argv)
  const authorityRoot = existsSync(
    path.join(config.root, 'template/base/universal'),
  )
    ? path.join(config.root, 'template/base/universal')
    : config.root
  const policyPath = path.join(
    authorityRoot,
    '.github/actions/vowen/_shared/runner-images.json',
  )
  const original = readFileSync(policyPath, 'utf8')
  const policy = JSON.parse(original) as RunnerImagePolicy
  if (
    policy.schemaVersion !== 1 ||
    !Array.isArray(policy.locations) ||
    !policy.roles
  ) {
    throw new Error(
      'Runner policy is invalid. Where: runner-images.json. Saw an unsupported schema; wanted version 1 with roles and locations. Fix: restore the canonical runner policy.',
    )
  }
  const metadata = await (config.fetchMetadata ?? fetchRunnerImageMetadata)()
  const planned = planRunnerImagePolicy({
    ...metadata,
    policy,
    now: config.now ?? Date.now(),
    soakDays,
  })
  const changes = planRunnerWorkflowChanges(config.root, policy, planned.policy)
  const updated = JSON.stringify(planned.policy, null, 2) + '\n'
  if (JSON.stringify(policy) !== JSON.stringify(planned.policy)) {
    changes.push({ file: policyPath, before: original, after: updated })
  }
  for (const change of changes) {
    if (readFileSync(change.file, 'utf8') !== change.before) {
      throw new Error(
        `Runner update encountered a concurrent edit. Where: ${change.file}. Saw changed bytes; wanted the reviewed plan. Fix: rerun after coordinating the writer.`,
      )
    }
  }
  if (!dryRun) {
    for (const change of changes) {
      writeFileSync(change.file, change.after)
    }
  }
  return {
    changed: changes.map(change => path.relative(config.root, change.file)),
    skipped: planned.skipped,
    dryRun,
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const logger = getScriptLogger()
  try {
    const result = await updateRunnerImages({ root: REPO_ROOT, argv })
    logger.info(JSON.stringify(result))
    return 0
  } catch (error) {
    logger.error(errorMessage(error))
    return 1
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'pins managed hosted runner roles to advertised stable OS labels after the release soak',
  help: 'Usage: node scripts/vowen/update/runner-images.mts --soak-days <n> [--dry-run]\nUpdates managed runner roles by default. Explicit compatibility lanes are preserved.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(getScriptArgs()), SCRIPT_META)
}
