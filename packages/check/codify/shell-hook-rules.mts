/**
 * @file Shell-command policy detectors for the code-is-law PreToolUse hook.
 */

import {
  detectRuntimeSecurityViolations,
  detectSafetyGuardViolations,
} from './shell-hook-security-rules.mts'

export type HookViolationRule =
  | 'canonical-script-redirect'
  | 'inline-eval'
  | 'heredoc-script'
  | 'pipe-to-runtime'
  | 'inline-file-mutation'
  | 'shell-loop'
  | 'script-output-write'
  | 'protected-data-write'
  | 'timeless-docs'
  | 'source-invariants'
  | 'rolldown-config'
  | 'forbidden-tool-invocation'
  | 'piped-exit-code-masked'
  | 'unbounded-git-clone'
  | 'direct-local-publish'
  | 'forbidden-otp-flag'
  | 'forbidden-permissive-agent-flag'
  | 'clustered-rg-replace-flag'
  | 'forbidden-cd-subpkg-pnpm'
  | 'forbidden-git-mv'
  | 'forbidden-ci-env-install'
  | 'forbidden-bare-dash-pnpm-run'
  | 'forbidden-npm-run-all-cli'
  | 'forbidden-hardcoded-git-path'
  | 'forbidden-gh-pr-from-default'
  | 'forbidden-raw-gh-ruleset-api'
  | 'forbidden-pnpm-add-unpinned'
  | 'forbidden-catastrophic-rm'
  | 'forbidden-bypass-git-hooks-or-signing'
  | 'forbidden-curl-pipe-shell'
  | 'forbidden-tls-disable-env'
  | 'forbidden-chmod-777'
  | 'forbidden-secret-env-echo'
  | 'forbidden-mass-git-push'
  | 'forbidden-eval-base64-decode'
  | 'forbidden-git-filter-branch'
  | 'forbidden-npm-insecure-config'
  | 'forbidden-ssh-strict-host-key-no'
  | 'forbidden-sudo-package-manager'
  | 'forbidden-env-exfil'
  | 'forbidden-git-force-push-default'
  | 'forbidden-docker-privileged'
  | 'forbidden-credential-file-read'
  | 'forbidden-git-clean-fdx'
  | 'forbidden-netcat-reverse-shell'
  | 'forbidden-crontab-mutation'
  | 'forbidden-disk-wipe'
  | 'forbidden-python-http-server'
  | 'forbidden-git-config-global-write'
  | 'forbidden-eval-curl-subshell'
  | 'forbidden-kill-all-procs'
  | 'forbidden-git-reset-hard'
  | 'forbidden-history-clear'
  | 'forbidden-firewall-disable'
  | 'forbidden-base64-secret-exfil'

export interface HookViolation {
  rule: HookViolationRule
  message: string
  guidance: string
}

const INLINE_EVAL_PATTERN =
  /(?:^|[;&|]\s*)(?:(?:node|bun|deno|python3?|ruby|perl|bash|sh|zsh)\b[^\n]*?(?:\s(?:-e|--eval|-p|-c)\s)|deno\s+eval\s)/u
