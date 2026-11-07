import path from 'node:path'

export function sharedCacheKeelProviderAvailabilityJsonPath(
  root: string,
): string {
  return path.join(root, '.cache', 'keel', 'provider-availability.json')
}

export function sharedClaudeHooksKeelPath(root: string): string {
  return path.join(root, '.claude', 'hooks', 'keel')
}

export function sharedKeelHookBundlePath(keelHooksDir: string): string {
  return path.join(keelHooksDir, '_dist', 'keel-pack.generated.cjs')
}

export function sharedClaudeHooksRepoPath(root: string): string {
  return path.join(root, '.claude', 'hooks', 'repo')
}

export function sharedClaudeReportsPath(root: string): string {
  return path.join(root, '.claude', 'reports')
}

export function sharedClaudeSettingsJsonPath(root: string): string {
  return path.join(root, '.claude', 'settings.json')
}

export function sharedClaudeSkillsPath(root: string): string {
  return path.join(root, '.claude', 'skills')
}

export function sharedClaudeSkillsKeelCascadingKeelLibKeelReposJsonPath(
  root: string,
): string {
  return path.join(
    root,
    '.claude',
    'skills',
    'keel',
    'cascading-commits',
    'lib',
    'keel-repos.json',
  )
}

export function sharedGitConfigPath(root: string): string {
  return path.join(root, '.git', 'config')
}

export function sharedGitIndexLockPath(root: string): string {
  return path.join(root, '.git', 'index.lock')
}

export function sharedConfigKeelPath(root: string): string {
  return path.join(root, '.config', 'keel')
}

export function sharedConfigKeelOxfmtrcJsonPath(root: string): string {
  return path.join(root, '.config', 'keel', 'oxfmtrc.json')
}

export function sharedConfigKeelOxlintPluginPath(root: string): string {
  return path.join(root, '.config', 'keel', 'oxlint-plugin')
}

export function sharedConfigKeelOxlintPluginMjsPath(root: string): string {
  return path.join(root, '.config', 'keel', 'oxlint-plugin.generated.mjs')
}

export function sharedConfigKeelOxlintPluginKeelPath(root: string): string {
  return path.join(root, '.config', 'keel', 'oxlint-plugin', 'keel')
}

export function sharedConfigKeelOxlintrcJsonPath(root: string): string {
  return path.join(root, '.config', 'keel', 'oxlintrc.json')
}

export function sharedConfigKeelPnpmWorkspaceKeelYamlPath(
  root: string,
): string {
  return path.join(root, '.config', 'keel', 'pnpm-workspace.vowen.yaml')
}

export function sharedConfigRepoPath(root: string): string {
  return path.join(root, '.config', 'repo')
}

export function sharedConfigRepoOxlintPluginPath(root: string): string {
  return path.join(root, '.config', 'repo', 'oxlint-plugin')
}

export function sharedConfigRepoRolldownConfigMtsPath(root: string): string {
  return path.join(root, '.config', 'repo', 'rolldown.config.mts')
}

export function sharedConfigRepoKeelJsonPath(root: string): string {
  return path.join(root, '.config', 'repo', 'keel.json')
}

export function sharedGithubActionsPath(root: string): string {
  return path.join(root, '.github', 'actions')
}

export function sharedGithubWorkflowsPath(root: string): string {
  return path.join(root, '.github', 'workflows')
}

export function sharedLocalSharePath(root: string): string {
  return path.join(root, '.local', 'share')
}

export function sharedFnmDataPath(root: string): string {
  return path.join(sharedLocalSharePath(root), 'fnm')
}

export function sharedBuildLauncherVariantsPath(root: string): string {
  return path.join(root, 'build', 'launcher-variants')
}

export function sharedBuildPublishBundlePath(root: string): string {
  return path.join(root, 'build', 'publish-bundle')
}

export function sharedDocsKeelAgentsMdPath(root: string): string {
  return path.join(root, 'docs', 'keel', 'agents.md')
}

export function sharedDocsKeelAgentsMdSkillModelRoutingMdPath(
  root: string,
): string {
  return path.join(root, 'docs', 'keel', 'agents.md', 'skill-model-routing.md')
}

export function sharedKeelPrettierignorePath(root: string): string {
  return path.join(root, 'keel', '.prettierignore')
}

export function sharedKeelOxlintrcJsonPath(root: string): string {
  return path.join(root, 'keel', 'oxlintrc.json')
}

export function sharedKeelPnpmWorkspaceKeelYamlPath(root: string): string {
  return path.join(root, 'keel', 'pnpm-workspace.vowen.yaml')
}

