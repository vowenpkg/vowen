import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  findDuplicateTails,
  literalTailsInSource,
} from '../../../../../.vowen/scripts/check/_shared/literal-path-tails.mts'

describe('literal path tails detector', () => {
  it('extracts multi-segment literal path.join tails in source order', () => {
    const source = `
      import path from 'node:path'
      const first = path.join(root, '.config', 'repo')
      const single = path.join(root, 'package.json')
      const empty = path.join(root)
      const dynamic = path.join(root, segment, 'file.json')
      const numberArg = path.join(root, 'a', 1)
      const resolved = path.resolve(root, 'a', 'b')
      const computed = path['join'](root, 'a', 'b')
      const otherJoin = custom.join(root, 'a', 'b')
      const bareJoin = join(root, 'a', 'b')
      const parentOnly = path.join(root, '..', '..')
      const parentMixed = path.join(root, '..', 'shared', 'config.json')
      const sparse = [root, , 'ignored']
      const last = path.join(base, 'scripts', 'check', 'gate.mts')
      void sparse
    `

    assert.deepEqual(literalTailsInSource(source), [
      '.config/repo',
      '../shared/config.json',
      'scripts/check/gate.mts',
    ])
  })

  it('parses workflow-style source with export const meta and top-level await', () => {
    const workflow = `
      export const meta = { id: 'demo' }
      const dir = await getRoot()
      const target = path.join(dir, 'dist', 'out.json')
    `

    assert.deepEqual(
      literalTailsInSource(workflow, { filePath: 'demo.workflow.mts' }),
      ['dist/out.json'],
    )
  })

  it('throws SyntaxError with filePath cause when source cannot parse', () => {
    assert.throws(
      () => literalTailsInSource('const broken = ('),
      error => {
        assert.ok(error instanceof SyntaxError)
        assert.match(error.message, /source\.mts/u)
        assert.deepEqual(error.cause, { filePath: 'source.mts' })
        return true
      },
    )

    assert.throws(
      () => literalTailsInSource('const broken = (', { filePath: 'bad.mts' }),
      error => {
        assert.ok(error instanceof SyntaxError)
        assert.match(error.message, /bad\.mts/u)
        assert.deepEqual(error.cause, { filePath: 'bad.mts' })
        return true
      },
    )
  })

  it('finds duplicate tails across files while ignoring same-file repeats', () => {
    const sources = new Map<string, string>([
      [
        'z.mts',
        `
          const a = path.join(r, 'z', 'tail')
          const b = path.join(r, 'a', 'shared')
        `,
      ],
      [
        'a.mts',
        `
          const one = path.join(r, 'a', 'shared')
          const two = path.join(r, 'only', 'here')
          const three = path.join(r, 'only', 'here')
        `,
      ],
      [
        'm.mts',
        `
          const x = path.join(r, 'z', 'tail')
        `,
      ],
    ])

    assert.deepEqual(findDuplicateTails(sources), [
      { files: ['a.mts', 'z.mts'], tail: 'a/shared' },
      { files: ['m.mts', 'z.mts'], tail: 'z/tail' },
    ])
  })
})
