/**
 * @file Reserved Python package publisher entrypoint.
 *   Python publishing is intentionally unavailable until the vowen has a
 *   reviewed PyPI implementation. This entrypoint fails closed so a package
 *   cannot appear to have released when no publisher exists.
 */

import { getScriptLogger } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'

const logger = getScriptLogger()

/**
 * Return the implementation brief for the agent that takes this publisher
 * from a reserved entrypoint to a working release path.
 */
export function pythonPublisherImplementationMessage(): string {
  return [
    'Python publishing is not implemented. No artifact was uploaded.',
    '',
    'Implement the PyPI release path before replacing this stub:',
    '1. Inspect pyproject.toml and the build backend. Support every publishable distribution and its version source.',
    '2. Add .vowen/scripts/registry/python/ for PyPI metadata reads, staging, artifact checks, and trusted-publisher verification.',
    '3. Add .vowen/scripts/workflow/python/publish.mts and a workflow using GitHub OIDC (id-token: write) with a branch-restricted publish-pypi environment.',
    '4. Build sdist and wheel artifacts in a clean checkout. Run metadata, twine-check, and dependency-free leak checks on the packed bytes.',
    '5. Publish only through the workflow with PyPI Trusted Publishing. Do not accept a long-lived token or a local upload path.',
    '6. Poll PyPI for the exact version and verify hashes, provenance, and installability before creating release assets.',
    '7. Add focused unit tests, package/workflow checks, preflight wiring, and documentation. Follow the npm and cargo publisher patterns.',
    '',
    'Suggested starting points:',
    '  rg -n "trusted publishing|publish-cargo|publish-npm|pack-preflight" scripts template .github',
    '  inspect template/base/conditional/{cargo,npm}/ for workflow and environment contracts',
  ].join('\n')
}

/**
 * Refuse until the reviewed PyPI publisher and workflow exist.
 */
export function main(): number {
  logger.fail(pythonPublisherImplementationMessage())
  return 1
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'publish Python distributions to PyPI through trusted publishing',
  help: 'Usage: node .vowen/scripts/package/python/publish.mts\n\nThis entrypoint is reserved. It prints the implementation brief and exits 1 until the PyPI publisher is implemented.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
