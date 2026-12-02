import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getNodeFs } from '../../../packages/pasta/src/node/fs.mts'
import {
  checkPrimordials,
  collectJsFiles,
  extractPrimordialsNames,
  extractTsExports,
  readVowenPrimordialNames,
  resolveVowenPrimordials,
  stripBlockComments,
} from '../../../packages/pasta/src/primordials/checks/primordials.mts'
import { safeDelete } from './fixture-cleanup.mts'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vowen-primordial-contract-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await safeDelete(root)
})
function file(relative: string, source: string): string {
  const destination = path.join(root, relative)
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.writeFileSync(destination, source)
  return destination
}
function config(overrides = {}) {
  return {
    repoRoot: root,
    scanDirs: ['src'],
    aliasMap: new Map(),
    nodeInternalOnly: new Set(),
    vowenPrimordialsPath: 'surface',
    ...overrides,
  }
}

it('defaults to cwd and resolves a split installed surface while deduplicating source names', () => {
  const installed = 'node_modules/@vowen/utilities/dist/primordials'
  file(installed + '/array.ts', 'export const ArrayCtor = Array\n')
  file('src/ordinary.js', 'const value = 1\n')
  file('src/mention.js', 'const description = "primordials"\n')
  file(
    'src/used.js',
    'const { Missing: first, Missing: second } = primordials\n',
  )
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  const options = {
    scanDirs: ['src'],
    aliasMap: new Map(),
    nodeInternalOnly: new Set(),
  }
  expect(resolveVowenPrimordials(options)).toBe(path.join(root, installed))
  const result = checkPrimordials(options)
  expect([...result.used]).toEqual(['Missing'])
  expect(result.usedToFiles.get('Missing')).toEqual([
    path.join('src', 'used.js'),
  ])
  expect(
    result.findings.map(({ kind, name, files }) => ({ kind, name, files })),
  ).toEqual([
    { kind: 'unmapped', name: 'Missing', files: [path.join('src', 'used.js')] },
  ])
})

it('reads every supported declaration extension and ignores non-source files and directories', () => {
  file('surface/array.ts', 'export const ArrayCtor = Array\n')
  file('surface/map.mts', 'export const MapCtor = Map\n')
  file('surface/set.cts', 'export const SetCtor = Set\n')
  file('surface/README.md', 'not a declaration')
  fs.mkdirSync(path.join(root, 'surface/directory.ts'))
  expect(
    [...readVowenPrimordialNames(path.join(root, 'surface'))].toSorted(),
  ).toEqual(['ArrayCtor', 'MapCtor', 'SetCtor'])
  expect(extractTsExports('export { Value, };')).toEqual(['Value'])
  expect(extractTsExports('export { !!! };')).toEqual([])
  expect(extractPrimordialsNames('const { !!! } = primordials')).toEqual([])
  expect(stripBlockComments('before /* unterminated')).toBe(
    'before /* unterminated',
  )
})

it('rejects a declaration symlink that escapes the selected surface', () => {
  const outside = file('outside.ts', 'export const Escaped = 1\n')
  fs.mkdirSync(path.join(root, 'surface'))
  fs.symlinkSync(outside, path.join(root, 'surface/escape.mts'))
  expect(() => readVowenPrimordialNames(path.join(root, 'surface'))).toThrow(
    'Primordial leaf escapes its source directory',
  )
})

it('tolerates a directory that becomes unreadable during enumeration', () => {
  const broken = path.join(root, 'unreadable')
  fs.mkdirSync(broken)
  const builtin = getNodeFs()
  const readdir = builtin.readdirSync
  vi.spyOn(builtin, 'readdirSync').mockImplementation(
    (directory, ...arguments_) => {
      if (directory === broken) {
        throw new Error('directory changed permissions')
      }
      return readdir(directory, ...arguments_)
    },
  )
  expect(collectJsFiles(broken)).toEqual([])
})

it('tolerates a file disappearing between enumeration and stat', () => {
  const removed = file('src/removed.js', 'const { Missing } = primordials\n')
  const retained = file('src/retained.js', 'const value = 1\n')
  const builtin = getNodeFs()
  const stat = builtin.statSync
  vi.spyOn(builtin, 'statSync').mockImplementation(
    (filename, ...arguments_) => {
      if (filename === removed) {
        throw new Error('file disappeared')
      }
      return stat(filename, ...arguments_)
    },
  )
  expect(collectJsFiles(path.join(root, 'src'))).toEqual([retained])
})

it('skips a source file that becomes unreadable after it was enumerated', () => {
  file('surface/array.ts', 'export const ArrayCtor = Array\n')
  const unreadable = file(
    'src/unreadable.js',
    'const { Missing } = primordials\n',
  )
  const builtin = getNodeFs()
  const read = builtin.readFileSync
  vi.spyOn(builtin, 'readFileSync').mockImplementation(
    (filename, ...arguments_) => {
      if (filename === unreadable) {
        throw new Error('file changed permissions')
      }
      return read(filename, ...arguments_)
    },
  )
  const result = checkPrimordials(config())
  expect([...result.used]).toEqual([])
  expect(result.findings).toEqual([])
})
