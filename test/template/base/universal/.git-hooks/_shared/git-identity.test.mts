import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  isAllowedAuthor,
  isDeniedIdentity,
  parseGitIdentLine,
  readIdentityPolicy,
} from '../../../../../../template/base/universal/.git-hooks/_shared/git-identity.mts'

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-identity-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value), 'utf8')
}

test('parseGitIdentLine parses standard, partial, and empty ident lines', () => {
  assert.deepEqual(
    parseGitIdentLine('Ada Lovelace <ada@example.org> 1700000000 +0000'),
    { name: 'Ada Lovelace', email: 'ada@example.org' },
  )
  assert.deepEqual(parseGitIdentLine('  <ada@example.org> 1700000000 +0000'), {
    name: undefined,
    email: 'ada@example.org',
  })
  assert.deepEqual(parseGitIdentLine('Ada Lovelace <   > 1700000000 +0000'), {
    name: 'Ada Lovelace',
    email: undefined,
  })
  assert.deepEqual(parseGitIdentLine('not an ident line'), {
    name: undefined,
    email: undefined,
  })
})

test('readIdentityPolicy returns empty defaults when configs are missing or invalid', t => {
  const repoRoot = makeTempRepo(t)
  assert.deepEqual(readIdentityPolicy(repoRoot), {
    denyEmails: [],
    denyNames: [],
    canonical: {},
    aliases: [],
  })

  mkdirSync(path.join(repoRoot, '.config', 'repo'), { recursive: true })
  writeFileSync(path.join(repoRoot, '.config', 'git-authors.json'), '{bad json')
  writeFileSync(path.join(repoRoot, '.config', 'repo', 'vowen.json'), '{bad')
  assert.deepEqual(readIdentityPolicy(repoRoot), {
    denyEmails: [],
    denyNames: [],
    canonical: {},
    aliases: [],
  })

  writeJson(path.join(repoRoot, '.config', 'repo', 'vowen.json'), {
    unrelated: true,
  })
  assert.deepEqual(readIdentityPolicy(repoRoot), {
    denyEmails: [],
    denyNames: [],
    canonical: {},
    aliases: [],
  })
})

test('readIdentityPolicy merges denylists and selects allowlist with repo override', t => {
  const repoRoot = makeTempRepo(t)
  writeJson(path.join(repoRoot, '.config', 'git-authors.json'), {
    denylist: {
      emails: ['Test@Example.com', '*@Example.Invalid'],
      names: ['TestUser'],
    },
    canonical: { name: 'Vowen Default', email: 'default@vowen.org' },
    aliases: [{ name: 'Alias', email: 'alias@vowen.org' }],
  })
  writeJson(path.join(repoRoot, '.config', 'repo', 'vowen.json'), {
    gitAuthors: {
      denylist: { emails: ['RepoDeny@Example.org'] },
    },
  })

  const policyWithVowenAllow = readIdentityPolicy(repoRoot)
  assert.deepEqual(policyWithVowenAllow.denyEmails, [
    'test@example.com',
    '*@example.invalid',
    'repodeny@example.org',
  ])
  assert.deepEqual(policyWithVowenAllow.denyNames, ['testuser'])
  assert.deepEqual(policyWithVowenAllow.canonical, {
    name: 'Vowen Default',
    email: 'default@vowen.org',
  })
  assert.deepEqual(policyWithVowenAllow.aliases, [
    { name: 'Alias', email: 'alias@vowen.org' },
  ])

  writeJson(path.join(repoRoot, '.config', 'repo', 'vowen.json'), {
    gitAuthors: {
      denylist: { names: ['RepoBot'] },
      canonical: { name: 'Repo Owner', email: 'owner@repo.org' },
      aliases: 'not-an-array',
    },
  })
  const policyWithRepoCanonical = readIdentityPolicy(repoRoot)
  assert.deepEqual(policyWithRepoCanonical.denyNames, ['testuser', 'repobot'])
  assert.deepEqual(policyWithRepoCanonical.canonical, {
    name: 'Repo Owner',
    email: 'owner@repo.org',
  })
  assert.deepEqual(policyWithRepoCanonical.aliases, [])

  writeJson(path.join(repoRoot, '.config', 'repo', 'vowen.json'), {
    gitAuthors: {
      aliases: [{ name: 'Repo Alias', email: 'repo-alias@repo.org' }],
    },
  })
  const policyWithRepoAliases = readIdentityPolicy(repoRoot)
  assert.deepEqual(policyWithRepoAliases.canonical, {})
  assert.deepEqual(policyWithRepoAliases.aliases, [
    { name: 'Repo Alias', email: 'repo-alias@repo.org' },
  ])
})

test('isDeniedIdentity matches exact emails, domain wildcards, and names case-insensitively', () => {
  const policy = {
    denyEmails: ['blocked@example.org', '*@example.invalid'],
    denyNames: ['placeholder'],
    canonical: {},
    aliases: [],
  }

  assert.equal(
    isDeniedIdentity({ name: 'Ok', email: 'BLOCKED@example.org' }, policy),
    true,
  )
  assert.equal(
    isDeniedIdentity({ name: 'Ok', email: 'user@EXAMPLE.INVALID' }, policy),
    true,
  )
  assert.equal(
    isDeniedIdentity({ name: 'Ok', email: 'user@other.org' }, policy),
    false,
  )
  assert.equal(
    isDeniedIdentity({ name: 'PlaceHolder', email: 'ok@other.org' }, policy),
    true,
  )
  assert.equal(isDeniedIdentity({}, policy), false)
})

test('isAllowedAuthor enforces allowlist when configured and allows otherwise', () => {
  const openPolicy = {
    denyEmails: [],
    denyNames: [],
    canonical: {},
    aliases: [],
  }
  assert.equal(
    isAllowedAuthor({ name: 'Anyone', email: 'any@example.org' }, openPolicy),
    true,
  )

  const strictPolicy = {
    denyEmails: [],
    denyNames: [],
    canonical: { name: 'Canonical', email: 'Canon@Example.org' },
    aliases: [{ name: 'NoEmail' }, { name: 'Alt', email: 'Alt@Example.org' }],
  }
  assert.equal(isAllowedAuthor({ name: 'NoEmail' }, strictPolicy), true)
  assert.equal(
    isAllowedAuthor({ email: 'canon@example.org' }, strictPolicy),
    true,
  )
  assert.equal(
    isAllowedAuthor({ email: 'ALT@example.org' }, strictPolicy),
    true,
  )
  assert.equal(
    isAllowedAuthor({ email: 'stranger@example.org' }, strictPolicy),
    false,
  )

  const aliasOnlyPolicy = {
    denyEmails: [],
    denyNames: [],
    canonical: {},
    aliases: [{ email: 'only-alias@example.org' }],
  }
  assert.equal(
    isAllowedAuthor({ email: 'only-alias@example.org' }, aliasOnlyPolicy),
    true,
  )
  assert.equal(
    isAllowedAuthor({ email: 'other@example.org' }, aliasOnlyPolicy),
    false,
  )
})
