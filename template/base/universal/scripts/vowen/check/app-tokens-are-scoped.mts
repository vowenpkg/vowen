/**
 * @file Code-as-law least-privilege gate for GitHub App tokens. Every step that
 *   runs the in-house minter (`mint-app-installation-token.mjs`) MUST scope the
 *   token via a non-blank `PERMISSIONS` env (a JSON object, e.g.
 *   `{"contents":"write"}`) rather than leaving it unset / empty / `{}`, which
 *   would mint a token carrying the app installation's BLANKET permissions. A
 *   compromised workflow with an unscoped token wields the app's full blast
 *   radius instead of just what the job needs. The minter is a `run:` step, not
 *   a recognizable third-party action, so zizmor's `github-app` audit does NOT
 *   see it — this check is the SOLE enforcement of the scope contract, with no
 *   zizmor audit behind it on the `permission-*` inputs of the pinned token
 *   action. Scans `.github/**` (workflows + composite actions) of the repo, the
 *   canonical template `.github/**` trees, including conditional and
 *   repository override layers
 *   (which host the shared github-release-/github-pr-app-token actions every
 *   member consumes). Exit 0 = every minter step scoped, or none used. Exit 1 =
 *   an unscoped step, listed with What / Where / Saw-vs-wanted / Fix. CI gate
 *   via `scripts/check.mts`. Usage: node
 *   scripts/vowen/check/app-tokens-are-scoped.mts.
 */

import { getScriptLogger } from '../process/script-output.mts'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
} from 'yaml'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import { isDirectReleaseActionProducer } from './app-tokens-are-scoped/direct-release.mts'
import {
  isAppPermissionInspection,
  isDirectSigningMinter,
  isSigningDraftReadTokenCall,
  isSigningReadActionCall,
} from './app-tokens-are-scoped/direct-signing.mts'
import {
  actionSpec,
  BOT_ACTION_NAME_RE,
  callerCredentialsMatch,
  fileActionSpec,
  hasCanonicalMinterDefinition,
  hasExactMinterEnvironment,
  hasExcessiveTokenScope,
  hasPermissionOverride,
  isBlankPermissionScope,
  MINTER_FILE_RE,
  PERMISSIONS_ENV_RE,
  repositoryScopeError,
} from './app-tokens-are-scoped/policy.mts'

import type { ScriptMeta } from '../process/main/run.mts'
import type { YAMLMap } from 'yaml'

const logger = getScriptLogger()

export interface UnscopedUse {
  // 1-based line number of the minter step's list item.
  line: number
}

interface ExcessiveAppTokenUse extends UnscopedUse {
  reason: string
}

