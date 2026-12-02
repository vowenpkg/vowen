import path from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
import { SOURCE } from './catalog.mts'
import { contents, sha256, atomicWrite } from './files.mts'
export function codemods({ archived = false } = {}) {
  const base = path.join(SOURCE, 'packages/pasta/codemods/functions')
  function walk(dir, prefix = '') {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory()
        ? walk(path.join(dir, entry.name), prefix + entry.name + '/')
        : entry.name.endsWith('.js')
          ? [prefix + entry.name.slice(0, -3)]
          : [],
    )
  }
  const lifecycle = JSON.parse(
    readFileSync(path.join(SOURCE, 'src/vowen/catalog/lifecycle.json'), 'utf8'),
  )
  return walk(base)
    .filter(
      name =>
        archived || lifecycle.modules[name + '.mts']?.status !== 'archived',
    )
    .toSorted()
}
export function codemodPlan(root, name, file) {
  if (!codemods({ archived: true }).includes(name)) {
    throw new Error(
      'Unknown function codemod. Run vowen codemods to list available functions.',
    )
  }
  if (!/\.(?:[cm]?[jt]s)$/.test(file)) {
    throw new Error('Function codemods require a JavaScript or TypeScript file')
  }
  const before = contents(root, file)
  if (before === null) {
    throw new Error('The target file must already exist')
  }
  const marker = `// vowen:inline ${name}`
  if (before.split(marker).length !== 2) {
    throw new Error(
      `Place exactly one ${marker} marker where the function belongs`,
    )
  }
  const snippet = contents(
    path.join(SOURCE, 'packages/pasta/codemods/functions'),
    `${name}.js`,
  ).trimEnd()
  if (!before.split('\n').some(line => line.trim() === marker)) {
    throw new Error('The marker must occupy its own line')
  }
  const after = before.replace(marker, () => snippet)
  const syntax = /\.[cm]?ts$/.test(file) ? stripTypeScriptTypes(after) : after
  const checked = spawnSync(
    process.execPath,
    ['--check', '--input-type=module'],
    { input: syntax, encoding: 'utf8' },
  )
  if (checked.status !== 0) {
    throw new Error(
      'Inserted snippet does not fit the target syntax or declarations: ' +
        checked.stderr,
    )
  }
  return { file, before, after, sha256: sha256(snippet) }
}
export function applyCodemod(root, proposal) {
  if (contents(root, proposal.file) !== proposal.before) {
    throw new Error('Codemod target changed after preview')
  }
  atomicWrite(root, proposal.file, proposal.after)
}
