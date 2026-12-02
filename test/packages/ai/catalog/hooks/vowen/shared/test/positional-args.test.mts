import { describe, expect, it } from 'vitest'

import {
  GH_VALUE_FLAGS,
  GIT_VALUE_FLAGS,
  positionalArgs,
} from '../../../../../../../../packages/ai/catalog/hooks/vowen/shared/positional-args.mts'

describe('positionalArgs', () => {
  it('skips flag values and honors the positional limit', () => {
    expect(
      positionalArgs(
        ['--repo', 'owner/repo', 'pr', 'create', '--title', 'example'],
        GH_VALUE_FLAGS,
        2,
      ),
    ).toEqual(['pr', 'create'])
  })

  it('treats arguments after the option terminator as positional', () => {
    expect(positionalArgs(['commit', '--', '-m'], GIT_VALUE_FLAGS)).toEqual([
      'commit',
      '-m',
    ])
  })
})
