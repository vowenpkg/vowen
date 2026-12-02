export interface NpmDlxOptions {
  binaryName?: string
  hash?: string
  spec: string
}

export interface NpmDlxResult {
  binaryPath: string
  installed: boolean
  packageDir: string
}

export class NpmDlxUnavailableError extends Error {
  constructor() {
    super(
      'NPM DLX installation is unavailable: the required Arborist package installer and npm package/firewall resolution contracts are not present in this checkout.',
    )
    this.name = 'NpmDlxUnavailableError'
  }
}

/**
 * The source contract requires Arborist to resolve the full dependency tree,
 * verify the pinned tarball integrity and firewall verdict before extraction,
 * then install with scripts disabled and npm-compatible bin links/locking.
 * Those npm-pack and Arborist implementations are absent here; do not replace
 * this with an npm install/exec call that skips those pre-install checks.
 */
export async function downloadNpmPackage(
  _options: NpmDlxOptions,
): Promise<NpmDlxResult> {
  throw new NpmDlxUnavailableError()
}
