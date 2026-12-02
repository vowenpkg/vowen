import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import {
  sharedBaseClaudeHooksVowenPath,
  sharedBuildPublishBundlePath,
  sharedCacheVowenProviderAvailabilityJsonPath,
  sharedClaudeHooksRepoPath,
  sharedClaudeHooksVowenPath,
  sharedClaudeReportsPath,
  sharedClaudeSettingsJsonPath,
  sharedClaudeSettingsLocalJsonPath,
  sharedClaudeSkillsPath,
  sharedClaudeSkillsVowenSharedVowenReposJsonPath,
  sharedConfigRepoOxlintPluginPath,
  sharedConfigRepoPath,
  sharedConfigRepoRolldownConfigMtsPath,
  sharedConfigRepoVowenJsonPath,
  sharedConfigVowenOxfmtrcJsonPath,
  sharedConfigVowenOxlintPluginMjsPath,
  sharedConfigVowenOxlintPluginPath,
  sharedConfigVowenOxlintPluginVowenPath,
  sharedConfigVowenOxlintrcJsonPath,
  sharedConfigVowenPath,
  sharedConfigVowenPnpmWorkspaceVowenYamlPath,
  sharedDocsVowenAgentsMdPath,
  sharedDocsVowenAgentsMdSkillModelRoutingMdPath,
  sharedFnmDataPath,
  sharedGitConfigPath,
  sharedGitIndexLockPath,
  sharedGithubActionsPath,
  sharedGithubWorkflowsPath,
  sharedHooksVowenPath,
  sharedLocalSharePath,
  sharedNodeModulesBinOxfmtPath,
  sharedNodeModulesBinRolldownPath,
  sharedNodeModulesBinTazePath,
  sharedNodeModulesPnpmPath,
  sharedOpencodeConfigJsonPath,
  sharedRepoOxlintrcJsonPath,
  sharedScriptsVowenCheckPath,
  sharedScriptsVowenFormatMtsPath,
  sharedScriptsVowenLandWorkMtsPath,
  sharedScriptsVowenSpendStatuslineRenderEntryMtsPath,
  sharedScriptsVowenVowenUrlActionMtsPath,
  sharedSystem32TarExePath,
  sharedTemplateBaseAgentsMdPath,
  sharedTemplateBaseAssetsVowenPath,
  sharedTemplateBaseClaudeHooksVowenPath,
  sharedTemplateBaseConfigVowenOxlintrcJsonPath,
  sharedTemplateBaseConfigVowenPnpmWorkspaceVowenYamlPath,
  sharedTemplateBaseGithubWorkflowsPath,
  sharedTemplateBasePath,
  sharedTemplateBasePnpmWorkspaceYamlPath,
  sharedTemplateConditionalPath,
  sharedTemplateConditionalRustRustToolchainTomlPath,
  sharedTypescriptBinTscPath,
  sharedVowenHookBundlePath,
  sharedVowenOxlintrcJsonPath,
  sharedVowenPnpmWorkspaceVowenYamlPath,
  sharedVowenPrettierignorePath,
  sharedVowenTsconfigCheckJsonPath,
} from '../../../../.vowen/scripts/paths/util.mts'

