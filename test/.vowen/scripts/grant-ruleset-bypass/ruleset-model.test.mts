import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ACTOR_TYPE_REPOSITORY_ROLE,
  ACTOR_TYPE_USER,
  BYPASS_MODE_ALWAYS,
  REPOSITORY_ADMIN_BYPASS,
  REPOSITORY_ROLE_ADMIN_ID,
  TOOL_NAME,
  droppedRuleTypes,
  hasRepositoryAdminBypass,
  hasRulesetBypassActor,
  parseAuthenticatedGhUser,
  parseRulesetSnapshot,
  resolveVowenRepoTarget,
  ruleTypesOfSnapshot,
  rulesetBypassPatchBody,
  withRulesetBypassActor,
  withoutRulesetBypassActor,
} from '../../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts'
import type {
  BypassActor,
  RulesetSnapshot,
} from '../../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts'

describe('ruleset-model constants', () => {
  it('exports expected actor and tool constants', () => {
    assert.equal(TOOL_NAME, 'grant-ruleset-bypass')
    assert.equal(ACTOR_TYPE_USER, 'User')
    assert.equal(BYPASS_MODE_ALWAYS, 'always')
    assert.equal(ACTOR_TYPE_REPOSITORY_ROLE, 'RepositoryRole')
    assert.equal(REPOSITORY_ROLE_ADMIN_ID, 5)
    assert.deepEqual(REPOSITORY_ADMIN_BYPASS, {
      actor_id: 5,
      actor_type: 'RepositoryRole',
      bypass_mode: 'always',
    })
  })
})

describe('hasRepositoryAdminBypass', () => {
  it('returns true only when standing RepositoryRole admin always-bypass is present', () => {
    assert.equal(hasRepositoryAdminBypass([REPOSITORY_ADMIN_BYPASS]), true)
    assert.equal(
      hasRepositoryAdminBypass([
        { actor_id: 7, actor_type: 'User', bypass_mode: 'always' },
        REPOSITORY_ADMIN_BYPASS,
      ]),
      true,
    )
  })

  it('returns false when empty or mismatched on type, id, or bypass_mode', () => {
    assert.equal(hasRepositoryAdminBypass([]), false)
    assert.equal(
      hasRepositoryAdminBypass([
        { actor_id: 5, actor_type: 'User', bypass_mode: 'always' },
        { actor_id: 2, actor_type: 'RepositoryRole', bypass_mode: 'always' },
        {
          actor_id: 5,
          actor_type: 'RepositoryRole',
          bypass_mode: 'pull_request',
        },
      ]),
      false,
    )
  })
})

describe('resolveVowenRepoTarget', () => {
  const rosterJson = JSON.stringify({
    repos: [
      { owner: 'acme-org', name: 'Vowen-CLI' },
      { name: 'default-owned' },
    ],
  })

  it('resolves a roster member case-insensitively with canonical name and owner', () => {
    assert.deepEqual(resolveVowenRepoTarget(rosterJson, 'vowen-cli'), {
      owner: 'acme-org',
      name: 'Vowen-CLI',
    })
    assert.deepEqual(resolveVowenRepoTarget(rosterJson, 'VOWEN-CLI'), {
      owner: 'acme-org',
      name: 'Vowen-CLI',
    })
  })

  it('returns undefined when repo is absent or roster JSON is malformed', () => {
    assert.equal(resolveVowenRepoTarget(rosterJson, 'not-a-member'), undefined)
    assert.equal(
      resolveVowenRepoTarget('{not valid json', 'vowen-cli'),
      undefined,
    )
  })
})

