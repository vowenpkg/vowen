/**
 * @file Recovery guidance for registry versions missing release markers.
 */

export function releaseGapRecoverySteps(version: string): string {
  return `Verify the published artifacts for ${version} against their source commit, then restore the missing v${version} tag and GitHub release through the release App.`
}

export const APPROVE_IS_NOT_A_RESUME_PATH =
  'Re-running --approve does NOT heal already-published versions: approval only promotes npm stages and never creates release markers.'

export function formatReleaseGapFailure(config: {
  name: string
  registry: string
  saw: string
  version: string
  where: string
}): string {
  const cfg = { __proto__: null, ...config } as typeof config
  const tag = `v${cfg.version}`
  return [
    `  What:  ${cfg.name}@${cfg.version} is PUBLIC on ${cfg.registry}, but its ${tag} tag + GitHub release are missing.`,
    `         The registry write is irreversible — the release is half-done until the tag + release exist.`,
    `  Where: ${cfg.where}`,
    `  Saw:   ${cfg.saw}`,
    `         Wanted: a ${tag} tag on origin AND a published (undrafted) GitHub release for ${tag}.`,
    `  Fix:   ${releaseGapRecoverySteps(cfg.version)}`,
    `         ${APPROVE_IS_NOT_A_RESUME_PATH}`,
  ].join('\n')
}
