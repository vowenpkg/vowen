import { normalizePath } from '@fleet/lib-stable/paths/normalize'

export interface CompilerBuildManifest {
  scripts?: Record<string, unknown> | undefined
}

export function compilerBuildEntries(
  manifest: CompilerBuildManifest,
): string[] {
  return ['build:native', 'build:perry'].filter(name =>
    Object.hasOwn(manifest.scripts ?? {}, name),
  )
}

export function hasCompilerBuild(
  files: readonly string[],
  manifest: CompilerBuildManifest,
): boolean {
  return (
    compilerBuildEntries(manifest).length > 0 ||
    files.some(file => {
      const segments = normalizePath(file).split('/')
      if (
        segments.some(segment =>
          ['upstream', 'node_modules', 'test', 'tests', 'fixtures'].includes(
            segment,
          ),
        )
      ) {
        return false
      }
      const name = segments.at(-1)
      return (
        name === 'Cargo.toml' || name === 'CMakeLists.txt' || name === 'go.mod'
      )
    })
  )
}
