/**
 * @file Packed tarball verification for `@vowen/security-patches` (pnpm 12.30+
 *   static `configDependencies` patch pack).
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  checkPatchContent,
  checkWorkspacePatchDeclarations,
} from '../../packages/check/codify/check-patches.mts'
import { checkPnpmWorkspaceText } from '../../packages/check/codify/check-pnpm-workspace.mts'
import { parseWorkspacePatchConfig } from '../../packages/check/codify/pnpm-workspace-patches.mts'

const SCRIPT_FILE_EXT_RE = /\.(?:cjs|cts|js|mjs|mts|ts)$/iu
const EXPECTED_CONFIG_REL = 'patches/config.yaml'

export function assertUnpackedSecurityPatches(
  nodeModulesDir: string,
  records: ReadonlyArray<{
    readonly name: string
    readonly entries: readonly string[]
  }>,
): void {
  const record = records.find(r => r.name === '@vowen/security-patches')
  if (!record) {
    return
  }
  const entrySet = new Set(record.entries)
  if (entrySet.has('package/pnpm-workspace.yaml')) {
    throw new Error(
      'Packed @vowen/security-patches must not ship pnpm-workspace.yaml; use package.json pnpm.config -> ./patches/config.yaml.',
    )
  }
  if (!entrySet.has(`package/${EXPECTED_CONFIG_REL}`)) {
    throw new Error(
      `Packed @vowen/security-patches is missing ${EXPECTED_CONFIG_REL}.`,
    )
  }
  const scriptFiles = record.entries.filter(entry =>
    SCRIPT_FILE_EXT_RE.test(entry),
  )
  if (scriptFiles.length > 0) {
    throw new Error(
      `Packed @vowen/security-patches must be static-only (no JS/TS scripts), found: ${scriptFiles.join(', ')}`,
    )
  }
  const pkgDir = path.join(nodeModulesDir, ...record.name.split('/'))
  const manifest = JSON.parse(
    readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
  ) as { readonly pnpm?: { readonly config?: unknown } }
  if (manifest.pnpm?.config !== `./${EXPECTED_CONFIG_REL}`) {
    throw new Error(
      `Packed @vowen/security-patches package.json must declare pnpm.config="./${EXPECTED_CONFIG_REL}".`,
    )
  }
  const configAbs = path.join(pkgDir, EXPECTED_CONFIG_REL)
  const configText = readFileSync(configAbs, 'utf8')
  const wsViolations = checkPnpmWorkspaceText(configText)
  if (wsViolations.length > 0) {
    throw new Error(
      `Packed @vowen/security-patches ${EXPECTED_CONFIG_REL} failed validation: ${wsViolations.map(v => `${v.rule}: ${v.message}`).join('; ')}`,
    )
  }
  const declViolations = checkWorkspacePatchDeclarations(
    pkgDir,
    EXPECTED_CONFIG_REL,
  )
  if (declViolations.length > 0) {
    throw new Error(
      `Packed @vowen/security-patches patch declarations failed validation: ${declViolations.map(v => `${v.rule}: ${v.message}`).join('; ')}`,
    )
  }
  const parsed = parseWorkspacePatchConfig(configText)
  if (parsed.defaultUnused?.value !== 'ignore') {
    throw new Error(
      'Packed @vowen/security-patches must set patchedDependencies.unused: ignore so unused patches do not fail consumer installs.',
    )
  }
  if (!parsed.hasRules || parsed.patches.length === 0) {
    throw new Error(
      'Packed @vowen/security-patches declares zero patchedDependencies.rules entries.',
    )
  }
  const configDir = path.dirname(configAbs)
  for (const patch of parsed.patches) {
    const patchAbs = path.resolve(configDir, patch.patchPath!)
    const patchRel = path.relative(pkgDir, patchAbs).replaceAll('\\', '/')
    if (!entrySet.has(`package/${patchRel}`)) {
      throw new Error(
        `Packed @vowen/security-patches is missing declared patch "${patchRel}".`,
      )
    }
    const patchText = readFileSync(patchAbs, 'utf8')
    const patchViolations = checkPatchContent(patchRel, patchText)
    if (patchViolations.length > 0) {
      throw new Error(
        `Packed @vowen/security-patches patch "${patchRel}" failed hygiene check: ${patchViolations.map(v => v.message).join('; ')}`,
      )
    }
  }
}
