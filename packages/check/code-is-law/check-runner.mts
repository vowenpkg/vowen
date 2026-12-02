/**
 * @file Section-check execution helper for the unified code-is-law gate.
 *   Runs every standalone repository check module and returns summarized
 *   report sections along with an aggregate pass/fail boolean.
 */

import { existsSync } from 'node:fs'
import path from 'node:path'

import {
  isCleanBlobCacheDisabled,
  loadCleanBlobCacheAsync,
  loadScriptCatalogCacheAsync,
  loadSkillsCacheAsync,
  saveCleanBlobCache,
  selectHotFilesToPrewarm,
} from './blob-cache.mts'
import {
  buildRepoFileIndexAsync,
  getActiveRepoFileIndex,
  prefetchGitDirtyFilesAsync,
  prefetchGitGrepAsync,
  prewarmTextCacheAsync,
  withRepoFileIndex,
  withRepoFileIndexAsync,
} from './shared.mts'
import type { RepoFileIndex } from './shared.mts'

import { checkAgentBrowser } from './check-agent-browser.mts'
import { checkAgentsIndex } from './check-agents-index.mts'
import { checkAiCatalog } from './check-ai-catalog.mts'
import { checkApiSpecs } from './check-api-specs.mts'
import { checkBinScripts } from './check-bin-scripts.mts'
import { checkBundles } from './check-bundles.mts'
import { checkCargoConfig } from './check-cargo-config.mts'
import { checkCaseCollisions } from './check-case-collisions.mts'
import { checkChangelog } from './check-changelog.mts'
import { checkClaudeSettings } from './check-claude-settings.mts'
import { checkCodeHygiene } from './check-code-hygiene.mts'
import { checkCodexConfig } from './check-codex-config.mts'
import { checkConfigSecurity } from './check-config-security.mts'
import { checkDevcontainer } from './check-devcontainer.mts'
import { checkDockerCompose } from './check-docker-compose.mts'
import { checkDockerHygiene } from './check-docker-hygiene.mts'
import { checkEdgeHosting } from './check-edge-hosting.mts'
import { checkEditorconfig } from './check-editorconfig.mts'
import { checkEmptyFiles } from './check-empty-files.mts'
import { checkEngines } from './check-engines.mts'
import { checkEnvExample } from './check-env-example.mts'
import { checkErasableTs } from './check-erasable-ts.mts'
import { checkFileSizes } from './check-file-size.mts'
import { checkForbiddenFiles } from './check-forbidden-files.mts'
import { checkGitAuthors } from './check-git-authors.mts'
import { checkGitHygiene } from './check-git-hygiene.mts'
import { checkGitattributes } from './check-gitattributes.mts'
import { checkGithooks } from './check-githooks.mts'
import { checkGithubGovernance } from './check-github-governance.mts'
import { checkGithubMeta } from './check-github-meta.mts'
import { checkGitignore } from './check-gitignore.mts'
import { checkGoMod } from './check-go-mod.mts'
import { checkGovernanceSettings } from './check-governance-settings.mts'
import { checkHelmCharts } from './check-helm-chart.mts'
import { checkHtmlHygiene } from './check-html-hygiene.mts'
import { checkImageOptConfig } from './check-image-opt-config.mts'
import { checkJavaGradle } from './check-java-gradle.mts'
import { checkJsonIntegrity } from './check-json-integrity.mts'
import { checkK8sHygiene } from './check-k8s-hygiene.mts'
import { checkLicense } from './check-license.mts'
import { checkLinterConfig } from './check-linter-config.mts'
import { checkLockfileHygiene } from './check-lockfile-hygiene.mts'
import { checkLockstep } from './check-lockstep.mts'
import { checkMakefileHygiene } from './check-makefile-hygiene.mts'
import { checkMarkdownHygiene } from './check-markdown-hygiene.mts'
import { checkMcpConfig } from './check-mcp-config.mts'
import { checkMiseConfig } from './check-mise-config.mts'
import { checkMiseLock } from './check-mise-lock.mts'
import { checkNodeImports } from './check-node-imports.mts'
import { checkNodeVersion } from './check-node-version.mts'
import { checkNpmrc } from './check-npmrc.mts'
import { checkOpencodeConfig } from './check-opencode-config.mts'
import { checkOxfmtConfig } from './check-oxfmt-config.mts'
import { checkWorkspacePackageExports } from './check-package-exports.mts'
import { checkPackageIdentity } from './check-package-identity.mts'
import { checkPackageManager } from './check-package-manager.mts'
import { checkPackageScripts } from './check-package-scripts.mts'
import { checkPackageSecurity } from './check-package-security.mts'
import { checkPatches } from './check-patches.mts'
import { checkPerfBaselines } from './check-perf-baselines.mts'
import { checkPnpmWorkspace } from './check-pnpm-workspace.mts'
import { checkPrecommitConfig } from './check-precommit-config.mts'
import { scanProseRecipes } from './check-prose-recipes.mts'
import { checkPublicSurface } from './check-public-surface.mts'
import { checkPythonConfig } from './check-python-config.mts'
import { checkReadme } from './check-readme.mts'
import { checkRenovateConfig } from './check-renovate-config.mts'
import type { CodeIsLawReport } from './check-report.mts'
import { checkRubyGemfile } from './check-ruby-gemfile.mts'
import { checkSchemaFiles } from './check-schema-files.mts'
import { checkScriptSurface } from './check-script-surface.mts'
import { checkSecrets } from './check-secrets.mts'
import { checkSfwBypass } from './check-sfw-bypass.mts'
import { checkShellScripts } from './check-shell-scripts.mts'
import { checkSkillsCatalog } from './check-skills.mts'
import { checkSnippetsLock } from './check-snippets-lock.mts'
import { checkSupplyChainConfig } from './check-supply-chain-config.mts'
import { checkSvgHygiene } from './check-svg-hygiene.mts'
import { checkSymlinks } from './check-symlinks.mts'
import { checkTelemetryLockdown } from './check-telemetry-lockdown.mts'
import { checkTemplateHygiene } from './check-template-hygiene.mts'
import { checkTerraformHygiene } from './check-terraform-hygiene.mts'
import { checkTestHygiene } from './check-test-hygiene.mts'
import { checkTextHygiene } from './check-text-hygiene.mts'
import { checkTsconfigs } from './check-tsconfig.mts'
import { checkVowenChecks } from './check-vowen-checks.mts'
import { checkVowenConfig } from './check-vowen-config.mts'
import { checkWorkflows } from './check-workflows.mts'
import { checkWorkspaceDeps } from './check-workspace-deps.mts'
import { checkWorkspaceSoak } from './check-workspace-soak.mts'
import { checkAnsibleHygiene } from './check-ansible-hygiene.mts'
import { checkBiomeConfig } from './check-biome-config.mts'
import { checkBunConfig } from './check-bun-config.mts'
import { checkCircleciConfig } from './check-circleci-config.mts'
import { checkDenoConfig } from './check-deno-config.mts'
import { checkDotnetProject } from './check-dotnet-project.mts'
import { checkGitlabCi } from './check-gitlab-ci.mts'
import { checkGraphqlHygiene } from './check-graphql-hygiene.mts'
import { checkMarkdownlintConfig } from './check-markdownlint-config.mts'
import { checkNginxConfig } from './check-nginx-config.mts'
import { checkNixFlake } from './check-nix-flake.mts'
import { checkPlaywrightConfig } from './check-playwright-config.mts'
import { checkPrettierIgnore } from './check-prettier-ignore.mts'
import { checkProtobufHygiene } from './check-protobuf-hygiene.mts'
import { checkRolldownConfig } from './check-rolldown-config.mts'
import { checkSqlHygiene } from './check-sql-hygiene.mts'
import { checkSwiftPackage } from './check-swift-package.mts'
import { checkSystemdUnits } from './check-systemd-units.mts'
import { checkTazeConfig } from './check-taze-config.mts'
import { checkVitestConfig } from './check-vitest-config.mts'
import { checkAwsSamCfn } from './check-aws-sam-cfn.mts'
import { checkCaddyfile } from './check-caddyfile.mts'
import { checkClaudePlugin } from './check-claude-plugin.mts'
import { checkCspHeaders } from './check-csp-headers.mts'
import { checkDartPubspec } from './check-dart-pubspec.mts'
import { checkDockerignore } from './check-dockerignore.mts'
import { checkElixirMix } from './check-elixir-mix.mts'
import { checkHaproxyConfig } from './check-haproxy-config.mts'
import { checkHtaccessConfig } from './check-htaccess-config.mts'
import { checkJustfileTaskfile } from './check-justfile-taskfile.mts'
import { checkMavenPom } from './check-maven-pom.mts'
import { checkNpmignore } from './check-npmignore.mts'
import { checkPackerConfig } from './check-packer-config.mts'
import { checkPhpComposer } from './check-php-composer.mts'
import { checkPulumiConfig } from './check-pulumi-config.mts'
import { checkRobotsSecurityTxt } from './check-robots-security-txt.mts'
import { checkServerlessConfig } from './check-serverless-config.mts'
import { checkTurboNxConfig } from './check-turbo-nx-config.mts'
import { checkVagrantfile } from './check-vagrantfile.mts'
import { checkViteConfig } from './check-vite-config.mts'
import { checkArgoFlux } from './check-argo-flux.mts'
import { checkAstroSvelteConfig } from './check-astro-svelte-config.mts'
import { checkAzurePipelines } from './check-azure-pipelines.mts'
import { checkBazelConfig } from './check-bazel-config.mts'
import { checkBitbucketPipelines } from './check-bitbucket-pipelines.mts'
import { checkBuildkitePipeline } from './check-buildkite-pipeline.mts'
import { checkCmakeHygiene } from './check-cmake-hygiene.mts'
import { checkConanVcpkg } from './check-conan-vcpkg.mts'
import { checkCursorRules } from './check-cursor-rules.mts'
import { checkEslintConfig } from './check-eslint-config.mts'
import { checkGoreleaserConfig } from './check-goreleaser-config.mts'
import { checkJestConfig } from './check-jest-config.mts'
import { checkKustomizeConfig } from './check-kustomize-config.mts'
import { checkMesonBuild } from './check-meson-build.mts'
import { checkNextConfig } from './check-next-config.mts'
import { checkPrometheusConfig } from './check-prometheus-config.mts'
import { checkStorybookConfig } from './check-storybook-config.mts'
import { checkTravisCi } from './check-travis-ci.mts'
import { checkVscodeSettings } from './check-vscode-settings.mts'
import { checkZigBuild } from './check-zig-build.mts'
import { checkCrossFileParity } from './check-cross-file-parity.mts'
import { checkDeclarativeRulePacks } from './rule-packs.mts'

