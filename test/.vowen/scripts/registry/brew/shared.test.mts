import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assetUrl,
  formulaClassName,
  parseAssetChecksums,
  platformAssetName,
  renderFormula,
} from '../../../../../.vowen/scripts/registry/brew/shared.mts'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)
const SHA_C = 'c'.repeat(64)
const SHA_D = 'd'.repeat(64)

test('formulaClassName converts hyphen and underscore names to PascalCase', () => {
  assert.equal(formulaClassName('sfw'), 'Sfw')
  assert.equal(formulaClassName('vowen-cli'), 'VowenCli')
  assert.equal(formulaClassName('my_tool-name'), 'MyToolName')
  assert.equal(formulaClassName('--lead__trail-'), 'LeadTrail')
})

test('assetUrl and platformAssetName build expected release strings', () => {
  assert.equal(
    assetUrl('example-org/vowen', 'v1.2.3', 'vowen-macos-arm64'),
    'https://github.com/example-org/vowen/releases/download/v1.2.3/vowen-macos-arm64',
  )
  assert.equal(platformAssetName('sfw', 'macos', 'arm'), 'sfw-macos-arm64')
  assert.equal(platformAssetName('sfw', 'linux', 'intel'), 'sfw-linux-x86_64')
})

test('parseAssetChecksums parses valid pairs and rejects malformed entries', () => {
  assert.deepEqual(parseAssetChecksums('sfw', []), [])

  assert.deepEqual(
    parseAssetChecksums('sfw', [
      `macos-arm=${SHA_A}`,
      `macos-intel=${SHA_B}`,
      `linux-arm=${SHA_C}`,
      `linux-intel=${SHA_D}`,
    ]),
    [
      {
        os: 'macos',
        arch: 'arm',
        assetName: 'sfw-macos-arm64',
        sha256: SHA_A,
      },
      {
        os: 'macos',
        arch: 'intel',
        assetName: 'sfw-macos-x86_64',
        sha256: SHA_B,
      },
      {
        os: 'linux',
        arch: 'arm',
        assetName: 'sfw-linux-arm64',
        sha256: SHA_C,
      },
      {
        os: 'linux',
        arch: 'intel',
        assetName: 'sfw-linux-x86_64',
        sha256: SHA_D,
      },
    ],
  )

  assert.throws(
    () => parseAssetChecksums('sfw', ['macos-arm']),
    /malformed --sha entry/,
  )
  assert.throws(
    () => parseAssetChecksums('sfw', [`macos-arm=${'A'.repeat(64)}`]),
    /malformed sha256 in --sha macos-arm/,
  )
  assert.throws(
    () => parseAssetChecksums('sfw', ['macos-arm=short']),
    /malformed sha256 in --sha macos-arm/,
  )
  assert.throws(
    () => parseAssetChecksums('sfw', [`windows-arm=${SHA_A}`]),
    /unknown --sha platform "windows-arm"/,
  )
  assert.throws(
    () => parseAssetChecksums('sfw', [`macos-amd64=${SHA_A}`]),
    /unknown --sha platform "macos-amd64"/,
  )
  assert.throws(
    () => parseAssetChecksums('sfw', [`linux=${SHA_A}`]),
    /unknown --sha platform "linux"/,
  )
})

test('renderFormula renders full multi-platform formula with caveats and custom test', () => {
  const assets = parseAssetChecksums('vowen', [
    `linux-intel=${SHA_D}`,
    `macos-arm=${SHA_A}`,
    `linux-arm=${SHA_C}`,
    `macos-intel=${SHA_B}`,
  ])

  const rendered = renderFormula({
    name: 'vowen',
    desc: 'Security tool',
    homepage: 'https://example.com',
    license: 'MIT',
    version: '1.2.3',
    releaseRepo: 'example-org/vowen',
    tag: 'v1.2.3',
    assets,
    caveats: 'Line one\r\nLine two',
    testSnippet: 'system "#{bin}/vowen", "--version"',
  })

  assert.equal(
    rendered,
    `class Vowen < Formula
  desc "Security tool"
  homepage "https://example.com"
  version "1.2.3"
  license "MIT"

  on_macos do
    on_arm do
      url "https://github.com/example-org/vowen/releases/download/v1.2.3/vowen-macos-arm64"
      sha256 "${SHA_A}"
    end
    on_intel do
      url "https://github.com/example-org/vowen/releases/download/v1.2.3/vowen-macos-x86_64"
      sha256 "${SHA_B}"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/example-org/vowen/releases/download/v1.2.3/vowen-linux-arm64"
      sha256 "${SHA_C}"
    end
    on_intel do
      url "https://github.com/example-org/vowen/releases/download/v1.2.3/vowen-linux-x86_64"
      sha256 "${SHA_D}"
    end
  end

  def install
    bin.install Dir["vowen-*"].first => "vowen"
  end

  def caveats
    <<~EOS
      Line one
      Line two
    EOS
  end

  test do
    system "#{bin}/vowen", "--version"
  end
end
`,
  )
})

test('renderFormula omits missing OS/arch blocks and uses default test snippet when optional fields omitted', () => {
  const macArmOnly = renderFormula({
    name: 'sfw-cli',
    desc: 'Firewall CLI',
    homepage: 'https://example.com',
    license: 'Apache-2.0',
    version: '0.1.0',
    releaseRepo: 'example-org/sfw',
    tag: 'v0.1.0',
    assets: parseAssetChecksums('sfw-cli', [`macos-arm=${SHA_A}`]),
  })

  assert.match(macArmOnly, /^class SfwCli < Formula/m)
  assert.match(macArmOnly, /on_macos do/)
  assert.match(macArmOnly, /on_arm do/)
  assert.doesNotMatch(macArmOnly, /on_intel do/)
  assert.doesNotMatch(macArmOnly, /on_linux do/)
  assert.doesNotMatch(macArmOnly, /def caveats/)
  assert.match(
    macArmOnly,
    /assert_match "", shell_output\("#\{bin\}\/#\{bin\.children\.first\} --help"\)/,
  )

  const linuxIntelOnly = renderFormula({
    name: 'sfw-cli',
    desc: 'Firewall CLI',
    homepage: 'https://example.com',
    license: 'Apache-2.0',
    version: '0.1.0',
    releaseRepo: 'example-org/sfw',
    tag: 'v0.1.0',
    assets: parseAssetChecksums('sfw-cli', [`linux-intel=${SHA_B}`]),
  })

  assert.doesNotMatch(linuxIntelOnly, /on_macos do/)
  assert.doesNotMatch(linuxIntelOnly, /on_arm do/)
  assert.match(linuxIntelOnly, /on_linux do/)
  assert.match(linuxIntelOnly, /on_intel do/)
})
