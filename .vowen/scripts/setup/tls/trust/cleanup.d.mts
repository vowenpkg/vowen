export function cleanupRuntimeTlsTrust(
  directory: string | undefined,
  options?:
    | {
        allowedDirectoryRoot?: string | undefined
        inheritedDirectory?: string | undefined
      }
    | undefined,
): void
