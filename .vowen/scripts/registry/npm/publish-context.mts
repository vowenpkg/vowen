import type { WorkspaceVersionSource } from './workspace.mts'

export interface NpmPublishContext {
  readonly packageName: string
  readonly taskName: `${string} publish`
}

export function resolveNpmPublishContext(layout: {
  readonly versionSource: Pick<WorkspaceVersionSource, 'name'>
}): NpmPublishContext {
  const packageName = layout.versionSource.name
  const name = packageName
    .replace(/^@[^/]+\//u, '')
    .replace(/\.(?:(?:cpp|go|rs|ts)\.)?(?:exe|node|wasm)(?:[.-].*)?$/u, '')
  return {
    packageName,
    taskName: `${name.charAt(0).toUpperCase()}${name.slice(1)} publish`,
  }
}
