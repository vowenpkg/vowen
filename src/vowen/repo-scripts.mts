import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { contents, json } from './files.mts'

export interface PublishEcosystems {
  npm: boolean
  cargo: boolean
  brew: boolean
}

function readDeclaredChannels(root: string): string[] {
  const vowenJson = join(root, '.config', 'repo', 'vowen.json')
  if (!existsSync(vowenJson)) {
    return []
  }
  try {
    const parsed = JSON.parse(readFileSync(vowenJson, 'utf8')) as {
      build?: { from?: unknown }
      secondaries?: Array<{ from?: unknown }>
    }
    const channels: string[] = []
    if (typeof parsed.build?.from === 'string' && parsed.build.from) {
      channels.push(parsed.build.from)
    }
    if (Array.isArray(parsed.secondaries)) {
      for (const sec of parsed.secondaries) {
        if (typeof sec?.from === 'string' && sec.from) {
          channels.push(sec.from)
        }
      }
    }
    return channels
  } catch {
    return []
  }
}

function isPublishablePackageJson(pkgPath: string): boolean {
  if (!existsSync(pkgPath)) {
    return false
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      name?: unknown
      private?: unknown
    }
    return (
      typeof parsed.name === 'string' &&
      parsed.name.length > 0 &&
      parsed.private !== true
    )
  } catch {
    return false
  }
}

function isPublishableCargoToml(cargoPath: string): boolean {
  if (!existsSync(cargoPath)) {
    return false
  }
  try {
    const text = readFileSync(cargoPath, 'utf8')
    return (
      /^\[package\]\s*$/m.test(text) && !/^\s*publish\s*=\s*false\b/m.test(text)
    )
  } catch {
    return false
  }
}

function hasPublishableSubpackage(
  root: string,
  dirs: readonly string[],
  manifestName: string,
  check: (manifestPath: string) => boolean,
): boolean {
  for (const dir of dirs) {
    const parent = join(root, dir)
    if (!existsSync(parent)) {
      continue
    }
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        check(join(parent, entry.name, manifestName))
      ) {
        return true
      }
    }
  }
  return false
}

export function detectPublishEcosystems(root: string): PublishEcosystems {
  const channels = readDeclaredChannels(root)
  const npm =
    channels.includes('npm-registry') ||
    isPublishablePackageJson(join(root, 'package.json')) ||
    hasPublishableSubpackage(
      root,
      ['packages'],
      'package.json',
      isPublishablePackageJson,
    )
  const cargo =
    channels.includes('cargo-registry') ||
    channels.includes('crates-registry') ||
    isPublishableCargoToml(join(root, 'Cargo.toml')) ||
    hasPublishableSubpackage(
      root,
      ['packages', 'crates'],
      'Cargo.toml',
      isPublishableCargoToml,
    )
  const brew =
    channels.includes('brew') ||
    channels.includes('homebrew') ||
    existsSync(join(root, 'Formula')) ||
    existsSync(join(root, '.goreleaser.yml')) ||
    existsSync(join(root, '.goreleaser.yaml'))

  return { npm, cargo, brew }
}

export const scriptNames = [
  'check',
  'check:publish',
  'check:release',
  'fix',
  'lint',
  'lint:fix',
  'format',
  'format:check',
  'test',
  'fuzz',
  'coverage',
  'update',
] as const
export const toolVersions = {
  oxfmt: '0.66.0',
  oxlint: '1.93.0',
  'oxlint-plugin-slimdeer': '0.6.1',
  c8: '12.0.0',
  'istanbul-lib-coverage': '3.2.2',
}

export function repositoryScripts(
  root: string,
  snippets: string[] = [],
  options: { extraDevDependencies?: Record<string, string> } = {},
) {
  const before = contents(root, 'package.json')
  if (before === null) {
    throw new Error(
      'Repository commands require package.json. Initialize the package first, or omit repository/commands.',
    )
  }
  const manifest = JSON.parse(before)
  if (
    manifest.scripts !== undefined &&
    (!manifest.scripts ||
      typeof manifest.scripts !== 'object' ||
      Array.isArray(manifest.scripts))
  ) {
    throw new Error('package.json scripts must be an object')
  }
  const scripts = { ...manifest.scripts }
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies }
  const tasks = defaultTasks(dependencies, scripts)
  const { scripts: completeScripts, devDependencies } = completeManifestTools(
    manifest,
    scripts,
    dependencies,
    root,
    snippets,
    options.extraDevDependencies,
  )
  const configFile = '.config/repository-commands.json'
  const configBefore = contents(root, configFile)
  const config = {
    tasks,
    fileTools: fileTools(root, dependencies, snippets),
    updateStages: updateStages(root, scripts),
    testPatterns: [
      'test/**/*.test.mts',
      'test/**/*.test.mjs',
      'test/**/*.test.js',
      'test/**/*.test.cjs',
    ],
    fuzzPatterns: [
      'test/fuzz/**/*.test.mts',
      'test/fuzz/**/*.test.mjs',
      'test/fuzz/**/*.test.js',
    ],
  }
  const after = json({ ...manifest, scripts: completeScripts, devDependencies })
  return [
    {
      file: 'package.json',
      before,
      after:
        JSON.stringify(JSON.parse(before)) === JSON.stringify(JSON.parse(after))
          ? before
          : after,
    },
    {
      file: configFile,
      before: configBefore,
      after: configBefore ?? json(config),
    },
    {
      file: '.config/coverage.json',
      before: contents(root, '.config/coverage.json'),
      after:
        contents(root, '.config/coverage.json') ??
        json({
          threshold: 98,
          include: [
            'src/**/*.{mts,ts,mjs,cjs,js}',
            'scripts/**/*.{mts,ts,mjs,cjs,js}',
          ],
          exclude: ['**/*.d.ts', '**/*.d.mts', '**/*.d.cts'],
          platformExclude: {},
        }),
    },
  ]
}

