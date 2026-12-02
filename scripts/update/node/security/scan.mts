/**
 * @file Discover and scan Node.js version pins across `.node-version`,
 *   `.nvmrc`, `.mise.toml` / `mise.toml`, and GitHub Actions workflow files.
 */

import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

import { parseNodeSemver } from './state.mts'

import type { PinKind, WorkflowNodePin } from './state.mts'

function toPosix(relPath: string): string {
  return relPath.replaceAll(path.sep, '/')
}

function listWorkflowFilesInDir(rootDir: string, relDir: string): string[] {
  const absDir = path.join(rootDir, relDir)
  if (!existsSync(absDir)) {
    return []
  }
  const out: string[] = []
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:yml|yaml)$/u.test(entry.name)) {
      out.push(toPosix(path.posix.join(relDir, entry.name)))
    }
  }
  return out
}

export function discoverNodePinFiles(rootDir: string): string[] {
  const files = new Set<string>()
  for (const rootPin of [
    '.node-version',
    '.nvmrc',
    '.mise.toml',
    'mise.toml',
  ]) {
    if (existsSync(path.join(rootDir, rootPin))) {
      files.add(rootPin)
    }
  }
  for (const wf of listWorkflowFilesInDir(rootDir, '.github/workflows')) {
    files.add(wf)
  }
  const packagesDir = path.join(rootDir, 'packages')
  if (existsSync(packagesDir)) {
    for (const pkgEntry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!pkgEntry.isDirectory()) {
        continue
      }
      for (const wf of listWorkflowFilesInDir(
        rootDir,
        path.posix.join('packages', pkgEntry.name, 'github/workflows'),
      )) {
        files.add(wf)
      }
    }
  }
  return [...files].toSorted()
}

function parsePinValue(raw: string): {
  readonly version: string
  readonly major: number | undefined
  readonly hasVPrefix: boolean
  readonly isFloating: boolean
  readonly isPrerelease: boolean
} {
  const trimmed = raw.trim()
  const hasVPrefix = trimmed.startsWith('v') && /^v\d/u.test(trimmed)
  const semver = parseNodeSemver(trimmed)
  if (semver) {
    return {
      version: trimmed.startsWith('v') ? trimmed.slice(1) : trimmed,
      major: semver.major,
      hasVPrefix,
      isFloating: false,
      isPrerelease: semver.prerelease.length > 0,
    }
  }
  const majorMatch = /^v?(\d+)(?:\.(?:x|\*|\d+\.(?:x|\*)))?$/iu.exec(trimmed)
  return {
    version: trimmed,
    major: majorMatch ? Number(majorMatch[1]) : undefined,
    hasVPrefix,
    isFloating: true,
    isPrerelease: false,
  }
}

function pushPin(
  pins: WorkflowNodePin[],
  file: string,
  line: number,
  kind: PinKind,
  rawValue: string,
  startOffset: number,
  endOffset: number,
  targetFile?: string,
): void {
  const trimmed = rawValue.trim()
  if (!trimmed || trimmed.includes('${{')) {
    return
  }
  const parsed = parsePinValue(trimmed)
  if (parsed.major === undefined && kind !== 'version-file-ref') {
    return
  }
  pins.push({
    file,
    line,
    kind,
    rawValue: trimmed,
    version: parsed.version,
    major: parsed.major,
    hasVPrefix: parsed.hasVPrefix,
    isFloating: parsed.isFloating,
    isPrerelease: parsed.isPrerelease,
    startOffset,
    endOffset,
    targetFile,
  })
}

function scanSingleVersionFile(
  relFile: string,
  text: string,
): WorkflowNodePin[] {
  const pins: WorkflowNodePin[] = []
  const trimmed = text.trim()
  const startOffset = text.indexOf(trimmed)
  if (trimmed && startOffset >= 0) {
    pushPin(
      pins,
      relFile,
      1,
      'node-version-file',
      trimmed,
      startOffset,
      startOffset + trimmed.length,
    )
  }
  return pins
}

function scanMiseToml(relFile: string, text: string): WorkflowNodePin[] {
  const pins: WorkflowNodePin[] = []
  const lines = text.split('\n')
  let offset = 0
  let section = ''
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed && !trimmed.startsWith('#')) {
      const secMatch = /^\[([^\]]+)\]$/u.exec(trimmed)
      if (secMatch?.[1]) {
        section = secMatch[1].trim()
      } else if (section === 'tools') {
        const nodeMatch = /^\s*node\s*=\s*(['"])([^'"]+)\1/u.exec(line)
        if (nodeMatch?.[2]) {
          const valStart = line.indexOf(nodeMatch[2], line.indexOf('='))
          pushPin(
            pins,
            relFile,
            i + 1,
            'mise-tools-node',
            nodeMatch[2],
            offset + valStart,
            offset + valStart + nodeMatch[2].length,
          )
        }
      }
    }
    offset += line.length + 1
  }
  return pins
}

