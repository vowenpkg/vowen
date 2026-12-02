/**
 * @file Shared environment isolation data for test setup and source analysis.
 */

/**
 * Every variable an isolation helper must pin, because each one outranks
 * `HOME` for the tool that reads it: setting `HOME` alone leaves the real
 * cache in play whenever a developer — or a CI action, `pnpm/action-setup`
 * exports `PNPM_HOME` — has one exported. Two that catch people out: `GOCACHE`
 * is a SEPARATE cache from `GOPATH`/`GOMODCACHE`, and `COREPACK_HOME` holds
 * the package managers corepack downloads.
 */
export const ISOLATED_ENV_VARS: readonly string[] = Object.freeze([
  'BUNDLE_USER_HOME',
  'BUN_INSTALL',
  'BUN_INSTALL_CACHE_DIR',
  'CARGO_HOME',
  'COMPOSER_CACHE_DIR',
  'COMPOSER_HOME',
  'COREPACK_HOME',
  'GEM_SPEC_CACHE',
  'GOCACHE',
  'GOMODCACHE',
  'GOPATH',
  'HOME',
  'NUGET_HTTP_CACHE_PATH',
  'NUGET_PACKAGES',
  'PIP_CACHE_DIR',
  'PNPM_HOME',
  'USERPROFILE',
  'UV_CACHE_DIR',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'YARN_CACHE_FOLDER',
  'YARN_GLOBAL_FOLDER',
  'npm_config_cache',
])

/**
 * The version-manager roots clause 3 is about, each with its default
 * directory under the real home. A redirected `HOME` that does not carry
 * these over makes the tool itself unresolvable — an rbenv shim that cannot
 * find `~/.rbenv` never launches ruby, and the suite prints SKIP.
 */
export const TOOLCHAIN_ROOT_VARS: ReadonlyArray<{
  dir: string
  name: string
}> = Object.freeze([
  Object.freeze({ dir: '.asdf', name: 'ASDF_DATA_DIR' }),
  Object.freeze({ dir: '.asdf', name: 'ASDF_DIR' }),
  Object.freeze({ dir: '.fnm', name: 'FNM_DIR' }),
  Object.freeze({ dir: '.config/mise', name: 'MISE_CONFIG_DIR' }),
  Object.freeze({ dir: '.local/share/mise', name: 'MISE_DATA_DIR' }),
  Object.freeze({ dir: '.nvm', name: 'NVM_DIR' }),
  Object.freeze({ dir: '.pyenv', name: 'PYENV_ROOT' }),
  Object.freeze({ dir: '.rbenv', name: 'RBENV_ROOT' }),
  Object.freeze({ dir: '.rustup', name: 'RUSTUP_HOME' }),
  Object.freeze({ dir: '.sdkman', name: 'SDKMAN_DIR' }),
  Object.freeze({ dir: '.volta', name: 'VOLTA_HOME' }),
])
