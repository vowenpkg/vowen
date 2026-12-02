/**
 * @file Persist the managed TLS environment in supported shell startup files.
 */

import {
  chmod,
  lstat,
  readFile,
  rename,
  stat,
  writeFile,
} from 'node:fs/promises'
import process from 'node:process'

const MANAGED_BEGIN = '# BEGIN vowen-security TLS trust (managed)'
const MANAGED_END = '# END vowen-security TLS trust'

export function managedShellBlock(
  emptyDirectoryPath: string,
  bundlePaths: Record<string, string>,
): string {
  const quotedEmpty = shellQuote(emptyDirectoryPath)
  const exports = Object.entries(bundlePaths).map(
    ([name, file]) => `export ${name}=${shellQuote(file)}`,
  )
  return [
    MANAGED_BEGIN,
    `export SSL_CERT_DIR=${quotedEmpty}`,
    `export GIT_SSL_CAPATH=${quotedEmpty}`,
    ...exports,
    'case " ${NODE_OPTIONS:-} " in',
    '  *" --use-openssl-ca "*) ;;',
    '  *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--use-openssl-ca" ;;',
    'esac',
    MANAGED_END,
  ].join('\n')
}

export async function installShellBlock(
  rcPath: string,
  block: string,
): Promise<'inserted' | 'updated' | 'unchanged'> {
  let existing = ''
  try {
    const info = await lstat(rcPath)
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`TLS trust shell file must be a regular file: ${rcPath}`)
    }
    existing = await readFile(rcPath, 'utf8')
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      throw error
    }
  }
  const expression = new RegExp(
    `${escapeRegExp(MANAGED_BEGIN)}[\\s\\S]*?${escapeRegExp(MANAGED_END)}`,
  )
  const match = expression.exec(existing)
  if (match?.[0] === block) {
    return 'unchanged'
  }
  const next = match
    ? `${existing.slice(0, match.index)}${block}${existing.slice(match.index + match[0].length)}`
    : `${existing}${existing && !existing.endsWith('\n\n') ? '\n' : ''}${block}\n`
  const previousMode = await stat(rcPath)
    .then(info => info.mode & 0o777)
    .catch(() => 0o600)
  const temporary = `${rcPath}.tls-trust-${process.pid}`
  await writeFile(temporary, next, { mode: previousMode, flag: 'w' })
  await chmod(temporary, previousMode)
  await rename(temporary, rcPath)
  return match ? 'updated' : 'inserted'
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
