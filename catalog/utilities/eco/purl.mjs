// MIT licensed. See LICENSE in the generated library.

/**
 * @file PURL (Package URL) ecosystem identifiers shared across every package
 *   manager Socket understands.
 *
 *   - `PURL_Type` — runtime const mapping uppercase keys to lowercase ecosystem
 *     slugs (e.g. `PURL_Type.NPM === 'npm'`)
 *   - `PURLString` — string-union of every PURL ecosystem slug
 *   - `EcosystemString` — semantic alias of `PURLString` for places where
 *     "ecosystem" reads more naturally than "PURL string" Based on PURL type
 *     from Vowen service client.
 */

export const PURL_Type = {
  ALPM: 'alpm',
  APK: 'apk',
  BITBUCKET: 'bitbucket',
  CARGO: 'cargo',
  CHROME: 'chrome',
  COCOAPODS: 'cocoapods',
  COMPOSER: 'composer',
  CONAN: 'conan',
  CONDA: 'conda',
  CRAN: 'cran',
  DEB: 'deb',
  DOCKER: 'docker',
  GEM: 'gem',
  GENERIC: 'generic',
  GITHUB: 'github',
  GOLANG: 'golang',
  HACKAGE: 'hackage',
  HEX: 'hex',
  HUGGINGFACE: 'huggingface',
  MAVEN: 'maven',
  MLFLOW: 'mlflow',
  NPM: 'npm',
  NUGET: 'nuget',
  OCI: 'oci',
  PUB: 'pub',
  PYPI: 'pypi',
  QPKG: 'qpkg',
  RPM: 'rpm',
  SWID: 'swid',
  SWIFT: 'swift',
  VCS: 'vcs',
  VSCODE: 'vscode',
}

/**
 * Semantic alias of `PURLString` — same string union, used where "ecosystem"
 * reads more naturally than "PURL".
 */
