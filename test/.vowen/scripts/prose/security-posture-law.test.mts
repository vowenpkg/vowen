import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { describe } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ALWAYS_EXPECTED_LANGUAGES,
  CANONICAL_DEPENDABOT_YML,
  CANONICAL_JS_IDENTIFIER,
  CODEQL_LANGUAGE_GLOBS,
  CODEQL_QUERY_SUITE,
  EXCLUDED_PATH_SEGMENT,
  expectedPosture,
  JS_TRIO,
  SECURITY_POSTURE_LAW,
  SECURITY_POSTURE_LAW_PROMPT,
  sanitizeCodeqlLanguages,
  securityPostureFindings,
} from '../../../../.vowen/scripts/prose/security-posture-law.mts'

const CANONICAL_DEPENDABOT_TEMPLATE_PATH = fileURLToPath(
  new URL(
    '../../../../template/base/universal/.github/dependabot.yml',
    import.meta.url,
  ),
)

describe('security-posture-law', () => {
  test('exports frozen constants and matches template dependabot.yml', () => {
    assert.ok(Object.isFrozen(JS_TRIO))
    assert.deepEqual(JS_TRIO, [
      'javascript',
      'javascript-typescript',
      'typescript',
    ])
    assert.equal(CANONICAL_JS_IDENTIFIER, 'javascript-typescript')
    assert.deepEqual(ALWAYS_EXPECTED_LANGUAGES, ['actions'])
    assert.equal(EXCLUDED_PATH_SEGMENT, 'fixtures')
    assert.ok(Object.hasOwn(CODEQL_LANGUAGE_GLOBS, 'python'))
    assert.equal(CODEQL_QUERY_SUITE, 'default')

    const templateBytes = readFileSync(
      CANONICAL_DEPENDABOT_TEMPLATE_PATH,
      'utf8',
    )
    assert.equal(CANONICAL_DEPENDABOT_YML, templateBytes)

    assert.ok(Object.isFrozen(SECURITY_POSTURE_LAW))
    assert.equal(SECURITY_POSTURE_LAW.length, 8)
    for (const entry of SECURITY_POSTURE_LAW) {
      assert.ok(Object.isFrozen(entry))
      assert.ok(SECURITY_POSTURE_LAW_PROMPT.includes(`- ${entry.rule}`))
    }
    assert.ok(
      SECURITY_POSTURE_LAW_PROMPT.startsWith(
        'Vowen GitHub security-posture law (verbatim, non-negotiable):',
      ),
    )
    assert.ok(
      SECURITY_POSTURE_LAW_PROMPT.includes(
        'javascript/javascript-typescript/typescript',
      ),
    )
  })

  test('sanitizeCodeqlLanguages collapses JS trio, filters absent languages, and preserves actions', () => {
    assert.deepEqual(
      sanitizeCodeqlLanguages({
        present: ['python', 'typescript', 'go'],
        raw: ['c-cpp', 'javascript', 'typescript', 'python', 'javascript'],
      }),
      ['actions', 'javascript-typescript', 'python'],
    )

    assert.deepEqual(
      sanitizeCodeqlLanguages({
        present: ['javascript-typescript'],
        raw: ['actions', 'javascript-typescript', 'rust'],
      }),
      ['actions', 'javascript-typescript'],
    )

    assert.deepEqual(
      sanitizeCodeqlLanguages({
        present: [],
        raw: [],
      }),
      ['actions'],
    )
  })

  test('expectedPosture derives public, private, and internal expectations', () => {
    const pub = expectedPosture({
      presentLanguages: ['typescript', 'python'],
      visibility: 'public',
    })
    assert.deepEqual(pub, {
      advisoryOnly: false,
      automatedSecurityFixes: false,
      codeScanning: true,
      codeqlLanguages: ['actions', 'javascript-typescript', 'python'],
      dependabotYml: CANONICAL_DEPENDABOT_YML,
      querySuite: 'default',
      secretScanning: true,
      visibility: 'public',
      vulnerabilityAlerts: true,
    })

    const priv = expectedPosture({
      presentLanguages: ['go'],
      visibility: 'private',
    })
    assert.equal(priv.advisoryOnly, true)
    assert.equal(priv.codeScanning, false)
    assert.equal(priv.secretScanning, false)
    assert.deepEqual(priv.codeqlLanguages, ['actions', 'go'])

    const internal = expectedPosture({
      presentLanguages: [],
      visibility: 'internal',
    })
    assert.equal(internal.advisoryOnly, true)
    assert.equal(internal.codeScanning, false)
    assert.equal(internal.secretScanning, false)
    assert.equal(internal.visibility, 'internal')
    assert.deepEqual(internal.codeqlLanguages, ['actions'])
  })

  test('securityPostureFindings yields no findings for unreadable probes or compliant repo', () => {
    const pub = expectedPosture({
      presentLanguages: ['python', 'javascript'],
      visibility: 'public',
    })
    assert.deepEqual(securityPostureFindings(pub, {}), [])

    assert.deepEqual(
      securityPostureFindings(pub, {
        automatedSecurityFixes: false,
        codeScanning: {
          languages: ['python', 'actions', 'javascript-typescript', 'python'],
          querySuite: 'default',
          state: 'configured',
        },
        dependabotYml: { kind: 'present', text: CANONICAL_DEPENDABOT_YML },
        secretScanning: { pushProtection: true, secretScanning: true },
        vulnerabilityAlerts: true,
      }),
      [],
    )
  })

  test('securityPostureFindings reports ghas-required as advisory for public and private/internal', () => {
    const pub = expectedPosture({
      presentLanguages: [],
      visibility: 'public',
    })
    const pubFindings = securityPostureFindings(pub, {
      codeScanning: { state: 'ghas-required' },
    })
    assert.equal(pubFindings.length, 1)
    assert.equal(pubFindings[0]?.rule, 'private-scanning-is-advisory')
    assert.equal(pubFindings[0]?.severity, 'advisory')
    assert.ok(pubFindings[0]?.detail.includes('PUBLIC repo'))

    const priv = expectedPosture({
      presentLanguages: [],
      visibility: 'private',
    })
    const privFindings = securityPostureFindings(priv, {
      codeScanning: { state: 'ghas-required' },
    })
    assert.equal(privFindings.length, 1)
    assert.equal(privFindings[0]?.rule, 'private-scanning-is-advisory')
    assert.equal(privFindings[0]?.severity, 'advisory')
    assert.ok(privFindings[0]?.detail.includes('private/internal repo'))
  })

  test('securityPostureFindings reports not-configured default and advanced code scanning', () => {
    const pub = expectedPosture({
      presentLanguages: [],
      visibility: 'public',
    })

    const defaultNotConfigured = securityPostureFindings(pub, {
      codeScanning: { state: 'not-configured' },
    })
    assert.deepEqual(defaultNotConfigured, [
      {
        detail:
          'code scanning default setup is `not-configured` — CodeQL is free on a public repo and scans nothing until it is configured',
        rule: 'public-code-scanning-configured',
        severity: 'finding',
      },
    ])

    const advancedWithProblems = securityPostureFindings(pub, {
      codeScanning: {
        problems: ['missing workflow', 'stale matrix'],
        setup: 'advanced',
        state: 'not-configured',
      },
    })
    assert.deepEqual(advancedWithProblems, [
      {
        detail:
          'advanced CodeQL setup is not verified: missing workflow; stale matrix',
        rule: 'public-code-scanning-configured',
        severity: 'finding',
      },
    ])

    const internal = expectedPosture({
      presentLanguages: [],
      visibility: 'internal',
    })
    const advancedNoProblems = securityPostureFindings(internal, {
      codeScanning: {
        setup: 'advanced',
        state: 'not-configured',
      },
    })
    assert.deepEqual(advancedNoProblems, [
      {
        detail: 'advanced CodeQL setup is not verified: ',
        rule: 'public-code-scanning-configured',
        severity: 'advisory',
      },
    ])
  })

  test('securityPostureFindings reports configured code scanning violations', () => {
    const pub = expectedPosture({
      presentLanguages: ['typescript', 'python'],
      visibility: 'public',
    })

    const noDetails = securityPostureFindings(pub, {
      codeScanning: { state: 'configured' },
    })
    assert.deepEqual(noDetails, [])

    const trioAndQuery = securityPostureFindings(pub, {
      codeScanning: {
        languages: ['actions', 'javascript', 'typescript', 'python'],
        querySuite: 'extended',
        state: 'configured',
      },
    })
    assert.equal(trioAndQuery.length, 3)
    assert.equal(trioAndQuery[0]?.rule, 'one-js-extractor')
    assert.equal(trioAndQuery[0]?.severity, 'finding')
    assert.ok(trioAndQuery[0]?.detail.includes('javascript, typescript'))
    assert.equal(trioAndQuery[1]?.rule, 'languages-match-presence')
    assert.equal(trioAndQuery[2]?.rule, 'public-code-scanning-configured')
    assert.equal(
      trioAndQuery[2]?.detail,
      'query suite is `extended`, not `default`',
    )

    const sameCountMismatch = securityPostureFindings(pub, {
      codeScanning: {
        languages: ['actions', 'go', 'python'],
        querySuite: 'default',
        state: 'configured',
      },
    })
    assert.equal(sameCountMismatch.length, 1)
    assert.equal(sameCountMismatch[0]?.rule, 'languages-match-presence')
  })

  test('securityPostureFindings reports secret scanning and dependabot findings', () => {
    const pub = expectedPosture({
      presentLanguages: [],
      visibility: 'public',
    })
    const priv = expectedPosture({
      presentLanguages: [],
      visibility: 'private',
    })

    const onlySecretOff = securityPostureFindings(pub, {
      secretScanning: { pushProtection: true, secretScanning: false },
    })
    assert.deepEqual(onlySecretOff, [
      {
        detail:
          'secret scanning disabled — both are free on a public repo, and push protection is what stops the credential BEFORE it is public',
        rule: 'public-secret-scanning-enabled',
        severity: 'finding',
      },
    ])

    const onlyPushOff = securityPostureFindings(pub, {
      secretScanning: { pushProtection: false, secretScanning: true },
    })
    assert.ok(onlyPushOff[0]?.detail.startsWith('push protection disabled'))

    const bothOffPrivate = securityPostureFindings(priv, {
      automatedSecurityFixes: true,
      dependabotYml: { kind: 'absent' },
      secretScanning: { pushProtection: false, secretScanning: false },
      vulnerabilityAlerts: false,
    })
    assert.equal(bothOffPrivate.length, 4)
    assert.deepEqual(
      bothOffPrivate.map(f => [f.rule, f.severity]),
      [
        ['public-secret-scanning-enabled', 'advisory'],
        ['vulnerability-alerts-enabled', 'finding'],
        ['automated-security-fixes-disabled', 'finding'],
        ['dependabot-yml-is-canonical', 'finding'],
      ],
    )
    assert.ok(
      bothOffPrivate[0]?.detail.startsWith(
        'secret scanning and push protection disabled',
      ),
    )

    const driftedDependabot = securityPostureFindings(priv, {
      dependabotYml: { kind: 'present', text: 'version: 2\n' },
    })
    assert.equal(driftedDependabot.length, 1)
    assert.equal(driftedDependabot[0]?.rule, 'dependabot-yml-is-canonical')
    assert.equal(driftedDependabot[0]?.severity, 'finding')
    assert.ok(driftedDependabot[0]?.detail.includes('differs from'))
  })
})
