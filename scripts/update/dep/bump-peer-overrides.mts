/**
 * @file Pure YAML updaters for pnpm `:peer` overrides and legacy
 *   `peerDependencyRules.allowedVersions` blocks in `pnpm-workspace.yaml`.
 */

import { escapeRegExp } from '../../../.vowen/scripts/update/admin-soak.mts'
import { ensureAllowedVersionIncludesMajor } from './bump-package-json.mts'

function rewriteAllowedVersionLine(
  line: string,
  keyRe: RegExp,
  targetVersion: string,
): { readonly line: string; readonly changed: boolean } {
  const m = keyRe.exec(line)
  if (!m?.[3]) {
    return { line, changed: false }
  }
  const updated = ensureAllowedVersionIncludesMajor(m[3], targetVersion)
  if (updated === m[3]) {
    return { line, changed: false }
  }
  const quote = m[2] || "'"
  const suffix = m[4]?.replace(/^['"]/u, '') ?? ''
  return { line: `${m[1]}${quote}${updated}${quote}${suffix}`, changed: true }
}

export function updateWorkspacePeerAllowedVersions(
  yamlText: string,
  pkg: string,
  targetVersion: string,
): string {
  const lines = yamlText.split(/\r?\n/u)
  let section: 'none' | 'peer' | 'allowed' = 'none'
  const needle = escapeRegExp(pkg)
  const keyRe = new RegExp(
    `^(\\s*['"]?${needle}['"]?\\s*:\\s*)(['"]?)([^'"#\n]+?)(\\2\\s*(?:#.*)?)$`,
    'u',
  )
  let changed = false
  const next = lines.map(line => {
    if (/^peerDependencyRules:\s*(?:#.*)?$/u.test(line)) {
      section = 'peer'
      return line
    }
    if (section !== 'none' && line.length > 0 && !/^\s/u.test(line)) {
      section = 'none'
      return line
    }
    if (
      section === 'peer' &&
      /^\s{2}allowedVersions:\s*(?:#.*)?$/u.test(line)
    ) {
      section = 'allowed'
      return line
    }
    if (section === 'allowed' && /^\s{2}[A-Za-z_]/u.test(line)) {
      section = 'peer'
      return line
    }
    if (section === 'allowed') {
      const res = rewriteAllowedVersionLine(line, keyRe, targetVersion)
      if (res.changed) {
        changed = true
      }
      return res.line
    }
    return line
  })
  return changed ? next.join('\n') : yamlText
}

export function updateWorkspacePeerOverrides(
  yamlText: string,
  pkg: string,
  targetVersion: string,
): string {
  const lines = yamlText.split(/\r?\n/u)
  let inOverrides = false
  const needle = escapeRegExp(pkg)
  const keyRe = new RegExp(
    `^(\\s+(?:['"](?:[^'":>]+>)*${needle}:peer['"]|(?:[^'":\\s>]+>)*${needle}:peer)\\s*:\\s*)(['"]?)([^'"#\\n]+?)(\\2\\s*(?:#.*)?)$`,
    'u',
  )
  let changed = false
  const next = lines.map(line => {
    if (/^overrides:\s*(?:#.*)?$/u.test(line)) {
      inOverrides = true
      return line
    }
    if (inOverrides && line.length > 0 && !/^\s/u.test(line)) {
      inOverrides = false
      return line
    }
    if (inOverrides) {
      const res = rewriteAllowedVersionLine(line, keyRe, targetVersion)
      if (res.changed) {
        changed = true
      }
      return res.line
    }
    return line
  })
  return changed ? next.join('\n') : yamlText
}
