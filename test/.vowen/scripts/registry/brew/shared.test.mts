import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assetUrl,
  compareSemver,
  compareSemverSafe,
  evaluateTapImmutability,
  extractFormulaVersion,
  formulaClassName,
  formulaTapTag,
  maxSemverVersion,
  parseAssetChecksums,
  platformAssetName,
  renderFormula,
  verifyPublishedRelease,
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
  assert.throws(
    () =>
      parseAssetChecksums('sfw', [`macos-arm=${SHA_A}`, `macos-arm=${SHA_B}`]),
    /duplicate --sha platform "macos-arm"/,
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

test('formulaTapTag, extractFormulaVersion, and compareSemver handle SemVer 2.0 ordering', () => {
  assert.equal(formulaTapTag('vowen-cli', 'v1.2.3'), 'vowen-cli-v1.2.3')
  assert.equal(
    extractFormulaVersion('class Foo < Formula\n  version "1.2.3"\nend\n'),
    '1.2.3',
  )
  assert.equal(extractFormulaVersion('class Foo < Formula\nend\n'), undefined)

  assert.equal(compareSemver('1.2.3', '1.2.3'), 0)
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1)
  assert.equal(compareSemver('1.2.0', '1.3.0'), -1)
  assert.equal(compareSemver('1.2.3', '1.2.3-rc.1'), 1)
  assert.equal(compareSemver('1.2.3-rc.1', '1.2.3'), -1)
  assert.equal(compareSemver('1.2.3-rc.2', '1.2.3-rc.10'), -1)
  assert.equal(compareSemver('1.2.3-rc.10', '1.2.3-rc.2'), 1)
  assert.equal(compareSemver('1.2.3-alpha.1', '1.2.3-alpha.beta'), -1)
  assert.equal(compareSemver('1.2.3-alpha.beta', '1.2.3-alpha.1'), 1)
  assert.equal(compareSemver('1.2.3-alpha', '1.2.3-alpha.1'), -1)
  assert.equal(compareSemver('1.2.3-alpha.1', '1.2.3-alpha'), 1)
  assert.equal(compareSemver('1.2.3-alpha', '1.2.3-beta'), -1)
  assert.equal(compareSemver('1.2.3-beta', '1.2.3-alpha'), 1)
  assert.equal(compareSemver('1.2.3-rc.1', '1.2.3-rc.1'), 0)
  assert.equal(compareSemver('1.2.3-01', '1.2.3-1'), 0)
  assert.equal(compareSemver('1.2.3-1', '1.2.3-01'), 0)
  assert.equal(
    compareSemver('1.2.3-20261214123456789012', '1.2.3-20261214123456789011'),
    1,
  )
  assert.equal(compareSemverSafe('1.2.3', 'bad'), undefined)
  assert.equal(compareSemverSafe('1.2.3', '1.2.4'), -1)
  assert.equal(maxSemverVersion(undefined, 'bad'), undefined)
  assert.equal(maxSemverVersion(undefined, '1.2.3'), '1.2.3')
  assert.equal(maxSemverVersion('1.2.3', '1.2.2'), '1.2.3')
  assert.equal(maxSemverVersion('1.2.3', '1.3.0'), '1.3.0')
  assert.throws(() => compareSemver('invalid', '1.0.0'), /invalid semver/)
  assert.throws(() => compareSemver('1.0.0', 'invalid'), /invalid semver/)
})

