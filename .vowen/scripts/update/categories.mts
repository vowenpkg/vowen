import { SOAK_DAYS } from '../constants/soak.mts'

export interface UpdateCategory {
  readonly id: string
  readonly label: string
  readonly source: string
  readonly soakDays: number
  readonly targets: readonly string[]
}

export const UPDATE_CATEGORIES: readonly UpdateCategory[] = [
  {
    id: 'package-managers',
    label: 'Package managers',
    source: 'external-tools manifests and runtime compatibility fields',
    soakDays: 1,
    targets: ['npm', 'pnpm', 'uv'],
  },
  {
    id: 'security-analysis',
    label: 'Security and workflow analysis',
    source: 'security external-tools manifests and their locked environments',
    soakDays: 1,
    targets: [
      'agentshield',
      'ecc-agentshield',
      'gh-actions-lock',
      'jactionlint',
      'opengrep',
      'skillspector',
      'trivy',
      'trufflehog',
      'zizmor',
    ],
  },
  {
    id: 'javascript-build',
    label: 'JavaScript build and lint toolchain',
    source: 'pnpm workspace catalogs and their native package families',
    soakDays: 1,
    targets: [
      '@oxc-project/types',
      '@rolldown/binding-android-arm-eabi',
      '@rolldown/binding-android-arm64',
      '@rolldown/binding-darwin-arm64',
      '@rolldown/binding-darwin-x64',
      '@rolldown/binding-freebsd-x64',
      '@rolldown/binding-linux-arm-gnueabihf',
      '@rolldown/binding-linux-arm64-gnu',
      '@rolldown/binding-linux-arm64-musl',
      '@rolldown/binding-linux-ppc64-gnu',
      '@rolldown/binding-linux-s390x-gnu',
      '@rolldown/binding-linux-x64-gnu',
      '@rolldown/binding-linux-x64-musl',
      '@rolldown/binding-openharmony-arm64',
      '@rolldown/binding-win32-arm64-msvc',
      '@rolldown/binding-win32-x64-msvc',
      '@swc/core',
      '@swc/core-darwin-arm64',
      '@swc/core-darwin-x64',
      '@swc/core-linux-arm-gnueabihf',
      '@swc/core-linux-arm64-gnu',
      '@swc/core-linux-arm64-musl',
      '@swc/core-linux-ppc64-gnu',
      '@swc/core-linux-s390x-gnu',
      '@swc/core-linux-x64-gnu',
      '@swc/core-linux-x64-musl',
      '@swc/core-win32-arm64-msvc',
      '@swc/core-win32-ia32-msvc',
      '@swc/core-win32-x64-msvc',
      '@tsrs/darwin-arm64',
      '@tsrs/darwin-x64',
      '@tsrs/linux-arm64-gnu',
      '@tsrs/linux-arm64-musl',
      '@tsrs/linux-x64-gnu',
      '@tsrs/linux-x64-musl',
      '@tsrs/win32-x64',
      '@typescript/typescript-aix-ppc64',
      '@typescript/typescript-android-arm64',
      '@typescript/typescript-darwin-arm64',
      '@typescript/typescript-darwin-x64',
      '@typescript/typescript-freebsd-arm64',
      '@typescript/typescript-freebsd-x64',
      '@typescript/typescript-linux-arm',
      '@typescript/typescript-linux-arm64',
      '@typescript/typescript-linux-loong64',
      '@typescript/typescript-linux-mips64el',
      '@typescript/typescript-linux-ppc64',
      '@typescript/typescript-linux-riscv64',
      '@typescript/typescript-linux-s390x',
      '@typescript/typescript-linux-x64',
      '@typescript/typescript-netbsd-arm64',
      '@typescript/typescript-netbsd-x64',
      '@typescript/typescript-openbsd-arm64',
      '@typescript/typescript-openbsd-x64',
      '@typescript/typescript-sunos-x64',
      '@typescript/typescript-win32-arm64',
      '@typescript/typescript-win32-x64',
      '@vitiate/engine-darwin-arm64',
      '@vitiate/engine-linux-arm-gnueabihf',
      '@vitiate/engine-linux-arm64-gnu',
      '@vitiate/engine-linux-arm64-musl',
      '@vitiate/engine-linux-x64-gnu',
      '@vitiate/engine-linux-x64-musl',
      '@vitiate/engine-win32-x64-msvc',
      '@vitiate/swc-plugin',
      '@vitest/coverage-v8',
      '@vitest/ui',
      'oxfmt',
      'oxlint',
      '@rolldown/pluginutils',
      'rolldown',
      'rolldown-plugin-dts',
      'taze',
      'typescript',
      'tsrs',
      'vite',
      'vitest',
      'vitiate',
      '@vitiate/core',
    ],
  },
  {
    id: 'mcp-tooling',
    label: 'MCP servers and tooling',
    source: 'pnpm workspace catalog pins and MCP external-tools entries',
    soakDays: 1,
    targets: [
      '@modelcontextprotocol/client',
      '@modelcontextprotocol/server',
      'agent-browser',
      'agent-desktop',
      'chrome-devtools-mcp',
      'fallow',
      'fff',
      'mcp-tada',
      'pgbot',
      'playwright-core',
    ],
  },
  {
    id: 'runtime-toolchains',
    label: 'Runtime and toolchain managers',
    source: 'external-tools manifests and the Node runtime updater',
    soakDays: SOAK_DAYS,
    targets: ['mise', 'node', 'rustup'],
  },
  {
    id: 'other-ecosystems',
    label: 'Other dependencies and build environments',
    source: 'soak-aware package and ecosystem update lanes',
    soakDays: SOAK_DAYS,
    targets: ['npm dependencies', 'Brew', 'Cargo', 'Docker', 'Go'],
  },
]

export function getUpdateSoakDays(
  target: string,
  defaultDays: number = SOAK_DAYS,
): number {
  const normalized = target.toLowerCase()
  for (let i = 0, { length } = UPDATE_CATEGORIES; i < length; i += 1) {
    const category = UPDATE_CATEGORIES[i]!
    for (
      let j = 0, { length: targetLength } = category.targets;
      j < targetLength;
      j += 1
    ) {
      if (category.targets[j]!.toLowerCase() === normalized) {
        return category.soakDays
      }
    }
  }
  return defaultDays
}

export function findUpdateCategoryPolicyViolations(): string[] {
  const violations: string[] = []
  const ownerByTarget = new Map<string, string>()
  for (let i = 0, { length } = UPDATE_CATEGORIES; i < length; i += 1) {
    const category = UPDATE_CATEGORIES[i]!
    if (!Number.isSafeInteger(category.soakDays) || category.soakDays < 1) {
      violations.push(
        `${category.id} has an invalid soak window: ${category.soakDays}`,
      )
    }
    for (
      let j = 0, { length: targetLength } = category.targets;
      j < targetLength;
      j += 1
    ) {
      const target = category.targets[j]!
      const normalized = target.toLowerCase()
      const previous = ownerByTarget.get(normalized)
      if (previous) {
        violations.push(
          `${target} belongs to both ${previous} and ${category.id}`,
        )
      } else {
        ownerByTarget.set(normalized, category.id)
      }
    }
  }
  return violations
}

export function formatUpdateCategoryHelp(): string {
  return UPDATE_CATEGORIES.map(
    category =>
      `  ${category.label} (${category.soakDays}-day soak): ${category.targets.join(', ')} (${category.source})`,
  ).join('\n')
}