export function defaultTasks(
  dependencies: Record<string, string>,
  scripts: Record<string, string>,
) {
  const tasks: Record<string, string[][]> = {
    check: [
      ['pnpm', 'run', 'format:check'],
      ['pnpm', 'run', 'lint'],
      ['pnpm', 'run', 'test'],
    ],
    fix: [
      ['pnpm', 'run', 'format'],
      ['pnpm', 'run', 'lint:fix'],
      ['pnpm', 'run', 'format:check'],
      ['pnpm', 'run', 'lint'],
    ],
    lint: [['pnpm', 'exec', 'oxlint', '--deny-warnings', '.']],
    'lint:fix': [['pnpm', 'exec', 'oxlint', '--fix', '.']],
    format: [['pnpm', 'exec', 'oxfmt', '.']],
    'format:check': [['pnpm', 'exec', 'oxfmt', '--check', '.']],
  }
  if (dependencies.eslint) {
    tasks.lint = [['pnpm', 'exec', 'eslint', '.']]
    tasks['lint:fix'] = [['pnpm', 'exec', 'eslint', '--fix', '.']]
  }
  if (dependencies.prettier) {
    tasks.format = [['pnpm', 'exec', 'prettier', '--write', '.']]
    tasks['format:check'] = [['pnpm', 'exec', 'prettier', '--check', '.']]
  }
  if (dependencies.vitest) {
    tasks.test = [['pnpm', 'exec', 'vitest', 'run']]
  }
  if (scripts['test:fuzz']) {
    tasks.fuzz = [['pnpm', 'run', 'test:fuzz']]
  }
  return tasks
}

export function mergePinnedDevDependencies(
  root: string,
  extraDevDependencies: Record<string, string>,
) {
  const before = contents(root, 'package.json')
  if (before === null) {
    return null
  }
  const manifest = JSON.parse(before)
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies }
  const devDependencies: Record<string, string> = {
    ...manifest.devDependencies,
  }
  for (const [pkg, version] of Object.entries(extraDevDependencies)) {
    if (!Object.hasOwn(dependencies, pkg)) {
      devDependencies[pkg] = version
    }
  }
  const sortedDevDeps: Record<string, string> = {}
  for (const key of Object.keys(devDependencies).toSorted()) {
    sortedDevDeps[key] = devDependencies[key]!
  }
  const after = json({ ...manifest, devDependencies: sortedDevDeps })
  return {
    file: 'package.json',
    before,
    after:
      JSON.stringify(JSON.parse(before)) === JSON.stringify(JSON.parse(after))
        ? before
        : after,
  }
}

function addPublishScripts(
  root: string,
  snippets: string[],
  scripts: Record<string, string>,
) {
  const ecosystems = detectPublishEcosystems(root)
  const candidates: ReadonlyArray<[boolean, string, string]> = [
    [
      snippets.includes('workflow/publish-npm') && ecosystems.npm,
      'publish:npm',
      'node .vowen/scripts/publish/npm.mts',
    ],
    [
      snippets.includes('workflow/publish-cargo') && ecosystems.cargo,
      'publish:cargo',
      'node .vowen/scripts/publish/cargo.mts',
    ],
    [
      snippets.includes('workflow/publish-brew'),
      'publish:brew',
      'node .vowen/scripts/publish/brew.mts',
    ],
    [
      snippets.includes('workflow/publish-brew'),
      'publish:brew:setup',
      'node .vowen/scripts/publish/setup-brew.mts',
    ],
  ]
  for (const [enabled, name, command] of candidates) {
    if (enabled && !Object.hasOwn(scripts, name)) {
      scripts[name] = command
    }
  }
}

