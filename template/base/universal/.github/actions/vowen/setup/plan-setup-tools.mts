/**
 * @file Setup-action decisions shared by the normal and pnpm bootstrap paths.
 *   This system-Node helper uses only builtins so it works before dependencies
 *   are installed. Pure decision functions remain exported for focused tests.
 */

// composite-action helper runs on the raw runner before setup-node;
// node_modules is unavailable and the jq.mjs probe is naturally sync.
// oxlint-disable-next-line vowen/prefer-async-spawn -- sync jq probe
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * Namespace decision: the tools file nests entries under `tools` (current
 * schema) or at the top level, legacy flat. `hasToolsKey` is the probe
 * result for the top-level `tools` key; an empty namespace splits away
 * unquoted at the jq call sites.
 */
export function toolsNamespace(hasToolsKey) {
  return hasToolsKey ? 'tools' : ''
}

/**
 * The gated VOWEN_TOOL_CHECKSUMS_FILE pointer (gated off: the staged
 * copy at TOOLS_DEST is unconditional; only this env-var pointer — which no
 * load-bearing step reads — is off unless a consumer opts in).
 */
export function planChecksumsEnvExports({ extendedEnv, toolsDest }) {
  return extendedEnv === 'true'
    ? [`VOWEN_TOOL_CHECKSUMS_FILE=${toolsDest}`]
    : []
}

/**
 * The gated pnpm provenance exports (gated off: pnpm is already on
 * $GITHUB_PATH — the load-bearing export — so these have no required
 * consumer).
 */
export function planPnpmEnvExports({
  asset,
  extendedEnv,
  integrity,
  platform,
  pnpmBin,
  pnpmDir,
  version,
}) {
  if (extendedEnv !== 'true') {
    return []
  }
  return [
    `VOWEN_TOOL_PNPM_VERSION=${version}`,
    `VOWEN_TOOL_PNPM_PLATFORM=${platform}`,
    `VOWEN_TOOL_PNPM_ASSET=${asset}`,
    `VOWEN_TOOL_PNPM_INTEGRITY=${integrity}`,
    `VOWEN_TOOL_PNPM_BIN=${pnpmBin}`,
    `VOWEN_TOOL_PNPM_DIR=${pnpmDir}`,
  ]
}

// The default probe: spawn the sibling _shared/jq.mjs exactly the way the
// inline shell did (`node "$JQ" "$TOOLS_FILE" <keys…> >/dev/null 2>&1`) so
// the key-walk and `extends`-chain semantics stay single-sourced there. Any
// non-zero exit — missing key, empty value, unreadable file — reads as
// "absent", the `|| NS=""` shape the shell used.
function defaultProbe(toolsFile, keys) {
  const jq = fileURLToPath(new URL('../_shared/jq.mts', import.meta.url))
  const r = spawnSync(process.execPath, [jq, toolsFile, ...keys], {
    stdio: 'ignore',
  })
  return r.status === 0
}

function env(name) {
  return process.env[name] ?? ''
}

// Each decided line is emitted `line\n`, matching the inline `echo`s — an
// empty plan appends zero bytes to $GITHUB_ENV.
function printLines(lines) {
  process.stdout.write(lines.map(line => `${line}\n`).join(''))
}

function main() {
  const subcommand = process.argv[2]
  switch (subcommand) {
    case 'namespace': {
      printLines([toolsNamespace(defaultProbe(env('TOOLS_FILE'), ['tools']))])
      return 0
    }
    case 'pnpm-checksums-env': {
      printLines(
        planChecksumsEnvExports({
          extendedEnv: env('EXTENDED_ENV'),
          toolsDest: env('TOOLS_DEST'),
        }),
      )
      return 0
    }
    case 'pnpm-env': {
      printLines(
        planPnpmEnvExports({
          asset: env('ASSET'),
          extendedEnv: env('EXTENDED_ENV'),
          integrity: env('INTEGRITY'),
          platform: env('PLATFORM'),
          pnpmBin: env('PNPM_BIN'),
          pnpmDir: env('PNPM_DIR'),
          version: env('PNPM_VERSION'),
        }),
      )
      return 0
    }
    default: {
      process.stderr.write(
        `× plan-setup-tools.mjs: unknown subcommand "${subcommand ?? ''}".\n`,
      )
      return 1
    }
  }
}

// Realpath both sides — the naive argv[1] comparison is symlink-fragile, the
// same pitfall .vowen/scripts/process/is-main-module.mts documents; that
// helper is .mts and this script must stay importless-runnable on system
// Node, so the comparison is inlined.
function isEntrypoint(invokedPath) {
  if (!invokedPath) {
    return false
  }
  try {
    return (
      realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url))
    )
  } catch {
    return false
  }
}

if (isEntrypoint(process.argv[1])) {
  process.exitCode = main()
}