test('evaluateTapImmutability enforces burn-forward, monotonicity, and idempotency', () => {
  const mk = (tag: string, sha = SHA_A) =>
    renderFormula({
      name: 'sfw',
      desc: 'Firewall',
      homepage: 'https://example.com',
      license: 'MIT',
      version: tag.replace(/^v/, ''),
      releaseRepo: 'example-org/sfw',
      tag,
      assets: parseAssetChecksums('sfw', [`macos-arm=${sha}`]),
    })
  const v1 = mk('v1.0.0', SHA_A)
  const v2a = mk('v2.0.0', SHA_A)
  const v2b = mk('v2.0.0', SHA_B)
  const v3 = mk('v3.0.0', SHA_A)

  assert.deepEqual(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: v1,
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }),
    { action: 'publish' },
  )

  assert.deepEqual(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: v2a,
      historicalFormulasForVersion: [],
      existingTapTagCommit: '1234567890ab',
      existingTapTagFormula: v2a,
    }),
    { action: 'noop', needsTag: false },
  )

  assert.deepEqual(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: v2a,
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }),
    { action: 'noop', needsTag: true },
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2b,
      currentFormula: v2a,
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'burned',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: v3,
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'downgrade',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: v3,
      historicalFormulasForVersion: [],
      existingTapTagCommit: '1234567890ab',
      existingTapTagFormula: v2a,
    }).code,
    'downgrade',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: v1,
      historicalFormulasForVersion: [],
      existingTapTagCommit: '1234567890ab',
      existingTapTagFormula: v2a,
    }).code,
    'burned',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2b,
      currentFormula: v1,
      historicalFormulasForVersion: [],
      existingTapTagCommit: '1234567890ab',
      existingTapTagFormula: v2a,
    }).code,
    'burned',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2b,
      currentFormula: v1,
      historicalFormulasForVersion: [{ commit: 'abcdef123456', content: v2a }],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'burned',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: v1,
      historicalFormulasForVersion: [{ commit: 'abcdef123456', content: v2a }],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'burned',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: 'class Sfw < Formula\nend\n',
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'invalid',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'vbad',
      version: 'bad',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: undefined,
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'invalid',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v2.0.0',
      version: '2.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v2a,
      currentFormula: 'class Sfw < Formula\n  version "not-semver"\nend\n',
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'invalid',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v1.5.0',
      version: '1.5.0',
      tap: 'example-org/homebrew-tap',
      newFormula: mk('v1.5.0', SHA_A),
      currentFormula: v1,
      historicalFormulasForVersion: [],
      highestPublishedVersion: '2.0.0',
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    }).code,
    'downgrade',
  )

  assert.equal(
    evaluateTapImmutability({
      name: 'sfw',
      tag: 'v1.0.0',
      version: '1.0.0',
      tap: 'example-org/homebrew-tap',
      newFormula: v1,
      currentFormula: v1,
      historicalFormulasForVersion: [],
      highestPublishedVersion: '2.0.0',
      existingTapTagCommit: '1234567890ab',
      existingTapTagFormula: v1,
    }).code,
    'downgrade',
  )
})

test('verifyPublishedRelease enforces published non-draft status and asset digests', () => {
  const assets = parseAssetChecksums('sfw', [`macos-arm=${SHA_A}`])
  verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, {
    tagName: 'v1.0.0',
    isDraft: false,
    isImmutable: true,
    assets: [{ name: 'sfw-macos-arm64', digest: `sha256:${SHA_A}` }],
  })
  assert.throws(
    () =>
      verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, undefined),
    /does not exist/,
  )
  assert.throws(
    () =>
      verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, {
        tagName: 'v1.0.0',
        isDraft: true,
      }),
    /still a DRAFT/,
  )
  assert.throws(
    () =>
      verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, {
        tagName: 'v1.0.0',
        isDraft: false,
        isImmutable: false,
        assets: [{ name: 'sfw-macos-arm64', digest: `sha256:${SHA_A}` }],
      }),
    /NOT immutable/,
  )
  assert.throws(
    () =>
      verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, {
        tagName: 'v1.0.0',
        isDraft: false,
        isImmutable: true,
      }),
    /returned no asset metadata/,
  )
  assert.throws(
    () =>
      verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, {
        tagName: 'v1.0.0',
        isDraft: false,
        assets: [],
      }),
    /missing from published GitHub Release/,
  )
  assert.throws(
    () =>
      verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, {
        tagName: 'v1.0.0',
        isDraft: false,
        assets: [{ name: 'sfw-macos-arm64', digest: 'md5:bad' }],
      }),
    /unparseable digest/,
  )
  assert.throws(
    () =>
      verifyPublishedRelease('example-org/sfw', 'v1.0.0', assets, {
        tagName: 'v1.0.0',
        isDraft: false,
        assets: [{ name: 'sfw-macos-arm64', digest: `sha256:${SHA_B}` }],
      }),
    /SHA-256 mismatch/,
  )
})