export type RepoReportSections = Omit<
  CodeIsLawReport,
  'ok' | 'catalog' | 'outputs' | 'dataPlacement' | 'shellHook'
>

function resolveProsePaths(rootDir: string, includeDocs: boolean): string[] {
  const paths = ['skills', 'agents', '.agents']
  if (existsSync(path.resolve(rootDir, 'packages/ai/catalog/skills'))) {
    paths.push('packages/ai/catalog/skills')
  }
  if (includeDocs) {
    paths.push('docs')
  }
  return paths
}

function summarize<T extends { ok: boolean; violations: readonly unknown[] }>(
  result: T,
): Omit<T, 'violations'> & { violations: number } {
  const { violations, ...rest } = result
  return { ...rest, violations: violations.length }
}

export function runRepoSectionChecks(
  rootDir: string,
  includeDocs: boolean,
): { ok: boolean; sections: RepoReportSections } {
  return withRepoFileIndex(rootDir, index => {
    if (index.cleanBlobs) {
      index.cleanBlobs.deferSave = true
    }
    const agentsIndexSummary = checkAgentsIndex(rootDir)
    const sections: RepoReportSections = {
    agentsIndex: {
      ok: agentsIndexSummary.ok,
      indexedDocs: agentsIndexSummary.indexedDocs.length,
      violations: agentsIndexSummary.violations.length,
    },
    codeHygiene: summarize(checkCodeHygiene(rootDir)),
    packageExports: summarize(checkWorkspacePackageExports(rootDir)),
    scriptSurface: summarize(checkScriptSurface(rootDir)),
    skills: summarize(checkSkillsCatalog(rootDir)),
    workspaceSoak: summarize(checkWorkspaceSoak(rootDir)),
    workflows: summarize(checkWorkflows(rootDir)),
    forbiddenFiles: summarize(checkForbiddenFiles(rootDir)),
    gitHygiene: summarize(checkGitHygiene(rootDir)),
    supplyChainConfig: summarize(checkSupplyChainConfig(rootDir)),
    packageScripts: summarize(checkPackageScripts(rootDir)),
    linterConfig: summarize(checkLinterConfig(rootDir)),
    perfBaselines: summarize(checkPerfBaselines(rootDir)),
    packageIdentity: summarize(checkPackageIdentity(rootDir)),
    lockstep: summarize(checkLockstep(rootDir)),
    telemetryLockdown: summarize(checkTelemetryLockdown(rootDir)),
    publicSurface: summarize(checkPublicSurface(rootDir)),
    fileSize: summarize(checkFileSizes(rootDir)),
    testHygiene: summarize(checkTestHygiene(rootDir)),
    jsonIntegrity: summarize(checkJsonIntegrity(rootDir)),
    tsconfig: summarize(checkTsconfigs(rootDir)),
    engines: summarize(checkEngines(rootDir)),
    readme: summarize(checkReadme(rootDir)),
    npmrc: summarize(checkNpmrc(rootDir)),
    cargoConfig: summarize(checkCargoConfig(rootDir)),
    goMod: summarize(checkGoMod(rootDir)),
    dockerHygiene: summarize(checkDockerHygiene(rootDir)),
    secrets: summarize(checkSecrets(rootDir)),
    changelog: summarize(checkChangelog(rootDir)),
    license: summarize(checkLicense(rootDir)),
    markdownHygiene: summarize(checkMarkdownHygiene(rootDir)),
    pythonConfig: summarize(checkPythonConfig(rootDir)),
    githubMeta: summarize(checkGithubMeta(rootDir)),
    mcpConfig: summarize(checkMcpConfig(rootDir)),
    editorconfig: summarize(checkEditorconfig(rootDir)),
    textHygiene: summarize(checkTextHygiene(rootDir)),
    packageSecurity: summarize(checkPackageSecurity(rootDir)),
    lockfileHygiene: summarize(checkLockfileHygiene(rootDir)),
    svgHygiene: summarize(checkSvgHygiene(rootDir)),
    htmlHygiene: summarize(checkHtmlHygiene(rootDir)),
    miseConfig: summarize(checkMiseConfig(rootDir)),
    nodeVersion: summarize(checkNodeVersion(rootDir)),
    gitattributes: summarize(checkGitattributes(rootDir)),
    gitignore: summarize(checkGitignore(rootDir)),
    pnpmWorkspace: summarize(checkPnpmWorkspace(rootDir)),
    claudeSettings: summarize(checkClaudeSettings(rootDir)),
    opencodeConfig: summarize(checkOpencodeConfig(rootDir)),
    githooks: summarize(checkGithooks(rootDir)),
    binScripts: summarize(checkBinScripts(rootDir)),
    patches: summarize(checkPatches(rootDir)),
    configSecurity: summarize(checkConfigSecurity(rootDir)),
    githubGovernance: summarize(checkGithubGovernance(rootDir)),
    codexConfig: summarize(checkCodexConfig(rootDir)),
    agentBrowser: summarize(checkAgentBrowser(rootDir)),
    sfwBypass: summarize(checkSfwBypass(rootDir)),
    gitAuthors: summarize(checkGitAuthors(rootDir)),
    vowenConfig: summarize(checkVowenConfig(rootDir)),
    shellScripts: summarize(checkShellScripts(rootDir)),
    oxfmtConfig: summarize(checkOxfmtConfig(rootDir)),
    schemaFiles: summarize(checkSchemaFiles(rootDir)),
    envExample: summarize(checkEnvExample(rootDir)),
    dockerCompose: summarize(checkDockerCompose(rootDir)),
    k8sHygiene: summarize(checkK8sHygiene(rootDir)),
    terraformHygiene: summarize(checkTerraformHygiene(rootDir)),
    miseLock: summarize(checkMiseLock(rootDir)),
    snippetsLock: summarize(checkSnippetsLock(rootDir)),
    imageOptConfig: summarize(checkImageOptConfig(rootDir)),
    governanceSettings: summarize(checkGovernanceSettings(rootDir)),
    templateHygiene: summarize(checkTemplateHygiene(rootDir)),
    symlinks: summarize(checkSymlinks(rootDir)),
    caseCollisions: summarize(checkCaseCollisions(rootDir)),
    emptyFiles: summarize(checkEmptyFiles(rootDir)),
    packageManager: summarize(checkPackageManager(rootDir)),
    apiSpecs: summarize(checkApiSpecs(rootDir)),
    makefileHygiene: summarize(checkMakefileHygiene(rootDir)),
    vowenChecks: summarize(checkVowenChecks(rootDir)),
    bundles: summarize(checkBundles(rootDir)),
    aiCatalog: summarize(checkAiCatalog(rootDir)),
    erasableTs: summarize(checkErasableTs(rootDir)),
    nodeImports: summarize(checkNodeImports(rootDir)),
    workspaceDeps: summarize(checkWorkspaceDeps(rootDir)),
    devcontainer: summarize(checkDevcontainer(rootDir)),
    precommitConfig: summarize(checkPrecommitConfig(rootDir)),
    renovateConfig: summarize(checkRenovateConfig(rootDir)),
    helmCharts: summarize(checkHelmCharts(rootDir)),
    rubyGemfile: summarize(checkRubyGemfile(rootDir)),
    javaGradle: summarize(checkJavaGradle(rootDir)),
    edgeHosting: summarize(checkEdgeHosting(rootDir)),
    markdownlintConfig: summarize(checkMarkdownlintConfig(rootDir)),
    tazeConfig: summarize(checkTazeConfig(rootDir)),
    vitestConfig: summarize(checkVitestConfig(rootDir)),
    playwrightConfig: summarize(checkPlaywrightConfig(rootDir)),
    rolldownConfig: summarize(checkRolldownConfig(rootDir)),
    prettierIgnore: summarize(checkPrettierIgnore(rootDir)),
    sqlHygiene: summarize(checkSqlHygiene(rootDir)),
    graphqlHygiene: summarize(checkGraphqlHygiene(rootDir)),
    protobufHygiene: summarize(checkProtobufHygiene(rootDir)),
    nginxConfig: summarize(checkNginxConfig(rootDir)),
    systemdUnits: summarize(checkSystemdUnits(rootDir)),
    ansibleHygiene: summarize(checkAnsibleHygiene(rootDir)),
    gitlabCi: summarize(checkGitlabCi(rootDir)),
    circleciConfig: summarize(checkCircleciConfig(rootDir)),
    biomeConfig: summarize(checkBiomeConfig(rootDir)),
    denoConfig: summarize(checkDenoConfig(rootDir)),
    bunConfig: summarize(checkBunConfig(rootDir)),
    nixFlake: summarize(checkNixFlake(rootDir)),
    swiftPackage: summarize(checkSwiftPackage(rootDir)),
    dotnetProject: summarize(checkDotnetProject(rootDir)),
    claudePlugin: summarize(checkClaudePlugin(rootDir)),
    viteConfig: summarize(checkViteConfig(rootDir)),
    dockerignore: summarize(checkDockerignore(rootDir)),
    npmignore: summarize(checkNpmignore(rootDir)),
    turboNxConfig: summarize(checkTurboNxConfig(rootDir)),
    cspHeaders: summarize(checkCspHeaders(rootDir)),
    robotsSecurityTxt: summarize(checkRobotsSecurityTxt(rootDir)),
    htaccessConfig: summarize(checkHtaccessConfig(rootDir)),
    caddyfile: summarize(checkCaddyfile(rootDir)),
    haproxyConfig: summarize(checkHaproxyConfig(rootDir)),
    awsSamCfn: summarize(checkAwsSamCfn(rootDir)),
    serverlessConfig: summarize(checkServerlessConfig(rootDir)),
    pulumiConfig: summarize(checkPulumiConfig(rootDir)),
    vagrantfile: summarize(checkVagrantfile(rootDir)),
    packerConfig: summarize(checkPackerConfig(rootDir)),
    phpComposer: summarize(checkPhpComposer(rootDir)),
    elixirMix: summarize(checkElixirMix(rootDir)),
    dartPubspec: summarize(checkDartPubspec(rootDir)),
    mavenPom: summarize(checkMavenPom(rootDir)),
    justfileTaskfile: summarize(checkJustfileTaskfile(rootDir)),
    azurePipelines: summarize(checkAzurePipelines(rootDir)),
    bitbucketPipelines: summarize(checkBitbucketPipelines(rootDir)),
    buildkitePipeline: summarize(checkBuildkitePipeline(rootDir)),
    travisCi: summarize(checkTravisCi(rootDir)),
    goreleaserConfig: summarize(checkGoreleaserConfig(rootDir)),
    nextConfig: summarize(checkNextConfig(rootDir)),
    astroSvelteConfig: summarize(checkAstroSvelteConfig(rootDir)),
    jestConfig: summarize(checkJestConfig(rootDir)),
    eslintConfig: summarize(checkEslintConfig(rootDir)),
    storybookConfig: summarize(checkStorybookConfig(rootDir)),
    cursorRules: summarize(checkCursorRules(rootDir)),
    vscodeSettings: summarize(checkVscodeSettings(rootDir)),
    kustomizeConfig: summarize(checkKustomizeConfig(rootDir)),
    argoFlux: summarize(checkArgoFlux(rootDir)),
    prometheusConfig: summarize(checkPrometheusConfig(rootDir)),
    cmakeHygiene: summarize(checkCmakeHygiene(rootDir)),
    bazelConfig: summarize(checkBazelConfig(rootDir)),
    mesonBuild: summarize(checkMesonBuild(rootDir)),
    conanVcpkg: summarize(checkConanVcpkg(rootDir)),
    zigBuild: summarize(checkZigBuild(rootDir)),
    declarativePacks: summarize(checkDeclarativeRulePacks(rootDir)),
    crossFileParity: summarize(checkCrossFileParity(rootDir)),
    proseRecipes: summarize(
      scanProseRecipes(rootDir, {
        paths: resolveProsePaths(rootDir, includeDocs),
      }),
    ),
  }

    if (index.cleanBlobs) {
      index.cleanBlobs.deferSave = false
      saveCleanBlobCache(rootDir, index.cleanBlobs, true)
    }
    const ok = Object.values(sections).every(section => section.ok)
    return { ok, sections }
  })
}