const FILE_MUTATION_HINT =
  /\b(?:writeFile(?:Sync)?|writeTextFile(?:Sync)?|appendFile(?:Sync)?|rm(?:Sync)?|unlink(?:Sync)?|rename(?:Sync)?|mkdir(?:Sync)?|open\s*\([^)]*['"][wa])/u
const HEREDOC_SCRIPT_PATTERN =
  /\b(?:node|python3?|bash|sh|zsh|ruby|perl)\b[^\n]*<<-?\s*['"]?[A-Za-z0-9_]+['"]?/u
const PIPE_TO_RUNTIME_PATTERN =
  /\|\s*(?:node|bun|deno|python3?|bash|sh|zsh|ruby|perl)(?:\s|$)/u
const INPLACE_MUTATION_PATTERN =
  /(?:^|[;&|]\s*)(?:sed\s+-i\b|(?:perl|ruby)\s+-[a-zA-Z]*i|g?awk\s+-i\s+inplace\b)/u
const SHELL_LOOP_PATTERN =
  /(?:^|[;&|(\n]\s*)(?:for|while)\s+[^;\n]+(?:;\s*do\b|\n\s*do\b)/u

export function stripQuotedShellArgs(command: string): string {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/gu, ' "" ')
}
const FORBIDDEN_TOOL_PATTERN =
  /(?:^|[;&|(]\s*)(?:(?:npx|tsx|ts-node|corepack)\b|pnpm\s+dlx\b)|\bnode\b[^\n;&|]*--experimental-strip-types\b/u
const PIPED_EXIT_MASK_PATTERN =
  /(?:^|[;&|]\s*)(?:pnpm\s+(?:test|lint|build|cover|check|run\s+(?:test|lint|build|cover|check)\S*)|vitest|oxlint|oxfmt|cargo\s+(?:test|check|clippy|build)|go\s+(?:test|vet|build)|node\b[^\n|;&]*--test)\b[^|;&]*\|\s*(?:head|tail)\b/u
const GIT_CLONE_SEGMENT_PATTERN = /(?:^|[;&|]\s*)git\s+clone\b([^\n;&|]*)/gu
const LOCAL_PUBLISH_PATTERN =
  /(?:^|[;&|]\s*)(npm|pnpm|yarn|cargo)\s+publish\b([^\n;&|]*)/gu
const NPM_OTP_FLAG_PATTERN =
  /(?:^|[;&|]\s*)(?:npm|pnpm|yarn)\b[^\n;&|]*\s--otp(?:=|\s|$)/u
const PERMISSIVE_AGENT_FLAG_PATTERN =
  /\bclaude\b[^\n;&|]*--dangerously-skip-permissions\b/u
const RG_CLUSTERED_R_PATTERN =
  /(?:^|[;&|]\s*)rg\b[^\n;&|]*\s-[a-zA-Z]*r[a-zA-Z]+/u
const CD_SUBPKG_PNPM_PATTERN = /(?:^|[;&|]\s*)cd\s+[^\s;&|]+\s*&&\s*pnpm\b/u
const GIT_MV_PATTERN = /(?:^|[;&|]\s*)git\s+mv\b/u
const CI_ENV_PNPM_PATTERN = /(?:^|[;&|]\s*)CI=(?:1|true)\s+pnpm\b/u
const BARE_DASH_PNPM_RUN_PATTERN =
  /(?:^|[;&|]\s*)pnpm\s+(?:run\s+)?[a-zA-Z0-9:_-]+\s+--(?:\s|$)/u
const NPM_RUN_ALL_CLI_PATTERN =
  /(?:^|[;&|(]\s*)(?:npm-run-all2?|run-p|run-s)\b/u
const HARDCODED_GIT_CMD_PATTERN =
  /(?:^|[;&|]\s*)(?:\/Applications\/Xcode\.app\/[^\s;&|]*\/git|\/usr\/bin\/git)\b/u

export interface CommandRedirectRule {
  pattern: RegExp
  canonicalCommand: string
  reason: string
}

export interface RegistryRedirectEntry {
  pattern: string
  command: string
  describe: string
}

const SHELL_REDIRECT_BIN_RE =
  /^(?:(?:\.\/)?node_modules\/\.bin\/)?(?:git|gh|npm|pnpm|yarn|bun|oxlint|oxfmt|eslint|prettier|curl|wget|oras|docker|kubectl|cargo|rustup|mise|smolvm)\b/u

const SINGLE_URL_TOKEN_RE =
  /^(?:https?:\/\/|\/(?:orgs|users)\/)[^\s;&|"'`$()]+$/u

const CMD_START_ANCHOR =
  '(?:^|[;&|(`]|\\$\\()\\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\\s;&|]+\\s+)*'

function normalizeCommandForRedirect(command: string): string {
  return command.replace(/'([^']*)'|"((?:\\.|[^"\\])*)"/gu, (_m, sq, dq) => {
    const inner = (sq ?? dq ?? '') as string
    if (SINGLE_URL_TOKEN_RE.test(inner)) {
      return ` ${inner} `
    }
    return ' "" '
  })
}

function escapeRedirectToken(token: string): string {
  return token
    .replace(/[.+?^${}()|[\]\\]/gu, '\\$&')
    .replace(/\*/gu, '[^\\s;&|)`]*')
}

export function compileRegistryRedirectRule(
  entry: RegistryRedirectEntry,
): CommandRedirectRule | undefined {
  const trimmed = entry.pattern.trim()
  if (!trimmed || !SHELL_REDIRECT_BIN_RE.test(trimmed)) {
    return undefined
  }
  const segments = trimmed.split(/\s*&&\s*/u).filter(Boolean)
  const compiledSegments = segments.map(seg => {
    const tokens = seg.trim().split(/\s+/u).filter(Boolean)
    const first = tokens[0]!
    const rest = tokens.slice(1)
    const binPattern =
      first === 'oxlint' || first === 'oxfmt' || first === 'eslint'
        ? `(?:(?:\\.\\/)?node_modules\\/\\.bin\\/)?${escapeRedirectToken(first)}`
        : escapeRedirectToken(first)
    if (rest.length === 0) {
      return binPattern
    }
    let built = binPattern
    for (const tok of rest) {
      const escaped = escapeRedirectToken(tok)
      const sep = /^(?:https?:\/\/|\/(?:orgs|users)\/)/u.test(tok)
        ? '(?:\\s+[^\\n;&|]*?)?\\s+'
        : '\\s+'
      built += `${sep}${escaped}`
    }
    return built
  })
  const body = compiledSegments.join('[^\\n]*?&&\\s*')
  const dryRunGuard = /^(?:npm|pnpm|yarn|cargo)\s+publish$/u.test(trimmed)
    ? '(?![^\\n;&|]*\\s--dry-run(?:\\s|$))'
    : ''
  const trailingBoundary = trimmed.endsWith('*') ? '' : '(?:\\s|$|[;&|)`])'
  const pattern = new RegExp(
    `${CMD_START_ANCHOR}${body}${dryRunGuard}${trailingBoundary}`,
    'u',
  )
  return {
    pattern,
    canonicalCommand: entry.command,
    reason: `Use canonical script instead of "${trimmed}": ${entry.describe}`,
  }
}

export function compileRegistryRedirectRules(
  redirects: readonly RegistryRedirectEntry[],
): CommandRedirectRule[] {
  const compiled: CommandRedirectRule[] = []
  for (const entry of redirects) {
    if (!entry.pattern || !entry.command) {
      continue
    }
    const rule = compileRegistryRedirectRule(entry)
    if (rule) {
      compiled.push(rule)
    }
  }
  return compiled
}

export const COMMAND_REDIRECT_RULES: readonly CommandRedirectRule[] = [
  {
    pattern: /\bgh\s+gist\s+(?:create|edit)\b/u,
    canonicalCommand: 'node scripts/github/gist.mts <file>',
    reason:
      'Use the canonical gist CLI for private GitHub Gist creation/updates.',
  },
  {
    pattern:
      /\bgh\s+api\s+['"]?\/orgs\/[^/\s]+\/packages\?package_type=container\b/u,
    canonicalCommand: 'node scripts/github/ghcr-audit.mts --org <owner>',
    reason: 'Use the canonical GHCR audit CLI for container package URLs.',
  },
  {
    pattern: /(?:^|[;&|]\s*)gh\s+run\s+list\b/u,
    canonicalCommand: 'node scripts/github/workflows.mts --list',
    reason: 'Use the canonical workflows CLI instead of raw `gh run list`.',
  },
  {
    pattern: /(?:^|[;&|]\s*)git\s+rebase\s+(?:-[a-zA-Z]*i|--interactive)\b/u,
    canonicalCommand: 'node scripts/git/ship-branch.mts --squash',
    reason:
      'Interactive `git rebase -i` hangs in non-interactive shells; use the canonical branch squash-and-push CLI.',
  },
  {
    pattern: /(?:^|[;&|]\s*)curl\b/u,
    canonicalCommand: 'node .vowen/scripts/http-request.mts <url>',
    reason: 'Use the canonical HTTP request CLI instead of raw `curl`.',
  },
  {
    pattern: /\bsmolvm\s+machine\s+create\b/u,
    canonicalCommand: 'node scripts/setup/smolvm-base.mts',
    reason: 'Use the canonical SmolVM base setup CLI.',
  },
  {
    pattern:
      /\bgit\s+reset\s+--soft\b[^\n]*&&[^\n]*\bgit\s+commit\b[^\n]*&&[^\n]*\bgit\s+push\b/u,
    canonicalCommand: 'node scripts/git/ship-branch.mts',
    reason: 'Use the canonical branch squash-and-push CLI.',
  },
  {
    pattern: /\bgh\s+workflow\s+run\b/u,
    canonicalCommand: 'node scripts/github/workflows.mts --workflow <file>',
    reason: 'Use the canonical GitHub Actions workflow CLI.',
  },
]

export function findCommandRedirects(
  command: string,
  extraRules: readonly CommandRedirectRule[] = [],
): CommandRedirectRule[] {
  const normalized = normalizeCommandForRedirect(command)
  const hits: CommandRedirectRule[] = []
  const dynamicHit = extraRules.find(rule => rule.pattern.test(normalized))
  if (dynamicHit) {
    hits.push(dynamicHit)
  }
  const staticHit = COMMAND_REDIRECT_RULES.find(rule =>
    rule.pattern.test(normalized),
  )
  if (
    staticHit &&
    staticHit.canonicalCommand !== dynamicHit?.canonicalCommand &&
    !(dynamicHit && staticHit.canonicalCommand.includes('http-request.mts'))
  ) {
    hits.push(staticHit)
  }
  return hits
}

export function findCommandRedirect(
  command: string,
  extraRules: readonly CommandRedirectRule[] = [],
): CommandRedirectRule | undefined {
  return findCommandRedirects(command, extraRules)[0]
}

function detectInlineEval(
  command: string,
  maxChars: number,
  maxLines: number,
): HookViolation | undefined {
  if (!INLINE_EVAL_PATTERN.test(command)) {
    return undefined
  }
  const lineCount = command.split('\n').length
  const mutatesFiles = FILE_MUTATION_HINT.test(command)
  if (mutatesFiles || lineCount > maxLines || command.length > maxChars) {
    const reason = mutatesFiles
      ? 'mutates files from an inline eval command'
      : `inline eval exceeds ${maxChars} chars or ${maxLines} lines`
    return {
      rule: 'inline-eval',
      message: `Ad-hoc inline script blocked (${reason}).`,
      guidance:
        'Put reusable logic in a committed .mts script under scripts/ (scaffold with: node packages/check/codify/scaffold.mts <name>).',
    }
  }
  return undefined
}

function detectScriptAndMutationViolations(
  command: string,
  maxChars: number,
  maxLines: number,
): HookViolation[] {
  const hits: HookViolation[] = []
  const evalHit = detectInlineEval(command, maxChars, maxLines)
  if (evalHit) {
    hits.push(evalHit)
  }
  if (HEREDOC_SCRIPT_PATTERN.test(command)) {
    hits.push({
      rule: 'heredoc-script',
      message: 'Heredoc script fed to a runtime is blocked under code-is-law.',
      guidance:
        'Commit the script as a typed .mts file under scripts/ and run it with `node scripts/<name>.mts`.',
    })
  }
  if (PIPE_TO_RUNTIME_PATTERN.test(command)) {
    hits.push({
      rule: 'pipe-to-runtime',
      message:
        'Piping inline script text into a runtime is blocked under code-is-law.',
      guidance:
        'Commit the script as a typed .mts file under scripts/ instead of piping source code to stdin.',
    })
  }
  if (INPLACE_MUTATION_PATTERN.test(command)) {
    hits.push({
      rule: 'inline-file-mutation',
      message:
        'In-place sed/perl/ruby/awk file rewriting is blocked under code-is-law.',
      guidance:
        'Use structured file edits or a tested .mts transform script under scripts/ for repeatable edits.',
    })
  }
  if (SHELL_LOOP_PATTERN.test(stripQuotedShellArgs(command))) {
    hits.push({
      rule: 'shell-loop',
      message:
        'Shell for/while loop is blocked under codify; move imperative loops into a committed .mts script.',
      guidance:
        'Discover an existing script with `node packages/check/codify/catalog.mts --find <topic>` or scaffold one with `node packages/check/codify/scaffold.mts <name>`.',
    })
  }
  return hits
}

function detectCommandPolicyViolations(command: string): HookViolation[] {
  const hits: HookViolation[] = []
  if (FORBIDDEN_TOOL_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-tool-invocation',
      message:
        'Forbidden ad-hoc runner (npx/pnpm dlx/tsx/ts-node/corepack/--experimental-strip-types) is blocked.',
      guidance:
        'Use pnpm scripts from the repo root or native Node.js TypeScript execution (`node script.mts`).',
    })
  }
  if (PIPED_EXIT_MASK_PATTERN.test(command)) {
    hits.push({
      rule: 'piped-exit-code-masked',
      message:
        'Piping a test, lint, check, or build command into head/tail masks its exit status.',
      guidance:
        'Run the command directly or capture its full output to a log file while preserving the exit code.',
    })
  }
  for (const match of command.matchAll(GIT_CLONE_SEGMENT_PATTERN)) {
    const args = match[1] ?? ''
    const hasDepthOne = /(?:^|\s)--depth(?:=|\s+)1(?:\s|$)/u.test(args)
    const hasSingleBranch = /(?:^|\s)--single-branch(?:\s|$)/u.test(args)
    if (!hasDepthOne || !hasSingleBranch) {
      hits.push({
        rule: 'unbounded-git-clone',
        message: 'git clone must include both --depth=1 and --single-branch.',
        guidance:
          'Add `--depth=1 --single-branch` to avoid downloading full upstream history.',
      })
      break
    }
  }
  for (const match of command.matchAll(LOCAL_PUBLISH_PATTERN)) {
    const tool = match[1] ?? 'package manager'
    const args = match[2] ?? ''
    if (!/(?:^|\s)--dry-run(?:\s|$)/u.test(args)) {
      hits.push({
        rule: 'direct-local-publish',
        message: `Direct local "${tool} publish" is blocked; publish through the release pipeline.`,
        guidance:
          'Use `--dry-run` for local inspection or trigger the repository release workflow.',
      })
      break
    }
  }
  return hits
}

function detectFlagAndHabitViolations(command: string): HookViolation[] {
  const hits: HookViolation[] = []
  if (NPM_OTP_FLAG_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-otp-flag',
      message: 'Passing --otp to npm/pnpm/yarn is forbidden.',
      guidance:
        'Use browser authentication (`--auth-type=web`) or the CI publish pipeline instead of passing OTP codes.',
    })
  }
  if (PERMISSIVE_AGENT_FLAG_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-permissive-agent-flag',
      message:
        'Invoking claude with --dangerously-skip-permissions is forbidden.',
      guidance:
        'Use an explicit locked-down permission mode (`dontAsk`, `acceptEdits`, or `plan`).',
    })
  }
  if (RG_CLUSTERED_R_PATTERN.test(command)) {
    hits.push({
      rule: 'clustered-rg-replace-flag',
      message:
        'rg -r cannot be clustered (e.g. `rg -rln` parses as `--replace ln` and corrupts output).',
      guidance:
        'Omit `-r` (rg searches recursively by default) or pass `-r <replacement>` separately.',
    })
  }
  if (CD_SUBPKG_PNPM_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-cd-subpkg-pnpm',
      message: 'Running `cd <subpkg> && pnpm ...` is blocked.',
      guidance:
        'Run `pnpm` from the repository root (use `--filter <pkg>` when targeting one workspace package).',
    })
  }
  if (GIT_MV_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-git-mv',
      message: '`git mv` auto-stages renames and is blocked.',
      guidance:
        'Rename files with plain `mv` and stage deliberately when committing.',
    })
  }
  if (CI_ENV_PNPM_PATTERN.test(command) && !/\brun-local-ci\b/u.test(command)) {
    hits.push({
      rule: 'forbidden-ci-env-install',
      message:
        'Setting `CI=true`/`CI=1` directly on `pnpm` commands is blocked.',
      guidance: 'Use `CI=true` only with the repository `run-local-ci` runner.',
    })
  }
  if (BARE_DASH_PNPM_RUN_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-bare-dash-pnpm-run',
      message: 'Passing flags after a bare `--` in `pnpm run` is blocked.',
      guidance: 'Pass flags directly after the script name without `--`.',
    })
  }
  if (NPM_RUN_ALL_CLI_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-npm-run-all-cli',
      message: '`npm-run-all`/`run-p`/`run-s` is removed across Vowen.',
      guidance:
        'Use pnpm regexp script groups (`pnpm run "/^lint:/"`) instead.',
    })
  }
  if (HARDCODED_GIT_CMD_PATTERN.test(command)) {
    hits.push({
      rule: 'forbidden-hardcoded-git-path',
      message: 'Hardcoded git binary path is blocked.',
      guidance:
        'Invoke `git` via PATH rather than `/usr/bin/git` or `/Applications/Xcode.app/...`.',
    })
  }
  return hits
}

export function evaluateShellPolicyRules(
  command: string,
  maxChars: number,
  maxLines: number,
): HookViolation[] {
  return [
    ...detectScriptAndMutationViolations(command, maxChars, maxLines),
    ...detectCommandPolicyViolations(command),
    ...detectFlagAndHabitViolations(command),
    ...detectSafetyGuardViolations(command),
    ...detectRuntimeSecurityViolations(command),
  ]
}
