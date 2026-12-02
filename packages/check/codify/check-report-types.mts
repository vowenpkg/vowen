/**
 * @file Report interfaces for the unified code-is-law gate.
 */

import type { CatalogQualityIssue } from './catalog.mts'

export interface SectionSummary {
  ok: boolean
  violations: number
}

export interface CodeIsLawReport {
  ok: boolean
  catalog: {
    ok: boolean
    scriptCount: number
    cliCount: number
    undocumentedClis: string[]
    reason?: string
  }
  catalogQuality?: {
    ok: boolean
    issues: CatalogQualityIssue[]
  }
  outputs: {
    ok: boolean
    checked: number
    failures: Array<{
      output: string
      generator: string
      reason?: string
      fixCommand?: string
    }>
    unregistered: string[]
  }
  dataPlacement: { ok: boolean; misplaced: string[] }
  agentsIndex: { ok: boolean; indexedDocs: number; violations: number }
  codeHygiene: { ok: boolean; scannedFiles: number; violations: number }
  packageExports: { ok: boolean; checkedPackages: number; violations: number }
  scriptSurface: { ok: boolean; scannedScripts: number; violations: number }
  skills: { ok: boolean; checkedSkills: number; violations: number }
  workspaceSoak: { ok: boolean; checkedEntries: number; violations: number }
  workflows: { ok: boolean; checkedWorkflows: number; violations: number }
  forbiddenFiles: { ok: boolean; scannedFiles: number; violations: number }
  gitHygiene: { ok: boolean; checkedSubmodules: number; violations: number }
  supplyChainConfig: {
    ok: boolean
    checkedManifests: number
    violations: number
  }
  packageScripts: {
    ok: boolean
    checkedScripts: number
    checkedBins: number
    violations: number
  }
  packageReadmes: { ok: boolean; checkedFiles: number; violations: number }
  linterConfig: { ok: boolean; checkedConfigs: number; violations: number }
  perfBaselines: { ok: boolean; checkedBaselines: number; violations: number }
  packageIdentity: { ok: boolean; checkedPackages: number; violations: number }
  lockstep: { ok: boolean; checkedFiles: number; violations: number }
  telemetryLockdown: {
    ok: boolean
    checkedManifests: number
    violations: number
  }
  publicSurface: { ok: boolean; scannedFiles: number; violations: number }
  fileSize: { ok: boolean; scannedFiles: number; violations: number }
  testHygiene: { ok: boolean; scannedFiles: number; violations: number }
  jsonIntegrity: { ok: boolean; checkedFiles: number; violations: number }
  tsconfig: { ok: boolean; checkedConfigs: number; violations: number }
  engines: { ok: boolean; checkedEngines: number; violations: number }
  readme: { ok: boolean; present: boolean; violations: number }
  npmrc: { ok: boolean; present: boolean; violations: number }
  cargoConfig: { ok: boolean; checkedFiles: number; violations: number }
  goMod: { ok: boolean; present: boolean; violations: number }
  dockerHygiene: { ok: boolean; checkedFiles: number; violations: number }
  secrets: { ok: boolean; scannedFiles: number; violations: number }
  changelog: { ok: boolean; present: boolean; violations: number }
  license: { ok: boolean; checked: boolean; violations: number }
  markdownHygiene: { ok: boolean; scannedFiles: number; violations: number }
  timelessDocs: { ok: boolean; scannedFiles: number; violations: number }
  pythonConfig: { ok: boolean; checkedFiles: number; violations: number }
  githubMeta: { ok: boolean; checkedFiles: number; violations: number }
  ghcr: { ok: boolean; scannedFiles: number; violations: number }
  mcpConfig: { ok: boolean; checkedFiles: number; violations: number }
  editorconfig: { ok: boolean; present: boolean; violations: number }
  textHygiene: { ok: boolean; scannedFiles: number; violations: number }
  packageSecurity: { ok: boolean; checkedFiles: number; violations: number }
  lockfileHygiene: { ok: boolean; present: boolean; violations: number }
  svgHygiene: { ok: boolean; scannedFiles: number; violations: number }
  htmlHygiene: { ok: boolean; scannedFiles: number; violations: number }
  miseConfig: { ok: boolean; present: boolean; violations: number }
  nodeVersion: { ok: boolean; checkedFiles: number; violations: number }
  gitattributes: { ok: boolean; present: boolean; violations: number }
  gitignore: { ok: boolean; present: boolean; violations: number }
  pnpmWorkspace: { ok: boolean; present: boolean; violations: number }
  claudeSettings: { ok: boolean; checkedFiles: number; violations: number }
  opencodeConfig: { ok: boolean; present: boolean; violations: number }
  githooks: { ok: boolean; checkedHooks: number; violations: number }
  binScripts: { ok: boolean; checkedFiles: number; violations: number }
  patches: { ok: boolean; checkedPatches: number; violations: number }
  configSecurity: { ok: boolean; checkedFiles: number; violations: number }
  githubGovernance: { ok: boolean; checkedFiles: number; violations: number }
  codexConfig: { ok: boolean; checkedFiles: number; violations: number }
  agentBrowser: { ok: boolean; checkedFiles: number; violations: number }
  sfwBypass: {
    ok: boolean
    present: boolean
    checkedEntries: number
    violations: number
  }
  gitAuthors: { ok: boolean; present: boolean; violations: number }
  vowenConfig: { ok: boolean; checkedFiles: number; violations: number }
  shellScripts: { ok: boolean; checkedFiles: number; violations: number }
  oxfmtConfig: { ok: boolean; checkedFiles: number; violations: number }
  schemaFiles: { ok: boolean; checkedSchemas: number; violations: number }
  envExample: { ok: boolean; checkedFiles: number; violations: number }
  dockerCompose: { ok: boolean; checkedFiles: number; violations: number }
  k8sHygiene: { ok: boolean; checkedFiles: number; violations: number }
  terraformHygiene: { ok: boolean; checkedFiles: number; violations: number }
  miseLock: { ok: boolean; present: boolean; violations: number }
  snippetsLock: {
    ok: boolean
    present: boolean
    checkedFiles: number
    violations: number
  }
  imageOptConfig: { ok: boolean; present: boolean; violations: number }
  governanceSettings: { ok: boolean; checkedFiles: number; violations: number }
  templateHygiene: { ok: boolean; scannedFiles: number; violations: number }
  symlinks: { ok: boolean; checkedSymlinks: number; violations: number }
  caseCollisions: { ok: boolean; scannedFiles: number; violations: number }
  emptyFiles: { ok: boolean; scannedFiles: number; violations: number }
  packageManager: { ok: boolean; lockfiles: string[]; violations: number }
  apiSpecs: { ok: boolean; checkedFiles: number; violations: number }
  astGrepConfig: {
    ok: boolean
    present: boolean
    checkedFiles: number
    violations: number
  }
  makefileHygiene: { ok: boolean; checkedFiles: number; violations: number }
  vowenChecks: { ok: boolean; checkedFiles: number; violations: number }
  bundles: { ok: boolean; checkedBundles: number; violations: number }
  aiCatalog: {
    ok: boolean
    present: boolean
    checkedAssets: number
    violations: number
  }
  erasableTs: { ok: boolean; scannedFiles: number; violations: number }
  nodeImports: { ok: boolean; scannedFiles: number; violations: number }
  workspaceDeps: { ok: boolean; checkedManifests: number; violations: number }
  devcontainer: { ok: boolean; present: boolean; violations: number }
  precommitConfig: { ok: boolean; present: boolean; violations: number }
  renovateConfig: { ok: boolean; checkedFiles: number; violations: number }
  helmCharts: { ok: boolean; checkedCharts: number; violations: number }
  rubyGemfile: { ok: boolean; present: boolean; violations: number }
  javaGradle: { ok: boolean; checkedFiles: number; violations: number }
  edgeHosting: { ok: boolean; checkedFiles: number; violations: number }
  markdownlintConfig: { ok: boolean; checkedFiles: number; violations: number }
  tazeConfig: { ok: boolean; checkedFiles: number; violations: number }
  vitestConfig: { ok: boolean; checkedFiles: number; violations: number }
  playwrightConfig: { ok: boolean; checkedFiles: number; violations: number }
  rolldownConfig: { ok: boolean; checkedFiles: number; violations: number }
  prettierIgnore: { ok: boolean; checkedFiles: number; violations: number }
  sqlHygiene: { ok: boolean; checkedFiles: number; violations: number }
  graphqlHygiene: { ok: boolean; checkedFiles: number; violations: number }
  protobufHygiene: { ok: boolean; checkedFiles: number; violations: number }
  nginxConfig: { ok: boolean; checkedFiles: number; violations: number }
  systemdUnits: { ok: boolean; checkedFiles: number; violations: number }
  ansibleHygiene: { ok: boolean; checkedFiles: number; violations: number }
  gitlabCi: { ok: boolean; checkedFiles: number; violations: number }
  circleciConfig: { ok: boolean; checkedFiles: number; violations: number }
  biomeConfig: { ok: boolean; checkedFiles: number; violations: number }
  denoConfig: { ok: boolean; checkedFiles: number; violations: number }
  bunConfig: { ok: boolean; present: boolean; violations: number }
  nixFlake: { ok: boolean; checkedFiles: number; violations: number }
  swiftPackage: { ok: boolean; checkedFiles: number; violations: number }
  dotnetProject: { ok: boolean; checkedFiles: number; violations: number }
  claudePlugin: { ok: boolean; checkedPlugins: number; violations: number }
  viteConfig: { ok: boolean; checkedFiles: number; violations: number }
  dockerignore: { ok: boolean; present: boolean; violations: number }
  npmignore: { ok: boolean; checkedFiles: number; violations: number }
  turboNxConfig: { ok: boolean; checkedFiles: number; violations: number }
  cspHeaders: { ok: boolean; checkedFiles: number; violations: number }
  robotsSecurityTxt: { ok: boolean; checkedFiles: number; violations: number }
  htaccessConfig: { ok: boolean; checkedFiles: number; violations: number }
  caddyfile: { ok: boolean; checkedFiles: number; violations: number }
  haproxyConfig: { ok: boolean; checkedFiles: number; violations: number }
  awsSamCfn: { ok: boolean; checkedFiles: number; violations: number }
  serverlessConfig: { ok: boolean; checkedFiles: number; violations: number }
  pulumiConfig: { ok: boolean; checkedFiles: number; violations: number }
  vagrantfile: { ok: boolean; present: boolean; violations: number }
  packerConfig: { ok: boolean; checkedFiles: number; violations: number }
  phpComposer: { ok: boolean; present: boolean; violations: number }
  elixirMix: { ok: boolean; present: boolean; violations: number }
  dartPubspec: { ok: boolean; present: boolean; violations: number }
  mavenPom: { ok: boolean; checkedFiles: number; violations: number }
  justfileTaskfile: { ok: boolean; checkedFiles: number; violations: number }
  azurePipelines: { ok: boolean; checkedFiles: number; violations: number }
  bitbucketPipelines: { ok: boolean; present: boolean; violations: number }
  buildkitePipeline: { ok: boolean; checkedFiles: number; violations: number }
  travisCi: { ok: boolean; present: boolean; violations: number }
  goreleaserConfig: { ok: boolean; checkedFiles: number; violations: number }
  nextConfig: { ok: boolean; checkedFiles: number; violations: number }
  astroSvelteConfig: { ok: boolean; checkedFiles: number; violations: number }
  jestConfig: { ok: boolean; checkedFiles: number; violations: number }
  eslintConfig: { ok: boolean; checkedFiles: number; violations: number }
  storybookConfig: { ok: boolean; checkedFiles: number; violations: number }
  cursorRules: { ok: boolean; checkedFiles: number; violations: number }
  vscodeSettings: { ok: boolean; checkedFiles: number; violations: number }
  kustomizeConfig: { ok: boolean; checkedFiles: number; violations: number }
  argoFlux: { ok: boolean; checkedFiles: number; violations: number }
  prometheusConfig: { ok: boolean; checkedFiles: number; violations: number }
  cmakeHygiene: { ok: boolean; checkedFiles: number; violations: number }
  bazelConfig: { ok: boolean; checkedFiles: number; violations: number }
  mesonBuild: { ok: boolean; checkedFiles: number; violations: number }
  conanVcpkg: { ok: boolean; checkedFiles: number; violations: number }
  zigBuild: { ok: boolean; checkedFiles: number; violations: number }
  declarativePacks: {
    ok: boolean
    checkedPacks: number
    checkedFiles: number
    violations: number
  }
  crossFileParity: {
    ok: boolean
    checkedFiles: number
    checkedInvariants: number
    violations: number
  }
  proseRecipes: { ok: boolean; scannedFiles: number; violations: number }
  noBarrelFiles: { ok: boolean; scannedFiles: number; violations: number }
  sourceInvariants: {
    ok: boolean
    scannedFiles: number
    rulesCount: number
    violations: number
  }
  codifyWiring: {
    ok: boolean
    checkedReferences: number
    violations: number
  }
  shellHook: { ok: boolean; checked: number; reason?: string }
}

export type LoggableCodeIsLawReport = CodeIsLawReport & Record<string, unknown>