export function findExcessiveAppTokenUses(
  source: string,
  relativePath: string,
): ExcessiveAppTokenUse[] {
  const lineCounter = new LineCounter()
  const document = parseDocument(source, { lineCounter })
  const fileSpec = fileActionSpec(relativePath)
  if (document.errors.length > 0 || document.warnings.length > 0) {
    return MINTER_FILE_RE.test(source) ||
      BOT_ACTION_NAME_RE.test(source) ||
      fileSpec !== undefined
      ? [{ line: 1, reason: 'Token configuration must be valid YAML.' }]
      : []
  }
  const findings: ExcessiveAppTokenUse[] = []
  const visited = new Set<unknown>()
  function resolveNode(node: unknown): unknown {
    const seen = new Set<unknown>()
    let resolved = node
    while (isAlias(resolved)) {
      if (seen.has(resolved)) {
        return undefined
      }
      seen.add(resolved)
      try {
        resolved = resolved.resolve(document)
      } catch {
        return undefined
      }
    }
    return resolved
  }
  function resolveValue(node: unknown): unknown {
    const resolved = resolveNode(node)
    return isScalar(resolved) ? resolved.value : resolved
  }
  function isDirectReleaseProducer(
    node: YAMLMap,
    env: unknown,
    command: string,
    scope: unknown,
    resolve: (value: unknown) => unknown,
  ): boolean {
    return (
      isMap(env) &&
      isDirectReleaseActionProducer({
        condition: resolve(node.get('if')),
        command,
        actionPath: resolve(env.get('GITHUB_ACTION_PATH')),
        clientId: resolve(env.get('CLIENT_ID')),
        privateKey: resolve(env.get('APP_PRIVATE_KEY')),
        owner: resolve(env.get('OWNER')),
        permissions: resolve(scope),
        repositories: resolve(env.get('REPOSITORIES')),
        environmentNames: env.items.map(pair =>
          isScalar(pair.key) ? pair.key.value : undefined,
        ),
      })
    )
  }
  function checkActionDefinition(): void {
    if (!fileSpec) {
      return
    }
    if (!isMap(document.contents)) {
      findings.push({
        line: 1,
        reason: 'Bot token actions must be YAML maps.',
      })
      return
    }
    const inputs = resolveNode(document.contents.get('inputs'))
    const repositories = isMap(inputs)
      ? resolveNode(inputs.get('repositories'))
      : undefined
    if (
      !isMap(repositories) ||
      resolveValue(repositories.get('required')) !== true ||
      repositories.has('default')
    ) {
      findings.push({
        line: 1,
        reason:
          'Bot token actions must require repositories and must not define a repository default.',
      })
    }
    if (isMap(inputs) && inputs.has('permissions')) {
      findings.push({
        line: 1,
        reason: 'Bot actions must not accept permission overrides.',
      })
    }
    if (!hasCanonicalMinterDefinition(document.contents)) {
      findings.push({
        line: 1,
        reason:
          'Canonical Bot token actions must contain one literal canonical minter step and no alternate token path.',
      })
    }
  }
  function checkActionCall(node: unknown, line: number): void {
    if (!isMap(node)) {
      return
    }
    const uses = resolveValue(node.get('uses'))
    if (typeof uses !== 'string') {
      return
    }
    if (uses === './.github/actions/repo/signing-read-token') {
      if (!isSigningReadActionCall(document.contents, node, relativePath)) {
        findings.push({
          line,
          reason:
            'Signing read actions must use the Actions App credentials and one fixed repository scope.',
        })
      }
      return
    }
    if (
      uses === './.github/actions/vowen/github-release-app-token' &&
      [
        '.github/workflows/request-apple-signing.yml',
        '.github/workflows/sign-apple-artifact.yml',
        '.github/workflows/verify-apple-signing.yml',
      ].includes(relativePath)
    ) {
      if (!isSigningDraftReadTokenCall(document.contents, node, relativePath)) {
        findings.push({
          line,
          reason:
            'Signing draft inspection tokens must stay scoped to the exact approved producer repository.',
        })
      }
      return
    }
    const spec = actionSpec(uses)
    if (!spec) {
      if (BOT_ACTION_NAME_RE.test(uses)) {
        findings.push({
          line,
          reason: 'Use a canonical local Bot token action path.',
        })
      }
      return
    }
    const options = resolveNode(node.get('with'))
    if (!isMap(options)) {
      findings.push({
        line,
        reason:
          'Bot token callers must pass credentials and an explicit repository scope.',
      })
      return
    }
    if (hasPermissionOverride(options)) {
      findings.push({
        line,
        reason: 'Bot actions must not accept permission overrides.',
      })
    }
    const repositories = resolveValue(options.get('repositories'))
    const scopeError = repositoryScopeError(repositories)
    if (scopeError) {
      findings.push({
        line,
        reason: scopeError,
      })
    }
    const clientId = resolveValue(options.get('client-id'))
    const privateKey = resolveValue(options.get('private-key'))
    if (!callerCredentialsMatch(spec, relativePath, clientId, privateKey)) {
      findings.push({
        line,
        reason: `Use the ${spec.role === 'issue' || spec.role === 'pr' ? 'PR' : 'Release'} App credential family for this token action.`,
      })
    }
  }
  // eslint-disable-next-line complexity -- role checks share parsed step state.
  function checkMinter(node: unknown, line: number): void {
    if (!isMap(node)) {
      return
    }
    const command = resolveValue(node.get('run'))
    if (typeof command !== 'string' || !MINTER_FILE_RE.test(command)) {
      return
    }
    const env = resolveNode(node.get('env'))
    const role = fileSpec?.role
    const scope = isMap(env) ? env.get('PERMISSIONS') : undefined
    if (role === undefined) {
      if (
        isDirectReleaseProducer(node, env, command, scope, resolveValue) ||
        isDirectSigningMinter(document.contents, node, relativePath) ||
        isAppPermissionInspection(document.contents, node, relativePath)
      ) {
        return
      }
      if (
        relativePath === '.github/actions/repo/signing-read-token/action.yml'
      ) {
        findings.push({
          line,
          reason:
            'The signing Actions reader must keep its fixed repository scope and read-only permissions.',
        })
        return
      }
      if (hasExcessiveTokenScope(scope, role)) {
        findings.push({
          line,
          reason:
            'Use literal role permissions: Release writes repository content; PR writes issues and pull requests.',
        })
      }
      return
    }
    if (hasExcessiveTokenScope(scope, role)) {
      findings.push({
        line,
        reason:
          'Use literal role permissions: Release writes repository content; PR writes issues and pull requests.',
      })
    }
    const repositories = isMap(env)
      ? resolveValue(env.get('REPOSITORIES'))
      : undefined
    if (repositories !== '${{ inputs.repositories }}') {
      findings.push({
        line,
        reason:
          'Canonical Bot token minters must read the required repositories input.',
      })
    }
    const clientId = isMap(env) ? resolveValue(env.get('CLIENT_ID')) : undefined
    const privateKey = isMap(env)
      ? resolveValue(env.get('APP_PRIVATE_KEY'))
      : undefined
    if (
      clientId !== '${{ inputs.client-id }}' ||
      privateKey !== '${{ inputs.private-key }}'
    ) {
      findings.push({
        line,
        reason:
          'Canonical Bot token minters must read their exact client-id and private-key inputs.',
      })
    }
    if (!hasExactMinterEnvironment(env)) {
      findings.push({
        line,
        reason:
          'Canonical Bot token minters must use only the approved literal environment bindings.',
      })
    }
  }
  function visitNode(value: unknown): void {
    const node = resolveNode(value)
    if (visited.has(node)) {
      return
    }
    visited.add(node)
    if (isMap(node)) {
      const line = lineCounter.linePos(node.range?.[0] ?? 0).line
      checkActionCall(node, line)
      checkMinter(node, line)
      for (const pair of node.items) {
        visitNode(pair.value)
      }
    } else if (isSeq(node)) {
      for (const item of node.items) {
        visitNode(item)
      }
    }
  }
  checkActionDefinition()
  visitNode(document.contents)
  return findings
}

