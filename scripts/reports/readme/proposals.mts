/**
 * @file Archetype-aware, 3rd-grade reading level README proposals for Vowen's
 *   initial `0.1.0` packages.
 */

import type {
  PackageManifestInput,
  PackageReadmeArchetype,
} from '../../../packages/check/codify/check-package-readmes.mts'

const DEV_INSTALL_PACKAGES = new Set([
  '@vowen/aube-security-scanner',
  '@vowen/bun-security-scanner',
  '@vowen/claude-security-plugin',
])

const UMBRELLA_PRESET_PACKAGES = new Set(['@vowen/ai', '@vowen/sec'])

const PACKAGE_SUMMARIES: Readonly<Record<string, string>> = {
  '@vowen/ai': 'Share AI rules, hooks, and skills across your repos.',
  '@vowen/aube-security-scanner': 'Scan npm installs for malware in Aube.',
  '@vowen/bom': 'Build CycloneDX and SPDX SBOM files from lockfiles.',
  '@vowen/bun-security-scanner': 'Scan npm installs for malware in Bun.',
  '@vowen/check': 'Run repo checks and native code gates.',
  '@vowen/claude-security-plugin':
    'Add Vowen security hooks and MCP tools to Claude Code.',
  '@vowen/cli':
    'Add quality gates, security checks, and zero-dep tools to your repo.',
  '@vowen/core-security-scanner':
    'Shared malware checks used by Vowen security scanners.',
  '@vowen/fmt': 'Format code and shrink image files.',
  '@vowen/guard': 'Check package downloads for malware with a local proxy.',
  '@vowen/lint': 'Lint code with Oxlint, Clippy, and Markdown rules.',
  '@vowen/mcp': 'Run the Vowen MCP server and package lookup tool.',
  '@vowen/opencode-security-plugin':
    'Block malware installs in OpenCode shell commands.',
  '@vowen/pasta': 'Copy small zero-dep modules into your repo.',
  '@vowen/prim': 'Audit and rewrite JS code to use safe primordials.',
  '@vowen/purl': 'Parse, build, and match Package URLs and version ranges.',
  '@vowen/sec': 'Check packages for malware and guard installs.',
  '@vowen/security-patches': 'Share static pnpm patch rules across Vowen repos.',
  '@vowen/ship': 'Pack and publish npm, Cargo, Brew, and Go releases.',
}

const ARCHETYPE_USAGE_SNIPPETS: Readonly<Record<string, readonly string[]>> = {
  '@vowen/cli': ['```sh', 'npx vowen guide', 'npx vowen setup', '```'],
  '@vowen/bom': [
    '```sh',
    'npx vowen-bom . --format cyclonedx --output sbom.cdx.json',
    '```',
  ],
  '@vowen/purl': [
    '```ts',
    "import { PackageURL } from '@vowen/purl'",
    '',
    "const purl = PackageURL.fromString('pkg:npm/%40vowen/purl@0.1.0')",
    'console.log(purl.name, purl.version)',
    '```',
  ],
  '@vowen/prim': ['```sh', 'npx vowen-prim lint --target . --dir src', '```'],
  '@vowen/guard': ['```sh', 'npx vowen-guard --help', '```'],
  '@vowen/aube-security-scanner': [
    'Requires Aube 2.9.0 or newer. Add this to `package.json`:',
    '',
    '```json',
    '{',
    '  "engines": {',
    '    "aube": ">=2.9.0"',
    '  }',
    '}',
    '```',
    '',
    'Add this to `aube-workspace.yaml`:',
    '',
    '```yaml',
    'engineStrict: true',
    'securityScanner: "@vowen/aube-security-scanner"',
    '```',
  ],
  '@vowen/bun-security-scanner': [
    'Requires Bun 1.4.4 or newer. Add this to `bunfig.toml`:',
    '',
    '```toml',
    '[install.security]',
    'scanner = "@vowen/bun-security-scanner"',
    '```',
  ],
  '@vowen/opencode-security-plugin': [
    'Add the plugin to `opencode.json`. OpenCode installs and loads it on startup.',
    '',
    '```json',
    '{',
    '  "plugin": ["@vowen/opencode-security-plugin"]',
    '}',
    '```',
  ],
  '@vowen/claude-security-plugin': [
    'Load the plugin in Claude Code. Keep `vowen-hook-snapshot` and `vowen-mcp` on your `PATH`.',
    '',
    '```sh',
    'claude --plugin-dir node_modules/@vowen/claude-security-plugin',
    '```',
  ],
  '@vowen/core-security-scanner': [
    '```ts',
    "import { scanner } from '@vowen/core-security-scanner'",
    '```',
  ],
  '@vowen/security-patches': [
    'Pin the package, its hash, and static `include` keys in `pnpm-workspace.yaml`:',
    '',
    '```yaml',
    'configDependencies:',
    "  '@vowen/security-patches': 0.1.0+sha512-<digest>",
    'include:',
    "  '@vowen/security-patches':",
    '    - patchedDependencies',
    '```',
  ],
}

