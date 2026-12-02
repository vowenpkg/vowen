import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  isWholeFilePin,
  parsePinRef,
  pinPattern,
  readPin,
  readPinFromContent,
  writePin,
  writePinToContent,
} from '../../../../.vowen/scripts/external-tools/locators.mts'

function setupTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-locators-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('parsePinRef splits path and locator and treats empty fragment as whole-file', () => {
  assert.deepEqual(parsePinRef('.node-version'), {
    filePath: '.node-version',
    locator: undefined,
  })
  assert.deepEqual(parsePinRef('.node-version#   '), {
    filePath: '.node-version',
    locator: undefined,
  })
  assert.deepEqual(parsePinRef('rust-toolchain.toml#toolchain.channel'), {
    filePath: 'rust-toolchain.toml',
    locator: 'toolchain.channel',
  })
})

test('isWholeFilePin distinguishes undefined from locator strings', () => {
  assert.equal(isWholeFilePin(undefined), true)
  assert.equal(isWholeFilePin('toolchain.channel'), false)
})

test('pinPattern supports all known file formats and returns undefined for unknown ones', () => {
  assert.ok(pinPattern('go.mod', 'toolchain'))
  assert.ok(pinPattern('docker/vowen/rust-base.Dockerfile', 'ARG RUST_VERSION'))
  assert.ok(pinPattern('Dockerfile.dev', 'ARG NODE_VERSION'))
  assert.ok(pinPattern('CMakeLists.txt', 'CMAKE_CXX_STANDARD'))
  assert.ok(pinPattern('cmake/deps.cmake', 'TOOL_VERSION'))
  assert.ok(pinPattern('rust-toolchain.toml', 'toolchain.channel'))
  assert.ok(pinPattern('package.json', 'meta.version'))
  for (const ext of ['.cjs', '.cts', '.js', '.mjs', '.mts', '.ts']) {
    assert.ok(pinPattern(`scripts/pin${ext}`, 'PIN_VERSION'))
  }
  assert.ok(pinPattern('ci.yaml', 'jobs.version'))
  assert.ok(pinPattern('ci.yml', 'version'))
  assert.equal(pinPattern('README.md', 'version'), undefined)
})

test('readPinFromContent and writePinToContent handle whole-file pins', () => {
  assert.equal(
    readPinFromContent('  24.1.0\n', '.node-version', undefined),
    '24.1.0',
  )
  assert.equal(
    readPinFromContent('   \n', '.node-version', undefined),
    undefined,
  )

  assert.equal(
    writePinToContent('24.0.0\n', '.node-version', undefined, '24.1.0'),
    '24.1.0\n',
  )
  assert.equal(
    writePinToContent('24.0.0', '.node-version', undefined, '24.1.0'),
    '24.1.0',
  )
})