/**
 * Find every minter step in a workflow/action YAML that does NOT carry a scoped
 * `PERMISSIONS` env (so the token would inherit the installation's blanket
 * permissions). Pure + line-based (no YAML dep): for each line invoking the
 * minter, bound its enclosing step — up to the nearest `- ` sequence item, down
 * to the next sibling item / dedent — and scan that block for a non-blank
 * `PERMISSIONS` env. Returns the unscoped steps in file order.
 */
export function findUnscopedAppTokenUses(
  yaml: string,
  relativePath = '',
): UnscopedUse[] {
  const inspectionLines = new Set<number>()
  if (relativePath === '.github/workflows/request-apple-signing.yml') {
    const lineCounter = new LineCounter()
    const document = parseDocument(yaml, { lineCounter })
    const steps = document.getIn(['jobs', 'inspect', 'steps'])
    if (!document.errors.length && !document.warnings.length && isSeq(steps)) {
      for (const step of steps.items) {
        if (
          isMap(step) &&
          step.range &&
          isAppPermissionInspection(document.contents, step, relativePath)
        ) {
          inspectionLines.add(lineCounter.linePos(step.range[0]).line)
        }
      }
    }
  }
  const lines = yaml.split(/\r?\n/)
  const unscoped: UnscopedUse[] = []
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const ln = lines[i]!
    if (ln.trimStart().startsWith('#') || !MINTER_FILE_RE.test(ln)) {
      continue
    }
    const runIndent = ln.length - ln.trimStart().length
    // Walk up to the step's `- ` sequence item, shallower than the run line.
    let stepStart = i
    let stepIndent = runIndent
    for (let j = i; j >= 0; j -= 1) {
      const m = /^(\s*)-\s/.exec(lines[j]!)
      if (m && m[1]!.length < runIndent) {
        stepStart = j
        stepIndent = m[1]!.length
        break
      }
    }
    // Walk down to the next sibling item / dedent, the step's end.
    let stepEnd = length
    for (let j = i + 1; j < length; j += 1) {
      const cur = lines[j]!
      if (cur.trim() === '') {
        continue
      }
      const indent = cur.length - cur.trimStart().length
      if (indent <= stepIndent) {
        stepEnd = j
        break
      }
    }
    let scoped = false
    for (let j = stepStart; j < stepEnd; j += 1) {
      const m = PERMISSIONS_ENV_RE.exec(lines[j]!)
      if (m && !isBlankPermissionScope(m.groups?.['scope']!)) {
        scoped = true
        break
      }
    }
    if (!scoped && !inspectionLines.has(stepStart + 1)) {
      unscoped.push({ line: stepStart + 1 })
    }
  }
  return unscoped
}

