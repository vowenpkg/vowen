import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isInstallerPackage,
  mapAssetToPlatform,
} from '../../../../.vowen/scripts/external-tools/platform-map.mts'

test('isInstallerPackage identifies installer suffixes case-insensitively', () => {
  for (const name of [
    'tool.apk',
    'Tool.AppImage',
    'gh_2.99.0_linux_amd64.deb',
    'Tool-1.0.0.DMG',
    'setup.exe',
    'gh_2.99.0_windows_amd64.msi',
    'installer.pkg',
    'package.rpm',
    'package.snap',
  ]) {
    assert.equal(isInstallerPackage(name), true, name)
  }

  for (const name of [
    'tool-linux-x64.tar.gz',
    'tool-win32-x64.zip',
    'tool-darwin-arm64.tar.xz',
    'tool-darwin-arm64',
    '',
  ]) {
    assert.equal(isInstallerPackage(name), false, name)
  }
})

test('mapAssetToPlatform maps Rust target triples and loose asset filenames', () => {
  const cases: Array<[string, string | undefined]> = [
    ['communique-aarch64-apple-darwin.tar.gz', 'darwin-arm64'],
    ['gh_2.99.0_macOS_arm64.zip', 'darwin-arm64'],
    ['tool-x86_64-apple-darwin.tar.gz', 'darwin-x64'],
    ['tool_1.0.0_darwin_amd64.tar.gz', 'darwin-x64'],
    ['tool-aarch64-unknown-linux-gnu.tar.gz', 'linux-arm64'],
    ['tool-aarch64-unknown-linux-musl.tar.gz', 'linux-arm64-musl'],
    ['zizmor-x86_64-unknown-linux-musl.tar.gz', 'linux-x64-musl'],
    ['tool_1.0.0_linux_amd64.tar.gz', 'linux-x64'],
    ['tool-x86_64-pc-windows-msvc.zip', 'win32-x64'],
    ['tool-aarch64-windows.zip', 'win32-arm64'],
    ['tool-darwin.tar.gz', undefined],
    ['tool-arm64.tar.gz', undefined],
    ['checksums.txt', undefined],
  ]

  for (const [asset, expected] of cases) {
    assert.equal(mapAssetToPlatform(asset), expected, asset)
  }
})