const PRESET_USAGE_LINES: Readonly<Record<string, readonly string[]>> = {
  '@vowen/ai': [
    'Run the AI hook gate:',
    '',
    '```sh',
    'pnpm run check',
    '```',
    '',
    'Presets: `ai/recommended`, `ai/claude`, `ai/opencode`.',
  ],
  '@vowen/check': [
    'Run the check gate in your repo:',
    '',
    '```sh',
    'pnpm run check',
    '```',
    '',
    'Presets: `check/recommended`, `check/ci`, `check/ast-grep`.',
  ],
  '@vowen/fmt': [
    'Run the format gate in your repo:',
    '',
    '```sh',
    'pnpm run format',
    '```',
    '',
    'Presets: `fmt/recommended`, `fmt/assets`.',
  ],
  '@vowen/lint': [
    'Run the lint gate in your repo:',
    '',
    '```sh',
    'pnpm run lint',
    '```',
    '',
    'Presets: `lint/recommended`, `lint/strict`, `lint/ast-grep`.',
  ],
  '@vowen/mcp': [
    'Start the Vowen MCP server:',
    '',
    '```sh',
    'npx vowen-mcp',
    '```',
    '',
    'Presets: `mcp/recommended`.',
  ],
  '@vowen/pasta': [
    'List and inline zero-dep modules:',
    '',
    '```sh',
    'npx vowen codemods',
    '```',
    '',
    'Presets: `pasta/recommended`, `pasta/codemods`.',
  ],
  '@vowen/sec': [
    'Run the security gate in your repo:',
    '',
    '```sh',
    'pnpm run check',
    '```',
    '',
    'Presets: `sec/recommended`, `sec/ci`, `sec/strict`.',
  ],
  '@vowen/ship': [
    'Run the release gate in your repo:',
    '',
    '```sh',
    'pnpm run check:release',
    '```',
    '',
    'Presets: `ship/recommended`, `ship/npm`, `ship/cargo`, `ship/brew`.',
  ],
}

export function buildArchetypeProposedReadme(options: {
  readonly pkg: PackageManifestInput
  readonly archetype: PackageReadmeArchetype
  readonly badgeLine?: string | undefined
}): string {
  const { archetype, badgeLine, pkg } = options
  const parts = [`# ${pkg.name}`]
  if (badgeLine) {
    parts.push('', badgeLine)
  }

  if (archetype === 'native-leaf') {
    parts.push('', 'Native binary for this platform.', '')
    return parts.join('\n')
  }

  const summary = PACKAGE_SUMMARIES[pkg.name] ?? `Use ${pkg.name} in your repo.`
  if (archetype === 'preset') {
    const domain = pkg.name.replace(/^@vowen\//u, '')
    const installProse = UMBRELLA_PRESET_PACKAGES.has(pkg.name)
      ? 'Use the Vowen CLI. It adds pinned dev dependencies and wires the gate.'
      : 'Use the Vowen CLI. It adds this package as a pinned dev dependency and wires the gate.'
    parts.push(
      '',
      summary,
      '',
      '## Install',
      '',
      installProse,
      '',
      '```sh',
      `npx vowen setup --presets ${domain} --apply`,
      '```',
      '',
      '## Usage',
      '',
      ...(PRESET_USAGE_LINES[pkg.name] ?? ['```sh', 'pnpm run check', '```']),
      '',
      '## License',
      '',
      'MIT',
      '',
    )
    return parts.join('\n')
  }

  const installCmd =
    pkg.name === '@vowen/bun-security-scanner'
      ? `bun add -D ${pkg.name}`
      : pkg.name === '@vowen/opencode-security-plugin'
        ? `opencode plugin add ${pkg.name}`
        : pkg.name === '@vowen/security-patches'
          ? `pnpm add --config ${pkg.name}`
          : DEV_INSTALL_PACKAGES.has(pkg.name)
            ? `pnpm add -D ${pkg.name}`
            : `pnpm add ${pkg.name}`

  parts.push('', summary, '', '## Install', '', '```sh', installCmd, '```', '')

  const usageLines = ARCHETYPE_USAGE_SNIPPETS[pkg.name] ?? [
    '```ts',
    `import * as pkg from '${pkg.name}'`,
    '```',
  ]
  parts.push('## Usage', '', ...usageLines, '')

  parts.push('## License', '', 'MIT', '')
  return parts.join('\n')
}
