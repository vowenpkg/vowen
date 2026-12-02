import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { assertHistoryRemoteDestination } from '../../../../../.vowen/scripts/git/history/remote.mts'

describe('assertHistoryRemoteDestination', () => {
  it('passes when git config output is empty', async () => {
    const calls: Array<readonly string[]> = []
    await assertHistoryRemoteDestination(
      'https://github.com/org/repo.git',
      async args => {
        calls.push(args)
        return ''
      },
    )
    assert.deepEqual(calls, [['config', '--null', '--list', '--includes']])
  })

  it('rejects non-empty config output missing trailing NUL', async () => {
    await assert.rejects(
      () =>
        assertHistoryRemoteDestination(
          'https://github.com/org/repo.git',
          async () => 'user.name\nAlice',
        ),
      /History remote configuration output is incomplete\./,
    )
  })

  it('rejects url rewrite entries missing a prefix value', async () => {
    await assert.rejects(
      () =>
        assertHistoryRemoteDestination(
          'https://github.com/org/repo.git',
          async () => 'url.ssh://git@github.com/.insteadof\0',
        ),
      /History remote URL rewrite has no prefix value\./,
    )
  })

  it('rejects matching insteadOf and pushInsteadOf rewrites that change destination', async () => {
    const remote = 'https://github.com/org/repo.git'

    await assert.rejects(
      () =>
        assertHistoryRemoteDestination(
          remote,
          async () =>
            'user.name\nAlice\0url.ssh://git@github.com/.insteadof\nhttps://github.com/\0',
        ),
      /History remote URL verification failed\..*wanted https:\/\/github\.com\/org\/repo\.git/,
    )

    await assert.rejects(
      () =>
        assertHistoryRemoteDestination(
          remote,
          async () =>
            'url.https://evil.example/.pushinsteadof\nhttps://github.com/\0',
        ),
      /History remote URL verification failed\./,
    )
  })

  it('allows non-matching rewrites, non-url entries without values, and identity rewrites', async () => {
    const remote = 'https://github.com/org/repo.git'
    const configOutput = [
      'core.bare',
      'user.name\nAlice',
      'url.ssh://git@example.com/.insteadof\nhttps://example.com/',
      'url.https://github.com/.insteadof\nhttps://github.com/',
      'url.https://github.com/.pushinsteadof\nhttps://github.com/',
      '',
    ].join('\0')

    await assertHistoryRemoteDestination(remote, async () => configOutput)
  })
})
