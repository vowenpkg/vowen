import { expect, it, vi } from 'vitest'
const provider = vi.hoisted(() => ({ parseLockfile: vi.fn() }))
vi.mock(import('../../../packages/pasta/src/exe/smol/manifest.mts'), () => ({
  getSmolManifest: () => provider,
}))
import { parsePnpmLock } from '../../../packages/pasta/src/eco/npm/pnpm/lockfile/parse.mts'
import { parseYarnLock } from '../../../packages/pasta/src/eco/npm/yarn/lockfile/parse.mts'

it.each([
  { manager: 'pnpm', parse: parsePnpmLock },
  { manager: 'yarn', parse: parseYarnLock },
])(
  'forwards opaque $manager content to the supplied parser and returns its exact result',
  ({ manager, parse }) => {
    const content = 'caller-provided parser content'
    const result = Object.freeze({
      type: 'lockfile',
      ecosystem: 'npm',
      packages: Object.freeze([]),
    })
    provider.parseLockfile.mockReturnValueOnce(result)
    expect(parse(content)).toBe(result)
    expect(provider.parseLockfile).toHaveBeenLastCalledWith(
      content,
      'npm',
      manager,
    )
    const failure = new Error('provider parse failure')
    provider.parseLockfile.mockImplementationOnce(() => {
      throw failure
    })
    expect(() => parse(content)).toThrow(failure)
  },
)
