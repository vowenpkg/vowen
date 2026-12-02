/**
 * @file Human-readable failure reporter for the unified code-is-law gate.
 */

import type {
  CodeIsLawReport,
  LoggableCodeIsLawReport,
  SectionSummary,
} from './check-report-types.mts'
import { DEFAULT_OUTPUTS_MANIFEST } from './outputs-manifest.mts'

export type { CodeIsLawReport, LoggableCodeIsLawReport, SectionSummary }

const SECTION_SCRIPTS: ReadonlyArray<readonly [string, string, string]> = [
  ['agentsIndex', 'agents-index', 'check-agents-index.mts'],
  ['codeHygiene', 'code-hygiene', 'check-code-hygiene.mts'],
  ['fileSize', 'file-size', 'check-file-size.mts'],
  ['packageExports', 'package-exports', 'check-package-exports.mts'],
  ['packageIdentity', 'package-identity', 'check-package-identity.mts'],
  ['scriptSurface', 'script-surface', 'check-script-surface.mts'],
  ['skills', 'skills', 'check-skills.mts'],
  ['workspaceSoak', 'workspace-soak', 'check-workspace-soak.mts'],
  ['workflows', 'workflows', 'check-workflows.mts'],
  ['forbiddenFiles', 'forbidden-files', 'check-forbidden-files.mts'],
  ['gitHygiene', 'git-hygiene', 'check-git-hygiene.mts'],
  ['supplyChainConfig', 'supply-chain-config', 'check-supply-chain-config.mts'],
  ['telemetryLockdown', 'telemetry-lockdown', 'check-telemetry-lockdown.mts'],
  ['packageScripts', 'package-scripts', 'check-package-scripts.mts'],
  ['packageReadmes', 'package-readmes', 'check-package-readmes.mts'],
  ['linterConfig', 'linter-config', 'check-linter-config.mts'],
  ['perfBaselines', 'perf-baselines', 'check-perf-baselines.mts'],
  ['lockstep', 'lockstep', 'check-lockstep.mts'],
  ['publicSurface', 'public-surface', 'check-public-surface.mts'],
  ['testHygiene', 'test-hygiene', 'check-test-hygiene.mts'],
  ['jsonIntegrity', 'json-integrity', 'check-json-integrity.mts'],
  ['tsconfig', 'tsconfig', 'check-tsconfig.mts'],
  ['engines', 'engines', 'check-engines.mts'],
  ['readme', 'readme', 'check-readme.mts'],
  ['npmrc', 'npmrc', 'check-npmrc.mts'],
  ['cargoConfig', 'cargo-config', 'check-cargo-config.mts'],
  ['goMod', 'go-mod', 'check-go-mod.mts'],
  ['dockerHygiene', 'docker-hygiene', 'check-docker-hygiene.mts'],
  ['secrets', 'secrets', 'check-secrets.mts'],
  ['changelog', 'changelog', 'check-changelog.mts'],
  ['license', 'license', 'check-license.mts'],
  ['markdownHygiene', 'markdown-hygiene', 'check-markdown-hygiene.mts'],
  ['timelessDocs', 'timeless-docs', 'check-timeless-docs.mts'],
  ['pythonConfig', 'python-config', 'check-python-config.mts'],
  ['githubMeta', 'github-meta', 'check-github-meta.mts'],
  ['ghcr', 'ghcr', 'check-ghcr.mts'],
  ['mcpConfig', 'mcp-config', 'check-mcp-config.mts'],
  ['editorconfig', 'editorconfig', 'check-editorconfig.mts'],
  ['textHygiene', 'text-hygiene', 'check-text-hygiene.mts'],
  ['packageSecurity', 'package-security', 'check-package-security.mts'],
  ['lockfileHygiene', 'lockfile-hygiene', 'check-lockfile-hygiene.mts'],
  ['svgHygiene', 'svg-hygiene', 'check-svg-hygiene.mts'],
  ['htmlHygiene', 'html-hygiene', 'check-html-hygiene.mts'],
  ['miseConfig', 'mise-config', 'check-mise-config.mts'],
  ['nodeVersion', 'node-version', 'check-node-version.mts'],
  ['gitattributes', 'gitattributes', 'check-gitattributes.mts'],
  ['gitignore', 'gitignore', 'check-gitignore.mts'],
  ['pnpmWorkspace', 'pnpm-workspace', 'check-pnpm-workspace.mts'],
  ['claudeSettings', 'claude-settings', 'check-claude-settings.mts'],
  ['opencodeConfig', 'opencode-config', 'check-opencode-config.mts'],
  ['githooks', 'githooks', 'check-githooks.mts'],
  ['binScripts', 'bin-scripts', 'check-bin-scripts.mts'],
  ['patches', 'patches', 'check-patches.mts'],
  ['configSecurity', 'config-security', 'check-config-security.mts'],
  ['githubGovernance', 'github-governance', 'check-github-governance.mts'],
  ['codexConfig', 'codex-config', 'check-codex-config.mts'],
  ['agentBrowser', 'agent-browser', 'check-agent-browser.mts'],
  ['sfwBypass', 'sfw-bypass', 'check-sfw-bypass.mts'],
  ['gitAuthors', 'git-authors', 'check-git-authors.mts'],
  ['vowenConfig', 'vowen-config', 'check-vowen-config.mts'],
  ['shellScripts', 'shell-scripts', 'check-shell-scripts.mts'],
  ['oxfmtConfig', 'oxfmt-config', 'check-oxfmt-config.mts'],
  ['schemaFiles', 'schema-files', 'check-schema-files.mts'],
  ['envExample', 'env-example', 'check-env-example.mts'],
  ['dockerCompose', 'docker-compose', 'check-docker-compose.mts'],
  ['k8sHygiene', 'k8s-hygiene', 'check-k8s-hygiene.mts'],
  ['terraformHygiene', 'terraform-hygiene', 'check-terraform-hygiene.mts'],
  ['miseLock', 'mise-lock', 'check-mise-lock.mts'],
  ['snippetsLock', 'snippets-lock', 'check-snippets-lock.mts'],
  ['imageOptConfig', 'image-opt-config', 'check-image-opt-config.mts'],
  [
    'governanceSettings',
    'governance-settings',
    'check-governance-settings.mts',
  ],
  ['templateHygiene', 'template-hygiene', 'check-template-hygiene.mts'],
  ['symlinks', 'symlinks', 'check-symlinks.mts'],
  ['caseCollisions', 'case-collisions', 'check-case-collisions.mts'],
  ['emptyFiles', 'empty-files', 'check-empty-files.mts'],
  ['packageManager', 'package-manager', 'check-package-manager.mts'],
  ['apiSpecs', 'api-specs', 'check-api-specs.mts'],
  ['astGrepConfig', 'ast-grep-config', 'check-ast-grep-config.mts'],
  ['makefileHygiene', 'makefile-hygiene', 'check-makefile-hygiene.mts'],
  ['vowenChecks', 'vowen-checks', 'check-vowen-checks.mts'],
  ['bundles', 'bundles', 'check-bundles.mts'],
  ['aiCatalog', 'ai-catalog', 'check-ai-catalog.mts'],
  ['erasableTs', 'erasable-ts', 'check-erasable-ts.mts'],
  ['nodeImports', 'node-imports', 'check-node-imports.mts'],
  ['workspaceDeps', 'workspace-deps', 'check-workspace-deps.mts'],
  ['devcontainer', 'devcontainer', 'check-devcontainer.mts'],
  ['precommitConfig', 'precommit-config', 'check-precommit-config.mts'],
  ['renovateConfig', 'renovate-config', 'check-renovate-config.mts'],
  ['helmCharts', 'helm-chart', 'check-helm-chart.mts'],
  ['rubyGemfile', 'ruby-gemfile', 'check-ruby-gemfile.mts'],
  ['javaGradle', 'java-gradle', 'check-java-gradle.mts'],
  ['edgeHosting', 'edge-hosting', 'check-edge-hosting.mts'],
  [
    'markdownlintConfig',
    'markdownlint-config',
    'check-markdownlint-config.mts',
  ],
  ['tazeConfig', 'taze-config', 'check-taze-config.mts'],
  ['vitestConfig', 'vitest-config', 'check-vitest-config.mts'],
  ['playwrightConfig', 'playwright-config', 'check-playwright-config.mts'],
  ['rolldownConfig', 'rolldown-config', 'check-rolldown-config.mts'],
  ['prettierIgnore', 'prettier-ignore', 'check-prettier-ignore.mts'],
  ['sqlHygiene', 'sql-hygiene', 'check-sql-hygiene.mts'],
  ['codifyWiring', 'codify-wiring', 'check-codify-wiring.mts'],
  ['graphqlHygiene', 'graphql-hygiene', 'check-graphql-hygiene.mts'],
  ['protobufHygiene', 'protobuf-hygiene', 'check-protobuf-hygiene.mts'],
  ['nginxConfig', 'nginx-config', 'check-nginx-config.mts'],
  ['systemdUnits', 'systemd-units', 'check-systemd-units.mts'],
  ['ansibleHygiene', 'ansible-hygiene', 'check-ansible-hygiene.mts'],
  ['gitlabCi', 'gitlab-ci', 'check-gitlab-ci.mts'],
  ['circleciConfig', 'circleci-config', 'check-circleci-config.mts'],
  ['biomeConfig', 'biome-config', 'check-biome-config.mts'],
  ['denoConfig', 'deno-config', 'check-deno-config.mts'],
  ['bunConfig', 'bun-config', 'check-bun-config.mts'],
  ['nixFlake', 'nix-flake', 'check-nix-flake.mts'],
  ['swiftPackage', 'swift-package', 'check-swift-package.mts'],
  ['dotnetProject', 'dotnet-project', 'check-dotnet-project.mts'],
  ['claudePlugin', 'claude-plugin', 'check-claude-plugin.mts'],
  ['viteConfig', 'vite-config', 'check-vite-config.mts'],
  ['dockerignore', 'dockerignore', 'check-dockerignore.mts'],
  ['npmignore', 'npmignore', 'check-npmignore.mts'],
  ['turboNxConfig', 'turbo-nx-config', 'check-turbo-nx-config.mts'],
  ['cspHeaders', 'csp-headers', 'check-csp-headers.mts'],
  ['robotsSecurityTxt', 'robots-security-txt', 'check-robots-security-txt.mts'],
  ['htaccessConfig', 'htaccess-config', 'check-htaccess-config.mts'],
  ['caddyfile', 'caddyfile', 'check-caddyfile.mts'],
  ['haproxyConfig', 'haproxy-config', 'check-haproxy-config.mts'],
  ['awsSamCfn', 'aws-sam-cfn', 'check-aws-sam-cfn.mts'],
  ['serverlessConfig', 'serverless-config', 'check-serverless-config.mts'],
  ['pulumiConfig', 'pulumi-config', 'check-pulumi-config.mts'],
  ['vagrantfile', 'vagrantfile', 'check-vagrantfile.mts'],
  ['packerConfig', 'packer-config', 'check-packer-config.mts'],
  ['phpComposer', 'php-composer', 'check-php-composer.mts'],
  ['elixirMix', 'elixir-mix', 'check-elixir-mix.mts'],
  ['dartPubspec', 'dart-pubspec', 'check-dart-pubspec.mts'],
  ['mavenPom', 'maven-pom', 'check-maven-pom.mts'],
  ['justfileTaskfile', 'justfile-taskfile', 'check-justfile-taskfile.mts'],
  ['azurePipelines', 'azure-pipelines', 'check-azure-pipelines.mts'],
  [
    'bitbucketPipelines',
    'bitbucket-pipelines',
    'check-bitbucket-pipelines.mts',
  ],
  ['buildkitePipeline', 'buildkite-pipeline', 'check-buildkite-pipeline.mts'],
  ['travisCi', 'travis-ci', 'check-travis-ci.mts'],
  ['goreleaserConfig', 'goreleaser-config', 'check-goreleaser-config.mts'],
  ['nextConfig', 'next-config', 'check-next-config.mts'],
  ['astroSvelteConfig', 'astro-svelte-config', 'check-astro-svelte-config.mts'],
  ['jestConfig', 'jest-config', 'check-jest-config.mts'],
  ['eslintConfig', 'eslint-config', 'check-eslint-config.mts'],
  ['storybookConfig', 'storybook-config', 'check-storybook-config.mts'],
  ['cursorRules', 'cursor-rules', 'check-cursor-rules.mts'],
  ['vscodeSettings', 'vscode-settings', 'check-vscode-settings.mts'],
  ['kustomizeConfig', 'kustomize-config', 'check-kustomize-config.mts'],
  ['argoFlux', 'argo-flux', 'check-argo-flux.mts'],
  ['prometheusConfig', 'prometheus-config', 'check-prometheus-config.mts'],
  ['cmakeHygiene', 'cmake-hygiene', 'check-cmake-hygiene.mts'],
  ['bazelConfig', 'bazel-config', 'check-bazel-config.mts'],
  ['mesonBuild', 'meson-build', 'check-meson-build.mts'],
  ['conanVcpkg', 'conan-vcpkg', 'check-conan-vcpkg.mts'],
  ['zigBuild', 'zig-build', 'check-zig-build.mts'],
  ['declarativePacks', 'declarative-packs', 'rule-packs.mts'],
  ['crossFileParity', 'cross-file-parity', 'check-cross-file-parity.mts'],
  ['proseRecipes', 'prose-recipes', 'check-prose-recipes.mts'],
  ['noBarrelFiles', 'no-barrel-files', 'check-no-barrel-files.mts'],
  ['sourceInvariants', 'source-invariants', 'source-invariants.mts'],
]

