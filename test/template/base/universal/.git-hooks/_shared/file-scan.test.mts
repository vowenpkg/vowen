import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import type * as FileScanModule from '../../../../../../template/base/universal/.git-hooks/_shared/file-scan.mts'

const FILE_SCAN_PATH = path.resolve(
  process.cwd(),
  'template/base/universal/.git-hooks/_shared/file-scan.mts',
)
const FILE_SCAN_URL = pathToFileURL(FILE_SCAN_PATH).href
const MOCK_KEY = Symbol.for('vowen.fileScan.fsMock')
const fsMockUrl = 'mock:file-scan-test-fs'

registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL === FILE_SCAN_URL && specifier === 'node:fs') {
      return { shortCircuit: true, url: fsMockUrl }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === fsMockUrl) {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import * as realFs from 'node:fs'
          const key = Symbol.for('vowen.fileScan.fsMock')
          export function existsSync(filePath) {
            const mock = globalThis[key]
            return mock?.existsSync ? mock.existsSync(filePath) : realFs.existsSync(filePath)
          }
          export function statSync(filePath) {
            const mock = globalThis[key]
            return mock?.statSync ? mock.statSync(filePath) : realFs.statSync(filePath)
          }
          export function readFileSync(filePath, options) {
            const mock = globalThis[key]
            return mock?.readFileSync ? mock.readFileSync(filePath, options) : realFs.readFileSync(filePath, options)
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
})

const {
  SOURCE_FILE_RE,
  isSourceCodeFile,
  isStructuredDataFile,
  readFileForScan,
  shouldSkipFile,
  shouldSkipSourceScan,
} = (await import(FILE_SCAN_URL)) as typeof FileScanModule

test('shouldSkipFile skips tests, fixtures, hooks, node_modules, and lockfiles', () => {
  for (const skip of [
    'src/foo.test.mts',
    'src/foo.spec.tsx',
    'config.example',
    'packages/a/test/helper.ts',
    'packages/a/tests/helper.js',
    'fixtures/sample.ts',
    '.git-hooks/pre-commit',
    'node_modules/pkg/index.js',
    'pnpm-lock.yaml',
  ]) {
    assert.equal(shouldSkipFile(skip), true, skip)
  }

  assert.equal(shouldSkipFile('src/index.mts'), false)
  assert.equal(shouldSkipFile('README.md'), false)
})

test('isSourceCodeFile and shouldSkipSourceScan classify source extensions', () => {
  assert.equal(SOURCE_FILE_RE instanceof RegExp, true)
  for (const src of [
    'a.ts',
    'b.mts',
    'c.cts',
    'd.js',
    'e.py',
    'f.go',
    'g.rs',
    'h.sh',
  ]) {
    assert.equal(isSourceCodeFile(src), true, src)
    assert.equal(shouldSkipSourceScan(src), false, src)
  }

  for (const nonSrc of ['README.md', 'data.json', 'config.yaml']) {
    assert.equal(isSourceCodeFile(nonSrc), false, nonSrc)
    assert.equal(shouldSkipSourceScan(nonSrc), true, nonSrc)
  }

  assert.equal(shouldSkipSourceScan('src/foo.test.mts'), true)
})

test('isStructuredDataFile matches data payloads except package.json', () => {
  assert.equal(isStructuredDataFile('rules/table.json'), true)
  assert.equal(isStructuredDataFile('rules\\nested\\table.jsonc'), true)
  assert.equal(isStructuredDataFile('config/settings.yaml'), true)
  assert.equal(isStructuredDataFile('config/settings.yml'), true)

  assert.equal(isStructuredDataFile('package.json'), false)
  assert.equal(isStructuredDataFile('packages\\a\\package.json'), false)
  assert.equal(isStructuredDataFile('src/index.ts'), false)
})

test('readFileForScan handles missing, directories, unreadable, text, and binary files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-file-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(readFileForScan(path.join(dir, 'missing.txt')), '')

  const subdir = path.join(dir, 'subdir')
  mkdirSync(subdir)
  assert.equal(readFileForScan(subdir), '')

  const textFile = path.join(dir, 'hello.txt')
  writeFileSync(textFile, 'hello world\n', 'utf8')
  assert.equal(readFileForScan(textFile), 'hello world\n')

  const binFile = path.join(dir, 'artifact.bin')
  writeFileSync(binFile, Buffer.from('visible-string\0\x01\x02more-text\0'))
  const extracted = readFileForScan(binFile)
  assert.match(extracted, /visible-string/)
  assert.match(extracted, /more-text/)

  const nulOnlyFile = path.join(dir, 'zeros.bin')
  writeFileSync(nulOnlyFile, Buffer.from([0, 0, 0, 0]))
  assert.equal(readFileForScan(nulOnlyFile), '')

  const unreadable = path.join(dir, 'locked.txt')
  writeFileSync(unreadable, 'secret')
  chmodSync(unreadable, 0o000)
  try {
    if (process.getuid?.() !== 0) {
      assert.equal(readFileForScan(unreadable), '')
    }
  } finally {
    chmodSync(unreadable, 0o644)
  }
})

test('readFileForScan returns empty string when statSync throws', t => {
  t.after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })
  ;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = {
    existsSync: () => true,
    statSync: () => {
      throw new Error('EIO')
    },
  }
  assert.equal(readFileForScan('/virtual/file.txt'), '')
})
