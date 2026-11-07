import { readFileSync } from 'node:fs'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { findKeelConfig } from '../../../paths.mts'
import { isNpmArtifactWorkflowPath } from './run.mts'

export function npmReleaseArtifactWorkflow(
  config: unknown,
): string | undefined {
  if (config === undefined) {
    return undefined
  }
  if (!isPlainObject(config)) {
    throw new Error('npm release artifact workflow configuration is invalid.')
  }
  if (!Object.hasOwn(config, 'release')) {
    return undefined
  }

  const release = config['release']
  if (!isPlainObject(release)) {
    throw new Error('npm release configuration is invalid.')
  }
  if (!Object.hasOwn(release, 'artifactWorkflow')) {
    return undefined
  }

  const workflow = release['artifactWorkflow']
  // Match the local root workflow filename grammar used by artifact run checks.
  if (!isNpmArtifactWorkflowPath(workflow)) {
    throw new Error('npm release artifact workflow path is invalid.')
  }
  return workflow
}

export function readNpmReleaseArtifactWorkflow(
  cwd: string,
): string | undefined {
  const location = findKeelConfig(cwd)
  if (!location) {
    return undefined
  }

  const parsed: unknown = JSON.parse(readFileSync(location.path, 'utf8'))
  if (!isPlainObject(parsed)) {
    throw new Error('npm release artifact workflow configuration is invalid.')
  }
  return npmReleaseArtifactWorkflow(parsed)
}
