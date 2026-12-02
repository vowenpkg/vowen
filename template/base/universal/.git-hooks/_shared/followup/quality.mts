import { execFileSync } from 'node:child_process'
import { existsSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { git, gitEnvironment, regularFiles } from './git.mts'

export function qualityFiles(root: string, files: string[]) {
  return regularFiles(root, files).filter(file => {
    if (!/\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|html|css|md)$/.test(file)) {
      return false
    }
    const attributes = git(root, [
      'check-attr',
      '-z',
      'linguist-generated',
      '--',
      file,
    ]).split('\0')
    return !['true', 'set'].includes(attributes[2] ?? '')
  })
}

export function runTool(root: string, args: string[]) {
  execFileSync(process.execPath, args, {
    cwd: root,
    env: gitEnvironment(),
    stdio: 'inherit',
  })
}

export async function runQuality(
  root: string,
  files: string[],
  sourceRoot: string,
) {
  const selected = qualityFiles(root, files)
  if (!selected.length) {
    return []
  }
  const modules = path.join(root, 'node_modules')
  symlinkSync(
    path.join(sourceRoot, 'node_modules'),
    modules,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  // Keep dependencies available to commit hooks until the worktree is removed.
  const paths = selected.map(file => `./${file}`)
  if (existsSync(path.join(root, '.vowen/scripts/lint.mts'))) {
    runTool(root, ['.vowen/scripts/lint.mts', '--fix', ...paths])
    runTool(root, ['.vowen/scripts/format.mts', ...paths])
  } else {
    const lint = paths.filter(file => /\.[cm]?[jt]sx?$/.test(file))
    if (lint.length) {
      runTool(root, ['node_modules/oxlint/bin/oxlint', '--fix', '--', ...lint])
    }
    runTool(root, ['node_modules/oxfmt/bin/oxfmt', '--write', '--', ...paths])
  }
  return []
}
