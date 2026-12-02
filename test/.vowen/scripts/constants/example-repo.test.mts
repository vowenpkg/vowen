import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EXAMPLE_OWNER,
  EXAMPLE_OWNER_REPO,
  EXAMPLE_REPO,
  exampleOwnerRepo,
  exampleRepo,
} from '../../../../.vowen/scripts/constants/example-repo.mts'

test('example repo constants use RFC 2606 safe identifiers', () => {
  assert.equal(EXAMPLE_OWNER, 'example-org')
  assert.equal(EXAMPLE_REPO, 'example-repo')
  assert.equal(EXAMPLE_OWNER_REPO, 'example-org/example-repo')
})

test('exampleRepo and exampleOwnerRepo return expected names for 1..10', () => {
  const expectedRepos = [
    'example-repo',
    'example-repo-two',
    'example-repo-three',
    'example-repo-four',
    'example-repo-five',
    'example-repo-six',
    'example-repo-seven',
    'example-repo-eight',
    'example-repo-nine',
    'example-repo-ten',
  ]

  for (let i = 1; i <= expectedRepos.length; i += 1) {
    assert.equal(exampleRepo(i), expectedRepos[i - 1])
    assert.equal(exampleOwnerRepo(i), `example-org/${expectedRepos[i - 1]}`)
  }
})

test('exampleRepo and exampleOwnerRepo reject invalid or out-of-range ordinals', () => {
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => exampleRepo(invalid), {
      name: 'Error',
      message: `exampleRepo: n must be a positive integer, got ${invalid}`,
    })
    assert.throws(() => exampleOwnerRepo(invalid), {
      name: 'Error',
      message: `exampleRepo: n must be a positive integer, got ${invalid}`,
    })
  }

  assert.throws(() => exampleRepo(11), {
    name: 'Error',
    message: 'exampleRepo: no ordinal word registered for n=11',
  })
  assert.throws(() => exampleOwnerRepo(11), {
    name: 'Error',
    message: 'exampleRepo: no ordinal word registered for n=11',
  })
})
