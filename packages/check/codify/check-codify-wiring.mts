#!/usr/bin/env node
/**
 * @file Self-checking wiring gate verifying that every script and bundle path
 *   referenced in `.agents/hooks.json`, `package.json#scripts`,
 *   `.config/script-outputs.json`, and `vowen-check-ctl.rs` exists on disk.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { readJsonCached } from './json-cache.mts'
import { REPO_ROOT, isMainModule, runMain } from './runtime.mts'
import type { ScriptMeta } from './runtime.mts'
import { hasRepoFile, readTextCached } from './shared.mts'
import { COMMAND_REDIRECT_RULES } from './shell-hook-rules.mts'

export interface CodifyWiringViolation {
  source: string
  referencedPath: string
  message: string
  fixCommand?: string
}

export interface CodifyWiringSummary {
  ok: boolean
  checkedReferences: number
  violations: CodifyWiringViolation[]
}

const NODE_SCRIPT_RE =
  /\bnode\s+(?:--[^\s]+\s+)*([A-Za-z0-9_./-]+\.(?:mts|mjs|ts|js))\b/gu
const NODE_EVAL_RE = /\bnode\s+(?:-e|--eval)\b/u
const RUST_JOIN_RE = /repo_root\.join\("([^"]+)"\)/gu
const LOCAL_CHECK_IMPORT_RE = /from\s+['"]\.\/(check-[A-Za-z0-9_-]+\.mts)['"]/gu

/**
 * Heavy/network/V8-deep checkers intentionally run outside the fast default
 * `check-runner.mts` pass (invoked on demand or in dedicated deep gates).
 */
export const DEEP_CHECKERS: ReadonlySet<string> = new Set([
  'check-bundle-v8-proof.mts',
  'check-trust-downgrade.mts',
])

/**
 * Event-driven git-hook checkers (commit-msg / branch-name) invoked on git
 * lifecycle events rather than static tree scans.
 */
export const GIT_HOOK_CHECKERS: ReadonlySet<string> = new Set([
  'check-branch-name.mts',
  'check-commit-msg.mts',
])

/**
 * Non-checker orchestration/type support modules matching `check-*.mts`.
 */
const CODIFY_CHECK_INFRA_FILES: ReadonlySet<string> = new Set([
  'check-report.mts',
  'check-report-types.mts',
  'check-runner.mts',
])

function collectLocalCheckImports(source: string): Set<string> {
  const imported = new Set<string>()
  LOCAL_CHECK_IMPORT_RE.lastIndex = 0
  let match = LOCAL_CHECK_IMPORT_RE.exec(source)
  while (match !== null) {
    if (match[1]) {
      imported.add(match[1])
    }
    match = LOCAL_CHECK_IMPORT_RE.exec(source)
  }
  return imported
}

function collectNodeScriptRefs(command: string): string[] {
  const refs: string[] = []
  NODE_SCRIPT_RE.lastIndex = 0
  let match = NODE_SCRIPT_RE.exec(command)
  while (match !== null) {
    if (match[1]) {
      refs.push(match[1])
    }
    match = NODE_SCRIPT_RE.exec(command)
  }
  return refs
}

function collectNonCommentNodeRefs(text: string): string[] {
  const refs: string[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trimStart()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    refs.push(...collectNodeScriptRefs(line))
  }
  return refs
}

function loadManifestTargetMap(rootDir: string): Map<string, string> {
  const map = new Map<string, string>()
  const manifestRel = 'src/vowen/catalog/manifest.json'
  if (!hasRepoFile(rootDir, manifestRel)) {
    return map
  }
  try {
    const doc = readJsonCached(rootDir, manifestRel) as {
      entries?: Array<{ files?: Record<string, string> }>
      snippets?: Array<{ files?: Record<string, string> }>
    }
    for (const snippet of [...(doc.entries ?? []), ...(doc.snippets ?? [])]) {
      for (const [srcRel, destRel] of Object.entries(snippet.files ?? {})) {
        if (typeof destRel === 'string' && typeof srcRel === 'string') {
          map.set(destRel, srcRel)
        }
      }
    }
  } catch {
    // Ignore malformed manifest.
  }
  return map
}

