export function githubReleaseEnabled(config: unknown): boolean {
  const release = (config as { release?: unknown | undefined } | undefined)
    ?.release
  const flag = (release as { github?: unknown | undefined } | undefined)?.github
  return flag !== false
}

export function githubReleaseAssetWorkflow(
  config: unknown,
): string | undefined {
  const release = (config as { release?: unknown | undefined } | undefined)
    ?.release
  if (
    release === null ||
    typeof release !== 'object' ||
    Array.isArray(release) ||
    !Object.hasOwn(release, 'githubAssetWorkflow')
  ) {
    return undefined
  }
  const workflow = (
    release as { githubAssetWorkflow?: unknown | undefined } | undefined
  )?.githubAssetWorkflow
  if (
    typeof workflow !== 'string' ||
    !/^[a-z0-9][a-z0-9_.-]*\.ya?ml$/u.test(workflow) ||
    workflow.length > 128
  ) {
    throw new Error(
      'Invalid GitHub release asset workflow. Where: release.githubAssetWorkflow. Saw a noncanonical value; wanted one lowercase .yml or .yaml basename. Fix: name the producer workflow file without a path.',
    )
  }
  return workflow
}