const RUNNER_DIRTY_ROOTS = [
  'test',
  'src',
  'scripts',
  'packages/check',
  'template',
  'agents',
  'docs',
  '.vowen/scripts',
  'packages/ai/catalog/skills',
] as const

export async function withPrefetchedRepoIndexAsync<T>(
  rootDir: string,
  includeCatalogCache: boolean,
  fn: (index: RepoFileIndex, ready: Promise<void>) => T | Promise<T>,
): Promise<T> {
  const existingIndex = getActiveRepoFileIndex(rootDir)
  if (existingIndex) {
    return await fn(existingIndex, Promise.resolve())
  }
  const cacheDisabled = isCleanBlobCacheDisabled()
  const indexPromise = buildRepoFileIndexAsync(rootDir, cacheDisabled)
  const grepCache = new Map<string, ReadonlySet<string> | null>()
  const dirtyPromise = cacheDisabled
    ? Promise.resolve(null)
    : prefetchGitDirtyFilesAsync(rootDir, RUNNER_DIRTY_ROOTS)
  const blobsPromise = cacheDisabled
    ? Promise.resolve(undefined)
    : loadCleanBlobCacheAsync(rootDir)
  const skillsPromise = cacheDisabled
    ? Promise.resolve(undefined)
    : loadSkillsCacheAsync(rootDir)
  const catalogPromise =
    cacheDisabled || !includeCatalogCache
      ? Promise.resolve(undefined)
      : loadScriptCatalogCacheAsync(rootDir)
  const launchGreps = (
    blobs: Awaited<typeof blobsPromise>,
  ): Promise<unknown> =>
    Promise.all([
      (blobs?.scopes.get('test-hygiene')?.size ?? 0) === 0
        ? prefetchGitGrepAsync(
            rootDir,
            ['debugger', '.only'],
            ['test', 'src', 'scripts', 'packages/check'],
            grepCache,
          )
        : Promise.resolve(),
      (blobs?.scopes.get('template-hygiene')?.size ?? 0) === 0
        ? prefetchGitGrepAsync(
            rootDir,
            ['<<<<<<< ', '>>>>>>> ', '/Users/', '/home/'],
            ['template'],
            grepCache,
          )
        : Promise.resolve(),
    ])
  const earlyGrepPromise = includeCatalogCache
    ? undefined
    : blobsPromise.then(launchGreps)
  return await withRepoFileIndexAsync(
    rootDir,
    async index => {
      const [dirtyFiles, preloadedBlobs, preloadedSkills, preloadedCatalog] =
        await Promise.all([
          dirtyPromise,
          blobsPromise,
          skillsPromise,
          catalogPromise,
        ])
      if (dirtyFiles !== null) {
        index.dirtyFiles = dirtyFiles
      }
      if (preloadedBlobs) {
        index.cleanBlobs = preloadedBlobs
      }
      if (preloadedSkills) {
        index.skillsCache = preloadedSkills
      }
      if (preloadedCatalog) {
        index.scriptCatalogCache = preloadedCatalog
      }
      const ready = Promise.all([
        prewarmTextCacheAsync(index, selectHotFilesToPrewarm(index)),
        earlyGrepPromise ?? launchGreps(preloadedBlobs),
      ]).then(() => {
        for (const [k, v] of grepCache) {
          index.grepCache.set(k, v)
        }
      })
      return await fn(index, ready)
    },
    indexPromise,
  )
}

export async function runRepoSectionChecksAsync(
  rootDir: string,
  includeDocs: boolean,
): Promise<{ ok: boolean; sections: RepoReportSections }> {
  return await withPrefetchedRepoIndexAsync(
    rootDir,
    false,
    async (_index, ready) => {
      await ready
      return runRepoSectionChecks(rootDir, includeDocs)
    },
  )
}
