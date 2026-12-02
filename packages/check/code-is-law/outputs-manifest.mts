/**
 * @file Manifest loading, validation, and generated-output discovery helpers
 *   shared by `check-outputs.mts` and `check-shell-hook.mts`.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { REPO_ROOT } from './runtime.mts'
import { collectFiles, isGeneratedFilename } from './shared.mts'

export const DEFAULT_OUTPUTS_MANIFEST = '.config/script-outputs.json'

export interface ScriptOutputSpec {
  output: string
  generator: string
  args?: string[]
  checkArgs?: string[]
  outputFlag?: string
  ignorePatterns?: string[]
}

export interface OutputDirRule {
  dir: string
  ext: string
  recursive?: boolean
}

export interface ScriptOutputsManifest {
  schemaVersion: 1
  outputDirs?: OutputDirRule[]
  outputs: ScriptOutputSpec[]
}

export interface OutputsManifestViolation {
  output: string
  rule: 'duplicate-output-entry' | 'non-mts-generator' | 'output-in-config-dir'
  message: string
}

export function findMisplacedConfigData(rootDir: string): string[] {
  const configDir = path.resolve(rootDir, '.config')
  if (!existsSync(configDir)) {
    return []
  }
  const found: string[] = []
  collectFiles(
    rootDir,
    configDir,
    name => isGeneratedFilename(name),
    found,
    true,
  )
  return [...new Set(found)].toSorted()
}

export function loadOutputsManifest(
  rootDir = REPO_ROOT,
  manifestRel = DEFAULT_OUTPUTS_MANIFEST,
): ScriptOutputsManifest {
  const manifestPath = path.resolve(rootDir, manifestRel)
  if (!existsSync(manifestPath)) {
    throw new Error(`Missing script-outputs manifest: ${manifestRel}`)
  }
  const parsed = JSON.parse(
    readFileSync(manifestPath, 'utf8'),
  ) as ScriptOutputsManifest
  if (!Array.isArray(parsed.outputs)) {
    throw new Error(
      `Invalid manifest ${manifestRel}: expected an "outputs" array.`,
    )
  }
  return parsed
}

export function validateOutputsManifest(
  manifest: ScriptOutputsManifest,
): OutputsManifestViolation[] {
  const seen = new Set<string>()
  const violations: OutputsManifestViolation[] = []
  for (const spec of manifest.outputs) {
    if (seen.has(spec.output)) {
      violations.push({
        output: spec.output,
        rule: 'duplicate-output-entry',
        message: `Output "${spec.output}" is registered more than once in ${DEFAULT_OUTPUTS_MANIFEST}.`,
      })
    } else {
      seen.add(spec.output)
    }
    if (!spec.generator.endsWith('.mts')) {
      violations.push({
        output: spec.output,
        rule: 'non-mts-generator',
        message: `Generator "${spec.generator}" for "${spec.output}" must be a typed .mts script.`,
      })
    }
    if (spec.output.startsWith('.config/')) {
      violations.push({
        output: spec.output,
        rule: 'output-in-config-dir',
        message: `Generated output "${spec.output}" must live under data/, not .config/.`,
      })
    }
  }
  return violations
}

export function findUnregisteredOutputs(
  rootDir: string,
  manifest: ScriptOutputsManifest,
): string[] {
  const registered = new Set(manifest.outputs.map(entry => entry.output))
  const found: string[] = []

  collectFiles(rootDir, rootDir, name => isGeneratedFilename(name), found, true)

  for (const rule of manifest.outputDirs ?? []) {
    collectFiles(
      rootDir,
      path.resolve(rootDir, rule.dir),
      name => name.endsWith(rule.ext),
      found,
      rule.recursive ?? false,
    )
  }
  return [...new Set(found)].filter(file => !registered.has(file)).toSorted()
}
