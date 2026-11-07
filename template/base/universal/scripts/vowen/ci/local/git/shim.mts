import crypto from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const GIT_SHIM_MODULE_SHA256 =
  '65fed405fd1699b2f498291faa77120ece3cbe2d20ce8292da00b7bf97627726'

export function validateLocalCiGitShimModule(source: string): void {
  if (
    crypto.createHash('sha256').update(source).digest('hex') !==
    GIT_SHIM_MODULE_SHA256
  ) {
    throw new Error(
      'Local CI Git shim changed. Where: run-local-ci/runner/git-shim.js. Saw: an unknown module digest; wanted the reviewed shim. Fix: review the workspace scope adapter before running Local CI.',
    )
  }
}

export function scopeLocalCiGitShim(source: string): string {
  if (!source.startsWith('#!/bin/bash\n')) {
    throw new Error(
      'Local CI Git shim is invalid. Where: generated Git shim. Saw: an unknown interpreter; wanted Bash. Fix: review the Local CI shim generator.',
    )
  }
  return `#!/bin/bash
keel_git_checkout_sha="\${GITHUB_SHA:-}"
keel_git_real="$(command -v git.real)" || exit 127
keel_git_auth_config_set=""
while IFS= read -r keel_git_config_name; do
  case "$keel_git_config_name" in
    GIT_CONFIG_COUNT|GIT_CONFIG_KEY_0|GIT_CONFIG_VALUE_0) keel_git_auth_config_set=1 ;;
    GIT_CONFIG|GIT_CONFIG_PARAMETERS|GIT_CONFIG_KEY_*|GIT_CONFIG_VALUE_*) exec "$keel_git_real" "$@" ;;
  esac
done < <(compgen -A variable GIT_CONFIG_)
if [[ -n "$keel_git_auth_config_set" ]]; then
  keel_git_expected_auth_key="http.\${GITHUB_SERVER_URL:-https://github.com}/.extraheader"
  [[ "\${GIT_CONFIG_COUNT:-}" == 1 && "\${GIT_CONFIG_KEY_0:-}" == "$keel_git_expected_auth_key" && -n "\${GIT_CONFIG_VALUE_0:-}" ]] || exec "$keel_git_real" "$@"
fi
if [[ -n "\${GIT_DIR+x}\${GIT_WORK_TREE+x}\${GIT_COMMON_DIR+x}\${GIT_INDEX_FILE+x}\${GIT_OBJECT_DIRECTORY+x}\${GIT_ALTERNATE_OBJECT_DIRECTORIES+x}\${GIT_CONFIG+x}\${GIT_CONFIG_PARAMETERS+x}" ]]; then
  exec "$keel_git_real" "$@"
fi
keel_git_arguments=("$@")
keel_git_context=()
keel_git_directory="$(pwd -P)"
while (( $# )); do
  case "$1" in
    -C)
      (( $# >= 2 )) || exec "$keel_git_real" "\${keel_git_arguments[@]}"
      if [[ -n "$2" ]]; then
        keel_git_directory="$(cd "$keel_git_directory" && cd "$2" && pwd -P)" || exec "$keel_git_real" "\${keel_git_arguments[@]}"
      fi
      keel_git_context+=("$1" "$2")
      shift 2 ;;
    -c)
      (( $# >= 2 )) || exec "$keel_git_real" "\${keel_git_arguments[@]}"
      case "$2" in
        protocol.version=[012]) ;;
        *) exec "$keel_git_real" "\${keel_git_arguments[@]}" ;;
      esac
      keel_git_context+=("$1" "$2")
      shift 2 ;;
    --no-pager|--paginate|--no-optional-locks|--no-replace-objects)
      keel_git_context+=("$1")
      shift ;;
    -*) exec "$keel_git_real" "\${keel_git_arguments[@]}" ;;
    *) break ;;
  esac
done
keel_git_command_arguments=("$@")
set -- "\${keel_git_arguments[@]}"
keel_git_workspace="$(cd "\${GITHUB_WORKSPACE:-/nonexistent}" 2>/dev/null && pwd -P)"
if [[ -z "$keel_git_workspace" ]]; then
  exec "$keel_git_real" "$@"
fi
keel_git_root="$("$keel_git_real" "\${keel_git_context[@]}" rev-parse --show-toplevel 2>/dev/null)"
if [[ -n "$keel_git_root" ]]; then
  keel_git_root="$(cd "$keel_git_root" 2>/dev/null && pwd -P)"
  [[ "$keel_git_root" == "$keel_git_workspace" ]] || exec "$keel_git_real" "$@"
elif [[ "$keel_git_directory" != "$keel_git_workspace" || -e "$keel_git_directory/.git" || -L "$keel_git_directory/.git" ]]; then
  exec "$keel_git_real" "$@"
fi
keel_git_local_remote() {
  [[ -n "$1" ]] || return 1
  case "$1" in
    file://*|/*|./*|../*|~/*) return 0 ;;
  esac
  [[ -e "$1" || -e "$keel_git_directory/$1" ]]
}
keel_git_checkout_remote() {
  local git_subcommand="$1"
  shift
  local git_remote=""
  local git_checkout_ref=""
  if [[ "$git_subcommand" == ls-remote ]]; then
    (( $# == 1 )) || return 1
    git_remote="$1"
  else
    [[ "$keel_git_checkout_sha" =~ ^[a-fA-F0-9]{40}$ ]] || return 1
    local git_positionals=()
    while (( $# )); do
      case "$1" in
        --no-tags|--quiet|--verbose|--prune) shift ;;
        --depth)
          (( $# >= 2 )) || return 1
          [[ "$2" =~ ^[0-9]+$ ]] || return 1
          shift 2 ;;
        --depth=*)
          [[ "\${1#*=}" =~ ^[0-9]+$ ]] || return 1
          shift ;;
        -*) return 1 ;;
        *) git_positionals+=("$1"); shift ;;
      esac
    done
    (( \${#git_positionals[@]} == 2 )) || return 1
    git_remote="\${git_positionals[0]}"
    git_checkout_ref="\${git_positionals[1]:-}"
    [[ "$git_checkout_ref" == "$keel_git_checkout_sha" ]] || return 1
  fi
  keel_git_local_remote "$git_remote" && return 1
  local git_remote_url=""
  case "$git_remote" in
    file://*|http://*|https://*) git_remote_url="$git_remote" ;;
    *) git_remote_url="$("$keel_git_real" "\${keel_git_context[@]}" remote get-url "$git_remote" 2>/dev/null)" || git_remote_url="" ;;
  esac
  keel_git_local_remote "$git_remote_url" && return 1
  local git_checkout_remote="\${GITHUB_SERVER_URL:-https://github.com}"
  [[ -n "\${GITHUB_REPOSITORY:-}" ]] || return 1
  git_checkout_remote="\${git_checkout_remote%/}/\${GITHUB_REPOSITORY}"
  if [[ -n "$git_remote_url" ]]; then
    [[ "\${git_remote_url%.git}" == "\${git_checkout_remote%.git}" ]]
    return
  fi
  return 1
}
if [[ "\${keel_git_command_arguments[0]:-}" == ls-remote || "\${keel_git_command_arguments[0]:-}" == fetch ]]; then
  if (( \${#keel_git_context[@]} == 0 )) && keel_git_checkout_remote "\${keel_git_command_arguments[@]}"; then
    :
  else
    exec "$keel_git_real" "\${keel_git_arguments[@]}"
  fi
fi
if [[ "\${keel_git_command_arguments[0]:-}" == rev-parse ]]; then
  for keel_git_argument in "\${keel_git_command_arguments[@]}"; do
    case "$keel_git_argument" in
      --short|--short=*) exec "$keel_git_real" "\${keel_git_arguments[@]}" ;;
    esac
  done
fi
${source.slice('#!/bin/bash\n'.length)}`
}

export function scopeLocalCiGitShimFile(directory: string): void {
  const filename = path.join(directory, 'git')
  writeFileSync(filename, scopeLocalCiGitShim(readFileSync(filename, 'utf8')))
}