test('util shared path helpers join expected segments under root', () => {
  const root = path.join(path.sep, 'workspace', 'repo')

  assert.equal(
    sharedCacheVowenProviderAvailabilityJsonPath(root),
    path.join(root, '.cache', 'vowen', 'provider-availability.json'),
  )
  assert.equal(
    sharedClaudeHooksVowenPath(root),
    path.join(root, '.claude', 'hooks', 'vowen'),
  )
  assert.equal(
    sharedVowenHookBundlePath(path.join(root, '.claude', 'hooks', 'vowen')),
    path.join(
      root,
      '.claude',
      'hooks',
      'vowen',
      '_dist',
      'vowen-pack.generated.cjs',
    ),
  )
  assert.equal(
    sharedClaudeHooksRepoPath(root),
    path.join(root, '.claude', 'hooks', 'repo'),
  )
  assert.equal(
    sharedClaudeReportsPath(root),
    path.join(root, '.claude', 'reports'),
  )
  assert.equal(
    sharedClaudeSettingsJsonPath(root),
    path.join(root, '.claude', 'settings.json'),
  )
  assert.equal(
    sharedClaudeSkillsPath(root),
    path.join(root, '.claude', 'skills'),
  )
  assert.equal(
    sharedClaudeSkillsVowenSharedVowenReposJsonPath(root),
    path.join(
      root,
      '.claude',
      'skills',
      'vowen',
      '_shared',
      'vowen-repos.json',
    ),
  )
  assert.equal(sharedGitConfigPath(root), path.join(root, '.git', 'config'))
  assert.equal(
    sharedGitIndexLockPath(root),
    path.join(root, '.git', 'index.lock'),
  )
  assert.equal(sharedConfigVowenPath(root), path.join(root, '.config', 'vowen'))
  assert.equal(
    sharedConfigVowenOxfmtrcJsonPath(root),
    path.join(root, '.config', 'vowen', 'oxfmtrc.json'),
  )
  assert.equal(
    sharedConfigVowenOxlintPluginPath(root),
    path.join(root, '.config', 'vowen', 'oxlint-plugin'),
  )
  assert.equal(
    sharedConfigVowenOxlintPluginMjsPath(root),
    path.join(root, '.config', 'vowen', 'oxlint-plugin.generated.mjs'),
  )
  assert.equal(
    sharedConfigVowenOxlintPluginVowenPath(root),
    path.join(root, '.config', 'vowen', 'oxlint-plugin', 'vowen'),
  )
  assert.equal(
    sharedConfigVowenOxlintrcJsonPath(root),
    path.join(root, '.config', 'vowen', 'oxlintrc.json'),
  )
  assert.equal(
    sharedConfigVowenPnpmWorkspaceVowenYamlPath(root),
    path.join(root, '.config', 'vowen', 'pnpm-workspace.vowen.yaml'),
  )
  assert.equal(sharedConfigRepoPath(root), path.join(root, '.config', 'repo'))
  assert.equal(
    sharedConfigRepoOxlintPluginPath(root),
    path.join(root, '.config', 'repo', 'oxlint-plugin'),
  )
  assert.equal(
    sharedConfigRepoRolldownConfigMtsPath(root),
    path.join(root, '.config', 'repo', 'rolldown.config.mts'),
  )
  assert.equal(
    sharedConfigRepoVowenJsonPath(root),
    path.join(root, '.config', 'repo', 'vowen.json'),
  )
  assert.equal(
    sharedGithubActionsPath(root),
    path.join(root, '.github', 'actions'),
  )
  assert.equal(
    sharedGithubWorkflowsPath(root),
    path.join(root, '.github', 'workflows'),
  )
  assert.equal(sharedLocalSharePath(root), path.join(root, '.local', 'share'))
  assert.equal(
    sharedFnmDataPath(root),
    path.join(root, '.local', 'share', 'fnm'),
  )
  assert.equal(
    sharedBuildPublishBundlePath(root),
    path.join(root, 'build', 'publish-bundle'),
  )
  assert.equal(
    sharedDocsVowenAgentsMdPath(root),
    path.join(root, 'docs', 'vowen', 'agents.md'),
  )
  assert.equal(
    sharedDocsVowenAgentsMdSkillModelRoutingMdPath(root),
    path.join(root, 'docs', 'vowen', 'agents.md', 'skill-model-routing.md'),
  )
  assert.equal(
    sharedVowenPrettierignorePath(root),
    path.join(root, 'vowen', '.prettierignore'),
  )
  assert.equal(
    sharedVowenOxlintrcJsonPath(root),
    path.join(root, 'vowen', 'oxlintrc.json'),
  )
  assert.equal(
    sharedVowenPnpmWorkspaceVowenYamlPath(root),
    path.join(root, 'vowen', 'pnpm-workspace.vowen.yaml'),
  )
  assert.equal(
    sharedVowenTsconfigCheckJsonPath(root),
    path.join(root, 'vowen', 'tsconfig.check.json'),
  )
  assert.equal(sharedHooksVowenPath(root), path.join(root, 'hooks', 'vowen'))
  assert.equal(
    sharedNodeModulesBinOxfmtPath(root),
    path.join(root, 'node_modules', '.bin', 'oxfmt'),
  )
  assert.equal(
    sharedNodeModulesBinRolldownPath(root),
    path.join(root, 'node_modules', '.bin', 'rolldown'),
  )
  assert.equal(
    sharedNodeModulesBinTazePath(root),
    path.join(root, 'node_modules', '.bin', 'taze'),
  )
  assert.equal(
    sharedNodeModulesPnpmPath(root),
    path.join(root, 'node_modules', '.pnpm'),
  )
  assert.equal(
    sharedRepoOxlintrcJsonPath(root),
    path.join(root, 'repo', 'oxlintrc.json'),
  )
  assert.equal(
    sharedScriptsVowenCheckPath(root),
    path.join(root, 'scripts', 'vowen', 'check'),
  )
  assert.equal(
    sharedScriptsVowenVowenUrlActionMtsPath(root),
    path.join(root, 'scripts', 'vowen', 'vowen-url-action.mts'),
  )
  assert.equal(
    sharedScriptsVowenFormatMtsPath(root),
    path.join(root, 'scripts', 'vowen', 'format.mts'),
  )
  assert.equal(
    sharedScriptsVowenLandWorkMtsPath(root),
    path.join(root, 'scripts', 'vowen', 'land.mts'),
  )
  assert.equal(
    sharedScriptsVowenSpendStatuslineRenderEntryMtsPath(root),
    path.join(root, 'scripts', 'vowen', 'spend-statusline-render-entry.mts'),
  )
  assert.equal(
    sharedTypescriptBinTscPath(root),
    path.join(root, 'typescript', 'bin', 'tsc'),
  )
  assert.equal(
    sharedSystem32TarExePath(root),
    path.join(root, 'System32', 'tar.exe'),
  )
  assert.equal(
    sharedBaseClaudeHooksVowenPath(root),
    path.join(root, 'base', 'universal', '.claude', 'hooks', 'vowen'),
  )
  assert.equal(
    sharedTemplateBasePath(root),
    path.join(root, 'template', 'base', 'universal'),
  )
  assert.equal(
    sharedTemplateBaseClaudeHooksVowenPath(root),
    path.join(
      root,
      'template',
      'base',
      'universal',
      '.claude',
      'hooks',
      'vowen',
    ),
  )
  assert.equal(
    sharedTemplateBaseConfigVowenOxlintrcJsonPath(root),
    path.join(
      root,
      'template',
      'base',
      'universal',
      '.config',
      'vowen',
      'oxlintrc.json',
    ),
  )
  assert.equal(
    sharedTemplateBaseConfigVowenPnpmWorkspaceVowenYamlPath(root),
    path.join(
      root,
      'template',
      'base',
      'universal',
      '.config',
      'vowen',
      'pnpm-workspace.vowen.yaml',
    ),
  )
  assert.equal(
    sharedTemplateBaseGithubWorkflowsPath(root),
    path.join(root, 'template', 'base', 'universal', '.github', 'workflows'),
  )
  assert.equal(
    sharedTemplateBaseAgentsMdPath(root),
    path.join(root, 'template', 'base', 'universal', 'AGENTS.md'),
  )
  assert.equal(
    sharedTemplateBaseAssetsVowenPath(root),
    path.join(root, 'template', 'base', 'universal', 'assets', 'vowen'),
  )
  assert.equal(
    sharedTemplateBasePnpmWorkspaceYamlPath(root),
    path.join(root, 'template', 'base', 'universal', 'pnpm-workspace.yaml'),
  )
  assert.equal(
    sharedTemplateConditionalPath(root),
    path.join(root, 'template', 'base', 'conditional'),
  )
  assert.equal(
    sharedTemplateConditionalRustRustToolchainTomlPath(root),
    path.join(
      root,
      'template',
      'base',
      'conditional',
      'rust',
      'rust-toolchain.toml',
    ),
  )
  assert.equal(
    sharedClaudeSettingsLocalJsonPath(root),
    path.join(root, '.claude', 'settings.local.json'),
  )
  assert.equal(
    sharedOpencodeConfigJsonPath(root),
    path.join(root, '.opencode', 'opencode.json'),
  )
})
