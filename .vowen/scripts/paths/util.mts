import path from 'node:path'

export const HOOK_INFRA_DIRS: ReadonlySet<string> = new Set(['dist', 'shared'])
export const SKILL_INFRA_DIRS: ReadonlySet<string> = new Set(['shared'])
export const LINT_RULE_INFRA_DIRS: ReadonlySet<string> = new Set(['shared'])
export const CHECK_SCRIPT_INFRA_DIRS: ReadonlySet<string> = new Set(['shared'])
export const GIT_HOOK_INFRA_DIRS: ReadonlySet<string> = new Set(['shared'])

export function sharedCacheVowenProviderAvailabilityJsonPath(
  root: string,
): string {
  return path.join(root, '.cache', 'vowen', 'provider-availability.json')
}

export function sharedClaudeHooksVowenPath(root: string): string {
  return path.join(root, '.claude', 'hooks', 'vowen')
}

export function sharedVowenHookBundlePath(vowenHooksDir: string): string {
  return path.join(vowenHooksDir, 'dist', 'vowen-pack.generated.cjs')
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

export function sharedClaudeSkillsVowenSharedVowenReposJsonPath(
  root: string,
): string {
  return path.join(
    root,
    '.claude',
    'skills',
    'vowen',
    '_shared',
    'vowen-repos.json',
  )
}

export function sharedGitConfigPath(root: string): string {
  return path.join(root, '.git', 'config')
}

export function sharedGitIndexLockPath(root: string): string {
  return path.join(root, '.git', 'index.lock')
}

export function sharedConfigVowenPath(root: string): string {
  return path.join(root, '.config', 'vowen')
}

export function sharedConfigVowenOxfmtrcJsonPath(root: string): string {
  return path.join(root, '.config', 'vowen', 'oxfmtrc.json')
}

export function sharedConfigVowenOxlintPluginPath(root: string): string {
  return path.join(root, '.config', 'vowen', 'oxlint-plugin')
}

export function sharedConfigVowenOxlintPluginMjsPath(root: string): string {
  return path.join(root, '.config', 'vowen', 'oxlint-plugin.generated.mjs')
}

export function sharedConfigVowenOxlintPluginVowenPath(root: string): string {
  return path.join(root, '.config', 'vowen', 'oxlint-plugin', 'vowen')
}

export function sharedConfigVowenOxlintrcJsonPath(root: string): string {
  return path.join(root, '.config', 'vowen', 'oxlintrc.json')
}

export function sharedConfigVowenPnpmWorkspaceVowenYamlPath(
  root: string,
): string {
  return path.join(root, '.config', 'vowen', 'pnpm-workspace.vowen.yaml')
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

export function sharedConfigRepoVowenJsonPath(root: string): string {
  return path.join(root, '.config', 'repo', 'vowen.json')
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

export function sharedBuildPublishBundlePath(root: string): string {
  return path.join(root, 'build', 'publish-bundle')
}

export function sharedDocsVowenAgentsMdPath(root: string): string {
  return path.join(root, 'docs', 'vowen', 'agents.md')
}

export function sharedDocsVowenAgentsMdSkillModelRoutingMdPath(
  root: string,
): string {
  return path.join(root, 'docs', 'vowen', 'agents.md', 'skill-model-routing.md')
}

export function sharedVowenPrettierignorePath(root: string): string {
  return path.join(root, 'vowen', '.prettierignore')
}

export function sharedVowenOxlintrcJsonPath(root: string): string {
  return path.join(root, 'vowen', 'oxlintrc.json')
}

export function sharedVowenPnpmWorkspaceVowenYamlPath(root: string): string {
  return path.join(root, 'vowen', 'pnpm-workspace.vowen.yaml')
}

export function sharedVowenTsconfigCheckJsonPath(root: string): string {
  return path.join(root, 'vowen', 'tsconfig.check.json')
}

export function sharedHooksVowenPath(root: string): string {
  return path.join(root, 'hooks', 'vowen')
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

export function sharedRepoOxlintrcJsonPath(root: string): string {
  return path.join(root, 'repo', 'oxlintrc.json')
}

export function sharedScriptsVowenCheckPath(root: string): string {
  return path.join(root, 'scripts', 'vowen', 'check')
}

export function sharedScriptsVowenVowenUrlActionMtsPath(root: string): string {
  return path.join(root, 'scripts', 'vowen', 'vowen-url-action.mts')
}

export function sharedScriptsVowenFormatMtsPath(root: string): string {
  return path.join(root, 'scripts', 'vowen', 'format.mts')
}

export function sharedScriptsVowenLandWorkMtsPath(root: string): string {
  return path.join(root, 'scripts', 'vowen', 'land.mts')
}

export function sharedScriptsVowenSpendStatuslineRenderEntryMtsPath(
  root: string,
): string {
  return path.join(
    root,
    'scripts',
    'vowen',
    'spend-statusline-render-entry.mts',
  )
}

export function sharedTypescriptBinTscPath(root: string): string {
  return path.join(root, 'typescript', 'bin', 'tsc')
}

export function sharedSystem32TarExePath(root: string): string {
  return path.join(root, 'System32', 'tar.exe')
}

export function sharedBaseClaudeHooksVowenPath(root: string): string {
  return path.join(root, 'base', 'universal', '.claude', 'hooks', 'vowen')
}

export function sharedTemplateBasePath(root: string): string {
  return path.join(root, 'template', 'base', 'universal')
}

export function sharedTemplateBaseClaudeHooksVowenPath(root: string): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.claude',
    'hooks',
    'vowen',
  )
}

export function sharedTemplateBaseConfigVowenOxlintrcJsonPath(
  root: string,
): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.config',
    'vowen',
    'oxlintrc.json',
  )
}

export function sharedTemplateBaseConfigVowenPnpmWorkspaceVowenYamlPath(
  root: string,
): string {
  return path.join(
    root,
    'template',
    'base',
    'universal',
    '.config',
    'vowen',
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

export function sharedTemplateBaseAssetsVowenPath(root: string): string {
  return path.join(root, 'template', 'base', 'universal', 'assets', 'vowen')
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