describe('parseAuthenticatedGhUser', () => {
  it('parses numeric id with string login or falls back to stringified id', () => {
    assert.deepEqual(
      parseAuthenticatedGhUser(JSON.stringify({ id: 42, login: 'octocat' })),
      { id: 42, login: 'octocat' },
    )
    assert.deepEqual(
      parseAuthenticatedGhUser(JSON.stringify({ id: 99, login: 123 })),
      { id: 99, login: '99' },
    )
    assert.deepEqual(parseAuthenticatedGhUser(JSON.stringify({ id: 100 })), {
      id: 100,
      login: '100',
    })
  })

  it('returns undefined on invalid JSON, null, or non-numeric id', () => {
    assert.equal(parseAuthenticatedGhUser('{bad'), undefined)
    assert.equal(parseAuthenticatedGhUser('null'), undefined)
    assert.equal(
      parseAuthenticatedGhUser(JSON.stringify({ id: '42', login: 'octocat' })),
      undefined,
    )
    assert.equal(
      parseAuthenticatedGhUser(JSON.stringify({ login: 'octocat' })),
      undefined,
    )
  })
})

describe('parseRulesetSnapshot', () => {
  it('parses a complete ruleset payload and preserves opaque conditions and rules', () => {
    const conditions = {
      ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] },
    }
    const rules = [
      { type: 'non_fast_forward' },
      { type: 'deletion' },
      {
        type: 'pull_request',
        parameters: { required_approving_review_count: 1 },
      },
    ]
    const payload = {
      id: 501,
      name: 'vowen-main-protection',
      target: 'tag',
      enforcement: 'evaluate',
      conditions,
      rules,
      bypass_actors: [
        { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
        { actor_id: 12, actor_type: 'Team', bypass_mode: 'pull_request' },
      ],
    }

    const parsed = parseRulesetSnapshot(JSON.stringify(payload))
    assert.deepEqual(parsed, {
      id: 501,
      name: 'vowen-main-protection',
      target: 'tag',
      enforcement: 'evaluate',
      conditions,
      rules,
      bypassActors: [
        { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
        { actor_id: 12, actor_type: 'Team', bypass_mode: 'pull_request' },
      ],
    })
  })

  it('defaults target, enforcement, and actor bypass_mode when non-string or omitted', () => {
    const parsed = parseRulesetSnapshot(
      JSON.stringify({
        id: 1,
        name: 'vowen-main-protection',
        conditions: null,
        rules: [],
        bypass_actors: [{ actor_id: 7, actor_type: 'User' }],
      }),
    )
    assert.deepEqual(parsed, {
      id: 1,
      name: 'vowen-main-protection',
      target: 'branch',
      enforcement: 'active',
      conditions: null,
      rules: [],
      bypassActors: [
        { actor_id: 7, actor_type: 'User', bypass_mode: 'always' },
      ],
    })
  })

  it('returns undefined for malformed JSON, missing required fields, or invalid actors', () => {
    assert.equal(parseRulesetSnapshot('{bad'), undefined)
    assert.equal(parseRulesetSnapshot('null'), undefined)
    assert.equal(
      parseRulesetSnapshot(
        JSON.stringify({
          id: '1',
          name: 'x',
          rules: [],
          bypass_actors: [],
        }),
      ),
      undefined,
    )
    assert.equal(
      parseRulesetSnapshot(
        JSON.stringify({
          id: 1,
          name: 123,
          rules: [],
          bypass_actors: [],
        }),
      ),
      undefined,
    )
    assert.equal(
      parseRulesetSnapshot(
        JSON.stringify({
          id: 1,
          name: 'x',
          rules: 'not-array',
          bypass_actors: [],
        }),
      ),
      undefined,
    )
    assert.equal(
      parseRulesetSnapshot(
        JSON.stringify({
          id: 1,
          name: 'x',
          rules: [],
          bypass_actors: 'not-array',
        }),
      ),
      undefined,
    )
    assert.equal(
      parseRulesetSnapshot(
        JSON.stringify({
          id: 1,
          name: 'x',
          rules: [],
          bypass_actors: [null],
        }),
      ),
      undefined,
    )
    assert.equal(
      parseRulesetSnapshot(
        JSON.stringify({
          id: 1,
          name: 'x',
          rules: [],
          bypass_actors: [{ actor_id: '7', actor_type: 'User' }],
        }),
      ),
      undefined,
    )
    assert.equal(
      parseRulesetSnapshot(
        JSON.stringify({
          id: 1,
          name: 'x',
          rules: [],
          bypass_actors: [{ actor_id: 7, actor_type: 99 }],
        }),
      ),
      undefined,
    )
  })
})

