// Tool config loaded from external-tools.json. Lives in its own file because
// installers.mts is at the 500-line soft cap — manifest-loading + the per-tool
// consts are one cohesive "what does the manifest say" domain, separate from the
// installers that act on it.
//
// The shape is checked by `checkToolsConfig`, an AHEAD-OF-TIME validator that
// scripts/vowen/gen/hook-validators.mts generates from the keel's canonical
// `ToolsConfig` schema. A hook process is one per tool event, so compiling the
// schema here would pay the TypeBox compiler's codegen on every run and amortize
// it over this single check; the generated validator is a plain function call and
// keeps TypeBox out of the hook bundle. The `Static` types come from that same
// schema through a type-only import, which erases.

import path from 'node:path'
import { fileURLToPath } from 'node:url'

import toolsConfig from '../external-tools.json' with { type: 'json' }

import type { ToolsConfigType } from '../../../../../scripts/vowen/lib/external-tools-schema.mts'
import { checkToolsConfig } from '../../../../../.claude/hooks/vowen/_shared/validators.generated.mts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const SECURITY_TOOLS_CONFIG_PATH = path.join(
  __dirname,
  '..',
  'external-tools.json',
)
const rawConfig: unknown = toolsConfig

if (!checkToolsConfig(rawConfig)) {
  throw new Error(
    'setup:security-tools: external-tools.json does not match the ToolsConfig schema.\n' +
      `  Where: ${SECURITY_TOOLS_CONFIG_PATH}\n` +
      '  Saw:   a shape the generated ToolsConfig validator rejected — a renamed field,\n' +
      '         a wrong nesting, or an unmodeled key.\n' +
      '  Fix:   run `node scripts/vowen/check/external-tools-are-valid.mts` for the\n' +
      '         path-listed violations, then fix the file (or the schema in\n' +
      '         scripts/vowen/lib/external-tools-schema.mts).',
  )
}

export const config = rawConfig as ToolsConfigType

export const AGENTSHIELD = config.tools['agentshield']!
export const JACTIONLINT = config.tools['jactionlint']!
export const ZIZMOR = config.tools['zizmor']!
export const SFW_FREE = config.tools['sfw-free']!
export const SFW_ENTERPRISE = config.tools['sfw-enterprise']!
export const TRUFFLEHOG = config.tools['trufflehog']!
export const TRIVY = config.tools['trivy']!
export const OPENGREP = config.tools['opengrep']!
export const UV = config.tools['uv']!
export const SKILLSPECTOR = config.tools['skillspector']!

export type ToolEntry = (typeof config.tools)[string]
// Only the gh-asset, node-dist, and manager variants carry a `platforms` field.
// Extract narrows the union to those variants so `PlatformEntry` indexes a
// property that exists on every member.
export type PlatformedToolEntry = Extract<ToolEntry, { platforms: unknown }>
// The platforms map is keyed by host keys (`darwin-arm64`, …) but the schema
// type lists each key explicitly with no `string` index signature, so indexing
// it with a runtime `string` host key (or deriving the value type via
// `[string]`) trips TS7053/TS2537. `keyof` indexing is allowed on a concrete
// object type, so derive the value type that way, then `NonNullable` strips the
// `| undefined` the optional platform keys carry.
type PlatformsMap = NonNullable<PlatformedToolEntry['platforms']>
export type PlatformEntry = NonNullable<PlatformsMap[keyof PlatformsMap]>
// The `cargo` origin variant — carries `crate`. Tests build cargo fixtures
// against this narrowed type so destructuring `crate` type-checks.
export type CargoToolEntry = Extract<ToolEntry, { crate: unknown }>
