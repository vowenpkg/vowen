import { errorMessage } from '@fleet/lib-stable/errors/message'
import { sleep } from '@fleet/lib-stable/promises/timers'
import { formatReleaseGapFailure } from '../release/gap-recovery.mts'
import { ensureTagAndRelease } from '../release/pipeline/reconcile/run.mts'
import { logger } from './shared.mts'

export async function requireRegistryLive(config: {
  attempts?: number | undefined
  delayMs?: number | undefined
  isLive: () => Promise<boolean>
  registry: string
  sleepFn?: ((ms: number) => Promise<void>) | undefined
  subject: string
}): Promise<boolean> {
  const cfg = { __proto__: null, ...config } as typeof config
  const attempts = cfg.attempts ?? 6
  const delayMs = cfg.delayMs ?? 5000
  const sleepFn = cfg.sleepFn ?? sleep
  for (let i = 0; i < attempts; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    if (await cfg.isLive()) {
      return true
    }
    if (i < attempts - 1) {
      logger.log(
        `${cfg.subject} not yet resolvable on ${cfg.registry} ` +
          `(attempt ${i + 1}/${attempts}); retrying in ${delayMs / 1000}s…`,
      )
      // eslint-disable-next-line no-await-in-loop
      await sleepFn(delayMs)
    }
  }
  logger.fail(
    `Refusing to cut the tag + GitHub release: ${cfg.subject} is not ` +
      `resolvable on ${cfg.registry} after ${attempts} attempts.\n` +
      `  The immutable release is the FINAL marker of a release — it can only ` +
      `follow a live registry publish, never precede one.\n` +
      `  Fix: confirm the publish actually completed (auth? staged-but-never-` +
      `approved?), then re-run — the release step is idempotent.`,
  )
  return false
}

export async function releaseBehindLiveGate(config: {
  attempts?: number | undefined
  delayMs?: number | undefined
  ensureRelease?:
    | ((
        pkg: { name: string; version: string },
        options?:
          | { packAssets?: (() => Promise<string[]>) | undefined }
          | undefined,
      ) => Promise<boolean | void>)
    | undefined
  isLive: () => Promise<boolean>
  packAssets?: (() => Promise<string[]>) | undefined
  pkg: { name: string; version: string }
  registry: string
  sleepFn?: ((ms: number) => Promise<void>) | undefined
}): Promise<boolean> {
  const cfg = { __proto__: null, ...config } as typeof config
  const live = await requireRegistryLive({
    attempts: cfg.attempts,
    delayMs: cfg.delayMs,
    isLive: cfg.isLive,
    registry: cfg.registry,
    sleepFn: cfg.sleepFn,
    subject: `${cfg.pkg.name}@${cfg.pkg.version}`,
  })
  if (!live) {
    return false
  }
  const ensureRelease = cfg.ensureRelease ?? ensureTagAndRelease
  let saw: string | undefined
  try {
    const ensured = await ensureRelease(
      cfg.pkg,
      cfg.packAssets ? { packAssets: cfg.packAssets } : undefined,
    )
    if (ensured === false) {
      saw = 'the tag + GitHub release step reported failure (details above)'
    }
  } catch (e) {
    saw = `the tag + GitHub release step threw: ${errorMessage(e)}`
  }
  if (saw === undefined) {
    return true
  }
  logger.fail(
    `Release gap after a successful ${cfg.registry} publish.\n` +
      formatReleaseGapFailure({
        name: cfg.pkg.name,
        registry: cfg.registry,
        saw,
        version: cfg.pkg.version,
        where:
          'releaseBehindLiveGate (registry/release.mts), post-publish tail',
      }),
  )
  return false
}
