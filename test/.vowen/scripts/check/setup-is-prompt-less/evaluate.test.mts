import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CACHE_TTL_THRESHOLD_SECONDS,
  evaluateCommitGpgsign,
  evaluateGpgAgentCacheTtl,
  evaluateGpgTtyExported,
  evaluateKeychainTokenAcl,
  evaluatePinentryProgram,
  KEYCHAIN_ACCOUNT,
  KEYCHAIN_SERVICE,
  pinentryProgramIn,
} from '../../../../../.vowen/scripts/check/setup-is-prompt-less/evaluate.mts'

describe('setup-is-prompt-less/evaluate', () => {
  describe('evaluateGpgAgentCacheTtl', () => {
    it('fails with creation instructions when gpg-agent.conf is missing', () => {
      const result = evaluateGpgAgentCacheTtl({
        confExists: false,
        defaultTtl: undefined,
        maxTtl: undefined,
      })
      assert.equal(result.name, 'gpg-agent cache TTL')
      assert.equal(result.ok, false)
      assert.match(result.detail, /gpg-agent\.conf missing/)
      assert.match(result.fix ?? '', /default-cache-ttl 28800/)
    })

    it('reports both missing directives when neither TTL is set', () => {
      const result = evaluateGpgAgentCacheTtl({
        confExists: true,
        defaultTtl: undefined,
        maxTtl: undefined,
      })
      assert.equal(result.ok, false)
      assert.match(result.detail, /missing default-cache-ttl \+ max-cache-ttl/)
      assert.match(result.fix ?? '', /Add the missing directives/)
    })

    it('reports only default-cache-ttl when max-cache-ttl is set', () => {
      const result = evaluateGpgAgentCacheTtl({
        confExists: true,
        defaultTtl: undefined,
        maxTtl: CACHE_TTL_THRESHOLD_SECONDS,
      })
      assert.equal(result.ok, false)
      assert.match(result.detail, /missing default-cache-ttl;/)
    })

    it('reports only max-cache-ttl when default-cache-ttl is set', () => {
      const result = evaluateGpgAgentCacheTtl({
        confExists: true,
        defaultTtl: CACHE_TTL_THRESHOLD_SECONDS,
        maxTtl: undefined,
      })
      assert.equal(result.ok, false)
      assert.match(result.detail, /missing max-cache-ttl;/)
    })

    it('fails when default-cache-ttl is below the threshold', () => {
      const result = evaluateGpgAgentCacheTtl({
        confExists: true,
        defaultTtl: 600,
        maxTtl: CACHE_TTL_THRESHOLD_SECONDS,
      })
      assert.equal(result.ok, false)
      assert.match(
        result.detail,
        /default-cache-ttl=600s, max-cache-ttl=28800s/,
      )
      assert.match(result.fix ?? '', /28800 \(8h\)/)
    })

    it('fails when max-cache-ttl is below the threshold', () => {
      const result = evaluateGpgAgentCacheTtl({
        confExists: true,
        defaultTtl: CACHE_TTL_THRESHOLD_SECONDS,
        maxTtl: 3600,
      })
      assert.equal(result.ok, false)
      assert.match(
        result.detail,
        /default-cache-ttl=28800s, max-cache-ttl=3600s/,
      )
    })

    it('passes when both TTLs meet or exceed the threshold', () => {
      const result = evaluateGpgAgentCacheTtl({
        confExists: true,
        defaultTtl: CACHE_TTL_THRESHOLD_SECONDS,
        maxTtl: 43_200,
      })
      assert.equal(result.ok, true)
      assert.equal(result.fix, undefined)
      assert.match(result.detail, /default=28800s, max=43200s/)
    })
  })

  describe('evaluateGpgTtyExported', () => {
    it('passes when GPG_TTY export is found in a shell rc file', () => {
      const result = evaluateGpgTtyExported('~/.zshenv')
      assert.equal(result.name, 'GPG_TTY exported in shell rc')
      assert.equal(result.ok, true)
      assert.equal(result.detail, "found 'export GPG_TTY=...' in ~/.zshenv.")
    })

    it('fails with fix when GPG_TTY export is missing', () => {
      const result = evaluateGpgTtyExported(undefined)
      assert.equal(result.ok, false)
      assert.match(result.detail, /No `export GPG_TTY=\$\(tty\)` found/)
      assert.match(result.fix ?? '', /export GPG_TTY=\$\(tty\)/)
    })
  })

  describe('pinentryProgramIn', () => {
    it('returns undefined when content is undefined or lacks the directive', () => {
      assert.equal(pinentryProgramIn(undefined), undefined)
      assert.equal(pinentryProgramIn(''), undefined)
      assert.equal(
        pinentryProgramIn('# pinentry-program /opt/homebrew/bin/pinentry-mac'),
        undefined,
      )
    })

    it('extracts the pinentry-program path and strips trailing comments', () => {
      const conf = [
        'default-cache-ttl 28800',
        '  pinentry-program /opt/homebrew/bin/pinentry-mac # Keychain',
      ].join('\n')
      assert.equal(pinentryProgramIn(conf), '/opt/homebrew/bin/pinentry-mac')
    })
  })

  describe('evaluatePinentryProgram', () => {
    it('skips cleanly on non-macOS hosts', () => {
      const result = evaluatePinentryProgram({
        isMacOs: false,
        program: undefined,
        programExists: false,
      })
      assert.equal(result.name, 'pinentry-program')
      assert.equal(result.ok, true)
      assert.equal(result.detail, 'skipped (non-macOS).')
    })

    it('fails on macOS when pinentry-program is unset', () => {
      const result = evaluatePinentryProgram({
        isMacOs: true,
        program: undefined,
        programExists: false,
      })
      assert.equal(result.ok, false)
      assert.match(result.detail, /No `pinentry-program` set/)
      assert.match(result.fix ?? '', /brew install pinentry-mac/)
    })

    it('fails on macOS when pinentry-program is not pinentry-mac', () => {
      const result = evaluatePinentryProgram({
        isMacOs: true,
        program: '/usr/local/bin/pinentry-curses',
        programExists: true,
      })
      assert.equal(result.ok, false)
      assert.match(result.detail, /not pinentry-mac/)
      assert.match(result.fix ?? '', /sed -i ""/)
    })

    it('fails on macOS when pinentry-mac binary does not exist on disk', () => {
      const result = evaluatePinentryProgram({
        isMacOs: true,
        program: '/opt/homebrew/bin/pinentry-mac',
        programExists: false,
      })
      assert.equal(result.ok, false)
      assert.match(result.detail, /that file doesn't exist/)
      assert.match(result.fix ?? '', /restores the binary/)
    })

    it('passes on macOS when pinentry-mac exists on disk', () => {
      const result = evaluatePinentryProgram({
        isMacOs: true,
        program: '/opt/homebrew/bin/pinentry-mac',
        programExists: true,
      })
      assert.equal(result.ok, true)
      assert.equal(
        result.detail,
        '/opt/homebrew/bin/pinentry-mac (pinentry-mac, Keychain-integrated).',
      )
    })
  })

  describe('evaluateCommitGpgsign', () => {
    it('passes when commit.gpgsign is unset or whitespace', () => {
      const unset = evaluateCommitGpgsign({
        gpgFindsKey: false,
        gpgsignValue: undefined,
        signingKey: undefined,
      })
      assert.equal(unset.name, 'commit.gpgsign')
      assert.equal(unset.ok, true)
      assert.match(unset.detail, /unset/)

      const blank = evaluateCommitGpgsign({
        gpgFindsKey: false,
        gpgsignValue: '   ',
        signingKey: undefined,
      })
      assert.equal(blank.ok, true)
      assert.match(blank.detail, /unset/)
    })

    it('passes when commit.gpgsign is set to false', () => {
      const result = evaluateCommitGpgsign({
        gpgFindsKey: false,
        gpgsignValue: ' false ',
        signingKey: undefined,
      })
      assert.equal(result.ok, true)
      assert.equal(
        result.detail,
        'false (signing disabled; nothing to optimize).',
      )
    })

    it('fails when commit.gpgsign=true and user.signingkey is unset or blank', () => {
      const unset = evaluateCommitGpgsign({
        gpgFindsKey: false,
        gpgsignValue: 'true',
        signingKey: undefined,
      })
      assert.equal(unset.ok, false)
      assert.match(unset.detail, /user\.signingkey is unset/)
      assert.match(unset.fix ?? '', /git config --global user\.signingkey/)

      const blank = evaluateCommitGpgsign({
        gpgFindsKey: false,
        gpgsignValue: 'true',
        signingKey: '  ',
      })
      assert.equal(blank.ok, false)
      assert.match(blank.detail, /user\.signingkey is unset/)
    })

    it('fails when gpg cannot find the configured signing key', () => {
      const result = evaluateCommitGpgsign({
        gpgFindsKey: false,
        gpgsignValue: 'true',
        signingKey: 'DEAD1234',
      })
      assert.equal(result.ok, false)
      assert.match(result.detail, /signing key DEAD1234 is configured/)
      assert.match(result.fix ?? '', /confirm or pick another key/)
    })

    it('passes when commit.gpgsign=true and gpg finds the signing key', () => {
      const result = evaluateCommitGpgsign({
        gpgFindsKey: true,
        gpgsignValue: ' true ',
        signingKey: ' ABCD5678 ',
      })
      assert.equal(result.ok, true)
      assert.equal(result.detail, 'enabled, key ABCD5678 found.')
    })
  })

  describe('evaluateKeychainTokenAcl', () => {
    it('skips cleanly on non-macOS hosts', () => {
      const result = evaluateKeychainTokenAcl({
        entryFound: false,
        isMacOs: false,
      })
      assert.equal(result.name, 'macOS Keychain token ACL')
      assert.equal(result.ok, true)
      assert.equal(result.detail, 'skipped (non-macOS).')
    })

    it('fails on macOS when the Keychain entry is missing', () => {
      const result = evaluateKeychainTokenAcl({
        entryFound: false,
        isMacOs: true,
      })
      assert.equal(result.ok, false)
      assert.match(
        result.detail,
        new RegExp(`${KEYCHAIN_SERVICE}/${KEYCHAIN_ACCOUNT} entry`),
      )
      assert.match(result.fix ?? '', /setup\/security\/tools\.mts/)
    })

    it('passes on macOS when the Keychain entry is present', () => {
      const result = evaluateKeychainTokenAcl({
        entryFound: true,
        isMacOs: true,
      })
      assert.equal(result.ok, true)
      assert.match(
        result.detail,
        new RegExp(`${KEYCHAIN_SERVICE}/${KEYCHAIN_ACCOUNT} entry present`),
      )
    })
  })
})