export function checkCodifyWiring(rootDir = REPO_ROOT): CodifyWiringSummary {
  const violations: CodifyWiringViolation[] = []
  let checkedReferences = 0

  const verifyPath = (source: string, relPath: string, fixCommand?: string) => {
    checkedReferences += 1
    if (!existsSync(path.join(rootDir, relPath))) {
      violations.push({
        source,
        referencedPath: relPath,
        message: `Referenced path "${relPath}" in ${source} does not exist on disk.`,
        ...(fixCommand ? { fixCommand } : {}),
      })
    }
  }

  // 1. .agents/hooks.json
  if (hasRepoFile(rootDir, '.agents/hooks.json')) {
    const raw = readTextCached(rootDir, '.agents/hooks.json')
    for (const ref of collectNodeScriptRefs(raw)) {
      verifyPath(
        '.agents/hooks.json',
        ref,
        ref.includes('.generated.')
          ? 'node packages/check/codify/build-bundle.mts'
          : undefined,
      )
    }
  }

  // 2. package.json#scripts
  if (hasRepoFile(rootDir, 'package.json')) {
    const pkg = readJsonCached(rootDir, 'package.json') as {
      scripts?: Record<string, string>
    }
    for (const [name, cmd] of Object.entries(pkg.scripts ?? {})) {
      for (const ref of collectNodeScriptRefs(cmd)) {
        verifyPath(`package.json#scripts.${name}`, ref)
      }
    }
  }

  // 3. .config/script-outputs.json
  if (hasRepoFile(rootDir, '.config/script-outputs.json')) {
    const manifest = readJsonCached(rootDir, '.config/script-outputs.json') as {
      outputs?: Array<{ output?: string; generator?: string }>
    }
    for (const entry of manifest.outputs ?? []) {
      if (entry.generator) {
        verifyPath('.config/script-outputs.json', entry.generator)
      }
      if (entry.output) {
        verifyPath(
          '.config/script-outputs.json',
          entry.output,
          entry.generator ? `node ${entry.generator}` : undefined,
        )
      }
    }
  }

  // 4. packages/check/native/src/bin/vowen-check-ctl.rs
  const ctlRel = 'packages/check/native/src/bin/vowen-check-ctl.rs'
  if (hasRepoFile(rootDir, ctlRel)) {
    const rustSrc = readTextCached(rootDir, ctlRel)
    RUST_JOIN_RE.lastIndex = 0
    let match = RUST_JOIN_RE.exec(rustSrc)
    while (match !== null) {
      if (match[1] && /\.(?:mts|mjs|ts|js)$/u.test(match[1])) {
        verifyPath(
          ctlRel,
          match[1],
          match[1].includes('.generated.')
            ? 'node packages/check/codify/build-bundle.mts'
            : undefined,
        )
      }
      match = RUST_JOIN_RE.exec(rustSrc)
    }
  }

  // 5. COMMAND_REDIRECT_RULES
  if (hasRepoFile(rootDir, 'packages/check/codify/shell-hook-rules.mts')) {
    for (const rule of COMMAND_REDIRECT_RULES) {
      checkedReferences += 1
      if (NODE_EVAL_RE.test(rule.canonicalCommand)) {
        violations.push({
          source: 'COMMAND_REDIRECT_RULES',
          referencedPath: rule.canonicalCommand,
          message: `Redirect guidance "${rule.canonicalCommand}" in COMMAND_REDIRECT_RULES must not use inline \`node -e\`.`,
        })
      }
      for (const ref of collectNodeScriptRefs(rule.canonicalCommand)) {
        verifyPath('COMMAND_REDIRECT_RULES', ref)
      }
    }
  }

  // 6. data/actions-registry.generated.json#redirects
  const registryRel = 'data/actions-registry.generated.json'
  if (hasRepoFile(rootDir, registryRel)) {
    const registry = readJsonCached(rootDir, registryRel) as {
      redirects?: Array<{ command?: string; canonicalCommand?: string }>
    }
    for (const entry of registry.redirects ?? []) {
      const cmd = entry.command ?? entry.canonicalCommand
      if (!cmd) {
        continue
      }
      checkedReferences += 1
      if (NODE_EVAL_RE.test(cmd)) {
        violations.push({
          source: `${registryRel}#redirects`,
          referencedPath: cmd,
          message: `Redirect guidance "${cmd}" in ${registryRel}#redirects must not use inline \`node -e\`.`,
          fixCommand: 'node packages/check/codify/route.mts --write',
        })
      }
      for (const ref of collectNodeScriptRefs(cmd)) {
        verifyPath(
          `${registryRel}#redirects`,
          ref,
          'node packages/check/codify/route.mts --write',
        )
      }
    }
  }

  // 7. .githooks/*
  const githooksDir = path.join(rootDir, '.githooks')
  if (existsSync(githooksDir)) {
    for (const entry of readdirSync(githooksDir, {
      withFileTypes: true,
    }).toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile()) {
        continue
      }
      const relHook = `.githooks/${entry.name}`
      for (const ref of collectNonCommentNodeRefs(
        readTextCached(rootDir, relHook),
      )) {
        verifyPath(
          relHook,
          ref,
          ref.includes('.generated.')
            ? 'node packages/check/codify/build-bundle.mts'
            : undefined,
        )
      }
    }
  }

  // 8. .github/workflows/*.{yml,yaml}
  const ghWorkflowsDir = path.join(rootDir, '.github/workflows')
  if (existsSync(ghWorkflowsDir)) {
    for (const name of readdirSync(ghWorkflowsDir).toSorted()) {
      if (!name.endsWith('.yml') && !name.endsWith('.yaml')) {
        continue
      }
      const relWf = `.github/workflows/${name}`
      for (const ref of collectNonCommentNodeRefs(
        readTextCached(rootDir, relWf),
      )) {
        verifyPath(relWf, ref)
      }
    }
  }

  // 9. packages/*/github/workflows/*.{yml,yaml}
  const packagesDir = path.join(rootDir, 'packages')
  if (existsSync(packagesDir)) {
    const manifestTargets = loadManifestTargetMap(rootDir)
    for (const pkg of readdirSync(packagesDir, {
      withFileTypes: true,
    }).toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (!pkg.isDirectory()) {
        continue
      }
      const pkgWfDir = path.join(packagesDir, pkg.name, 'github', 'workflows')
      if (!existsSync(pkgWfDir)) {
        continue
      }
      for (const name of readdirSync(pkgWfDir).toSorted()) {
        if (!name.endsWith('.yml') && !name.endsWith('.yaml')) {
          continue
        }
        const relWf = `packages/${pkg.name}/github/workflows/${name}`
        for (const ref of collectNonCommentNodeRefs(
          readTextCached(rootDir, relWf),
        )) {
          if (ref.endsWith('.test.mts') || ref.endsWith('.test.mjs')) {
            continue
          }
          checkedReferences += 1
          const mappedSrc = manifestTargets.get(ref)
          const existsAtRoot = existsSync(path.join(rootDir, ref))
          const existsInPkg = existsSync(
            path.join(rootDir, 'packages', pkg.name, ref),
          )
          const existsViaManifest =
            mappedSrc !== undefined && existsSync(path.join(rootDir, mappedSrc))
          if (!existsAtRoot && !existsInPkg && !existsViaManifest) {
            violations.push({
              source: relWf,
              referencedPath: ref,
              message: `Referenced path "${ref}" in ${relWf} does not exist on disk.`,
            })
          }
        }
      }
    }
  }

  // 10. Every packages/check/codify/check-*.mts file must be accounted for in
  // check-runner.mts, check.mts, .githooks/*, DEEP_CHECKERS, GIT_HOOK_CHECKERS,
  // or CODIFY_CHECK_INFRA_FILES so no checker can silently go dark.
  const codifyDir = path.join(rootDir, 'packages/check/codify')
  if (existsSync(codifyDir)) {
    const accounted = new Set<string>([
      ...DEEP_CHECKERS,
      ...GIT_HOOK_CHECKERS,
      ...CODIFY_CHECK_INFRA_FILES,
    ])
    for (const hostRel of [
      'packages/check/codify/check-runner.mts',
      'packages/check/codify/check.mts',
    ]) {
      if (hasRepoFile(rootDir, hostRel)) {
        for (const name of collectLocalCheckImports(
          readTextCached(rootDir, hostRel),
        )) {
          accounted.add(name)
        }
      }
    }
    if (existsSync(githooksDir)) {
      for (const entry of readdirSync(githooksDir, { withFileTypes: true })) {
        if (!entry.isFile()) {
          continue
        }
        const text = readTextCached(rootDir, `.githooks/${entry.name}`)
        for (const match of text.matchAll(
          /\b(check-[A-Za-z0-9_-]+\.mts)\b/gu,
        )) {
          if (match[1]) {
            accounted.add(match[1])
          }
        }
      }
    }
    for (const entry of readdirSync(codifyDir, {
      withFileTypes: true,
    }).toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (
        !entry.isFile() ||
        !entry.name.startsWith('check-') ||
        !entry.name.endsWith('.mts') ||
        entry.name.endsWith('.test.mts')
      ) {
        continue
      }
      checkedReferences += 1
      if (!accounted.has(entry.name)) {
        const relChecker = `packages/check/codify/${entry.name}`
        violations.push({
          source: 'packages/check/codify/check-runner.mts',
          referencedPath: relChecker,
          message: `Orphaned checker "${relChecker}" is not wired into check-runner.mts, check.mts, .githooks/*, or DEEP_CHECKERS.`,
        })
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedReferences,
    violations,
  }
}

export const scriptMeta: ScriptMeta = {
  describe:
    'Verify every script and bundle path referenced in hooks, package.json, script-outputs, and vowen-check-ctl.rs exists',
  help: 'Usage: node packages/check/codify/check-codify-wiring.mts [--json]',
  json: true,
  intents: ['check codify wiring', 'verify hook and bundle paths'],
}

export function main(argv = process.argv.slice(2)): number {
  const json = argv.includes('--json')
  const summary = checkCodifyWiring(REPO_ROOT)
  if (json) {
    console.log(JSON.stringify(summary))
  } else if (summary.ok) {
    console.log(
      `[check-codify-wiring] ok (${summary.checkedReferences} references verified)`,
    )
  } else {
    for (const v of summary.violations) {
      console.error(`[check-codify-wiring] ${v.source}: ${v.message}`)
    }
  }
  return summary.ok ? 0 : 1
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
