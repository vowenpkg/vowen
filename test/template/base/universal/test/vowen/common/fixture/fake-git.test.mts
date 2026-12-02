import assert from 'node:assert/strict'
import test from 'node:test'

import {
  asGitRunner,
  fakeGitCommandLine,
  fakeGitEntryMap,
  fakeGitKeyOf,
  fakeGitResultOf,
  fakeGitRunner,
  UnmappedGitCommandError,
} from '../../../../../../../../template/base/universal/test/vowen/common/fixture/fake-git.mts'

test('fakeGitKeyOf normalizes string keys and preserves exact array keys', () => {
  assert.equal(
    fakeGitKeyOf('  rev-parse   --abbrev-ref   HEAD '),
    '["rev-parse","--abbrev-ref","HEAD"]',
  )
  assert.equal(fakeGitKeyOf('   '), '[]')
  assert.equal(
    fakeGitKeyOf(['commit', '-m', 'hello world']),
    '["commit","-m","hello world"]',
  )
})

test('fakeGitCommandLine formats JSON array keys and falls back for non-array JSON', () => {
  assert.equal(fakeGitCommandLine('["rev-parse","HEAD"]'), 'rev-parse HEAD')
  assert.equal(fakeGitCommandLine('"not-an-array"'), '"not-an-array"')
})

test('fakeGitEntryMap accepts both record objects and entry pairs', () => {
  const fromObject = fakeGitEntryMap({
    'status --porcelain': '',
    'rev-parse HEAD': 'abc123',
  })
  assert.equal(fromObject.get('["status","--porcelain"]'), '')
  assert.equal(fromObject.get('["rev-parse","HEAD"]'), 'abc123')

  const fromPairs = fakeGitEntryMap([
    [['commit', '-m', 'with spaces'], { status: 0, stdout: 'ok' }],
    ['branch --show-current', 'main'],
  ])
  assert.deepEqual(fromPairs.get('["commit","-m","with spaces"]'), {
    status: 0,
    stdout: 'ok',
  })
  assert.equal(fromPairs.get('["branch","--show-current"]'), 'main')
})

test('fakeGitResultOf fills defaults for string and response objects', () => {
  assert.deepEqual(fakeGitResultOf('hello\n'), {
    status: 0,
    stderr: '',
    stdout: 'hello\n',
  })
  assert.deepEqual(fakeGitResultOf({}), {
    status: 0,
    stderr: '',
    stdout: '',
  })
  assert.deepEqual(
    fakeGitResultOf({ status: 128, stderr: 'fatal', stdout: 'out' }),
    {
      status: 128,
      stderr: 'fatal',
      stdout: 'out',
    },
  )
  assert.deepEqual(fakeGitResultOf({ status: null }), {
    status: null,
    stderr: '',
    stdout: '',
  })
})

test('fakeGitRunner answers mapped string, response, and handler replies and tracks calls', () => {
  let count = 0
  const git = fakeGitRunner({
    'rev-parse --abbrev-ref HEAD': 'main\n',
    'rev-parse --verify nope': {
      status: 128,
      stderr: 'fatal: bad revision',
    },
    'status --porcelain': call => {
      count += 1
      return count === 1
        ? `dirty in ${call.cwd ?? 'default'}`
        : { status: 0, stdout: 'clean' }
    },
  })

  const inputArgs = ['rev-parse', '--abbrev-ref', 'HEAD']
  assert.deepEqual(git(inputArgs), {
    status: 0,
    stderr: '',
    stdout: 'main\n',
  })
  inputArgs.push('--mutated')

  assert.deepEqual(git(['rev-parse', '--verify', 'nope']), {
    status: 128,
    stderr: 'fatal: bad revision',
    stdout: '',
  })
  assert.deepEqual(git(['status', '--porcelain'], { cwd: '/repo' }), {
    status: 0,
    stderr: '',
    stdout: 'dirty in /repo',
  })
  assert.deepEqual(git(['status', '--porcelain']), {
    status: 0,
    stderr: '',
    stdout: 'clean',
  })

  assert.equal(git.callCount(), 4)
  assert.equal(git.callCount('status --porcelain'), 2)
  assert.equal(git.callCount(['rev-parse', '--abbrev-ref', 'HEAD']), 1)
  assert.equal(git.wasCalledWith('rev-parse --verify nope'), true)
  assert.equal(git.wasCalledWith('diff --name-only'), false)
  assert.deepEqual(git.commandLines(), [
    'rev-parse --abbrev-ref HEAD',
    'rev-parse --verify nope',
    'status --porcelain',
    'status --porcelain',
  ])
  assert.equal(git.calls[0]?.cwd, undefined)
  assert.equal(git.calls[2]?.cwd, '/repo')

  const runner = asGitRunner(git)
  assert.equal(runner, git)

  git.reset()
  assert.equal(git.callCount(), 0)
  assert.deepEqual(git.commandLines(), [])
  assert.equal(git.wasCalledWith('rev-parse --verify nope'), false)
})

test('UnmappedGitCommandError includes cwd, label, and known commands or empty-map note', () => {
  const customGit = fakeGitRunner(
    { 'rev-parse HEAD': 'abc' },
    { label: 'customGit' },
  )
  assert.throws(
    () => customGit(['status', '--short'], { cwd: '/tmp/repo' }),
    err => {
      assert.ok(err instanceof UnmappedGitCommandError)
      assert.equal(err.name, 'UnmappedGitCommandError')
      assert.deepEqual(err.args, ['status', '--short'])
      assert.deepEqual(err.knownCommands, ['rev-parse HEAD'])
      assert.match(err.message, /customGit was asked to run/)
      assert.match(err.message, /Where: customGit, cwd \/tmp\/repo/)
      assert.match(err.message, /Saw:\s+git status --short/)
      assert.match(err.message, /git rev-parse HEAD/)
      return true
    },
  )
  // Unmapped call is still recorded.
  assert.equal(customGit.callCount(), 1)

  const emptyGit = fakeGitRunner({})
  assert.throws(
    () => emptyGit(['log']),
    err => {
      assert.ok(err instanceof UnmappedGitCommandError)
      assert.match(err.message, /Where: fakeGitRunner\n/)
      assert.match(err.message, /\(the map is empty\)/)
      return true
    },
  )
})