describe('ruleTypesOfSnapshot and droppedRuleTypes', () => {
  it('extracts sorted string rule types while skipping malformed entries', () => {
    const snapshot: RulesetSnapshot = {
      id: 10,
      name: 'vowen-main-protection',
      target: 'branch',
      enforcement: 'active',
      conditions: {},
      rules: [
        { type: 'pull_request' },
        null,
        { type: 42 },
        { type: 'deletion' },
        { type: 'non_fast_forward' },
      ],
      bypassActors: [],
    }
    assert.deepEqual(ruleTypesOfSnapshot(snapshot), [
      'deletion',
      'non_fast_forward',
      'pull_request',
    ])
  })

  it('returns rule types present before a write and missing after it', () => {
    assert.deepEqual(
      droppedRuleTypes(
        ['deletion', 'non_fast_forward', 'pull_request'],
        ['deletion', 'pull_request', 'required_signatures'],
      ),
      ['non_fast_forward'],
    )
    assert.deepEqual(
      droppedRuleTypes(['deletion'], ['deletion', 'non_fast_forward']),
      [],
    )
  })
})

describe('bypass actor helpers and patch body', () => {
  const existingActors: readonly BypassActor[] = [
    REPOSITORY_ADMIN_BYPASS,
    { actor_id: 77, actor_type: 'Team', bypass_mode: 'pull_request' },
    { actor_id: 88, actor_type: 'User', bypass_mode: 'always' },
  ]

  it('checks membership strictly for User actors', () => {
    assert.equal(hasRulesetBypassActor(existingActors, 88), true)
    assert.equal(hasRulesetBypassActor(existingActors, 77), false)
    assert.equal(hasRulesetBypassActor(existingActors, 5), false)
  })

  it('adds a User actor idempotently while preserving order', () => {
    assert.equal(withRulesetBypassActor(existingActors, 88), existingActors)
    assert.deepEqual(withRulesetBypassActor(existingActors, 77), [
      ...existingActors,
      { actor_id: 77, actor_type: 'User', bypass_mode: 'always' },
    ])
  })

  it('removes only the matching User actor and preserves non-User actors with the same id', () => {
    const actors: readonly BypassActor[] = [
      ...existingActors,
      { actor_id: 77, actor_type: 'User', bypass_mode: 'always' },
    ]
    assert.deepEqual(withoutRulesetBypassActor(actors, 77), existingActors)
    assert.deepEqual(withoutRulesetBypassActor(existingActors, 88), [
      REPOSITORY_ADMIN_BYPASS,
      { actor_id: 77, actor_type: 'Team', bypass_mode: 'pull_request' },
    ])
  })

  it('builds a patch body carrying opaque conditions and rules verbatim', () => {
    const snapshot: RulesetSnapshot = {
      id: 9,
      name: 'vowen-tag-protection',
      target: 'tag',
      enforcement: 'active',
      conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
      rules: [{ type: 'update' }, { type: 'deletion' }],
      bypassActors: [REPOSITORY_ADMIN_BYPASS],
    }
    const nextActors = withRulesetBypassActor(snapshot.bypassActors, 42)
    assert.deepEqual(rulesetBypassPatchBody(snapshot, nextActors), {
      name: 'vowen-tag-protection',
      target: 'tag',
      enforcement: 'active',
      conditions: snapshot.conditions,
      rules: snapshot.rules,
      bypass_actors: nextActors,
    })
  })
})
