import { afterEach, expect, it, vi } from 'vitest'
const provider = vi.hoisted(() => ({
  vfs: undefined as
    | undefined
    | { has: ReturnType<typeof vi.fn>; extract: ReturnType<typeof vi.fn> },
}))
vi.mock(import('../../../packages/pasta/src/exe/smol/vfs.mts'), () => ({
  getSmolVfs: () => provider.vfs,
}))
import { cdxgenFromVfs } from '../../../packages/pasta/src/external-tools/cdxgen/from-vfs.mts'
import { janusFromVfs } from '../../../packages/pasta/src/external-tools/janus/from-vfs.mts'
import { opengrepFromVfs } from '../../../packages/pasta/src/external-tools/opengrep/from-vfs.mts'
import { sbtFromVfs } from '../../../packages/pasta/src/external-tools/sbt/from-vfs.mts'
import { skillspectorFromVfs } from '../../../packages/pasta/src/external-tools/skillspector/from-vfs.mts'
import { synpFromVfs } from '../../../packages/pasta/src/external-tools/synp/from-vfs.mts'
import { trivyFromVfs } from '../../../packages/pasta/src/external-tools/trivy/from-vfs.mts'
import { trufflehogFromVfs } from '../../../packages/pasta/src/external-tools/trufflehog/from-vfs.mts'
import { uvFromVfs } from '../../../packages/pasta/src/external-tools/uv/from-vfs.mts'

afterEach(() => {
  provider.vfs = undefined
})

// Test the JS boundary around an injected VFS capability; no native extraction is claimed.
it.each([
  { key: 'cdxgen', resolve: cdxgenFromVfs },
  { key: 'janus', resolve: janusFromVfs },
  { key: 'opengrep', resolve: opengrepFromVfs },
  { key: 'sbt-launch.jar', resolve: sbtFromVfs },
  { key: 'skillspector', resolve: skillspectorFromVfs },
  { key: 'synp', resolve: synpFromVfs },
  { key: 'trivy', resolve: trivyFromVfs },
  { key: 'trufflehog', resolve: trufflehogFromVfs },
  { key: 'uv', resolve: uvFromVfs },
])(
  'adapts only a present $key provider entry and preserves provider errors',
  async ({ key, resolve }) => {
    expect(await resolve()).toBeUndefined()
    provider.vfs = {
      has: vi.fn(() => false),
      extract: vi.fn(async () => `/caller/extracted/${key}`),
    }
    expect(await resolve()).toBeUndefined()
    expect(provider.vfs.has.mock.calls).toEqual([[key]])
    expect(provider.vfs.extract).not.toHaveBeenCalled()
    provider.vfs.has.mockReturnValue(true)
    expect(await resolve()).toEqual({
      path: `/caller/extracted/${key}`,
      source: 'vfs',
      ...(key === 'sbt-launch.jar' ? { isJar: true } : {}),
    })
    expect(provider.vfs.extract.mock.calls).toEqual([[key]])
    const failure = new Error('VFS extraction failure')
    provider.vfs.extract.mockRejectedValue(failure)
    await expect(resolve()).rejects.toBe(failure)
  },
)