function isSectionSummary(value: unknown): value is SectionSummary {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as SectionSummary).ok === 'boolean' &&
    typeof (value as SectionSummary).violations === 'number'
  )
}

export function logReportFailures(report: CodeIsLawReport): void {
  const reportEntries = new Map<string, unknown>(Object.entries(report))
  if (!report.catalog.ok && report.catalog.reason) {
    console.error(`FAIL catalog: ${report.catalog.reason}`)
  }
  for (const failure of report.outputs.failures) {
    console.error(
      `FAIL output ${failure.output} (${failure.generator}): ${failure.reason}`,
    )
  }
  for (const file of report.outputs.unregistered) {
    console.error(
      `FAIL unregistered output "${file}": register its .mts generator in ${DEFAULT_OUTPUTS_MANIFEST}`,
    )
  }
  for (const cliPath of report.catalog.undocumentedClis) {
    console.error(
      `FAIL undocumented CLI "${cliPath}": add ScriptMeta.describe or a leading @file doc comment`,
    )
  }
  for (const issue of report.catalogQuality?.issues ?? []) {
    if (!report.catalog.undocumentedClis.includes(issue.path)) {
      console.error(`FAIL catalog-quality ${issue.path}: ${issue.reason}`)
    }
  }
  for (const file of report.dataPlacement.misplaced) {
    console.error(
      `FAIL data-placement "${file}": move generated data out of .config/ into data/`,
    )
  }
  for (const [key, label, script] of SECTION_SCRIPTS) {
    const section = reportEntries.get(key)
    if (isSectionSummary(section) && !section.ok) {
      console.error(
        `FAIL ${label}: ${section.violations} violation(s); run: node packages/check/codify/${script}`,
      )
    }
  }
  if (!report.shellHook.ok) {
    console.error(`FAIL shell-hook: ${report.shellHook.reason}`)
  }
}
