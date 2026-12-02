import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseGitmodules,
  readGitmodulesBlockFields,
  readGitmodulesHeaderAnnotations,
} from '../../../../.vowen/scripts/git/modules.mts'

const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

test('readGitmodulesHeaderAnnotations scans upward until non-comment or both annotations found', () => {
  const lines = [
    '# should not reach across blank line',
    '',
    '  # full-checkout: earlier reason ignored',
    '  # full-checkout: requires full tree  ',
    `# libfoo-v1.2.3 (2026-08-05) sha256:${SHA_A}`,
    '[submodule "deps/libfoo"]',
  ]
  assert.deepEqual(readGitmodulesHeaderAnnotations(lines, 5), {
    fullCheckoutReason: 'requires full tree',
    headerDate: '2026-08-05',
    headerPrefix: '# libfoo-v1.2.3',
    headerSha: SHA_A,
  })
})

test('readGitmodulesHeaderAnnotations handles index 0, undated hash, duplicate sha lines, and non-matching header prefix', () => {
  assert.deepEqual(
    readGitmodulesHeaderAnnotations(['[submodule "first"]'], 0),
    {
      fullCheckoutReason: undefined,
      headerDate: undefined,
      headerPrefix: undefined,
      headerSha: undefined,
    },
  )

  const undated = [
    `# libbar-v2.0.0 sha256:${SHA_B}`,
    '[submodule "deps/libbar"]',
  ]
  assert.deepEqual(readGitmodulesHeaderAnnotations(undated, 1), {
    fullCheckoutReason: undefined,
    headerDate: undefined,
    headerPrefix: '# libbar-v2.0.0',
    headerSha: SHA_B,
  })

  const extraAndDup = [
    `# older-v0.1.0 (2025-01-01) sha256:${SHA_A}`,
    `# libbaz-v1.0.0 sha256:${SHA_B} trailing-text`,
    '[submodule "deps/libbaz"]',
  ]
  assert.deepEqual(readGitmodulesHeaderAnnotations(extraAndDup, 2), {
    fullCheckoutReason: undefined,
    headerDate: undefined,
    headerPrefix: undefined,
    headerSha: SHA_B,
  })
})

test('readGitmodulesBlockFields extracts all known fields, ignores unknown/non-kv lines, and stops at next section', () => {
  const lines = [
    '[submodule "deps/one"]',
    '\t# comment inside block',
    '\tpath = deps/one',
    '\turl = https://example.com/one.git',
    '\tbranch = main',
    '\tref = 0123456789abcdef0123456789abcdef01234567',
    '\tshallow = true',
    '\tsparse-checkout = src/ include/',
    '\tsparse-mode = no-cone',
    '\tverify = pnpm test',
    '\tignore = dirty',
    '[submodule "deps/two"]',
    '\tpath = deps/two',
  ]
  assert.deepEqual(readGitmodulesBlockFields(lines, 0), {
    branch: 'main',
    entryPath: 'deps/one',
    ref: '0123456789abcdef0123456789abcdef01234567',
    shallow: true,
    sparse: 'src/ include/',
    sparseMode: 'no-cone',
    url: 'https://example.com/one.git',
    verify: 'pnpm test',
  })
})

test('readGitmodulesBlockFields treats empty optional values as undefined and shallow!=true as false', () => {
  const lines = [
    '[submodule "deps/empty"]',
    '\tbranch =',
    '\tref =   ',
    '\tshallow = false',
    '\tsparse-checkout =',
    '\tsparse-mode =',
    '\tverify =',
  ]
  assert.deepEqual(readGitmodulesBlockFields(lines, 0), {
    branch: undefined,
    entryPath: undefined,
    ref: undefined,
    shallow: false,
    sparse: undefined,
    sparseMode: undefined,
    url: undefined,
    verify: undefined,
  })
})

test('parseGitmodules parses multiple entries with CRLF and sets hasSparse', () => {
  const text = [
    '# full-checkout: build reads root Makefile',
    `# alpha-v1.0.0 (2026-01-15) sha256:${SHA_A}`,
    '[submodule "deps/alpha"]',
    '\tpath = deps/alpha',
    '\turl = https://example.com/alpha.git',
    '\tshallow = true',
    '',
    '# beta-v2.1.0',
    '[submodule "deps/beta"]',
    '\tpath = deps/beta',
    '\tsparse-checkout = lib/',
    '\tverify = none',
  ].join('\r\n')

  assert.deepEqual(parseGitmodules(text), [
    {
      name: 'deps/alpha',
      line: 3,
      path: 'deps/alpha',
      url: 'https://example.com/alpha.git',
      branch: undefined,
      ref: undefined,
      shallow: true,
      sparse: undefined,
      sparseMode: undefined,
      hasSparse: false,
      verify: undefined,
      fullCheckoutReason: 'build reads root Makefile',
      headerDate: '2026-01-15',
      headerPrefix: '# alpha-v1.0.0',
      headerSha: SHA_A,
    },
    {
      name: 'deps/beta',
      line: 9,
      path: 'deps/beta',
      url: undefined,
      branch: undefined,
      ref: undefined,
      shallow: false,
      sparse: 'lib/',
      sparseMode: undefined,
      hasSparse: true,
      verify: 'none',
      fullCheckoutReason: undefined,
      headerDate: undefined,
      headerPrefix: undefined,
      headerSha: undefined,
    },
  ])
  assert.deepEqual(parseGitmodules(''), [])
})