function scanInlineMatrixArray(
  pins: WorkflowNodePin[],
  relFile: string,
  lineNumber: number,
  line: string,
  lineOffset: number,
  arrayStartInLine: number,
): void {
  const closeIdx = line.indexOf(']', arrayStartInLine)
  if (closeIdx === -1) {
    return
  }
  const body = line.slice(arrayStartInLine + 1, closeIdx)
  let cursor = 0
  for (const rawPart of body.split(',')) {
    const inner = rawPart.trim().replace(/^['"]|['"]$/gu, '')
    if (inner) {
      const idxInPart = rawPart.indexOf(inner)
      const absStart = lineOffset + arrayStartInLine + 1 + cursor + idxInPart
      pushPin(
        pins,
        relFile,
        lineNumber,
        'workflow-matrix-inline',
        inner,
        absStart,
        absStart + inner.length,
      )
    }
    cursor += rawPart.length + 1
  }
}

function scanWorkflowLine(
  pins: WorkflowNodePin[],
  relFile: string,
  lineNumber: number,
  line: string,
  offset: number,
  indent: number,
  matrixBlockIndent: number,
): number {
  const versionFileMatch =
    /^\s*(?:-\s*)?node-version-file\s*:\s*['"]?([^'"#\s]+)['"]?/u.exec(line)
  if (versionFileMatch?.[1]) {
    const valStart = line.indexOf(versionFileMatch[1])
    pins.push({
      file: relFile,
      line: lineNumber,
      kind: 'version-file-ref',
      rawValue: versionFileMatch[1],
      version: versionFileMatch[1],
      major: undefined,
      hasVPrefix: false,
      isFloating: false,
      isPrerelease: false,
      startOffset: offset + valStart,
      endOffset: offset + valStart + versionFileMatch[1].length,
      targetFile: versionFileMatch[1],
    })
  }

  const keyMatch =
    /^\s*(?:-\s*)?(node-version|NODE_VERSION|node_version)\s*:\s*(.*)$/u.exec(
      line,
    )
  if (!keyMatch) {
    return matrixBlockIndent
  }
  const key = keyMatch[1]!
  const rhs = (keyMatch[2] ?? '').replace(/\s+#.*$/u, '').trim()
  if (!rhs && key === 'node-version') {
    return indent
  }
  if (rhs.startsWith('[')) {
    scanInlineMatrixArray(
      pins,
      relFile,
      lineNumber,
      line,
      offset,
      line.indexOf('['),
    )
  } else if (rhs) {
    const unquoted = rhs.replace(/^['"]|['"]$/gu, '')
    const valStart = line.indexOf(unquoted, line.indexOf(':'))
    const kind: PinKind =
      key === 'node-version' ? 'workflow-scalar' : 'workflow-env'
    pushPin(
      pins,
      relFile,
      lineNumber,
      kind,
      unquoted,
      offset + valStart,
      offset + valStart + unquoted.length,
    )
  }
  return matrixBlockIndent
}

function scanWorkflowYaml(relFile: string, text: string): WorkflowNodePin[] {
  const pins: WorkflowNodePin[] = []
  const lines = text.split('\n')
  let offset = 0
  let matrixBlockIndent = -1

  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    const indent = line.length - line.trimStart().length

    if (matrixBlockIndent >= 0) {
      if (trimmed && !trimmed.startsWith('#') && indent <= matrixBlockIndent) {
        matrixBlockIndent = -1
      } else {
        const itemMatch = /^\s*-\s+(['"]?)([^'"#\s]+)\1/u.exec(line)
        if (itemMatch?.[2]) {
          const valStart = line.indexOf(itemMatch[2], line.indexOf('-'))
          pushPin(
            pins,
            relFile,
            i + 1,
            'workflow-matrix-item',
            itemMatch[2],
            offset + valStart,
            offset + valStart + itemMatch[2].length,
          )
        }
      }
    }

    if (trimmed && !trimmed.startsWith('#')) {
      matrixBlockIndent = scanWorkflowLine(
        pins,
        relFile,
        i + 1,
        line,
        offset,
        indent,
        matrixBlockIndent,
      )
    }
    offset += line.length + 1
  }
  return pins
}

export function scanNodePinsInText(
  relFile: string,
  text: string,
): WorkflowNodePin[] {
  if (relFile === '.node-version' || relFile === '.nvmrc') {
    return scanSingleVersionFile(relFile, text)
  }
  if (relFile === '.mise.toml' || relFile === 'mise.toml') {
    return scanMiseToml(relFile, text)
  }
  return scanWorkflowYaml(relFile, text)
}