export function sharedKeelTsconfigCheckJsonPath(root: string): string {
  return path.join(root, 'keel', 'tsconfig.check.json')
}

export function sharedHooksKeelPath(root: string): string {
  return path.join(root, 'hooks', 'keel')
}

export function sharedNodeModulesBinOxfmtPath(root: string): string {
  return path.join(root, 'node_modules', '.bin', 'oxfmt')
}

export function sharedNodeModulesBinRolldownPath(root: string): string {
  return path.join(root, 'node_modules', '.bin', 'rolldown')
}

export function sharedNodeModulesBinTazePath(root: string): string {
  return path.join(root, 'node_modules', '.bin', 'taze')
}

export function sharedNodeModulesPnpmPath(root: string): string {
  return path.join(root, 'node_modules', '.pnpm')
}

export function sharedNodeModulesKeelsecurityLibStablePath(
  root: string,
): string {
  return path.join(root, 'node_modules', '@keel', 'lib-stable')
}

export function sharedRepoOxlintrcJsonPath(root: string): string {
  return path.join(root, 'repo', 'oxlintrc.json')
}

export function sharedScriptsKeelCheckPath(root: string): string {
  return path.join(root, 'scripts', 'keel', 'check')
}

export function sharedScriptsKeelKeelUrlActionMtsPath(root: string): string {
  return path.join(root, 'scripts', 'keel', 'keel-url-action.mts')
}

export function sharedScriptsKeelFormatMtsPath(root: string): string {
  return path.join(root, 'scripts', 'keel', 'format.mts')
}

export function sharedScriptsKeelLandWorkMtsPath(root: string): string {
  return path.join(root, 'scripts', 'keel', 'land.mts')
}

export function sharedScriptsKeelSpendStatuslineRenderEntryMtsPath(
  root: string,
): string {
  return path.join(
    root,
    'scripts',
    'keel',
    'spend-statusline-render-entry.mts',
  )
}

export function sharedScriptsRepoCommitCascadeManifestKeelFilesJsonPath(
  root: string,
): string {
  return path.join(
    root,
    'scripts',
    'repo',
    'commit-cascade',
    'manifest',
    'keel-files.json',
  )
}

export function sharedTypescriptBinTscPath(root: string): string {
  return path.join(root, 'typescript', 'bin', 'tsc')
}

export function sharedSystem32TarExePath(root: string): string {
  return path.join(root, 'System32', 'tar.exe')
}

export function sharedBaseClaudeHooksKeelPath(root: string): string {
  return path.join(root, 'base', 'universal', '.claude', 'hooks', 'keel')
}

export function sharedTemplateBasePath(root: string): string {
  return path.join(root, 'template', 'base', 'universal')
}

export function sharedTemplateBaseClaudeHooksKeelPath(root: string): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.claude',
    'hooks',
    'keel',
  )
}

export function sharedTemplateBaseClaudeSkillsKeelCascadingKeelLibKeelReposJsonPath(
  root: string,
): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.claude',
    'skills',
    'keel',
    'cascading-commits',
    'lib',
    'keel-repos.json',
  )
}

export function sharedTemplateBaseConfigKeelOxlintrcJsonPath(
  root: string,
): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.config',
    'keel',
    'oxlintrc.json',
  )
}

export function sharedTemplateBaseConfigKeelPnpmWorkspaceKeelYamlPath(
  root: string,
): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.config',
    'keel',
    'pnpm-workspace.vowen.yaml',
  )
}

export function sharedTemplateBaseGithubWorkflowsPath(root: string): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.github',
    'workflows',
  )
}

export function sharedTemplateBaseAgentsMdPath(root: string): string {
  return path.join(sharedTemplateBasePath(root), 'AGENTS.md')
}

export function sharedTemplateBaseAssetsKeelPath(root: string): string {
  return path.join(root, 'template', 'base', 'universal', 'assets', 'keel')
}

export function sharedTemplateBasePnpmWorkspaceYamlPath(root: string): string {
  return path.join(root, 'template', 'base', 'universal', 'pnpm-workspace.yaml')
}

export function sharedTemplateConditionalPath(root: string): string {
  return path.join(root, 'template', 'base', 'conditional')
}

export function sharedTemplateConditionalRustRustToolchainTomlPath(
  root: string,
): string {
  return path.join(
    root,
    'template',
    'base',
    'conditional',
    'rust',
    'rust-toolchain.toml',
  )
}

export function sharedClaudeSettingsLocalJsonPath(root: string): string {
  return path.join(root, '.claude', 'settings.local.json')
}

export function sharedOpencodeConfigJsonPath(root: string): string {
  return path.join(root, '.opencode', 'opencode.json')
}