function mergeManifestDevDependencies(
  manifestDevDeps: Record<string, string> | undefined,
  dependencies: Record<string, string>,
  extraDevDependencies: Record<string, string>,
) {
  const devDependencies = { ...manifestDevDeps }
  for (const [tool, version] of Object.entries({
    ...toolVersions,
    ...extraDevDependencies,
  })) {
    const skipped =
      (tool === 'oxlint' && Boolean(dependencies.eslint)) ||
      (tool === 'oxfmt' && Boolean(dependencies.prettier))
    if (!skipped && !Object.hasOwn(dependencies, tool)) {
      devDependencies[tool] = version
    }
  }
  return devDependencies
}

export function completeManifestTools(
  manifest: { devDependencies?: Record<string, string> },
  scripts: Record<string, string>,
  dependencies: Record<string, string>,
  root?: string,
  snippets: string[] = [],
  extraDevDependencies: Record<string, string> = {},
) {
  for (const name of scriptNames) {
    if (!Object.hasOwn(scripts, name)) {
      scripts[name] = `node .vowen/scripts/repository/commands.mts ${name}`
    }
  }
  if (root) {
    addPublishScripts(root, snippets, scripts)
  }
  const devDependencies = mergeManifestDevDependencies(
    manifest.devDependencies,
    dependencies,
    extraDevDependencies,
  )
  return { scripts, devDependencies }
}

export function updateStages(root: string, scripts: Record<string, string>) {
  const sharedUpdater = contents(root, '.vowen/scripts/update.mts') !== null
  const dependencyGate = scripts['update:check']
    ? [['pnpm', 'run', 'update:check']]
    : sharedUpdater
      ? [['pnpm', 'run', 'check']]
      : []
  const dependencyApply = scripts['update:dependencies']
    ? [['pnpm', 'run', 'update:dependencies']]
    : sharedUpdater
      ? [['node', '.vowen/scripts/update.mts']]
      : []
  return [
    {
      name: 'dependencies-and-tools',
      gate: dependencyGate,
      apply: dependencyApply,
      verify: [['pnpm', 'run', 'check']],
    },
    {
      name: 'vowen',
      gate: [['vowen', 'plan']],
      apply: [
        ['vowen', 'inline', '--apply'],
        ['pnpm', 'install'],
      ],
      verify: [['pnpm', 'run', 'coverage']],
    },
  ]
}

export function fileTools(
  root: string,
  dependencies: Record<string, string>,
  snippets: string[] = [],
) {
  const javascript = [
    '.js',
    '.mjs',
    '.cjs',
    '.jsx',
    '.ts',
    '.mts',
    '.cts',
    '.tsx',
  ]
  const native = ['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp']
  const lint = [
    {
      name: 'JavaScript/TypeScript',
      extensions: javascript,
      check: [
        'pnpm',
        'exec',
        dependencies.eslint ? 'eslint' : 'oxlint',
        ...(dependencies.eslint
          ? ['--max-warnings', '0']
          : ['--deny-warnings']),
        '--',
        '{files}',
      ],
      fix: [
        'pnpm',
        'exec',
        dependencies.eslint ? 'eslint' : 'oxlint',
        '--fix',
        '--',
        '{files}',
      ],
    },
  ]
  const formatter = dependencies.prettier ? 'prettier' : 'oxfmt'
  const format = [
    {
      name: 'Source and documents',
      extensions: [
        ...javascript,
        '.json',
        '.jsonc',
        '.md',
        '.mdx',
        '.yaml',
        '.yml',
        '.css',
        '.html',
      ],
      check: ['pnpm', 'exec', formatter, '--check', '--', '{files}'],
      fix: [
        'pnpm',
        'exec',
        formatter,
        ...(dependencies.prettier ? ['--write'] : []),
        '--',
        '{files}',
      ],
    },
  ]
  if (
    snippets.includes('settings/clang-tidy') ||
    contents(root, '.clang-tidy') !== null
  ) {
    lint.push({
      name: 'C/C++',
      extensions: native,
      check: ['clang-tidy', '{files}'],
      fix: ['clang-tidy', '--fix', '{files}'],
    })
  }
  if (
    snippets.includes('settings/clang-format') ||
    contents(root, '.clang-format') !== null
  ) {
    format.push({
      name: 'C/C++',
      extensions: native,
      check: ['clang-format', '--dry-run', '--Werror', '{files}'],
      fix: ['clang-format', '-i', '{files}'],
    })
  }
  if (
    snippets.includes('settings/clippy') ||
    contents(root, 'clippy.toml') !== null
  ) {
    lint.push({
      name: 'Rust',
      extensions: ['.rs'],
      check: ['node', '.vowen/scripts/lint/rust.mts', '--', '{files}'],
      fix: ['node', '.vowen/scripts/lint/rust.mts', '--fix', '--', '{files}'],
    })
  }
  if (
    snippets.includes('settings/rustfmt') ||
    contents(root, 'rustfmt.toml') !== null
  ) {
    format.push({
      name: 'Rust',
      extensions: ['.rs'],
      check: ['rustfmt', '--check', '{files}'],
      fix: ['rustfmt', '{files}'],
    })
  }
  return { lint, format }
}
