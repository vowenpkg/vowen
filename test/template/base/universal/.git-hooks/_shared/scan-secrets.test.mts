import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FAKE_TOKEN_LEGACY,
  FAKE_TOKEN_MARKER,
  VOWEN_SECURITY_ENV,
  VOWEN_TOKEN_ENV_NAMES,
  filterAllowedApiKeys,
  scanAwsKeys,
  scanGitHubTokens,
  scanPersonalPaths,
  scanPrivateKeys,
  scanVowenApiKeys,
} from '../../../../../../template/base/universal/.git-hooks/_shared/scan-secrets.mts'

test('exported allowlist constants expose expected markers and env names', () => {
  assert.equal(FAKE_TOKEN_MARKER, 'socket-test-fake-token')
  assert.equal(FAKE_TOKEN_LEGACY, 'vowen-lib-test-fake-token')
  assert.equal(VOWEN_SECURITY_ENV, 'SOCKET_API_TOKEN=')
  assert.deepEqual(VOWEN_TOKEN_ENV_NAMES, [
    'SOCKET_API_TOKEN=',
    'SOCKET_API_KEY=',
    'VOWEN_SECURITY_API_TOKEN=',
    'VOWEN_SECURITY_API_KEY=',
  ])
})

test('filterAllowedApiKeys drops allowlisted lines and keeps unallowed lines', () => {
  const realKey = ['sktsec', 'r9k2m7p4n8w3v6z1'].join('_')
  const lines = [
    `const pub = "sktsec_${'t_--'}abc123"`,
    `const fixture = "${realKey}" // ${FAKE_TOKEN_MARKER}`,
    `const legacy = "${realKey}" // ${FAKE_TOKEN_LEGACY}`,
    ...VOWEN_TOKEN_ENV_NAMES.map(name => `${name}${realKey}`),
    `const waived = "${realKey}" // oxlint-disable-line vowen/vowen-api-token-env`,
    `# see .env.example ${realKey}`,
    `# see .example ${realKey}`,
    `const leaked = "${realKey}"`,
  ]

  assert.deepEqual(filterAllowedApiKeys(lines), [
    `# see .example ${realKey}`,
    `const leaked = "${realKey}"`,
  ])
})

test('scanPersonalPaths flags real personal paths with NFKC normalization and skips placeholders/docs', () => {
  const macPath = ['', 'Users', 'alice', 'project'].join('/')
  const linuxPath = ['', 'home', 'bob', 'repo'].join('/')
  const winPath = ['C:', 'Users', 'carol', 'docs', ''].join('\\')
  const fullWidthSlash = '\uFF0FUsers\uFF0Falice\uFF0Fcode'
  const placeholderMac = ['', 'Users', '<user>', 'project'].join('/')
  const placeholderVar = ['', 'home', '${USER}', 'project'].join('/')
  const ciHome = ['', 'home', 'runner', 'work'].join('/')

  const text = [
    `const a = "${macPath}"`,
    `const b = "${linuxPath}"`,
    `const c = "${winPath}"`,
    `const d = "${fullWidthSlash}"`,
    `const ok1 = "${placeholderMac}"`,
    `const ok2 = "${placeholderVar}"`,
    `const ok3 = "${ciHome}"`,
    `const mixed = "${placeholderMac} ${macPath}"`,
    `// ${macPath}`,
    `/** @example ${macPath} */`,
    `Use \`${macPath}\` here`,
    `const waived = "${macPath}" // oxlint-disable-line vowen/personal-path-placeholders`,
  ].join('\n')

  const hits = scanPersonalPaths(text)
  assert.deepEqual(
    hits.map(h => h.lineNumber),
    [1, 2, 3, 4, 8],
  )
  assert.equal(
    hits[0]?.suggested,
    `const a = "${['', 'Users', '<user>', 'project'].join('/')}"`,
  )
  assert.equal(
    hits[1]?.suggested,
    `const b = "${['', 'home', '<user>', 'repo'].join('/')}"`,
  )
})

test('scanVowenApiKeys flags non-allowlisted, non-placeholder keys', () => {
  const realKey = ['sktsec', 'r9k2m7p4n8w3v6z1'].join('_')
  const text = [
    `const a = "${realKey}"`,
    `const pub = "sktsec_${'t_--'}abc123"`,
    `const fake = "${realKey}" // ${FAKE_TOKEN_MARKER}`,
    `const placeholder = "sktsec_example_99"`,
    `const ascending = "sktsec_0123456789"`,
    `SOCKET_API_TOKEN=${realKey}`,
  ].join('\n')

  assert.deepEqual(scanVowenApiKeys(text), [
    { lineNumber: 1, line: `const a = "${realKey}"` },
  ])
})

test('scanAwsKeys flags real AKIA keys and env names while skipping placeholders', () => {
  const realAkia = ['AKIA', 'Z9X8Y7W6V5U4T3S2'].join('')
  const fakeAkia = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
  const text = [
    `const id = "${realAkia}"`,
    `const env1 = process.env.AWS_ACCESS_KEY_ID`,
    `const env2 = process.env.aws_secret_access_key`,
    `const doc = "${fakeAkia}"`,
    `const asc = "AKIA1234567890ABCDEF"`,
  ].join('\n')

  assert.deepEqual(scanAwsKeys(text), [
    { lineNumber: 1, line: `const id = "${realAkia}"` },
    { lineNumber: 2, line: 'const env1 = process.env.AWS_ACCESS_KEY_ID' },
    { lineNumber: 3, line: 'const env2 = process.env.aws_secret_access_key' },
  ])
})

test('scanGitHubTokens flags classic, JWT, and fine-grained tokens while skipping placeholders', () => {
  const body = 'q9W2e8R4t7Y1u5I3o6P0a2S8d4F7g1H5j3K6l9'
  const patBody = 'q9W2e8R4t7Y1u5I3o6P0a2S8'
  const jwtBody = `${body}.${body}_z9x8`
  const fakeGhp = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')

  const text = [
    `const t1 = "ghp_${body}"`,
    `const t2 = "gho_${body}"`,
    `const t3 = "ghr_${body}"`,
    `const t4 = "ghs_${jwtBody}"`,
    `const t5 = "ghu_${body}"`,
    `const t6 = "github_pat_${patBody}"`,
    `const doc = "${fakeGhp}"`,
  ].join('\n')

  assert.deepEqual(
    scanGitHubTokens(text).map(h => h.lineNumber),
    [1, 2, 3, 4, 5, 6],
  )
})

test('scanPrivateKeys flags PEM private key headers', () => {
  const text = [
    '-----BEGIN PRIVATE KEY-----',
    '-----BEGIN RSA PRIVATE KEY-----',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    '-----BEGIN ENCRYPTED PRIVATE KEY-----',
    '-----BEGIN PGP PRIVATE KEY BLOCK-----',
    '-----BEGIN PUBLIC KEY-----',
  ].join('\n')

  assert.deepEqual(
    scanPrivateKeys(text).map(h => h.lineNumber),
    [1, 2, 3, 4, 5],
  )
})
