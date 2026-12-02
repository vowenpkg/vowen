import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { normalizePath } from '../paths/normalize.mts'
import { isNeverGated } from '../lint/format-scope.mts'
import { REPO_ROOT } from '../paths.mts'
import { extractLocalScriptTargets } from '../registry/npm/lifecycle-scripts.mts'
import {
  inspectEntryScriptSyntax,
  isEntryScriptParseable,
  mayContainEntrySyntax,
} from './analysis.mts'
import { hasTopLevelEntryGuard, runsPipelineOnImport } from './syntax.mts'

export interface EntryScript {
  readonly file: string
  readonly text: string | undefined
  readonly parseable: boolean
}

export function isEntryScriptSource(
  text: string,
  options: { explicit?: boolean | undefined } = {},
): boolean {
  return (
    options.explicit ||
    text.startsWith('#!') ||
    hasTopLevelEntryGuard(text) ||
    runsPipelineOnImport(text)
  )
}

function packageEntries(repoRoot: string): Set<string> {
  const entries = new Set<string>()
  const manifestPath = path.join(repoRoot, 'package.json')
  if (!existsSync(manifestPath)) {
    return entries
  }
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest === null || typeof manifest !== 'object') {
    return entries
  }
  const scripts: unknown = Reflect.get(manifest, 'scripts')
  if (scripts === null || typeof scripts !== 'object') {
    return entries
  }
  const commands = Object.values(scripts)
  for (let i = 0, { length } = commands; i < length; i += 1) {
    const command = commands[i]
    if (typeof command !== 'string') {
      continue
    }
    for (const target of extractLocalScriptTargets(command)) {
      const relative = normalizePath(
        path.relative(repoRoot, path.resolve(repoRoot, target)),
      )
      if (relative.endsWith('.mts')) {
        entries.add(relative)
      }
    }
  }
  return entries
}

function collectScriptMtsFiles(repoRoot: string): string[] {
  const scriptsRoot = path.join(repoRoot, 'scripts')
  const files: string[] = []
  const stack: Array<{ abs: string; rel: string }> = [
    { abs: scriptsRoot, rel: 'scripts' },
  ]
  while (stack.length > 0) {
    const { abs, rel } = stack.pop()!
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (let i = 0, { length } = entries; i < length; i += 1) {
      const entry = entries[i]!
      const { name } = entry
      if (name.startsWith('.')) {
        continue
      }
      if (entry.isDirectory()) {
        if (name !== 'node_modules') {
          stack.push({ abs: path.join(abs, name), rel: `${rel}/${name}` })
        }
      } else if (entry.isFile() && name.endsWith('.mts')) {
        files.push(`${rel}/${name}`)
      }
    }
  }
  return files
}

export function discoverEntryScripts(
  options: { repoRoot?: string | undefined } = {},
): EntryScript[] {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const explicit = packageEntries(repoRoot)
  const files = new Set([...collectScriptMtsFiles(repoRoot), ...explicit])
  const entries: EntryScript[] = []
  for (const file of files) {
    if (isNeverGated(file)) {
      continue
    }
    let text: string
    try {
      text = readFileSync(path.join(repoRoot, file), 'utf8')
    } catch {
      entries.push({ file, text: undefined, parseable: false })
      continue
    }
    if (explicit.has(file) || text.startsWith('#!')) {
      entries.push({
        file,
        text,
        parseable: isEntryScriptParseable(text),
      })
      continue
    }
    if (!mayContainEntrySyntax(text)) {
      continue
    }
    const syntax = inspectEntryScriptSyntax(text)
    if (syntax.hasEntryGuard || syntax.runsOnImport) {
      entries.push({ file, text, parseable: syntax.parseable })
    }
  }
  return entries
}