test('readPinFromContent and writePinToContent handle every structured format', () => {
  const cases: Array<{
    filePath: string
    locator: string
    content: string
    expectedOld: string
    nextValue: string
    expectedContent: string
  }> = [
    {
      filePath: 'go.mod',
      locator: 'toolchain',
      content: 'module example\n\ngo 1.24.0\ntoolchain go1.24.1  \n',
      expectedOld: 'go1.24.1',
      nextValue: 'go1.25.0',
      expectedContent: 'module example\n\ngo 1.24.0\ntoolchain go1.25.0  \n',
    },
    {
      filePath: 'docker/rust.Dockerfile',
      locator: 'ARG RUST_VERSION',
      content: 'FROM alpine\nARG RUST_VERSION=1.85.0  \nRUN echo ok\n',
      expectedOld: '1.85.0',
      nextValue: '1.86.0',
      expectedContent: 'FROM alpine\nARG RUST_VERSION=1.86.0  \nRUN echo ok\n',
    },
    {
      filePath: 'CMakeLists.txt',
      locator: 'LLVM_VER',
      content: 'cmake_minimum_required(VERSION 3.20)\nSET(LLVM_VER 19.1.0 )\n',
      expectedOld: '19.1.0',
      nextValue: '20.0.0',
      expectedContent:
        'cmake_minimum_required(VERSION 3.20)\nSET(LLVM_VER 20.0.0 )\n',
    },
    {
      filePath: 'rust-toolchain.toml',
      locator: 'toolchain.channel',
      content: '[toolchain]\n  channel = "nightly-2026-07-20"\n',
      expectedOld: 'nightly-2026-07-20',
      nextValue: 'nightly-2026-08-01',
      expectedContent: '[toolchain]\n  channel = "nightly-2026-08-01"\n',
    },
    {
      filePath: 'tools.json',
      locator: 'tools.version',
      content: '{\n  "version": "1.2.3"\n}\n',
      expectedOld: '1.2.3',
      nextValue: '1.3.0',
      expectedContent: '{\n  "version": "1.3.0"\n}\n',
    },
    {
      filePath: '.vowen/scripts/update/cargo.mts',
      locator: 'RUST_UPDATER_TOOLCHAIN',
      content: "export const RUST_UPDATER_TOOLCHAIN: string = '1.85.0'\n",
      expectedOld: '1.85.0',
      nextValue: '1.86.0',
      expectedContent:
        "export const RUST_UPDATER_TOOLCHAIN: string = '1.86.0'\n",
    },
    {
      filePath: '.github/workflows/ci.yml',
      locator: 'env.RUST_VERSION',
      content: "env:\n  RUST_VERSION: '1.85.0'  \n",
      expectedOld: '1.85.0',
      nextValue: '1.86.0',
      expectedContent: "env:\n  RUST_VERSION: '1.86.0'  \n",
    },
  ]

  for (const item of cases) {
    assert.equal(
      readPinFromContent(item.content, item.filePath, item.locator),
      item.expectedOld,
    )
    assert.equal(
      writePinToContent(
        item.content,
        item.filePath,
        item.locator,
        item.nextValue,
      ),
      item.expectedContent,
    )
  }

  assert.equal(
    readPinFromContent('version = "1"', 'notes.txt', 'version'),
    undefined,
  )
  assert.equal(
    readPinFromContent('other = "1"', 'rust-toolchain.toml', 'channel'),
    undefined,
  )
  assert.equal(
    writePinToContent('version = "1"', 'notes.txt', 'version', '2'),
    undefined,
  )
  assert.equal(
    writePinToContent('other = "1"', 'rust-toolchain.toml', 'channel', '2'),
    undefined,
  )
})

test('readPin and writePin handle missing files, no-ops, unknown formats, and mirror-locked files', t => {
  const root = setupTempDir(t)

  assert.equal(readPin(root, 'missing.txt'), undefined)
  assert.equal(writePin(root, 'missing.txt', '1.0.0'), false)

  const nodeVersion = path.join(root, '.node-version')
  writeFileSync(nodeVersion, '24.0.0\n', 'utf8')
  assert.equal(readPin(root, '.node-version'), '24.0.0')
  assert.equal(writePin(root, '.node-version', '24.0.0'), false)
  assert.equal(writePin(root, '.node-version', '24.1.0'), true)
  assert.equal(readFileSync(nodeVersion, 'utf8'), '24.1.0\n')

  const lockedToml = path.join(root, 'nested', 'rust-toolchain.toml')
  mkdirSync(path.dirname(lockedToml), { recursive: true })
  writeFileSync(lockedToml, '[toolchain]\nchannel = "1.85.0"\n', 'utf8')
  chmodSync(lockedToml, 0o444)

  assert.equal(
    readPin(root, 'nested/rust-toolchain.toml#toolchain.channel'),
    '1.85.0',
  )
  assert.equal(
    writePin(root, 'nested/rust-toolchain.toml#missing.key', '1.86.0'),
    false,
  )
  assert.equal(
    writePin(root, 'nested/rust-toolchain.toml#toolchain.channel', '1.86.0'),
    true,
  )
  assert.equal(
    readFileSync(lockedToml, 'utf8'),
    '[toolchain]\nchannel = "1.86.0"\n',
  )
  assert.equal(statSync(lockedToml).mode & 0o777, 0o444)
})
