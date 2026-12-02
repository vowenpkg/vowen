import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_RULESET_SELECTOR,
  MANAGED_RULESET_IDENTITIES,
  findRulesetIdentityByFlag,
  resolveManagedRulesetIdentity,
} from '../../../../.vowen/scripts/github/managed-ruleset-identity.mts'

test('MANAGED_RULESET_IDENTITIES exposes branch and tag identities with canonical defaults', () => {
  assert.equal(DEFAULT_RULESET_SELECTOR, 'branch')
  assert.equal(MANAGED_RULESET_IDENTITIES.length, 2)

  const branch = resolveManagedRulesetIdentity('branch')
  assert.equal(branch.selector, 'branch')
  assert.equal(branch.flag, '--branch')
  assert.equal(branch.name, 'vowen-main-protection')
  assert.equal(branch.target, 'branch')
  assert.equal(branch.protectedRefs, 'the default branch')
  assert.ok(branch.refInclude.includes('~DEFAULT_BRANCH'))
  assert.match(branch.ownerScript, /main-branch-rules-are-enforced\.mts --fix/)
  assert.equal(
    branch.findRulesetId(
      JSON.stringify([
        { id: 101, name: 'vowen-main-protection', source_type: 'Repository' },
      ]),
    ),
    101,
  )
  assert.equal(branch.findRulesetId('[]'), 'absent')

  const tag = resolveManagedRulesetIdentity('tag')
  assert.equal(tag.selector, 'tag')
  assert.equal(tag.flag, '--tags')
  assert.equal(tag.name, 'vowen-tag-protection')
  assert.equal(tag.target, 'tag')
  assert.equal(tag.protectedRefs, 'the v* release tags')
  assert.ok(tag.refInclude.includes('refs/tags/v*'))
  assert.match(tag.ownerScript, /release-tags-are-immutable\.mts --fix/)
  assert.equal(
    tag.findRulesetId(
      JSON.stringify([
        { id: 202, name: 'vowen-tag-protection', source_type: 'Repository' },
      ]),
    ),
    202,
  )
  assert.equal(tag.findRulesetId('[]'), 'absent')
})

test('findRulesetIdentityByFlag resolves known flags and returns undefined otherwise', () => {
  assert.equal(findRulesetIdentityByFlag('--branch')?.selector, 'branch')
  assert.equal(findRulesetIdentityByFlag('--tags')?.selector, 'tag')
  assert.equal(findRulesetIdentityByFlag('--unknown'), undefined)
})