/**
 * Recursively collect `*.yml` / `*.yaml` files under `dir`, if it exists.
 */
export function collectYamlFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return []
  }
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    let isDir = false
    try {
      isDir = statSync(full).isDirectory()
    } catch {
      continue
    }
    if (isDir) {
      out.push(...collectYamlFiles(full))
    } else if (/\.ya?ml$/.test(name)) {
      out.push(full)
    }
  }
  return out
}

export function runCheck(repoRoot: string): number {
  // The live .github, the cascaded source, keel dogfood, and the shared
  // keel-registry override actions — so an unscoped token can't hide in the
  // host's workflows, the template it ships, or the keel-shared actions.
  const templateDir = path.join(repoRoot, 'template')
  const dirs = [path.join(repoRoot, '.github'), templateDir]
  const findings: Array<{
    relPath: string
    line: number
    reason?: string | undefined
  }> = []
  for (let i = 0, { length } = dirs; i < length; i += 1) {
    const dir = dirs[i]!
    for (const file of collectYamlFiles(dir)) {
      if (
        dir === templateDir &&
        !normalizePath(path.relative(dir, file)).split('/').includes('.github')
      ) {
        continue
      }
      const text = readFileSync(file, 'utf8')
      const relPath = normalizePath(path.relative(repoRoot, file))
      for (const use of findUnscopedAppTokenUses(text, relPath)) {
        findings.push({
          line: use.line,
          relPath: path.relative(repoRoot, file),
        })
      }
      for (const use of findExcessiveAppTokenUses(text, relPath)) {
        findings.push({ ...use, relPath })
      }
    }
  }
  if (findings.length === 0) {
    return 0
  }
  logger.fail(
    [
      '[app-tokens-are-scoped] GitHub App tokens request blanket installation permissions or exceed their bot role:',
      ...findings.map(
        f => `    - ${f.relPath}:${f.line}${f.reason ? ` ${f.reason}` : ''}`,
      ),
      '  Fix: set a non-blank PERMISSIONS env (a JSON object) on the step, e.g.',
      `    PERMISSIONS: '{"contents":"write"}'`,
    ].join('\n'),
  )
  return 1
}

export function main(): void {
  process.exitCode = runCheck(REPO_ROOT)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'checks that every GitHub App token minter step scopes its PERMISSIONS',
  help: 'Usage: node scripts/vowen/check/app-tokens-are-scoped.mts',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => runCheck(REPO_ROOT), SCRIPT_META)
}
